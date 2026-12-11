//! Ollama 本地模型：`/api/tags` + `/api/chat`，NDJSON 流式，`think=false`。

use super::http::{self, client, map_status, network_error, read_text_limited, send_with_first_byte};
use super::prompt::{self, SegmentsResponse};
use crate::{
    ModelInfo, OllamaConfig, ProviderCapabilities, ProviderContext, ProviderKind, ProviderStatus, Result,
    TranslateChunk, TranslatedChunk, TranslationError, TranslationProvider, Usage,
};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

pub struct OllamaProvider {
    cfg: OllamaConfig,
    client: reqwest::Client,
}

impl OllamaProvider {
    pub fn new(cfg: OllamaConfig) -> Result<Self> {
        let client = client(cfg.timeout_secs)?;
        Ok(Self { cfg, client })
    }

    fn base(&self) -> String {
        self.cfg.base_url.trim().trim_end_matches('/').to_string()
    }

    fn local_error(&self, e: reqwest::Error) -> TranslationError {
        if e.is_timeout() {
            TranslationError::retryable("TIMEOUT", e.to_string())
        } else if e.is_connect() {
            TranslationError::retryable("LOCAL_SERVICE_DOWN", e.to_string())
        } else {
            TranslationError::retryable("NETWORK", e.to_string())
        }
    }

    async fn get_json(&self, path: &str) -> Result<Value> {
        let url = format!("{}{}", self.base(), path);
        let mut last: Option<TranslationError> = None;
        for attempt in 0..3u32 {
            match self.client.get(&url).send().await {
                Ok(resp) if resp.status().is_success() => {
                    let text = read_text_limited(resp).await?;
                    return serde_json::from_str(&text)
                        .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("ollama json: {e}")));
                }
                Ok(resp) => {
                    let status = resp.status();
                    let text = read_text_limited(resp).await.unwrap_or_default();
                    let err = map_local_status(status, &text);
                    if err.retryable && attempt < 2 {
                        tokio::time::sleep(Duration::from_millis(1000 * (1 << attempt))).await;
                        last = Some(err);
                        continue;
                    }
                    return Err(err);
                }
                Err(e) => {
                    let err = self.local_error(e);
                    if err.retryable && attempt < 2 {
                        tokio::time::sleep(Duration::from_millis(1000 * (1 << attempt))).await;
                        last = Some(err);
                        continue;
                    }
                    return Err(err);
                }
            }
        }
        Err(last.unwrap_or_else(|| TranslationError::retryable("LOCAL_SERVICE_DOWN", "ollama request failed")))
    }
}

fn map_local_status(status: reqwest::StatusCode, text: &str) -> TranslationError {
    match status.as_u16() {
        404 => TranslationError::new("MODEL_NOT_FOUND", http::redact(&http::truncate(text, 800))),
        500 if text.to_ascii_lowercase().contains("memory") => {
            TranslationError::new("LOCAL_OOM", http::redact(&http::truncate(text, 800)))
        }
        429 => TranslationError::retryable("RATE_LIMIT", http::redact(&http::truncate(text, 800))),
        _ => map_status(status, text, None),
    }
}

#[async_trait]
impl TranslationProvider for OllamaProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::Ollama
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            streaming: true,
            batch_text: false,
            glossary: true,
            model_list: true,
            local: true,
            requires_api_key: false,
            inline_strategy: crate::InlineStrategy::Placeholders,
        }
    }

    async fn probe(&self, _ctx: &ProviderContext) -> Result<ProviderStatus> {
        let start = Instant::now();
        let version = self.get_json("/api/version").await?;
        let tags = self.get_json("/api/tags").await?;
        let count = tags.get("models").and_then(|x| x.as_array()).map(|a| a.len()).unwrap_or(0);
        Ok(ProviderStatus {
            ok: true,
            latency_ms: start.elapsed().as_millis() as u64,
            model: Some(self.cfg.model.clone()),
            version: version.get("version").and_then(|x| x.as_str()).map(str::to_string),
            warnings: if count == 0 { vec!["Ollama is running but has no models".into()] } else { vec![] },
            effective: Some(format!("num_ctx={}, num_predict={}", self.cfg.num_ctx, self.cfg.num_predict)),
        })
    }

    async fn list_models(&self, _ctx: &ProviderContext) -> Result<Vec<ModelInfo>> {
        let v = self.get_json("/api/tags").await?;
        let mut out = Vec::new();
        if let Some(arr) = v.get("models").and_then(|x| x.as_array()) {
            for m in arr {
                if let Some(name) = m.get("name").and_then(|x| x.as_str()) {
                    out.push(ModelInfo { id: name.to_string(), name: None });
                }
            }
        }
        Ok(out)
    }

    async fn translate_chunk(&self, _ctx: &ProviderContext, chunk: TranslateChunk) -> Result<TranslatedChunk> {
        let rendered = prompt::render_chunk(&chunk);
        let system =
            prompt::system_prompt(&chunk.target_lang, chunk.source_lang.as_deref(), &chunk.options.custom_prompt);
        let user = prompt::user_prompt(&chunk, &rendered);

        // 上下文预算：prompt + num_predict + 512 ≤ num_ctx；不满足时让任务层二分。
        let prompt_tokens = crate::estimate_tokens(&system) + crate::estimate_tokens(&user);
        if prompt_tokens + self.cfg.num_predict as usize + 512 > self.cfg.num_ctx as usize {
            return Err(TranslationError::new(
                "PAYLOAD_TOO_LARGE",
                format!(
                    "ollama context budget exceeded: prompt={prompt_tokens}, num_predict={}, num_ctx={}",
                    self.cfg.num_predict, self.cfg.num_ctx
                ),
            ));
        }

        let url = format!("{}/api/chat", self.base());
        let mut body = json!({
            "model": self.cfg.model,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": user }
            ],
            "stream": true,
            "format": "json",
            "think": false,
            "options": {
                "temperature": self.cfg.temperature,
                "num_ctx": self.cfg.num_ctx,
                "num_predict": self.cfg.num_predict
            },
            "keep_alive": self.cfg.keep_alive
        });
        let mut think_sent = true;
        let mut format_sent = true;

        loop {
            let req = self.client.post(&url).json(&body);
            match send_with_first_byte(req, self.cfg.first_byte_secs).await {
                Ok(resp) if resp.status().is_success() => {
                    let out = read_ndjson_stream(resp).await?;
                    if out.truncated {
                        return Err(TranslationError::retryable(
                            "OUTPUT_TRUNCATED",
                            "ollama output was truncated (done_reason=length)",
                        ));
                    }
                    if out.text.trim().is_empty() {
                        return Err(TranslationError::new("INVALID_RESPONSE", "ollama returned empty content"));
                    }
                    let parsed: SegmentsResponse = prompt::extract_json(&out.text)?;
                    let segments = prompt::assemble(&rendered, &chunk.segments, &parsed)?;
                    return Ok(TranslatedChunk { segments, usage: out.usage, warnings: Vec::new() });
                }
                Ok(resp) => {
                    let status = resp.status();
                    let text = read_text_limited(resp).await.unwrap_or_default();
                    let lower = text.to_ascii_lowercase();
                    // 协议参数降级仍留在 Provider 层；网络/429/超时交给任务层。
                    if status == reqwest::StatusCode::BAD_REQUEST && format_sent && lower.contains("format") {
                        if let Some(o) = body.as_object_mut() {
                            o.remove("format");
                        }
                        format_sent = false;
                        continue;
                    }
                    if status == reqwest::StatusCode::BAD_REQUEST && think_sent && lower.contains("think") {
                        if let Some(o) = body.as_object_mut() {
                            o.remove("think");
                        }
                        think_sent = false;
                        continue;
                    }
                    return Err(map_local_status(status, &text));
                }
                Err(e) => return Err(e),
            }
        }
    }
}

struct NdjsonOut {
    text: String,
    usage: Option<Usage>,
    truncated: bool,
}

fn apply_ndjson_line(line: &str, out: &mut NdjsonOut) -> Result<()> {
    let line = line.trim();
    if line.is_empty() {
        return Ok(());
    }
    let Ok(v) = serde_json::from_str::<Value>(line) else { return Ok(()) };
    if let Some(err) = v.get("error").and_then(|x| x.as_str()) {
        return Err(TranslationError::new("INVALID_RESPONSE", format!("ollama error: {err}")));
    }
    if let Some(msg) = v.get("message") {
        if let Some(c) = msg.get("content").and_then(|x| x.as_str()) {
            out.text.push_str(c);
        }
    }
    let prompt = v.get("prompt_eval_count").and_then(|x| x.as_u64()).unwrap_or(0);
    let completion = v.get("eval_count").and_then(|x| x.as_u64()).unwrap_or(0);
    if prompt > 0 || completion > 0 {
        let usage = out.usage.get_or_insert_with(Usage::default);
        if prompt > 0 {
            usage.prompt_tokens = prompt;
        }
        if completion > 0 {
            usage.completion_tokens = completion;
        }
        usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
    }
    if v.get("done_reason").and_then(|x| x.as_str()) == Some("length") {
        out.truncated = true;
    }
    Ok(())
}

#[cfg(test)]
fn parse_ndjson(text: &str) -> Result<NdjsonOut> {
    let mut out = NdjsonOut { text: String::new(), usage: None, truncated: false };
    for line in text.lines() {
        apply_ndjson_line(line, &mut out)?;
    }
    Ok(out)
}

/// 逐块读取 NDJSON：Ollama 本地生成可能持续很久，不能等整包读完再解析。
async fn read_ndjson_stream(mut resp: reqwest::Response) -> Result<NdjsonOut> {
    let mut buf: Vec<u8> = Vec::new();
    let mut out = NdjsonOut { text: String::new(), usage: None, truncated: false };
    let mut total = 0usize;
    while let Some(chunk) = resp.chunk().await.map_err(network_error)? {
        total = total.saturating_add(chunk.len());
        if total > http::MAX_BODY {
            return Err(TranslationError::new("INVALID_RESPONSE", "response body too large"));
        }
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
            let line = String::from_utf8_lossy(&buf[..pos]).into_owned();
            buf.drain(..=pos);
            apply_ndjson_line(&line, &mut out)?;
        }
    }
    if !buf.is_empty() {
        let line = String::from_utf8_lossy(&buf).into_owned();
        apply_ndjson_line(&line, &mut out)?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ndjson_collects_content_and_usage() {
        let text = "{\"message\":{\"content\":\"{\\\"segments\\\":\"},\"done\":false}\n\
                    {\"message\":{\"content\":\"[]}\"},\"done\":true,\"done_reason\":\"stop\",\"prompt_eval_count\":10,\"eval_count\":5}\n";
        let out = parse_ndjson(text).unwrap();
        assert_eq!(out.text, "{\"segments\":[]}");
        assert_eq!(out.usage.unwrap().total_tokens, 15);
        assert!(!out.truncated);
    }

    #[test]
    fn detects_length_truncation() {
        let out = parse_ndjson("{\"message\":{\"content\":\"x\"},\"done\":true,\"done_reason\":\"length\"}\n").unwrap();
        assert!(out.truncated);
    }
}
