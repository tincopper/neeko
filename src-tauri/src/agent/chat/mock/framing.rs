use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};

/// Read one Content-Length framed message. `None` on EOF.
pub(super) async fn read_frame<R: AsyncRead + Unpin>(reader: &mut BufReader<R>) -> Option<String> {
    let mut content_length: Option<usize> = None;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await.ok()?;
        if n == 0 {
            return None; // EOF
        }
        let trimmed = line.trim_end();
        if trimmed.is_empty() {
            break; // end of headers
        }
        if let Some(v) = trimmed.strip_prefix("Content-Length:") {
            content_length = v.trim().parse().ok();
        }
    }
    let len = content_length?;
    let mut body = vec![0u8; len];
    reader.read_exact(&mut body).await.ok()?;
    String::from_utf8(body).ok()
}

pub(super) async fn send<W: AsyncWrite + Unpin>(writer: &mut W, v: &Value) {
    let body = v.to_string();
    let frame = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
    let _ = writer.write_all(frame.as_bytes()).await;
    let _ = writer.flush().await;
}
