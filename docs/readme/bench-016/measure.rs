// Copy this file into crates/sift-core/examples/ in a checkout of the tagged source.
use sift_core::{container, formats, io::Src, meta, preview, render};
use std::{env, fs, io::Cursor, path::Path, time::Instant};

const DEVELOP: [&str; 9] = [
    "Canon__EOS_5D_Mark_IV__B13A0729.CR2",
    "Canon__EOS_R50__Canon_R50_ISO100_RAW_electronicShutter.CR3",
    "FUJIFILM__X-T50__DSCF0118.RAF",
    "Leica__D-Lux_7__L1023208.RWL",
    "Nikon__Z_6__DSC_0750.NEF",
    "OM_System__OM-1__OM_Systems_OM1_RAW_Image_20mpx_P1010025.ORF",
    "Panasonic__DC-S5M2__P1126458_mechanical.RW2",
    "Ricoh__GR_III__R0000357.DNG",
    "Sony__ILCE-7M3__UNCOMPRESSED_14bit.ARW",
];

fn preview_kind(path: &Path) -> &'static str {
    let Ok(file) = Src::open(path) else {
        return "unknown";
    };
    let p = container::parse(&file);
    let jpg = p.largest_preview();
    if let Some(h) = &p.hevc_preview {
        if u64::from(h.width) * u64::from(h.height)
            > jpg.map_or(0, |j| u64::from(j.width) * u64::from(j.height))
        {
            return "hevc";
        }
    }
    match jpg {
        Some(j) if p.recorded_crop().is_some_and(|c| c.fits(j.width, j.height)) => "crop",
        Some(_) => "jpeg",
        None => "other",
    }
}

fn main() {
    let root = env::args_os()
        .nth(1)
        .expect("give a folder of public RAW samples");
    let mut files: Vec<_> = fs::read_dir(root)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| formats::is_raw(p) && p.is_file())
        .collect();
    files.sort();
    assert!(!files.is_empty());
    // Each pass visits every input once. Shift the start of each pass.
    println!("file\tpath\ttask\tpass\tus\tresult");
    for (task, rounds) in [
        ("metadata", 5),
        ("preview", 5),
        ("thumb512", 5),
        ("develop", 3),
    ] {
        let entries: Vec<_> = files
            .iter()
            .filter(|path| {
                task != "develop" || DEVELOP.contains(&path.file_name().unwrap().to_str().unwrap())
            })
            .collect();
        if task == "develop" {
            assert_eq!(entries.len(), DEVELOP.len());
        }
        for pass in 0..=rounds {
            for i in 0..entries.len() {
                let path = entries[(i + pass * (entries.len() / 3 + 1)) % entries.len()];
                let name = path.file_name().unwrap().to_str().unwrap();
                let start = Instant::now();
                let (us, result) = if task == "metadata" {
                    let out = meta::read(path);
                    let us = start.elapsed().as_secs_f64() * 1e6;
                    (
                        us,
                        out.map(|m| if m.af.is_some() { "af" } else { "ok" }.to_owned()),
                    )
                } else {
                    let out = match task {
                        "preview" => preview::full(path),
                        "thumb512" => preview::scaled(path, 512, 80),
                        _ => render::matched(path, 92),
                    };
                    let us = start.elapsed().as_secs_f64() * 1e6;
                    let result = out.map(|bytes| {
                        let (w, h) = image::ImageReader::new(Cursor::new(bytes))
                            .with_guessed_format()
                            .unwrap()
                            .into_dimensions()
                            .unwrap();
                        assert!(w > 0 && h > 0);
                        if task == "thumb512" {
                            assert!(w.max(h) <= 512);
                        }
                        format!("{w}x{h}")
                    });
                    (us, result)
                };
                // Classification, header checks and logging are outside the timed interval.
                let kind = if task == "preview" && pass == 0 {
                    preview_kind(path)
                } else {
                    "-"
                };
                let value = result.unwrap_or_else(|e| {
                    eprintln!("{task} {name}: {e}");
                    "error".into()
                });
                println!("{name}\t{kind}\t{task}\t{pass}\t{us:.3}\t{value}");
            }
            eprintln!("{task} pass {pass} complete");
        }
    }
}
