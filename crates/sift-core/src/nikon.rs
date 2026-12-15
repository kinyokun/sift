//! Nikon's own NEF renderer (the NEF/NRW Image SDK, the engine behind
//! NX Studio) as an optional rendering backend. It is the only way to get
//! exactly the colours the camera would have produced for a Picture Control.
//!
//! Nothing of the SDK is in this repository. Official builds ship Nikon's
//! libraries together with `sift-nikon`, a small separate program that drives
//! them; its source is not public, because the SDK's interface is
//! confidential under Nikon's licence (see NOTICE). Builds from this
//! repository alone simply have no such engine and fall back to
//! approximating NP3 looks.
//!
//! [`Engine`] starts that program and talks to it over a loopback socket.
//! Everything said on that socket is defined here: one tab-separated line
//! per request,
//!
//! ```text
//! source\t<key>\t<length>\n<length bytes>      a NEF to develop from memory
//! render\t<max edge>\t<base>\t<48 or 49 values>\t<key or ->\t<path>\n
//! quit\n
//! ```
//!
//! (the helper opens with `ready\t<megabytes of memory in the machine>[\tev]\n`)
//! and for each `render` either `ok\t<width>\t<height>\t<0|1>\n` followed by
//! width x height RGB bytes (the flag says the picture was developed from
//! the bytes sent as `<key>`), or `err\t<why>\n`. A `<why>` that starts with
//! `unsupported: ` means the photo cannot be developed with that Picture
//! Control at all (one its camera did not have); [`Engine::render`] then fails
//! with [`Error::Unsupported`], and the look is approximated instead.
//!
//! macOS and 64-bit Windows are supported.

use crate::curve::{Curve, NIKON_RECORD};
use crate::{Error, Result};
use image::RgbImage;
use std::path::{Path, PathBuf};

/// The Picture Control a look starts from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Base {
    /// Whatever the camera recorded in the file.
    AsShot,
    Standard,
    Neutral,
    Vivid,
    Monochrome,
    Portrait,
    Landscape,
    FlexibleColor,
    /// The camera's Auto: Standard with contrast, saturation and sharpening
    /// chosen for each picture.
    Auto,
}

impl Base {
    /// The name the helper knows it by.
    fn name(self) -> &'static str {
        match self {
            Base::AsShot => "as-shot",
            Base::Standard => "standard",
            Base::Neutral => "neutral",
            Base::Vivid => "vivid",
            Base::Monochrome => "monochrome",
            Base::Portrait => "portrait",
            Base::Landscape => "landscape",
            Base::FlexibleColor => "flexible-color",
            Base::Auto => "auto",
        }
    }
}

const FLEXIBLE_VALUES: usize = 41;

/// How the helper starts the answer to a render the photo cannot take.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
const UNSUPPORTED: &str = "unsupported: ";

/// How a NEF should be developed. `NaN` in a slider keeps the value recorded
/// by the camera.
#[derive(Clone, Debug)]
pub struct Recipe {
    /// Picture Control to develop with; [`Base::AsShot`] keeps the camera's.
    pub base: Base,
    /// Contrast, brightness, saturation, hue of classic Picture Controls.
    pub classic: [f64; 4],
    /// Sharpening, mid-range sharpening, clarity.
    pub detail: [f64; 3],
    /// Flexible Color: contrast, highlights, shadows, white level, black
    /// level, saturation, colour blender (8 bands of hue/chroma/brightness),
    /// colour grading (highlights, mid-tones, shadows of hue/chroma/
    /// brightness), blending, balance.
    pub flexible: [f64; FLEXIBLE_VALUES],
    /// An NP3 file to develop "as shot": its settings, custom tone curve
    /// included, are written over the ones the camera recorded in an
    /// in-memory copy of the NEF (see [`record_look`]), and the engine is
    /// given that copy. The fields above are the fallback for files that
    /// cannot take it.
    pub recorded: Option<Vec<u8>>,
    /// Relative linear RAW exposure compensation in EV (`-5.0..=+5.0`, `0.0` = as shot).
    pub ev: f64,
    /// A tone curve, developed as the Picture Control's custom curve (see
    /// [`with_curve`]): of [`Recipe::recorded`], or of what the camera
    /// recorded when there is none (Standard's for [`Base::Standard`]).
    pub curve: Option<Curve>,
}

/// What [`Engine::render`] produced.
pub struct Rendered {
    pub image: RgbImage,
    /// The look was developed from [`Recipe::recorded`], so its tone curve
    /// is already in the picture.
    pub recorded: bool,
}

impl Recipe {
    /// A Picture Control with every slider as the camera recorded it.
    pub fn base(base: Base) -> Recipe {
        Recipe { base, classic: [f64::NAN; 4], detail: [f64::NAN; 3], flexible: [0.0; FLEXIBLE_VALUES], recorded: None, ev: 0.0, curve: None }
    }

    /// `<base>\t<values>` of a render request. Includes the trailing EV value when `with_ev` is set.
    #[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
    fn encode(&self, with_ev: bool) -> String {
        let mut values: Vec<String> = self.classic.iter().chain(&self.detail).chain(&self.flexible).map(|v| v.to_string()).collect();
        if with_ev {
            let ev = if self.ev.is_finite() { self.ev.clamp(-5.0, 5.0) } else { 0.0 };
            values.push(ev.to_string());
        }
        format!("{}\t{}", self.base.name(), values.join(","))
    }
}

/// True for the files the SDK can develop.
pub fn handles(path: &Path) -> bool {
    matches!(crate::formats::ext_of(path).as_str(), "nef" | "nrw")
}

/// Whether Nikon's engine exists for this platform at all.
pub const SUPPORTED: bool = cfg!(any(target_os = "macos", all(windows, target_arch = "x86_64")));

/// Client for the helper program. A render asked for while one is running
/// (the look wall asks for two tiles at a time) goes to a second helper:
/// two of them develop about one and a half times as many pictures as one
/// in the same time, and a third makes all of them slower.
pub struct Engine {
    root: PathBuf,
    #[cfg(any(target_os = "macos", windows))]
    pool: client::Pool,
}

impl Engine {
    /// Whether the engine is in place under `root`.
    pub fn installed(root: &Path) -> bool {
        SUPPORTED && root.join(HELPER).is_file()
    }

    /// Where this build keeps the engine, if it ships one: on macOS the
    /// application bundle itself, on Windows the `nikon` folder next to the
    /// executable. `SIFT_NIKON_ROOT` points somewhere else during development.
    pub fn bundled() -> Option<PathBuf> {
        let root = match std::env::var_os("SIFT_NIKON_ROOT") {
            Some(root) => PathBuf::from(root),
            None => {
                let exe = std::env::current_exe().ok()?;
                // <bundle>/Contents/MacOS/<exe>, or <folder>\<exe>.
                if cfg!(target_os = "macos") { exe.ancestors().nth(3)?.to_path_buf() } else { exe.parent()?.join("nikon") }
            }
        };
        Engine::installed(&root).then_some(root)
    }

    pub fn new(root: PathBuf) -> Engine {
        Engine {
            root,
            #[cfg(any(target_os = "macos", windows))]
            pool: client::Pool::default(),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Develops `nef` upright, scaled so its long edge is at most `max_edge`
    /// (0: full size).
    pub fn render(&self, nef: &Path, recipe: &Recipe, max_edge: u32) -> Result<Rendered> {
        #[cfg(any(target_os = "macos", windows))]
        {
            // A helper that died (or a first failure) gets one fresh start.
            for attempt in 0..2 {
                let mut lease = self.pool.lease(nef);
                if lease.helper.is_none() {
                    lease.helper = Some(self.pool.start(&self.root)?);
                }
                match lease.helper.as_mut().unwrap().render(&self.pool, nef, recipe, max_edge) {
                    Err(client::Failure::Broken(e)) => {
                        lease.helper = None;
                        if attempt == 1 {
                            return Err(Error::Decode(format!("Nikon SDK helper stopped: {e}")));
                        }
                    }
                    Err(client::Failure::Refused(e)) if e.starts_with(UNSUPPORTED) => return Err(Error::Unsupported("the photo's camera has no such Picture Control")),
                    Err(client::Failure::Refused(e)) => return Err(Error::Decode(format!("Nikon SDK: {e}"))),
                    Ok(img) => return Ok(img),
                }
            }
            unreachable!()
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        {
            let _ = (nef, recipe, max_edge);
            Err(Error::Unsupported("the Nikon SDK is only available on macOS and Windows"))
        }
    }

    /// Lets go of `photos`: a helper keeps the photo it developed last open,
    /// and Windows does not move or delete a file that is. The helper starts
    /// again when it is next needed.
    pub fn release(&self, photos: &[PathBuf]) {
        #[cfg(any(target_os = "macos", windows))]
        self.pool.release(photos);
        #[cfg(not(any(target_os = "macos", windows)))]
        let _ = photos;
    }

    /// Starts the helper and lets the SDK initialise; fails if it cannot.
    pub fn check(&self) -> Result<()> {
        #[cfg(any(target_os = "macos", windows))]
        {
            let mut lease = self.pool.lease(Path::new(""));
            if lease.helper.is_none() {
                lease.helper = Some(self.pool.start(&self.root)?);
            }
            Ok(())
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        Err(Error::Unsupported("the Nikon SDK is only available on macOS and Windows"))
    }
}

/// Where a file keeps its Picture Control: positions of the three MakerNote
/// values (see [`record_look`]) and the byte order they are in.
struct Recorded {
    /// PictureControlData (0x0023), at least 100 bytes of version "03".
    control: usize,
    /// The Flexible Color settings (0x005C), on cameras that have them.
    flexible: Option<usize>,
    /// The tone curve (0x008C): position and length.
    curve: (usize, usize),
    le: bool,
}

/// Finds the Picture Control in the bytes of a NEF, or of a JPEG from the
/// camera (whose Exif block is the same TIFF structure).
fn locate(file: &[u8]) -> std::result::Result<Recorded, &'static str> {
    let u16_at = |o: usize, le: bool| file.get(o..o + 2).map(|v| if le { u16::from_le_bytes([v[0], v[1]]) } else { u16::from_be_bytes([v[0], v[1]]) });
    let u32_at = |o: usize, le: bool| file.get(o..o + 4).map(|v| if le { u32::from_le_bytes(v.try_into().unwrap()) } else { u32::from_be_bytes(v.try_into().unwrap()) });
    // (position of the value, its length in bytes) of `tag` in the IFD at `ifd`.
    let find = |tiff: usize, ifd: usize, le: bool, tag: u16| -> Option<(usize, usize)> {
        let n = u16_at(ifd, le)? as usize;
        (0..n).map(|i| ifd + 2 + i * 12).find(|&e| u16_at(e, le) == Some(tag)).and_then(|e| {
            let len = crate::tiff::type_size(u16_at(e + 2, le)?).checked_mul(u32_at(e + 4, le)? as usize)?;
            let at = if len <= 4 { e + 8 } else { tiff.checked_add(u32_at(e + 8, le)? as usize)? };
            (at.checked_add(len)? <= file.len()).then_some((at, len))
        })
    };
    let order = |at: usize| match file.get(at..at + 2) {
        Some(b"II") => Some(true),
        Some(b"MM") => Some(false),
        _ => None,
    };
    // A JPEG keeps the TIFF in its "Exif" segment.
    let tiff = if file.starts_with(&[0xff, 0xd8]) {
        let mut pos = 2;
        loop {
            let (Some(&[0xff, marker]), Some(len)) = (file.get(pos..pos + 2).map(|m| <&[u8; 2]>::try_from(m).unwrap()), u16_at(pos + 2, false)) else { return Err("no Nikon MakerNote") };
            if marker == 0xe1 && file.get(pos + 4..pos + 10) == Some(b"Exif\0\0") {
                break pos + 10;
            }
            if marker == 0xda || len < 2 {
                return Err("no Nikon MakerNote");
            }
            pos += 2 + len as usize;
        }
    } else {
        0
    };
    // IFD0 -> Exif IFD -> MakerNote ("Nikon\0", version, then a TIFF of its own).
    let (note, le) = (|| {
        let le = order(tiff)?;
        let (exif, _) = find(tiff, tiff + u32_at(tiff + 4, le)? as usize, le, crate::tiff::T_EXIF_IFD)?;
        let (note, len) = find(tiff, tiff + u32_at(exif, le)? as usize, le, crate::tiff::T_MAKERNOTE)?;
        (len > 18 && file[note..].starts_with(b"Nikon\0")).then_some(())?;
        Some((note + 10, order(note + 10)?))
    })()
    .ok_or("no Nikon MakerNote")?;
    let ifd = note + u32_at(note + 4, le).ok_or("no Nikon MakerNote")? as usize;
    let value = |tag: u16, min: usize| find(note, ifd, le, tag).filter(|v| v.1 >= min);
    let (control, _) = value(0x0023, 100).filter(|v| file[v.0..].starts_with(b"03")).ok_or("the camera's Picture Control data is of another kind")?;
    let curve = value(0x008c, 2).ok_or("no tone curve in the file")?;
    Ok(Recorded { control, flexible: value(0x005c, 72).map(|v| v.0), curve, le })
}

/// The Picture Control recorded in `file` (the bytes of a NEF or of a JPEG
/// from the camera) as an NP3 file: the inverse of [`record_look`], so a
/// recipe that only exists in a photo can be used on other photos.
pub fn recorded_look(file: &[u8]) -> Result<Vec<u8>> {
    let at = locate(file).map_err(|what| Error::Decode(format!("cannot read the Picture Control: {what}")))?;
    let c = &file[at.control..at.control + 100];
    let mut out = b"NCP\0".to_vec();
    let mut rec = |tag: u32, value: &[u8]| {
        out.extend_from_slice(&tag.to_be_bytes());
        out.extend_from_slice(&(value.len() as u32).to_be_bytes());
        out.extend_from_slice(value);
    };
    rec(0x100, &c[4..8]);
    rec(0x200, &c[8..28]);
    rec(0x300, &if at.le { [c[49], c[48]] } else { [c[48], c[49]] });
    rec(0x400, &[0, 0]);
    rec(0x500, &c[53..55]);
    rec(0x600, &c[57..59]);
    rec(0x700, &c[61..63]);
    for (i, tag) in [0x800, 0x900, 0xa00, 0xb00].into_iter().enumerate() {
        rec(tag, &c[63 + i * 2..65 + i * 2]);
    }
    rec(0xc00, &[c[71], 0]);
    rec(0xd00, &[c[72], 0]);
    rec(0xe00, &c[73..75]);
    for (i, tag) in [0xf00, 0x1000, 0x1100, 0x1200, 0x1300].into_iter().enumerate() {
        rec(tag, &c[90 + i * 2..92 + i * 2]);
    }
    rec(0x1400, &[0xff, 1]);
    rec(0x1500, &c[55..57]);
    rec(0x1600, &c[59..61]);
    rec(0x1700, &c[75..77]);
    rec(0x1800, &c[77..79]);
    // Cameras without Flexible Color leave these out; an NP3 has them "not set".
    let mut unset = [0xffu8; 72];
    for pair in unset[12..24].chunks_mut(2) {
        pair[1] = 1;
    }
    unset[48..52].copy_from_slice(&[1, 1, 1, 0]);
    unset[64..72].copy_from_slice(&[1, 1, 1, 0, 0xff, 1, 0xff, 1]);
    let f = at.flexible.map_or(&unset[..], |f| &file[f..f + 72]);
    for (i, tag) in [0x1900, 0x1a00, 0x1b00, 0x1c00, 0x1d00, 0x1e00].into_iter().enumerate() {
        rec(tag, &f[12 + i * 2..14 + i * 2]);
    }
    rec(0x1f00, &f[24..52]);
    let mut grading: [u8; 20] = f[52..72].try_into().unwrap();
    if at.le && at.flexible.is_some() {
        for zone in 0..3 {
            grading.swap(zone * 4, zone * 4 + 1);
        }
    }
    rec(0x2000, &grading);
    let curve = &file[at.curve.0..at.curve.0 + at.curve.1];
    if curve.len() > 2 && curve[2..].iter().any(|&b| b != 0) {
        rec(2, curve);
    }
    out.extend_from_slice(&[0; 4]);
    Ok(out)
}

/// Rewrites the Picture Control recorded in `nef` (the bytes of a NEF file,
/// never the file itself) with the one in the NP3 file `np3`, so that
/// developing it "as shot" gives that look, custom tone curve included.
///
/// The camera keeps a Picture Control in three MakerNote values whose bytes
/// are the NP3 records one after another: PictureControlData (0x0023),
/// the Flexible Color settings (0x005C) and the tone curve (0x008C). They
/// have fixed sizes, so nothing in the file moves. Layout checked against
/// Z f files shot with custom Flexible Color recipes: recording a recipe in
/// a file shot with another gives the same picture as handing the SDK its
/// settings, and recording a file's own recipe changes nothing.
pub fn record_look(nef: &mut [u8], np3: &[u8]) -> Result<()> {
    let bad = |what: &str| Error::Decode(format!("cannot record a Picture Control: {what}"));
    if np3.len() < 12 || !np3.starts_with(b"NCP") {
        return Err(bad("not an NP3 file"));
    }
    // NP3: (tag u32, length u32, value) records, big-endian, after "NCP\0".
    let mut records = std::collections::HashMap::new();
    let mut pos = 4;
    while pos + 8 <= np3.len() {
        let word = |o: usize| u32::from_be_bytes(np3[o..o + 4].try_into().unwrap());
        let (tag, len) = (word(pos), word(pos + 4) as usize);
        if tag == 0 || pos + 8 + len > np3.len() {
            break;
        }
        records.insert(tag, &np3[pos + 8..pos + 8 + len]);
        pos += 8 + len;
    }
    let base = records.get(&0x300).filter(|v| v.len() >= 2).map(|v| u16::from_be_bytes([v[0], v[1]])).ok_or_else(|| bad("no base Picture Control"))?;
    let base_name: &[u8] = match base {
        0x0020 => b"FLEXIBLE COLOR",
        0x0001 => b"STANDARD",
        0x03c2 => b"NEUTRAL",
        0x00c3 => b"VIVID",
        0x064d => b"MONOCHROME",
        0x0486 => b"PORTRAIT",
        0x04c7 => b"LANDSCAPE",
        0x02cf => b"AUTO",
        _ => return Err(bad("unknown base Picture Control")),
    };

    let at = locate(nef).map_err(bad)?;
    let (control, flexible, (curve, curve_len), le) = (at.control, at.flexible, at.curve, at.le);
    let new_curve = records.get(&2).copied();
    if flexible.is_none() && base == 0x0020 {
        return Err(bad("the camera has no Flexible Color"));
    }
    if new_curve.is_some_and(|c| c.len() != curve_len) {
        return Err(bad("the tone curve has another size"));
    }

    // A record's bytes, or the camera's "not set" when the NP3 leaves it out.
    let mut put = |at: usize, tag: u32, len: usize, unset: &[u8]| {
        let v = records.get(&tag).filter(|v| v.len() >= len).map_or(unset, |v| &v[..len]);
        nef[at..at + len].copy_from_slice(&v[..len]);
    };
    let c = control;
    put(c + 8, 0x200, 20, &[0; 20]);
    put(c + 53, 0x500, 2, &[0xff, 1]);
    put(c + 55, 0x1500, 2, &[0xff, 10]);
    for (i, tag) in [0x600, 0x1600, 0x700, 0x800, 0x900, 0xa00, 0xb00].into_iter().enumerate() {
        put(c + 57 + i * 2, tag, 2, &[0xff, 4]);
    }
    put(c + 71, 0xc00, 1, &[0xff]);
    put(c + 72, 0xd00, 1, &[0xff]);
    put(c + 73, 0xe00, 2, &[0xff, 4]);
    put(c + 75, 0x1700, 2, &[0xff, 4]);
    put(c + 77, 0x1800, 2, &[0xff, 4]);
    for (i, tag) in [0xf00, 0x1000, 0x1100, 0x1200, 0x1300].into_iter().enumerate() {
        put(c + 90 + i * 2, tag, 2, &[0xff, 1]);
    }
    if let Some(f) = flexible {
        for (i, tag) in [0x1900, 0x1a00, 0x1b00, 0x1c00, 0x1d00, 0x1e00].into_iter().enumerate() {
            put(f + 12 + i * 2, tag, 2, &[0xff, 1]);
        }
        let mut blender = [0xff; 28];
        blender[24..].copy_from_slice(&[1, 1, 1, 0]);
        put(f + 24, 0x1f00, 28, &blender);
        let mut grading = [0xff; 20];
        grading[12..].copy_from_slice(&[1, 1, 1, 0, 0xff, 1, 0xff, 1]);
        put(f + 52, 0x2000, 20, &grading);
        if le {
            // The three grading hues are 16-bit numbers in the file's byte order.
            for zone in 0..3 {
                nef.swap(f + 52 + zone * 4, f + 53 + zone * 4);
            }
        }
    }
    nef[c + 28..c + 48].fill(0);
    nef[c + 28..c + 28 + base_name.len()].copy_from_slice(base_name);
    let id = if le { base.to_le_bytes() } else { base.to_be_bytes() };
    nef[c + 48..c + 50].copy_from_slice(&id);
    // Both bytes are 1 in files shot with a Flexible Color recipe, 0 with a built-in control.
    nef[c + 50] = 1;
    nef[c + 89] = (base == 0x0020) as u8;
    match new_curve {
        // The SDK develops from the control points at the start of the record
        // and ignores the 257 samples after them.
        Some(v) => nef[curve..curve + curve_len].copy_from_slice(v),
        None => nef[curve + 2..curve + curve_len].fill(0),
    }
    Ok(())
}

/// The NP3 file `np3` with `curve` as its custom tone curve, so that
/// [`record_look`] has the SDK develop it. A curve already in the look comes
/// first and `curve` after it, as one curve. With `standard`, or when the
/// look is Auto (whose curve the camera picks for each picture), the look
/// becomes Standard with its usual sliders.
///
/// Like Picture Control Utility, the SDK only develops a custom curve when
/// the sliders the curve stands in for are marked as not set: contrast and
/// brightness of a classic Picture Control, and contrast, highlights,
/// shadows, white and black level of Flexible Color. Their values are lost
/// with the curve.
pub fn with_curve(np3: &[u8], curve: &Curve, standard: bool) -> Result<Vec<u8>> {
    let bad = |what: &str| Error::Decode(format!("cannot add a tone curve: {what}"));
    if np3.len() < 12 || !np3.starts_with(b"NCP") {
        return Err(bad("not an NP3 file"));
    }
    let mut records: Vec<(u32, Vec<u8>)> = Vec::new();
    let mut pos = 4;
    while pos + 8 <= np3.len() {
        let word = |o: usize| u32::from_be_bytes(np3[o..o + 4].try_into().unwrap());
        let (tag, len) = (word(pos), word(pos + 4) as usize);
        if tag == 0 || pos + 8 + len > np3.len() {
            break;
        }
        records.push((tag, np3[pos + 8..pos + 8 + len].to_vec()));
        pos += 8 + len;
    }
    fn set(records: &mut Vec<(u32, Vec<u8>)>, tag: u32, value: &[u8]) {
        match records.iter_mut().find(|r| r.0 == tag) {
            Some(r) => r.1 = value.to_vec(),
            None => records.push((tag, value.to_vec())),
        }
    }
    let base = records.iter().find(|r| r.0 == 0x300 && r.1.len() >= 2).map(|r| u16::from_be_bytes([r.1[0], r.1[1]])).ok_or_else(|| bad("no base Picture Control"))?;
    let base = if standard || base == 0x02cf {
        set(&mut records, 0x100, b"0310");
        set(&mut records, 0x300, &[0, 1]);
        for (tag, value) in [(0xa00, [0x80, 4]), (0xb00, [0x80, 4]), (0x600, [0x8c, 4]), (0x1600, [0x88, 4]), (0x700, [0x84, 4]), (0x1700, [0xff, 4]), (0x1800, [0xff, 4])] {
            set(&mut records, tag, &value);
        }
        for tag in [0xf00, 0x1000, 0x1100, 0x1200, 0x1300] {
            set(&mut records, tag, &[0xff, 1]);
        }
        0x0001
    } else {
        base
    };
    if base == 0x0020 {
        for tag in [0x1900, 0x1a00, 0x1b00, 0x1c00, 0x1d00] {
            set(&mut records, tag, &[1, 1]);
        }
    } else {
        set(&mut records, 0x800, &[1, 4]);
        set(&mut records, 0x900, &[1, 4]);
    }
    // The look's own curve, from its samples (what NX Studio also writes).
    let own = records.iter().find(|r| r.0 == 2 && r.1.len() == NIKON_RECORD && r.1[8] >= 2).map(|r| {
        let s: Vec<f64> = r.1[64..].chunks(2).map(|c| u16::from_be_bytes([c[0], c[1]]) as f64 / 32767.0 * 255.0).collect();
        move |x: f64| {
            let p = (x / 255.0 * 256.0).clamp(0.0, 256.0);
            let i = (p as usize).min(255);
            s[i] + (s[i + 1] - s[i]) * (p - i as f64)
        }
    });
    let curve = match own {
        Some(first) => curve.after(first),
        None => curve.clone(),
    };
    set(&mut records, 2, &curve.nikon_record());
    let mut out = b"NCP\0".to_vec();
    for (tag, value) in &records {
        out.extend_from_slice(&tag.to_be_bytes());
        out.extend_from_slice(&(value.len() as u32).to_be_bytes());
        out.extend_from_slice(value);
    }
    out.extend_from_slice(&[0; 4]);
    Ok(out)
}

/// The helper program, relative to the root (see [`Engine::bundled`]). The
/// SDK looks for its own files around the program that loads it, so on macOS
/// it sits where a bundle's executables do.
#[cfg(target_os = "macos")]
const HELPER: &str = "Contents/MacOS/sift-nikon";
#[cfg(windows)]
const HELPER: &str = "sift-nikon.exe";
#[cfg(not(any(target_os = "macos", windows)))]
const HELPER: &str = "sift-nikon";

#[cfg(any(target_os = "macos", windows))]
mod client {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::process::{Child, Command, Stdio};
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::{Duration, Instant};

    pub enum Failure {
        /// The helper is gone or out of step; restart it.
        Broken(String),
        /// The SDK answered with an error for this request.
        Refused(String),
    }

    pub struct Helper {
        child: Child,
        out: TcpStream,
        answers: BufReader<TcpStream>,
        /// Megabytes of memory in the machine, as the helper reports it.
        memory: u64,
        /// True when the helper advertised RAW exposure compensation support in its `ready` line.
        supports_ev: bool,
        /// The photo it developed last and still has open.
        photo: Option<PathBuf>,
        /// Key of the bytes the helper holds.
        sent: Option<u64>,
    }

    struct Source {
        path: PathBuf,
        stamp: Option<(u64, std::time::SystemTime)>,
        bytes: Vec<u8>,
    }

    /// The helpers that are running, and the ones waiting for work.
    #[derive(Default)]
    pub struct Pool {
        helpers: Mutex<Helpers>,
        freed: Condvar,
        /// The file last read, so that trying one look after another on a
        /// photo reads it (often from a network share) only once, whichever
        /// helper develops it.
        file: Mutex<Option<Arc<Source>>>,
    }

    #[derive(Default)]
    struct Helpers {
        /// Longest idle first.
        idle: Vec<Helper>,
        busy: usize,
        /// The machine has room for two.
        two: bool,
    }

    /// A helper taken out of the pool for one request; `None` asks the
    /// holder to start one (or says the one it had is gone).
    pub struct Lease<'a> {
        pool: &'a Pool,
        pub helper: Option<Helper>,
    }

    /// A second helper needs cores of its own and this much memory in the
    /// machine, in megabytes: each takes 1 to 1.6 GB for a 45-megapixel file.
    const CORES_FOR_TWO: usize = 8;
    const MEMORY_FOR_TWO: u64 = 12 * 1024;

    impl Pool {
        /// Starts a helper; what it says about the machine decides whether
        /// a second one may run beside it.
        pub fn start(&self, root: &Path) -> Result<Helper> {
            let helper = Helper::start(root)?;
            let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
            if cores >= CORES_FOR_TWO && helper.memory >= MEMORY_FOR_TWO {
                self.helpers.lock().unwrap().two = true;
            }
            Ok(helper)
        }

        /// Waits for a free helper, preferably the one that has `nef` open:
        /// it develops the next look without decoding the photo again.
        pub fn lease(&self, nef: &Path) -> Lease<'_> {
            let mut helpers = self.helpers.lock().unwrap();
            loop {
                let at = helpers.idle.iter().position(|h| h.photo.as_deref() == Some(nef)).or((!helpers.idle.is_empty()).then_some(0));
                if at.is_some() || helpers.busy < 1 + helpers.two as usize {
                    helpers.busy += 1;
                    return Lease { pool: self, helper: at.map(|i| helpers.idle.remove(i)) };
                }
                helpers = self.freed.wait(helpers).unwrap();
            }
        }
    }

    impl Pool {
        /// Stops the idle helpers that have one of `photos` open.
        pub fn release(&self, photos: &[PathBuf]) {
            self.helpers.lock().unwrap().idle.retain(|h| !h.photo.as_ref().is_some_and(|open| photos.contains(open)));
        }
    }

    impl Drop for Lease<'_> {
        fn drop(&mut self) {
            let mut helpers = self.pool.helpers.lock().unwrap();
            helpers.busy -= 1;
            helpers.idle.extend(self.helper.take());
            self.pool.freed.notify_one();
        }
    }

    /// How long the helper may take to connect, and then to load the SDK.
    const CONNECT: Duration = Duration::from_secs(20);
    const START: Duration = Duration::from_secs(120);

    impl Helper {
        fn start(root: &Path) -> Result<Helper> {
            let exe = root.join(HELPER);
            // The helper connects back to this socket and proves it is ours
            // with a token only it was told.
            let listener = TcpListener::bind(("127.0.0.1", 0))?;
            let token = {
                use std::hash::{BuildHasher, Hasher};
                let word = || std::collections::hash_map::RandomState::new().build_hasher().finish();
                format!("{:016x}{:016x}", word(), word())
            };
            let mut command = Command::new(&exe);
            command.arg(root).arg(listener.local_addr()?.port().to_string()).arg(&token);
            // The SDK prints to stdout; nobody reads it.
            command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                command.creation_flags(CREATE_NO_WINDOW);
            }
            let mut child = command.spawn()?;
            let started = (|| -> std::result::Result<(TcpStream, BufReader<TcpStream>, u64, bool), String> {
                listener.set_nonblocking(true).map_err(|e| e.to_string())?;
                let begun = Instant::now();
                let (out, mut answers) = loop {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            stream.set_nonblocking(false).map_err(|e| e.to_string())?;
                            stream.set_read_timeout(Some(START)).map_err(|e| e.to_string())?;
                            let mut answers = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
                            let mut hello = String::new();
                            // Anything else on this machine that found the port is turned away.
                            if answers.read_line(&mut hello).is_ok() && hello.trim_end() == token {
                                break (stream, answers);
                            }
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            if child.try_wait().ok().flatten().is_some() {
                                return Err("the helper exited at once".into());
                            }
                            if begun.elapsed() > CONNECT {
                                return Err("the helper did not answer".into());
                            }
                            std::thread::sleep(Duration::from_millis(15));
                        }
                        Err(e) => return Err(e.to_string()),
                    }
                };
                let mut line = String::new();
                answers.read_line(&mut line).map_err(|e| e.to_string())?;
                let mut words = line.trim().split('\t');
                if words.next() != Some("ready") {
                    return Err(line.trim().strip_prefix("err\t").unwrap_or("no answer").to_string());
                }
                let memory = words.next().and_then(|mb| mb.parse().ok()).unwrap_or(0);
                let supports_ev = words.any(|cap| cap.split(',').any(|c| c == "ev"));
                // A full-size render takes as long as it takes.
                out.set_read_timeout(None).map_err(|e| e.to_string())?;
                let _ = out.set_nodelay(true);
                Ok((out, answers, memory, supports_ev))
            })();
            match started {
                Ok((out, answers, memory, supports_ev)) => Ok(Helper { child, out, answers, memory, supports_ev, photo: None, sent: None }),
                Err(why) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    Err(Error::Decode(format!("Nikon SDK could not start: {why}")))
                }
            }
        }

        pub fn render(&mut self, pool: &Pool, nef: &Path, recipe: &Recipe, max_edge: u32) -> std::result::Result<Rendered, Failure> {
            let broken = |e: std::io::Error| Failure::Broken(e.to_string());
            if recipe.ev.abs() > 1e-4 && !self.supports_ev {
                return Err(Failure::Refused("this Nikon helper version does not support RAW EV".into()));
            }
            let path = nef.to_str().ok_or_else(|| Failure::Refused("file name is not valid UTF-8".into()))?;
            let key = if recipe.recorded.is_some() || recipe.curve.is_some() { self.send_recorded(pool, nef, recipe).map_err(broken)? } else { None };
            self.photo = Some(nef.to_path_buf());
            let key = key.map_or("-".to_string(), |k| format!("{k:016x}"));
            self.out.write_all(format!("render\t{max_edge}\t{}\t{key}\t{path}\n", recipe.encode(self.supports_ev)).as_bytes()).map_err(broken)?;
            let mut line = String::new();
            if self.answers.read_line(&mut line).map_err(broken)? == 0 {
                return Err(Failure::Broken("no answer".into()));
            }
            let mut parts = line.trim_end().split('\t');
            match parts.next() {
                Some("ok") => {
                    let size = (parts.next().and_then(|s| s.parse::<u32>().ok()), parts.next().and_then(|s| s.parse::<u32>().ok()));
                    let (Some(w), Some(h)) = size else { return Err(Failure::Broken("bad answer".into())) };
                    let recorded = parts.next() == Some("1");
                    let mut data = vec![0u8; w as usize * h as usize * 3];
                    self.answers.read_exact(&mut data).map_err(broken)?;
                    let image = RgbImage::from_raw(w, h, data).ok_or_else(|| Failure::Broken("bad image size".into()))?;
                    Ok(Rendered { image, recorded })
                }
                Some("err") => Err(Failure::Refused(parts.next().unwrap_or("unknown error").to_string())),
                _ => Err(Failure::Broken("bad answer".into())),
            }
        }
    }

    impl Helper {
        /// Hands the helper a copy of `nef` with the recipe's look (and
        /// curve) recorded in it, unless it already has that copy. `None`
        /// when the file cannot take the look (or be read): it is then
        /// developed from the recipe's settings.
        fn send_recorded(&mut self, pool: &Pool, nef: &Path, recipe: &Recipe) -> std::io::Result<Option<u64>> {
            use std::hash::{Hash, Hasher};
            let stamp = std::fs::metadata(nef).ok().map(|m| (m.len(), m.modified().unwrap_or(std::time::UNIX_EPOCH)));
            let standard = recipe.recorded.is_none() && recipe.base == Base::Standard;
            let mut hasher = std::collections::hash_map::DefaultHasher::new();
            (nef, stamp, &recipe.recorded, &recipe.curve, standard).hash(&mut hasher);
            let key = hasher.finish();
            if self.sent == Some(key) {
                return Ok(Some(key));
            }
            let source = {
                // Held while reading: a second helper asked for the same photo waits for these bytes.
                let mut file = pool.file.lock().unwrap();
                match file.as_ref().filter(|f| f.path == nef && f.stamp == stamp) {
                    Some(known) => known.clone(),
                    None => {
                        *file = None;
                        let Ok(bytes) = std::fs::read(nef) else { return Ok(None) };
                        file.insert(Arc::new(Source { path: nef.to_path_buf(), stamp, bytes })).clone()
                    }
                }
            };
            let look = match (&recipe.recorded, &recipe.curve) {
                (Some(np3), None) => Ok(np3.clone()),
                (Some(np3), Some(curve)) => with_curve(np3, curve, false),
                (None, Some(curve)) => recorded_look(&source.bytes).and_then(|np3| with_curve(&np3, curve, standard)),
                (None, None) => return Ok(None),
            };
            let mut copy = source.bytes.clone();
            if look.and_then(|np3| record_look(&mut copy, &np3)).is_err() {
                return Ok(None);
            }
            self.out.write_all(format!("source\t{key:016x}\t{}\n", copy.len()).as_bytes())?;
            self.out.write_all(&copy)?;
            self.sent = Some(key);
            Ok(Some(key))
        }
    }

    impl Drop for Helper {
        fn drop(&mut self) {
            let _ = self.out.write_all(b"quit\n");
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A little-endian NEF skeleton: IFD0 -> Exif IFD -> Nikon MakerNote with
    /// the three Picture Control values, as an Auto shot records them.
    fn nef(flexible: bool) -> Vec<u8> {
        fn entry(tag: u16, typ: u16, count: u32, value: u32) -> Vec<u8> {
            [&tag.to_le_bytes()[..], &typ.to_le_bytes(), &count.to_le_bytes(), &value.to_le_bytes()].concat()
        }
        let mut control = b"03100310AUTO".to_vec();
        control.resize(108, 0);
        control[48..50].copy_from_slice(&[0xcf, 0x02]);
        let mut settings = b"010003100310".to_vec();
        settings.resize(88, 0xff);
        let mut curve = b"I0".to_vec();
        curve.resize(578, 0);
        // The MakerNote's own TIFF: header (8), IFD (2 + 3 * 12 + 4), then the values.
        let values = 8 + 2 + 36 + 4;
        let mut note = b"II*\0\x08\0\0\0\x03\0".to_vec();
        note.extend(entry(0x0023, 7, 108, values));
        note.extend(entry(if flexible { 0x005c } else { 0x005d }, 7, 88, values + 108));
        note.extend(entry(0x008c, 7, 578, values + 108 + 88));
        note.extend([0; 4]);
        note.extend([control, settings, curve].concat());
        let note = [&b"Nikon\0\x02\x11\0\0"[..], &note].concat();
        let mut file = b"II*\0\x08\0\0\0\x01\0".to_vec();
        file.extend(entry(0x8769, 4, 1, 26));
        file.extend([0; 4]);
        file.extend(1u16.to_le_bytes());
        file.extend(entry(0x927c, 7, note.len() as u32, 44));
        file.extend([0; 4]);
        assert_eq!(file.len(), 44);
        file.extend(note);
        file
    }

    fn rec(tag: u32, value: &[u8]) -> Vec<u8> {
        [&tag.to_be_bytes()[..], &(value.len() as u32).to_be_bytes(), value].concat()
    }

    #[test]
    fn a_look_is_recorded_where_the_camera_keeps_it() {
        let mut name = b"Film".to_vec();
        name.resize(20, 0);
        let mut curve = b"I0\0\xfe\x01\xfc\0\x50\x02\0\x10\xff\xf0".to_vec();
        curve.resize(578, 7);
        let grading = [0x80, 0xf9, 0x86, 0x64, 0x81, 0x5c, 0x85, 0x98, 0x80, 0xf3, 0x88, 0x7a, 1, 1, 1, 0, 0x86, 1, 0x8b, 1];
        let np3 = [b"NCP\0".to_vec(), rec(0x100, b"0310"), rec(0x200, &name), rec(0x300, &[0, 0x20]), rec(0x600, &[0x90, 4]), rec(0x1900, &[1, 1]), rec(0x1e00, &[0xb8, 1]), rec(0x2000, &grading), rec(2, &curve), vec![0; 4]].concat();
        let (mut file, before) = (nef(true), nef(true));
        record_look(&mut file, &np3).unwrap();
        assert_eq!(file.len(), before.len());
        // Nothing outside the three values changes.
        let at = 44 + 10 + 50;
        assert_eq!(file[..at], before[..at]);
        let (control, settings, tone) = (&file[at..at + 108], &file[at + 108..at + 196], &file[at + 196..]);
        assert_eq!(&control[..8], b"03100310");
        assert_eq!(&control[8..28], &name[..]);
        assert!(control[28..].starts_with(b"FLEXIBLE COLOR\0"));
        assert_eq!(control[48..51], [0x20, 0, 1], "base id in the file's byte order");
        assert_eq!(control[57..61], [0x90, 4, 0xff, 4], "sharpening set, mid-range sharpening not");
        assert_eq!(&settings[..12], b"010003100310");
        assert_eq!(settings[12..24], [1, 1, 0xff, 1, 0xff, 1, 0xff, 1, 0xff, 1, 0xb8, 1]);
        assert_eq!(settings[24..52], [[0xff; 24].as_slice(), &[1, 1, 1, 0]].concat()[..], "no colour blender in the NP3");
        assert_eq!(settings[52..60], [0xf9, 0x80, 0x86, 0x64, 0x5c, 0x81, 0x85, 0x98], "grading hues are swapped to little-endian");
        assert_eq!(settings[68..72], [0x86, 1, 0x8b, 1]);
        assert_eq!(tone, &curve[..]);

        // Without a curve in the NP3, the one in the file is cleared.
        let plain = [b"NCP\0".to_vec(), rec(0x300, &[0, 0xc3]), vec![0; 4]].concat();
        record_look(&mut file, &plain).unwrap();
        assert!(file[at + 28..].starts_with(b"VIVID\0") && file[at + 89] == 0);
        assert!(file[at + 196..].starts_with(b"I0\0") && file[at + 198..].iter().all(|b| *b == 0));

        // Files that cannot take the look are left alone.
        let mut old = nef(false);
        assert!(record_look(&mut old, &np3).is_err());
        assert_eq!(old, nef(false));
        assert!(record_look(&mut file, b"not a look").is_err());
        assert!(record_look(&mut b"II*\0 not a NEF".to_vec(), &np3).is_err());
    }

    #[test]
    fn the_recorded_look_comes_back_as_an_np3() {
        let mut name = b"Film".to_vec();
        name.resize(20, 0);
        let mut curve = b"I0\0\xfe\x01\xfc\0\x50\x02\0\x10\xff\xf0".to_vec();
        curve.resize(578, 7);
        let grading = [0x80, 0xf9, 0x86, 0x64, 0x81, 0x5c, 0x85, 0x98, 0x80, 0xf3, 0x88, 0x7a, 1, 1, 1, 0, 0x86, 1, 0x8b, 1];
        let np3 = [b"NCP\0".to_vec(), rec(0x100, b"0310"), rec(0x200, &name), rec(0x300, &[0, 0x20]), rec(0x600, &[0x90, 4]), rec(0x1e00, &[0xb8, 1]), rec(0x2000, &grading), rec(2, &curve), vec![0; 4]].concat();
        let mut shot = nef(true);
        record_look(&mut shot, &np3).unwrap();
        let back = recorded_look(&shot).unwrap();
        let look = crate::look::parse_np3(&back).unwrap();
        assert_eq!((look.name.as_str(), look.base, look.saturation), ("Film", 0x20, 56.0));
        assert_eq!(look.grading[0].hue, 249.0);
        assert!(look.curve.is_some() && look.detail[0] == Some(4.0));
        // Recording it in another file gives the bytes it was read from.
        let mut other = nef(true);
        record_look(&mut other, &back).unwrap();
        assert_eq!(other, shot);

        // The same values inside a JPEG's Exif segment.
        let jpeg = [&[0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xe1][..], &(shot.len() as u16 + 8).to_be_bytes(), b"Exif\0\0", &shot, &[0xff, 0xd9]].concat();
        assert_eq!(recorded_look(&jpeg).unwrap(), back);

        // A look without a curve has no curve record; other files are refused.
        let mut plain = nef(true);
        record_look(&mut plain, &[b"NCP\0".to_vec(), rec(0x300, &[0, 0xc3]), vec![0; 4]].concat()).unwrap();
        assert!(crate::look::parse_np3(&recorded_look(&plain).unwrap()).unwrap().curve.is_none());
        assert!(recorded_look(b"II*\0 not a NEF").is_err() && recorded_look(&[0xff, 0xd8, 0xff, 0xd9]).is_err());
    }

    #[test]
    fn a_curve_goes_into_the_look_and_frees_the_sliders_it_stands_in_for() {
        let records = |np3: &[u8]| -> std::collections::HashMap<u32, Vec<u8>> {
            let (mut out, mut pos) = (std::collections::HashMap::new(), 4);
            while pos + 8 <= np3.len() {
                let word = |o: usize| u32::from_be_bytes(np3[o..o + 4].try_into().unwrap());
                let (tag, len) = (word(pos), word(pos + 4) as usize);
                if tag == 0 {
                    break;
                }
                out.insert(tag, np3[pos + 8..pos + 8 + len].to_vec());
                pos += 8 + len;
            }
            out
        };
        let s = Curve::new([[0, 0], [64, 30], [192, 225], [255, 255]]).unwrap();
        // The Auto shot of the skeleton becomes Standard, contrast and brightness not set.
        let shot = recorded_look(&nef(true)).unwrap();
        let curved = with_curve(&shot, &s, false).unwrap();
        let r = records(&curved);
        assert_eq!((&r[&0x300][..], &r[&0x800][..], &r[&0x900][..], &r[&0x600][..]), (&[0, 1][..], &[1, 4][..], &[1, 4][..], &[0x8c, 4][..]));
        assert_eq!(r[&2], s.nikon_record());
        let mut file = nef(true);
        record_look(&mut file, &curved).unwrap();
        assert!(file[44 + 10 + 50 + 28..].starts_with(b"STANDARD\0"));
        assert_eq!(&file[file.len() - NIKON_RECORD..], &s.nikon_record()[..]);

        // Flexible Color keeps its base and gives up its tone sliders; a curve it had comes first.
        let np3 = [b"NCP\0".to_vec(), rec(0x300, &[0, 0x20]), rec(0x1900, &[0x90, 1]), rec(0x1e00, &[0xb8, 1]), rec(2, &Curve::new([[0, 40], [255, 255]]).unwrap().nikon_record()), vec![0; 4]].concat();
        let r = records(&with_curve(&np3, &Curve::identity(), false).unwrap());
        assert_eq!((&r[&0x300][..], &r[&0x1900][..], &r[&0x1e00][..]), (&[0, 0x20][..], &[1, 1][..], &[0xb8, 1][..]));
        let combined = &r[&2];
        assert_eq!((combined[8], combined[9], combined[10]), (20, 0, 40), "the look's lift stays");
        assert!(with_curve(b"not a look", &s, false).is_err());
    }

    #[test]
    fn a_recipe_is_one_field_of_names_and_one_of_numbers() {
        let mut recipe = Recipe::base(Base::FlexibleColor);
        recipe.classic[2] = -0.75;
        recipe.flexible[40] = 17.0;
        recipe.ev = -1.5;
        let legacy = recipe.encode(false);
        let (base, values) = legacy.split_once('\t').unwrap();
        assert_eq!(base, "flexible-color");
        let values: Vec<&str> = values.split(',').collect();
        assert_eq!(values.len(), 7 + FLEXIBLE_VALUES);
        assert_eq!((values[0], values[2], values[47]), ("NaN", "-0.75", "17"));
        assert!(!legacy.contains('\n') && legacy.matches('\t').count() == 1);

        let with_ev = recipe.encode(true);
        let (_, vals_ev) = with_ev.split_once('\t').unwrap();
        let vals_ev: Vec<&str> = vals_ev.split(',').collect();
        assert_eq!(vals_ev.len(), 8 + FLEXIBLE_VALUES);
        assert_eq!(vals_ev[48], "-1.5");
    }
}
