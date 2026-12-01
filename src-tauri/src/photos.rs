//! Apple Photos (PhotoKit) integration:
//! - iOS: saving photos/Live Photos back to the system photo library.
//! - macOS: authorized album listing and original-file export into a workspace cache
//!   so users can browse and cull Apple Photos without touching `.photoslibrary` directly.

use serde::{Deserialize, Serialize};
use std::path::Path;

/// Why a photo library operation failed.
pub enum Failure {
    /// The user has not allowed Sift to access the photo library.
    Denied,
    /// The export was cancelled before finishing.
    Cancelled,
    Other(String),
}

/// One album returned by Apple Photos on macOS.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppleAlbum {
    pub id: String,
    pub title: String,
    pub count: usize,
    /// `"all"`, `"smart"`, or `"album"`.
    pub kind: String,
}

#[cfg(target_os = "ios")]
pub const SUPPORTED: bool = true;
#[cfg(not(target_os = "ios"))]
pub const SUPPORTED: bool = false;

#[cfg(target_os = "macos")]
pub const BROWSE_SUPPORTED: bool = true;
#[cfg(not(target_os = "macos"))]
pub const BROWSE_SUPPORTED: bool = false;

#[cfg(target_os = "ios")]
pub fn save(still: &Path, movie: Option<&Path>) -> Result<(), Failure> {
    use std::ffi::{c_char, c_int, CStr, CString};
    extern "C" {
        fn sift_photos_save(still: *const c_char, movie: *const c_char, err: *mut c_char, cap: c_int) -> c_int;
    }
    let c = |p: &Path| CString::new(p.to_string_lossy().as_bytes()).map_err(|_| Failure::Other("bad file name".into()));
    let still = c(still)?;
    let movie = movie.map(c).transpose()?;
    let mut message = [0 as c_char; 512];
    // SAFETY: the strings outlive the call and the buffer's size is passed with it.
    let saved = unsafe { sift_photos_save(still.as_ptr(), movie.as_ref().map_or(std::ptr::null(), |m| m.as_ptr()), message.as_mut_ptr(), 512) };
    match saved {
        1 => Ok(()),
        -1 => Err(Failure::Denied),
        // SAFETY: the buffer starts zeroed and the writer keeps it terminated.
        _ => Err(Failure::Other(unsafe { CStr::from_ptr(message.as_ptr()) }.to_string_lossy().into_owned())),
    }
}

#[cfg(not(target_os = "ios"))]
pub fn save(_: &Path, _: Option<&Path>) -> Result<(), Failure> {
    Err(Failure::Other("saving to the photo library is only available on iOS".into()))
}

#[cfg(target_os = "macos")]
pub fn list_albums() -> Result<Vec<AppleAlbum>, Failure> {
    use std::ffi::{c_char, c_int, CStr};
    extern "C" {
        fn sift_photos_list_albums(out_json: *mut *mut c_char, err: *mut c_char, cap: c_int) -> c_int;
        fn sift_photos_free(ptr: *mut c_char);
    }
    let mut out_ptr: *mut c_char = std::ptr::null_mut();
    let mut message = [0 as c_char; 512];
    // SAFETY: pointers are valid for the duration of the call; `out_ptr` is freed via `sift_photos_free`.
    let rc = unsafe { sift_photos_list_albums(&mut out_ptr, message.as_mut_ptr(), 512) };
    match rc {
        1 => {
            if out_ptr.is_null() {
                return Ok(Vec::new());
            }
            let json = unsafe { CStr::from_ptr(out_ptr) }.to_string_lossy().into_owned();
            unsafe { sift_photos_free(out_ptr) };
            serde_json::from_str(&json).map_err(|e| Failure::Other(e.to_string()))
        }
        -1 => Err(Failure::Denied),
        _ => Err(Failure::Other(unsafe { CStr::from_ptr(message.as_ptr()) }.to_string_lossy().into_owned())),
    }
}

#[cfg(not(target_os = "macos"))]
pub fn list_albums() -> Result<Vec<AppleAlbum>, Failure> {
    Err(Failure::Other("Apple Photos browsing is only available on macOS".into()))
}

#[cfg(target_os = "macos")]
pub fn export_album<F>(album_id: &str, dest_dir: &Path, limit: usize, mut on_progress: F) -> Result<usize, Failure>
where
    F: FnMut(usize, usize) -> bool,
{
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    type ProgressCb = extern "C" fn(c_int, c_int, *mut c_void) -> c_int;
    extern "C" {
        fn sift_photos_export_album(
            album_id: *const c_char,
            dest_dir: *const c_char,
            limit: c_int,
            on_progress: Option<ProgressCb>,
            ctx: *mut c_void,
            err: *mut c_char,
            cap: c_int,
        ) -> c_int;
    }
    extern "C" fn trampoline<F: FnMut(usize, usize) -> bool>(done: c_int, total: c_int, ctx: *mut c_void) -> c_int {
        let cb = unsafe { &mut *(ctx as *mut F) };
        if cb(done.max(0) as usize, total.max(0) as usize) {
            1
        } else {
            0
        }
    }
    let c_album = CString::new(album_id).map_err(|_| Failure::Other("bad album id".into()))?;
    let c_dest = CString::new(dest_dir.to_string_lossy().as_bytes()).map_err(|_| Failure::Other("bad destination path".into()))?;
    let mut message = [0 as c_char; 512];
    let rc = unsafe {
        sift_photos_export_album(
            c_album.as_ptr(),
            c_dest.as_ptr(),
            limit.min(i32::MAX as usize) as c_int,
            Some(trampoline::<F>),
            &mut on_progress as *mut F as *mut c_void,
            message.as_mut_ptr(),
            512,
        )
    };
    match rc {
        n if n >= 0 => Ok(n as usize),
        -1 => Err(Failure::Denied),
        -2 => Err(Failure::Cancelled),
        _ => Err(Failure::Other(unsafe { CStr::from_ptr(message.as_ptr()) }.to_string_lossy().into_owned())),
    }
}

#[cfg(not(target_os = "macos"))]
pub fn export_album<F>(_: &str, _: &Path, _: usize, _: F) -> Result<usize, Failure>
where
    F: FnMut(usize, usize) -> bool,
{
    Err(Failure::Other("Apple Photos browsing is only available on macOS".into()))
}
