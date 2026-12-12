//! 输出命名、冲突矩阵与 Windows 路径细节（§8）。

use crate::{Result, TranslationError};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum OutputMode {
    #[default]
    SameDir,
    OtherDir,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ConflictPolicy {
    #[default]
    Number,
    Ask,
    Overwrite,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConflictAction {
    None,
    Number,
    Overwrite,
    Skip,
    Ask,
}

#[derive(Clone, Debug)]
pub struct LangInfo {
    pub tag: &'static str,
    pub native: &'static str,
    pub english: &'static str,
}

pub const LANGS: [LangInfo; 20] = [
    LangInfo { tag: "en", native: "English", english: "English" },
    LangInfo { tag: "zh-CN", native: "简体中文", english: "Chinese (Simplified)" },
    LangInfo { tag: "zh-TW", native: "繁體中文", english: "Chinese (Traditional)" },
    LangInfo { tag: "ja", native: "日本語", english: "Japanese" },
    LangInfo { tag: "ko", native: "한국어", english: "Korean" },
    LangInfo { tag: "de", native: "Deutsch", english: "German" },
    LangInfo { tag: "fr", native: "Français", english: "French" },
    LangInfo { tag: "es", native: "Español", english: "Spanish" },
    LangInfo { tag: "pt", native: "Português", english: "Portuguese" },
    LangInfo { tag: "ru", native: "Русский", english: "Russian" },
    LangInfo { tag: "it", native: "Italiano", english: "Italian" },
    LangInfo { tag: "ar", native: "العربية", english: "Arabic" },
    LangInfo { tag: "hi", native: "हिन्दी", english: "Hindi" },
    LangInfo { tag: "th", native: "ไทย", english: "Thai" },
    LangInfo { tag: "vi", native: "Tiếng Việt", english: "Vietnamese" },
    LangInfo { tag: "id", native: "Bahasa Indonesia", english: "Indonesian" },
    LangInfo { tag: "tr", native: "Türkçe", english: "Turkish" },
    LangInfo { tag: "nl", native: "Nederlands", english: "Dutch" },
    LangInfo { tag: "pl", native: "Polski", english: "Polish" },
    LangInfo { tag: "uk", native: "Українська", english: "Ukrainian" },
];

pub fn lang_info(tag: &str) -> Option<&'static LangInfo> {
    LANGS.iter().find(|l| l.tag.eq_ignore_ascii_case(tag))
}

pub fn is_supported_lang(tag: &str) -> bool {
    lang_info(tag).is_some()
}

pub fn lang_label(tag: &str, style: &str) -> String {
    let info = lang_info(tag);
    match style {
        "none" => String::new(),
        "name" => info.map(|l| l.native.to_string()).unwrap_or_else(|| tag.to_string()),
        _ => info.map(|l| l.tag.to_string()).unwrap_or_else(|| tag.to_string()),
    }
}

/// Windows 文件名安全化：移除非法字符、控制字符、结尾空格与点。
pub fn sanitize_component(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for ch in name.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    while out.ends_with([' ', '.']) {
        out.pop();
    }
    if out.is_empty() {
        out.push('_');
    }
    out
}

fn is_reserved(stem: &str) -> bool {
    let up = stem.to_ascii_uppercase();
    matches!(
        up.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn safe_stem(stem: &str) -> String {
    let mut s = sanitize_component(stem);
    if is_reserved(&s) {
        s.push('_');
    }
    // 主体超过 200 字符时截短，给语言标签和扩展名留余量
    let mut out = String::new();
    for ch in s.chars().take(200) {
        out.push(ch);
    }
    out
}

/// 完整路径（Windows 按 UTF-16 计）是否超过 260。
pub fn path_too_long(path: &Path) -> bool {
    path.as_os_str().to_string_lossy().encode_utf16().count() > 260
}

/// 去掉主干末尾已有的语言后缀（标签或本地语言名），只去一层。
/// 例：`install.zh-CN` → `install`；`install.简体中文` → `install`。
fn strip_lang_suffix(stem: &str) -> &str {
    let lower = stem.to_ascii_lowercase();
    for lang in &LANGS {
        for label in [lang.tag, lang.native] {
            let needle = format!(".{label}");
            let needle_lower = needle.to_ascii_lowercase();
            if lower.len() > needle_lower.len() && lower.ends_with(&needle_lower) {
                let cut = stem.len() - needle.len();
                if stem.is_char_boundary(cut) {
                    return &stem[..cut];
                }
            }
        }
    }
    stem
}

/// 计算基准输出路径（不含冲突编号）。
pub fn output_path(
    source: &Path,
    target_lang: &str,
    suffix_style: &str,
    mode: OutputMode,
    output_dir: Option<&Path>,
    preserve_structure: bool,
    source_root: Option<&Path>,
) -> Result<PathBuf> {
    if !is_supported_lang(target_lang) {
        return Err(TranslationError::new("UNSUPPORTED_LANG", format!("unsupported target language: {target_lang}")));
    }
    let ext = source
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .ok_or_else(|| TranslationError::new("INVALID_CONFIG", "source has no extension"))?;
    if ext != "md" && ext != "markdown" {
        return Err(TranslationError::new("INVALID_CONFIG", format!("unsupported source extension: {ext}")));
    }
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| TranslationError::new("INVALID_CONFIG", "source has no file stem"))?;
    // 「无」= 输出文件名与原文完全一致（不改语言后缀、不截断原名）；只允许另存到不同目录。
    let file_name = if suffix_style == "none" {
        source
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| TranslationError::new("INVALID_CONFIG", "source has no file name"))?
            .to_string()
    } else {
        let label = lang_label(target_lang, suffix_style);
        format!("{}.{}.{}", safe_stem(strip_lang_suffix(stem)), sanitize_component(&label), ext)
    };

    let dir = match mode {
        OutputMode::SameDir => source.parent().map(Path::to_path_buf).unwrap_or_default(),
        OutputMode::OtherDir => {
            let root = output_dir
                .ok_or_else(|| TranslationError::new("OUTPUT_DIR_UNAVAILABLE", "output directory is empty"))?;
            if preserve_structure {
                let rel = source_root
                    .and_then(|r| source.parent().and_then(|p| p.strip_prefix(r).ok()))
                    .unwrap_or_else(|| Path::new(""));
                if rel.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
                    return Err(TranslationError::new("OUTPUT_DIR_UNAVAILABLE", "source is outside output root"));
                }
                root.join(rel)
            } else {
                root.to_path_buf()
            }
        }
    };
    let path = dir.join(file_name);
    // 「无」不能落回源文件本身：同目录（或把输出目录选成源目录）时必须由 UI 改回语言标签；
    // 这里再兜一层，避免任何调用方绕过前端把原文覆盖掉。
    if suffix_style == "none" && same_path(&path, source) {
        return Err(TranslationError::new("INVALID_CONFIG", "suffix style 'none' would overwrite the source file"));
    }
    if path_too_long(&path) {
        return Err(TranslationError::new(
            "OUTPUT_PATH_TOO_LONG",
            format!("output path exceeds 260 characters: {}", path.display()),
        ));
    }
    Ok(path)
}

/// 文件是否已带目标语言后缀（批量排除用）。
pub fn has_lang_suffix(path: &Path, target_lang: &str) -> bool {
    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { return false };
    let lower = stem.to_ascii_lowercase();
    let tag = target_lang.to_ascii_lowercase();
    let native = lang_info(target_lang).map(|l| l.native.to_string()).unwrap_or_default();
    lower.ends_with(&format!(".{tag}")) || (!native.is_empty() && stem.ends_with(&format!(".{native}")))
}

/// 在 `base` 基础上找一个不存在的编号名：`stem.lang (2).md`。
pub fn numbered_path(base: &Path) -> PathBuf {
    if !base.exists() {
        return base.to_path_buf();
    }
    let parent = base.parent().unwrap_or_else(|| Path::new(""));
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    // file_stem 会把 `guide.en` 当成 stem；编号应插在语言标签后、扩展名前。
    let ext = base.extension().and_then(|s| s.to_str()).unwrap_or("md");
    for n in 2..10_000u32 {
        let name = format!("{stem} ({n}).{ext}");
        let p = parent.join(name);
        if !p.exists() {
            return p;
        }
    }
    base.to_path_buf()
}

/// 解析冲突。`decision` 是 batch/单文档预检的结果（overwrite/number/skip）。
pub fn resolve_conflict(
    base: &Path,
    policy: ConflictPolicy,
    batch: bool,
    decision: Option<&str>,
) -> Result<(PathBuf, ConflictAction)> {
    if !base.exists() {
        return Ok((base.to_path_buf(), ConflictAction::None));
    }
    // 批量预检给出了明确选择时优先遵循；没有决定时仍按用户配置的策略处理。
    // 不能默认 skip，否则「冲突时覆盖 / 自动编号」在文件夹模式下会被静默跳过。
    if batch {
        match decision {
            Some("overwrite") => return Ok((base.to_path_buf(), ConflictAction::Overwrite)),
            Some("number") => return Ok((numbered_path(base), ConflictAction::Number)),
            Some("skip") => return Ok((base.to_path_buf(), ConflictAction::Skip)),
            _ => {}
        }
    }
    match policy {
        ConflictPolicy::Number => Ok((numbered_path(base), ConflictAction::Number)),
        ConflictPolicy::Overwrite => Ok((base.to_path_buf(), ConflictAction::Overwrite)),
        ConflictPolicy::Ask => match decision.unwrap_or("ask") {
            "overwrite" => Ok((base.to_path_buf(), ConflictAction::Overwrite)),
            "number" => Ok((numbered_path(base), ConflictAction::Number)),
            "skip" => Ok((base.to_path_buf(), ConflictAction::Skip)),
            _ => Ok((base.to_path_buf(), ConflictAction::Ask)),
        },
    }
}

/// 输出文件是否等于源文件（命名规则理论上不会，但仍兜底）。
pub fn same_path(a: &Path, b: &Path) -> bool {
    // 统一分隔符、去 \\?\ 前缀与尾部分隔符，避免同一路径因写法不同而漏判。
    let norm = |p: &Path| {
        let raw = p.to_string_lossy();
        let s = raw.strip_prefix(r"\\?\").unwrap_or(raw.as_ref());
        s.replace('/', "\\").trim_end_matches('\\').to_lowercase()
    };
    norm(a) == norm(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_name_is_stem_tag_ext() {
        let p = output_path(Path::new("D:/docs/guide.md"), "en", "tag", OutputMode::SameDir, None, true, None).unwrap();
        assert_eq!(p, PathBuf::from("D:/docs/guide.en.md"));
    }

    #[test]
    fn replaces_existing_language_suffix() {
        let name = |src: &str, lang: &str, style: &str| {
            output_path(Path::new(src), lang, style, OutputMode::SameDir, None, true, None)
                .unwrap()
                .file_name()
                .unwrap()
                .to_string_lossy()
                .to_string()
        };
        assert_eq!(name("D:/docs/install.zh-CN.md", "en", "tag"), "install.en.md");
        assert_eq!(name("D:/docs/install.zh-cn.md", "ja", "tag"), "install.ja.md");
        assert_eq!(name("D:/docs/install.简体中文.md", "ja", "name"), "install.日本語.md");
        assert_eq!(name("D:/docs/install.zh-CN.en.md", "ja", "tag"), "install.zh-CN.ja.md");
        assert_eq!(name("D:/docs/install.md", "en", "tag"), "install.en.md");
        // 没有点分隔的语言标记、或整个主干就是语言名时，不当作后缀。
        assert_eq!(name("D:/docs/what-is-en.md", "ja", "tag"), "what-is-en.ja.md");
        assert_eq!(name("D:/docs/en.md", "ja", "tag"), "en.ja.md");
    }

    #[test]
    fn none_style_keeps_original_file_name() {
        let p = output_path(
            Path::new("D:/docs/install.zh-CN.en.md"),
            "ja",
            "none",
            OutputMode::OtherDir,
            Some(Path::new("E:/out")),
            true,
            Some(Path::new("D:/docs")),
        )
        .unwrap();
        assert_eq!(p, PathBuf::from("E:/out/install.zh-CN.en.md"));
    }

    #[test]
    fn none_style_refuses_to_overwrite_source() {
        // 同目录：文件名一模一样，等于覆盖原文，必须拒绝。
        let err = output_path(Path::new("D:/docs/guide.md"), "en", "none", OutputMode::SameDir, None, true, None)
            .unwrap_err();
        assert_eq!(err.code, "INVALID_CONFIG");
        // 其它目录但选成了源目录，同样拒绝。
        let err = output_path(
            Path::new("D:/docs/guide.md"),
            "en",
            "none",
            OutputMode::OtherDir,
            Some(Path::new("D:/docs")),
            true,
            Some(Path::new("D:/docs")),
        )
        .unwrap_err();
        assert_eq!(err.code, "INVALID_CONFIG");
    }

    #[test]
    fn display_name_style() {
        let p =
            output_path(Path::new("D:/docs/guide.md"), "zh-CN", "name", OutputMode::SameDir, None, true, None).unwrap();
        assert_eq!(p.file_name().unwrap().to_string_lossy(), "guide.简体中文.md");
    }

    #[test]
    fn other_dir_preserves_relative_structure() {
        let p = output_path(
            Path::new("D:/docs/a/b/guide.md"),
            "ja",
            "tag",
            OutputMode::OtherDir,
            Some(Path::new("E:/out")),
            true,
            Some(Path::new("D:/docs")),
        )
        .unwrap();
        assert_eq!(p, PathBuf::from("E:/out/a/b/guide.ja.md"));
    }

    #[test]
    fn reserved_and_invalid_chars_are_sanitized() {
        let p = output_path(Path::new("D:/docs/CON.md"), "en", "tag", OutputMode::SameDir, None, true, None).unwrap();
        assert_eq!(p.file_name().unwrap().to_string_lossy(), "CON_.en.md");
    }

    #[test]
    fn numbered_inserts_before_extension() {
        let dir = std::env::temp_dir().join(format!("folio-tr-naming-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let base = dir.join("guide.en.md");
        std::fs::write(&base, "x").unwrap();
        assert_eq!(numbered_path(&base).file_name().unwrap().to_string_lossy(), "guide.en (2).md");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn conflict_policy_applies_without_batch_decision() {
        let dir = std::env::temp_dir().join(format!("folio-tr-conflict-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let base = dir.join("guide.en.md");
        std::fs::write(&base, "x").unwrap();

        // 文件夹批量：没有预检决定时必须回落到用户选择的策略。
        let (path, action) = resolve_conflict(&base, ConflictPolicy::Overwrite, true, None).unwrap();
        assert_eq!(action, ConflictAction::Overwrite);
        assert_eq!(path, base);

        let (path, action) = resolve_conflict(&base, ConflictPolicy::Number, true, None).unwrap();
        assert_eq!(action, ConflictAction::Number);
        assert_eq!(path.file_name().unwrap().to_string_lossy(), "guide.en (2).md");

        let (_, action) = resolve_conflict(&base, ConflictPolicy::Ask, true, None).unwrap();
        assert_eq!(action, ConflictAction::Ask);

        // 预检里的明确决定仍然优先。
        let (_, action) = resolve_conflict(&base, ConflictPolicy::Overwrite, true, Some("skip")).unwrap();
        assert_eq!(action, ConflictAction::Skip);
        let (_, action) = resolve_conflict(&base, ConflictPolicy::Number, true, Some("overwrite")).unwrap();
        assert_eq!(action, ConflictAction::Overwrite);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn same_path_normalizes_separators_prefix_and_case() {
        assert!(same_path(Path::new(r"\\?\D:\Docs\guide.md"), Path::new("d:/docs/guide.md")));
        assert!(!same_path(Path::new("D:/docs/guide.md"), Path::new("D:/docs/other.md")));
    }

    #[test]
    fn twenty_languages() {
        assert_eq!(LANGS.len(), 20);
        assert!(is_supported_lang("en"));
        assert!(is_supported_lang("zh-TW"));
        assert!(!is_supported_lang("xx"));
    }
}
