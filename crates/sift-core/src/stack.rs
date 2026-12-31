//! Shots that belong together: the frames of a burst, a time-lapse, or a
//! pixel-shift series (with the file merged from them, when it sits beside
//! them). Each file gives a [`Hint`]; [`group`] turns the hints of a folder
//! into [`Stack`]s.
//!
//! Recent Nikon bodies number every series themselves (MakerNote 0x0056: a
//! series id and the frame's position in it; 0x005E is filled in for
//! pixel-shift frames), so their stacks are exact; so are iPhone bursts (one
//! BurstUUID for every frame) and Sony pixel-shift series. Other cameras are
//! grouped by capture time: frames of one camera that follow each other
//! closely, helped by the drive mode (Canon, Sony, Fujifilm, Panasonic and
//! Leica, Olympus and OM System, Pentax and Ricoh) and the frame's number in
//! its burst, where the file records them.

use crate::container::{self, MakerNote, Parsed};
use crate::io::{u16_at, u32_at, Src};
use crate::{formats, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// Frames of one camera-numbered series are at most this far apart. Nikon's
/// ids are 16 bits wide and come round again, and burst frame numbers start
/// again at 1, so they only count between neighbours.
const SERIES_GAP_MS: i64 = 60_000;
/// Largest pause between frames of a burst when the file says the drive mode
/// was continuous (slow continuous modes go down to about one frame a second).
const CONTINUOUS_GAP_MS: i64 = 1_200;
/// The same when the drive mode is unknown: quicker than a finger presses twice.
const UNKNOWN_GAP_MS: i64 = 500;
/// How far apart the numbers of neighbouring frames of one burst may be
/// (frames deleted in the camera leave gaps).
const NUMBER_STEP: u32 = 100;
/// Camera file numbers come round again after this.
const NUMBER_WRAP: u32 = 10_000;
/// Largest pause between frames of an AEB or focus-bracketing sequence
/// (slow tripod HDR exposures can take several seconds per frame).
const BRACKET_GAP_MS: i64 = 10_000;
/// Below one second, timing alone is too close to ordinary continuous drive.
const TIMELAPSE_MIN_MS: i64 = 1_000;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Burst,
    /// Consecutive files shot at a regular interval.
    Timelapse,
    /// Auto exposure, focus, white-balance or aperture bracketing sequence.
    Bracket,
    /// Frames shot with the sensor moved between them, to be merged later.
    PixelShift,
}

/// What one file says about the series it was shot in.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Hint {
    /// Make, model and the body's serial number where the file records it; only frames of one camera form a stack.
    pub camera: Option<String>,
    /// Capture time in milliseconds (an arbitrary but common origin).
    pub time_ms: Option<i64>,
    /// A recorded fraction, including .000, makes a sub-second comparison possible.
    #[serde(default)]
    pub has_subsec: bool,
    /// Series id given by the camera; `None` when it gave none.
    pub series: Option<u32>,
    /// Position inside the series, from 1.
    pub seq: Option<u32>,
    pub pixel_shift: bool,
    /// Exposure, focus, WB or aperture bracketing frame.
    #[serde(default)]
    pub bracket: bool,
    /// The file is the result of merging a pixel-shift series (`.NEFX`).
    pub merged: bool,
    /// Drive mode, where the file records it.
    pub continuous: Option<bool>,
    /// The number in the file's name ([`file_number`]).
    #[serde(default)]
    pub number: Option<u32>,
    /// Filename on either side of the counter, including the extension.
    #[serde(default)]
    pub pattern: Option<String>,
}

/// A group of shots, as indices into the list of hints, in shooting order.
/// A merged pixel-shift file comes first.
#[derive(Clone, Debug, PartialEq)]
pub struct Stack {
    pub kind: Kind,
    pub members: Vec<usize>,
}

/// The number a camera gave the file, in its name: `DSC_1991.JPG`, `DSC_1991-1.JPG` and
/// `P1011991.JPG` give 1991, 1991 and 1011991. The longest run of digits counts (the last
/// of equally long ones), and only one of 3 to 7 digits: longer ones are dates and times.
pub fn file_number(path: &Path) -> Option<u32> {
    file_digits(path)?.parse().ok()
}

fn file_digits(path: &Path) -> Option<&str> {
    let stem = path.file_stem()?.to_str()?;
    let mut best: Option<&str> = None;
    for run in stem.split(|c: char| !c.is_ascii_digit()).filter(|s| !s.is_empty()) {
        if best.is_none_or(|b| run.len() >= b.len()) {
            best = Some(run);
        }
    }
    best.filter(|b| (3..=7).contains(&b.len()))
}

/// A NUL separates the two parts unambiguously (it cannot occur in a filename).
/// Derive this from the filename again when reloading a folder's cached hints.
pub fn file_pattern(path: &Path) -> Option<String> {
    let digits = file_digits(path)?;
    let (before, after) = path.file_stem()?.to_str()?.rsplit_once(digits)?;
    let ext = formats::ext_of(path);
    Some(format!("{before}\0{after}.{ext}"))
}

/// One burst is a run of file numbers. Frames that interleave in time
/// without being one run (a copy of a burst saved under other numbers, two
/// bodies the files do not tell apart) are split into their runs, in time
/// order; `run` is. Frames without a number are left as they are.
fn lanes(run: Vec<usize>, hints: &[Hint]) -> Vec<Vec<usize>> {
    if run.iter().any(|&i| hints[i].number.is_none()) {
        return vec![run];
    }
    let mut lanes: Vec<Vec<usize>> = Vec::new();
    for i in run {
        let n = hints[i].number.unwrap_or(0);
        // A different run can fill a long pause in the time-sorted input.
        // Check the actual neighbours again, including the frame counter.
        let best = lanes.iter_mut().filter_map(|lane| {
            let prev = &hints[*lane.last()?];
            let last = prev.number?;
            let step = if n >= last {
                n - last
            } else if last < NUMBER_WRAP {
                n + NUMBER_WRAP - last
            } else {
                return None;
            };
            (step <= NUMBER_STEP && follows(prev, &hints[i])).then_some((step, lane))
        }).min_by_key(|(step, _)| *step);
        match best {
            Some((_, lane)) => lane.push(i),
            None => lanes.push(vec![i]),
        }
    }
    lanes
}

/// Days since 1970-01-01 of a proleptic Gregorian date.
fn days(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

/// Milliseconds of an EXIF date (`YYYY:MM:DD HH:MM:SS`) and whether it includes a fraction.
fn capture_time(date: &str, subsec: Option<&str>) -> Option<(i64, bool)> {
    let n: Vec<i64> = date.split(|c: char| !c.is_ascii_digit()).filter(|s| !s.is_empty()).map(|s| s.parse().ok()).collect::<Option<_>>()?;
    let [y, mo, d, h, mi, s] = n[..] else { return None };
    if !(1970..=9999).contains(&y) || !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || s > 60 {
        return None;
    }
    // "5", "50" and "500" all mean half a second.
    let fraction = subsec.map(str::trim).filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()));
    let frac = fraction.map_or(0, |s| {
        let digits: String = s.chars().chain("000".chars()).take(3).collect();
        digits.parse().unwrap_or(0)
    });
    let ms = ((days(y, mo, d) * 24 + h) * 60 + mi) * 60_000 + s * 1000 + frac;
    Some((ms, fraction.is_some()))
}

/// Nikon: drive mode, series id, frame number and the pixel-shift record.
fn nikon(p: &Parsed, hint: &mut Hint) -> Option<()> {
    let mn = p.maker.as_ref()?;
    let (t, off) = container::nikon_maker_tiff(mn.parent.src, mn)?;
    let ifd = t.ifd(off)?;
    // ShootingMode: bit 0 is continuous release.
    if let Some(mode) = ifd.get(0x0089).and_then(|e| t.uint(e)) {
        hint.continuous = Some(mode & 1 == 1);
    }
    // `0100`, the series id (in the MakerNote's byte order), two bytes, the frame number.
    if let Some(d) = ifd.get(0x0056).and_then(|e| t.data(e)).filter(|d| d.len() >= 9 && d.starts_with(b"01")) {
        let id = u16_at(&d, 4, t.le).unwrap_or(0);
        if id != 0 {
            hint.series = Some(id as u32);
            hint.seq = Some(d[8] as u32).filter(|n| *n > 0);
        }
    }
    // Zeroes except on pixel-shift frames, where the second byte counts the frames.
    if let Some(d) = ifd.get(0x005E).and_then(|e| t.data(e)).filter(|d| d.len() >= 6 && d.starts_with(b"01")) {
        if d[4] != 0 && d[5] != 0 {
            hint.pixel_shift = true;
            hint.seq = Some(d[5] as u32);
        }
    }
    Some(())
}

/// Canon CameraSettings (MakerNote 0x0001 word 5: ContinuousDrive) and
/// CanonFileInfo (MakerNote 0x0093: BracketMode word 3, BracketShotNumber
/// word 5, WBBracketMode word 9).
fn canon(p: &Parsed, hint: &mut Hint) -> Option<()> {
    let mn = p.maker.as_ref()?;
    let t = &mn.parent;
    let ifd = t.ifd_at(mn.pos)?;
    if let Some(v) = ifd.get(0x0001).and_then(|e| t.data(e)).map(|d| container::u16s(&d, t.le)) {
        hint.continuous = match v.get(5).copied() {
            Some(0 | 6 | 9) => Some(false),
            Some(1 | 3 | 4 | 5 | 8 | 10) => Some(true),
            _ => None,
        };
    }
    if let Some(fi) = ifd.get(0x0093).and_then(|e| t.data(e)).map(|d| container::u16s(&d, t.le)) {
        let bmode = fi.get(3).copied().unwrap_or(0);
        let wb_bmode = fi.get(9).copied().unwrap_or(0);
        if (1..=4).contains(&bmode) || (1..=2).contains(&wb_bmode) {
            hint.bracket = true;
            if let Some(&n) = fi.get(5).filter(|&&n| n > 0) {
                hint.seq = Some(n as u32);
            }
        }
    }
    Some(())
}

/// Sony ReleaseMode (MakerNote 0xB049), SequenceNumber (0xB04A, the frame's
/// number in its burst) and PixelShiftInfo (0x202F: a group id, then the
/// frame's number and the number of frames).
fn sony(p: &Parsed, hint: &mut Hint) -> Option<()> {
    let (t, ifd) = container::sony_maker_ifd(p)?;
    let one = |tag: u16| ifd.get(tag).and_then(|e| t.uint(e));
    let mode = one(0xB049);
    hint.continuous = match mode {
        Some(0) => Some(false),
        // Continuous, and exposure, white balance and DRO bracketing.
        Some(2 | 5 | 6 | 8) => Some(true),
        _ => None,
    };
    if matches!(mode, Some(5 | 6 | 8)) {
        hint.bracket = true;
    }
    hint.seq = one(0xB04A).filter(|n| *n > 0 && *n != 0xFFFF);
    if let Some(d) = ifd.get(0x202F).and_then(|e| t.data(e)).filter(|d| d.len() >= 6) {
        let group = u32_at(&d, 0, t.le).unwrap_or(0);
        if group != 0 && d[4] != 0 && d[5] != 0 {
            hint.pixel_shift = true;
            hint.series = Some(group);
            hint.seq = Some(d[4] as u32);
        }
    }
    Some(())
}

/// FujiFilm AutoBracketing (MakerNote 0x1100; 1/2 bracketing, 6 pixel-shift),
/// SequenceNumber (0x1101) and DriveSettings (0x1103, the drive mode in its
/// low byte).
fn fuji(mn: &MakerNote, hint: &mut Hint) -> Option<()> {
    let (t, ifd) = crate::af::fuji::maker_ifd(mn)?;
    let one = |tag: u16| ifd.get(tag).and_then(|e| t.uint(e));
    let bracket = one(0x1100);
    hint.seq = one(0x1101).filter(|n| *n > 0);
    hint.pixel_shift = bracket == Some(6);
    if matches!(bracket, Some(1 | 2)) {
        hint.bracket = true;
    }
    hint.continuous = match (one(0x1103).map(|v| v & 0xFF), bracket) {
        // Pixel-shift and bracket frames may be shot in single-frame mode.
        (_, Some(1 | 2 | 6)) => Some(true),
        (Some(0), _) => Some(false),
        (Some(1 | 2), _) => Some(true),
        _ => None,
    };
    Some(())
}

/// Panasonic BurstMode (MakerNote 0x002A), SequenceNumber (0x002B),
/// BracketSettings (0x0045), TimerRecording (0x0096) and FocusBracket (0x00BD),
/// also in Leica's cameras made by Panasonic.
fn panasonic(mn: &MakerNote, make: &str, hint: &mut Hint) -> Option<()> {
    let (t, ifd) = crate::af::panasonic::maker_ifd(mn, make)?;
    let one = |tag: u16| ifd.get(tag).and_then(|e| t.uint(e));
    let burst = one(0x002A);
    hint.continuous = match burst {
        Some(0) => Some(false),
        // On, exposure, focus, white balance and aperture bracketing, unlimited, on with flash.
        Some(1..=4 | 8 | 17 | 18) => Some(true),
        _ => None,
    };
    if matches!(burst, Some(2 | 3 | 8 | 18))
        || one(0x0045).is_some_and(|v| v > 0)
        || one(0x0096) == Some(3)
        || one(0x00BD).is_some_and(|v| v != 0)
    {
        hint.bracket = true;
    }
    hint.seq = one(0x002B).filter(|n| *n > 0);
    Some(())
}

/// Olympus and OM System DriveMode (0x0600) and StackedImage (0x0804: High-Res,
/// HDR, Focus-stacked) inside CameraSettings (MakerNote 0x2020).
fn olympus(mn: &MakerNote, hint: &mut Hint) -> Option<()> {
    let (t, ifd) = container::olympus_maker_ifd(mn)?;
    let settings = t.ifd(t.uint(ifd.get(0x2020)?)?)?;
    if let Some(e) = settings.get(0x0600) {
        let v = t.uints(e);
        if let Some(&mode) = v.first() {
            hint.continuous = match mode {
                0 => Some(false),
                // Continuous, and exposure, white balance and other bracketing.
                1..=5 => Some(true),
                _ => None,
            };
            if (2..=5).contains(&mode) {
                hint.bracket = true;
            }
        }
        hint.seq = v.get(1).copied().filter(|n| *n > 0);
    }
    if let Some(e) = settings.get(0x0804) {
        match t.uints(e).first().copied() {
            // 8 = Tripod high resolution, 11 = Hand-held high resolution.
            Some(8 | 11) => hint.pixel_shift = true,
            // 5/6 = HDR1/HDR2, 9 = Focus-stacked.
            Some(5 | 6 | 9) => {
                hint.bracket = true;
            }
            _ => {}
        }
    }
    Some(())
}

/// Apple BurstUUID (MakerNote 0x000B): the same for every frame of a burst.
fn apple(mn: &MakerNote, hint: &mut Hint) -> Option<()> {
    let (t, ifd) = container::apple_maker_ifd(mn)?;
    let id = t.ascii(ifd.get(0x000B)?)?;
    // FNV-1a: a series id has to be a number.
    hint.series = Some(id.bytes().fold(0x811C_9DC5u32, |h, b| (h ^ b as u32).wrapping_mul(0x0100_0193)));
    hint.continuous = Some(true);
    Some(())
}

pub fn hint(p: &Parsed, path: &Path) -> Hint {
    let text = |tag: u16| [&p.exif, &p.ifd0].into_iter().flatten().find_map(|(t, i)| i.get(tag).and_then(|e| t.ascii(e)));
    let (make, model) = (text(0x010F), text(0x0110));
    // DateTime and SubSecTime describe the last edit. A batch export can
    // give unrelated photos identical values for both.
    let capture = text(0x9003).and_then(|d| capture_time(&d, text(0x9291).as_deref()));
    let mut hint = Hint {
        time_ms: capture.map(|(ms, _)| ms),
        has_subsec: capture.is_some_and(|(_, precise)| precise),
        merged: formats::ext_of(path) == "nefx",
        number: file_number(path),
        pattern: file_pattern(path),
        ..Hint::default()
    };
    let mn = p.maker.as_ref();
    match make.as_deref().map(str::to_ascii_uppercase) {
        Some(m) if m.starts_with("NIKON") => {
            nikon(p, &mut hint);
        }
        Some(m) if m.starts_with("CANON") => {
            canon(p, &mut hint);
        }
        Some(m) if m.starts_with("SONY") => {
            sony(p, &mut hint);
        }
        Some(m) if m.starts_with("FUJIFILM") => {
            mn.and_then(|mn| fuji(mn, &mut hint));
        }
        Some(m) if m.starts_with("PANASONIC") || m.starts_with("LEICA") => {
            mn.and_then(|mn| panasonic(mn, &m, &mut hint));
        }
        Some(m) if m.starts_with("OLYMPUS") || m.starts_with("OM DIGITAL") || m.starts_with("OM SYSTEM") => {
            mn.and_then(|mn| olympus(mn, &mut hint));
        }
        Some(m) if m.starts_with("PENTAX") || m.starts_with("RICOH") => {
            hint.continuous = crate::pentax::continuous(p);
            hint.pixel_shift = crate::pentax::pixel_shift(p);
            hint.bracket = crate::pentax::bracket(p);
        }
        Some(m) if m.starts_with("APPLE") => {
            mn.and_then(|mn| apple(mn, &mut hint));
        }
        _ => {}
    }
    // EXIF ExposureMode (0xA402) == 2 marks Auto Bracket on any camera brand.
    if !hint.pixel_shift
        && [&p.exif, &p.ifd0]
            .into_iter()
            .flatten()
            .find_map(|(t, i)| i.get(0xA402).and_then(|e| t.uint(e)))
            == Some(2)
    {
        hint.bracket = true;
    }
    // Two bodies of one model shooting the same moments (two photographers, or one with a camera on
    // each shoulder) are two cameras, or their bursts interleave into one.
    let serial = text(0xA431)
        .map(|s| s.trim().to_string())
        .filter(|s| s.chars().any(|c| c != '0' && c != '-' && c != ' '))
        .or_else(|| crate::camera::stack_body_id(p, make.as_deref()?, model.as_deref().unwrap_or_default()));
    hint.camera = match (make, model) {
        (None, None) => None,
        (make, model) => Some(match serial {
            Some(serial) => format!("{} {} #{serial}", make.unwrap_or_default(), model.unwrap_or_default()),
            None => format!("{} {}", make.unwrap_or_default(), model.unwrap_or_default()),
        }),
    };
    hint
}

pub fn read(path: &Path) -> Result<Hint> {
    let src = Src::open(path)?;
    Ok(hint(&container::parse_metadata(&src), path))
}

/// Whether `b`, the next frame the same camera took after `a`, continues its series.
fn follows(a: &Hint, b: &Hint) -> bool {
    if a.pixel_shift != b.pixel_shift || a.bracket != b.bracket {
        return false;
    }
    let (Some(start), Some(end)) = (a.time_ms, b.time_ms) else { return false };
    let gap = end.saturating_sub(start);
    match (a.series, b.series) {
        (Some(x), Some(y)) => x == y && gap <= SERIES_GAP_MS,
        // A camera that numbers its series left this frame out of every one.
        (Some(_), None) | (None, Some(_)) => false,
        (None, None) if a.bracket => {
            if a.seq.is_some() && b.seq.is_some() {
                b.seq > a.seq && gap <= SERIES_GAP_MS
            } else {
                gap <= BRACKET_GAP_MS
            }
        }
        (None, None) if a.continuous == Some(false) || b.continuous == Some(false) => false,
        (None, None) => match (a.seq, b.seq) {
            // Keep slow sequences and culled gaps. A frame with no counter
            // must not hide a reset between two numbered bursts.
            (Some(x), Some(y)) => y > x && gap <= SERIES_GAP_MS,
            (Some(_), None) | (None, Some(_)) if !a.pixel_shift => false,
            _ if a.continuous == Some(true) && b.continuous == Some(true) => gap <= CONTINUOUS_GAP_MS,
            _ => a.has_subsec && b.has_subsec && gap <= UNKNOWN_GAP_MS,
        },
    }
}

/// Only a consecutive camera counter can support a timing inference. Do
/// not bridge a change of series, a frame reset, or a missing exposure.
fn interval_step(a: &Hint, b: &Hint) -> Option<i64> {
    if a.camera != b.camera || a.pattern != b.pattern || a.series != b.series {
        return None;
    }
    let (n, m) = (a.number?, b.number?);
    if n.checked_add(1) != Some(m) && !(n == NUMBER_WRAP - 1 && m <= 1) {
        return None;
    }
    match (a.seq, b.seq) {
        (None, None) => {}
        (Some(x), Some(y)) if x.checked_add(1) == Some(y) => {}
        _ => return None,
    }
    let gap = b.time_ms?.checked_sub(a.time_ms?)?;
    (gap >= TIMELAPSE_MIN_MS).then_some(gap)
}

/// Like digiKam's time-lapse grouping, predict the next exposure from the
/// mean interval so far. Limit drift to one second, tighter at short intervals
/// because we apply this automatically even to ordinary single shots.
fn interval_run(hints: &[Hint], indices: &[usize]) -> usize {
    if indices.len() < 3 {
        return 0;
    }
    let first = &hints[indices[0]];
    let Some(start) = first.time_ms else { return 0 };
    let mut precise = first.has_subsec;
    let mut count = 1;
    let mut mean = 0;
    for &i in &indices[1..] {
        let frame = &hints[i];
        let prev = &hints[indices[count - 1]];
        let Some(gap) = interval_step(prev, frame) else { break };
        if gap <= CONTINUOUS_GAP_MS && follows(prev, frame) {
            break;
        }
        if count > 1 && (gap - mean).abs() > (mean / 10).min(1_000) {
            break;
        }
        precise &= frame.has_subsec;
        mean = frame.time_ms.unwrap().saturating_sub(start) / count as i64;
        count += 1;
    }
    // Rounding to whole seconds can easily make three ordinary shots look
    // equally spaced. Require a longer run for these short, coarse intervals.
    let minimum = if !precise && mean < 5_000 { 5 } else { 3 };
    if count >= minimum { count } else { 0 }
}

fn add_timelapses(hints: &[Hint], mut order: Vec<usize>, stacks: &mut Vec<Stack>) {
    let mut assigned = vec![false; hints.len()];
    for stack in stacks.iter_mut() {
        // Only reclassify a whole camera sequence. Never take just the
        // regular part, or peel frames off a burst at either end.
        if stack.kind == Kind::Burst && interval_run(hints, &stack.members) == stack.members.len() {
            stack.kind = Kind::Timelapse;
        }
        for &i in &stack.members {
            assigned[i] = true;
        }
    }
    order.retain(|&i| {
        let h = &hints[i];
        !assigned[i] && h.number.is_some() && !h.bracket && !h.pixel_shift && !h.merged
    });
    // Stable sort retains capture order within each camera and naming pattern.
    order.sort_by_key(|&i| (hints[i].camera.as_deref(), hints[i].pattern.as_deref()));
    let mut rest = order.as_slice();
    while rest.len() >= 3 {
        let count = interval_run(hints, rest);
        if count > 0 {
            stacks.push(Stack { kind: Kind::Timelapse, members: rest[..count].to_vec() });
            rest = &rest[count..];
        } else {
            // An unrelated photo may immediately precede the first real frame.
            rest = &rest[1..];
        }
    }
}

/// Groups the shots of a folder. Shots that stand alone are in no stack.
pub fn group(hints: &[Hint]) -> Vec<Stack> {
    let mut order: Vec<usize> = (0..hints.len()).filter(|&i| hints[i].time_ms.is_some() && hints[i].camera.is_some()).collect();
    order.sort_by_key(|&i| (hints[i].camera.as_deref(), hints[i].time_ms, i));
    let mut stacks = Vec::new();
    let mut run: Vec<usize> = Vec::new();
    let mut close = |run: &mut Vec<usize>| {
        for mut members in lanes(std::mem::take(run), hints).into_iter().filter(|lane| lane.len() > 1) {
            let kind = if hints[members[0]].pixel_shift {
                Kind::PixelShift
            } else if hints[members[0]].bracket {
                Kind::Bracket
            } else {
                Kind::Burst
            };
            members.sort_by_key(|&i| (!hints[i].merged, hints[i].seq.unwrap_or(0), hints[i].time_ms, i));
            stacks.push(Stack { kind, members });
        }
    };
    for &i in &order {
        let joins = run.last().is_some_and(|&last| {
            let (a, b) = (&hints[last], &hints[i]);
            a.camera == b.camera && follows(a, b)
        });
        if !joins {
            close(&mut run);
        }
        run.push(i);
    }
    close(&mut run);
    add_timelapses(hints, order, &mut stacks);
    stacks.sort_by_key(|s| s.members.iter().copied().min());
    stacks
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::af::tests::{bytes, file, ifd, long, shorts, text, Entry};

    fn shot(ms: i64) -> Hint {
        Hint { camera: Some("NIKON Z f".into()), time_ms: Some(ms), has_subsec: true, ..Hint::default() }
    }

    fn numbered(ms: i64, series: u32, seq: u32) -> Hint {
        Hint { series: Some(series), seq: Some(seq), continuous: Some(true), ..shot(ms) }
    }

    #[test]
    fn exif_times_become_milliseconds() {
        let at = |d, s| capture_time(d, s).unwrap().0;
        assert_eq!(at("2026:10:27 20:49:39", Some("15")) - at("2026:10:27 20:49:39", Some("03")), 120);
        assert_eq!(at("2026:10:27 20:49:40", Some("5")) - at("2026:10:27 20:49:39", None), 1500);
        assert_eq!(at("2026:03:01 00:00:00", None) - at("2026:02:28 23:59:59", None), 1000);
        assert_eq!(at("2024:03:01 00:00:00", None) - at("2024:02:28 00:00:00", None), 2 * 86_400_000);
        assert_eq!(at("1970:01:01 00:00:01", Some("250")), 1250);
        assert!(capture_time("0000:00:00 00:00:00", None).is_none());
        assert!(capture_time("not a date", None).is_none());
    }

    #[test]
    fn a_numbered_series_is_one_stack_whatever_its_pace() {
        // Two bursts a second apart, then a frame shot on its own.
        let hints = vec![numbered(0, 416, 1), numbered(140, 416, 2), numbered(280, 416, 3), numbered(1300, 576, 1), numbered(1440, 576, 2), Hint { continuous: Some(false), ..shot(1500) }];
        let stacks = group(&hints);
        assert_eq!(stacks, vec![Stack { kind: Kind::Burst, members: vec![0, 1, 2] }, Stack { kind: Kind::Burst, members: vec![3, 4] }]);
    }

    #[test]
    fn a_series_id_that_comes_round_again_starts_a_new_stack() {
        let hints = vec![numbered(0, 416, 1), numbered(140, 416, 2), numbered(3_600_000, 416, 1), numbered(3_600_140, 416, 2)];
        assert_eq!(group(&hints).len(), 2);
    }

    #[test]
    fn pixel_shift_frames_follow_the_merged_file() {
        let frame = |ms, seq| Hint { pixel_shift: true, continuous: Some(false), ..numbered(ms, 8482, seq) };
        // Listed by name: DSC_0265.NEF, DSC_0265_merged.NEFX, DSC_0266.NEF, DSC_0267.NEF.
        let hints = vec![frame(0, 1), Hint { merged: true, ..frame(0, 1) }, frame(120, 2), frame(250, 3)];
        assert_eq!(group(&hints), vec![Stack { kind: Kind::PixelShift, members: vec![1, 0, 2, 3] }]);
    }

    #[test]
    fn a_burst_right_after_a_pixel_shift_series_is_its_own_stack() {
        let shift = |ms, seq| Hint { pixel_shift: true, ..numbered(ms, 64, seq) };
        let hints = vec![shift(0, 1), shift(100, 2), numbered(300, 64, 1), numbered(400, 64, 2)];
        let kinds: Vec<Kind> = group(&hints).iter().map(|s| s.kind).collect();
        assert_eq!(kinds, vec![Kind::PixelShift, Kind::Burst]);
    }

    #[test]
    fn without_numbers_the_drive_mode_and_the_clock_decide() {
        let drive = |ms, on| Hint { continuous: Some(on), ..shot(ms) };
        // Continuous at one frame a second holds together; single frames never do.
        assert_eq!(group(&[drive(0, true), drive(1000, true), drive(2000, true), drive(5000, true)]), vec![Stack { kind: Kind::Burst, members: vec![0, 1, 2] }]);
        assert!(group(&[drive(0, false), drive(100, false)]).is_empty());
        // Unknown drive mode: only frames that follow each other at once.
        assert_eq!(group(&[shot(0), shot(300), shot(1200)]), vec![Stack { kind: Kind::Burst, members: vec![0, 1] }]);
    }

    #[test]
    fn a_timestamp_alone_needs_original_subseconds_on_both_frames() {
        let date = "2026:12:01 10:00:00";
        let photo = |tags: &[Entry]| hint_of(file("Canon", tags, |_| Vec::new()));
        let at = |ss: &str| photo(&[text(0x9003, date), text(0x9291, ss)]);
        let whole = photo(&[text(0x9003, date)]);
        assert!(group(&[whole.clone(), whole.clone()]).is_empty());
        assert!(group(&[whole.clone(), at("20")]).is_empty());
        assert!(group(&[at("bad"), at("10")]).is_empty());
        // A recorded .000 is different from missing precision.
        assert_eq!(group(&[at("000"), at("20")]).len(), 1);
        // Whole seconds are still useful when the drive mode is known.
        let drive = Hint { continuous: Some(true), ..whole };
        assert_eq!(group(&[drive.clone(), drive]).len(), 1);
    }

    #[test]
    fn editing_times_do_not_turn_exports_into_a_burst() {
        let exported = |capture: bool| {
            let mut tags = vec![text(0x0132, "2026:12:01 10:00:00"), text(0x9290, "30")];
            if capture {
                tags.push(text(0x9003, "2026:11:01 10:00:00"));
            }
            hint_of(file("Canon", &tags, |_| Vec::new()))
        };
        for capture in [false, true] {
            assert!(group(&[exported(capture), exported(capture)]).is_empty());
        }
    }

    #[test]
    fn two_cameras_shooting_at_once_are_kept_apart() {
        let other = |ms| Hint { camera: Some("Canon EOS R5".into()), ..shot(ms) };
        let stacks = group(&[shot(0), other(50), shot(100), other(150), Hint::default()]);
        assert_eq!(stacks, vec![Stack { kind: Kind::Burst, members: vec![0, 2] }, Stack { kind: Kind::Burst, members: vec![1, 3] }]);
    }

    #[test]
    fn two_bodies_of_one_model_are_two_cameras() {
        // Two Z 8s in continuous release at the same moments, the files of one numbered after the other's.
        let body = |serial: &str, ms| hint_of(file("NIKON CORPORATION", &[text(0x0110, "NIKON Z 8"), text(0xA431, serial), text(0x9003, &format!("2026:12:01 10:00:{:02}", ms / 1000))], |_| Vec::new()));
        let (a, b) = (body("3012345", 0), body("3054321", 0));
        assert_ne!(a.camera, b.camera);
        assert_eq!(a.camera, body("3012345", 1000).camera);
        assert_eq!(body("0000000", 0).camera.as_deref(), Some("NIKON CORPORATION NIKON Z 8"));
        let frame = |camera: &Hint, ms| Hint { time_ms: Some(ms), continuous: Some(true), ..camera.clone() };
        let hints = [frame(&a, 0), frame(&a, 100), frame(&a, 200), frame(&b, 50), frame(&b, 150), frame(&b, 250)];
        let members: Vec<Vec<usize>> = group(&hints).into_iter().map(|s| s.members).collect();
        assert_eq!(members, vec![vec![0, 1, 2], vec![3, 4, 5]]);
    }

    #[test]
    fn missing_serial_numbers_do_not_inherit_a_nearby_camera() {
        let photo = |body: &str, lens: &str| hint_of(file("Canon", &[
            text(0x0110, "EOS R5"), text(0xA431, body), text(0xA435, lens),
            text(0x9003, "2026:12:01 10:00:00"), text(0x9291, "20"),
        ], |_| Vec::new()));
        let a = photo("001", "ABC");
        let b = photo("002", "ABC");
        let unknown = photo("000", "ABC");
        assert!(group(&[a.clone(), unknown, b.clone()]).is_empty());
        assert_eq!(group(&[a, b, photo("001", "DEF")]), vec![Stack { kind: Kind::Burst, members: vec![0, 2] }]);
    }

    #[test]
    fn internal_body_numbers_are_only_a_fallback() {
        let panasonic = |id: &str, body: &str| hint_of(file("Panasonic", &[text(0xA431, body)], |at| {
            let tags = [text(0x0025, id), text(0x0052, "SAME-LENS")];
            [b"Panasonic\0\0\0".as_slice(), &ifd(&tags, at + 12)].concat()
        }));
        assert_ne!(panasonic("ABC123", "000").camera, panasonic("ABC124", "000").camera);
        assert_eq!(panasonic("ABC123", "123").camera, panasonic("ABC124", "123").camera);
        assert_eq!(panasonic("000", "000").camera.as_deref(), Some("Panasonic "));
        let fuji = |id| hint_of(noted("FUJIFILM", b"FUJIFILM\x0C\0\0\0", &[text(0x0010, id)]));
        assert_ne!(fuji("A1201").camera, fuji("A1202").camera);
        let sony = |model, value| {
            let mut record = [0; 160];
            record[0x88] = value;
            hint_of(file("SONY", &[text(0x0110, model)], |at| ifd(&[bytes(0x9050, &record)], at)))
        };
        assert_ne!(sony("ILCE-7M3", 1).camera, sony("ILCE-7M3", 2).camera);
        assert_eq!(sony("ILCE-7M3", 0).camera.as_deref(), Some("SONY ILCE-7M3"));
        assert_eq!(sony("Unknown", 1).camera, sony("Unknown", 2).camera);
    }

    #[test]
    fn file_numbers_come_from_the_name() {
        let n = |name: &str| file_number(Path::new(name));
        assert_eq!(n("DSC_1991.JPG"), Some(1991));
        assert_eq!(n("DSC_1991-1.JPG"), Some(1991));
        assert_eq!(n("DSC_0265_merged.NEFX"), Some(265));
        assert_eq!(n("P1011991.JPG"), Some(1_011_991));
        assert_eq!(n("IMG_20261201_101500.jpg"), None);
        assert_eq!(n("photo.jpg"), None);
        assert_eq!(n("a12.jpg"), None);
    }

    #[test]
    fn interleaved_runs_of_file_numbers_are_two_bursts() {
        // Two runs of numbers shot at the same moments by bodies the files do not tell apart.
        let frame = |ms, number| Hint { continuous: Some(true), number: Some(number), ..shot(ms) };
        let mut hints = Vec::new();
        for k in 0..30 {
            hints.push(frame(k * 100, 1991 + k as u32));
            hints.push(frame(k * 100 + 30, 2248 + k as u32));
        }
        let members: Vec<Vec<usize>> = group(&hints).into_iter().map(|s| s.members).collect();
        assert_eq!(members, vec![(0..30).map(|k| 2 * k).collect::<Vec<_>>(), (0..30).map(|k| 2 * k + 1).collect()]);
        // Numbers that come round again, frames culled from the middle, and copies under one number.
        let hints = [frame(0, 9998), frame(100, 9999), frame(200, 1), frame(300, 40), frame(300, 40)];
        assert_eq!(group(&hints), vec![Stack { kind: Kind::Burst, members: vec![0, 1, 2, 3, 4] }]);
        // A frame without a number leaves the run as the clock made it.
        let hints = [frame(0, 1991), frame(30, 2248), Hint { continuous: Some(true), ..shot(60) }];
        assert_eq!(group(&hints).len(), 1);
    }

    #[test]
    fn another_run_of_file_numbers_cannot_bridge_a_long_pause() {
        let frame = |ms, number| Hint { number: Some(number), ..shot(ms) };
        let hints = [frame(0, 1), frame(370, 5001), frame(710, 2), frame(790, 5002)];
        assert_eq!(group(&hints), vec![Stack { kind: Kind::Burst, members: vec![1, 3] }]);
    }

    #[test]
    fn long_file_numbers_do_not_wrap_like_four_digit_counters() {
        let frame = |ms, number| Hint { number: Some(number), ..shot(ms) };
        assert!(group(&[frame(0, 1_011_991), frame(100, 100)]).is_empty());
        assert!(group(&[frame(0, 1_011_991), frame(100, 1_001_992)]).is_empty());
        assert_eq!(group(&[frame(0, 1_011_991), frame(100, 1_011_992)]).len(), 1);
    }

    fn interval_frame(ms: i64, name: &str) -> Hint {
        let path = Path::new(name);
        Hint {
            number: file_number(path),
            pattern: file_pattern(path),
            continuous: Some(false),
            ..shot(ms)
        }
    }

    #[test]
    fn timelapse_needs_three_regular_exposures_and_has_no_short_timeout() {
        let frame = |ms, n| interval_frame(ms, &format!("IMG_{n:04}.JPG"));
        let hints = [frame(600_600, 3), frame(0, 1), frame(300_000, 2), frame(900_000, 4)];
        assert!(group(&hints[1..3]).is_empty());
        assert_eq!(group(&hints), vec![Stack { kind: Kind::Timelapse, members: vec![1, 2, 0, 3] }]);
        // Consecutive files alone are not a sequence.
        assert!(group(&[frame(0, 1), frame(2_000, 2), frame(4_900, 3)]).is_empty());
        assert!(group(&[frame(0, 1), frame(30_000, 2), frame(61_001, 3)]).is_empty());
        assert!(group(&[frame(0, 1), frame(30_000, 2), frame(60_000, 4)]).is_empty());
        assert!(group(&[frame(0, 1), frame(30_000, 2), interval_frame(60_000, "DSC_0003.JPG")]).is_empty());
        assert!(group(&[frame(0, 1), frame(30_000, 2), interval_frame(60_000, "IMG_0003-1.JPG")]).is_empty());
        assert!(group(&[frame(0, 1), frame(30_000, 2), interval_frame(60_000, "IMG_0003.CR3")]).is_empty());
        assert_eq!(group(&[frame(0, 9999), frame(30_000, 1), frame(60_000, 2)])[0].kind, Kind::Timelapse);
    }

    #[test]
    fn short_intervals_with_only_second_precision_need_more_evidence() {
        let frames = [0, 1, 2, 3, 4].map(|s| Hint {
            has_subsec: false,
            ..interval_frame(s * 1000, &format!("DSC_{s:04}.jpg"))
        });
        assert!(group(&frames[..3]).is_empty());
        assert_eq!(group(&frames), vec![Stack { kind: Kind::Timelapse, members: (0..5).collect() }]);
    }

    #[test]
    fn timelapses_restart_after_an_outlier_or_change_of_cadence() {
        let times = [0, 5, 35, 65, 95, 315, 435, 555];
        let hints: Vec<_> = times.iter().enumerate().map(|(i, s)| interval_frame(s * 1_000, &format!("IMG_{i:04}.jpg"))).collect();
        assert_eq!(group(&hints), vec![
            Stack { kind: Kind::Timelapse, members: vec![1, 2, 3, 4] },
            Stack { kind: Kind::Timelapse, members: vec![5, 6, 7] },
        ]);
    }

    #[test]
    fn time_lapses_keep_interleaved_bodies_and_naming_patterns_apart() {
        let mut hints = Vec::new();
        for i in 0..3 {
            let frame = interval_frame(i * 30_000, &format!("IMG_{i:04}.jpg"));
            hints.push(frame.clone());
            hints.push(Hint { camera: Some("NIKON Z f #2".into()), ..frame });
            hints.push(interval_frame(i * 30_000, &format!("DSC_{i:04}.jpg")));
        }
        let stacks = group(&hints);
        assert_eq!(stacks.len(), 3);
        for (i, s) in stacks.iter().enumerate() {
            assert_eq!(s.kind, Kind::Timelapse);
            assert_eq!(s.members, [i, i + 3, i + 6]);
        }
    }

    #[test]
    fn a_timelapse_never_steals_frames_from_a_burst_or_special_series() {
        let frame = |ms, n| Hint { continuous: Some(true), ..interval_frame(ms, &format!("IMG_{n:04}.JPG")) };
        let hints = [frame(0, 1), frame(100, 2), frame(30_100, 3), frame(60_100, 4), frame(90_100, 5), frame(120_100, 6), frame(120_200, 7)];
        assert_eq!(group(&hints), vec![
            Stack { kind: Kind::Burst, members: vec![0, 1] },
            Stack { kind: Kind::Timelapse, members: vec![2, 3, 4] },
            Stack { kind: Kind::Burst, members: vec![5, 6] },
        ]);
        let regular = [frame(0, 1), frame(4000, 2), frame(8000, 3)];
        assert_eq!(group(&regular.clone().map(|h| Hint { bracket: true, ..h }))[0].kind, Kind::Bracket);
        assert_eq!(group(&regular.map(|h| Hint { pixel_shift: true, series: Some(9), ..h }))[0].kind, Kind::PixelShift);
        let numbered = |ms, n, id| Hint { seq: Some(n), series: Some(id), ..frame(ms, ms / 30_000) };
        assert_eq!(group(&[numbered(0, 1, 7), numbered(30_000, 2, 7), numbered(60_000, 3, 7)])[0].kind, Kind::Timelapse);
        assert_eq!(group(&[numbered(0, 1, 7), numbered(30_000, 2, 7), numbered(60_000, 1, 8)])[0].members, [0, 1]);
    }

    fn hint_of(file: Vec<u8>) -> Hint {
        let src = Src::mem(file);
        hint(&container::parse_metadata(&src), Path::new("frame"))
    }

    /// A file by `make` whose MakerNote is `header` and an IFD with offsets counted from the note.
    fn noted(make: &str, header: &[u8], entries: &[Entry]) -> Vec<u8> {
        file(make, &[], |_| [header, &ifd(entries, header.len() as u32)].concat())
    }

    #[test]
    fn sony_release_mode_frame_number_and_pixel_shift() {
        // ARW: the IFD starts the note, its offsets counted from the file.
        let sony = |entries: &[Entry]| hint_of(file("SONY", &[], |at| ifd(entries, at)));
        let h = sony(&[shorts(0xB049, &[2]), shorts(0xB04A, &[3])]);
        assert_eq!((h.continuous, h.seq, h.pixel_shift), (Some(true), Some(3), false));
        let h = sony(&[shorts(0xB049, &[0]), shorts(0xB04A, &[0])]);
        assert_eq!((h.continuous, h.seq), (Some(false), None));
        assert_eq!(sony(&[shorts(0xB049, &[65535])]).continuous, None);
        let h = sony(&[shorts(0xB049, &[0]), bytes(0x202F, &[0x34, 0x12, 0, 0, 2, 4])]);
        assert_eq!((h.series, h.seq, h.pixel_shift), (Some(0x1234), Some(2), true));
        assert!(!sony(&[bytes(0x202F, &[0; 6])]).pixel_shift);
    }

    #[test]
    fn fujifilm_drive_settings_and_pixel_shift() {
        let fuji = |entries: &[Entry]| hint_of(noted("FUJIFILM", b"FUJIFILM\x0C\0\0\0", entries));
        // Continuous high at 8 frames a second, third frame.
        let h = fuji(&[shorts(0x1100, &[0]), shorts(0x1101, &[3]), long(0x1103, 0x0800_0002)]);
        assert_eq!((h.continuous, h.seq), (Some(true), Some(3)));
        assert_eq!(fuji(&[long(0x1103, 0)]).continuous, Some(false));
        assert_eq!(fuji(&[long(0x1103, 0), shorts(0x1100, &[1])]).continuous, Some(true));
        let h = fuji(&[shorts(0x1100, &[6]), shorts(0x1101, &[5]), long(0x1103, 0)]);
        assert_eq!((h.continuous, h.seq, h.pixel_shift), (Some(true), Some(5), true));
    }

    #[test]
    fn panasonic_and_leica_burst_mode() {
        let note = |make: &str, header: &[u8], entries: &[Entry]| hint_of(file(make, &[], |at| [header, &ifd(entries, at + header.len() as u32)].concat()));
        let h = note("Panasonic", b"Panasonic\0\0\0", &[shorts(0x002A, &[1]), long(0x002B, 2)]);
        assert_eq!((h.continuous, h.seq), (Some(true), Some(2)));
        let h = note("LEICA CAMERA AG", b"LEICA CAMERA AG\0\0\0", &[shorts(0x002A, &[0]), long(0x002B, 0)]);
        assert_eq!((h.continuous, h.seq), (Some(false), None));
        assert_eq!(note("Panasonic", b"Panasonic\0\0\0", &[shorts(0x002A, &[99])]).continuous, None);
    }

    #[test]
    fn olympus_and_om_system_drive_mode() {
        let note = |make: &str, header: &[u8], drive: &[u16]| {
            let main_at = header.len() as u32;
            let settings_at = main_at + 2 + 12 + 4;
            let main = ifd(&[(0x2020, 13, 1, settings_at.to_le_bytes().to_vec())], main_at);
            hint_of(file(make, &[], |_| [header, &main, &ifd(&[shorts(0x0600, drive)], settings_at)].concat()))
        };
        let h = note("OLYMPUS CORPORATION", b"OLYMPUS\0II\x03\0", &[1, 4, 0, 0, 0]);
        assert_eq!((h.continuous, h.seq), (Some(true), Some(4)));
        let h = note("OM Digital Solutions", b"OM SYSTEM\0\0\0II\x04\0", &[0, 0, 0, 0, 2, 5]);
        assert_eq!((h.continuous, h.seq), (Some(false), None));
        // Exposure bracketing.
        assert_eq!(note("OM Digital Solutions", b"OM SYSTEM\0\0\0II\x04\0", &[2, 1]).continuous, Some(true));
    }

    #[test]
    fn iphone_bursts_share_one_id() {
        let iphone = |id: &str| hint_of(noted("Apple", b"Apple iOS\0\0\x01II", &[text(0x000B, id)]));
        let (a, b, c) = (iphone("D87A1F0C-5E1B-4D6A-9E0B-1A2B3C4D5E6F"), iphone("D87A1F0C-5E1B-4D6A-9E0B-1A2B3C4D5E6F"), iphone("0F9E8D7C-6B5A-4938-8271-605F4E3D2C1B"));
        assert!(a.series.is_some() && a.series == b.series && a.series != c.series);
        assert_eq!(a.continuous, Some(true));
        assert_eq!(hint_of(noted("Apple", b"Apple iOS\0\0\x01II", &[shorts(0x0001, &[12])])).series, None);
    }

    #[test]
    fn frame_numbers_split_bursts_shot_back_to_back() {
        let frame = |ms, seq| Hint { seq: Some(seq), continuous: Some(true), ..shot(ms) };
        // Two bursts a frame apart, then one culled down to its first and last frames.
        let hints = [frame(0, 1), frame(100, 2), frame(200, 3), frame(300, 1), frame(400, 2), frame(5000, 1), frame(9000, 6)];
        let members: Vec<Vec<usize>> = group(&hints).into_iter().map(|s| s.members).collect();
        assert_eq!(members, vec![vec![0, 1, 2], vec![3, 4], vec![5, 6]]);
        // Pixel-shift frames shot seconds apart in single-frame mode.
        let shift = |ms, seq| Hint { pixel_shift: true, ..frame(ms, seq) };
        assert_eq!(group(&[shift(0, 1), shift(4000, 2), shift(8000, 3), frame(8300, 1)]), vec![Stack { kind: Kind::PixelShift, members: vec![0, 1, 2] }]);
    }

    #[test]
    fn a_missing_frame_counter_cannot_hide_a_restart() {
        let frame = |ms, seq| Hint { continuous: Some(true), seq, ..shot(ms) };
        let hints = [frame(0, Some(2)), frame(100, None), frame(200, Some(1)), frame(300, Some(2))];
        assert_eq!(group(&hints), vec![Stack { kind: Kind::Burst, members: vec![2, 3] }]);
    }

    #[test]
    fn slow_numbered_sequences_keep_their_original_interval() {
        // No fractional timestamp is needed for a camera-numbered sequence.
        // The limit applies between neighbours, not to the whole sequence.
        for series in [None, Some(42)] {
            let frame = |ms, seq| Hint {
                series, continuous: Some(true), seq: Some(seq), has_subsec: false,
                ..interval_frame(ms, &format!("DSC_{seq:04}.jpg"))
            };
            let hints = [frame(0, 1), frame(50_000, 2), frame(100_000, 3), frame(160_000, 4)];
            assert_eq!(group(&hints), vec![Stack { kind: Kind::Burst, members: vec![0, 1, 2, 3] }]);
        }
    }

    #[test]
    fn exposure_and_focus_brackets_group_even_across_slow_exposures() {
        // Tripod AEB frames 4 seconds apart in single-frame release mode still group as Bracket.
        let aeb = |ms| Hint { bracket: true, continuous: Some(false), ..shot(ms) };
        let normal = |ms| Hint { continuous: Some(false), ..shot(ms) };
        let stacks = group(&[aeb(0), aeb(4_000), aeb(8_500), normal(9_000)]);
        assert_eq!(stacks, vec![Stack { kind: Kind::Bracket, members: vec![0, 1, 2] }]);

        // EXIF ExposureMode == 2 (Auto bracket) sets bracket on any brand.
        let exif_aeb = hint_of(file("LEICA CAMERA AG", &[shorts(0xA402, &[2])], |_| Vec::new()));
        assert!(exif_aeb.bracket);

        // Canon FileInfo 0x0093 BracketMode=1 (AEB) + BracketShotNumber=2.
        let fi = [20u16, 0, 0, 1, 0, 2, 0, 0, 0, 0];
        let c = hint_of(file("Canon", &[], |at| ifd(&[shorts(0x0093, &fi)], at)));
        assert_eq!((c.bracket, c.seq), (true, Some(2)));
    }
}
