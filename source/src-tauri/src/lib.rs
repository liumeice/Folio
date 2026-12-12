//! folio-app — Tauri 2 壳：状态、插件（单实例 / 深度链接 / dialog）、命令编排。
//! 约定：所有阻塞 IO 进 spawn_blocking；错误统一压成 String 交给前端 toast。

pub mod commands;
pub mod obsidian;
pub mod translation;
pub mod watcher;

use folio_core::{DocFull, DocMeta, Position, RecentDoc, RecentReport, ScanReport, SearchHit, SearchQuery, Settings};
use folio_db::Db;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(desktop)]
use tauri::{PhysicalPosition, PhysicalSize};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
use tauri_plugin_opener::OpenerExt;

pub struct AppState {
    db: Arc<Db>,
    /// 冷启动命令行里的 folio:// 与文件路径（前端挂载后经 drain_pending 领取）
    pending: Mutex<Vec<String>>,
    /// FR-13.2：导出 PDF 互斥（CDP printToPDF 无取消接口，同一时刻只允许一趟打印）
    exporting: std::sync::atomic::AtomicBool,
    /// 外部修改监听：同一时刻只盯当前活动文档，切页签/关文档时替换或清空
    watcher: Mutex<Option<watcher::DocWatcher>>,
    /// true = 已有 scan_folder 在跑；并发调用立即返回 scan_busy
    scanning: AtomicBool,
    /// 前端已注册 folio-open 监听；此前的外部唤起先入 pending
    frontend_ready: AtomicBool,
    /// Obsidian 唯一名索引缓存（N-OBS-01）：库根 → 索引；扫描/删根/改名时失效
    vault_index: Mutex<Option<(String, Arc<obsidian::VaultIndex>)>>,
    /// 翻译任务：全局同一时间只允许一个活动 job。
    pub translation: Arc<translation::TranslationManager>,
}

impl AppState {
    pub(crate) fn db(&self) -> Arc<Db> {
        self.db.clone()
    }
}

/// 崩溃日志目录（setup 里由 app_log_dir 初始化；panic hook 可能早于 setup 触发，
/// 此时只写 log，不落 crash 文件）。
static CRASH_DIR: OnceLock<std::path::PathBuf> = OnceLock::new();
const VERSION: &str = env!("CARGO_PKG_VERSION");
const COMMIT: &str = match option_env!("FOLIO_COMMIT") {
    Some(c) => c,
    None => "unknown",
};

/// 安装 panic hook：日志与 crash 文件只记消息/位置/线程/版本，不记文档正文或完整目录。
/// MSVC 的符号在 .pdb；用户机没有 pdb 时 backtrace 只有地址/`<unknown>`，
/// 发布侧把 .pdb 作为 release 附件供离线符号化（方案 D8/C9）。
fn install_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".into());
        let msg = info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| info.payload().downcast_ref::<String>().map(|s| s.as_str()))
            .unwrap_or("<non-string panic>");
        let thread = std::thread::current();
        let name = thread.name().unwrap_or("<unnamed>");
        let bt = std::backtrace::Backtrace::force_capture();
        log::error!("panic at {loc} thread={name}: {msg}\n{bt}");
        if let Some(dir) = CRASH_DIR.get() {
            let ts =
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let _ = std::fs::create_dir_all(dir);
            let _ = std::fs::write(
                dir.join(format!("crash-{ts}.log")),
                format!(
                    "version={VERSION} commit={COMMIT}\nos={}\nlocation={loc}\nthread={name}\n{msg}\n\n{bt}",
                    std::env::consts::OS
                ),
            );
        }
    }));
}

fn errstr<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// P4a 结构化命令错误（设计 §4.7.2 / 附录 B）：`code` 是稳定错误码，前端用它判断与查文案；
/// `reason` 承载子类型码（EMPTY / EXISTS / CONFLICT …）；`detail` 只进日志/开发模式（英文，
/// 供排查，UI 不展示）；`path` 可选，前端只取 basename。UI 文案一律在 TS 目录呈现，Rust 不再产出中文串。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    pub code: &'static str,
    pub reason: Option<String>,
    pub detail: String,
    pub path: Option<String>,
}

impl CommandError {
    pub fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self { code, reason: None, detail: detail.into(), path: None }
    }
    /// CoreError → CommandError：code/reason 走 `error.rs` 的映射表；not_found 附带路径供前端取 basename
    pub fn from_core(e: folio_core::CoreError) -> Self {
        let path = match &e {
            folio_core::CoreError::NotFound(p) => Some(p.clone()),
            _ => None,
        };
        Self { code: e.code(), reason: e.reason().map(str::to_string), detail: e.to_string(), path }
    }
}

impl From<folio_core::CoreError> for CommandError {
    fn from(e: folio_core::CoreError) -> Self {
        CommandError::from_core(e)
    }
}

/// spawn_blocking 的 JoinError / 其它未知内部故障 → code "internal"
fn join_err<E: std::fmt::Display>(e: E) -> CommandError {
    CommandError::new("internal", e.to_string())
}

/// 裸 IO 故障（未过 CoreError 的 std::io::Error）→ code "io"
fn io_err(e: std::io::Error) -> CommandError {
    CommandError::new("io", e.to_string())
}

/// 启动几何钳制（2026-11-19 需求：窗口下沿不得撑到任务栏以下）。
/// conf 的 1280×820 在高缩放下可能高于「监视器工作区」（监视器去掉任务栏），
/// 且 config 的 center 是按整屏居中而不是按工作区，底边会被任务栏盖住。
/// 这里把工作区当硬上界（留 12px 边距）收缩窗口尺寸，并按工作区重新居中。
/// 最小尺寸 1000×620 由 tao 约束兜底：极小屏幕上宁可触底也不破 minWidth/minHeight。
#[cfg(desktop)]
fn clamp_window_to_work_area(app: &tauri::App) {
    let Some(win) = app.get_webview_window("main") else { return };
    let Ok(Some(monitor)) = win.current_monitor() else { return };
    let wa = monitor.work_area();
    let Ok(size) = win.outer_size() else { return };
    let margin = 12u32;
    let max_w = wa.size.width.saturating_sub(margin * 2);
    let max_h = wa.size.height.saturating_sub(margin * 2);
    let (w, h) = (size.width.min(max_w), size.height.min(max_h));
    if w != size.width || h != size.height {
        let _ = win.set_size(PhysicalSize::new(w, h));
    }
    let x = wa.position.x + ((wa.size.width.saturating_sub(w)) as i32) / 2;
    let y = wa.position.y + ((wa.size.height.saturating_sub(h)) as i32) / 2;
    let _ = win.set_position(PhysicalPosition::new(x, y));
}

/// 外部打开类型（2026-12-04，v2.1）：前端不再靠二次 pathKind 猜来源。
#[derive(Clone, Copy, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OpenKind {
    Slug,
    File,
    Folder,
    Missing,
}

#[derive(Clone, Copy, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum OpenSource {
    DeepLink,
    Argv,
}

/// deep link / 文件关联的统一载荷。协议契约（评审 v1·#9 定稿）：
/// folio://open?doc=<slug>&sec=<标题文本>（sec 可选；doc 也可传绝对路径）
#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    pub slug: Option<String>,
    pub path: Option<String>,
    pub sec: Option<String>,
    pub kind: OpenKind,
    pub source: OpenSource,
}

fn urldecode(s: &str) -> String {
    urlencoding::decode(s).map(|c| c.into_owned()).unwrap_or_else(|_| s.to_string())
}

fn classify_path(raw: &str) -> OpenKind {
    let p = std::path::Path::new(raw);
    if p.is_dir() {
        OpenKind::Folder
    } else if p.is_file() && folio_fs::is_supported(p) {
        OpenKind::File
    } else {
        OpenKind::Missing
    }
}

fn looks_like_path(raw: &str) -> bool {
    raw.contains('\\') || raw.contains('/') || raw.as_bytes().get(1) == Some(&b':')
}

fn parse_folio(url: &str) -> Option<OpenRequest> {
    let tail = url.strip_prefix("folio://")?;
    let (head, qs) = tail.split_once('?').unwrap_or((tail, ""));
    let mut req = OpenRequest { slug: None, path: None, sec: None, kind: OpenKind::Slug, source: OpenSource::DeepLink };
    // 形态 A：folio://open?doc=slug&sec=…
    // 形态 B（容错旧文案）：folio://doc/<slug>
    if head.eq_ignore_ascii_case("open") {
        for kv in qs.split('&').filter(|s| !s.is_empty()) {
            if let Some((k, v)) = kv.split_once('=') {
                match k {
                    "doc" => {
                        let v = urldecode(v);
                        if v.contains('\\') || v.contains('/') || v.ends_with(".md") {
                            req.kind = classify_path(&v);
                            req.path = Some(v);
                        } else {
                            req.kind = OpenKind::Slug;
                            req.slug = Some(v);
                        }
                    }
                    "sec" => req.sec = Some(urldecode(v)),
                    _ => {}
                }
            }
        }
    } else {
        let slug = head.strip_prefix("doc/")?;
        req.kind = OpenKind::Slug;
        req.slug = Some(urldecode(slug));
    }
    (req.slug.is_some() || req.path.is_some()).then_some(req)
}

fn emit_open_request(app: &AppHandle, raw: &str) {
    // P2：前端监听器注册前的第二实例事件先入 pending，frontend_ready 后统一 flush。
    // ready 检查与入队必须在同一把 pending 锁内，否则 frontend_ready 取走队列后
    // 一个已判定“未 ready”的事件会push进无人再取的队列（P2 竞态）。
    let Some(state) = app.try_state::<AppState>() else { return };
    {
        let Ok(mut pending) = state.pending.lock() else { return };
        if !state.frontend_ready.load(Ordering::SeqCst) {
            pending.push(raw.to_string());
            return;
        }
    }
    if let Some(req) = parse_folio(raw) {
        log::info!("open request: deep-link {:?}", req.kind);
        let _ = app.emit("folio-open", req);
        return;
    }
    let kind = classify_path(raw);
    if kind == OpenKind::Missing && !looks_like_path(raw) && !folio_fs::is_supported(std::path::Path::new(raw)) {
        return; // 忽略 --flag 等非路径参数
    }
    log::info!("open request: argv {kind:?}");
    let _ = app.emit(
        "folio-open",
        OpenRequest { slug: None, path: Some(raw.to_string()), sec: None, kind, source: OpenSource::Argv },
    );
}

// ── commands ────────────────────────────────────────────────

/// 所有重活的统一入口：clone Arc、进阻塞线程池、双层错误折叠成 String。
/// （比 macro_rules 好在：闭包参数类型由签名确定，且无宏卫生问题）
/// 最近一次交互式 DB 命令的时刻（unix 毫秒）。后台维护线程据此「安静才干活」，
/// 避免 VACUUM/FTS optimize 长事务占写锁期间把用户操作憋死（2026-11-19 垃圾桶假死回归）。
static LAST_DB_USE_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

async fn spawn_db<T: Send + 'static>(
    state: &State<'_, AppState>,
    f: impl FnOnce(&Arc<Db>) -> folio_core::Result<T> + Send + 'static,
) -> Result<T, CommandError> {
    LAST_DB_USE_MS.store(now_ms(), std::sync::atomic::Ordering::Relaxed);
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || f(&db)).await.map_err(join_err)?.map_err(CommandError::from_core)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ObsidianTarget {
    target: String,
    /// "link" | "embed"（单文件模式边界不同）
    mode: Option<String>,
    /// 解析相对路径的基准文档
    base_path: Option<String>,
    /// 标准 Markdown 链接：文档目录优先、vault 回退
    prefer_base: Option<bool>,
}

fn missing_link() -> obsidian::ResolvedLink {
    obsidian::ResolvedLink {
        status: "missing".into(),
        kind: obsidian::LinkKind::Unsupported,
        path: None,
        ambiguous: false,
    }
}

/// 批量解析 Wiki/嵌入目标。返回数组与入参同序；命中媒体时加入 asset scope。
#[tauri::command]
async fn resolve_obsidian_targets(
    app: AppHandle,
    vault_root: Option<String>,
    items: Vec<ObsidianTarget>,
    state: State<'_, AppState>,
) -> Result<Vec<obsidian::ResolvedLink>, CommandError> {
    let root_path = vault_root.as_deref().map(PathBuf::from);
    let cache_key = root_path.as_ref().map(|r| r.to_string_lossy().to_lowercase());
    let cached = cache_key.as_ref().and_then(|k| {
        state.vault_index.lock().ok().and_then(|c| c.as_ref().filter(|(key, _)| key == k).map(|(_, v)| v.clone()))
    });
    let (out, built) = tauri::async_runtime::spawn_blocking(move || {
        let root = root_path;
        let index = match cached {
            Some(ix) => Some(ix),
            None => root.as_ref().map(|r| Arc::new(obsidian::VaultIndex::build(r))),
        };
        let out = items
            .iter()
            .map(|it| {
                let Some(base) = it.base_path.as_deref().filter(|s| !s.is_empty()) else {
                    return missing_link();
                };
                let base = PathBuf::from(base);
                let eff = root.as_ref().filter(|r| obsidian::within(r, &base)).cloned();
                let mode = if it.mode.as_deref() == Some("embed") {
                    obsidian::LinkMode::Embed
                } else {
                    obsidian::LinkMode::Link
                };
                obsidian::resolve(
                    &base,
                    eff.as_deref(),
                    &it.target,
                    mode,
                    index.as_deref(),
                    it.prefer_base.unwrap_or(false),
                )
            })
            .collect::<Vec<_>>();
        (out, index)
    })
    .await
    .map_err(join_err)?;
    if let (Some(key), Some(idx)) = (cache_key, built) {
        if let Ok(mut c) = state.vault_index.lock() {
            if c.as_ref().is_none_or(|(k, _)| k != &key) {
                *c = Some((key, idx));
            }
        }
    }
    for r in &out {
        if r.status != "ok" {
            continue;
        }
        if let Some(p) = &r.path {
            if matches!(r.kind, obsidian::LinkKind::Image | obsidian::LinkKind::Audio | obsidian::LinkKind::Video) {
                let _ = app.asset_protocol_scope().allow_file(Path::new(p));
            }
        }
    }
    Ok(out)
}

/// 读取笔记嵌入正文（只允许 md/markdown/txt；库模式在库根内，单文件模式在文档目录内）。
#[tauri::command]
async fn read_embed_doc(base_path: String, vault_root: Option<String>, path: String) -> Result<String, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        if path.starts_with("\\\\") || path.contains("://") {
            return Err(CommandError::new("outside", "UNC/scheme path rejected"));
        }
        let p = PathBuf::from(&path);
        if !p.is_absolute() {
            return Err(CommandError::new("outside", "embed path must be absolute"));
        }
        let ext = obsidian::ext_of(&p);
        if !matches!(ext.as_str(), "md" | "markdown" | "txt") {
            return Err(CommandError::new("unsupported", "embed type not allowed"));
        }
        if !p.is_file() {
            return Err(CommandError::new("not_found", path));
        }
        let base = Path::new(&base_path);
        match vault_root.as_deref().map(PathBuf::from) {
            Some(root) if obsidian::within(&root, base) => {
                if !obsidian::within(&root, &p) {
                    return Err(CommandError::new("outside", "embed outside vault"));
                }
            }
            _ => {
                let dir = base.parent().unwrap_or(Path::new("."));
                if !obsidian::within(dir, &p) {
                    return Err(CommandError::new("outside", "embed outside document directory"));
                }
            }
        }
        let meta = std::fs::metadata(&p).map_err(io_err)?;
        if meta.len() > 1024 * 1024 {
            return Err(CommandError::new("unsupported", "embed too large"));
        }
        let (src, _enc) = folio_fs::read_md_dec(&p)?;
        Ok(src)
    })
    .await
    .map_err(join_err)?
}

/// 校验后交系统默认程序打开（图片/音频/视频/PDF/Canvas/Base）。不信任 DOM 路径：
/// 库模式必须在库根内；单文件模式只放行白名单扩展名。
#[tauri::command]
async fn open_local_file(
    app: AppHandle,
    base_path: String,
    vault_root: Option<String>,
    path: String,
) -> Result<(), CommandError> {
    if path.starts_with("\\\\") || path.contains("://") {
        return Err(CommandError::new("outside", "UNC/scheme path rejected"));
    }
    let p = PathBuf::from(&path);
    if !p.is_absolute() || !p.is_file() {
        return Err(CommandError::new("not_found", path));
    }
    let ext = obsidian::ext_of(&p);
    if !matches!(
        ext.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "svg"
            | "bmp"
            | "avif"
            | "mp3"
            | "wav"
            | "ogg"
            | "flac"
            | "m4a"
            | "webm"
            | "3gp"
            | "mp4"
            | "mov"
            | "mkv"
            | "ogv"
            | "pdf"
            | "canvas"
            | "base"
    ) {
        return Err(CommandError::new("unsupported", "file type not allowed"));
    }
    if let Some(root) = vault_root.as_deref().map(PathBuf::from) {
        let base = Path::new(&base_path);
        if obsidian::within(&root, base) && !obsidian::within(&root, &p) {
            return Err(CommandError::new("outside", "file outside vault"));
        }
    }
    app.opener()
        .open_path(p.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|e| CommandError::new("io", e.to_string()))?;
    Ok(())
}

#[tauri::command]
async fn list_docs(state: State<'_, AppState>) -> Result<Vec<DocMeta>, CommandError> {
    spawn_db(&state, |db| db.list_docs()).await
}

/// 是否本应用草稿路径（appdata/drafts/*，词法规范化比对）。
/// 用途：未保存的新建文档不进「最近打开」（需求方 2026-11-16 定夺）。
pub(crate) fn is_draft_path(app: &AppHandle, raw: &str) -> bool {
    let Ok(drafts) = app.path().app_data_dir().map(|d| d.join("drafts")) else { return false };
    let dl = drafts.to_string_lossy().to_lowercase().replace('\\', "/");
    let dl = dl.trim_end_matches('/');
    let pl = raw.to_lowercase().replace('\\', "/");
    pl.len() > dl.len() && pl.starts_with(dl) && pl.as_bytes()[dl.len()] == b'/'
}

#[tauri::command]
async fn open_doc(app: AppHandle, path: String, state: State<'_, AppState>) -> Result<DocFull, CommandError> {
    reject_dotdot(&path)?; // SEC-02：词法越权门槛（详见 guarded_path 注释）
                           // v3：打开单个文件不再入库。是否库成员按已登记库根判定；打开历史由 doc_full 统一记。
                           // 草稿例外：未保存的新建文档不写打开历史（另存为走真实路径后正常记录）。
    let record = !is_draft_path(&app, &path);
    spawn_db(&state, move |db| {
        let p = std::path::Path::new(&path);
        let in_library = db.library_membership(p)?;
        commands::doc_full(db, p, in_library, record)
    })
    .await
}

#[tauri::command]
async fn open_by_slug(slug: String, state: State<'_, AppState>) -> Result<DocFull, CommandError> {
    spawn_db(&state, move |db| commands::open_by_slug(db, &slug)).await
}

#[tauri::command]
async fn save_doc(
    path: String,
    content: String,
    force: Option<bool>,
    encoding: Option<String>,
    state: State<'_, AppState>,
) -> Result<DocFull, CommandError> {
    reject_dotdot(&path)?; // SEC-02
    let enc = encoding.unwrap_or_default();
    spawn_db(&state, move |db| commands::save(db, &path, &content, force.unwrap_or(false), &enc)).await
}

/// 阅读标注书签（方案 2026-11-30）：路径一律为文档路径，.mk 由后端推导（SEC）。
#[tauri::command]
async fn load_bookmarks(path: String) -> Result<Option<folio_core::BookmarkFile>, String> {
    reject_dotdot(&path).map_err(|e| e.detail)?;
    commands::load_bookmarks(&path)
}

#[tauri::command]
async fn save_bookmarks(path: String, data: folio_core::BookmarkFile) -> Result<(), String> {
    reject_dotdot(&path).map_err(|e| e.detail)?;
    commands::save_bookmarks(&path, data)
}

#[tauri::command]
async fn delete_bookmarks(path: String) -> Result<(), String> {
    reject_dotdot(&path).map_err(|e| e.detail)?;
    commands::delete_bookmarks(&path)
}

#[tauri::command]
async fn rename_bookmarks(old_path: String, new_path: String) -> Result<(), String> {
    reject_dotdot(&old_path).map_err(|e| e.detail)?;
    reject_dotdot(&new_path).map_err(|e| e.detail)?;
    commands::rename_bookmarks(&old_path, &new_path)
}

/// 外部修改监听（2026-11-27 方案）：path=None 取消；重复调用替换旧监听。
/// 监听失败只返回错误串，前端静默降级；手动「重新加载文档」始终可用。
#[tauri::command]
fn watch_document(app: AppHandle, path: Option<String>, state: State<'_, AppState>) -> Result<(), String> {
    let mut slot = state.watcher.lock().map_err(|e| e.to_string())?;
    *slot = None;
    if let Some(p) = path.filter(|p| !p.trim().is_empty()) {
        *slot = Some(watcher::start(app, &p)?);
    }
    Ok(())
}

/// 目录树「重命名」：磁盘改名 + 登记行 path/slug 更新（doc_id 不动）。
/// `new_name` 只是文件名（validate_file_name 禁一切分隔符），目标恒在原文档目录内；
/// `path` 走 reject_dotdot 同 SEC-02 口径。失败=原名不动（见 commands::rename）。
#[tauri::command]
async fn rename_doc(path: String, new_name: String, state: State<'_, AppState>) -> Result<DocMeta, CommandError> {
    reject_dotdot(&path)?; // SEC-02
    spawn_db(&state, move |db| commands::rename(db, &path, &new_name)).await
}

/// 目录树文件夹「重命名」：磁盘改名 + 子树文档路径/库根登记单事务换前缀（增强 2026-11-20）。
/// `new_name` 禁一切分隔符；目标恒在父目录内；`path` 走 reject_dotdot 同 SEC-02 口径。
#[tauri::command]
async fn rename_dir(path: String, new_name: String, state: State<'_, AppState>) -> Result<String, CommandError> {
    reject_dotdot(&path)?; // SEC-02
    if let Ok(mut c) = state.vault_index.lock() {
        *c = None; // 目录改名 → Wiki 唯一名索引失效
    }
    spawn_db(&state, move |db| commands::rename_dir(db, &path, &new_name)).await
}

/// 源码格式化结果（与前端 `FormatResult` 一一对应；大纲行号按**格式化后**文本重算）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FormatReply {
    text: String,
    changed: bool,
    changed_lines: usize,
    outline: Vec<folio_core::OutlineItem>,
    sec_count: i64,
    word_count: i64,
    head_count: i64,
    /// 与 folio-db::DocUpsert::from_source 同口径的标题（首行 "# "）；无则 null（前端保留旧标题）
    title: Option<String>,
    warnings: Vec<String>,
}

/// 源码自动格式化（《Folio 源码自动格式化方案》§4.2）：
/// 纯计算进 spawn_blocking，不碰 DB、不写盘——结果由前端应用到编辑器，
/// 落盘仍走用户显式「保存」（手动保存纪律，程序不做认知外的写盘）。
#[tauri::command]
async fn format_markdown(
    src: String,
    options: Option<folio_core::format::FormatOptions>,
) -> Result<FormatReply, CommandError> {
    let opt = options.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let r = folio_core::format::format_markdown(&src, &opt);
        // 纯计算，不产错误；仅 JoinError 走下方 internal 映射
        let (word_count, head_count, sec_count) = folio_core::markdown::stats(&r.text);
        // 标题口径与 folio-db 的登记逻辑一致：首个行首 "# " 行（不跳围栏，保持既有行为）
        let title = r.text.lines().find_map(|l| l.trim_start().strip_prefix("# ").map(|s| s.trim().to_string()));
        FormatReply {
            outline: commands::outline_of(&r.text),
            text: r.text,
            changed: r.changed,
            changed_lines: r.changed_lines,
            sec_count,
            word_count,
            head_count,
            title,
            warnings: r.warnings,
        }
    })
    .await
    .map_err(join_err)
}

/// schema v2：置顶开关 / 从库移除（不动磁盘）/ 库根管理
#[tauri::command]
async fn set_pinned(id: i64, on: bool, state: State<'_, AppState>) -> Result<(), CommandError> {
    spawn_db(&state, move |db| db.set_pinned(id, on)).await
}

/// schema v3：库成员开关（右键「从库移除」）。登记行保留，出库时取消置顶；磁盘文件不动。
#[tauri::command]
async fn set_in_library(id: i64, on: bool, state: State<'_, AppState>) -> Result<(), CommandError> {
    spawn_db(&state, move |db| db.set_in_library(id, on)).await
}

/// schema v3：打开历史（时间倒序，不限量）。与库成员互不隶属。
#[tauri::command]
async fn list_recents(state: State<'_, AppState>) -> Result<Vec<RecentDoc>, CommandError> {
    spawn_db(&state, |db| db.list_recents()).await
}

/// 从历史移除一条。返回 true = 该文档既不在库也非内置，登记行已连带回收（进度/索引一并清）。
#[tauri::command]
async fn remove_recent(id: i64, state: State<'_, AppState>) -> Result<bool, CommandError> {
    spawn_db(&state, move |db| db.remove_recent(id)).await
}

/// 清空打开历史：只删历史 + 失去归属的登记；库成员与内置文档的进度不受影响，磁盘不动。
#[tauri::command]
async fn clear_recents(state: State<'_, AppState>) -> Result<RecentReport, CommandError> {
    spawn_db(&state, |db| db.clear_recents()).await
}

#[tauri::command]
async fn list_roots(state: State<'_, AppState>) -> Result<Vec<String>, CommandError> {
    spawn_db(&state, |db| db.list_roots()).await
}

/// 移除库根：只被该根覆盖的库成员一并出库（不动磁盘与进度），返回出库条数
#[tauri::command]
async fn remove_root(path: String, state: State<'_, AppState>) -> Result<usize, CommandError> {
    if let Ok(mut c) = state.vault_index.lock() {
        *c = None;
    }
    spawn_db(&state, move |db| db.remove_root(&path)).await
}

/// read_file 体积上限（导入配置是 KB 级；防超大文件把整篇读进 String 打爆内存）
const MAX_READ_BYTES: u64 = 16 * 1024 * 1024;

/// SEC-02（纵深防御）路径守门：
/// ① 拒绝任何含 `..`（ParentDir）分量的路径——对话框正常产物里不会有它，出现的即为构造；
/// ② 父目录 canonicalize 后重拼文件名——"写的路径"与"实际打开的路径"不再因符号链接外的
///    词法游戏分离。canonicalize 失败（父目录不存在等）维持原路径交给 IO 层报错。
/// 注意：路径最终仍出自应用内选择对话框（§8.6 产品决议），"完全由 Rust 决定路径"的
/// 意图化改造（export_config/import_config 走原生对话框）留待后续；见修改报告 SEC-02 节。
/// 只拒绝词法 `..` 分量（不做 canonicalize——登记键存的是用户可见路径，
/// 规范化会改写出 `\\?\` 前缀导致同文件两个登记键，这里刻意保守）。
pub(crate) fn reject_dotdot(raw: &str) -> std::result::Result<(), CommandError> {
    if std::path::Path::new(raw).components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        // P4a：文案不再走错误串——code 供前端查 `error.invalid_path`，detail 只进日志
        return Err(CommandError {
            code: "invalid_path",
            reason: None,
            detail: format!("SEC-02: path contains '..': {raw}"),
            path: Some(raw.to_string()),
        });
    }
    Ok(())
}

fn guarded_path(raw: &str) -> std::result::Result<std::path::PathBuf, CommandError> {
    reject_dotdot(raw)?;
    let p = std::path::PathBuf::from(raw);
    if let (Some(parent), Some(name)) = (p.parent(), p.file_name()) {
        if let Ok(can) = parent.canonicalize() {
            return Ok(can.join(name));
        }
    }
    Ok(p)
}

/// 构造 CDP `Page.printToPDF` 的 params JSON。
/// A4 纵向、上下 15mm / 左右 12mm 页边距（英寸=mm/25.4）、打印背景色、页眉页脚关。
/// **`generateDocumentOutline:true` 是书签的开关**——内核据正文 h1–h6 生成 PDF 文档大纲树（FR-13.2 的核心需求）。
#[cfg(windows)]
fn pdf_print_params_json() -> String {
    let mut m = serde_json::Map::new();
    let ins = |mm: f64| mm / 25.4; // 毫米 → 英寸
    m.insert("printBackground".into(), true.into());
    m.insert("paperWidth".into(), (8.27f64).into()); // A4 8.27in
    m.insert("paperHeight".into(), (11.69f64).into()); // A4 11.69in
    m.insert("marginTop".into(), ins(15.0).into());
    m.insert("marginBottom".into(), ins(15.0).into());
    m.insert("marginLeft".into(), ins(12.0).into());
    m.insert("marginRight".into(), ins(12.0).into());
    m.insert("preferCSSPageSize".into(), false.into());
    m.insert("displayHeaderFooter".into(), false.into());
    m.insert("generateDocumentOutline".into(), true.into()); // ★ 大纲→书签
    m.insert("transferMode".into(), "ReturnAsBase64".into());
    serde_json::Value::Object(m).to_string()
}

/// 把 &str 拷进调用方持有的 Vec<u16>（补 null），返回指向它的 PCWSTR（借用了 buf，故 buf 必须活到调用结束）。
#[cfg(windows)]
fn pcstr_in(buf: &mut Vec<u16>, s: &str) -> windows_core::PCWSTR {
    buf.clear();
    buf.extend(s.encode_utf16());
    buf.push(0);
    windows_core::PCWSTR(buf.as_ptr())
}

/// 解析 `#RRGGBB`（前端传主题底色用；失败回退白纸）。
#[cfg(windows)]
fn parse_hex_color(s: &str) -> Option<(u8, u8, u8)> {
    let h = s.strip_prefix('#')?;
    if h.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&h[0..2], 16).ok()?;
    let g = u8::from_str_radix(&h[2..4], 16).ok()?;
    let b = u8::from_str_radix(&h[4..6], 16).ok()?;
    Some((r, g, b))
}

/// 导出当前阅读视图为 PDF（FR-13.2，含大纲书签）。
///
/// 路线：WebView2 进程内 DevTools 协议 `Page.printToPDF`（`CallDevToolsProtocolMethod`），
/// 而非官方 `PrintToPdf`——后者不支持文档大纲，而本需求的书签正是要靠 `generateDocumentOutline`
/// 从正文 h1–h6 生成。内核支持性已由 `source/_cdp_pdfpoc.mjs` 活体 POC 验证（产物含 /Outlines+/Title）。
/// 版式（A4 / 边距 / 隐藏窗口壳）全在 app.css 的 `@media print`，这里只管协议与落盘。
/// `bg_color`（`#RRGGBB`）= 阅读窗底色：导出期间临时把 WebView2 页面衬底设成它（页边距环带
/// 只认衬底，CSS 画不进去——2026-11-17 二分实测），完成后还原窗口原色，屏幕侧零影响。
/// 全程互斥（`AppState.exporting`）：CDP 打印无取消接口，一次只许一趟。
#[cfg(windows)]
#[tauri::command]
async fn export_pdf(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    bg_color: Option<String>,
) -> Result<(), CommandError> {
    use base64::Engine as _;
    let started = std::time::Instant::now();
    log::info!("export_pdf start");
    if state.exporting.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err(CommandError::new("pdf_busy", "previous PDF export still in flight"));
    }
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| CommandError::new("pdf_window_missing", "webview window \"main\" not found"))?;
    let params = pdf_print_params_json();
    let (pr, pg, pb) = bg_color.as_deref().and_then(parse_hex_color).unwrap_or((255, 255, 255));
    let (tx, rx) = std::sync::mpsc::channel::<Result<String, CommandError>>();
    // with_webview 把闭包投递到主线程执行（COM 必须在其创建线程），执行完即返回；
    // completed 回调稍后也在主线程触发，把 CDP 结果 JSON 经 tx 送回。
    let dispatch = win.with_webview(move |wv| {
        use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Controller2, COREWEBVIEW2_COLOR};
        use windows_core::Interface as _;
        let controller = wv.controller();
        let core = match unsafe { controller.CoreWebView2() } {
            Ok(c) => c,
            Err(e) => {
                let _ = tx.send(Err(CommandError::new("pdf_print_call", format!("CoreWebView2 unavailable: {e}"))));
                return;
            }
        };
        // 黑边框真凶（2026-11-17 二分实测坐实）：tauri.conf 的窗口底色 #080D18 被 wry 设为
        // WebView2 DefaultBackgroundColor；Chromium printToPDF(printBackground:true) 把这个
        // 渲染器级衬底逐页铺——页边距环带（无任何元素可画）露出的就是它。CSS 打印规则管不到
        // 这一层（此前所有 CSS 修复无效的原因）。对策：导出期间临时置白，完成/失败后还原，
        // 屏幕侧零影响（应用自身始终铺满不露衬底）。
        let ctl2 = match controller.cast::<ICoreWebView2Controller2>() {
            Ok(c) => c,
            Err(e) => {
                let _ = tx.send(Err(CommandError::new(
                    "pdf_print_call",
                    format!("ICoreWebView2Controller2 cast failed: {e}"),
                )));
                return;
            }
        };
        let mut orig = COREWEBVIEW2_COLOR { A: 255, R: 255, G: 255, B: 255 };
        let _ = unsafe { ctl2.DefaultBackgroundColor(&mut orig) };
        if unsafe { ctl2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: pr, G: pg, B: pb }) }.is_err() {
            let _ = tx.send(Err(CommandError::new("pdf_background", "SetDefaultBackgroundColor failed")));
            return;
        }
        let ctl_h = ctl2.clone();
        let orig_h = COREWEBVIEW2_COLOR { A: orig.A, R: orig.R, G: orig.G, B: orig.B };
        let tx_cb = tx.clone(); // 完成回调这一支
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |status: windows_core::Result<()>, result_json: String| -> windows_core::Result<()> {
                let _ = unsafe { ctl_h.SetDefaultBackgroundColor(orig_h) }; // 打印结束——还原窗口底色
                let _ = match status {
                    Ok(()) => tx_cb.send(Ok(result_json)),
                    Err(e) => tx_cb.send(Err(CommandError::new(
                        "pdf_print_call",
                        format!("CDP Page.printToPDF status error: {e}"),
                    ))),
                };
                Ok(())
            },
        ));
        let mut mbuf = Vec::new();
        let mut pbuf = Vec::new();
        let name = pcstr_in(&mut mbuf, "Page.printToPDF");
        let args = pcstr_in(&mut pbuf, &params);
        // 提交失败 = handler 永远不会触发 → 先还原衬底再就地送错，否则外层只能等到断链
        if unsafe { core.CallDevToolsProtocolMethod(name, args, &handler) }.is_err() {
            let _ = unsafe { ctl2.SetDefaultBackgroundColor(orig) };
            let _ = tx.send(Err(CommandError::new("pdf_print_call", "CallDevToolsProtocolMethod submit failed")));
        }
    });
    if dispatch.is_err() {
        state.exporting.store(false, std::sync::atomic::Ordering::SeqCst);
        return Err(CommandError::new("pdf_connect", "with_webview dispatch failed (main thread unavailable)"));
    }
    // 等回调（阻塞在 spawn_blocking 线程，不占 async 执行器）
    let recv = tauri::async_runtime::spawn_blocking(move || rx.recv()).await.map_err(join_err)?;
    state.exporting.store(false, std::sync::atomic::Ordering::SeqCst);
    let json =
        recv.map_err(|_| CommandError::new("pdf_timeout", "CDP printToPDF callback channel dropped without result"))??;
    // CDP 结果 {"data":"<base64>"}；解析失败/无 data 字段一律当错误
    let val: serde_json::Value = serde_json::from_str(&json)
        .map_err(|e| CommandError::new("pdf_parse", format!("CDP result JSON invalid: {e}")))?;
    let b64 = val
        .get("data")
        .and_then(|d| d.as_str())
        .ok_or_else(|| CommandError::new("pdf_no_data", "CDP result has no \"data\" field"))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| CommandError::new("pdf_parse", format!("base64 decode failed: {e}")))?;
    let p = guarded_path(&path)?;
    let result = tauri::async_runtime::spawn_blocking(move || -> std::result::Result<(), CommandError> {
        if let Some(dir) = p.parent() {
            std::fs::create_dir_all(dir).map_err(io_err)?;
        }
        std::fs::write(&p, &bytes).map_err(io_err)
    })
    .await
    .map_err(join_err)?;
    match &result {
        Ok(()) => log::info!("export_pdf done in {:?}", started.elapsed()),
        Err(e) => log::error!("export_pdf failed code={} detail={}", e.code, e.detail),
    }
    result
}

/// 非 Windows 平台占位（本需求仅 Windows）；保持命令签名一致，运行时报错即可。
#[cfg(not(windows))]
#[tauri::command]
async fn export_pdf(
    _app: AppHandle,
    _state: State<'_, AppState>,
    _path: String,
    _bg_color: Option<String>,
) -> Result<(), CommandError> {
    Err(CommandError::new("pdf_unsupported", "PDF export is implemented for Windows only"))
}

/// 导出等通用写出（路径由前端 save 对话框确定，FR-13.1）。
/// encoding=Some("gbk/gb18030") 时按 GB18030 字节回写（另存为 GBK 文档保码页）；
/// 缺省 / utf-8 → 纯 UTF-8 无 BOM（HTML 导出等维持原样）。
#[tauri::command]
async fn write_file(path: String, content: String, encoding: Option<String>) -> Result<(), CommandError> {
    let p = guarded_path(&path)?;
    let is_html = p.extension().map(|e| e.eq_ignore_ascii_case("html")).unwrap_or(false);
    if is_html {
        log::info!("export_html write start");
    }
    let enc = encoding.unwrap_or_else(|| "utf-8".to_string());
    let result = tauri::async_runtime::spawn_blocking(move || {
        let r = if enc == "utf-8" {
            folio_fs::write_text(&p, &content)
        } else {
            // 非 UTF-8 来源（gbk/gb18030/utf-16le/utf-16be）：按编码字节回写，另存为不掉码页
            folio_fs::write_md_enc(&p, &content, &enc)
        };
        if r.is_ok() && enc != "utf-8" {
            // 清掉该路径的旧搜索分节缓存，DB 重登记由后续 openDoc 走正常漏斗
            commands::invalidate_search_cache(Some(&p.to_string_lossy()));
        }
        r
    })
    .await
    .map_err(join_err)?
    .map_err(CommandError::from_core);
    if is_html {
        match &result {
            Ok(()) => log::info!("export_html write done"),
            Err(e) => log::error!("export_html write failed code={} detail={}", e.code, e.detail),
        }
    }
    result
}

/// 日志目录（关于/设置页「打开日志目录」用）。
#[tauri::command]
fn log_dir(app: AppHandle) -> Result<String, String> {
    app.path().app_log_dir().map(|p| p.to_string_lossy().into_owned()).map_err(errstr)
}

/// 首启检测是否存在崩溃日志；只读不删，供 UI 提示用户去日志目录查看。
#[tauri::command]
fn take_crash_flag(app: AppHandle) -> bool {
    let Ok(dir) = app.path().app_log_dir() else {
        return false;
    };
    std::fs::read_dir(dir)
        .map(|rd| rd.flatten().any(|e| e.file_name().to_string_lossy().starts_with("crash-")))
        .unwrap_or(false)
}

/// 导出 HTML 图片随行（FR-13.1，需求方 2026-11-17）：本地按路径复制、远程 Rust 侧下载
/// （webview CSP 只放行 IPC，前端 fetch 不了任意 https），统一落 <HTML 同级>/images/。
/// 路径守卫与 write_file 同口径（拒 `..`、父目录存在则 canonical 化）；
/// 逐图成败在 commands.rs（无 tauri 依赖，可单测）。
#[tauri::command]
async fn export_images(
    html_path: String,
    items: Vec<commands::ImageRef>,
) -> Result<Vec<commands::ImageOut>, CommandError> {
    let p = guarded_path(&html_path)?;
    Ok(commands::run_export_images(&p, items).await)
}

/// 导入等通用读文本（不受扩展名白名单限制；路径由前端 open 对话框确定）
#[tauri::command]
async fn read_file(path: String) -> Result<String, CommandError> {
    let p = guarded_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || -> std::result::Result<String, CommandError> {
        let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(u64::MAX);
        if size > MAX_READ_BYTES {
            return Err(CommandError {
                code: "too_large",
                reason: None,
                detail: format!("file size {size} exceeds MAX_READ_BYTES ({MAX_READ_BYTES})"),
                path: Some(p.display().to_string()),
            });
        }
        folio_fs::read_text(&p).map_err(CommandError::from_core)
    })
    .await
    .map_err(join_err)?
}

/// md 文档本地图片解析（FR-2.1）：返回磁盘绝对路径并动态放行 asset 协议
#[tauri::command]
async fn resolve_image(app: AppHandle, doc_path: String, url: String) -> Result<Option<String>, CommandError> {
    let found = tauri::async_runtime::spawn_blocking(move || commands::resolve_image(&doc_path, &url))
        .await
        .map_err(join_err)?;
    if let Some(p) = &found {
        // 空 scope 起步：只把真实解析命中的文件加入 asset 白名单（不放通配）
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(std::path::Path::new(p));
    }
    Ok(found)
}

/// 批量图片解析（性能 P1-7 + P2-3）：一次 IPC 解析整篇文档的本地图片并附带头部解析的像素尺寸；
/// 返回与 urls 同序数组，元素 = (绝对路径, 宽, 高)，0 尺寸表示格式未知。
#[tauri::command]
async fn resolve_images(
    app: AppHandle,
    doc_path: String,
    urls: Vec<String>,
) -> Result<Vec<Option<(String, u32, u32)>>, CommandError> {
    let found = tauri::async_runtime::spawn_blocking(move || {
        urls.iter()
            .map(|u| {
                commands::resolve_image(&doc_path, u).map(|p| {
                    let (w, h) = folio_fs::img_dims(std::path::Path::new(&p)).unwrap_or((0, 0));
                    (p, w, h)
                })
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(join_err)?;
    use tauri::Manager;
    for it in found.iter().flatten() {
        let _ = app.asset_protocol_scope().allow_file(std::path::Path::new(&it.0));
    }
    Ok(found)
}

#[tauri::command]
async fn toggle_task(path: String, nth: i64, state: State<'_, AppState>) -> Result<DocFull, CommandError> {
    reject_dotdot(&path)?; // SEC-02
    spawn_db(&state, move |db| commands::toggle_task(db, &path, nth)).await
}

/// 扫描互斥守卫：无论成功、失败还是 panic，离开作用域即释放。
struct ScanGuard<'a>(&'a AtomicBool);
impl Drop for ScanGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
async fn scan_folder(root: String, state: State<'_, AppState>) -> Result<ScanReport, CommandError> {
    reject_dotdot(&root)?; // SEC-02
    if state.scanning.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return Err(CommandError::new("scan_busy", "another folder scan is in progress"));
    }
    if let Ok(mut c) = state.vault_index.lock() {
        *c = None; // 重新扫描 → Wiki 唯一名索引失效
    }
    let _guard = ScanGuard(&state.scanning);
    spawn_db(&state, move |db| commands::scan(db, &root)).await
}

#[tauri::command]
async fn search(query: SearchQuery, state: State<'_, AppState>) -> Result<Vec<SearchHit>, CommandError> {
    spawn_db(&state, move |db| commands::search(db, &query)).await
}

#[tauri::command]
async fn save_position(doc_id: i64, position: Position, state: State<'_, AppState>) -> Result<(), CommandError> {
    spawn_db(&state, move |db| commands::save_position(db, doc_id, &position)).await
}

#[tauri::command]
async fn get_positions(state: State<'_, AppState>) -> Result<Vec<(i64, Position)>, CommandError> {
    spawn_db(&state, |db| db.positions()).await
}

#[tauri::command]
async fn get_settings(state: State<'_, AppState>) -> Result<Settings, CommandError> {
    spawn_db(&state, |db| db.settings()).await
}

#[tauri::command]
async fn set_settings(settings: Settings, state: State<'_, AppState>) -> Result<(), CommandError> {
    spawn_db(&state, move |db| db.set_settings(&settings)).await
}

/// i18n P5（设计 §4.10）：按前端解析后的 UI locale 同步内置文档（welcome/guide）语言模板。
/// 幂等：未修改的副本才替换为当前语言模板，用户改过的永不覆盖；前端在设置加载后与语言切换时调用。
/// 返回本轮实际重写落盘的文件数（0 = 无需改动）。
#[tauri::command]
async fn sync_builtin_docs(app: AppHandle, state: State<'_, AppState>, locale: String) -> Result<usize, CommandError> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::new("internal", format!("app_data_dir unavailable: {e}")))?;
    spawn_db(&state, move |db| Ok(commands::sync_builtin_docs(&data_dir, db, &locale))).await
}

/// 冷启动 pending（folio:// 或关联文件）由前端挂载后领取一次
#[tauri::command]
fn drain_pending(state: State<'_, AppState>) -> Vec<String> {
    state.pending.lock().map(|mut v| std::mem::take(&mut *v)).unwrap_or_default()
}

/// 前端 folio-open 监听注册完成：此后外部唤起直接 emit；注册前积压的原始参数在此领取。
#[tauri::command]
fn frontend_ready(state: State<'_, AppState>) -> Vec<String> {
    let Ok(mut pending) = state.pending.lock() else { return Vec::new() };
    // 在锁内置 ready，与 emit_open_request 的“检查+入队”互斥。
    state.frontend_ready.store(true, Ordering::SeqCst);
    std::mem::take(&mut *pending)
}

/// 拖放路径判定（FR-1.2：文件→打开，目录→扫描登记）
#[tauri::command]
fn path_kind(path: String) -> &'static str {
    let p = std::path::Path::new(&path);
    if p.is_dir() {
        "dir"
    } else if p.is_file() {
        "file"
    } else {
        "missing"
    }
}

// ── 应用内选择对话框的数据源（UI 规范 v1.1 §8.6：2026-11-16 起不再调起系统原生选择窗）──

#[derive(Serialize)]
struct FsEntryJson {
    name: String,
    path: String,
}
#[derive(Serialize)]
struct FsFileJson {
    name: String,
    path: String,
    mtime: i64,
    supported: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirListingJson {
    parent: Option<String>,
    dirs: Vec<FsEntryJson>,
    files: Vec<FsFileJson>,
}

/// 目录列举（只读一层）；path 传 folio_fs::MY_PC（"::my-pc"）= 「此电脑」盘符节点
#[tauri::command]
async fn list_dir(path: String) -> Result<DirListingJson, CommandError> {
    let l = tauri::async_runtime::spawn_blocking(move || folio_fs::list_dir(&path))
        .await
        .map_err(join_err)?
        .map_err(CommandError::from_core)?;
    Ok(DirListingJson {
        parent: l.parent,
        dirs: l.dirs.into_iter().map(|folio_fs::FsEntry(n, p)| FsEntryJson { name: n, path: p }).collect(),
        files: l
            .files
            .into_iter()
            .map(|f| FsFileJson { name: f.name, path: f.path, mtime: f.mtime, supported: f.supported })
            .collect(),
    })
}

/// 确认框「里面有 M 篇」的递归计数（只统计，不登记；上限 5 万防呆）
#[tauri::command]
async fn md_count(path: String) -> Result<usize, CommandError> {
    tauri::async_runtime::spawn_blocking(move || folio_fs::count_md(&path, 50_000)).await.map_err(join_err)
}

// （new_doc 命令已删除，2026-11-16 审查整改 STD-01：前端零调用——新建走 new_doc_draft 草稿线。
//  folio_fs::new_doc 仍被 new_doc_draft 复用。）

/// 设置页「清空本地数据库」确认框所需信息：数据库文件完整路径与占用大小。
/// 大小取 folio.db + folio.db-wal + folio.db-shm 之和（WAL 未 checkpoint 时数据在 -wal 里）。
#[derive(Serialize)]
struct DbInfo {
    path: String,
    size: u64,
    /// documents 登记数（确认框「已收录 N 篇文档」）
    docs: usize,
}

#[tauri::command]
async fn db_info(app: AppHandle, state: State<'_, AppState>) -> Result<DbInfo, CommandError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::new("internal", format!("app_data_dir unavailable: {e}")))?;
    let path = dir.join("folio.db");
    let mut size = 0u64;
    for suffix in ["", "-wal", "-shm"] {
        let p = std::path::PathBuf::from(format!("{}{}", path.display(), suffix));
        if let Ok(m) = std::fs::metadata(&p) {
            size += m.len();
        }
    }
    let db = state.db.clone();
    let docs = tauri::async_runtime::spawn_blocking(move || db.doc_count().map_err(CommandError::from_core))
        .await
        .map_err(join_err)??;
    Ok(DbInfo { path: path.display().to_string(), size, docs })
}

/// 清空本地数据库（设置页入口）：文档索引 / 历史 / 进度 / 库根 / 设置与 FTS；不动磁盘文件。
#[tauri::command]
async fn reset_database(state: State<'_, AppState>) -> Result<usize, CommandError> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.wipe_all().map_err(CommandError::from_core))
        .await
        .map_err(join_err)?
}

/// 新建文档草稿：落在应用数据目录 drafts/（不进库不进树），首次保存后由 delete_scratch 清理
#[tauri::command]
async fn new_doc_draft(app: AppHandle, base: Option<String>) -> Result<String, CommandError> {
    // base 由前端按当前 UI 语言传入（多语言设计 §4.6.7）；缺省回退英文 Untitled
    let base = base.unwrap_or_else(|| "Untitled".into());
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::new("internal", format!("app_data_dir unavailable: {e}")))?
        .join("drafts");
    let dir = dir.to_string_lossy().into_owned();
    tauri::async_runtime::spawn_blocking(move || -> std::result::Result<String, CommandError> {
        std::fs::create_dir_all(&dir).map_err(io_err)?;
        folio_fs::new_doc(&dir, &base).map_err(CommandError::from_core)
    })
    .await
    .map_err(join_err)?
}

/// p 是否严格位于 root 之下（root 自身不算）。两侧都应已 canonicalize（无 `..`、真实大小写）。
fn within_dir(root: &std::path::Path, p: &std::path::Path) -> bool {
    p != root && p.starts_with(root)
}

/// 删除草稿临时文件：路径必须位于本应用 appdata/drafts 之下（防误删用户文件）。
/// SEC-02 修复：旧实现用**原始路径**做词法 `starts_with`，`drafts\..\..\目标` 能先匹配
/// `…\drafts` 前缀、再由 remove_file 沿 `..` 出界删除任意文件。现两侧 canonicalize 后比对。
/// CON-04 修复：连带回收该路径的登记行（历史/进度/FTS），"最近打开"不再留指向死文件的条目。
#[tauri::command]
async fn delete_scratch(app: AppHandle, state: State<'_, AppState>, path: String) -> Result<(), CommandError> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::new("internal", format!("app_data_dir unavailable: {e}")))?
        .join("drafts");
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || -> std::result::Result<(), CommandError> {
        let canon_root = root.canonicalize().map_err(io_err)?;
        let p = std::path::PathBuf::from(&path);
        // 文件可能已被手动删除：canonicalize 失败时规范化父目录再拼文件名（文件名部分不含 `..` 已由守门保证）
        let resolved = p.canonicalize().unwrap_or_else(|_| {
            p.parent()
                .and_then(|d| d.canonicalize().ok())
                .and_then(|d| p.file_name().map(|f| d.join(f)))
                .unwrap_or_else(|| p.clone())
        });
        if !within_dir(&canon_root, &resolved) {
            return Err(CommandError {
                code: "draft_only",
                reason: None,
                detail: "cleanup path is not under the app drafts directory".to_string(),
                path: Some(path.clone()),
            });
        }
        if resolved.is_file() {
            let _ = std::fs::remove_file(&resolved);
        }
        let key = p.to_string_lossy().to_lowercase();
        if let Ok(meta) = db.doc_by_path(&key) {
            if !meta.in_library && !meta.builtin {
                let _ = db.remove_doc(meta.id);
            }
        }
        Ok(())
    })
    .await
    .map_err(join_err)?
}

/* ── 资源管理器「用 Folio 打开」文件夹（2026-12-04，v2.1）──────────────
 * HKCU 用户级、免管理员；仅打包产物在启动时按 current_exe 覆盖写（便携版/安装版最后运行者生效）。
 * dev 产物（cargo build / tauri dev）内嵌的是 devUrl，dev server 未运行时从资源管理器启动只会
 * 落到 ERR_CONNECTION_REFUSED；而这个用户级入口会长期留存，所以 dev 不写，避免把安装版登记的项顶掉。
 * reg.exe 用系统目录并带 CREATE_NO_WINDOW；失败只记录值名 + 退出码，不记完整路径。 */
#[cfg(windows)]
fn reg_exe() -> std::path::PathBuf {
    std::env::var_os("SystemRoot")
        .map(|r| std::path::PathBuf::from(r).join("System32\\reg.exe"))
        .unwrap_or_else(|| std::path::PathBuf::from("reg.exe"))
}

#[cfg(windows)]
fn reg_add(what: &str, args: &[&str]) {
    use std::os::windows::process::CommandExt;
    let status = std::process::Command::new(reg_exe())
        .args(args)
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    match status {
        Ok(s) if s.success() => {}
        Ok(s) => log::warn!("explorer verb reg add {what} failed: exit={:?}", s.code()),
        Err(e) => log::warn!("explorer verb reg add {what} failed: {e}"),
    }
}

#[cfg(windows)]
fn register_explorer_verb(exe: &std::path::Path) {
    let exe = exe.display();
    let key = r"HKCU\Software\Classes\Directory\shell\Folio.OpenFolder";
    let command_key = format!(r"{key}\command");
    let icon = format!("\"{exe}\",0");
    let command = format!("\"{exe}\" \"%1\"");
    reg_add("label", &["add", key, "/ve", "/d", "用 Folio 打开", "/f"]);
    reg_add("icon", &["add", key, "/v", "Icon", "/d", icon.as_str(), "/f"]);
    reg_add("command", &["add", command_key.as_str(), "/ve", "/d", command.as_str(), "/f"]);
}

// ── run ─────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_panic_hook();
    let initial: Vec<String> = std::env::args().skip(1).collect();

    let log_plugin = tauri_plugin_log::Builder::new()
        .level(if cfg!(debug_assertions) { log::LevelFilter::Debug } else { log::LevelFilter::Info })
        .max_file_size(10_000_000)
        .rotation_strategy(RotationStrategy::KeepSome(7))
        .targets([Target::new(TargetKind::Stdout), Target::new(TargetKind::LogDir { file_name: Some("folio".into()) })])
        .build();

    let mut builder = tauri::Builder::default()
        .plugin(log_plugin)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // deep-link 插件必须在 setup 之前注册：setup 里 app.deep_link() 取其托管状态，
        // 缺 init 会在运行时 panic（“state() called before manage()”，cargo check 无法发现）
        .plugin(tauri_plugin_deep_link::init())
        .setup(move |app| {
            // 启动即钳制几何，早于窗口首次可见的绘制帧，用户看不到跳变
            #[cfg(desktop)]
            clamp_window_to_work_area(app);
            if let Ok(dir) = app.path().app_log_dir() {
                let _ = std::fs::create_dir_all(&dir);
                let _ = CRASH_DIR.set(dir);
            }
            let data_dir = app.path().app_data_dir().map_err(errstr)?;
            let db = Arc::new(Db::open(&data_dir.join("folio.db")).map_err(errstr)?);
            log::info!("db opened: folio.db");
            // 草稿遗留清扫（2026-11-16 需求定夺的收尾）：旧会话把未保存的「未命名文档」记进过
            // 最近打开——新开的草稿已不写历史（open_doc record=false），这里把历史行连带登记一并回收。
            {
                let dl = data_dir.join("drafts").to_string_lossy().to_lowercase().replace('\\', "/");
                let dl = dl.trim_end_matches('/');
                if let Ok(docs) = db.list_docs() {
                    for m in docs {
                        let pl = m.path.to_lowercase().replace('\\', "/");
                        let in_drafts = pl.len() > dl.len() && pl.starts_with(dl) && pl.as_bytes()[dl.len()] == b'/';
                        if in_drafts && !m.in_library && !m.builtin {
                            let _ = db.remove_doc(m.id);
                        }
                    }
                }
            }
            // FR-4.5：内置文档（欢迎页 + 使用指南，后者挂在「帮助」菜单）。v3 起它们既不是库成员、
            // 也不被历史清理回收（builtin 标记），所以按「这一条登记在不在」判定，而不是「库是否为空」
            // ——后者会让重新安装后不再出现。
            // i18n P5（设计 §4.10 / 附录 C #4 #8）策略修正：不再「内容不同就覆盖」——
            // 仅当磁盘内容 == 任一内置模板（用户未修改，含旧版中文单语模板）才替换，用户改过的副本永不覆盖；
            // 模板语言按持久化 language 设置初选（auto 按系统语言近似），前端加载设置并解析 UI locale 后
            // 再调 sync_builtin_docs 校正（幂等，且先于恢复打开文档，见 store.tsx 启动路径）。
            {
                let lang = db.settings().map(|s| s.language).unwrap_or_else(|_| "auto".into());
                let synced = commands::sync_builtin_docs(&data_dir, &db, &commands::resolve_builtin_locale(&lang));
                log::info!("sync_builtin_docs: {synced}");
            }
            // P1-6：后台维护一轮库：FTS 段合并 → 膨胀 VACUUM（条件触发）→ WAL 收拢。
            // 2026-11-19 回归修复：旧实现固定启动 3s 后开工，大库上 optimize/VACUUM 会
            // 长时间持有 DB 写锁——期间用户点「清空最近打开」/保存，命令在互斥锁上排队，
            // 表现为"点了没反应、列表不清"，维护结束才补上（垃圾桶假死）。
            // 现在：连续 2 分钟没有交互式 DB 命令才开工；每一步之间复核安静期，
            // 被用户打断则推迟到下一个安静窗口。WAL 日常收拢有 wal_autocheckpoint=256 兜底，
            // optimize/VACUUM 本就是条件触发，本轮错过无害。
            let db_maint = db.clone();
            // 把"现在"当作最近一次活动：启动命令与欢迎页登记还没走 spawn_db 计数，
            // 否则维护线程会在开机第一秒就误判安静并抢跑。
            LAST_DB_USE_MS.store(now_ms(), std::sync::atomic::Ordering::Relaxed);
            std::thread::Builder::new()
                .name("folio-db-maint".into())
                .spawn(move || {
                    const QUIET_MS: u64 = 120_000;
                    let quiet = || {
                        now_ms().saturating_sub(LAST_DB_USE_MS.load(std::sync::atomic::Ordering::Relaxed)) >= QUIET_MS
                    };
                    let wait_quiet = || {
                        while !quiet() {
                            std::thread::sleep(std::time::Duration::from_secs(10));
                        }
                    };
                    // 逐步复核安静期：上一步耗时期间用户回来了，后续步骤顺延到下一个窗口
                    wait_quiet();
                    let _ = db_maint.optimize_fts_if_stale();
                    wait_quiet();
                    let _ = db_maint.vacuum_if_bloated();
                    wait_quiet();
                    let _ = db_maint.checkpoint();
                })
                .ok();
            app.manage(AppState {
                db,
                pending: Mutex::new(initial.clone()),
                exporting: std::sync::atomic::AtomicBool::new(false),
                watcher: Mutex::new(None),
                scanning: AtomicBool::new(false),
                frontend_ready: AtomicBool::new(false),
                vault_index: Mutex::new(None),
                translation: Arc::new(translation::TranslationManager::default()),
            });

            use tauri_plugin_deep_link::DeepLinkExt;
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    emit_open_request(&handle, url.as_str());
                }
            });
            // Windows/Linux：首次运行把 scheme 写进注册表（NSIS 安装时也会登记；此处兜底 dev 模式）
            #[cfg(desktop)]
            {
                let _ = app.deep_link().register_all();
            }
            // md 文件关联图标补丁（2026-11-17，设计稿 prototype/folio/index.html）：NSIS 模板把
            // ProgID（Folio.md，见 tauri.conf fileAssociations.name）的 DefaultIcon 写死为 exe,0，
            // WiX 模板则不写 DefaultIcon——两者都只会显示 exe 图标。这里改指随装资源
            // folio-md-icon.ico：HKCU 类表逐值优先于 HKLM，per-machine 安装同样生效；
            // 源码直跑 / dev 无该资源时 exists() 过滤，跳过不改注册表。
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let ico = ["icons/folio-md-icon.ico", "folio-md-icon.ico"].iter().find_map(|rel| {
                    app.path().resolve(*rel, tauri::path::BaseDirectory::Resource).ok().filter(|p| p.exists())
                });
                if let Some(p) = ico {
                    let data = format!("{},0", p.display());
                    let _ = std::process::Command::new("reg")
                        .args(["add", r"HKCU\Software\Classes\Folio.md\DefaultIcon", "/ve", "/d", &data, "/f"])
                        .creation_flags(0x08000000) // CREATE_NO_WINDOW
                        .stdout(std::process::Stdio::null())
                        .stderr(std::process::Stdio::null())
                        .status();
                }
            }
            #[cfg(windows)]
            if let Ok(exe) = std::env::current_exe() {
                // 只有打包产物才登记资源管理器入口：dev 产物（cargo build / tauri dev）内置的是
                // devUrl，从资源管理器直接启动时没有本地前端服务，只会落到 ERR_CONNECTION_REFUSED；
                // 而该 HKCU 项每次启动按 current_exe 覆盖，dev 一跑就会把安装版登记的入口顶掉。
                // tauri build --debug 带 custom-protocol，is_dev() 为 false，仍会登记。
                if !tauri::is_dev() {
                    register_explorer_verb(&exe);
                }
            }
            Ok(())
        });

    // SEC-03：导航白名单兜底——正文链接的 scheme 拦截在 Reader（前端），但任何**其它途径**
    // 发起的主框架导航（注入脚本改 location、未来新代码漏网）都必须被 Rust 侧最后一道闸拦下：
    // 只放行应用自身 origin（dev=http://localhost:5173，打包=*.tauri / http://tauri.localhost）与 about:blank。
    // 插件级 on_navigation 钩子会被 tauri 挂到每个 webview 的导航判定链上（含 config 创建的窗口）。
    builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("navguard")
            .on_navigation(|_webview, url| {
                match url.scheme() {
                    "about" => true,
                    "http" | "https" | "tauri" => {
                        matches!(url.host_str(), Some("localhost") | Some("tauri.localhost"))
                    }
                    _ => false, // data: / file: / javascript: / 远程主机 / 未知 scheme
                }
            })
            .build(),
    );

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // 第二实例（含被 folio:// 唤起、被双击文件唤起）转发给主实例
            for arg in argv.iter().skip(1) {
                emit_open_request(app, arg);
            }
            let _ = app.get_webview_window("main").map(|w| {
                let _ = w.unminimize();
                let _ = w.set_focus();
            });
        }));
    }

    builder
        .on_window_event(|window, event| {
            // UI-02：Alt+F4 / 任务栏「关闭窗口」/ 系统关机不再绕过脏检查——
            // 拦截默认关闭，广播给前端；前端落位、确认（必要时弹询问框）后调 destroy
            // （destroy 不触发 CloseRequested，不会回流成死循环；取消则窗口原地不动）。
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit("close-requested", ());
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_docs,
            open_doc,
            open_by_slug,
            save_doc,
            watch_document,
            load_bookmarks,
            save_bookmarks,
            delete_bookmarks,
            rename_bookmarks,
            rename_doc,
            rename_dir,
            format_markdown,
            toggle_task,
            scan_folder,
            search,
            save_position,
            get_positions,
            get_settings,
            set_settings,
            sync_builtin_docs,
            drain_pending,
            frontend_ready,
            path_kind,
            list_dir,
            md_count,
            new_doc_draft,
            db_info,
            log_dir,
            take_crash_flag,
            reset_database,
            delete_scratch,
            set_pinned,
            set_in_library,
            list_recents,
            remove_recent,
            clear_recents,
            list_roots,
            remove_root,
            write_file,
            read_file,
            resolve_image,
            resolve_images,
            resolve_obsidian_targets,
            read_embed_doc,
            open_local_file,
            export_pdf,
            export_images,
            translation::translation_config_get,
            translation::translation_config_save,
            translation::translation_provider_test,
            translation::translation_models_list,
            translation::translation_scan_folder,
            translation::translation_pick_output,
            translation::translation_validate_dir,
            translation::translation_pick_dir,
            translation::translation_start,
            translation::translation_retry_failed,
            translation::translation_cancel,
            translation::translation_glossary_import,
            translation::translation_glossary_export
        ])
        .run(tauri::generate_context!())
        .expect("Folio 启动失败");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_open_form() {
        let r = parse_folio("folio://open?doc=rust-notes&sec=%E7%AC%AC%201%E7%AB%A0").unwrap();
        assert_eq!(r.slug.as_deref(), Some("rust-notes"));
        assert_eq!(r.sec.as_deref(), Some("第 1章"));
        assert_eq!(r.kind, OpenKind::Slug);
        assert_eq!(r.source, OpenSource::DeepLink);
    }

    #[test]
    fn parse_deep_link_folder_and_file_kind() {
        let dir = std::env::temp_dir().join(format!("folio-open-kind-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let folder = parse_folio(&format!("folio://open?doc={}", dir.display())).unwrap();
        assert_eq!(folder.kind, OpenKind::Folder, "目录深链识别为 folder");
        let file = dir.join("a.md");
        std::fs::write(&file, "# a").unwrap();
        let f = parse_folio(&format!("folio://open?doc={}", file.display())).unwrap();
        assert_eq!(f.kind, OpenKind::File, "受支持文件识别为 file");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reject_dotdot_blocks_lexical_traversal() {
        // SEC-02：对话框产物路径不含 ..；含 .. 的一律构造路径，拒
        assert!(reject_dotdot("C:\\Users\\x\\AppData\\drafts\\..\\..\\evil.md").is_err());
        assert!(reject_dotdot("D:/docs/a.md").is_ok());
        assert!(reject_dotdot("D:\\docs\\子目录\\b.md").is_ok());
    }

    #[test]
    fn guarded_path_canonicalizes_parent_but_keeps_plain_when_absent() {
        let dir = std::env::temp_dir();
        let real = guarded_path(dir.join("folio-guard-test.md").to_str().unwrap()).unwrap();
        assert!(real.components().any(|c| matches!(c, std::path::Component::Prefix(_))) || real.starts_with(&dir));
        assert!(guarded_path("D:\\不存在盘\\x\\a.md").is_ok()); // 父目录不存在：保守放行给 IO 层报错
        assert!(guarded_path("..\\a.md").is_err());
    }

    #[test]
    fn within_dir_requires_strict_containment() {
        use std::path::Path;
        let root = Path::new("C:\\app\\drafts");
        assert!(within_dir(root, Path::new("C:\\app\\drafts\\a.md")));
        assert!(!within_dir(root, Path::new("C:\\app\\drafts2\\a.md")), "同级前缀目录不算在内");
        assert!(!within_dir(root, root), "目录自身不许被当作草稿文件删除");
    }

    #[test]
    fn parse_path_form_and_legacy() {
        let missing = std::env::temp_dir().join(format!("folio-missing-{}.md", std::process::id()));
        let r = parse_folio(&format!("folio://open?doc={}", missing.display())).unwrap();
        assert_eq!(r.path.as_deref(), missing.to_str());
        assert_eq!(r.kind, OpenKind::Missing, "不存在的路径按 missing");
        assert_eq!(r.source, OpenSource::DeepLink);
        let r2 = parse_folio("folio://doc/guide").unwrap();
        assert_eq!(r2.slug.as_deref(), Some("guide"));
        assert_eq!(r2.kind, OpenKind::Slug);
        assert!(parse_folio("https://not-folio").is_none());
        assert!(parse_folio("folio://wat").is_none());
    }
}
