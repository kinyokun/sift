//! Image decoding through the operating system (ImageIO) on Apple platforms.
//!
//! The system decoder handles formats the bundled Rust decoders cannot
//! (Nikon High Efficiency NEF, HEIF, ...) and runs on Apple's accelerated
//! JPEG and RAW pipelines. RAW files come out with Apple's default rendering,
//! not the in-camera look.

use crate::{Error, Result};
use core_foundation::base::TCFType;
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_foundation::url::CFURL;
use core_foundation_sys::base::{kCFAllocatorDefault, CFRelease, CFTypeRef};
use core_foundation_sys::data::{CFDataCreate, CFDataCreateMutable, CFDataGetBytePtr, CFDataGetLength, CFDataRef, CFMutableDataRef};
use core_foundation_sys::dictionary::CFDictionaryRef;
use core_foundation_sys::string::CFStringRef;
use core_foundation_sys::url::CFURLRef;
use std::path::Path;
use std::ptr;

#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    static kCGImageDestinationLossyCompressionQuality: CFStringRef;
    static kCGImagePropertyOrientation: CFStringRef;
    static kCGImageSourceCreateThumbnailFromImageAlways: CFStringRef;
    static kCGImageSourceCreateThumbnailWithTransform: CFStringRef;
    static kCGImageSourceDecodeRequest: CFStringRef;
    static kCGImageSourceDecodeToHDR: CFStringRef;
    static kCGImageSourceShouldCache: CFStringRef;
    static kCGImageSourceThumbnailMaxPixelSize: CFStringRef;
    fn CGImageSourceCreateThumbnailAtIndex(source: CFTypeRef, index: usize, options: CFDictionaryRef) -> CFTypeRef;
    fn CGImageSourceCreateWithData(data: CFDataRef, options: CFDictionaryRef) -> CFTypeRef;
    fn CGImageSourceCreateWithURL(url: CFURLRef, options: CFDictionaryRef) -> CFTypeRef;
    fn CGImageSourceCreateImageAtIndex(source: CFTypeRef, index: usize, options: CFDictionaryRef) -> CFTypeRef;
    fn CGImageDestinationCreateWithData(data: CFMutableDataRef, kind: CFStringRef, count: usize, options: CFDictionaryRef) -> CFTypeRef;
    fn CGImageDestinationAddImage(destination: CFTypeRef, image: CFTypeRef, properties: CFDictionaryRef);
    fn CGImageDestinationFinalize(destination: CFTypeRef) -> bool;
}

#[repr(C)]
struct CGRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// `kCGImageAlphaNoneSkipLast`: RGBX, the plainest layout CoreGraphics draws into.
const RGBX: u32 = 5;
/// Four 32-bit floats a pixel, little-endian, alpha last and premultiplied.
const FLOAT_RGBA: u32 = 1 | 1 << 8 | 2 << 12;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    static kCGColorSpaceSRGB: CFStringRef;
    static kCGColorSpaceExtendedLinearSRGB: CFStringRef;
    fn CGColorSpaceCreateWithName(name: CFStringRef) -> CFTypeRef;
    fn CGImageGetWidth(image: CFTypeRef) -> usize;
    fn CGImageGetHeight(image: CFTypeRef) -> usize;
    fn CGImageCreateWithImageInRect(image: CFTypeRef, rect: CGRect) -> CFTypeRef;
    fn CGBitmapContextCreate(data: *mut std::ffi::c_void, width: usize, height: usize, bits: usize, row_bytes: usize, space: CFTypeRef, info: u32) -> CFTypeRef;
    fn CGContextDrawImage(context: CFTypeRef, rect: CGRect, image: CFTypeRef);
    fn CGBitmapContextCreateImage(context: CFTypeRef) -> CFTypeRef;
}

/// Releases a Core Foundation object created by a `Create` function.
struct Owned(CFTypeRef);

impl Owned {
    fn new(object: CFTypeRef, what: &str) -> Result<Owned> {
        if object.is_null() {
            return Err(Error::Decode(format!("system decoder: {what}")));
        }
        Ok(Owned(object))
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) }
    }
}

/// Decodes the image data of `path` (for RAW: the sensor data, not an
/// embedded preview) with the system decoder and returns a full-size sRGB
/// JPEG. The pixels stay in sensor orientation; `orientation` is recorded in
/// the JPEG's EXIF so viewers show it upright. `crop` is the picture the file
/// records, for an RW2 the system develops whole (some it cuts itself).
///
/// The system develops RAW files into Display P3. They are drawn into sRGB,
/// the colours everything here works on (`color`).
pub fn render_jpeg(path: &Path, orientation: u8, crop: Option<crate::container::RecordedCrop>, quality: f32) -> Result<Vec<u8>> {
    let url = CFURL::from_path(path, false).ok_or(Error::Malformed)?;
    // SAFETY: every pointer passed below is a live Core Foundation object owned
    // by this function, and each created object is released by `Owned`.
    unsafe {
        let source = Owned::new(CGImageSourceCreateWithURL(url.as_concrete_TypeRef(), ptr::null()), "cannot open file")?;
        let mut decoded = Owned::new(CGImageSourceCreateImageAtIndex(source.0, 0, ptr::null()), "format not supported")?;
        if let Some(c) = crop.filter(|c| c.fits(CGImageGetWidth(decoded.0) as u32, CGImageGetHeight(decoded.0) as u32)) {
            let (x, y, w, h) = c.rect(CGImageGetWidth(decoded.0) as u32, CGImageGetHeight(decoded.0) as u32);
            let rect = CGRect { x: x as f64, y: y as f64, width: w as f64, height: h as f64 };
            decoded = Owned::new(CGImageCreateWithImageInRect(decoded.0, rect), "cannot crop")?;
        }
        let srgb = Owned::new(CGColorSpaceCreateWithName(kCGColorSpaceSRGB), "no sRGB colour space")?;
        let (width, height) = (CGImageGetWidth(decoded.0), CGImageGetHeight(decoded.0));
        let canvas = Owned::new(CGBitmapContextCreate(ptr::null_mut(), width, height, 8, 0, srgb.0, RGBX), "out of memory")?;
        CGContextDrawImage(canvas.0, CGRect { x: 0.0, y: 0.0, width: width as f64, height: height as f64 }, decoded.0);
        let image = Owned::new(CGBitmapContextCreateImage(canvas.0), "cannot convert to sRGB")?;

        let data = CFDataCreateMutable(kCFAllocatorDefault, 0);
        let _data_owner = Owned::new(data as CFTypeRef, "out of memory")?;
        let jpeg = CFString::from_static_string("public.jpeg");
        let destination = Owned::new(CGImageDestinationCreateWithData(data, jpeg.as_concrete_TypeRef(), 1, ptr::null()), "cannot encode")?;
        let key = |k: CFStringRef| CFString::wrap_under_get_rule(k);
        let properties = CFDictionary::from_CFType_pairs(&[
            (key(kCGImageDestinationLossyCompressionQuality), CFNumber::from(quality as f64).as_CFType()),
            (key(kCGImagePropertyOrientation), CFNumber::from(orientation.clamp(1, 8) as i32).as_CFType()),
        ]);
        CGImageDestinationAddImage(destination.0, image.0, properties.as_concrete_TypeRef());
        if !CGImageDestinationFinalize(destination.0) {
            return Err(Error::Decode("system decoder: cannot encode".into()));
        }
        let bytes = std::slice::from_raw_parts(CFDataGetBytePtr(data as _), CFDataGetLength(data as _) as usize).to_vec();
        Ok(bytes)
    }
}

fn pack_rgbx<T: Copy + Default + Send + Sync>(src: &[T]) -> Vec<T> {
    use rayon::prelude::*;
    let pixels = src.len() / 4;
    let mut dst = vec![T::default(); pixels * 3];
    if pixels >= 262_144 {
        src.par_chunks_exact(4 * 16_384)
            .zip(dst.par_chunks_exact_mut(3 * 16_384))
            .for_each(|(s, d)| {
                for (p, o) in s.as_chunks::<4>().0.iter().zip(d.as_chunks_mut::<3>().0.iter_mut()) {
                    o[0] = p[0];
                    o[1] = p[1];
                    o[2] = p[2];
                }
            });
        let rem_px = pixels % 16_384;
        if rem_px > 0 {
            let s = &src[(pixels - rem_px) * 4..];
            let d = &mut dst[(pixels - rem_px) * 3..];
            for (p, o) in s.as_chunks::<4>().0.iter().zip(d.as_chunks_mut::<3>().0.iter_mut()) {
                o[0] = p[0];
                o[1] = p[1];
                o[2] = p[2];
            }
        }
    } else {
        for (p, o) in src.as_chunks::<4>().0.iter().zip(dst.as_chunks_mut::<3>().0.iter_mut()) {
            o[0] = p[0];
            o[1] = p[1];
            o[2] = p[2];
        }
    }
    dst
}

/// Upright sRGB pixels of a picture the system can decode (HEIF), with a
/// long edge of at most `edge`. The system turns the picture as the file
/// asks, converts its colours (phones record Display P3) and brings HDR into
/// the range of an ordinary screen.
unsafe fn pixels_from_source(source: &Owned, edge: u32, cache: bool) -> Result<image::RgbImage> {
    let key = |k: CFStringRef| CFString::wrap_under_get_rule(k);
    let yes = || CFBoolean::true_value().as_CFType();
    let mut options = vec![
        (key(kCGImageSourceCreateThumbnailFromImageAlways), yes()),
        (key(kCGImageSourceCreateThumbnailWithTransform), yes()),
        (key(kCGImageSourceShouldCache), if cache { yes() } else { CFBoolean::false_value().as_CFType() }),
    ];
    if let Ok(edge) = i32::try_from(edge) {
        options.push((key(kCGImageSourceThumbnailMaxPixelSize), CFNumber::from(edge).as_CFType()));
    }
    let options = CFDictionary::from_CFType_pairs(&options);
    let decoded = Owned::new(CGImageSourceCreateThumbnailAtIndex(source.0, 0, options.as_concrete_TypeRef()), "format not supported")?;
    let (width, height) = (CGImageGetWidth(decoded.0), CGImageGetHeight(decoded.0));
    let mut rgbx = vec![0u8; width * height * 4];
    let srgb = Owned::new(CGColorSpaceCreateWithName(kCGColorSpaceSRGB), "no sRGB colour space")?;
    let canvas = Owned::new(CGBitmapContextCreate(rgbx.as_mut_ptr().cast(), width, height, 8, width * 4, srgb.0, RGBX), "out of memory")?;
    CGContextDrawImage(canvas.0, CGRect { x: 0.0, y: 0.0, width: width as f64, height: height as f64 }, decoded.0);
    drop(canvas);
    let rgb = pack_rgbx(&rgbx);
    image::RgbImage::from_raw(width as u32, height as u32, rgb).ok_or(Error::Malformed)
}

unsafe fn light_from_source(source: &Owned, edge: u32) -> Result<(Vec<f32>, u32, u32)> {
    let key = |k: CFStringRef| CFString::wrap_under_get_rule(k);
    let yes = || CFBoolean::true_value().as_CFType();
    let mut options = vec![
        (key(kCGImageSourceCreateThumbnailFromImageAlways), yes()),
        (key(kCGImageSourceCreateThumbnailWithTransform), yes()),
        (key(kCGImageSourceShouldCache), CFBoolean::false_value().as_CFType()),
        (key(kCGImageSourceDecodeRequest), key(kCGImageSourceDecodeToHDR).as_CFType()),
    ];
    if let Ok(edge) = i32::try_from(edge) {
        options.push((key(kCGImageSourceThumbnailMaxPixelSize), CFNumber::from(edge).as_CFType()));
    }
    let options = CFDictionary::from_CFType_pairs(&options);
    let decoded = Owned::new(CGImageSourceCreateThumbnailAtIndex(source.0, 0, options.as_concrete_TypeRef()), "format not supported")?;
    let (width, height) = (CGImageGetWidth(decoded.0), CGImageGetHeight(decoded.0));
    let mut rgba = vec![0f32; width * height * 4];
    let space = Owned::new(CGColorSpaceCreateWithName(kCGColorSpaceExtendedLinearSRGB), "no linear sRGB colour space")?;
    let canvas = Owned::new(CGBitmapContextCreate(rgba.as_mut_ptr().cast(), width, height, 32, width * 16, space.0, FLOAT_RGBA), "out of memory")?;
    CGContextDrawImage(canvas.0, CGRect { x: 0.0, y: 0.0, width: width as f64, height: height as f64 }, decoded.0);
    drop(canvas);
    let rgb = pack_rgbx(&rgba);
    Ok((rgb, width as u32, height as u32))
}

/// Decodes an upright sRGB JPEG of `path` with a long edge of at most `edge`
/// directly through ImageIO + Apple's hardware JPEG encoder, avoiding an
/// intermediate RGBX-to-RGB buffer copy and software JPEG re-encode.
pub fn jpeg(path: &Path, edge: u32, quality: u8) -> Result<Vec<u8>> {
    let url = CFURL::from_path(path, false).ok_or(Error::Malformed)?;
    unsafe {
        let source = Owned::new(CGImageSourceCreateWithURL(url.as_concrete_TypeRef(), ptr::null()), "cannot open file")?;
        let key = |k: CFStringRef| CFString::wrap_under_get_rule(k);
        let yes = || CFBoolean::true_value().as_CFType();
        let mut options = vec![
            (key(kCGImageSourceCreateThumbnailFromImageAlways), yes()),
            (key(kCGImageSourceCreateThumbnailWithTransform), yes()),
            (key(kCGImageSourceShouldCache), CFBoolean::false_value().as_CFType()),
        ];
        if let Ok(edge) = i32::try_from(edge) {
            options.push((key(kCGImageSourceThumbnailMaxPixelSize), CFNumber::from(edge).as_CFType()));
        }
        let options = CFDictionary::from_CFType_pairs(&options);
        let decoded = Owned::new(CGImageSourceCreateThumbnailAtIndex(source.0, 0, options.as_concrete_TypeRef()), "format not supported")?;
        let (width, height) = (CGImageGetWidth(decoded.0), CGImageGetHeight(decoded.0));
        let srgb = Owned::new(CGColorSpaceCreateWithName(kCGColorSpaceSRGB), "no sRGB colour space")?;
        let canvas = Owned::new(CGBitmapContextCreate(ptr::null_mut(), width, height, 8, 0, srgb.0, RGBX), "out of memory")?;
        CGContextDrawImage(canvas.0, CGRect { x: 0.0, y: 0.0, width: width as f64, height: height as f64 }, decoded.0);
        let image = Owned::new(CGBitmapContextCreateImage(canvas.0), "cannot convert to sRGB")?;

        let data = CFDataCreateMutable(kCFAllocatorDefault, 0);
        let _data_owner = Owned::new(data as CFTypeRef, "out of memory")?;
        let kind = CFString::from_static_string("public.jpeg");
        let destination = Owned::new(CGImageDestinationCreateWithData(data, kind.as_concrete_TypeRef(), 1, ptr::null()), "cannot encode")?;
        let properties = CFDictionary::from_CFType_pairs(&[(
            key(kCGImageDestinationLossyCompressionQuality),
            CFNumber::from((quality as f64 / 100.0).clamp(0.0, 1.0)).as_CFType(),
        )]);
        CGImageDestinationAddImage(destination.0, image.0, properties.as_concrete_TypeRef());
        if !CGImageDestinationFinalize(destination.0) {
            return Err(Error::Decode("system decoder: cannot encode".into()));
        }
        let bytes = std::slice::from_raw_parts(CFDataGetBytePtr(data as _), CFDataGetLength(data as _) as usize).to_vec();
        Ok(bytes)
    }
}

pub fn pixels(path: &Path, edge: u32) -> Result<image::RgbImage> {
    let url = CFURL::from_path(path, false).ok_or(Error::Malformed)?;
    unsafe {
        let source = Owned::new(CGImageSourceCreateWithURL(url.as_concrete_TypeRef(), ptr::null()), "cannot open file")?;
        pixels_from_source(&source, edge, false)
    }
}

/// Decodes in-memory image bytes (e.g. a wrapped HEVC still from a Canon CR3 HDR PQ file)
/// using ImageIO's hardware-accelerated decoder.
pub fn pixels_bytes(bytes: &[u8], edge: u32) -> Result<image::RgbImage> {
    unsafe {
        let data = Owned::new(CFDataCreate(kCFAllocatorDefault, bytes.as_ptr(), bytes.len() as isize) as CFTypeRef, "out of memory")?;
        let source = Owned::new(CGImageSourceCreateWithData(data.0 as CFDataRef, ptr::null()), "cannot open data")?;
        pixels_from_source(&source, edge, false)
    }
}

/// Decodes both the upright sRGB rendition and the HDR linear-sRGB light of
/// `path` from a single `CGImageSource`, avoiding opening and parsing the
/// container twice.
pub fn pixels_and_light(
    path: &Path,
    edge: u32,
    gain_size: impl FnOnce(u32, u32) -> (u32, u32),
) -> Result<(image::RgbImage, Vec<f32>, u32, u32)> {
    let url = CFURL::from_path(path, false).ok_or(Error::Malformed)?;
    unsafe {
        let source = Owned::new(CGImageSourceCreateWithURL(url.as_concrete_TypeRef(), ptr::null()), "cannot open file")?;
        let base = pixels_from_source(&source, edge, true)?;
        let (gw, gh) = gain_size(base.width(), base.height());
        let (light, lw, lh) = light_from_source(&source, gw.max(gh))?;
        Ok((base, light, lw, lh))
    }
}

/// Single-`CGImageSource` SDR + HDR decode from in-memory HEIF bytes.
pub fn pixels_and_light_bytes(
    bytes: &[u8],
    edge: u32,
    gain_size: impl FnOnce(u32, u32) -> (u32, u32),
) -> Result<(image::RgbImage, Vec<f32>, u32, u32)> {
    unsafe {
        let data = Owned::new(CFDataCreate(kCFAllocatorDefault, bytes.as_ptr(), bytes.len() as isize) as CFTypeRef, "out of memory")?;
        let source = Owned::new(CGImageSourceCreateWithData(data.0 as CFDataRef, ptr::null()), "cannot open data")?;
        let base = pixels_from_source(&source, edge, true)?;
        let (gw, gh) = gain_size(base.width(), base.height());
        let (light, lw, lh) = light_from_source(&source, gw.max(gh))?;
        Ok((base, light, lw, lh))
    }
}

/// The light of an HDR picture (HEIF coded for HDR screens, or one with a
/// gain map) upright, with a long edge of at most `edge`: linear sRGB, three
/// values a pixel, in which 1 is the white of an ordinary picture.
pub fn light(path: &Path, edge: u32) -> Result<(Vec<f32>, u32, u32)> {
    let url = CFURL::from_path(path, false).ok_or(Error::Malformed)?;
    unsafe {
        let source = Owned::new(CGImageSourceCreateWithURL(url.as_concrete_TypeRef(), ptr::null()), "cannot open file")?;
        light_from_source(&source, edge)
    }
}

/// HDR linear-sRGB light decoded from in-memory HEIF bytes.
pub fn light_bytes(bytes: &[u8], edge: u32) -> Result<(Vec<f32>, u32, u32)> {
    unsafe {
        let data = Owned::new(CFDataCreate(kCFAllocatorDefault, bytes.as_ptr(), bytes.len() as isize) as CFTypeRef, "out of memory")?;
        let source = Owned::new(CGImageSourceCreateWithData(data.0 as CFDataRef, ptr::null()), "cannot open data")?;
        light_from_source(&source, edge)
    }
}
