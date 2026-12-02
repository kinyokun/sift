//! JPEG XL (`.jxl`) header probing, SDR decoding, and HDR gain-map rendering
//! via `jxl-oxide`.

use crate::color::Space;
use crate::hdr::{Hdr, Picture};
use crate::preview::{self, ResizeFilter};
use crate::{Error, Result};
use image::{ImageBuffer, Rgb, RgbImage};
use jxl_oxide::{HdrType, InitializeResult, JxlImage, PixelFormat};
use std::path::Path;

/// Lightweight header-only metadata probed from the start of a JXL file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Probe {
    /// Stored (unrotated) width and height, matching [`crate::container::Heif`].
    pub width: u32,
    pub height: u32,
    /// EXIF orientation 1..=8.
    pub orientation: u8,
    pub hdr: Option<Hdr>,
}

/// Probes JXL header dimensions, orientation, and HDR transfer function from a
/// leading byte slice (typically the first 64 KiB) without decoding pixels.
pub fn probe_bytes(head: &[u8]) -> Option<Probe> {
    let mut uninit = JxlImage::builder().build_uninit();
    let mut slice = head;
    while !slice.is_empty() {
        let consumed = uninit.feed_bytes(slice).ok()?;
        match uninit.try_init().ok()? {
            InitializeResult::Initialized(img) => {
                let orientation = img.image_header().metadata.orientation.clamp(1, 8) as u8;
                let (dw, dh) = (img.width(), img.height());
                let (width, height) = if orientation >= 5 { (dh, dw) } else { (dw, dh) };
                let hdr = img.hdr_type().map(|t| match t {
                    HdrType::Pq => Hdr::Pq,
                    HdrType::Hlg => Hdr::Hlg,
                });
                return Some(Probe { width, height, orientation, hdr });
            }
            InitializeResult::NeedMoreData(next) => {
                if consumed == 0 {
                    break;
                }
                slice = &slice[consumed..];
                uninit = next;
            }
        }
    }
    None
}

fn color_space_of(img: &JxlImage) -> Space {
    if let Some([primaries, transfer, _, _]) = img.rendered_cicp() {
        return Space::of(primaries as u16, transfer as u16, img.original_icc());
    }
    match img.hdr_type() {
        Some(HdrType::Pq) => Space::of(9, 16, None),
        Some(HdrType::Hlg) => Space::of(9, 18, None),
        None => {
            let icc = img.rendered_icc();
            Space::from_icc(&icc).unwrap_or_else(|| Space::of(1, 13, img.original_icc()))
        }
    }
}

fn render_rgb_f32(img: &JxlImage) -> Result<(u32, u32, Vec<f32>)> {
    let render = img.render_frame(0).map_err(|e| Error::Decode(e.to_string()))?;
    let fb = render.image_all_channels();
    let (w, h) = (fb.width() as u32, fb.height() as u32);
    let ch = fb.channels();
    let buf = fb.buf();
    let px = (w as usize) * (h as usize);
    if ch == 0 || buf.len() < px * ch {
        return Err(Error::Malformed);
    }
    let fmt = img.pixel_format();
    let has_alpha = fmt.has_alpha();
    let alpha_idx = if has_alpha { Some(if fmt.is_grayscale() { 1 } else if fmt.has_black() { 4 } else { 3 }) } else { None };
    let mut rgb = Vec::with_capacity(px * 3);
    for p in buf.chunks_exact(ch).take(px) {
        let (mut r, mut g, mut b) = if fmt.is_grayscale() {
            (p[0], p[0], p[0])
        } else if fmt.has_black() && ch >= 4 {
            // CMYK -> RGB approximation when no CMS transformed it.
            let k = p[3].clamp(0.0, 1.0);
            ((1.0 - p[0]) * k, (1.0 - p[1]) * k, (1.0 - p[2]) * k)
        } else if ch >= 3 {
            (p[0], p[1], p[2])
        } else {
            (p[0], p[0], p[0])
        };
        if let Some(ai) = alpha_idx.filter(|&i| i < ch) {
            let a = p[ai].clamp(0.0, 1.0);
            // Composite transparency over white, matching `preview::open`.
            r = r * a + (1.0 - a);
            g = g * a + (1.0 - a);
            b = b * a + (1.0 - a);
        }
        rgb.push(r);
        rgb.push(g);
        rgb.push(b);
    }
    let _ = PixelFormat::Rgb; // keep import explicit for clarity
    Ok((w, h, rgb))
}

fn f32_to_u8_rgb(w: u32, h: u32, rgb: &[f32]) -> Result<RgbImage> {
    let bytes: Vec<u8> = rgb.iter().map(|&v| (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8).collect();
    RgbImage::from_raw(w, h, bytes).ok_or(Error::Malformed)
}

fn f32_to_u16_rgb(w: u32, h: u32, rgb: &[f32]) -> Result<ImageBuffer<Rgb<u16>, Vec<u16>>> {
    let words: Vec<u16> = rgb.iter().map(|&v| (v.clamp(0.0, 1.0) * 65535.0 + 0.5) as u16).collect();
    ImageBuffer::from_raw(w, h, words).ok_or(Error::Malformed)
}

/// Decodes a JPEG XL file to upright sRGB pixels with a long edge of at most `edge`.
pub fn decode(path: &Path, edge: u32) -> Result<RgbImage> {
    let img = JxlImage::builder().open(path).map_err(|e| Error::Decode(e.to_string()))?;
    decode_image(&img, edge)
}

pub fn decode_bytes(bytes: &[u8], edge: u32) -> Result<RgbImage> {
    let img = JxlImage::builder().read(std::io::Cursor::new(bytes)).map_err(|e| Error::Decode(e.to_string()))?;
    decode_image(&img, edge)
}

fn decode_image(img: &JxlImage, edge: u32) -> Result<RgbImage> {
    let space = color_space_of(img);
    let (w, h, rgb) = render_rgb_f32(img)?;
    let long = w.max(h).max(1) as u64;
    let scaled = |side: u32| if long > edge as u64 { ((side as u64 * edge as u64 + long / 2) / long).max(1) as u32 } else { side };
    let (fw, fh) = (scaled(w), scaled(h));
    if space.is_hdr() {
        let mut deep = f32_to_u16_rgb(w, h, &rgb)?;
        if (fw, fh) != (w, h) {
            deep = preview::resize_rgb16(&deep, fw, fh, ResizeFilter::Box);
        }
        return RgbImage::from_raw(fw, fh, space.tone_map(deep.as_raw())).ok_or(Error::Malformed);
    }
    let mut out = f32_to_u8_rgb(w, h, &rgb)?;
    if (fw, fh) != (w, h) {
        out = preview::resize_rgb(&out, fw, fh, ResizeFilter::Box);
    }
    space.to_srgb(&mut out);
    Ok(out)
}

/// Decodes an HDR JPEG XL file (PQ or HLG) into a gain-map [`Picture`].
/// Returns `Ok(None)` for SDR JPEG XL files.
pub fn hdr(path: &Path, edge: u32) -> Result<Option<Picture>> {
    let img = JxlImage::builder().open(path).map_err(|e| Error::Decode(e.to_string()))?;
    let space = color_space_of(&img);
    if !space.is_hdr() {
        return Ok(None);
    }
    let (w, h, rgb) = render_rgb_f32(&img)?;
    let long = w.max(h).max(1) as u64;
    let scaled = |side: u32| if long > edge as u64 { ((side as u64 * edge as u64 + long / 2) / long).max(1) as u32 } else { side };
    let (fw, fh) = (scaled(w), scaled(h));
    let mut deep = f32_to_u16_rgb(w, h, &rgb)?;
    if (fw, fh) != (w, h) {
        deep = preview::resize_rgb16(&deep, fw, fh, ResizeFilter::Box);
    }
    let base = RgbImage::from_raw(fw, fh, space.tone_map(deep.as_raw())).ok_or(Error::Malformed)?;
    let (gw, gh) = Picture::gain_size(fw, fh);
    let small = preview::resize_rgb16(&deep, gw, gh, ResizeFilter::Bilinear);
    Ok(Some(Picture::from_renditions(base, &space.light(small.as_raw()), gw, gh)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Real 8x6 lossless JPEG XL image (left half RGB(240,20,10), right half RGB(10,40,240)).
    const REAL_8X6_JXL: &[u8] = &[
        0xFF, 0x0A, 0x28, 0x30, 0x10, 0x50, 0x5C, 0x08, 0x08, 0x00, 0x01, 0x00, 0x7C, 0x00, 0x4B,
        0x12, 0xC5, 0x82, 0x85, 0x24, 0xD6, 0x40, 0xD9, 0x4D, 0x00, 0x00, 0x28, 0x00, 0xFA, 0x05,
        0x42, 0x00, 0x08, 0x6C, 0xF9, 0xEA, 0xB8, 0x89, 0x81, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
    ];

    #[test]
    fn probes_and_decodes_real_jxl_image() {
        let p = probe_bytes(REAL_8X6_JXL).expect("probe");
        assert_eq!((p.width, p.height, p.orientation, p.hdr), (8, 6, 1, None));

        let img = decode_bytes(REAL_8X6_JXL, u32::MAX).unwrap();
        assert_eq!(img.dimensions(), (8, 6));
        assert_eq!(img.get_pixel(1, 3).0, [240, 20, 10]);
        assert_eq!(img.get_pixel(6, 3).0, [10, 40, 240]);

        let small = decode_bytes(REAL_8X6_JXL, 4).unwrap();
        assert_eq!(small.dimensions(), (4, 3));

        // End-to-end through file path + preview + sniff_ext
        let path = std::env::temp_dir().join(format!("sift-test-{}.jxl", std::process::id()));
        std::fs::write(&path, REAL_8X6_JXL).unwrap();
        assert_eq!(crate::formats::sniff_ext(&path), Some("jxl"));
        let px = crate::preview::pixels(&path, u32::MAX).unwrap();
        assert_eq!(px.dimensions(), (8, 6));
        let full = crate::preview::full(&path).unwrap();
        assert!(full.starts_with(&[0xFF, 0xD8]));
        let meta = crate::meta::read(&path).unwrap();
        assert_eq!(meta.format, crate::container::Format::Jxl);
        assert_eq!((meta.preview_width, meta.preview_height), (8, 6));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn rejects_truncated_jxl_cleanly() {
        assert!(probe_bytes(&[0xFF, 0x0A]).is_none());
    }
}
