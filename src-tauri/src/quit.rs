//! Quitting on macOS. ⌘Q, the Dock and logging out end the process without
//! closing the window first, so the page would never hear of it and what is
//! still on its way to a slow share would be lost. The page is asked to
//! finish writing, and only then does the app go.
//!
//! Elsewhere the window is closed first, which the page waits on by itself.

use tauri::AppHandle;

#[cfg(target_os = "macos")]
mod hold {
    use std::sync::{Condvar, Mutex, OnceLock};
    use std::time::Duration;
    use tauri::{AppHandle, Emitter};

    /// A page that has not answered by then never will: it crashed or never loaded.
    const ANSWER: Duration = Duration::from_secs(2);
    /// macOS shows the app as hanging, and holds up a logout, while it waits.
    const PATIENCE: Duration = Duration::from_secs(5);

    #[derive(Clone, Copy, PartialEq, Debug)]
    pub enum Phase {
        Idle,
        /// The page was asked and has not answered.
        Asked,
        Writing,
        /// It took too long; the app stays and quits by itself once all is written.
        Held,
        Written,
    }

    #[derive(Clone, Copy, PartialEq, Debug)]
    pub enum Reply {
        Now = 1,
        Later = 2,
    }

    /// What a request to quit is answered with, and where that leads.
    pub fn asked(phase: Phase) -> (Reply, Phase) {
        match phase {
            Phase::Idle => (Reply::Later, Phase::Asked),
            Phase::Asked | Phase::Writing => (Reply::Later, phase),
            // Asked for a second time, knowing that something is still being written.
            Phase::Held | Phase::Written => (Reply::Now, phase),
        }
    }

    static PHASE: Mutex<Phase> = Mutex::new(Phase::Idle);
    static MOVED: Condvar = Condvar::new();
    static APP: OnceLock<AppHandle> = OnceLock::new();

    extern "C" {
        fn sift_quit_hook(asked: extern "C" fn() -> i32) -> i32;
        fn sift_quit_reply(yes: i32);
        fn sift_quit_again();
    }

    extern "C" fn answer() -> i32 {
        let mut phase = PHASE.lock().unwrap();
        let before = *phase;
        let (reply, next) = asked(before);
        *phase = next;
        if before == Phase::Idle {
            std::thread::spawn(wait);
        }
        reply as i32
    }

    fn wait() {
        let app = APP.get().unwrap();
        let _ = app.emit("quit-requested", ());
        let phase = PHASE.lock().unwrap();
        let (phase, _) = MOVED.wait_timeout_while(phase, ANSWER, |p| *p == Phase::Asked).unwrap();
        if *phase == Phase::Asked {
            return unsafe { sift_quit_reply(1) };
        }
        let (mut phase, _) = MOVED.wait_timeout_while(phase, PATIENCE, |p| *p == Phase::Writing).unwrap();
        if *phase == Phase::Idle {
            // The user stayed after a failed save. No delayed quit.
            return unsafe { sift_quit_reply(0) };
        }
        if *phase == Phase::Written {
            return unsafe { sift_quit_reply(1) };
        }
        *phase = Phase::Held;
        drop(phase);
        unsafe { sift_quit_reply(0) };
        let _ = app.emit("quit-held", ());
    }

    pub fn attach(app: &AppHandle) {
        if APP.set(app.clone()).is_ok() {
            unsafe { sift_quit_hook(answer) };
        }
    }

    pub fn progress(done: bool, cancelled: bool) {
        let mut phase = PHASE.lock().unwrap();
        match (*phase, done) {
            (_, _) if cancelled => *phase = Phase::Idle,
            (Phase::Asked, false) => *phase = Phase::Writing,
            (Phase::Asked | Phase::Writing, true) => *phase = Phase::Written,
            (Phase::Held, true) => {
                *phase = Phase::Written;
                unsafe { sift_quit_again() };
            }
            _ => return,
        }
        MOVED.notify_all();
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_second_request_goes_through_while_the_first_waits_for_the_page() {
            assert_eq!(asked(Phase::Idle), (Reply::Later, Phase::Asked));
            assert_eq!(asked(Phase::Writing), (Reply::Later, Phase::Writing));
            assert_eq!(asked(Phase::Held).0, Reply::Now);
            assert_eq!(asked(Phase::Written).0, Reply::Now);
        }
    }
}

pub fn attach(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    hold::attach(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// The page's answer to `quit-requested`: at once with `false`, and with
/// `true` when everything is written.
#[tauri::command]
pub fn quit_progress(done: bool, cancelled: bool) {
    #[cfg(target_os = "macos")]
    hold::progress(done, cancelled);
    #[cfg(not(target_os = "macos"))]
    let _ = (done, cancelled);
}
