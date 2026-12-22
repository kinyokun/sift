//! Which frames of a burst are sharp where it matters: at the eyes of the
//! person or animal, else where the camera focused, else wherever the picture
//! is sharpest. Frames are only compared by one of the three, since a face and
//! a background give numbers that have nothing to do with each other. Closed
//! eyes are not told from open ones.

use crate::briefs::each;
use crate::commands::{eyes_of, EyeTarget};
use crate::protocol;
use crate::state::AppState;
use serde::Serialize;
use sift_core::af::AfBox;
use sift_core::{meta, sharp};
use std::sync::atomic::{AtomicU64, Ordering};

/// Frames are judged at this size: large enough for an eye in a full-length portrait.
const EDGE: u32 = 4096;
/// Each decodes a whole picture.
const THREADS: usize = 4;
/// A focus area is judged at least and at most this large (of the long edge).
const FOCUS_SIZE: (f32, f32) = (0.04, 0.15);
/// A face this far (of the picture) from the one followed so far is someone else.
const SAME_FACE: f32 = 0.2;

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum By {
    Eyes,
    Focus,
    Picture,
}

#[derive(Serialize, Debug)]
pub struct Sharpness {
    /// Per frame, in the order given, as a share of the sharpest; none when it was not compared.
    pub scores: Vec<Option<f32>>,
    pub best: usize,
    pub by: By,
}

#[derive(Default, Clone)]
struct Frame {
    eyes: Option<EyeTarget>,
    af: Vec<AfBox>,
}

/// The run that counts: a newer one, or a cancel, ends those before it.
static RUN: AtomicU64 = AtomicU64::new(0);

pub fn cancel() {
    RUN.fetch_add(1, Ordering::Relaxed);
}

/// Compares the frames `paths` of one burst. None when fewer than two could be judged, or when it was cancelled.
pub fn compare(state: &AppState, paths: &[String]) -> Result<Option<Sharpness>, String> {
    let run = RUN.fetch_add(1, Ordering::Relaxed) + 1;
    let current = || RUN.load(Ordering::Relaxed) == run;
    let files: Vec<_> = paths.iter().map(|p| state.check(p)).collect::<Result<_, _>>()?;
    let frames = each(&files, THREADS, |file| {
        if !current() {
            return Frame::default();
        }
        let af = meta::read(file).ok().and_then(|m| m.af).map(|a| a.boxes).unwrap_or_default();
        let eyes = eyes_of(state, file.to_string_lossy().into_owned(), &af).ok().flatten();
        Frame { eyes, af }
    });
    let (by, areas) = areas(&frames);
    let jobs: Vec<_> = files.iter().zip(&areas).collect();
    let raw = each(&jobs, THREADS, |(file, areas)| {
        if areas.is_empty() || !current() {
            return None;
        }
        let img = protocol::pixels(state, file, EDGE).ok()?;
        areas.iter().map(|a| sharp::measure(&img, *a)).max_by(f32::total_cmp).filter(|v| *v > 0.0)
    });
    if !current() || raw.iter().flatten().count() < 2 {
        return Ok(None);
    }
    let (best, top) = raw.iter().enumerate().filter_map(|(i, v)| Some((i, (*v)?))).max_by(|a, b| a.1.total_cmp(&b.1)).unwrap();
    Ok(Some(Sharpness { scores: raw.iter().map(|v| v.map(|v| v / top)).collect(), best, by }))
}

/// What to judge each frame by, and where; nowhere for a frame that cannot be judged that way.
fn areas(frames: &[Frame]) -> (By, Vec<Vec<[f32; 4]>>) {
    let half = |n: usize| n >= 2 && n * 2 >= frames.len();
    if half(frames.iter().filter(|f| f.eyes.is_some()).count()) {
        let mut last: Option<(f32, f32)> = None;
        let areas = frames.iter().map(|f| {
            let Some(target) = &f.eyes else { return Vec::new() };
            let away = |p: (f32, f32)| last.map_or(0.0, |l| (p.0 - l.0).hypot(p.1 - l.1));
            // Whoever was followed so far, though the camera may have picked another face in this frame.
            let same = target.faces.iter().filter(|_| target.kind == "face" && last.is_some()).min_by(|a, b| away((a.x, a.y)).total_cmp(&away((b.x, b.y)))).filter(|t| away((t.x, t.y)) < SAME_FACE);
            let (x, y, face) = same.map_or((target.x, target.y, target.face), |t| (t.x, t.y, t.face));
            last = Some((x, y));
            vec![if target.kind == "face" { sharp::eye_area(x, y, face) } else { square(x, y, face[2].min(face[3]) * 0.3) }]
        });
        return (By::Eyes, areas.collect());
    }
    let focused = |f: &Frame| f.af.iter().filter(|b| b.focused).map(|b| square(b.x + b.w / 2.0, b.y + b.h / 2.0, b.w.max(b.h))).collect::<Vec<_>>();
    if half(frames.iter().filter(|f| f.af.iter().any(|b| b.focused)).count()) {
        return (By::Focus, frames.iter().map(focused).collect());
    }
    (By::Picture, frames.iter().map(|_| vec![[0.0, 0.0, 1.0, 1.0]]).collect())
}

fn square(x: f32, y: f32, size: f32) -> [f32; 4] {
    let size = size.clamp(FOCUS_SIZE.0, FOCUS_SIZE.1);
    [x - size / 2.0, y - size / 2.0, size, size]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::FaceTarget;
    use image::{imageops, Rgb, RgbImage};

    fn face(x: f32) -> FaceTarget {
        FaceTarget { x, y: 0.4, face: [x - 0.05, 0.3, 0.1, 0.2] }
    }

    fn people(xs: &[f32]) -> Frame {
        let faces: Vec<FaceTarget> = xs.iter().map(|x| face(*x)).collect();
        let first = faces[0].clone();
        Frame { eyes: Some(EyeTarget { x: first.x, y: first.y, face: first.face, kind: "face".into(), faces }), af: Vec::new() }
    }

    fn focus() -> Frame {
        Frame { eyes: None, af: vec![AfBox { x: 0.5, y: 0.5, w: 0.01, h: 0.01, focused: true }] }
    }

    #[test]
    fn one_person_is_followed_and_frames_are_judged_one_way() {
        // The camera went to the other person in the second frame.
        let (by, a) = areas(&[people(&[0.3, 0.7]), people(&[0.7, 0.32]), focus()]);
        assert_eq!(by, By::Eyes);
        assert!((a[0][0][0] - a[1][0][0]).abs() < 0.03 && a[2].is_empty(), "{a:?}");
        let (by, a) = areas(&[focus(), focus(), people(&[0.3])]);
        assert_eq!((by, a[0].len(), a[2].len()), (By::Focus, 1, 0));
        assert!((a[0][0][2] - FOCUS_SIZE.0).abs() < 1e-6, "a point is given some room");
        assert_eq!(areas(&[Frame::default(), Frame::default(), focus()]).0, By::Picture);
    }

    #[test]
    fn the_sharp_frame_of_a_burst_is_found() {
        let root = std::env::temp_dir().join(format!("sift-sharp-{}", rand::random::<u64>()));
        std::fs::create_dir_all(&root).unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        let scene = RgbImage::from_fn(900, 600, |x, y| Rgb([if (x / 3 + y / 5) % 2 == 0 { 70 } else { 170 }, (x % 200) as u8, (y % 180) as u8]));
        let paths: Vec<String> = [3.0f32, 0.0, 1.5]
            .iter()
            .enumerate()
            .map(|(i, blur)| {
                let file = root.join(format!("{i}.jpg"));
                let img = if *blur > 0.0 { imageops::blur(&scene, *blur) } else { scene.clone() };
                std::fs::write(&file, sift_core::preview::encode_jpeg(&img, 92).unwrap()).unwrap();
                file.to_string_lossy().into_owned()
            })
            .collect();
        let got = compare(&state, &paths).unwrap().unwrap();
        assert_eq!((got.best, got.by, got.scores[1]), (1, By::Picture, Some(1.0)));
        assert!(got.scores[2] > got.scores[0], "{got:?}");
        assert!(compare(&state, &paths[..1]).unwrap().is_none());
        assert!(compare(&state, &["/etc/hosts".into()]).is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
