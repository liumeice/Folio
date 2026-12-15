//! Markdown 分段：块级判定 + 行内扫描，产出带 UTF-8 字节区间的 Segment。
//!
//! 块级口径与阅读器保持一致：ATX/Setext 标题、围栏代码（``` 与 ~~~）、缩进代码、
//! 引用、列表、表格、HTML 块、front matter、footnote、Obsidian 语法。
//! 行内语法一律拆成 Fixed 片段（代码、URL、标记、公式、HTML、Wiki 链接目标等），
//! 只有 Text 片段会被发送给翻译服务。

use crate::{Piece, Segment, SegmentKind};
use std::ops::Range;

const BOM: char = '\u{FEFF}';

#[derive(Clone, Debug, Default)]
pub struct SegmentOptions {
    pub translate_frontmatter: bool,
}

#[derive(Clone, Debug)]
pub struct SegmentResult {
    pub segments: Vec<Segment>,
    /// 原文去掉 BOM 后的起始偏移（BOM 不计入任何 range）。
    pub bom_len: usize,
}

impl SegmentResult {
    /// 恒等渲染：把所有 segment 原样拼回，校验 pieces 恰好铺满 range。
    #[cfg(test)]
    pub fn render_identity(&self, src: &str) -> String {
        let body = src.strip_prefix(BOM).unwrap_or(src);
        let mut out = String::with_capacity(body.len());
        let mut cursor = 0usize;
        let mut ordered: Vec<&Segment> = self.segments.iter().collect();
        ordered.sort_by_key(|s| s.range.start);
        for seg in ordered {
            let start = seg.range.start - self.bom_len;
            let end = seg.range.end - self.bom_len;
            out.push_str(&body[cursor..start]);
            let mut p = start;
            for piece in &seg.pieces {
                let ps = piece_range(piece).start - self.bom_len;
                let pe = piece_range(piece).end - self.bom_len;
                debug_assert_eq!(ps, p, "piece 必须连续铺满 segment");
                p = pe;
                out.push_str(piece.text());
            }
            debug_assert_eq!(p, end, "pieces 必须铺满 segment 末尾");
            cursor = end;
        }
        out.push_str(&body[cursor..]);
        out
    }
}

#[cfg(test)]
fn piece_range(p: &Piece) -> Range<usize> {
    match p {
        Piece::Text { range, .. } | Piece::Fixed { range, .. } => range.clone(),
    }
}

#[derive(Clone, Copy, Debug)]
struct Line {
    start: usize,
    /// 不含行尾终止符的结束位置
    content_end: usize,
}

impl Line {
    fn text<'a>(&self, src: &'a str) -> &'a str {
        &src[self.start..self.content_end]
    }
    fn is_blank(&self, src: &str) -> bool {
        self.text(src).trim().is_empty()
    }
}

fn split_lines(src: &str) -> Vec<Line> {
    let mut out = Vec::new();
    let mut start = 0usize;
    for part in src.split_inclusive('\n') {
        let end = start + part.len();
        let content_len = part.trim_end_matches(['\r', '\n']).len();
        out.push(Line { start, content_end: start + content_len });
        start = end;
    }
    // split_inclusive 对末尾无换行的内容也会产出一项；空输入直接返回空。
    out
}

fn indent_len(text: &str) -> usize {
    let mut n = 0usize;
    for c in text.chars() {
        match c {
            ' ' => n += 1,
            '\t' => n += 4,
            _ => break,
        }
    }
    n
}

/// 去掉缩进后的字节位置（最多 3 个空格允许出现在块标记前）
fn after_indent(text: &str) -> usize {
    let mut i = 0usize;
    for c in text.chars() {
        if c == ' ' && i < 3 {
            i += 1;
        } else {
            break;
        }
    }
    i
}

fn is_thematic_break(text: &str) -> bool {
    let s = text.trim();
    if s.len() < 3 {
        return false;
    }
    let c = s.chars().next().unwrap_or(' ');
    if !matches!(c, '*' | '-' | '_') {
        return false;
    }
    s.chars().all(|x| x == c || x == ' ' || x == '\t') && s.chars().filter(|x| *x == c).count() >= 3
}

fn fence_open(text: &str) -> Option<(char, usize)> {
    let t = text.trim_start_matches(' ');
    if indent_len(text) > 3 {
        return None;
    }
    let c = t.chars().next()?;
    if c != '`' && c != '~' {
        return None;
    }
    let n = t.chars().take_while(|x| *x == c).count();
    if n < 3 {
        return None;
    }
    // ``` 后面允许 info string；~~~ 同理
    Some((c, n))
}

fn fence_closes(text: &str, c: char, n: usize) -> bool {
    let t = text.trim_start_matches(' ');
    if indent_len(text) > 3 {
        return false;
    }
    let count = t.chars().take_while(|x| *x == c).count();
    count >= n && t[count..].trim().is_empty()
}

fn atx_heading(text: &str) -> Option<(usize, usize)> {
    let base = after_indent(text);
    let rest = &text[base..];
    let n = rest.chars().take_while(|c| *c == '#').count();
    if n == 0 || n > 6 {
        return None;
    }
    let after = base + n;
    if after >= text.len() || !text[after..].starts_with([' ', '\t']) {
        return None;
    }
    let mut start = after;
    while text[start..].starts_with([' ', '\t']) {
        start += 1;
    }
    let mut end = text.trim_end_matches([' ', '\t']).len();
    // 去掉可选的闭合 # 序列（前后必须有空白）
    let trimmed = text[..end].trim_end_matches('#').len();
    if trimmed < end {
        let before = text[..trimmed].trim_end_matches([' ', '\t']).len();
        if before < trimmed {
            end = before;
        }
    }
    if start >= end {
        None
    } else {
        Some((start, end))
    }
}

fn setext_underline(text: &str) -> bool {
    let t = text.trim();
    if indent_len(text) > 3 {
        return false;
    }
    let mut chars = t.chars();
    let Some(c) = chars.next() else { return false };
    if c != '=' && c != '-' {
        return false;
    }
    chars.all(|x| x == c)
}

fn quote_prefix(text: &str) -> Option<usize> {
    let mut i = after_indent(text);
    let mut any = false;
    loop {
        if i >= text.len() || !text[i..].starts_with('>') {
            break;
        }
        any = true;
        i += 1;
        if i < text.len() && text[i..].starts_with(' ') {
            i += 1;
        }
    }
    if any {
        Some(i)
    } else {
        None
    }
}

fn list_item_content(text: &str) -> Option<usize> {
    let mut i = 0usize;
    for c in text.chars() {
        if c == ' ' || c == '\t' {
            i += c.len_utf8();
        } else {
            break;
        }
    }
    let rest = &text[i..];
    let mut marker_len = 0usize;
    if let Some(c) = rest.chars().next() {
        if matches!(c, '-' | '*' | '+') {
            marker_len = 1;
        } else if c.is_ascii_digit() {
            let digits = rest.chars().take_while(|x| x.is_ascii_digit()).count();
            if digits <= 9 {
                let after = &rest[digits..];
                if after.starts_with('.') || after.starts_with(')') {
                    marker_len = digits + 1;
                }
            }
        }
    }
    if marker_len == 0 {
        return None;
    }
    let after = i + marker_len;
    if after >= text.len() || !text[after..].starts_with([' ', '\t']) {
        return None;
    }
    let mut start = after;
    while start < text.len() && text[start..].starts_with([' ', '\t']) {
        start += 1;
    }
    // 任务清单：[ ] / [x] 作为结构保留，只翻译其后的文字
    if text[start..].starts_with('[') && start + 2 < text.len() {
        let b = text.as_bytes();
        if b[start + 2] == b']' {
            let flag = b[start + 1];
            if flag == b' ' || flag == b'x' || flag == b'X' {
                let mut s2 = start + 3;
                if s2 < text.len() && text[s2..].starts_with([' ', '\t']) {
                    while s2 < text.len() && text[s2..].starts_with([' ', '\t']) {
                        s2 += 1;
                    }
                    start = s2;
                }
            }
        }
    }
    if start >= text.len() {
        None
    } else {
        Some(start)
    }
}

fn footnote_content(text: &str) -> Option<usize> {
    let base = after_indent(text);
    let t = &text[base..];
    if !t.starts_with("[^") {
        return None;
    }
    let close = t.find("]:")?;
    let mut start = base + close + 2;
    while start < text.len() && text[start..].starts_with([' ', '\t']) {
        start += 1;
    }
    if start >= text.len() {
        None
    } else {
        Some(start)
    }
}

fn reference_definition(text: &str) -> bool {
    let base = after_indent(text);
    let t = &text[base..];
    if !t.starts_with('[') || t.starts_with("[^") {
        return false;
    }
    let Some(close) = t.find("]:") else { return false };
    let after = &t[close + 2..];
    after.trim_start().starts_with(|c: char| !c.is_whitespace())
}

fn is_table_delimiter(text: &str) -> bool {
    let cells = split_table_cells(text);
    if cells.is_empty() {
        return false;
    }
    let mut any = false;
    for (s, e) in cells {
        let c = text[s..e].trim();
        if c.is_empty() {
            continue;
        }
        any = true;
        let core = c.trim_matches(':');
        if core.is_empty() || !core.chars().all(|x| x == '-') {
            return false;
        }
    }
    any
}

/// 按未转义、且不在行内代码里的 `|` 切单元格，返回内容区间（已去首尾空白）。
fn split_table_cells(text: &str) -> Vec<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut ranges = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    let mut in_code = false;
    let mut code_run = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 1;
                if i < bytes.len() {
                    i += utf8_len(bytes[i]);
                }
                continue;
            }
            b'`' => {
                let n = run_len(bytes, i, b'`');
                if !in_code {
                    in_code = true;
                    code_run = n;
                } else if n == code_run {
                    in_code = false;
                }
                i += n;
                continue;
            }
            b'|' if !in_code => {
                ranges.push(trim_cell(text, start, i));
                start = i + 1;
            }
            _ => {}
        }
        i += utf8_len(bytes[i]);
    }
    ranges.push(trim_cell(text, start, bytes.len()));
    // 行尾 / 行首的空单元格是表格边框，不当作可翻译内容
    ranges.retain(|(s, e)| s < e);
    ranges
}

fn trim_cell(text: &str, mut s: usize, mut e: usize) -> (usize, usize) {
    while s < e && text[s..].starts_with([' ', '\t']) {
        s += 1;
    }
    while e > s && text[..e].ends_with([' ', '\t']) {
        e -= 1;
    }
    (s, e)
}

fn utf8_len(b: u8) -> usize {
    if b < 0x80 {
        1
    } else if b >> 5 == 0b110 {
        2
    } else if b >> 4 == 0b1110 {
        3
    } else {
        4
    }
}

fn run_len(bytes: &[u8], start: usize, ch: u8) -> usize {
    bytes[start..].iter().take_while(|b| **b == ch).count()
}

fn html_block_start(text: &str) -> bool {
    let t = text.trim_start();
    if t.starts_with("<!--") {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    const TAGS: [&str; 14] = [
        "<script", "<style", "<pre", "<div", "<table", "<details", "<summary", "<section", "<figure", "<iframe",
        "<video", "<audio", "<svg", "<math",
    ];
    TAGS.iter().any(|tag| lower.starts_with(tag))
}

fn inline_html_comment_end(text: &str) -> Option<usize> {
    let start = text.find("<!--")?;
    Some(text[start + 4..].find("-->").map_or(text.len(), |q| start + 4 + q + 3))
}

fn front_matter_value_range(text: &str) -> Option<Range<usize>> {
    let base = after_indent(text);
    let t = &text[base..];
    let colon = t.find(':')?;
    let key = t[..colon].trim().trim_matches('"').trim_matches('\'');
    const KEYS: [&str; 5] = ["title", "description", "summary", "subtitle", "excerpt"];
    if !KEYS.contains(&key) {
        return None;
    }
    let mut start = base + colon + 1;
    while start < text.len() && text[start..].starts_with([' ', '\t']) {
        start += 1;
    }
    let mut end = text.trim_end_matches([' ', '\t']).len();
    if start >= end {
        return None;
    }
    // 块标量（| / >）不在这里翻译，避免破坏缩进文本
    let first = text[start..].chars().next().unwrap_or(' ');
    if first == '|' || first == '>' {
        return None;
    }
    // 引号值只翻译引号内部
    let q = text[start..end].chars().next().unwrap_or(' ');
    if (q == '"' || q == '\'') && end > start + 1 && text[..end].ends_with(q) {
        start += q.len_utf8();
        end -= q.len_utf8();
    }
    if start >= end {
        None
    } else {
        Some(start..end)
    }
}

/// 主入口。
pub fn segment_markdown(src: &str, opts: &SegmentOptions) -> SegmentResult {
    let (body, bom_len) = if let Some(s) = src.strip_prefix(BOM) { (s, BOM.len_utf8()) } else { (src, 0) };
    let lines = split_lines(body);
    let mut out: Vec<Segment> = Vec::new();
    let mut in_fence: Option<(char, usize)> = None;
    let mut in_front_matter = false;
    let mut front_matter_seen = false;
    let mut in_html_comment = false;
    let mut in_html_block = false;
    let mut in_indented_code = false;
    let mut in_math_block = false;
    let mut in_table = false;
    let mut prev_blank = true;
    let mut i = 0usize;

    // 只在本函数内使用：把“原文绝对区间”转成 body 切片并生成 segment。
    macro_rules! push {
        ($kind:expr, $s:expr, $e:expr) => {
            push_segment(&mut out, $kind, body, bom_len, $s, $e)
        };
    }

    while i < lines.len() {
        let line = lines[i];
        let text = line.text(body);
        let abs = bom_len + line.start;

        if in_front_matter {
            if text.trim() == "---" || text.trim() == "..." {
                in_front_matter = false;
                prev_blank = false;
                i += 1;
                continue;
            }
            if opts.translate_frontmatter {
                if let Some(r) = front_matter_value_range(text) {
                    push!(SegmentKind::FrontMatterValue, abs + r.start, abs + r.end);
                }
            }
            i += 1;
            continue;
        }

        if !front_matter_seen && i == 0 && text.trim() == "---" {
            front_matter_seen = true;
            in_front_matter = true;
            i += 1;
            continue;
        }
        front_matter_seen = true;

        if let Some((c, n)) = in_fence {
            if fence_closes(text, c, n) {
                in_fence = None;
            }
            prev_blank = false;
            i += 1;
            continue;
        }

        if let Some((c, n)) = fence_open(text) {
            in_fence = Some((c, n));
            prev_blank = false;
            i += 1;
            continue;
        }

        if in_html_comment {
            if text.contains("-->") {
                in_html_comment = false;
            }
            i += 1;
            continue;
        }
        if in_html_block {
            if line.is_blank(body) {
                in_html_block = false;
            }
            prev_blank = line.is_blank(body);
            i += 1;
            continue;
        }
        if in_math_block {
            if text.trim().contains("$$") {
                in_math_block = false;
            }
            i += 1;
            continue;
        }

        if line.is_blank(body) {
            prev_blank = true;
            in_indented_code = false;
            in_table = false;
            i += 1;
            continue;
        }

        if text.trim_start().starts_with("<!--") {
            if !text.contains("-->") {
                in_html_comment = true;
            }
            prev_blank = false;
            i += 1;
            continue;
        }
        if html_block_start(text) {
            if !text.contains("-->") {
                in_html_block = true;
            }
            prev_blank = false;
            i += 1;
            continue;
        }

        // 缩进代码：空行后的 4 空格 / Tab 开头；整块不翻译
        let ind = indent_len(text);
        if ind >= 4 {
            if in_indented_code || prev_blank {
                in_indented_code = true;
                prev_blank = false;
                i += 1;
                continue;
            }
        } else {
            in_indented_code = false;
        }

        // 数学块：单独一行的 $$
        let t = text.trim();
        if t == "$$" {
            in_math_block = true;
            prev_blank = false;
            i += 1;
            continue;
        }
        if t.starts_with("$$") && t.ends_with("$$") && t.len() >= 4 {
            prev_blank = false;
            i += 1;
            continue;
        }

        if is_thematic_break(text) {
            prev_blank = false;
            i += 1;
            continue;
        }

        // Setext：当前行 + 下一行下划线
        if i + 1 < lines.len() {
            let next = lines[i + 1].text(body);
            if setext_underline(next) && !line.is_blank(body) {
                let start = after_indent(text);
                let end = trim_line_end(text, start);
                if start < end {
                    push!(SegmentKind::Heading, abs + start, abs + end);
                }
                prev_blank = false;
                i += 2;
                continue;
            }
        }

        // 表格：以 | 开头、上一行是表头，或下一行是对齐行
        let looks_table = text.trim_start().starts_with('|')
            || in_table
            || (i + 1 < lines.len() && is_table_delimiter(lines[i + 1].text(body)));
        if looks_table && text.contains('|') {
            in_table = true;
            if !is_table_delimiter(text) {
                for (s, e) in split_table_cells(text) {
                    if s < e {
                        push!(SegmentKind::TableCell, abs + s, abs + e);
                    }
                }
            }
            prev_blank = false;
            i += 1;
            continue;
        }
        in_table = false;

        if let Some(start) = footnote_content(text) {
            let end = trim_line_end(text, start);
            if start < end {
                push!(SegmentKind::Footnote, abs + start, abs + end);
            }
            prev_blank = false;
            i += 1;
            continue;
        }

        if reference_definition(text) {
            prev_blank = false;
            i += 1;
            continue;
        }

        if let Some((start, end)) = atx_heading(text) {
            let end = trim_line_end(text, start).min(end);
            if start < end {
                push!(SegmentKind::Heading, abs + start, abs + end);
            }
            prev_blank = false;
            i += 1;
            continue;
        }

        if let Some(start) = quote_prefix(text) {
            // callout 类型标记原样保留，类型后的标题文字翻译
            let mut s = start;
            let tq = &text[s..];
            if tq.starts_with("[!") {
                if let Some(q) = tq.find(']') {
                    s += q + 1;
                    while s < text.len() && text[s..].starts_with([' ', '\t']) {
                        s += 1;
                    }
                }
            }
            let end = trim_line_end(text, s);
            if s < end {
                push!(SegmentKind::Quote, abs + s, abs + end);
            }
            prev_blank = false;
            i += 1;
            continue;
        }

        if let Some(start) = list_item_content(text) {
            let end = trim_line_end(text, start);
            if start < end {
                push!(SegmentKind::ListItem, abs + start, abs + end);
            }
            prev_blank = false;
            i += 1;
            continue;
        }

        // 默认段落：逐行处理，行尾硬换行（两空格 / 反斜杠）留在 range 外
        let start = after_indent(text);
        let end = trim_line_end(text, start);
        if start < end {
            push!(SegmentKind::Paragraph, abs + start, abs + end);
        }
        prev_blank = false;
        i += 1;
    }

    SegmentResult { segments: out, bom_len }
}

fn trim_line_end(text: &str, start: usize) -> usize {
    let mut end = text.trim_end_matches([' ', '\t']).len();
    if end > start && text[..end].ends_with('\\') {
        end -= 1;
    }
    end.max(start)
}

fn push_segment(out: &mut Vec<Segment>, kind: SegmentKind, body: &str, bom_len: usize, start: usize, end: usize) {
    if start >= end || start < bom_len || end < bom_len {
        return;
    }
    let pieces = scan_inline(&body[start - bom_len..end - bom_len], start);
    let text_len = pieces
        .iter()
        .filter_map(|p| match p {
            Piece::Text { text, .. } => Some(text.chars().count()),
            _ => None,
        })
        .sum();
    out.push(Segment { id: format!("s{}", out.len() + 1), kind, range: start..end, pieces, text_len });
}

/* ── 行内扫描 ─────────────────────────────────────────────────────────── */

fn is_escape_punct(c: char) -> bool {
    c.is_ascii_punctuation()
}

fn next_char(text: &str, i: usize) -> usize {
    i + text[i..].chars().next().map(char::len_utf8).unwrap_or(1)
}

fn scan_inline(text: &str, abs: usize) -> Vec<Piece> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut pieces: Vec<Piece> = Vec::new();
    let mut text_start = 0usize;
    let mut i = 0usize;

    macro_rules! flush_text {
        ($upto:expr) => {
            if text_start < $upto {
                pieces.push(Piece::Text {
                    text: text[text_start..$upto].to_string(),
                    range: abs + text_start..abs + $upto,
                });
            }
        };
    }
    macro_rules! fixed {
        ($from:expr, $to:expr) => {{
            let __from = $from;
            let __to = $to;
            flush_text!(__from);
            pieces.push(Piece::Fixed { text: text[__from..__to].to_string(), range: abs + __from..abs + __to });
            i = __to;
            text_start = __to;
            continue;
        }};
    }

    while i < len {
        let c = bytes[i];

        // 反斜杠转义
        if c == b'\\' && i + 1 < len {
            let next = text[i + 1..].chars().next().unwrap_or(' ');
            if is_escape_punct(next) {
                fixed!(i, i + 1 + next.len_utf8());
            }
        }

        // 行内代码
        if c == b'`' {
            let n = run_len(bytes, i, b'`');
            let mut j = i + n;
            let mut found = None;
            while j < len {
                if bytes[j] == b'`' {
                    let m = run_len(bytes, j, b'`');
                    if m == n {
                        found = Some(j + m);
                        break;
                    }
                    j += m;
                } else {
                    j = next_char(text, j);
                }
            }
            if let Some(e) = found {
                fixed!(i, e);
            }
        }

        // HTML 注释
        if text[i..].starts_with("<!--") {
            if let Some(e) = inline_html_comment_end(&text[i..]) {
                fixed!(i, i + e);
            }
        }

        // Obsidian 嵌入 ![[...]]
        if text[i..].starts_with("![[") {
            if let Some(q) = text[i + 3..].find("]]") {
                fixed!(i, i + 3 + q + 2);
            }
        }

        // Obsidian Wiki 链接 [[目标|别名]]
        if text[i..].starts_with("[[") {
            if let Some(q) = text[i + 2..].find("]]") {
                let inner_end = i + 2 + q;
                let inner = &text[i + 2..inner_end];
                if let Some(bar) = inner.find('|') {
                    let target_end = i + 2 + bar;
                    flush_text!(i);
                    pieces.push(Piece::Fixed {
                        text: text[i..target_end + 1].to_string(),
                        range: abs + i..abs + target_end + 1,
                    });
                    let alias_start = target_end + 1;
                    let alias_pieces = scan_inline(&text[alias_start..inner_end], abs + alias_start);
                    pieces.extend(alias_pieces);
                    pieces.push(Piece::Fixed { text: "]]".into(), range: abs + inner_end..abs + inner_end + 2 });
                    i = inner_end + 2;
                    text_start = i;
                    continue;
                }
                fixed!(i, inner_end + 2);
            }
        }

        // 图片 ![alt](url)
        if text[i..].starts_with("![") {
            if let Some((label_end, link_end)) = parse_link(text, i + 2) {
                flush_text!(i);
                pieces.push(Piece::Fixed { text: "![".into(), range: abs + i..abs + i + 2 });
                let label_abs = abs + i + 2;
                pieces.extend(scan_inline(&text[i + 2..label_end], label_abs));
                pieces.push(Piece::Fixed {
                    text: text[label_end..link_end].to_string(),
                    range: abs + label_end..abs + link_end,
                });
                i = link_end;
                text_start = i;
                continue;
            }
        }

        // 链接 [text](url) / [text][ref]
        if c == b'[' {
            if let Some((label_end, link_end)) = parse_link(text, i + 1) {
                flush_text!(i);
                pieces.push(Piece::Fixed { text: "[".into(), range: abs + i..abs + i + 1 });
                let label_abs = abs + i + 1;
                pieces.extend(scan_inline(&text[i + 1..label_end], label_abs));
                pieces.push(Piece::Fixed {
                    text: text[label_end..link_end].to_string(),
                    range: abs + label_end..abs + link_end,
                });
                i = link_end;
                text_start = i;
                continue;
            }
        }

        // 自动链接 / 行内 HTML 标签
        if c == b'<' {
            if let Some(q) = text[i + 1..].find('>') {
                let inner = &text[i + 1..i + 1 + q];
                let lower = inner.to_ascii_lowercase();
                let is_link = lower.starts_with("http://")
                    || lower.starts_with("https://")
                    || lower.starts_with("mailto:")
                    || (inner.contains('@') && !inner.contains(' '));
                let is_tag = inner.starts_with('/')
                    || inner.starts_with('!')
                    || inner.chars().next().map(|ch| ch.is_ascii_alphabetic()).unwrap_or(false);
                if is_link || is_tag {
                    fixed!(i, i + 1 + q + 1);
                }
            }
        }

        // 数学公式：$$ 优先
        if text[i..].starts_with("$$") {
            if let Some(q) = text[i + 2..].find("$$") {
                fixed!(i, i + 2 + q + 2);
            }
        }
        if c == b'$' && i + 1 < len {
            let next = text[i + 1..].chars().next().unwrap_or(' ');
            if !next.is_whitespace() && next != '$' {
                // 行内公式不允许跨行：扫描上限截到当前行尾，避免价格类文本每个 `$`
                // 都向后扫完整篇（TS md.ts 的 mathClosers 同口径）。
                let line_end = text[i..].find('\n').map(|q| i + q).unwrap_or(len);
                let mut j = i + 1;
                while j < line_end {
                    j = next_char(text, j);
                    if j >= line_end {
                        break;
                    }
                    if bytes.get(j) == Some(&b'$') {
                        let prev = text[..j].chars().next_back().unwrap_or(' ');
                        let after = text[j + 1..].chars().next();
                        if !prev.is_whitespace() && !after.map(|x| x.is_ascii_digit()).unwrap_or(false) {
                            fixed!(i, j + 1);
                        }
                    }
                }
            }
        }

        // Obsidian 注释 %%...%%
        if text[i..].starts_with("%%") {
            if let Some(q) = text[i + 2..].find("%%") {
                fixed!(i, i + 2 + q + 2);
            }
        }

        // 高亮 ==...==：只把 == 作为固定标记，中间文字照常翻译
        if text[i..].starts_with("==") {
            fixed!(i, i + 2);
        }

        // 强调标记（* _ ~）：标记固定，内容继续扫描
        if matches!(c, b'*' | b'_' | b'~') {
            let n = run_len(bytes, i, c).min(3);
            if n > 0 {
                fixed!(i, i + n);
            }
        }

        // Emoji 短代码 :smile:
        if c == b':' {
            if let Some(q) = text[i + 1..].find(':') {
                let name = &text[i + 1..i + 1 + q];
                if !name.is_empty()
                    && name.len() <= 32
                    && name.chars().all(|x| x.is_ascii_alphanumeric() || matches!(x, '_' | '+' | '-'))
                {
                    fixed!(i, i + 1 + q + 1);
                }
            }
        }

        // Obsidian 行内 #tag
        if c == b'#' {
            let prev_ok = i == 0 || text[..i].chars().next_back().map(|x| x.is_whitespace()).unwrap_or(true);
            if prev_ok {
                let mut j = i + 1;
                while j < len {
                    let ch = text[j..].chars().next().unwrap();
                    if ch.is_alphanumeric() || matches!(ch, '_' | '-' | '/') {
                        j += ch.len_utf8();
                    } else {
                        break;
                    }
                }
                if j > i + 1 && !text[j..].starts_with([' ', '\t']) {
                    fixed!(i, j);
                }
            }
        }

        // 裸 URL
        if text[i..].starts_with("http://") || text[i..].starts_with("https://") {
            let mut j = i;
            while j < len {
                let ch = text[j..].chars().next().unwrap();
                if ch.is_whitespace() || matches!(ch, ')' | ']' | '>') {
                    break;
                }
                j += ch.len_utf8();
            }
            while j > i && matches!(text[..j].chars().next_back(), Some('.' | ',' | ';' | ':' | '!' | '?')) {
                j -= 1;
            }
            if j > i {
                fixed!(i, j);
            }
        }

        // Obsidian 块 ID ^abc（行尾）
        if c == b'^' {
            let prev_ok = i == 0 || text[..i].chars().next_back().map(|x| x.is_whitespace()).unwrap_or(true);
            if prev_ok {
                let mut j = i + 1;
                while j < len {
                    let ch = text[j..].chars().next().unwrap();
                    if ch.is_alphanumeric() || ch == '-' || ch == '_' {
                        j += ch.len_utf8();
                    } else {
                        break;
                    }
                }
                if j > i + 1 && text[j..].trim().is_empty() {
                    fixed!(i, j);
                }
            }
        }

        i = next_char(text, i);
    }
    flush_text!(len);
    pieces
}

/// 解析 `]（url）` / `][ref]` 结构；返回 (label_end, link_end)。
fn parse_link(text: &str, label_start: usize) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut i = label_start;
    let mut depth = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 1;
                if i < bytes.len() {
                    i += utf8_len(bytes[i]);
                }
                continue;
            }
            b'[' => depth += 1,
            b']' => {
                if depth == 0 {
                    let label_end = i;
                    let after = &text[i + 1..];
                    if after.starts_with('(') {
                        let mut j = i + 2;
                        let mut pdepth = 1usize;
                        while j < bytes.len() {
                            match bytes[j] {
                                b'\\' => {
                                    j += 1;
                                    if j < bytes.len() {
                                        j += utf8_len(bytes[j]);
                                    }
                                    continue;
                                }
                                b'(' => pdepth += 1,
                                b')' => {
                                    pdepth -= 1;
                                    if pdepth == 0 {
                                        return Some((label_end, j + 1));
                                    }
                                }
                                _ => {}
                            }
                            j += utf8_len(bytes[j]);
                        }
                        return None;
                    }
                    if after.starts_with('[') {
                        if let Some(q) = after.find(']') {
                            return Some((label_end, i + 1 + q + 1));
                        }
                    }
                    return None;
                }
                depth = depth.saturating_sub(1);
            }
            _ => {}
        }
        i += utf8_len(bytes[i]);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(src: &str) -> SegmentResult {
        segment_markdown(src, &SegmentOptions::default())
    }

    fn assert_identity(src: &str) {
        let r = seg(src);
        let expect = src.strip_prefix(BOM).unwrap_or(src);
        assert_eq!(r.render_identity(src), expect, "恒等渲染必须逐字节一致（BOM 除外）：{src:?}");
    }

    #[test]
    fn identity_corpus() {
        for src in [
            "# 标题\n\n正文 **加粗** 和 `代码`。\n",
            "段落一\r\n段落二  \r\n下一行\r\n",
            "```rust\nfn main() {}\n```\n\n文字\n",
            "~~~\n未闭合？\n~~~\n",
            "| 列一 | 列二 |\n| :--- | ---: |\n| 值一 | `x|y` |\n",
            "> 引用 [!NOTE] 标题\n> 第二行\n",
            "- [ ] 任务\n- [x] 完成\n1. 编号\n",
            "![图片](a.png) 和 [链接](https://example.com) 以及 [[目标|别名]]\n",
            "公式 $a+b$ 与 $$x$$；价格 $5 到 $10。\n",
            "---\ntitle: 标题\ntags: [a, b]\n---\n\n正文\n",
            "脚注[^1]\n\n[^1]: 说明\n",
            "==高亮== #标签 :smile: ^block\n",
            "<!-- 注释 -->\n<div>block</div>\n\n正文\n",
            "\u{FEFF}# BOM 文档\n",
            "Setext\n=====\n\n正文\n",
        ] {
            assert_identity(src);
        }
    }

    #[test]
    fn headings_and_paragraph_segments() {
        let r = seg("# 快速开始\n\n运行 `folio dev`，然后打开 [设置](https://example.com)。\n");
        assert_eq!(r.segments.len(), 2);
        assert_eq!(r.segments[0].kind, SegmentKind::Heading);
        assert_eq!(r.segments[0].text_total(), "快速开始");
        let p = &r.segments[1];
        assert_eq!(p.kind, SegmentKind::Paragraph);
        assert!(p.pieces.iter().any(|x| matches!(x, Piece::Fixed { text, .. } if text == "`folio dev`")));
        assert!(p
            .pieces
            .iter()
            .any(|x| matches!(x, Piece::Fixed { text, .. } if text.contains("https://example.com"))));
    }

    #[test]
    fn fences_are_not_segmented() {
        let r = seg("```\n# not heading\n```\n\n正文\n");
        assert_eq!(r.segments.len(), 1);
        assert_eq!(r.segments[0].text_total(), "正文");
    }

    #[test]
    fn frontmatter_only_whitelisted_values() {
        let opts = SegmentOptions { translate_frontmatter: true };
        let r = segment_markdown("---\ntitle: 标题\ntags: [a]\n---\n", &opts);
        assert_eq!(r.segments.len(), 1);
        assert_eq!(r.segments[0].kind, SegmentKind::FrontMatterValue);
        assert_eq!(r.segments[0].text_total(), "标题");
    }

    #[test]
    fn table_cells_are_separate() {
        let r = seg("| 甲 | 乙 |\n| --- | --- |\n| 丙 | 丁 |\n");
        let texts: Vec<String> = r.segments.iter().map(|s| s.text_total()).collect();
        assert_eq!(texts, vec!["甲", "乙", "丙", "丁"]);
    }

    #[test]
    fn math_and_obsidian_stay_fixed() {
        let r = seg("价格 $5 到 $10，公式 $x$，嵌入 ![[a.png]]，注释 %%秘密%%\n");
        let fixed: String = r.segments[0]
            .pieces
            .iter()
            .filter_map(|p| match p {
                Piece::Fixed { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert!(fixed.contains("$x$"));
        assert!(fixed.contains("![[a.png]]"));
        assert!(fixed.contains("%%秘密%%"));
        assert!(!r.segments[0].text_total().contains("秘密"));
    }

    #[test]
    fn double_dollar_is_single_fixed_piece() {
        let r = seg("公式 $$x$$ 与 $y$。\n");
        let fixed: Vec<&str> = r.segments[0]
            .pieces
            .iter()
            .filter_map(|p| match p {
                Piece::Fixed { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(fixed, vec!["$$x$$", "$y$"]);
    }
}
