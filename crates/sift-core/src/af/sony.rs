use super::{AfBox, AfInfo};
use crate::container::{sony_maker_ifd, u16s, Parsed};

/// Fallback focus-frame edge as a fraction of image width when the camera
/// records only a location.
const DEFAULT_FRAME: f32 = 0.04;

fn area_mode_name(v: u32, model: &str) -> Option<&'static str> {
    let m = model.to_ascii_uppercase();
    if m.starts_with("SLT-") || m.starts_with("HV") {
        return Some(match v {
            0 => "Wide",
            4 => "Local",
            8 => "Zone",
            9 => "Spot",
            _ => return None,
        });
    }
    if m.starts_with("ILCA-") {
        return Some(match v {
            0 => "Wide",
            4 => "Flexible Spot",
            8 => "Zone",
            9 => "Center",
            12 => "Expanded Flexible Spot",
            _ => return None,
        });
    }
    Some(match v {
        0 => "Wide",
        1 => "Center",
        3 => "Flexible Spot",
        4 => "Flexible Spot (LA-EA4)",
        9 => "Center (LA-EA4)",
        11 => "Zone",
        12 => "Expanded Flexible Spot",
        13 => "Custom AF Area",
        _ => return None,
    })
}

pub fn parse(p: &Parsed, model: &str) -> Option<AfInfo> {
    let (t, ifd) = sony_maker_ifd(p)?;
    let vals = |tag: u16| ifd.get(tag).map(|e| t.uints(e));
    let one = |tag: u16| vals(tag).and_then(|v| v.first().copied());

    let focus_mode = one(0x201B);
    let manual = focus_mode == Some(0);
    let tracking = one(0x2021);
    let area = one(0x201C).and_then(|v| area_mode_name(v, model));
    let mode = if manual {
        Some("Manual".to_string())
    } else {
        match (tracking, area) {
            (Some(1), _) => Some("Face Tracking".to_string()),
            (Some(2), Some(a)) => Some(format!("Tracking ({a})")),
            (Some(2), None) => Some("Tracking".to_string()),
            (_, Some(a)) => Some(a.to_string()),
            _ => None,
        }
    };
    let focused = !manual;

    // FocusLocation: image width, image height, x, y (origin top-left).
    if let Some(loc) = vals(0x2027).or_else(|| vals(0x204A)) {
        if loc.len() >= 4 {
            let (w, h, x, y) = (loc[0] as f32, loc[1] as f32, loc[2] as f32, loc[3] as f32);
            if w >= 16.0 && h >= 16.0 && x > 0.0 && y > 0.0 && x < w && y < h {
                // FocusFrameSize: width, height, validity flag.
                // Stored as undefined bytes, so decode the three little/big-endian words by hand.
                let frame = ifd
                    .get(0x2037)
                    .and_then(|e| t.data(e))
                    .map(|d| u16s(&d, t.le).into_iter().map(u32::from).collect::<Vec<_>>());
                let (fw, fh) = match frame {
                    Some(f) if f.len() >= 3 && f[2] != 0 && f[0] > 0 && f[1] > 0 => (f[0] as f32, f[1] as f32),
                    _ => (w * DEFAULT_FRAME, w * DEFAULT_FRAME),
                };
                return Some(AfInfo {
                    boxes: vec![AfBox::centered(x / w, y / h, fw / w, fh / h, focused)],
                    source: "sony",
                    mode,
                });
            }
        }
    }

    // Older NEX / ILCE fallback: FlexibleSpotPosition (0x201D) on a 640x480 grid.
    let spot = vals(0x201D)?;
    if spot.len() >= 2 && (spot[0] > 0 || spot[1] > 0) && spot[0] <= 640 && spot[1] <= 480 {
        let (cx, cy) = (spot[0] as f32 / 640.0, spot[1] as f32 / 480.0);
        return Some(AfInfo {
            boxes: vec![AfBox::centered(cx, cy, DEFAULT_FRAME, DEFAULT_FRAME * 1.5, focused)],
            source: "sony",
            mode,
        });
    }
    None
}
