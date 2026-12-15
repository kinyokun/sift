use super::{AfBox, AfInfo};
use crate::container::{MakerNote, Parsed};
use crate::io::u32_at;
use crate::tiff::{Ifd, Tiff};

/// Edge of the drawn frame as a fraction of image width when the camera
/// records only where it focused (single point, wide/tracking).
const DEFAULT_FRAME: f32 = 0.04;
/// Zone sizes count points of the 13 x 9 grid the zones are placed on.
const ZONE_GRID: (f32, f32) = (13.0, 9.0);

/// The FujiFilm MakerNote: `FUJIFILM`, the IFD's offset, then an IFD that is
/// always little-endian, with offsets counted from the start of the note.
pub(crate) fn maker_ifd<'a>(mn: &MakerNote<'a>) -> Option<(Tiff<'a>, Ifd)> {
    let src = mn.parent.src;
    let h = src.read(mn.pos, 12)?;
    if !h.starts_with(b"FUJIFILM") {
        return None;
    }
    let t = Tiff { src, base: mn.pos, le: true };
    Some((t, t.ifd(u32_at(&h, 8, true)?)?))
}

/// FujiFilm FocusPixel (MakerNote 0x1023) plus camera-recorded Face/Eye
/// detection boxes (`0x4203 FaceElementPositions` / `0x4103 FacePositions`)
/// when FocusPixel is absent.
pub fn parse(mn: &MakerNote, p: &Parsed) -> Option<AfInfo> {
    let (t, ifd) = maker_ifd(mn)?;
    let vals = |tag: u16| ifd.get(tag).map(|e| t.uints(e)).unwrap_or_default();
    let one = |tag: u16| vals(tag).first().copied();

    let exif = crate::exif::read(p);
    let (w, h) = (exif.width? as f32, exif.height? as f32);
    if w < 16.0 || h < 16.0 {
        return None;
    }

    // FocusSettings (0x102D, X-T3 and later): AF area mode, point and zone size.
    let settings = one(0x102D);
    let area = settings.map(|s| (s >> 8) & 0xF).or_else(|| {
        one(0x1022).and_then(|m| match m {
            1 => Some(0),
            256 => Some(1),
            512 => Some(2),
            _ => None,
        })
    });
    // Zone size as ExifTool reads it: width in the low four bits, height from bit 5.
    // Zones are square (3x3, 5x5, 7x7); other readings are not drawn to size.
    let zone = settings
        .map(|s| (s >> 16) & 0xFF)
        .map(|z| (z & 0x0F, z >> 5))
        .filter(|(zw, zh)| zw == zh && [3, 5, 7].contains(zw))
        .map(|(zw, zh)| (zw as f32, zh as f32));
    let manual = one(0x1021) == Some(1) || settings.is_some_and(|s| s & 0xF == 0);
    let focused = !manual && one(0x1301) != Some(1);
    let faces_detected = one(0x4100).unwrap_or(0) > 0 || one(0x4200).unwrap_or(0) > 0;

    let pixel = vals(0x1023);
    if let (Some(&px), Some(&py)) = (pixel.first(), pixel.get(1)) {
        let (x, y) = (px as f32, py as f32);
        if x > 0.0 && y > 0.0 && x < w && y < h {
            let (fw, fh) = match (area, zone) {
                (Some(1), Some((zw, zh))) if zw > 0.0 && zh > 0.0 => (w * zw / ZONE_GRID.0, h * zh / ZONE_GRID.1),
                _ => (w * DEFAULT_FRAME, w * DEFAULT_FRAME),
            };
            let mode = match (area, zone) {
                _ if manual => Some("Manual".to_string()),
                (Some(0), _) => Some("Single Point".to_string()),
                (Some(1), Some((zw, zh))) => Some(format!("Zone {zw}x{zh}")),
                (Some(1), None) => Some("Zone".to_string()),
                (Some(2), _) if faces_detected => Some("Face/Eye Detect".to_string()),
                (Some(2), _) => Some("Wide/Tracking".to_string()),
                _ if faces_detected => Some("Face/Eye Detect".to_string()),
                _ => None,
            };
            return Some(AfInfo {
                boxes: vec![AfBox::centered(x / w, y / h, fw / w, fh / h, focused)],
                source: "fujifilm",
                mode,
            });
        }
    }

    // Fallback when FocusPixel is absent: camera-detected eye/face rectangles.
    if faces_detected {
        let mut boxes = Vec::new();
        let elems = vals(0x4203);
        let types = ifd.get(0x4201).and_then(|e| t.data(e)).unwrap_or_default();
        let mut parse_quads = |coords: &[u32], elem_types: Option<&[u8]>| {
            for (i, q) in coords.as_chunks::<4>().0.iter().enumerate() {
                let (x0, y0, x1, y1) = (q[0] as f32 / w, q[1] as f32 / h, q[2] as f32 / w, q[3] as f32 / h);
                if x1 > x0 && y1 > y0 {
                    // Prefer eye elements (2, 3) as focused when present, else faces (1).
                    let is_eye = elem_types.and_then(|ts| ts.get(i)).is_some_and(|&ty| ty == 2 || ty == 3);
                    let is_face = elem_types.and_then(|ts| ts.get(i)).is_none_or(|&ty| ty == 1);
                    if is_eye || is_face {
                        boxes.push(AfBox { x: x0, y: y0, w: x1 - x0, h: y1 - y0, focused: focused && (is_eye || elem_types.is_none()) });
                    }
                }
            }
        };
        if !elems.is_empty() {
            parse_quads(&elems, (!types.is_empty()).then_some(types.as_slice()));
            if boxes.iter().all(|b| !b.focused) && focused {
                if let Some(first) = boxes.first_mut() {
                    first.focused = true;
                }
            }
        } else {
            let faces = vals(0x4103);
            parse_quads(&faces, None);
        }
        if !boxes.is_empty() {
            return Some(AfInfo {
                boxes,
                source: "fujifilm",
                mode: Some(if manual { "Manual" } else { "Face/Eye Detect" }.to_string()),
            });
        }
    }
    None
}
