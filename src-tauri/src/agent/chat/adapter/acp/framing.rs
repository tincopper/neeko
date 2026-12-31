use crate::common::agent::chat_launch::WireFormat;

// ── JSON-RPC framing (LSP-style Content-Length header) ──────────────────────

/// Encode one JSON-RPC message into a framed frame.
pub(super) fn encode_frame(body: &str, format: WireFormat) -> Vec<u8> {
    match format {
        WireFormat::Ndjson => format!("{body}\n").into_bytes(),
        WireFormat::ContentLength => {
            format!("Content-Length: {}\r\n\r\n{}", body.len(), body).into_bytes()
        }
    }
}

/// Try to decode one frame from `buf` using Content-Length format.
/// Returns `(body, consumed)` or `None` when more bytes are needed.
fn try_decode_frame_content_length(buf: &[u8]) -> Option<(String, usize)> {
    // Find the header/body separator (empty line).
    let sep = find_header_end(buf)?;
    let header = &buf[..sep];
    let header = String::from_utf8_lossy(header);
    let len = parse_content_length(&header)?;
    let body_start = sep + 4; // skip the full "\r\n\r\n" separator
    if buf.len() < body_start + len {
        return None; // body not fully buffered yet
    }
    let body = String::from_utf8_lossy(&buf[body_start..body_start + len]).into_owned();
    Some((body, body_start + len))
}

/// Try to decode one frame from `buf` using NDJSON format.
/// Returns `(body, consumed)` or `None` when more bytes are needed.
fn try_decode_frame_ndjson(buf: &[u8]) -> Option<(String, usize)> {
    // Find the next newline.
    let newline_pos = buf.iter().position(|&b| b == b'\n')?;
    let body = String::from_utf8_lossy(&buf[..newline_pos]).into_owned();
    // Skip the newline character (and optional \r before it).
    let consumed = newline_pos + 1;
    if body.is_empty() {
        // Skip empty lines and try to decode the next one.
        try_decode_frame_ndjson(&buf[consumed..])
    } else {
        Some((body, consumed))
    }
}

/// Try to decode one frame from `buf` using the given format.
pub(super) fn try_decode_frame(buf: &[u8], format: WireFormat) -> Option<(String, usize)> {
    match format {
        WireFormat::ContentLength => try_decode_frame_content_length(buf),
        WireFormat::Ndjson => try_decode_frame_ndjson(buf),
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_content_length(header: &str) -> Option<usize> {
    for line in header.lines() {
        if let Some(value) = line.strip_prefix("Content-Length:") {
            return value.trim().parse().ok();
        }
    }
    None
}

pub(super) fn next_rpc_id() -> i64 {
    use std::sync::atomic::{AtomicI64, Ordering};
    static NEXT_ID: AtomicI64 = AtomicI64::new(10);
    NEXT_ID.fetch_add(1, Ordering::Relaxed)
}
