use super::{AfBox, AfInfo};
use crate::container::{olympus_maker_ifd, MakerNote, Parsed};
use crate::io::{u16_at, u32_at};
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

/// OM System AFTargetInfo (0x030A): frame width/height followed by the
/// recorded focus area's x, y, width and height, all in MakerNote byte order.
/// The selected/detected area in the remaining words is a separate field.
fn om_focus_area(t: &Tiff<'_>, settings: &Ifd, focused: bool) -> Option<AfBox> {
    let entry = settings.get(0x030a)?;
    if !matches!(entry.typ, 3 | 7) || t.byte_len(entry) != 20 {
        return None;
    }
    let data = t.data(entry)?;
    let word = |i| u16_at(&data, i, t.le).map(u32::from);
    let (fw, fh) = (word(0)?, word(2)?);
    let (x, y, w, h) = (word(4)?, word(6)?, word(8)?, word(10)?);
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

    // OM bodies can write a generic near-center AFAreas rectangle even
    // when AFTargetInfo records focus elsewhere. Prefer the latter when valid.
    if let Some(area) = om_focus_area(&t, &settings, focused) {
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

#[cfg(test)]
mod tests {
    use super::super::{
        read,
        tests::{file, ifd, long, shorts},
    };
    use crate::{container, io::Src};

    fn focus_box(target: Option<&[u16]>) -> super::AfBox {
        let bytes = file("OM Digital Solutions", &[], |_| {
            let mut settings = vec![shorts(0x0301, &[2]), long(0x0304, 0x79767f7f)];
            if let Some(target) = target {
                let (_, _, _, data) = shorts(0x030a, target);
                settings.push((0x030a, 7, data.len() as u32, data));
            }
            let mut note = b"OM SYSTEM\0\0\0II\0\0".to_vec();
            note.extend(ifd(&[long(0x2020, 34)], 16));
            note.extend(ifd(&settings, 34));
            note
        });
        let src = Src::mem(bytes);
        let parsed = container::parse(&src);
        let af = read(&parsed, "OM Digital Solutions", "OM-1", 1).unwrap();
        assert_eq!(af.boxes.len(), 1);
        af.boxes[0]
    }

    #[test]
    fn prefers_om_focus_area_over_near_center_legacy_box() {
        let b = focus_box(Some(&[640, 480, 369, 227, 10, 10, 20, 30, 40, 50]));
        assert!((b.x + b.w / 2.0 - 374.0 / 640.0).abs() < 1e-6);
        assert!((b.y + b.h / 2.0 - 232.0 / 480.0).abs() < 1e-6);
        assert!((b.w - 10.0 / 640.0).abs() < 1e-6);
        assert!((b.h - 10.0 / 480.0).abs() < 1e-6);
        assert!(b.focused);
    }

    #[test]
    fn falls_back_to_legacy_box_when_om_focus_area_is_missing_or_invalid() {
        let legacy = focus_box(None);
        assert!((legacy.x - 121.0 / 255.0).abs() < 1e-6);
        for invalid in [
            &[640, 480, 369, 227][..],
            &[0, 480, 0, 227, 10, 10, 0, 0, 0, 0],
            &[640, 480, 639, 227, 10, 10, 0, 0, 0, 0],
            &[640, 480, 369, 227, 0, 10, 0, 0, 0, 0],
        ] {
            assert_eq!(focus_box(Some(invalid)), legacy);
        }
    }
}
