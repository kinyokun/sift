//! Face and eye localisation with YuNet (Wu et al., "YuNet: A Tiny
//! Millisecond-level Face Detector", 2023), run through the pure-Rust `tract`
//! inference engine so it works offline on every platform. On macOS and iOS,
//! Apple's Vision framework (`VNDetectFaceLandmarksRequest`) is preferred first
//! for hardware-accelerated Neural Engine / GPU inference, with YuNet kept as a
//! seamless fallback. The ONNX model is the MIT-licensed
//! `face_detection_yunet_2023mar` from the OpenCV model zoo.

use crate::af::AfBox;
use crate::{Error, Result};
use image::RgbImage;
use rayon::prelude::*;
use serde::Serialize;
use std::sync::OnceLock;
use tract_onnx::prelude::*;

static MODEL: &[u8] = include_bytes!("../assets/yunet.onnx");
const INPUT: usize = 640;
const STRIDES: [usize; 3] = [8, 16, 32];
const SCORE_MIN: f32 = 0.6;
const NMS_IOU: f32 = 0.3;

#[cfg(target_vendor = "apple")]
mod vision {
    use super::Face;
    use image::RgbImage;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct SiftVisionFace {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        score: f32,
        left_eye_x: f32,
        left_eye_y: f32,
        right_eye_x: f32,
        right_eye_y: f32,
    }

    unsafe extern "C" {
        fn sift_vision_detect_faces(
            rgb: *const u8,
            width: u32,
            height: u32,
            out: *mut SiftVisionFace,
            max_out: i32,
        ) -> i32;
    }

    /// Runs Apple Vision face + eye landmark detection. Returns `None` if
    /// Vision fails (or `SIFT_FORCE_YUNET=1` is set), allowing YuNet fallback.
    pub(super) fn detect(img: &RgbImage) -> Option<Vec<Face>> {
        if std::env::var_os("SIFT_FORCE_YUNET").is_some() {
            return None;
        }
        let mut buf = [SiftVisionFace::default(); 32];
        let n = unsafe {
            sift_vision_detect_faces(
                img.as_raw().as_ptr(),
                img.width(),
                img.height(),
                buf.as_mut_ptr(),
                buf.len() as i32,
            )
        };
        if n < 0 {
            return None;
        }
        let mut faces: Vec<Face> = buf[..n as usize]
            .iter()
            .map(|f| Face {
                x: f.x,
                y: f.y,
                w: f.w,
                h: f.h,
                score: f.score,
                eyes: [(f.left_eye_x, f.left_eye_y), (f.right_eye_x, f.right_eye_y)],
            })
            .collect();
        faces.sort_by(|a, b| b.score.total_cmp(&a.score));
        Some(faces)
    }
}

#[derive(Serialize, Clone, Copy, Debug)]
pub struct Face {
    /// Bounding box in normalised image coordinates.
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub score: f32,
    /// Eye centres, image-left eye first.
    pub eyes: [(f32, f32); 2],
}

impl Face {
    fn area(&self) -> f32 {
        self.w * self.h
    }

    fn iou(&self, o: &Face) -> f32 {
        let ix = (self.x + self.w).min(o.x + o.w) - self.x.max(o.x);
        let iy = (self.y + self.h).min(o.y + o.h) - self.y.max(o.y);
        if ix <= 0.0 || iy <= 0.0 {
            return 0.0;
        }
        let inter = ix * iy;
        inter / (self.area() + o.area() - inter)
    }

    fn contains(&self, px: f32, py: f32) -> bool {
        let (mx, my) = (self.w * 0.15, self.h * 0.15);
        px >= self.x - mx && px <= self.x + self.w + mx && py >= self.y - my && py <= self.y + self.h + my
    }

    /// Midpoint between the eyes.
    pub fn eye_center(&self) -> (f32, f32) {
        ((self.eyes[0].0 + self.eyes[1].0) / 2.0, (self.eyes[0].1 + self.eyes[1].1) / 2.0)
    }
}

type Plan = Arc<TypedRunnableModel>;

fn load_yunet() -> Result<Plan> {
    let err = |e: TractError| Error::Decode(format!("face model: {e}"));
    tract_onnx::onnx()
        .model_for_read(&mut std::io::Cursor::new(MODEL))
        .map_err(err)?
        .with_input_fact(0, f32::fact([1, 3, INPUT, INPUT]).into())
        .map_err(err)?
        .into_optimized()
        .map_err(err)?
        .into_runnable()
        .map_err(err)
}

pub struct Detector {
    /// Loaded lazily on Apple platforms (Vision handles most calls without
    /// initialising ONNX) and eagerly on other platforms.
    plan: OnceLock<std::result::Result<Plan, String>>,
}

impl Detector {
    pub fn new() -> Result<Detector> {
        let plan = OnceLock::new();
        #[cfg(not(target_vendor = "apple"))]
        {
            let loaded = load_yunet()?;
            let _ = plan.set(Ok(loaded));
        }
        Ok(Detector { plan })
    }

    fn yunet(&self) -> Result<&Plan> {
        self.plan
            .get_or_init(|| load_yunet().map_err(|e| e.to_string()))
            .as_ref()
            .map_err(|e| Error::Decode(e.clone()))
    }

    /// Runs YuNet on one region `(x, y, w, h)` of `img`, in pixels.
    fn detect_region(&self, plan: &Plan, img: &RgbImage, region: (u32, u32, u32, u32)) -> Result<Vec<Face>> {
        let (rx, ry, rw, rh) = region;
        let scale = INPUT as f32 / rw.max(rh) as f32;
        let (sw, sh) = (((rw as f32 * scale) as u32).clamp(1, INPUT as u32), ((rh as f32 * scale) as u32).clamp(1, INPUT as u32));
        let small = crate::preview::resize_rgb_crop(img, Some((rx, ry, rw, rh)), sw, sh, crate::preview::ResizeFilter::Box);

        // Letterboxed NCHW input in BGR order, values 0..255 as the model expects.
        let plane = INPUT * INPUT;
        let mut buf = vec![0.0f32; 3 * plane];
        let (b_plane, rest) = buf.split_at_mut(plane);
        let (g_plane, r_plane) = rest.split_at_mut(plane);
        let raw = small.as_raw();
        let (sw_u, sh_u) = (sw as usize, sh as usize);
        for y in 0..sh_u {
            let row_dst = y * INPUT;
            let row_src = y * sw_u * 3;
            for x in 0..sw_u {
                let s = row_src + x * 3;
                let d = row_dst + x;
                r_plane[d] = raw[s] as f32;
                g_plane[d] = raw[s + 1] as f32;
                b_plane[d] = raw[s + 2] as f32;
            }
        }
        let input = tract_ndarray::Array4::from_shape_vec((1, 3, INPUT, INPUT), buf)
            .map_err(|e| Error::Decode(format!("face model: {e}")))?;
        let tensor: Tensor = input.into();
        let res = plan.run(tvec!(tensor.into())).map_err(|e| Error::Decode(format!("face model: {e}")))?;
        if res.len() < 12 {
            return Err(Error::Decode("face model: unexpected outputs".into()));
        }
        let mut out = Vec::new();
        let (iw, ih) = (img.width() as f32, img.height() as f32);
        for (i, &stride) in STRIDES.iter().enumerate() {
            let view = |k: usize| -> Result<Vec<f32>> {
                let v = res[k].to_plain_array_view::<f32>().map_err(|e| Error::Decode(e.to_string()))?;
                Ok(v.iter().copied().collect())
            };
            let (cls, obj, bbox, kps) = (view(i)?, view(i + 3)?, view(i + 6)?, view(i + 9)?);
            let cols = INPUT / stride;
            for idx in 0..cls.len().min(cols * cols) {
                let score = (cls[idx].clamp(0.0, 1.0) * obj[idx].clamp(0.0, 1.0)).sqrt();
                if score < SCORE_MIN {
                    continue;
                }
                let (c, r, s) = ((idx % cols) as f32, (idx / cols) as f32, stride as f32);
                let (cx, cy) = ((c + bbox[idx * 4]) * s, (r + bbox[idx * 4 + 1]) * s);
                let (w, h) = (bbox[idx * 4 + 2].exp() * s, bbox[idx * 4 + 3].exp() * s);
                // network pixels -> full-image normalised coordinates
                let nx = |v: f32| (v / scale + rx as f32) / iw;
                let ny = |v: f32| (v / scale + ry as f32) / ih;
                let eye = |n: usize| (nx((kps[idx * 10 + 2 * n] + c) * s), ny((kps[idx * 10 + 2 * n + 1] + r) * s));
                out.push(Face {
                    x: nx(cx - w / 2.0),
                    y: ny(cy - h / 2.0),
                    w: w / scale / iw,
                    h: h / scale / ih,
                    score,
                    eyes: [eye(0), eye(1)],
                });
            }
        }
        Ok(out)
    }

    /// Detects faces in an upright image, best score first.
    pub fn detect(&self, img: &RgbImage) -> Result<Vec<Face>> {
        self.detect_with_af(img, &[])
    }

    /// Detects faces in an upright image, optionally using focused AF areas to
    /// short-circuit the multi-crop fallback when a small face sits under the
    /// camera's focus point.
    pub fn detect_with_af(&self, img: &RgbImage, af: &[AfBox]) -> Result<Vec<Face>> {
        #[cfg(target_vendor = "apple")]
        if let Some(faces) = vision::detect(img) {
            return Ok(faces);
        }

        let plan = self.yunet()?;
        let (w, h) = img.dimensions();
        let mut found = self.detect_region(plan, img, (0, 0, w, h))?;
        if found.is_empty() && w.max(h) > INPUT as u32 {
            let (tw, th) = (w * 3 / 5, h * 3 / 5);
            // If the camera reported a focused AF box, try one crop centred on
            // it first; most full-body portraits find the face in a single pass.
            if let Some(b) = af.iter().find(|b| b.focused) {
                let cx = ((b.x + b.w / 2.0) * w as f32) as i64;
                let cy = ((b.y + b.h / 2.0) * h as f32) as i64;
                let rx = (cx - tw as i64 / 2).clamp(0, (w - tw) as i64) as u32;
                let ry = (cy - th as i64 / 2).clamp(0, (h - th) as i64) as u32;
                found = self.detect_region(plan, img, (rx, ry, tw, th))?;
            }
            // Still empty: search the four overlapping quadrants in parallel.
            if found.is_empty() {
                let quads = [(0, 0), (w - tw, 0), (0, h - th), (w - tw, h - th)];
                let results: Result<Vec<Vec<Face>>> =
                    quads.par_iter().map(|&(x, y)| self.detect_region(plan, img, (x, y, tw, th))).collect();
                for mut chunk in results? {
                    found.append(&mut chunk);
                }
            }
        }
        found.sort_by(|a, b| b.score.total_cmp(&a.score));
        let mut kept: Vec<Face> = Vec::new();
        for f in found {
            if kept.iter().all(|k| k.iou(&f) < NMS_IOU) {
                kept.push(f);
            }
        }
        Ok(kept)
    }
}

/// Picks the face the photographer most likely cares about: the one under an
/// in-focus AF area if there is one, otherwise the largest.
pub fn subject<'a>(faces: &'a [Face], af: &[AfBox]) -> Option<&'a Face> {
    af.iter()
        .filter(|b| b.focused)
        .find_map(|b| faces.iter().find(|f| f.contains(b.x + b.w / 2.0, b.y + b.h / 2.0)))
        .or_else(|| faces.iter().max_by(|a, b| a.area().total_cmp(&b.area())))
}

/// Keep the initial eye zoom on the AF subject (or largest face), then visit the
/// other faces from left to right. No recognition or identity information is used.
pub fn review_order(faces: &[Face], af: &[AfBox]) -> Vec<Face> {
    let Some(first) = subject(faces, af) else { return Vec::new() };
    let mut ordered: Vec<_> = faces.iter().filter(|f| !std::ptr::eq(*f, first)).copied().collect();
    ordered.sort_by(|a, b| {
        let (ax, ay) = a.eye_center();
        let (bx, by) = b.eye_center();
        ax.total_cmp(&bx).then_with(|| ay.total_cmp(&by))
    });
    ordered.insert(0, *first);
    ordered
}

#[cfg(test)]
mod review_tests {
    use super::*;

    fn person(center: f32, width: f32) -> Face {
        Face {
            x: center - width / 2.0,
            y: 0.3,
            w: width,
            h: 0.2,
            score: 0.95,
            eyes: [(center - 0.025, 0.4), (center + 0.025, 0.4)],
        }
    }

    #[test]
    fn review_order_starts_at_focus_then_uses_horizontal_position() {
        let faces = [person(0.5, 0.2), person(0.8, 0.1), person(0.1, 0.1)];
        let af = [AfBox { x: 0.79, y: 0.39, w: 0.02, h: 0.02, focused: true }];
        let order = review_order(&faces, &af);
        assert_eq!(order.len(), 3);
        assert_eq!(order[0].x, faces[1].x);
        assert_eq!(order[1].x, faces[2].x);
        assert_eq!(order[2].x, faces[0].x);
        assert_eq!(review_order(&faces, &[])[0].x, faces[0].x);
        assert!(review_order(&[], &af).is_empty());
    }
}
