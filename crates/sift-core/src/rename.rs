//! Renaming photos where they are. Every file of a shot (a RAW and its
//! JPEG, a Live Photo's movie) takes the shot's new name with its own
//! extension, and what other programs keep beside a photo for it goes along:
//! files of the same name that are not photos (`DSC_1.xmp`, a voice memo),
//! files named after the whole file name (`DSC_1.NEF.xmp`, `.dop`, `.pp3`)
//! and Nikon's `NKSC_PARAM/DSC_1.NEF.nksc`.
//!
//! The files are moved in two steps, through temporary names, so names can
//! be swapped among the photos, and moved back if any of them fails.

use crate::{formats, Error, Result};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

/// One file to move: where it is, where it goes.
pub type Move = (PathBuf, PathBuf);

fn name_of(p: &Path) -> &str {
    p.file_name().and_then(|n| n.to_str()).unwrap_or("")
}

/// Windows and macOS do not tell names apart by case, so neither does a check for names in use.
fn key(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

/// `name` with its extension, if any, replaced by `stem`'s.
fn renamed(name: &str, stem: &str) -> String {
    match Path::new(name).extension().and_then(|e| e.to_str()) {
        Some(ext) => format!("{stem}.{ext}"),
        None => stem.to_string(),
    }
}

/// The files that move when `shots` are given the names `stems` (one per shot, as
/// [`crate::export::stems`] makes them). Fails, moving nothing, when a new name is taken.
pub fn plan(shots: &[Vec<PathBuf>], stems: &[String]) -> Result<Vec<Move>> {
    let mut listings: HashMap<PathBuf, Vec<String>> = HashMap::new();
    for dir in shots.iter().flatten().filter_map(|f| f.parent()) {
        if !listings.contains_key(dir) {
            let names = fs::read_dir(dir)?.flatten().filter_map(|e| e.file_name().to_str().map(str::to_string)).collect();
            listings.insert(dir.to_path_buf(), names);
        }
    }
    let photos: HashSet<&PathBuf> = shots.iter().flatten().collect();
    // A file beside two photos of the same name (a RAW and its JPEG) goes with the first.
    let mut claimed: HashSet<PathBuf> = HashSet::new();
    let mut moves = Vec::new();
    for (shot, stem) in shots.iter().zip(stems) {
        for file in shot {
            let Some(dir) = file.parent() else { continue };
            let name = name_of(file);
            let new_name = renamed(name, stem);
            moves.push((file.clone(), dir.join(&new_name)));
            let own_stem = file.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            for other in &listings[dir] {
                let path = dir.join(other);
                if photos.contains(&path) || claimed.contains(&path) {
                    continue;
                }
                let after_name = other
                    .get(..name.len())
                    .filter(|head| head.eq_ignore_ascii_case(name))
                    .and_then(|_| other.get(name.len()..))
                    .filter(|rest| rest.starts_with('.') && rest.len() > 1);
                let to = if let Some(rest) = after_name {
                    format!("{new_name}{rest}")
                } else if Path::new(other).file_stem().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case(own_stem)) && !formats::is_supported(&path) {
                    renamed(other, stem)
                } else {
                    continue;
                };
                claimed.insert(path.clone());
                moves.push((path, dir.join(to)));
            }
            let nikon = dir.join("NKSC_PARAM");
            let side = nikon.join(format!("{name}.nksc"));
            if side.is_file() && claimed.insert(side.clone()) {
                moves.push((side, nikon.join(format!("{new_name}.nksc"))));
            }
        }
    }
    moves.retain(|(from, to)| from != to);
    check(&moves)?;
    Ok(moves)
}

/// Fails when two files would get one name, or a name is taken by a file that stays.
fn check(moves: &[Move]) -> Result<()> {
    let leaving: HashSet<String> = moves.iter().map(|(from, _)| key(from)).collect();
    let mut arriving = HashSet::new();
    for (_, to) in moves {
        let k = key(to);
        if !arriving.insert(k.clone()) || (to.symlink_metadata().is_ok() && !leaving.contains(&k)) {
            return Err(Error::Io(std::io::Error::new(std::io::ErrorKind::AlreadyExists, format!("{} already exists", name_of(to)))));
        }
    }
    Ok(())
}

/// Makes `moves`, all of them or, when one fails, none.
pub fn apply(moves: &[Move]) -> Result<()> {
    check(moves)?;
    let tag = format!(".sift-renaming-{}", std::process::id());
    let parked: Vec<PathBuf> = moves.iter().enumerate().map(|(i, (from, _))| from.with_file_name(format!("{tag}-{i}"))).collect();
    let (mut out, mut placed) = (0, 0);
    let mut run = || -> std::io::Result<()> {
        for (i, (from, _)) in moves.iter().enumerate() {
            fs::rename(from, &parked[i])?;
            out += 1;
        }
        for (i, (_, to)) in moves.iter().enumerate() {
            fs::rename(&parked[i], to)?;
            placed += 1;
        }
        Ok(())
    };
    if let Err(e) = run() {
        for i in (0..placed).rev() {
            let _ = fs::rename(&moves[i].1, &parked[i]);
        }
        for i in (0..out).rev() {
            let _ = fs::rename(&parked[i], &moves[i].0);
        }
        return Err(e.into());
    }
    Ok(())
}

/// Takes `moves` back.
pub fn undo(moves: &[Move]) -> Result<()> {
    let back: Vec<Move> = moves.iter().map(|(from, to)| (to.clone(), from.clone())).collect();
    apply(&back)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str, files: &[&str]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sift-rename-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("NKSC_PARAM")).unwrap();
        for f in files {
            fs::write(dir.join(f), f.as_bytes()).unwrap();
        }
        dir
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut all: Vec<String> = fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        all.extend(fs::read_dir(dir.join("NKSC_PARAM")).unwrap().flatten().map(|e| format!("NKSC_PARAM/{}", e.file_name().to_string_lossy())));
        all.retain(|n| n != "NKSC_PARAM");
        all.sort();
        all
    }

    #[test]
    fn pairs_and_what_lies_beside_them_move_together_and_names_can_be_swapped() {
        let dir = folder(
            "swap",
            &["DSC_1.NEF", "DSC_1.JPG", "DSC_1.xmp", "DSC_1.NEF.dop", "NKSC_PARAM/DSC_1.NEF.nksc", "DSC_2.JPG", "DSC_3.JPG", "notes.txt"],
        );
        let shots = vec![vec![dir.join("DSC_1.NEF"), dir.join("DSC_1.JPG")], vec![dir.join("DSC_2.JPG")]];
        let before = names(&dir);
        let moves = plan(&shots, &["DSC_2".into(), "DSC_1".into()]).unwrap();
        apply(&moves).unwrap();
        assert_eq!(
            names(&dir),
            ["DSC_1.JPG", "DSC_2.JPG", "DSC_2.NEF", "DSC_2.NEF.dop", "DSC_2.xmp", "DSC_3.JPG", "NKSC_PARAM/DSC_2.NEF.nksc", "notes.txt"]
        );
        // Contents went with the files.
        assert_eq!(fs::read(dir.join("DSC_2.JPG")).unwrap(), b"DSC_1.JPG");
        assert_eq!(fs::read(dir.join("DSC_1.JPG")).unwrap(), b"DSC_2.JPG");
        assert_eq!(fs::read(dir.join("NKSC_PARAM/DSC_2.NEF.nksc")).unwrap(), b"NKSC_PARAM/DSC_1.NEF.nksc");
        undo(&moves).unwrap();
        assert_eq!(names(&dir), before);
        assert_eq!(fs::read(dir.join("DSC_1.JPG")).unwrap(), b"DSC_1.JPG");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_name_taken_by_a_file_that_stays_moves_nothing() {
        let dir = folder("taken", &["DSC_1.JPG", "DSC_2.JPG", "Trip_001.JPG"]);
        let shots = vec![vec![dir.join("DSC_1.JPG")], vec![dir.join("DSC_2.JPG")]];
        let before = names(&dir);
        assert!(plan(&shots, &["Trip_002".into(), "Trip_001".into()]).is_err());
        // Two shots given one name.
        assert!(plan(&shots, &["Same".into(), "same".into()]).is_err());
        assert_eq!(names(&dir), before);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_move_puts_everything_back() {
        let dir = folder("fail", &["DSC_1.JPG", "DSC_2.JPG"]);
        let before = names(&dir);
        // The second file is not there, so its move fails after the first was made.
        let moves = vec![(dir.join("DSC_1.JPG"), dir.join("A.JPG")), (dir.join("DSC_9.JPG"), dir.join("B.JPG"))];
        assert!(apply(&moves).is_err());
        assert_eq!(names(&dir), before);
        fs::remove_dir_all(&dir).unwrap();
    }
}
