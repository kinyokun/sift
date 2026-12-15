//! `sift://` image protocol: thumbnails, screen-size renditions,
//! full-resolution previews and the clipping warning for files inside
//! opened folders.

use crate::state::AppState;
use percent_encoding::percent_decode_str;
use sift_core::curve::Curve;
use sift_core::{formats, hdr, preview, render, Error};
use std::path::{Path, PathBuf};
use tauri::http::{header, Response, StatusCode};

const THUMB_QUALITY: u8 = 80;
const SCREEN_QUALITY: u8 = 88;
const DEVELOP_QUALITY: u8 = 92;

fn query(uri: &tauri::http::Uri, key: &str) -> Option<String> {
    uri.query()?.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == key).then(|| percent_decode_str(v).decode_utf8_lossy().into_owned())
    })
}

fn query_u64(uri: &tauri::http::Uri, key: &str) -> Option<u64> {
    query(uri, key)?.parse().ok()
}

/// Normalises exposure compensation in EV to tenths of a stop (`-50..=50` for `-5.0..=+5.0 EV`).
pub fn ev_steps(ev: f32) -> i32 {
    if ev.is_finite() {
        (ev.clamp(-5.0, 5.0) * 10.0).round() as i32
    } else {
        0
    }
}

/// What is done to a photo's tones: exposure compensation in EV (in tenths
/// of a stop) and a tone curve. Nikon's SDK develops both in a NEF; RAW files
/// without a look are developed again from their linear data
/// ([`sift_core::develop::Linear`]); everything else gets them on its pixels.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Tone {
    pub ev: f32,
    pub curve: Option<Curve>,
}

impl Tone {
    /// `curve` as [`Curve::encode`] writes it; one that does not read is none.
    pub fn new(ev: f32, curve: Option<&str>) -> Tone {
        Tone { ev: ev_steps(ev) as f32 / 10.0, curve: curve.and_then(Curve::parse) }
    }

    /// Nothing to do. A straight curve is something for Nikon's renderer,
    /// which develops a NEF given any curve without the sliders it stands in for.
    pub fn is_plain(&self) -> bool {
        ev_steps(self.ev) == 0 && self.curve.is_none()
    }

    /// Puts both on 8-bit pixels: the exposure, then the curve.
    pub fn apply(&self, img: &mut image::RgbImage) {
        sift_core::edit::apply_ev(img, self.ev);
        if let Some(curve) = &self.curve {
            curve.apply(img);
        }
    }

    /// The part of a cache key that tells renders with other tones apart.
    fn key(&self) -> String {
        let mut key = String::new();
        let steps = ev_steps(self.ev);
        if steps != 0 {
            key.push_str(&format!("-ev{steps}"));
        }
        if let Some(curve) = &self.curve {
            key.push_str(&format!("-c{}", crate::state::path_hash(Path::new(&curve.encode()))));
        }
        key
    }
}

fn query_tone(uri: &tauri::http::Uri) -> Tone {
    let ev = query(uri, "ev").and_then(|v| v.parse::<f32>().ok()).unwrap_or(0.0);
    Tone::new(ev, query(uri, "c").as_deref())
}

/// Pictures that `preview::full` returns directly from disk without decoding/re-encoding.
fn is_passthrough_full(path: &Path) -> bool {
    formats::is_jpeg(path)
        || path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "png" | "webp" | "gif" | "bmp"))
}

/// A full-resolution development of a RAW that keeps the camera's look, cached on disk & RAM.
pub fn developed(state: &AppState, path: &Path) -> sift_core::Result<Vec<u8>> {
    developed_v(state, path, None)
}

fn developed_v(state: &AppState, path: &Path, url_v: Option<u64>) -> sift_core::Result<Vec<u8>> {
    let file = state.cache_file_versioned("dev4", path, 0, url_v);
    state.cached_bytes(&file, || render::matched(path, DEVELOP_QUALITY).map_err(render::explain))
}

/// Upright pixels of `path` with a long edge of at most `edge`, as
/// [`preview::pixels`]. RAW files whose previews are not JPEG (Canon writes
/// HEVC ones in HDR PQ mode) are developed once and scaled from that.
pub fn pixels(state: &AppState, path: &Path, edge: u32) -> sift_core::Result<image::RgbImage> {
    match preview::pixels(path, edge) {
        Err(Error::NoPreview) if formats::is_raw(path) => Ok(preview::fit(preview::decode_upright_at(&developed(state, path)?, edge)?, edge)),
        other => other,
    }
}

/// A scaled rendition of `path`, using Apple hardware JPEG encoding for HEIF
/// when available and falling back to [`pixels`] + software JPEG encoding.
fn scaled(state: &AppState, path: &Path, edge: u32, quality: u8) -> sift_core::Result<Vec<u8>> {
    match preview::scaled(path, edge, quality) {
        Err(Error::NoPreview) if formats::is_raw(path) => {
            preview::encode_jpeg(&preview::fit(preview::decode_upright_at(&developed(state, path)?, edge)?, edge), quality)
        }
        other => other,
    }
}

/// The RAW rendered without the in-camera look, cached on disk & RAM.
pub fn original(state: &AppState, path: &Path) -> sift_core::Result<Vec<u8>> {
    original_v(state, path, None)
}

fn original_v(state: &AppState, path: &Path, url_v: Option<u64>) -> sift_core::Result<Vec<u8>> {
    let file = state.cache_file_versioned("orig3", path, 0, url_v);
    state.cached_bytes(&file, || render::original(path, DEVELOP_QUALITY).map_err(render::explain))
}

/// Part of the cache key of rendered looks; bump when look rendering changes.
const LOOK_RENDER_VERSION: u32 = 15;

/// Develops a NEF with Nikon's own renderer: As Shot when `look` is `None`,
/// Standard for "no look" and `.cube` looks, or the Picture Control itself for
/// NP3 looks — always applying linear RAW exposure compensation and the tone
/// curve of `tone`. A custom tone curve (the NP3's, the tone's) is developed
/// by the SDK too, from a copy of the file with the look recorded in it; only
/// where the file cannot take it is the curve applied afterwards by us.
/// `None` when the photo's camera did not have the look's Picture Control
/// (Flexible Color on an older body): the look is then approximated.
fn nikon_pixels(state: &AppState, engine: &sift_core::nikon::Engine, path: &Path, look: Option<&str>, tone: &Tone, edge: u32) -> Result<Option<image::RgbImage>, String> {
    use sift_core::nikon::{Base, Recipe};
    let look_id = look.filter(|l| !l.is_empty());
    let look_obj = match look_id {
        None | Some(NO_LOOK) => None,
        Some(id) => Some(state.look(id)?),
    };
    let mut recipe = match (look_id, look_obj.as_ref().and_then(|l| l.np3.as_ref())) {
        (_, Some(np3)) => np3.recipe(),
        (None, _) => Recipe::base(Base::AsShot),
        (Some(_), None) => Recipe::base(Base::Standard),
    };
    recipe.ev = tone.ev as f64;
    if let Some(curve) = &tone.curve {
        match look_obj.as_ref().and_then(|l| l.np3.as_ref()) {
            // A preset cannot be recorded with a curve, as the values it leaves to the camera's
            // defaults would read as not set; Standard's are known (`with_curve`), the others
            // get the curve afterwards.
            Some(np3) if np3.bare => {
                if recipe.base == Base::Standard {
                    recipe.curve = Some(curve.clone());
                }
            }
            // The curve goes into the look's file, also where its settings alone would do.
            Some(np3) => {
                recipe.curve = Some(curve.clone());
                recipe.recorded.get_or_insert_with(|| np3.file.clone());
            }
            None => recipe.curve = Some(curve.clone()),
        }
    }
    let sift_core::nikon::Rendered { image: mut img, recorded } = match engine.render(path, &recipe, edge) {
        Err(sift_core::Error::Unsupported(_)) => return Ok(None),
        rendered => rendered.map_err(|e| e.to_string())?,
    };
    match look_obj.as_deref() {
        Some(sift_core::look::Look { np3: Some(_), .. }) if recorded => {}
        Some(sift_core::look::Look { np3: Some(np3), .. }) => np3.apply_curve(&mut img),
        Some(cube) => cube.lut.apply(&mut img),
        None => {}
    }
    if !recorded {
        if let Some(curve) = &tone.curve {
            curve.apply(&mut img);
        }
    }
    Ok(Some(img))
}

/// Marks a photo that should be shown without any look.
pub const NO_LOOK: &str = "original";

/// Upright pixels of `path` with optional library look and `tone`.
/// Nikon NEF/NRW files with Nikon's SDK develop both natively on linear 14-bit
/// RAW data; other RAW files without a look are developed again from their
/// linear data (exposure before the tone curve, so the highlights the camera's
/// JPEG clipped come back); everything else gets them on its pixels.
pub fn look_pixels_ev(state: &AppState, path: &Path, look: Option<&str>, tone: &Tone, edge: u32) -> Result<image::RgbImage, String> {
    let look_id = look.filter(|l| !l.is_empty());
    if let Some(engine) = state.nikon_for(path) {
        if let Some(img) = nikon_pixels(state, &engine, path, look_id, tone, edge)? {
            return Ok(img);
        }
    }
    if look_id.is_none() && !tone.is_plain() && formats::is_raw(path) {
        // Formats the bundled decoder cannot read get the tone on their preview instead.
        if let Ok(linear) = state.linear(path) {
            let (w, h) = linear.size();
            let shrunk = (edge > 0 && w.max(h) > edge).then(|| linear.shrunk(edge));
            return shrunk.as_ref().unwrap_or(&linear).develop(tone.ev, tone.curve.as_ref()).map_err(|e| e.to_string());
        }
    }
    let mut img = match look_id {
        Some(id) => look_pixels(state, path, id, edge)?,
        None => pixels(state, path, if edge == 0 { u32::MAX } else { edge }).map_err(|e| e.to_string())?,
    };
    tone.apply(&mut img);
    Ok(img)
}

/// Whether `look_pixels_ev` develops `path` anew for `tone` rather than
/// putting it on pixels that are already there.
fn develops(state: &AppState, path: &Path, look: Option<&str>, tone: &Tone) -> bool {
    !tone.is_plain() && (state.nikon_for(path).is_some() || (look.is_none() && formats::is_raw(path)))
}

/// Upright pixels of the picture `path` shows (of a RAW file, the JPEG it
/// embeds), with a look's lookup table and `tone` put on them: much quicker
/// than [`look_pixels_ev`], which develops a RAW file.
pub fn shown_pixels_ev(state: &AppState, path: &Path, look: Option<&str>, tone: &Tone, edge: u32) -> Result<image::RgbImage, String> {
    let mut img = pixels(state, path, if edge == 0 { u32::MAX } else { edge }).map_err(|e| e.to_string())?;
    if let Some(id) = look.filter(|l| !l.is_empty() && *l != NO_LOOK) {
        state.look(id)?.lut.apply(&mut img);
    }
    tone.apply(&mut img);
    Ok(img)
}

/// Upright pixels of `path` with a library look applied (or, for
/// [`NO_LOOK`], the plain rendering). RAW files start from the rendering
/// without the in-camera look, so looks are not stacked on top of each other.
pub fn look_pixels(state: &AppState, path: &Path, look: &str, edge: u32) -> Result<image::RgbImage, String> {
    if let Some(engine) = state.nikon_for(path) {
        if let Some(img) = nikon_pixels(state, &engine, path, Some(look), &Tone::default(), edge)? {
            return Ok(img);
        }
    }
    let base = if let Some(hit) = state.look_base_get(path, edge) {
        hit
    } else {
        let decoded = if formats::is_raw(path) {
            let target = if edge == 0 { u32::MAX } else { edge };
            let img = preview::decode_upright_at(&original(state, path).map_err(|e| e.to_string())?, target)
                .map_err(|e| e.to_string())?;
            if edge > 0 { preview::fit(img, edge) } else { img }
        } else {
            preview::pixels(path, if edge == 0 { u32::MAX } else { edge }).map_err(|e| e.to_string())?
        };
        let arc = std::sync::Arc::new(decoded);
        state.look_base_put(path, edge, arc.clone());
        arc
    };
    if look == NO_LOOK {
        Ok((*base).clone())
    } else {
        Ok(state.look(look)?.lut.apply_copy(&base))
    }
}

/// Long edge of the copy the histogram is counted from.
pub const HISTOGRAM_EDGE: u32 = 512;
/// Long edge of the clipping warning laid over the photo.
const CLIP_EDGE: u32 = 1280;

/// A small upright copy (long edge about `size`) of what the viewer shows for
/// `path` (`look`, `tone`, and `edge` as in the viewer's image request), for the
/// histogram and the clipping warning.
pub fn analysis_pixels(state: &AppState, path: &Path, look: Option<&str>, tone: &Tone, edge: u32, size: u32) -> sift_core::Result<image::RgbImage> {
    let look_id = look.filter(|l| !l.is_empty());
    // What is developed anew for the tone is the exact cached rendition the viewer shows.
    if develops(state, path, look_id, tone) {
        return preview::decode_upright_at(&look_jpeg_ev(state, path, look_id, tone, edge.min(MAX_LOOK_EDGE), None)?, size);
    }
    let mut img = match look_id {
        None => pixels(state, path, size)?,
        // The viewer shows the cached "orig" rendition here, not a look render.
        Some(NO_LOOK) if formats::is_raw(path) && state.nikon_for(path).is_none() => preview::decode_upright_at(&original(state, path)?, size)?,
        Some(look) => preview::decode_upright_at(&look_jpeg_ev(state, path, Some(look), &Tone::default(), edge.min(MAX_LOOK_EDGE), None)?, size)?,
    };
    tone.apply(&mut img);
    Ok(img)
}

/// The clipping warning for what the viewer shows: a transparent PNG with
/// blown highlights in red and crushed shadows in blue.
fn clipping_png(state: &AppState, path: &Path, look: Option<&str>, tone: &Tone, edge: u32) -> sift_core::Result<Vec<u8>> {
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    use image::ImageEncoder;
    let mask = sift_core::histogram::clipping_mask(&analysis_pixels(state, path, look, tone, edge, CLIP_EDGE)?);
    let mut out = Vec::with_capacity(64 * 1024);
    PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::NoFilter)
        .write_image(mask.as_raw(), mask.width(), mask.height(), image::ExtendedColorType::Rgba8)
        .map_err(|e| Error::Decode(e.to_string()))?;
    Ok(out)
}

const MAX_LOOK_EDGE: u32 = 4096;

/// Makes the grid's thumbnails of `paths` ahead, in order, on a modest pool
/// (the ones asked for on screen go first), yielding whenever foreground
/// `sift://` requests are queued so warming never steals SMB bandwidth.
/// Shares single-flight deduplication with `sift://thumb` so a visible photo
/// and the background warmer never decode the same file simultaneously.
pub fn warm_thumbs(state: &AppState, paths: &[String], edge: u32, stale: impl Fn() -> bool + Sync) {
    let edge = edge.clamp(64, 1024);
    let threads = std::thread::available_parallelism().map_or(2, |n| n.get() / 3).clamp(2, 4);
    crate::briefs::each(paths, threads, |p| {
        let Ok(path) = state.check(p) else { return };
        if stale() {
            return;
        }
        // Yield briefly whenever foreground thumbnails or viewer images are active/queued.
        while state.images.has_pressure() {
            if stale() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        let file = state.cache_file_versioned("thumb3", &path, edge, None);
        if state.mem_get(&file).is_none() && !file.exists() {
            let _ = state.cached_bytes(&file, || scaled(state, &path, edge, THUMB_QUALITY));
        }
    });
}

/// Scheduling priority of a `sift://` URI: viewer images go first, thumbnails use LIFO.
pub fn priority_of(uri: &tauri::http::Uri) -> crate::state::ImagePriority {
    if uri.path().trim_matches('/') == "thumb" {
        crate::state::ImagePriority::Thumb
    } else {
        crate::state::ImagePriority::High
    }
}

/// Returned when a low-priority thumbnail request was shed during fast scrolling so the
/// client retries it cleanly if still visible, without caching the failure.
pub fn busy_response() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::SERVICE_UNAVAILABLE)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(b"busy".to_vec())
        .expect("static headers are valid")
}

fn look_cache_kind(state: &AppState, path: &Path, look: Option<&str>, tone: &Tone) -> String {
    // Renders by Nikon's SDK and by our own approximation never share a cache entry.
    let engine = if state.nikon_for(path).is_some() { "n" } else { "" };
    let look_key = look.filter(|l| !l.is_empty()).unwrap_or("as-shot");
    format!("look{LOOK_RENDER_VERSION}{engine}-{}{}", crate::state::path_hash(Path::new(look_key)), tone.key())
}

fn look_jpeg_ev(state: &AppState, path: &Path, look: Option<&str>, tone: &Tone, edge: u32, url_v: Option<u64>) -> sift_core::Result<Vec<u8>> {
    let kind = look_cache_kind(state, path, look, tone);
    let file = state.cache_file_versioned(&kind, path, edge, url_v);
    state.cached_bytes(&file, || {
        let img = look_pixels_ev(state, path, look, tone, edge).map_err(Error::Decode)?;
        preview::encode_jpeg(&img, if edge == 0 { DEVELOP_QUALITY } else { SCREEN_QUALITY })
    })
}

fn hdr_of(state: &AppState, path: &Path) -> Option<hdr::Hdr> {
    state.briefs.known_hdr(path).unwrap_or_else(|| hdr::kind(path))
}

fn ok_response(data: Vec<u8>) -> Option<Response<Vec<u8>>> {
    Response::builder()
        .header(header::CONTENT_TYPE, preview::mime_of(&data))
        // URLs carry the file's modification time, so responses never go stale.
        .header(header::CACHE_CONTROL, "private, max-age=31536000, immutable")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(data)
        .ok()
}

/// Resolves the cache file path for cacheable `sift://` kinds.
fn cache_key_for(state: &AppState, uri: &tauri::http::Uri) -> Option<PathBuf> {
    let path = state.check(&query(uri, "p")?).ok()?;
    let edge: u32 = query(uri, "e").and_then(|e| e.parse().ok()).unwrap_or(0);
    let url_v = query_u64(uri, "v");
    let kind = uri.path().trim_matches('/');
    let file = match kind {
        "thumb" => state.cache_file_versioned("thumb3", &path, edge.clamp(64, 1024), url_v),
        "dev" => state.cache_file_versioned("dev4", &path, 0, url_v),
        "orig" => state.cache_file_versioned("orig3", &path, 0, url_v),
        "look" => {
            let look = query(uri, "l");
            let tone = query_tone(uri);
            if look.as_deref().is_none_or(str::is_empty) && tone.is_plain() {
                return None;
            }
            let k = look_cache_kind(state, &path, look.as_deref(), &tone);
            state.cache_file_versioned(&k, &path, edge.min(MAX_LOOK_EDGE), url_v)
        }
        "screen" => {
            let e = edge.clamp(512, 4096);
            let sdr = query(uri, "sdr").is_some();
            let is_hdr = !sdr && hdr_of(state, &path).is_some();
            state.cache_file_versioned(if is_hdr { "hdr1" } else { "screen3" }, &path, e, url_v)
        }
        "full" if !formats::is_raw(&path) && !is_passthrough_full(&path) => {
            let sdr = query(uri, "sdr").is_some();
            let is_hdr = hdr_of(state, &path).is_some();
            let k = if is_hdr && !sdr {
                "hdrfull1"
            } else if is_hdr {
                "heiffull1-sdr"
            } else {
                "heiffull1"
            };
            state.cache_file_versioned(k, &path, 0, url_v)
        }
        _ => return None,
    };
    Some(file)
}

/// Ultra-fast synchronous RAM LRU lookup (no disk I/O, no blocking thread hop).
/// Only hits when `url_v` matches a stat already in RAM so zero syscalls occur.
pub fn mem_hit(state: &AppState, uri: &tauri::http::Uri) -> Option<Response<Vec<u8>>> {
    let url_v = query_u64(uri, "v").filter(|&v| v > 0)?;
    let path = state.check(&query(uri, "p")?).ok()?;
    let stamp = state.stat_cache.read().unwrap().get(&path).copied()?;
    if stamp.mtime_ms != url_v {
        return None;
    }
    let edge: u32 = query(uri, "e").and_then(|e| e.parse().ok()).unwrap_or(0);
    let kind = uri.path().trim_matches('/');
    let key = match kind {
        "thumb" => {
            let clamped = edge.clamp(64, 1024);
            let exact = crate::state::cache_file_for_stamp(&state.cache_dir, "thumb3", &path, clamped, stamp.len, stamp.mtime_ns);
            if let Some(data) = state.mem_get(&exact) {
                return ok_response((*data).clone());
            }
            // If the grid already cached 1024px in RAM while filmstrip asks for 512px, reuse it directly.
            if clamped <= 512 {
                let larger = crate::state::cache_file_for_stamp(&state.cache_dir, "thumb3", &path, 1024, stamp.len, stamp.mtime_ns);
                if let Some(data) = state.mem_get(&larger) {
                    return ok_response((*data).clone());
                }
            }
            return None;
        }
        "dev" => crate::state::cache_file_for_stamp(&state.cache_dir, "dev4", &path, 0, stamp.len, stamp.mtime_ns),
        "orig" => crate::state::cache_file_for_stamp(&state.cache_dir, "orig3", &path, 0, stamp.len, stamp.mtime_ns),
        "look" => {
            let look = query(uri, "l");
            let tone = query_tone(uri);
            if look.as_deref().is_none_or(str::is_empty) && tone.is_plain() {
                return None;
            }
            let k = look_cache_kind(state, &path, look.as_deref(), &tone);
            crate::state::cache_file_for_stamp(&state.cache_dir, &k, &path, edge.min(MAX_LOOK_EDGE), stamp.len, stamp.mtime_ns)
        }
        "screen" => {
            let e = edge.clamp(512, 4096);
            let sdr = query(uri, "sdr").is_some();
            // Only use known_hdr in-memory to guarantee zero filesystem I/O here.
            let is_hdr = !sdr && state.briefs.known_hdr(&path)?.is_some();
            crate::state::cache_file_for_stamp(&state.cache_dir, if is_hdr { "hdr1" } else { "screen3" }, &path, e, stamp.len, stamp.mtime_ns)
        }
        "full" if !formats::is_raw(&path) && !is_passthrough_full(&path) => {
            let sdr = query(uri, "sdr").is_some();
            let is_hdr = state.briefs.known_hdr(&path)?.is_some();
            let k = if is_hdr && !sdr {
                "hdrfull1"
            } else if is_hdr {
                "heiffull1-sdr"
            } else {
                "heiffull1"
            };
            crate::state::cache_file_for_stamp(&state.cache_dir, k, &path, 0, stamp.len, stamp.mtime_ns)
        }
        _ => return None,
    };
    let data = state.mem_get(&key)?;
    ok_response((*data).clone())
}

/// Fast path for requests whose rendition is already cached in RAM or on disk,
/// or Live Photo `.mov` reads that should never queue behind CPU image decoding.
pub fn fast_hit(state: &AppState, uri: &tauri::http::Uri) -> Option<Response<Vec<u8>>> {
    let kind = uri.path().trim_matches('/');
    if kind == "live" {
        let path = state.check(&query(uri, "p")?).ok()?;
        let data = if path.extension().is_some_and(|x| x.eq_ignore_ascii_case("mov") || x.eq_ignore_ascii_case("mp4")) {
            std::fs::read(&path).ok()?
        } else if formats::is_jpeg(&path) || formats::is_heif(&path) {
            sift_core::live::extract_motion_photo(&path).ok()?
        } else {
            return None;
        };
        return ok_response(data);
    }
    let file = cache_key_for(state, uri)?;
    if let Some(data) = state.read_hot_or_disk(&file) {
        return ok_response((*data).clone());
    }
    // Reuse an already-cached 1024px grid thumbnail on disk when 512px is requested (zero NAS read).
    if kind == "thumb" {
        let edge: u32 = query(uri, "e").and_then(|e| e.parse().ok()).unwrap_or(0).clamp(64, 1024);
        if edge <= 512 {
            let path = state.check(&query(uri, "p")?).ok()?;
            let url_v = query_u64(uri, "v");
            let larger = state.cache_file_versioned("thumb3", &path, 1024, url_v);
            if let Some(data) = state.read_hot_or_disk(&larger) {
                return ok_response((*data).clone());
            }
        }
    }
    None
}

fn image(state: &AppState, uri: &tauri::http::Uri) -> Result<Vec<u8>, String> {
    let path = state.check(&query(uri, "p").ok_or("missing path")?)?;
    let edge: u32 = query(uri, "e").and_then(|e| e.parse().ok()).unwrap_or(0);
    let url_v = query_u64(uri, "v");
    let kind = uri.path().trim_matches('/');
    // HDR photos are asked for as ordinary pictures when HDR is not to be shown.
    let sdr = query(uri, "sdr").is_some();
    let hdr = matches!(kind, "screen" | "full").then(|| hdr_of(state, &path)).flatten();
    let out = match kind {
        "thumb" => {
            let edge = edge.clamp(64, 1024);
            let file = state.cache_file_versioned("thumb3", &path, edge, url_v);
            if edge <= 512 {
                if let Some(hit) = state.read_hot_or_disk(&file) {
                    Ok((*hit).clone())
                } else {
                    let larger = state.cache_file_versioned("thumb3", &path, 1024, url_v);
                    if let Some(hit) = state.read_hot_or_disk(&larger) {
                        Ok((*hit).clone())
                    } else {
                        state.cached_bytes(&file, || scaled(state, &path, edge, THUMB_QUALITY))
                    }
                }
            } else {
                state.cached_bytes(&file, || scaled(state, &path, edge, THUMB_QUALITY))
            }
        }
        "screen" => {
            let edge = edge.clamp(512, 4096);
            // An HDR photo goes as a JPEG with a gain map, which webviews show in HDR.
            let hdr_data = hdr.filter(|_| !sdr).and_then(|_| {
                let file = state.cache_file_versioned("hdr1", &path, edge, url_v);
                state.cached_bytes(&file, || hdr::jpeg(&path, edge, SCREEN_QUALITY)?.ok_or(Error::NoPreview)).ok()
            });
            match hdr_data {
                Some(data) => Ok(data),
                // Cameras embed a screen-size preview in RAW and JPEG files alike;
                // it is sent as is. Only files without one are scaled (and cached).
                None => match preview::embedded_screen(&path, edge) {
                    Ok(Some(data)) => Ok(data),
                    _ => {
                        let file = state.cache_file_versioned("screen3", &path, edge, url_v);
                        state.cached_bytes(&file, || scaled(state, &path, edge, SCREEN_QUALITY))
                    }
                },
            }
        }
        // A JPEG with a gain map is passed through as it is; an HDR HEIF is made into one, once.
        "full" if hdr.is_some() && !sdr && !formats::is_jpeg(&path) => {
            let file = state.cache_file_versioned("hdrfull1", &path, 0, url_v);
            state
                .cached_bytes(&file, || hdr::jpeg(&path, u32::MAX, DEVELOP_QUALITY)?.ok_or(Error::NoPreview))
                .or_else(|_| {
                    let fb = state.cache_file_versioned("heiffull1", &path, 0, url_v);
                    state.cached_bytes(&fb, || preview::full(&path))
                })
        }
        // HEIF / AVIF / JXL / TIFF full-resolution conversions are cached on disk & RAM so
        // revisiting or zooming a photo never re-decodes and re-encodes it.
        "full" if !formats::is_raw(&path) && !is_passthrough_full(&path) => {
            let k = if hdr.is_some() && sdr { "heiffull1-sdr" } else { "heiffull1" };
            let file = state.cache_file_versioned(k, &path, 0, url_v);
            state.cached_bytes(&file, || {
                let data = preview::full(&path)?;
                Ok(if hdr.is_some() && sdr { hdr::without_gain_map(data) } else { data })
            })
        }
        "full" => match preview::full(&path) {
            Ok(data) if hdr.is_some() && sdr => Ok(hdr::without_gain_map(data)),
            // RAW files without a usable JPEG (HEVC previews, some DNGs) are developed instead.
            Err(Error::NoPreview) if formats::is_raw(&path) => developed_v(state, &path, url_v),
            other => other,
        },
        // The movie of a Live Photo (.mov/.mp4) or embedded Motion Photo (JPEG/HEIC), whole: the page plays it from memory.
        "live" if path.extension().is_some_and(|x| x.eq_ignore_ascii_case("mov") || x.eq_ignore_ascii_case("mp4")) => std::fs::read(&path).map_err(Error::from),
        "live" if formats::is_jpeg(&path) || formats::is_heif(&path) => sift_core::live::extract_motion_photo(&path),
        "dev" => developed_v(state, &path, url_v),
        "orig" => original_v(state, &path, url_v),
        "look" => {
            let look = query(uri, "l");
            let tone = query_tone(uri);
            if look.as_deref().is_none_or(str::is_empty) && tone.is_plain() {
                return Err("missing look".into());
            }
            look_jpeg_ev(state, &path, look.as_deref(), &tone, edge.min(MAX_LOOK_EDGE), url_v)
        }
        "clip" => clipping_png(state, &path, query(uri, "l").as_deref(), &query_tone(uri), edge),
        _ => return Err(format!("unknown image kind: {kind}")),
    };
    out.map_err(|e| e.to_string())
}

pub fn respond(state: &AppState, uri: &tauri::http::Uri) -> Response<Vec<u8>> {
    match image(state, uri) {
        Ok(data) => ok_response(data).expect("static headers are valid"),
        Err(msg) => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(msg.into_bytes())
            .expect("static headers are valid"),
    }
}
