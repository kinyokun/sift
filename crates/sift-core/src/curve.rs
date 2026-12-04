//! Tone curves: up to [`MAX_POINTS`] points on a 0-255 square, joined by a
//! natural cubic spline and flat beyond the first and the last. A curve
//! moves brightness (Rec. 601 luma) and leaves the differences between the
//! channels alone, as Nikon's Picture Controls apply a custom curve, so a
//! curve looks alike on every kind of photo. Nikon's renderer develops one
//! itself (`nikon::with_curve`); everything else is given [`Curve::apply`].

use image::RgbImage;

/// The most points a curve has: what a Picture Control's curve can hold.
pub const MAX_POINTS: usize = 20;

/// Length of the tone curve a NEF keeps in its maker note (0x008C) and an
/// NP3 file in its record 2: a 64-byte head with the points, then 257
/// samples of the curve.
pub const NIKON_RECORD: usize = 64 + 257 * 2;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Curve(Vec<[u8; 2]>);

impl Curve {
    /// A curve through `points` (input, output), in any order; of points
    /// with the same input the first is kept. `None` for fewer than two or
    /// more than [`MAX_POINTS`].
    pub fn new(points: impl IntoIterator<Item = [u8; 2]>) -> Option<Curve> {
        let mut p: Vec<[u8; 2]> = points.into_iter().collect();
        p.sort_by_key(|q| q[0]);
        p.dedup_by_key(|q| q[0]);
        (2..=MAX_POINTS).contains(&p.len()).then_some(Curve(p))
    }

    /// The straight line, which changes nothing.
    pub fn identity() -> Curve {
        Curve(vec![[0, 0], [255, 255]])
    }

    /// Reads the form [`Curve::encode`] writes: `x,y,x,y,…`.
    pub fn parse(s: &str) -> Option<Curve> {
        let n: Vec<u8> = s.split(',').map(|v| v.trim().parse().ok()).collect::<Option<_>>()?;
        if !n.len().is_multiple_of(2) {
            return None;
        }
        Curve::new(n.chunks(2).map(|c| [c[0], c[1]]))
    }

    pub fn encode(&self) -> String {
        self.0.iter().flat_map(|p| [p[0].to_string(), p[1].to_string()]).collect::<Vec<_>>().join(",")
    }

    pub fn points(&self) -> &[[u8; 2]] {
        &self.0
    }

    pub fn is_identity(&self) -> bool {
        self.0.first() == Some(&[0, 0]) && self.0.last() == Some(&[255, 255]) && self.0.iter().all(|p| p[0] == p[1])
    }

    /// Second derivatives at the points of the natural spline (zero at both ends).
    fn moments(&self) -> Vec<f64> {
        let n = self.0.len();
        let (x, y): (Vec<f64>, Vec<f64>) = self.0.iter().map(|p| (p[0] as f64, p[1] as f64)).unzip();
        let mut m = vec![0.0; n];
        if n < 3 {
            return m;
        }
        // Tridiagonal system for the inner points, solved by elimination.
        let h: Vec<f64> = (0..n - 1).map(|i| x[i + 1] - x[i]).collect();
        let (mut diag, mut rhs) = (vec![0.0; n], vec![0.0; n]);
        for i in 1..n - 1 {
            diag[i] = 2.0 * (h[i - 1] + h[i]);
            rhs[i] = 6.0 * ((y[i + 1] - y[i]) / h[i] - (y[i] - y[i - 1]) / h[i - 1]);
        }
        for i in 2..n - 1 {
            let k = h[i - 1] / diag[i - 1];
            diag[i] -= k * h[i - 1];
            rhs[i] -= k * rhs[i - 1];
        }
        for i in (1..n - 1).rev() {
            m[i] = (rhs[i] - h[i] * m[i + 1]) / diag[i];
        }
        m
    }

    /// The curve at `x` (0-255), clamped to 0-255.
    pub fn eval(&self, x: f64) -> f64 {
        self.sampler()(x)
    }

    fn sampler(&self) -> impl Fn(f64) -> f64 + '_ {
        let m = self.moments();
        move |x: f64| {
            let p = &self.0;
            let (first, last) = (p[0], p[p.len() - 1]);
            if x <= first[0] as f64 {
                return first[1] as f64;
            }
            if x >= last[0] as f64 {
                return last[1] as f64;
            }
            let i = p.partition_point(|q| (q[0] as f64) <= x).clamp(1, p.len() - 1) - 1;
            let (x0, x1, y0, y1) = (p[i][0] as f64, p[i + 1][0] as f64, p[i][1] as f64, p[i + 1][1] as f64);
            let h = x1 - x0;
            let (a, b) = (x1 - x, x - x0);
            let v = m[i] * a * a * a / (6.0 * h) + m[i + 1] * b * b * b / (6.0 * h) + (y0 - m[i] * h * h / 6.0) * a / h + (y1 - m[i + 1] * h * h / 6.0) * b / h;
            v.clamp(0.0, 255.0)
        }
    }

    /// The curve at every level.
    pub fn table(&self) -> [f32; 256] {
        let f = self.sampler();
        std::array::from_fn(|i| f(i as f64) as f32)
    }

    /// How far the curve moves the luma `y` (0-255, between levels too).
    pub fn shifts(&self) -> impl Fn(f32) -> f32 {
        let t = self.table();
        move |y: f32| {
            let y = y.clamp(0.0, 255.0);
            let i = (y as usize).min(254);
            let f = y - i as f32;
            t[i] + (t[i + 1] - t[i]) * f - y
        }
    }

    /// Puts the curve on an 8-bit sRGB picture: each pixel's luma goes
    /// through the curve and the change is added to every channel.
    ///
    /// Each pixel is first taken from a fixed point within the width of its
    /// level (at most half a level away, as in [`crate::edit::apply_ev`]), so
    /// a steep stretch of the curve does not leave levels empty.
    pub fn apply(&self, img: &mut RgbImage) {
        use rayon::prelude::*;
        const CHUNK: usize = 3 << 15;
        if self.is_identity() {
            return;
        }
        let shift = self.shifts();
        img.as_mut().par_chunks_mut(CHUNK).enumerate().for_each(|(c, chunk)| {
            for (j, px) in chunk.as_chunks_mut::<3>().0.iter_mut().enumerate() {
                let at = (c * CHUNK) / 3 + j;
                // One offset for the whole pixel: a grey stays grey and spreads over every level the curve reaches.
                let d = dither(at);
                let s = d + shift(0.299 * px[0] as f32 + 0.587 * px[1] as f32 + 0.114 * px[2] as f32 + d);
                *px = px.map(|v| (v as f32 + s).round().clamp(0.0, 255.0) as u8);
            }
        });
    }

    /// This curve after `first`, a tone curve of its own (0-255 to 0-255),
    /// as one curve through [`MAX_POINTS`] points of the two together.
    pub fn after(&self, first: impl Fn(f64) -> f64) -> Curve {
        let f = self.sampler();
        let n = MAX_POINTS - 1;
        Curve((0..=n).map(|i| {
            let x = (i * 255 / n) as u8;
            [x, f(first(x as f64)).round() as u8]
        }).collect())
    }

    /// The curve as Nikon records it ([`NIKON_RECORD`] bytes): "I0", the
    /// input and output ranges (0-255), a gamma of 1.00, the points, then
    /// 257 samples of the curve in 0-32767, big-endian, at `k * 255 / 256`.
    pub fn nikon_record(&self) -> Vec<u8> {
        let mut rec = vec![0u8; NIKON_RECORD];
        rec[..9].copy_from_slice(&[b'I', b'0', 0, 255, 0, 255, 1, 0, self.0.len() as u8]);
        for (i, p) in self.0.iter().enumerate() {
            rec[9 + i * 2..11 + i * 2].copy_from_slice(p);
        }
        let f = self.sampler();
        for k in 0..257 {
            let v = (f(k as f64 * 255.0 / 256.0) / 255.0 * 32767.0).round() as u16;
            rec[64 + k * 2..66 + k * 2].copy_from_slice(&v.to_be_bytes());
        }
        rec
    }
}

/// A fixed offset within half a level for sample `i`: golden-ratio steps
/// spread the offsets evenly along a run of samples.
pub(crate) fn dither(i: usize) -> f32 {
    ((i as u32).wrapping_mul(0x9E37_79B1) >> 8) as f32 / (1u32 << 24) as f32 - 0.5
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_curve_is_read_back_as_written_and_goes_through_its_points() {
        let c = Curve::parse("192,225, 0,0,64,30,255,255").unwrap();
        assert_eq!(c.encode(), "0,0,64,30,192,225,255,255");
        for p in c.points() {
            assert!((c.eval(p[0] as f64) - p[1] as f64).abs() < 1e-9);
        }
        assert!(c.eval(32.0) < 32.0 && c.eval(224.0) > 224.0, "an S-curve darkens shadows and lifts highlights");
        assert!(Curve::parse("0,0").is_none() && Curve::parse("0,0,255").is_none() && Curve::parse("0,0,300,255").is_none());
        assert!(Curve::identity().is_identity() && !c.is_identity());
        // Flat beyond the ends; two points are a straight line.
        let lifted = Curve::new([[20, 40], [235, 200]]).unwrap();
        assert_eq!((lifted.eval(0.0), lifted.eval(255.0)), (40.0, 200.0));
        assert!((lifted.eval(127.5) - 120.0).abs() < 1e-9);
    }

    #[test]
    fn the_curve_moves_luma_and_keeps_colour_differences() {
        let c = Curve::new([[0, 0], [128, 160], [255, 255]]).unwrap();
        let mut img = RgbImage::from_fn(64, 64, |x, _| image::Rgb([100 + (x % 2) as u8, 128, 60]));
        let before = img.clone();
        c.apply(&mut img);
        let mean = |im: &RgbImage, k: usize| im.pixels().map(|p| p[k] as f64).sum::<f64>() / (64.0 * 64.0);
        let lift = mean(&img, 1) - mean(&before, 1);
        assert!(lift > 20.0, "mid-tones lifted: {lift}");
        for k in [0, 2] {
            assert!(((mean(&img, k) - mean(&before, k)) - lift).abs() < 1.0, "every channel moves alike");
        }
        // A steep curve leaves no level empty in a smooth ramp.
        let steep = Curve::new([[0, 0], [64, 255]]).unwrap();
        let mut ramp = RgbImage::from_fn(256, 64, |x, _| image::Rgb([(x / 4) as u8; 3]));
        steep.apply(&mut ramp);
        let mut seen = [false; 256];
        ramp.pixels().for_each(|p| seen[p[1] as usize] = true);
        let empty: Vec<usize> = (8..248).filter(|i| !seen[*i]).collect();
        assert!(empty.is_empty(), "levels left empty: {empty:?}");
    }

    #[test]
    fn nikon_records_hold_the_points_and_the_samples() {
        let c = Curve::new([[0, 0], [64, 30], [192, 225], [255, 255]]).unwrap();
        let rec = c.nikon_record();
        assert_eq!(rec.len(), NIKON_RECORD);
        assert_eq!(&rec[..17], &[b'I', b'0', 0, 255, 0, 255, 1, 0, 4, 0, 0, 64, 30, 192, 225, 255, 255]);
        assert!(rec[17..64].iter().all(|b| *b == 0));
        let sample = |k: usize| u16::from_be_bytes([rec[64 + k * 2], rec[65 + k * 2]]);
        assert_eq!((sample(0), sample(256)), (0, 32767));
        // The curve after itself, through twenty points.
        let twice = c.after(|x| c.eval(x));
        assert_eq!(twice.points().len(), MAX_POINTS);
        assert!((twice.eval(64.0) - c.eval(c.eval(64.0))).abs() < 3.0);
    }
}
