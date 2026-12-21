use crate::af::{self, AfInfo};
use crate::camera::{self, CameraDetails};
use crate::container::{self, Format};
use crate::exif::{self, Exif};
use crate::hdr::{self, Hdr};
use crate::io::Src;
use crate::level::{self, Level};
use crate::{formats, pentax, rating, stack, Result};
use serde::Serialize;
use std::path::Path;

/// Embedded previews at or below this long edge are too small to judge focus.
pub const LOW_RES_EDGE: u32 = 2048;

#[derive(Serialize, Clone, Debug)]
pub struct Meta {
    pub format: Format,
    pub raw: bool,
    /// EXIF orientation (1-8) of the sensor data.
    pub orientation: u8,
    pub rating: u8,
    pub exif: Exif,
    pub details: CameraDetails,
    pub af: Option<AfInfo>,
    /// The camera's electronic level when it took the shot.
    pub level: Option<Level>,
    pub look: Option<Look>,
    /// The file keeps its Picture Control where `nikon::record_look` can write
    /// another one, tone curve included.
    pub look_recordable: bool,
    /// Pixel size of the largest embedded preview, before rotation; of the
    /// development when a RAW embeds no JPEG.
    pub preview_width: u32,
    pub preview_height: u32,
    /// True when a RAW only embeds a small preview and needs a full decode to check focus.
    pub low_res: bool,
    /// True when linear RAW sensor highlight diagnostics (`raw_clip_stats`) are supported for this file.
    pub raw_clip_supported: bool,
    pub hdr: Option<Hdr>,
}

/// The in-camera look (Nikon Picture Control, Pentax Custom Image, Ricoh
/// Image Control) a photo was rendered with.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Look {
    pub name: String,
    /// The built-in Picture Control this look is derived from.
    pub base: String,
    /// True for a user or Imaging Cloud recipe rather than a built-in look.
    pub custom: bool,
}

fn title_case(s: &str) -> String {
    s.split_whitespace()
        .map(|w| {
            let mut c = w.chars();
            c.next().map_or(String::new(), |f| f.to_uppercase().chain(c.flat_map(char::to_lowercase)).collect())
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Nikon PictureControlData (MakerNote tag 0x0023): two 20-byte names whose
/// position depends on the record version.
fn nikon_look(p: &container::Parsed) -> Option<Look> {
    let mn = p.maker.as_ref()?;
    let (t, ifd_off) = container::nikon_maker_tiff(mn.parent.src, mn)?;
    let d = t.data(t.ifd(ifd_off)?.get(0x0023)?)?;
    let at = match d.get(..2)? {
        b"01" | b"02" => 4,
        b"03" => 8,
        _ => return None,
    };
    let text = |o: usize| {
        let raw = d.get(o..o + 20)?;
        let end = raw.iter().position(|&b| b == 0).unwrap_or(raw.len());
        let s = String::from_utf8_lossy(&raw[..end]).trim().to_string();
        (!s.is_empty()).then_some(s)
    };
    let (name, base) = (text(at)?, text(at + 20).unwrap_or_default());
    let custom = !base.is_empty() && !name.eq_ignore_ascii_case(&base);
    // Built-in names are stored in capitals; recipes keep the name they were given.
    Some(Look { name: if custom { name } else { title_case(&name) }, base: title_case(&base), custom })
}

/// Pentax Custom Image / Ricoh Image Control, or a Ricoh compact's image effect.
fn pentax_look(p: &container::Parsed) -> Option<Look> {
    let name = pentax::look(p)?.to_string();
    Some(Look { base: name.clone(), name, custom: false })
}

fn built_in_look(name: impl Into<String>) -> Look {
    let name = name.into();
    Look { base: name.clone(), name, custom: false }
}

/// Fujifilm Film Simulation: MakerNote 0x1003 carries B&W/Sepia/Acros modes
/// (which override 0x1401 FilmMode); otherwise 0x1401 names the colour film.
fn fuji_look(p: &container::Parsed) -> Option<Look> {
    let mn = p.maker.as_ref()?;
    let (t, ifd) = crate::af::fuji::maker_ifd(mn)?;
    let one = |tag: u16| ifd.get(tag).and_then(|e| t.uint(e));
    if let Some(sat) = one(0x1003) {
        let bw = match sat {
            0x0300 => Some("Monochrome"),
            0x0301 => Some("Monochrome + R Filter"),
            0x0302 => Some("Monochrome + Ye Filter"),
            0x0303 => Some("Monochrome + G Filter"),
            0x0310 => Some("Sepia"),
            0x0500 => Some("Acros"),
            0x0501 => Some("Acros + R Filter"),
            0x0502 => Some("Acros + Ye Filter"),
            0x0503 => Some("Acros + G Filter"),
            _ => None,
        };
        if let Some(name) = bw {
            return Some(built_in_look(name));
        }
    }
    let film = match one(0x1401)? {
        0x0000 => "Provia",
        0x0100 => "Studio Portrait",
        0x0110 => "Studio Portrait Enhanced Saturation",
        0x0120 => "Astia",
        0x0130 => "Studio Portrait Increased Sharpness",
        0x0200 | 0x0400 => "Velvia",
        0x0300 => "Studio Portrait Ex",
        0x0500 => "Pro Neg. Std",
        0x0501 => "Pro Neg. Hi",
        0x0600 => "Classic Chrome",
        0x0700 => "Eterna",
        0x0800 => "Classic Negative",
        0x0900 => "Eterna Bleach Bypass",
        0x0a00 => "Nostalgic Neg",
        0x0b00 => "Reala ACE",
        _ => return None,
    };
    Some(built_in_look(film))
}

/// Sony Creative Style / Creative Look: MakerNote 0xB020 (ASCII on NEX through
/// A7R IV / A7S III) and Tag9416 byte 0x0037 (enciphered on A7 IV / A7C II /
/// A7R V / A6700 / A1 / FX3).
fn sony_look(p: &container::Parsed) -> Option<Look> {
    let (t, ifd) = container::sony_maker_ifd(p)?;
    if let Some(raw) = ifd.get(0xB020).and_then(|e| t.ascii(e)) {
        let s = raw.trim();
        if !s.is_empty() && !s.eq_ignore_ascii_case("none") && !s.eq_ignore_ascii_case("off") {
            let name = match s {
                "AdobeRGB" => "Adobe RGB",
                "Nightview" => "Night View",
                "Autumnleaves" => "Autumn Leaves",
                "BW" => "B&W",
                "VV2" => "Vivid 2",
                other => other,
            };
            return Some(built_in_look(name));
        }
    }
    let d = ifd.get(0x9416).and_then(|e| t.data(e))?;
    let code = camera::sony_decipher(*d.get(0x0037)?);
    let name = match code {
        0 => "Standard",
        1 => "Vivid",
        2 => "Neutral",
        3 => "Portrait",
        4 => "Landscape",
        5 => "B&W",
        6 => "Clear",
        7 => "Deep",
        8 => "Light",
        9 => "Sunset",
        10 => "Night View",
        11 => "Autumn Leaves",
        13 => "Sepia",
        15 => "FL",
        16 => "Vivid 2",
        17 => "IN",
        18 => "SH",
        _ => return None,
    };
    Some(built_in_look(name))
}

fn canon_picture_style_name(code: u16) -> Option<&'static str> {
    Some(match code {
        0x01 | 0x81 => "Standard",
        0x02 | 0x82 => "Portrait",
        0x03 => "High Saturation",
        0x05 => "Low Saturation",
        0x83 => "Landscape",
        0x84 => "Neutral",
        0x85 => "Faithful",
        0x86 => "Monochrome",
        0x87 => "Auto",
        0x88 => "Fine Detail",
        0x21 => "User Def. 1",
        0x22 => "User Def. 2",
        0x23 => "User Def. 3",
        0x41 => "PC 1",
        0x42 => "PC 2",
        0x43 => "PC 3",
        _ => return None,
    })
}

/// Canon Picture Style: ProcessingInfo (MakerNote 0x00A0) word 10, with custom
/// file name (0x4010) and base style (0x4008 / 0x4009) for User Def / PC slots.
fn canon_look(p: &container::Parsed) -> Option<Look> {
    let mn = p.maker.as_ref()?;
    let t = &mn.parent;
    let ifd = t.ifd_at(mn.pos)?;
    let proc = container::u16s(&t.data(ifd.get(0x00A0)?)?, t.le);
    let code = *proc.get(10)?;
    let label = canon_picture_style_name(code)?;
    let custom = matches!(code, 0x21..=0x23 | 0x41..=0x43);
    if !custom {
        return Some(built_in_look(label));
    }
    let custom_name = ifd
        .get(0x4010)
        .and_then(|e| t.ascii(e))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let base_tag = if matches!(code, 0x21..=0x23) { 0x4008 } else { 0x4009 };
    let slot = if matches!(code, 0x21..=0x23) { (code - 0x21) as usize } else { (code - 0x41) as usize };
    let base = ifd
        .get(base_tag)
        .and_then(|e| t.data(e))
        .and_then(|d| container::u16s(&d, t.le).get(slot).copied())
        .and_then(canon_picture_style_name)
        .unwrap_or("Standard")
        .to_string();
    Some(Look { name: custom_name.unwrap_or_else(|| label.to_string()), base, custom: true })
}

/// Panasonic PhotoStyle (MakerNote 0x0089), also used by Panasonic-built Leica
/// compacts (C-Lux, D-Lux, V-Lux), falling back to legacy FilmMode / ColorEffect.
fn panasonic_look(p: &container::Parsed, make: &str) -> Option<Look> {
    let mn = p.maker.as_ref()?;
    let (t, ifd) = crate::af::panasonic::maker_ifd(mn, make)?;
    let one = |tag: u16| ifd.get(tag).and_then(|e| t.uint(e));
    if let Some(style) = one(0x0089) {
        let name = match style {
            0 => "Auto",
            1 => "Standard",
            2 => "Vivid",
            3 => "Natural",
            4 => "Monochrome",
            5 => "Scenery",
            6 => "Portrait",
            8 => "Cinelike D",
            9 => "Cinelike V",
            11 => "L. Monochrome",
            12 => "Like709",
            15 => "L. Monochrome D",
            17 => "V-Log",
            18 => "Cinelike D2",
            _ => "",
        };
        if !name.is_empty() {
            return Some(built_in_look(name));
        }
    }
    if let Some(film) = one(0x0042) {
        let name = match film {
            1 => "Standard",
            2 => "Dynamic",
            3 => "Nature",
            4 => "Smooth",
            5 => "Standard B&W",
            6 => "Dynamic B&W",
            7 => "Smooth B&W",
            10 => "Nostalgic",
            11 => "Vibrant",
            _ => "",
        };
        if !name.is_empty() {
            return Some(built_in_look(name));
        }
    }
    let name = match one(0x0028)? {
        2 => "Warm",
        3 => "Cool",
        4 => "Black & White",
        5 => "Sepia",
        6 => "Happy",
        8 => "Vivid",
        _ => return None,
    };
    Some(built_in_look(name))
}

/// Olympus / OM System PictureMode (CameraSettings 0x0520) and ArtFilter (0x0529).
fn olympus_look(p: &container::Parsed) -> Option<Look> {
    let mn = p.maker.as_ref()?;
    let (t, ifd) = container::olympus_maker_ifd(mn)?;
    let settings = t.ifd(t.uint(ifd.get(0x2020)?)?)?;
    if let Some(art) = settings.get(0x0529).and_then(|e| t.uints(e).first().copied()).filter(|&v| v > 0) {
        let filter = match art {
            1 => "Soft Focus",
            2 => "Pop Art",
            3 => "Pale & Light Color",
            4 => "Light Tone",
            5 => "Pin Hole",
            6 => "Grainy Film",
            9 => "Diorama",
            10 => "Cross Process",
            14 => "Gentle Sepia",
            15 => "Pale & Light Color II",
            16 => "Pop Art II",
            17 => "Pin Hole II",
            18 => "Pin Hole III",
            19 => "Grainy Film II",
            20 => "Dramatic Tone",
            24 | 33 => "Watercolor I",
            25 => "Key Line",
            26 => "Key Line II",
            31 => "Cross Process II",
            32 => "Dramatic Tone II",
            34 => "Watercolor II",
            35 => "Diorama II",
            36 => "Vintage",
            37 => "Vintage II",
            38 => "Vintage III",
            39 => "Partial Color",
            40 => "Partial Color II",
            41 => "Partial Color III",
            _ => "",
        };
        if !filter.is_empty() {
            return Some(built_in_look(filter));
        }
    }
    let code = settings.get(0x0520).and_then(|e| t.uints(e).first().copied())?;
    let name = match code {
        1 => "Vivid",
        2 => "Natural",
        3 => "Muted",
        4 => "Portrait",
        5 => "i-Enhance",
        6 => "e-Portrait",
        7 => "Color Creator",
        9 => "Color Profile 1",
        10 => "Color Profile 2",
        11 => "Color Profile 3",
        12 => "Monochrome Profile 1",
        13 => "Monochrome Profile 2",
        14 => "Monochrome Profile 3",
        256 => "Monotone",
        512 => "Sepia",
        _ => return None,
    };
    let custom = matches!(code, 7 | 9..=14);
    Some(Look { base: name.to_string(), name: name.to_string(), custom })
}

fn camera_look(p: &container::Parsed, make: Option<&str>) -> Option<Look> {
    let upper = make.map(str::to_ascii_uppercase);
    match upper.as_deref() {
        Some(m) if m.starts_with("NIKON") => nikon_look(p),
        Some(m) if m.starts_with("PENTAX") || m.starts_with("RICOH") => pentax_look(p),
        Some(m) if m.starts_with("FUJIFILM") => fuji_look(p),
        Some(m) if m.starts_with("SONY") => sony_look(p),
        Some(m) if m.starts_with("CANON") => canon_look(p),
        Some(m) if m.starts_with("PANASONIC") || m.starts_with("LEICA") => panasonic_look(p, m),
        Some(m) if m.starts_with("OLYMPUS") || m.starts_with("OM DIGITAL") || m.starts_with("OM SYSTEM") => olympus_look(p),
        _ => nikon_look(p).or_else(|| pentax_look(p)),
    }
}

/// Whether the MakerNote has the three values `nikon::record_look` rewrites.
fn nikon_recordable(p: &container::Parsed) -> bool {
    (|| {
        let mn = p.maker.as_ref()?;
        let (t, ifd_off) = container::nikon_maker_tiff(mn.parent.src, mn)?;
        let ifd = t.ifd(ifd_off)?;
        let long = |tag: u16, min: usize| ifd.get(tag).is_some_and(|e| t.byte_len(e) >= min);
        Some(long(0x0023, 100) && long(0x005c, 72) && long(0x008c, 578))
    })()
    .unwrap_or(false)
}

/// Just the star rating, read without probing embedded previews.
pub fn rating(path: &Path) -> Result<u8> {
    let src = Src::open(path)?;
    let p = container::parse_metadata(&src);
    Ok(rating::read(&src, &p, path))
}

/// What the photo grid sorts and filters by, read in one pass over the metadata.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Brief {
    pub rating: u8,
    /// Capture time as "YYYY-MM-DD HH:MM:SS" or "YYYY-MM-DD HH:MM:SS.sss" (sorts as text), when the file records one.
    pub date: Option<String>,
    pub hdr: Option<Hdr>,
    /// Formatted camera body name (make + model) for EXIF sidebar filtering.
    pub camera: Option<String>,
    /// Camera body serial number (for multi-body disambiguation when two identical models are present).
    pub serial: Option<String>,
    /// Lens model name for EXIF sidebar filtering.
    pub lens: Option<String>,
    /// Focal length in millimetres for EXIF sidebar filtering.
    pub focal: Option<f32>,
    /// Thumbnail captions use the same fast EXIF pass, never a second read.
    pub aperture: Option<f32>,
    pub shutter: Option<f64>,
    pub iso: Option<u32>,
    /// Pick (1) / Reject (-1) mapped from standard `xmp:Label` (Green / Red), if present.
    pub flag: Option<i8>,
    /// Keywords read from XMP `dc:subject` (`<rdf:Bag>`), if present.
    pub subjects: Vec<String>,
    /// True when a JPEG/HEIC embeds an Android/Samsung Motion Photo MP4 trailer.
    #[serde(default)]
    pub motion_photo: bool,
    /// What the file says about the burst or pixel-shift series it belongs to.
    #[serde(skip)]
    pub series: stack::Hint,
    /// Where the rating was found, to read it again from.
    #[serde(skip)]
    pub places: rating::Places,
}

fn non_empty(s: String) -> Option<String> {
    let t = s.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// Combines `YYYY-MM-DD HH:MM:SS` with right-padded 3-digit fractional seconds
/// (e.g. `.170`) so lexicographical sorting orders sub-second bursts accurately.
fn sortable_date(datetime: Option<String>, subsec: Option<&str>) -> Option<String> {
    let dt = datetime?;
    let Some(sub) = subsec.filter(|s| !s.is_empty()) else { return Some(dt) };
    let mut ms = String::with_capacity(3);
    for c in sub.chars().take(3) {
        ms.push(c);
    }
    while ms.len() < 3 {
        ms.push('0');
    }
    Some(format!("{dt}.{ms}"))
}

pub fn brief(path: &Path) -> Result<Brief> {
    let src = Src::open(path)?;
    let p = container::parse_metadata(&src);
    let sidecar = rating::sidecar_path(path);
    let side = sidecar.is_file().then_some(sidecar.as_path());
    let mut xmp = rating::read_xmp_beside(&src, &p, side);
    if xmp.rating == 0 {
        if let Some(r) = crate::sidecar::read_rating(path) {
            xmp.rating = r;
        }
    }
    let ex = exif::read(&p);
    let make = ex.make.as_deref();
    let fb = camera::fast_fallbacks(&p, make);
    let camera = non_empty(crate::frame::camera_name(&ex));
    let serial = ex.body_serial.or(fb.body_serial).and_then(non_empty);
    let lens = ex.lens.or(fb.lens).or(ex.lens_spec).and_then(non_empty);
    let date = sortable_date(ex.datetime, ex.subsec.as_deref());
    let motion_photo = crate::live::is_motion_photo_parsed(&src, &p, make);
    Ok(Brief {
        rating: xmp.rating,
        date,
        hdr: hdr::of(&src, &p),
        camera,
        serial,
        lens,
        focal: ex.focal,
        aperture: ex.aperture,
        shutter: ex.shutter,
        iso: ex.iso,
        flag: xmp.flag,
        subjects: xmp.subjects,
        motion_photo,
        series: stack::hint(&p, path),
        places: rating::Places::of(&p),
    })
}

/// [`brief`] of a photo opened already, whose `.xmp` sidecar is known (`None`: it has none).
pub fn brief_beside(src: &Src, path: &Path, sidecar: Option<&Path>) -> Brief {
    let p = container::parse_metadata(src);
    let xmp = rating::read_xmp_beside(src, &p, sidecar);
    let ex = exif::read(&p);
    let make = ex.make.as_deref();
    let fb = camera::fast_fallbacks(&p, make);
    let camera = non_empty(crate::frame::camera_name(&ex));
    let serial = ex.body_serial.or(fb.body_serial).and_then(non_empty);
    let lens = ex.lens.or(fb.lens).or(ex.lens_spec).and_then(non_empty);
    let date = sortable_date(ex.datetime, ex.subsec.as_deref());
    let motion_photo = crate::live::is_motion_photo_parsed(src, &p, make);
    Brief {
        rating: xmp.rating,
        date,
        hdr: hdr::of(src, &p),
        camera,
        serial,
        lens,
        focal: ex.focal,
        aperture: ex.aperture,
        shutter: ex.shutter,
        iso: ex.iso,
        flag: xmp.flag,
        subjects: xmp.subjects,
        motion_photo,
        series: stack::hint(&p, path),
        places: rating::Places::of(&p),
    }
}

pub fn read(path: &Path) -> Result<Meta> {
    let src = Src::open(path)?;
    let p = container::parse(&src);
    let orientation = exif::orientation(&p);
    let mut exif = exif::read(&p);
    let af = match (&exif.make, &exif.model) {
        (Some(make), model) => af::read(&p, make, model.as_deref().unwrap_or(""), orientation),
        _ => None,
    };
    let level = exif.make.as_deref().and_then(|make| level::read(&p, make, exif.model.as_deref().unwrap_or("")));
    let raw = formats::is_raw(path);
    let (details, fb) = camera::read(&src, &p, &exif, raw);
    if exif.lens.is_none() {
        exif.lens = fb.lens.or_else(|| exif.lens_spec.clone());
    }
    if exif.body_serial.is_none() {
        exif.body_serial = fb.body_serial;
    }
    if exif.lens_serial.is_none() {
        exif.lens_serial = fb.lens_serial;
    }
    let (mut pw, mut ph) = p.largest_preview().map_or((0, 0), |j| (j.width, j.height));
    if let Some(hevc) = &p.hevc_preview {
        if (hevc.width as u64 * hevc.height as u64) > (pw as u64 * ph as u64) {
            (pw, ph) = (hevc.width, hevc.height);
        }
    }
    // Many RAW formats (Fujifilm RAF, Olympus ORF, Panasonic RW2) record only the
    // smaller embedded JPEG preview size in EXIF; promote true sensor dimensions
    // from the RAW container when EXIF is missing or significantly smaller.
    if raw {
        if let (Some(rw), Some(rh)) = (p.raw_info.raw_width, p.raw_info.raw_height) {
            let ex_long = exif.width.unwrap_or(0).max(exif.height.unwrap_or(0));
            let raw_long = rw.max(rh);
            if ex_long == 0 || ex_long * 10 < raw_long * 9 {
                exif.width = Some(rw);
                exif.height = Some(rh);
            }
        }
    }
    // Every rendition of an RW2 shot in another aspect ratio than the sensor's is cut to the picture.
    if let Some(crop) = p.recorded_crop() {
        let cut = |w: u32, h: u32| if crop.fits(w, h) { let (_, _, w, h) = crop.rect(w, h); (w, h) } else { (w, h) };
        (pw, ph) = cut(pw, ph);
        if let (Some(w), Some(h)) = (exif.width, exif.height) {
            let (w, h) = cut(w, h);
            (exif.width, exif.height) = (Some(w), Some(h));
        }
    }
    if let Some(heif) = p.heif {
        (pw, ph) = (heif.width, heif.height);
        exif.width = Some(pw);
        exif.height = Some(ph);
    } else if p.previews.is_empty() && !raw {
        if let Ok((w, h)) = image::image_dimensions(path) {
            (pw, ph) = (w, h);
            exif.width = Some(w);
            exif.height = Some(h);
        }
    }
    let sensor_long = exif.width.unwrap_or(0).max(exif.height.unwrap_or(0));
    let low_res = raw && (pw.max(ph) <= LOW_RES_EDGE || (sensor_long > 0 && pw.max(ph) * 10 < sensor_long * 9));
    // A RAW with no JPEG to show (Canon's HEIF mode embeds HEVC ones) is shown developed, at the size it records.
    if raw && pw == 0 {
        if let (Some(w), Some(h)) = (exif.width, exif.height) {
            (pw, ph) = (w, h);
        }
    }
    #[cfg(feature = "develop")]
    let raw_clip_supported = raw && crate::develop::can_raw_clip(path, &p, &exif, &details);
    #[cfg(not(feature = "develop"))]
    let raw_clip_supported = false;
    Ok(Meta {
        format: p.format,
        raw,
        orientation,
        rating: rating::read(&src, &p, path),
        look: camera_look(&p, exif.make.as_deref()),
        look_recordable: nikon_recordable(&p),
        exif,
        details,
        af,
        level,
        preview_width: pw,
        preview_height: ph,
        low_res,
        raw_clip_supported,
        hdr: hdr::of(&src, &p),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::af::tests::{bytes, file, ifd, shorts, text, Entry};

    fn parse_and_look(data: Vec<u8>) -> Option<Look> {
        let src = Src::mem(data);
        let p = container::parse_metadata(&src);
        let ex = exif::read(&p);
        camera_look(&p, ex.make.as_deref())
    }

    #[test]
    fn multi_brand_looks_decode_builtin_and_custom() {
        // Fujifilm FilmMode (Classic Chrome) and Acros override via Saturation 0x1003.
        let fuji = |entries: &[Entry]| {
            let header = b"FUJIFILM\x0C\0\0\0";
            parse_and_look(file("FUJIFILM", &[], |_| [header.as_slice(), &ifd(entries, header.len() as u32)].concat()))
        };
        assert_eq!(fuji(&[shorts(0x1401, &[0x0600]), shorts(0x1003, &[0])]), Some(built_in_look("Classic Chrome")));
        assert_eq!(fuji(&[shorts(0x1401, &[0x0000]), shorts(0x1003, &[0x0501])]), Some(built_in_look("Acros + R Filter")));

        // Sony 0xB020 ASCII and 0x9416 enciphered byte 0x37.
        let sony = |entries: &[Entry]| parse_and_look(file("SONY", &[], |at| ifd(entries, at)));
        assert_eq!(sony(&[text(0xB020, "FL")]), Some(built_in_look("FL")));
        assert_eq!(sony(&[text(0xB020, "VV2")]), Some(built_in_look("Vivid 2")));
        let mut tag9416 = vec![0u8; 0x40];
        tag9416[0x37] = (15u32.pow(3) % 249) as u8; // FL enciphered
        assert_eq!(sony(&[bytes(0x9416, &tag9416)]), Some(built_in_look("FL")));

        // Canon built-in PictureStyle and custom User Def. 1 with CustomPictureStyleFileName.
        let mut proc = [0u16; 12];
        proc[10] = 0x88; // Fine Detail
        let canon = |entries: &[Entry]| parse_and_look(file("Canon", &[], |at| ifd(entries, at)));
        assert_eq!(canon(&[shorts(0x00A0, &proc)]), Some(built_in_look("Fine Detail")));
        proc[10] = 0x21; // User Def. 1
        assert_eq!(
            canon(&[shorts(0x00A0, &proc), shorts(0x4008, &[0x84, 0x81, 0x81]), text(0x4010, "KodakPortra")]),
            Some(Look { name: "KodakPortra".into(), base: "Neutral".into(), custom: true })
        );

        // Panasonic PhotoStyle (Cinelike D2) and Leica RWL (Standard).
        let pana = |make: &str, hdr: &[u8], entries: &[Entry]| {
            parse_and_look(file(make, &[], |at| [hdr, &ifd(entries, at + hdr.len() as u32)].concat()))
        };
        assert_eq!(pana("Panasonic", b"Panasonic\0\0\0", &[shorts(0x0089, &[18])]), Some(built_in_look("Cinelike D2")));
        assert_eq!(pana("LEICA", b"Panasonic\0\0\0", &[shorts(0x0089, &[1])]), Some(built_in_look("Standard")));

        // Olympus / OM System PictureMode (Color Profile 1 = custom) and ArtFilter override.
        let oly = |entries: &[Entry]| {
            let hdr = b"OM SYSTEM\0\0\0II\x04\0";
            let main_at = hdr.len() as u32;
            let cs_at = main_at + 2 + 12 + 4;
            let main = ifd(&[(0x2020, 13, 1, cs_at.to_le_bytes().to_vec())], main_at);
            parse_and_look(file("OM Digital Solutions", &[], |_| [hdr.as_slice(), &main, &ifd(entries, cs_at)].concat()))
        };
        assert_eq!(
            oly(&[shorts(0x0520, &[9, 2]), shorts(0x0529, &[0, 0, 0, 0])]),
            Some(Look { name: "Color Profile 1".into(), base: "Color Profile 1".into(), custom: true })
        );
        assert_eq!(
            oly(&[shorts(0x0520, &[2, 2]), shorts(0x0529, &[20, 0, 0, 0])]),
            Some(built_in_look("Dramatic Tone"))
        );
    }
}
