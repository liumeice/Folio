//! 专业翻译引擎：DeepL / Google / Microsoft / 百度 / 有道 / 自定义 HTTP。
//! 只发送 Text 片段，Fixed 完全不经过网络；批量引擎按顺序回填。

use super::http::{self, client, map_status, read_text_limited, send_with_first_byte};
use super::require_secret;
use crate::{
    EngineConfig, ModelInfo, Piece, ProviderCapabilities, ProviderContext, ProviderKind, ProviderStatus, Result,
    TranslateChunk, TranslatedChunk, TranslatedPiece, TranslatedSegment, TranslationError, TranslationProvider,
};
use async_trait::async_trait;
use md5::{Digest as Md5Digest, Md5};
use serde_json::{json, Value};
use sha2::Sha256;
use std::time::{Duration, Instant};

#[derive(Clone, Debug)]
struct Unit {
    seg: usize,
    piece: usize,
    text: String,
}

pub struct EngineProvider {
    cfg: EngineConfig,
    client: reqwest::Client,
    /// 单条引擎的最小请求间隔；批量启用后按“批次数”而不是“文本条数”等待。
    last_request: tokio::sync::Mutex<Instant>,
}

impl EngineProvider {
    pub fn new(cfg: EngineConfig) -> Result<Self> {
        let client = client(cfg.timeout_secs)?;
        Ok(Self {
            cfg,
            client,
            // 第一次请求不额外等待；之后按引擎最小间隔节流。
            last_request: tokio::sync::Mutex::new(Instant::now() - Duration::from_secs(10)),
        })
    }

    fn engine(&self) -> String {
        self.cfg.engine.to_ascii_lowercase()
    }

    /// 批量默认值：DeepL/Google/Microsoft 已支持；百度/有道需要显式打开；google_free 不启用。
    fn batch_enabled(&self) -> bool {
        if self.engine() == "google_free" {
            return false;
        }
        self.cfg.batch.unwrap_or(matches!(self.engine().as_str(), "deepl" | "google" | "microsoft" | "azure"))
    }

    async fn throttle(&self, min: Duration) {
        let mut last = self.last_request.lock().await;
        let elapsed = last.elapsed();
        if elapsed < min {
            tokio::time::sleep(min - elapsed).await;
        }
        *last = Instant::now();
    }

    fn endpoint(&self) -> String {
        self.cfg.endpoint.trim().trim_end_matches('/').to_string()
    }

    fn batch_limit(&self) -> usize {
        match self.engine().as_str() {
            "deepl" => 50,
            "google" | "microsoft" => 100,
            _ => 1,
        }
    }

    async fn translate_units(&self, ctx: &ProviderContext, texts: &[String], target: &str) -> Result<Vec<String>> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        match self.engine().as_str() {
            "deepl" => self.translate_deepl(ctx, texts, target).await,
            "google" => self.translate_google(ctx, texts, target).await,
            "google_free" => self.translate_google_free(texts, target).await,
            "microsoft" | "azure" => self.translate_microsoft(ctx, texts, target).await,
            "baidu" => self.translate_baidu(ctx, texts, target).await,
            "youdao" => self.translate_youdao(ctx, texts, target).await,
            _ => self.translate_custom(ctx, texts, target).await,
        }
    }

    async fn translate_deepl(&self, ctx: &ProviderContext, texts: &[String], target: &str) -> Result<Vec<String>> {
        let key = require_secret(ctx)?;
        let url = if self.endpoint().ends_with("/translate") {
            self.endpoint()
        } else {
            format!("{}/translate", self.endpoint())
        };
        let lang = deepl_lang(target);
        let mut out = Vec::with_capacity(texts.len());
        for batch in texts.chunks(self.batch_limit()) {
            let mut form = String::new();
            for t in batch {
                form.push_str("text=");
                form.push_str(&urlencoding::encode(t));
                form.push('&');
            }
            form.push_str(&format!(
                "target_lang={}&preserve_formatting=1&tag_handling=xml",
                urlencoding::encode(&lang)
            ));
            if let Some(formality) = &self.cfg.formality {
                if !formality.trim().is_empty() {
                    form.push_str("&formality=");
                    form.push_str(&urlencoding::encode(formality));
                }
            }
            if let Some(gid) = &self.cfg.glossary_id {
                if !gid.trim().is_empty() {
                    form.push_str("&glossary_id=");
                    form.push_str(&urlencoding::encode(gid));
                }
            }
            let resp = self
                .request(
                    self.client
                        .post(&url)
                        .header("Authorization", format!("DeepL-Auth-Key {key}"))
                        .header("Content-Type", "application/x-www-form-urlencoded")
                        .body(form),
                    true,
                )
                .await?;
            let text = read_text_limited(resp).await?;
            let v: Value = serde_json::from_str(&text)
                .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("deepl json: {e}")))?;
            let arr = v
                .get("translations")
                .and_then(|x| x.as_array())
                .ok_or_else(|| TranslationError::new("INVALID_RESPONSE", "deepl response missing translations"))?;
            for t in arr {
                out.push(t.get("text").and_then(|x| x.as_str()).unwrap_or("").to_string());
            }
        }
        if out.len() != texts.len() {
            return Err(TranslationError::new(
                "INVALID_RESPONSE",
                format!("deepl returned {} translations for {} texts", out.len(), texts.len()),
            ));
        }
        Ok(out)
    }

    async fn translate_google_free(&self, texts: &[String], target: &str) -> Result<Vec<String>> {
        let endpoint = if self.endpoint().is_empty() {
            "https://translate.googleapis.com/translate_a/single".to_string()
        } else {
            self.endpoint()
        };
        let lang = google_lang(target);
        let mut out = Vec::with_capacity(texts.len());
        for t in texts {
            self.throttle(Duration::from_millis(250)).await;
            let resp = self
                .request(
                    self.client.get(&endpoint).query(&[
                        ("client", "gtx"),
                        ("sl", "auto"),
                        ("tl", lang.as_str()),
                        ("dt", "t"),
                        ("q", t.as_str()),
                    ]),
                    true,
                )
                .await?;
            let text = read_text_limited(resp).await?;
            let v: Value = serde_json::from_str(&text)
                .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("google free json: {e}")))?;
            let mut translated = String::new();
            if let Some(parts) = v.get(0).and_then(|x| x.as_array()) {
                for part in parts {
                    if let Some(s) = part.get(0).and_then(|x| x.as_str()) {
                        translated.push_str(s);
                    }
                }
            }
            if translated.is_empty() {
                return Err(TranslationError::new("INVALID_RESPONSE", "google free returned empty translation"));
            }
            out.push(translated);
        }
        Ok(out)
    }

    async fn translate_google(&self, ctx: &ProviderContext, texts: &[String], target: &str) -> Result<Vec<String>> {
        let key = require_secret(ctx)?;
        let url = format!("{}?key={}", self.endpoint(), urlencoding::encode(key));
        let lang = google_lang(target);
        let mut out = Vec::with_capacity(texts.len());
        for batch in texts.chunks(self.batch_limit()) {
            let body = json!({ "q": batch, "target": lang, "format": "text" });
            let resp = self.request(self.client.post(&url).json(&body), true).await?;
            let text = read_text_limited(resp).await?;
            let v: Value = serde_json::from_str(&text)
                .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("google json: {e}")))?;
            let arr = v
                .pointer("/data/translations")
                .and_then(|x| x.as_array())
                .ok_or_else(|| TranslationError::new("INVALID_RESPONSE", "google response missing translations"))?;
            for t in arr {
                out.push(t.get("translatedText").and_then(|x| x.as_str()).unwrap_or("").to_string());
            }
        }
        if out.len() != texts.len() {
            return Err(TranslationError::new("INVALID_RESPONSE", "google translation count mismatch"));
        }
        Ok(out)
    }

    async fn translate_microsoft(&self, ctx: &ProviderContext, texts: &[String], target: &str) -> Result<Vec<String>> {
        let key = require_secret(ctx)?;
        let url = format!(
            "{}/translate?api-version=3.0&to={}",
            self.endpoint(),
            urlencoding::encode(&microsoft_lang(target))
        );
        let body: Vec<Value> = texts.iter().map(|t| json!({ "Text": t })).collect();
        let mut req =
            self.client.post(&url).header("Ocp-Apim-Subscription-Key", key).header("Content-Type", "application/json");
        if let Some(region) = &self.cfg.region {
            if !region.trim().is_empty() {
                req = req.header("Ocp-Apim-Subscription-Region", region);
            }
        }
        let resp = self.request(req.json(&body), true).await?;
        let text = read_text_limited(resp).await?;
        let v: Value = serde_json::from_str(&text)
            .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("microsoft json: {e}")))?;
        let arr = v
            .as_array()
            .ok_or_else(|| TranslationError::new("INVALID_RESPONSE", "microsoft response must be an array"))?;
        let out: Vec<String> = arr
            .iter()
            .map(|item| item.pointer("/translations/0/text").and_then(|x| x.as_str()).unwrap_or("").to_string())
            .collect();
        if out.len() != texts.len() {
            return Err(TranslationError::new("INVALID_RESPONSE", "microsoft translation count mismatch"));
        }
        Ok(out)
    }

    async fn translate_baidu(&self, ctx: &ProviderContext, texts: &[String], target: &str) -> Result<Vec<String>> {
        let secret = require_secret(ctx)?;
        let appid = self
            .cfg
            .app_id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| TranslationError::new("INVALID_CONFIG", "Baidu appid is required"))?;
        let url = if self.endpoint().is_empty() {
            "https://fanyi-api.baidu.com/api/trans/vip/translate".to_string()
        } else {
            self.endpoint()
        };
        let lang = baidu_lang(target);
        if !self.batch_enabled() {
            return self.translate_baidu_serial(&url, appid, secret, &lang, texts).await;
        }

        let mut out = Vec::with_capacity(texts.len());
        for (start, end) in batch_ranges(texts, 4500, |t| t.len()) {
            if end - start == 1 {
                out.push(self.translate_baidu_one(&url, appid, secret, &lang, &texts[start]).await?);
                continue;
            }
            let batch = &texts[start..end];
            match self.translate_baidu_batch(&url, appid, secret, &lang, batch).await {
                Ok(values) if values.len() == batch.len() => out.extend(values),
                Ok(_) => {
                    for text in batch {
                        out.push(self.translate_baidu_one(&url, appid, secret, &lang, text).await?);
                    }
                }
                // 只有“对不齐/超长”才回退逐条；429/鉴权等直接交给任务层重试，避免批量失败放大成 N 个请求。
                Err(e) if e.code == "INVALID_RESPONSE" || e.code == "PAYLOAD_TOO_LARGE" => {
                    for text in batch {
                        out.push(self.translate_baidu_one(&url, appid, secret, &lang, text).await?);
                    }
                }
                Err(e) => return Err(e),
            }
        }
        Ok(out)
    }

    async fn translate_baidu_serial(
        &self,
        url: &str,
        appid: &str,
        secret: &str,
        lang: &str,
        texts: &[String],
    ) -> Result<Vec<String>> {
        let mut out = Vec::with_capacity(texts.len());
        for text in texts {
            out.push(self.translate_baidu_one(url, appid, secret, lang, text).await?);
        }
        Ok(out)
    }

    async fn translate_baidu_one(
        &self,
        url: &str,
        appid: &str,
        secret: &str,
        lang: &str,
        text: &str,
    ) -> Result<String> {
        self.throttle(Duration::from_millis(1100)).await;
        let salt = crate::now_secs();
        let salt_s = salt.to_string();
        let sign = format!("{:x}", Md5::digest(format!("{appid}{text}{salt}{secret}").as_bytes()));
        // 单条路径保留原来的 GET 行为，避免批量开关关闭时改变现有用户路径。
        let resp = self
            .request(
                self.client.get(url).query(&[
                    ("q", text),
                    ("from", "auto"),
                    ("to", lang),
                    ("appid", appid),
                    ("salt", salt_s.as_str()),
                    ("sign", sign.as_str()),
                ]),
                true,
            )
            .await?;
        let body = read_text_limited(resp).await?;
        let v: Value = serde_json::from_str(&body)
            .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("baidu json: {e}")))?;
        if let Some(err) = v.get("error_code").and_then(|x| x.as_str()) {
            return Err(map_engine_code(err, &body));
        }
        Ok(v.pointer("/trans_result/0/dst").and_then(|x| x.as_str()).unwrap_or("").to_string())
    }

    async fn translate_baidu_batch(
        &self,
        url: &str,
        appid: &str,
        secret: &str,
        lang: &str,
        texts: &[String],
    ) -> Result<Vec<String>> {
        self.throttle(Duration::from_millis(1100)).await;
        let q = texts.join("\n");
        let salt = crate::now_secs();
        let salt_s = salt.to_string();
        let sign = format!("{:x}", Md5::digest(format!("{appid}{q}{salt}{secret}").as_bytes()));
        let form = [
            ("q", q.as_str()),
            ("from", "auto"),
            ("to", lang),
            ("appid", appid),
            ("salt", salt_s.as_str()),
            ("sign", sign.as_str()),
        ];
        let resp = self.request(self.client.post(url).form(&form), true).await?;
        let body = read_text_limited(resp).await?;
        let v: Value = serde_json::from_str(&body)
            .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("baidu json: {e}")))?;
        if let Some(err) = v.get("error_code").and_then(|x| x.as_str()) {
            return Err(map_engine_code(err, &body));
        }
        let Some(arr) = v.get("trans_result").and_then(|x| x.as_array()) else {
            return Err(TranslationError::new("INVALID_RESPONSE", "baidu response missing trans_result"));
        };
        let out: Vec<String> =
            arr.iter().map(|x| x.get("dst").and_then(|s| s.as_str()).unwrap_or("").to_string()).collect();
        if out.len() != texts.len() {
            return Err(TranslationError::new(
                "INVALID_RESPONSE",
                format!("baidu returned {} lines for {} texts", out.len(), texts.len()),
            ));
        }
        Ok(out)
    }

    async fn translate_youdao(&self, ctx: &ProviderContext, texts: &[String], target: &str) -> Result<Vec<String>> {
        let secret = require_secret(ctx)?;
        let app_key = self
            .cfg
            .app_id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| TranslationError::new("INVALID_CONFIG", "Youdao appKey is required"))?;
        let url =
            if self.endpoint().is_empty() { "https://openapi.youdao.com/api".to_string() } else { self.endpoint() };
        let lang = youdao_lang(target);
        if !self.batch_enabled() {
            return self.translate_youdao_serial(&url, app_key, secret, &lang, texts).await;
        }

        let mut out = Vec::with_capacity(texts.len());
        for (start, end) in batch_ranges(texts, 5000, |t| t.chars().count()) {
            if end - start == 1 {
                out.push(self.translate_youdao_one(&url, app_key, secret, &lang, &texts[start]).await?);
                continue;
            }
            let batch = &texts[start..end];
            match self.translate_youdao_batch(&url, app_key, secret, &lang, batch).await {
                Ok(values) if values.len() == batch.len() => out.extend(values),
                Ok(_) => {
                    for text in batch {
                        out.push(self.translate_youdao_one(&url, app_key, secret, &lang, text).await?);
                    }
                }
                Err(e) if e.code == "INVALID_RESPONSE" || e.code == "PAYLOAD_TOO_LARGE" => {
                    for text in batch {
                        out.push(self.translate_youdao_one(&url, app_key, secret, &lang, text).await?);
                    }
                }
                Err(e) => return Err(e),
            }
        }
        Ok(out)
    }

    async fn translate_youdao_serial(
        &self,
        url: &str,
        app_key: &str,
        secret: &str,
        lang: &str,
        texts: &[String],
    ) -> Result<Vec<String>> {
        let mut out = Vec::with_capacity(texts.len());
        for text in texts {
            out.push(self.translate_youdao_one(url, app_key, secret, lang, text).await?);
        }
        Ok(out)
    }

    async fn translate_youdao_one(
        &self,
        url: &str,
        app_key: &str,
        secret: &str,
        lang: &str,
        text: &str,
    ) -> Result<String> {
        self.throttle(Duration::from_millis(1100)).await;
        let salt = uuid_like();
        let curtime = crate::now_secs().to_string();
        let input = truncate_for_sign(text);
        let sign_src = format!("{app_key}{input}{salt}{curtime}{secret}");
        let sign = format!("{:x}", Sha256::digest(sign_src.as_bytes()));
        let form = [
            ("q", text),
            ("from", "auto"),
            ("to", lang),
            ("appKey", app_key),
            ("salt", salt.as_str()),
            ("sign", sign.as_str()),
            ("signType", "v3"),
            ("curtime", curtime.as_str()),
        ];
        let resp = self.request(self.client.post(url).form(&form), true).await?;
        let body = read_text_limited(resp).await?;
        let v: Value = serde_json::from_str(&body)
            .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("youdao json: {e}")))?;
        if let Some(err) = v.get("errorCode").and_then(|x| x.as_str()) {
            if err != "0" {
                return Err(map_engine_code(err, &body));
            }
        }
        Ok(v.get("translation")
            .and_then(|x| x.as_array())
            .and_then(|a| a.first())
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string())
    }

    async fn translate_youdao_batch(
        &self,
        url: &str,
        app_key: &str,
        secret: &str,
        lang: &str,
        texts: &[String],
    ) -> Result<Vec<String>> {
        self.throttle(Duration::from_millis(1100)).await;
        let q = texts.join("\n");
        let salt = uuid_like();
        let curtime = crate::now_secs().to_string();
        let input = truncate_for_sign(&q);
        let sign_src = format!("{app_key}{input}{salt}{curtime}{secret}");
        let sign = format!("{:x}", Sha256::digest(sign_src.as_bytes()));
        let form = [
            ("q", q.as_str()),
            ("from", "auto"),
            ("to", lang),
            ("appKey", app_key),
            ("salt", salt.as_str()),
            ("sign", sign.as_str()),
            ("signType", "v3"),
            ("curtime", curtime.as_str()),
        ];
        let resp = self.request(self.client.post(url).form(&form), true).await?;
        let body = read_text_limited(resp).await?;
        let v: Value = serde_json::from_str(&body)
            .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("youdao json: {e}")))?;
        if let Some(err) = v.get("errorCode").and_then(|x| x.as_str()) {
            if err != "0" {
                return Err(map_engine_code(err, &body));
            }
        }
        let Some(arr) = v.get("translation").and_then(|x| x.as_array()) else {
            return Err(TranslationError::new("INVALID_RESPONSE", "youdao response missing translation"));
        };
        let out: Vec<String> = arr.iter().map(|x| x.as_str().unwrap_or("").to_string()).collect();
        if out.len() != texts.len() {
            return Err(TranslationError::new(
                "INVALID_RESPONSE",
                format!("youdao returned {} lines for {} texts", out.len(), texts.len()),
            ));
        }
        Ok(out)
    }

    async fn translate_custom(&self, ctx: &ProviderContext, texts: &[String], target: &str) -> Result<Vec<String>> {
        let endpoint = self.endpoint();
        if endpoint.is_empty() {
            return Err(TranslationError::new("INVALID_CONFIG", "custom engine endpoint is empty"));
        }
        let mut req = self.client.post(&endpoint).json(&json!({ "texts": texts, "target": target }));
        if ctx.secret.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) {
            req = req.header("Authorization", format!("Bearer {}", ctx.secret.as_deref().unwrap_or("")));
        }
        for (k, v) in &self.cfg.extra_headers {
            req = req.header(k, v);
        }
        let resp = self.request(req, true).await?;
        let text = read_text_limited(resp).await?;
        let v: Value = serde_json::from_str(&text)
            .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("custom json: {e}")))?;
        let path = self.cfg.json_path.as_deref().unwrap_or("translations");
        let out = http::json_strings(&v, path);
        if out.len() != texts.len() {
            return Err(TranslationError::new(
                "INVALID_RESPONSE",
                format!("custom engine returned {} translations for {} texts", out.len(), texts.len()),
            ));
        }
        Ok(out)
    }

    async fn request(&self, req: reqwest::RequestBuilder, _retry: bool) -> Result<reqwest::Response> {
        // 网络/429 重试统一由任务层负责；这里只发一次，避免重试栈层层放大。
        let resp = send_with_first_byte(req, self.cfg.first_byte_secs).await?;
        if resp.status().is_success() {
            return Ok(resp);
        }
        let status = resp.status();
        let retry_after = http::retry_after_ms(resp.headers());
        let body = read_text_limited(resp).await.unwrap_or_default();
        Err(map_status(status, &body, retry_after))
    }
}

/// 按字节/字符预算把文本切成连续批次；含换行的文本单独成批，交给单条路径处理。
/// 返回的是 `[start, end)` 区间，保证区间内文本可用 `\n` join 后逐行回填。
fn batch_ranges(texts: &[String], limit: usize, measure: impl Fn(&str) -> usize) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let mut start = 0usize;
    while start < texts.len() {
        let mut end = start;
        let mut size = 0usize;
        while end < texts.len() {
            let text = &texts[end];
            if text.contains('\n') {
                break;
            }
            let add = if end == start { 0 } else { 1 };
            let next = size + measure(text) + add;
            if end > start && next > limit {
                break;
            }
            size = next;
            end += 1;
        }
        if end == start {
            ranges.push((start, start + 1));
            start += 1;
        } else {
            ranges.push((start, end));
            start = end;
        }
    }
    ranges
}

fn truncate_for_sign(q: &str) -> String {
    let chars: Vec<char> = q.chars().collect();
    if chars.len() <= 20 {
        q.to_string()
    } else {
        format!(
            "{}{}{}",
            chars[..10].iter().collect::<String>(),
            chars.len(),
            chars[chars.len() - 10..].iter().collect::<String>()
        )
    }
}

fn uuid_like() -> String {
    use rand::Rng;
    let mut rng = rand::rng();
    format!("{:016x}", rng.random::<u64>())
}

fn map_engine_code(code: &str, body: &str) -> TranslationError {
    // 百度：5xxxx/9xxxx；有道：1xx-4xx。两家的错误码不重叠，可共用一张表。
    let c = match code {
        // 鉴权/账号：重试无意义，检查 APP ID、密钥、服务开通与实名认证。
        "52003" | "54001" | "58000" | "58002" | "90107" | "108" | "110" | "111" | "202" | "203" => "AUTH",
        // 账户余额/配额。
        "54004" | "401" => "QUOTA",
        // 频率限制：退避后重试。百度 54003 = Invalid Access Limit（访问频率受限）。
        "54003" | "54005" | "411" | "412" | "1301" => "RATE_LIMIT",
        // 上游抖动：可重试。
        "52001" => "TIMEOUT",
        "52002" | "303" => "NETWORK",
        // 语言方向不支持。
        "58001" | "102" => "UNSUPPORTED_LANG",
        // 文本过长：交给分块拆半逻辑。
        "103" => "PAYLOAD_TOO_LARGE",
        // 请求参数/格式问题。
        "101" | "104" | "105" | "106" | "107" | "112" | "113" | "201" => "INVALID_CONFIG",
        _ => "INVALID_RESPONSE",
    };
    let retry = matches!(c, "RATE_LIMIT" | "NETWORK" | "TIMEOUT" | "PAYLOAD_TOO_LARGE");
    let detail = http::redact(&http::truncate(body, 500));
    if retry {
        TranslationError::retryable(c, detail)
    } else {
        TranslationError::new(c, detail)
    }
}

fn deepl_lang(tag: &str) -> String {
    match tag {
        "en" => "EN-US",
        "zh-CN" => "ZH",
        "zh-TW" => "ZH-HANT",
        "pt" => "PT-PT",
        _ => tag,
    }
    .to_string()
}

fn google_lang(tag: &str) -> String {
    match tag {
        "zh-CN" => "zh-CN",
        "zh-TW" => "zh-TW",
        _ => tag,
    }
    .to_string()
}

fn microsoft_lang(tag: &str) -> String {
    match tag {
        "zh-CN" => "zh-Hans",
        "zh-TW" => "zh-Hant",
        _ => tag,
    }
    .to_string()
}

fn baidu_lang(tag: &str) -> String {
    match tag {
        "zh-CN" => "zh",
        "zh-TW" => "cht",
        "ja" => "jp",
        "ko" => "kor",
        "fr" => "fra",
        "es" => "spa",
        "pt" => "pt",
        "de" => "de",
        "ru" => "ru",
        "it" => "it",
        "ar" => "ara",
        "hi" => "hi",
        "th" => "th",
        "vi" => "vie",
        "id" => "id",
        "tr" => "tr",
        "nl" => "nl",
        "pl" => "pl",
        "uk" => "uk",
        "en" => "en",
        _ => tag,
    }
    .to_string()
}

fn youdao_lang(tag: &str) -> String {
    match tag {
        "zh-CN" => "zh-CHS",
        "zh-TW" => "zh-CHT",
        _ => tag,
    }
    .to_string()
}

#[async_trait]
impl TranslationProvider for EngineProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::Engine
    }

    fn capabilities(&self) -> ProviderCapabilities {
        let batch = self.batch_enabled();
        ProviderCapabilities {
            streaming: false,
            batch_text: batch,
            glossary: self.engine() == "deepl",
            model_list: false,
            local: false,
            requires_api_key: self.engine() != "google_free",
            inline_strategy: crate::InlineStrategy::SplitText,
        }
    }

    async fn probe(&self, ctx: &ProviderContext) -> Result<ProviderStatus> {
        let start = Instant::now();
        let out = self.translate_units(ctx, &["Hello".to_string()], "zh-CN").await?;
        Ok(ProviderStatus {
            ok: true,
            latency_ms: start.elapsed().as_millis() as u64,
            model: Some(self.cfg.engine.clone()),
            version: None,
            warnings: if out.first().map(|s| s.is_empty()).unwrap_or(true) {
                vec!["engine returned an empty probe translation".into()]
            } else {
                vec![]
            },
            effective: Some(self.engine()),
        })
    }

    async fn list_models(&self, _ctx: &ProviderContext) -> Result<Vec<ModelInfo>> {
        Ok(Vec::new())
    }

    async fn translate_chunk(&self, ctx: &ProviderContext, chunk: TranslateChunk) -> Result<TranslatedChunk> {
        let mut units: Vec<Unit> = Vec::new();
        for (si, seg) in chunk.segments.iter().enumerate() {
            for (pi, p) in seg.pieces.iter().enumerate() {
                if let Piece::Text { text, .. } = p {
                    if !text.is_empty() {
                        units.push(Unit { seg: si, piece: pi, text: text.clone() });
                    }
                }
            }
        }
        let texts: Vec<String> = units.iter().map(|u| u.text.clone()).collect();
        let translated = self.translate_units(ctx, &texts, &chunk.target_lang).await?;
        if translated.len() != units.len() {
            return Err(TranslationError::new("INVALID_RESPONSE", "translation unit count mismatch"));
        }

        let mut by_seg: Vec<Vec<TranslatedPiece>> = chunk
            .segments
            .iter()
            .map(|s| {
                s.pieces
                    .iter()
                    .map(|p| match p {
                        Piece::Fixed { text, .. } => TranslatedPiece::Fixed { text: text.clone() },
                        Piece::Text { text, .. } => TranslatedPiece::Text { text: text.clone() },
                    })
                    .collect()
            })
            .collect();
        for (cursor, u) in units.iter().enumerate() {
            by_seg[u.seg][u.piece] = TranslatedPiece::Text { text: translated[cursor].clone() };
        }
        let segments: Vec<TranslatedSegment> = chunk
            .segments
            .iter()
            .zip(by_seg)
            .map(|(s, pieces)| TranslatedSegment { id: s.id.clone(), pieces })
            .collect();
        Ok(TranslatedChunk { segments, usage: None, warnings: Vec::new() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_maps() {
        assert_eq!(deepl_lang("zh-CN"), "ZH");
        assert_eq!(deepl_lang("en"), "EN-US");
        assert_eq!(baidu_lang("ja"), "jp");
        assert_eq!(youdao_lang("zh-CN"), "zh-CHS");
        assert_eq!(microsoft_lang("zh-TW"), "zh-Hant");
    }

    #[test]
    fn batch_ranges_respect_limits_and_newlines() {
        let texts = vec!["aaaa".to_string(), "bbbb".to_string(), "cc\ncc".to_string(), "dddd".to_string()];
        let byte_ranges = batch_ranges(&texts, 10, |t| t.len());
        assert_eq!(byte_ranges, vec![(0, 2), (2, 3), (3, 4)]);
        let char_ranges = batch_ranges(&texts, 4, |t| t.chars().count());
        assert_eq!(char_ranges, vec![(0, 1), (1, 2), (2, 3), (3, 4)]);
    }

    #[test]
    fn youdao_sign_truncation() {
        assert_eq!(truncate_for_sign("short"), "short");
        let long = "1234567890123456789012345";
        assert_eq!(truncate_for_sign(long), "1234567890256789012345");
    }

    #[test]
    fn engine_error_codes_map_to_actions() {
        // 百度 54003 是频率受限，不是密钥无效；必须走重试而不是直接失败。
        let rate = map_engine_code("54003", r#"{"error_code":"54003","error_msg":"Invalid Access Limit"}"#);
        assert_eq!(rate.code, "RATE_LIMIT");
        assert!(rate.retryable);
        assert_eq!(map_engine_code("54004", "{}").code, "QUOTA");
        assert_eq!(map_engine_code("54001", "{}").code, "AUTH");
        assert_eq!(map_engine_code("52003", "{}").code, "AUTH");
        assert_eq!(map_engine_code("90107", "{}").code, "AUTH");
        assert_eq!(map_engine_code("52001", "{}").code, "TIMEOUT");
        assert!(map_engine_code("52001", "{}").retryable);
        assert_eq!(map_engine_code("52002", "{}").code, "NETWORK");
        assert_eq!(map_engine_code("58001", "{}").code, "UNSUPPORTED_LANG");
        assert_eq!(map_engine_code("411", "{}").code, "RATE_LIMIT");
        assert_eq!(map_engine_code("108", "{}").code, "AUTH");
        assert_eq!(map_engine_code("102", "{}").code, "UNSUPPORTED_LANG");
    }

    #[test]
    fn engine_splits_text_and_keeps_fixed() {
        let provider = EngineProvider::new(EngineConfig {
            engine: "custom".into(),
            endpoint: "http://127.0.0.1:1".into(),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(provider.capabilities().inline_strategy, crate::InlineStrategy::SplitText);
    }
}
