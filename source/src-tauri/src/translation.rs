//! 翻译命令与任务编排（方案 v0.3 §9）。
//!
//! 领域逻辑在 `folio-translate`；这里负责：Provider 配置持久化、凭据管理器、
//! 目录扫描、逐文件流水线、事件与取消。全局同时只允许一个活动 job。

use crate::{AppState, CommandError};
use folio_core::{markdown, Settings};
use folio_db::{Db, ProviderRow};
use folio_translate as tr;
use folio_translate::naming::{self, ConflictAction, ConflictPolicy, OutputMode};
use folio_translate::providers::{self, prompt};
use folio_translate::{
    ProviderContext, ProviderKind, ProviderProfile, TranslateChunk, TranslateOptions, TranslatedChunk,
    TranslationError, TranslationProvider,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

const SERVICE: &str = "com.folio.translation";
const MAX_FILES: usize = 20_000;
/// 单个 Markdown 文件上限；批量不再限制总大小。
const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
/// 运行列表里每个分块展示的首段文字长度（约 25 个字，便于认出是哪一段）。
const CHUNK_PREVIEW_CHARS: usize = 25;
/// 单个分片失败后的自动重试次数；超过后才把错误交给用户。
const MAX_CHUNK_RETRIES: usize = 3;

/* ── 配置载荷 ─────────────────────────────────────────────────────────── */

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationConfig {
    pub settings: Settings,
    pub providers: Vec<ProviderProfile>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretChange {
    pub profile_id: String,
    pub action: String,
    #[serde(default)]
    pub value: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    pub scope: String,
    #[serde(default)]
    pub doc_path: Option<String>,
    #[serde(default)]
    pub folder_path: Option<String>,
    pub provider_id: String,
    pub target_lang: String,
    #[serde(default)]
    pub suffix_style: Option<String>,
    #[serde(default)]
    pub options: TranslateOptions,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderScanFile {
    pub path: String,
    pub file_name: String,
    pub words: i64,
    pub bytes: u64,
    pub conflict: bool,
}

/// 扫描排除项：逐条给 UI 展示“哪个文件、为什么被排除”。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderScanExcluded {
    pub path: String,
    /// 相对扫描根目录的展示路径（嵌套文件可区分同名文件）。
    pub relative_path: String,
    /// file / dir / symlink
    pub kind: String,
    /// hidden / temp / symlink / target_lang / oversized / output_dir / unreadable
    pub reason: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderScan {
    pub folder_name: String,
    pub file_count: usize,
    pub total_words: i64,
    pub total_bytes: u64,
    pub excluded_count: usize,
    pub excluded_files: Vec<FolderScanExcluded>,
    /// 因单文件超过 10 MiB 被跳过的 Markdown 数；与普通 excluded（隐藏/临时等）分开上报。
    pub oversized_count: usize,
    pub conflict_count: usize,
    pub files: Vec<FolderScanFile>,
    pub truncated: bool,
    pub warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NamingPreview {
    pub base_name: String,
    pub resolved_name: String,
    pub relative_path: String,
    pub conflict: String,
    pub path_length_ok: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirCheck {
    pub ok: bool,
    pub reason: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResult {
    pub source_path: String,
    pub file_name: String,
    pub output_path: Option<String>,
    pub words: i64,
    pub elapsed_ms: u64,
    pub status: String,
    pub error_code: Option<String>,
    pub reason: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationSummary {
    pub ok: usize,
    pub fail: usize,
    pub skip: usize,
    pub elapsed_ms: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEvent {
    pub job_id: String,
    pub phase: String,
    pub done: usize,
    pub total: usize,
    pub unit: String,
    pub elapsed_ms: u64,
    /// 当前文件已用时间；准备阶段/文件级事件可为 0。分片进度用它显示单文件用时。
    pub file_elapsed_ms: u64,
    pub current_file: Option<String>,
    /// v1.1：同时运行的文件数，前端据此决定展示聚合进度还是单文件进度。
    pub active_files: usize,
    /// v1.1：当前分片所属文件在任务中的源序号。
    pub file_index: Option<usize>,
    /// v1.1：任务级已完成分片数/已登记分片总数（后者随文件开始规划而增长）。
    pub job_done: usize,
    pub job_total: usize,
    /// v1.1：当前文件内已完成分片数/分片总数。
    pub file_done: usize,
    pub file_total: usize,
}

/// 计划完成后发给前端的单个分块摘要：index + 首段文字预览。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkPreviewInfo {
    pub index: usize,
    pub preview: String,
}

/// 单文件分块计划事件；文档模式据此把“分块 1”补成可辨识的正文开头。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkPlanEvent {
    pub job_id: String,
    pub file_index: usize,
    pub file_name: String,
    pub chunks: Vec<ChunkPreviewInfo>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEvent {
    pub job_id: String,
    pub index: usize,
    pub total: usize,
    #[serde(flatten)]
    pub result: FileResult,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoneEvent {
    pub job_id: String,
    pub summary: TranslationSummary,
    pub results: Vec<FileResult>,
    pub opened_doc_path: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelledEvent {
    pub job_id: String,
    pub summary: TranslationSummary,
    pub results: Vec<FileResult>,
    pub kept_files: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorEvent {
    pub job_id: String,
    pub error: ErrorInfo,
    pub saved: Vec<FileResult>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorInfo {
    pub code: String,
    pub detail: String,
    pub retryable: bool,
}

/* ── 任务管理 ─────────────────────────────────────────────────────────── */

/// 失败文件已成功分块的暂存；`translation_retry_failed` 新建 job 时复用。
/// 只按“源路径 + chunk index”缓存；源文件 mtime/size 变化时整文件失效。
#[derive(Default)]
struct RetryCache {
    chunks: HashMap<(String, usize), TranslatedChunk>,
    /// 上次失败发生在装配/质量检查：成功分块不可复用，重试时必须整篇重翻。
    assembly_failed: HashSet<String>,
    stamps: HashMap<String, (i64, u64)>,
}

fn clear_cached_file(cache: &Mutex<RetryCache>, path: &str) {
    if let Ok(mut c) = cache.lock() {
        c.chunks.retain(|(p, _), _| p != path);
        c.assembly_failed.remove(path);
    }
}

fn mark_assembly_failure(cache: &Mutex<RetryCache>, path: &str) {
    clear_cached_file(cache, path);
    if let Ok(mut c) = cache.lock() {
        c.assembly_failed.insert(path.to_string());
    }
}

fn cache_successes(cache: &Mutex<RetryCache>, path: &str, successes: &[(usize, TranslatedChunk)]) {
    if let Ok(mut c) = cache.lock() {
        for (index, chunk) in successes {
            c.chunks.insert((path.to_string(), *index), chunk.clone());
        }
        c.assembly_failed.remove(path);
        if c.chunks.len() > 10_000 {
            // 只保留失败文件；极端情况下避免无界增长。
            c.chunks.clear();
        }
    }
}

#[derive(Clone)]
pub struct JobSpec {
    pub job_id: String,
    pub scope: String,
    pub files: Vec<PathBuf>,
    pub source_root: Option<PathBuf>,
    pub provider: ProviderProfile,
    pub secret: Option<String>,
    pub target_lang: String,
    pub suffix_style: String,
    pub options: TranslateOptions,
    /// 仅重试失败任务时由 `LastJob` 带入；普通任务为 None。
    retry_cache: Option<Arc<Mutex<RetryCache>>>,
}

struct RunningJob {
    job_id: String,
    cancel: Arc<AtomicBool>,
    /// watch 保存“已取消”状态，分片请求可以 await 它并立即被 drop；AtomicBool 单独无法唤醒 await。
    cancel_tx: tokio::sync::watch::Sender<bool>,
}

struct LastJob {
    job_id: String,
    spec: JobSpec,
    failed: Vec<String>,
}

/// 文件夹扫描快照键：与 translation_scan_folder 的参数一一对应，避免不同选项误复用。
#[derive(Clone, PartialEq, Eq)]
struct ScanKey {
    folder: PathBuf,
    include_subdirs: bool,
    target_lang: String,
    suffix_style: String,
    output_mode: OutputMode,
    output_dir: Option<PathBuf>,
    preserve_structure: bool,
}

struct CachedScan {
    key: ScanKey,
    at: Instant,
    folder_mtime: Option<SystemTime>,
    scan: FolderScan,
}

#[derive(Default)]
struct ManagerState {
    current: Option<RunningJob>,
    last: Option<LastJob>,
    scan: Option<CachedScan>,
}

#[derive(Default)]
pub struct TranslationManager {
    inner: Mutex<ManagerState>,
}

impl TranslationManager {
    fn begin(&self, job_id: &str, cancel: Arc<AtomicBool>, cancel_tx: tokio::sync::watch::Sender<bool>) -> bool {
        let Ok(mut g) = self.inner.lock() else { return false };
        if g.current.is_some() {
            return false;
        }
        g.current = Some(RunningJob { job_id: job_id.to_string(), cancel, cancel_tx });
        true
    }

    fn cancel(&self, job_id: &str) -> bool {
        let Ok(g) = self.inner.lock() else { return false };
        match &g.current {
            Some(j) if j.job_id == job_id => {
                j.cancel.store(true, Ordering::SeqCst);
                let _ = j.cancel_tx.send(true);
                true
            }
            _ => false,
        }
    }

    fn finish(&self, job_id: &str) {
        if let Ok(mut g) = self.inner.lock() {
            if g.current.as_ref().map(|j| j.job_id.as_str()) == Some(job_id) {
                g.current = None;
            }
        }
    }

    fn store_last(&self, spec: JobSpec, failed: Vec<String>) {
        if let Ok(mut g) = self.inner.lock() {
            g.last = Some(LastJob { job_id: spec.job_id.clone(), spec, failed });
        }
    }

    fn last_failed(&self, job_id: &str) -> Option<(JobSpec, Vec<String>)> {
        let g = self.inner.lock().ok()?;
        let last = g.last.as_ref()?;
        if last.job_id == job_id {
            Some((last.spec.clone(), last.failed.clone()))
        } else {
            None
        }
    }

    fn is_busy(&self) -> bool {
        self.inner.lock().map(|g| g.current.is_some()).unwrap_or(false)
    }

    /// 缓存最近一次文件夹扫描；start 在 60 秒内且目录 mtime 未变时复用，避免同一批文件
    /// 在「打开对话框扫描 → 点开始」之间被完整读两遍。
    fn store_scan(&self, key: ScanKey, folder_mtime: Option<SystemTime>, scan: FolderScan) {
        if let Ok(mut g) = self.inner.lock() {
            g.scan = Some(CachedScan { key, at: Instant::now(), folder_mtime, scan });
        }
    }

    fn take_scan(&self, key: &ScanKey, folder_mtime: Option<SystemTime>) -> Option<FolderScan> {
        let mut g = self.inner.lock().ok()?;
        let cached = g.scan.take()?;
        if &cached.key != key || cached.at.elapsed() > Duration::from_secs(60) || cached.folder_mtime != folder_mtime {
            return None;
        }
        Some(cached.scan)
    }
}

/* ── 配置读写 ─────────────────────────────────────────────────────────── */

fn secret_ref(profile_key: &str) -> String {
    format!("provider/{profile_key}")
}

fn keyring_entry(profile_key: &str) -> std::result::Result<keyring::Entry, TranslationError> {
    keyring::Entry::new(SERVICE, &secret_ref(profile_key))
        .map_err(|e| TranslationError::new("INVALID_CONFIG", format!("credential manager: {e}")))
}

fn read_secret(profile_key: &str) -> Option<String> {
    keyring_entry(profile_key).ok().and_then(|e| e.get_password().ok()).filter(|s| !s.is_empty())
}

fn write_secret(profile_key: &str, value: &str) -> std::result::Result<(), TranslationError> {
    if value.trim().is_empty() {
        return delete_secret(profile_key);
    }
    keyring_entry(profile_key)?
        .set_password(value)
        .map_err(|e| TranslationError::new("INVALID_CONFIG", format!("credential manager: {e}")))
}

fn delete_secret(profile_key: &str) -> std::result::Result<(), TranslationError> {
    if let Ok(entry) = keyring_entry(profile_key) {
        let _ = entry.delete_credential();
    }
    Ok(())
}

fn kind_str(kind: ProviderKind) -> &'static str {
    match kind {
        ProviderKind::Llm => "llm",
        ProviderKind::Engine => "engine",
        ProviderKind::Ollama => "ollama",
    }
}

fn mask_secret(secret: &str) -> String {
    let chars: Vec<char> = secret.chars().collect();
    if chars.len() <= 8 {
        return "•".repeat(chars.len().max(8));
    }
    let first: String = chars[..4].iter().collect();
    let last: String = chars[chars.len() - 4..].iter().collect();
    format!("{first}{}{last}", "•".repeat((chars.len() - 8).min(12)))
}

fn row_to_profile(row: &ProviderRow) -> ProviderProfile {
    let config: serde_json::Value = serde_json::from_str(&row.config_json).unwrap_or(serde_json::Value::Null);
    let kind = match row.kind.as_str() {
        "engine" => ProviderKind::Engine,
        "ollama" => ProviderKind::Ollama,
        _ => ProviderKind::Llm,
    };
    let secret = if row.secret_ref.is_some() { read_secret(&row.profile_key) } else { None };
    ProviderProfile {
        id: row.id.clone(),
        profile_key: row.profile_key.clone(),
        kind,
        name: row.name.clone(),
        enabled: row.enabled,
        has_secret: secret.is_some(),
        secret_mask: secret.as_deref().map(mask_secret),
        config,
    }
}

fn profile_key(profile: &ProviderProfile) -> String {
    if !profile.profile_key.trim().is_empty() {
        return profile.profile_key.trim().to_string();
    }
    match profile.kind {
        ProviderKind::Llm => {
            let vendor = profile.config.get("vendor").and_then(|v| v.as_str()).unwrap_or("custom");
            format!("llm:{vendor}")
        }
        ProviderKind::Engine => {
            let engine = profile.config.get("engine").and_then(|v| v.as_str()).unwrap_or("custom");
            format!("engine:{engine}")
        }
        ProviderKind::Ollama => "ollama".into(),
    }
}

fn validate_profile(profile: &ProviderProfile) -> std::result::Result<(), TranslationError> {
    let key = profile_key(profile);
    match profile.kind {
        ProviderKind::Llm => {
            if !key.starts_with("llm:") {
                return Err(TranslationError::new("INVALID_CONFIG", "llm profile key must start with llm:"));
            }
            let cfg = profile.llm()?;
            validate_url(&cfg.base_url)?;
            if cfg.model.trim().is_empty() {
                return Err(TranslationError::new("INVALID_CONFIG", "LLM model is required"));
            }
            validate_headers(&cfg.extra_headers)?;
        }
        ProviderKind::Engine => {
            if !key.starts_with("engine:") {
                return Err(TranslationError::new("INVALID_CONFIG", "engine profile key must start with engine:"));
            }
            let cfg = profile.engine()?;
            if cfg.endpoint.trim().is_empty() {
                return Err(TranslationError::new("INVALID_CONFIG", "engine endpoint is required"));
            }
            validate_url(&cfg.endpoint)?;
            validate_headers(&cfg.extra_headers)?;
        }
        ProviderKind::Ollama => {
            if key != "ollama" {
                return Err(TranslationError::new("INVALID_CONFIG", "ollama profile key must be ollama"));
            }
            let cfg = profile.ollama()?;
            validate_url(&cfg.base_url)?;
        }
    }
    Ok(())
}

fn validate_url(url: &str) -> std::result::Result<(), TranslationError> {
    let parsed =
        reqwest::Url::parse(url).map_err(|e| TranslationError::new("INVALID_CONFIG", format!("invalid URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(TranslationError::new("INVALID_CONFIG", "only http/https URLs are allowed"));
    }
    if parsed.host_str().is_none() {
        return Err(TranslationError::new("INVALID_CONFIG", "URL must have a host"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(TranslationError::new("INVALID_CONFIG", "URL must not contain credentials"));
    }
    Ok(())
}

fn validate_headers(headers: &std::collections::BTreeMap<String, String>) -> std::result::Result<(), TranslationError> {
    const FORBIDDEN: [&str; 11] = [
        "host",
        "content-length",
        "transfer-encoding",
        "connection",
        "authorization",
        "proxy-authorization",
        "cookie",
        "set-cookie",
        "api-key",
        "x-api-key",
        "ocp-apim-subscription-key",
    ];
    for name in headers.keys() {
        let lower = name.to_ascii_lowercase();
        if FORBIDDEN.contains(&lower.as_str()) || lower == "x-goog-api-key" {
            return Err(TranslationError::new(
                "INVALID_CONFIG",
                format!("header is not allowed in extraHeaders: {name}"),
            ));
        }
    }
    Ok(())
}

fn row_for(profile: &ProviderProfile, now: i64) -> ProviderRow {
    let key = profile_key(profile);
    let (vendor, api_style) = match profile.kind {
        ProviderKind::Llm => {
            let v = profile.config.get("vendor").and_then(|x| x.as_str()).map(str::to_string);
            let s = profile.config.get("apiStyle").and_then(|x| x.as_str()).map(str::to_string);
            (v, s)
        }
        ProviderKind::Engine => (profile.config.get("engine").and_then(|x| x.as_str()).map(str::to_string), None),
        ProviderKind::Ollama => (None, None),
    };
    ProviderRow {
        id: if profile.id.trim().is_empty() { key.clone() } else { profile.id.clone() },
        profile_key: key.clone(),
        kind: kind_str(profile.kind).into(),
        vendor,
        api_style,
        name: profile.name.clone(),
        config_json: serde_json::to_string(&profile.config).unwrap_or_else(|_| "{}".into()),
        secret_ref: match profile.kind {
            ProviderKind::Ollama => None,
            _ => Some(format!("provider/{key}")),
        },
        enabled: profile.enabled,
        created_at: now,
        updated_at: now,
    }
}

fn config_get_blocking(db: &Db) -> std::result::Result<TranslationConfig, CommandError> {
    let settings = db.settings().map_err(CommandError::from)?;
    let rows = db.translation_providers().map_err(CommandError::from)?;
    let providers = rows.iter().map(row_to_profile).collect();
    Ok(TranslationConfig { settings, providers })
}

#[tauri::command]
pub async fn translation_config_get(
    state: State<'_, AppState>,
) -> std::result::Result<TranslationConfig, CommandError> {
    let db = state.db();
    tauri::async_runtime::spawn_blocking(move || config_get_blocking(&db))
        .await
        .map_err(|e| CommandError::new("internal", e.to_string()))?
}

#[tauri::command]
pub async fn translation_config_save(
    state: State<'_, AppState>,
    settings: Settings,
    providers: Vec<ProviderProfile>,
    secrets: Vec<SecretChange>,
) -> std::result::Result<TranslationConfig, CommandError> {
    let db = state.db();
    tauri::async_runtime::spawn_blocking(move || save_config_blocking(&db, settings, providers, secrets))
        .await
        .map_err(|e| CommandError::new("internal", e.to_string()))?
}

fn save_config_blocking(
    db: &Db,
    mut settings: Settings,
    providers: Vec<ProviderProfile>,
    secrets: Vec<SecretChange>,
) -> std::result::Result<TranslationConfig, CommandError> {
    let mut seen = HashSet::new();
    for p in &providers {
        validate_profile(p).map_err(command_err)?;
        let key = profile_key(p);
        if !seen.insert(key.clone()) {
            return Err(CommandError::new("INVALID_CONFIG", format!("duplicate profile key: {key}")));
        }
    }
    let old = db.translation_providers().map_err(CommandError::from)?;
    let old_keys: HashSet<String> = old.iter().map(|r| r.profile_key.clone()).collect();
    let new_keys: HashSet<String> = providers.iter().map(profile_key).collect();

    for change in &secrets {
        match change.action.as_str() {
            "set" => {
                let value = change.value.as_deref().unwrap_or("");
                write_secret(&change.profile_id, value).map_err(command_err)?;
            }
            "clear" => delete_secret(&change.profile_id).map_err(command_err)?,
            _ => return Err(CommandError::new("INVALID_CONFIG", "unknown secret action")),
        }
    }
    // 删除已移除的 Provider 凭据
    for key in old_keys.difference(&new_keys) {
        let _ = delete_secret(key);
    }

    // 设置字段夹紧，防止前端手改 JSON 写入离谱值
    settings.translation.chunk_chars = settings.translation.chunk_chars.clamp(500, 8000);
    settings.translation.concurrency = settings.translation.concurrency.clamp(1, 8);
    if settings.translation.target_lang.trim().is_empty() {
        settings.translation.target_lang = "en".into();
    }
    if !naming::is_supported_lang(&settings.translation.target_lang) {
        return Err(CommandError::new("UNSUPPORTED_LANG", "unsupported default target language"));
    }

    let now = tr::now_secs();
    let rows: Vec<ProviderRow> = providers.iter().map(|p| row_for(p, now)).collect();
    db.save_translation_config(&settings, &rows).map_err(CommandError::from)?;
    config_get_blocking(db)
}

fn command_err(e: TranslationError) -> CommandError {
    CommandError::new(static_code(&e.code), e.detail)
}

fn static_code(code: &str) -> &'static str {
    match code {
        "NO_PROVIDER" => "NO_PROVIDER",
        "NO_FILES" => "NO_FILES",
        "NO_SECRET" => "NO_SECRET",
        "AUTH" => "AUTH",
        "QUOTA" => "QUOTA",
        "RATE_LIMIT" => "RATE_LIMIT",
        "MODEL_NOT_FOUND" => "MODEL_NOT_FOUND",
        "LOCAL_SERVICE_DOWN" => "LOCAL_SERVICE_DOWN",
        "LOCAL_OOM" => "LOCAL_OOM",
        "TIMEOUT" => "TIMEOUT",
        "NETWORK" => "NETWORK",
        "UNSUPPORTED_LANG" => "UNSUPPORTED_LANG",
        "PAYLOAD_TOO_LARGE" => "PAYLOAD_TOO_LARGE",
        "INVALID_RESPONSE" => "INVALID_RESPONSE",
        "PLACEHOLDER_LOST" => "PLACEHOLDER_LOST",
        "STRUCTURE_MISMATCH" => "STRUCTURE_MISMATCH",
        "OUTPUT_EXISTS" => "OUTPUT_EXISTS",
        "CANCELLED" => "CANCELLED",
        "TOO_LARGE" => "TOO_LARGE",
        "PARAM_REJECTED" => "PARAM_REJECTED",
        "OUTPUT_DIR_UNAVAILABLE" => "OUTPUT_DIR_UNAVAILABLE",
        "OUTPUT_PATH_TOO_LONG" => "OUTPUT_PATH_TOO_LONG",
        "WRITE_FAILED" => "WRITE_FAILED",
        "JOB_BUSY" => "JOB_BUSY",
        "GLOSSARY_IMPORT_FAILED" => "GLOSSARY_IMPORT_FAILED",
        "PRIVACY_NOT_ACKED" => "PRIVACY_NOT_ACKED",
        "INVALID_CONFIG" => "INVALID_CONFIG",
        "OUTPUT_TRUNCATED" => "OUTPUT_TRUNCATED",
        _ => "internal",
    }
}

/* ── 连接测试 / 模型列表 ─────────────────────────────────────────────── */

fn resolve_secret(profile: &ProviderProfile, secret: Option<String>) -> Option<String> {
    secret.filter(|s| !s.trim().is_empty()).or_else(|| read_secret(&profile_key(profile)))
}

fn build_context(profile: &ProviderProfile, secret: Option<String>) -> ProviderContext {
    ProviderContext { profile: profile.clone(), secret: resolve_secret(profile, secret) }
}

#[tauri::command]
pub async fn translation_provider_test(
    profile: ProviderProfile,
    secret: Option<String>,
) -> std::result::Result<tr::ProviderStatus, CommandError> {
    validate_profile(&profile).map_err(command_err)?;
    let provider = providers::make_provider(&profile).map_err(command_err)?;
    let ctx = build_context(&profile, secret);
    provider.probe(&ctx).await.map_err(command_err)
}

#[tauri::command]
pub async fn translation_models_list(
    profile: ProviderProfile,
    secret: Option<String>,
) -> std::result::Result<Vec<tr::ModelInfo>, CommandError> {
    validate_profile(&profile).map_err(command_err)?;
    let provider = providers::make_provider(&profile).map_err(command_err)?;
    let ctx = build_context(&profile, secret);
    provider.list_models(&ctx).await.map_err(command_err)
}

/* ── 目录与命名 ───────────────────────────────────────────────────────── */

fn is_temp_name(name: &str) -> bool {
    name.starts_with("~$") || name.ends_with(".tmp") || name.ends_with(".bak")
}

fn is_hidden_name(name: &str, meta: &std::fs::Metadata) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x2 != 0
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        false
    }
}

fn path_under(file: &Path, dir: &Path) -> bool {
    let f = file.to_string_lossy().to_lowercase().replace('\\', "/");
    let d = dir.to_string_lossy().to_lowercase().replace('\\', "/");
    let d = d.trim_end_matches('/');
    !d.is_empty() && f.len() > d.len() && f.starts_with(d) && f.as_bytes().get(d.len()) == Some(&b'/')
}

/// 扫描线程内部的排除记录；序列化前再补上相对根目录的展示路径。
struct RawExcluded {
    path: PathBuf,
    kind: &'static str,
    reason: &'static str,
}

fn push_excluded(out: &mut Vec<RawExcluded>, path: &Path, kind: &'static str, reason: &'static str) {
    out.push(RawExcluded { path: path.to_path_buf(), kind, reason });
}

fn is_md_path(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref(),
        Some("md") | Some("markdown")
    )
}

fn relative_display(root: &Path, path: &Path) -> String {
    if path == root {
        return path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string());
    }
    path.strip_prefix(root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| path.to_string_lossy().to_string())
}

fn walk_md(
    root: &Path,
    include_subdirs: bool,
    out: &mut Vec<PathBuf>,
    excluded: &mut Vec<RawExcluded>,
    oversized: &mut usize,
    truncated: &mut bool,
) {
    if out.len() >= MAX_FILES {
        *truncated = true;
        return;
    }
    let Ok(rd) = std::fs::read_dir(root) else {
        push_excluded(excluded, root, "dir", "unreadable");
        return;
    };
    for entry in rd.flatten() {
        if out.len() >= MAX_FILES {
            *truncated = true;
            return;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        if meta.file_type().is_symlink() {
            push_excluded(excluded, &path, "symlink", "symlink");
            continue;
        }
        let hidden = is_hidden_name(&name, &meta);
        let temp = is_temp_name(&name);
        if hidden || temp {
            // 只有目录或 Markdown 才可能进入翻译范围；隐藏的 .gitignore 等不算“被排除的文件”。
            if meta.is_dir() || (meta.is_file() && is_md_path(&path)) {
                push_excluded(
                    excluded,
                    &path,
                    if meta.is_dir() { "dir" } else { "file" },
                    if hidden { "hidden" } else { "temp" },
                );
            }
            continue;
        }
        if meta.is_dir() {
            if include_subdirs {
                walk_md(&path, true, out, excluded, oversized, truncated);
            }
            continue;
        }
        if !meta.is_file() || !is_md_path(&path) {
            continue;
        }
        if meta.len() > MAX_FILE_BYTES {
            *oversized += 1;
            push_excluded(excluded, &path, "file", "oversized");
            continue;
        }
        out.push(path);
    }
}

fn scan_folder_impl(
    folder: &Path,
    include_subdirs: bool,
    target_lang: &str,
    suffix_style: &str,
    output_mode: OutputMode,
    output_dir: Option<&Path>,
    preserve_structure: bool,
) -> std::result::Result<FolderScan, TranslationError> {
    let mut files = Vec::new();
    let mut excluded: Vec<RawExcluded> = Vec::new();
    let mut oversized = 0usize;
    let mut truncated = false;
    walk_md(folder, include_subdirs, &mut files, &mut excluded, &mut oversized, &mut truncated);

    let mut out_files = Vec::new();
    let mut total_words = 0i64;
    let mut total_bytes = 0u64;
    let mut conflicts = 0usize;
    let mut accepted = Vec::new();
    for path in files {
        if naming::has_lang_suffix(&path, target_lang) {
            push_excluded(&mut excluded, &path, "file", "target_lang");
            continue;
        }
        if let Some(dir) = output_dir {
            // 输出目录就是源目录时不能把源文件全排除掉
            let same = dir
                .to_string_lossy()
                .trim_end_matches(['\\', '/'])
                .eq_ignore_ascii_case(folder.to_string_lossy().trim_end_matches(['\\', '/']));
            if !same && path_under(&path, dir) {
                push_excluded(&mut excluded, &path, "file", "output_dir");
                continue;
            }
        }
        let Ok(src) = folio_fs::read_md(&path) else {
            push_excluded(&mut excluded, &path, "file", "unreadable");
            continue;
        };
        let words = markdown::stats(&src).0;
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let base = naming::output_path(
            &path,
            target_lang,
            suffix_style,
            output_mode,
            output_dir,
            preserve_structure,
            Some(folder),
        )?;
        let conflict = base.exists();
        if conflict {
            conflicts += 1;
        }
        total_words += words;
        total_bytes += size;
        out_files.push(FolderScanFile {
            path: path.to_string_lossy().to_string(),
            file_name: path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
            words,
            bytes: size,
            conflict,
        });
        accepted.push(path);
    }
    let excluded_files: Vec<FolderScanExcluded> = excluded
        .into_iter()
        .map(|e| FolderScanExcluded {
            path: e.path.to_string_lossy().to_string(),
            relative_path: relative_display(folder, &e.path),
            kind: e.kind.to_string(),
            reason: e.reason.to_string(),
        })
        .collect();
    let excluded_count = excluded_files.len();
    let mut warnings = Vec::new();
    if truncated {
        warnings.push("scan_truncated".into());
    }
    if oversized > 0 {
        warnings.push("single_file_too_large".into());
    }
    Ok(FolderScan {
        folder_name: folder.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
        file_count: accepted.len(),
        total_words,
        total_bytes,
        excluded_count,
        excluded_files,
        oversized_count: oversized,
        conflict_count: conflicts,
        files: out_files,
        truncated,
        warnings,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn translation_scan_folder(
    state: State<'_, AppState>,
    folder_path: String,
    include_subdirs: bool,
    target_lang: String,
    suffix_style: String,
    output_mode: OutputMode,
    output_dir: Option<String>,
    preserve_structure: bool,
) -> std::result::Result<FolderScan, CommandError> {
    let folder = PathBuf::from(folder_path);
    if !folder.is_dir() {
        return Err(CommandError::new("OUTPUT_DIR_UNAVAILABLE", "folder does not exist"));
    }
    let key = ScanKey {
        folder: folder.clone(),
        include_subdirs,
        target_lang: target_lang.clone(),
        suffix_style: suffix_style.clone(),
        output_mode,
        output_dir: output_dir.clone().map(PathBuf::from),
        preserve_structure,
    };
    let folder_mtime = std::fs::metadata(&folder).and_then(|m| m.modified()).ok();
    let manager = state.translation.clone();
    let scan = tauri::async_runtime::spawn_blocking(move || {
        scan_folder_impl(
            &folder,
            include_subdirs,
            &target_lang,
            &suffix_style,
            output_mode,
            output_dir.as_deref().map(Path::new),
            preserve_structure,
        )
        .map_err(command_err)
    })
    .await
    .map_err(|e| CommandError::new("internal", e.to_string()))??;
    manager.store_scan(key, folder_mtime, scan.clone());
    Ok(scan)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn translation_pick_output(
    doc_path: String,
    target_lang: String,
    suffix_style: String,
    output_mode: OutputMode,
    output_dir: Option<String>,
    preserve_structure: bool,
    conflict_policy: ConflictPolicy,
) -> std::result::Result<NamingPreview, CommandError> {
    let doc = PathBuf::from(&doc_path);
    let base = naming::output_path(
        &doc,
        &target_lang,
        &suffix_style,
        output_mode,
        output_dir.as_deref().map(Path::new),
        preserve_structure,
        doc.parent(),
    )
    .map_err(command_err)?;
    let exists = base.exists();
    let resolved = match (exists, conflict_policy) {
        (false, _) => base.clone(),
        (true, ConflictPolicy::Number) => naming::numbered_path(&base),
        (true, _) => base.clone(),
    };
    let conflict = if !exists {
        "none"
    } else {
        match conflict_policy {
            ConflictPolicy::Number => "numbered",
            ConflictPolicy::Ask => "skip",
            ConflictPolicy::Overwrite => "overwrite",
        }
    };
    Ok(NamingPreview {
        base_name: base.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
        resolved_name: resolved.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
        relative_path: resolved.to_string_lossy().to_string(),
        conflict: conflict.into(),
        path_length_ok: !naming::path_too_long(&resolved),
    })
}

#[tauri::command]
pub async fn translation_validate_dir(path: String) -> DirCheck {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&path);
        if !p.is_dir() {
            return DirCheck { ok: false, reason: Some("not_a_directory".into()) };
        }
        let probe = p.join(format!(".folio-write-probe-{}", std::process::id()));
        match std::fs::write(&probe, b"ok") {
            Ok(()) => {
                let _ = std::fs::remove_file(&probe);
                DirCheck { ok: true, reason: None }
            }
            Err(e) => DirCheck { ok: false, reason: Some(e.to_string()) },
        }
    })
    .await
    .unwrap_or(DirCheck { ok: false, reason: Some("internal".into()) })
}

#[tauri::command]
pub async fn translation_pick_dir(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .blocking_pick_folder()
            .and_then(|p| p.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

/* ── 术语表 ───────────────────────────────────────────────────────────── */

#[tauri::command]
pub async fn translation_glossary_import(
    app: AppHandle,
    current_text: String,
) -> std::result::Result<Option<tr::glossary::GlossaryImportResult>, CommandError> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("Glossary", &["csv", "json"])
            .blocking_pick_file()
            .and_then(|p| p.into_path().ok())
    })
    .await
    .map_err(|e| CommandError::new("internal", e.to_string()))?;
    let Some(path) = picked else { return Ok(None) };
    let raw = std::fs::read(&path).map_err(|e| CommandError::new("WRITE_FAILED", e.to_string()))?;
    let text = String::from_utf8_lossy(&raw);
    let name = path.file_name().map(|s| s.to_string_lossy().to_string());
    tr::glossary::import_and_merge(&current_text, &text, name.as_deref()).map(Some).map_err(command_err)
}

#[tauri::command]
pub async fn translation_glossary_export(
    app: AppHandle,
    text: String,
    format: String,
) -> std::result::Result<Option<String>, CommandError> {
    let ext = if format.eq_ignore_ascii_case("json") { "json" } else { "csv" };
    let picked = tauri::async_runtime::spawn_blocking({
        let ext = ext.to_string();
        move || {
            app.dialog()
                .file()
                .set_file_name(format!("folio-glossary.{ext}"))
                .add_filter("Glossary", &[ext.as_str()])
                .blocking_save_file()
                .and_then(|p| p.into_path().ok())
        }
    })
    .await
    .map_err(|e| CommandError::new("internal", e.to_string()))?;
    let Some(path) = picked else { return Ok(None) };
    let entries = tr::glossary::parse_text(&text).entries;
    let body = if ext == "json" { tr::glossary::export_json(&entries) } else { tr::glossary::export_csv(&entries) };
    folio_fs::write_text(&path, &body).map_err(|e| CommandError::new("WRITE_FAILED", e.to_string()))?;
    Ok(Some(path.to_string_lossy().to_string()))
}

/* ── 启动 / 取消 ──────────────────────────────────────────────────────── */

fn api_style_str(style: tr::ApiStyle) -> &'static str {
    match style {
        tr::ApiStyle::OpenAiChat => "openai_chat",
        tr::ApiStyle::AnthropicMessages => "anthropic_messages",
        tr::ApiStyle::GeminiGenerate => "gemini_generate",
    }
}

fn host_of(url: &str) -> Option<String> {
    reqwest::Url::parse(url).ok().and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
}

fn is_local_host(host: &str) -> bool {
    host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]"
}

fn privacy_ok(profile: &ProviderProfile) -> bool {
    if profile.kind != ProviderKind::Llm {
        return true;
    }
    let Ok(cfg) = profile.llm() else { return false };
    let Some(host) = host_of(&cfg.base_url) else { return false };
    if is_local_host(&host) {
        return true;
    }
    match &cfg.privacy_ack {
        Some(ack) => {
            let host_ok = ack.host.eq_ignore_ascii_case(&host);
            let style_ok = ack.api_style.as_deref().map(|s| s == api_style_str(cfg.api_style)).unwrap_or(true);
            host_ok && style_ok
        }
        None => false,
    }
}

#[tauri::command]
pub async fn translation_start(
    app: AppHandle,
    state: State<'_, AppState>,
    req: StartRequest,
) -> std::result::Result<serde_json::Value, CommandError> {
    let manager = state.translation.clone();
    if manager.is_busy() {
        return Err(CommandError::new("JOB_BUSY", "another translation job is running"));
    }
    if !naming::is_supported_lang(&req.target_lang) {
        return Err(CommandError::new("UNSUPPORTED_LANG", "unsupported target language"));
    }
    let db = state.db();
    // SQLite + Windows 凭据管理器都是同步阻塞调用，放到阻塞线程，避免拖住任务启动。
    let db_for_config = db.clone();
    let (settings, providers) = tauri::async_runtime::spawn_blocking(move || {
        let settings = db_for_config.settings().map_err(CommandError::from)?;
        let rows = db_for_config.translation_providers().map_err(CommandError::from)?;
        let providers: Vec<ProviderProfile> = rows.iter().map(row_to_profile).collect();
        Ok::<_, CommandError>((settings, providers))
    })
    .await
    .map_err(|e| CommandError::new("internal", e.to_string()))??;
    let profile = providers
        .iter()
        .find(|p| p.id == req.provider_id || p.profile_key == req.provider_id)
        .cloned()
        .ok_or_else(|| CommandError::new("NO_PROVIDER", "translation provider not found"))?;

    if !privacy_ok(&profile) {
        return Err(CommandError::new("PRIVACY_NOT_ACKED", "privacy acknowledgement is required"));
    }
    if req.options.output_mode == OutputMode::OtherDir {
        let Some(dir) = req.options.output_dir.as_deref() else {
            return Err(CommandError::new("OUTPUT_DIR_UNAVAILABLE", "output directory is empty"));
        };
        let check = translation_validate_dir(dir.to_string()).await;
        if !check.ok {
            return Err(CommandError::new("OUTPUT_DIR_UNAVAILABLE", check.reason.unwrap_or_default()));
        }
    }

    let (files, source_root, scope) = match req.scope.as_str() {
        "folder" => {
            let folder = req
                .folder_path
                .as_deref()
                .map(PathBuf::from)
                .ok_or_else(|| CommandError::new("INVALID_CONFIG", "folder path is required"))?;
            if !folder.is_dir() {
                return Err(CommandError::new("OUTPUT_DIR_UNAVAILABLE", "folder does not exist"));
            }
            let suffix_style_for_scan =
                req.suffix_style.clone().unwrap_or_else(|| settings.translation.suffix_style.clone());
            let scan_key = ScanKey {
                folder: folder.clone(),
                include_subdirs: true,
                target_lang: req.target_lang.clone(),
                suffix_style: suffix_style_for_scan.clone(),
                output_mode: req.options.output_mode,
                output_dir: req.options.output_dir.clone().map(PathBuf::from),
                preserve_structure: req.options.preserve_structure,
            };
            let folder_mtime = std::fs::metadata(&folder).and_then(|m| m.modified()).ok();
            // 对话框扫描过且 60 秒内目录未变：直接复用路径/字数/冲突结果，不再整目录重读。
            let scan = if let Some(scan) = manager.take_scan(&scan_key, folder_mtime) {
                scan
            } else {
                let folder_for_scan = folder.clone();
                let target_lang_for_scan = req.target_lang.clone();
                let output_mode_for_scan = req.options.output_mode;
                let output_dir_for_scan = req.options.output_dir.clone();
                let preserve_structure_for_scan = req.options.preserve_structure;
                tauri::async_runtime::spawn_blocking(move || {
                    scan_folder_impl(
                        &folder_for_scan,
                        true,
                        &target_lang_for_scan,
                        &suffix_style_for_scan,
                        output_mode_for_scan,
                        output_dir_for_scan.as_deref().map(Path::new),
                        preserve_structure_for_scan,
                    )
                })
                .await
                .map_err(|e| CommandError::new("internal", e.to_string()))?
                .map_err(command_err)?
            };
            if scan.file_count == 0 {
                return Err(CommandError::new("NO_FILES", "folder contains no Markdown files"));
            }
            (scan.files.iter().map(|f| PathBuf::from(&f.path)).collect(), Some(folder), "folder".to_string())
        }
        _ => {
            let doc = req
                .doc_path
                .as_deref()
                .map(PathBuf::from)
                .ok_or_else(|| CommandError::new("INVALID_CONFIG", "doc path is required"))?;
            if !doc.is_file() {
                return Err(CommandError::new("INVALID_CONFIG", "document does not exist"));
            }
            if std::fs::metadata(&doc).map(|m| m.len()).unwrap_or(0) > MAX_FILE_BYTES {
                return Err(CommandError::new("TOO_LARGE", format!("document exceeds {} bytes", MAX_FILE_BYTES)));
            }
            (vec![doc], None, "doc".to_string())
        }
    };

    let mut options = req.options;
    if options.concurrency == 0 {
        options.concurrency = 1;
    }
    options.concurrency = options.concurrency.min(8);
    if profile.kind == ProviderKind::Ollama || profile.kind == ProviderKind::Engine {
        options.concurrency = 1;
    }
    let job_id = next_job_id();
    let spec = JobSpec {
        job_id: job_id.clone(),
        scope,
        files,
        source_root,
        provider: profile.clone(),
        secret: resolve_secret(&profile, None),
        target_lang: req.target_lang,
        suffix_style: req.suffix_style.unwrap_or(settings.translation.suffix_style),
        options,
        retry_cache: None,
    };
    launch(app, manager, spec.clone(), db.clone());
    Ok(serde_json::json!({ "jobId": job_id }))
}

fn launch(app: AppHandle, manager: Arc<TranslationManager>, spec: JobSpec, db: Arc<Db>) {
    let cancel = Arc::new(AtomicBool::new(false));
    let (cancel_tx, cancel_rx) = tokio::sync::watch::channel(false);
    if !manager.begin(&spec.job_id, cancel.clone(), cancel_tx) {
        return;
    }
    let job_id = spec.job_id.clone();
    tauri::async_runtime::spawn(async move {
        run_job(app, manager.clone(), spec, cancel, cancel_rx, db).await;
        manager.finish(&job_id);
    });
}

#[tauri::command]
pub fn translation_cancel(state: State<'_, AppState>, job_id: String) -> bool {
    state.translation.cancel(&job_id)
}

#[tauri::command]
pub async fn translation_retry_failed(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
) -> std::result::Result<serde_json::Value, CommandError> {
    let manager = state.translation.clone();
    if manager.is_busy() {
        return Err(CommandError::new("JOB_BUSY", "another translation job is running"));
    }
    let Some((mut spec, failed)) = manager.last_failed(&job_id) else {
        return Err(CommandError::new("INVALID_CONFIG", "no failed translation job to retry"));
    };
    if failed.is_empty() {
        return Err(CommandError::new("INVALID_CONFIG", "job has no failed files"));
    }
    spec.files = failed.iter().map(PathBuf::from).collect();
    let new_id = next_job_id();
    spec.job_id = new_id.clone();
    let db = state.db();
    launch(app, manager, spec, db);
    Ok(serde_json::json!({ "jobId": new_id }))
}

static JOB_SEQ: AtomicU64 = AtomicU64::new(1);
fn next_job_id() -> String {
    let seq = JOB_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("tr-{}-{}", tr::now_secs(), seq)
}

/* ── 任务执行 ─────────────────────────────────────────────────────────── */

/// 开跑前算好的单文件输出计划；`error` 表示该文件在规划阶段就失败（如路径过长）。
struct PreparedFile {
    source: PathBuf,
    index: usize,
    target: Option<PathBuf>,
    action: ConflictAction,
    error: Option<TranslationError>,
}

#[derive(Default)]
struct JobProgress {
    active_files: AtomicUsize,
    completed_files: AtomicUsize,
    job_done_chunks: AtomicUsize,
    job_total_chunks: AtomicUsize,
    /// 429 全局冷却：所有 lane 共享同一个暂停截止时间（epoch ms）。
    pause_until_ms: AtomicU64,
}

fn now_millis() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

impl JobProgress {
    fn snapshot(&self) -> (usize, usize, usize) {
        (
            self.active_files.load(Ordering::SeqCst),
            self.job_done_chunks.load(Ordering::SeqCst),
            self.job_total_chunks.load(Ordering::SeqCst),
        )
    }
}

struct ActiveFileGuard(Arc<JobProgress>);

impl Drop for ActiveFileGuard {
    fn drop(&mut self) {
        self.0.active_files.fetch_sub(1, Ordering::SeqCst);
    }
}

fn normalized_output_path(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\").to_lowercase()
}

/// 在 `base` 基础上找第一个“磁盘不存在且未被本任务预留”的编号路径。
fn numbered_path_reserved(base: &Path, reserved: &HashSet<String>) -> PathBuf {
    if !base.exists() && !reserved.contains(&normalized_output_path(base)) {
        return base.to_path_buf();
    }
    let parent = base.parent().unwrap_or_else(|| Path::new(""));
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = base.extension().and_then(|s| s.to_str()).unwrap_or("md");
    for n in 2..10_000u32 {
        let p = parent.join(format!("{stem} ({n}).{ext}"));
        if !p.exists() && !reserved.contains(&normalized_output_path(&p)) {
            return p;
        }
    }
    base.to_path_buf()
}

fn preallocate_files(spec: &JobSpec) -> Vec<PreparedFile> {
    let mut reserved: HashSet<String> = HashSet::new();
    let batch = spec.scope == "folder";
    let decision = spec.options.conflict_decision.as_deref();
    let mut out = Vec::with_capacity(spec.files.len());
    for (index, path) in spec.files.iter().enumerate() {
        let base = match naming::output_path(
            path,
            &spec.target_lang,
            &spec.suffix_style,
            spec.options.output_mode,
            spec.options.output_dir.as_deref().map(Path::new),
            spec.options.preserve_structure,
            spec.source_root.as_deref(),
        ) {
            Ok(base) => base,
            Err(e) => {
                out.push(PreparedFile {
                    source: path.clone(),
                    index,
                    target: None,
                    action: ConflictAction::Skip,
                    error: Some(e),
                });
                continue;
            }
        };
        let (base_target, action) = match naming::resolve_conflict(&base, spec.options.conflict_policy, batch, decision)
        {
            Ok(v) => v,
            Err(e) => {
                out.push(PreparedFile {
                    source: path.clone(),
                    index,
                    target: None,
                    action: ConflictAction::Skip,
                    error: Some(e),
                });
                continue;
            }
        };
        let target = match action {
            ConflictAction::Skip => None,
            ConflictAction::Number => Some(numbered_path_reserved(&base, &reserved)),
            ConflictAction::Overwrite => {
                if reserved.contains(&normalized_output_path(&base_target)) {
                    Some(numbered_path_reserved(&base, &reserved))
                } else {
                    Some(base_target)
                }
            }
            ConflictAction::None => {
                // 磁盘上还不存在，但可能已被本任务中较早的源文件预留。
                if reserved.contains(&normalized_output_path(&base_target)) {
                    Some(numbered_path_reserved(&base, &reserved))
                } else {
                    Some(base_target)
                }
            }
            ConflictAction::Ask => Some(base_target),
        };
        if let Some(target) = &target {
            if !matches!(action, ConflictAction::Ask) {
                reserved.insert(normalized_output_path(target));
            }
        }
        out.push(PreparedFile { source: path.clone(), index, target, action, error: None });
    }
    out
}

async fn run_job(
    app: AppHandle,
    manager: Arc<TranslationManager>,
    spec: JobSpec,
    cancel: Arc<AtomicBool>,
    cancel_rx: tokio::sync::watch::Receiver<bool>,
    db: Arc<Db>,
) {
    let started = Instant::now();
    let job_id = spec.job_id.clone();
    let total_files = spec.files.len();
    let provider: Arc<dyn TranslationProvider> = match providers::make_provider(&spec.provider) {
        Ok(p) => Arc::from(p),
        Err(e) => {
            let _ = app.emit(
                "translation://error",
                ErrorEvent {
                    job_id: job_id.clone(),
                    error: ErrorInfo {
                        code: e.code,
                        detail: tr::providers::http::redact(&e.detail),
                        retryable: e.retryable,
                    },
                    saved: Vec::new(),
                },
            );
            manager.store_last(spec, Vec::new());
            return;
        }
    };
    let ctx = Arc::new(ProviderContext { profile: spec.provider.clone(), secret: spec.secret.clone() });
    let cache = spec.retry_cache.clone().unwrap_or_else(|| Arc::new(Mutex::new(RetryCache::default())));
    let spec = Arc::new(spec);

    let progress = Arc::new(JobProgress::default());
    let permits = Arc::new(tokio::sync::Semaphore::new(spec.options.concurrency.max(1)));
    let fatal: Arc<Mutex<Option<TranslationError>>> = Arc::new(Mutex::new(None));
    let ok_count = Arc::new(AtomicUsize::new(0));

    let _ = app.emit(
        "translation://progress",
        ProgressEvent {
            job_id: job_id.clone(),
            phase: "preparing".into(),
            done: 0,
            total: total_files,
            unit: "file".into(),
            elapsed_ms: 0,
            file_elapsed_ms: 0,
            current_file: None,
            active_files: 0,
            file_index: None,
            job_done: 0,
            job_total: 0,
            file_done: 0,
            file_total: 0,
        },
    );

    // 输出路径必须在任何并发翻译/写盘之前定好；否则两个源文件可能同时看到“目标不存在”。
    let prepared = {
        let spec_for_prepare = spec.clone();
        match tauri::async_runtime::spawn_blocking(move || preallocate_files(&spec_for_prepare)).await {
            Ok(v) => v,
            Err(e) => {
                let err = TranslationError::new("internal", format!("preallocate outputs: {e}"));
                let _ = app.emit(
                    "translation://error",
                    ErrorEvent {
                        job_id: job_id.clone(),
                        error: ErrorInfo {
                            code: err.code,
                            detail: tr::providers::http::redact(&err.detail),
                            retryable: err.retryable,
                        },
                        saved: Vec::new(),
                    },
                );
                manager.store_last((*spec).clone(), Vec::new());
                return;
            }
        }
    };

    let lanes = spec.options.concurrency.max(1);
    let file_lanes = lanes.clamp(1, 4);
    let outcomes: Vec<(usize, Option<FileResult>)> = futures_util::stream::iter(prepared.into_iter().map(|pf| {
        let app = app.clone();
        let db = db.clone();
        let spec = spec.clone();
        let provider = provider.clone();
        let ctx = ctx.clone();
        let cancel = cancel.clone();
        let cancel_rx = cancel_rx.clone();
        let progress = progress.clone();
        let permits = permits.clone();
        let fatal = fatal.clone();
        let ok_count = ok_count.clone();
        let cache = cache.clone();
        let job_id = job_id.clone();
        async move {
            if cancel.load(Ordering::SeqCst) || fatal.lock().map(|g| g.is_some()).unwrap_or(true) {
                return (pf.index, None);
            }
            let file_start = Instant::now();
            let file_name = pf.source.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            progress.active_files.fetch_add(1, Ordering::SeqCst);
            let _active = ActiveFileGuard(progress.clone());
            let (active, job_done, job_total) = progress.snapshot();
            let mut result = FileResult {
                source_path: pf.source.to_string_lossy().to_string(),
                file_name: file_name.clone(),
                output_path: None,
                words: 0,
                elapsed_ms: 0,
                status: "running".into(),
                error_code: None,
                reason: None,
            };
            let _ = app.emit(
                "translation://file",
                FileEvent { job_id: job_id.clone(), index: pf.index, total: total_files, result: result.clone() },
            );
            let _ = app.emit(
                "translation://progress",
                ProgressEvent {
                    job_id: job_id.clone(),
                    phase: "running".into(),
                    done: progress.completed_files.load(Ordering::SeqCst),
                    total: total_files,
                    unit: "file".into(),
                    elapsed_ms: started.elapsed().as_millis() as u64,
                    file_elapsed_ms: 0,
                    current_file: Some(file_name.clone()),
                    active_files: active,
                    file_index: Some(pf.index),
                    job_done,
                    job_total,
                    file_done: 0,
                    file_total: 0,
                },
            );

            let outcome = translate_one(
                &app,
                db,
                spec.as_ref(),
                provider.as_ref(),
                ctx.as_ref(),
                &pf,
                &cancel,
                &cancel_rx,
                started,
                &progress,
                &permits,
                &fatal,
                &cache,
            )
            .await;
            let mut terminal = true;
            match outcome {
                Ok(OneFile::Done { output, words }) => {
                    result.output_path = Some(output.to_string_lossy().to_string());
                    result.words = words;
                    result.status = "done".into();
                    ok_count.fetch_add(1, Ordering::SeqCst);
                }
                Ok(OneFile::Skipped) => {
                    result.status = "skipped".into();
                }
                Err(e) if e.code == "CANCELLED" => {
                    // 用户取消或致命错误：未完成文件不计入结果（与旧串行 break 语义一致）。
                    terminal = false;
                }
                Err(e) => {
                    result.status = "failed".into();
                    result.error_code = Some(e.code.clone());
                    result.reason = Some(tr::providers::http::redact(&e.detail));
                    if is_fatal(&e.code) && ok_count.load(Ordering::SeqCst) == 0 {
                        if let Ok(mut slot) = fatal.lock() {
                            if slot.is_none() {
                                *slot = Some(e);
                            }
                        }
                    }
                }
            }
            if terminal {
                result.elapsed_ms = file_start.elapsed().as_millis() as u64;
                let _ = app.emit(
                    "translation://file",
                    FileEvent { job_id: job_id.clone(), index: pf.index, total: total_files, result: result.clone() },
                );
                progress.completed_files.fetch_add(1, Ordering::SeqCst);
                let (active, job_done, job_total) = progress.snapshot();
                let _ = app.emit(
                    "translation://progress",
                    ProgressEvent {
                        job_id,
                        phase: "running".into(),
                        done: progress.completed_files.load(Ordering::SeqCst),
                        total: total_files,
                        unit: "file".into(),
                        elapsed_ms: started.elapsed().as_millis() as u64,
                        file_elapsed_ms: result.elapsed_ms,
                        current_file: Some(file_name),
                        active_files: active,
                        file_index: Some(pf.index),
                        job_done,
                        job_total,
                        file_done: 0,
                        file_total: 0,
                    },
                );
                (pf.index, Some(result))
            } else {
                (pf.index, None)
            }
        }
    }))
    .buffer_unordered(file_lanes)
    .collect()
    .await;

    let mut outcomes = outcomes;
    outcomes.sort_by_key(|(idx, _)| *idx);
    let results: Vec<FileResult> = outcomes.into_iter().filter_map(|(_, result)| result).collect();
    let ok = results.iter().filter(|r| r.status == "done").count();
    let fail = results.iter().filter(|r| r.status == "failed").count();
    let skip = results.iter().filter(|r| r.status == "skipped").count();
    let summary = TranslationSummary { ok, fail, skip, elapsed_ms: started.elapsed().as_millis() as u64 };
    let cancelled = cancel.load(Ordering::SeqCst);
    let failed_paths: Vec<String> =
        results.iter().filter(|r| r.status == "failed").map(|r| r.source_path.clone()).collect();
    let mut stored_spec = (*spec).clone();
    stored_spec.retry_cache = Some(cache);
    manager.store_last(stored_spec, failed_paths);

    let fatal_error = fatal.lock().ok().and_then(|mut slot| slot.take());
    if let Some(e) = fatal_error {
        let saved: Vec<FileResult> = results.iter().filter(|r| r.status == "done").cloned().collect();
        let _ = app.emit(
            "translation://error",
            ErrorEvent {
                job_id: job_id.clone(),
                error: ErrorInfo {
                    code: e.code,
                    detail: tr::providers::http::redact(&e.detail),
                    retryable: e.retryable,
                },
                saved,
            },
        );
        return;
    }
    if cancelled {
        let kept = results.iter().filter(|r| r.status == "done").count();
        let _ = app.emit(
            "translation://cancelled",
            CancelledEvent { job_id: job_id.clone(), summary, results, kept_files: kept },
        );
        return;
    }

    let opened_doc_path = if spec.scope == "doc" && spec.options.open_after_save {
        results.iter().find(|r| r.status == "done").and_then(|r| r.output_path.clone())
    } else {
        None
    };
    let _ = app.emit("translation://done", DoneEvent { job_id: job_id.clone(), summary, results, opened_doc_path });
}

fn is_fatal(code: &str) -> bool {
    matches!(
        code,
        "AUTH"
            | "NO_SECRET"
            | "MODEL_NOT_FOUND"
            | "LOCAL_SERVICE_DOWN"
            | "LOCAL_OOM"
            | "PRIVACY_NOT_ACKED"
            | "OUTPUT_DIR_UNAVAILABLE"
            | "PARAM_REJECTED"
            | "UNSUPPORTED_LANG"
            | "NETWORK"
            | "TIMEOUT"
            | "QUOTA"
    )
}

enum OneFile {
    Done { output: PathBuf, words: i64 },
    Skipped,
}

/// 折叠空白后取开头 `limit` 个字符；超出时补省略号。CJK 按字符计数。
fn preview_text(text: &str, limit: usize) -> String {
    let compact = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = compact.chars();
    let preview: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        format!("{}…", preview.trim_end())
    } else {
        preview
    }
}

/// 分块首段可翻译文字（占位符、代码、URL 等 Fixed 片段不会进入 text_total）。
fn chunk_preview(chunk: &TranslateChunk, limit: usize) -> String {
    let mut text = String::new();
    for seg in &chunk.segments {
        let part = seg.text_total();
        if part.trim().is_empty() {
            continue;
        }
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&part);
        // 已经够截取就停，避免把整块拼接一遍；块本身最多 chunk_chars 字，成本可控。
        if text.chars().count() >= limit * 2 {
            break;
        }
    }
    preview_text(&text, limit)
}

/// 译文写盘后登记为文档：输出位于已登记库根之下时自动成为库成员，
/// 左栏「打开的文件夹」在完成后的 refreshDocs 中即可看到新译文（不必手动重扫）。
fn register_output_doc(db: &Db, path: &Path, content: &str) {
    if let Ok(in_library) = db.library_membership(path) {
        let _ = db.upsert_document(path, content, in_library);
    }
}

#[allow(clippy::too_many_arguments)]
async fn translate_one(
    app: &AppHandle,
    db: Arc<Db>,
    spec: &JobSpec,
    provider: &dyn TranslationProvider,
    ctx: &ProviderContext,
    prepared: &PreparedFile,
    cancel: &AtomicBool,
    cancel_rx: &tokio::sync::watch::Receiver<bool>,
    job_started: Instant,
    progress: &JobProgress,
    permits: &tokio::sync::Semaphore,
    fatal: &Mutex<Option<TranslationError>>,
    cache: &Mutex<RetryCache>,
) -> std::result::Result<OneFile, TranslationError> {
    let file_started = Instant::now();
    let path = prepared.source.as_path();
    if let Some(e) = &prepared.error {
        return Err(e.clone());
    }
    match prepared.action {
        ConflictAction::Skip => return Ok(OneFile::Skipped),
        ConflictAction::Ask => {
            return Err(TranslationError::new("CONFLICT_DECISION_REQUIRED", "conflict decision is required"))
        }
        ConflictAction::Overwrite if !spec.options.overwrite_confirmed => {
            return Err(TranslationError::new("OVERWRITE_NOT_CONFIRMED", "overwrite requires explicit confirmation"))
        }
        _ => {}
    }
    let Some(target) = prepared.target.clone() else { return Ok(OneFile::Skipped) };
    if naming::same_path(&target, path) {
        return Err(TranslationError::new("OUTPUT_EXISTS", "output path equals source path"));
    }
    // 扫描后文件仍可能变大（外部写入/重试旧任务），处理前再守一次 10 MiB 单文件上限。
    if std::fs::metadata(path).map(|m| m.len()).unwrap_or(0) > MAX_FILE_BYTES {
        return Err(TranslationError::new("TOO_LARGE", "file exceeds the 10 MiB translation limit"));
    }

    let cache_path = path.to_string_lossy().to_string();
    let stamp = (folio_fs::mtime_secs(path), folio_fs::file_size(path));
    if let Ok(mut c) = cache.lock() {
        if c.stamps.get(&cache_path).copied() != Some(stamp) {
            c.chunks.retain(|(p, _), _| p != &cache_path);
            c.assembly_failed.remove(&cache_path);
            c.stamps.insert(cache_path.clone(), stamp);
        } else if c.assembly_failed.contains(&cache_path) {
            // 上次是装配/质量失败：成功分块不能复用，否则会瞬间再次失败。
            c.chunks.retain(|(p, _), _| p != &cache_path);
            c.assembly_failed.remove(&cache_path);
        }
    }

    // 读盘、分段、分块与术语表解析都是同步 I/O/CPU，放到阻塞线程，避免占用 async worker。
    let path_for_read = path.to_path_buf();
    let options_for_plan = spec.options.clone();
    let provider_for_plan = spec.provider.clone();
    let job_id_for_plan = spec.job_id.clone();
    let target_lang_for_plan = spec.target_lang.clone();
    let (src, words, segmented, chunks) = tauri::async_runtime::spawn_blocking(move || {
        let (src, _encoding) = folio_fs::read_md_dec(&path_for_read)
            .map_err(|e| TranslationError::new("INVALID_RESPONSE", e.to_string()))?;
        let words = markdown::stats(&src).0;
        let seg_opts = tr::segment::SegmentOptions { translate_frontmatter: options_for_plan.translate_frontmatter };
        let segmented = tr::segment::segment_markdown(&src, &seg_opts);
        let glossary = prompt::glossary_for_prompt(&options_for_plan.glossary_text);
        let system_tokens =
            tr::estimate_tokens(&prompt::system_prompt(&target_lang_for_plan, None, &options_for_plan.custom_prompt));
        let glossary_tokens: usize =
            glossary.iter().map(|g| tr::estimate_tokens(&g.source) + tr::estimate_tokens(&g.target) + 4).sum();
        let static_prompt_tokens = system_tokens + glossary_tokens;
        let (token_budget, output_token_limit, context_tokens) = match provider_for_plan.kind {
            ProviderKind::Ollama => {
                let cfg = provider_for_plan.ollama().ok();
                let num_ctx = cfg.as_ref().map(|c| c.num_ctx as usize).unwrap_or(8192);
                let num_predict = cfg.as_ref().map(|c| c.num_predict as usize).unwrap_or(4096);
                (Some(num_ctx.saturating_sub(num_predict + 512 + static_prompt_tokens).max(256)), num_predict, num_ctx)
            }
            ProviderKind::Llm => {
                let cfg = provider_for_plan.llm().ok();
                (
                    None,
                    cfg.as_ref().map(|c| c.max_tokens as usize).unwrap_or(0),
                    cfg.as_ref().map(|c| c.context_tokens).unwrap_or(0),
                )
            }
            ProviderKind::Engine => (None, 0, 0),
        };
        let plan = tr::chunk::PlanInput {
            job_id: job_id_for_plan,
            source_lang: None,
            target_lang: target_lang_for_plan,
            document_title: path_for_read.file_stem().map(|s| s.to_string_lossy().to_string()),
            options: options_for_plan,
            glossary,
            token_budget,
            static_prompt_tokens,
            output_token_limit,
            context_tokens,
        };
        let chunks = tr::chunk::plan_chunks(&segmented.segments, &plan);
        Ok::<_, TranslationError>((src, words, segmented, chunks))
    })
    .await
    .map_err(|e| TranslationError::new("internal", format!("prepare file: {e}")))??;

    let total_chunks = chunks.len();
    progress.job_total_chunks.fetch_add(total_chunks, Ordering::SeqCst);
    let done_chunks = Arc::new(AtomicUsize::new(0));
    let concurrency = spec.options.concurrency.max(1).min(total_chunks.max(1));

    let app_for_progress = app.clone();
    let job_id = spec.job_id.clone();
    let file_name = path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let file_index = prepared.index;
    // 单文档：计划完成、开跑之前先把每块开头文字发给前端，运行列表不必等第一块完成才有内容。
    // 文件夹模式的运行列表展示文件而非分块，不产生这份事件，避免大批量时无谓的 IPC 开销。
    if spec.scope == "doc" {
        let chunk_previews: Vec<ChunkPreviewInfo> = chunks
            .iter()
            .map(|chunk| ChunkPreviewInfo { index: chunk.index, preview: chunk_preview(chunk, CHUNK_PREVIEW_CHARS) })
            .collect();
        let _ = app.emit(
            "translation://chunks",
            ChunkPlanEvent { job_id: job_id.clone(), file_index, file_name: file_name.clone(), chunks: chunk_previews },
        );
    }
    let results: Vec<(usize, std::result::Result<TranslatedChunk, TranslationError>)> =
        futures_util::stream::iter(chunks.into_iter().map(|chunk| {
            let chunk_index = chunk.index;
            let app = app_for_progress.clone();
            let job_id = job_id.clone();
            let file_name = file_name.clone();
            let done_chunks = done_chunks.clone();
            let cancel_rx = cancel_rx.clone();
            let cache_path = cache_path.clone();
            async move {
                if cancel.load(Ordering::SeqCst) {
                    return (chunk_index, Err(TranslationError::new("CANCELLED", "cancelled")));
                }
                // 上次失败任务留下的成功分块：命中即跳过 HTTP，只补失败分块。
                let cached = cache.lock().ok().and_then(|c| c.chunks.get(&(cache_path, chunk_index)).cloned());
                let mut cancel_rx = cancel_rx;
                let r = if let Some(cached) = cached {
                    Ok(cached)
                } else {
                    // cancel 是可由 await 唤醒的 watch 状态；select 会在用户取消时立即 drop 在途请求，
                    // 不再等 600s 超时或一整轮重试。
                    tokio::select! {
                        r = translate_resilient(provider, ctx, chunk, cancel, permits, fatal, progress) => r,
                        _ = cancel_rx.wait_for(|v| *v) => {
                            Err(TranslationError::new("CANCELLED", "cancelled"))
                        }
                    }
                };
                if r.is_ok() {
                    let n = done_chunks.fetch_add(1, Ordering::SeqCst) + 1;
                    progress.job_done_chunks.fetch_add(1, Ordering::SeqCst);
                    let (active_files, job_done, job_total) = progress.snapshot();
                    let _ = app.emit(
                        "translation://progress",
                        ProgressEvent {
                            job_id,
                            phase: "running".into(),
                            done: n,
                            total: total_chunks,
                            unit: "chunk".into(),
                            elapsed_ms: job_started.elapsed().as_millis() as u64,
                            file_elapsed_ms: file_started.elapsed().as_millis() as u64,
                            current_file: Some(file_name),
                            active_files,
                            file_index: Some(file_index),
                            job_done,
                            job_total,
                            file_done: n,
                            file_total: total_chunks,
                        },
                    );
                }
                (chunk_index, r)
            }
        }))
        .buffer_unordered(concurrency)
        .collect()
        .await;

    let mut translated: Vec<(usize, TranslatedChunk)> = Vec::new();
    let mut first_error: Option<TranslationError> = None;
    for (index, r) in results {
        match r {
            Ok(chunk) => translated.push((index, chunk)),
            Err(e) => {
                if first_error.is_none() {
                    first_error = Some(e);
                }
            }
        }
    }
    if let Some(e) = first_error {
        if e.code != "CANCELLED" {
            cache_successes(cache, &cache_path, &translated);
        }
        return Err(e);
    }
    if cancel.load(Ordering::SeqCst) || *cancel_rx.borrow() {
        return Err(TranslationError::new("CANCELLED", "cancelled"));
    }

    let mut flat = Vec::new();
    for (_, chunk) in &translated {
        flat.extend(chunk.segments.iter().cloned());
    }
    let mut output = if segmented.segments.iter().any(|s| s.has_text()) {
        match tr::quality::apply_translations(&src, segmented.bom_len, &segmented.segments, &flat) {
            Ok(output) => output,
            Err(e) => {
                mark_assembly_failure(cache, &cache_path);
                return Err(e);
            }
        }
    } else {
        src.trim_start_matches('\u{FEFF}').to_string()
    };

    if let Err(e) = tr::quality::validate_structure(&src, &output) {
        mark_assembly_failure(cache, &cache_path);
        return Err(e);
    }

    if spec.options.add_translated_metadata {
        output = add_metadata(&output, &file_name, &spec.target_lang);
    }

    let db_for_write = db.clone();
    let target_for_write = target.clone();
    let output_for_write = output.clone();
    let write_result = tauri::async_runtime::spawn_blocking(move || -> folio_core::Result<()> {
        folio_fs::write_text(&target_for_write, &output_for_write)?;
        // 写盘成功即登记：库内译文刷新左栏即可见，不依赖用户手动重扫
        register_output_doc(&db_for_write, &target_for_write, &output_for_write);
        Ok(())
    })
    .await
    .map_err(|e| TranslationError::retryable("WRITE_FAILED", format!("write join: {e}")))
    .and_then(|r| r.map_err(|e| TranslationError::retryable("WRITE_FAILED", e.to_string())));
    if let Err(e) = write_result {
        cache_successes(cache, &cache_path, &translated);
        return Err(e);
    }
    // 成功写盘后不再需要该文件的失败缓存。
    clear_cached_file(cache, &cache_path);
    Ok(OneFile::Done { output: target, words })
}

fn chunk_retryable(code: &str) -> bool {
    // 配置/鉴权类错误重试没有意义；只重试可能由网络抖动、限流或模型随机输出导致的分片错误。
    matches!(
        code,
        "RATE_LIMIT"
            | "NETWORK"
            | "TIMEOUT"
            | "INVALID_RESPONSE"
            | "PLACEHOLDER_LOST"
            | "OUTPUT_TRUNCATED"
            | "PAYLOAD_TOO_LARGE"
    )
}

fn retry_note(e: TranslationError, retries: usize) -> TranslationError {
    if retries == 0 {
        return e;
    }
    let mut e = e;
    e.detail = format!("{} (retried {} times)", e.detail, retries);
    e
}

async fn translate_resilient(
    provider: &dyn TranslationProvider,
    ctx: &ProviderContext,
    chunk: TranslateChunk,
    cancel: &AtomicBool,
    permits: &tokio::sync::Semaphore,
    fatal: &Mutex<Option<TranslationError>>,
    progress: &JobProgress,
) -> std::result::Result<TranslatedChunk, TranslationError> {
    let mut queue: std::collections::VecDeque<TranslateChunk> = std::collections::VecDeque::new();
    queue.push_back(chunk);
    let mut out: Vec<TranslatedChunk> = Vec::new();
    while let Some(mut c) = queue.pop_front() {
        if cancel.load(Ordering::SeqCst) || fatal.lock().map(|g| g.is_some()).unwrap_or(true) {
            return Err(TranslationError::new("CANCELLED", "cancelled"));
        }
        let mut retries = 0usize;
        loop {
            // 全局许可只包住单次 provider 调用；退避 sleep 时不占 lane。
            let result = {
                if cancel.load(Ordering::SeqCst) || fatal.lock().map(|g| g.is_some()).unwrap_or(true) {
                    return Err(TranslationError::new("CANCELLED", "cancelled"));
                }
                // 429 全局冷却：同作业的 lane 共享暂停截止时间，避免各自撞限流窗口。
                let until = progress.pause_until_ms.load(Ordering::SeqCst);
                let now = now_millis();
                if until > now {
                    tokio::time::sleep(Duration::from_millis((until - now).min(15_000))).await;
                    if cancel.load(Ordering::SeqCst) || fatal.lock().map(|g| g.is_some()).unwrap_or(true) {
                        return Err(TranslationError::new("CANCELLED", "cancelled"));
                    }
                }
                let _permit = match permits.acquire().await {
                    Ok(p) => p,
                    Err(_) => return Err(TranslationError::new("CANCELLED", "cancelled")),
                };
                provider.translate_chunk(ctx, c.clone()).await
            };
            match result {
                Ok(r) => {
                    out.push(r);
                    break;
                }
                Err(e) if (e.code == "OUTPUT_TRUNCATED" || e.code == "PAYLOAD_TOO_LARGE") && c.segments.len() > 1 => {
                    let mid = c.segments.len() / 2;
                    let right = c.segments.split_off(mid);
                    let mut left_chunk = c;
                    left_chunk.total = 2;
                    let mut right_chunk = left_chunk.clone();
                    right_chunk.segments = right;
                    left_chunk.index = 0;
                    right_chunk.index = 1;
                    // 深度优先，保持原文顺序
                    queue.push_front(right_chunk);
                    queue.push_front(left_chunk);
                    break;
                }
                Err(e) if retries < MAX_CHUNK_RETRIES && chunk_retryable(&e.code) => {
                    retries += 1;
                    if cancel.load(Ordering::SeqCst) {
                        return Err(TranslationError::new("CANCELLED", "cancelled"));
                    }
                    // 优先遵守上游 Retry-After；普通错误按 800ms、1.6s、3.2s 退避，并加少量抖动。
                    let base = e.retry_after_ms.unwrap_or(800 * (1u64 << (retries.saturating_sub(1))));
                    let jitter = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.subsec_nanos() as u64 % 250)
                        .unwrap_or(0);
                    let wait_ms = base.saturating_add(jitter).min(15_000);
                    if e.code == "RATE_LIMIT" {
                        progress.pause_until_ms.fetch_max(now_millis() + wait_ms, Ordering::SeqCst);
                    }
                    tokio::time::sleep(Duration::from_millis(wait_ms)).await;
                }
                Err(e) => return Err(retry_note(e, retries)),
            }
        }
    }
    let mut usage = tr::Usage::default();
    let mut has_usage = false;
    let mut warnings = Vec::new();
    let mut segments = Vec::new();
    for c in out {
        if let Some(u) = c.usage {
            has_usage = true;
            usage.prompt_tokens += u.prompt_tokens;
            usage.completion_tokens += u.completion_tokens;
            usage.total_tokens += u.total_tokens;
        }
        warnings.extend(c.warnings);
        segments.extend(c.segments);
    }
    Ok(TranslatedChunk { segments, usage: has_usage.then_some(usage), warnings })
}

fn add_metadata(output: &str, source_name: &str, target_lang: &str) -> String {
    let lines: Vec<&str> = output.split_inclusive('\n').collect();
    let has_front = lines.first().map(|l| l.trim_end_matches(['\r', '\n']) == "---").unwrap_or(false);
    let entries = [
        ("lang", target_lang.to_string()),
        ("translatedFrom", source_name.to_string()),
        ("translatedAt", tr::today_iso()),
    ];
    if !has_front {
        let mut block = String::from("---\n");
        for (k, v) in &entries {
            block.push_str(&format!("{k}: {v}\n"));
        }
        block.push_str("---\n\n");
        block.push_str(output);
        return block;
    }
    let mut out = String::with_capacity(output.len() + 120);
    let mut closed = false;
    for (i, line) in lines.iter().enumerate() {
        if i > 0 && !closed && line.trim_end_matches(['\r', '\n']) == "---" {
            for (k, v) in &entries {
                if !output.lines().any(|l| l.split(':').next().map(|x| x.trim()) == Some(*k)) {
                    out.push_str(&format!("{k}: {v}\n"));
                }
            }
            closed = true;
        }
        out.push_str(line);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_is_added_without_overwriting() {
        let out = add_metadata("# 标题\n", "guide.md", "en");
        assert!(out.starts_with("---\nlang: en\n"));
        let out2 = add_metadata("---\ntitle: x\n---\n\n正文\n", "guide.md", "en");
        assert!(out2.contains("lang: en"));
        assert_eq!(out2.matches("lang: en").count(), 1);
    }

    #[test]
    fn translated_output_registers_in_library() {
        let unique =
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("folio-tr-register-{}-{unique}", std::process::id()));
        let lib = dir.join("lib");
        std::fs::create_dir_all(&lib).unwrap();
        let inside = lib.join("guide.en.md");
        let outside = dir.join("loose.en.md");
        std::fs::write(&inside, "# Guide\n\nHello\n").unwrap();
        std::fs::write(&outside, "# Loose\n\nBody\n").unwrap();
        let db = Db::open(&dir.join("probe.db")).unwrap();
        db.add_root(&lib.to_string_lossy()).unwrap();

        register_output_doc(&db, &inside, "# Guide\n\nHello\n");
        register_output_doc(&db, &outside, "# Loose\n\nBody\n");

        let docs = db.list_docs().unwrap();
        let in_lib = docs.iter().find(|d| d.file_name == "guide.en.md").expect("库内译文应登记");
        assert!(in_lib.in_library, "库根内的译文应自动成为库成员");
        let loose = docs.iter().find(|d| d.file_name == "loose.en.md").expect("库外译文也应登记");
        assert!(!loose.in_library, "库根外的译文只登记、不进库");
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn short_profile_secret_refs() {
        assert_eq!(secret_ref("llm:openai"), "provider/llm:openai");
    }

    #[test]
    fn secret_mask_keeps_edges_only() {
        assert_eq!(mask_secret("1234567890abcdef"), "1234••••••••cdef");
        assert_eq!(mask_secret("short"), "••••••••");
    }

    #[test]
    fn chunk_preview_takes_head_text_without_placeholders() {
        assert_eq!(preview_text("  你好   世界\n\n下一段", 6), "你好 世界…");
        assert_eq!(preview_text("短文本", 12), "短文本");
        assert_eq!(preview_text("", 12), "");

        let chunk = TranslateChunk {
            job_id: "j".into(),
            index: 0,
            total: 1,
            source_lang: None,
            target_lang: "en".into(),
            segments: vec![tr::Segment {
                id: "s1".into(),
                kind: tr::SegmentKind::Paragraph,
                range: 0..0,
                pieces: vec![
                    tr::Piece::Fixed { text: "https://example.com".into(), range: 0..0 },
                    tr::Piece::Text { text: "你好世界".into(), range: 0..0 },
                ],
                text_len: 4,
            }],
            context_before: None,
            glossary: vec![],
            options: TranslateOptions::default(),
            document_title: None,
            section: None,
        };
        assert_eq!(chunk_preview(&chunk, 6), "你好世界");
    }

    #[test]
    fn scan_skips_symlinks_and_temp() {
        // 纯逻辑名字判定
        assert!(is_temp_name("~$a.md"));
        assert!(is_temp_name("a.tmp"));
        assert!(is_temp_name("a.bak"));
        assert!(!is_temp_name("a.md"));
    }

    #[test]
    fn folder_scan_includes_nested_markdown() {
        let unique =
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let root = std::env::temp_dir().join(format!("folio-scan-{}-{unique}", std::process::id()));
        std::fs::create_dir_all(root.join("nested").join("deeper")).unwrap();
        std::fs::write(root.join("top.md"), "# Top\n\nHello\n").unwrap();
        std::fs::write(root.join("nested").join("child.md"), "# Child\n\nHello\n").unwrap();
        std::fs::write(root.join("nested").join("deeper").join("leaf.md"), "# Leaf\n\nHello\n").unwrap();
        let scan = scan_folder_impl(&root, true, "en", "tag", OutputMode::SameDir, None, true).unwrap();
        assert_eq!(scan.file_count, 3);
        assert!(scan.files.iter().any(|f| f.file_name == "leaf.md"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn folder_scan_explains_target_language_exclusion() {
        let unique =
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let root = std::env::temp_dir().join(format!("folio-scan-target-{}-{unique}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("install.zh-CN.md"), "# 中文\n\n正文\n").unwrap();
        std::fs::write(root.join("install.zh-CN.en.md"), "# English\n\nBody\n").unwrap();

        let scan = scan_folder_impl(&root, true, "zh-CN", "tag", OutputMode::SameDir, None, true).unwrap();
        assert_eq!(scan.file_count, 1, "英文文件应保留为可翻译候选");
        assert_eq!(scan.excluded_count, 1);
        assert_eq!(scan.excluded_files.len(), 1);
        let ex = &scan.excluded_files[0];
        assert_eq!(ex.relative_path, "install.zh-CN.md");
        assert_eq!(ex.kind, "file");
        assert_eq!(ex.reason, "target_lang");
        assert_eq!(scan.files[0].file_name, "install.zh-CN.en.md");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn folder_scan_lists_hidden_temp_and_output_dir_entries() {
        let unique =
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let root = std::env::temp_dir().join(format!("folio-scan-details-{}-{unique}", std::process::id()));
        std::fs::create_dir_all(root.join(".private")).unwrap();
        std::fs::create_dir_all(root.join("out")).unwrap();
        std::fs::write(root.join("ok.md"), "# OK\n").unwrap();
        std::fs::write(root.join(".hidden.md"), "# Hidden\n").unwrap();
        std::fs::write(root.join("~$draft.md"), "# Temp\n").unwrap();
        std::fs::write(root.join(".private").join("inside.md"), "# Inside\n").unwrap();
        std::fs::write(root.join("out").join("old.md"), "# Old\n").unwrap();

        let out_dir = root.join("out");
        let scan = scan_folder_impl(&root, true, "en", "tag", OutputMode::OtherDir, Some(&out_dir), true).unwrap();
        assert_eq!(scan.file_count, 1);
        assert_eq!(scan.excluded_count, 4);
        let got: Vec<(&str, &str, &str)> = scan
            .excluded_files
            .iter()
            .map(|e| (e.relative_path.as_str(), e.reason.as_str(), e.kind.as_str()))
            .collect();
        assert!(got.contains(&(".hidden.md", "hidden", "file")), "隐藏文件要显示原因: {got:?}");
        assert!(got.contains(&("~$draft.md", "temp", "file")), "临时文件要显示原因: {got:?}");
        assert!(got.contains(&(".private", "hidden", "dir")), "隐藏目录要显示原因: {got:?}");
        assert!(got.contains(&("out/old.md", "output_dir", "file")), "输出目录内文件要显示原因: {got:?}");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn preallocate_reserves_duplicate_output_names() {
        let unique =
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let root = std::env::temp_dir().join(format!("folio-prealloc-{}-{unique}", std::process::id()));
        std::fs::create_dir_all(root.join("a")).unwrap();
        std::fs::create_dir_all(root.join("b")).unwrap();
        let files = vec![root.join("a").join("guide.md"), root.join("b").join("guide.md")];
        let spec = JobSpec {
            job_id: "test-job".into(),
            scope: "folder".into(),
            files,
            source_root: Some(root.clone()),
            provider: ProviderProfile {
                id: "test".into(),
                profile_key: "llm:test".into(),
                kind: ProviderKind::Llm,
                name: "test".into(),
                enabled: true,
                has_secret: false,
                secret_mask: None,
                config: serde_json::json!({}),
            },
            secret: None,
            target_lang: "en".into(),
            suffix_style: "tag".into(),
            options: TranslateOptions {
                output_mode: OutputMode::OtherDir,
                output_dir: Some(root.join("out").to_string_lossy().to_string()),
                preserve_structure: false,
                conflict_policy: ConflictPolicy::Number,
                conflict_decision: Some("number".into()),
                ..Default::default()
            },
            retry_cache: None,
        };
        let prepared = preallocate_files(&spec);
        assert_eq!(prepared.len(), 2);
        let first = prepared[0].target.as_ref().unwrap();
        let second = prepared[1].target.as_ref().unwrap();
        assert_ne!(normalized_output_path(first), normalized_output_path(second));
        assert!(first.to_string_lossy().ends_with("guide.en.md"));
        assert!(second.to_string_lossy().contains("(2)"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn preallocate_folder_uses_policy_without_batch_decision() {
        let unique =
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let root = std::env::temp_dir().join(format!("folio-prealloc-policy-{}-{unique}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("guide.md"), "# Guide\n\nHello\n").unwrap();
        std::fs::write(root.join("guide.en.md"), "existing\n").unwrap();
        let mut spec = JobSpec {
            job_id: "test-job".into(),
            scope: "folder".into(),
            files: vec![root.join("guide.md")],
            source_root: Some(root.clone()),
            provider: ProviderProfile {
                id: "test".into(),
                profile_key: "llm:test".into(),
                kind: ProviderKind::Llm,
                name: "test".into(),
                enabled: true,
                has_secret: false,
                secret_mask: None,
                config: serde_json::json!({}),
            },
            secret: None,
            target_lang: "en".into(),
            suffix_style: "tag".into(),
            options: TranslateOptions {
                conflict_policy: ConflictPolicy::Overwrite,
                overwrite_confirmed: true,
                ..Default::default()
            },
            retry_cache: None,
        };

        // 没有批量预检决定时，按设置里的「覆盖」执行，而不是默认跳过。
        let prepared = preallocate_files(&spec);
        assert_eq!(prepared[0].action, ConflictAction::Overwrite);
        assert_eq!(prepared[0].target.as_ref().unwrap(), &root.join("guide.en.md"));

        spec.options.conflict_policy = ConflictPolicy::Number;
        let prepared = preallocate_files(&spec);
        assert_eq!(prepared[0].action, ConflictAction::Number);
        assert!(prepared[0].target.as_ref().unwrap().to_string_lossy().contains("(2)"));

        let _ = std::fs::remove_dir_all(&root);
    }
}
