//! HEIF pictures (`.heic` from phones, `.hif` from cameras) as upright sRGB
//! pixels, the form everything else here works on.
//!
//! Apple platforms decode them with the system (`apple::pixels`), which
//! manages colour and brings HDR into range on its own. Elsewhere, and for a
//! file the system gives up on, the bundled decoder does it (feature `heif`).
//! That one hands out the values as coded, so what the file says about its
//! colours (an ICC profile, or the primaries and transfer function it names)
//! is applied ([`crate::color`]). It also reads ISO 21496-1 (`tmap`) and Apple
//! (`aux:hdrgainmap`) gain-map HEICs into [`Picture`], and decodes embedded
//! HEVC previews from Canon CR3 HDR PQ files.

use crate::hdr::Picture;
#[cfg(any(not(target_vendor = "apple"), feature = "heif"))]
use crate::Error;
use crate::Result;
use image::RgbImage;
use std::path::Path;

/// Upright sRGB pixels of the HEIF picture at `path`, with a long edge of at
/// most `edge`.
pub fn decode(path: &Path, edge: u32) -> Result<RgbImage> {
    #[cfg(target_vendor = "apple")]
    let system = crate::apple::pixels(path, edge);
    #[cfg(not(target_vendor = "apple"))]
    let system: Result<RgbImage> = Err(Error::Unsupported(
        "HEIF pictures cannot be decoded in this build",
    ));
    #[cfg(feature = "heif")]
    if system.is_err() {
        return bundled(path, edge);
    }
    system
}

/// The HDR HEIF picture at `path` as a [`Picture`] whose ordinary picture is
/// at most `edge` long, the same one [`decode`] gives. `None` when this build
/// cannot read the picture's HDR.
pub fn hdr(path: &Path, edge: u32) -> Result<Option<Picture>> {
    #[cfg(target_vendor = "apple")]
    let system = crate::hdr::rendered(path, edge);
    #[cfg(not(target_vendor = "apple"))]
    let system: Result<Option<Picture>> = Err(Error::Unsupported(
        "HEIF pictures cannot be decoded in this build",
    ));
    #[cfg(feature = "heif")]
    if system.is_err() {
        return bundled_hdr(path, edge);
    }
    system
}

/// Wraps a raw HEVC still frame (`hvcC` configuration + length-prefixed NAL
/// sample bytes, e.g. from a Canon CR3 HDR PQ track) in a minimal valid HEIF
/// container so it can be decoded like any `.heic` / `.hif` file.
pub fn wrap_hevc_as_heif(
    hvcc: &[u8],
    sample: &[u8],
    width: u32,
    height: u32,
    colr: Option<&[u8]>,
    orientation: u8,
) -> Vec<u8> {
    fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut out = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        out
    }

    let ftyp = boxed(b"ftyp", b"heic\0\0\0\0mif1heic");
    // FullBox hdlr: version/flags(4) + pre_defined(4) + handler_type("pict") + reserved(12) + name("\0")
    let mut hdlr_body = vec![0u8; 8];
    hdlr_body.extend_from_slice(b"pict");
    hdlr_body.extend_from_slice(&[0u8; 13]);
    let hdlr = boxed(b"hdlr", &hdlr_body);

    let pitm = boxed(b"pitm", &[0, 0, 0, 0, 0, 1]);

    // iinf v0 with 1 infe v2 entry: item_id=1, type="hvc1"
    let mut infe_body = vec![2, 0, 0, 0, 0, 1, 0, 0];
    infe_body.extend_from_slice(b"hvc1");
    infe_body.push(0);
    let mut iinf_body = vec![0, 0, 0, 0, 0, 1];
    iinf_body.extend_from_slice(&boxed(b"infe", &infe_body));
    let iinf = boxed(b"iinf", &iinf_body);

    // ipco properties: ispe, hvcC, optional colr, optional irot/imir
    let mut ispe_body = vec![0, 0, 0, 0];
    ispe_body.extend_from_slice(&width.to_be_bytes());
    ispe_body.extend_from_slice(&height.to_be_bytes());

    let mut props: Vec<([u8; 4], Vec<u8>, bool)> = vec![
        (*b"ispe", ispe_body, false),
        (*b"hvcC", hvcc.to_vec(), true),
    ];
    if let Some(c) = colr {
        props.push((*b"colr", c.to_vec(), false));
    }
    match orientation {
        2 => props.push((*b"imir", vec![1], true)),
        3 => props.push((*b"irot", vec![2], true)),
        4 => props.push((*b"imir", vec![0], true)),
        5 => {
            props.push((*b"imir", vec![1], true));
            props.push((*b"irot", vec![1], true));
        }
        6 => props.push((*b"irot", vec![3], true)),
        7 => {
            props.push((*b"irot", vec![1], true));
            props.push((*b"imir", vec![1], true));
        }
        8 => props.push((*b"irot", vec![1], true)),
        _ => {}
    }
    let mut ipco_body = Vec::new();
    for (kind, body, _) in &props {
        ipco_body.extend_from_slice(&boxed(kind, body));
    }
    let mut ipma_body = vec![0, 0, 0, 0, 0, 0, 0, 1, 0, 1, props.len() as u8];
    for (idx, (_, _, essential)) in props.iter().enumerate() {
        let mut entry = (idx as u8) + 1;
        if *essential {
            entry |= 0x80;
        }
        ipma_body.push(entry);
    }
    let mut iprp_body = boxed(b"ipco", &ipco_body);
    iprp_body.extend_from_slice(&boxed(b"ipma", &ipma_body));
    let iprp = boxed(b"iprp", &iprp_body);

    let make_iloc = |offset: u32| -> Vec<u8> {
        let mut b = vec![0, 0, 0, 0, 0x44, 0x00, 0, 1];
        b.extend_from_slice(&1u16.to_be_bytes());
        b.extend_from_slice(&[0, 0, 0, 1]);
        b.extend_from_slice(&offset.to_be_bytes());
        b.extend_from_slice(&(sample.len() as u32).to_be_bytes());
        boxed(b"iloc", &b)
    };

    let build_meta = |offset: u32| -> Vec<u8> {
        let mut body = vec![0, 0, 0, 0];
        body.extend_from_slice(&hdlr);
        body.extend_from_slice(&pitm);
        body.extend_from_slice(&iinf);
        body.extend_from_slice(&make_iloc(offset));
        body.extend_from_slice(&iprp);
        boxed(b"meta", &body)
    };

    let mdat_payload_offset = (ftyp.len() + build_meta(0).len() + 8) as u32;
    let meta = build_meta(mdat_payload_offset);
    let mut out = Vec::with_capacity(ftyp.len() + meta.len() + 8 + sample.len());
    out.extend_from_slice(&ftyp);
    out.extend_from_slice(&meta);
    out.extend_from_slice(&((sample.len() + 8) as u32).to_be_bytes());
    out.extend_from_slice(b"mdat");
    out.extend_from_slice(sample);
    out
}

/// Decodes a raw HEVC still preview (e.g. from a Canon CR3 HDR PQ track) to
/// upright sRGB pixels with long edge at most `edge`.
pub fn decode_hevc_preview(
    hvcc: &[u8],
    sample: &[u8],
    width: u32,
    height: u32,
    colr: Option<&[u8]>,
    orientation: u8,
    edge: u32,
) -> Result<RgbImage> {
    #[cfg(any(target_vendor = "apple", feature = "heif"))]
    let wrapped = wrap_hevc_as_heif(hvcc, sample, width, height, colr, orientation);
    #[cfg(target_vendor = "apple")]
    let system = crate::apple::pixels_bytes(&wrapped, edge);
    #[cfg(not(target_vendor = "apple"))]
    let system: Result<RgbImage> = Err(Error::Unsupported(
        "HEVC previews cannot be decoded in this build",
    ));
    #[cfg(feature = "heif")]
    if system.is_err() {
        return bundled_bytes(&wrapped, edge);
    }
    #[cfg(not(any(target_vendor = "apple", feature = "heif")))]
    let _ = (hvcc, sample, width, height, colr, orientation, edge);
    system
}

/// Decodes an HDR HEVC still preview (e.g. Canon CR3 HDR PQ) into a gain-map [`Picture`].
pub fn hdr_hevc_preview(
    hvcc: &[u8],
    sample: &[u8],
    width: u32,
    height: u32,
    colr: Option<&[u8]>,
    orientation: u8,
    edge: u32,
) -> Result<Option<Picture>> {
    #[cfg(any(target_vendor = "apple", feature = "heif"))]
    let wrapped = wrap_hevc_as_heif(hvcc, sample, width, height, colr, orientation);
    #[cfg(target_vendor = "apple")]
    let system: Result<Option<Picture>> = (|| {
        let (base, light, lw, lh) =
            crate::apple::pixels_and_light_bytes(&wrapped, edge, Picture::gain_size)?;
        Ok(Some(Picture::from_renditions(base, &light, lw, lh)))
    })();
    #[cfg(not(target_vendor = "apple"))]
    let system: Result<Option<Picture>> = Err(Error::Unsupported(
        "HEVC previews cannot be decoded in this build",
    ));
    #[cfg(feature = "heif")]
    if system.is_err() {
        return bundled_hdr_bytes(&wrapped, edge);
    }
    #[cfg(not(any(target_vendor = "apple", feature = "heif")))]
    let _ = (hvcc, sample, width, height, colr, orientation, edge);
    system
}

/// What the bundled decoder gives: sRGB pixels, or for a picture coded for
/// HDR screens its values (16 bits a channel) and what they mean.
#[cfg(feature = "heif")]
enum Bundled {
    Sdr(RgbImage, u32),
    Hdr(
        crate::color::Space,
        image::ImageBuffer<image::Rgb<u16>, Vec<u16>>,
    ),
}

/// A camera can declare HDR only in the HEVC sequence parameter set.
#[cfg(feature = "heif")]
fn sps_colour(nal: &[u8]) -> Option<(u16, u16)> {
    use heifer_hevc_dec::{
        nal::{NalHeader, NalUnit, NalUnitType},
        params::Sps,
    };
    if NalHeader::parse(nal).ok()?.unit_type != NalUnitType::Sps {
        return None;
    }
    let vui = Sps::parse(&NalUnit::parse(nal).ok()?.rbsp).ok()?.vui?;
    (vui.transfer_characteristics != 2).then_some((
        u16::from(vui.colour_primaries),
        u16::from(vui.transfer_characteristics),
    ))
}

#[cfg(feature = "heif")]
pub(crate) fn config_colour(config: &heifer_isobmff::boxes::HevcConfig) -> Option<(u16, u16)> {
    config.nal_units.iter().find_map(|nal| sps_colour(nal))
}

/// Follow only the primary picture and its source tiles. The same property
/// table also holds colour tags belonging to thumbnails and gain maps.
#[cfg(feature = "heif")]
fn primary_colour(file: &heifer::HeifFile<'_>) -> Option<(u16, u16)> {
    use heifer_isobmff::boxes::{ColorInfo, Property};
    let mut id = file.primary_id;
    // Match the decoder's bound on nested derived items, including cycles.
    for _ in 0..4 {
        for property in file.item_properties(id).ok()? {
            if let Property::Color(ColorInfo::Nclx {
                primaries,
                transfer,
                ..
            }) = property
            {
                return Some((*primaries, *transfer));
            }
        }
        if let Some(colour) = file.hevc_config(id).ok()?.and_then(config_colour) {
            return Some(colour);
        }
        if file.item(id).ok()?.item_type.0 == *b"hev1" {
            // In-band parameter sets are also allowed on hev1.
            let stream = file.hevc_bitstream(id).ok()?;
            return heifer_hevc_dec::split_annex_b(&stream).find_map(sps_colour);
        }
        id = *file.referenced_items(id, b"dimg").first()?;
    }
    None
}

#[cfg(feature = "heif")]
fn bundled_decode_bytes(bytes: &[u8], edge: u32) -> Result<Bundled> {
    use crate::color::Space;
    use crate::preview::{self, ResizeFilter};
    use heifer_isobmff::{Error as ContainerError, FourCC};
    let failed = |e: heifer::Error| Error::Decode(e.to_string());
    let (space, frame) = match heifer::HeifFile::parse(bytes) {
        Ok(file) => {
            let (primaries, transfer) = primary_colour(&file).unwrap_or((2, 2));
            // Broken EXIF or XMP should not prevent reading the pixels.
            let icc = file
                .icc_profile(file.primary_id)
                .map_err(|e| Error::Decode(e.to_string()))?;
            (Space::of(primaries, transfer, icc), None)
        }
        Err(ContainerError::MissingBox(FourCC(kind))) if &kind == b"meta" => {
            // Sequence-only HEIF has no primary item. Show its first frame.
            let sequence = heifer::read_sequence(bytes)
                .map_err(failed)?
                .ok_or(Error::Malformed)?;
            let tracks = heifer_isobmff::track::parse_tracks(bytes)
                .map_err(|e| Error::Decode(e.to_string()))?;
            let (primaries, transfer) = tracks
                .iter()
                .find(|track| track.id == sequence.track_id)
                .and_then(|track| track.hevc_config.as_ref())
                .and_then(config_colour)
                .unwrap_or((2, 2));
            let picture = heifer::decode_sequence_frame(bytes, 0).map_err(failed)?;
            (Space::of(primaries, transfer, None), Some(picture))
        }
        Err(e) => return Err(Error::Decode(e.to_string())),
    };
    let scaled = |side: u32, long: u64| {
        if long > edge as u64 {
            ((side as u64 * edge as u64 + long / 2) / long).max(1) as u32
        } else {
            side
        }
    };
    if !space.is_hdr() {
        let (w, h, pixels) = match frame {
            Some(picture) => (picture.width, picture.height, picture.to_rgb8()),
            None => {
                let picture =
                    heifer::decode_rgba8(bytes, &heifer::Options::default()).map_err(failed)?;
                (picture.width, picture.height, picture.into_rgb8())
            }
        };
        let long = w.max(h).max(1) as u64;
        let (fw, fh) = (scaled(w, long), scaled(h, long));
        let mut img = RgbImage::from_raw(w, h, pixels).ok_or(Error::Malformed)?;
        if (fw, fh) != (w, h) {
            img = preview::resize_rgb(&img, fw, fh, ResizeFilter::Box);
        }
        space.to_srgb(&mut img);
        return Ok(Bundled::Sdr(img, w));
    }
    // HDR keeps its depth until it is brought into the range of a screen.
    let picture = match frame {
        Some(picture) => picture,
        None => heifer::decode(bytes).map_err(failed)?,
    };
    let (w, h, depth) = (picture.width, picture.height, picture.bit_depth);
    let long = w.max(h).max(1) as u64;
    let (fw, fh) = (scaled(w, long), scaled(h, long));
    let max = (1u32 << depth.clamp(1, 16)) - 1;
    let mut rgb = Vec::with_capacity(picture.data.len() / 4 * 3);
    for p in picture.data.as_chunks::<4>().0 {
        for &v in &p[..3] {
            let s = if depth == 16 {
                v
            } else {
                ((u32::from(v.min(max as u16)) * 65535 + max / 2) / max) as u16
            };
            rgb.push(s);
        }
    }
    drop(picture);
    let mut deep = image::ImageBuffer::<image::Rgb<u16>, Vec<u16>>::from_raw(w, h, rgb)
        .ok_or(Error::Malformed)?;
    if (fw, fh) != (w, h) {
        deep = preview::resize_rgb16(&deep, fw, fh, ResizeFilter::Box);
    }
    Ok(Bundled::Hdr(space, deep))
}

#[cfg(feature = "heif")]
pub fn bundled_bytes(bytes: &[u8], edge: u32) -> Result<RgbImage> {
    match bundled_decode_bytes(bytes, edge)? {
        Bundled::Sdr(img, _) => Ok(img),
        Bundled::Hdr(space, deep) => {
            RgbImage::from_raw(deep.width(), deep.height(), space.tone_map(deep.as_raw()))
                .ok_or(Error::Malformed)
        }
    }
}

/// [`decode`] by the bundled decoder alone.
#[cfg(feature = "heif")]
pub fn bundled(path: &Path, edge: u32) -> Result<RgbImage> {
    bundled_bytes(&std::fs::read(path)?, edge)
}

/// Parses an ISOBMFF `iref` box into `(kind, from_item_id, to_item_ids)` triples.
#[cfg(feature = "heif")]
fn heif_refs(iref: &[u8]) -> Vec<([u8; 4], u32, Vec<u32>)> {
    use crate::container::{be, boxes_in};
    let Some(&version) = iref.first() else {
        return Vec::new();
    };
    let id_size = if version == 0 { 2 } else { 4 };
    let body = iref.get(4..).unwrap_or_default();
    let mut out = Vec::new();
    for (kind, r) in boxes_in(body) {
        let d = &body[r];
        let Some(from) = be(d, 0, id_size).map(|v| v as u32) else {
            continue;
        };
        let Some(count) = be(d, id_size, 2).map(|v| v as usize) else {
            continue;
        };
        let mut to = Vec::with_capacity(count.min(64));
        let mut at = id_size + 2;
        for _ in 0..count.min(64) {
            let Some(id) = be(d, at, id_size).map(|v| v as u32) else {
                break;
            };
            to.push(id);
            at += id_size;
        }
        out.push((kind, from, to));
    }
    out
}

/// Parses an Apple `HDRGainMapHeadroom` value from an XMP snippet, if present.
#[cfg(feature = "heif")]
fn apple_xmp_headroom(xmp: &str) -> Option<f32> {
    for attr in ["HDRGainMapHeadroom=\"", "HDRGainMapHeadroom='"] {
        if let Some(pos) = xmp.find(attr) {
            let quote = attr.as_bytes()[attr.len() - 1] as char;
            let val = xmp[pos + attr.len()..].split(quote).next()?;
            if let Ok(v) = val.trim().parse::<f32>() {
                if v.is_finite() && v > 1.0 {
                    return Some(v);
                }
            }
        }
    }
    for (open, close) in [
        ("<HDRGainMapHeadroom>", "</HDRGainMapHeadroom>"),
        ("<apdi:HDRGainMapHeadroom>", "</apdi:HDRGainMapHeadroom>"),
    ] {
        if let Some(pos) = xmp.find(open) {
            let rest = &xmp[pos + open.len()..];
            if let Some(end) = rest.find(close) {
                if let Ok(v) = rest[..end].trim().parse::<f32>() {
                    if v.is_finite() && v > 1.0 {
                        return Some(v);
                    }
                }
            }
        }
    }
    None
}

/// Extracts Apple MakerNote HDR headroom (tags `0x0021` HDRHeadroom / `0x0030` HDRGain)
/// as a linear brightness ratio (> 1.0) using Apple's documented formula.
#[cfg(feature = "heif")]
fn apple_makernote_headroom(bytes: &[u8]) -> Option<f32> {
    let src = crate::io::Src::mem(bytes.to_vec());
    let p = crate::container::parse_metadata(&src);
    let mn = p.maker.as_ref()?;
    let (t, ifd) = crate::container::apple_maker_ifd(mn)?;
    let v33 = ifd.get(0x0021).and_then(|e| t.number(e));
    let v48 = ifd.get(0x0030).and_then(|e| t.number(e));
    let stops = match (v33, v48) {
        (Some(h33), Some(h48)) => {
            if h33 < 1.0 {
                if h48 <= 0.01 {
                    -20.0 * h48 + 1.8
                } else {
                    -0.101 * h48 + 1.601
                }
            } else if h48 <= 0.01 {
                -70.0 * h48 + 3.0
            } else {
                -0.303 * h48 + 2.303
            }
        }
        (Some(h33), None) if h33 > 0.0 => h33.clamp(0.5, 4.0),
        _ => return None,
    };
    let ratio = (stops.clamp(0.25, 4.0) as f32).exp2();
    Some(ratio)
}

#[cfg(feature = "heif")]
fn gain_from_headroom(headroom_linear: f32) -> crate::hdr::Gain {
    let max_stops = headroom_linear.max(1.05).log2();
    crate::hdr::Gain {
        min: [0.0; 3],
        max: [max_stops; 3],
        gamma: [1.0; 3],
        base_offset: [1.0 / 64.0; 3],
        alternate_offset: [1.0 / 64.0; 3],
        base_headroom: 0.0,
        alternate_headroom: max_stops,
        base_space: true,
    }
}

/// Decodes a HEIC gain map item (ISO 21496-1 `tmap` or Apple `aux:hdrgainmap`)
/// by pointing `pitm` to the gain map item in a cloned buffer and invoking the
/// bundled `heifer` decoder. Works on every platform without Apple ImageIO.
#[cfg(feature = "heif")]
fn bundled_gain_map(bytes: &[u8], base: RgbImage, full_base_width: u32) -> Result<Option<Picture>> {
    use crate::container::{
        be, boxes_in, heif_items, heif_orientation, heif_places, heif_properties,
    };
    use crate::hdr::Gain;
    use crate::preview::{self, ResizeFilter};

    let top = boxes_in(bytes);
    let Some((_, meta_r)) = top.iter().find(|(k, _)| k == b"meta") else {
        return Ok(None);
    };
    let meta_payload_start = meta_r.start + 4;
    if meta_payload_start > meta_r.end {
        return Ok(None);
    }
    let index = &bytes[meta_payload_start..meta_r.end];
    let parts = boxes_in(index);
    let part = |kind: &[u8; 4]| {
        parts
            .iter()
            .find(|(k, _)| k == kind)
            .map(|(_, r)| &index[r.clone()])
    };
    let Some((_, pitm_r)) = parts.iter().find(|(k, _)| k == b"pitm") else {
        return Ok(None);
    };
    let pitm = &index[pitm_r.clone()];
    let pitm_version = *pitm.first().unwrap_or(&0);
    let pitm_id_size = if pitm_version == 0 { 2 } else { 4 };
    let Some(primary_id) = be(pitm, 4, pitm_id_size).map(|id| id as u32) else {
        return Ok(None);
    };
    let items = part(b"iinf").map(heif_items).unwrap_or_default();
    let places = part(b"iloc").and_then(heif_places).unwrap_or_default();
    let Some(iprp) = part(b"iprp") else {
        return Ok(None);
    };
    let refs = part(b"iref").map(heif_refs).unwrap_or_default();
    let idat_offset = parts
        .iter()
        .find(|(k, _)| k == b"idat")
        .map(|(_, r)| (meta_payload_start + r.start) as u64);

    let item_bytes = |id: u32| -> Option<&[u8]> {
        let (_, method, off, len) = *places.iter().find(|(i, ..)| *i == id)?;
        let pos = match method {
            0 => off as usize,
            1 => (idat_offset? + off) as usize,
            _ => return None,
        };
        let end = if len == 0 && method == 0 {
            bytes.len()
        } else {
            pos.checked_add(len as usize)?
        };
        bytes.get(pos..end)
    };

    // 1. ISO 21496-1 `tmap` derived item: `dimg` lists [base_id, gain_id], payload is ISO Gain metadata.
    let mut found: Option<(u32, Gain)> = None;
    for (tmap_id, kind, _) in &items {
        if kind != b"tmap" {
            continue;
        }
        let Some(gain_meta) = item_bytes(*tmap_id).and_then(Gain::from_iso) else {
            continue;
        };
        if let Some((_, _, to)) = refs
            .iter()
            .find(|(k, from, to)| k == b"dimg" && *from == *tmap_id && to.len() >= 2)
        {
            found = Some((to[1], gain_meta));
            break;
        }
    }

    // 2. Apple `aux:hdrgainmap` auxiliary image item.
    if found.is_none() {
        for (id, _, _) in &items {
            let props = heif_properties(iprp, *id);
            let is_gain = props
                .iter()
                .any(|(k, body)| k == b"auxC" && body.windows(14).any(|w| w == b"aux:hdrgainmap"));
            if !is_gain {
                continue;
            }
            // Check XMP attached to the gain map item via `cdsc`.
            let mut meaning: Option<Gain> = None;
            for (xmp_id, kind, content) in &items {
                if kind != b"mime" || content != b"application/rdf+xml" {
                    continue;
                }
                let describes_gain = refs
                    .iter()
                    .any(|(k, from, to)| k == b"cdsc" && *from == *xmp_id && to.contains(id));
                if !describes_gain {
                    continue;
                }
                if let Some(xmp_raw) = item_bytes(*xmp_id) {
                    let text = String::from_utf8_lossy(xmp_raw);
                    meaning = Gain::from_xmp(&text)
                        .or_else(|| apple_xmp_headroom(&text).map(gain_from_headroom));
                    if meaning.is_some() {
                        break;
                    }
                }
            }
            let meaning = meaning
                .or_else(|| apple_makernote_headroom(bytes).map(gain_from_headroom))
                .unwrap_or_else(|| gain_from_headroom(4.0));
            found = Some((*id, meaning));
            break;
        }
    }

    let Some((gain_id, meaning)) = found else {
        return Ok(None);
    };

    // Patch `pitm` in a copy of the file to point at the gain map item and decode it.
    let pitm_val_abs = meta_payload_start + pitm_r.start + 4;
    if pitm_val_abs + pitm_id_size > bytes.len() {
        return Ok(None);
    }
    let mut patched = bytes.to_vec();
    if pitm_id_size == 2 {
        let Ok(id16) = u16::try_from(gain_id) else {
            return Ok(None);
        };
        patched[pitm_val_abs..pitm_val_abs + 2].copy_from_slice(&id16.to_be_bytes());
    } else {
        patched[pitm_val_abs..pitm_val_abs + 4].copy_from_slice(&gain_id.to_be_bytes());
    }

    let Ok(decoded) = heifer::decode_rgba8(&patched, &heifer::Options::default()) else {
        return Ok(None);
    };
    let (gw, gh) = (decoded.width, decoded.height);
    let Some(mut gain) = RgbImage::from_raw(gw, gh, decoded.into_rgb8()) else {
        return Ok(None);
    };

    // If the gain map had no `irot`/`imir` of its own while the primary item was rotated, match the primary.
    let primary_orient = heif_orientation(&heif_properties(iprp, primary_id));
    let gain_orient = heif_orientation(&heif_properties(iprp, gain_id));
    if primary_orient != 1 && gain_orient == 1 {
        gain = preview::orient(gain, primary_orient);
    }

    // Scale gain map proportionally if the base image was downscaled for `edge`.
    if full_base_width > 0 && base.width() < full_base_width {
        let k = base.width() as f64 / full_base_width as f64;
        let tw = ((gain.width() as f64 * k).round() as u32).max(1);
        let th = ((gain.height() as f64 * k).round() as u32).max(1);
        if (tw, th) != gain.dimensions() {
            gain = preview::resize_rgb(&gain, tw, th, ResizeFilter::Bilinear);
        }
    }
    Ok(Some(Picture {
        base,
        gain,
        meaning,
    }))
}

#[cfg(feature = "heif")]
pub fn bundled_hdr_bytes(bytes: &[u8], edge: u32) -> Result<Option<Picture>> {
    match bundled_decode_bytes(bytes, edge)? {
        Bundled::Sdr(base, full_w) => bundled_gain_map(bytes, base, full_w),
        Bundled::Hdr(space, deep) => {
            let base =
                RgbImage::from_raw(deep.width(), deep.height(), space.tone_map(deep.as_raw()))
                    .ok_or(Error::Malformed)?;
            let (w, h) = Picture::gain_size(deep.width(), deep.height());
            let small =
                crate::preview::resize_rgb16(&deep, w, h, crate::preview::ResizeFilter::Bilinear);
            Ok(Some(Picture::from_renditions(
                base,
                &space.light(small.as_raw()),
                w,
                h,
            )))
        }
    }
}

/// [`hdr`] by the bundled decoder alone.
#[cfg(feature = "heif")]
pub fn bundled_hdr(path: &Path, edge: u32) -> Result<Option<Picture>> {
    bundled_hdr_bytes(&std::fs::read(path)?, edge)
}

#[cfg(all(test, feature = "heif"))]
mod tests {
    use super::*;

    /// Four plain quarters, stored 64x40 and lying on its side, with the
    /// instruction to show it turned a quarter (drawn for this test; x265, heif-enc).
    const TURNED: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/assets/turned.heic");

    fn quarters(img: &RgbImage) -> [[bool; 3]; 4] {
        let (w, h) = img.dimensions();
        [
            (w / 4, h / 4),
            (3 * w / 4, h / 4),
            (w / 4, 3 * h / 4),
            (3 * w / 4, 3 * h / 4),
        ]
        .map(|(x, y)| img.get_pixel(x, y).0.map(|v| v > 128))
    }

    const UPRIGHT: [[bool; 3]; 4] = [
        [false, true, false],
        [true, true, false],
        [true, false, false],
        [false, false, true],
    ];

    #[test]
    fn the_bundled_decoder_gives_upright_pixels() {
        let img = bundled(Path::new(TURNED), u32::MAX).unwrap();
        assert_eq!(img.dimensions(), (40, 64));
        assert_eq!(quarters(&img), UPRIGHT);
        let small = bundled(Path::new(TURNED), 32).unwrap();
        assert_eq!(small.dimensions(), (20, 32));
        assert_eq!(quarters(&small), UPRIGHT);
    }

    #[test]
    fn whichever_decoder_is_used_agrees_with_the_index() {
        let img = decode(Path::new(TURNED), u32::MAX).unwrap();
        assert_eq!(img.dimensions(), (40, 64));
        assert_eq!(quarters(&img), UPRIGHT);
        let src = crate::io::Src::open(Path::new(TURNED)).unwrap();
        let index = crate::container::parse(&src).heif.unwrap();
        assert_eq!((index.width, index.height, index.orientation), (64, 40, 8));
    }

    fn extract_turned_hevc(bytes: &[u8]) -> (Vec<u8>, Vec<u8>) {
        use crate::container::{be, boxes_in, heif_places, heif_properties};
        let top = boxes_in(bytes);
        let (_, meta_r) = top.iter().find(|(k, _)| k == b"meta").unwrap();
        let index = &bytes[meta_r.start + 4..meta_r.end];
        let parts = boxes_in(index);
        let part = |kind: &[u8; 4]| {
            parts
                .iter()
                .find(|(k, _)| k == kind)
                .map(|(_, r)| &index[r.clone()])
                .unwrap()
        };
        let pitm = part(b"pitm");
        let primary = be(pitm, 4, if pitm[0] == 0 { 2 } else { 4 }).unwrap() as u32;
        let places = heif_places(part(b"iloc")).unwrap();
        let (_, _, off, len) = places.into_iter().find(|(id, ..)| *id == primary).unwrap();
        let sample = bytes[off as usize..(off + len) as usize].to_vec();
        let props = heif_properties(part(b"iprp"), primary);
        let hvcc = props.iter().find(|(k, _)| k == b"hvcC").unwrap().1.to_vec();
        (hvcc, sample)
    }

    #[test]
    fn wrapped_hevc_frame_decodes_upright_and_matches_original() {
        let bytes = std::fs::read(TURNED).unwrap();
        let (hvcc, sample) = extract_turned_hevc(&bytes);
        // `assets/turned.heic` is coded 64x64 with a clap crop to 64x40; without clap it decodes as 64x64 turned by EXIF 8.
        let img = decode_hevc_preview(&hvcc, &sample, 64, 64, None, 8, u32::MAX).unwrap();
        assert_eq!(img.dimensions(), (64, 64));
        // The active 40x64 area sits on the left after 90° CCW rotation (EXIF 8).
        let cropped = image::imageops::crop_imm(&img, 0, 0, 40, 64).to_image();
        assert_eq!(quarters(&cropped), UPRIGHT);
    }

    #[test]
    fn bundled_reads_hdr_from_the_stream_but_honours_an_explicit_container_override() {
        for original in [
            include_bytes!("../assets/pq.heic").as_slice(),
            include_bytes!("../assets/hlg.heic").as_slice(),
        ] {
            let (config, sample) = extract_turned_hevc(original);
            let wrapped = wrap_hevc_as_heif(&config, &sample, 64, 40, None, 1);
            let picture = bundled_hdr_bytes(&wrapped, 32)
                .unwrap()
                .expect("HEVC VUI carries HDR");
            assert_eq!(picture.base.dimensions(), (32, 20));
            assert_eq!(
                picture.base,
                bundled_hdr_bytes(original, 32).unwrap().unwrap().base
            );
            let sdr = b"nclx\0\x01\0\x0d\0\x09\x80";
            let wrapped = wrap_hevc_as_heif(&config, &sample, 64, 40, Some(sdr), 1);
            assert!(bundled_hdr_bytes(&wrapped, 32).unwrap().is_none());
        }
    }

    #[test]
    fn bundled_uses_the_first_picture_of_a_sequence_without_a_still() {
        use heifer_isobmff::{
            boxes::HevcConfig,
            writer::{HeifWriter, SequenceTrack},
        };
        let (config, sample) = extract_turned_hevc(include_bytes!("../assets/pq.heic"));
        let config = HevcConfig::parse(&config).unwrap();
        assert_eq!(config.nal_length_size, 4);
        assert_eq!(
            u32::from_be_bytes(sample[..4].try_into().unwrap()) as usize,
            sample.len() - 4
        );
        let mut track = SequenceTrack::new(64, 64, 1, config);
        track.add_sample(&[sample[4..].to_vec()], 1, true);
        let mut writer = HeifWriter::new();
        writer.set_sequence(track);
        let mut bytes = writer.finish();
        // Leave the media offsets intact while removing the still-image index.
        let meta = crate::container::boxes_in(&bytes)
            .into_iter()
            .find(|(k, _)| k == b"meta")
            .unwrap()
            .1;
        bytes[meta.start - 4..meta.start].copy_from_slice(b"free");
        let pic = bundled_hdr_bytes(&bytes, 32)
            .unwrap()
            .expect("the sequence is PQ");
        assert_eq!(pic.base.dimensions(), (32, 32));
    }

    #[test]
    fn bundled_hdr_decodes_tmap_gain_map_heic_cross_platform() {
        // Build a valid ISO 21496-1 gain-map HEIC using TURNED's real HEVC bitstream for both base and gain map.
        fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
            let mut out = ((body.len() + 8) as u32).to_be_bytes().to_vec();
            out.extend_from_slice(kind);
            out.extend_from_slice(body);
            out
        }
        let orig = std::fs::read(TURNED).unwrap();
        let (hvcc, sample) = extract_turned_hevc(&orig);

        let gain = crate::hdr::Gain {
            min: [0.0; 3],
            max: [2.5; 3],
            gamma: [1.0; 3],
            base_offset: [1.0 / 64.0; 3],
            alternate_offset: [1.0 / 64.0; 3],
            base_headroom: 0.0,
            alternate_headroom: 2.5,
            base_space: true,
        };
        let tmap_data = gain.iso();

        let ftyp = boxed(b"ftyp", b"heic\0\0\0\0mif1heictmap");
        let mut hdlr_body = vec![0u8; 8];
        hdlr_body.extend_from_slice(b"pict");
        hdlr_body.extend_from_slice(&[0u8; 13]);
        let hdlr = boxed(b"hdlr", &hdlr_body);
        let pitm = boxed(b"pitm", &[0, 0, 0, 0, 0, 1]);

        let infe = |id: u16, kind: &[u8; 4]| {
            let mut b = vec![2, 0, 0, 0];
            b.extend_from_slice(&id.to_be_bytes());
            b.extend_from_slice(&[0, 0]);
            b.extend_from_slice(kind);
            b.push(0);
            boxed(b"infe", &b)
        };
        let mut iinf_body = vec![0, 0, 0, 0, 0, 3];
        iinf_body.extend_from_slice(&infe(1, b"hvc1"));
        iinf_body.extend_from_slice(&infe(2, b"hvc1"));
        iinf_body.extend_from_slice(&infe(3, b"tmap"));
        let iinf = boxed(b"iinf", &iinf_body);

        // iref: dimg from tmap (3) -> [base (1), gain (2)]
        let mut dimg_body = Vec::new();
        dimg_body.extend_from_slice(&3u16.to_be_bytes());
        dimg_body.extend_from_slice(&2u16.to_be_bytes());
        dimg_body.extend_from_slice(&1u16.to_be_bytes());
        dimg_body.extend_from_slice(&2u16.to_be_bytes());
        let mut iref_body = vec![0, 0, 0, 0];
        iref_body.extend_from_slice(&boxed(b"dimg", &dimg_body));
        let iref = boxed(b"iref", &iref_body);

        let mut ispe_body = vec![0, 0, 0, 0];
        ispe_body.extend_from_slice(&64u32.to_be_bytes());
        ispe_body.extend_from_slice(&40u32.to_be_bytes());
        let mut ipco_body = boxed(b"ispe", &ispe_body);
        ipco_body.extend_from_slice(&boxed(b"hvcC", &hvcc));
        ipco_body.extend_from_slice(&boxed(b"irot", &[1])); // 90 deg CCW -> EXIF 8
                                                            // Only the auxiliary item carries this colour tag. It must not make the base PQ.
        ipco_body.extend_from_slice(&boxed(b"colr", b"nclx\0\x09\0\x10\0\x09\x80"));
        let mut ipma_body = vec![0, 0, 0, 0, 0, 0, 0, 2];
        // Item 1 (primary): ispe(1), hvcC(2), irot(3)
        ipma_body.extend_from_slice(&[0, 1, 3, 1, 0x82, 0x83]);
        // Item 2 (gain map): ispe(1), hvcC(2) (no irot — should inherit orientation!)
        ipma_body.extend_from_slice(&[0, 2, 3, 1, 0x82, 4]);
        let mut iprp_body = boxed(b"ipco", &ipco_body);
        iprp_body.extend_from_slice(&boxed(b"ipma", &ipma_body));
        let iprp = boxed(b"iprp", &iprp_body);

        let make_meta = |s_off: u32, t_off: u32| {
            let mut iloc = vec![0, 0, 0, 0, 0x44, 0x00, 0, 3];
            for (id, off, len) in [
                (1u16, s_off, sample.len()),
                (2, s_off, sample.len()),
                (3, t_off, tmap_data.len()),
            ] {
                iloc.extend_from_slice(&id.to_be_bytes());
                iloc.extend_from_slice(&[0, 0, 0, 1]);
                iloc.extend_from_slice(&off.to_be_bytes());
                iloc.extend_from_slice(&(len as u32).to_be_bytes());
            }
            let mut body = vec![0, 0, 0, 0];
            body.extend_from_slice(&hdlr);
            body.extend_from_slice(&pitm);
            body.extend_from_slice(&iinf);
            body.extend_from_slice(&iref);
            body.extend_from_slice(&boxed(b"iloc", &iloc));
            body.extend_from_slice(&iprp);
            boxed(b"meta", &body)
        };
        let s_off = (ftyp.len() + make_meta(0, 0).len() + 8) as u32;
        let t_off = s_off + sample.len() as u32;
        let mut heic = ftyp;
        heic.extend_from_slice(&make_meta(s_off, t_off));
        let mut mdat_body = sample.clone();
        mdat_body.extend_from_slice(&tmap_data);
        heic.extend_from_slice(&boxed(b"mdat", &mdat_body));

        assert!(matches!(
            bundled_decode_bytes(&heic, u32::MAX).unwrap(),
            Bundled::Sdr(..)
        ));
        let pic = bundled_hdr_bytes(&heic, u32::MAX)
            .unwrap()
            .expect("should decode tmap gain map");
        assert_eq!(pic.base.dimensions(), (40, 64));
        assert_eq!(pic.gain.dimensions(), (40, 64));
        assert!((pic.meaning.max[0] - 2.5).abs() < 1e-4);
        assert!((pic.meaning.alternate_headroom - 2.5).abs() < 1e-4);
    }
}
