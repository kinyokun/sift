//! Ratings in Capture One (`.cos`) and DxO PhotoLab (`.dop`) sidecars.
//!
//! Capture One keeps session adjustments in `CaptureOne/Settings<ver>/<file>.cos`
//! (XML `<E K="Rating" V="N" />` entries). DxO PhotoLab keeps edits in
//! `<file>.dop` next to the photo (Lua-like table with `Rank = N,`).
//!
//! Neither sidecar is ever created by Sift: we only read ratings from existing
//! ones when the photo has no XMP/embedded rating, and keep existing ones in
//! step when a rating is changed in Sift.

use std::collections::HashMap;
use std::fs;
use std::ops::Range;
use std::path::{Path, PathBuf};

/// Reads the star rating (1..=5) from a Capture One `.cos` XML document.
pub fn cos_rating(doc: &[u8]) -> Option<u8> {
    let mut best = None;
    for r in cos_rating_ranges(doc) {
        if let Some(stars) = parse_star(&doc[r]) {
            if best.is_none() {
                best = Some(stars);
            }
        }
    }
    best
}

/// Updates the star rating in a Capture One `.cos` XML document, keeping
/// everything else untouched. Returns `None` when no edit is needed or possible.
pub fn cos_set_rating(doc: &[u8], rating: u8) -> Option<Vec<u8>> {
    let digit = [b'0' + rating.min(5)];
    let ranges = cos_rating_ranges(doc);
    if !ranges.is_empty() {
        let mut out = doc.to_vec();
        for r in ranges.into_iter().rev() {
            out.splice(r, digit);
        }
        return (out != doc).then_some(out);
    }
    if rating == 0 {
        return None;
    }
    // Insert into the first `<MD>...<AL>...</AL>` metadata section if present.
    let md = crate::io::find(doc, b"<MD>")?;
    let close = md + crate::io::find(&doc[md..], b"</AL>")?;
    let eol = if doc.windows(2).any(|w| w == b"\r\n") { "\r\n" } else { "\n" };
    let line = format!("<E K=\"Rating\" V=\"{}\" />{eol}", rating.min(5));
    let mut out = doc.to_vec();
    out.splice(close..close, line.into_bytes());
    Some(out)
}

/// Byte ranges of the `V="..."` value for every `<E ... K="Rating" ... />` element.
fn cos_rating_ranges(doc: &[u8]) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < doc.len() {
        let Some(rel) = crate::io::find(&doc[i..], b"<E") else { break };
        let start = i + rel;
        // Must be `<E` followed by ASCII whitespace.
        let Some(&after) = doc.get(start + 2) else { break };
        let Some(end_rel) = doc[start..].iter().position(|&b| b == b'>') else { break };
        let end = start + end_rel + 1;
        i = end;
        if !after.is_ascii_whitespace() {
            continue;
        }
        let tag = &doc[start..end];
        let Some(k_val) = xml_attr_range(tag, b"K") else { continue };
        if &tag[k_val] != b"Rating" {
            continue;
        }
        if let Some(v_val) = xml_attr_range(tag, b"V") {
            out.push((start + v_val.start)..(start + v_val.end));
        }
    }
    out
}

/// Byte range of an attribute's value inside a single XML start/empty tag.
fn xml_attr_range(tag: &[u8], name: &[u8]) -> Option<Range<usize>> {
    let mut i = 2; // skip `<E`
    while i + name.len() + 3 < tag.len() {
        while i < tag.len() && !tag[i].is_ascii_whitespace() {
            i += 1;
        }
        while i < tag.len() && tag[i].is_ascii_whitespace() {
            i += 1;
        }
        if tag[i..].starts_with(name) {
            let mut j = i + name.len();
            while j < tag.len() && tag[j].is_ascii_whitespace() {
                j += 1;
            }
            if tag.get(j) == Some(&b'=') {
                j += 1;
                while j < tag.len() && tag[j].is_ascii_whitespace() {
                    j += 1;
                }
                let q = *tag.get(j)?;
                if q == b'"' || q == b'\'' {
                    let val_start = j + 1;
                    let val_len = tag[val_start..].iter().position(|&b| b == q)?;
                    return Some(val_start..(val_start + val_len));
                }
            }
        }
        // Skip past the current attribute's quoted value so we don't match inside quotes.
        if let Some(eq) = tag[i..].iter().position(|&b| b == b'=') {
            let mut j = i + eq + 1;
            while j < tag.len() && tag[j].is_ascii_whitespace() {
                j += 1;
            }
            if let Some(&q @ (b'"' | b'\'')) = tag.get(j) {
                if let Some(close) = tag[j + 1..].iter().position(|&b| b == q) {
                    i = j + 1 + close + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
    None
}

/// Reads the star rating (1..=5) from a DxO PhotoLab `.dop` sidecar.
pub fn dop_rating(doc: &[u8]) -> Option<u8> {
    let mut best = None;
    for r in dop_rating_ranges(doc) {
        if let Some(stars) = parse_star(&doc[r]) {
            if best.is_none() {
                best = Some(stars);
            }
        }
    }
    best
}

/// Updates the star rating in a DxO PhotoLab `.dop` sidecar without disturbing
/// formatting or edits. Returns `None` when no edit is needed or possible.
pub fn dop_set_rating(doc: &[u8], rating: u8) -> Option<Vec<u8>> {
    let digit = [b'0' + rating.min(5)];
    let ranges = dop_rating_ranges(doc);
    if !ranges.is_empty() {
        let mut out = doc.to_vec();
        for r in ranges.into_iter().rev() {
            out.splice(r, digit);
        }
        return (out != doc).then_some(out);
    }
    if rating == 0 {
        return None;
    }
    // Insert `Rank = N,` right before the first `ShouldProcess =` line if present.
    let at = find_line_key(doc, b"ShouldProcess")?;
    let line_start = doc[..at].iter().rposition(|&b| b == b'\n').map_or(0, |p| p + 1);
    let indent = &doc[line_start..at];
    let eol = if doc.windows(2).any(|w| w == b"\r\n") { "\r\n" } else { "\n" };
    let mut insert = indent.to_vec();
    insert.extend_from_slice(format!("Rank = {},{eol}", rating.min(5)).as_bytes());
    let mut out = doc.to_vec();
    out.splice(line_start..line_start, insert);
    Some(out)
}

/// Byte ranges of the numeric value on every `Rank = <n>` (or `Rating = <n>`) line.
fn dop_rating_ranges(doc: &[u8]) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos < doc.len() {
        let line_end = doc[pos..].iter().position(|&b| b == b'\n').map_or(doc.len(), |p| pos + p);
        let line = &doc[pos..line_end];
        let trimmed_start = line.iter().position(|b| !b.is_ascii_whitespace()).unwrap_or(line.len());
        let rest = &line[trimmed_start..];
        let key_len = if rest.starts_with(b"Rank") {
            Some(4)
        } else if rest.starts_with(b"Rating") {
            Some(6)
        } else {
            None
        };
        if let Some(klen) = key_len {
            let after_key = &rest[klen..];
            // Key must be followed by whitespace or `=`, not another identifier char.
            if after_key.first().is_some_and(|b| b.is_ascii_whitespace() || *b == b'=') {
                let mut j = klen;
                while j < rest.len() && rest[j].is_ascii_whitespace() {
                    j += 1;
                }
                if rest.get(j) == Some(&b'=') {
                    j += 1;
                    while j < rest.len() && rest[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    let val_start = j;
                    while j < rest.len() && rest[j].is_ascii_digit() {
                        j += 1;
                    }
                    let val_end = j;
                    if val_end > val_start {
                        let tail = rest[val_end..].iter().skip_while(|b| b.is_ascii_whitespace()).copied().collect::<Vec<_>>();
                        if tail.is_empty() || tail == b"," || (tail.first() == Some(&b',') && tail[1..].iter().all(u8::is_ascii_whitespace)) {
                            let abs = pos + trimmed_start;
                            out.push((abs + val_start)..(abs + val_end));
                        }
                    }
                }
            }
        }
        pos = (line_end + 1).min(doc.len());
    }
    out
}

fn find_line_key(doc: &[u8], key: &[u8]) -> Option<usize> {
    let mut pos = 0;
    while pos < doc.len() {
        let line_end = doc[pos..].iter().position(|&b| b == b'\n').map_or(doc.len(), |p| pos + p);
        let line = &doc[pos..line_end];
        let indent = line.iter().position(|b| !b.is_ascii_whitespace()).unwrap_or(line.len());
        let rest = &line[indent..];
        if rest.starts_with(key) && rest.get(key.len()).is_some_and(|b| b.is_ascii_whitespace() || *b == b'=') {
            return Some(pos + indent);
        }
        pos = (line_end + 1).min(doc.len());
    }
    None
}

fn parse_star(bytes: &[u8]) -> Option<u8> {
    let stars = std::str::from_utf8(bytes).ok()?.trim().parse::<u8>().ok()?;
    (1..=5).contains(&stars).then_some(stars)
}

/// Capture One `Settings*` subfolders under `<dir>/CaptureOne`, newest version first.
fn capture_one_settings_dirs(dir: &Path) -> Vec<PathBuf> {
    let root = dir.join("CaptureOne");
    if !root.symlink_metadata().is_ok_and(|m| m.is_dir()) { return Vec::new(); }
    let Ok(entries) = fs::read_dir(&root) else { return Vec::new() };
    let mut dirs: Vec<(u32, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if !name.to_ascii_lowercase().starts_with("settings") {
                return None;
            }
            let path = e.path();
            if !e.file_type().is_ok_and(|t| t.is_dir()) {
                return None;
            }
            let ver: u32 = name[8..].chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap_or(0);
            Some((ver, path))
        })
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    dirs.into_iter().map(|(_, p)| p).collect()
}

/// All existing Capture One `.cos` sidecars for `photo`, newest Settings version first.
pub fn cos_paths(photo: &Path) -> Vec<PathBuf> {
    let (Some(dir), Some(file_name)) = (photo.parent(), photo.file_name()) else { return Vec::new() };
    let mut cos_name = file_name.to_os_string();
    cos_name.push(".cos");
    capture_one_settings_dirs(dir)
        .into_iter()
        .map(|s| s.join(&cos_name))
        .filter(|p| p.symlink_metadata().is_ok_and(|m| m.is_file()))
        .collect()
}

/// Existing DxO PhotoLab `.dop` sidecar for `photo` (`<filename>.dop` or `.DOP`).
pub fn dop_path(photo: &Path) -> Option<PathBuf> {
    let dir = photo.parent()?;
    let file_name = photo.file_name()?;
    for ext in [".dop", ".DOP"] {
        let mut candidate = file_name.to_os_string();
        candidate.push(ext);
        let p = dir.join(candidate);
        if p.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return Some(p);
        }
    }
    None
}

/// Reads a single photo's rating from existing Capture One `.cos` or DxO `.dop` sidecars.
pub fn read_rating(photo: &Path) -> Option<u8> {
    for p in cos_paths(photo) {
        if let Ok(doc) = fs::read(&p) {
            if let Some(stars) = cos_rating(&doc) {
                return Some(stars);
            }
        }
    }
    if let Some(p) = dop_path(photo) {
        if let Ok(doc) = fs::read(&p) {
            if let Some(stars) = dop_rating(&doc) {
                return Some(stars);
            }
        }
    }
    None
}

/// Syncs `rating` into any existing Capture One `.cos` and DxO `.dop` sidecars
/// for `photo`. Never creates a sidecar that does not already exist.
pub fn sync(photo: &Path, rating: u8) -> std::io::Result<bool> {
    let mut changed = false;
    for p in cos_paths(photo) {
        if let Ok(old) = fs::read(&p) {
            if let Some(new) = cos_set_rating(&old, rating) {
                crate::rating::replace_file(&p, &[&new])?;
                changed = true;
            }
        }
    }
    if let Some(p) = dop_path(photo) {
        if let Ok(old) = fs::read(&p) {
            if let Some(new) = dop_set_rating(&old, rating) {
                crate::rating::replace_file(&p, &[&new])?;
                changed = true;
            }
        }
    }
    Ok(changed)
}

/// Folder-level index of existing Capture One `.cos` and DxO `.dop` sidecars,
/// built once per folder to avoid per-photo stat calls on network shares.
#[derive(Default)]
pub struct Sidecars {
    /// Lowercase photo filename -> `.cos` path (newest Settings version).
    cos: HashMap<String, PathBuf>,
    /// Lowercase photo filename -> `.dop` path.
    dop: HashMap<String, PathBuf>,
}

impl Sidecars {
    /// Indexes `CaptureOne/Settings*/*.cos` in `dir` alongside any `.dop` files
    /// already discovered while listing `dir`.
    pub fn of(dir: &Path, dop: HashMap<String, PathBuf>) -> Sidecars {
        let mut cos = HashMap::new();
        for settings in capture_one_settings_dirs(dir) {
            let Ok(entries) = fs::read_dir(&settings) else { continue };
            for entry in entries.flatten() {
                if !entry.file_type().is_ok_and(|t| t.is_file()) { continue; }
                let lower = entry.file_name().to_string_lossy().to_lowercase();
                if let Some(photo) = lower.strip_suffix(".cos") {
                    cos.entry(photo.to_string()).or_insert_with(|| entry.path());
                }
            }
        }
        Sidecars { cos, dop }
    }

    pub fn rating(&self, photo: &Path) -> Option<u8> {
        let name = photo.file_name()?.to_string_lossy().to_lowercase();
        if let Some(p) = self.cos.get(&name) {
            if let Some(stars) = fs::read(p).ok().and_then(|d| cos_rating(&d)) {
                return Some(stars);
            }
        }
        if let Some(p) = self.dop.get(&name) {
            if let Some(stars) = fs::read(p).ok().and_then(|d| dop_rating(&d)) {
                return Some(stars);
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_COS: &str = r#"<?xml version="1.0"?>
<IMG>
	<VAR>
		<MD>
			<AL>
				<E K="Rating" V="4" />
				<E K="ColorTagIndex" V="2" />
			</AL>
		</MD>
		<DL>
			<AL>
				<E K="Exposure" V="0.35" />
			</AL>
		</DL>
	</VAR>
</IMG>
"#;

    const SAMPLE_DOP: &str = r#"Sidecar = {
	Date = "2026-04-01T10:00:00.0000000Z",
	Software = "DxO PhotoLab 7.6",
	Source = {
		Items = {
			{
				Albums = "",
				CreationDate = "2026-04-01T09:00:00.0000000Z",
				Name = "DSC0001.ARW",
				Rank = 3,
				ShouldProcess = 2,
			},
		},
	},
}
"#;

    #[test]
    fn capture_one_cos_read_and_sync_preserves_document() {
        assert_eq!(cos_rating(SAMPLE_COS.as_bytes()), Some(4));
        let updated = cos_set_rating(SAMPLE_COS.as_bytes(), 5).unwrap();
        let text = std::str::from_utf8(&updated).unwrap();
        assert_eq!(cos_rating(&updated), Some(5));
        assert!(text.contains("<E K=\"ColorTagIndex\" V=\"2\" />"));
        assert!(text.contains("<E K=\"Exposure\" V=\"0.35\" />"));
        // Clearing to 0 writes V="0" and reads back None.
        let cleared = cos_set_rating(&updated, 0).unwrap();
        assert_eq!(cos_rating(&cleared), None);
        assert!(std::str::from_utf8(&cleared).unwrap().contains("<E K=\"Rating\" V=\"0\" />"));
        // Setting Rating when no Rating tag existed inserts inside <MD><AL>.
        let no_rating = "<IMG><VAR><MD><AL><E K=\"ColorTagIndex\" V=\"1\" /></AL></MD></VAR></IMG>";
        assert_eq!(cos_rating(no_rating.as_bytes()), None);
        assert!(cos_set_rating(no_rating.as_bytes(), 0).is_none());
        let added = cos_set_rating(no_rating.as_bytes(), 2).unwrap();
        assert_eq!(cos_rating(&added), Some(2));
    }

    #[test]
    fn dxo_dop_read_and_sync_preserves_document() {
        assert_eq!(dop_rating(SAMPLE_DOP.as_bytes()), Some(3));
        let updated = dop_set_rating(SAMPLE_DOP.as_bytes(), 5).unwrap();
        let text = std::str::from_utf8(&updated).unwrap();
        assert_eq!(dop_rating(&updated), Some(5));
        assert!(text.contains("\t\t\t\tRank = 5,\n"));
        assert!(text.contains("ShouldProcess = 2,"));
        // Clearing to 0 writes Rank = 0 and reads back None.
        let cleared = dop_set_rating(&updated, 0).unwrap();
        assert_eq!(dop_rating(&cleared), None);
        // Inserts Rank before ShouldProcess when absent.
        let no_rank = SAMPLE_DOP.replace("\t\t\t\tRank = 3,\n", "");
        assert_eq!(dop_rating(no_rank.as_bytes()), None);
        assert!(dop_set_rating(no_rank.as_bytes(), 0).is_none());
        let added = dop_set_rating(no_rank.as_bytes(), 4).unwrap();
        assert_eq!(dop_rating(&added), Some(4));
    }

    #[test]
    fn folder_sidecars_pick_newest_capture_one_version_and_sync_without_creating() {
        let dir = std::env::temp_dir().join(format!("sift-sidecars-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let s150 = dir.join("CaptureOne/Settings150");
        let s160 = dir.join("CaptureOne/Settings160");
        fs::create_dir_all(&s150).unwrap();
        fs::create_dir_all(&s160).unwrap();

        let photo_cos = dir.join("A001.ARW");
        let photo_dop = dir.join("A002.ARW");
        let photo_none = dir.join("A003.ARW");
        fs::write(&photo_cos, b"").unwrap();
        fs::write(&photo_dop, b"").unwrap();
        fs::write(&photo_none, b"").unwrap();

        fs::write(s150.join("A001.ARW.cos"), SAMPLE_COS.replace("V=\"4\"", "V=\"2\"")).unwrap();
        fs::write(s160.join("A001.ARW.cos"), SAMPLE_COS).unwrap();
        fs::write(dir.join("A002.ARW.dop"), SAMPLE_DOP).unwrap();

        let dop_map = HashMap::from([("a002.arw".to_string(), dir.join("A002.ARW.dop"))]);
        let idx = Sidecars::of(&dir, dop_map);
        assert_eq!(idx.rating(&photo_cos), Some(4), "prefers Settings160 over Settings150");
        assert_eq!(idx.rating(&photo_dop), Some(3));
        assert_eq!(idx.rating(&photo_none), None);

        // Sync updates existing sidecars and never creates new ones.
        assert!(sync(&photo_cos, 1).unwrap());
        assert_eq!(read_rating(&photo_cos), Some(1));
        assert_eq!(cos_rating(&fs::read(s150.join("A001.ARW.cos")).unwrap()), Some(1));
        assert!(sync(&photo_dop, 5).unwrap());
        assert_eq!(read_rating(&photo_dop), Some(5));
        assert!(!sync(&photo_none, 3).unwrap());
        assert!(!dir.join("A003.ARW.dop").exists());
        assert!(!s160.join("A003.ARW.cos").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
