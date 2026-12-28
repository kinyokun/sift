//! `xmp:Rating`, `xmp:Label`, and `dc:subject` reading and length-preserving
//! rewriting of XMP packets.

use crate::curve::Curve;
use crate::io::{find, rfind};

const NS_XMP: &str = "http://ns.adobe.com/xap/1.0/";
const NS_DC: &str = "http://purl.org/dc/elements/1.1/";
const NS_CRS: &str = "http://ns.adobe.com/camera-raw-settings/1.0/";

pub enum Patch {
    /// Same byte length as the input: safe to overwrite in place.
    Same(Vec<u8>),
    /// The packet had to grow or shrink; the container must be rewritten.
    Resized(Vec<u8>),
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c => out.push(c),
        }
    }
    out
}

fn xml_unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i + 1..];
        if let Some(semi) = rest.find(';') {
            let entity = &rest[..semi];
            let decoded = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &rest[semi + 1..];
                continue;
            }
        }
        out.push('&');
    }
    out.push_str(rest);
    out
}

struct PropSpan {
    /// Start of the entire attribute (including leading space if any) or element `<prop>`.
    full_start: usize,
    /// Value start and end byte offsets.
    val_start: usize,
    val_end: usize,
    /// Position right after the closing quote or `</prop>` (safe place to insert padding).
    after: usize,
}

/// Locates a simple XMP property (`xmp:Rating`, `xmp:Label`) stored either as
/// an element `<prop>value</prop>` or an attribute `prop="value"`.
fn locate_prop(xmp: &[u8], prop: &[u8]) -> Option<PropSpan> {
    let mut from = 0;
    while let Some(i) = find(&xmp[from..], prop) {
        let at = from + i;
        let mut j = at + prop.len();
        from = j;
        if at > 0 && xmp[at - 1] == b'<' && xmp.get(j) == Some(&b'>') {
            let start = j + 1;
            let mut close = Vec::with_capacity(prop.len() + 3);
            close.extend_from_slice(b"</");
            close.extend_from_slice(prop);
            close.push(b'>');
            let end = start + find(&xmp[start..], &close)?;
            return Some(PropSpan {
                full_start: at - 1,
                val_start: start,
                val_end: end,
                after: end + close.len(),
            });
        }
        // Attribute name must be preceded by ASCII whitespace.
        if at == 0 || !xmp[at - 1].is_ascii_whitespace() {
            continue;
        }
        while xmp.get(j).is_some_and(u8::is_ascii_whitespace) {
            j += 1;
        }
        if xmp.get(j) != Some(&b'=') {
            continue;
        }
        j += 1;
        while xmp.get(j).is_some_and(u8::is_ascii_whitespace) {
            j += 1;
        }
        let quote = *xmp.get(j)?;
        if quote != b'"' && quote != b'\'' {
            continue;
        }
        let start = j + 1;
        let end = start + xmp[start..].iter().position(|&b| b == quote)?;
        // Include one leading whitespace byte when removing an attribute cleanly.
        let full_start = at - 1;
        return Some(PropSpan {
            full_start,
            val_start: start,
            val_end: end,
            after: end + 1,
        });
    }
    None
}

/// Rating stored in a packet, clamped to 0..=5 (negative "rejected" reads as 0).
pub fn read_rating(xmp: &[u8]) -> Option<u8> {
    let span = locate_prop(xmp, b"xmp:Rating")?;
    let v: f32 = std::str::from_utf8(&xmp[span.val_start..span.val_end]).ok()?.trim().parse().ok()?;
    Some(v.round().clamp(0.0, 5.0) as u8)
}

/// Color label stored in `xmp:Label`, if present and non-empty.
pub fn read_label(xmp: &[u8]) -> Option<String> {
    let span = locate_prop(xmp, b"xmp:Label")?;
    let raw = std::str::from_utf8(&xmp[span.val_start..span.val_end]).ok()?;
    let label = xml_unescape(raw).trim().to_string();
    (!label.is_empty()).then_some(label)
}

/// Maps standard Lightroom / Bridge / Capture One `xmp:Label` names to Sift
/// flags (`1` picked, `-1` rejected). Unknown color labels return `None`.
pub fn label_to_flag(label: &str) -> Option<i8> {
    match label.trim().to_ascii_lowercase().as_str() {
        "green" | "approved" => Some(1),
        "red" | "rejected" => Some(-1),
        _ => None,
    }
}

/// Maps a Sift pick/reject flag (`1` picked, `-1` rejected, `0` unflagged)
/// to its standard XMP color label name.
pub fn flag_to_label(flag: i8) -> Option<&'static str> {
    match flag {
        1 => Some("Green"),
        -1 => Some("Red"),
        _ => None,
    }
}

/// Reads Sift's pick/reject flag mapped from `xmp:Label`, if recognized.
pub fn read_flag(xmp: &[u8]) -> Option<i8> {
    read_label(xmp).as_deref().and_then(label_to_flag)
}

/// Exposure compensation stored in Adobe Camera Raw `crs:Exposure2012` (in EV, `-5.0..=+5.0`).
pub fn read_exposure(xmp: &[u8]) -> Option<f32> {
    let span = locate_prop(xmp, b"crs:Exposure2012")?;
    let v: f32 = std::str::from_utf8(&xmp[span.val_start..span.val_end]).ok()?.trim().parse().ok()?;
    let rounded = (v.clamp(-5.0, 5.0) * 10.0).round() / 10.0;
    (rounded.abs() >= 0.05).then_some(rounded)
}

/// Locates `<dc:subject ...>...</dc:subject>` or self-closing `<dc:subject .../>`.
fn locate_subject_block(xmp: &[u8]) -> Option<(usize, usize)> {
    let mut from = 0;
    while let Some(i) = find(&xmp[from..], b"<dc:subject") {
        let start = from + i;
        let after_tag = start + b"<dc:subject".len();
        from = after_tag;
        let next = *xmp.get(after_tag)?;
        if !matches!(next, b'>' | b'/' | b' ' | b'\t' | b'\r' | b'\n') {
            continue;
        }
        let open_end = after_tag + xmp[after_tag..].iter().position(|&b| b == b'>')?;
        if open_end > start && xmp[open_end - 1] == b'/' {
            return Some((start, open_end + 1));
        }
        let close = open_end + 1 + find(&xmp[open_end + 1..], b"</dc:subject>")?;
        return Some((start, close + b"</dc:subject>".len()));
    }
    None
}

/// Keywords stored in `dc:subject` (`<rdf:Bag><rdf:li>...</rdf:li></rdf:Bag>`).
pub fn read_subjects(xmp: &[u8]) -> Vec<String> {
    let Some((start, end)) = locate_subject_block(xmp) else {
        return Vec::new();
    };
    let block = &xmp[start..end];
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(i) = find(&block[pos..], b"<rdf:li") {
        let tag_start = pos + i;
        let after_name = tag_start + b"<rdf:li".len();
        if !block.get(after_name).is_some_and(|&b| matches!(b, b'>' | b' ' | b'\t' | b'\r' | b'\n' | b'/')) {
            pos = after_name;
            continue;
        }
        let Some(gt_rel) = block[after_name..].iter().position(|&b| b == b'>') else {
            break;
        };
        let gt = after_name + gt_rel;
        if block[gt - 1] == b'/' {
            pos = gt + 1;
            continue;
        }
        let Some(close_rel) = find(&block[gt + 1..], b"</rdf:li>") else {
            break;
        };
        let val_bytes = &block[gt + 1..gt + 1 + close_rel];
        if let Ok(raw) = std::str::from_utf8(val_bytes) {
            let item = xml_unescape(raw).trim().to_string();
            if !item.is_empty() && !out.iter().any(|s: &String| s.eq_ignore_ascii_case(&item)) {
                out.push(item);
            }
        }
        pos = gt + 1 + close_rel + b"</rdf:li>".len();
    }
    out
}

/// Restores the original length by trimming or adding whitespace padding.
fn refit(mut out: Vec<u8>, target: usize, pad_at: usize) -> Patch {
    if out.len() < target {
        let fill = vec![b' '; target - out.len()];
        out.splice(pad_at..pad_at, fill);
        return Patch::Same(out);
    }
    let excess = out.len() - target;
    if excess == 0 {
        return Patch::Same(out);
    }
    // XMP packets end with whitespace padding before the trailer for exactly this purpose.
    if let Some(trailer) = rfind(&out, b"<?xpacket end") {
        let pad = out[..trailer].iter().rev().take_while(|b| b.is_ascii_whitespace()).count();
        if pad > excess {
            out.drain(trailer - excess..trailer);
            return Patch::Same(out);
        }
    }
    Patch::Resized(out)
}

pub fn set_rating(xmp: &[u8], rating: u8) -> Option<Patch> {
    let digit = [b'0' + rating.min(5)];
    if let Some(span) = locate_prop(xmp, b"xmp:Rating") {
        let mut out = xmp.to_vec();
        out.splice(span.val_start..span.val_end, digit);
        let pad_at = span.after + 1 - (span.val_end - span.val_start);
        return Some(refit(out, xmp.len(), pad_at));
    }
    // No rating yet: add the attribute to the first rdf:Description.
    let d = find(xmp, b"<rdf:Description")?;
    let close = d + xmp[d..].iter().position(|&b| b == b'>')?;
    let at = if xmp[close - 1] == b'/' { close - 1 } else { close };
    let mut add = String::new();
    if find(&xmp[..close], b"xmlns:xmp=").is_none() {
        add.push_str(&format!(" xmlns:xmp=\"{NS_XMP}\""));
    }
    add.push_str(&format!(" xmp:Rating=\"{}\"", rating.min(5)));
    let mut out = xmp.to_vec();
    out.splice(at..at, add.bytes());
    Some(refit(out, xmp.len(), at))
}

/// Sets or clears `xmp:Label` in an XMP packet, keeping byte length when padding allows.
pub fn set_label(xmp: &[u8], label: Option<&str>) -> Option<Patch> {
    let clean = label.map(str::trim).filter(|s| !s.is_empty());
    if let Some(span) = locate_prop(xmp, b"xmp:Label") {
        let mut out = xmp.to_vec();
        match clean {
            Some(val) => {
                let esc = xml_escape(val);
                let old_len = span.val_end - span.val_start;
                out.splice(span.val_start..span.val_end, esc.bytes());
                let pad_at = span.after + esc.len() - old_len;
                return Some(refit(out, xmp.len(), pad_at));
            }
            None => {
                out.drain(span.full_start..span.after);
                let pad_at = span.full_start.min(out.len());
                return Some(refit(out, xmp.len(), pad_at));
            }
        }
    }
    let Some(val) = clean else {
        return Some(Patch::Same(xmp.to_vec()));
    };
    let d = find(xmp, b"<rdf:Description")?;
    let close = d + xmp[d..].iter().position(|&b| b == b'>')?;
    let at = if xmp[close - 1] == b'/' { close - 1 } else { close };
    let mut add = String::new();
    if find(&xmp[..close], b"xmlns:xmp=").is_none() {
        add.push_str(&format!(" xmlns:xmp=\"{NS_XMP}\""));
    }
    add.push_str(&format!(" xmp:Label=\"{}\"", xml_escape(val)));
    let mut out = xmp.to_vec();
    out.splice(at..at, add.bytes());
    Some(refit(out, xmp.len(), at))
}

fn clean_subjects(subjects: &[String]) -> Vec<String> {
    let mut clean = Vec::new();
    for s in subjects {
        let t = s.trim();
        if !t.is_empty() && !clean.iter().any(|x: &String| x.eq_ignore_ascii_case(t)) {
            clean.push(t.to_string());
        }
    }
    clean
}

fn subject_xml(subjects: &[String]) -> String {
    if subjects.is_empty() {
        return String::new();
    }
    let mut xml = String::from("<dc:subject><rdf:Bag>");
    for s in subjects {
        xml.push_str("<rdf:li>");
        xml.push_str(&xml_escape(s));
        xml.push_str("</rdf:li>");
    }
    xml.push_str("</rdf:Bag></dc:subject>");
    xml
}

/// Sets or clears `dc:subject` keywords in an XMP packet, keeping byte length
/// when the packet has enough padding.
pub fn set_subjects(xmp: &[u8], subjects: &[String]) -> Option<Patch> {
    let clean = clean_subjects(subjects);
    let snippet = subject_xml(&clean);
    if let Some((start, end)) = locate_subject_block(xmp) {
        let mut out = xmp.to_vec();
        out.splice(start..end, snippet.bytes());
        let pad_at = start + snippet.len();
        return Some(refit(out, xmp.len(), pad_at));
    }
    if clean.is_empty() {
        return Some(Patch::Same(xmp.to_vec()));
    }
    let d = find(xmp, b"<rdf:Description")?;
    let close = d + xmp[d..].iter().position(|&b| b == b'>')?;
    let need_dc = find(&xmp[..close], b"xmlns:dc=").is_none();
    let dc_attr = if need_dc { format!(" xmlns:dc=\"{NS_DC}\"") } else { String::new() };
    let mut out = xmp.to_vec();
    if xmp[close - 1] == b'/' {
        let replacement = format!("{dc_attr}>{snippet}</rdf:Description>");
        let pad_at = close - 1 + replacement.len();
        out.splice(close - 1..=close, replacement.bytes());
        Some(refit(out, xmp.len(), pad_at))
    } else {
        let end_desc = close + 1 + find(&xmp[close + 1..], b"</rdf:Description>")?;
        let mut insert_pos = end_desc;
        if need_dc {
            out.splice(close..close, dc_attr.bytes());
            insert_pos += dc_attr.len();
        }
        out.splice(insert_pos..insert_pos, snippet.bytes());
        let pad_at = insert_pos + snippet.len();
        Some(refit(out, xmp.len(), pad_at))
    }
}

/// Sets or clears Adobe Camera Raw `crs:Exposure2012` in an XMP packet.
pub fn set_exposure(xmp: &[u8], ev: f32) -> Option<Patch> {
    let steps = if ev.is_finite() { (ev.clamp(-5.0, 5.0) * 10.0).round() as i32 } else { 0 };
    let val = (steps != 0).then(|| format!("{:+.2}", steps as f32 / 10.0));
    if let Some(span) = locate_prop(xmp, b"crs:Exposure2012") {
        let mut out = xmp.to_vec();
        match val {
            Some(v) => {
                let old_len = span.val_end - span.val_start;
                out.splice(span.val_start..span.val_end, v.bytes());
                let pad_at = span.after + v.len() - old_len;
                return Some(refit(out, xmp.len(), pad_at));
            }
            None => {
                out.drain(span.full_start..span.after);
                let pad_at = span.full_start.min(out.len());
                return Some(refit(out, xmp.len(), pad_at));
            }
        }
    }
    let Some(v) = val else {
        return Some(Patch::Same(xmp.to_vec()));
    };
    let d = find(xmp, b"<rdf:Description")?;
    let close = d + xmp[d..].iter().position(|&b| b == b'>')?;
    let at = if xmp[close - 1] == b'/' { close - 1 } else { close };
    let mut add = String::new();
    if find(&xmp[..close], b"xmlns:crs=").is_none() {
        add.push_str(&format!(" xmlns:crs=\"{NS_CRS}\""));
    }
    add.push_str(&format!(" crs:Exposure2012=\"{v}\""));
    let mut out = xmp.to_vec();
    out.splice(at..at, add.bytes());
    Some(refit(out, xmp.len(), at))
}

/// Locates the `<crs:ToneCurvePV2012>…</crs:ToneCurvePV2012>` element.
fn locate_curve_block(xmp: &[u8]) -> Option<(usize, usize)> {
    const OPEN: &[u8] = b"<crs:ToneCurvePV2012>";
    const CLOSE: &[u8] = b"</crs:ToneCurvePV2012>";
    let start = find(xmp, OPEN)?;
    let close = start + find(&xmp[start..], CLOSE)?;
    Some((start, close + CLOSE.len()))
}

/// The tone curve stored in Adobe Camera Raw `crs:ToneCurvePV2012`
/// (`<rdf:Seq><rdf:li>x, y</rdf:li>…`), unless it is the straight line.
pub fn read_curve(xmp: &[u8]) -> Option<Curve> {
    let (start, end) = locate_curve_block(xmp)?;
    let block = std::str::from_utf8(&xmp[start..end]).ok()?;
    let mut points = Vec::new();
    for item in block.split("<rdf:li>").skip(1) {
        let (x, y) = item.split("</rdf:li>").next()?.split_once(',')?;
        let v = |s: &str| s.trim().parse::<f32>().ok().map(|v| v.round().clamp(0.0, 255.0) as u8);
        points.push([v(x)?, v(y)?]);
    }
    Curve::new(points).filter(|c| !c.is_identity())
}

fn curve_xml(curve: &Curve) -> String {
    let mut xml = String::from("<crs:ToneCurvePV2012><rdf:Seq>");
    for [x, y] in curve.points() {
        xml.push_str(&format!("<rdf:li>{x}, {y}</rdf:li>"));
    }
    xml.push_str("</rdf:Seq></crs:ToneCurvePV2012>");
    xml
}

/// Sets or clears Adobe Camera Raw `crs:ToneCurvePV2012` in an XMP packet,
/// naming it `Custom` in `crs:ToneCurveName2012` as Lightroom does.
pub fn set_curve(xmp: &[u8], curve: Option<&Curve>) -> Option<Patch> {
    let curve = curve.filter(|c| !c.is_identity());
    if curve.is_none() && locate_curve_block(xmp).is_none() && locate_prop(xmp, b"crs:ToneCurveName2012").is_none() {
        return Some(Patch::Same(xmp.to_vec()));
    }
    let mut out = xmp.to_vec();
    // The name first: it is in the opening tag, before where the curve goes.
    match (locate_prop(&out, b"crs:ToneCurveName2012"), curve) {
        (Some(span), Some(_)) => {
            out.splice(span.val_start..span.val_end, b"Custom".iter().copied());
        }
        (Some(span), None) => {
            out.drain(span.full_start..span.after);
        }
        (None, Some(_)) => {
            let d = find(&out, b"<rdf:Description")?;
            let close = d + out[d..].iter().position(|&b| b == b'>')?;
            let at = if out[close - 1] == b'/' { close - 1 } else { close };
            let mut add = String::new();
            if find(&out[..close], b"xmlns:crs=").is_none() {
                add.push_str(&format!(" xmlns:crs=\"{NS_CRS}\""));
            }
            add.push_str(" crs:ToneCurveName2012=\"Custom\"");
            out.splice(at..at, add.bytes());
        }
        (None, None) => {}
    }
    let snippet = curve.map(curve_xml).unwrap_or_default();
    if let Some((start, end)) = locate_curve_block(&out) {
        out.splice(start..end, snippet.bytes());
        let pad_at = start + snippet.len();
        return Some(refit(out, xmp.len(), pad_at));
    }
    if snippet.is_empty() {
        let pad_at = find(&out, b"<rdf:Description").unwrap_or(0);
        return Some(refit(out, xmp.len(), pad_at));
    }
    let d = find(&out, b"<rdf:Description")?;
    let close = d + out[d..].iter().position(|&b| b == b'>')?;
    if out[close - 1] == b'/' {
        let replacement = format!(">{snippet}</rdf:Description>");
        let pad_at = close - 1 + replacement.len();
        out.splice(close - 1..=close, replacement.bytes());
        Some(refit(out, xmp.len(), pad_at))
    } else {
        let end_desc = close + 1 + find(&out[close + 1..], b"</rdf:Description>")?;
        out.splice(end_desc..end_desc, snippet.bytes());
        Some(refit(out, xmp.len(), end_desc + snippet.len()))
    }
}
/// True when `xmp` is a Sift-created packet carrying no rating, label, tags, exposure, or curve.
pub fn is_empty_sift_packet(xmp: &[u8]) -> bool {
    find(xmp, b"x:xmptk=\"Sift\"").is_some()
        && read_rating(xmp).unwrap_or(0) == 0
        && read_label(xmp).is_none()
        && read_subjects(xmp).is_empty()
        && read_exposure(xmp).is_none()
        && read_curve(xmp).is_none()
}

/// Deleting a sidecar requires stronger evidence than finding no Sift
/// settings. An editor may have added its own properties without changing
/// the creator tag. Only remove a packet matching our empty template.
pub(crate) fn disposable_packet(xmp: &[u8]) -> bool {
    if !is_empty_sift_packet(xmp) {
        return false;
    }
    fn skeleton(packet: &str) -> String {
        let mut xml: String = packet.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        // Clearing the last edit can leave these namespaces, an explicit
        // zero, or the paired tags used to hold a list.
        for field in [format!("xmlns:dc=\"{NS_DC}\""), format!("xmlns:crs=\"{NS_CRS}\""), "xmp:Rating=\"0\"".into()] {
            xml = xml.replacen(&field, "", 1);
        }
        xml.replacen("></rdf:Description>", "/>", 1)
    }
    let Ok(xml) = std::str::from_utf8(xmp) else { return false };
    skeleton(xml) == skeleton(std::str::from_utf8(&minimal_packet(0)).expect("Sift writes UTF-8"))
}

/// A standalone packet, used for sidecars and for files that have no XMP yet.
pub fn minimal_packet(rating: u8) -> Vec<u8> {
    minimal_packet_with(rating, None, &[])
}

/// A standalone XMP packet carrying optional rating, color label, and keywords.
pub fn minimal_packet_with(rating: u8, label: Option<&str>, subjects: &[String]) -> Vec<u8> {
    let clean = clean_subjects(subjects);
    let label_attr = label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|l| format!(" xmp:Label=\"{}\"", xml_escape(l)))
        .unwrap_or_default();
    let rating_attr = if rating > 0 || (label_attr.is_empty() && clean.is_empty()) {
        format!(" xmp:Rating=\"{}\"", rating.min(5))
    } else {
        String::new()
    };
    let dc_ns = if clean.is_empty() { "" } else { " xmlns:dc=\"http://purl.org/dc/elements/1.1/\"" };
    let body = subject_xml(&clean);
    let desc = if body.is_empty() {
        format!("<rdf:Description rdf:about=\"\" xmlns:xmp=\"{NS_XMP}\"{rating_attr}{label_attr}/>")
    } else {
        format!("<rdf:Description rdf:about=\"\" xmlns:xmp=\"{NS_XMP}\"{dc_ns}{rating_attr}{label_attr}>{body}</rdf:Description>")
    };
    format!(
        "<?xpacket begin=\"﻿\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n\
         <x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"Sift\">\n \
         <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n  \
         {desc}\n \
         </rdf:RDF>\n</x:xmpmeta>\n<?xpacket end=\"w\"?>"
    )
    .into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn same(p: Option<Patch>) -> Vec<u8> {
        match p {
            Some(Patch::Same(v)) => v,
            _ => panic!("expected an in-place patch"),
        }
    }

    fn bytes(p: Option<Patch>) -> Vec<u8> {
        match p {
            Some(Patch::Same(v)) | Some(Patch::Resized(v)) => v,
            None => panic!("expected a patch"),
        }
    }

    #[test]
    fn replaces_attribute_and_element_in_place() {
        let attr = b"<rdf:Description xmp:Rating=\"2\" a=\"b\"/>";
        let out = same(set_rating(attr, 5));
        assert_eq!(out.len(), attr.len());
        assert_eq!(read_rating(&out), Some(5));

        let elem = b"<rdf:Description><xmp:Rating>0</xmp:Rating></rdf:Description>";
        let out = same(set_rating(elem, 3));
        assert_eq!(out, b"<rdf:Description><xmp:Rating>3</xmp:Rating></rdf:Description>");
    }

    #[test]
    fn shorter_value_is_padded_outside_the_value() {
        let src = b"<rdf:Description xmp:Rating=\"-1\"/>";
        let out = same(set_rating(src, 4));
        assert_eq!(out, b"<rdf:Description xmp:Rating=\"4\" />");
    }

    #[test]
    fn inserts_using_packet_padding() {
        let src = format!(
            "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF><rdf:Description rdf:about=\"\" xmlns:xmp=\"{NS_XMP}\"/></rdf:RDF></x:xmpmeta>{}<?xpacket end=\"w\"?>",
            " ".repeat(64)
        );
        let out = same(set_rating(src.as_bytes(), 1));
        assert_eq!(out.len(), src.len());
        assert_eq!(read_rating(&out), Some(1));
        assert!(out.ends_with(b" <?xpacket end=\"w\"?>"));
    }

    #[test]
    fn grows_when_there_is_no_padding() {
        let src = b"<rdf:RDF><rdf:Description rdf:about=\"\"></rdf:Description></rdf:RDF>";
        match set_rating(src, 2) {
            Some(Patch::Resized(v)) => {
                assert_eq!(read_rating(&v), Some(2));
                assert!(find(&v, b"xmlns:xmp=").is_some());
            }
            _ => panic!("expected a resized packet"),
        }
    }

    #[test]
    fn minimal_packet_round_trips() {
        assert_eq!(read_rating(&minimal_packet(4)), Some(4));
    }

    #[test]
    fn label_round_trips_and_maps_to_flags() {
        let padded = format!(
            "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF><rdf:Description rdf:about=\"\" xmlns:xmp=\"{NS_XMP}\"/></rdf:RDF></x:xmpmeta>{}<?xpacket end=\"w\"?>",
            " ".repeat(64)
        );
        let green = same(set_label(padded.as_bytes(), Some("Green")));
        assert_eq!(green.len(), padded.len());
        assert_eq!(read_label(&green).as_deref(), Some("Green"));
        assert_eq!(read_flag(&green), Some(1));

        let red = same(set_label(&green, Some("Red")));
        assert_eq!(red.len(), padded.len());
        assert_eq!(read_label(&red).as_deref(), Some("Red"));
        assert_eq!(read_flag(&red), Some(-1));

        let cleared = same(set_label(&red, None));
        assert_eq!(cleared.len(), padded.len());
        assert_eq!(read_label(&cleared), None);
        assert_eq!(read_flag(&cleared), None);

        // Element form and Bridge aliases also read cleanly.
        let elem = b"<rdf:Description><xmp:Label>Approved</xmp:Label></rdf:Description>";
        assert_eq!(read_flag(elem), Some(1));
        let blue = b"<rdf:Description xmp:Label=\"Blue\"/>";
        assert_eq!(read_flag(blue), None);
    }

    #[test]
    fn subjects_round_trip_with_escaping_and_in_place_padding() {
        let padded = format!(
            "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF><rdf:Description rdf:about=\"\" xmlns:xmp=\"{NS_XMP}\"/></rdf:RDF></x:xmpmeta>{}<?xpacket end=\"w\"?>",
            " ".repeat(256)
        );
        let tags = vec!["人像".to_string(), "A & B <1>".to_string(), "人像".to_string()];
        let with_tags = same(set_subjects(padded.as_bytes(), &tags));
        assert_eq!(with_tags.len(), padded.len());
        assert_eq!(read_subjects(&with_tags), vec!["人像", "A & B <1>"]);

        let updated = same(set_subjects(&with_tags, &["Landscape".to_string()]));
        assert_eq!(read_subjects(&updated), vec!["Landscape"]);

        let cleared = same(set_subjects(&updated, &[]));
        assert!(read_subjects(&cleared).is_empty());

        // Resizes cleanly when there is no padding and preserves existing rating/label.
        let base = minimal_packet_with(4, Some("Green"), &[]);
        let grown = bytes(set_subjects(&base, &["Client".to_string(), "Hero".to_string()]));
        assert_eq!(read_rating(&grown), Some(4));
        assert_eq!(read_flag(&grown), Some(1));
        assert_eq!(read_subjects(&grown), vec!["Client", "Hero"]);
    }

    #[test]
    fn exposure_round_trips_in_place_and_clears() {
        let padded = format!(
            "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"Sift\"><rdf:RDF><rdf:Description rdf:about=\"\" xmlns:xmp=\"{NS_XMP}\"/></rdf:RDF></x:xmpmeta>{}<?xpacket end=\"w\"?>",
            " ".repeat(128)
        );
        let plus = same(set_exposure(padded.as_bytes(), 1.3));
        assert_eq!(plus.len(), padded.len());
        assert_eq!(read_exposure(&plus), Some(1.3));
        assert!(!is_empty_sift_packet(&plus));

        let minus = same(set_exposure(&plus, -2.5));
        assert_eq!(read_exposure(&minus), Some(-2.5));

        let cleared = same(set_exposure(&minus, 0.0));
        assert_eq!(read_exposure(&cleared), None);
        assert!(is_empty_sift_packet(&cleared));
    }

    #[test]
    fn curve_round_trips_with_its_name_and_clears() {
        let padded = format!(
            "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"Sift\"><rdf:RDF><rdf:Description rdf:about=\"\" xmlns:xmp=\"{NS_XMP}\"/></rdf:RDF></x:xmpmeta>{}<?xpacket end=\"w\"?>",
            " ".repeat(512)
        );
        let s = Curve::new([[0, 0], [64, 50], [192, 210], [255, 255]]).unwrap();
        let with = same(set_curve(padded.as_bytes(), Some(&s)));
        assert_eq!(with.len(), padded.len());
        assert_eq!(read_curve(&with), Some(s));
        assert!(find(&with, b"crs:ToneCurveName2012=\"Custom\"").is_some());
        assert!(find(&with, b"<rdf:li>64, 50</rdf:li>").is_some());
        assert!(!is_empty_sift_packet(&with));

        let other = Curve::new([[0, 20], [255, 235]]).unwrap();
        let changed = same(set_curve(&with, Some(&other)));
        assert_eq!(read_curve(&changed), Some(other));

        let exposed = same(set_exposure(&changed, 0.7));
        let cleared = same(set_curve(&exposed, None));
        assert_eq!(read_curve(&cleared), None);
        assert!(find(&cleared, b"ToneCurveName2012").is_none());
        assert_eq!(read_exposure(&cleared), Some(0.7));
        assert!(is_empty_sift_packet(&same(set_exposure(&cleared, 0.0))));

        // Lightroom's own straight line reads as no curve.
        let line = b"<rdf:Description><crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 0</rdf:li><rdf:li>255, 255</rdf:li></rdf:Seq></crs:ToneCurvePV2012></rdf:Description>";
        assert_eq!(read_curve(line), None);
    }
}
