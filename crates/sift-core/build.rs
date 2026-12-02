fn main() {
    // Examples can act as the Nikon SDK helper (see `nikon.rs`): a copy of the
    // executable sits next to the SDK's `Contents/Frameworks`.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg-examples=-Wl,-rpath,@executable_path/Contents/Frameworks");
    }
    // Live Photos (`src/live.m`) and Vision face detection (`src/vision.m`) on Apple platforms.
    println!("cargo:rerun-if-changed=src/live.m");
    println!("cargo:rerun-if-changed=src/vision.m");
    if std::env::var("CARGO_CFG_TARGET_VENDOR").as_deref() == Ok("apple") {
        cc::Build::new()
            .file("src/live.m")
            .file("src/vision.m")
            .flag("-fobjc-arc")
            .compile("siftlive");
        for framework in ["AVFoundation", "CoreMedia", "CoreVideo", "ImageIO", "CoreGraphics", "Foundation", "Vision"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
}
