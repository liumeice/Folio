//! 术语表：纯文本 `原文=译文`，CSV/JSON 导入导出，导入合并、导入优先。

use crate::GlossaryEntry;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlossaryImportResult {
    pub text: String,
    pub imported: usize,
    pub updated: usize,
    pub invalid: usize,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct ParsedGlossary {
    pub entries: Vec<GlossaryEntry>,
    pub invalid: usize,
    pub warnings: Vec<String>,
}

/// 解析纯文本：每行 `原文=译文` 或 `原文 => 译文`；忽略空行与以 # 开头的注释。
pub fn parse_text(text: &str) -> ParsedGlossary {
    let mut entries = Vec::new();
    let mut invalid = 0usize;
    let mut warnings = Vec::new();
    for (idx, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let split = line.find("=>").map(|p| (p, 2)).or_else(|| line.find('=').map(|p| (p, 1)));
        match split {
            Some((p, n)) => {
                let source = line[..p].trim();
                let target = line[p + n..].trim();
                if source.is_empty() || target.is_empty() {
                    invalid += 1;
                    warnings.push(format!("line {}: empty source or target", idx + 1));
                } else if source == target {
                    // 原文=译文 是合法条目（专有名词不翻译）
                    entries.push(GlossaryEntry { source: source.into(), target: target.into() });
                } else {
                    entries.push(GlossaryEntry { source: source.into(), target: target.into() });
                }
            }
            None => {
                invalid += 1;
                warnings.push(format!("line {}: missing '='", idx + 1));
            }
        }
    }
    ParsedGlossary { entries, invalid, warnings }
}

pub fn to_text(entries: &[GlossaryEntry]) -> String {
    let mut out = String::new();
    for e in entries {
        out.push_str(&e.source);
        out.push('=');
        out.push_str(&e.target);
        out.push('\n');
    }
    out
}

/// 解析 CSV（首行 `source,target`；支持双引号、字段内逗号与换行、UTF-8 BOM）。
pub fn parse_csv(text: &str) -> ParsedGlossary {
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let rows = csv_rows(text);
    let mut entries = Vec::new();
    let mut invalid = 0usize;
    let mut warnings = Vec::new();
    let mut start = 0usize;
    if let Some(first) = rows.first() {
        if first.len() >= 2
            && first[0].trim().eq_ignore_ascii_case("source")
            && first[1].trim().eq_ignore_ascii_case("target")
        {
            start = 1;
        }
    }
    for (i, row) in rows.iter().enumerate().skip(start) {
        if row.iter().all(|c| c.trim().is_empty()) {
            continue;
        }
        if row.len() < 2 {
            invalid += 1;
            warnings.push(format!("row {}: expected 2 columns", i + 1));
            continue;
        }
        let source = row[0].trim();
        let target = row[1].trim();
        if source.is_empty() || target.is_empty() {
            invalid += 1;
            warnings.push(format!("row {}: empty source or target", i + 1));
        } else {
            entries.push(GlossaryEntry { source: source.into(), target: target.into() });
        }
    }
    ParsedGlossary { entries, invalid, warnings }
}

fn csv_rows(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if in_quotes => {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            }
            '"' if !in_quotes => in_quotes = true,
            ',' if !in_quotes => {
                row.push(std::mem::take(&mut field));
            }
            '\r' if !in_quotes => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
            }
            '\n' if !in_quotes => {
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
            }
            _ => field.push(c),
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows
}

/// 解析 JSON：`[{"source":"…","target":"…"}]`。
pub fn parse_json(text: &str) -> ParsedGlossary {
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let value: serde_json::Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(e) => {
            return ParsedGlossary { entries: Vec::new(), invalid: 1, warnings: vec![format!("invalid json: {e}")] }
        }
    };
    let arr = match value.as_array() {
        Some(a) => a,
        None => {
            return ParsedGlossary {
                entries: Vec::new(),
                invalid: 1,
                warnings: vec!["json root must be an array".into()],
            }
        }
    };
    let mut entries = Vec::new();
    let mut invalid = 0usize;
    let mut warnings = Vec::new();
    for (i, v) in arr.iter().enumerate() {
        let source = v.get("source").and_then(|x| x.as_str()).unwrap_or("").trim();
        let target = v.get("target").and_then(|x| x.as_str()).unwrap_or("").trim();
        if source.is_empty() || target.is_empty() {
            invalid += 1;
            warnings.push(format!("item {}: empty source or target", i + 1));
        } else {
            entries.push(GlossaryEntry { source: source.into(), target: target.into() });
        }
    }
    ParsedGlossary { entries, invalid, warnings }
}

/// 自动识别 CSV / JSON；无法识别时按纯文本。
pub fn parse_import(text: &str, file_name: Option<&str>) -> ParsedGlossary {
    let lower = file_name.unwrap_or("").to_ascii_lowercase();
    let trimmed = text.trim_start_matches('\u{FEFF}').trim_start();
    if lower.ends_with(".json") || trimmed.starts_with('[') {
        parse_json(text)
    } else if lower.ends_with(".csv") || trimmed.starts_with("source,") || trimmed.starts_with("source\t") {
        parse_csv(text)
    } else {
        parse_text(text)
    }
}

/// 合并：同一 source 以导入文件为准，新条目追加；导入不删除现有条目。
pub fn merge(current_text: &str, imported: &[GlossaryEntry]) -> GlossaryImportResult {
    let mut map: BTreeMap<String, GlossaryEntry> = BTreeMap::new();
    for e in parse_text(current_text).entries {
        map.insert(e.source.clone(), e);
    }
    let mut updated = 0usize;
    let mut imported_n = 0usize;
    for e in imported {
        if map.insert(e.source.clone(), e.clone()).is_some() {
            updated += 1;
        } else {
            imported_n += 1;
        }
    }
    let entries: Vec<GlossaryEntry> = map.into_values().collect();
    GlossaryImportResult { text: to_text(&entries), imported: imported_n, updated, invalid: 0, warnings: Vec::new() }
}

/// 导入并合并：返回合并后的文本与统计。全部非法时不修改现有文本。
pub fn import_and_merge(current_text: &str, raw: &str, file_name: Option<&str>) -> crate::Result<GlossaryImportResult> {
    let parsed = parse_import(raw, file_name);
    if parsed.entries.is_empty() && parsed.invalid > 0 {
        return Err(crate::TranslationError::new(
            "GLOSSARY_IMPORT_FAILED",
            format!("no valid glossary entries: {}", parsed.warnings.join("; ")),
        ));
    }
    let mut merged = merge(current_text, &parsed.entries);
    merged.invalid = parsed.invalid;
    merged.warnings = parsed.warnings;
    Ok(merged)
}

pub fn export_csv(entries: &[GlossaryEntry]) -> String {
    let mut out = String::from("source,target\n");
    for e in entries {
        out.push_str(&csv_escape(&e.source));
        out.push(',');
        out.push_str(&csv_escape(&e.target));
        out.push('\n');
    }
    out
}

pub fn export_json(entries: &[GlossaryEntry]) -> String {
    serde_json::to_string_pretty(entries).unwrap_or_else(|_| "[]".into())
}

fn csv_escape(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_roundtrip_and_comments() {
        let p = parse_text("# comment\nFolio=Folio\nMarkdown=Markdown\nbad line\n");
        assert_eq!(p.entries.len(), 2);
        assert_eq!(p.invalid, 1);
        assert_eq!(to_text(&p.entries), "Folio=Folio\nMarkdown=Markdown\n");
    }

    #[test]
    fn csv_with_quotes_and_bom() {
        let p = parse_csv("\u{FEFF}source,target\n\"a,b\",\"c\"\"d\"\n\nx,y\n");
        assert_eq!(p.entries.len(), 2);
        assert_eq!(p.entries[0].source, "a,b");
        assert_eq!(p.entries[0].target, "c\"d");
    }

    #[test]
    fn json_import() {
        let p = parse_json(r#"[{"source":"a","target":"b"},{"source":"","target":"x"}]"#);
        assert_eq!(p.entries.len(), 1);
        assert_eq!(p.invalid, 1);
    }

    #[test]
    fn merge_import_wins() {
        let r = import_and_merge("a=1\nb=2\n", "a=9\nc=3\n", None).unwrap();
        assert_eq!(r.updated, 1);
        assert_eq!(r.imported, 1);
        let p = parse_text(&r.text);
        assert_eq!(p.entries.len(), 3);
        assert_eq!(p.entries.iter().find(|e| e.source == "a").unwrap().target, "9");
    }

    #[test]
    fn all_invalid_keeps_original() {
        let e = import_and_merge("a=1\n", "bad\nworse\n", Some("x.csv")).unwrap_err();
        assert_eq!(e.code, "GLOSSARY_IMPORT_FAILED");
    }

    #[test]
    fn exports_csv_and_json() {
        let e = vec![GlossaryEntry { source: "a,b".into(), target: "c".into() }];
        assert!(export_csv(&e).starts_with("source,target\n\"a,b\",c\n"));
        assert!(export_json(&e).contains("\"source\": \"a,b\""));
    }
}
