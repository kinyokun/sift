use super::{AfBox, AfInfo};
use crate::container::{olympus_maker_ifd, MakerNote, Parsed};
use crate::io::u32_at;
use crate::tiff::{Ifd, Tiff};

/// Fallback focus-frame edge as a fraction of frame width when the camera
/// records only a point without width/height.
const DEFAULT_FRAME: f32 = 0.04;

fn mode_name(vals: &[u32]) -> Option<&'static str> {
    let first = *vals.first()?;
    if let Some(&mask) = vals.get(1) {
        if mask & (1 << 9) != 0 {
            return Some("Starry Sky AF");
        }
        if mask & (1 << 5) != 0 {
            return Some("Face Detect");
        }
    }
    Some(match first {
        0 => "Single AF",
        1 => "Sequential AF",
        2 => "Continuous AF",
        3 => "Multi AF",
        4 => "Face Detect",
        10 => "Manual",
        _ => return None,
    })
}

/// OM System AFTargetInfo (CameraSettings 0x030A). The first rectangle
/// is the focus area. The last is the selected target, which can be present
/// even when the camera didn't record a focus area.
fn focus_area(t: &Tiff, settings: &Ifd, focused: bool) -> Option<AfBox> {
    let entry = settings.get(0x030A).filter(|e| e.typ == 3 && e.count == 10)?;
    let [fw, fh, x, y, w, h, ..] = t.uints(entry)[..] else { return None };
    if w == 0 || h == 0 || x + w > fw || y + h > fh {
        return None;
    }
    Some(AfBox {
        x: x as f32 / fw as f32,
        y: y as f32 / fh as f32,
        w: w as f32 / fw as f32,
        h: h as f32 / fh as f32,
        focused,
    })
}

/// Olympus / OM System AF areas from CameraSettings IFD (`0x2020`):
/// - `0x0304 AFAreas`: up to 64 u32 entries, each packing `(x0, y0, x1, y1)`
///   as four bytes in `0..=255` (MSB to LSB).
/// - `0x0305 AFPointSelected`: 5 signed rationals; the first is undefined and
///   the remaining four are `(x0, y0, x1, y1)` as fractions `0.0..=1.0`.
pub fn parse(mn: &MakerNote, p: &Parsed) -> Option<AfInfo> {
    let (t, ifd) = olympus_maker_ifd(mn)?;
    let settings = t.ifd(t.uint(ifd.get(0x2020)?)?)?;

    let focus_mode = settings.get(0x0301).map(|e| t.uints(e)).unwrap_or_default();
    let manual = focus_mode.first() == Some(&10)
        || (focus_mode.is_empty() && focus_mode.get(1).is_some_and(|m| m & (1 << 4) != 0));
    let af_used = settings.get(0x0302).and_then(|e| t.uints(e).first().copied());
    let af_ready = settings.get(0x0303).and_then(|e| t.uint(e));
    let focused = !manual && af_used != Some(0) && af_ready != Some(0);
    let mode = mode_name(&focus_mode).map(str::to_string);

    // On the OM-1 AFAreas can stay near the centre as the focus area moves.
    if let Some(area) = focus_area(&t, &settings, focused) {
        return Some(AfInfo { boxes: vec![area], source: "olympus", mode });
    }

    let mut boxes = Vec::new();

    // 0x0304 AFAreas: packed big-endian bytes (x0, y0, x1, y1) in 0..255.
    if let Some(entry) = settings.get(0x0304) {
        for v in t.uints(entry) {
            if v == 0 {
                continue;
            }
            let x0 = ((v >> 24) & 0xFF) as f32 / 255.0;
            let y0 = ((v >> 16) & 0xFF) as f32 / 255.0;
            let x1 = ((v >> 8) & 0xFF) as f32 / 255.0;
            let y1 = (v & 0xFF) as f32 / 255.0;
            if x1 > x0 && y1 > y0 {
                boxes.push(AfBox { x: x0, y: y0, w: x1 - x0, h: y1 - y0, focused });
            }
        }
    }

    // Fallback: 0x0305 AFPointSelected (5 signed rationals; skip first undefined entry).
    if boxes.is_empty() {
        if let Some(entry) = settings.get(0x0305).filter(|e| e.typ == 10 && e.count >= 5) {
            if let Some(d) = t.data(entry) {
                let mut coords = [0.0f32; 4];
                let mut valid = true;
                for (i, dst) in coords.iter_mut().enumerate() {
                    let off = (i + 1) * 8;
                    let (Some(n), Some(den)) = (u32_at(&d, off, t.le), u32_at(&d, off + 4, t.le)) else {
                        valid = false;
                        break;
                    };
                    let den = den as i32;
                    if den == 0 {
                        valid = false;
                        break;
                    }
                    let v = (n as i32) as f32 / den as f32;
                    if !(0.0..=1.0).contains(&v) {
                        valid = false;
                        break;
                    }
                    *dst = v;
                }
                if valid {
                    let [x0, y0, x1, y1] = coords;
                    if x1 > x0 && y1 > y0 {
                        boxes.push(AfBox { x: x0, y: y0, w: x1 - x0, h: y1 - y0, focused });
                    } else if x0 > 0.0 || y0 > 0.0 {
                        let exif = crate::exif::read(p);
                        let aspect = match (exif.width, exif.height) {
                            (Some(w), Some(h)) if w > 0 && h > 0 => w as f32 / h as f32,
                            _ => 4.0 / 3.0,
                        };
                        boxes.push(AfBox::centered(x0, y0, DEFAULT_FRAME, DEFAULT_FRAME * aspect, focused));
                    }
                }
            }
        }
    }

    (!boxes.is_empty()).then_some(AfInfo { boxes, source: "olympus", mode })
}
