//! Full-resolution RAW development for cameras whose embedded preview is too
//! small to judge focus (older Sony bodies embed only 1616x1080).
//!
//! Sensor decoding, demosaicing and colour conversion come from `rawler`
//! (the dnglab decoder). The result is then tone-matched to the camera's own
//! embedded JPEG by per-channel histogram specification, so the developed
//! image keeps the in-camera look instead of a flat linear rendering.

use crate::preview;
use crate::{Error, Result};
use image::RgbImage;
use serde::Serialize;
use std::path::Path;

/// True sensor-level RAW clipping & dynamic range headroom diagnostics, computed
/// directly on undecoded linear RAW photosites against the camera's BlackLevel
/// and WhiteLevel (independent of the embedded JPEG tone curve).
#[derive(Serialize, Clone, Copy, Debug)]
pub struct RawClipStats {
    /// Percentage (0–100) of sensor sites saturated at/above WhiteLevel.
    pub clipped_pct: f32,
    /// Per-channel `[R, G, B]` highlight clipped percentage (0–100).
    pub channel_clipped_pct: [f32; 3],
    /// Percentage (0–100) of sensor sites crushed at/below BlackLevel.
    pub crushed_pct: f32,
    /// Linear highlight headroom in EV before sensor clipping (0.0 when clipped).
    pub headroom_ev: f32,
    /// Native RAW sensor bit depth reported by the decoder.
    pub bit_depth: u8,
    /// True when sensor highlights are genuinely clipped (>= 0.05% saturated).
    pub hard_clipped: bool,
}

/// Histogram resolution for the 16-bit developed image.
const BINS: usize = 4096;
const REFERENCE_EDGE: u32 = 512;

fn cdf(hist: &[u64]) -> Vec<f64> {
    let total = hist.iter().sum::<u64>().max(1) as f64;
    let mut acc = 0u64;
    hist.iter()
        .map(|&h| {
            acc += h;
            acc as f64 / total
        })
        .collect()
}

/// For each source bin, the 8-bit level whose cumulative share in the
/// reference matches the source's.
fn match_lut(src_hist: &[u64], ref_hist: &[u64; 256]) -> Vec<f32> {
    let (src, reference) = (cdf(src_hist), cdf(ref_hist));
    let mut level = 0usize;
    src.iter()
        .map(|&p| {
            while level < 255 && reference[level] < p {
                level += 1;
            }
            // interpolate inside the reference step for a smooth curve
            let lo = if level == 0 { 0.0 } else { reference[level - 1] };
            let span = (reference[level] - lo).max(1e-9);
            (level as f64 - 1.0 + ((p - lo) / span).clamp(0.0, 1.0)).max(0.0) as f32
        })
        .collect()
}

/// The part of the sensor the camera recorded as the picture (rawler keeps
/// the whole sensor area of an RW2 shot in 16:9, 3:2 or 1:1).
fn recorded_crop(path: &Path) -> Option<crate::container::RecordedCrop> {
    crate::container::parse_metadata(&crate::io::Src::open(path).ok()?).recorded_crop()
}

/// Decodes and demosaics `path` to 16-bit sRGB at full sensor resolution.
fn linear(path: &Path) -> Result<(u32, u32, Vec<u16>)> {
    let err = |e: rawler::RawlerError| Error::Decode(e.to_string());
    let raw = rawler::decode_file(path).map_err(err)?;
    let developed = rawler::imgop::develop::RawDevelop::default()
        .develop_intermediate(&raw)
        .map_err(err)?
        .to_dynamic_image()
        .ok_or(Error::Malformed)?
        .into_rgb16();
    let developed = preview::recorded(developed, recorded_crop(path));
    let (w, h) = developed.dimensions();
    Ok((w, h, developed.into_raw()))
}

fn bin(v: u16) -> usize {
    v as usize * BINS / 65536
}

/// Maps 16-bit pixels to 8 bits through one lookup table per channel.
/// Precomputes a 65536-entry `u8` table per channel so each pixel is 3 direct
/// table lookups, parallelised across cores with rayon.
fn apply(data: &[u16], luts: &[Vec<f32>]) -> Vec<u8> {
    use rayon::prelude::*;
    let tables: Vec<Vec<u8>> = (0..3)
        .map(|c| {
            let lut = &luts[c];
            (0..=65535u32)
                .map(|v| {
                    let pos = v as f32 * (BINS - 1) as f32 / 65535.0;
                    let (i, frac) = (pos as usize, pos.fract());
                    let (a, b) = (lut[i], lut[(i + 1).min(BINS - 1)]);
                    (a + (b - a) * frac).round().clamp(0.0, 255.0) as u8
                })
                .collect()
        })
        .collect();
    let (t0, t1, t2) = (&tables[0], &tables[1], &tables[2]);
    let mut out = vec![0u8; data.len()];
    let run = |(src, dst): (&[u16], &mut [u8])| {
        for (px, o) in src.as_chunks::<3>().0.iter().zip(dst.as_chunks_mut::<3>().0) {
            o[0] = t0[px[0] as usize];
            o[1] = t1[px[1] as usize];
            o[2] = t2[px[2] as usize];
        }
    };
    if data.len() < (3 << 16) {
        run((data, &mut out));
    } else {
        data.par_chunks(3 << 16).zip(out.par_chunks_mut(3 << 16)).for_each(run);
    }
    out
}

/// Develops `path` at full sensor resolution, tone-matched to the camera's
/// embedded JPEG. The result is in sensor orientation.
pub fn develop(path: &Path) -> Result<RgbImage> {
    let (w, h, data) = linear(path)?;
    let mut src_hist = vec![[0u64; BINS]; 3];
    for px in data.as_chunks::<3>().0.iter().step_by(7) {
        for c in 0..3 {
            src_hist[c][bin(px[c])] += 1;
        }
    }
    // Reference look: the camera's embedded JPEG, unrotated like the sensor data.
    let luts: Vec<Vec<f32>> = match reference(path) {
        Some(reference) => {
            let mut ref_hist = [[0u64; 256]; 3];
            for px in reference.pixels() {
                for c in 0..3 {
                    ref_hist[c][px[c] as usize] += 1;
                }
            }
            (0..3).map(|c| match_lut(&src_hist[c], &ref_hist[c])).collect()
        }
        // Nothing to match (the previews are not JPEG): a plain rendering at a normal exposure.
        None => vec![neutral_lut(exposure_gain(&data)); 3],
    };
    RgbImage::from_raw(w, h, apply(&data, &luts)).ok_or(Error::Malformed)
}

/// Share of pixels allowed to clip when the exposure is normalised.
const CLIP_SHARE: f64 = 0.002;
/// Strength of the contrast curve of the neutral rendering (0 = none).
const NEUTRAL_CONTRAST: f32 = 0.3;

/// One tone curve for all channels: exposure gain, then a gentle S-curve.
fn neutral_lut(gain: f32) -> Vec<f32> {
    (0..BINS)
        .map(|b| {
            let x = (b as f32 / (BINS - 1) as f32 * gain).min(1.0);
            let s = x * x * (3.0 - 2.0 * x);
            (x + (s - x) * NEUTRAL_CONTRAST) * 255.0
        })
        .collect()
}

/// Develops `path` without the in-camera look: sensor data, white balance,
/// colour matrix and one plain tone curve. The result is in sensor orientation.
pub fn neutral(path: &Path) -> Result<RgbImage> {
    let (w, h, data) = linear(path)?;
    RgbImage::from_raw(w, h, apply(&data, &vec![neutral_lut(exposure_gain(&data)); 3])).ok_or(Error::Malformed)
}

/// The gain that normalises exposure: the brightest pixels just reach white.
fn exposure_gain(data: &[u16]) -> f32 {
    let mut hist = vec![0u64; BINS];
    for px in data.as_chunks::<3>().0.iter().step_by(7) {
        hist[bin(px[0].max(px[1]).max(px[2]))] += 1;
    }
    gain_of(&hist)
}

/// [`exposure_gain`] from the histogram of each pixel's brightest channel.
fn gain_of(hist: &[u64]) -> f32 {
    let total: u64 = hist.iter().sum();
    let mut above = 0u64;
    let white = (0..BINS).rev().find(|&b| {
        above += hist[b];
        above as f64 > total as f64 * CLIP_SHARE
    });
    white.map_or(1.0, |b| ((BINS - 1) as f32 / b.max(1) as f32).clamp(1.0, 4.0))
}

fn reference(path: &Path) -> Option<RgbImage> {
    let src = crate::io::Src::open(path).ok()?;
    let p = crate::container::parse(&src);
    let j = p.preview_for(REFERENCE_EDGE)?;
    let img = preview::decode_embedded(&src.read(j.offset, j.len as usize)?, REFERENCE_EDGE, crate::exif::adobe_rgb(&p)).ok()?;
    Some(preview::recorded(img, p.recorded_crop()))
}

/// A RAW file decoded once and kept linear (white balance and colour matrix
/// applied, no tone curve), to be developed again with another exposure or
/// tone curve without decoding it again.
pub struct Linear {
    width: u32,
    height: u32,
    /// Linear sRGB, 0-65535.
    data: Vec<u16>,
    /// Per channel, the 8-bit level of each sRGB-encoded bin: the camera's
    /// JPEG matched as in [`develop`], or the plain tone curve.
    luts: Vec<Vec<f32>>,
    orientation: u8,
}

impl Linear {
    pub fn decode(path: &Path) -> Result<Linear> {
        use rawler::imgop::develop::{ProcessingStep, RawDevelop};
        let err = |e: rawler::RawlerError| Error::Decode(e.to_string());
        let raw = rawler::decode_file(path).map_err(err)?;
        let steps: Vec<ProcessingStep> = RawDevelop::default().steps.into_iter().filter(|s| *s != ProcessingStep::SRgb).collect();
        let developed = RawDevelop::new_with(&steps).develop_intermediate(&raw).map_err(err)?.to_dynamic_image().ok_or(Error::Malformed)?.into_rgb16();
        let developed = preview::recorded(developed, recorded_crop(path));
        let (width, height) = developed.dimensions();
        let data = developed.into_raw();
        // What `develop` matches is sRGB-encoded: count the bins of that.
        let bins: Vec<u16> = (0..=65535u32).map(|v| bin((encode(v as f32 / 65535.0) * 65535.0).round() as u16) as u16).collect();
        let mut src_hist = vec![vec![0u64; BINS]; 3];
        let mut brightest = vec![0u64; BINS];
        for px in data.as_chunks::<3>().0.iter().step_by(7) {
            for c in 0..3 {
                src_hist[c][bins[px[c] as usize] as usize] += 1;
            }
            brightest[bins[px[0].max(px[1]).max(px[2]) as usize] as usize] += 1;
        }
        let luts = match reference(path) {
            Some(reference) => {
                let mut ref_hist = [[0u64; 256]; 3];
                for px in reference.pixels() {
                    for c in 0..3 {
                        ref_hist[c][px[c] as usize] += 1;
                    }
                }
                (0..3).map(|c| match_lut(&src_hist[c], &ref_hist[c])).collect()
            }
            None => vec![neutral_lut(gain_of(&brightest)); 3],
        };
        let orientation = crate::io::Src::open(path).map_or(1, |src| crate::exif::orientation(&crate::container::parse(&src)));
        Ok(Linear { width, height, data, luts, orientation })
    }

    /// Upright size.
    pub fn size(&self) -> (u32, u32) {
        if self.orientation >= 5 { (self.height, self.width) } else { (self.width, self.height) }
    }

    /// A copy whose long edge is at most `edge`, each pixel the average of
    /// the ones it stands for (taken in linear light).
    pub fn shrunk(&self, edge: u32) -> Linear {
        use rayon::prelude::*;
        let long = self.width.max(self.height);
        if edge == 0 || long <= edge {
            return Linear { data: self.data.clone(), luts: self.luts.clone(), ..*self };
        }
        let k = long as f64 / edge as f64;
        let (w, h) = (((self.width as f64 / k).round() as u32).max(1), ((self.height as f64 / k).round() as u32).max(1));
        // The source pixels [from, to) output pixel `i` of `n` stands for, of `of`.
        let span = |i: u32, n: u32, of: u32| {
            let at = |i: u32| (i as u64 * of as u64 / n as u64) as usize;
            (at(i), at(i + 1).max(at(i) + 1))
        };
        let mut data = vec![0u16; (w * h * 3) as usize];
        data.par_chunks_mut(w as usize * 3).enumerate().for_each(|(y, row)| {
            let (y0, y1) = span(y as u32, h, self.height);
            for x in 0..w {
                let (x0, x1) = span(x, w, self.width);
                let mut sum = [0u64; 3];
                for sy in y0..y1 {
                    let line = &self.data[sy * self.width as usize * 3..];
                    for sx in x0..x1 {
                        for c in 0..3 {
                            sum[c] += line[sx * 3 + c] as u64;
                        }
                    }
                }
                let n = ((y1 - y0) * (x1 - x0)) as u64;
                for c in 0..3 {
                    row[x as usize * 3 + c] = (sum[c] / n) as u16;
                }
            }
        });
        Linear { width: w, height: h, data, luts: self.luts.clone(), ..*self }
    }

    /// The upright picture with exposure moved by `ev` stops in linear light
    /// (before the tone curve, so highlights the camera's JPEG clips come
    /// back) and then `curve` on its luma ([`Curve::apply`]).
    pub fn develop(&self, ev: f32, curve: Option<&crate::curve::Curve>) -> Result<RgbImage> {
        use rayon::prelude::*;
        const CHUNK: usize = 3 << 15;
        let gain = 2f32.powf(if ev.is_finite() { ev.clamp(-5.0, 5.0) } else { 0.0 });
        let tables: Vec<Vec<f32>> = self
            .luts
            .iter()
            .map(|lut| {
                (0..=65535u32)
                    .map(|v| {
                        let pos = encode((v as f32 / 65535.0 * gain).min(1.0)) * (BINS - 1) as f32;
                        let (i, frac) = (pos as usize, pos.fract());
                        let (a, b) = (lut[i], lut[(i + 1).min(BINS - 1)]);
                        a + (b - a) * frac
                    })
                    .collect()
            })
            .collect();
        let shift = curve.filter(|c| !c.is_identity()).map(|c| c.shifts());
        let mut out = vec![0u8; self.data.len()];
        out.par_chunks_mut(CHUNK).zip(self.data.par_chunks(CHUNK)).enumerate().for_each(|(c, (dst, src))| {
            for (j, (o, px)) in dst.as_chunks_mut::<3>().0.iter_mut().zip(src.as_chunks::<3>().0).enumerate() {
                let v = [tables[0][px[0] as usize], tables[1][px[1] as usize], tables[2][px[2] as usize]];
                let d = crate::curve::dither(c * CHUNK / 3 + j);
                let s = d + shift.as_ref().map_or(0.0, |f| f(0.299 * v[0] + 0.587 * v[1] + 0.114 * v[2] + d));
                *o = v.map(|v| (v + s).round().clamp(0.0, 255.0) as u8);
            }
        });
        let img = RgbImage::from_raw(self.width, self.height, out).ok_or(Error::Malformed)?;
        Ok(preview::orient(img, self.orientation))
    }
}

/// The sRGB transfer function.
fn encode(x: f32) -> f32 {
    if x <= 0.003_130_8 { x * 12.92 } else { 1.055 * x.powf(1.0 / 2.4) - 0.055 }
}
/// Fast, zero-I/O check predicting whether [`raw_clip_stats`] can decode the
/// linear RAW sensor data of `path` using the already-parsed container headers
/// and metadata (never reading or mapping the full RAW payload).
pub fn can_raw_clip(
    path: &Path,
    p: &crate::container::Parsed,
    exif: &crate::exif::Exif,
    details: &crate::camera::CameraDetails,
) -> bool {
    use std::collections::HashSet;
    use std::sync::OnceLock;

    if !crate::formats::is_raw(path) {
        return false;
    }
    let ext = crate::formats::ext_of(path);
    // Formats that `rawler` has no sensor decoder for.
    if matches!(ext.as_str(), "crm" | "gpr" | "fff" | "arq" | "nefx") {
        return false;
    }
    // Nikon High Efficiency / High Efficiency* (TicoRAW) is not supported by rawler.
    if details
        .raw_format
        .as_deref()
        .is_some_and(|f| f.contains("High Efficiency"))
    {
        return false;
    }
    // Standard DNG files are decoded via DngDecoder regardless of the camera table,
    // as long as the RAW SubIFD compression is one rawler supports.
    if p.raw_info.is_dng || ext == "dng" {
        return matches!(p.raw_info.compression, Some(1 | 7 | 8 | 0x884c | 52546) | None);
    }
    // For all other RAW formats, rawler requires `(make, model)` in its camera database.
    static CAMERAS: OnceLock<HashSet<(String, String)>> = OnceLock::new();
    let cameras = CAMERAS.get_or_init(|| {
        rawler::RawLoader::new()
            .get_cameras()
            .keys()
            .map(|(make, model, _mode)| (make.clone(), model.clone()))
            .collect()
    });
    let Some(make) = exif.make.as_deref().map(str::trim_end) else {
        return false;
    };
    let Some(model) = exif.model.as_deref().map(str::trim_end) else {
        return false;
    };
    cameras.contains(&(make.to_string(), model.to_string()))
}

/// Inspects raw linear sensor samples in `path` against per-channel BlackLevel
/// and WhiteLevel to report true RAW highlight clipping, per-channel saturation,
/// shadow crushing, and remaining highlight headroom in EV.
pub fn raw_clip_stats(path: &Path) -> Result<RawClipStats> {
    use rawler::rawimage::RawPhotometricInterpretation;
    use rawler::RawImageData;
    use rayon::prelude::*;

    let err = |e: rawler::RawlerError| Error::Decode(e.to_string());
    let raw = rawler::decode_file(path).map_err(err)?;
    let (w, h, cpp) = (raw.width, raw.height, raw.cpp);
    if w == 0 || h == 0 || (cpp != 1 && cpp != 3) {
        return Err(Error::Malformed);
    }

    // Restrict to the active/cropped imaging area so optical-black borders do not count as crushed shadows.
    let (x0, y0, x1, y1) = match raw.crop_area.or(raw.active_area) {
        Some(r) => {
            let x0 = r.p.x.min(w);
            let y0 = r.p.y.min(h);
            let x1 = (r.p.x + r.d.w).min(w);
            let y1 = (r.p.y + r.d.h).min(h);
            if x1 > x0 && y1 > y0 { (x0, y0, x1, y1) } else { (0, 0, w, h) }
        }
        None => (0, 0, w, h),
    };

    let max_wl = raw.whitelevel.0.iter().copied().max().unwrap_or(0);
    let bps = if (16..65535).contains(&max_wl) {
        (32 - max_wl.leading_zeros()).clamp(10, 16) as u8
    } else {
        (raw.bps as u8).clamp(8, 16)
    };
    let default_wl = ((1u32 << bps) - 1) as f32;
    let wl_for = |c: usize| -> f32 {
        let v = raw.whitelevel.0.get(c).or_else(|| raw.whitelevel.0.first()).copied().unwrap_or(0) as f32;
        if v > 16.0 { v } else { default_wl }
    };

    let bl_w = raw.blacklevel.width.max(1);
    let bl_h = raw.blacklevel.height.max(1);
    let bl_cpp = raw.blacklevel.cpp.max(1);
    let bl_vals: Vec<f32> = raw.blacklevel.levels.iter().map(|r| r.as_f32()).collect();
    let bl_at = |y: usize, x: usize, ch: usize| -> f32 {
        if bl_vals.is_empty() {
            return 0.0;
        }
        let idx = ((y % bl_h) * bl_w + (x % bl_w)) * bl_cpp + (ch % bl_cpp);
        bl_vals.get(idx).copied().unwrap_or(bl_vals[0])
    };

    let cfa = match &raw.photometric {
        RawPhotometricInterpretation::Cfa(cfg) => Some(&cfg.cfa),
        _ => None,
    };

    const HBINS: usize = 1024;
    struct Acc {
        total: [u64; 3],
        clipped: [u64; 3],
        crushed: u64,
        hist: Vec<u64>,
    }
    impl Acc {
        fn new() -> Self {
            Self { total: [0; 3], clipped: [0; 3], crushed: 0, hist: vec![0; HBINS] }
        }
    }

    let acc = (y0..y1)
        .into_par_iter()
        .fold(Acc::new, |mut a, y| {
            let row_off = y * w * cpp;
            for x in x0..x1 {
                if cpp == 1 {
                    let raw_c = cfa.map_or(1, |c| c.color_at(y, x));
                    let ch = match raw_c {
                        0 => 0,
                        2 => 2,
                        _ => 1,
                    };
                    let val = match &raw.data {
                        RawImageData::Integer(d) => d.get(row_off + x).copied().unwrap_or(0) as f32,
                        RawImageData::Float(d) => d.get(row_off + x).copied().unwrap_or(0.0),
                    };
                    let wl = wl_for(raw_c);
                    let bl = bl_at(y, x, 0);
                    let range = (wl - bl).max(1.0);
                    let norm = ((val - bl) / range).clamp(0.0, 1.0);
                    a.total[ch] += 1;
                    if norm >= 0.995 {
                        a.clipped[ch] += 1;
                    }
                    if norm <= 0.001 {
                        a.crushed += 1;
                    }
                    let b = ((norm * (HBINS - 1) as f32) as usize).min(HBINS - 1);
                    a.hist[b] += 1;
                } else {
                    for ch in 0..3 {
                        let val = match &raw.data {
                            RawImageData::Integer(d) => d.get(row_off + x * 3 + ch).copied().unwrap_or(0) as f32,
                            RawImageData::Float(d) => d.get(row_off + x * 3 + ch).copied().unwrap_or(0.0),
                        };
                        let wl = wl_for(ch);
                        let bl = bl_at(y, x, ch);
                        let range = (wl - bl).max(1.0);
                        let norm = ((val - bl) / range).clamp(0.0, 1.0);
                        a.total[ch] += 1;
                        if norm >= 0.995 {
                            a.clipped[ch] += 1;
                        }
                        if norm <= 0.001 {
                            a.crushed += 1;
                        }
                        let b = ((norm * (HBINS - 1) as f32) as usize).min(HBINS - 1);
                        a.hist[b] += 1;
                    }
                }
            }
            a
        })
        .reduce(Acc::new, |mut a, b| {
            for c in 0..3 {
                a.total[c] += b.total[c];
                a.clipped[c] += b.clipped[c];
            }
            a.crushed += b.crushed;
            for i in 0..HBINS {
                a.hist[i] += b.hist[i];
            }
            a
        });

    let all_total = (acc.total[0] + acc.total[1] + acc.total[2]).max(1) as f64;
    let all_clipped = (acc.clipped[0] + acc.clipped[1] + acc.clipped[2]) as f64;
    let clipped_pct = (all_clipped * 100.0 / all_total) as f32;
    let crushed_pct = (acc.crushed as f64 * 100.0 / all_total) as f32;
    let channel_clipped_pct = [0, 1, 2].map(|c| {
        if acc.total[c] == 0 {
            0.0
        } else {
            (acc.clipped[c] as f64 * 100.0 / acc.total[c] as f64) as f32
        }
    });

    // 99.9th percentile linear sensor value determines highlight headroom before clipping.
    let target = (all_total * 0.001).max(1.0) as u64;
    let mut above = 0u64;
    let mut p999_bin = HBINS - 1;
    for i in (0..HBINS).rev() {
        above += acc.hist[i];
        if above >= target {
            p999_bin = i;
            break;
        }
    }
    let p999 = (p999_bin as f32 + 0.5) / HBINS as f32;
    let hard_clipped = clipped_pct >= 0.05;
    let headroom_ev = if hard_clipped || p999 >= 0.995 {
        0.0
    } else {
        (-p999.max(0.002).log2()).clamp(0.0, 6.0)
    };

    Ok(RawClipStats {
        clipped_pct,
        channel_clipped_pct,
        crushed_pct,
        headroom_ev,
        bit_depth: bps,
        hard_clipped,
    })
}
