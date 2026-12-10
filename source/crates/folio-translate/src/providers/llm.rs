//! 外接大模型：OpenAI 兼容 / Anthropic 原生 / Gemini 原生（§5.1）。

use super::http::{self, client, map_status, network_error, read_text_limited, take_sse_events};
use super::prompt::{self, RenderedChunk, SegmentsResponse};
use super::require_secret;
use crate::{
    ApiStyle, JsonMode, LlmCaps, LlmConfig, ModelInfo, ProviderCapabilities, ProviderContext, ProviderKind,
    ProviderStatus, Result, TranslateChunk, TranslatedChunk, TranslationError, TranslationProvider, Usage,
};
use async_trait::async_trait;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Response;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TokenField {
    MaxTokens,
    MaxCompletionTokens,
}

#[derive(Clone, Debug)]
struct RequestPlan {
    json_mode: JsonMode,
    temperature: bool,
    token_field: TokenField,
    stream: bool,
    stream_options: bool,
}

struct LlmOutput {
    text: String,
    usage: Option<Usage>,
    truncated: bool,
    effective: Option<String>,
}

pub struct LlmProvider {
    cfg: LlmConfig,
    client: reqwest::Client,
    rejected: Mutex<HashSet<String>>,
}

impl LlmProvider {
    pub fn new(cfg: LlmConfig) -> Result<Self> {
        if cfg.base_url.trim().is_empty() {
            return Err(TranslationError::new("INVALID_CONFIG", "LLM base URL is empty"));
        }
        if cfg.model.trim().is_empty() {
            return Err(TranslationError::new("INVALID_CONFIG", "LLM model is empty"));
        }
        let client = client(cfg.timeout_secs)?;
        Ok(Self { cfg, client, rejected: Mutex::new(HashSet::new()) })
    }

    fn rejected_set(&self) -> HashSet<String> {
        self.rejected.lock().map(|g| g.clone()).unwrap_or_default()
    }

    fn reject(&self, key: &str) {
        if let Ok(mut g) = self.rejected.lock() {
            g.insert(key.to_string());
        }
    }

    fn initial_plan(&self) -> RequestPlan {
        let rejected = self.rejected_set();
        let mut json_mode = self.cfg.caps.json_mode;
        loop {
            let key = format!("json:{}", json_name(json_mode));
            if rejected.contains(&key) {
                if let Some(next) = degrade(json_mode) {
                    json_mode = next;
                    continue;
                }
            }
            break;
        }
        let token_field = if rejected.contains("token:max_completion_tokens") {
            TokenField::MaxCompletionTokens
        } else {
            TokenField::MaxTokens
        };
        RequestPlan {
            json_mode,
            temperature: self.cfg.caps.supports_temperature && !rejected.contains("temperature"),
            token_field,
            stream: self.cfg.caps.supports_stream && !rejected.contains("stream"),
            stream_options: self.cfg.caps.supports_stream && !rejected.contains("stream_options"),
        }
    }

    fn chat_url(&self) -> String {
        let base = self.cfg.base_url.trim().trim_end_matches('/');
        if let Some(tpl) = self.cfg.caps.chat_path_template.as_deref().filter(|s| !s.trim().is_empty()) {
            return tpl
                .replace("{base}", base)
                .replace("{model}", &self.cfg.model)
                .replace("{apiVersion}", self.cfg.api_version.as_deref().unwrap_or("2024-06-01"));
        }
        match self.cfg.api_style {
            ApiStyle::OpenAiChat => {
                if base.ends_with("/chat/completions") {
                    base.to_string()
                } else {
                    format!("{base}/chat/completions")
                }
            }
            ApiStyle::AnthropicMessages => {
                if base.ends_with("/messages") {
                    base.to_string()
                } else if base.ends_with("/v1") {
                    format!("{base}/messages")
                } else {
                    format!("{base}/v1/messages")
                }
            }
            ApiStyle::GeminiGenerate => {
                if base.contains(":generateContent") || base.contains(":streamGenerateContent") {
                    base.to_string()
                } else {
                    let model = self.cfg.model.trim_start_matches("models/");
                    format!("{base}/models/{model}:generateContent")
                }
            }
        }
    }

    fn key_optional(&self) -> bool {
        let host = reqwest::Url::parse(&self.cfg.base_url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
            .unwrap_or_default();
        let local = host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]";
        local || matches!(self.cfg.vendor.as_str(), "lmstudio" | "ollama-compat" | "vllm")
    }

    fn headers(&self, ctx: &ProviderContext) -> Result<HeaderMap> {
        let mut h = HeaderMap::new();
        match self.cfg.api_style {
            ApiStyle::OpenAiChat => {
                let secret = ctx.secret.as_deref().filter(|s| !s.trim().is_empty());
                if let Some(secret) = secret {
                    let name = self.cfg.caps.auth_header.as_deref().unwrap_or("authorization");
                    if name.eq_ignore_ascii_case("authorization") {
                        h.insert(
                            reqwest::header::AUTHORIZATION,
                            HeaderValue::from_str(&format!("Bearer {secret}"))
                                .map_err(|_| TranslationError::new("INVALID_CONFIG", "invalid api key"))?,
                        );
                    } else {
                        h.insert(
                            HeaderName::from_bytes(name.as_bytes())
                                .map_err(|_| TranslationError::new("INVALID_CONFIG", "invalid auth header name"))?,
                            HeaderValue::from_str(secret)
                                .map_err(|_| TranslationError::new("INVALID_CONFIG", "invalid api key"))?,
                        );
                    }
                } else if !self.key_optional() {
                    return Err(TranslationError::new(
                        "NO_SECRET",
                        format!("provider {} requires an API key", ctx.profile.id),
                    ));
                }
            }
            ApiStyle::AnthropicMessages => {
                let secret = require_secret(ctx)?;
                h.insert(
                    HeaderName::from_static("x-api-key"),
                    HeaderValue::from_str(secret)
                        .map_err(|_| TranslationError::new("INVALID_CONFIG", "invalid api key"))?,
                );
                h.insert(HeaderName::from_static("anthropic-version"), HeaderValue::from_static("2023-06-01"));
            }
            ApiStyle::GeminiGenerate => {
                let secret = require_secret(ctx)?;
                h.insert(
                    HeaderName::from_static("x-goog-api-key"),
                    HeaderValue::from_str(secret)
                        .map_err(|_| TranslationError::new("INVALID_CONFIG", "invalid api key"))?,
                );
            }
        }
        for (k, v) in &self.cfg.extra_headers {
            let name = HeaderName::from_bytes(k.as_bytes())
                .map_err(|_| TranslationError::new("INVALID_CONFIG", format!("invalid header name: {k}")))?;
            let value = HeaderValue::from_str(v)
                .map_err(|_| TranslationError::new("INVALID_CONFIG", format!("invalid header value: {k}")))?;
            h.insert(name, value);
        }
        Ok(h)
    }

    async fn post_json(&self, url: &str, headers: &HeaderMap, body: &Value) -> Result<Response> {
        let mut last_err: Option<TranslationError> = None;
        for attempt in 0..3u32 {
            let mut req = self.client.post(url).headers(headers.clone()).json(body);
            if attempt > 0 {
                req = req.timeout(Duration::from_secs(self.cfg.timeout_secs.max(5)));
            }
            match req.send().await {
                Ok(resp) => {
                    if resp.status().is_success() {
                        return Ok(resp);
                    }
                    let status = resp.status();
                    let retry_after = http::retry_after_ms(resp.headers());
                    let text = read_text_limited(resp).await.unwrap_or_default();
                    let err = map_status(status, &text, retry_after);
                    if err.retryable && attempt < 2 {
                        let wait = err.retry_after_ms.unwrap_or(1000 * (1 << attempt));
                        tokio::time::sleep(Duration::from_millis(wait.min(8000))).await;
                        last_err = Some(err);
                        continue;
                    }
                    return Err(err);
                }
                Err(e) => {
                    let err = network_error(e);
                    if err.retryable && attempt < 2 {
                        tokio::time::sleep(Duration::from_millis(1000 * (1 << attempt))).await;
                        last_err = Some(err);
                        continue;
                    }
                    return Err(err);
                }
            }
        }
        Err(last_err.unwrap_or_else(|| TranslationError::retryable("NETWORK", "request failed")))
    }

    async fn call_once(
        &self,
        ctx: &ProviderContext,
        chunk: &TranslateChunk,
        rendered: &RenderedChunk,
        plan: &RequestPlan,
    ) -> Result<LlmOutput> {
        let headers = self.headers(ctx)?;
        let system =
            prompt::system_prompt(&chunk.target_lang, chunk.source_lang.as_deref(), &chunk.options.custom_prompt);
        let user = prompt::user_prompt(chunk, rendered);
        match self.cfg.api_style {
            ApiStyle::OpenAiChat => self.call_openai(&headers, &system, &user, plan).await,
            ApiStyle::AnthropicMessages => self.call_anthropic(&headers, &system, &user, plan).await,
            ApiStyle::GeminiGenerate => self.call_gemini(&headers, &system, &user, plan).await,
        }
    }

    fn openai_body(&self, system: &str, user: &str, plan: &RequestPlan) -> Value {
        let mut body = json!({
            "model": self.cfg.model,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": user }
            ],
            "stream": plan.stream,
        });
        if plan.temperature {
            body["temperature"] = json!(self.cfg.temperature);
        }
        match plan.token_field {
            TokenField::MaxTokens => body["max_tokens"] = json!(self.cfg.max_tokens),
            TokenField::MaxCompletionTokens => body["max_completion_tokens"] = json!(self.cfg.max_tokens),
        }
        if plan.stream && plan.stream_options {
            body["stream_options"] = json!({ "include_usage": true });
        }
        match plan.json_mode {
            JsonMode::JsonObject => body["response_format"] = json!({ "type": "json_object" }),
            JsonMode::JsonSchemaStrict => {
                body["response_format"] = json!({
                    "type": "json_schema",
                    "json_schema": { "name": "segments", "strict": true, "schema": segments_schema() }
                });
            }
            JsonMode::PromptOnly => {}
        }
        body
    }

    async fn call_openai(
        &self,
        headers: &HeaderMap,
        system: &str,
        user: &str,
        plan: &RequestPlan,
    ) -> Result<LlmOutput> {
        let body = self.openai_body(system, user, plan);
        let resp = self.post_json(&self.chat_url(), headers, &body).await?;
        if plan.stream && is_sse(resp.headers()) {
            let text = read_limited(resp).await?;
            let mut out = parse_openai_sse(&text, self.cfg.caps.reasoning_delta_key.as_deref())?;
            out.effective = Some(effective_label(self.cfg.api_style, plan.json_mode));
            Ok(out)
        } else {
            let text = read_limited(resp).await?;
            parse_openai_json(&text)
        }
    }

    async fn call_anthropic(
        &self,
        headers: &HeaderMap,
        system: &str,
        user: &str,
        plan: &RequestPlan,
    ) -> Result<LlmOutput> {
        let mut body = json!({
            "model": self.cfg.model,
            "system": system,
            "messages": [{ "role": "user", "content": user }],
            "max_tokens": self.cfg.max_tokens,
            "stream": plan.stream,
        });
        if plan.temperature {
            body["temperature"] = json!(self.cfg.temperature);
        }
        if plan.json_mode == JsonMode::JsonSchemaStrict {
            body["tools"] = json!([{
                "name": "translate_segments",
                "description": "Return the translated segments",
                "input_schema": segments_schema()
            }]);
            body["tool_choice"] = json!({ "type": "tool", "name": "translate_segments" });
        }
        let resp = self.post_json(&self.chat_url(), headers, &body).await?;
        let text = read_limited(resp).await?;
        let mut out = if plan.stream && text.contains("event:") || text.contains("data:") {
            parse_anthropic_sse(&text)?
        } else {
            parse_anthropic_json(&text)?
        };
        out.effective = Some(effective_label(self.cfg.api_style, plan.json_mode));
        Ok(out)
    }

    async fn call_gemini(
        &self,
        headers: &HeaderMap,
        system: &str,
        user: &str,
        plan: &RequestPlan,
    ) -> Result<LlmOutput> {
        let base = self.cfg.base_url.trim().trim_end_matches('/');
        let model = self.cfg.model.trim_start_matches("models/");
        let url = if base.contains(":generateContent") {
            base.to_string()
        } else if plan.stream {
            format!("{base}/models/{model}:streamGenerateContent?alt=sse")
        } else {
            format!("{base}/models/{model}:generateContent")
        };
        let mut generation = json!({
            "temperature": self.cfg.temperature,
            "maxOutputTokens": self.cfg.max_tokens,
        });
        if !plan.temperature {
            if let Some(o) = generation.as_object_mut() {
                o.remove("temperature");
            }
        }
        match plan.json_mode {
            JsonMode::JsonObject => {
                generation["responseMimeType"] = json!("application/json");
            }
            JsonMode::JsonSchemaStrict => {
                generation["responseMimeType"] = json!("application/json");
                generation["responseSchema"] = segments_schema();
            }
            JsonMode::PromptOnly => {}
        }
        let body = json!({
            "systemInstruction": { "parts": [{ "text": system }] },
            "contents": [{ "role": "user", "parts": [{ "text": user }] }],
            "generationConfig": generation
        });
        let resp = self.post_json(&url, headers, &body).await?;
        let text = read_limited(resp).await?;
        let mut out =
            if plan.stream && text.contains("data:") { parse_gemini_sse(&text)? } else { parse_gemini_json(&text)? };
        out.effective = Some(effective_label(self.cfg.api_style, plan.json_mode));
        Ok(out)
    }
}

async fn read_limited(resp: Response) -> Result<String> {
    read_text_limited(resp).await
}

fn is_sse(headers: &HeaderMap) -> bool {
    headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.contains("text/event-stream"))
        .unwrap_or(false)
}

fn json_name(m: JsonMode) -> &'static str {
    match m {
        JsonMode::JsonObject => "json_object",
        JsonMode::JsonSchemaStrict => "json_schema_strict",
        JsonMode::PromptOnly => "prompt_only",
    }
}

fn degrade(m: JsonMode) -> Option<JsonMode> {
    match m {
        JsonMode::JsonSchemaStrict => Some(JsonMode::JsonObject),
        JsonMode::JsonObject => Some(JsonMode::PromptOnly),
        JsonMode::PromptOnly => None,
    }
}

fn api_name(style: ApiStyle) -> &'static str {
    match style {
        ApiStyle::OpenAiChat => "openai_chat",
        ApiStyle::AnthropicMessages => "anthropic_messages",
        ApiStyle::GeminiGenerate => "gemini_generate",
    }
}

fn effective_label(style: ApiStyle, mode: JsonMode) -> String {
    format!("{} / {}", api_name(style), json_name(mode))
}

fn segments_schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["segments"],
        "properties": {
            "segments": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["id", "text"],
                    "properties": {
                        "id": { "type": "string" },
                        "text": { "type": "string" }
                    }
                }
            }
        }
    })
}

fn parse_openai_json(text: &str) -> Result<LlmOutput> {
    let v: Value = serde_json::from_str(text)
        .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("openai json: {e}")))?;
    let content = v
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .unwrap_or("");
    if content.trim().is_empty() {
        return Err(TranslationError::new("INVALID_RESPONSE", "openai response has empty content"));
    }
    let finish = v
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("finish_reason"))
        .and_then(|x| x.as_str())
        .unwrap_or("");
    Ok(LlmOutput { text: content.to_string(), usage: openai_usage(&v), truncated: finish == "length", effective: None })
}

fn openai_usage(v: &Value) -> Option<Usage> {
    let u = v.get("usage")?;
    let prompt = u.get("prompt_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
    let completion = u.get("completion_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
    Some(Usage { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion })
}

fn parse_openai_sse(text: &str, reasoning_key: Option<&str>) -> Result<LlmOutput> {
    let mut buf = text.to_string();
    let events = take_sse_events(&mut buf);
    if events.is_empty() {
        // 有些网关忽略 stream 返回普通 JSON
        return parse_openai_json(text);
    }
    let mut out = String::new();
    let mut usage = None;
    let mut finish = String::new();
    for ev in events {
        if ev.trim() == "[DONE]" {
            break;
        }
        let Ok(v) = serde_json::from_str::<Value>(&ev) else { continue };
        if let Some(u) = openai_usage(&v) {
            usage = Some(u);
        }
        if let Some(choices) = v.get("choices").and_then(|x| x.as_array()) {
            for ch in choices {
                if let Some(delta) = ch.get("delta") {
                    if let Some(s) = delta.get("content").and_then(|x| x.as_str()) {
                        out.push_str(s);
                    }
                    if let Some(key) = reasoning_key {
                        if let Some(s) = delta.get(key).and_then(|x| x.as_str()) {
                            let _ = s; // 思考内容不拼进译文
                        }
                    }
                }
                if let Some(fr) = ch.get("finish_reason").and_then(|x| x.as_str()) {
                    finish = fr.to_string();
                }
            }
        }
    }
    if out.trim().is_empty() {
        return Err(TranslationError::new("INVALID_RESPONSE", "openai stream has empty content"));
    }
    Ok(LlmOutput { text: out, usage, truncated: finish == "length", effective: None })
}

fn parse_anthropic_json(text: &str) -> Result<LlmOutput> {
    let v: Value = serde_json::from_str(text)
        .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("anthropic json: {e}")))?;
    let mut out = String::new();
    if let Some(blocks) = v.get("content").and_then(|c| c.as_array()) {
        for b in blocks {
            match b.get("type").and_then(|x| x.as_str()) {
                Some("text") => out.push_str(b.get("text").and_then(|x| x.as_str()).unwrap_or("")),
                Some("tool_use") => {
                    if let Some(input) = b.get("input") {
                        out = serde_json::to_string(input).unwrap_or_default();
                    }
                }
                _ => {}
            }
        }
    }
    if out.trim().is_empty() {
        return Err(TranslationError::new("INVALID_RESPONSE", "anthropic response has empty content"));
    }
    let stop = v.get("stop_reason").and_then(|x| x.as_str()).unwrap_or("");
    let usage = v.get("usage").map(|u| Usage {
        prompt_tokens: u.get("input_tokens").and_then(|x| x.as_u64()).unwrap_or(0),
        completion_tokens: u.get("output_tokens").and_then(|x| x.as_u64()).unwrap_or(0),
        total_tokens: 0,
    });
    let usage = usage.map(|mut u| {
        u.total_tokens = u.prompt_tokens + u.completion_tokens;
        u
    });
    Ok(LlmOutput { text: out, usage, truncated: stop == "max_tokens", effective: None })
}

fn parse_anthropic_sse(text: &str) -> Result<LlmOutput> {
    let mut buf = text.to_string();
    let events = take_sse_events(&mut buf);
    let mut out = String::new();
    let mut tool_json = String::new();
    let mut usage: Option<Usage> = None;
    let mut stop = String::new();
    for ev in events {
        let Ok(v) = serde_json::from_str::<Value>(&ev) else { continue };
        let ty = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
        match ty {
            "message_start" => {
                if let Some(u) = v.get("message").and_then(|m| m.get("usage")) {
                    usage = Some(Usage {
                        prompt_tokens: u.get("input_tokens").and_then(|x| x.as_u64()).unwrap_or(0),
                        completion_tokens: 0,
                        total_tokens: 0,
                    });
                }
            }
            "content_block_delta" => {
                if let Some(delta) = v.get("delta") {
                    match delta.get("type").and_then(|x| x.as_str()) {
                        Some("text_delta") => {
                            out.push_str(delta.get("text").and_then(|x| x.as_str()).unwrap_or(""));
                        }
                        Some("input_json_delta") => {
                            tool_json.push_str(delta.get("partial_json").and_then(|x| x.as_str()).unwrap_or(""));
                        }
                        _ => {}
                    }
                }
            }
            "message_delta" => {
                if let Some(s) = v.get("delta").and_then(|d| d.get("stop_reason")).and_then(|x| x.as_str()) {
                    stop = s.to_string();
                }
                if let Some(u) = v.get("usage") {
                    let completion = u.get("output_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
                    let base = usage.get_or_insert(Usage::default());
                    base.completion_tokens = completion;
                    base.total_tokens = base.prompt_tokens + completion;
                }
            }
            _ => {}
        }
    }
    if !tool_json.trim().is_empty() {
        out = tool_json;
    }
    if out.trim().is_empty() {
        return Err(TranslationError::new("INVALID_RESPONSE", "anthropic stream has empty content"));
    }
    Ok(LlmOutput { text: out, usage, truncated: stop == "max_tokens", effective: None })
}

fn parse_gemini_json(text: &str) -> Result<LlmOutput> {
    let v: Value = serde_json::from_str(text)
        .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("gemini json: {e}")))?;
    let mut out = String::new();
    if let Some(cands) = v.get("candidates").and_then(|c| c.as_array()) {
        if let Some(c) = cands.first() {
            if let Some(parts) = c.get("content").and_then(|x| x.get("parts")).and_then(|x| x.as_array()) {
                for p in parts {
                    if p.get("thought").and_then(|x| x.as_bool()).unwrap_or(false) {
                        continue;
                    }
                    if let Some(t) = p.get("text").and_then(|x| x.as_str()) {
                        out.push_str(t);
                    }
                }
            }
        }
    }
    if out.trim().is_empty() {
        return Err(TranslationError::new("INVALID_RESPONSE", "gemini response has empty content"));
    }
    let finish = v
        .get("candidates")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("finishReason"))
        .and_then(|x| x.as_str())
        .unwrap_or("");
    let usage = v.get("usageMetadata").map(|u| {
        let p = u.get("promptTokenCount").and_then(|x| x.as_u64()).unwrap_or(0);
        let c = u.get("candidatesTokenCount").and_then(|x| x.as_u64()).unwrap_or(0);
        Usage { prompt_tokens: p, completion_tokens: c, total_tokens: p + c }
    });
    Ok(LlmOutput { text: out, usage, truncated: finish == "MAX_TOKENS", effective: None })
}

fn parse_gemini_sse(text: &str) -> Result<LlmOutput> {
    let mut buf = text.to_string();
    let events = take_sse_events(&mut buf);
    if events.is_empty() {
        return parse_gemini_json(text);
    }
    let mut out = String::new();
    let mut finish = String::new();
    let mut usage: Option<Usage> = None;
    for ev in events {
        let Ok(v) = serde_json::from_str::<Value>(&ev) else { continue };
        if let Some(cands) = v.get("candidates").and_then(|c| c.as_array()) {
            if let Some(c) = cands.first() {
                if let Some(parts) = c.get("content").and_then(|x| x.get("parts")).and_then(|x| x.as_array()) {
                    for p in parts {
                        if p.get("thought").and_then(|x| x.as_bool()).unwrap_or(false) {
                            continue;
                        }
                        if let Some(t) = p.get("text").and_then(|x| x.as_str()) {
                            out.push_str(t);
                        }
                    }
                }
                if let Some(f) = c.get("finishReason").and_then(|x| x.as_str()) {
                    finish = f.to_string();
                }
            }
        }
        if let Some(u) = v.get("usageMetadata") {
            let p = u.get("promptTokenCount").and_then(|x| x.as_u64()).unwrap_or(0);
            let c = u.get("candidatesTokenCount").and_then(|x| x.as_u64()).unwrap_or(0);
            usage = Some(Usage { prompt_tokens: p, completion_tokens: c, total_tokens: p + c });
        }
    }
    if out.trim().is_empty() {
        return Err(TranslationError::new("INVALID_RESPONSE", "gemini stream has empty content"));
    }
    Ok(LlmOutput { text: out, usage, truncated: finish == "MAX_TOKENS", effective: None })
}

#[async_trait]
impl TranslationProvider for LlmProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::Llm
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            streaming: self.cfg.caps.supports_stream,
            batch_text: false,
            glossary: true,
            model_list: self.cfg.caps.has_models_endpoint,
            local: false,
            requires_api_key: true,
            inline_strategy: crate::InlineStrategy::Placeholders,
        }
    }

    fn llm_caps(&self) -> Option<LlmCaps> {
        Some(self.cfg.caps.clone())
    }

    async fn probe(&self, ctx: &ProviderContext) -> Result<ProviderStatus> {
        let start = Instant::now();
        match self.list_models(ctx).await {
            Ok(models) => Ok(ProviderStatus {
                ok: true,
                latency_ms: start.elapsed().as_millis() as u64,
                model: Some(self.cfg.model.clone()),
                version: None,
                warnings: if models.is_empty() {
                    vec!["models endpoint returned an empty list".into()]
                } else {
                    vec![]
                },
                effective: Some(effective_label(self.cfg.api_style, self.cfg.caps.json_mode)),
            }),
            Err(e) if e.code == "MODEL_NOT_FOUND" || e.code == "INVALID_RESPONSE" => {
                // 有些网关没有 /models；用一次最小请求确认鉴权与地址
                let probe_chunk = TranslateChunk {
                    job_id: "probe".into(),
                    index: 0,
                    total: 1,
                    source_lang: Some("en".into()),
                    target_lang: "en".into(),
                    segments: vec![crate::Segment {
                        id: "s1".into(),
                        kind: crate::SegmentKind::Paragraph,
                        range: 0..5,
                        pieces: vec![crate::Piece::Text { text: "Hello".into(), range: 0..5 }],
                        text_len: 5,
                    }],
                    context_before: None,
                    context_after: None,
                    glossary: vec![],
                    options: crate::TranslateOptions { chunk_chars: 500, ..Default::default() },
                    document_title: None,
                    section: None,
                };
                let rendered = super::prompt::render_chunk(&probe_chunk);
                let plan = self.initial_plan();
                self.call_once(ctx, &probe_chunk, &rendered, &plan).await?;
                Ok(ProviderStatus {
                    ok: true,
                    latency_ms: start.elapsed().as_millis() as u64,
                    model: Some(self.cfg.model.clone()),
                    version: None,
                    warnings: vec!["models endpoint unavailable; chat probe succeeded".into()],
                    effective: Some(effective_label(self.cfg.api_style, plan.json_mode)),
                })
            }
            Err(e) => Err(e),
        }
    }

    async fn list_models(&self, ctx: &ProviderContext) -> Result<Vec<ModelInfo>> {
        if !self.cfg.caps.has_models_endpoint {
            return Ok(Vec::new());
        }
        let headers = self.headers(ctx)?;
        let base = self.cfg.base_url.trim().trim_end_matches('/');
        let url = match self.cfg.api_style {
            ApiStyle::OpenAiChat => {
                if base.ends_with("/chat/completions") {
                    format!("{}/models", base.trim_end_matches("/chat/completions"))
                } else {
                    format!("{base}/models")
                }
            }
            ApiStyle::AnthropicMessages => {
                if base.ends_with("/v1") {
                    format!("{base}/models")
                } else {
                    format!("{base}/v1/models")
                }
            }
            ApiStyle::GeminiGenerate => format!("{base}/models"),
        };
        let mut last: Option<TranslationError> = None;
        for attempt in 0..3u32 {
            match self.client.get(&url).headers(headers.clone()).send().await {
                Ok(resp) if resp.status().is_success() => {
                    let text = read_text_limited(resp).await?;
                    let v: Value = serde_json::from_str(&text)
                        .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("models json: {e}")))?;
                    let mut out = Vec::new();
                    match self.cfg.api_style {
                        ApiStyle::GeminiGenerate => {
                            if let Some(arr) = v.get("models").and_then(|x| x.as_array()) {
                                for m in arr {
                                    let supported = m
                                        .get("supportedGenerationMethods")
                                        .and_then(|x| x.as_array())
                                        .map(|a| a.iter().any(|s| s.as_str() == Some("generateContent")))
                                        .unwrap_or(true);
                                    if !supported {
                                        continue;
                                    }
                                    let id = m
                                        .get("name")
                                        .and_then(|x| x.as_str())
                                        .unwrap_or("")
                                        .trim_start_matches("models/")
                                        .to_string();
                                    if !id.is_empty() {
                                        out.push(ModelInfo { id, name: None });
                                    }
                                }
                            }
                        }
                        _ => {
                            if let Some(arr) = v.get("data").and_then(|x| x.as_array()) {
                                for m in arr {
                                    if let Some(id) = m.get("id").and_then(|x| x.as_str()) {
                                        out.push(ModelInfo { id: id.to_string(), name: None });
                                    }
                                }
                            }
                        }
                    }
                    return Ok(out);
                }
                Ok(resp) => {
                    let status = resp.status();
                    let text = read_text_limited(resp).await.unwrap_or_default();
                    let err = map_status(status, &text, None);
                    if err.retryable && attempt < 2 {
                        tokio::time::sleep(Duration::from_millis(1000 * (1 << attempt))).await;
                        last = Some(err);
                        continue;
                    }
                    return Err(err);
                }
                Err(e) => {
                    let err = network_error(e);
                    if err.retryable && attempt < 2 {
                        tokio::time::sleep(Duration::from_millis(1000 * (1 << attempt))).await;
                        last = Some(err);
                        continue;
                    }
                    return Err(err);
                }
            }
        }
        Err(last.unwrap_or_else(|| TranslationError::retryable("NETWORK", "models request failed")))
    }

    async fn translate_chunk(&self, ctx: &ProviderContext, chunk: TranslateChunk) -> Result<TranslatedChunk> {
        let rendered = super::prompt::render_chunk(&chunk);
        let mut plan = self.initial_plan();
        let mut attempts = 0usize;
        loop {
            attempts += 1;
            let result = self.call_once(ctx, &chunk, &rendered, &plan).await;
            match result {
                Ok(out) => {
                    if out.truncated {
                        // 输出截断：本 chunk 二分由任务层处理，这里直接报可重试错误
                        return Err(TranslationError::retryable(
                            "OUTPUT_TRUNCATED",
                            "model output was truncated (finish_reason=length)",
                        ));
                    }
                    let parsed: SegmentsResponse = prompt::extract_json(&out.text)?;
                    let segments = prompt::assemble(&rendered, &chunk.segments, &parsed)?;
                    let mut warnings = Vec::new();
                    if let Some(eff) = out.effective {
                        warnings.push(crate::TranslationWarning { code: "effective_protocol".into(), message: eff });
                    }
                    return Ok(TranslatedChunk { segments, usage: out.usage, warnings });
                }
                Err(e) => {
                    if attempts > 6 {
                        return Err(e);
                    }
                    let lower = e.detail.to_ascii_lowercase();
                    if e.code == "PARAM_REJECTED" {
                        if lower.contains("temperature") || lower.contains("top_p") {
                            self.reject("temperature");
                            plan.temperature = false;
                            continue;
                        }
                        if lower.contains("max_tokens")
                            || lower.contains("max_completion_tokens")
                            || lower.contains("maxoutputtokens")
                        {
                            match plan.token_field {
                                TokenField::MaxTokens => {
                                    self.reject("token:max_tokens");
                                    plan.token_field = TokenField::MaxCompletionTokens;
                                }
                                TokenField::MaxCompletionTokens => {
                                    self.reject("token:max_completion_tokens");
                                    plan.token_field = TokenField::MaxTokens;
                                }
                            }
                            continue;
                        }
                        if lower.contains("stream_options") {
                            self.reject("stream_options");
                            plan.stream_options = false;
                            continue;
                        }
                        if lower.contains("response_format")
                            || lower.contains("json_object")
                            || lower.contains("json_schema")
                            || lower.contains("responseschema")
                            || lower.contains("responsemimetype")
                        {
                            let key = format!("json:{}", json_name(plan.json_mode));
                            self.reject(&key);
                            if let Some(next) = degrade(plan.json_mode) {
                                plan.json_mode = next;
                                continue;
                            }
                            return Err(TranslationError::new(
                                "PARAM_REJECTED",
                                "provider rejected JSON mode after downgrade",
                            ));
                        }
                        if lower.contains("think") && self.cfg.api_style == ApiStyle::GeminiGenerate {
                            // Gemini 没有 think 字段；交给上层
                        }
                    }
                    if e.code == "RATE_LIMIT" || e.code == "NETWORK" || e.code == "TIMEOUT" {
                        if attempts >= 2 {
                            return Err(e);
                        }
                        continue;
                    }
                    return Err(e);
                }
            }
        }
    }
}
