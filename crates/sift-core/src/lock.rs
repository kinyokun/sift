//! Photos locked against change: what a camera's "protect" leaves on the
//! card. Cameras of every make set the DOS read-only attribute of the file
//! (FAT, exFAT); macOS shows it as Finder's "Locked" (`uchg`), which copying
//! with Finder keeps, and Windows as "Read-only". Nothing here writes into or
//! deletes a locked photo; it has to be unlocked first.

use std::fs::{self, Metadata};
use std::io;
use std::path::Path;

#[cfg(any(target_os = "macos", target_os = "ios"))]
mod flags {
    use std::ffi::CString;
    use std::fs::Metadata;
    use std::io;
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    /// The owner's "do not change" flag: Finder's Locked, a card's read-only attribute.
    pub const USER: u32 = 0x2;
    /// The same set by the superuser, which only the superuser can clear.
    pub const SYSTEM: u32 = 0x20000;

    pub fn of(m: &Metadata) -> u32 {
        #[cfg(target_os = "macos")]
        use std::os::macos::fs::MetadataExt;
        #[cfg(target_os = "ios")]
        use std::os::ios::fs::MetadataExt;
        m.st_flags()
    }

    pub fn set(path: &Path, flags: u32) -> io::Result<()> {
        extern "C" {
            fn chflags(path: *const std::ffi::c_char, flags: std::ffi::c_uint) -> std::ffi::c_int;
        }
        let name = CString::new(path.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        // SAFETY: `name` is a valid C string that outlives the call.
        if unsafe { chflags(name.as_ptr(), flags) } == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }
}

/// Whether the file these are the facts of is locked.
pub fn is_locked(m: &Metadata) -> bool {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    if flags::of(m) & (flags::USER | flags::SYSTEM) != 0 {
        return true;
    }
    m.is_file() && m.permissions().readonly()
}

/// Whether the file at `path` is locked; one that cannot be looked at is not.
pub fn locked(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|m| is_locked(&m))
}

/// Unlocks the file at `path`, so that it can be changed and deleted again.
pub fn unlock(path: &Path) -> io::Result<()> {
    let m = fs::metadata(path)?;
    // The flag first: while it is set, not even the permissions can be changed.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    if flags::of(&m) & flags::USER != 0 {
        flags::set(path, flags::of(&m) & !flags::USER)?;
    }
    if m.permissions().readonly() {
        let mut p = m.permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            p.set_mode(p.mode() | 0o200);
        }
        #[cfg(not(unix))]
        p.set_readonly(false);
        fs::set_permissions(path, p)?;
    }
    if locked(path) {
        return Err(io::Error::from(io::ErrorKind::PermissionDenied));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_read_only_file_is_locked_until_unlocked() {
        let dir = std::env::temp_dir().join(format!("sift-lock-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("DSC_0001.JPG");
        fs::write(&path, b"x").unwrap();
        assert!(!locked(&path));
        let mut p = fs::metadata(&path).unwrap().permissions();
        p.set_readonly(true);
        fs::set_permissions(&path, p).unwrap();
        assert!(locked(&path));
        unlock(&path).unwrap();
        assert!(!locked(&path));
        fs::write(&path, b"y").unwrap();
        assert!(!locked(&dir), "a folder is never locked by its permissions");
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finder_locked_is_locked_until_unlocked() {
        let dir = std::env::temp_dir().join(format!("sift-uchg-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("DSC_0002.NEF");
        fs::write(&path, b"x").unwrap();
        flags::set(&path, flags::USER).unwrap();
        assert!(locked(&path));
        assert!(fs::write(&path, b"y").is_err(), "the system keeps it as it is");
        unlock(&path).unwrap();
        assert!(!locked(&path));
        fs::write(&path, b"y").unwrap();
        fs::remove_dir_all(dir).unwrap();
    }
}
