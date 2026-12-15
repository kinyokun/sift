//! Lookup-table import. All input coordinates are resolved when the file
//! is loaded. Output samples stay in floating point until interpolation.

use super::{byte, Lut3, Table};
use crate::{Error, Result};
use std::str::SplitWhitespace;

const MAX_EDGE: usize = 256;

fn lines(text: &str) -> impl Iterator<Item = &str> {
    text.trim_start_matches('\u{feff}').lines().map(|s| s.split_once('#').map_or(s, |(data, _)| data).trim()).filter(|s| !s.is_empty())
}

fn numbers<const N: usize>(mut words: SplitWhitespace<'_>) -> Option<[f64; N]> {
    let mut values = [0.0; N];
    for v in &mut values {
        *v = words.next()?.parse::<f64>().ok().filter(|x| x.is_finite())?;
    }
    words.next().is_none().then_some(values)
}

fn range(words: SplitWhitespace<'_>) -> Option<[f64; 2]> {
    let [lo, hi] = numbers(words)?;
    (lo < hi && (hi - lo).is_finite()).then_some([lo, hi])
}

fn size(words: SplitWhitespace<'_>) -> Option<usize> {
    let [n] = numbers(words)?;
    (n >= 2.0 && n.fract() == 0.0 && n <= MAX_EDGE.pow(3) as f64).then_some(n as usize)
}

/// Parse Adobe and Resolve cubes. A 1D table can stand alone or be the
/// input shaper of a 3D table. Its samples precede the cube's samples.
pub fn parse_cube(text: &str) -> Result<Lut3> {
    parse_grid(text, false)
}

/// Parse a Panasonic VLT. Native VARICAM files use 12-bit entries and
/// a 17-point grid. Also accept normalized tables and explicit ranges.
pub fn parse_vlt(text: &str) -> Result<Lut3> {
    parse_grid(text, true)
}

fn parse_grid(text: &str, vlt: bool) -> Result<Lut3> {
    let bad = || Error::Decode(format!("not a valid .{} lookup table", if vlt { "vlt" } else { "cube" }));
    let (mut n1, mut n3) = (0usize, 0usize);
    let (mut lo, mut hi) = ([0.0; 3], [1.0; 3]);
    let (mut input1, mut input3, mut output) = (None, None, None);
    let mut integer_codes = true;
    let mut rows = Vec::new();
    for line in lines(text) {
        let mut words = line.split_whitespace();
        let first = words.next().unwrap();
        match first {
            "LUT_1D_SIZE" if !vlt => n1 = size(words).ok_or_else(bad)?,
            "LUT_3D_SIZE" => n3 = size(words).filter(|n| *n <= MAX_EDGE).ok_or_else(bad)?,
            "DOMAIN_MIN" => lo = numbers(words).ok_or_else(bad)?,
            "DOMAIN_MAX" => hi = numbers(words).ok_or_else(bad)?,
            "LUT_1D_INPUT_RANGE" if !vlt => input1 = Some(range(words).ok_or_else(bad)?),
            "LUT_3D_INPUT_RANGE" => input3 = Some(range(words).ok_or_else(bad)?),
            "LUT_3D_OUTPUT_RANGE" if vlt => output = Some(range(words).ok_or_else(bad)?),
            _ if first.parse::<f32>().is_ok() => {
                let row = numbers::<3>(line.split_whitespace()).ok_or_else(bad)?.map(|v| v as f32);
                if !row.iter().all(|v| v.is_finite()) || rows.len() >= n1 + MAX_EDGE.pow(3) {
                    return Err(bad());
                }
                if vlt && integer_codes && line.contains(['.', 'e', 'E']) {
                    integer_codes = false;
                }
                rows.push(row);
            }
            _ => {} // TITLE and vendor metadata
        }
    }
    if (0..3).any(|c| lo[c] >= hi[c] || !(hi[c] - lo[c]).is_finite()) {
        return Err(bad());
    }
    if vlt && n3 == 0 {
        n3 = (rows.len() as f64).cbrt().round() as usize;
    }
    if n3 > MAX_EDGE || (n3 < 2 && n1 == 0) || rows.len() != n1 + n3.pow(3) {
        return Err(bad());
    }

    let norm = |x: f64, [min, max]: [f64; 2]| ((x - min) / (max - min)).clamp(0.0, 1.0);
    let domain = |c: usize| [lo[c], hi[c]];
    if n1 > 0 {
        let knots = if n3 == 0 { std::mem::take(&mut rows) } else { rows.drain(..n1).collect() };
        let curve = |c: usize, x: f64| {
            let pos = norm(x, input1.unwrap_or_else(|| domain(c))) * (n1 - 1) as f64;
            let i = (pos as usize).min(n1 - 2);
            let (a, b) = (knots[i][c] as f64, knots[i + 1][c] as f64);
            a + (b - a) * (pos - i as f64)
        };
        if n3 == 0 {
            let curves = [0, 1, 2].map(|c| std::array::from_fn(|v| byte(curve(c, v as f64 / 255.0) as f32)));
            return Ok(Lut3(Table::Curves(Box::new(curves))));
        }
        return Ok(Lut3::cube(n3, rows, |c, x| norm(curve(c, x), input3.unwrap_or([0.0, 1.0]))));
    }
    let mut panasonic = false;
    if vlt {
        let peak = rows.iter().flatten().copied().fold(0f32, f32::max);
        if peak > 65535.0 && output.is_none() {
            return Err(bad());
        }
        // A dark 12-bit look may never reach code 1024. Only use 10-bit
        // scaling when the file gives that output range explicitly.
        let normalized = peak <= 1.0001 && !(n3 == 17 && integer_codes);
        let scale = if normalized { 1.0 } else if peak <= 4095.0 { 4095.0 } else { 65535.0 };
        let [min, max] = output.unwrap_or([0.0, scale]);
        panasonic = n3 == 17 && [min, max] == [0.0, 4095.0];
        // Some headers express input range in integer codes, others in
        // normalized coordinates. Preserve the distinction from output.
        input3 = input3.map(|[a, b]| {
            let full = match [a, b] {
                [0.0, 255.0 | 1023.0 | 4095.0 | 65535.0] => b,
                [64.0, 940.0] => 1023.0,
                [256.0, 3760.0] => 4095.0,
                _ => 1.0,
            };
            [a / full, b / full]
        });
        for row in &mut rows {
            *row = row.map(|v| ((v as f64 - min) / (max - min)) as f32);
            if row.iter().any(|v| !v.is_finite()) {
                return Err(bad());
            }
        }
    }
    Ok(Lut3::cube(n3, rows, |c, x| {
        let x = norm(x, input3.unwrap_or_else(|| domain(c)));
        if !panasonic {
            return x;
        }
        // VARICAM 3DLUT specification: knots at 0, 256, ..., 3840, 4095.
        let code = x * 4095.0;
        if code <= 3840.0 { code / 4096.0 } else { (15.0 + (code - 3840.0) / 255.0) / 16.0 }
    }))
}

/// Parse an Autodesk/Lustre .3dl with an optional line of input mesh
/// points, then one integer triple per entry with blue varying fastest.
pub fn parse_3dl(text: &str) -> Result<Lut3> {
    let bad = || Error::Decode("not a valid .3dl lookup table".into());
    let mut declared_depth = None;
    let mut mesh = Vec::new();
    let mut rows = Vec::new();
    for line in lines(text) {
        let mut words = line.split_whitespace();
        let first = words.next().unwrap();
        if first.eq_ignore_ascii_case("mesh") {
            declared_depth = words.nth(1).and_then(|w| w.parse::<u32>().ok());
        } else if first.parse::<f32>().is_ok() {
            if let Some(row) = numbers::<3>(line.split_whitespace()) {
                if rows.len() >= MAX_EDGE.pow(3) || !row.iter().all(|&v| (v as f32).is_finite()) {
                    return Err(bad());
                }
                rows.push(row.map(|v| v as f32));
            } else if rows.is_empty() && mesh.is_empty() {
                for v in line.split_whitespace() {
                    if mesh.len() >= MAX_EDGE {
                        return Err(bad());
                    }
                    mesh.push(v.parse::<f64>().map_err(|_| bad())?);
                }
            } else {
                return Err(bad());
            }
        }
    }
    // A three-point mesh looks like the first output triple.
    if mesh.is_empty() && rows.len() == 1 + 3usize.pow(3) {
        mesh.extend(rows.remove(0).map(f64::from));
    }
    let n = (rows.len() as f64).cbrt().round() as usize;
    if n < 2 || n.pow(3) != rows.len() {
        return Err(bad());
    }
    if !mesh.is_empty() && (mesh.len() != n || mesh[0] < 0.0 || mesh.iter().any(|v| !v.is_finite()) || mesh.windows(2).any(|w| w[0] >= w[1])) {
        return Err(bad());
    }
    let peak = rows.iter().flatten().copied().fold(0f32, f32::max);
    let max = match declared_depth {
        Some(bits @ 8..=16) => ((1u32 << bits) - 1) as f32,
        _ => [255.0, 1023.0, 4095.0, 65535.0].into_iter().find(|m| peak <= *m).ok_or_else(bad)?,
    };
    for row in &mut rows {
        *row = row.map(|v| v / max);
    }
    // Transpose red and blue in place, avoiding a second cube allocation.
    for r in 0..n {
        for g in 0..n {
            for b in 0..r {
                rows.swap((r * n + g) * n + b, (b * n + g) * n + r);
            }
        }
    }
    Ok(Lut3::cube(n, rows, |_, x| {
        if mesh.is_empty() {
            return x;
        }
        let code = x * mesh[n - 1];
        let i = mesh.partition_point(|p| *p <= code).clamp(1, n - 1) - 1;
        let fraction = (code - mesh[i]) / (mesh[i + 1] - mesh[i]);
        (i as f64 + fraction) / (n - 1) as f64
    }))
}

/// Read a HaldCLUT PNG with level^3 pixels per side, red varying fastest.
/// Level 12 is a 144-point cube. Check the dimensions before decoding.
pub fn parse_hald(bytes: &[u8]) -> Result<Lut3> {
    use image::{codecs::png::PngDecoder, DynamicImage, ImageDecoder};
    let bad = || Error::Decode("not a HaldCLUT image (it must be square, level³ pixels wide)".into());
    let decoder = PngDecoder::new(std::io::Cursor::new(bytes)).map_err(|_| bad())?;
    let (w, h) = decoder.dimensions();
    let level = (w as f64).cbrt().round() as u32;
    if w != h || !(2..=12).contains(&level) || level.pow(3) != w {
        return Err(bad());
    }
    let img = DynamicImage::from_decoder(decoder).map_err(|_| bad())?.into_rgb16();
    let data = img.pixels().map(|p| p.0.map(|v| v as f32 / 65535.0)).collect();
    Ok(Lut3::cube((level * level) as usize, data, |_, x| x))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgb, RgbImage};
    use std::fmt::Write;

    // A red-blue swap makes mistakes between input and output domains visible.
    const SWAP: &str = "0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n";

    #[test]
    fn cube_maps_each_input_domain_before_lookup() {
        let lut = parse_cube(&format!("\u{feff}LUT_3D_SIZE 2\nDOMAIN_MIN 0.2 0 -1 # 3 inputs\nDOMAIN_MAX 0.8 1 1\n{SWAP}")).unwrap();
        assert_eq!(lut.map([102, 64, 51]), [153, 64, 85]);
        assert_eq!(lut.map([0, 153, 255]), [255, 153, 0]);
        assert_eq!(lut.map([255, 10, 0]), [128, 10, 255]);
        let lut = parse_cube(&format!("LUT_3D_SIZE 2\nLUT_3D_INPUT_RANGE 0.2 0.8\n{SWAP}")).unwrap();
        assert_eq!(lut.map([51, 102, 204]), [255, 85, 0]);
    }

    #[test]
    fn cube_preserves_narrow_1d_features_and_combined_shapers() {
        let mut text = String::from("LUT_1D_SIZE 256\n");
        for i in 0..256 {
            writeln!(text, "{} {} {}", u8::from(i == 42), u8::from(i == 43), u8::from(i == 44)).unwrap();
        }
        let lut = parse_cube(&text).unwrap();
        assert_eq!(lut.map([42, 43, 44]), [255; 3]);
        assert_eq!(lut.map([41, 44, 43]), [0; 3]);
        assert_eq!(lut.heap_bytes(), 3 * 256);
        let mut img = RgbImage::from_fn(257, 257, |x, y| Rgb([x as u8, y as u8, (x + y) as u8]));
        let copy = lut.apply_copy(&img);
        lut.apply(&mut img);
        assert_eq!(img, copy);
        assert_eq!(img[(42, 2)].0, [255, 0, 255]);

        let header = "LUT_1D_SIZE 2\nLUT_1D_INPUT_RANGE 0.2 0.8\nLUT_3D_SIZE 2\nLUT_3D_INPUT_RANGE 0 2\n";
        let lut = parse_cube(&format!("{header}0 0 2\n2 2 0\n{SWAP}")).unwrap();
        assert_eq!(lut.map([51, 153, 102]), [170, 170, 0]);
    }

    #[test]
    fn three_dl_respects_nonuniform_knots_and_declared_depth() {
        let mut data = String::new();
        for r in [0, 1024, 0] {
            for g in [0, 1024, 0] {
                for b in [0, 1024, 0] {
                    writeln!(data, "{b} {g} {r}").unwrap();
                }
            }
        }
        let lut = parse_3dl(&format!("3DMESH\nMesh 1 12\n0 64 255\n{data}")).unwrap();
        assert_eq!(lut.map([64, 32, 0]), [0, 32, 64]);
        assert_eq!(lut.map([255, 0, 64]), [64, 0, 0]);
        assert!(parse_3dl(&format!("0 64 64\n{data}")).is_err());
        assert!(parse_3dl(&format!("0 64 128 255\n{data}")).is_err());
    }

    #[test]
    fn vlt_scaling_uses_explicit_output_range_or_preserves_dark_12bit_values() {
        let data = "1023 0 512\n".repeat(8);
        assert_eq!(parse_vlt(&data).unwrap().map([64; 3]), [64, 0, 32]);
        let lut = parse_vlt(&format!("LUT_3D_OUTPUT_RANGE 0 1023\n{data}")).unwrap();
        assert_eq!(lut.map([64; 3]), [255, 0, 128]);
        let lut = parse_vlt(&format!("LUT_3D_INPUT_RANGE 0 4095\nLUT_3D_OUTPUT_RANGE 0 1\n{SWAP}")).unwrap();
        assert_eq!(lut.map([51, 102, 204]), [204, 102, 51]);
        let lut = parse_vlt(&format!("LUT_3D_INPUT_RANGE 0.2 0.8\nLUT_3D_OUTPUT_RANGE 0 1\n{SWAP}")).unwrap();
        assert_eq!(lut.map([51, 102, 204]), [255, 85, 0]);
    }

    #[test]
    fn varicam_17_point_knots_have_a_shorter_last_interval() {
        let very_dark = "1 0 0\n".repeat(17usize.pow(3));
        assert_eq!(parse_vlt(&very_dark).unwrap().map([255; 3]), [0; 3]);
        let mut data = String::from("LUT_3D_SIZE 17\n");
        for _ in 0..17 * 17 {
            for r in 0..17 {
                writeln!(data, "{} 0 0", if r == 15 { 4095 } else { 0 }).unwrap();
            }
        }
        let lut = parse_vlt(&data).unwrap();
        for v in [239, 240, 255] {
            let code = v as f64 * 4095.0 / 255.0;
            let amount = if code < 3840.0 { (code - 3584.0) / 256.0 } else { (4095.0 - code) / 255.0 };
            assert_eq!(lut.map([v, 0, 0])[0], (amount * 255.0).round() as u8);
        }
    }

    #[test]
    fn hald_keeps_16bit_precision_through_interpolation() {
        let img = ImageBuffer::from_fn(8, 8, |x, _| Rgb([if x % 4 == 0 { 128u16 } else { 386 }, 32767, 32768]));
        let mut png = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let lut = parse_hald(&png).unwrap();
        assert_eq!(lut.map([0; 3]), [0, 127, 128]);
        assert_eq!(lut.map([17; 3]), [1, 127, 128]);
        assert!(parse_hald(&png[..16]).is_err());
    }

    #[test]
    fn reject_degenerate_ranges_nonfinite_samples_and_oversized_grids() {
        for header in ["DOMAIN_MAX 1 0 1", "DOMAIN_MIN NaN 0 0", "LUT_3D_INPUT_RANGE 1 0"] {
            assert!(parse_cube(&format!("LUT_3D_SIZE 2\n{header}\n{SWAP}")).is_err());
        }
        assert!(parse_cube("LUT_1D_SIZE 2\n0 0 0\n1 inf 1\n").is_err());
        assert!(parse_cube("LUT_3D_SIZE 257\n").is_err());
        assert!(parse_vlt(&format!("LUT_3D_OUTPUT_RANGE 64 64\n{SWAP}")).is_err());
    }
}
