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
        segments.push(RenderedSegment { id: seg.id.clone(), text, fixed });
    }
    RenderedChunk { segments, nonce }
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
         4. Keep glossary terms exactly as specified.\n\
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

    #[test]
    fn assemble_rejects_duplicate_ids() {
        let r = render_chunk(&chunk());
        let out = extract_json(r#"{"segments":[{"id":"s1","text":"x"},{"id":"s1","text":"y"}]}"#).unwrap();
        assert!(assemble(&r, &chunk().segments, &out).is_err());
    }
}
