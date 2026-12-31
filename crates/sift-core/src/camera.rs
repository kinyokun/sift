//! Camera-specific RAW & MakerNote parameter extraction across all major
//! brands (Nikon, Sony, Canon, Fujifilm, Panasonic/Leica, Olympus/OM System,
//! Pentax/Ricoh, Apple) plus optical Depth-of-Field / Hyperfocal calculation.
//!
//! All tag IDs, byte offsets, decryption schemes and value tables follow
//! ExifTool's authoritative camera definitions and are verified against real
//! RAW samples in `samples/`.

use crate::container::{self, Format, MakerNote, Parsed};
use crate::exif::Exif;
use crate::io::{u16_at, u32_at, Src};
use crate::level;
use crate::tiff::Tiff;
use serde::Serialize;

/// One key/value tuning parameter inside an in-camera look or film recipe.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct RecipeParam {
    pub key: String,
    pub value: String,
}

/// An in-camera crop region as fractions `[0..1]` of the uncropped frame.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct CameraCrop {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// Extended shooting, optics, stabilization, white balance, recipe, and
/// container parameters decoded from MakerNotes and RAW headers.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct CameraDetails {
    /// Shutter type token: `"mechanical"`, `"electronic"`, `"efcs"`,
    /// `"electronic_hi"`, `"hybrid"`, `"auto_mechanical"`, `"auto_efcs"`.
    pub shutter_type: Option<String>,
    /// Total shutter / image actuation count.
    pub shutter_count: Option<u32>,
    /// Mechanical shutter actuation count (recorded separately on Nikon Z bodies).
    pub mechanical_shutter_count: Option<u32>,
    /// Subject focus distance in metres (None when unknown or at infinity).
    pub focus_distance: Option<f32>,
    /// True when the lens explicitly reports focusing at infinity.
    pub focus_infinity: bool,
    /// Focus distance bracket `[near_m, far_m]` (Canon FocusDistanceLower..Upper).
    pub focus_range: Option<[f32; 2]>,
    /// Hyperfocal distance in metres (computed from focal, sensor CoC, aperture).
    pub hyperfocal: Option<f32>,
    /// Near limit of sharp focus (Depth of Field) in metres.
    pub dof_near: Option<f32>,
    /// Far limit of sharp focus (Depth of Field) in metres (`None` when `dof_near.is_some()` means ∞).
    pub dof_far: Option<f32>,
    /// In-camera crop or aspect ratio mode (e.g. `"DX Crop (1.5×)"`, `"1:1"`, `"APS-C Crop (1.6×)"`).
    pub crop_mode: Option<String>,
    /// Normalized in-camera crop rectangle when the display image shows the uncropped frame.
    pub camera_crop: Option<CameraCrop>,
    /// Optical / IBIS stabilization state and mode (e.g. `"On (Normal)"`, `"Dual2 IS"`, `"Off"`).
    pub stabilization: Option<String>,
    /// In-camera dynamic range optimization (e.g. `"DR400"`, `"Active D-Lighting: Auto"`, `"DRO Lv3"`).
    pub dynamic_range: Option<String>,
    /// In-camera white balance mode (e.g. `"Auto"`, `"Daylight"`, `"Kelvin"`).
    pub wb_mode: Option<String>,
    /// White balance color temperature in Kelvin, when recorded.
    pub wb_kelvin: Option<u32>,
    /// White balance fine-tune shift (e.g. `"R+2 B-4"`, `"A+2 G-1"`).
    pub wb_shift: Option<String>,
    /// In-camera Film Recipe / Picture Control / Picture Style tuning parameters.
    pub recipe: Vec<RecipeParam>,
    /// RAW container bit depth & compression format (e.g. `"14-bit Lossless"`, `"14-bit High Efficiency*"`).
    pub raw_format: Option<String>,
    /// Flash exposure compensation in EV.
    pub flash_bias: Option<f32>,
    /// Camera or sensor temperature in °C.
    pub temperature_c: Option<i16>,
    /// Camera firmware version string.
    pub firmware: Option<String>,
}

/// MakerNote fallbacks for standard EXIF fields that some cameras omit from ExifIFD.
#[derive(Clone, Debug, Default)]
pub struct CameraFallbacks {
    pub lens: Option<String>,
    pub body_serial: Option<String>,
    pub lens_serial: Option<String>,
}

/// Inverse of Sony's MakerNote substitution cipher `c = b^3 mod 249`
/// (bytes >= 249 are unencrypted; `c^55 mod 249` is the exact inverse on 0..249).
pub(crate) fn sony_decipher(c: u8) -> u8 {
    if c >= 249 {
        return c;
    }
    let (mut base, mut exp, mut acc) = (c as u32, 55u32, 1u32);
    while exp > 0 {
        if exp & 1 == 1 {
            acc = (acc * base) % 249;
        }
        base = (base * base) % 249;
        exp >>= 1;
    }
    acc as u8
}

fn clean_serial(s: String) -> Option<String> {
    let t = s.trim();
    if t.is_empty() || !t.chars().any(|c| c != '0' && c != '-' && c != ' ') {
        return None;
    }
    Some(t.to_string())
}

fn push_recipe(out: &mut Vec<RecipeParam>, key: &str, value: impl Into<String>) {
    let v = value.into();
    if !v.is_empty() {
        out.push(RecipeParam { key: key.to_string(), value: v });
    }
}

fn format_signed_int(v: i32) -> String {
    if v > 0 {
        format!("+{v}")
    } else {
        format!("{v}")
    }
}

fn format_signed_step(v: f32) -> String {
    if v.abs() < 0.01 {
        "0".to_string()
    } else if (v - v.round()).abs() < 0.01 {
        let i = v.round() as i32;
        format_signed_int(i)
    } else if v > 0.0 {
        format!("+{v:.2}").trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        format!("{v:.2}").trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

/// Fast MakerNote-only fallback extraction used during folder `brief()` scans
/// so Canon CR3 lenses and Nikon/Canon/Olympus/Pentax body serial numbers are
/// available in sidebar filters without full metadata decoding.
pub fn fast_fallbacks(p: &Parsed, make: Option<&str>) -> CameraFallbacks {
    let mut fb = CameraFallbacks::default();
    let Some(mn) = p.maker.as_ref() else { return fb };
    let upper = make.unwrap_or("").to_ascii_uppercase();

    if upper.starts_with("NIKON") {
        if let Some((t, off)) = container::nikon_maker_tiff(mn.parent.src, mn) {
            if let Some(ifd) = t.ifd(off) {
                fb.body_serial = ifd.get(0x001D).and_then(|e| t.ascii(e)).and_then(clean_serial);
            }
        }
    } else if upper.starts_with("CANON") {
        let t = mn.parent;
        if let Some(ifd) = t.ifd_at(mn.pos) {
            fb.lens = ifd.get(0x0095).and_then(|e| t.ascii(e)).filter(|s| !s.is_empty());
            fb.body_serial = ifd
                .get(0x0096)
                .and_then(|e| t.ascii(e))
                .and_then(clean_serial)
                .or_else(|| ifd.get(0x000C).and_then(|e| t.uint(e)).filter(|&v| v > 0).map(|v| format!("{v:010}")));
        }
    } else if upper.starts_with("PANASONIC") || upper.starts_with("LEICA") {
        if let Some((t, ifd)) = crate::af::panasonic::maker_ifd(mn, &upper) {
            fb.lens = ifd.get(0x0051).and_then(|e| t.ascii(e)).filter(|s| !s.is_empty());
            fb.lens_serial = ifd.get(0x0052).and_then(|e| t.ascii(e)).and_then(clean_serial);
        }
    } else if upper.starts_with("OLYMPUS") || upper.starts_with("OM DIGITAL") || upper.starts_with("OM SYSTEM") {
        if let Some((t, ifd)) = container::olympus_maker_ifd(mn) {
            if let Some(eq) = ifd.get(0x2010).and_then(|e| t.uint(e)).and_then(|o| t.ifd(o)) {
                fb.body_serial = eq.get(0x0101).and_then(|e| t.ascii(e)).and_then(clean_serial);
                fb.lens = eq.get(0x0203).and_then(|e| t.ascii(e)).filter(|s| !s.is_empty());
                fb.lens_serial = eq.get(0x0202).and_then(|e| t.ascii(e)).and_then(clean_serial);
            }
        }
    } else if upper.starts_with("PENTAX") || upper.starts_with("RICOH") || upper.starts_with("ASAHI") {
        if let Some((crate::pentax::Kind::Pentax, t, ifd)) = crate::pentax::maker_ifd(mn) {
            fb.body_serial = ifd.get(0x0229).and_then(|e| t.ascii(e)).and_then(clean_serial);
        }
    }
    fb
}

/// Decodes extended camera parameters and EXIF fallbacks from `p` and `exif`.
pub fn read(src: &Src, p: &Parsed, exif: &Exif, raw: bool) -> (CameraDetails, CameraFallbacks) {
    let mut d = CameraDetails::default();
    let mut fb = CameraFallbacks::default();
    let make = exif.make.as_deref().unwrap_or("").to_ascii_uppercase();
    let model = exif.model.as_deref().unwrap_or("");

    if let Some(mn) = p.maker.as_ref() {
        if make.starts_with("NIKON") {
            read_nikon(p, mn, exif, &mut d, &mut fb);
        } else if make.starts_with("SONY") {
            read_sony(p, exif, model, &mut d, &mut fb);
        } else if make.starts_with("CANON") {
            read_canon(src, p, mn, exif, model, &mut d, &mut fb);
        } else if make.starts_with("FUJIFILM") {
            read_fuji(p, mn, exif, &mut d, &mut fb);
        } else if make.starts_with("PANASONIC") || make.starts_with("LEICA") {
            read_panasonic(p, mn, &make, &mut d, &mut fb);
        } else if make.starts_with("OLYMPUS") || make.starts_with("OM DIGITAL") || make.starts_with("OM SYSTEM") {
            read_olympus(p, mn, &mut d, &mut fb);
        } else if make.starts_with("PENTAX") || make.starts_with("RICOH") || make.starts_with("ASAHI") {
            read_pentax(p, mn, &mut d, &mut fb);
        } else if make.starts_with("APPLE") {
            read_apple(p, mn, &mut d);
        }
    }

    // Generic RAW container fallback if brand decoder did not format it.
    if raw && d.raw_format.is_none() {
        d.raw_format = generic_raw_format(p);
    }

    // Firmware fallback from EXIF Software when it looks like a camera firmware tag.
    if d.firmware.is_none() {
        if let Some(sw) = exif.software.as_deref() {
            d.firmware = extract_firmware(sw, &make);
        }
    }

    // Standard EXIF SubjectDistance (0x9206) fallback when MakerNote had no focus distance.
    if d.focus_distance.is_none() && !d.focus_infinity {
        if let Some(dist) = exif.subject_distance {
            d.focus_distance = Some(dist);
        }
    }

    // Compute Hyperfocal distance and Depth of Field from optical parameters.
    compute_dof(exif, &make, model, &mut d);

    (d, fb)
}

fn generic_raw_format(p: &Parsed) -> Option<String> {
    let r = &p.raw_info;
    if r.is_dng {
        let bits = r.bits_per_sample.map(|b| format!("{b}-bit ")).unwrap_or_default();
        let kind = if r.is_linear_raw {
            "Linear DNG"
        } else {
            match r.compression {
                Some(1) => "Uncompressed DNG",
                Some(7) => "Lossless DNG",
                Some(34892) => "Lossy DNG",
                Some(52546) => "JPEG XL DNG",
                _ => "DNG",
            }
        };
        return Some(format!("{bits}{kind}"));
    }
    if r.is_orf {
        return Some("ORF RAW".to_string());
    }
    let bps = r.bits_per_sample?;
    let comp = match r.compression {
        Some(1) => " Uncompressed",
        Some(7) | Some(34713) => " Lossless",
        Some(32767) => " Compressed",
        _ => " RAW",
    };
    Some(format!("{bps}-bit{comp}"))
}

fn extract_firmware(sw: &str, make_upper: &str) -> Option<String> {
    let s = sw.trim();
    if s.is_empty() {
        return None;
    }
    // Nikon: "Ver.02.00" or "Ver.1.01"
    if let Some(rest) = s.strip_prefix("Ver.").or_else(|| s.strip_prefix("ver.")) {
        let clean = rest.trim().trim_start_matches('0');
        let clean = if clean.starts_with('.') { format!("0{clean}") } else { clean.to_string() };
        return (!clean.is_empty()).then(|| format!("v{clean}"));
    }
    // Sony: "ILCE-7CM2 v1.01", Fuji: "Digital Camera X-M5 Ver1.00"
    if let Some(idx) = s.find("Ver") {
        let rest = s[idx + 3..].trim_start_matches('.').trim();
        if rest.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            return Some(format!("v{}", rest.split_whitespace().next().unwrap_or(rest)));
        }
    }
    if let Some(idx) = s.rfind(" v") {
        let rest = s[idx + 2..].trim();
        if rest.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            return Some(format!("v{}", rest.split_whitespace().next().unwrap_or(rest)));
        }
    }
    // Olympus / OM System: "Version 1.0"
    if let Some(rest) = s.strip_prefix("Version ") {
        let v = rest.trim();
        if v.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            return Some(format!("v{v}"));
        }
    }
    // Pentax / Ricoh: "K-3 Mark III Ver 1.40" or "RICOH GR III Ver. 1.71"
    if make_upper.starts_with("APPLE") && s.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        return Some(format!("iOS {s}"));
    }
    None
}

fn estimate_crop_factor(exif: &Exif, make_upper: &str, model: &str) -> f64 {
    if let (Some(f), Some(f35)) = (exif.focal, exif.focal35) {
        if f > 0.5 && f35 > 0 {
            let ratio = f35 as f64 / f as f64;
            if (0.5..=12.0).contains(&ratio) {
                return ratio;
            }
        }
    }
    let m = model.to_ascii_uppercase();
    if make_upper.starts_with("OLYMPUS") || make_upper.starts_with("OM ") {
        return 2.0;
    }
    if make_upper.starts_with("PANASONIC") {
        if m.contains("S1") || m.contains("S5") || m.contains("S9") {
            return 1.0;
        }
        return 2.0;
    }
    if make_upper.starts_with("FUJIFILM") {
        return if m.contains("GFX") { 0.79 } else { 1.5 };
    }
    if make_upper.starts_with("PENTAX") && m.contains("645") {
        return 0.79;
    }
    if make_upper.starts_with("PENTAX") && (m.contains("K-1") || m.contains("K1")) {
        return 1.0;
    }
    if make_upper.starts_with("PENTAX") || make_upper.starts_with("RICOH") {
        return 1.5;
    }
    if make_upper.starts_with("NIKON")
        && (m.contains("Z 30") || m.contains("Z30") || m.contains("Z 50") || m.contains("Z50") || m.contains("Z FC") || m.contains("ZFC") || m.contains("D500") || m.contains("D7"))
    {
        return 1.5;
    }
    if make_upper.starts_with("SONY") && (m.contains("6000") || m.contains("6100") || m.contains("6300") || m.contains("6400") || m.contains("6500") || m.contains("6600") || m.contains("6700") || m.contains("ZV-E10") || m.contains("NEX")) {
        return 1.5;
    }
    if make_upper.starts_with("CANON") && (m.contains("R7") || m.contains("R10") || m.contains("R50") || m.contains("R100") || m.contains("EOS M")) {
        return 1.6;
    }
    1.0
}

fn compute_dof(exif: &Exif, make_upper: &str, model: &str, d: &mut CameraDetails) {
    let (Some(focal), Some(aperture)) = (exif.focal, exif.aperture) else { return };
    if focal <= 0.5 || aperture <= 0.3 {
        return;
    }
    let crop = estimate_crop_factor(exif, make_upper, model);
    let coc_mm = 0.030 / crop; // 30 µm on 35mm full-frame, scaled by sensor crop factor.
    let f = focal as f64;
    let n = aperture as f64;
    let h_mm = (f * f) / (n * coc_mm) + f;
    if !h_mm.is_finite() || h_mm <= 0.0 {
        return;
    }
    d.hyperfocal = Some((h_mm / 1000.0) as f32);

    if d.focus_infinity {
        d.dof_near = Some((h_mm / 1000.0) as f32);
        d.dof_far = None;
        return;
    }
    if let Some(dist_m) = d.focus_distance {
        let s_mm = dist_m as f64 * 1000.0;
        if s_mm > f {
            let near_mm = (h_mm * s_mm) / (h_mm + (s_mm - f));
            if near_mm.is_finite() && near_mm > 0.0 {
                d.dof_near = Some((near_mm / 1000.0) as f32);
            }
            if s_mm < h_mm {
                let far_mm = (h_mm * s_mm) / (h_mm - (s_mm - f));
                if far_mm.is_finite() && far_mm > near_mm && far_mm < 1_000_000.0 {
                    d.dof_far = Some((far_mm / 1000.0) as f32);
                }
            } else {
                d.dof_far = None; // Infinite far depth of field
            }
        }
    }
}

// --------------------------------------------------------------------- Nikon

fn nikon_nef_compression_name(code: u32) -> Option<&'static str> {
    Some(match code {
        1 => "Lossy",
        2 => "Uncompressed",
        3 => "Lossless",
        4 => "Lossy",
        5..=7 => "Uncompressed",
        8 => "Small",
        9 | 10 => "Uncompressed",
        13 => "High Efficiency",
        14 => "High Efficiency*",
        _ => return None,
    })
}

fn nikon_pc_fmt(raw: u8, div: f32) -> Option<String> {
    match raw {
        0xFF => None,
        0x00 => Some("Auto".to_string()),
        0x01 => Some("User".to_string()),
        0x80 => Some("0".to_string()),
        v => Some(format_signed_step((v as i32 - 0x80) as f32 / div)),
    }
}

fn read_nikon(p: &Parsed, mn: &MakerNote, exif: &Exif, d: &mut CameraDetails, fb: &mut CameraFallbacks) {
    let Some((t, off)) = container::nikon_maker_tiff(mn.parent.src, mn) else { return };
    let Some(ifd) = t.ifd(off) else { return };
    let one = |tag: u16| ifd.get(tag).and_then(|e| t.uint(e));

    // Serial number fallback (also decryption key).
    fb.body_serial = ifd.get(0x001D).and_then(|e| t.ascii(e)).and_then(clean_serial);

    // Shutter counts & mode.
    d.shutter_count = one(0x00A7).filter(|&v| v > 0);
    d.mechanical_shutter_count = one(0x0037).filter(|&v| v > 0);
    d.shutter_type = one(0x0034).and_then(|v| {
        Some(
            match v {
                0 => "mechanical",
                16 | 64 => "electronic",
                48 => "efcs",
                80 => "auto_mechanical",
                81 => "auto_efcs",
                96 => "electronic_hi",
                _ => return None,
            }
            .to_string(),
        )
    });

    // Encrypted LensData (0x0098) -> FocusDistance.
    if let Some(e) = ifd.get(0x0098) {
        if let Some(mut ld) = t.data(e) {
            if ld.len() >= 12 {
                let ver: [u8; 4] = ld[0..4].try_into().unwrap_or([0; 4]);
                let encrypted = &ver >= b"0201";
                if encrypted {
                    if let Some(count) = d.shutter_count {
                        let serial = level::nikon_serial_key(&t, &ifd);
                        level::nikon_decrypt(&mut ld, 4, serial, count);
                    }
                }
                if matches!(&ver, b"0800" | b"0801" | b"0802") && ld.len() >= 0x50 {
                    let lens_id = u16_at(&ld, 0x30, true).unwrap_or(0);
                    if lens_id != 0 {
                        if let Some(raw_fd) = u16_at(&ld, 0x4E, true) {
                            if raw_fd == 0 || raw_fd >= 0xFE00 {
                                d.focus_infinity = true;
                            } else {
                                let val = raw_fd as f64 / 256.0;
                                let dist = 2.0_f64.powf((val - 80.0) / 12.0);
                                if dist.is_finite() {
                                    if dist >= 500.0 {
                                        d.focus_infinity = true;
                                    } else if dist >= 0.01 {
                                        d.focus_distance = Some(dist as f32);
                                    }
                                }
                            }
                        }
                    } else if let Some(&b) = ld.get(0x0B).filter(|&&b| b > 0 && b < 0xFF) {
                        let dist = 0.01 * 10.0_f64.powf(b as f64 / 40.0);
                        if dist.is_finite() && dist < 2000.0 {
                            d.focus_distance = Some(dist as f32);
                        }
                    }
                } else {
                    let idx = if &ver == b"0204" { 0x0A } else { 0x09 };
                    if let Some(&b) = ld.get(idx) {
                        if b == 0xFF {
                            d.focus_infinity = true;
                        } else if b > 0 {
                            let dist = 0.01 * 10.0_f64.powf(b as f64 / 40.0);
                            if dist.is_finite() && dist < 2000.0 {
                                d.focus_distance = Some(dist as f32);
                            }
                        }
                    }
                }
            }
        }
    }

    // CropHiSpeed (0x001B): [mode, full_w, full_h, crop_w, crop_h, crop_x, crop_y]
    if let Some(e) = ifd.get(0x001B) {
        let v = t.uints(e);
        if v.len() >= 7 {
            let label = match v[0] {
                1 => Some("1.3× Crop"),
                2 => Some("DX Crop (1.5×)"),
                3 => Some("5:4"),
                4 => Some("3:2 (1.2×)"),
                6 => Some("16:9"),
                8 => Some("2.7× Crop"),
                9 => Some("DX Movie"),
                10 => Some("1.3× Movie"),
                17 => Some("1:1"),
                _ => None, // 0=Off, 11=FX Uncropped, 12=DX Uncropped
            };
            if let Some(name) = label {
                d.crop_mode = Some(name.to_string());
                let (fw, fh, cw, ch, cx, cy) = (v[1], v[2], v[3], v[4], v[5], v[6]);
                if fw > 0 && fh > 0 && cw > 0 && ch > 0 && (cw < fw || ch < fh) && cx + cw <= fw && cy + ch <= fh {
                    // Only expose camera_crop overlay/apply when the image is uncropped full sensor.
                    let already_cropped = exif
                        .width
                        .zip(exif.height)
                        .is_some_and(|(w, h)| ((w as f64 / h.max(1) as f64) - (cw as f64 / ch as f64)).abs() < 0.02);
                    if !already_cropped {
                        d.camera_crop = Some(CameraCrop {
                            x: cx as f32 / fw as f32,
                            y: cy as f32 / fh as f32,
                            w: cw as f32 / fw as f32,
                            h: ch as f32 / fh as f32,
                        });
                    }
                }
            }
        }
    }

    // VRInfo (0x001F)
    if let Some(vr) = ifd.get(0x001F).and_then(|e| t.data(e)) {
        let is_z = exif.model.as_deref().unwrap_or("").to_ascii_uppercase().contains("Z");
        match vr.get(4).copied() {
            Some(1) => {
                let mode = vr.get(6).and_then(|&m| {
                    if is_z {
                        match m {
                            1 => Some("Normal"),
                            3 => Some("Sport"),
                            _ => None,
                        }
                    } else {
                        match m {
                            0 => Some("Normal"),
                            2 => Some("Active"),
                            3 => Some("Sport"),
                            _ => None,
                        }
                    }
                });
                let kind = vr.get(8).and_then(|&k| match k {
                    2 => Some("IBIS"),
                    3 => Some("IBIS + VR"),
                    _ => None,
                });
                d.stabilization = Some(match (kind, mode) {
                    (Some(k), Some(m)) => format!("{k} ({m})"),
                    (Some(k), None) => k.to_string(),
                    (None, Some(m)) => format!("On ({m})"),
                    (None, None) => "On".to_string(),
                });
            }
            Some(2) => d.stabilization = Some("Off".to_string()),
            _ => {}
        }
    }

    // Active D-Lighting (0x0022)
    if let Some(adl) = one(0x0022) {
        let label = match adl {
            0 => Some("Off"),
            1 => Some("Active D-Lighting Low"),
            3 => Some("Active D-Lighting Normal"),
            5 => Some("Active D-Lighting High"),
            7 => Some("Active D-Lighting Extra High"),
            8 => Some("Active D-Lighting Extra High 1"),
            9 => Some("Active D-Lighting Extra High 2"),
            10 => Some("Active D-Lighting Extra High 3"),
            11 => Some("Active D-Lighting Extra High 4"),
            0xFFFF => Some("Active D-Lighting Auto"),
            _ => None,
        };
        if let Some(s) = label {
            d.dynamic_range = Some(s.to_string());
        }
    }

    // WhiteBalance (0x0005) & WhiteBalanceFineTune (0x003F)
    if let Some(wb) = ifd.get(0x0005).and_then(|e| t.ascii(e)) {
        let wb = wb.trim();
        if !wb.is_empty() {
            d.wb_mode = Some(wb.to_string());
        }
    }
    if let Some(e) = ifd.get(0x003F) {
        let v = t.numbers(e);
        if v.len() >= 2 && (v[0].abs() >= 0.05 || v[1].abs() >= 0.05) {
            let ab = if v[0] > 0.0 {
                format!("B{}", format_signed_step(v[0] as f32).trim_start_matches('+'))
            } else if v[0] < 0.0 {
                format!("A{}", format_signed_step(-v[0] as f32).trim_start_matches('+'))
            } else {
                "0".to_string()
            };
            let gm = if v[1] > 0.0 {
                format!("G{}", format_signed_step(v[1] as f32).trim_start_matches('+'))
            } else if v[1] < 0.0 {
                format!("M{}", format_signed_step(-v[1] as f32).trim_start_matches('+'))
            } else {
                "0".to_string()
            };
            d.wb_shift = Some(format!("{ab} {gm}"));
        }
    }

    // FlashExposureComp (0x0012: 6 bytes, [ev_num: i8, step_num: u8, step_den: u8, ...])
    if let Some(fc) = ifd.get(0x0012).and_then(|e| t.data(e)) {
        if fc.len() >= 3 && fc[2] > 0 {
            let ev = (fc[0] as i8 as f32) * (fc[1] as f32) / (fc[2] as f32);
            if ev.abs() > 0.01 && ev.abs() <= 6.0 {
                d.flash_bias = Some(ev);
            }
        }
    }

    // NEFCompression (0x0093 or Z9/Z8 MakerNotes0x51 offset 0x0A) + BitsPerSample
    let comp_code = one(0x0093).or_else(|| {
        ifd.get(0x0051)
            .and_then(|e| t.data(e))
            .and_then(|b| u16_at(&b, 10, t.le).map(u32::from))
            .filter(|&v| v > 0)
    });
    let comp_str = comp_code.and_then(nikon_nef_compression_name);
    d.raw_format = match (p.raw_info.bits_per_sample, comp_str) {
        (Some(bps), Some(c)) => Some(format!("{bps}-bit {c}")),
        (None, Some(c)) => Some(c.to_string()),
        (Some(bps), None) => Some(format!("{bps}-bit NEF")),
        (None, None) => None,
    };

    // PictureControlData (0x0023) tuning parameters
    if let Some(pc) = ifd.get(0x0023).and_then(|e| t.data(e)) {
        let mut params = Vec::new();
        if pc.starts_with(b"03") && pc.len() >= 70 {
            // PictureControl3 (Z bodies): offsets 55, 57, 59, 61, 63, 65, 67, 69 (div 4)
            let adjust = pc[54];
            if adjust != 0 {
                if let Some(v) = nikon_pc_fmt(pc[55], 4.0).filter(|s| s != "0") {
                    push_recipe(&mut params, "Quick Adjust", v);
                }
                for (off, key) in [
                    (57, "Sharpness"),
                    (59, "Mid-Range Sharpness"),
                    (61, "Clarity"),
                    (63, "Contrast"),
                    (65, "Brightness"),
                    (67, "Saturation"),
                    (69, "Hue"),
                ] {
                    if let Some(v) = nikon_pc_fmt(pc[off], 4.0) {
                        push_recipe(&mut params, key, v);
                    }
                }
            }
        } else if pc.starts_with(b"02") && pc.len() >= 66 {
            let adjust = pc[48];
            if adjust != 0 {
                if let Some(v) = nikon_pc_fmt(pc[49], 4.0).filter(|s| s != "0") {
                    push_recipe(&mut params, "Quick Adjust", v);
                }
                for (off, key) in [
                    (50, "Sharpness"),
                    (52, "Clarity"),
                    (54, "Contrast"),
                    (56, "Brightness"),
                    (58, "Saturation"),
                    (60, "Hue"),
                ] {
                    if let Some(v) = nikon_pc_fmt(pc[off], 4.0) {
                        push_recipe(&mut params, key, v);
                    }
                }
            }
        } else if pc.starts_with(b"01") && pc.len() >= 56 {
            let adjust = pc[48];
            if adjust != 0 {
                for (off, key) in [
                    (50, "Sharpness"),
                    (51, "Contrast"),
                    (52, "Brightness"),
                    (53, "Saturation"),
                    (54, "Hue"),
                ] {
                    if let Some(v) = nikon_pc_fmt(pc[off], 1.0) {
                        push_recipe(&mut params, key, v);
                    }
                }
            }
        }
        d.recipe = params;
    }
}

// ---------------------------------------------------------------------- Sony

fn sony_decipher_u32(data: &[u8], off: usize) -> Option<u32> {
    let b = data.get(off..off + 4)?;
    let dec = [sony_decipher(b[0]), sony_decipher(b[1]), sony_decipher(b[2]), sony_decipher(b[3])];
    Some(u32::from_le_bytes(dec))
}

fn sony_decipher_u16(data: &[u8], off: usize) -> Option<u16> {
    let b = data.get(off..off + 2)?;
    Some(u16::from_le_bytes([sony_decipher(b[0]), sony_decipher(b[1])]))
}

fn sony_tag9050_kind(model: &str, raw_first: u8) -> Option<char> {
    let m = model.trim();
    if m.starts_with("DSC-") || m.starts_with("Stellar") {
        return None;
    }
    if matches_any_prefix(m, &["ILCE-6700", "ILCE-7CM2", "ILCE-7CR", "ZV-E1", "ZV-E10M2"])
        || (m.starts_with("ILCE-1M2") && raw_first == 0)
    {
        return Some('d');
    }
    if matches_any_prefix(m, &["ILCE-1", "ILCE-7M4", "ILCE-7RM5", "ILCE-7SM3", "ILME-FX3"]) {
        return Some('c');
    }
    if matches_any_prefix(
        m,
        &[
            "ILCE-6100", "ILCE-6300", "ILCE-6400", "ILCE-6500", "ILCE-6600",
            "ILCE-7C", "ILCE-7M3", "ILCE-7RM2", "ILCE-7RM3", "ILCE-7RM4",
            "ILCE-7SM2", "ILCE-9", "ILCA-99M2", "ZV-E10",
        ],
    ) {
        return Some('b');
    }
    Some('a')
}

fn matches_any_prefix(s: &str, prefixes: &[&str]) -> bool {
    prefixes.iter().any(|p| {
        if let Some(rest) = s.strip_prefix(p) {
            rest.is_empty() || !rest.as_bytes()[0].is_ascii_alphanumeric() || rest.starts_with('A')
        } else {
            false
        }
    })
}

/// A private key for grouping pictures when EXIF has no body serial.
/// Internal serials need not match the number printed on the body. Keep
/// them distinct from that number and out of the displayed EXIF fields.
pub(crate) fn stack_body_id(p: &Parsed, make: &str, model: &str) -> Option<String> {
    let mn = p.maker.as_ref()?;
    let upper = make.to_ascii_uppercase();
    let internal = if upper.starts_with("FUJIFILM") {
        let (t, ifd) = crate::af::fuji::maker_ifd(mn)?;
        clean_serial(t.ascii(ifd.get(0x0010)?)?)?
    } else if upper.starts_with("PANASONIC") || upper.starts_with("LEICA") {
        let (t, ifd) = crate::af::panasonic::maker_ifd(mn, &upper)?;
        clean_serial(t.ascii(ifd.get(0x0025)?)?)?
    } else if upper.starts_with("SONY") {
        let (t, ifd) = container::sony_maker_ifd(p)?;
        let data = t.data(ifd.get(0x9050)?)?;
        // Sony Tag9050 has several layouts. In particular, the fallback
        // layout for an unknown model is not evidence of a serial number.
        let (offset, len) = match sony_tag9050_kind(model, *data.first()?)? {
            'a' if matches!(model, "ILCE-3000" | "ILCE-3500" | "ILCE-5000" | "ILCE-5100" | "ILCE-6000" | "ILCE-7" | "ILCE-7M2" | "ILCE-7R" | "ILCE-7S") => (0x7c, 4),
            'b' => (0x88, 6),
            'c' if model == "ILCE-1" => (0x8a, 6),
            'c' => (0x88, 6),
            'd' if matches!(model, "ILCE-6700" | "ILCE-7CM2" | "ILCE-7CR" | "ZV-E1") => (0x38, 6),
            _ => return None,
        };
        let bytes = data.get(offset..offset + len)?;
        if bytes.iter().all(|&b| b == 0) || bytes.iter().all(|&b| b == 0xff) {
            return None;
        }
        bytes.iter().map(|&b| format!("{:02x}", sony_decipher(b))).collect()
    } else {
        return fast_fallbacks(p, Some(make)).body_serial;
    };
    Some(format!("internal-{internal}"))
}

fn read_sony(p: &Parsed, _exif: &Exif, model: &str, d: &mut CameraDetails, _fb: &mut CameraFallbacks) {
    let Some((t, ifd)) = container::sony_maker_ifd(p) else { return };
    let one = |tag: u16| ifd.get(tag).and_then(|e| t.uint(e));
    let mut apsc_crop = false;

    // Tag 0x9050 (enciphered ShutterCount, Shutter, APS-CSizeCapture)
    if let Some(raw9050) = ifd.get(0x9050).and_then(|e| t.data(e)) {
        if let Some(first) = raw9050.first().copied() {
            match sony_tag9050_kind(model, first) {
                Some('a') => {
                    d.shutter_count = sony_decipher_u32(&raw9050, 0x0032).map(|v| v & 0x00FF_FFFF).filter(|&v| v > 0);
                    if model.starts_with("ILCE-7") || model.starts_with("SLT-A99") {
                        apsc_crop = raw9050.get(0x0114).map(|&b| sony_decipher(b)) == Some(1);
                    }
                }
                Some('b') => {
                    d.shutter_count = sony_decipher_u32(&raw9050, 0x003A).map(|v| v & 0x00FF_FFFF).filter(|&v| v > 0);
                    let apsc_off = if model.starts_with("ILCE-7RM2") || model.starts_with("ILCE-7SM2") {
                        0x021A
                    } else {
                        0x0114
                    };
                    if model.starts_with("ILCE-7") || model.starts_with("ILCE-9") || model.starts_with("ILCA-99") {
                        apsc_crop = raw9050.get(apsc_off).map(|&b| sony_decipher(b)) == Some(1);
                    }
                }
                Some('c') => {
                    d.shutter_count = sony_decipher_u32(&raw9050, 0x003A).map(|v| v & 0x00FF_FFFF).filter(|&v| v > 0);
                    if let (Some(a), Some(b), Some(c)) = (
                        sony_decipher_u16(&raw9050, 0x0026),
                        sony_decipher_u16(&raw9050, 0x0028),
                        sony_decipher_u16(&raw9050, 0x002A),
                    ) {
                        if a == 0 && b == 0 && c == 0 {
                            d.shutter_type = Some("electronic".to_string());
                        }
                    }
                }
                Some('d') => {
                    d.shutter_count = sony_decipher_u32(&raw9050, 0x000A).map(|v| v & 0x00FF_FFFF).filter(|&v| v > 0);
                }
                _ => {}
            }
        }
    }

    // Tag 0x9416 (enciphered APS-CSizeCapture on newer Alpha bodies)
    if !apsc_crop {
        if let Some(raw9416) = ifd.get(0x9416).and_then(|e| t.data(e)) {
            let apsc_off = if matches_any_prefix(model, &["ILCE-1", "ILCE-7SM3", "ILME-FX3"]) && !model.starts_with("ILCE-1M2") {
                Some(0x08B5)
            } else if model.starts_with("ILCE-7M4") {
                Some(0x08B7)
            } else if matches_any_prefix(model, &["ILCE-1M2", "ILCE-7CM2", "ILCE-7CR", "ILCE-7RM5", "ZV-E1"]) {
                Some(0x08E5)
            } else {
                None
            };
            if let Some(off) = apsc_off {
                apsc_crop = raw9416.get(off).map(|&b| sony_decipher(b)) == Some(1);
            }
        }
    }
    if apsc_crop {
        d.crop_mode = Some("APS-C Crop (1.5×)".to_string());
    }

    // Shutter type via ElectronicFrontCurtainShutter (0x201A) if not already detected as silent electronic
    if d.shutter_type.is_none() {
        if let Some(efcs) = one(0x201A) {
            d.shutter_type = match efcs {
                1 => Some("efcs".to_string()),
                0 => Some("mechanical".to_string()),
                _ => None,
            };
        }
    }

    // ImageStabilization (0xB026)
    if let Some(is) = one(0xB026) {
        d.stabilization = match is {
            0 => Some("Off".to_string()),
            1 => Some("On".to_string()),
            _ => None,
        };
    }

    // DynamicRangeOptimizer (0xB025)
    if let Some(dro) = one(0xB025) {
        d.dynamic_range = match dro {
            0 => Some("Off".to_string()),
            1 => Some("DRO Standard".to_string()),
            2 => Some("DRO Advanced Auto".to_string()),
            3 => Some("DRO Auto".to_string()),
            8..=12 => Some(format!("DRO Adv Lv{}", dro - 7)),
            16..=20 => Some(format!("DRO Lv{}", dro - 15)),
            _ => None,
        };
    }

    // WhiteBalance (0x0115), ColorTemperature (0xB021), ColorCompensationFilter (0xB022), WBFineTune (0x0112)
    if let Some(wb) = one(0x0115) {
        d.wb_mode = match wb {
            0x00 => Some("Auto".to_string()),
            0x01 => Some("Kelvin".to_string()),
            0x10 => Some("Daylight".to_string()),
            0x20 => Some("Cloudy".to_string()),
            0x30 => Some("Shade".to_string()),
            0x40 => Some("Tungsten".to_string()),
            0x50 => Some("Flash".to_string()),
            0x60 => Some("Fluorescent".to_string()),
            0x70 => Some("Custom".to_string()),
            0x80 => Some("Underwater".to_string()),
            _ => None,
        };
    }
    d.wb_kelvin = one(0xB021).filter(|&k| (1500..=15000).contains(&k));
    if let Some(e) = ifd.get(0x0112) {
        let v = t.ints(e);
        if v.len() >= 2 && (v[0] != 0 || v[1] != 0) {
            d.wb_shift = Some(format!("A{} G{}", format_signed_int(v[0]), format_signed_int(v[1])));
        }
    } else if let Some(gm) = ifd.get(0xB022).and_then(|e| t.ints(e).first().copied()).filter(|&v| v != 0 && v.abs() <= 20) {
        d.wb_shift = Some(if gm > 0 { format!("G{gm}") } else { format!("M{}", -gm) });
    }

    // FlashExposureComp (0x0104)
    if let Some(ev) = ifd.get(0x0104).and_then(|e| t.number(e)).filter(|v| v.abs() > 0.01 && v.abs() <= 6.0) {
        d.flash_bias = Some(ev as f32);
    }

    // CameraTemperature (Tag9403 byte 0x05 when byte 0x04 in 1..100), fallback AmbientTemperature (Tag9402 byte 0x04 when byte 0x02 == 0xFF)
    if let Some(raw9403) = ifd.get(0x9403).and_then(|e| t.data(e)).filter(|b| b.len() > 5) {
        let test2 = sony_decipher(raw9403[4]);
        if (1..100).contains(&test2) {
            let temp = sony_decipher(raw9403[5]) as i8 as i16;
            if (-20..=90).contains(&temp) {
                d.temperature_c = Some(temp);
            }
        }
    }
    if d.temperature_c.is_none() {
        if let Some(raw9402) = ifd.get(0x9402).and_then(|e| t.data(e)).filter(|b| b.len() > 4) {
            if sony_decipher(raw9402[2]) == 0xFF {
                let temp = sony_decipher(raw9402[4]) as i8 as i16;
                if (-20..=90).contains(&temp) {
                    d.temperature_c = Some(temp);
                }
            }
        }
    }

    // Sony Clarity (0x2036) & Creative Style params (0x2004 Contrast, 0x2005 Saturation, 0x2006 Sharpness)
    let mut recipe = Vec::new();
    for (tag, key) in [(0x2004u16, "Contrast"), (0x2005, "Saturation"), (0x2006, "Sharpness"), (0x2036, "Clarity")] {
        if let Some(v) = ifd.get(tag).and_then(|e| t.ints(e).first().copied()).filter(|&v| v != 0 && v.abs() <= 20) {
            push_recipe(&mut recipe, key, format_signed_int(v));
        }
    }
    d.recipe = recipe;

    // RAW Format: SubIFD 0x7000 SonyRawFileType or MakerNote 0x2029 RAWFileType
    let raw_kind = match p.raw_info.sony_raw_file_type {
        Some(0) => Some("14-bit Uncompressed".to_string()),
        Some(1) => Some("12-bit Uncompressed".to_string()),
        Some(2) => Some("Compressed RAW".to_string()),
        Some(3) | Some(4) => Some("14-bit Lossless".to_string()),
        _ => match one(0x2029) {
            Some(0) => Some("Compressed RAW".to_string()),
            Some(1) => Some(match p.raw_info.bits_per_sample {
                Some(b) => format!("{b}-bit Uncompressed"),
                None => "Uncompressed RAW".to_string(),
            }),
            Some(2) => Some(match p.raw_info.bits_per_sample {
                Some(b) => format!("{b}-bit Lossless"),
                None => "Lossless RAW".to_string(),
            }),
            _ => None,
        },
    };
    d.raw_format = raw_kind;
}

// --------------------------------------------------------------------- Canon

/// ExifTool's `CanonEv` decoder (1/3 EV = 0x0C, 2/3 EV = 0x14, 1 EV = 0x20).
fn canon_ev(val: i16) -> f32 {
    let sign = if val < 0 { -1.0 } else { 1.0 };
    let v = (val as i32).abs();
    let frac = match v & 0x1F {
        0x0C => 32.0 / 3.0,
        0x14 => 64.0 / 3.0,
        other => other as f32,
    };
    sign * ((v & !0x1F) as f32 + frac) / 32.0
}

/// Reads Canon CR3 `CTMD` track (Track 4) for `CameraInfo` (`0x000d`) ShutterCount
/// on EOS R5, R6, R6 Mark II, and PowerShot G5 X Mark II.
fn canon_cr3_shutter_count(src: &Src, p: &Parsed, model: &str) -> Option<u32> {
    let (ctmd_off, ctmd_len) = p.raw_info.cr3_ctmd?;
    let target_off = if model.contains("EOS R6m2") || model.contains("EOS R6 Mark II") {
        0x0D29usize
    } else if model.contains("EOS R5") || model.contains("EOS R6") {
        0x0AF1usize
    } else if model.contains("G5 X Mark II") {
        0x0A95usize
    } else {
        return None;
    };
    let blob = src.read(ctmd_off, ctmd_len as usize)?;
    let mut pos = 0usize;
    while pos + 12 <= blob.len() {
        let size = u32_at(&blob, pos, true)? as usize;
        let rec_type = u16_at(&blob, pos + 4, true)?;
        if size < 12 || pos + size > blob.len() {
            break;
        }
        // Types 7, 8, 9 hold ExifInfo sub-records: [len: u32 LE][tag: u32 LE][payload].
        if matches!(rec_type, 7..=9) {
            let mut ep = pos + 12;
            let eend = pos + size;
            while ep + 8 <= eend {
                let elen = u32_at(&blob, ep, true)? as usize;
                let etag = u32_at(&blob, ep + 4, true)?;
                if elen < 8 || ep + elen > eend {
                    break;
                }
                if etag == 0x927C {
                    let tiff_abs = ctmd_off + (ep + 8) as u64;
                    if let Some((t, ifd_off)) = Tiff::open(src, tiff_abs) {
                        if let Some(ifd) = t.ifd(ifd_off) {
                            if let Some(ci) = ifd.get(0x000D).and_then(|e| t.data(e)) {
                                if let Some(cnt) = u32_at(&ci, target_off, true).filter(|&v| v > 0 && v < 50_000_000) {
                                    return Some(cnt);
                                }
                            }
                        }
                    }
                }
                ep += elen;
            }
        }
        pos += size;
    }
    None
}

fn canon_wb_name(code: i16) -> Option<&'static str> {
    Some(match code {
        0 => "Auto",
        1 => "Daylight",
        2 => "Cloudy",
        3 => "Tungsten",
        4 => "Fluorescent",
        5 => "Flash",
        6 => "Custom",
        7 => "B&W",
        8 => "Shade",
        9 => "Kelvin",
        14 => "Daylight Fluorescent",
        15 => "Custom 1",
        16 => "Custom 2",
        17 => "Underwater",
        18 => "Custom 3",
        19 => "Custom 4",
        23 => "Auto (Ambience)",
        _ => return None,
    })
}

fn read_canon(src: &Src, p: &Parsed, mn: &MakerNote, exif: &Exif, model: &str, d: &mut CameraDetails, fb: &mut CameraFallbacks) {
    let t = mn.parent;
    let Some(ifd) = t.ifd_at(mn.pos) else { return };
    let words = |tag: u16| -> Vec<i16> {
        ifd.get(tag)
            .and_then(|e| t.data(e))
            .map(|b| container::u16s(&b, t.le).into_iter().map(|v| v as i16).collect())
            .unwrap_or_default()
    };

    // LensModel (0x0095), Serial fallback (0x0096 / 0x000C), FirmwareVersion (0x0007).
    fb.lens = ifd.get(0x0095).and_then(|e| t.ascii(e)).filter(|s| !s.is_empty());
    fb.body_serial = ifd
        .get(0x0096)
        .and_then(|e| t.ascii(e))
        .and_then(clean_serial)
        .or_else(|| ifd.get(0x000C).and_then(|e| t.uint(e)).filter(|&v| v > 0).map(|v| format!("{v:010}")));
    if let Some(fw) = ifd.get(0x0007).and_then(|e| t.ascii(e)) {
        let s = fw.strip_prefix("Firmware Version ").unwrap_or(&fw).trim();
        if !s.is_empty() {
            d.firmware = Some(if s.starts_with('v') { s.to_string() } else { format!("v{s}") });
        }
    }

    // CR3 Track4 CTMD ShutterCount
    if p.format == Format::Cr3 {
        d.shutter_count = canon_cr3_shutter_count(src, p, model);
    }

    // CameraSettings (0x0001)
    let cs = words(0x0001);
    if let Some(&q) = cs.get(3) {
        let q_str = match q {
            4 => Some("RAW"),
            7 => Some("CRAW"),
            130 => Some("Light RAW"),
            131 => Some("Standard RAW"),
            _ => None,
        };
        if let Some(qs) = q_str {
            d.raw_format = Some(match p.raw_info.bits_per_sample {
                Some(bps) => format!("{bps}-bit {qs}"),
                None => qs.to_string(),
            });
        }
    }
    if let Some(&is) = cs.get(34) {
        d.stabilization = match is {
            0 | 256 => Some("Off".to_string()),
            1 | 257 => Some("On".to_string()),
            2 | 258 => Some("On (Shoot Only)".to_string()),
            3 | 259 => Some("On (Panning)".to_string()),
            4 | 260 => Some("On (Dynamic)".to_string()),
            _ => None,
        };
    }

    // ShotInfo (0x0004)
    let si = words(0x0004);
    if let Some(&wb) = si.get(7) {
        d.wb_mode = canon_wb_name(wb).map(str::to_string);
    }
    if let Some(&temp) = si.get(12).filter(|&&v| v > 0 && v < 250) {
        let c = temp - 128;
        if (-30..=90).contains(&c) {
            d.temperature_c = Some(c);
        }
    }
    if let Some(&fc) = si.get(15).filter(|&&v| v != 0 && v != -1) {
        let ev = canon_ev(fc);
        if ev.abs() > 0.01 && ev.abs() <= 6.0 {
            d.flash_bias = Some(ev);
        }
    }

    // FileInfo (0x0093): FocusDistanceUpper/Lower (20, 21), ShutterMode (23)
    let fi = words(0x0093);
    if let Some(&sm) = fi.get(23) {
        d.shutter_type = match sm {
            0 => Some("mechanical".to_string()),
            1 => Some("efcs".to_string()),
            2 => Some("electronic".to_string()),
            _ => None,
        };
    }
    // Focus distance: prefer FileInfo words 20/21, fallback to ShotInfo words 19/20.
    let focus_pair = fi
        .get(20)
        .zip(fi.get(21))
        .map(|(&u, &l)| (u as u16, l as u16))
        .filter(|&(u, _)| u > 0)
        .or_else(|| si.get(19).zip(si.get(20)).map(|(&u, &l)| (u as u16, l as u16)).filter(|&(u, _)| u > 0));
    if let Some((upper_cm, lower_cm)) = focus_pair {
        let lower_m = lower_cm as f32 / 100.0;
        if upper_cm == 65535 {
            if lower_cm == 65535 || lower_cm == 0 {
                d.focus_infinity = true;
            } else {
                // Upper is infinity, lower is finite: report lower bound and range.
                d.focus_distance = Some(lower_m);
            }
        } else {
            let upper_m = upper_cm as f32 / 100.0;
            if lower_cm > 0 && lower_cm <= upper_cm {
                d.focus_distance = Some((lower_m + upper_m) * 0.5);
                if (upper_m - lower_m) >= 0.02 {
                    d.focus_range = Some([lower_m, upper_m]);
                }
            } else {
                d.focus_distance = Some(upper_m);
            }
        }
    }

    // AspectInfo (0x009A): [aspect_ratio, crop_w, crop_h, crop_l, crop_t]
    if let Some(e) = ifd.get(0x009A) {
        let a = t.uints(e);
        if let Some(&ar) = a.first() {
            let mode = match ar {
                1 => Some("1:1"),
                2 => Some("4:3"),
                7 => Some("16:9"),
                8 => Some("4:5"),
                12 => Some("APS-H Crop (1.3×)"),
                13 => Some("APS-C Crop (1.6×)"),
                258 => Some("4:3 Crop"),
                _ => None, // 0 = native 3:2
            };
            if let Some(m) = mode {
                d.crop_mode = Some(m.to_string());
                if a.len() >= 5 {
                    let (cw, ch, cl, ct) = (a[1], a[2], a[3], a[4]);
                    if let (Some(fw), Some(fh)) = (exif.width, exif.height) {
                        if cw > 0 && ch > 0 && (cw < fw || ch < fh) && cl + cw <= fw && ct + ch <= fh {
                            d.camera_crop = Some(CameraCrop {
                                x: cl as f32 / fw as f32,
                                y: ct as f32 / fh as f32,
                                w: cw as f32 / fw as f32,
                                h: ch as f32 / fh as f32,
                            });
                        }
                    }
                }
            }
        }
    }

    // Processing (0x00A0): WB (8), ColorTemp (9), WBShiftAB (12), WBShiftGM (13)
    let proc = words(0x00A0);
    if d.wb_mode.is_none() {
        if let Some(&wb) = proc.get(8) {
            d.wb_mode = canon_wb_name(wb).map(str::to_string);
        }
    }
    d.wb_kelvin = proc
        .get(9)
        .copied()
        .filter(|&k| (1500..=15000).contains(&k))
        .map(|k| k as u32)
        .or_else(|| ifd.get(0x00AE).and_then(|e| t.uint(e)).filter(|&k| (1500..=15000).contains(&k)));
    if let (Some(&ab), Some(&gm)) = (proc.get(12), proc.get(13)) {
        if ab != 0 || gm != 0 {
            let s_ab = if ab > 0 { format!("A{ab}") } else if ab < 0 { format!("B{}", -ab) } else { "0".to_string() };
            let s_gm = if gm > 0 { format!("G{gm}") } else if gm < 0 { format!("M{}", -gm) } else { "0".to_string() };
            d.wb_shift = Some(format!("{s_ab} {s_gm}"));
        }
    }

    // LightingOpt (0x4018): i32 word 2 = AutoLightingOptimizer, word 3 = HighlightTonePriority
    if let Some(e) = ifd.get(0x4018) {
        let lo = t.ints(e);
        let htp = lo.get(3).copied().unwrap_or(0);
        let alo = lo.get(2).copied();
        if htp > 0 {
            d.dynamic_range = Some(if htp == 2 {
                "Highlight Tone Priority D+2".to_string()
            } else {
                "Highlight Tone Priority (D+)".to_string()
            });
        } else if let Some(v) = alo {
            d.dynamic_range = match v {
                0 => Some("ALO Standard".to_string()),
                1 => Some("ALO Low".to_string()),
                2 => Some("ALO Strong".to_string()),
                3 => Some("Off".to_string()),
                _ => None,
            };
        }
    }

    // Picture Style tuning recipe (non-zero adjustments from CameraSettings & Processing)
    let mut recipe = Vec::new();
    if let Some(&sh) = proc.get(2).filter(|&&v| v > 0 && v <= 10) {
        // Only show if other style params are non-zero or sharpness is customized
        if cs.get(13).is_some_and(|&v| v != 0 && v != 0x7FFF)
            || cs.get(14).is_some_and(|&v| v != 0 && v != 0x7FFF)
            || cs.get(45).is_some_and(|&v| v != 0 && v != 0x7FFF)
            || cs.get(51).is_some_and(|&v| v != 0 && v != 0x7FFF)
        {
            push_recipe(&mut recipe, "Sharpness", format!("{sh}"));
        }
    }
    for (idx, key) in [(13usize, "Contrast"), (14, "Saturation"), (45, "Color Tone"), (51, "Clarity")] {
        if let Some(&v) = cs.get(idx).filter(|&&v| v != 0 && v != 0x7FFF && v.abs() <= 10) {
            push_recipe(&mut recipe, key, format_signed_int(v as i32));
        }
    }
    d.recipe = recipe;
}

// ------------------------------------------------------------------ Fujifilm

fn read_fuji(p: &Parsed, mn: &MakerNote, _exif: &Exif, d: &mut CameraDetails, fb: &mut CameraFallbacks) {
    let Some((t, ifd)) = crate::af::fuji::maker_ifd(mn) else { return };
    let one = |tag: u16| ifd.get(tag).and_then(|e| t.uint(e));
    let one_i = |tag: u16| ifd.get(tag).and_then(|e| t.ints(e).first().copied());

    // InternalSerialNumber fallback if EXIF BodySerialNumber absent
    fb.body_serial = ifd.get(0x0010).and_then(|e| t.ascii(e)).and_then(clean_serial);

    // ImageCount (0x1438: lower 15 bits)
    d.shutter_count = one(0x1438).map(|v| v & 0x7FFF).filter(|&v| v > 0);

    // ShutterType (0x1050)
    d.shutter_type = one(0x1050).and_then(|v| {
        Some(
            match v {
                0 => "mechanical",
                1 | 2 => "electronic",
                3 => "efcs",
                _ => return None,
            }
            .to_string(),
        )
    });

    // CropMode (0x104D)
    d.crop_mode = one(0x104D).and_then(|v| {
        Some(
            match v {
                1 => "Full-Frame (GFX)",
                2 => "Sports Finder (1.25×)",
                4 => "Electronic 1.25× Crop",
                8 => "Digital Tele-Conv",
                _ => return None,
            }
            .to_string(),
        )
    });

    // ImageStabilization (0x1422: [type, mode, ...])
    if let Some(e) = ifd.get(0x1422) {
        let v = t.uints(e);
        if v.len() >= 2 {
            let kind = match v[0] {
                0 => "None",
                1 => "Optical",
                2 => "IBIS/OIS",
                3 => "OIS",
                258 => "IBIS/OIS + DIS",
                512 => "Digital",
                _ => "",
            };
            d.stabilization = match v[1] {
                0 => Some("Off".to_string()),
                1 => Some(if kind.is_empty() || kind == "None" { "On (Continuous)".to_string() } else { format!("{kind} (Continuous)") }),
                2 => Some(if kind.is_empty() || kind == "None" { "On (Shoot Only)".to_string() } else { format!("{kind} (Shoot Only)") }),
                _ => (!kind.is_empty() && kind != "None").then(|| kind.to_string()),
            };
        }
    }

    // DynamicRange: DevelopmentDynamicRange (0x1403) + DRangePriority (0x1443/1444/1445)
    let dr_prio = one(0x1443).and_then(|p_mode| match p_mode {
        0 => one(0x1444).and_then(|a| match a {
            1 => Some("DR-P Auto (Weak)"),
            2 => Some("DR-P Auto (Strong)"),
            3 => Some("DR-P Auto (Plus)"),
            _ => None,
        }),
        1 => one(0x1445).and_then(|f| match f {
            1 => Some("DR-P Weak"),
            2 => Some("DR-P Strong"),
            _ => None,
        }),
        _ => None,
    });
    if let Some(s) = dr_prio {
        d.dynamic_range = Some(s.to_string());
    } else if let Some(dr) = one(0x1403).filter(|&v| v > 0) {
        d.dynamic_range = Some(format!("DR{dr}"));
    } else if let Some(dr) = one(0x1400) {
        d.dynamic_range = match dr {
            1 => Some("DR100".to_string()),
            3 => Some("Wide".to_string()),
            _ => None,
        };
    }

    // WhiteBalance (0x1002), ColorTemperature (0x1005), WhiteBalanceFineTune (0x100A)
    if let Some(wb) = one(0x1002) {
        d.wb_mode = match wb {
            0x0000 => Some("Auto".to_string()),
            0x0001 => Some("Auto (White Priority)".to_string()),
            0x0002 => Some("Auto (Ambience)".to_string()),
            0x0100 => Some("Daylight".to_string()),
            0x0200 => Some("Cloudy".to_string()),
            0x0300 => Some("Daylight Fluorescent".to_string()),
            0x0301 => Some("Day White Fluorescent".to_string()),
            0x0302 => Some("White Fluorescent".to_string()),
            0x0303 => Some("Warm White Fluorescent".to_string()),
            0x0400 => Some("Incandescent".to_string()),
            0x0500 => Some("Flash".to_string()),
            0x0600 => Some("Underwater".to_string()),
            0x0F00..=0x0F04 => Some("Custom".to_string()),
            0x0FF0 => Some("Kelvin".to_string()),
            _ => None,
        };
    }
    d.wb_kelvin = one(0x1005).filter(|&k| (1500..=15000).contains(&k));
    if let Some(e) = ifd.get(0x100A) {
        let v = t.ints(e);
        if v.len() >= 2 && (v[0] != 0 || v[1] != 0) {
            // Modern X-Trans cameras store R/B fine-tune in multiples of 20 (each ±20 = ±1 step on the camera dial).
            let scale = if (v[0] % 20 == 0 && v[1] % 20 == 0) && (v[0].abs() >= 20 || v[1].abs() >= 20) {
                20
            } else {
                1
            };
            let (r, b) = (v[0] / scale, v[1] / scale);
            d.wb_shift = Some(format!("R{} B{}", format_signed_int(r), format_signed_int(b)));
        }
    }

    // FlashExposureComp (0x1011)
    if let Some(ev) = ifd.get(0x1011).and_then(|e| t.number(e)).filter(|v| v.abs() > 0.01 && v.abs() <= 6.0) {
        d.flash_bias = Some(ev as f32);
    }

    // RAW Format from FujiIFD (BitsPerSample + Lossless/Lossy/Uncompressed strip header)
    let bps = p.raw_info.bits_per_sample;
    let comp = match p.raw_info.fuji_compression {
        Some(0) => Some("Uncompressed"),
        Some(1) => Some("Lossless"),
        Some(2) => Some("Compressed"),
        _ => None,
    };
    d.raw_format = match (bps, comp) {
        (Some(b), Some(c)) => Some(format!("{b}-bit {c}")),
        (Some(b), None) => Some(format!("{b}-bit RAF")),
        (None, Some(c)) => Some(format!("RAF {c}")),
        (None, None) => None,
    };

    // Full Fujifilm Film Recipe parameters!
    let mut recipe = Vec::new();
    if let Some(hl) = one_i(0x1041) {
        push_recipe(&mut recipe, "Highlight", format_signed_step(-hl as f32 / 16.0));
    }
    if let Some(sh) = one_i(0x1040) {
        push_recipe(&mut recipe, "Shadow", format_signed_step(-sh as f32 / 16.0));
    }
    if let Some(sat) = one(0x1003) {
        let color = match sat {
            0x0000 => Some("0"),
            0x0080 => Some("+1"),
            0x0100 => Some("+2"),
            0x00C0 => Some("+3"),
            0x00E0 => Some("+4"),
            0x0180 => Some("-1"),
            0x0400 => Some("-2"),
            0x04C0 => Some("-3"),
            0x04E0 => Some("-4"),
            _ => None,
        };
        if let Some(c) = color {
            push_recipe(&mut recipe, "Color", c);
        }
    }
    if let Some(sharp) = one(0x1001) {
        let s = match sharp {
            0x00 => Some("-4"),
            0x01 => Some("-3"),
            0x02 => Some("-2"),
            0x82 => Some("-1"),
            0x03 => Some("0"),
            0x84 => Some("+1"),
            0x04 => Some("+2"),
            0x05 => Some("+3"),
            0x06 => Some("+4"),
            _ => None,
        };
        if let Some(s) = s {
            push_recipe(&mut recipe, "Sharpness", s);
        }
    }
    if let Some(nr) = one(0x100E) {
        let s = match nr {
            0x000 => Some("0"),
            0x180 => Some("+1"),
            0x100 => Some("+2"),
            0x1C0 => Some("+3"),
            0x1E0 => Some("+4"),
            0x280 => Some("-1"),
            0x200 => Some("-2"),
            0x2C0 => Some("-3"),
            0x2E0 => Some("-4"),
            _ => None,
        };
        if let Some(s) = s {
            push_recipe(&mut recipe, "High ISO NR", s);
        }
    }
    if let Some(cl) = one_i(0x100F).filter(|&v| v.abs() <= 5000) {
        push_recipe(&mut recipe, "Clarity", format_signed_int(cl / 1000));
    }
    let grain_r = one_i(0x1047);
    let grain_s = one(0x104C);
    if let Some(r) = grain_r {
        let rs = match r {
            0 => Some("Off"),
            32 => Some("Weak"),
            64 => Some("Strong"),
            _ => None,
        };
        if let Some(rs) = rs {
            let val = if r == 0 {
                "Off".to_string()
            } else {
                match grain_s {
                    Some(16) => format!("{rs} · Small"),
                    Some(32) => format!("{rs} · Large"),
                    _ => rs.to_string(),
                }
            };
            push_recipe(&mut recipe, "Grain", val);
        }
    }
    if let Some(cc) = one_i(0x1048) {
        let s = match cc {
            0 => Some("Off"),
            32 => Some("Weak"),
            64 => Some("Strong"),
            _ => None,
        };
        if let Some(s) = s {
            push_recipe(&mut recipe, "Color Chrome", s);
        }
    }
    if let Some(ccb) = one_i(0x104E) {
        let s = match ccb {
            0 => Some("Off"),
            32 => Some("Weak"),
            64 => Some("Strong"),
            _ => None,
        };
        if let Some(s) = s {
            push_recipe(&mut recipe, "Color Chrome Blue", s);
        }
    }
    if let Some(ref shift) = d.wb_shift {
        push_recipe(&mut recipe, "WB Shift", shift.clone());
    }
    d.recipe = recipe;
}

// --------------------------------------------------------- Panasonic & Leica

fn aspect_label_from_ratio(w: u32, h: u32) -> Option<&'static str> {
    if w == 0 || h == 0 {
        return None;
    }
    let r = w.max(h) as f64 / w.min(h) as f64;
    if (r - 1.0).abs() < 0.03 {
        Some("1:1")
    } else if (r - 4.0 / 3.0).abs() < 0.03 {
        Some("4:3")
    } else if (r - 1.5).abs() < 0.03 {
        Some("3:2")
    } else if (r - 16.0 / 9.0).abs() < 0.04 {
        Some("16:9")
    } else {
        None
    }
}

fn read_panasonic(p: &Parsed, mn: &MakerNote, make_upper: &str, d: &mut CameraDetails, fb: &mut CameraFallbacks) {
    let Some((t, ifd)) = crate::af::panasonic::maker_ifd(mn, make_upper) else { return };
    let one = |tag: u16| ifd.get(tag).and_then(|e| t.uint(e));

    // LensType & LensSerialNumber fallbacks
    fb.lens = ifd.get(0x0051).and_then(|e| t.ascii(e)).filter(|s| !s.is_empty());
    fb.lens_serial = ifd.get(0x0052).and_then(|e| t.ascii(e)).and_then(clean_serial);

    // FirmwareVersion (0x0002: 4 undef bytes, e.g. [0, 1, 2, 0] -> "v0.1.2.0" or "v1.2")
    if let Some(fw) = ifd.get(0x0002).and_then(|e| t.data(e)).filter(|b| b.len() == 4) {
        if fw.iter().any(|&b| b > 0) {
            d.firmware = Some(format!("v{}.{}.{}.{}", fw[0], fw[1], fw[2], fw[3]));
        }
    }

    // ShutterType (0x009F)
    d.shutter_type = one(0x009F).and_then(|v| {
        Some(
            match v {
                0 => "mechanical",
                1 => "electronic",
                2 => "hybrid",
                _ => return None,
            }
            .to_string(),
        )
    });

    // ImageStabilization (0x001A)
    d.stabilization = one(0x001A).and_then(|v| {
        Some(
            match v {
                2 => "Optical",
                3 => "Off",
                4 => "On (Mode 2)",
                5 => "Optical (Panning)",
                6 => "IBIS",
                7 => "IBIS (Panning)",
                9 => "Dual I.S.",
                10 => "Dual I.S. (Panning)",
                11 => "Dual2 I.S.",
                12 => "Dual2 I.S. (Panning)",
                _ => return None,
            }
            .to_string(),
        )
    });

    // WhiteBalance (0x0003) & WBShiftAB/GM (0x0046, 0x0047)
    d.wb_mode = one(0x0003).and_then(|v| {
        Some(
            match v {
                1 => "Auto",
                2 => "Daylight",
                3 => "Cloudy",
                4 => "Incandescent",
                5 => "Manual",
                8 => "Flash",
                10 => "B&W",
                11 => "Manual 2",
                12 => "Shade",
                13 => "Kelvin",
                14 => "Manual 3",
                15 => "Manual 4",
                19 => "Auto (Cool)",
                _ => return None,
            }
            .to_string(),
        )
    });
    let ab = ifd.get(0x0046).and_then(|e| t.ints(e).first().copied()).unwrap_or(0);
    let gm = ifd.get(0x0047).and_then(|e| t.ints(e).first().copied()).unwrap_or(0);
    if ab != 0 || gm != 0 {
        let s_ab = if ab > 0 { format!("A{ab}") } else if ab < 0 { format!("B{}", -ab) } else { "0".to_string() };
        let s_gm = if gm > 0 { format!("G{gm}") } else if gm < 0 { format!("M{}", -gm) } else { "0".to_string() };
        d.wb_shift = Some(format!("{s_ab} {s_gm}"));
    }

    // Recorded crop aspect ratio (RW2 cropped aspect ratios: 16:9, 3:2, 1:1 on 4:3 sensor)
    if let Some(rc) = p.recorded_crop() {
        let cw = rc.crop[2].saturating_sub(rc.crop[0]);
        let ch = rc.crop[3].saturating_sub(rc.crop[1]);
        if let Some(label) = aspect_label_from_ratio(cw, ch) {
            d.crop_mode = Some(label.to_string());
        }
    }

    // RAW Format from IFD0 0x000A BitsPerSample
    if let Some(bps) = p.raw_info.bits_per_sample {
        let kind = if make_upper.starts_with("LEICA") { "RWL" } else { "RW2" };
        d.raw_format = Some(format!("{bps}-bit {kind}"));
    }
}

// -------------------------------------------------------- Olympus / OM System

fn read_olympus(_p: &Parsed, mn: &MakerNote, d: &mut CameraDetails, fb: &mut CameraFallbacks) {
    let Some((t, ifd)) = container::olympus_maker_ifd(mn) else { return };

    // Equipment IFD (0x2010)
    if let Some(eq) = ifd.get(0x2010).and_then(|e| t.uint(e)).and_then(|o| t.ifd(o)) {
        fb.body_serial = eq.get(0x0101).and_then(|e| t.ascii(e)).and_then(clean_serial);
        fb.lens = eq.get(0x0203).and_then(|e| t.ascii(e)).filter(|s| !s.is_empty());
        fb.lens_serial = eq.get(0x0202).and_then(|e| t.ascii(e)).and_then(clean_serial);
    }

    // CameraSettings IFD (0x2020)
    if let Some(cs) = ifd.get(0x2020).and_then(|e| t.uint(e)).and_then(|o| t.ifd(o)) {
        // FlashExposureComp (0x0401)
        if let Some(ev) = cs.get(0x0401).and_then(|e| t.number(e)).filter(|v| v.abs() > 0.01 && v.abs() <= 6.0) {
            d.flash_bias = Some(ev as f32);
        }
        // WhiteBalance2 (0x0500)
        if let Some(wb) = cs.get(0x0500).and_then(|e| t.uint(e)) {
            d.wb_mode = match wb {
                0 => Some("Auto".to_string()),
                1 => Some("Auto (Keep Warm Off)".to_string()),
                16 => Some("Shade (7500K)".to_string()),
                17 => Some("Cloudy (6000K)".to_string()),
                18 => Some("Daylight (5300K)".to_string()),
                20 => Some("Tungsten (3000K)".to_string()),
                32..=38 => Some("Fluorescent".to_string()),
                48..=51 => Some("Underwater".to_string()),
                64 => Some("Flash".to_string()),
                256..=260 => Some("Custom".to_string()),
                512..=515 => Some("One-Touch WB".to_string()),
                _ => None,
            };
        }
        // ImageStabilization (0x0604)
        if let Some(is) = cs.get(0x0604).and_then(|e| t.uint(e)) {
            d.stabilization = match is {
                0 => Some("Off".to_string()),
                1 => Some("On (Mode 1)".to_string()),
                2 => Some("On (Mode 2)".to_string()),
                3 => Some("On (Mode 3)".to_string()),
                4 => Some("On (Mode 4)".to_string()),
                _ => None,
            };
        }
    }

    // ImageProcessing IFD (0x2040)
    if let Some(ip) = ifd.get(0x2040).and_then(|e| t.uint(e)).and_then(|o| t.ifd(o)) {
        // AspectRatio (0x1112: [1,1]=4:3 native, [2,1]/[2,2]=3:2, [3,1]/[3,3]=16:9, [4,1]/[4,4]/[1,4]=1:1, [9,1]/[9,9]=3:4)
        if let Some(ar) = ip.get(0x1112).map(|e| t.uints(e)) {
            if ar.len() >= 2 {
                let label = match (ar[0], ar[1]) {
                    (1, 4) | (4, 1) | (4, 4) => Some("1:1"),
                    (2, 1) | (2, 2) => Some("3:2"),
                    (3, 1) | (3, 3) => Some("16:9"),
                    (5, 5) => Some("5:4"),
                    (9, 1) | (9, 9) => Some("3:4"),
                    _ => None, // (1, 1) is native 4:3 M4/3
                };
                if let Some(l) = label {
                    d.crop_mode = Some(l.to_string());
                }
            }
        }
    }

    // FocusInfo IFD (0x2050): FocusDistance (0x0305) & SensorTemperature (0x1500)
    if let Some(fi) = ifd.get(0x2050).and_then(|e| t.uint(e)).and_then(|o| t.ifd(o)) {
        if let Some(e) = fi.get(0x0305) {
            if let Some(raw) = t.data(e) {
                if let Some(num) = u32_at(&raw, 0, t.le) {
                    if num == 0xFFFF_FFFF {
                        d.focus_infinity = true;
                    } else if num > 0 && num < 5_000_000 {
                        d.focus_distance = Some(num as f32 / 1000.0);
                    }
                }
            }
        }
        if let Some(e) = fi.get(0x1500) {
            let v = t.ints(e);
            if let Some(&raw) = v.first() {
                if raw != 0 && raw != -32768 {
                    let temp = if v.len() > 1 {
                        raw
                    } else {
                        (84.0 - 3.0 * raw as f64 / 26.0).round() as i32
                    };
                    if (-20..=90).contains(&temp) {
                        d.temperature_c = Some(temp as i16);
                    }
                }
            }
        }
    }

    d.raw_format = Some("ORF RAW".to_string());
}

// ------------------------------------------------------------- Pentax / Ricoh

fn read_pentax(p: &Parsed, mn: &MakerNote, d: &mut CameraDetails, fb: &mut CameraFallbacks) {
    let Some((kind, t, ifd)) = crate::pentax::maker_ifd(mn) else { return };
    if kind != crate::pentax::Kind::Pentax {
        return;
    }
    let one = |tag: u16| ifd.get(tag).and_then(|e| t.uint(e));

    // SerialNumber (0x0229)
    fb.body_serial = ifd.get(0x0229).and_then(|e| t.ascii(e)).and_then(clean_serial);

    // Encrypted ShutterCount (0x005D): XOR with Date (0x0006) & ~Time (0x0007)
    if let (Some(sc_bytes), Some(date_bytes), Some(time_bytes)) = (
        ifd.get(0x005D).and_then(|e| t.data(e)).filter(|b| b.len() == 4),
        ifd.get(0x0006).and_then(|e| t.data(e)).filter(|b| b.len() == 4),
        ifd.get(0x0007).and_then(|e| t.data(e)).filter(|b| b.len() >= 3),
    ) {
        let raw_sc = u32::from_be_bytes([sc_bytes[0], sc_bytes[1], sc_bytes[2], sc_bytes[3]]);
        let date_val = u32::from_be_bytes([date_bytes[0], date_bytes[1], date_bytes[2], date_bytes[3]]);
        let time_val = u32::from_be_bytes([time_bytes[0], time_bytes[1], time_bytes[2], 0]);
        let count = raw_sc ^ date_val ^ (0xFFFF_FFFFu32 - time_val);
        if count > 0 && count < 10_000_000 {
            d.shutter_count = Some(count);
        }
    }

    // ShutterType (0x0087)
    d.shutter_type = one(0x0087).and_then(|v| {
        Some(
            match v {
                0 => "mechanical",
                1 => "electronic",
                _ => return None,
            }
            .to_string(),
        )
    });

    // AspectRatio (0x0080)
    d.crop_mode = one(0x0080).and_then(|v| {
        Some(
            match v {
                0 => "4:3",
                2 => "16:9",
                3 => "1:1",
                _ => return None, // 1 = native 3:2
            }
            .to_string(),
        )
    });

    // WhiteBalance (0x0019)
    d.wb_mode = one(0x0019).and_then(|v| {
        Some(
            match v {
                0 => "Auto",
                1 => "Daylight",
                2 => "Shade",
                3 => "Fluorescent",
                4 => "Tungsten",
                5 => "Manual",
                6 => "Daylight Fluorescent",
                7 => "Day White Fluorescent",
                8 => "White Fluorescent",
                9 => "Flash",
                10 => "Cloudy",
                11 => "Warm White Fluorescent",
                14 => "Multi Auto",
                15 => "CTE",
                17 => "Kelvin",
                _ => return None,
            }
            .to_string(),
        )
    });

    // CameraTemperature (0x0047: signed byte °C)
    if let Some(temp) = ifd.get(0x0047).and_then(|e| t.ints(e).first().copied()).filter(|&v| (-20..=90).contains(&v)) {
        d.temperature_c = Some(temp as i16);
    }

    // FlashExposureComp (0x004D)
    if let Some(e) = ifd.get(0x004D) {
        let v = t.ints(e);
        let ev = if e.count == 1 {
            v.first().map(|&x| x as f32 / 256.0)
        } else {
            v.first().map(|&x| (x as i8) as f32 / 6.0)
        };
        if let Some(ev) = ev.filter(|v| v.abs() > 0.01 && v.abs() <= 6.0) {
            d.flash_bias = Some(ev);
        }
    }

    // DNG / PEF RAW Format
    if p.raw_info.is_dng {
        d.raw_format = generic_raw_format(p);
    } else if let Some(bps) = p.raw_info.bits_per_sample {
        d.raw_format = Some(format!("{bps}-bit PEF"));
    }
}

// --------------------------------------------------------------------- Apple

fn read_apple(p: &Parsed, mn: &MakerNote, d: &mut CameraDetails) {
    if let Some((t, ifd)) = container::apple_maker_ifd(mn) {
        // ColorTemperature (0x002D)
        d.wb_kelvin = ifd.get(0x002D).and_then(|e| t.uint(e)).filter(|&k| (1500..=15000).contains(&k));
    }
    if p.raw_info.is_dng {
        let bits = p.raw_info.bits_per_sample.map(|b| format!("{b}-bit ")).unwrap_or_default();
        if p.raw_info.is_linear_raw {
            d.raw_format = Some(format!("{bits}ProRAW DNG"));
        } else {
            d.raw_format = Some(format!("{bits}DNG"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hyperfocal_and_dof_match_optical_formula() {
        // 50mm f/2 on full-frame (CoC = 0.030mm):
        // H = 50^2 / (2 * 0.030) + 50 = 41716.67 mm = 41.72 m
        // At s = 5.0 m: near = (41.72 * 5) / (41.72 + 4.95) = 4.47 m, far = (41.72 * 5) / (41.72 - 4.95) = 5.67 m
        let exif = Exif { focal: Some(50.0), focal35: Some(50), aperture: Some(2.0), ..Default::default() };
        let mut d = CameraDetails { focus_distance: Some(5.0), ..Default::default() };
        compute_dof(&exif, "NIKON", "Z 8", &mut d);
        let h = d.hyperfocal.expect("hyperfocal");
        let near = d.dof_near.expect("dof_near");
        let far = d.dof_far.expect("dof_far");
        assert!((h - 41.72).abs() < 0.05, "h={h}");
        assert!((near - 4.47).abs() < 0.05, "near={near}");
        assert!((far - 5.67).abs() < 0.05, "far={far}");
    }

    #[test]
    fn canon_ev_decodes_third_stops() {
        assert!((canon_ev(0x20) - 1.0).abs() < 0.001);
        assert!((canon_ev(0x0C) - 1.0 / 3.0).abs() < 0.001);
        assert!((canon_ev(0x14) - 2.0 / 3.0).abs() < 0.001);
        assert!((canon_ev(-0x2C) - (-4.0 / 3.0)).abs() < 0.001);
    }
}
