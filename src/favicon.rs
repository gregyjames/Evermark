use std::collections::HashSet;
use std::io::Cursor;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::CONTENT_TYPE;
use reqwest::redirect::Policy;
use serde::Serialize;
use url::{Host, Url};

use crate::error::AppError;

const MAX_HTML_BYTES: usize = 128 * 1024;
const MAX_ICON_BYTES: usize = 256 * 1024;
const MAX_ICON_DIM: u32 = 64;
const MAX_DECODE_DIM: u32 = 4096;
const MAX_DECODE_RGBA_BYTES: usize = 64 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);

static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    let is_this_network = octets[0] == 0;
    let is_cgnat = octets[0] == 100 && (octets[1] & 0b1100_0000) == 64;
    let is_ietf_protocol = octets[0] == 192 && octets[1] == 0 && octets[2] == 0;
    let is_benchmarking = octets[0] == 198 && (octets[1] & 0b1111_1110) == 18;
    let is_reserved = octets[0] >= 240;

    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
        || is_this_network
        || is_cgnat
        || is_ietf_protocol
        || is_benchmarking
        || is_reserved)
}

fn is_public_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_public_ipv4(v4);
    }
    let segments = ip.segments();
    let is_unique_local = (segments[0] & 0xfe00) == 0xfc00;
    let is_link_local = (segments[0] & 0xffc0) == 0xfe80;
    let is_site_local = (segments[0] & 0xffc0) == 0xfec0;
    let is_documentation = segments[0] == 0x2001 && segments[1] == 0x0db8;
    let is_discard =
        segments[0] == 0x0100 && segments[1] == 0 && segments[2] == 0 && segments[3] == 0;
    let is_ipv4_compatible = segments[..6] == [0; 6];

    !(ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || is_unique_local
        || is_link_local
        || is_site_local
        || is_documentation
        || is_discard
        || is_ipv4_compatible)
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_ipv4(v4),
        IpAddr::V6(v6) => is_public_ipv6(v6),
    }
}

fn validate_public_url(url: &Url) -> Result<(), AppError> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AppError::InvalidInput(
            "Enter a valid URL starting with https:// or http://".to_string(),
        ));
    }
    match url.host() {
        Some(Host::Ipv4(ip)) if is_public_ipv4(ip) => Ok(()),
        Some(Host::Ipv6(ip)) if is_public_ipv6(ip) => Ok(()),
        Some(Host::Ipv4(_) | Host::Ipv6(_)) => Err(AppError::InvalidInput(
            "URL must not point to a private or local network address.".to_string(),
        )),
        Some(Host::Domain(domain)) => {
            let normalized = domain.trim_end_matches('.').to_ascii_lowercase();
            if normalized == "localhost"
                || normalized.ends_with(".localhost")
                || normalized.ends_with(".local")
                || normalized.ends_with(".internal")
            {
                return Err(AppError::InvalidInput(
                    "URL must not point to a private or local host.".to_string(),
                ));
            }
            Ok(())
        }
        None => Err(AppError::InvalidInput(
            "Enter a valid URL starting with https:// or http://".to_string(),
        )),
    }
}

fn configured_proxy_hosts() -> HashSet<String> {
    let mut hosts = HashSet::new();
    for key in [
        "HTTP_PROXY",
        "http_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
    ] {
        let Ok(raw) = std::env::var(key) else {
            continue;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed = Url::parse(trimmed).or_else(|_| Url::parse(&format!("http://{trimmed}")));
        if let Ok(url) = parsed
            && let Some(host) = url.host_str()
        {
            hosts.insert(host.trim_end_matches('.').to_ascii_lowercase());
        }
    }
    hosts
}

struct PublicDnsResolver {
    trusted_proxy_hosts: HashSet<String>,
}

impl PublicDnsResolver {
    fn from_env() -> Self {
        Self {
            trusted_proxy_hosts: configured_proxy_hosts(),
        }
    }
}

impl Resolve for PublicDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        let is_trusted_proxy = self
            .trusted_proxy_hosts
            .contains(&host.trim_end_matches('.').to_ascii_lowercase());
        Box::pin(async move {
            let addrs = tauri::async_runtime::spawn_blocking(move || {
                (host.as_str(), 0u16)
                    .to_socket_addrs()
                    .map(|iter| iter.collect::<Vec<SocketAddr>>())
            })
            .await
            .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?
            .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?;

            if addrs.is_empty() {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "Host resolved to no addresses.",
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }
            if !is_trusted_proxy && addrs.iter().any(|addr| !is_public_ip(addr.ip())) {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "Blocked request to private or local network address.",
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }
            let iter: Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

fn http_client() -> &'static reqwest::Client {
    HTTP_CLIENT.get_or_init(|| {
        let redirect_policy = Policy::custom(|attempt| {
            if attempt.previous().len() >= MAX_REDIRECTS {
                return attempt.error("Too many redirects.");
            }
            if let Err(err) = validate_public_url(attempt.url()) {
                return attempt.error(err.to_string());
            }
            attempt.follow()
        });
        reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .user_agent("Evermark/1.5")
            .dns_resolver(Arc::new(PublicDnsResolver::from_env()))
            .redirect(redirect_policy)
            .build()
            .expect("failed to build HTTP client")
    })
}

fn append_prefix_chunk(buf: &mut Vec<u8>, chunk: &[u8], max_bytes: usize) -> bool {
    if buf.len() >= max_bytes {
        return true;
    }
    let remaining = max_bytes - buf.len();
    let take = chunk.len().min(remaining);
    buf.extend_from_slice(&chunk[..take]);
    buf.len() >= max_bytes
}

fn append_bounded_chunk(buf: &mut Vec<u8>, chunk: &[u8], max_bytes: usize) -> bool {
    let Some(new_len) = buf.len().checked_add(chunk.len()) else {
        return false;
    };
    if new_len > max_bytes {
        return false;
    }
    buf.extend_from_slice(chunk);
    true
}

async fn read_body_prefix(
    resp: &mut reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, reqwest::Error> {
    let mut buf = Vec::with_capacity(max_bytes.min(16 * 1024));
    while let Some(chunk) = resp.chunk().await? {
        if append_prefix_chunk(&mut buf, &chunk, max_bytes) {
            break;
        }
    }
    Ok(buf)
}

async fn read_body_bounded(resp: &mut reqwest::Response, max_bytes: usize) -> Option<Vec<u8>> {
    if resp.content_length().is_some_and(|n| n > max_bytes as u64) {
        return None;
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.ok()? {
        if !append_bounded_chunk(&mut buf, &chunk, max_bytes) {
            return None;
        }
    }
    Some(buf)
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageMetadata {
    pub title: Option<String>,
    pub description: Option<String>,
    pub icon_uri: Option<String>,
    pub cover_uri: Option<String>,
}

pub fn base64_encode(input: &[u8]) -> String {
    BASE64.encode(input)
}

pub fn format_data_uri(mime: &str, data: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64_encode(data))
}

pub fn is_allowed_image_mime(mime: &str) -> bool {
    matches!(
        mime.trim().to_ascii_lowercase().as_str(),
        "image/png"
            | "image/jpeg"
            | "image/jpg"
            | "image/gif"
            | "image/webp"
            | "image/x-icon"
            | "image/vnd.microsoft.icon"
            | "image/bmp"
            | "image/avif"
    )
}

pub fn parse_data_uri(uri: &str) -> Option<(String, Vec<u8>)> {
    let rest = uri.trim().strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    let mut parts = meta.split(';');
    let mime = parts.next().unwrap_or("").trim().to_ascii_lowercase();
    if !is_allowed_image_mime(&mime) {
        return None;
    }
    let is_base64 = parts.any(|p| p.trim().eq_ignore_ascii_case("base64"));
    if !is_base64 {
        return None;
    }
    let cleaned: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
    let decoded = BASE64.decode(cleaned.as_bytes()).ok()?;
    Some((mime, decoded))
}

fn downscale_rgba(rgba: &[u8], src_w: u32, src_h: u32, max_dim: u32) -> (u32, u32, Vec<u8>) {
    if src_w == 0 || src_h == 0 || (src_w <= max_dim && src_h <= max_dim) {
        return (src_w, src_h, rgba.to_vec());
    }
    let (dst_w, dst_h) = if src_w >= src_h {
        let h = ((src_h as f64) * (max_dim as f64) / (src_w as f64))
            .round()
            .max(1.0) as u32;
        (max_dim, h)
    } else {
        let w = ((src_w as f64) * (max_dim as f64) / (src_h as f64))
            .round()
            .max(1.0) as u32;
        (w, max_dim)
    };

    let mut out = vec![0u8; (dst_w * dst_h * 4) as usize];
    for dy in 0..dst_h {
        let y0 = (dy as u64 * src_h as u64 / dst_h as u64) as u32;
        let y1 = (((dy + 1) as u64 * src_h as u64) / dst_h as u64)
            .max(y0 as u64 + 1)
            .min(src_h as u64) as u32;
        for dx in 0..dst_w {
            let x0 = (dx as u64 * src_w as u64 / dst_w as u64) as u32;
            let x1 = (((dx + 1) as u64 * src_w as u64) / dst_w as u64)
                .max(x0 as u64 + 1)
                .min(src_w as u64) as u32;

            let mut acc = [0u64; 4];
            let mut count = 0u64;
            for sy in y0..y1 {
                for sx in x0..x1 {
                    let idx = ((sy * src_w + sx) * 4) as usize;
                    if idx + 3 < rgba.len() {
                        acc[0] += rgba[idx] as u64;
                        acc[1] += rgba[idx + 1] as u64;
                        acc[2] += rgba[idx + 2] as u64;
                        acc[3] += rgba[idx + 3] as u64;
                        count += 1;
                    }
                }
            }
            if let Some(r) = acc[0].checked_div(count) {
                let dst_idx = ((dy * dst_w + dx) * 4) as usize;
                out[dst_idx] = r as u8;
                out[dst_idx + 1] = (acc[1] / count) as u8;
                out[dst_idx + 2] = (acc[2] / count) as u8;
                out[dst_idx + 3] = (acc[3] / count) as u8;
            }
        }
    }
    (dst_w, dst_h, out)
}

fn encode_rgba_png(rgba: &[u8], w: u32, h: u32) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, w, h);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::High);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }
    Some(out)
}

fn decode_png_to_rgba(bytes: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let header_info = reader.info();
    if header_info.width == 0
        || header_info.height == 0
        || header_info.width > MAX_DECODE_DIM
        || header_info.height > MAX_DECODE_DIM
    {
        return None;
    }
    let rgba_bytes = (header_info.width as usize)
        .checked_mul(header_info.height as usize)?
        .checked_mul(4)?;
    if rgba_bytes > MAX_DECODE_RGBA_BYTES {
        return None;
    }
    let out_size = reader.output_buffer_size()?;
    if out_size > MAX_DECODE_RGBA_BYTES {
        return None;
    }
    let mut buf = vec![0u8; out_size];
    let info = reader.next_frame(&mut buf).ok()?;
    let raw = &buf[..info.buffer_size()];
    let rgba = match info.color_type {
        png::ColorType::Rgba => raw.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity((raw.len() / 3) * 4);
            for chunk in raw.as_chunks::<3>().0 {
                out.extend_from_slice(&[chunk[0], chunk[1], chunk[2], 255]);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity(raw.len() * 4);
            for &g in raw {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity((raw.len() / 2) * 4);
            for chunk in raw.as_chunks::<2>().0 {
                out.extend_from_slice(&[chunk[0], chunk[0], chunk[0], chunk[1]]);
            }
            out
        }
        png::ColorType::Indexed => return None,
    };
    Some((info.width, info.height, rgba))
}

pub fn optimize_icon_bytes(bytes: &[u8], mime: &str) -> (String, Vec<u8>) {
    match mime {
        "image/x-icon" | "image/vnd.microsoft.icon" => {
            let Ok(icon_dir) = ico::IconDir::read(Cursor::new(bytes)) else {
                return (mime.to_string(), bytes.to_vec());
            };
            let entries = icon_dir.entries();
            if entries.is_empty() {
                return (mime.to_string(), bytes.to_vec());
            }
            // Prefer smallest entry >= MAX_ICON_DIM; otherwise pick the largest available.
            let safe_entries: Vec<_> = entries
                .iter()
                .filter(|e| {
                    e.width() > 0
                        && e.height() > 0
                        && e.width() <= MAX_DECODE_DIM
                        && e.height() <= MAX_DECODE_DIM
                })
                .collect();
            let chosen = safe_entries
                .iter()
                .copied()
                .filter(|e| e.width() >= MAX_ICON_DIM && e.height() >= MAX_ICON_DIM)
                .min_by_key(|e| e.width().max(e.height()))
                .or_else(|| {
                    safe_entries
                        .iter()
                        .copied()
                        .max_by_key(|e| e.width().max(e.height()))
                });
            let Some(entry) = chosen else {
                return (mime.to_string(), bytes.to_vec());
            };
            let Ok(img) = entry.decode() else {
                return (mime.to_string(), bytes.to_vec());
            };
            let (w, h, rgba) =
                downscale_rgba(img.rgba_data(), img.width(), img.height(), MAX_ICON_DIM);
            if let Some(png_bytes) = encode_rgba_png(&rgba, w, h) {
                return ("image/png".to_string(), png_bytes);
            }
            (mime.to_string(), bytes.to_vec())
        }
        "image/png" => {
            let Some((src_w, src_h, rgba)) = decode_png_to_rgba(bytes) else {
                return (mime.to_string(), bytes.to_vec());
            };
            if src_w > MAX_ICON_DIM || src_h > MAX_ICON_DIM {
                let (w, h, scaled) = downscale_rgba(&rgba, src_w, src_h, MAX_ICON_DIM);
                if let Some(png_bytes) = encode_rgba_png(&scaled, w, h) {
                    return ("image/png".to_string(), png_bytes);
                }
            }
            (mime.to_string(), bytes.to_vec())
        }
        _ => (mime.to_string(), bytes.to_vec()),
    }
}

pub fn detect_image_mime(bytes: &[u8], content_type: Option<&str>) -> Option<&'static str> {
    if bytes.is_empty() {
        return None;
    }
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) || bytes.starts_with(&[0x00, 0x00, 0x02, 0x00])
    {
        return Some("image/x-icon");
    }

    if let Some(ct) = content_type {
        let lower = ct.to_ascii_lowercase();
        let mime = lower.split(';').next().unwrap_or("").trim();
        return match mime {
            "image/png" => Some("image/png"),
            "image/jpeg" | "image/jpg" => Some("image/jpeg"),
            "image/gif" => Some("image/gif"),
            "image/webp" => Some("image/webp"),
            "image/x-icon" | "image/vnd.microsoft.icon" => Some("image/x-icon"),
            _ => None,
        };
    }

    None
}

fn extract_attr(tag: &str, attr_name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let bytes = tag.as_bytes();
    let mut search_from = 0;

    while let Some(pos) = lower[search_from..].find(attr_name) {
        let start = search_from + pos;
        let before_ok =
            start == 0 || bytes[start - 1].is_ascii_whitespace() || bytes[start - 1] == b'<';
        let after = start + attr_name.len();
        search_from = after;
        if !before_ok {
            continue;
        }
        let mut idx = after;
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        if idx >= bytes.len() || bytes[idx] != b'=' {
            continue;
        }
        idx += 1;
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        if idx >= bytes.len() {
            return None;
        }
        let quote = bytes[idx];
        if quote == b'"' || quote == b'\'' {
            let val_start = idx + 1;
            let rest = &tag[val_start..];
            let end = rest.find(quote as char)?;
            return Some(rest[..end].trim().to_string());
        } else {
            let rest = &tag[idx..];
            let end = rest
                .find(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/')
                .unwrap_or(rest.len());
            return Some(rest[..end].trim().to_string());
        }
    }
    None
}

pub fn extract_icon_links(html: &str, base_url: &Url) -> Vec<Url> {
    let lower = html.to_ascii_lowercase();
    let mut primary = Vec::new();
    let mut touch = Vec::new();
    let mut cursor = 0;

    while let Some(rel_pos) = lower[cursor..].find("<link") {
        let start = cursor + rel_pos;
        let after_name = start + 5;
        let valid_boundary = lower
            .as_bytes()
            .get(after_name)
            .is_some_and(|b| b.is_ascii_whitespace());
        if !valid_boundary {
            cursor = after_name;
            continue;
        }
        let Some(end_rel) = html[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + end_rel];
        cursor = start + end_rel + 1;

        let Some(rel) = extract_attr(tag, "rel") else {
            continue;
        };
        let rel_lower = rel.to_ascii_lowercase();
        let is_touch = rel_lower.contains("apple-touch-icon");
        let is_icon = rel_lower.split_whitespace().any(|tok| tok == "icon");
        if !is_icon && !is_touch {
            continue;
        }

        let Some(href) = extract_attr(tag, "href").filter(|h| !h.is_empty()) else {
            continue;
        };
        let Ok(resolved) = base_url.join(&href) else {
            continue;
        };
        if !matches!(resolved.scheme(), "http" | "https") {
            continue;
        }

        if is_icon {
            if !primary.contains(&resolved) {
                primary.push(resolved);
            }
        } else if !touch.contains(&resolved) {
            touch.push(resolved);
        }
    }

    for url in touch {
        if !primary.contains(&url) {
            primary.push(url);
        }
    }
    primary
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after_amp = &rest[amp + 1..];
        if let Some(semi) = after_amp.find(';') {
            let entity = &after_amp[..semi];
            let decoded = match entity {
                "amp" => Some("&".to_string()),
                "lt" => Some("<".to_string()),
                "gt" => Some(">".to_string()),
                "quot" => Some("\"".to_string()),
                "apos" | "#39" => Some("'".to_string()),
                "nbsp" => Some(" ".to_string()),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string())
                }
                _ if entity.starts_with('#') => entity[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                _ => None,
            };
            if let Some(s) = decoded {
                out.push_str(&s);
                rest = &after_amp[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after_amp;
    }
    out.push_str(rest);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn extract_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut cursor = 0;
    while let Some(rel_pos) = lower[cursor..].find("<title") {
        let start = cursor + rel_pos;
        let after_name = start + 6;
        let valid_boundary = lower
            .as_bytes()
            .get(after_name)
            .is_some_and(|b| *b == b'>' || b.is_ascii_whitespace());
        if !valid_boundary {
            cursor = after_name;
            continue;
        }
        let Some(open_end_rel) = html[start..].find('>') else {
            break;
        };
        let content_start = start + open_end_rel + 1;
        let Some(close_rel) = lower[content_start..].find("</title>") else {
            break;
        };
        let raw = &html[content_start..content_start + close_rel];
        let cleaned = decode_html_entities(raw);
        if !cleaned.is_empty() {
            return Some(cleaned);
        }
        cursor = content_start + close_rel + 8;
    }

    let mut fallback = None;
    let mut cursor = 0;
    while let Some(rel_pos) = lower[cursor..].find("<meta") {
        let start = cursor + rel_pos;
        let after_name = start + 5;
        let valid_boundary = lower
            .as_bytes()
            .get(after_name)
            .is_some_and(|b| b.is_ascii_whitespace());
        if !valid_boundary {
            cursor = after_name;
            continue;
        }
        let Some(end_rel) = html[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + end_rel];
        cursor = start + end_rel + 1;

        let prop = extract_attr(tag, "property").map(|s| s.to_ascii_lowercase());
        let name = extract_attr(tag, "name").map(|s| s.to_ascii_lowercase());
        let is_og = matches!(prop.as_deref(), Some("og:title"));
        let is_twitter = matches!(name.as_deref(), Some("twitter:title"));
        if !is_og && !is_twitter {
            continue;
        }
        let Some(content) = extract_attr(tag, "content") else {
            continue;
        };
        let cleaned = decode_html_entities(&content);
        if cleaned.is_empty() {
            continue;
        }
        if is_og {
            return Some(cleaned);
        }
        if fallback.is_none() {
            fallback = Some(cleaned);
        }
    }

    fallback
}

pub fn extract_description(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut meta_desc = None;
    let mut twitter_desc = None;
    let mut cursor = 0;

    while let Some(rel_pos) = lower[cursor..].find("<meta") {
        let start = cursor + rel_pos;
        let after_name = start + 5;
        let valid_boundary = lower
            .as_bytes()
            .get(after_name)
            .is_some_and(|b| b.is_ascii_whitespace());
        if !valid_boundary {
            cursor = after_name;
            continue;
        }
        let Some(end_rel) = html[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + end_rel];
        cursor = start + end_rel + 1;

        let prop = extract_attr(tag, "property").map(|s| s.to_ascii_lowercase());
        let name = extract_attr(tag, "name").map(|s| s.to_ascii_lowercase());
        let is_og = matches!(prop.as_deref(), Some("og:description"));
        let is_desc = matches!(name.as_deref(), Some("description"));
        let is_twitter = matches!(name.as_deref(), Some("twitter:description"));
        if !is_og && !is_desc && !is_twitter {
            continue;
        }
        let Some(content) = extract_attr(tag, "content") else {
            continue;
        };
        let cleaned = decode_html_entities(&content);
        if cleaned.is_empty() {
            continue;
        }
        if is_og {
            return Some(cleaned);
        }
        if is_desc && meta_desc.is_none() {
            meta_desc = Some(cleaned);
        } else if is_twitter && twitter_desc.is_none() {
            twitter_desc = Some(cleaned);
        }
    }

    meta_desc.or(twitter_desc)
}

async fn fetch_first_valid_icon(client: &reqwest::Client, candidates: &[Url]) -> Option<String> {
    for candidate in candidates {
        if validate_public_url(candidate).is_err() {
            continue;
        }
        let Ok(mut resp) = client.get(candidate.clone()).send().await else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let ct = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let Some(bytes) = read_body_bounded(&mut resp, MAX_ICON_BYTES).await else {
            continue;
        };
        if bytes.is_empty() {
            continue;
        }
        if let Some(mime) = detect_image_mime(&bytes, ct.as_deref()) {
            return Some(format!("data:{mime};base64,{}", base64_encode(&bytes)));
        }
    }
    None
}

pub async fn fetch_page_metadata(
    page_url: &str,
    fetch_icon: bool,
    fetch_cover: bool,
) -> Result<PageMetadata, AppError> {
    let parsed = Url::parse(page_url.trim()).map_err(|_| {
        AppError::InvalidInput("Enter a valid URL starting with https:// or http://".to_string())
    })?;
    validate_public_url(&parsed)?;

    let yt_cover = if fetch_cover {
        youtube_thumbnail_url(&parsed)
    } else {
        None
    };

    let client = http_client();
    let mut final_url = parsed.clone();
    let mut candidates = Vec::new();
    let mut title = None;
    let mut description = None;
    let mut cover_uri = yt_cover;

    if let Ok(mut resp) = client.get(parsed.clone()).send().await
        && resp.status().is_success()
    {
        final_url = resp.url().clone();
        if let Ok(bytes) = read_body_prefix(&mut resp, MAX_HTML_BYTES).await {
            let html = String::from_utf8_lossy(&bytes);
            title = extract_title(&html);
            description = extract_description(&html);
            if fetch_cover && cover_uri.is_none() {
                cover_uri = extract_og_image(&html, &final_url).map(Into::into);
            }
            if fetch_icon {
                candidates = extract_icon_links(&html, &final_url);
            }
        }
    }

    let icon_uri = if fetch_icon {
        if let Ok(fallback) = final_url.join("/favicon.ico")
            && !candidates.contains(&fallback)
        {
            candidates.push(fallback);
        }
        fetch_first_valid_icon(client, &candidates).await
    } else {
        None
    };

    Ok(PageMetadata {
        title,
        description,
        icon_uri,
        cover_uri,
    })
}

pub async fn fetch_favicon_data_uri(page_url: &str) -> Result<String, AppError> {
    let parsed = Url::parse(page_url.trim()).map_err(|_| {
        AppError::InvalidInput("Enter a valid URL starting with https:// or http://".to_string())
    })?;
    validate_public_url(&parsed)?;

    let client = http_client();
    let mut candidates = Vec::new();
    let mut final_url = parsed.clone();

    if let Ok(mut resp) = client.get(parsed.clone()).send().await
        && resp.status().is_success()
    {
        final_url = resp.url().clone();
        if let Ok(bytes) = read_body_prefix(&mut resp, MAX_HTML_BYTES).await {
            let html = String::from_utf8_lossy(&bytes);
            candidates = extract_icon_links(&html, &final_url);
        }
    }

    if let Ok(fallback) = final_url.join("/favicon.ico")
        && !candidates.contains(&fallback)
    {
        candidates.push(fallback);
    }

    fetch_first_valid_icon(client, &candidates)
        .await
        .ok_or_else(|| AppError::InvalidInput("No favicon found for this site.".to_string()))
}

fn is_valid_youtube_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn youtube_thumbnail_url(url: &Url) -> Option<String> {
    let host = url.host_str()?.to_ascii_lowercase();
    let video_id = if host == "youtu.be" {
        url.path_segments()?
            .next()
            .filter(|s| is_valid_youtube_id(s))
            .map(str::to_string)
    } else if host == "youtube.com" || host.ends_with(".youtube.com") {
        let path = url.path();
        if path == "/watch" {
            url.query_pairs()
                .find(|(k, _)| k == "v")
                .map(|(_, v)| v.into_owned())
                .filter(|s| is_valid_youtube_id(s))
        } else {
            let mut segs = url.path_segments()?;
            match (segs.next(), segs.next()) {
                (Some("shorts" | "embed" | "live"), Some(id)) if is_valid_youtube_id(id) => {
                    return Some(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"));
                }
                _ => None,
            }
        }
    } else {
        None
    };

    if let Some(id) = video_id {
        return Some(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"));
    }
    None
}

pub fn extract_og_image(html: &str, base_url: &Url) -> Option<Url> {
    let lower = html.to_ascii_lowercase();
    let mut fallback = None;
    let mut cursor = 0;

    while let Some(rel_pos) = lower[cursor..].find("<meta") {
        let start = cursor + rel_pos;
        let after_name = start + 5;
        let valid_boundary = lower
            .as_bytes()
            .get(after_name)
            .is_some_and(|b| b.is_ascii_whitespace());
        if !valid_boundary {
            cursor = after_name;
            continue;
        }
        let Some(end_rel) = html[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + end_rel];
        cursor = start + end_rel + 1;

        let prop = extract_attr(tag, "property").map(|s| s.to_ascii_lowercase());
        let name = extract_attr(tag, "name").map(|s| s.to_ascii_lowercase());
        let is_og = matches!(prop.as_deref(), Some("og:image" | "og:image:secure_url"));
        let is_twitter = matches!(name.as_deref(), Some("twitter:image" | "twitter:image:src"));
        if !is_og && !is_twitter {
            continue;
        }

        let Some(content) = extract_attr(tag, "content").filter(|c| !c.is_empty()) else {
            continue;
        };
        let Ok(resolved) = base_url.join(&content) else {
            continue;
        };
        if validate_public_url(&resolved).is_err() {
            continue;
        }
        if is_og {
            return Some(resolved);
        }
        if fallback.is_none() {
            fallback = Some(resolved);
        }
    }

    fallback
}

pub async fn fetch_cover_uri(page_url: &str) -> Result<String, AppError> {
    let parsed = Url::parse(page_url.trim()).map_err(|_| {
        AppError::InvalidInput("Enter a valid URL starting with https:// or http://".to_string())
    })?;
    validate_public_url(&parsed)?;

    if let Some(yt) = youtube_thumbnail_url(&parsed) {
        return Ok(yt);
    }

    let client = http_client();

    let mut resp = client
        .get(parsed)
        .send()
        .await
        .map_err(|e| AppError::InvalidInput(format!("Could not load page: {e}")))?;
    if !resp.status().is_success() {
        return Err(AppError::InvalidInput(
            "No cover image found for this link.".to_string(),
        ));
    }
    let final_url = resp.url().clone();
    let bytes = read_body_prefix(&mut resp, MAX_HTML_BYTES)
        .await
        .map_err(|e| AppError::InvalidInput(format!("Could not read page: {e}")))?;
    let html = String::from_utf8_lossy(&bytes);

    extract_og_image(&html, &final_url)
        .map(|u| u.into())
        .ok_or_else(|| AppError::InvalidInput("No cover image found for this link.".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_and_prioritizes_icon_links() {
        let base = Url::parse("https://example.com/docs/intro").unwrap();
        let html = r#"
            <html><head>
              <link rel="stylesheet" href="/style.css">
              <link rel="apple-touch-icon" href="/apple.png">
              <link rel="shortcut icon" href='/favicon.png?v=2'>
              <link REL="icon" HREF="https://cdn.example.com/icon.svg" type="image/svg+xml">
            </head></html>
        "#;
        let links = extract_icon_links(html, &base);
        assert_eq!(
            links,
            vec![
                Url::parse("https://example.com/favicon.png?v=2").unwrap(),
                Url::parse("https://cdn.example.com/icon.svg").unwrap(),
                Url::parse("https://example.com/apple.png").unwrap(),
            ]
        );
    }

    #[test]
    fn detects_image_mime_and_rejects_html() {
        assert_eq!(
            detect_image_mime(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A], None),
            Some("image/png")
        );
        assert_eq!(
            detect_image_mime(&[0x00, 0x00, 0x01, 0x00, 0x01], None),
            Some("image/x-icon")
        );
        assert_eq!(
            detect_image_mime(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>", None),
            None
        );
        assert_eq!(
            detect_image_mime(b"not an image", Some("image/svg+xml")),
            None
        );
        assert_eq!(
            detect_image_mime(b"<!doctype html><html>404</html>", Some("text/html")),
            None
        );
        assert_eq!(detect_image_mime(b"", Some("image/png")), None);
    }

    #[test]
    fn resolves_youtube_thumbnail_urls() {
        assert_eq!(
            youtube_thumbnail_url(
                &Url::parse("https://www.youtube.com/watch?v=dQw4w9WgXcQ").unwrap()
            ),
            Some("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg".to_string())
        );
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://youtu.be/abc123XYZ").unwrap()),
            Some("https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg".to_string())
        );
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://youtube.com/shorts/short99").unwrap()),
            Some("https://i.ytimg.com/vi/short99/hqdefault.jpg".to_string())
        );
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://example.com/watch?v=1").unwrap()),
            None
        );
    }

    #[test]
    fn extracts_og_and_twitter_images() {
        let base = Url::parse("https://vimeo.com/12345").unwrap();
        let html = r#"
            <head>
              <meta name="twitter:image" content="/tw.jpg">
              <meta property="og:image" content="http://127.0.0.1/private.jpg">
              <meta property="og:image" content="https://cdn.vimeo.com/cover.jpg">
            </head>
        "#;
        assert_eq!(
            extract_og_image(html, &base),
            Some(Url::parse("https://cdn.vimeo.com/cover.jpg").unwrap())
        );
    }

    #[test]
    fn extracts_title_with_entity_decoding_and_og_fallback() {
        let html = r#"
            <head>
              <TITLE>
                Cats &amp; Dogs &#8212; A   Guide&#39;s &quot;Best&quot;
              </TITLE>
              <meta property="og:title" content="Ignored OG">
            </head>
        "#;
        assert_eq!(
            extract_title(html),
            Some("Cats & Dogs — A Guide's \"Best\"".to_string())
        );

        let fallback_html = r#"
            <head>
              <title>   </title>
              <meta name="twitter:title" content="Twitter Title">
              <meta property="og:title" content="OG &amp; Title">
            </head>
        "#;
        assert_eq!(extract_title(fallback_html), Some("OG & Title".to_string()));
    }

    #[test]
    fn extracts_description_with_priority_and_entities() {
        let html = r#"
            <head>
              <meta name="twitter:description" content="Twitter desc">
              <meta name="description" content="Meta &amp; desc">
              <meta property="og:description" content="OG &quot;desc&quot;">
            </head>
        "#;
        assert_eq!(extract_description(html), Some("OG \"desc\"".to_string()));

        let no_og = r#"
            <head>
              <meta name="twitter:description" content="Twitter desc">
              <meta name="description" content="Meta &amp; desc">
            </head>
        "#;
        assert_eq!(extract_description(no_og), Some("Meta & desc".to_string()));
    }

    #[test]
    fn parse_and_format_data_uri_roundtrip() {
        let bytes = b"\x89PNG\r\n\x1a\nhello";
        let uri = format_data_uri("image/png", bytes);
        let (mime, decoded) = parse_data_uri(&uri).unwrap();
        assert_eq!(mime, "image/png");
        assert_eq!(decoded, bytes);
        assert!(parse_data_uri("https://example.com/icon.png").is_none());
        assert!(parse_data_uri("data:image/svg+xml,<svg></svg>").is_none());
        assert!(parse_data_uri("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=").is_none());
        assert!(parse_data_uri("data:text/html;base64,PHNjcmlwdD4=").is_none());
        assert!(parse_data_uri("data:image/png\r\nX-Injected:1;base64,iVBORw0KGgo=").is_none());
        assert!(is_allowed_image_mime("image/x-icon"));
        assert!(!is_allowed_image_mime("image/svg+xml"));
        assert!(!is_allowed_image_mime("text/html"));
    }

    #[test]
    fn optimize_icon_bytes_downscales_large_png() {
        let rgba = vec![120u8; 128 * 128 * 4];
        let large_png = encode_rgba_png(&rgba, 128, 128).unwrap();
        let (mime, opt) = optimize_icon_bytes(&large_png, "image/png");
        assert_eq!(mime, "image/png");
        let (w, h, _) = decode_png_to_rgba(&opt).unwrap();
        assert_eq!((w, h), (64, 64));
    }

    #[test]
    fn optimize_icon_bytes_extracts_and_resizes_ico() {
        let mut icon_dir = ico::IconDir::new(ico::ResourceType::Icon);
        let img16 = ico::IconImage::from_rgba_data(16, 16, vec![10u8; 16 * 16 * 4]);
        let img128 = ico::IconImage::from_rgba_data(128, 128, vec![200u8; 128 * 128 * 4]);
        icon_dir.add_entry(ico::IconDirEntry::encode(&img16).unwrap());
        icon_dir.add_entry(ico::IconDirEntry::encode(&img128).unwrap());
        let mut buf = Vec::new();
        icon_dir.write(&mut buf).unwrap();

        let (mime, opt) = optimize_icon_bytes(&buf, "image/x-icon");
        assert_eq!(mime, "image/png");
        let (w, h, _) = decode_png_to_rgba(&opt).unwrap();
        assert_eq!((w, h), (64, 64));
    }

    #[test]
    fn is_public_ip_blocks_private_loopback_and_special_ranges() {
        assert!(is_public_ip("93.184.216.34".parse().unwrap()));
        assert!(is_public_ip("1.1.1.1".parse().unwrap()));
        assert!(is_public_ip(
            "2606:2800:220:1:248:1893:25c8:1946".parse().unwrap()
        ));

        for blocked in [
            "0.0.0.0",
            "10.0.0.1",
            "100.64.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "192.0.0.1",
            "192.0.2.1",
            "192.168.1.1",
            "198.18.0.1",
            "224.0.0.1",
            "240.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "fc00::1",
            "fd00::1",
            "fe80::1",
            "fec0::1",
            "2001:db8::1",
            "100::1",
            "ff02::1",
        ] {
            let ip: IpAddr = blocked.parse().unwrap();
            assert!(!is_public_ip(ip), "expected {blocked} to be blocked");
        }
    }

    #[test]
    fn validate_public_url_rejects_local_and_non_http_urls() {
        assert!(validate_public_url(&Url::parse("https://example.com/page").unwrap()).is_ok());
        assert!(validate_public_url(&Url::parse("http://93.184.216.34/").unwrap()).is_ok());

        for bad in [
            "http://127.0.0.1:47821/status",
            "http://[::1]:47821/status",
            "http://169.254.169.254/latest/meta-data/",
            "http://192.168.1.1/",
            "http://localhost/admin",
            "http://foo.localhost/",
            "http://router.local/",
            "http://metadata.internal/",
            "file:///etc/passwd",
            "javascript:alert(1)",
        ] {
            let url = Url::parse(bad).unwrap();
            assert!(
                validate_public_url(&url).is_err(),
                "expected {bad} to be rejected"
            );
        }
    }

    #[test]
    fn youtube_thumbnail_url_rejects_injection_ids() {
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://youtu.be/abc_123-XYZ").unwrap()),
            Some("https://i.ytimg.com/vi/abc_123-XYZ/hqdefault.jpg".to_string())
        );
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://youtu.be/abc_123-XYZ?t=42").unwrap()),
            Some("https://i.ytimg.com/vi/abc_123-XYZ/hqdefault.jpg".to_string())
        );
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://www.youtube.com/watch?v=../evil").unwrap()),
            None
        );
        assert_eq!(
            youtube_thumbnail_url(
                &Url::parse("https://www.youtube.com/watch?v=abc%2Fdef").unwrap()
            ),
            None
        );
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://youtu.be/bad.id").unwrap()),
            None
        );
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://youtu.be/bad%3Fx=1").unwrap()),
            None
        );
    }

    #[test]
    fn decode_png_to_rgba_rejects_oversized_dimensions() {
        let valid_edge_rgba = vec![0u8; 4096 * 4];
        let valid_edge_png = encode_rgba_png(&valid_edge_rgba, 4096, 1).unwrap();
        let (w, h, _) = decode_png_to_rgba(&valid_edge_png).unwrap();
        assert_eq!((w, h), (4096, 1));

        let oversized_rgba = vec![0u8; 4097 * 4];
        let oversized_png = encode_rgba_png(&oversized_rgba, 4097, 1).unwrap();
        assert!(decode_png_to_rgba(&oversized_png).is_none());
    }

    #[test]
    fn streaming_chunk_helpers_enforce_byte_caps() {
        let mut prefix = Vec::new();
        assert!(!append_prefix_chunk(&mut prefix, b"hello", 8));
        assert!(append_prefix_chunk(&mut prefix, b"world!", 8));
        assert_eq!(prefix, b"hellowor");

        let mut bounded = Vec::new();
        assert!(append_bounded_chunk(&mut bounded, b"hello", 8));
        assert!(!append_bounded_chunk(&mut bounded, b"world", 8));
        assert_eq!(bounded, b"hello");
    }
}
