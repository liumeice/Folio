//! HTTP 公共层：超时、状态码映射、脱敏、SSE 缓冲。

use crate::{Result, TranslationError};
use reqwest::{Response, StatusCode};
use std::time::Duration;

pub const MAX_BODY: usize = 8 * 1024 * 1024;

pub fn client(timeout_secs: u64) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(timeout_secs.max(5)))
        .user_agent("Folio/1.0 (+https://folio.local)")
        .build()
        .map_err(|e| TranslationError::new("INVALID_CONFIG", format!("http client: {e}")))
}

/// 建连 + 响应头超时；响应体仍由 client 的总超时覆盖。
pub async fn send_with_first_byte(req: reqwest::RequestBuilder, first_byte_secs: u64) -> Result<Response> {
    let secs = if first_byte_secs == 0 { 60 } else { first_byte_secs.max(5) };
    let wait = Duration::from_secs(secs);
    match tokio::time::timeout(wait, req.send()).await {
        Ok(Ok(resp)) => Ok(resp),
        Ok(Err(e)) => Err(network_error(e)),
        Err(_) => Err(TranslationError::retryable("TIMEOUT", "first byte timeout")),
    }
}

pub fn map_status(status: StatusCode, body: &str, retry_after: Option<u64>) -> TranslationError {
    let snippet = redact(&truncate(body, 1200));
    let code = match status.as_u16() {
        401 | 403 => "AUTH",
        402 | 456 => "QUOTA",
        404 => "MODEL_NOT_FOUND",
        413 => "PAYLOAD_TOO_LARGE",
        429 => "RATE_LIMIT",
        400 | 422 => {
            let lower = body.to_ascii_lowercase();
            if lower.contains("context length") || lower.contains("context_length") || lower.contains("too many tokens")
            {
                "PAYLOAD_TOO_LARGE"
            } else if lower.contains("response_format")
                || lower.contains("json_object")
                || lower.contains("json_schema")
                || lower.contains("responseschema")
                || lower.contains("responsemimetype")
                || lower.contains("temperature")
                || lower.contains("top_p")
                || lower.contains("max_tokens")
                || lower.contains("max_completion_tokens")
                || lower.contains("maxoutputtokens")
                || lower.contains("think")
            {
                "PARAM_REJECTED"
            } else {
                "INVALID_RESPONSE"
            }
        }
        s if s >= 500 => "NETWORK",
        _ => "INVALID_RESPONSE",
    };
    let mut e = if matches!(status.as_u16(), 429) || status.is_server_error() {
        TranslationError::retryable(code, format!("HTTP {}: {snippet}", status.as_u16()))
    } else {
        TranslationError::new(code, format!("HTTP {}: {snippet}", status.as_u16()))
    };
    if let Some(ms) = retry_after {
        e = e.with_retry_after(ms);
    }
    e
}

pub fn network_error(e: reqwest::Error) -> TranslationError {
    if e.is_timeout() {
        TranslationError::retryable("TIMEOUT", e.to_string())
    } else {
        TranslationError::retryable("NETWORK", e.to_string())
    }
}

pub async fn read_text_limited(resp: Response) -> Result<String> {
    if resp.content_length().unwrap_or(0) as usize > MAX_BODY {
        return Err(TranslationError::new("INVALID_RESPONSE", "response body too large"));
    }
    let bytes = resp.bytes().await.map_err(network_error)?;
    if bytes.len() > MAX_BODY {
        return Err(TranslationError::new("INVALID_RESPONSE", "response body too large"));
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// 从缓冲区取出完整的 SSE 事件（以空行分隔），返回每个事件的 data 拼接串。
pub fn take_sse_events(buf: &mut String) -> Vec<String> {
    // 一次归一化 + 顺序扫描；旧实现对每个事件都重建整个残留 buffer，事件多时接近 O(n²)。
    let normalized = buf.replace("\r\n", "\n");
    let mut out = Vec::new();
    let mut start = 0usize;
    while let Some(pos) = normalized[start..].find("\n\n") {
        let end = start + pos;
        let block = &normalized[start..end];
        let mut data = Vec::new();
        for line in block.lines() {
            if let Some(v) = line.strip_prefix("data:") {
                data.push(v.trim_start().to_string());
            }
        }
        if !data.is_empty() {
            out.push(data.join("\n"));
        }
        start = end + 2;
    }
    *buf = normalized[start..].to_string();
    out
}

pub fn truncate(s: &str, n: usize) -> String {
    if s.len() <= n {
        return s.to_string();
    }
    let mut end = n;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &s[..end])
}

/// 日志/错误详情脱敏：Authorization、api-key、sign、query key。
pub fn redact(s: &str) -> String {
    let mut out = s.to_string();
    for key in ["authorization", "x-api-key", "api-key", "ocp-apim-subscription-key", "x-goog-api-key"] {
        out = redact_header(&out, key);
    }
    out = redact_query(&out, "key");
    out = redact_query(&out, "sign");
    out = redact_query(&out, "salt");
    out
}

fn redact_header(s: &str, key: &str) -> String {
    let lower = s.to_ascii_lowercase();
    let mut out = String::with_capacity(s.len());
    let mut from = 0usize;
    while let Some(p) = lower[from..].find(key) {
        let start = from + p;
        out.push_str(&s[from..start]);
        let mut end = start + key.len();
        while end < s.len() && s.as_bytes()[end] != b'\n' && s.as_bytes()[end] != b'\r' {
            end += 1;
        }
        out.push_str(&format!("{key}: ***"));
        from = end;
    }
    out.push_str(&s[from..]);
    out
}

fn redact_query(s: &str, key: &str) -> String {
    let needle = format!("{key}=");
    let lower = s.to_ascii_lowercase();
    let mut out = String::with_capacity(s.len());
    let mut from = 0usize;
    while let Some(p) = lower[from..].find(&needle) {
        let start = from + p;
        out.push_str(&s[from..start]);
        let value_start = start + needle.len();
        let mut end = value_start;
        while end < s.len() && !matches!(s.as_bytes()[end], b'&' | b' ' | b'\n' | b'\r' | b'"') {
            end += 1;
        }
        out.push_str(&format!("{key}=***"));
        from = end;
    }
    out.push_str(&s[from..]);
    out
}

pub fn json_path<'a>(value: &'a serde_json::Value, path: &str) -> Option<&'a serde_json::Value> {
    let mut cur = value;
    for part in path.split('.').filter(|p| !p.is_empty()) {
        if let Ok(idx) = part.parse::<usize>() {
            cur = cur.get(idx)?;
        } else {
            cur = cur.get(part)?;
        }
    }
    Some(cur)
}

pub fn json_strings(value: &serde_json::Value, path: &str) -> Vec<String> {
    let Some(v) = json_path(value, path) else { return Vec::new() };
    if let Some(arr) = v.as_array() {
        arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()
    } else if let Some(s) = v.as_str() {
        vec![s.to_string()]
    } else {
        Vec::new()
    }
}

pub fn retry_after_ms(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|s| s * 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_buffer_handles_crlf() {
        let mut b = "data: {\"a\":1}\r\n\r\ndata: x\ndata: y\n\n".to_string();
        let ev = take_sse_events(&mut b);
        assert_eq!(ev, vec!["{\"a\":1}".to_string(), "x\ny".to_string()]);
    }

    #[test]
    fn redacts_headers_and_query() {
        let s = "Authorization: Bearer abc\nx-api-key: kkk\n?key=secret&sign=zzz";
        let r = redact(s);
        assert!(!r.contains("abc"));
        assert!(!r.contains("kkk"));
        assert!(!r.contains("secret"));
        assert!(!r.contains("zzz"));
    }

    #[test]
    fn status_mapping() {
        assert_eq!(map_status(StatusCode::UNAUTHORIZED, "", None).code, "AUTH");
        assert_eq!(map_status(StatusCode::TOO_MANY_REQUESTS, "", Some(1000)).code, "RATE_LIMIT");
        assert_eq!(map_status(StatusCode::BAD_REQUEST, "context length exceeded", None).code, "PAYLOAD_TOO_LARGE");
        assert_eq!(map_status(StatusCode::BAD_REQUEST, "response_format unsupported", None).code, "PARAM_REJECTED");
    }
}
