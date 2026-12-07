/* Markdown 插入模板的纯函数层（方案 N-CTX-01 §3/§4）。
 * 所有函数只做字符串计算：输入源文本 + 选区/光标，输出一次连续替换 + 新选区，
 * 由编辑器侧一次性 dispatch（一次 Ctrl+Z 撤销整段）。不碰 DOM、不碰 CodeMirror。
 * 多语言（设计 §4.6.7，P4b）：占位文案经可选 InsertLabels 传入；缺省=zh-CN 目录中文
 *  （只读静态目录，不依赖 locale/t()，纯函数与现有测试不受影响）。
 * 生成时跟随当前 UI 语言（Overlays 编辑菜单传入），写入文档后不回改（2026-11-24 定夺）。 */
import { zhCN } from "./i18n/catalog/zh-CN.ts";
import { frontMatterEnd, splitSrcLines } from "./md.ts";

export type ListKind = "ul" | "ol" | "task";
export type WrapKind = "bold" | "italic" | "code" | "strike" | "link";
/** GitHub 风格标注块类型（口径对齐原型 editor-ctxmenu.html 与 md.ts 的 GFM Callouts） */
export type CalloutKind = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

/** 插入模板占位文案（P4b）：由 Overlays 菜单在构造命令时用 t() 生成；
 *  不传则回落 zh-CN 目录中文（纯函数缺省，与旧输出逐字一致）。 */
export interface InsertLabels {
  /** 表头列名：列1 / Column 1 */
  column: (n: number) => string;
  /** 图片 alt 占位：描述 / description */
  imageAlt: string;
  /** 图片路径占位：images/文件名.png / images/filename.png（images/ 目录名保持字面） */
  imagePath: string;
  /** 链接文字占位：文本 / text */
  linkText: string;
  /** 链接 URL 占位：url（中英同串） */
  linkUrl: string;
}

const zhMsg = (k: string): string => (zhCN as unknown as Record<string, string>)[k];

export const DEFAULT_INSERT_LABELS: InsertLabels = {
  column: (n) => zhMsg("markdown.insert.column").replace("{index}", String(n)),
  imageAlt: zhMsg("markdown.insert.imageAlt"),
  imagePath: zhMsg("markdown.insert.imagePath"),
  linkText: zhMsg("markdown.insert.linkText"),
  linkUrl: zhMsg("markdown.insert.linkUrl"),
};

/** 编辑窗右键菜单的命令（EditorBridge 执行，菜单只负责发命令） */
export type EditorCmd =
  | { kind: "table"; cols: number; rows: number; labels?: InsertLabels }
  | { kind: "code"; lang: string }
  | { kind: "heading"; level: number }
  | { kind: "callout"; callout: CalloutKind }
  | { kind: "emoji"; text: string }
  | { kind: "image"; labels?: InsertLabels }
  | { kind: "link"; labels?: InsertLabels }
  | { kind: "hr" }
  | { kind: "yaml" }
  | { kind: "wrap"; style: WrapKind }
  | { kind: "list"; list: ListKind | "quote" }
  | { kind: "clip"; action: "cut" | "copy" | "paste" | "delete" | "selectAll" };

/** from/to=替换区间；selFrom/selTo=替换后的绝对选区 */
export interface EditOp {
  from: number;
  to: number;
  insert: string;
  selFrom: number;
  selTo: number;
}

interface LineSpan {
  start: number;
  end: number;
  text: string;
}

function lineAt(src: string, pos: number): LineSpan {
  const p = Math.max(0, Math.min(src.length, pos));
  // p=0 单独处理：lastIndexOf 会把负 fromIndex 夹成 0，反而把第 0 位的换行当成上一行行尾
  const start = p === 0 ? 0 : src.lastIndexOf("\n", p - 1) + 1;
  let end = src.indexOf("\n", p);
  if (end < 0) end = src.length;
  return { start, end, text: src.slice(start, end) };
}

/** 选区覆盖到的完整行范围（选区结束落在行首时不含该空行） */
function lineRange(src: string, from: number, to: number): { a: LineSpan; b: LineSpan } {
  const a = lineAt(src, from);
  let b = lineAt(src, to);
  if (to > from && b.start === to && b.end > b.start) b = lineAt(src, to - 1);
  return { a, b };
}

const leadingWs = (s: string) => s.match(/^\s*/)?.[0] ?? "";

/** 块级模板：独占一行；非空行/行中位置自动补前后空行（文档首尾不补多余空行）。
 *  caretOffset / selFrom / selTo 相对 block 首字符。 */
export function insertBlock(
  src: string,
  from: number,
  to: number,
  block: string,
  caretOffset: number,
  selFrom?: number,
  selTo?: number,
): EditOp {
  const pos = Math.max(from, to);
  const line = lineAt(src, pos);
  const emptyLine = line.text.trim() === "";
  const changeFrom = emptyLine ? line.start : line.end;
  const changeTo = emptyLine ? line.end : line.end;
  // 非空行：先另起一行，再留一个空行（方案 §3.1「自动补前后空行」）
  const prefix = emptyLine ? "" : "\n\n";
  // 插入行之后是否还有正文：有则补一个空行把块与正文隔开
  const nextStart = line.end < src.length ? line.end + 1 : -1;
  let nextText = "";
  if (nextStart >= 0) {
    const nl = src.indexOf("\n", nextStart);
    nextText = src.slice(nextStart, nl < 0 ? src.length : nl);
  }
  const suffix = nextStart >= 0 && nextText.trim() !== "" ? "\n" : "";
  const insert = prefix + block + suffix;
  const base = changeFrom + prefix.length;
  const selA = selFrom != null ? base + selFrom : base + caretOffset;
  const selB = selTo != null ? base + selTo : selA;
  return { from: changeFrom, to: changeTo, insert, selFrom: selA, selTo: selB };
}

/** 表格：rows 含表头行；输出 M-1 行数据行。光标进第一格。 */
export function tableOp(
  src: string,
  from: number,
  to: number,
  cols: number,
  rows: number,
  labels: InsertLabels = DEFAULT_INSERT_LABELS,
): EditOp {
  const c = Math.max(1, Math.min(8, Math.floor(cols)));
  const r = Math.max(2, Math.min(6, Math.floor(rows)));
  const head = "| " + Array.from({ length: c }, (_, i) => labels.column(i + 1)).join(" | ") + " |";
  const sep = "| " + Array(c).fill("---").join(" | ") + " |";
  const data = "| " + Array(c).fill("").join(" | ") + " |";
  const text = [head, sep, ...Array(r - 1).fill(data)].join("\n");
  return insertBlock(src, from, to, text, 2);
}

export function codeBlockOp(src: string, from: number, to: number, lang: string): EditOp {
  const fence = "```" + (lang || "");
  if (from !== to) {
    const sel = src.slice(from, to);
    const insert = fence + "\n" + sel + "\n```";
    return { from, to, insert, selFrom: from + fence.length + 1, selTo: from + fence.length + 1 + sel.length };
  }
  return insertBlock(src, from, to, fence + "\n\n```", fence.length + 1);
}

/** 标注块 `> [!KIND]`（原型 2026-11-19 口径）：
 *  有选区：选中各行转引用（去已有 > 前缀再加重加，保留缩进），上方插类型行，选区盖住正文；
 *  单光标：整块插入 `> [!KIND]\n> `，光标停末行引用标记后。 */
export function calloutOp(src: string, from: number, to: number, kind: CalloutKind): EditOp {
  const head = `> [!${kind}]\n`;
  if (from !== to) {
    const { a, b } = lineRange(src, from, to);
    const body = src
      .slice(a.start, b.end)
      .split("\n")
      .map((l) => {
        const ws = leadingWs(l);
        return ws + "> " + l.slice(ws.length).replace(/^>[ \t]?/, "");
      })
      .join("\n");
    const insert = head + body;
    return { from: a.start, to: b.end, insert, selFrom: a.start + head.length, selTo: a.start + insert.length };
  }
  const text = head + "> ";
  return insertBlock(src, from, to, text, text.length);
}

/** Emoji 行内插入（原型 2026-11-19 insertInline 口径）：有选区则替换，光标停文本之后。
 *  text 为短代码（`:smile:`）或 Unicode 字符，长度按 UTF-16 码元计，与 CM6 位置同系。 */
export function emojiOp(_src: string, from: number, to: number, text: string): EditOp {
  const pos = from + text.length;
  return { from, to, insert: text, selFrom: pos, selTo: pos };
}

export function imageOp(src: string, from: number, to: number, labels: InsertLabels = DEFAULT_INSERT_LABELS): EditOp {
  // 选区盖住 alt 占位（长度随语言变化，不能像旧版一样硬编码 2..4）
  const block = `![${labels.imageAlt}](${labels.imagePath})`;
  return insertBlock(src, from, to, block, 2, 2, 2 + labels.imageAlt.length);
}

export function linkOp(src: string, from: number, to: number, labels: InsertLabels = DEFAULT_INSERT_LABELS): EditOp {
  if (from !== to) return wrapOp(src, from, to, "link");
  const block = `[${labels.linkText}](${labels.linkUrl})`;
  return insertBlock(src, from, to, block, 1, 1, 1 + labels.linkText.length);
}

export function hrOp(src: string, from: number, to: number): EditOp {
  return insertBlock(src, from, to, "---", 3);
}

/* YAML 头（front matter）只认文档首行，所以固定插到最前而不是光标处；
 * src 只需传文档开头片段（判定看首个 front matter 区）。开头已有 YAML 头 → null，
 * 由调用方提示、不重复插入。非空文档与正文之间留一个空行（原有前导换行不吞）。 */
export const YAML_HEADER = "---\nname: \ndescription: \n---";
export const YAML_CARET = "---\nname: ".length;

export function yamlOp(src: string): EditOp | null {
  if (frontMatterEnd(splitSrcLines(src)) >= 0) return null;
  const sep = src ? (src.startsWith("\n") ? "\n" : "\n\n") : "";
  return { from: 0, to: 0, insert: YAML_HEADER + sep, selFrom: YAML_CARET, selTo: YAML_CARET };
}

/** 行前缀：标题替换原有级别前缀；引用去掉已有 > 后重加。选区逐行处理。 */
export function prefixLinesOp(src: string, from: number, to: number, kind: "heading" | "quote", level = 1): EditOp {
  const { a, b } = lineRange(src, from, to);
  const lines = src.slice(a.start, b.end).split("\n");
  let firstPrefix = "";
  const out = lines.map((line, i) => {
    const indent = leadingWs(line);
    let rest = line.slice(indent.length);
    if (kind === "heading") {
      rest = rest.replace(/^#{1,6}[ \t]+/, "");
      firstPrefix = "#".repeat(level) + " ";
      return indent + firstPrefix + rest;
    }
    rest = rest.replace(/^>[ \t]?/, "");
    firstPrefix = "> ";
    return indent + firstPrefix + rest;
  });
  const insert = out.join("\n");
  const selFrom = a.start + leadingWs(lines[0]).length + firstPrefix.length;
  const selTo = from === to ? selFrom : a.start + insert.length;
  return { from: a.start, to: b.end, insert, selFrom, selTo };
}

export function wrapOp(src: string, from: number, to: number, style: WrapKind): EditOp {
  const sel = src.slice(from, to);
  if (style === "link") {
    const insert = `[${sel}](url)`;
    const caret = from + sel.length + 3; // "](“ 之后
    return { from, to, insert, selFrom: caret, selTo: caret };
  }
  const [l, r] =
    style === "bold" ? ["**", "**"] : style === "italic" ? ["*", "*"] : style === "code" ? ["`", "`"] : ["~~", "~~"];
  const insert = l + sel + r;
  return { from, to, insert, selFrom: from + l.length, selTo: from + l.length + sel.length };
}

/* ── 格式切换（N-CTX-02，2026-12-07）──────────────
 * 纯字符串判定：只认菜单自身产生的规范标记；判定失败返回 null，由编辑器不写入。
 * 语义：第一次应用，第二次取消；一次 EditOp 仍是一个 CM6 事务。 */

type InlineWrap = Exclude<WrapKind, "link">;

interface WrapSpec {
  ch: string; // 标记字符
  unit: number; // 本样式占用的标记长度
  layerOk: (run: number) => boolean; // 该长度 run 是否可视为本样式的一层
}

const WRAP_SPEC: Record<InlineWrap, WrapSpec> = {
  bold: { ch: "*", unit: 2, layerOk: (n) => n >= 2 },
  italic: { ch: "*", unit: 1, layerOk: (n) => n === 1 || n === 3 },
  strike: { ch: "~", unit: 2, layerOk: (n) => n === 2 },
  code: { ch: "`", unit: 1, layerOk: (n) => n === 1 },
};

const runBefore = (src: string, pos: number, ch: string): number => {
  let n = 0;
  for (let i = pos - 1; i >= 0 && src[i] === ch; i--) n++;
  return n;
};
const runAfter = (src: string, pos: number, ch: string): number => {
  let n = 0;
  for (let i = pos; i < src.length && src[i] === ch; i++) n++;
  return n;
};
/** run 起点前有奇数个反斜杠 → 该 run 是字面量，不是标记 */
const isEscaped = (src: string, runStart: number): boolean => {
  let n = 0;
  for (let i = runStart - 1; i >= 0 && src[i] === "\\"; i--) n++;
  return n % 2 === 1;
};

/** 行内格式切换：选区含标记 / 两侧紧邻标记 → 去掉一层；残缺标记 → null；否则应用。 */
export function toggleWrapOp(src: string, from: number, to: number, style: InlineWrap): EditOp | null {
  if (from >= to) return null; // P0：无选区由菜单置灰；不在此处造空标记
  const spec = WRAP_SPEC[style];
  const sel = src.slice(from, to);

  // 1) 选区自身含标记：去掉一层，保留更长 run 的剩余层（*** → 去粗留斜 / 去斜留粗）
  let a = runAfter(src, from, spec.ch);
  let b = runBefore(src, to, spec.ch);
  if (a > 0 && isEscaped(src, from)) a = 0;
  if (b > 0 && isEscaped(src, to - b)) b = 0;
  if (a > 0 || b > 0) {
    if (a !== b || !spec.layerOk(a)) return null;
    if (a + b > sel.length) return null;
    const inner = sel.slice(a, sel.length - b);
    if (style === "code" && inner.includes("`")) return null;
    const keep = spec.ch.repeat(a - spec.unit);
    return {
      from,
      to,
      insert: keep + inner + keep,
      selFrom: from + keep.length,
      selTo: from + keep.length + inner.length,
    };
  }

  // 2) 选区两侧紧邻标记：去掉一层；run 更长时保留外层
  let left = runBefore(src, from, spec.ch);
  let right = runAfter(src, to, spec.ch);
  if (left > 0 && isEscaped(src, from - left)) left = 0;
  if (right > 0 && isEscaped(src, to)) right = 0;
  if (left > 0 || right > 0) {
    if (left !== right) return null; // 标记残缺，不写
    if (!spec.layerOk(left)) return wrapOp(src, from, to, style); // 如 **text** 点斜体 → 应用斜体
    if (style === "code" && sel.includes("`")) return null;
    const leftStart = from - left;
    const keep = spec.ch.repeat(left - spec.unit);
    const selFrom = leftStart + keep.length;
    return {
      from: leftStart,
      to: to + right,
      insert: keep + sel + keep,
      selFrom,
      selTo: selFrom + sel.length,
    };
  }

  // 3) 无标记 → 应用
  return wrapOp(src, from, to, style);
}

/* ── 列表 ─────────────────────────────────────── */

const LIST_RE = /^(\s*)(- \[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)(.*)$/;

function parseList(line: string): { indent: string; kind: ListKind; num: number; rest: string } | null {
  const m = line.match(LIST_RE);
  if (!m) return null;
  const token = m[2];
  const kind: ListKind = /^- \[/.test(token) ? "task" : /^\d/.test(token) ? "ol" : "ul";
  const num = kind === "ol" ? parseInt(token, 10) || 1 : 0;
  return { indent: m[1], kind, num, rest: m[3] };
}

const marker = (kind: ListKind, n: number) => (kind === "ul" ? "- " : kind === "ol" ? `${n}. ` : "- [ ] ");

/** 当前行之前、最近的同缩进有序项编号（允许中间空行；遇到其它非空行即停） */
function prevOrdered(src: string, beforeStart: number, indent: string): number {
  const lines = src.slice(0, beforeStart).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.trim()) continue;
    const p = parseList(line);
    if (p && p.kind === "ol" && p.indent === indent) return p.num;
    return 0;
  }
  return 0;
}

/** 列表：单光标追加/转换一项；选区一次转换各行；每一击独立事务。 */
export function listOp(src: string, from: number, to: number, kind: ListKind): EditOp {
  if (from !== to) {
    const { a, b } = lineRange(src, from, to);
    const lines = src.slice(a.start, b.end).split("\n");
    const firstIndent = parseList(lines[0])?.indent ?? leadingWs(lines[0]);
    let n = prevOrdered(src, a.start, firstIndent);
    const out = lines.map((line) => {
      const p = parseList(line);
      const indent = p ? p.indent : leadingWs(line);
      const rest = p ? p.rest : line.slice(indent.length);
      if (kind === "ol") n += 1;
      return indent + marker(kind, kind === "ol" ? n : 0) + rest;
    });
    const insert = out.join("\n");
    const caret = a.start + insert.length;
    return { from: a.start, to: b.end, insert, selFrom: caret, selTo: caret };
  }

  const line = lineAt(src, from);
  const p = parseList(line.text);
  const indent = p ? p.indent : leadingWs(line.text);

  if (p && p.kind === kind) {
    // 同类项：在下方追加一项（有序续号、沿用缩进）
    const m = marker(kind, kind === "ol" ? p.num + 1 : 0);
    const insert = "\n" + indent + m;
    return { from: line.end, to: line.end, insert, selFrom: line.end + insert.length, selTo: line.end + insert.length };
  }

  const m = marker(kind, kind === "ol" ? prevOrdered(src, line.start, indent) + 1 : 0);
  if (p) {
    // 异类列表：原地换标记，保留内容
    const insert = indent + m + p.rest;
    return {
      from: line.start,
      to: line.end,
      insert,
      selFrom: line.start + indent.length + m.length,
      selTo: line.start + indent.length + m.length,
    };
  }
  if (line.text.trim() === "") {
    const insert = indent + m;
    return {
      from: line.start,
      to: line.end,
      insert,
      selFrom: line.start + insert.length,
      selTo: line.start + insert.length,
    };
  }
  // 普通行：转成列表项，光标停在标记之后
  const insert = indent + m + line.text.slice(indent.length);
  return {
    from: line.start,
    to: line.end,
    insert,
    selFrom: line.start + indent.length + m.length,
    selTo: line.start + indent.length + m.length,
  };
}

/** 列表切换（N-CTX-02）：**有选区**时，全为同类列表 → 去掉标记；否则转换。
 *  单光标（无选区）保持 N-CTX-01 旧语义：同类追加、异类换标记、普通行转列表。
 *  转换/取消后保持行选区，供第二次右键在同一范围取消。 */
export function toggleListOp(src: string, from: number, to: number, kind: ListKind): EditOp {
  if (from !== to) {
    const { a, b } = lineRange(src, from, to);
    const lines = src.slice(a.start, b.end).split("\n");
    const nonEmpty = lines.filter((l) => l.trim() !== "");
    const allSame = nonEmpty.length > 0 && nonEmpty.every((l) => parseList(l)?.kind === kind);
    if (allSame) {
      const insert = lines
        .map((line) => {
          const p = parseList(line);
          return p ? p.rest : line;
        })
        .join("\n");
      return { from: a.start, to: b.end, insert, selFrom: a.start, selTo: a.start + insert.length };
    }
    const op = listOp(src, from, to, kind);
    return { ...op, selFrom: op.from, selTo: op.from + op.insert.length };
  }

  // 2026-12-07 需求方补充：切换只针对“选区含文本”；单光标不改旧追加语义
  return listOp(src, from, to, kind);
}

const QUOTE_RE = /^(\s*)>[ \t]?/;

/** 引用切换（N-CTX-02）：全部已引用 → 去掉一层 >；否则全部加 >；单光标同理。 */
export function toggleQuoteOp(src: string, from: number, to: number): EditOp {
  if (from !== to) {
    const { a, b } = lineRange(src, from, to);
    const lines = src.slice(a.start, b.end).split("\n");
    const nonEmpty = lines.filter((l) => l.trim() !== "");
    const allQuoted = nonEmpty.length > 0 && nonEmpty.every((l) => QUOTE_RE.test(l));
    if (allQuoted) {
      const insert = lines.map((l) => (l.trim() === "" ? l : l.replace(QUOTE_RE, "$1"))).join("\n");
      return { from: a.start, to: b.end, insert, selFrom: a.start, selTo: a.start + insert.length };
    }
    const op = prefixLinesOp(src, from, to, "quote");
    return { ...op, selFrom: op.from, selTo: op.from + op.insert.length };
  }

  const line = lineAt(src, from);
  if (QUOTE_RE.test(line.text)) {
    const insert = line.text.replace(QUOTE_RE, "$1");
    const removed = line.text.length - insert.length;
    const caret = Math.max(line.start, from - removed);
    return { from: line.start, to: line.end, insert, selFrom: caret, selTo: caret };
  }
  return prefixLinesOp(src, from, to, "quote");
}
