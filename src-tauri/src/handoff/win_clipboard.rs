//! Windows needs an owner window when the clipboard is emptied. Prepare
//! the pixels first so other apps can still paste during a large encode.

use image::codecs::{bmp::BmpEncoder, png::PngEncoder};
use image::{ExtendedColorType, ImageEncoder, RgbImage};
#[cfg(windows)]
use clipboard_win::{Clipboard, formats, options::NoClear, raw, register_format, types::HWND};

#[cfg(windows)]
fn open(owner: HWND) -> Result<Clipboard, String> {
    // Clipboard managers and other apps can briefly hold the clipboard.
    let clipboard = Clipboard::new_attempts_for(owner, 30).map_err(|e| e.to_string())?;
    raw::empty().map_err(|e| e.to_string())?;
    Ok(clipboard)
}

#[cfg(windows)]
pub(super) fn text(owner: HWND, text: &str) -> Result<(), String> {
    let _clipboard = open(owner)?;
    raw::set_string_with(text, NoClear).map_err(|e| e.to_string())
}

#[cfg(windows)]
pub(super) fn files(owner: HWND, paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Err("No files selected".into());
    }
    // Let the library build CF_HDROP before emptying the clipboard.
    let _clipboard = Clipboard::new_attempts_for(owner, 30).map_err(|e| e.to_string())?;
    raw::set_file_list_with(paths, clipboard_win::options::DoClear).map_err(|e| e.to_string())
}

// CF_DIB starts at BITMAPINFOHEADER, after the 14-byte BITMAPFILEHEADER.
// RGB8 produces an opaque 24-bit DIB including the required row padding.
const FILE_HEADER: usize = 14;

fn encode(img: RgbImage) -> Result<(Vec<u8>, Vec<u8>), String> {
    let (w, h) = img.dimensions();
    let mut png = Vec::new();
    PngEncoder::new(&mut png).write_image(&img, w, h, ExtendedColorType::Rgb8).map_err(|e| e.to_string())?;
    let mut bmp = Vec::new();
    BmpEncoder::new(&mut bmp).encode(&img, w, h, ExtendedColorType::Rgb8).map_err(|e| e.to_string())?;
    Ok((png, bmp))
}

#[cfg(windows)]
pub(super) fn image(owner: HWND, img: RgbImage) -> Result<(), String> {
    let (png, bmp) = encode(img)?;
    let format = register_format("PNG");
    let _clipboard = open(owner)?;
    // Keep PNG for chat/web apps and a standard bitmap for native editors.
    let png_ok = format.is_some_and(|f| raw::set_without_clear(f.get(), &png).is_ok());
    match raw::set_without_clear(formats::CF_DIB, &bmp[FILE_HEADER..]) {
        Err(e) if !png_ok => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, codecs::bmp::BmpDecoder};

    #[test]
    fn clipboard_formats_keep_top_bottom_rgb_and_odd_row_padding() {
        let img = RgbImage::from_fn(3, 2, |x, y| image::Rgb([x as u8 * 90, y as u8 * 255, 42]));
        let (png, bmp) = encode(img.clone()).unwrap();
        let dib = &bmp[FILE_HEADER..];
        assert_eq!(&dib[..4], &40u32.to_le_bytes());
        let decoder = BmpDecoder::new_without_file_header(std::io::Cursor::new(dib)).unwrap();
        assert_eq!(DynamicImage::from_decoder(decoder).unwrap().into_rgb8(), img);
        assert_eq!(image::load_from_memory(&png).unwrap().into_rgb8(), img);
    }
}
