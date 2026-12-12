//! LLM / Ollama 共用提示词与占位符协议（§5.1.7 / §6.3 / §6.5）。

use crate::{Piece, Segment, TranslateChunk, TranslatedPiece, TranslationError};
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Clone, Debug)]
pub struct RenderedSegment {
    pub id: String,
    pub text: String,
    pub fixed: Vec<(String, String)>,
}

#[derive(Clone, Debug)]
pub struct RenderedChunk {
    pub segments: Vec<RenderedSegment>,
    pub nonce: String,
}

pub fn new_nonce() -> String {
    use rand::Rng;
    let mut rng = rand::rng();
    (0..8).map(|_| format!("{:x}", rng.random_range(0..16))).collect()
}

pub fn render_chunk(chunk: &TranslateChunk) -> RenderedChunk {
    let nonce = new_nonce();
    let mut counter = 0usize;
    let mut segments = Vec::new();
    for seg in &chunk.segments {
        let mut text = String::new();
        let mut fixed = Vec::new();
        for p in &seg.pieces {
            match p {
                Piece::Text { text: t, .. } => text.push_str(t),
                Piece::Fixed { text: t, .. } => {
                    counter += 1;
                    let token = format!("⟦{nonce}:{counter}⟧");
                    fixed.push((token.clone(), t.clone()));
                    text.push_str(&token);
                }
            }
        }
        if !chunk.glossary.is_empty() {
            protect_rendered_glossary(&mut text, &mut fixed, &chunk.glossary, &nonce, &mut counter);
        }
        segments.push(RenderedSegment { id: seg.id.clone(), text, fixed });
    }
    RenderedChunk { segments, nonce }
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// 从 `start` 匹配术语；允许术语中的 ASCII 标点前带一个 Markdown 转义反斜杠。
fn term_match_end(text: &str, start: usize, term: &str) -> Option<usize> {
    let mut idx = start;
    for tc in term.chars() {
        let rest = text.get(idx..)?;
        let mut chars = rest.chars();
        let c = chars.next()?;
        if c == '\\' {
            if let Some(next) = chars.next() {
                if next == tc && tc.is_ascii_punctuation() {
                    idx += 1 + next.len_utf8();
                    continue;
                }
            }
        }
        if c != tc {
            return None;
        }
        idx += c.len_utf8();
    }
    Some(idx)
}

fn term_boundary_ok(text: &str, start: usize, end: usize, term: &str) -> bool {
    let starts_word = term.chars().next().map(is_word_char).unwrap_or(false);
    let ends_word = term.chars().last().map(is_word_char).unwrap_or(false);
    if starts_word {
        if let Some(prev) = text[..start].chars().next_back() {
            if is_word_char(prev) {
                return false;
            }
        }
    }
    if ends_word {
        if let Some(next) = text[end..].chars().next() {
            if is_word_char(next) {
                return false;
            }
        }
    }
    true
}

/// 术语匹配时可穿透的 Fixed：Markdown 转义（`\_`）或裸下划线标记（`_`）。
/// 返回应放进匹配串的字面值。
fn matchable_value(text: &str) -> Option<&str> {
    if let Some(rest) = text.strip_prefix('\\') {
        let mut chars = rest.chars();
        if let Some(c) = chars.next() {
            if chars.next().is_none() && c.is_ascii_punctuation() {
                return Some(rest);
            }
        }
    }
    if !text.is_empty() && text.chars().all(|c| c == '_') {
        return Some(text);
    }
    None
}

fn append_match_text(match_text: &mut String, map: &mut Vec<usize>, s: &str, rendered_start: usize) {
    match_text.push_str(s);
    for b in 0..s.len() {
        map.push(rendered_start + b);
    }
}

/// 占位符在匹配串里只占一个原子值：转义片段展开成 `\_` 供术语跨片段匹配，
/// 其它 Fixed（代码、链接、加粗标记）换成 \0 断开，避免术语跨结构匹配。
fn append_match_token(match_text: &mut String, map: &mut Vec<usize>, s: &str, rendered_start: usize) {
    match_text.push_str(s);
    for _ in 0..s.len() {
        map.push(rendered_start);
    }
}

/// 把术语替换成固定占位符，模型只能原样保留，回写时再换成目标术语。
/// 关键：术语可能被切成 Text / 转义 Fixed / Text（如 `WM\_VSCROLL`），
/// 所以要在渲染后的整段上匹配，而不是逐 Text 片段，否则永远匹配不到。
fn protect_rendered_glossary(
    text: &mut String,
    fixed: &mut Vec<(String, String)>,
    glossary: &[crate::GlossaryEntry],
    nonce: &str,
    counter: &mut usize,
) {
    if text.is_empty() || glossary.is_empty() {
        return;
    }
    let mut seen = std::collections::HashSet::new();
    let mut terms: Vec<&crate::GlossaryEntry> =
        glossary.iter().filter(|g| !g.source.is_empty() && seen.insert(g.source.as_str())).collect();
    if terms.is_empty() {
        return;
    }
    terms.sort_by_key(|a| std::cmp::Reverse(a.source.chars().count()));

    // 1) 构造匹配串与回渲染位置的 map；spans 记录所有占位符在渲染文本中的范围。
    let mut match_text = String::with_capacity(text.len());
    let mut map: Vec<usize> = Vec::with_capacity(text.len() + 1);
    let mut spans: Vec<(usize, usize, String, bool)> = Vec::new();
    let mut cursor = 0usize;
    while cursor < text.len() {
        let Some(rel) = text[cursor..].find('⟦') else {
            append_match_text(&mut match_text, &mut map, &text[cursor..], cursor);
            break;
        };
        let start = cursor + rel;
        if start > cursor {
            append_match_text(&mut match_text, &mut map, &text[cursor..start], cursor);
        }
        let after = &text[start..];
        let Some(close) = after.find('⟧') else {
            append_match_text(&mut match_text, &mut map, &text[start..], start);
            break;
        };
        let end = start + close + '⟧'.len_utf8();
        let token = text[start..end].to_string();
        if let Some((_, value)) = fixed.iter().find(|(t, _)| *t == token) {
            let matchable = matchable_value(value);
            if let Some(literal) = matchable {
                append_match_token(&mut match_text, &mut map, literal, start);
            } else {
                append_match_token(&mut match_text, &mut map, "\0", start);
            }
            spans.push((start, end, token, matchable.is_some()));
        } else {
            append_match_text(&mut match_text, &mut map, &text[start..end], start);
        }
        cursor = end;
    }
    map.push(text.len());

    // 2) 在匹配串里找术语，再把匹配范围扩到完整占位符。
    let mut hits: Vec<(usize, usize, String)> = Vec::new();
    let mut pos = 0usize;
    while pos < match_text.len() {
        let mut hit: Option<(usize, &str)> = None;
        for g in &terms {
            let first = g.source.chars().next().unwrap_or('\0');
            let mut chars = match_text[pos..].chars();
            let c = chars.next().unwrap_or('\0');
            // 首字符快速排除；`WM\_VSCROLL` 里的反斜杠由 term_match_end 跳过。
            let first_ok = c == first || (c == '\\' && chars.next() == Some(first) && first.is_ascii_punctuation());
            if !first_ok {
                continue;
            }
            if let Some(end) = term_match_end(&match_text, pos, &g.source) {
                if term_boundary_ok(&match_text, pos, end, &g.source) {
                    hit = Some((end, g.target.as_str()));
                    break;
                }
            }
        }
        if let Some((end, target)) = hit {
            let mut rs = map[pos];
            let mut re = map[end];
            loop {
                let mut changed = false;
                for (s, e, _, matchable) in &spans {
                    if *matchable && *s < re && *e > rs {
                        if *s < rs {
                            rs = *s;
                            changed = true;
                        }
                        if *e > re {
                            re = *e;
                            changed = true;
                        }
                    }
                }
                if !changed {
                    break;
                }
            }
            if re > rs {
                hits.push((rs, re, target.to_string()));
            }
            pos = end;
        } else {
            pos += match_text[pos..].chars().next().map(char::len_utf8).unwrap_or(1);
        }
    }
    if hits.is_empty() {
        return;
    }

    // 3) 从右往左替换，位置不受前面的替换影响；被吃掉的转义占位符从 fixed 移除。
    hits.sort_by_key(|a| std::cmp::Reverse(a.0));
    let mut remove_tokens: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut new_fixed: Vec<(String, String)> = Vec::new();
    for (rs, re, target) in hits {
        for (s, e, token, matchable) in &spans {
            if *matchable && *s >= rs && *e <= re {
                remove_tokens.insert(token.clone());
            }
        }
        *counter += 1;
        let token = format!("⟦{nonce}:{counter}⟧");
        text.replace_range(rs..re, &token);
        new_fixed.push((token, target));
    }
    fixed.retain(|(t, _)| !remove_tokens.contains(t));
    fixed.extend(new_fixed);
}

pub fn system_prompt(target: &str, source: Option<&str>, custom: &str) -> String {
    let from = source.unwrap_or("the source language");
    let mut s = format!(
        "You are a precise translator for technical documentation.\n\
         Translate from {from} to {target}.\n\n\
         Return ONLY valid JSON:\n\
         {{\"segments\":[{{\"id\":\"s1\",\"text\":\"...\"}}]}}\n\n\
         Rules:\n\
         1. Translate only the natural language. Never translate, remove, duplicate or reorder placeholders like ⟦7f3a:1⟧.\n\
         2. Every placeholder must appear exactly once in the segment that contained it.\n\
         3. Return every input segment exactly once, in the same order; never merge or split segments.\n\
         4. Keep glossary terms exactly as specified; if a glossary term appears as a placeholder, preserve the placeholder exactly.\n\
         5. Do not add explanations, code fences, Markdown syntax, HTML, links or extra fields."
    );
    if !custom.trim().is_empty() {
        s.push_str("\n\nAdditional style guidance (does not override the rules above):\n");
        s.push_str(custom.trim());
    }
    s
}

pub fn user_prompt(chunk: &TranslateChunk, rendered: &RenderedChunk) -> String {
    let mut s = String::new();
    // Glossary 放在最前，与 system prompt 一起构成跨 chunk 稳定的前缀，便于供应商做 prompt cache。
    if !chunk.glossary.is_empty() {
        s.push_str("Glossary:\n");
        for g in chunk.glossary.iter().take(200) {
            s.push_str(&format!("- {} => {}\n", g.source, g.target));
        }
        s.push('\n');
    }
    if let Some(title) = &chunk.document_title {
        s.push_str(&format!("Document: {title}\n"));
    }
    if let Some(sec) = &chunk.section {
        s.push_str(&format!("Section: {sec}\n"));
    }
    if let Some(before) = &chunk.context_before {
        s.push_str(&format!("Previous heading: {before}\n"));
    }
    s.push_str("\nSegments:\n");
    let arr: Vec<serde_json::Value> =
        rendered.segments.iter().map(|r| serde_json::json!({ "id": r.id, "text": r.text })).collect();
    s.push_str(&serde_json::to_string(&arr).unwrap_or_else(|_| "[]".into()));
    s
}

#[derive(Deserialize)]
pub struct SegmentsResponse {
    pub segments: Vec<SegmentOut>,
}

#[derive(Deserialize)]
pub struct SegmentOut {
    pub id: String,
    #[serde(default)]
    pub text: String,
}

/// 剥掉可能的代码围栏，抽取第一个 JSON 对象。
pub fn extract_json(content: &str) -> crate::Result<SegmentsResponse> {
    let mut s = content.trim();
    if s.starts_with("```") {
        if let Some(nl) = s.find('\n') {
            s = &s[nl + 1..];
        }
        if let Some(end) = s.rfind("```") {
            s = &s[..end];
        }
    }
    let start = s.find('{').ok_or_else(|| TranslationError::new("INVALID_RESPONSE", "no JSON object"))?;
    let end = s.rfind('}').ok_or_else(|| TranslationError::new("INVALID_RESPONSE", "no JSON object end"))?;
    serde_json::from_str(&s[start..=end])
        .map_err(|e| TranslationError::new("INVALID_RESPONSE", format!("invalid segments JSON: {e}")))
}

/// 把模型返回的纯文本（含占位符）拆回 TranslatedPiece 序列。
pub fn parse_translated_text(text: &str, fixed: &[(String, String)]) -> crate::Result<Vec<TranslatedPiece>> {
    let mut map: HashMap<&str, &str> = HashMap::new();
    for (token, value) in fixed {
        map.insert(token.as_str(), value.as_str());
    }
    let mut used: HashMap<&str, usize> = HashMap::new();
    let mut pieces = Vec::new();
    let mut buf = String::new();
    let mut rest = text;
    while let Some(start) = rest.find('⟦') {
        buf.push_str(&rest[..start]);
        let after = &rest[start..];
        let Some(close) = after.find('⟧') else {
            buf.push_str(after);
            rest = "";
            break;
        };
        let token_end = close + '⟧'.len_utf8();
        let token = &after[..token_end];
        let Some(value) = map.get(token) else {
            return Err(TranslationError::new("PLACEHOLDER_LOST", format!("unknown placeholder {token}")));
        };
        *used.entry(token).or_insert(0) += 1;
        if !buf.is_empty() {
            pieces.push(TranslatedPiece::Text { text: std::mem::take(&mut buf) });
        }
        pieces.push(TranslatedPiece::Fixed { text: (*value).to_string() });
        rest = &after[token_end..];
    }
    buf.push_str(rest);
    if !buf.is_empty() {
        pieces.push(TranslatedPiece::Text { text: buf });
    }
    for (token, _) in fixed {
        let n = used.get(token.as_str()).copied().unwrap_or(0);
        if n != 1 {
            return Err(TranslationError::new("PLACEHOLDER_LOST", format!("placeholder {token} appeared {n} times")));
        }
    }
    Ok(pieces)
}

/// 把 provider 返回的 id->text 映射组装成 TranslatedSegment。
pub fn assemble(
    rendered: &RenderedChunk,
    segments: &[Segment],
    out: &SegmentsResponse,
) -> crate::Result<Vec<crate::TranslatedSegment>> {
    let mut by_id: HashMap<&str, &str> = HashMap::new();
    for s in &out.segments {
        if by_id.insert(s.id.as_str(), s.text.as_str()).is_some() {
            return Err(TranslationError::new("INVALID_RESPONSE", format!("duplicate segment id {}", s.id)));
        }
    }
    let mut result = Vec::new();
    for r in &rendered.segments {
        let Some(text) = by_id.remove(r.id.as_str()) else {
            return Err(TranslationError::new("INVALID_RESPONSE", format!("missing segment id {}", r.id)));
        };
        let pieces = parse_translated_text(text, &r.fixed)?;
        result.push(crate::TranslatedSegment { id: r.id.clone(), pieces });
    }
    if !by_id.is_empty() {
        return Err(TranslationError::new(
            "INVALID_RESPONSE",
            format!("unexpected segment ids: {}", by_id.keys().cloned().collect::<Vec<_>>().join(",")),
        ));
    }
    let _ = segments;
    Ok(result)
}

/// 提示词里的术语表按 200 条 / 8KB 截断。
pub fn glossary_for_prompt(text: &str) -> Vec<crate::GlossaryEntry> {
    let mut out = Vec::new();
    let mut bytes = 0usize;
    for e in crate::glossary::parse_text(text).entries.into_iter().take(200) {
        bytes += e.source.len() + e.target.len() + 2;
        if bytes > 8192 {
            break;
        }
        out.push(e);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::segment::{segment_markdown, SegmentOptions};
    use crate::TranslateOptions;

    fn chunk() -> TranslateChunk {
        let r =
            segment_markdown("运行 `folio dev`，然后打开 [设置](https://example.com)。\n", &SegmentOptions::default());
        TranslateChunk {
            job_id: "j".into(),
            index: 0,
            total: 1,
            source_lang: Some("zh".into()),
            target_lang: "en".into(),
            segments: r.segments,
            context_before: None,
            glossary: vec![],
            options: TranslateOptions::default(),
            document_title: None,
            section: None,
        }
    }

    #[test]
    fn render_has_placeholders_for_fixed() {
        let r = render_chunk(&chunk());
        assert!(r.segments[0].text.contains("⟦"));
        assert_eq!(r.segments[0].fixed.len(), 3);
    }

    #[test]
    fn parse_requires_each_placeholder_once() {
        let r = render_chunk(&chunk());
        let text = r.segments[0].text.clone();
        assert!(parse_translated_text(&text, &r.segments[0].fixed).is_ok());
        assert_eq!(
            parse_translated_text(&text.replace("⟦", "["), &r.segments[0].fixed).unwrap_err().code,
            "PLACEHOLDER_LOST"
        );
    }

    fn chunk_with_text(text: &str, glossary: Vec<crate::GlossaryEntry>) -> TranslateChunk {
        TranslateChunk {
            job_id: "j".into(),
            index: 0,
            total: 1,
            source_lang: None,
            target_lang: "zh-CN".into(),
            segments: vec![Segment {
                id: "s1".into(),
                kind: crate::SegmentKind::Paragraph,
                range: 0..0,
                pieces: vec![Piece::Text { text: text.into(), range: 0..0 }],
                text_len: text.chars().count(),
            }],
            context_before: None,
            glossary,
            options: TranslateOptions::default(),
            document_title: None,
            section: None,
        }
    }

    #[test]
    fn glossary_terms_are_protected_with_markdown_escapes() {
        let glossary = vec![crate::GlossaryEntry { source: "WM_VSCROLL".into(), target: "垂直滚动".into() }];
        let chunk = chunk_with_text("The WM\\_VSCROLL message and WM_VSCROLLCLIPBOARD.", glossary);
        let r = render_chunk(&chunk);
        let text = &r.segments[0].text;
        assert!(!text.contains("WM\\_VSCROLL"), "escaped term should be tokenized: {text}");
        assert!(text.contains("WM_VSCROLLCLIPBOARD"), "longer identifier must not be partially replaced: {text}");
        assert_eq!(r.segments[0].fixed.len(), 1);
        let token = &r.segments[0].fixed[0].0;
        assert!(text.contains(token));
        assert_eq!(r.segments[0].fixed[0].1, "垂直滚动");
        let pieces =
            parse_translated_text(&format!("消息 {token} 和 WM_VSCROLLCLIPBOARD。"), &r.segments[0].fixed).unwrap();
        assert!(pieces.iter().any(|p| matches!(p, TranslatedPiece::Fixed { text } if text == "垂直滚动")));
    }

    #[test]
    fn glossary_protection_survives_real_segmentation() {
        let glossary = vec![crate::GlossaryEntry { source: "WM_VSCROLL".into(), target: "垂直滚动".into() }];
        let src = "# WM\\_VSCROLL message\n\nThe **WM\\_VSCROLL** message is sent. Use WM_VSCROLLCLIPBOARD.\n";
        let segmented = segment_markdown(src, &SegmentOptions::default());
        let chunk = TranslateChunk {
            job_id: "j".into(),
            index: 0,
            total: 1,
            source_lang: None,
            target_lang: "zh-CN".into(),
            segments: segmented.segments,
            context_before: None,
            glossary,
            options: TranslateOptions::default(),
            document_title: None,
            section: None,
        };
        let r = render_chunk(&chunk);
        let texts = r.segments.iter().map(|s| s.text.as_str()).collect::<Vec<_>>().join("\n");
        assert!(!texts.contains("WM\\_VSCROLL"), "escaped terms should be tokenized: {texts}");
        assert!(texts.contains("VSCROLLCLIPBOARD"), "longer identifier must remain: {texts}");
        let fixed_values: Vec<&str> = r.segments.iter().flat_map(|s| s.fixed.iter()).map(|(_, v)| v.as_str()).collect();
        assert!(
            r.segments.iter().flat_map(|s| s.fixed.iter()).any(|(_, v)| v == "_"),
            "the underscore of the longer identifier should remain: {texts}; fixed={fixed_values:?}"
        );
        assert_eq!(
            r.segments.iter().flat_map(|s| s.fixed.iter()).filter(|(_, v)| v == "垂直滚动").count(),
            2,
            "heading and bold term should both be protected"
        );
    }

    #[test]
    fn glossary_same_term_survives_translation() {
        let glossary = vec![crate::GlossaryEntry { source: "WM_VSCROLL".into(), target: "WM_VSCROLL".into() }];
        let chunk = chunk_with_text("Use **WM\\_VSCROLL** twice: WM_VSCROLL.", glossary);
        let r = render_chunk(&chunk);
        assert_eq!(r.segments[0].fixed.len(), 2);
        assert!(r.segments[0].fixed.iter().all(|(_, v)| v == "WM_VSCROLL"));
        assert!(!r.segments[0].text.contains("WM_VSCROLL"));
        assert!(!r.segments[0].text.contains("WM\\_VSCROLL"));
    }

    #[test]
    fn glossary_does_not_replace_inside_code_placeholders() {
        let glossary = vec![crate::GlossaryEntry { source: "WM_VSCROLL".into(), target: "垂直滚动".into() }];
        let mut chunk = chunk_with_text("unused", glossary);
        chunk.segments[0].pieces = vec![Piece::Fixed { text: "WM_VSCROLL".into(), range: 0..0 }];
        let r = render_chunk(&chunk);
        assert_eq!(r.segments[0].fixed.len(), 1);
        assert_eq!(r.segments[0].fixed[0].1, "WM_VSCROLL", "code placeholders stay source text");
    }

    #[test]
    fn assemble_rejects_duplicate_ids() {
        let r = render_chunk(&chunk());
        let out = extract_json(r#"{"segments":[{"id":"s1","text":"x"},{"id":"s1","text":"y"}]}"#).unwrap();
        assert!(assemble(&r, &chunk().segments, &out).is_err());
    }
}
