//! Obsidian Wiki 目标路径解析（N-OBS-01，P0+P1）。
//! 纯 std 文件系统逻辑：库根约束、唯一名索引、link/embed 边界、扩展名白名单。
//! 命令层（lib.rs）负责 IPC、asset scope 与系统打开。

use serde::Serialize;
use std::path::{Component, Path, PathBuf};

const DOC_EXT: [&str; 3] = ["md", "markdown", "txt"];
const IMG_EXT: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];
const AUD_EXT: [&str; 6] = ["mp3", "wav", "ogg", "flac", "m4a", "3gp"];
const VID_EXT: [&str; 5] = ["mp4", "webm", "mov", "mkv", "ogv"];

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LinkKind {
    Doc,
    Image,
    Audio,
    Video,
    Pdf,
    Canvas,
    Base,
    Unsupported,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum LinkMode {
    Link,
    Embed,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedLink {
    /// ok | missing | outside | unsupported | ambiguous
    pub status: String,
    pub kind: LinkKind,
    pub path: Option<String>,
    pub ambiguous: bool,
}

fn ok(path: &Path, kind: LinkKind, ambiguous: bool) -> ResolvedLink {
    ResolvedLink { status: "ok".into(), kind, path: Some(path.to_string_lossy().into_owned()), ambiguous }
}
fn fail(status: &str, kind: LinkKind) -> ResolvedLink {
    ResolvedLink { status: status.into(), kind, path: None, ambiguous: false }
}

pub fn ext_of(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).unwrap_or_default()
}

pub fn classify(target: &str) -> LinkKind {
    let e = ext_of(Path::new(target));
    if e.is_empty() {
        return LinkKind::Doc;
    }
    if DOC_EXT.contains(&e.as_str()) {
        LinkKind::Doc
    } else if IMG_EXT.contains(&e.as_str()) {
        LinkKind::Image
    } else if AUD_EXT.contains(&e.as_str()) {
        LinkKind::Audio
    } else if VID_EXT.contains(&e.as_str()) {
        LinkKind::Video
    } else if e == "pdf" {
        LinkKind::Pdf
    } else if e == "canvas" {
        LinkKind::Canvas
    } else if e == "base" {
        LinkKind::Base
    } else {
        LinkKind::Unsupported
    }
}

fn allowed_ext(kind: LinkKind, ext: &str) -> bool {
    match kind {
        LinkKind::Doc => DOC_EXT.contains(&ext),
        LinkKind::Image => IMG_EXT.contains(&ext),
        LinkKind::Audio => AUD_EXT.contains(&ext),
        LinkKind::Video => VID_EXT.contains(&ext),
        LinkKind::Pdf => ext == "pdf",
        LinkKind::Canvas => ext == "canvas",
        LinkKind::Base => ext == "base",
        LinkKind::Unsupported => false,
    }
}

/// 词法归一（不触盘）：消 `.`/`..`，保留盘符/根。
fn lexical(path: &Path) -> PathBuf {
    let mut out: Vec<Component> = Vec::new();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(out.last(), Some(Component::Normal(_))) {
                    out.pop();
                } else if !matches!(out.last(), Some(Component::RootDir) | Some(Component::Prefix(_))) {
                    out.push(c);
                }
            }
            other => out.push(other),
        }
    }
    let mut p = PathBuf::new();
    for c in out {
        p.push(c.as_os_str());
    }
    p
}

fn norm_cmp(s: &std::ffi::OsStr) -> String {
    s.to_string_lossy().to_lowercase()
}

/// 路径是否在 root 之下（先 canonicalize，失败再词法比较；Windows 不区分大小写）。
pub fn within(root: &Path, path: &Path) -> bool {
    let (r, p) = match (root.canonicalize(), path.canonicalize()) {
        (Ok(r), Ok(p)) => (r, p),
        _ => (lexical(root), lexical(path)),
    };
    let rc: Vec<_> = r.components().collect();
    let pc: Vec<_> = p.components().collect();
    if pc.len() < rc.len() {
        return false;
    }
    rc.iter().zip(pc.iter()).all(|(a, b)| norm_cmp(a.as_os_str()) == norm_cmp(b.as_os_str()))
}

fn is_hidden_dir(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "target" | "dist" | "__pycache__" | "venv" | ".venv")
}

pub struct VaultIndex {
    pub root: PathBuf,
    pub files: Vec<PathBuf>,
}

impl VaultIndex {
    pub fn build(root: &Path) -> Self {
        let mut files = Vec::new();
        let mut stack = vec![root.to_path_buf()];
        while let Some(dir) = stack.pop() {
            if files.len() >= 100_000 {
                break;
            }
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            for e in rd.flatten() {
                let Ok(ft) = e.file_type() else { continue };
                if ft.is_symlink() {
                    continue;
                }
                let p = e.path();
                if ft.is_dir() {
                    if let Some(n) = p.file_name().and_then(|x| x.to_str()) {
                        if is_hidden_dir(n) {
                            continue;
                        }
                    }
                    stack.push(p);
                } else if ft.is_file() {
                    let ext = ext_of(&p);
                    if DOC_EXT.contains(&ext.as_str())
                        || IMG_EXT.contains(&ext.as_str())
                        || AUD_EXT.contains(&ext.as_str())
                        || VID_EXT.contains(&ext.as_str())
                        || matches!(ext.as_str(), "pdf" | "canvas" | "base")
                    {
                        files.push(p);
                    }
                }
            }
        }
        Self { root: root.to_path_buf(), files }
    }

    fn unique(&self, target: &str) -> Vec<PathBuf> {
        let name = target.rsplit(['/', '\\']).next().unwrap_or(target);
        let want_ext = !ext_of(Path::new(name)).is_empty();
        let lower = name.to_lowercase();
        self.files
            .iter()
            .filter(|p| {
                let bn = p.file_name().and_then(|x| x.to_str()).unwrap_or("");
                if want_ext {
                    bn.to_lowercase() == lower
                } else {
                    // 无扩展名目标只按笔记 stem 匹配；资源必须带扩展名（§5.3）
                    let ext = ext_of(p);
                    if !DOC_EXT.contains(&ext.as_str()) {
                        return false;
                    }
                    let stem = p.file_stem().and_then(|x| x.to_str()).unwrap_or("");
                    stem.to_lowercase() == lower
                }
            })
            .cloned()
            .collect()
    }
}

fn rel_len(root: &Path, p: &Path) -> usize {
    p.strip_prefix(root).map(|x| x.components().count()).unwrap_or(usize::MAX)
}

fn pick_hit(hits: &[PathBuf], base: &Path, root: &Path) -> PathBuf {
    if let Some(h) = hits.iter().find(|p| p.parent() == Some(base)) {
        return h.clone();
    }
    if let Some(h) = hits.iter().find(|p| within(base, p)) {
        return h.clone();
    }
    let mut sorted = hits.to_vec();
    sorted.sort_by(|a, b| rel_len(root, a).cmp(&rel_len(root, b)).then_with(|| a.cmp(b)));
    sorted.into_iter().next().unwrap_or_else(|| hits[0].clone())
}

/// 候选扩展名：无扩展名时依次尝试 .md/.markdown/.txt（§5.3）。
fn with_doc_variants(p: PathBuf) -> Vec<PathBuf> {
    if !ext_of(&p).is_empty() {
        return vec![p];
    }
    let mut out = Vec::with_capacity(4);
    out.push(p.clone());
    for ext in DOC_EXT {
        out.push(PathBuf::from(format!("{}.{}", p.to_string_lossy(), ext)));
    }
    out
}

fn find_file(cands: &[PathBuf], kind: LinkKind) -> Option<PathBuf> {
    cands.iter().find(|p| p.is_file() && allowed_ext(kind, &ext_of(p))).cloned()
}

/// 解析一个 Wiki 目标。`vault_root` 必须已经由调用方确认当前文档在其下；
/// 单文件模式传 None。`prefer_base` 供标准 Markdown 链接「文档目录优先」。
pub fn resolve(
    doc_path: &Path,
    vault_root: Option<&Path>,
    target: &str,
    mode: LinkMode,
    index: Option<&VaultIndex>,
    prefer_base: bool,
) -> ResolvedLink {
    let kind = classify(target);
    if kind == LinkKind::Unsupported {
        return fail("unsupported", kind);
    }
    if target.trim().is_empty() {
        return ok(doc_path, LinkKind::Doc, false);
    }
    let t0 = target.trim();
    // 协议 / UNC / 协议相对 / 盘符 / NUL 一律拒绝（Wiki 目标不是 URL）
    if t0.contains('\0')
        || t0.starts_with("//")
        || t0.starts_with("\\\\")
        || t0.as_bytes().get(1) == Some(&b':')
        || t0.contains("://")
    {
        return fail("outside", kind);
    }
    let clean = t0.split('#').next().unwrap_or(t0).replace('\\', "/");
    if clean.is_empty() {
        return ok(doc_path, LinkKind::Doc, false);
    }
    let rel = clean.starts_with("./") || clean.starts_with("../");
    let abs = clean.starts_with('/');
    let base = doc_path.parent().unwrap_or(Path::new("."));

    // 单文件模式：笔记嵌入只允许文档目录内；笔记链接/资源允许上探。
    if vault_root.is_none() {
        let strip = clean.trim_start_matches('/');
        let joined = if abs { base.join(strip) } else { base.join(&clean) };
        if mode == LinkMode::Embed && kind == LinkKind::Doc && !within(base, &joined) {
            return fail("outside", kind);
        }
        for c in with_doc_variants(lexical(&joined)) {
            if let Some(f) = find_file(std::slice::from_ref(&c), kind) {
                return ok(&f, kind, false);
            }
        }
        return fail("missing", kind);
    }

    let root = vault_root.unwrap();
    let root_join = |s: &str| lexical(&root.join(s.trim_start_matches(['/', '\\'])));
    let base_join = |s: &str| lexical(&base.join(s));

    let mut candidates: Vec<PathBuf> = Vec::new();
    if abs {
        candidates.extend(with_doc_variants(root_join(&clean)));
    } else if rel {
        candidates.extend(with_doc_variants(base_join(&clean)));
    } else if clean.contains('/') {
        if prefer_base {
            candidates.extend(with_doc_variants(base_join(&clean)));
            candidates.extend(with_doc_variants(root_join(&clean)));
        } else {
            candidates.extend(with_doc_variants(root_join(&clean)));
            candidates.extend(with_doc_variants(base_join(&clean)));
        }
    } else {
        // 裸名：全库唯一名优先；标准链接保持文档目录优先
        let hits = index.map(|ix| ix.unique(&clean)).unwrap_or_default();
        if !prefer_base && hits.len() == 1 {
            let hit = &hits[0];
            if within(root, hit) && allowed_ext(kind, &ext_of(hit)) {
                return ok(hit, kind, false);
            }
        }
        if !prefer_base && hits.len() > 1 {
            let chosen = pick_hit(&hits, base, root);
            if within(root, &chosen) && allowed_ext(kind, &ext_of(&chosen)) {
                return ok(&chosen, kind, true);
            }
        }
        if prefer_base {
            candidates.extend(with_doc_variants(base_join(&clean)));
            candidates.extend(with_doc_variants(root_join(&clean)));
        } else {
            candidates.extend(with_doc_variants(root_join(&clean)));
            candidates.extend(with_doc_variants(base_join(&clean)));
        }
    }

    for c in &candidates {
        if !within(root, c) {
            continue;
        }
        if let Some(f) = find_file(std::slice::from_ref(c), kind) {
            return ok(&f, kind, false);
        }
    }
    // 无前缀目标的唯一名兜底（标准 Markdown 链接「文档目录优先、vault 回退」也走这里）
    if !abs && !rel {
        if let Some(ix) = index {
            let hits = ix.unique(&clean);
            if hits.len() == 1 && within(root, &hits[0]) && allowed_ext(kind, &ext_of(&hits[0])) {
                return ok(&hits[0], kind, false);
            }
            if hits.len() > 1 {
                let chosen = pick_hit(&hits, base, root);
                if within(root, &chosen) && allowed_ext(kind, &ext_of(&chosen)) {
                    return ok(&chosen, kind, true);
                }
            }
        }
    }
    // 绝对/相对路径越界 vs 不存在
    let probe = if abs { root_join(&clean) } else { base_join(&clean) };
    if !within(root, &probe) {
        fail("outside", kind)
    } else {
        fail("missing", kind)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("folio-ow-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn write(p: &Path, s: &str) {
        if let Some(d) = p.parent() {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(p, s).unwrap();
    }

    #[test]
    fn classify_extensions() {
        assert_eq!(classify("a.md"), LinkKind::Doc);
        assert_eq!(classify("a"), LinkKind::Doc);
        assert_eq!(classify("a.PNG"), LinkKind::Image);
        assert_eq!(classify("a.webm"), LinkKind::Video);
        assert_eq!(classify("a.pdf"), LinkKind::Pdf);
        assert_eq!(classify("a.canvas"), LinkKind::Canvas);
        assert_eq!(classify("a.exe"), LinkKind::Unsupported);
    }

    #[test]
    fn vault_unique_and_precise_resolution() {
        let root = tmp("vault");
        write(&root.join("Note A.md"), "# A");
        write(&root.join("sub/Note B.md"), "# B");
        write(&root.join("assets/pic.png"), "png");
        write(&root.join("sub/assets/pic.png"), "png2");
        let doc = root.join("sub/Note B.md");
        let ix = VaultIndex::build(&root);

        let a = resolve(&doc, Some(&root), "Note A", LinkMode::Link, Some(&ix), false);
        assert_eq!(a.status, "ok");
        assert!(a.path.as_ref().unwrap().ends_with("Note A.md"));

        let img = resolve(&doc, Some(&root), "assets/pic.png", LinkMode::Embed, Some(&ix), false);
        assert_eq!(img.status, "ok");
        assert_eq!(img.kind, LinkKind::Image);
        // 带目录段的目标按精确 vault 路径优先（§5.2）；当前目录同名副本只在唯一名兜底时参与歧义裁决
        assert!(img.path.as_ref().unwrap().replace('\\', "/").ends_with("assets/pic.png"));
        assert!(!img.path.as_ref().unwrap().replace('\\', "/").ends_with("sub/assets/pic.png"));

        // 裸文件名重名：当前文档目录子树优先，且标记 ambiguous
        let dup = resolve(&doc, Some(&root), "pic.png", LinkMode::Embed, Some(&ix), false);
        assert_eq!(dup.status, "ok");
        assert!(dup.ambiguous);
        assert!(dup.path.as_ref().unwrap().replace('\\', "/").ends_with("sub/assets/pic.png"));

        let miss = resolve(&doc, Some(&root), "Nope", LinkMode::Link, Some(&ix), false);
        assert_eq!(miss.status, "missing");
    }

    #[test]
    fn rejects_escaping_schemes_and_unc() {
        let root = tmp("safe");
        let doc = root.join("a.md");
        write(&doc, "#");
        let ix = VaultIndex::build(&root);
        for t in ["../x.md", "https://x/y.md", "//evil/x.png", "\\\\evil\\x.png", "C:\\x.md"] {
            let r = resolve(&doc, Some(&root), t, LinkMode::Link, Some(&ix), false);
            assert_ne!(r.status, "ok", "{t}");
        }
    }

    #[test]
    fn single_file_embed_boundary_but_link_allows_parent() {
        let root = tmp("single");
        write(&root.join("Note.md"), "#");
        let doc = root.join("sub/doc.md");
        write(&doc, "#");
        let embed = resolve(&doc, None, "../Note", LinkMode::Embed, None, false);
        assert_eq!(embed.status, "outside");
        let link = resolve(&doc, None, "../Note", LinkMode::Link, None, false);
        assert_eq!(link.status, "ok");
        assert_eq!(link.kind, LinkKind::Doc);
    }
}
