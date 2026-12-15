//! Live Photos: a still and a short QuickTime movie that belong together.
//! What ties them is a content identifier, a UUID stored in the still (in its
//! Apple maker note) and in the movie's metadata. Recognising a pair works
//! everywhere. Writing one needs an H.264 encoder, the system's: on Apple
//! platforms AVFoundation, which writes both files itself (`writer`); on
//! Windows Media Foundation (`mf`), whose movie is then made into the pair
//! here (`mov`, `still`, and `heic` for a HEIC still), in code that runs on
//! every platform.
//! A pair is either two files side by side (what Sift writes) or one Live
//! Photo bundle (`.pvt`, what AirDrop between Macs sometimes leaves).

use crate::{Error, Result};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

mod heic;
#[cfg(windows)]
mod mf;
mod mov;
mod portable;
mod still;
#[cfg(target_vendor = "apple")]
mod writer;

pub use portable::from_movie;
pub use still::described;
#[cfg(not(target_vendor = "apple"))]
pub use portable::export;
#[cfg(target_vendor = "apple")]
pub use writer::export;

const IDENTIFIER_KEY: &[u8] = b"com.apple.quicktime.content.identifier";
/// A movie's index (`moov`) is small; anything larger is not read.
const MAX_INDEX: u64 = 16 << 20;
/// The still's identifier sits in its EXIF block, near the start of the file.
const STILL_HEAD: u64 = 1 << 20;

/// How long a frame stays up when the files do not say when they were taken.
const DEFAULT_STEP: f64 = 0.1;
/// Frames are shown at the pace they were shot, up to the fastest bursts
/// cameras shoot (120 a second); a slow burst is sped up so that it does not
/// turn into a slide show.
const STEP_RANGE: (f64, f64) = (1.0 / 120.0, 0.25);

/// Long edge of the movie; Live Photos from phones are about this size.
pub const MOVIE_EDGE: u32 = 1920;
/// A burst is at least this many frames before it is worth a movie.
pub const MIN_FRAMES: usize = 3;
/// More frames than this are not written (about half a minute at the slowest pace).
pub const MAX_FRAMES: usize = 600;
/// Whether [`export`] can make a Live Photo here: it needs the system's H.264 encoder.
pub const EXPORT: bool = cfg!(any(target_vendor = "apple", windows));

/// The file a Live Photo's still is written as.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Still {
    /// Opens everywhere.
    Jpeg,
    /// What iPhones write (HEVC in HEIF): about half the size.
    Heic,
}

impl Still {
    /// Every extension a still may have been written with.
    pub const EXTS: [&'static str; 2] = ["JPG", "HEIC"];

    pub fn ext(self) -> &'static str {
        Self::EXTS[self as usize]
    }
}

/// An identifier in the form Photos writes: an upper-case version 4 UUID.
/// It only has to be the same in both files and unlikely to occur twice.
pub fn identifier(seed: &Path) -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut bytes = [0u8; 16];
    for (i, half) in bytes.chunks_mut(8).enumerate() {
        // `RandomState` is seeded by the system for every instance.
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write(seed.to_string_lossy().as_bytes());
        h.write_usize(i);
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos()));
        half.copy_from_slice(&h.finish().to_le_bytes());
    }
    bytes[6] = (bytes[6] & 0x0F) | 0x40;
    bytes[8] = (bytes[8] & 0x3F) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02X}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

/// The picture a still is made of: the frame as a webview shows it, which of
/// a RAW file is the JPEG it embeds, or its development when it embeds none
/// (Canon's HEIF mode embeds HEVC ones), turned clockwise by `turn` more
/// quarter turns. The one of a RAW file says how it is turned and no more,
/// so it gets what the RAW file records about the shot.
fn picture(frame: &Path, turn: u8) -> Result<Vec<u8>> {
    let shown = match crate::preview::full(frame) {
        Err(Error::NoPreview) if crate::formats::is_raw(frame) => crate::render::matched(frame, 95)?,
        other => other?,
    };
    let shown = turned(shown, turn)?;
    Ok(if crate::formats::is_raw(frame) && shown.starts_with(&[0xFF, 0xD8]) { still::described(shown, frame) } else { shown })
}

/// `picture` (a JPEG, or another picture a webview shows) turned clockwise
/// by `turn` more quarter turns: a JPEG by its orientation alone where it
/// can be, so that nothing else about it changes; anything else is encoded
/// again as a JPEG.
fn turned(picture: Vec<u8>, turn: u8) -> Result<Vec<u8>> {
    use crate::{edit, preview};
    if turn.is_multiple_of(4) {
        return Ok(picture);
    }
    let upright = if picture.starts_with(&[0xFF, 0xD8]) {
        if let Some(out) = edit::reoriented(&picture, edit::turned_orientation(edit::orientation_of(&picture), turn)) {
            return Ok(out);
        }
        preview::decode_upright(&picture)?
    } else {
        image::load_from_memory(&picture)?.to_rgb8()
    };
    preview::encode_jpeg(&edit::turn(upright, turn), 95)
}

/// Whether a burst of this many frames can become a Live Photo.
#[cfg(any(target_vendor = "apple", windows))]
fn enough(frames: &[PathBuf]) -> Result<()> {
    if frames.len() < MIN_FRAMES {
        return Err(Error::Unsupported("a Live Photo needs a burst of at least three frames"));
    }
    if frames.len() > MAX_FRAMES {
        return Err(Error::Unsupported("too many frames for one Live Photo"));
    }
    Ok(())
}

/// Pictures of frames edited while culling, made by the caller: frame `index`
/// upright, turned and cut as it is to be shown, at least `edge` long (0:
/// full size); `None` for a frame shown as its file is.
pub type Edited<'a> = &'a (dyn Fn(usize, u32) -> Option<Result<image::RgbImage>> + Sync);

/// The frame as the movie shows it: `edited` when there is such a picture,
/// otherwise the frame upright and turned clockwise by `turn` more quarter
/// turns; at most [`MOVIE_EDGE`] long.
#[cfg(any(target_vendor = "apple", windows))]
fn frame(path: &Path, turn: u8, edited: Option<Result<image::RgbImage>>) -> Result<image::RgbImage> {
    if let Some(img) = edited {
        return Ok(crate::preview::fit(img?, MOVIE_EDGE));
    }
    let img = match crate::preview::pixels(path, MOVIE_EDGE) {
        Err(Error::NoPreview) if crate::formats::is_raw(path) => {
            crate::preview::fit(crate::preview::decode_upright_at(&crate::render::matched(path, 95)?, MOVIE_EDGE)?, MOVIE_EDGE)
        }
        other => other?,
    };
    Ok(crate::edit::turn(img, turn))
}

/// The size of the movie when `first` is its first frame: the encoder wants even sides.
#[cfg(any(target_vendor = "apple", windows))]
fn movie_size(first: &image::RgbImage) -> Result<(u32, u32)> {
    let (w, h) = (first.width() & !1, first.height() & !1);
    if w < 2 || h < 2 {
        return Err(Error::Malformed);
    }
    Ok((w, h))
}

/// `img` made `size`, which every frame takes from the first.
#[cfg(any(target_vendor = "apple", windows))]
fn sized(img: image::RgbImage, (w, h): (u32, u32)) -> image::RgbImage {
    if (img.width(), img.height()) == (w, h) { img } else { crate::preview::resize_rgb(&img, w, h, crate::preview::ResizeFilter::Bilinear) }
}

/// Makes `count` frames with `make` on a few threads, never far ahead of the
/// one being written, and hands them to `take` in order. A frame that cannot
/// be made, or `take` failing, stops the rest.
#[cfg(any(target_vendor = "apple", windows))]
fn in_order<T: Send>(count: usize, make: impl Fn(usize) -> Result<T> + Sync, mut take: impl FnMut(usize, T) -> Result<()>) -> Result<()> {
    use std::collections::BTreeMap;
    use std::sync::{Condvar, Mutex};
    struct Shared<T> {
        made: BTreeMap<usize, Result<T>>,
        next: usize,
        taken: usize,
        stop: bool,
    }
    let threads = std::thread::available_parallelism().map_or(2, |n| n.get() / 2).clamp(1, 4).min(count.max(1));
    let ahead = threads * 2;
    let shared = Mutex::new(Shared { made: BTreeMap::new(), next: 0, taken: 0, stop: false });
    let changed = Condvar::new();
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| loop {
                let i = {
                    let mut s = shared.lock().unwrap();
                    while !s.stop && s.next < count && s.next >= s.taken + ahead {
                        s = changed.wait(s).unwrap();
                    }
                    if s.stop || s.next >= count {
                        return;
                    }
                    s.next += 1;
                    s.next - 1
                };
                // A frame that panics must still arrive, or the writer would wait for it forever.
                let made = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| make(i))).unwrap_or_else(|_| Err(Error::Decode("a frame could not be made".into())));
                shared.lock().unwrap().made.insert(i, made);
                changed.notify_all();
            });
        }
        let mut written = || {
            for i in 0..count {
                let made = {
                    let mut s = shared.lock().unwrap();
                    loop {
                        if let Some(made) = s.made.remove(&i) {
                            break made;
                        }
                        s = changed.wait(s).unwrap();
                    }
                };
                take(i, made?)?;
                shared.lock().unwrap().taken = i + 1;
                changed.notify_all();
            }
            Ok(())
        };
        let result = written();
        shared.lock().unwrap().stop = true;
        changed.notify_all();
        result
    })
}
/// Has `make` write the still and the movie of `<stem>` at the two paths it
/// is given, then puts them in `dest` and returns where. They are put
/// together in a hidden folder, so that half-written files are never listed,
/// then moved out (the movie first: a movie alone is not listed). Nothing is
/// left behind on failure, and existing files of those names are never
/// replaced.
fn staged(dest: &Path, stem: &str, format: Still, make: impl FnOnce(&Path, &Path) -> Result<()>) -> Result<(PathBuf, PathBuf)> {
    let (still, movie) = (dest.join(format!("{stem}.{}", format.ext())), dest.join(format!("{stem}.MOV")));
    if still.exists() || movie.exists() {
        return Err(Error::Unsupported("a Live Photo of that name already exists"));
    }
    let staging = dest.join(format!(".{stem}.live.partial"));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir(&staging)?;
    let (still_path, movie_path) = (staging.join(format!("{stem}.{}", format.ext())), staging.join(format!("{stem}.MOV")));
    let done = make(&still_path, &movie_path).and_then(|()| Ok(std::fs::rename(&movie_path, &movie)?)).and_then(|()| {
        std::fs::rename(&still_path, &still).inspect_err(|_| {
            let _ = std::fs::remove_file(&movie);
        })?;
        Ok(())
    });
    let _ = std::fs::remove_dir_all(&staging);
    done.map(|()| (still, movie))
}

/// When each frame appears, in seconds from the first, and when the movie ends.
/// `taken` holds the capture times in milliseconds where the files record them.
pub fn timeline(taken: &[Option<i64>]) -> (Vec<f64>, f64) {
    let gaps: Vec<f64> = taken.windows(2).filter_map(|w| Some((w[1]? - w[0]?) as f64 / 1000.0)).filter(|g| *g >= 0.0).collect();
    let mut usual: Vec<f64> = gaps.iter().copied().filter(|g| *g > 0.0).collect();
    usual.sort_by(f64::total_cmp);
    // One pace for the whole movie: the real rate of the burst. Cameras record
    // the time to a hundredth of a second, so single gaps are off by up to that
    // much and only their average is right. Pauses (a full buffer) are left out
    // so that they do not slow everything down.
    let step = usual.get(usual.len() / 2).map_or(DEFAULT_STEP, |median| {
        let steady: Vec<f64> = gaps.iter().copied().filter(|g| *g <= median * 2.0).collect();
        steady.iter().sum::<f64>() / steady.len() as f64
    });
    let step = step.clamp(STEP_RANGE.0, STEP_RANGE.1);
    ((0..taken.len()).map(|i| i as f64 * step).collect(), taken.len() as f64 * step)
}

/// Extension of the package AirDrop uses for a Live Photo between Macs: a
/// folder holding the still, the movie (both with the same name) and
/// `metadata.plist`. Only Apple's own tools know it; anywhere else it is a
/// folder of two files.
pub const BUNDLE_EXT: &str = "pvt";

/// Whether `path` names a Live Photo bundle (by its extension).
pub fn is_bundle(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case(BUNDLE_EXT))
}

/// The still and the movie inside a Live Photo bundle.
pub fn bundle_members(bundle: &Path) -> Option<(PathBuf, PathBuf)> {
    let (mut still, mut movie) = (None, None);
    for entry in std::fs::read_dir(bundle).ok()?.flatten() {
        let p = entry.path();
        if p.file_name().and_then(|n| n.to_str()).is_none_or(|n| n.starts_with('.')) {
            continue;
        }
        if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("mov")) {
            movie = Some(p);
        } else if crate::formats::is_supported(&p) {
            still = Some(p);
        }
    }
    Some((still?, movie?))
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// The first text shaped like a UUID (`8-4-4-4-12` hex digits).
fn uuid_in(data: &[u8]) -> Option<&[u8]> {
    data.windows(36).find(|w| w.iter().enumerate().all(|(i, b)| if matches!(i, 8 | 13 | 18 | 23) { *b == b'-' } else { b.is_ascii_hexdigit() }))
}

/// A movie's index (`moov`), if it has one of a sensible size.
fn index(file: &mut File) -> Result<Option<Vec<u8>>> {
    let length = file.metadata()?.len();
    let mut at = 0u64;
    // Walk the top-level boxes to the index; the media data is skipped unread.
    while at + 8 <= length {
        let mut head = [0u8; 16];
        file.seek(SeekFrom::Start(at))?;
        file.read_exact(&mut head[..8])?;
        let mut size = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as u64;
        let mut header = 8;
        if size == 1 {
            file.read_exact(&mut head[8..])?;
            size = u64::from_be_bytes(head[8..].try_into().unwrap());
            header = 16;
        } else if size == 0 {
            size = length - at;
        }
        if size < header || at + size > length {
            break;
        }
        if &head[4..8] == b"moov" {
            if size > MAX_INDEX {
                break;
            }
            let mut index = vec![0u8; (size - header) as usize];
            file.read_exact(&mut index)?;
            return Ok(Some(index));
        }
        at += size;
    }
    Ok(None)
}

/// The content identifier of a QuickTime movie, if it has one.
pub fn movie_identifier(path: &Path) -> Result<Option<String>> {
    let Some(index) = index(&mut File::open(path)?)? else { return Ok(None) };
    let Some(key) = find(&index, IDENTIFIER_KEY) else { return Ok(None) };
    // The value follows the list of keys.
    Ok(uuid_in(&index[key..]).map(|u| String::from_utf8_lossy(u).into_owned()))
}

/// Whether the still carries this content identifier.
pub fn still_has(path: &Path, identifier: &str) -> Result<bool> {
    let mut head = Vec::new();
    File::open(path)?.take(STILL_HEAD).read_to_end(&mut head)?;
    if find(&head, identifier.as_bytes()).is_some() {
        return Ok(true);
    }
    if (head.len() as u64) < STILL_HEAD {
        return Ok(false);
    }
    // A HEIF may keep its EXIF block anywhere, after the picture too: its index says where.
    let src = crate::io::Src::open(path)?;
    let note = crate::container::parse(&src).maker.and_then(|note| src.read(note.pos, note.len));
    Ok(note.is_some_and(|note| find(&note, identifier.as_bytes()).is_some()))
}

/// The movie that makes `still` a Live Photo: the file of the same name
/// ending in `.mov`, if both carry the same content identifier.
pub fn movie_of(still: &Path, movie: &Path) -> Option<PathBuf> {
    let id = movie_identifier(movie).ok()??;
    still_has(still, &id).ok()?.then(|| movie.to_path_buf())
}

/// Maximum size accepted when extracting an embedded Motion Photo video (128 MiB).
const MAX_MOTION_VIDEO: u64 = 128 << 20;

fn looks_like_mp4(src: &crate::io::Src, offset: u64, len: u64) -> bool {
    if !(24..=MAX_MOTION_VIDEO).contains(&len) || offset.checked_add(len).is_none_or(|end| end > src.len()) {
        return false;
    }
    src.read(offset, 8).is_some_and(|h| {
        let box_sz = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as u64;
        &h[4..8] == b"ftyp" && (12..=len).contains(&box_sz)
    })
}

/// Reads an XML attribute value (`name="val"` or `name='val'`) from `chunk`.
fn xml_attr<'a>(chunk: &'a str, name: &str) -> Option<&'a str> {
    for sep in ["=\"", "='"] {
        let needle = format!("{name}{sep}");
        if let Some(pos) = chunk.find(&needle) {
            let quote = sep.as_bytes()[1] as char;
            return chunk[pos + needle.len()..].split(quote).next();
        }
    }
    None
}

/// Parses Google / Android Motion Photo v2 (`Container:Directory`) and v1
/// (`GCamera:MicroVideoOffset`) XMP metadata and returns `(offset, len)` of
/// the embedded MP4 inside `file_len`, if present.
fn motion_photo_range_from_xmp(xmp: &str, file_len: u64) -> Option<(u64, u64)> {
    // Motion Photo v2 (Android 11+, Pixel, Samsung, Xiaomi, Ultra HDR Motion Photos):
    // Items in Container:Directory are ordered Primary, [GainMap, ...], MotionPhoto, [trailing...].
    // Lengths of items after Primary sum from the end of the file backward.
    if xmp.contains("Container:Directory") || xmp.contains("MotionPhoto") {
        let mut items: Vec<(String, String, u64)> = Vec::new();
        for seg in xmp.split("Container:Item").skip(1) {
            // Stop at the end of this element / tag.
            let body = seg.split("</rdf:li>").next().unwrap_or(seg);
            let mime = xml_attr(body, "Item:Mime").unwrap_or("").to_ascii_lowercase();
            let semantic = xml_attr(body, "Item:Semantic").unwrap_or("").to_string();
            let length = xml_attr(body, "Item:Length").and_then(|v| v.trim().parse::<u64>().ok()).unwrap_or(0);
            if !mime.is_empty() || !semantic.is_empty() {
                items.push((mime, semantic, length));
            }
        }
        // Compute each trailing item's offset counting back from EOF.
        let mut tail = file_len;
        for (mime, semantic, length) in items.iter().rev() {
            if *length == 0 {
                continue;
            }
            let Some(start) = tail.checked_sub(*length) else { break };
            let is_video = mime.starts_with("video/") || semantic.eq_ignore_ascii_case("MotionPhoto") || semantic.eq_ignore_ascii_case("MotionPhotoVideo");
            if is_video {
                return Some((start, *length));
            }
            tail = start;
        }
    }
    // Motion Photo v1 (Google MicroVideo): GCamera:MicroVideo="1" + GCamera:MicroVideoOffset="N"
    if xmp.contains("MicroVideoOffset") {
        let micro = xml_attr(xmp, "GCamera:MicroVideo").or_else(|| xml_attr(xmp, "MicroVideo"));
        if micro.is_none_or(|v| v.trim() == "1" || v.eq_ignore_ascii_case("true")) {
            let off_str = xml_attr(xmp, "GCamera:MicroVideoOffset")
                .or_else(|| xml_attr(xmp, "MicroVideoOffset"))
                .or_else(|| {
                    let s = xmp.find("MicroVideoOffset>")?;
                    let rest = &xmp[s + "MicroVideoOffset>".len()..];
                    rest.split('<').next()
                });
            if let Some(len) = off_str.and_then(|v| v.trim().parse::<u64>().ok()).filter(|&v| v > 24 && v < file_len) {
                return Some((file_len - len, len));
            }
        }
    }
    None
}

/// If `path` is an Android / Samsung Motion Photo (a JPEG with an embedded MP4
/// trailer, or a Samsung HEIC with a top-level `mpvd` box), returns the byte
/// range `(offset, len)` of the embedded MP4 video.
pub fn motion_photo_range(path: &Path) -> Option<(u64, u64)> {
    let is_jpg = crate::formats::is_jpeg(path);
    let is_heif = crate::formats::is_heif(path);
    if !is_jpg && !is_heif {
        return None;
    }
    let src = crate::io::Src::open(path).ok()?;
    let file_len = src.len();
    if file_len < 64 {
        return None;
    }
    if is_heif {
        // Samsung Motion Photo HEIC stores its MP4 inside a top-level `mpvd` box.
        for b in crate::container::boxes(&src, 0, file_len) {
            if &b.kind == b"mpvd" && looks_like_mp4(&src, b.body, b.body_len) {
                return Some((b.body, b.body_len));
            }
        }
        return None;
    }
    // JPEG: inspect XMP packet first (fast header scan, zero image decode).
    if let Some(info) = crate::jpeg::scan(&src, 0) {
        if let Some((xmp_pos, xmp_len)) = info.xmp {
            if xmp_len <= (1 << 20) {
                if let Some(raw) = src.read(xmp_pos, xmp_len) {
                    let xmp = String::from_utf8_lossy(&raw);
                    if let Some((off, len)) = motion_photo_range_from_xmp(&xmp, file_len) {
                        if looks_like_mp4(&src, off, len) {
                            return Some((off, len));
                        }
                    }
                }
            }
        }
    }
    // Samsung legacy JPEG trailer: ends with `SEFT` magic in the last 16 bytes
    // and marks the embedded MP4 with `MotionPhoto_Data`.
    let tail_len = file_len.min(64) as usize;
    let tail = src.read(file_len - tail_len as u64, tail_len)?;
    if find(&tail, b"SEFT").is_some() {
        // Scan backwards in bounded chunks for `MotionPhoto_Data` (at most 32 MiB from EOF).
        let scan_len = file_len.min(32 << 20) as usize;
        let start = file_len - scan_len as u64;
        let data = src.read(start, scan_len)?;
        const MARKER: &[u8] = b"MotionPhoto_Data";
        if let Some(pos) = find(&data, MARKER) {
            let mp4_start = start + (pos + MARKER.len()) as u64;
            // Exclude trailing SEFT metadata directory if present after the MP4 boxes.
            let mut mp4_len = file_len - mp4_start;
            if let Some(sefh) = find(&data[pos + MARKER.len()..], b"SEFH") {
                if sefh >= 24 {
                    mp4_len = sefh as u64;
                }
            }
            if looks_like_mp4(&src, mp4_start, mp4_len) {
                return Some((mp4_start, mp4_len));
            }
        }
    }
    None
}

/// Fast check for Android / Samsung Motion Photos using an already-open `Src` and
/// already-parsed container metadata (`parse_metadata`), avoiding duplicate file opens
/// and skipping the EOF `SEFT` seek on non-Samsung camera JPEGs.
pub fn is_motion_photo_parsed(src: &crate::io::Src, p: &crate::container::Parsed, make: Option<&str>) -> bool {
    let file_len = src.len();
    if file_len < 64 {
        return false;
    }
    match p.format {
        crate::container::Format::Heif => {
            for b in crate::container::boxes(src, 0, file_len) {
                if &b.kind == b"mpvd" && looks_like_mp4(src, b.body, b.body_len) {
                    return true;
                }
            }
            false
        }
        crate::container::Format::Jpeg => {
            if let Some(xmp_region) = p.xmp {
                if xmp_region.len <= (1 << 20) {
                    if let Some(raw) = src.read(xmp_region.pos, xmp_region.len) {
                        let xmp = String::from_utf8_lossy(&raw);
                        if let Some((off, len)) = motion_photo_range_from_xmp(&xmp, file_len) {
                            if looks_like_mp4(src, off, len) {
                                return true;
                            }
                        }
                    }
                }
            }
            // Legacy Samsung `SEFT` trailer requires an EOF seek; skip on non-Samsung cameras
            // (Nikon/Canon/Sony/Fuji/Apple) so scanning thousands of JPEGs over SMB stays fast.
            let check_seft = make.is_none_or(|m| m.to_ascii_lowercase().contains("samsung"));
            if check_seft {
                let tail_len = file_len.min(64) as usize;
                if let Some(tail) = src.read(file_len - tail_len as u64, tail_len) {
                    if find(&tail, b"SEFT").is_some() {
                        let scan_len = file_len.min(32 << 20) as usize;
                        let start = file_len - scan_len as u64;
                        if let Some(data) = src.read(start, scan_len) {
                            const MARKER: &[u8] = b"MotionPhoto_Data";
                            if let Some(pos) = find(&data, MARKER) {
                                let mp4_start = start + (pos + MARKER.len()) as u64;
                                let mut mp4_len = file_len - mp4_start;
                                if let Some(sefh) = find(&data[pos + MARKER.len()..], b"SEFH") {
                                    if sefh >= 24 {
                                        mp4_len = sefh as u64;
                                    }
                                }
                                if looks_like_mp4(src, mp4_start, mp4_len) {
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
            false
        }
        _ => false,
    }
}

/// Extracts the embedded MP4 video bytes from an Android / Samsung Motion Photo.
pub fn extract_motion_photo(path: &Path) -> Result<Vec<u8>> {
    let (offset, len) = motion_photo_range(path).ok_or(Error::NoPreview)?;
    let src = crate::io::Src::open(path)?;
    src.read(offset, len as usize).ok_or(Error::Malformed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_movie_keeps_the_pace_of_the_burst_within_bounds() {
        // Seven frames a second, with one pause.
        let (times, duration) = timeline(&[Some(0), Some(140), Some(280), Some(900), Some(1040)]);
        assert!((times[1] - 0.14).abs() < 1e-9 && (times[4] - 0.56).abs() < 1e-9);
        assert!((duration - 0.7).abs() < 1e-9);
        // Fifteen a second, the times rounded to a hundredth as cameras write them: a second of shooting is a second of movie.
        let shot: Vec<Option<i64>> = (0..16).map(|i| Some((i as f64 * 1000.0 / 15.0 / 10.0).floor() as i64 * 10)).collect();
        assert!((timeline(&shot).0[15] - 1.0).abs() < 0.01);
        // One frame a second would be a slide show.
        assert!((timeline(&[Some(0), Some(1000), Some(2000)]).1 - 0.75).abs() < 1e-9);
        // 120 a second: several frames share a hundredth, and a second is still a second.
        let fast: Vec<Option<i64>> = (0..121).map(|i| Some((i as f64 * 1000.0 / 120.0 / 10.0).floor() as i64 * 10)).collect();
        assert!((timeline(&fast).0[120] - 1.0).abs() < 0.01);
        // No capture times at all.
        assert!((timeline(&[None, None, None]).1 - 0.3).abs() < 1e-9);
    }

    #[test]
    fn identifiers_look_like_uuids_and_differ() {
        let (a, b) = (identifier(Path::new("a.jpg")), identifier(Path::new("a.jpg")));
        assert_eq!(a.len(), 36);
        assert_eq!(a.as_bytes()[14], b'4');
        assert!(a.chars().all(|c| c == '-' || c.is_ascii_digit() || c.is_ascii_uppercase()));
        assert_ne!(a, b);
    }

    #[test]
    fn a_turned_still_keeps_its_picture_where_it_can() {
        use crate::{edit, preview};
        let img = image::RgbImage::from_fn(16, 8, |x, y| image::Rgb([(x * 16) as u8, (y * 32) as u8, 90]));
        let jpeg = preview::encode_jpeg(&img, 95).unwrap();
        // A JPEG is turned by its orientation alone: the picture is not encoded again.
        let once = turned(jpeg.clone(), 1).unwrap();
        assert_eq!(edit::orientation_of(&once), 6);
        assert_eq!(preview::decode_upright(&once).unwrap(), edit::turn(preview::decode_upright(&jpeg).unwrap(), 1));
        // Turned on from there, the turns add up; four are none.
        assert_eq!(edit::orientation_of(&turned(once, 2).unwrap()), 8);
        assert_eq!(turned(jpeg.clone(), 4).unwrap(), jpeg);
        // Anything else becomes a JPEG of the turned picture.
        let mut png = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        assert_eq!(preview::decode_upright(&turned(png, 3).unwrap()).unwrap().dimensions(), (8, 16));
    }

    fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut out = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn a_pair_is_two_files_with_the_same_identifier() {
        let dir = std::env::temp_dir().join(format!("sift-live-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let id = "58813388-F52F-4098-9F81-35A7A9D1CF94";
        let mut index = b"....keys".to_vec();
        index.extend_from_slice(IDENTIFIER_KEY);
        index.extend_from_slice(b"....ilst....data\0\0\0\x01\0\0\0\0");
        index.extend_from_slice(id.as_bytes());
        // The index comes after the media data, as the system writes it.
        let mut movie = boxed(b"ftyp", b"qt  ");
        movie.extend(boxed(b"mdat", &[7u8; 300]));
        movie.extend(boxed(b"moov", &index));
        let (mov, still, other, plain) = (dir.join("a.mov"), dir.join("a.jpg"), dir.join("b.jpg"), dir.join("c.mov"));
        std::fs::write(&mov, &movie).unwrap();
        std::fs::write(&still, [b"\xFF\xD8...Apple iOS...".as_slice(), id.as_bytes()].concat()).unwrap();
        std::fs::write(&other, b"\xFF\xD8 an ordinary picture").unwrap();
        std::fs::write(&plain, [boxed(b"ftyp", b"qt  "), boxed(b"moov", b"....mvhd")].concat()).unwrap();

        assert_eq!(movie_identifier(&mov).unwrap().as_deref(), Some(id));
        assert_eq!(movie_of(&still, &mov), Some(mov.clone()));
        assert_eq!(movie_of(&other, &mov), None);
        // A clip that merely shares the name is not part of the photo.
        assert_eq!(movie_identifier(&plain).unwrap(), None);
        assert_eq!(movie_of(&still, &plain), None);
        // A HEIC still, its EXIF block behind two megabytes of picture.
        let heic = dir.join("a.heic");
        std::fs::write(&heic, crate::container::tests::heif(&[], format!("Apple iOS\0{id}").as_bytes(), 2 << 20)).unwrap();
        assert_eq!(movie_of(&heic, &mov), Some(mov.clone()));
        std::fs::write(&heic, crate::container::tests::heif(&[], b"Apple iOS\0none", 2 << 20)).unwrap();
        assert_eq!(movie_of(&heic, &mov), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_bundle_holds_one_still_and_one_movie() {
        let dir = std::env::temp_dir().join(format!("sift-pvt-{}", std::process::id()));
        let bundle = dir.join("IMG_1_live.pvt");
        std::fs::create_dir_all(&bundle).unwrap();
        for name in ["IMG_1_live.JPG", "IMG_1_live.MOV", "metadata.plist", "._IMG_1_live.JPG"] {
            std::fs::write(bundle.join(name), b"x").unwrap();
        }
        assert!(is_bundle(&bundle) && !is_bundle(&dir));
        assert_eq!(bundle_members(&bundle), Some((bundle.join("IMG_1_live.JPG"), bundle.join("IMG_1_live.MOV"))));
        std::fs::remove_file(bundle.join("IMG_1_live.MOV")).unwrap();
        assert_eq!(bundle_members(&bundle), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn android_and_samsung_motion_photos_are_detected_and_extracted() {
        let dir = std::env::temp_dir().join(format!("sift-motion-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let img = image::RgbImage::from_fn(8, 8, |x, y| image::Rgb([(x * 30) as u8, (y * 30) as u8, 80]));
        let base_jpg = crate::preview::encode_jpeg(&img, 90).unwrap();
        let mut fake_mp4 = boxed(b"ftyp", b"mp42\0\0\0\0mp42isom");
        fake_mp4.extend_from_slice(&boxed(b"mdat", &[0x55u8; 64]));

        let with_xmp = |xmp: &str| {
            let mut body = crate::jpeg::XMP_HEADER.to_vec();
            body.extend_from_slice(xmp.as_bytes());
            let mut seg = vec![0xFF, 0xE1];
            seg.extend_from_slice(&((body.len() + 2) as u16).to_be_bytes());
            seg.extend_from_slice(&body);
            let mut out = base_jpg[..2].to_vec();
            out.extend_from_slice(&seg);
            out.extend_from_slice(&base_jpg[2..]);
            out.extend_from_slice(&fake_mp4);
            out
        };

        // 1. Motion Photo v2 (Container:Directory)
        let xmp_v2 = format!(
            "<x:xmpmeta><rdf:RDF><rdf:Description Camera:MotionPhoto=\"1\"><Container:Directory><rdf:Seq>\
             <rdf:li><Container:Item Item:Mime=\"image/jpeg\" Item:Semantic=\"Primary\"/></rdf:li>\
             <rdf:li><Container:Item Item:Mime=\"video/mp4\" Item:Semantic=\"MotionPhoto\" Item:Length=\"{}\"/></rdf:li>\
             </rdf:Seq></Container:Directory></rdf:Description></rdf:RDF></x:xmpmeta>",
            fake_mp4.len()
        );
        let p_v2 = dir.join("pixel_v2.jpg");
        std::fs::write(&p_v2, with_xmp(&xmp_v2)).unwrap();
        assert_eq!(extract_motion_photo(&p_v2).unwrap(), fake_mp4);

        // 2. Motion Photo v1 (MicroVideoOffset)
        let xmp_v1 = format!(
            "<x:xmpmeta><rdf:RDF><rdf:Description GCamera:MicroVideo=\"1\" GCamera:MicroVideoOffset=\"{}\"/></rdf:RDF></x:xmpmeta>",
            fake_mp4.len()
        );
        let p_v1 = dir.join("pixel_v1.jpg");
        std::fs::write(&p_v1, with_xmp(&xmp_v1)).unwrap();
        assert_eq!(extract_motion_photo(&p_v1).unwrap(), fake_mp4);

        // 3. Samsung legacy SEFT + MotionPhoto_Data
        let mut sam_jpg = base_jpg.clone();
        sam_jpg.extend_from_slice(b"MotionPhoto_Data");
        sam_jpg.extend_from_slice(&fake_mp4);
        sam_jpg.extend_from_slice(b"SEFH\0\0\0\0SEFT");
        let p_sam = dir.join("samsung.jpg");
        std::fs::write(&p_sam, &sam_jpg).unwrap();
        assert_eq!(extract_motion_photo(&p_sam).unwrap(), fake_mp4);

        // 4. Samsung HEIC with top-level `mpvd` box
        let mut sam_heic = crate::container::tests::heif(&[], b"", 16);
        sam_heic.extend_from_slice(&boxed(b"mpvd", &fake_mp4));
        let p_heic = dir.join("samsung.heic");
        std::fs::write(&p_heic, &sam_heic).unwrap();
        assert_eq!(extract_motion_photo(&p_heic).unwrap(), fake_mp4);

        // 5. Ordinary JPEG has no motion photo
        let p_plain = dir.join("plain.jpg");
        std::fs::write(&p_plain, &base_jpg).unwrap();
        assert_eq!(motion_photo_range(&p_plain), None);

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
