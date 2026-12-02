use super::{AfBox, AfInfo};
use crate::container::{nikon_maker_tiff, MakerNote, Parsed};
use crate::io::u16_at;

/// Fallback AF-area edge as a fraction of frame width.
const DEFAULT_AREA: f32 = 0.04;
/// Pitch between adjacent focus points in AF-image pixels, as measured on
/// Z 7II/Z 8/Z 9 files and used by ExifTool for every Z body.
const POINT_PITCH_X: f32 = 260.0;
const POINT_PITCH_Y: f32 = 290.0;
/// The 9x9 auto-area zones of Expeed 6 bodies span about this much of the frame.
const ZONE_COVERAGE: f32 = 0.9;

fn mode_name_cd(v: u8) -> Option<&'static str> {
    Some(match v {
        0 => "Contrast-detect",
        1 => "Contrast-detect (Normal)",
        2 => "Contrast-detect (Wide)",
        3 => "Contrast-detect (Face Priority)",
        4 => "Contrast-detect (Subject Tracking)",
        128 => "Single",
        129 => "Auto (41 points)",
        130 => "Subject Tracking",
        131 => "Face Priority",
        192 => "Pinpoint",
        193 => "Single",
        194 => "Dynamic",
        195 => "Wide (S)",
        196 => "Wide (L)",
        197 => "Auto",
        198 => "Auto (People)",
        199 => "Auto (Animal)",
        200 => "Normal-area AF",
        201 => "Wide-area AF",
        202 => "Face-priority AF",
        203 => "Subject-tracking AF",
        204 => "Dynamic Area (S)",
        205 => "Dynamic Area (M)",
        206 => "Dynamic Area (L)",
        207 => "3D-tracking",
        208 => "Wide (C1/C2)",
        _ => return None,
    })
}

fn mode_name_pd(v: u8) -> Option<&'static str> {
    Some(match v {
        0 => "Single Area",
        1 => "Dynamic Area",
        2 => "Dynamic Area (Closest)",
        3 => "Group Dynamic",
        4 => "Dynamic Area (9 points)",
        5 => "Dynamic Area (21 points)",
        6 => "Dynamic Area (51 points)",
        7 => "3D-tracking (51 points)",
        8 => "Auto-area",
        9 => "3D-tracking",
        10 => "Single Area (Wide)",
        11 => "Dynamic Area (Wide)",
        12 => "3D-tracking (Wide)",
        13 => "Group Area",
        14 => "Dynamic Area (25 points)",
        15 => "Dynamic Area (72 points)",
        16 => "Group Area (HL)",
        17 => "Group Area (VL)",
        18 => "Dynamic Area (49 points)",
        _ => return None,
    })
}

/// Phase-detect DSLR focus point coordinates `(col_offset, row_offset)`
/// relative to frame centre, normalized to `-1.0..=1.0` within the AF array.
/// Layout indices follow ExifTool's `afPoints51`, `afPoints39`, `afPoints153`,
/// and `afPoints11` tables (1-based point index = bit index + 1).
fn dslr_point_51(idx: usize) -> Option<(f32, f32)> {
    // 5 rows (A=0..E=4), 11 cols (1=0..11=10); A and E span cols 1..=9.
    const NAMES: [&str; 51] = [
        "C6", "B6", "A5", "D6", "E5", "C7", "B7", "A6", "D7", "E6",
        "C5", "B5", "A4", "D5", "E4", "C8", "B8", "A7", "D8", "E7",
        "C9", "B9", "A8", "D9", "E8", "C10", "B10", "A9", "D10", "E9",
        "C11", "B11", "D11", "C4", "B4", "A3", "D4", "E3", "C3", "B3",
        "A2", "D3", "E2", "C2", "B2", "A1", "D2", "E1", "C1", "B1",
        "D1",
    ];
    let s = *NAMES.get(idx)?;
    let row = (s.as_bytes()[0] - b'A') as i32; // 0..4, center 2
    let col_num: i32 = s[1..].parse().ok()?;
    let col = if row == 0 || row == 4 { col_num } else { col_num - 1 }; // 0..10, center 5
    Some(((col - 5) as f32 / 5.0, (row - 2) as f32 / 2.0))
}

fn dslr_point_39(idx: usize) -> Option<(f32, f32)> {
    // 5 rows (A..E), 11 cols; A1..A3 and E1..E3 sit at cols 4,5,6.
    const NAMES: [&str; 39] = [
        "C6", "B6", "A2", "D6", "E2", "C7", "B7", "A3", "D7", "E3",
        "C5", "B5", "A1", "D5", "E1", "C8", "B8", "D8", "C9", "B9",
        "D9", "C10", "B10", "D10", "C11", "B11", "D11", "C4", "B4", "D4",
        "C3", "B3", "D3", "C2", "B2", "D2", "C1", "B1", "D1",
    ];
    let s = *NAMES.get(idx)?;
    let row = (s.as_bytes()[0] - b'A') as i32;
    let col_num: i32 = s[1..].parse().ok()?;
    let col = if row == 0 || row == 4 { col_num + 3 } else { col_num - 1 };
    Some(((col - 5) as f32 / 5.0, (row - 2) as f32 / 2.0))
}

fn dslr_point_11(idx: usize) -> Option<(f32, f32)> {
    // Bitmask order (V0100/V0101): 0 Center, 1 Top, 2 Bottom, 3 Mid-left, ...
    const PTS: [(f32, f32); 11] = [
        (0.0, 0.0),    // Center
        (0.0, -1.0),   // Top
        (0.0, 1.0),    // Bottom
        (-0.5, 0.0),   // Mid-left
        (-0.5, -0.7),  // Upper-left
        (-0.5, 0.7),   // Lower-left
        (-1.0, 0.0),   // Far Left
        (0.5, 0.0),    // Mid-right
        (0.5, -0.7),   // Upper-right
        (0.5, 0.7),    // Lower-right
        (1.0, 0.0),    // Far Right
    ];
    PTS.get(idx).copied()
}

fn dslr_point_153(idx: usize) -> Option<(f32, f32)> {
    // 9 rows (A..I), 17 cols (1..17), center E9.
    // Every 9 points fill one column in row order [E, D, C, B, A, F, G, H, I].
    const COL_ORDER: [i32; 17] = [9, 10, 11, 8, 7, 12, 13, 14, 15, 16, 17, 6, 5, 4, 3, 2, 1];
    const ROW_ORDER: [i32; 9] = [4, 3, 2, 1, 0, 5, 6, 7, 8];
    if idx >= 153 {
        return None;
    }
    let col = COL_ORDER[idx / 9] - 1; // 0..16, center 8
    let row = ROW_ORDER[idx % 9];     // 0..8, center 4
    Some(((col - 8) as f32 / 8.0, (row - 4) as f32 / 4.0))
}

/// Phase-detect DSLR AF points (`detection == 0`, AFInfo2 v0100 / v0101).
fn parse_dslr_phase(d: &[u8], version: &[u8], model: &str) -> Option<AfInfo> {
    let schema = *d.get(6)?;
    let (count, half_x, half_y, box_w, box_h) = match schema {
        // DX bodies cover a larger fraction of the frame than FX bodies.
        1 => {
            let dx = model.to_ascii_uppercase().contains("D300") || model.to_ascii_uppercase().contains("D7100") || model.to_ascii_uppercase().contains("D7200") || model.to_ascii_uppercase().contains("D7500");
            if dx { (51, 0.36f32, 0.25f32, 0.036, 0.048) } else { (51, 0.25, 0.17, 0.032, 0.044) }
        }
        2 => (11, 0.30, 0.22, 0.045, 0.060),
        3 => (39, 0.30, 0.21, 0.036, 0.048),
        7 => {
            let dx = model.to_ascii_uppercase().contains("D500");
            if dx { (153, 0.44, 0.32, 0.028, 0.038) } else { (153, 0.31, 0.22, 0.026, 0.036) }
        }
        _ => return None,
    };
    let mode = mode_name_pd(*d.get(5)?).map(str::to_string);
    let bitmap = d.get(8..)?;
    let point_xy = |i: usize| match schema {
        1 => dslr_point_51(i),
        2 => dslr_point_11(i),
        3 => dslr_point_39(i),
        7 => dslr_point_153(i),
        _ => None,
    };

    let mut boxes = Vec::new();
    for i in 0..count {
        let bit = if schema == 2 {
            // 11-point bitmask is a 16-bit LE integer at offset 8.
            let mask = u16_at(bitmap, 0, true).unwrap_or(0);
            (mask & (1u16 << i)) != 0
        } else {
            bitmap.get(i / 8).is_some_and(|b| (b & (1 << (i % 8))) != 0)
        };
        if bit {
            if let Some((nx, ny)) = point_xy(i) {
                boxes.push(AfBox::centered(0.5 + nx * half_x, 0.5 + ny * half_y, box_w, box_h, true));
            }
        }
    }

    // Fallback for v0100 when AFPointsUsed is empty: PrimaryAFPoint (byte 7, 1-based).
    if boxes.is_empty() && version == b"0100" {
        let primary = *d.get(7)? as usize;
        if primary > 0 {
            if let Some((nx, ny)) = point_xy(primary - 1) {
                boxes.push(AfBox::centered(0.5 + nx * half_x, 0.5 + ny * half_y, box_w, box_h, false));
            }
        }
    }
    (!boxes.is_empty()).then_some(AfInfo { boxes, source: "nikon", mode })
}

/// Field offsets of the coordinate block inside one AFInfo2 version.
struct Layout {
    /// AFImageWidth, AFImageHeight, X, Y, AreaWidth, AreaHeight as consecutive u16.
    coords: usize,
    /// Byte telling whether the camera reported focus was achieved.
    result: Option<usize>,
}

/// Auto-area focus-point grid for the AFPointsUsed bitmap of Expeed 7 bodies.
struct Grid {
    cols: usize,
    rows: usize,
    /// Full AF frame, used when the file does not record AFImageWidth/Height.
    frame: (f32, f32),
}

const GRID_45MP: Grid = Grid { cols: 27, rows: 15, frame: (8256.0, 5504.0) };
const GRID_24MP: Grid = Grid { cols: 23, rows: 13, frame: (6048.0, 4032.0) };
const GRID_DX: Grid = Grid { cols: 21, rows: 11, frame: (5568.0, 3712.0) };

fn auto_grid(version: &[u8], model: &str) -> Option<Grid> {
    let m = model.to_ascii_uppercase();
    let is = |names: &[&str]| names.iter().any(|n| m.ends_with(n));
    // The model decides: the Z5 II writes the same version tag as the DX Z50 II.
    if is(&["Z 8", "Z 9"]) {
        Some(GRID_45MP)
    } else if is(&["Z6_3", "Z 6III", "Z F", "Z5_2", "Z 5II"]) {
        Some(GRID_24MP)
    } else if is(&["Z50_2", "Z 50II"]) {
        Some(GRID_DX)
    } else {
        match version {
            b"0400" => Some(GRID_45MP),
            b"0401" => Some(GRID_24MP),
            b"0402" => Some(GRID_DX),
            _ => None,
        }
    }
}

/// Nikon AFInfo2 (MakerNote tag 0x00B7).
pub fn parse(mn: &MakerNote, model: &str, p: &Parsed) -> Option<AfInfo> {
    let (t, ifd_off) = nikon_maker_tiff(mn.parent.src, mn)?;
    let ifd = t.ifd(ifd_off)?;
    let d = t.data(ifd.get(0x00B7)?)?;
    if d.len() < 8 {
        return None;
    }
    let version = &d[..4];
    let detection = d[4]; // 0 phase detect (viewfinder), 1 contrast detect, 2 hybrid
    if detection == 0 && matches!(version, b"0100" | b"0101") {
        return parse_dslr_phase(&d, version, model);
    }
    let u16f = |o: usize| u16_at(&d, o, t.le).unwrap_or(0) as f32;

    let (layout, coords_available, mode) = match version {
        b"0100" if detection == 1 => (Layout { coords: 0x10, result: Some(0x1c) }, true, mode_name_cd(d[5])),
        b"0101" if detection == 1 => (Layout { coords: 0x46, result: Some(0x52) }, true, mode_name_cd(d[5])),
        b"0300" | b"0301" => (Layout { coords: 0x2a, result: None }, d[7] == 1, mode_name_cd(d[5])),
        b"0400" | b"0401" | b"0402" => (Layout { coords: 0x3e, result: Some(0x4a) }, d[7] == 1, mode_name_cd(d[5])),
        _ => return None,
    };
    let focused = layout.result.and_then(|o| d.get(o)).is_none_or(|&v| v != 0);
    let mode = mode.map(str::to_string);

    // Frame the AF coordinates refer to, and the crop actually recorded.
    let crop = ifd.get(0x0045).map(|e| t.uints(e)).filter(|c| c.len() == 4 && c[2] > 0 && c[3] > 0);
    let exif_dims = crate::exif::read(p);
    let (out_w, out_h) = match &crop {
        Some(c) => (c[2] as f32, c[3] as f32),
        None => (exif_dims.width.unwrap_or(0) as f32, exif_dims.height.unwrap_or(0) as f32),
    };
    let grid = auto_grid(version, model);
    let (mut af_w, mut af_h) = (u16f(layout.coords), u16f(layout.coords + 2));
    if af_w < 16.0 || af_h < 16.0 {
        (af_w, af_h) = grid.as_ref().map_or((out_w, out_h), |g| g.frame);
    }
    if af_w < 16.0 || af_h < 16.0 {
        return None;
    }
    // DX and other in-camera crops keep reporting positions in the full AF
    // frame; the recorded image is its centre section.
    let (crop_w, crop_h) = if out_w >= 16.0 && out_w < af_w * 0.98 { (out_w, out_h) } else { (af_w, af_h) };
    let place = |cx: f32, cy: f32, w: f32, h: f32, focused: bool| {
        AfBox::centered(
            (cx - (af_w - crop_w) / 2.0) / crop_w,
            (cy - (af_h - crop_h) / 2.0) / crop_h,
            w / crop_w,
            h / crop_h,
            focused,
        )
    };

    let (x, y) = (u16f(layout.coords + 4), u16f(layout.coords + 6));
    if coords_available && x > 0.0 && y > 0.0 {
        let (mut w, mut h) = (u16f(layout.coords + 8), u16f(layout.coords + 10));
        if w <= 0.0 || h <= 0.0 {
            w = af_w * DEFAULT_AREA;
            h = w;
        }
        return Some(AfInfo { boxes: vec![place(x, y, w, h, focused)], source: "nikon", mode });
    }

    // No coordinates: the camera recorded which auto-area points were used.
    let bitmap = d.get(0x0a..)?;
    let set = |i: usize| bitmap.get(i / 8).is_some_and(|b| b & (1 << (i % 8)) != 0);
    let mut boxes = Vec::new();
    if matches!(version, b"0300" | b"0301") && d[6] == 8 {
        // 81 zones, bit n+1 walks columns 5,6,4,7,3,8,2,9,1 and rows E,D,C,B,A,F,G,H,I.
        const COLS: [f32; 9] = [4.0, 5.0, 3.0, 6.0, 2.0, 7.0, 1.0, 8.0, 0.0];
        const ROWS: [f32; 9] = [4.0, 3.0, 2.0, 1.0, 0.0, 5.0, 6.0, 7.0, 8.0];
        let (zw, zh) = (af_w * ZONE_COVERAGE / 9.0, af_h * ZONE_COVERAGE / 9.0);
        for i in (0..81).filter(|&i| set(i)) {
            let cx = af_w / 2.0 + (COLS[i / 9] - 4.0) * zw;
            let cy = af_h / 2.0 + (ROWS[i % 9] - 4.0) * zh;
            boxes.push(place(cx, cy, zw * 0.92, zh * 0.92, focused));
        }
    } else if let Some(Grid { cols, rows, .. }) = grid {
        let side = POINT_PITCH_X * 0.8;
        for i in (0..cols * rows).filter(|&i| set(i)) {
            let (col, row) = ((i % cols) as f32, (i / cols) as f32);
            let cx = af_w / 2.0 + (col - (cols as f32 - 1.0) / 2.0) * POINT_PITCH_X;
            let cy = af_h / 2.0 + (row - (rows as f32 - 1.0) / 2.0) * POINT_PITCH_Y;
            boxes.push(place(cx, cy, side, side, focused));
        }
    }
    (!boxes.is_empty()).then_some(AfInfo { boxes, source: "nikon", mode })
}
