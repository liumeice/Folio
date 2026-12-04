/* 阅读标注书签：多级锚点重定位（方案《Folio 阅读标注书签 .mk 同目录存储方案》§5.3）。
 * 纯函数、不碰 DOM —— Reader 把当前渲染的“逐行文本表”（行号 1 起）传进来即可单测。
 * 定位口径（2026-12-01 需求方定夺）：直接取选择文本和所在行号，不按标题/章节兜底。
 * 定位顺序：原行命中（含跨行选区） → 全文唯一 quote → 上文+quote+下文唯一命中 → 失效（保留不删）。 */
import { DEFAULT_BOOKMARK_COLOR } from "./bookmarkColors.ts";
import type { Bookmark, BookmarkFile } from "./types";

export interface BlockView {
  /** 1 起源码行号（按渲染行逐条，可为跨行段落中的某一行） */
  line: number;
  /** 该渲染行的文本（未归一化） */
  text: string;
}
export interface HeadingView {
  line: number;
  text: string;
}
export type BmkState = "ok" | "moved" | "dead";
export interface ResolvedBookmark {
  bm: Bookmark;
  /** 解析后的 1 起源码行号 */
  line: number;
  state: BmkState;
}

/** 空白归一：定位比较口径（换行/连续空白折叠成一个空格） */
export function bmkNorm(s: string | null | undefined): string {
  return String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
}
/** 去全部空白：中文选区跨行时空白位置不稳定，折叠成单空格仍可能与原文不匹配，
 *  再兜一层"去空白包含"比较（英文场景有极小误配风险，书签场景可接受）。 */
const bmkBare = (s: string | null | undefined) => String(s ?? "").replace(/\s+/g, "");
function bmkHas(hay: string, needle: string): boolean {
  return hay.includes(needle) || bmkBare(hay).includes(bmkBare(needle));
}
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

export function resolveBookmarks(file: BookmarkFile | null | undefined, blocks: BlockView[]): ResolvedBookmark[] {
  const list = file?.bookmarks ?? [];
  const maxLine = blocks.reduce((m, b) => Math.max(m, b.line), 0);
  const idxOf = (line: number) => blocks.findIndex((b) => b.line === line);
  /** startLine 起连续行（跨行选区）拼接文本 */
  const joinedFrom = (at: number, endLine: number): string => {
    let joined = blocks[at].text;
    for (let j = at + 1; j < blocks.length && blocks[j].line <= endLine; j++) joined += " " + blocks[j].text;
    return joined;
  };
  return list.map((bm) => {
    const a = bm.anchor;
    const quote = bmkNorm(a.quote);
    if (quote) {
      // ① 原行命中：单行文本直接比对；跨行选区按 startLine..endLine 连续行拼接后比对
      const at = idxOf(a.startLine);
      if (at >= 0) {
        if (bmkHas(bmkNorm(blocks[at].text), quote)) return { bm, line: a.startLine, state: "ok" as const };
        if (a.endLine > a.startLine && bmkHas(bmkNorm(joinedFrom(at, a.endLine)), quote)) {
          return { bm, line: a.startLine, state: "ok" as const };
        }
      }
      // ② 全文唯一 quote 命中（文本被移动过）
      const hits = blocks.filter((b) => bmkHas(bmkNorm(b.text), quote));
      if (hits.length === 1) return { bm, line: hits[0].line, state: "moved" as const };
      // ③ 上文+quote+下文唯一命中
      const ctx = bmkNorm((a.prefix ?? "") + (a.quote ?? "") + (a.suffix ?? ""));
      if (ctx.length > quote.length) {
        const hits2 = blocks.filter((b) => bmkHas(bmkNorm(b.text), ctx));
        if (hits2.length === 1) return { bm, line: hits2[0].line, state: "moved" as const };
      }
      return {
        bm,
        line: Math.max(1, Math.min(a.startLine, Math.max(1, maxLine))),
        state: "dead" as const,
      };
    }
    // 行书签：越界夹到末尾并标记位置可能变化
    if (maxLine > 0 && a.startLine > maxLine) return { bm, line: maxLine, state: "moved" as const };
    return { bm, line: Math.max(1, a.startLine), state: "ok" as const };
  });
}

function newId(): string {
  try {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  } catch {
    /* 老内核无 randomUUID */
  }
  return "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** 由阅读窗选区创建书签：quote/前后文取渲染文本（与重定位比较同口径），行号 1 起。 */
export function newRangeBookmark(args: {
  line: number;
  endLine?: number;
  quote: string;
  blockText: string;
  section?: string;
  sectionLine?: number;
}): Bookmark {
  const quote = clip(bmkNorm(args.quote), 500);
  const bt = bmkNorm(args.blockText);
  const idx = quote ? bt.indexOf(quote) : -1;
  const prefix = idx > 0 ? clip(bt.slice(Math.max(0, idx - 64), idx), 64) : undefined;
  const suffix = idx >= 0 ? clip(bt.slice(idx + quote.length, idx + quote.length + 64), 64) || undefined : undefined;
  const now = new Date().toISOString();
  return {
    id: newId(),
    kind: "range",
    anchor: {
      startLine: args.line,
      endLine: args.endLine ?? args.line,
      quote,
      prefix,
      suffix,
      section: args.section,
      sectionLine: args.sectionLine,
    },
    note: "",
    color: DEFAULT_BOOKMARK_COLOR,
    createdAt: now,
    updatedAt: now,
  };
}

/** 行书签（无选中文字，按源码行） */
export function newLineBookmark(line: number, section?: string, sectionLine?: number): Bookmark {
  const now = new Date().toISOString();
  return {
    id: newId(),
    kind: "line",
    anchor: { startLine: line, endLine: line, section, sectionLine },
    note: "",
    color: DEFAULT_BOOKMARK_COLOR,
    createdAt: now,
    updatedAt: now,
  };
}
