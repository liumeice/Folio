//! 质量门禁：结构校验、渲染转义、语言启发式。

use crate::{Result, Segment, TranslatedPiece, TranslatedSegment, TranslationError};
use std::collections::HashMap;

/// 把译文片段按原 segment 的字节区间回写；区间外一个字节都不改。
/// `src` 是原始文本（含 BOM 时 `bom_len=3`），输出不含 BOM。
pub fn apply_translations(
    src: &str,
    bom_len: usize,
    segments: &[Segment],
    translated: &[TranslatedSegment],
) -> Result<String> {
    let mut by_id: HashMap<&str, &TranslatedSegment> = translated.iter().map(|t| (t.id.as_str(), t)).collect();
    let mut pairs: Vec<(&Segment, &TranslatedSegment)> = Vec::new();
    for seg in segments {
        if !seg.has_text() {
            continue;
        }
        let t = by_id
            .remove(seg.id.as_str())
            .ok_or_else(|| TranslationError::new("INVALID_RESPONSE", format!("missing segment {}", seg.id)))?;
        pairs.push((seg, t));
    }
    if !by_id.is_empty() {
        return Err(TranslationError::new(
            "INVALID_RESPONSE",
            format!("unexpected translated segments: {}", by_id.keys().cloned().collect::<Vec<_>>().join(",")),
        ));
    }
    pairs.sort_by_key(|(s, _)| s.range.start);
    let body = src.get(bom_len..).unwrap_or("");
    let mut out = String::with_capacity(body.len() + body.len() / 8);
    let mut cursor = 0usize;
    for (seg, t) in pairs {
        let start = seg.range.start.saturating_sub(bom_len);
        let end = seg.range.end.saturating_sub(bom_len);
        if start > end
            || start < cursor
            || end > body.len()
            || !body.is_char_boundary(start)
            || !body.is_char_boundary(end)
        {
            return Err(TranslationError::new("INVALID_RESPONSE", "segment range out of bounds or overlapping"));
        }
        out.push_str(&body[cursor..start]);
        for p in &t.pieces {
            match p {
                TranslatedPiece::Text { text } => out.push_str(&escape_text(text)),
                TranslatedPiece::Fixed { text } => out.push_str(text),
            }
        }
        cursor = end;
    }
    out.push_str(&body[cursor..]);
    Ok(out)
}

/// 最小 Markdown 转义：防止模型输出新的链接、HTML、强调或代码结构。
pub fn escape_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '`' => out.push_str("\\`"),
            '*' => out.push_str("\\*"),
            '_' => out.push_str("\\_"),
            '[' => out.push_str("\\["),
            ']' => out.push_str("\\]"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StructureCounts {
    pub headings: usize,
    pub fences: usize,
    pub tables: usize,
    pub images: usize,
    pub links: usize,
    pub refs: usize,
    pub front_matter_keys: Vec<String>,
}

pub fn structure_counts(src: &str) -> StructureCounts {
    let mut c = StructureCounts::default();
    let body = src.strip_prefix('\u{FEFF}').unwrap_or(src);
    let mut in_fence: Option<(u8, usize)> = None;
    let mut in_front = false;
    let mut front_done = false;
    for (i, raw) in body.lines().enumerate() {
        let line = raw.trim_end_matches('\r');
        let t = line.trim_start();
        if !front_done && i == 0 && t == "---" {
            in_front = true;
            continue;
        }
        if in_front {
            if t == "---" || t == "..." {
                in_front = false;
                front_done = true;
            } else if let Some(colon) = t.find(':') {
                c.front_matter_keys.push(t[..colon].trim().to_string());
            }
            continue;
        }
        if let Some((ch, n)) = in_fence {
            if t.starts_with(ch as char) {
                let run = t.bytes().take_while(|b| *b == ch).count();
                if run >= n && t[run..].trim().is_empty() {
                    in_fence = None;
                }
            }
            continue;
        }
        let bytes = t.as_bytes();
        if bytes.len() >= 3 && (bytes[0] == b'`' || bytes[0] == b'~') {
            let run = bytes.iter().take_while(|b| **b == bytes[0]).count();
            if run >= 3 {
                c.fences += 1;
                in_fence = Some((bytes[0], run));
                continue;
            }
        }
        if t.starts_with('#') && t.chars().take_while(|x| *x == '#').count() <= 6 {
            c.headings += 1;
        }
        if is_setext_underline(t) {
            c.headings += 1;
        }
        if is_delimiter_row(t) {
            c.tables += 1;
        }
        c.images += count_unescaped(line, "![");
        c.links += count_unescaped(line, "](");
        if t.starts_with('[') && !t.starts_with("[^") && t.contains("]:") {
            c.refs += 1;
        }
    }
    c
}

fn is_setext_underline(t: &str) -> bool {
    let s = t.trim();
    !s.is_empty() && (s.chars().all(|c| c == '=') || s.chars().all(|c| c == '-'))
}

fn is_delimiter_row(t: &str) -> bool {
    if !t.contains('|') {
        return false;
    }
    let cells: Vec<&str> = t.trim_matches('|').split('|').map(str::trim).collect();
    !cells.is_empty()
        && cells.iter().all(|c| {
            let s = c.trim_matches(':');
            !s.is_empty() && s.chars().all(|x| x == '-')
        })
}

fn count_unescaped(hay: &str, needle: &str) -> usize {
    hay.match_indices(needle)
        .filter(|(idx, _)| {
            // 反斜杠转义后的 ]( / ![ 不构成链接或图片
            !hay[..*idx].ends_with('\\')
        })
        .count()
}

/// 对比源文与译文的块级结构。front matter 新增键（翻译元数据）不算变化。
pub fn validate_structure(source: &str, output: &str) -> Result<()> {
    let a = structure_counts(source);
    let b = structure_counts(output);
    if a.headings != b.headings
        || a.fences != b.fences
        || a.tables != b.tables
        || a.images != b.images
        || a.links != b.links
        || a.refs != b.refs
    {
        return Err(TranslationError::new(
            "STRUCTURE_MISMATCH",
            format!(
                "structure changed: headings {}->{}, fences {}->{}, tables {}->{}, images {}->{}, links {}->{}, refs {}->{}",
                a.headings, b.headings, a.fences, b.fences, a.tables, b.tables, a.images, b.images, a.links, b.links, a.refs, b.refs
            ),
        ));
    }
    // 原有 front matter 键必须仍然存在；允许追加翻译元数据
    for key in &a.front_matter_keys {
        if !b.front_matter_keys.iter().any(|k| k == key) {
            return Err(TranslationError::new("STRUCTURE_MISMATCH", format!("front matter key lost: {key}")));
        }
    }
    Ok(())
}

/// 轻量语言启发式：只用于警告，不阻止保存。
#[cfg(test)]
pub fn looks_target_language(text: &str, target: &str) -> bool {
    let mut cjk = 0usize;
    let mut latin = 0usize;
    let mut letters = 0usize;
    for ch in text.chars() {
        if ch.is_alphabetic() {
            letters += 1;
            let u = ch as u32;
            if (0x3040..=0x30FF).contains(&u)
                || (0x3400..=0x4DBF).contains(&u)
                || (0x4E00..=0x9FFF).contains(&u)
                || (0xAC00..=0xD7AF).contains(&u)
            {
                cjk += 1;
            } else if ch.is_ascii_alphabetic() {
                latin += 1;
            }
        }
    }
    if letters < 20 {
        return true; // 样本太小，不下结论
    }
    let cjk_target = target.starts_with("zh") || target == "ja" || target == "ko";
    if cjk_target {
        cjk * 100 / letters >= 20
    } else {
        latin * 100 / letters >= 40 && cjk * 100 / letters <= 30
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::segment::{segment_markdown, SegmentOptions};

    #[test]
    fn apply_identity_keeps_bytes() {
        let src = "# 标题\n\n正文 `代码` 与 [链接](https://a.b)。\n";
        let r = segment_markdown(src, &SegmentOptions::default());
        let translated: Vec<TranslatedSegment> = r
            .segments
            .iter()
            .map(|s| TranslatedSegment {
                id: s.id.clone(),
                pieces: s
                    .pieces
                    .iter()
                    .map(|p| match p.clone() {
                        crate::Piece::Text { text, .. } => TranslatedPiece::Text { text },
                        crate::Piece::Fixed { text, .. } => TranslatedPiece::Fixed { text },
                    })
                    .collect(),
            })
            .collect();
        let out = apply_translations(src, r.bom_len, &r.segments, &translated).unwrap();
        assert_eq!(out, src);
    }

    #[test]
    fn escaping_neutralizes_raw_html_and_links() {
        let out = escape_text("[click](https://evil) <script>");
        assert!(out.contains("\\[click\\]"));
        assert!(!out.contains("<script>"));
        assert_eq!(count_unescaped(&out, "]("), 0);
    }

    #[test]
    fn structure_counts_match_identity() {
        let src = "# H\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n![x](a.png) [y](b)\n";
        assert!(validate_structure(src, src).is_ok());
        assert_eq!(structure_counts(src).headings, 1);
        assert_eq!(structure_counts(src).tables, 1);
        assert_eq!(structure_counts(src).images, 1);
        assert_eq!(structure_counts(src).links, 2);
    }

    #[test]
    fn added_heading_is_rejected() {
        let src = "# H\n\n正文\n";
        let out = "# H\n\n# 新增\n\n正文\n";
        assert_eq!(validate_structure(src, out).unwrap_err().code, "STRUCTURE_MISMATCH");
    }

    #[test]
    fn language_heuristic() {
        assert!(!looks_target_language("这是一个中文段落，包含足够多的汉字用于检测语言。", "en"));
        assert!(looks_target_language("This is an English paragraph with enough letters to detect.", "en"));
        assert!(looks_target_language("这是一个中文段落，包含足够多的汉字用于检测语言。", "zh-CN"));
    }
}
