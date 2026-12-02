//! Display images: the embedded full-size JPEG passed through (at most
//! given the colour profile it lacks), plus scaled renditions for grids and
//! small screens. Pixels come out as sRGB whatever the picture's colours
//! ([`crate::color`]).

use crate::color::{self, Space};
use crate::container::{self, Format, RecordedCrop};
use crate::io::Src;
use crate::tiff::{Tiff, T_ORIENTATION};
use crate::{exif, formats, jpeg, Error, Result};
use image::{imageops, DynamicImage, ImageBuffer, Pixel, RgbImage};
use std::io::Cursor;
use std::path::Path;

/// Makes `data` (a JPEG) carry `orientation` in its EXIF so every viewer
/// rotates it the same way. RAW previews are stored unrotated and usually
/// without EXIF; the orientation lives in the container.
fn tag_orientation(data: Vec<u8>, orientation: u8) -> Vec<u8> {
    let src = Src::mem(data);
    let slot = jpeg::scan(&src, 0).and_then(|info| {
        let (tiff, off) = Tiff::open(&src, info.exif_base?)?;
        let e = tiff.ifd(off)?.entries.into_iter().find(|e| e.tag == T_ORIENTATION && e.typ == 3)?;
        Some((e.pos as usize + 8, tiff.le))
    });
    let Src::Mem(mut bytes) = src else { unreachable!() };
    match slot {
        Some((pos, le)) => {
            let v = orientation as u16;
            bytes[pos..pos + 2].copy_from_slice(&if le { v.to_le_bytes() } else { v.to_be_bytes() });
        }
        None if orientation != 1 => {
            bytes.splice(2..2, jpeg::orientation_app1(orientation));
        }
        None => {}
    }
    bytes
}

/// Bytes a webview can show at full resolution, already tagged upright.
pub fn full(path: &Path) -> Result<Vec<u8>> {
    let src = Src::open(path)?;
    let p = container::parse(&src);
    let adobe_rgb = exif::adobe_rgb(&p);
    match p.format {
        Format::Jpeg => Ok(color::profiled(std::fs::read(path)?, adobe_rgb)),
        // No webview shows HEIF everywhere, so it is handed over as a JPEG.
        Format::Heif => {
            #[cfg(target_vendor = "apple")]
            if let Ok(bytes) = crate::apple::jpeg(path, u32::MAX, 92) {
                return Ok(bytes);
            }
            encode_jpeg(&crate::heif::decode(path, u32::MAX)?, 92)
        }
        // Modern webviews (WebKit / Chromium / WebView2) render AVIF natively.
        Format::Avif => Ok(std::fs::read(path)?),
        // JPEG XL is decoded to sRGB JPEG so every webview displays it identically.
        Format::Jxl => encode_jpeg(&crate::jxl::decode(path, u32::MAX)?, 92),
        Format::Other => match formats::ext_of(path).as_str() {
            "png" | "webp" | "bmp" | "gif" => Ok(std::fs::read(path)?),
            _ => encode_jpeg(&open(path)?, 92),
        },
        _ => {
            let best_jpeg = p.largest_preview();
            // Canon CR3 HDR PQ mode embeds a full-res HEVC preview track alongside
            // (at most) a tiny THMB JPEG; prefer the HEVC preview when it is larger.
            if let Some(hevc) = &p.hevc_preview {
                let jpeg_px = best_jpeg.map_or(0u64, |j| j.width as u64 * j.height as u64);
                let hevc_px = hevc.width as u64 * hevc.height as u64;
                if hevc_px > jpeg_px {
                    let sample = src.read(hevc.offset, hevc.len as usize).ok_or(Error::Malformed)?;
                    let img = crate::heif::decode_hevc_preview(
                        &hevc.hvcc,
                        &sample,
                        hevc.width,
                        hevc.height,
                        hevc.colr.as_deref(),
                        exif::orientation(&p),
                        u32::MAX,
                    )?;
                    return encode_jpeg(&img, 92);
                }
            }
            let Some(j) = best_jpeg else {
                // A plain TIFF image has no embedded JPEG; decode it instead.
                if !formats::is_raw(path) {
                    return encode_jpeg(&open(path)?, 92);
                }
                return Err(Error::NoPreview);
            };
            let data = src.read(j.offset, j.len as usize).ok_or(Error::Malformed)?;
            let data = match p.recorded_crop().filter(|c| c.fits(j.width, j.height)) {
                Some(c) => encode_jpeg(&recorded(decode_embedded(&data, u32::MAX, adobe_rgb)?, Some(c)), 92)?,
                None => color::profiled(data, adobe_rgb),
            };
            Ok(tag_orientation(data, exif::orientation(&p)))
        }
    }
}

/// The part of an unrotated image of the whole sensor area that the camera
/// recorded as the picture (see [`RecordedCrop`]); any other image as it is.
pub fn recorded<P: Pixel + 'static>(img: ImageBuffer<P, Vec<P::Subpixel>>, crop: Option<RecordedCrop>) -> ImageBuffer<P, Vec<P::Subpixel>> {
    match crop.filter(|c| c.fits(img.width(), img.height())) {
        Some(c) => {
            let (x, y, w, h) = c.rect(img.width(), img.height());
            imageops::crop_imm(&img, x, y, w, h).to_image()
        }
        None => img,
    }
}

pub fn mime_of(data: &[u8]) -> &'static str {
    match data {
        [0xFF, 0xD8, ..] => "image/jpeg",
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [b'G', b'I', b'F', ..] => "image/gif",
        [b'B', b'M', ..] => "image/bmp",
        [b'R', b'I', b'F', b'F', ..] => "image/webp",
        [_, _, _, _, b'f', b't', b'y', b'p', b'a', b'v', b'i', b'f' | b's', ..] => "image/avif",
        [_, _, _, _, b'f', b't', b'y', b'p', b'h', b'e', b'i', b'c' | b'x' | b'm' | b's', ..] => "image/heif",
        [_, _, _, _, b'f', b't', b'y', b'p', b'q', b't', ..] => "video/quicktime",
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => "video/mp4",
        _ => "application/octet-stream",
    }
}

/// Decodes a JPEG using DCT-domain downscaling so the result's long edge is
/// the smallest available size that is still at least `min_edge`.
pub fn decode_jpeg(data: &[u8], min_edge: u32) -> Result<RgbImage> {
    decode_embedded(data, min_edge, false)
}

/// Fast SIMD JPEG decode via `zune-jpeg` for standard 8-bit RGB/YCbCr/Luma images.
/// Parses headers once and reuses the decoder whenever downscaling is below 4x
/// (where SIMD full decode beats scalar DCT downscaling in `jpeg-decoder`).
fn decode_zune_if_faster(data: &[u8], min_edge: u32, adobe_rgb: bool) -> Option<RgbImage> {
    use zune_jpeg::zune_core::bytestream::ZCursor;
    use zune_jpeg::zune_core::colorspace::ColorSpace;
    use zune_jpeg::zune_core::options::DecoderOptions;
    let opts = DecoderOptions::default().jpeg_set_out_colorspace(ColorSpace::RGB);
    let mut dec = zune_jpeg::JpegDecoder::new_with_options(ZCursor::new(data), opts);
    dec.decode_headers().ok()?;
    let in_cs = dec.input_colorspace()?;
    if !matches!(in_cs, ColorSpace::YCbCr | ColorSpace::RGB | ColorSpace::Luma) {
        return None;
    }
    let info = dec.info()?;
    let long = info.width.max(info.height) as u32;
    if min_edge != u32::MAX && min_edge.saturating_mul(4) <= long {
        return None;
    }
    let px = dec.decode().ok()?;
    let mut img = RgbImage::from_raw(info.width as u32, info.height as u32, px)?;
    if in_cs != ColorSpace::Luma {
        let icc = dec.icc_profile();
        let exif = dec.exif().map(|b| b.strip_prefix(b"Exif\0\0").unwrap_or(b));
        if let Some(space) = Space::of_jpeg(icc.as_deref(), exif, adobe_rgb) {
            space.to_srgb(&mut img);
        }
    }
    Some(img)
}

/// [`decode_jpeg`] for a JPEG inside a file that says it is Adobe RGB
/// (`adobe_rgb`), which counts when the JPEG itself says nothing.
pub fn decode_embedded(data: &[u8], min_edge: u32, adobe_rgb: bool) -> Result<RgbImage> {
    // SIMD `zune-jpeg` (NEON/AVX2) outperforms scalar `jpeg-decoder` even
    // when `jpeg-decoder` uses DCT downscaling, unless downscaling by >= 4x.
    // Headers are parsed once and reused for the decode; at >= 4x downscale
    // we fall back to `jpeg-decoder`'s 1/4 and 1/8 DCT scaling.
    if let Some(img) = decode_zune_if_faster(data, min_edge, adobe_rgb) {
        return Ok(img);
    }
    let mut dec = jpeg_decoder::Decoder::new(Cursor::new(data));
    dec.read_info()?;
    let info = dec.info().ok_or(Error::Malformed)?;
    let long = info.width.max(info.height) as f32;
    let k = (min_edge as f32 / long).min(1.0);
    dec.scale((info.width as f32 * k).ceil() as u16, (info.height as f32 * k).ceil() as u16)?;
    let px = dec.decode()?;
    let info = dec.info().ok_or(Error::Malformed)?;
    let (w, h) = (info.width as u32, info.height as u32);
    let coded_rgb = info.pixel_format == jpeg_decoder::PixelFormat::RGB24;
    let rgb = match info.pixel_format {
        jpeg_decoder::PixelFormat::RGB24 => px,
        jpeg_decoder::PixelFormat::L8 => px.iter().flat_map(|&v| [v, v, v]).collect(),
        jpeg_decoder::PixelFormat::L16 => px.as_chunks::<2>().0.iter().flat_map(|c| [c[0], c[0], c[0]]).collect(),
        jpeg_decoder::PixelFormat::CMYK32 => px
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|c| {
                let k = c[3] as u32;
                [(c[0] as u32 * k / 255) as u8, (c[1] as u32 * k / 255) as u8, (c[2] as u32 * k / 255) as u8]
            })
            .collect(),
    };
    let mut img = RgbImage::from_raw(w, h, rgb).ok_or(Error::Malformed)?;
    if coded_rgb {
        if let Some(space) = Space::of_jpeg(dec.icc_profile().as_deref(), dec.exif_data(), adobe_rgb) {
            space.to_srgb(&mut img);
        }
    }
    Ok(img)
}

/// sRGB pixels of a picture in a format `image` reads (PNG, TIFF, ...). What
/// is transparent comes out white, as on paper.
pub fn open(path: &Path) -> Result<RgbImage> {
    use image::ImageDecoder;
    let mut decoder = image::ImageReader::open(path)?.into_decoder()?;
    let profile = decoder.icc_profile().ok().flatten();
    let img = DynamicImage::from_decoder(decoder)?;
    let mut img = if img.color().has_alpha() { on_white(&img.to_rgba8()) } else { img.to_rgb8() };
    if let Some(space) = profile.as_deref().and_then(Space::from_icc) {
        space.to_srgb(&mut img);
    }
    Ok(img)
}

/// A picture with transparency laid on white. The colour a fully transparent
/// pixel keeps is often black or left over from editing, never meant to be seen.
fn on_white(img: &image::RgbaImage) -> RgbImage {
    RgbImage::from_fn(img.width(), img.height(), |x, y| {
        let [r, g, b, a] = img.get_pixel(x, y).0;
        let over = |c: u8| ((c as u32 * a as u32 + 255 * (255 - a as u32) + 127) / 255) as u8;
        image::Rgb([over(r), over(g), over(b)])
    })
}

/// Decodes a JPEG at full size and applies its own EXIF orientation.
pub fn decode_upright(data: &[u8]) -> Result<RgbImage> {
    decode_upright_at(data, u32::MAX)
}

/// Like [`decode_upright`], at the smallest size whose long edge is still at
/// least `min_edge`.
pub fn decode_upright_at(data: &[u8], min_edge: u32) -> Result<RgbImage> {
    let src = Src::mem(data.to_vec());
    let orientation = exif::orientation(&container::parse(&src));
    Ok(orient(decode_jpeg(data, min_edge)?, orientation))
}

pub fn orient(img: RgbImage, orientation: u8) -> RgbImage {
    match orientation {
        2 => imageops::flip_horizontal(&img),
        3 => imageops::rotate180(&img),
        4 => imageops::flip_vertical(&img),
        5 => imageops::flip_horizontal(&imageops::rotate90(&img)),
        6 => imageops::rotate90(&img),
        7 => imageops::flip_horizontal(&imageops::rotate270(&img)),
        8 => imageops::rotate270(&img),
        _ => img,
    }
}

#[derive(Clone, Copy)]
pub enum ResizeFilter {
    Box,
    Bilinear,
    CatmullRom,
    Lanczos3,
}

impl ResizeFilter {
    fn alg(self) -> fast_image_resize::ResizeAlg {
        use fast_image_resize::{FilterType, ResizeAlg};
        match self {
            ResizeFilter::Box => ResizeAlg::Convolution(FilterType::Box),
            ResizeFilter::Bilinear => ResizeAlg::Convolution(FilterType::Bilinear),
            ResizeFilter::CatmullRom => ResizeAlg::Convolution(FilterType::CatmullRom),
            ResizeFilter::Lanczos3 => ResizeAlg::Convolution(FilterType::Lanczos3),
        }
    }
}

std::thread_local! {
    static RESIZER: std::cell::RefCell<fast_image_resize::Resizer> = std::cell::RefCell::new(fast_image_resize::Resizer::new());
}

/// Fast SIMD resize of an RGB8 image using `fast_image_resize`.
pub fn resize_rgb(img: &RgbImage, w: u32, h: u32, filter: ResizeFilter) -> RgbImage {
    resize_rgb_crop(img, None, w, h, filter)
}

/// Fast SIMD resize of an optional pixel crop `(x, y, cw, ch)` of an RGB8 image.
pub fn resize_rgb_crop(img: &RgbImage, crop: Option<(u32, u32, u32, u32)>, w: u32, h: u32, filter: ResizeFilter) -> RgbImage {
    use fast_image_resize::images::{Image, ImageRef};
    use fast_image_resize::{PixelType, ResizeOptions};
    let (w, h) = (w.max(1), h.max(1));
    if crop.is_none() && img.dimensions() == (w, h) {
        return img.clone();
    }
    let Ok(src) = ImageRef::new(img.width(), img.height(), img.as_raw(), PixelType::U8x3) else {
        return img.clone();
    };
    let mut dst = Image::new(w, h, PixelType::U8x3);
    let mut opts = ResizeOptions::new().resize_alg(filter.alg());
    if let Some((cx, cy, cw, ch)) = crop {
        opts = opts.crop(cx as f64, cy as f64, cw as f64, ch as f64);
    }
    RESIZER.with(|r| {
        let _ = r.borrow_mut().resize(&src, &mut dst, Some(&opts));
    });
    RgbImage::from_raw(w, h, dst.into_vec()).unwrap_or_else(|| img.clone())
}

/// Fast SIMD resize of an RGBA8 image (kept premultiplied / un-multiplied as given).
pub fn resize_rgba(img: &image::RgbaImage, w: u32, h: u32, filter: ResizeFilter) -> image::RgbaImage {
    use fast_image_resize::images::{Image, ImageRef};
    use fast_image_resize::{PixelType, ResizeOptions};
    let (w, h) = (w.max(1), h.max(1));
    if img.dimensions() == (w, h) {
        return img.clone();
    }
    let Ok(src) = ImageRef::new(img.width(), img.height(), img.as_raw(), PixelType::U8x4) else {
        return img.clone();
    };
    let mut dst = Image::new(w, h, PixelType::U8x4);
    let opts = ResizeOptions::new().resize_alg(filter.alg());
    RESIZER.with(|r| {
        let _ = r.borrow_mut().resize(&src, &mut dst, Some(&opts));
    });
    image::RgbaImage::from_raw(w, h, dst.into_vec()).unwrap_or_else(|| img.clone())
}

/// Fast SIMD resize of an RGB16 image (used for 16-bit HDR HEIF scaling).
pub fn resize_rgb16(
    img: &image::ImageBuffer<image::Rgb<u16>, Vec<u16>>,
    w: u32,
    h: u32,
    filter: ResizeFilter,
) -> image::ImageBuffer<image::Rgb<u16>, Vec<u16>> {
    use fast_image_resize::images::{Image, ImageRef};
    use fast_image_resize::{PixelType, ResizeOptions};
    let (w, h) = (w.max(1), h.max(1));
    if img.dimensions() == (w, h) {
        return img.clone();
    }
    let raw_bytes: Vec<u8> = img.as_raw().iter().flat_map(|v| v.to_ne_bytes()).collect();
    let Ok(src) = ImageRef::new(img.width(), img.height(), &raw_bytes, PixelType::U16x3) else {
        return img.clone();
    };
    let mut dst = Image::new(w, h, PixelType::U16x3);
    let opts = ResizeOptions::new().resize_alg(filter.alg());
    RESIZER.with(|r| {
        let _ = r.borrow_mut().resize(&src, &mut dst, Some(&opts));
    });
    let out_u16: Vec<u16> = dst
        .into_vec()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| u16::from_ne_bytes(*b))
        .collect();
    image::ImageBuffer::from_raw(w, h, out_u16).unwrap_or_else(|| img.clone())
}

pub fn encode_jpeg(img: &RgbImage, quality: u8) -> Result<Vec<u8>> {
    let (w, h) = img.dimensions();
    let mut out = Vec::with_capacity((w as usize * h as usize / 4).max(4096));
    if let (Ok(w16), Ok(h16)) = (u16::try_from(w), u16::try_from(h)) {
        let mut enc = jpeg_encoder::Encoder::new(&mut out, quality);
        if quality >= 95 {
            enc.set_sampling_factor(jpeg_encoder::SamplingFactor::R_4_4_4);
        }
        enc.encode(img.as_raw(), w16, h16, jpeg_encoder::ColorType::Rgb)
            .map_err(|e| Error::Decode(e.to_string()))?;
        return Ok(out);
    }
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality).encode_image(img)?;
    Ok(out)
}

/// Scales `img` down so that its long edge is at most `edge`.
pub fn fit(img: RgbImage, edge: u32) -> RgbImage {
    let long = img.width().max(img.height());
    if long <= edge {
        return img;
    }
    let k = edge as f32 / long as f32;
    let (w, h) = (((img.width() as f32 * k).round() as u32).max(1), ((img.height() as f32 * k).round() as u32).max(1));
    resize_rgb(&img, w, h, ResizeFilter::Box)
}

/// Upright RGB pixels with a long edge of at most `edge`, decoded from the
/// smallest embedded preview that is large enough. Camera JPEGs carry
/// screen-size previews too (MPF), so a thumbnail never needs the full image.
pub fn pixels(path: &Path, edge: u32) -> Result<RgbImage> {
    enum Found {
        Heif,
        Avif,
        Jxl,
        Hevc {
            hvcc: Vec<u8>,
            sample: Vec<u8>,
            width: u32,
            height: u32,
            colr: Option<Vec<u8>>,
            orientation: u8,
        },
        Jpeg { data: Vec<u8>, need: u32, crop: Option<RecordedCrop>, adobe_rgb: bool, orientation: u8 },
        Other,
    }
    // The file is closed before anything is decoded: Windows does not replace
    // a file that is open (on FAT, exFAT and network shares not even one opened
    // to allow it), and rating a JPEG may have to while its eyes are looked for.
    let found = {
        let src = Src::open(path)?;
        let p = container::parse(&src);
        let crop = p.recorded_crop();
        // Cut down to the recorded picture, a preview has a shorter long edge than it had.
        let need = crop.map_or(edge, |c| (edge as f64 / c.kept()).ceil().min(u32::MAX as f64) as u32);
        match p.preview_for(need) {
            // The JPEG a camera puts in a HEIF is a small one: good for the sizes it covers only.
            Some(j) if p.format == Format::Heif && j.width.max(j.height) < edge => Found::Heif,
            None if p.format == Format::Heif => Found::Heif,
            Some(j) if p.format == Format::Avif && j.width.max(j.height) < edge => Found::Avif,
            None if p.format == Format::Avif => Found::Avif,
            _ if p.format == Format::Jxl => Found::Jxl,
            Some(j) if p.hevc_preview.as_ref().is_some_and(|h| j.width.max(j.height) < need && h.width.max(h.height) > j.width.max(j.height)) => {
                let h = p.hevc_preview.as_ref().unwrap();
                Found::Hevc {
                    hvcc: h.hvcc.clone(),
                    sample: src.read(h.offset, h.len as usize).ok_or(Error::Malformed)?,
                    width: h.width,
                    height: h.height,
                    colr: h.colr.clone(),
                    orientation: exif::orientation(&p),
                }
            }
            None if p.hevc_preview.is_some() => {
                let h = p.hevc_preview.as_ref().unwrap();
                Found::Hevc {
                    hvcc: h.hvcc.clone(),
                    sample: src.read(h.offset, h.len as usize).ok_or(Error::Malformed)?,
                    width: h.width,
                    height: h.height,
                    colr: h.colr.clone(),
                    orientation: exif::orientation(&p),
                }
            }
            Some(j) => Found::Jpeg {
                data: src.read(j.offset, j.len as usize).ok_or(Error::Malformed)?,
                need,
                crop,
                adobe_rgb: exif::adobe_rgb(&p),
                orientation: exif::orientation(&p),
            },
            None if !formats::is_raw(path) => Found::Other,
            None => return Err(Error::NoPreview),
        }
    };
    let (img, orientation) = match found {
        Found::Heif => return crate::heif::decode(path, edge),
        Found::Avif => {
            #[cfg(target_vendor = "apple")]
            {
                return crate::apple::pixels(path, edge);
            }
            #[cfg(not(target_vendor = "apple"))]
            {
                (open(path)?, 1)
            }
        }
        Found::Jxl => return crate::jxl::decode(path, edge),
        Found::Hevc { hvcc, sample, width, height, colr, orientation } => {
            return crate::heif::decode_hevc_preview(&hvcc, &sample, width, height, colr.as_deref(), orientation, edge);
        }
        Found::Jpeg { data, need, crop, adobe_rgb, orientation } => (recorded(decode_embedded(&data, need, adobe_rgb)?, crop), orientation),
        Found::Other => (open(path)?, 1),
    };
    Ok(orient(fit(img, edge), orientation))
}

/// An upright JPEG rendition with a long edge of at most `edge`.
pub fn scaled(path: &Path, edge: u32, quality: u8) -> Result<Vec<u8>> {
    #[cfg(target_vendor = "apple")]
    if formats::is_heif(path) {
        if let Ok(bytes) = crate::apple::jpeg(path, edge, quality) {
            return Ok(bytes);
        }
    }
    encode_jpeg(&pixels(path, edge)?, quality)
}

/// A screen-size preview the camera already embedded, handed over untouched
/// (no decode, no re-encode). `None` when the file has none of a fitting size.
pub fn embedded_screen(path: &Path, edge: u32) -> Result<Option<Vec<u8>>> {
    let src = Src::open(path)?;
    let p = container::parse(&src);
    let crop = p.recorded_crop();
    Ok(p.previews
        .iter()
        // Close enough to the requested size: 70% to 125% of it.
        .find(|j| (edge * 7 / 10..=edge + edge / 4).contains(&j.width.max(j.height)))
        // One that shows more than the picture would have to be cut first.
        .filter(|j| crop.is_none_or(|c| !c.fits(j.width, j.height)))
        .and_then(|j| src.read(j.offset, j.len as usize))
        .map(|data| color::profiled(tag_orientation(data, exif::orientation(&p)), exif::adobe_rgb(&p))))
}

/// A screen-size JPEG: the embedded preview when there is one, else a scaled copy.
pub fn screen(path: &Path, edge: u32, quality: u8) -> Result<Vec<u8>> {
    match embedded_screen(path, edge)? {
        Some(data) => Ok(data),
        None => scaled(path, edge, quality),
    }
}

pub fn to_dynamic(img: RgbImage) -> DynamicImage {
    DynamicImage::ImageRgb8(img)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transparency_comes_out_white() {
        let path = std::env::temp_dir().join(format!("sift-alpha-{}.png", std::process::id()));
        // Clear pixels that kept a colour, and a half-covered red one.
        let img = image::RgbaImage::from_fn(2, 1, |x, _| image::Rgba(if x == 0 { [0, 0, 0, 0] } else { [255, 0, 0, 128] }));
        img.save(&path).unwrap();
        let got = open(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(got.get_pixel(0, 0).0, [255, 255, 255]);
        assert_eq!(got.get_pixel(1, 0).0, [255, 127, 127]);
    }
}
