//! folio-translate — 翻译领域层。
//!
//! 只负责“把 Markdown 源文切成可安全回写的片段”“把片段发给某一类 Provider”
//! “按命名规则算出输出路径”。任务编排、事件、密钥与设置持久化在 src-tauri 侧。
//!
//! 核心不变量：`Segment.pieces` 必须恰好铺满 `source[range]`；恒等翻译时
//! 把 pieces 原样拼回必须与原文逐字节相同（BOM 除外，见 segment 模块）。

pub mod chunk;
pub mod glossary;
pub mod naming;
pub mod providers;
pub mod quality;
pub mod segment;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::ops::Range;

pub type Result<T> = std::result::Result<T, TranslationError>;

/* ── 错误模型（§4.3 / §11） ───────────────────────────────────────────── */

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationError {
    /// 稳定错误码；UI 只按 code 查文案。
    pub code: String,
    /// 英文诊断信息，不直接上屏。
    pub detail: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u64>,
}

impl TranslationError {
    pub fn new(code: &str, detail: impl Into<String>) -> Self {
        Self { code: code.to_string(), detail: detail.into(), retryable: false, retry_after_ms: None }
    }

    pub fn retryable(code: &str, detail: impl Into<String>) -> Self {
        Self { code: code.to_string(), detail: detail.into(), retryable: true, retry_after_ms: None }
    }

    pub fn with_retry_after(mut self, ms: u64) -> Self {
        self.retry_after_ms = Some(ms);
        self
    }

    pub fn is_code(&self, code: &str) -> bool {
        self.code == code
    }
}

impl std::fmt::Display for TranslationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.detail)
    }
}

impl std::error::Error for TranslationError {}

impl From<std::io::Error> for TranslationError {
    fn from(e: std::io::Error) -> Self {
        TranslationError::retryable("WRITE_FAILED", e.to_string())
    }
}

/* ── Provider 基础类型（§4.1） ────────────────────────────────────────── */

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    Llm,
    Engine,
    Ollama,
}

impl ProviderKind {
    pub fn as_key(&self) -> &'static str {
        match self {
            ProviderKind::Llm => "llm",
            ProviderKind::Engine => "engine",
            ProviderKind::Ollama => "ollama",
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ApiStyle {
    #[default]
    #[serde(rename = "openai_chat")]
    OpenAiChat,
    AnthropicMessages,
    GeminiGenerate,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum JsonMode {
    #[default]
    JsonObject,
    JsonSchemaStrict,
    PromptOnly,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum InlineStrategy {
    Placeholders,
    SplitText,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderCapabilities {
    pub streaming: bool,
    pub batch_text: bool,
    pub glossary: bool,
    pub model_list: bool,
    pub local: bool,
    pub requires_api_key: bool,
    pub inline_strategy: InlineStrategy,
}

impl Default for ProviderCapabilities {
    fn default() -> Self {
        Self {
            streaming: true,
            batch_text: false,
            glossary: false,
            model_list: true,
            local: false,
            requires_api_key: true,
            inline_strategy: InlineStrategy::Placeholders,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmCaps {
    pub api_style: ApiStyle,
    pub json_mode: JsonMode,
    pub supports_temperature: bool,
    pub supports_stream: bool,
    pub has_models_endpoint: bool,
    pub reasoning_delta_key: Option<String>,
    /// Azure 等路径变体；`{base}` `{model}` `{apiVersion}` 占位。
    pub chat_path_template: Option<String>,
    /// 自定义认证头名；None 表示按协议默认。
    pub auth_header: Option<String>,
}

impl Default for LlmCaps {
    fn default() -> Self {
        Self {
            api_style: ApiStyle::OpenAiChat,
            json_mode: JsonMode::JsonObject,
            supports_temperature: true,
            supports_stream: true,
            has_models_endpoint: true,
            reasoning_delta_key: None,
            chat_path_template: None,
            auth_header: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyAck {
    pub host: String,
    pub at: i64,
    /// 确认时的协议；协议变化后确认失效（旧配置缺省时只校验 host）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_style: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmConfig {
    pub vendor: String,
    pub api_style: ApiStyle,
    pub base_url: String,
    pub model: String,
    pub temperature: f64,
    pub max_tokens: u32,
    pub timeout_secs: u64,
    /// 模型上下文窗口；0 = 未知/不检查。仅用于分块预算，不参与请求参数。
    pub context_tokens: usize,
    /// 建连 + 响应头超时；响应体仍由总超时覆盖。0 表示按默认值。
    pub first_byte_secs: u64,
    pub extra_headers: BTreeMap<String, String>,
    pub caps: LlmCaps,
    pub privacy_ack: Option<PrivacyAck>,
    /// Azure OpenAI 的 api-version；其它厂商标配为空。
    pub api_version: Option<String>,
}

impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            vendor: String::new(),
            api_style: ApiStyle::OpenAiChat,
            base_url: String::new(),
            model: String::new(),
            temperature: 0.2,
            max_tokens: 4096,
            timeout_secs: 600,
            context_tokens: 0,
            first_byte_secs: 60,
            extra_headers: BTreeMap::new(),
            caps: LlmCaps::default(),
            privacy_ack: None,
            api_version: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EngineConfig {
    pub engine: String,
    pub endpoint: String,
    /// 百度 appid / 有道 appKey / Microsoft 区域外的附加标识。
    pub app_id: Option<String>,
    pub region: Option<String>,
    pub formality: Option<String>,
    pub glossary_id: Option<String>,
    /// 自定义 HTTP：响应里字符串数组的 JSON 路径，如 `data.translations.text`。
    pub json_path: Option<String>,
    pub extra_headers: BTreeMap<String, String>,
    pub timeout_secs: u64,
    /// 建连 + 响应头超时；响应体仍由总超时覆盖。0 表示按默认值。
    pub first_byte_secs: u64,
    /// 批量文本能力；None = 按厂商默认（DeepL/Google/Microsoft 已批量，百度/有道/google_free 暂不批量）。
    pub batch: Option<bool>,
}

impl Default for EngineConfig {
    fn default() -> Self {
        Self {
            engine: String::new(),
            endpoint: String::new(),
            app_id: None,
            region: None,
            formality: None,
            glossary_id: None,
            json_path: None,
            extra_headers: BTreeMap::new(),
            timeout_secs: 600,
            first_byte_secs: 60,
            batch: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OllamaConfig {
    pub base_url: String,
    pub model: String,
    pub num_ctx: u32,
    pub num_predict: u32,
    pub temperature: f64,
    pub keep_alive: String,
    pub timeout_secs: u64,
    /// 建连 + 响应头超时；响应体仍由总超时覆盖。0 表示按默认值。
    pub first_byte_secs: u64,
}

impl Default for OllamaConfig {
    fn default() -> Self {
        Self {
            base_url: "http://127.0.0.1:11434".into(),
            model: String::new(),
            num_ctx: 8192,
            num_predict: 4096,
            temperature: 0.2,
            keep_alive: "10m".into(),
            timeout_secs: 180,
            first_byte_secs: 120,
        }
    }
}

/// 前端配置在 Rust 侧保持 `serde_json::Value`：`kind` 决定用哪个结构解析，
/// 避免 untagged enum 把 Ollama 配置误读成“字段全默认”的 LlmConfig。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderProfile {
    pub id: String,
    pub profile_key: String,
    pub kind: ProviderKind,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub has_secret: bool,
    /// 已保存密钥的展示掩码（前 4 + 后 4，中间脱敏）；永不返回明文。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret_mask: Option<String>,
    #[serde(default)]
    pub config: serde_json::Value,
}

fn default_true() -> bool {
    true
}

impl ProviderProfile {
    pub fn llm(&self) -> Result<LlmConfig> {
        serde_json::from_value(self.config.clone())
            .map_err(|e| TranslationError::new("INVALID_CONFIG", format!("llm config: {e}")))
    }
    pub fn engine(&self) -> Result<EngineConfig> {
        serde_json::from_value(self.config.clone())
            .map_err(|e| TranslationError::new("INVALID_CONFIG", format!("engine config: {e}")))
    }
    pub fn ollama(&self) -> Result<OllamaConfig> {
        serde_json::from_value(self.config.clone())
            .map_err(|e| TranslationError::new("INVALID_CONFIG", format!("ollama config: {e}")))
    }
}

#[derive(Clone)]
pub struct ProviderContext {
    pub profile: ProviderProfile,
    /// 只存在于 Rust 内存，永不序列化回前端。
    pub secret: Option<String>,
}

impl std::fmt::Debug for ProviderContext {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProviderContext")
            .field("profile", &self.profile.id)
            .field("has_secret", &self.secret.is_some())
            .finish()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub ok: bool,
    pub latency_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effective: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/* ── 翻译请求与片段模型（§4.2 / §6.3） ───────────────────────────────── */

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlossaryEntry {
    pub source: String,
    pub target: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TranslateOptions {
    pub translate_frontmatter: bool,
    pub add_translated_metadata: bool,
    /// 对话框开关：完成后是否自动打开新文档（覆盖设置里的默认值）。
    pub open_after_save: bool,
    pub chunk_chars: usize,
    pub concurrency: usize,
    pub glossary_text: String,
    pub custom_prompt: String,
    pub output_mode: naming::OutputMode,
    pub output_dir: Option<String>,
    pub preserve_structure: bool,
    pub conflict_policy: naming::ConflictPolicy,
    /// 开跑前由 UI 预检得到的决定：overwrite / number / skip。
    pub conflict_decision: Option<String>,
    /// 覆盖必须由用户二次确认；后端拒绝未确认的覆盖。
    pub overwrite_confirmed: bool,
}

impl Default for TranslateOptions {
    fn default() -> Self {
        Self {
            translate_frontmatter: false,
            add_translated_metadata: false,
            open_after_save: true,
            chunk_chars: 1000,
            concurrency: 2,
            glossary_text: String::new(),
            custom_prompt: String::new(),
            output_mode: naming::OutputMode::SameDir,
            output_dir: None,
            preserve_structure: true,
            conflict_policy: naming::ConflictPolicy::Number,
            conflict_decision: None,
            overwrite_confirmed: false,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SegmentKind {
    Heading,
    Paragraph,
    ListItem,
    Quote,
    TableCell,
    LinkLabel,
    ImageAlt,
    FrontMatterValue,
    Footnote,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Piece {
    Text { text: String, range: Range<usize> },
    Fixed { text: String, range: Range<usize> },
}

impl Piece {
    pub fn text(&self) -> &str {
        match self {
            Piece::Text { text, .. } | Piece::Fixed { text, .. } => text,
        }
    }
    pub fn is_text(&self) -> bool {
        matches!(self, Piece::Text { .. })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub id: String,
    pub kind: SegmentKind,
    pub range: Range<usize>,
    pub pieces: Vec<Piece>,
    pub text_len: usize,
}

impl Segment {
    pub fn text_total(&self) -> String {
        let mut s = String::new();
        for p in &self.pieces {
            if p.is_text() {
                s.push_str(p.text());
            }
        }
        s
    }
    pub fn has_text(&self) -> bool {
        self.text_len > 0
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TranslatedPiece {
    Text { text: String },
    Fixed { text: String },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslatedSegment {
    pub id: String,
    pub pieces: Vec<TranslatedPiece>,
}

impl TranslatedSegment {
    pub fn render(&self) -> String {
        let mut s = String::new();
        for p in &self.pieces {
            match p {
                TranslatedPiece::Text { text } | TranslatedPiece::Fixed { text } => s.push_str(text),
            }
        }
        s
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_tokens: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationWarning {
    pub code: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslatedChunk {
    pub segments: Vec<TranslatedSegment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    #[serde(default)]
    pub warnings: Vec<TranslationWarning>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateChunk {
    pub job_id: String,
    pub index: usize,
    pub total: usize,
    pub source_lang: Option<String>,
    pub target_lang: String,
    pub segments: Vec<Segment>,
    pub context_before: Option<String>,
    pub glossary: Vec<GlossaryEntry>,
    pub options: TranslateOptions,
    pub document_title: Option<String>,
    pub section: Option<String>,
}

#[async_trait]
pub trait TranslationProvider: Send + Sync {
    fn kind(&self) -> ProviderKind;
    fn capabilities(&self) -> ProviderCapabilities;
    fn llm_caps(&self) -> Option<LlmCaps> {
        None
    }
    async fn probe(&self, ctx: &ProviderContext) -> Result<ProviderStatus>;
    async fn list_models(&self, _ctx: &ProviderContext) -> Result<Vec<ModelInfo>> {
        Ok(Vec::new())
    }
    async fn translate_chunk(&self, ctx: &ProviderContext, chunk: TranslateChunk) -> Result<TranslatedChunk>;
}

/* ── Noop（测试与恒等往返） ───────────────────────────────────────────── */

pub struct NoopProvider;

#[async_trait]
impl TranslationProvider for NoopProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::Llm
    }
    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities { requires_api_key: false, model_list: false, ..Default::default() }
    }
    async fn probe(&self, _ctx: &ProviderContext) -> Result<ProviderStatus> {
        Ok(ProviderStatus {
            ok: true,
            latency_ms: 0,
            model: Some("noop".into()),
            version: None,
            warnings: Vec::new(),
            effective: None,
        })
    }
    async fn translate_chunk(&self, _ctx: &ProviderContext, chunk: TranslateChunk) -> Result<TranslatedChunk> {
        let segments = chunk
            .segments
            .into_iter()
            .map(|s| TranslatedSegment {
                id: s.id,
                pieces: s
                    .pieces
                    .into_iter()
                    .map(|p| match p {
                        Piece::Text { text, .. } => TranslatedPiece::Text { text },
                        Piece::Fixed { text, .. } => TranslatedPiece::Fixed { text },
                    })
                    .collect(),
            })
            .collect();
        Ok(TranslatedChunk { segments, usage: None, warnings: Vec::new() })
    }
}

/* ── 共享小工具 ───────────────────────────────────────────────────────── */

pub fn now_secs() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub fn today_iso() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// 语言检测/命名共用：CJK 字符按 1 token，其他按 4 字符 1 token。
pub fn estimate_tokens(text: &str) -> usize {
    let mut cjk = 0usize;
    let mut other = 0usize;
    for ch in text.chars() {
        let u = ch as u32;
        if (0x3040..=0x30FF).contains(&u)
            || (0x3400..=0x4DBF).contains(&u)
            || (0x4E00..=0x9FFF).contains(&u)
            || (0xF900..=0xFAFF).contains(&u)
            || (0xAC00..=0xD7AF).contains(&u)
        {
            cjk += 1;
        } else {
            other += 1;
        }
    }
    cjk + other.div_ceil(4)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_estimate_mixes_cjk_and_ascii() {
        assert_eq!(estimate_tokens("你好"), 2);
        assert_eq!(estimate_tokens("abcd"), 1);
        assert!(estimate_tokens("hello 世界") >= 3);
    }
}
