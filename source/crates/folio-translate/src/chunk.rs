//! 分块：以 Segment 为最小单位，按字符数与 token 预算切分，并带上章节上下文。

use crate::{estimate_tokens, GlossaryEntry, Segment, SegmentKind, TranslateChunk, TranslateOptions};

#[derive(Clone, Debug, Default)]
pub struct PlanInput {
    pub job_id: String,
    pub source_lang: Option<String>,
    pub target_lang: String,
    pub document_title: Option<String>,
    pub options: TranslateOptions,
    pub glossary: Vec<GlossaryEntry>,
    /// Ollama 等本地模型的上下文预算；None = 使用默认 3000 token。
    pub token_budget: Option<usize>,
}

/// 返回按顺序排列的 chunk。空 Text 的 segment（纯结构）不会进入翻译。
pub fn plan_chunks(segments: &[Segment], input: &PlanInput) -> Vec<TranslateChunk> {
    let char_limit = input.options.chunk_chars.clamp(500, 8000);
    let token_limit = input.token_budget.unwrap_or(3000).max(256);
    let mut chunks: Vec<TranslateChunk> = Vec::new();
    let mut current: Vec<Segment> = Vec::new();
    let mut chars = 0usize;
    let mut tokens = 0usize;
    let mut section: Option<String> = None;
    let mut before: Option<String> = None;

    for seg in segments.iter().filter(|s| s.has_text()) {
        if seg.kind == SegmentKind::Heading {
            before = section.clone();
            section = Some(seg.text_total());
        }
        let seg_tokens = estimate_tokens(&seg.text_total()) + 8;
        let seg_chars = seg.text_total().chars().count();
        let would_overflow =
            !current.is_empty() && (chars + seg_chars > char_limit || tokens + seg_tokens > token_limit);
        if would_overflow {
            chunks.push(make_chunk(&mut current, chunks.len(), input, section.clone(), before.clone()));
            chars = 0;
            tokens = 0;
        }
        current.push(seg.clone());
        chars += seg_chars;
        tokens += seg_tokens;
    }
    if !current.is_empty() {
        chunks.push(make_chunk(&mut current, chunks.len(), input, section.clone(), before.clone()));
    }

    // 单段超预算：仍作为一个 chunk 交给 provider；provider 报 PAYLOAD_TOO_LARGE 时
    // 任务层会二分重试（segment 不能拆开，避免破坏回写边界）。
    let total = chunks.len();
    for c in &mut chunks {
        c.total = total;
    }
    chunks
}

fn make_chunk(
    current: &mut Vec<Segment>,
    index: usize,
    input: &PlanInput,
    section: Option<String>,
    before: Option<String>,
) -> TranslateChunk {
    TranslateChunk {
        job_id: input.job_id.clone(),
        index,
        total: 0,
        source_lang: input.source_lang.clone(),
        target_lang: input.target_lang.clone(),
        segments: std::mem::take(current),
        context_before: before,
        context_after: None,
        glossary: input.glossary.clone(),
        options: input.options.clone(),
        document_title: input.document_title.clone(),
        section,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::segment::{segment_markdown, SegmentOptions};

    #[test]
    fn groups_segments_by_budget() {
        let src = (0..120).map(|i| format!("第{i}段文字。\n\n")).collect::<String>();
        let r = segment_markdown(&src, &SegmentOptions::default());
        let input = PlanInput {
            job_id: "j".into(),
            target_lang: "en".into(),
            options: TranslateOptions { chunk_chars: 500, ..Default::default() },
            ..Default::default()
        };
        let chunks = plan_chunks(&r.segments, &input);
        assert!(chunks.len() > 1);
        assert!(chunks.iter().all(|c| !c.segments.is_empty()));
        assert_eq!(chunks.iter().map(|c| c.segments.len()).sum::<usize>(), r.segments.len());
        assert_eq!(chunks[0].total, chunks.len());
    }
}
