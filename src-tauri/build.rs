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
    tauri_build::build()
}
