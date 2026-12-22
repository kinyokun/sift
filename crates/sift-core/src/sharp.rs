//! How sharp a part of a picture is, to compare the frames of one burst.
//!
//! The number says nothing about a picture by itself: it is the energy of the
//! gradients over the contrast of the same area, so it depends on what is in
//! it. Between frames of one scene taken at the same settings, what changes it
//! is focus and movement.

use image::RgbImage;

/// Edge of the tiles an area is judged by.
const TILE: usize = 16;
/// The share of the tiles that count, the best ones: a cheek or the ground
/// beside the eye is smooth however well the eye is in focus.
const BEST: usize = 4;
/// Contrast below this (levels, squared) is noise.
const FLOOR: f32 = 4.0;

/// Sharpness of `area` (`[x, y, width, height]`, normalised) of `img`; 0 when it is outside or empty.
pub fn measure(img: &RgbImage, area: [f32; 4]) -> f32 {
    let (iw, ih) = (img.width() as f32, img.height() as f32);
    let edge = |v: f32, max: f32| (v * max).round().clamp(0.0, max) as usize;
    let (x0, x1) = (edge(area[0], iw), edge(area[0] + area[2], iw));
    let (y0, y1) = (edge(area[1], ih), edge(area[1] + area[3], ih));
    if x1 < x0 + 5 || y1 < y0 + 5 {
        return 0.0;
    }
    let (w, h) = (x1 - x0, y1 - y0);
    let mut luma = vec![0f32; w * h];
    for (y, row) in luma.chunks_exact_mut(w).enumerate() {
        for (x, v) in row.iter_mut().enumerate() {
            let p = img.get_pixel((x0 + x) as u32, (y0 + y) as u32).0;
            *v = 0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32;
        }
    }
    // Noise is one pixel wide; what is in focus survives a little smoothing.
    let mut smooth = luma.clone();
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let at = |dx: usize, dy: usize| luma[(y + dy - 1) * w + x + dx - 1];
            smooth[y * w + x] = (at(0, 0) + at(2, 0) + at(0, 2) + at(2, 2) + 2.0 * (at(1, 0) + at(0, 1) + at(2, 1) + at(1, 2)) + 4.0 * at(1, 1)) / 16.0;
        }
    }
    let mean = smooth.iter().sum::<f32>() / smooth.len() as f32;
    let contrast = smooth.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / smooth.len() as f32;
    let (cols, rows) = ((w - 4).div_ceil(TILE), (h - 4).div_ceil(TILE));
    let mut tiles = vec![(0f32, 0u32); cols * rows];
    for y in 2..h - 2 {
        for x in 2..w - 2 {
            let gx = smooth[y * w + x + 1] - smooth[y * w + x - 1];
            let gy = smooth[(y + 1) * w + x] - smooth[(y - 1) * w + x];
            let tile = &mut tiles[(y - 2) / TILE * cols + (x - 2) / TILE];
            tile.0 += gx * gx + gy * gy;
            tile.1 += 1;
        }
    }
    // A sliver at the border is no sample of anything.
    let whole = (TILE * TILE / 2) as u32;
    let mut energy: Vec<f32> = tiles.iter().filter(|(_, n)| *n >= whole).map(|(e, n)| e / *n as f32).collect();
    if energy.is_empty() {
        let (e, n) = tiles.iter().fold((0.0, 0), |a, t| (a.0 + t.0, a.1 + t.1));
        energy.push(e / n.max(1) as f32);
    }
    energy.sort_by(|a, b| b.total_cmp(a));
    energy.truncate(energy.len().div_ceil(BEST));
    energy.iter().sum::<f32>() / energy.len() as f32 / (contrast + FLOOR)
}

/// The part of a face to judge: the band the eyes are in.
pub fn eye_area(x: f32, y: f32, face: [f32; 4]) -> [f32; 4] {
    let (w, h) = (face[2] * 0.7, face[3] * 0.3);
    [x - w / 2.0, y - h / 2.0, w, h]
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{imageops, Rgb};

    /// Something with detail of every size, darker and lighter areas, and a little noise.
    fn scene(shift: u32, noise: u32) -> RgbImage {
        let mut seed = 7u32.wrapping_add(noise);
        RgbImage::from_fn(400, 300, |x, y| {
            let (fx, fy) = ((x + shift) as f32, y as f32);
            let v = 120.0 + 40.0 * (fx * 0.05).sin() + 30.0 * (fx * 0.9 + fy * 0.4).sin() + 25.0 * (fy * 0.31).cos();
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let n = (seed >> 24) as f32 / 255.0 * 6.0 - 3.0;
            Rgb([(v + n).clamp(0.0, 255.0) as u8; 3])
        })
    }

    #[test]
    fn blur_and_movement_lower_it_step_by_step() {
        let area = [0.25, 0.25, 0.5, 0.5];
        let sharp = scene(0, 0);
        let scores: Vec<f32> = [0.6, 1.0, 1.6, 2.5].iter().map(|s| measure(&imageops::blur(&sharp, *s), area)).collect();
        let first = measure(&sharp, area);
        assert!(first > scores[0] && scores.windows(2).all(|w| w[0] > w[1]), "{first} {scores:?}");
        // The camera moved during the exposure.
        let moved = RgbImage::from_fn(390, 300, |x, y| Rgb([((0..8).map(|i| sharp.get_pixel(x + i, y).0[0] as u32).sum::<u32>() / 8) as u8; 3]));
        assert!(measure(&moved, area) < first * 0.8);
    }

    #[test]
    fn a_shift_noise_and_exposure_change_it_little() {
        let area = [0.25, 0.25, 0.5, 0.5];
        let sharp = scene(0, 0);
        let first = measure(&sharp, area);
        let near = |other: f32| (other / first - 1.0).abs() < 0.08;
        assert!(near(measure(&scene(5, 3), area)));
        let darker = RgbImage::from_fn(400, 300, |x, y| Rgb(sharp.get_pixel(x, y).0.map(|v| (v as f32 * 0.7) as u8)));
        assert!(near(measure(&darker, area)));
    }

    #[test]
    fn only_the_area_counts_and_an_empty_one_is_nothing() {
        let sharp = scene(0, 0);
        let mut half = imageops::blur(&sharp, 4.0);
        imageops::replace(&mut half, &imageops::crop_imm(&sharp, 200, 0, 200, 300).to_image(), 200, 0);
        assert!(measure(&half, [0.55, 0.2, 0.4, 0.6]) > 2.0 * measure(&half, [0.05, 0.2, 0.4, 0.6]));
        assert_eq!(measure(&sharp, [1.2, 0.2, 0.4, 0.6]), 0.0);
        assert_eq!(measure(&sharp, [0.2, 0.2, 0.0, 0.0]), 0.0);
        assert!(measure(&RgbImage::from_pixel(60, 60, Rgb([90; 3])), [0.0, 0.0, 1.0, 1.0]) < 0.01);
    }
}
