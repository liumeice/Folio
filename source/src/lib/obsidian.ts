/* Obsidian Wiki 语法纯解析层（N-OBS-01 / 方案 2026-12-07，P0+P1）。
 * 只做字符串解析：不读文件、不访问 DOM、不发 IPC。
 * 语法依据：docs/设计方案/Obsidian链接嵌入语法_已核验版.md
 * 渲染契约：md.ts 输出 data-ow-* + .ow-*，Reader 负责解析/水合。 */

export type OwAnchorKind = "heading" | "block" | "pdf" | "none" | "unsupported";
export type OwKind = "doc" | "image" | "audio" | "video" | "pdf" | "canvas" | "base" | "unsupported";

export interface OwPiece {
  kind: "link" | "embed";
  /** 原始目标（不含 # 锚点、不含 | 段） */
  target: string;
  anchorKind: OwAnchorKind;
  /** heading: "一级#二级"；block: id；pdf: "page=3&height=400" */
  anchor: string;
  /** 链接显示文本；嵌入为空 */
  alias: string;
  width?: number;
  height?: number;
  /** 语法原文，用于失败态回显 */
  raw: string;
}

export interface WikiParse {
  piece: OwPiece;
  end: number;
}

const DOC_EXT = ["md", "markdown", "txt"];
const IMG_EXT = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];
const AUD_EXT = ["mp3", "wav", "ogg", "flac", "m4a", "3gp"];
const VID_EXT = ["mp4", "webm", "mov", "mkv", "ogv"];

const BT = String.fromCharCode(96); // 反引号

export const owBaseName = (p: string): string => {
  const s = String(p);
  const i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return i < 0 ? s : s.slice(i + 1);
};

export const owExtOf = (t: string): string => {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(t));
  return m ? m[1].toLowerCase() : "";
};

/** 按扩展名分类；无扩展名在链接语境按笔记处理（§5.3；资源必须带扩展名）。 */
export function classifyOwTarget(target: string): OwKind {
  const e = owExtOf(target);
  if (!e) return "doc";
  if (DOC_EXT.includes(e)) return "doc";
  if (IMG_EXT.includes(e)) return "image";
  if (AUD_EXT.includes(e)) return "audio";
  if (VID_EXT.includes(e)) return "video";
  if (e === "pdf") return "pdf";
  if (e === "canvas") return "canvas";
  if (e === "base") return "base";
  return "unsupported";
}

/** 链接/嵌入的目标类型；空目标=当前文档。 */
export function owKindOf(p: OwPiece): OwKind {
  return p.target ? classifyOwTarget(p.target) : "doc";
}

/** 默认显示文本（§4.2，2026-12-07 定夺）：别名 → 同文档锚点 → PDF 文件名 → 目标文件名。
 *  目标里显式写了扩展名（如 `[[Guide.md]]`）时保留，显示 `Guide.md`；没写时按原 basename。 */
export function owDisplayName(p: OwPiece): string {
  if (p.alias) return p.alias;
  if (!p.target) return p.anchorKind === "block" && p.anchor ? "^" + p.anchor : p.anchor || p.raw;
  const nice = owBaseName(p.target);
  if (p.anchorKind === "pdf") return nice;
  if (p.anchorKind === "heading" && p.anchor) return nice + " > " + p.anchor.split("#").join(" > ");
  if (p.anchorKind === "block" && p.anchor) return nice + " ^" + p.anchor;
  return nice;
}

/** 图片尺寸行内样式（§4.4：不写 width/height 属性，避免被 .prose img 规则覆盖）。 */
export function owSizeStyle(w?: number, h?: number): string {
  if (!w) return "";
  if (h) return `width:${w}px;height:${h}px;max-width:100%;object-fit:contain`;
  return `width:${w}px;max-width:100%;height:auto`;
}

/** 从 src[i] 处解析 [[...]] / ![[...]]；不符合语法返回 null（调用方按字面文本继续）。 */
export function parseWiki(src: string, i: number): WikiParse | null {
  const embed = src[i] === "!";
  let s0 = embed ? i + 1 : i;
  if (src[s0] !== "[" || src[s0 + 1] !== "[") return null;
  s0 += 2;
  let inCode = false;
  let j = s0;
  while (j < src.length) {
    const ch = src[j];
    if (ch === "\n") return null; // Wiki 语法单行（§4.2）
    if (ch === "\\" && src[j + 1] === "|") {
      j += 2;
      continue;
    }
    if (ch === BT) {
      inCode = !inCode;
      j++;
      continue;
    }
    if (ch === "]" && src[j + 1] === "]" && !inCode) break;
    j++;
  }
  if (j >= src.length) return null;
  const end = j + 2;
  // `[[foo]](url)` / `![[foo]](url)` 回退标准 Markdown 链接/图片（§4.2/§4.3）
  if (src[end] === "(" || src[end] === "[") return null;
  const inner = src.slice(s0, j);
  if (!inner.trim()) return null;

  const segs = inner.split("|").map((x, k, arr) => (k < arr.length - 1 ? x.replace(/\\$/, "") : x));
  const first = segs[0].trim();
  let alias = segs.length > 1 ? segs.slice(1).join("|").trim() : "";
  let target = first;
  let anchor = "";
  let anchorKind: OwAnchorKind = "none";

  const searchForm = first.startsWith("##") || first.startsWith("^^");
  const hash = searchForm ? -1 : first.indexOf("#");
  if (hash >= 0) {
    target = first.slice(0, hash);
    anchor = first.slice(hash + 1);
    const id = anchor.startsWith("^") ? anchor.slice(1) : "";
    if (id) {
      anchorKind = isOwBlockId(id) ? "block" : "heading";
      anchor = id;
    } else if (anchor.startsWith("##")) {
      anchorKind = "unsupported";
      anchor = anchor.slice(2);
    } else if (target && classifyOwTarget(target) === "pdf" && /^(page=|height=)/.test(anchor)) {
      anchorKind = "pdf";
    } else {
      anchorKind = "heading";
    }
  }
  if (searchForm) {
    anchorKind = "unsupported";
    anchor = first.slice(2);
    target = "";
    alias = alias || anchor;
  }

  let width: number | undefined;
  let height: number | undefined;
  if (embed && anchorKind !== "unsupported" && segs.length > 1) {
    for (const seg of segs.slice(1)) {
      const m = /^(\d+)(?:[x×](\d+))?$/.exec(seg.trim());
      if (!m) continue;
      const w = Number(m[1]);
      const h = m[2] ? Number(m[2]) : undefined;
      if (w > 0) {
        width = w;
        height = h && h > 0 ? h : undefined;
        break; // 第一个匹配段生效（§4.3）
      }
    }
    alias = ""; // 嵌入的 | 段只用于尺寸，不识别 Alt
  }

  if (!target.trim() && !anchor.trim()) return null;
  return {
    end,
    piece: {
      kind: embed ? "embed" : "link",
      target: target.trim(),
      anchor,
      anchorKind,
      alias,
      width,
      height,
      raw: src.slice(i, end),
    },
  };
}

/** `![Alt|600]` / `![600x400]` → alt + 尺寸；末段非数字时整段仍是 alt（§4.4）。 */
export function splitMdImageAlt(label: string): { alt: string; width?: number; height?: number } {
  const raw = String(label);
  const segs = raw.split("|");
  if (segs.length === 1) {
    const m0 = /^(\d+)(?:[x×](\d+))?$/.exec(raw.trim());
    if (m0 && Number(m0[1]) > 0) return { alt: "", width: Number(m0[1]), height: m0[2] ? Number(m0[2]) : undefined };
    return { alt: raw };
  }
  const last = segs[segs.length - 1].trim();
  const m = /^(\d+)(?:[x×](\d+))?$/.exec(last);
  if (m && Number(m[1]) > 0)
    return {
      alt: segs.slice(0, -1).join("|"),
      width: Number(m[1]),
      height: m[2] ? Number(m[2]) : undefined,
    };
  return { alt: raw };
}

/* ── P2 块 ID（§18.1）纯文本口径 ─────────────────────────────────────────── */
export const OW_BLOCK_ID_RE = /^[A-Za-z0-9-]{1,64}$/;

export function isOwBlockId(id: string): boolean {
  return OW_BLOCK_ID_RE.test(String(id));
}

/** 行尾块 ID：`<内容><空白>^id`；返回剥离后的文本与 id。`\^id`、空内容不识别。 */
export function splitOwBlockIdSuffix(line: string): { text: string; id?: string } {
  const s = String(line);
  const m = /(^|[ \t])\^([A-Za-z0-9-]{1,64})[ \t]*$/.exec(s);
  if (!m) return { text: s };
  const before = s.slice(0, m.index);
  if (!before.trim()) return { text: s }; // 纯 ^id 是独立行形态，不是行尾形态
  return { text: before.replace(/[ \t]+$/, ""), id: m[2] };
}

/** 只去掉一个行尾合法块 ID（含前置空白）；不是块 ID 时原样返回。 */
export function stripOwBlockIdText(s: string): string {
  return splitOwBlockIdSuffix(s).text;
}

/** 独立 ID 行：顶格 `^id`，前后不能再有内容（缩进不识别）。 */
export function owStandaloneBlockId(line: string): string | null {
  const m = /^\^([A-Za-z0-9-]{1,64})[ \t]*$/.exec(String(line));
  return m ? m[1] : null;
}

/** 在整篇源码中找覆盖 pos 的 Wiki token（编辑器 Ctrl+Click / Ctrl+Enter 用）。 */
export function findOwTokenAt(src: string, pos: number): { piece: OwPiece; start: number; end: number } | null {
  const text = String(src);
  let lineStart = 0;
  const n = text.length;
  while (lineStart <= n) {
    let lineEnd = text.indexOf("\n", lineStart);
    if (lineEnd < 0) lineEnd = n;
    const line = text.slice(lineStart, lineEnd);
    for (let j = 0; j < line.length; j++) {
      const c = line[j];
      if (c !== "[" && c !== "!") continue;
      if (c === "[" && j > 0 && line[j - 1] === "!") continue; // 嵌入从 ! 起算
      const w = parseWiki(line, j);
      if (!w) continue;
      const start = lineStart + j;
      const end = lineStart + w.end;
      if (pos >= start && pos <= end) return { piece: w.piece, start, end };
      j = w.end - 1;
    }
    if (lineEnd >= n) break;
    lineStart = lineEnd + 1;
  }
  return null;
}

/** 标题归一（§4.5）：去行内标记 → 折叠空白 → trim → 小写。 */
export function normalizeOwHeading(input: string): string {
  return stripOwBlockIdText(String(input))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~=]/g, "")
    .replace(/\\/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
