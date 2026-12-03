use crate::container::{self, Parsed};
use crate::io::Src;
use crate::jpeg;
use crate::tiff::{Entry, Ifd, Tiff, T_EXIF_IFD, T_ORIENTATION};
use serde::Serialize;

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct GpsInfo {
    /// Decimal latitude in degrees (positive = North, negative = South).
    pub lat: f64,
    /// Decimal longitude in degrees (positive = East, negative = West).
    pub lon: f64,
    /// Altitude in metres above sea level (negative = below sea level).
    pub altitude: Option<f32>,
    /// Camera compass direction in degrees (0–360, true or magnetic north).
    pub direction: Option<f32>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Exif {
    pub make: Option<String>,
    pub model: Option<String>,
    pub lens: Option<String>,
    /// Formatted lens specification from EXIF 0xA432 (e.g. "24-70mm f/2.8").
    pub lens_spec: Option<String>,
    /// Focal length in millimetres.
    pub focal: Option<f32>,
    pub aperture: Option<f32>,
    /// Exposure time in seconds.
    pub shutter: Option<f64>,
    pub iso: Option<u32>,
    /// Exposure compensation in EV.
    pub bias: Option<f32>,
    /// `YYYY-MM-DD HH:MM:SS`
    pub datetime: Option<String>,
    /// Fractional seconds from SubSecTimeOriginal (0x9291) / SubSecTime (0x9290), digits only.
    pub subsec: Option<String>,
    /// Timezone offset from OffsetTimeOriginal (0x9011) / OffsetTime (0x9010), e.g. "+08:00".
    pub tz_offset: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// Focal length converted to the 35 mm format, when the camera recorded it.
    pub focal35: Option<u32>,
    /// EXIF ExposureProgram (1 manual, 2 program, 3 aperture priority, 4 shutter priority, ...).
    pub program: Option<u8>,
    /// EXIF MeteringMode (2 centre-weighted, 3 spot, 5 matrix, ...).
    pub metering: Option<u8>,
    /// White balance set by hand rather than automatically.
    pub manual_wb: Option<bool>,
    /// The flash fired.
    pub flash: Option<bool>,
    /// Full EXIF 0x9209 flash bitmask (fired, return light, compulsory/suppressed/auto, red-eye).
    pub flash_raw: Option<u16>,
    /// Standard EXIF SubjectDistance (0x9206) in metres, when recorded and finite.
    pub subject_distance: Option<f32>,
    /// Camera body serial number (EXIF 0xA431 or MakerNote fallback).
    pub body_serial: Option<String>,
    /// Lens serial number (EXIF 0xA435 or MakerNote fallback).
    pub lens_serial: Option<String>,
    /// Software / camera firmware string (IFD0 0x0131).
    pub software: Option<String>,
    /// Who took it and the copyright notice, as set in the camera.
    pub artist: Option<String>,
    pub copyright: Option<String>,
    /// GPS coordinates, altitude, and compass heading (GPS IFD 0x8825).
    pub gps: Option<GpsInfo>,
}

pub fn orientation(p: &Parsed) -> u8 {
    // A HEIF's own rotation counts, not the one in its EXIF block.
    if let Some(heif) = p.heif {
        return heif.orientation;
    }
    p.ifd0
        .as_ref()
        .and_then(|(t, i)| i.get(T_ORIENTATION).and_then(|e| t.uint(e)))
        .filter(|v| (1..=8).contains(v))
        .unwrap_or(1) as u8
}

/// Whether the camera recorded the picture in Adobe RGB rather than sRGB.
/// DCF has a camera say so with ColorSpace "uncalibrated" and the
/// interoperability index R03; some cameras leave the index out (Canon
/// CR3, Olympus), a few write ColorSpace 2, and Nikon, Canon and Pentax RAW
/// files may say it in the MakerNote alone. "Uncalibrated" with R98, DCF's
/// sRGB, is sRGB.
pub fn adobe_rgb(p: &Parsed) -> bool {
    // With a profile, "uncalibrated" says to look there.
    if p.jpeg.as_ref().is_some_and(|info| info.icc) {
        return false;
    }
    let named = p.exif.as_ref().and_then(|(t, exif)| exif.get(0xA001).map(|_| adobe_rgb_in(t, exif)));
    named.unwrap_or(false) || maker_adobe_rgb(p).unwrap_or(false) || (named.is_none() && preview_adobe_rgb(p))
}

/// What the largest preview's own EXIF says: Panasonic RAW files keep their
/// EXIF block whole only in the JPEG they embed.
fn preview_adobe_rgb(p: &Parsed) -> bool {
    let (Some((t, _)), Some(j)) = (&p.ifd0, p.largest_preview()) else { return false };
    jpeg::scan(t.src, j.offset).filter(|info| !info.icc).and_then(|info| info.exif_base).is_some_and(|base| adobe_rgb_at(t.src, base))
}

fn adobe_rgb_in(t: &Tiff, exif: &Ifd) -> bool {
    match exif.get(0xA001).and_then(|e| t.uint(e)) {
        Some(2) => true,
        Some(0xFFFF) => {
            let interop = exif.get(0xA005).and_then(|e| t.uint(e)).and_then(|at| t.ifd(at));
            interop.and_then(|i| t.ascii(i.get(0x0001)?)).is_none_or(|index| index != "R98")
        }
        _ => false,
    }
}

/// [`adobe_rgb`] by the EXIF block (TIFF header first) at `base` alone.
pub fn adobe_rgb_at(src: &Src, base: u64) -> bool {
    let Some((t, off)) = Tiff::open(src, base) else { return false };
    t.ifd(off).and_then(|ifd0| t.uint(ifd0.get(T_EXIF_IFD)?)).and_then(|at| t.ifd(at)).is_some_and(|exif| adobe_rgb_in(&t, &exif))
}

/// The ColorSpace of a Nikon MakerNote (0x001E, 2 for Adobe RGB), a Canon
/// one (0x00B4, likewise) or a Pentax one (0x0037, 1 for Adobe RGB).
fn maker_adobe_rgb(p: &Parsed) -> Option<bool> {
    let mn = p.maker.as_ref()?;
    if let Some((t, off)) = container::nikon_maker_tiff(mn.parent.src, mn) {
        return Some(t.uint(t.ifd(off)?.get(0x001E)?)? == 2);
    }
    if let Some((crate::pentax::Kind::Pentax, t, ifd)) = crate::pentax::maker_ifd(mn) {
        return Some(t.uint(ifd.get(0x0037)?)? == 1);
    }
    let (t, e) = find(p, 0x010F)?;
    if !t.ascii(e)?.starts_with("Canon") {
        return None;
    }
    let t = &mn.parent;
    Some(t.uint(t.ifd_at(mn.pos)?.get(0x00B4)?)? == 2)
}

/// Looks a tag up in the Exif IFD first, then IFD0.
fn find<'p, 'a>(p: &'p Parsed<'a>, tag: u16) -> Option<(&'p Tiff<'a>, &'p Entry)> {
    [&p.exif, &p.ifd0]
        .into_iter()
        .flatten()
        .find_map(|(t, i): &(Tiff, Ifd)| i.get(tag).map(|e| (t, e)))
}

/// Parses standard EXIF GPS IFD (0x8825) into decimal coordinates, altitude and heading.
fn read_gps(p: &Parsed) -> Option<GpsInfo> {
    let (t, ifd) = p.gps.as_ref()?;
    let dms = |tag: u16| -> Option<f64> {
        let v = t.numbers(ifd.get(tag)?);
        if v.len() < 3 || v.iter().any(|x| !x.is_finite() || *x < 0.0) {
            return None;
        }
        Some(v[0] + v[1] / 60.0 + v[2] / 3600.0)
    };
    let mut lat = dms(0x0002)?;
    let mut lon = dms(0x0004)?;
    let lat_ref = ifd.get(0x0001).and_then(|e| t.ascii(e)).unwrap_or_default();
    let lon_ref = ifd.get(0x0003).and_then(|e| t.ascii(e)).unwrap_or_default();
    if lat_ref.eq_ignore_ascii_case("S") {
        lat = -lat;
    }
    if lon_ref.eq_ignore_ascii_case("W") {
        lon = -lon;
    }
    if !lat.is_finite() || !lon.is_finite() || lat.abs() > 90.0 || lon.abs() > 180.0 || (lat == 0.0 && lon == 0.0) {
        return None;
    }
    let altitude = ifd.get(0x0006).and_then(|e| t.number(e)).filter(|v| v.is_finite() && *v >= 0.0 && *v < 30000.0).map(|v| {
        let below = ifd.get(0x0005).and_then(|e| t.uint(e)) == Some(1);
        if below { -(v as f32) } else { v as f32 }
    });
    let direction = ifd
        .get(0x0011)
        .and_then(|e| t.number(e))
        .filter(|v| v.is_finite() && (0.0..=360.0).contains(v))
        .map(|v| v as f32);
    Some(GpsInfo { lat, lon, altitude, direction })
}

/// Formats EXIF LensSpecification (0xA432: [min_fl, max_fl, min_f, max_f]) cleanly.
fn format_lens_spec(v: &[f64]) -> Option<String> {
    if v.len() < 4 || v[0] <= 0.0 || v[1] <= 0.0 || !v[0].is_finite() || !v[1].is_finite() {
        return None;
    }
    let fmt_num = |x: f64| {
        if (x - x.round()).abs() < 0.05 {
            format!("{}", x.round() as i64)
        } else {
            format!("{x:.1}")
        }
    };
    let focal = if (v[0] - v[1]).abs() < 0.1 {
        format!("{}mm", fmt_num(v[0]))
    } else {
        format!("{}-{}mm", fmt_num(v[0]), fmt_num(v[1]))
    };
    if v[2] > 0.3 && v[2] <= 64.0 && v[2].is_finite() {
        let ap = if v[3] > 0.3 && v[3] <= 64.0 && v[3].is_finite() && (v[2] - v[3]).abs() >= 0.05 {
            format!("f/{}-{}", fmt_num(v[2]), fmt_num(v[3]))
        } else {
            format!("f/{}", fmt_num(v[2]))
        };
        Some(format!("{focal} {ap}"))
    } else {
        Some(focal)
    }
}

pub fn read(p: &Parsed) -> Exif {
    let mut x = Exif::default();
    let pick = |tag: u16| find(p, tag);
    let text = |tag| pick(tag).and_then(|(t, e)| t.ascii(e));
    let num = |tag| pick(tag).and_then(|(t, e)| t.number(e));

    x.make = text(0x010F);
    x.model = text(0x0110);
    x.lens = text(0xA434);
    x.lens_spec = pick(0xA432).and_then(|(t, e)| format_lens_spec(&t.numbers(e)));
    x.aperture = num(0x829D).filter(|v| *v > 0.3 && *v <= 128.0).map(|v| v as f32);
    x.shutter = num(0x829A).filter(|v| *v > 0.0 && *v < 36000.0);
    x.focal = num(0x920A).filter(|v| *v > 0.0 && *v < 5000.0).map(|v| v as f32);
    x.bias = num(0x9204).filter(|v| v.abs() < 30.0).map(|v| v as f32);
    x.iso = [0x8827u16, 0x8833, 0x8832]
        .into_iter()
        .filter_map(|tag| pick(tag).and_then(|(t, e)| t.uint(e)))
        .find(|v| *v > 0 && *v != 65535);
    x.datetime = text(0x9003).or_else(|| text(0x0132)).map(|s| {
        // "YYYY:MM:DD HH:MM:SS" -> "YYYY-MM-DD HH:MM:SS"
        let (d, t) = s.split_once(' ').unwrap_or((&s, ""));
        format!("{} {}", d.replace(':', "-"), t).trim().to_string()
    });
    x.subsec = text(0x9291)
        .or_else(|| text(0x9290))
        .or_else(|| text(0x9292))
        .map(|s| s.chars().filter(|c| c.is_ascii_digit()).collect::<String>())
        .filter(|s| !s.is_empty());
    x.tz_offset = text(0x9011)
        .or_else(|| text(0x9010))
        .filter(|s| s.starts_with('+') || s.starts_with('-') || s.eq_ignore_ascii_case("Z"));
    let small = |tag: u16| pick(tag).and_then(|(t, e)| t.uint(e));
    x.focal35 = small(0xA405).filter(|v| (1..5000).contains(v));
    x.program = small(0x8822).filter(|v| (1..=8).contains(v)).map(|v| v as u8);
    x.metering = small(0x9207).filter(|v| (1..=6).contains(v)).map(|v| v as u8);
    x.manual_wb = small(0xA403).map(|v| v == 1);
    let flash_val = small(0x9209).filter(|v| *v <= 0xFFFF);
    x.flash = flash_val.map(|v| v & 1 == 1);
    x.flash_raw = flash_val.map(|v| v as u16);
    x.subject_distance = num(0x9206).filter(|v| *v > 0.0 && *v < 100_000.0 && v.is_finite()).map(|v| v as f32);
    x.body_serial = text(0xA431).filter(|s| s.chars().any(|c| c != '0' && c != '-'));
    x.lens_serial = text(0xA435).filter(|s| s.chars().any(|c| c != '0' && c != '-'));
    x.software = text(0x0131);
    x.artist = text(0x013B);
    // The photographer's notice comes first; an editor's may follow after a NUL.
    x.copyright = text(0x8298);
    x.gps = read_gps(p);
    x.width = pick(0xA002).and_then(|(t, e)| t.uint(e)).filter(|v| *v > 0);
    x.height = pick(0xA003).and_then(|(t, e)| t.uint(e)).filter(|v| *v > 0);
    if x.width.is_none() || x.height.is_none() {
        if let Some(j) = p.largest_preview() {
            x.width = Some(j.width);
            x.height = Some(j.height);
        }
    }
    x
}
