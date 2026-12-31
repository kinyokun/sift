fn main() {
    // PhotoKit bridge (`src/photos.m`) is compiled on iOS (saving) and macOS (browsing/opening Apple Photos).
    println!("cargo:rerun-if-changed=src/photos.m");
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "ios" || target_os == "macos" {
        cc::Build::new().file("src/photos.m").flag("-fobjc-arc").compile("siftphotos");
        for framework in ["Photos", "Foundation"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    println!("cargo:rerun-if-changed=src/quit.m");
    if target_os == "macos" {
        println!("cargo:rerun-if-changed=src/handoff/file_clipboard.m");
        cc::Build::new().file("src/handoff/file_clipboard.m").flag("-fobjc-arc").compile("siftclipboard");
        cc::Build::new().file("src/quit.m").flag("-fobjc-arc").compile("siftquit");
        println!("cargo:rustc-link-lib=framework=AppKit");
    }
    tauri_build::build()
}
