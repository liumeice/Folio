/* CodeMirror 6 编辑器：行号/语法高亮/软换行原生自带（FR-7.1）。
 * 与 store 联动：onChange → setDraft；同时注册 EditorBridge 供滚动同步与大纲编辑态定位
 * （v1.2 一把尺：小数源码行号 lineFloat，方案 §4.1(c)(d)）：
 *  topLine() —— 视口顶 → 小数行号（软换行按可视块折算，非整行吸附）；
 *  jumpToLine(lineFloat) —— scrollIntoView 贴整行 + 下一帧 coordsAtPos 精确对齐视口顶。 */

import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentLess, indentMore, insertTab } from "@codemirror/commands";
import {
  bracketMatching,
  defaultHighlightStyle,
  foldedRanges,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { lintKeymap } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension, RangeSet } from "@codemirror/state";
import {
  crosshairCursor,
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  GutterMarker,
  gutterLineClass,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { formatSelectionOrDocument } from "../lib/actions";
import { api } from "../lib/api";
import { editLabel, historyDepths, redoOnce, undoOnce } from "../lib/editorHistory";
import {
  emptyJournal,
  historySnippet,
  type JournalState,
  type JournalStep,
  reduceJournal,
  txTexts,
} from "../lib/editorJournal";
import { detectEol, withEol } from "../lib/eol";
import { t, tp } from "../lib/i18n";
import { indentBlockLines, renumberOrderedBlock, splitListLine } from "../lib/listNumbers";
import { typesetMathIn } from "../lib/mathjax";
import { blockIdsOfSrc, headingsOfSrc, mdToHtml, setSoftBreakBr } from "../lib/md";
import { md } from "../lib/mdEditor";
import {
  calloutOp,
  codeBlockOp,
  type EditOp,
  type EditorCmd,
  emojiOp,
  hrOp,
  imageOp,
  linkOp,
  prefixLinesOp,
  tableOp,
  toggleListOp,
  toggleQuoteOp,
  toggleWrapOp,
  wrapOp,
  yamlOp,
} from "../lib/mdInsert";
import { mdStructural } from "../lib/mdStructural";
import { mdHighlight } from "../lib/mdstyle";
import { renderMermaid } from "../lib/mermaidRender";
import { SYNC_EPSILON } from "../lib/nav";
import { findOwTokenAt, normalizeOwHeading, owBaseName, stripOwBlockIdText } from "../lib/obsidian";
import { hydrateLocalImages, hydrateObsidian, owFailText } from "../lib/owHydrate";
import { buildRenderOptions } from "../lib/renderOptions";
import { useStore } from "../lib/store";
import { commonEditRange } from "../lib/textedit";
import type { OwResolved } from "../lib/types";
import * as ui from "../lib/ui";
import { renderZenuml } from "../lib/zenumlRender";

/* ── 代码折叠（原型 prototype/folio-editor-fold-icons.html）──────────────────
 * 日型＝展开、田型＝已折叠；视觉 13px、热区 22px，不改变行高与列宽；
 * 收起后正文出现「已折叠 N 行」胶囊（CM 默认占位「…」由 syncFoldPlaceholders 改写）。 */
function foldIconEl(open: boolean): HTMLElement {
  const span = document.createElement("span");
  span.className = "cm-foldIcon" + (open ? " is-open" : " is-collapsed");
  span.title = t(open ? "editor.fold.collapse" : "editor.fold.expand");
  span.innerHTML =
    '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.45" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3.15" y="3.15" width="11.7" height="11.7" rx="2.2"/>' +
    '<path d="M3.35 9h11.3' +
    (open ? "" : "M9 3.35v11.3") +
    '"/>' +
    "</svg>";
  return span;
}

/** 选区覆盖的逻辑行起点（选区结束在下一行行首时，下一行不算选中）。
 *  行底色与行号格底色共用这一口径，保证两处高亮始终同批行。 */
function selectedLineStarts(state: EditorState): number[] {
  const starts: number[] = [];
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    if (r.empty) continue;
    const first = state.doc.lineAt(r.from).number;
    let last = state.doc.lineAt(r.to).number;
    if (last > first && r.to === state.doc.line(last).from) last--;
    for (let n = first; n <= last; n++) {
      const from = state.doc.line(n).from;
      if (seen.has(from)) continue;
      seen.add(from);
      starts.push(from);
    }
  }
  return starts;
}

/** 选中行的行号格标记（gutterLineClass 只认 elementClass，不产出 DOM） */
class SelectedLineGutterMarker extends GutterMarker {
  elementClass = "cm-selected-line-gutter";
}
const selectedLineGutterMarker = new SelectedLineGutterMarker();

/** 与 basicSetup 同构；basicSetup 不允许自定义折叠 markerDOM，故按官方建议自行组装同款扩展 */
const folioSetup: Extension[] = [
  // 点行号 = 选中该逻辑整行（2026-12-01）：软换行时按 doc.lineAt 取整行，不是可视行
  lineNumbers({
    domEventHandlers: {
      mousedown(view, block) {
        const line = view.state.doc.lineAt(block.from);
        view.dispatch({ selection: { anchor: line.from, head: line.to } });
        view.focus();
        return true;
      },
    },
  }),
  highlightActiveLineGutter(),
  highlightSpecialChars(),
  history(),
  foldGutter({ markerDOM: (open) => foldIconEl(open) }),
  drawSelection(),
  dropCursor(),
  EditorState.allowMultipleSelections.of(true),
  indentOnInput(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(),
  closeBrackets(),
  rectangularSelection(),
  crosshairCursor(),
  highlightActiveLine(),
  highlightSelectionMatches(),
  // 选中行整块底色：给选区覆盖的每个逻辑行挂 class，CSS 负责铺满左右（多行各自成条、上下无缝）
  EditorView.decorations.compute(["selection"], (state) =>
    Decoration.set(
      selectedLineStarts(state).map((from) => Decoration.line({ class: "cm-selected-line" }).range(from)),
      true,
    ),
  ),
  // 选中行的行号格同步铺底色（2026-12-07 需求）
  gutterLineClass.compute(["selection"], (state) =>
    RangeSet.of(
      selectedLineStarts(state).map((from) => selectedLineGutterMarker.range(from)),
      true,
    ),
  ),
  keymap.of([
    ...closeBracketsKeymap,
    ...defaultKeymap,
    ...searchKeymap,
    ...historyKeymap,
    ...foldKeymap,
    ...completionKeymap,
    ...lintKeymap,
  ]),
];

/** 折叠占位胶囊：按折起的行数把 CM 默认「…」改写为「已折叠 N 行」 */
function syncFoldPlaceholders(view: EditorView) {
  const els = view.dom.querySelectorAll<HTMLElement>(".cm-foldPlaceholder");
  if (!els.length) return;
  const ranges = foldedRanges(view.state);
  const doc = view.state.doc;
  for (const el of els) {
    let pos = -1;
    try {
      pos = view.posAtDOM(el);
    } catch {
      continue;
    }
    let hidden = 0;
    const it = ranges.iter();
    for (; it.value; it.next()) {
      if (pos >= it.from && pos <= it.to) {
        hidden = Math.max(0, doc.lineAt(it.to).number - doc.lineAt(it.from).number);
        break;
      }
    }
    if (hidden > 0) {
      const label = t("editor.fold.count", { n: hidden });
      if (el.textContent !== label) el.textContent = label;
      el.title = t("editor.fold.expand");
      el.setAttribute("aria-label", label);
    }
  }
}

export default function EditorPane() {
  const s = useStore();
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  /* CodeMirror 的 Text 只存行，doc.toString() 恒用 LF；回写 store / 预览比较 / 保存时
   * 必须按文件原始行尾还原，否则 CRLF 文档「编辑 → 阅读」会被误判为未保存。 */
  let lineEnding = detectEol(s.draftSrc());
  function currentEditorText(): string {
    const raw = view?.state.doc.toString();
    return raw == null ? s.draftSrc() : withEol(raw, lineEnding);
  }

  /* ── P2 `[[` 补全（§18.8）──────────────────────────────────────────────
   * 只补笔记/标题/块 ID；目标文档按需读取并做 LRU 20 缓存。异步返回前检查
   * context.aborted；失败返回空列表，不阻塞输入、不写盘。 */
  const owDocCache = new Map<
    string,
    { key: string; headings: ReturnType<typeof headingsOfSrc>; blocks: ReturnType<typeof blockIdsOfSrc> }
  >();
  function owDocParts(path: string, src: string) {
    const key = `${src.length}:${src.slice(0, 64)}:${src.slice(-64)}`;
    const hit = owDocCache.get(path);
    if (hit && hit.key === key) {
      owDocCache.delete(path);
      owDocCache.set(path, hit);
      return hit;
    }
    const next = { key, headings: headingsOfSrc(src), blocks: blockIdsOfSrc(src) };
    if (owDocCache.has(path)) owDocCache.delete(path);
    else if (owDocCache.size >= 20) {
      const oldest = owDocCache.keys().next().value;
      if (oldest != null) owDocCache.delete(oldest);
    }
    owDocCache.set(path, next);
    return next;
  }

  async function owCompletionSource(context: CompletionContext): Promise<CompletionResult | null> {
    if (!s.settings().obsidianSyntax) return null;
    const match = context.matchBefore(/!?\[\[[^\]\n]*$/);
    if (!match) return null;
    const body = match.text.replace(/^!?\[\[/, "");
    if (body.includes("|")) return null;
    if (body.startsWith("##") || body.startsWith("^^")) return null;
    const hash = body.indexOf("#");
    const targetRaw = (hash >= 0 ? body.slice(0, hash) : body).trim();
    const after = hash >= 0 ? body.slice(hash + 1) : "";
    const mode = hash < 0 ? "doc" : after.startsWith("^") ? "block" : "heading";
    const headingPrefix = mode === "heading" && after.includes("#") ? after.slice(0, after.lastIndexOf("#") + 1) : "";
    const query = (mode === "doc" ? body : mode === "block" ? after.slice(1) : after.slice(headingPrefix.length))
      .trim()
      .toLowerCase();
    const cur = s.current();
    if (!cur) return null;
    const embed = match.text.startsWith("!");

    let source = view?.state.doc.toString() ?? s.draftSrc();
    let targetPath = cur.meta.path;
    let targetName = cur.meta.fileName;
    if (hash >= 0 && targetRaw) {
      let resolved: OwResolved[];
      try {
        resolved = await api.resolveObsidianTargets(s.settings().libraryRoot, [
          { target: targetRaw, mode: "link", basePath: cur.meta.path },
        ]);
      } catch {
        return null;
      }
      if (context.aborted) return null;
      const r = resolved[0];
      if (!r || (r.status !== "ok" && r.status !== "ambiguous") || !r.path || r.kind !== "doc") return null;
      targetPath = r.path;
      targetName = owBaseName(r.path);
      if (targetPath.toLowerCase() !== cur.meta.path.toLowerCase()) {
        try {
          source = await api.readEmbedDoc(cur.meta.path, s.settings().libraryRoot, targetPath);
        } catch {
          return null;
        }
        if (context.aborted) return null;
      }
    }

    const options: Completion[] = [];
    if (mode === "doc") {
      const seen = new Set<string>();
      const rows = [cur.meta, ...s.docs().filter((d) => d.id !== cur.meta.id)];
      for (const d of rows) {
        if (seen.has(d.path.toLowerCase())) continue;
        seen.add(d.path.toLowerCase());
        const label = owBaseName(d.path);
        if (query && !label.toLowerCase().includes(query) && !d.path.toLowerCase().includes(query)) continue;
        options.push({
          label,
          detail: d.path,
          type: "text",
          apply: (_v, _c, from, to) => {
            const text = (embed ? "![[" : "[[") + label;
            insertOwCompletion(_v, from, to, text);
          },
        });
        if (options.length >= 50) break;
      }
    } else {
      const parts = owDocParts(targetPath, source);
      const docLabel = targetName;
      if (mode === "heading") {
        const parent = headingPrefix.split("#").map(normalizeOwHeading).filter(Boolean);
        let start = 0;
        let end = parts.headings.length;
        if (parent.length) {
          let fi = -1;
          let level = 0;
          let pi = 0;
          for (let i = 0; i < parts.headings.length; i++) {
            const h = parts.headings[i];
            const text = normalizeOwHeading(h.text);
            if (pi === 0) {
              if (text === parent[0]) {
                fi = i;
                level = h.level;
                pi = 1;
                if (pi >= parent.length) break;
              }
            } else if (pi < parent.length && h.level > level && text === parent[pi]) {
              pi++;
              level = h.level;
              if (pi >= parent.length) break;
            }
          }
          if (pi < parent.length || fi < 0) return null;
          start = fi + 1;
          for (let i = start; i < parts.headings.length; i++) {
            if (parts.headings[i].level <= parts.headings[fi].level) {
              end = i;
              break;
            }
          }
        }
        for (let i = start; i < end; i++) {
          const h = parts.headings[i];
          const label = stripOwBlockIdText(h.text);
          if (query && !label.toLowerCase().includes(query)) continue;
          options.push({
            label,
            detail: `H${h.level} · ${docLabel}`,
            type: "keyword",
            apply: (_v, _c, from, to) => {
              const prefix = embed ? "![[" : "[[";
              const text = prefix + (targetRaw ? targetRaw + "#" : "#") + headingPrefix + label;
              insertOwCompletion(_v, from, to, text);
            },
          });
          if (options.length >= 50) break;
        }
      } else {
        for (const b of parts.blocks) {
          if (query && !b.id.toLowerCase().includes(query)) continue;
          options.push({
            label: "^" + b.id,
            detail: t("editor.ow.completeBlockDetail", { line: b.line + 1 }),
            type: "variable",
            apply: (_v, _c, from, to) => {
              const prefix = embed ? "![[" : "[[";
              const text = prefix + (targetRaw ? targetRaw + "#" : "#") + "^" + b.id;
              insertOwCompletion(_v, from, to, text);
            },
          });
          if (options.length >= 50) break;
        }
      }
    }
    if (!options.length) return null;
    return { from: match.from, options, filter: false };
  }

  function insertOwCompletion(v: EditorView, from: number, to: number, text: string) {
    const hasClose = v.state.doc.sliceString(to, to + 2) === "]]";
    const insert = text + (hasClose ? "" : "]]");
    v.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + text.length },
    });
  }

  async function jumpOwAt(pos: number): Promise<boolean> {
    const v = view;
    const cur = s.current();
    if (!v || !cur || !s.settings().obsidianSyntax) return false;
    const token = findOwTokenAt(v.state.doc.toString(), pos);
    if (!token) return false;
    const p = token.piece;
    if (!p.target) {
      if (p.anchorKind === "heading" && p.anchor) s.requestHeading(p.anchor.split("#"));
      else if (p.anchorKind === "block" && p.anchor) s.requestBlock(p.anchor);
      return true;
    }
    let resolved: OwResolved[];
    try {
      resolved = await api.resolveObsidianTargets(s.settings().libraryRoot, [
        { target: p.target, mode: "link", basePath: cur.meta.path },
      ]);
    } catch {
      return false;
    }
    const r = resolved[0];
    if (!r || (r.status !== "ok" && r.status !== "ambiguous") || !r.path) {
      s.toast(r ? owFailText(r.status) : t("markdown.ow.linkMissing"));
      return false;
    }
    if (r.status === "ambiguous") s.toast(t("markdown.ow.linkAmbiguous"));
    if (r.kind === "doc") {
      const anchor =
        p.anchorKind === "heading" && p.anchor
          ? ({ kind: "heading", path: p.anchor.split("#") } as const)
          : p.anchorKind === "block" && p.anchor
            ? ({ kind: "block", id: p.anchor } as const)
            : null;
      if (decodeSafe(cur.meta.path).toLowerCase() === decodeSafe(r.path).toLowerCase()) {
        if (anchor?.kind === "heading") s.requestHeading(anchor.path);
        else if (anchor?.kind === "block") s.requestBlock(anchor.id);
        return true;
      }
      void s.openAt(r.path, anchor);
      return true;
    }
    if (
      r.kind === "image" ||
      r.kind === "audio" ||
      r.kind === "video" ||
      r.kind === "pdf" ||
      r.kind === "canvas" ||
      r.kind === "base"
    ) {
      try {
        await api.openLocalFile(cur.meta.path, s.settings().libraryRoot, r.path);
      } catch {
        s.toast(t("reader.linkUnsupported", { url: p.target.length > 48 ? p.target.slice(0, 48) + "…" : p.target }));
      }
      return true;
    }
    s.toast(t("markdown.ow.unsupported"));
    return false;
  }
  let raf = 0;
  let foldRaf = 0;
  /* Word 式撤销/重做下拉：步骤日志随每次事务更新；
   * 菜单开关与悬停计数是纯视图状态，不进入 store/ui 全局信号。 */
  const [journal, setJournal] = createSignal<JournalState>(emptyJournal());
  const [openHist, setOpenHist] = createSignal<"undo" | "redo" | null>(null);
  const [hoverN, setHoverN] = createSignal(1);
  /* ── 实时分栏预览（原型 prototype/folio-live-preview-prototype.html）──
   * 左侧 CodeMirror 源码、右侧只读预览；编辑变化防抖重渲，滚动按源码行锚双向同步。 */
  const [split, setSplit] = createSignal(false);
  let paneEl: HTMLDivElement | undefined;
  let previewEl: HTMLElement | undefined;
  let previewBandEl: HTMLDivElement | undefined;
  let previewSeq = 0;
  let previewTimer = 0;
  let syncRaf = 0;
  let expectedEditorScroll: number | null = null;
  let expectedPreviewScroll: number | null = null;
  /** 滚动对齐基准：窗口高度从下往上 3/4 处（即距顶 1/4）。左右窗格同高，各取自身高度的 1/4 像素。 */
  const SYNC_ANCHOR_RATIO = 0.25;
  function syncAnchorPx(el: HTMLElement): number {
    return Math.max(0, Math.round(el.clientHeight * SYNC_ANCHOR_RATIO));
  }

  const stepLabel = (step: JournalStep): string => {
    if (step.kind === "cmd") return step.added;
    const text = historySnippet(step.kind === "type" ? step.added : step.removed);
    if (step.kind === "type") return text ? t("editorpane.history.typed", { text }) : t("editorpane.history.typing");
    if (step.kind === "delete")
      return text ? t("editorpane.history.deleted", { text }) : t("editorpane.history.deleting");
    return t("editorpane.history.replaced", { text });
  };
  const undoItems = () => journal().steps.slice(0, journal().depth).slice().reverse();
  const redoItems = () => journal().steps.slice(journal().depth);
  function toggleHist(which: "undo" | "redo") {
    setHoverN(1);
    setOpenHist(openHist() === which ? null : which);
  }
  /** 跳到指定 undoDepth：按步数循环 undo/redo（每次恰好消费一个 CM 历史事件） */
  function jumpHistory(target: number) {
    const v = view;
    if (!v) return;
    const from = historyDepths(v.state).undo;
    const to = Math.max(0, Math.min(target, journal().steps.length));
    if (to === from) {
      setOpenHist(null);
      return;
    }
    let guard = 240;
    while (guard-- > 0) {
      const d = historyDepths(v.state).undo;
      if (d === to) break;
      if (d > to) {
        if (!undoOnce(v)) break;
      } else if (!redoOnce(v)) break;
    }
    v.focus();
    setOpenHist(null);
    const n = Math.abs(from - to);
    if (n > 0) s.toast(tp(to < from ? "editorpane.history.undone" : "editorpane.history.redone", n, { n }));
  }

  /** 视口顶 → 小数源码行号（二轮评审 2.4：必须小数，整行吸附会让交接精度归零、往返在边界抖）。
   *  几何全走 CM 文档坐标（documentTop 系）：lineBlockAtHeight 找视口顶所在可视块 →
   *  归属逻辑行 → 块顶在「该逻辑行全部可视块的文档跨度」内的比例即行内小数。
   *  软换行的各可视块行高相等，此比例与「块序号+块内比例」等价且免遍历。 */
  function sourcePosAtViewport(offsetPx = 0): number | null {
    const v = view;
    if (!v || !s.current()) return null;
    try {
      const r = v.scrollDOM.getBoundingClientRect();
      if (r.width < 2) throw new Error(t("editorpane.notMounted")); // 内部异常串，不进界面
      const h = r.top + offsetPx + SYNC_EPSILON - v.documentTop; // 视口内 offsetPx 处的文档相对 y
      const blk = v.lineBlockAtHeight(Math.max(0, h));
      const ln = v.state.doc.lineAt(blk.from);
      const first = v.lineBlockAt(ln.from);
      const last = v.lineBlockAt(ln.to);
      const endTop = last.top + last.height;
      const frac = Math.min(1, Math.max(0, (h - first.top) / Math.max(1, endTop - first.top)));
      return ln.number - 1 + frac;
    } catch {
      // 几何未就绪退回光标行（整数精度，下一拍 sync/交接自会校正）
      return v.state.doc.lineAt(v.state.selection.main.head).number - 1;
    }
  }
  function topLine(): number | null {
    return sourcePosAtViewport(0);
  }

  /* ── 实时分栏预览：渲染与双向滚动同步（原型 folio-live-preview-prototype.html） ── */
  function previewSource(): string {
    return view ? view.state.doc.toString() : s.draftSrc();
  }
  /** 分栏预览渲染选项：与阅读窗同口径（Obsidian 块级嵌入按 live 产出占位，再由 hydrateObsidian 填充）。 */
  function previewRenderOptions() {
    return buildRenderOptions({ obsidianSyntax: s.settings().obsidianSyntax === true, embed: "live" });
  }
  function renderPreview() {
    if (!split()) return;
    const el = previewEl;
    if (!el) return;
    const seq = ++previewSeq;
    setSoftBreakBr(s.settings().softBreakBr === true);
    el.innerHTML = mdToHtml(previewSource(), previewRenderOptions());
    // Obsidian 链接/嵌入水合：与阅读窗共用同一实现（目标解析、图片/媒体、笔记嵌入递归）。
    // 预览每 140ms 防抖重渲一次，异步回填按 seq 判活，旧结果不落到新 DOM。
    const docPath = s.current()?.meta.path ?? "";
    const obsidianOn = s.settings().obsidianSyntax === true && !!docPath;
    const obsidianHydration = obsidianOn
      ? hydrateObsidian({
          root: el,
          docPath,
          vaultRoot: s.settings().libraryRoot,
          renderOptions: previewRenderOptions,
          docSrc: previewSource(),
          isStale: () => seq !== previewSeq || previewEl !== el,
        }).catch(() => undefined)
      : Promise.resolve();
    if (obsidianOn) {
      void obsidianHydration.finally(() => {
        if (seq === previewSeq && previewEl) {
          // 嵌入正文是水合后才插入的：补一次代码着色（已着色的块按 data-hl 幂等跳过）
          void import("../lib/codehl").then((m) => {
            if (seq === previewSeq && previewEl) void m.highlightCodeBlocks(previewEl);
          });
          schedulePreviewSelectionSync();
          syncPreviewFromEditor();
        }
      });
    }
    // 普通 Markdown 本地图片（含 ![Alt|600](相对路径)）：预览同样解析为 asset URL；
    // 阅读窗有自己的尺寸/缓存链，这里只服务分栏预览。
    void obsidianHydration
      .then(() => {
        if (seq !== previewSeq || previewEl !== el) return;
        return hydrateLocalImages({
          root: el,
          docPath,
          isStale: () => seq !== previewSeq || previewEl !== el,
        });
      })
      .catch(() => undefined);
    schedulePreviewSelectionSync();
    void import("../lib/codehl").then((m) => {
      if (seq === previewSeq && previewEl) {
        void m.highlightCodeBlocks(previewEl);
        schedulePreviewSelectionSync();
      }
    });
    requestAnimationFrame(() => {
      if (seq === previewSeq) {
        syncPreviewFromEditor();
        schedulePreviewSelectionSync();
      }
    });
    void typesetPreview(seq);
  }
  /** 预览区公式/图表排版（与阅读窗同一链）：先 MathJax，再 Mermaid（内部会调 MathJax），
   *  最后 ZenUML；每步都复查 seq，重渲/关分栏后旧异步结果直接丢弃。
   *  innerHTML 在排版前会把占位块的预估高度写进布局，排版落定后再按锚点对齐一次。 */
  async function typesetPreview(seq: number) {
    const el = previewEl;
    if (!el) return;
    const theme = s.settings().theme;
    await typesetMathIn(el, undefined, undefined, previewRenderOptions());
    if (seq !== previewSeq || !previewEl) return;
    await renderMermaid(el, undefined, theme, previewRenderOptions());
    if (seq !== previewSeq || !previewEl) return;
    await renderZenuml(el, theme, previewRenderOptions());
    if (seq !== previewSeq || !previewEl) return;
    schedulePreviewSelectionSync();
    syncPreviewFromEditor();
  }
  function schedulePreview(delay = 140) {
    if (!split()) return;
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(renderPreview, delay);
  }

  /* ── 源码选区 → 预览区行底色同步 ──
   * 选区按源码行切段，只给预览对应行块画贯穿左右的底色；不套文字级高亮，
   * 也不动预览 DOM 结构（链接/代码复制不受影响）。 */
  let selSyncRaf = 0;
  function clearPreviewSelection() {
    if (previewBandEl) {
      previewBandEl.replaceChildren();
      previewBandEl.style.height = "0px";
    }
    if (previewEl) {
      for (const pre of Array.from(previewEl.querySelectorAll<HTMLElement>("pre.preview-line-code"))) {
        pre.classList.remove("preview-line-code");
        pre.style.removeProperty("--line-top");
        pre.style.removeProperty("--line-h");
      }
      for (const tr of Array.from(previewEl.querySelectorAll<HTMLTableRowElement>("tr.preview-line-row"))) {
        tr.classList.remove("preview-line-row");
      }
    }
  }
  /** 行级高亮用的可见文本：去掉标题/列表/引用/任务等块标记和常见行内标记；
   *  代码块不调用此函数（内容必须逐字保留）。 */
  function stripMarkdownStructure(text: string): string {
    let s = text;
    s = s.replace(/^\s*(?:>\s?)+/, "");
    s = s.replace(/^\s*#{1,6}\s+/, "");
    s = s.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "");
    s = s.replace(/^\s*\[[ xX]\]\s+/, "");
    s = s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
    s = s.replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, "$1");
    s = s.replace(/\|/g, " ");
    return s.trim();
  }
  /** 去掉块级标记 + 行内强调/代码标记。注意 `_` 等字符只在成对强调时才不显示
   *  （LIST_ONE 这类词内下划线是字面量），比对时先用 stripMarkdownStructure 试字面。 */
  function stripMarkdownLine(text: string): string {
    return stripMarkdownStructure(text).replace(/[*_~`]/g, "");
  }
  /** 源码 1 起行号 → 覆盖该行且最内层的预览块（同 Reader 的块锚口径）。 */
  function previewBlockForLine(line1: number): HTMLElement | null {
    if (!previewEl) return null;
    const want = line1 - 1;
    let best: HTMLElement | null = null;
    let bestStart = -1;
    let bestSpan = Infinity;
    for (const el of Array.from(previewEl.querySelectorAll<HTMLElement>("[data-line-start]"))) {
      const s = Number(el.dataset.lineStart ?? 0);
      const e = Number(el.dataset.lineEnd ?? s);
      if (want < s || want > e) continue;
      const span = e - s;
      if (s > bestStart || (s === bestStart && span < bestSpan)) {
        best = el;
        bestStart = s;
        bestSpan = span;
      }
    }
    return best;
  }
  /** 块内全部文本节点及各自在块文本中的起偏移（跳过代码块头/复制钮等非正文文本）。 */
  function previewTextNodes(block: HTMLElement): { nodes: { node: Text; start: number }[]; text: string } {
    const nodes: { node: Text; start: number }[] = [];
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = (n as Text).parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest(".cbh, .cb-copy")) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let full = "";
    let n: Node | null;
    while ((n = walker.nextNode())) {
      const node = n as Text;
      nodes.push({ node, start: full.length });
      full += node.nodeValue ?? "";
    }
    return { nodes, text: full };
  }
  function countHits(hay: string, needle: string): number {
    if (!needle) return 0;
    let count = 0;
    let at = 0;
    while ((at = hay.indexOf(needle, at)) >= 0) {
      count++;
      at += needle.length;
    }
    return count;
  }
  /** 在块文本里取第 occ（0 起）次出现的 range；跨文本节点自动拼接。 */
  function previewRangeFor(
    nodes: { node: Text; start: number }[],
    text: string,
    needle: string,
    occ: number,
  ): Range | null {
    let idx = -1;
    let from = 0;
    for (let k = 0; k <= occ; k++) {
      idx = text.indexOf(needle, from);
      if (idx < 0) return null;
      from = idx + Math.max(1, needle.length);
    }
    const start = idx;
    const end = idx + needle.length;
    let sn: Text | null = null,
      so = 0,
      en: Text | null = null,
      eo = 0;
    for (const { node, start: base } of nodes) {
      const len = node.nodeValue?.length ?? 0;
      if (!sn && start >= base && start < base + len) {
        sn = node;
        so = start - base;
      }
      if (!en && end > base && end <= base + len) {
        en = node;
        eo = end - base;
      }
      if (sn && en) break;
    }
    if (!sn || !en) return null;
    const range = document.createRange();
    range.setStart(sn, so);
    range.setEnd(en, eo);
    return range;
  }
  /** 源码行在预览里的可视矩形：优先按去掉标记后的行文本精确定位，失败退回整块矩形
   * （表格行、图片行等文本无法逐字对齐时，至少把整行/整块亮起来）。 */
  function previewRectForLine(line1: number): DOMRect | null {
    const v = view;
    const block = previewBlockForLine(line1);
    if (!v || !block) return block?.getBoundingClientRect() ?? null;
    const ln = v.state.doc.line(line1);
    const range = previewRangeForSourceLine(block, line1, 0, ln.length);
    return range ? range.getBoundingClientRect() : block.getBoundingClientRect();
  }
  /** 该块是否代码块（<pre> 及其外壳）：代码内容不剥 Markdown 标记。 */
  function isCodeBlockEl(block: HTMLElement | null): boolean {
    return !!block && (block.tagName === "PRE" || !!block.closest("pre") || !!block.querySelector("pre"));
  }
  /** 源码某行（可只选其中一段）→ 预览文字 Range。按「原文 → 去标记片段 → 去标记整行」
   *  三级候选依次命中：列表/标题/引用/强调行的标记不进入预览文字，原文逐字比对必然落空，
   *  多行选区此前只有无标记的那行能亮。 */
  function previewRangeForSourceLine(block: HTMLElement, line1: number, from: number, to: number): Range | null {
    const v = view;
    if (!v) return null;
    const ln = v.state.doc.line(line1);
    const isCode = isCodeBlockEl(block);
    // 依次尝试：原文 → 只去块级标记（字面量里的 _ * 保留）→ 连行内强调标记一起去。
    // 多行选区每行都必须经这一步，否则列表/标题/粗体行在预览里永远找不到，只剩第一行能亮。
    const modes: ((text: string) => string)[] = isCode
      ? [(text) => text]
      : [(text) => text, stripMarkdownStructure, stripMarkdownLine];
    const blockStart = Number(block.dataset.lineStart ?? 0);
    const { nodes, text } = previewTextNodes(block);
    const seen = new Set<string>();
    for (const transform of modes) {
      const selected = transform(ln.text.slice(from, to));
      const whole = transform(ln.text);
      for (const needle of [selected, whole]) {
        if (!needle.trim() || seen.has(needle)) continue;
        seen.add(needle);
        let occ = 0;
        for (let prev = blockStart + 1; prev < line1; prev++) {
          occ += countHits(transform(v.state.doc.line(prev).text), needle);
        }
        occ += countHits(transform(ln.text.slice(0, from)), needle);
        const range = previewRangeFor(nodes, text, needle, occ);
        if (range) return range;
      }
    }
    return null;
  }
  /** 源码行 → 预览表格行：单元格自身底纹会盖住外层色条，改为给整行单元格上色。
   *  表头分隔线（不属于任何 tr）取最近的 tr，距离相同取靠前的表头行。 */
  function previewRowForLine(line1: number): HTMLTableRowElement | null {
    const block = previewBlockForLine(line1);
    if (!block) return null;
    const direct = block.tagName === "TR" ? (block as HTMLTableRowElement) : block.closest("tr");
    if (direct) return direct;
    const table = block.tagName === "TABLE" ? block : block.querySelector?.("table");
    if (!table) return null;
    const want = line1 - 1;
    let best: HTMLTableRowElement | null = null;
    let bestDist = Infinity;
    for (const tr of Array.from(table.querySelectorAll<HTMLTableRowElement>("tr[data-line-start]"))) {
      const s = Number(tr.dataset.lineStart ?? 0);
      const e = Number(tr.dataset.lineEnd ?? s);
      const dist = want < s ? s - want : want > e ? want - e : 0;
      if (dist < bestDist) {
        bestDist = dist;
        best = tr;
      }
    }
    return best;
  }
  function paintPreviewRows(rows: HTMLTableRowElement[]) {
    if (!previewEl) return;
    for (const tr of Array.from(previewEl.querySelectorAll<HTMLTableRowElement>("tr.preview-line-row"))) {
      tr.classList.remove("preview-line-row");
    }
    for (const tr of new Set(rows)) tr.classList.add("preview-line-row");
  }
  /** 代码块内的行底色：外层色条会被 <pre> 自身底纹挡住，故在 pre 内用负 z-index 伪元素
   *  画一条同色带（在 pre 背景之上、代码文字之下），让代码行的高亮不被“遮断”。 */
  function preForBlock(block: HTMLElement | null): HTMLElement | null {
    if (!block) return null;
    if (block.tagName === "PRE") return block;
    return block.querySelector("pre") ?? block.closest("pre");
  }
  function paintCodeBands(items: { pre: HTMLElement; rect: DOMRect }[]) {
    if (!previewEl) return;
    for (const pre of Array.from(previewEl.querySelectorAll<HTMLElement>("pre.preview-line-code"))) {
      pre.classList.remove("preview-line-code");
      pre.style.removeProperty("--line-top");
      pre.style.removeProperty("--line-h");
    }
    const byPre = new Map<HTMLElement, { top: number; bottom: number }>();
    for (const { pre, rect } of items) {
      const pr = pre.getBoundingClientRect();
      const top = rect.top - pr.top;
      const bottom = rect.bottom - pr.top;
      const cur = byPre.get(pre);
      byPre.set(pre, cur ? { top: Math.min(cur.top, top), bottom: Math.max(cur.bottom, bottom) } : { top, bottom });
    }
    for (const [pre, y] of byPre) {
      const top = Math.max(0, Math.round(y.top - 2));
      const bottom = Math.round(y.bottom + 2);
      const h = Math.max(0, bottom - top);
      if (h <= 0) continue;
      pre.classList.add("preview-line-code");
      pre.style.setProperty("--line-top", top + "px");
      pre.style.setProperty("--line-h", h + "px");
    }
  }
  /** 行块底色：贯穿预览窗左右；多行选区按垂直区间合并（含段落间距），上下不留空白。 */
  function renderPreviewBands(rects: DOMRect[]) {
    const pane = paneEl;
    const layer = previewBandEl;
    if (!pane || !layer) return;
    layer.replaceChildren();
    layer.style.height = "0px";
    const contentHeight = pane.scrollHeight;
    const paneRect = pane.getBoundingClientRect();
    const bands = rects
      .map((r) => ({ top: r.top - paneRect.top + pane.scrollTop, height: r.height }))
      .filter((b) => b.height > 0)
      .sort((a, b) => a.top - b.top);
    const merged: { top: number; height: number }[] = [];
    for (const b of bands) {
      const last = merged[merged.length - 1];
      if (last && b.top <= last.top + last.height + 24) {
        last.height = Math.max(last.top + last.height, b.top + b.height) - last.top;
      } else {
        merged.push({ ...b });
      }
    }
    const frag = document.createDocumentFragment();
    // 色条在文字上下各留 3px，避免高亮贴着字形
    const PAD = 3;
    for (const b of merged) {
      const div = document.createElement("div");
      div.className = "preview-line-band";
      const top = Math.max(0, Math.round(b.top - PAD));
      const bottom = Math.round(b.top + b.height + PAD);
      div.style.top = top + "px";
      div.style.height = Math.max(0, bottom - top) + "px";
      frag.appendChild(div);
    }
    layer.appendChild(frag);
    const last = merged[merged.length - 1];
    layer.style.height = Math.max(contentHeight, last ? last.top + last.height : 0) + "px";
  }
  function syncPreviewSelection() {
    const v = view;
    if (!v || !previewEl || !split()) {
      clearPreviewSelection();
      return;
    }
    // 只画“行块底色”：不再给预览文字套 CSS Highlight（2026-12-02 需求方：预览只要行底色，
    // 不要文字选中/高亮色）。文字层的选区高亮由源码侧自己的原生选区负责。
    const rects: DOMRect[] = [];
    const codeItems: { pre: HTMLElement; rect: DOMRect }[] = [];
    const rowItems: HTMLTableRowElement[] = [];
    for (const sel of v.state.selection.ranges.filter((r) => !r.empty)) {
      const startLine = v.state.doc.lineAt(sel.from).number;
      const endLine = v.state.doc.lineAt(sel.to).number;
      for (let line1 = startLine; line1 <= endLine; line1++) {
        const ln = v.state.doc.line(line1);
        const from = line1 === startLine ? sel.from - ln.from : 0;
        const to = line1 === endLine ? sel.to - ln.from : ln.length;
        if (to <= from) continue;
        const block = previewBlockForLine(line1);
        if (!block) continue;
        const row = previewRowForLine(line1);
        if (row) {
          rowItems.push(row);
          // 表格行：单元格内上色（盖住自身底纹）之外，仍要一条贯穿预览窗左右的行底色带
          const rr = row.getBoundingClientRect();
          if (rr.height > 0) rects.push(rr);
        } else {
          const rect = previewRectForLine(line1);
          if (rect) {
            rects.push(rect);
            const pre = preForBlock(block);
            if (pre) codeItems.push({ pre, rect });
          }
        }
      }
    }
    // ② 当前行：光标所在源码行 → 预览对应行块
    const activeLine = v.state.doc.lineAt(v.state.selection.main.head).number;
    const activeRow = previewRowForLine(activeLine);
    if (activeRow) {
      rowItems.push(activeRow);
      const rr = activeRow.getBoundingClientRect();
      if (rr.height > 0) rects.push(rr);
    } else {
      const activeBlock = previewBlockForLine(activeLine);
      const activeRect = previewRectForLine(activeLine);
      if (activeRect) {
        rects.push(activeRect);
        const pre = preForBlock(activeBlock);
        if (pre) codeItems.push({ pre, rect: activeRect });
      }
    }
    paintPreviewRows(rowItems);
    paintCodeBands(codeItems);
    renderPreviewBands(rects);
  }
  function schedulePreviewSelectionSync() {
    if (selSyncRaf) return;
    selSyncRaf = requestAnimationFrame(() => {
      selSyncRaf = 0;
      syncPreviewSelection();
    });
  }
  function toggleSplit() {
    const on = !split();
    setSplit(on);
    if (on) {
      requestAnimationFrame(() => renderPreview());
    } else {
      window.clearTimeout(previewTimer);
      previewTimer = 0;
      previewSeq++;
      cancelAnimationFrame(syncRaf);
      syncRaf = 0;
      expectedEditorScroll = null;
      expectedPreviewScroll = null;
      cancelAnimationFrame(selSyncRaf);
      selSyncRaf = 0;
      clearPreviewSelection();
    }
  }
  async function previewLink(url: string) {
    if (!url) return;
    if (s.isTauri) {
      try {
        const { openUrl } = await import("@tauri-apps/plugin-opener");
        await openUrl(url);
      } catch {
        s.toast(t("about.openLinkFailed"));
      }
    } else {
      window.open(url, "_blank", "noopener");
    }
  }
  function decodeSafe(s0: string): string {
    try {
      return decodeURIComponent(s0);
    } catch {
      return s0;
    }
  }
  /** 预览内 Wiki 链接点击：与阅读窗 handleOwLink 同口径（打开目标页签 / 系统打开本地文件）。 */
  async function handlePreviewOwLink(el: HTMLElement) {
    const status = el.dataset.owState as OwResolved["status"] | undefined;
    if (!status || (status !== "ok" && status !== "ambiguous")) {
      s.toast(status ? owFailText(status) : t("markdown.ow.linkMissing"));
      return;
    }
    if (status === "ambiguous") s.toast(t("markdown.ow.linkAmbiguous"));
    const path = el.dataset.owPath || "";
    const kind = el.dataset.owKind || "doc";
    if (!path) {
      s.toast(t("markdown.ow.linkMissing"));
      return;
    }
    const blockId =
      el.dataset.owAnchorKind === "block" || el.hasAttribute("data-ow-block") ? el.dataset.owAnchor || "" : "";
    if (blockId) {
      if (kind === "doc") {
        const cur = s.current();
        if (cur && decodeSafe(cur.meta.path).toLowerCase() === decodeSafe(path).toLowerCase()) s.requestBlock(blockId);
        else void s.openAt(path, { kind: "block", id: blockId });
        return;
      }
      if (kind === "canvas" || kind === "base") {
        const cur = s.current();
        try {
          await api.openLocalFile(cur?.meta.path ?? "", s.settings().libraryRoot, path);
        } catch {
          s.toast(t("reader.linkUnsupported", { url: path.length > 48 ? path.slice(0, 48) + "…" : path }));
        }
        return;
      }
      s.toast(t("markdown.ow.unsupported"));
      return;
    }
    if (kind === "doc") {
      const anchor = el.dataset.owAnchorKind === "heading" ? el.dataset.owAnchor || "" : "";
      const cur = s.current();
      if (cur && decodeSafe(cur.meta.path).toLowerCase() === decodeSafe(path).toLowerCase()) {
        if (anchor) s.requestHeading(anchor.split("#"));
        return;
      }
      void s.openAt(path, anchor ? { kind: "heading", path: anchor.split("#") } : null);
      return;
    }
    if (
      kind === "pdf" ||
      kind === "image" ||
      kind === "audio" ||
      kind === "video" ||
      kind === "canvas" ||
      kind === "base"
    ) {
      const cur = s.current();
      try {
        await api.openLocalFile(cur?.meta.path ?? "", s.settings().libraryRoot, path);
      } catch {
        s.toast(t("reader.linkUnsupported", { url: path.length > 48 ? path.slice(0, 48) + "…" : path }));
      }
      return;
    }
    s.toast(t("markdown.ow.unsupported"));
  }
  async function onPreviewClick(e: MouseEvent) {
    const tgt = e.target as HTMLElement;
    // 代码块复制钮与阅读窗同口径（只读预览里仍可用，不是编辑控件）
    const copy = tgt.closest<HTMLElement>(".cb-copy");
    if (copy) {
      const code = copy.closest(".codeblock")?.querySelector("code")?.textContent ?? "";
      navigator.clipboard
        ?.writeText(code)
        .then(() => s.toast(tp("reader.codeCopied", code.length, { count: code.length })))
        .catch(() => s.toast(t("reader.copyFailedClipboard")));
      return;
    }
    // Canvas/Base 文件卡片：默认应用打开（与阅读窗同口径）
    const fileOpen = tgt.closest<HTMLElement>(".ofc-open");
    if (fileOpen) {
      e.preventDefault();
      const path = fileOpen.dataset.owOpen || "";
      const cur = s.current();
      try {
        await api.openLocalFile(cur?.meta.path ?? "", s.settings().libraryRoot, path);
      } catch {
        s.toast(t("reader.linkUnsupported", { url: path.length > 48 ? path.slice(0, 48) + "…" : path }));
      }
      return;
    }
    // Obsidian 不支持的写法（搜索式链接等）：与阅读窗同样提示
    const uns = tgt.closest<HTMLElement>("[data-ow-uns]");
    if (uns) {
      e.preventDefault();
      s.toast(t("markdown.ow.unsupported"));
      return;
    }
    // Wiki 链接：目标解析/状态由 hydrateObsidian 回填，点击走 store 导航
    const ow = tgt.closest<HTMLElement>("[data-ow-link]");
    if (ow) {
      e.preventDefault();
      void handlePreviewOwLink(ow);
      return;
    }
    // 链接不在预览内部打开：外链交给系统浏览器（避免 WebView 整页跳走）
    const a = tgt.closest<HTMLAnchorElement>("a[href]");
    if (a) {
      e.preventDefault();
      const href = a.getAttribute("href") ?? "";
      if (/^(https?|mailto):/i.test(href)) void previewLink(href);
    }
  }
  /** 预览点 → 块内字符偏移（只数参与同步的正文文本节点；代码块头/复制钮不计）。 */
  function previewCharOffset(block: HTMLElement, container: Node, offset: number): number {
    const { nodes } = previewTextNodes(block);
    let total = 0;
    for (const { node } of nodes) {
      if (node === container) return total + Math.min(offset, node.nodeValue?.length ?? 0);
      total += node.nodeValue?.length ?? 0;
    }
    return total;
  }
  /** 预览 DOM 点 → 源码行号（1 起）。块内按逐行文本出现顺序对齐；表格竖线被去掉、
   *  公式/图片块文本不是源码时，按块内字符位置在行跨度上的比例估算。 */
  function sourceLineAtPreviewPoint(container: Node | null, offset: number): number | null {
    const v = view;
    if (!v || !container) return null;
    const el = container.nodeType === Node.ELEMENT_NODE ? (container as Element) : container.parentElement;
    const block = el?.closest<HTMLElement>("[data-line-start]");
    if (!block) return null;
    const start0 = Number(block.dataset.lineStart ?? NaN);
    const end0 = Number(block.dataset.lineEnd ?? start0);
    if (!Number.isFinite(start0) || !Number.isFinite(end0)) return null;
    const isCode = isCodeBlockEl(block);
    const transforms: ((text: string) => string)[] = isCode
      ? [(text) => text]
      : [(text) => text, stripMarkdownStructure, stripMarkdownLine];
    const { text } = previewTextNodes(block);
    const charOffset = previewCharOffset(block, container, offset);
    let cursor = 0;
    let last = start0;
    for (let n = start0; n <= end0; n++) {
      const line = v.state.doc.line(n + 1);
      let at = -1;
      let len = 0;
      for (const transform of transforms) {
        const needle = transform(line.text);
        if (!needle.trim()) continue;
        const i = text.indexOf(needle, cursor);
        if (i >= 0) {
          at = i;
          len = needle.length;
          break;
        }
      }
      if (at < 0) continue;
      last = n;
      if (charOffset <= at + len) return n + 1;
      cursor = at + len;
    }
    const span = Math.max(1, end0 - start0 + 1);
    const ratio = charOffset / Math.max(1, text.length);
    const est = start0 + Math.min(span - 1, Math.floor(ratio * span));
    return Math.max(start0, Math.min(end0, Math.max(last, est))) + 1;
  }
  /** 预览选中行 → 源码选中同一行（或跨行选区）：点选一行、拖选多行都按逻辑整行选中，
   *  与左侧「点行号选整行」同口径；两边都只显示行底色，不显示整行文字高亮。 */
  function onPreviewMouseUp(e: MouseEvent) {
    const v = view;
    if (!v || !split() || e.button !== 0) return;
    const tgt = e.target as HTMLElement | null;
    if (!previewEl || !tgt || !previewEl.contains(tgt)) return;
    // 链接/复制钮/代码块头不是选行目标（这些仍按原动作处理）
    if (tgt.closest("a[href], button, .cb-copy, .cbh")) return;
    let startC: Node | null = null,
      startO = 0,
      endC: Node | null = null,
      endO = 0;
    // 编辑器里已有的 DOM 选区可能还在 Selection 上（点预览时并非总被浏览器改写）；
    // 只有当选区两端都落在预览里才按拖选处理，否则按点击点取 caret。
    const sel = window.getSelection();
    let range: Range | null = null;
    if (sel?.rangeCount && !sel.isCollapsed) {
      const r = sel.getRangeAt(0);
      if (previewEl.contains(r.startContainer) && previewEl.contains(r.endContainer)) range = r;
    }
    if (!range) {
      const cr =
        typeof document.caretRangeFromPoint === "function" ? document.caretRangeFromPoint(e.clientX, e.clientY) : null;
      if (cr && previewEl.contains(cr.startContainer)) range = cr;
    }
    if (!range) return;
    startC = range.startContainer;
    startO = range.startOffset;
    endC = range.endContainer;
    endO = range.endOffset;
    const a = sourceLineAtPreviewPoint(startC, startO);
    const b = sourceLineAtPreviewPoint(endC, endO);
    if (a == null || b == null) {
      sel?.removeAllRanges();
      return;
    }
    const first = Math.min(a, b);
    const last = Math.max(a, b);
    const from = v.state.doc.line(first).from;
    const to = v.state.doc.line(last).to;
    const cur = v.state.selection.main;
    if (cur.from !== from || cur.to !== to) v.dispatch({ selection: { anchor: from, head: to } });
    // 预览发起的选行只留行底色（2026-12-02 需求方）：隐藏源码的整行文字选中底色，
    // 同时清掉浏览器在预览文字上的原生选区，避免两边都出现文字高亮。
    v.dom.classList.add("line-only-selection");
    sel?.removeAllRanges();
  }
  /** 预览块表：复用阅读窗 data-line-start/end 锚（0 起）；容器与代码块外壳跳过（内部 pre 更精确） */
  function previewBlocks(): { start: number; end: number; top: number; height: number }[] {
    const pane = paneEl,
      art = previewEl;
    if (!pane || !art) return [];
    const pr = pane.getBoundingClientRect();
    const out: { start: number; end: number; top: number; height: number }[] = [];
    for (const el of Array.from(art.querySelectorAll<HTMLElement>("[data-line-start]"))) {
      const tag = el.tagName;
      if (tag === "OL" || tag === "UL" || tag === "TABLE" || tag === "BLOCKQUOTE" || el.classList.contains("callout"))
        continue;
      if (tag === "DIV" && el.classList.contains("codeblock")) continue;
      const r = el.getBoundingClientRect();
      if (r.height <= 0) continue;
      out.push({
        start: Number(el.dataset.lineStart ?? 0),
        end: Number(el.dataset.lineEnd ?? el.dataset.lineStart ?? 0),
        top: r.top - pr.top + pane.scrollTop,
        height: r.height,
      });
    }
    out.sort((a, b) => a.start - b.start || a.top - b.top);
    return out;
  }
  function syncPreviewFromEditor() {
    const pane = paneEl;
    const v = view;
    if (!pane || !v || !split()) return;
    const blocks = previewBlocks();
    if (!blocks.length) return;
    // 首尾贴边时退回“顶对顶 / 底对底”：文档开头两边都从第一行看起，比强行把第 N 行拉到基准线自然
    const sc = v.scrollDOM;
    if (sc.scrollTop <= 1) {
      pane.scrollTop = 0;
      expectedPreviewScroll = pane.scrollTop;
      return;
    }
    if (sc.scrollTop >= sc.scrollHeight - sc.clientHeight - 1) {
      pane.scrollTop = pane.scrollHeight;
      expectedPreviewScroll = pane.scrollTop;
      return;
    }
    // 以“窗口高度从下往上 3/4”处为共同基准：源码窗该处对应的文本，落在预览窗同一高度。
    const pos = sourcePosAtViewport(syncAnchorPx(sc)) ?? 0;
    const anchorP = syncAnchorPx(pane);
    let idx = 0;
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i].start <= pos) idx = i;
      else break;
    }
    const cur = blocks[idx];
    const next = blocks[idx + 1] ?? null;
    const spanEnd = next ? Math.max(next.start, cur.start + 1) : Math.max(cur.end + 1, cur.start + 1);
    const frac = Math.min(1, Math.max(0, (pos - cur.start) / (spanEnd - cur.start)));
    const nextTop = next ? next.top : cur.top + cur.height;
    pane.scrollTop = Math.max(0, cur.top + frac * Math.max(1, nextTop - cur.top) - anchorP);
    expectedPreviewScroll = pane.scrollTop;
  }
  function previewTopPos(anchorP: number): number {
    const pane = paneEl;
    if (!pane) return 0;
    const blocks = previewBlocks();
    if (!blocks.length) return 0;
    const anchor = pane.scrollTop + anchorP;
    if (anchor <= blocks[0].top) return 0;
    let idx = 0;
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i].top <= anchor) idx = i;
      else break;
    }
    const cur = blocks[idx];
    const next = blocks[idx + 1] ?? null;
    const topEnd = next ? next.top : cur.top + cur.height;
    const spanEnd = next ? Math.max(next.start, cur.start + 1) : Math.max(cur.end + 1, cur.start + 1);
    const frac = Math.min(1, Math.max(0, (anchor - cur.top) / Math.max(1, topEnd - cur.top)));
    return cur.start + frac * (spanEnd - cur.start);
  }
  function syncEditorFromPreview() {
    const v = view;
    const pane = paneEl;
    if (!v || !pane || !split()) return;
    const sc0 = v.scrollDOM;
    if (pane.scrollTop <= 1) {
      sc0.scrollTop = 0;
      expectedEditorScroll = sc0.scrollTop;
      return;
    }
    if (pane.scrollTop >= pane.scrollHeight - pane.clientHeight - 1) {
      sc0.scrollTop = sc0.scrollHeight;
      expectedEditorScroll = sc0.scrollTop;
      return;
    }
    const anchorP = syncAnchorPx(pane);
    const pos = previewTopPos(anchorP);
    const doc = v.state.doc;
    const line0 = Math.max(0, Math.min(doc.lines - 1, Math.floor(pos)));
    const ln = doc.line(line0 + 1);
    const sc = v.scrollDOM;
    const frac = Math.min(1, Math.max(0, pos - line0));
    // 源行可能软换行成多块：用整条逻辑行的文档跨度折算行内小数，与 sourcePosAtViewport 同一几何。
    const first = v.lineBlockAt(ln.from);
    const last = v.lineBlockAt(ln.to);
    const lineSpan = Math.max(1, last.top + last.height - first.top);
    const target = ln.from + Math.min(ln.length, Math.round(frac * ln.length));
    const anchorY = sc.getBoundingClientRect().top + anchorP;
    // 先按文档坐标粗定位（目标行可能尚未渲染，coordsAtPos 对屏外行返回 null），
    // 渲染后能取到视口坐标再把它精确挪到同一基准高度。
    sc.scrollTop = Math.max(0, first.top + frac * lineSpan - anchorP);
    const c = v.coordsAtPos(target);
    if (c) sc.scrollTop = Math.max(0, sc.scrollTop + c.top - anchorY);
    expectedEditorScroll = sc.scrollTop;
  }
  function onEditorScroll() {
    if (!split() || !view) return;
    const top = view.scrollDOM.scrollTop;
    if (expectedEditorScroll != null && Math.abs(top - expectedEditorScroll) < 1) {
      expectedEditorScroll = null;
      return;
    }
    expectedEditorScroll = null;
    if (syncRaf) cancelAnimationFrame(syncRaf);
    syncRaf = requestAnimationFrame(() => {
      syncRaf = 0;
      syncPreviewFromEditor();
    });
  }
  function onPreviewScroll() {
    if (!split() || !paneEl) return;
    const top = paneEl.scrollTop;
    if (expectedPreviewScroll != null && Math.abs(top - expectedPreviewScroll) < 1) {
      expectedPreviewScroll = null;
      return;
    }
    expectedPreviewScroll = null;
    if (syncRaf) cancelAnimationFrame(syncRaf);
    syncRaf = requestAnimationFrame(() => {
      syncRaf = 0;
      syncEditorFromPreview();
    });
  }

  /** 精确跳行：小数部分折算成行内字符偏移后一起交给 scrollIntoView(y:"start")——
   *  CM 会把**目标字符所在的可视块**贴顶，行内比例与 topLine() 的跨度比例同一几何（同步行高）。 */
  function jumpToLine(lineFloat: number) {
    const v = view;
    if (!v || !s.current()) return;
    const n = v.state.doc.lines;
    const line0 = Math.max(0, Math.min(n - 1, Math.floor(lineFloat)));
    const frac = lineFloat - line0;
    const ln = v.state.doc.line(line0 + 1);
    const target = ln.from + Math.min(ln.length, Math.round(frac * ln.length));
    v.dispatch({ selection: { anchor: target }, effects: EditorView.scrollIntoView(target, { y: "start" }) });
    v.focus();
    // 程序跳转：滚动落定后刷新交接基线；不计入“用户滚动过”，避免阅读⇄编辑像素还原漂移
    ui.setEditorTouched(false);
    requestAnimationFrame(() => requestAnimationFrame(() => ui.setEditorBaseline(topLine())));
  }
  /** 阅读窗就地编辑：跳到整数行行首（0 起） */
  function jumpToLineStart(line: number) {
    jumpToLine(Math.max(0, line));
  }
  /** 就地编辑视口口径（2026-11-30 定稿）：光标落目标行行首。
   *  offsetPx 携带时做"等高对齐"：该行在编辑窗口内距顶的像素 = 阅读时距阅读窗口顶的像素；
   *  没带时退回 nearest（可见即零滚动）。程序滚动不计 touched。 */
  function focusLineStart(line: number, offsetPx?: number | null) {
    const v = view;
    if (!v || !s.current()) return;
    const ln = v.state.doc.line(Math.max(1, Math.min(v.state.doc.lines, Math.floor(line) + 1)));
    v.dispatch({ selection: { anchor: ln.from } });
    if (typeof offsetPx === "number" && Number.isFinite(offsetPx)) {
      // 等高对齐的滚动必须等 CM 自己的 scrollIntoView（jumpToLine 排的异步 effect）落定后再做，
      // 否则会被覆盖回顶行同步位；双 rAF 同时兼作显隐后的布局测量（避免量到 0 高度）。
      const offWanted = offsetPx;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const block = v.lineBlockAt(ln.from);
          const maxTop = Math.max(0, v.scrollDOM.scrollHeight - v.scrollDOM.clientHeight);
          const off = Math.max(
            0,
            Math.min(offWanted, v.scrollDOM.clientHeight - Math.min(block.height, v.scrollDOM.clientHeight)),
          );
          v.scrollDOM.scrollTop = Math.max(0, Math.min(maxTop, block.top - off));
          ui.setEditorTouched(false);
          requestAnimationFrame(() => ui.setEditorBaseline(topLine()));
        }),
      );
    } else {
      v.dispatch({ effects: EditorView.scrollIntoView(ln.from, { y: "nearest", yMargin: 20 }) });
      requestAnimationFrame(() => requestAnimationFrame(() => ui.setEditorBaseline(topLine())));
    }
    v.focus();
    ui.setEditorTouched(false);
  }

  /** 整篇替换（源码格式化专用）：
   *  ① 只替换公共前缀/后缀之间的中段——光标在未变化区域时原样保留；
   *  ② 单次 dispatch = 一个事务，Ctrl+Z 可把整次格式化一次撤销。 */
  function replaceAll(text: string) {
    const v = view;
    if (!v) return;
    const r = commonEditRange(v.state.doc.toString(), text);
    if (!r) return;
    v.dispatch({
      changes: { from: r.from, to: r.to, insert: r.insert },
      userEvent: "insert.command",
      annotations: editLabel.of(t("app.menu.document.format")),
    });
  }

  /* ── 编辑窗右键插入（方案 N-CTX-01）────────────────────────────
   * 模板纯函数只拿「光标附近的局部窗口」，不 doc.toString() 全文复制（P1-3 纪律）。
   * 所有命令一次 dispatch：一次 Ctrl+Z 还原；落盘仍走既有手动保存链路。 */
  function localWindow(kind: "block" | "lines" | "selection" | "inline", from: number, to: number) {
    const doc = view!.state.doc;
    if (kind === "selection") {
      const base = from;
      return { src: doc.sliceString(from, to), base, from: 0, to: to - from };
    }
    if (kind === "inline") {
      // 格式切换要看到选区两侧的标记：前后各带一行，窗口仍只读局部
      const a = doc.lineAt(from);
      const b = doc.lineAt(to);
      const prev = a.number > 1 ? doc.line(a.number - 1) : a;
      const next = b.number < doc.lines ? doc.line(b.number + 1) : b;
      const base = prev.from;
      return { src: doc.sliceString(base, next.to), base, from: from - base, to: to - base };
    }
    if (kind === "block") {
      const line = doc.lineAt(Math.max(from, to));
      const next = line.number < doc.lines ? doc.line(line.number + 1) : null;
      const base = line.from;
      const end = next ? next.to : line.to;
      return {
        src: doc.sliceString(base, end),
        base,
        from: Math.max(0, from - base),
        to: to - base,
      };
    }
    const a = doc.lineAt(from);
    let b = doc.lineAt(to);
    if (to > from && b.from === to && b.to > b.from) b = doc.line(b.number - 1);
    // 有序列表续号：把选区上方最近的非空行也带进窗口，供 prevOrdered 扫描
    const first = (() => {
      for (let n = a.number - 1; n >= 1; n--) {
        const l = doc.line(n);
        if (l.text.trim() !== "") return l;
      }
      return a;
    })();
    const base = first.from;
    return { src: doc.sliceString(base, b.to), base, from: from - base, to: to - base };
  }

  function applyOp(op: EditOp, base: number, focus = true, label?: string) {
    const v = view;
    if (!v) return;
    v.dispatch({
      changes: { from: base + op.from, to: base + op.to, insert: op.insert },
      selection: { anchor: base + op.selFrom, head: base + op.selTo },
      effects: EditorView.scrollIntoView(base + op.selFrom),
      // 命令各自成步：insert.command 不匹配 CM 的可合并 userEvent
      userEvent: "insert.command",
      annotations: label ? editLabel.of(label) : undefined,
    });
    if (focus) v.focus();
  }

  async function runEditorCommand(cmd: EditorCmd): Promise<boolean> {
    const v = view;
    if (!v) return false;
    const main = v.state.selection.main;
    const from = main.from,
      to = main.to;
    switch (cmd.kind) {
      case "table": {
        const w = localWindow("block", from, to);
        applyOp(tableOp(w.src, w.from, w.to, cmd.cols, cmd.rows, cmd.labels), w.base, true, t("editor.block.table"));
        break;
      }
      case "code": {
        if (from !== to) {
          const w = localWindow("selection", from, to);
          applyOp(codeBlockOp(w.src, 0, w.to, cmd.lang), w.base, true, t("editor.block.code"));
        } else {
          const w = localWindow("block", from, to);
          applyOp(codeBlockOp(w.src, w.from, w.to, cmd.lang), w.base, true, t("editor.block.code"));
        }
        break;
      }
      case "heading": {
        const w = localWindow("lines", from, to);
        applyOp(
          prefixLinesOp(w.src, w.from, w.to, "heading", cmd.level),
          w.base,
          true,
          t("editor.panel.headingLevel", { lv: cmd.level }),
        );
        break;
      }
      case "callout": {
        if (from !== to) {
          const w = localWindow("lines", from, to);
          applyOp(calloutOp(w.src, w.from, w.to, cmd.callout), w.base, true, t("editor.block.callout"));
        } else {
          const w = localWindow("block", from, to);
          applyOp(calloutOp(w.src, w.from, w.to, cmd.callout), w.base, true, t("editor.block.callout"));
        }
        break;
      }
      case "emoji": {
        // 行内纯替换，不需要上下文窗口（P1-3：不复制周边文本）
        applyOp(emojiOp("", from, to, cmd.text), 0, true, t("editor.emoji.title"));
        break;
      }
      case "image": {
        const w = localWindow("block", from, to);
        applyOp(imageOp(w.src, w.from, w.to, cmd.labels), w.base, true, t("editor.block.image"));
        break;
      }
      case "link": {
        if (from !== to) {
          const w = localWindow("selection", from, to);
          applyOp(linkOp(w.src, 0, w.to, cmd.labels), w.base, true, t("editor.block.link"));
        } else {
          const w = localWindow("block", from, to);
          applyOp(linkOp(w.src, w.from, w.to, cmd.labels), w.base, true, t("editor.block.link"));
        }
        break;
      }
      case "hr": {
        const w = localWindow("block", from, to);
        applyOp(hrOp(w.src, w.from, w.to), w.base, true, t("editor.block.divider"));
        break;
      }
      case "yaml": {
        // 只读文档开头片段：front matter 判定与插入定坐标都在首区，不复制全文（P1-3）
        const doc = v.state.doc;
        const head = doc.sliceString(0, Math.min(doc.length, 64 * 1024));
        const op = yamlOp(head);
        if (!op) {
          s.toast(t("editorpane.yamlExists"));
          return false;
        }
        applyOp(op, 0, true, t("editor.block.yaml"));
        break;
      }
      case "wrap": {
        if (from !== to) {
          const label =
            cmd.style === "bold"
              ? t("editor.wrap.bold")
              : cmd.style === "italic"
                ? t("editor.wrap.italic")
                : cmd.style === "code"
                  ? t("editor.wrap.code")
                  : cmd.style === "strike"
                    ? t("editor.wrap.strike")
                    : t("editor.wrap.link");
          if (cmd.style === "link") {
            // 链接切换 P1（N-CTX-02 §3.5），P0 维持“应用”语义
            const w = localWindow("selection", from, to);
            applyOp(wrapOp(w.src, 0, w.to, "link"), w.base, true, label);
          } else {
            const w = localWindow("inline", from, to);
            const op = toggleWrapOp(w.src, w.from, w.to, cmd.style);
            if (op) applyOp(op, w.base, true, label);
          }
        }
        break;
      }
      case "list": {
        const label =
          cmd.list === "quote"
            ? t("editor.list.quote")
            : cmd.list === "task"
              ? t("editor.list.task")
              : cmd.list === "ol"
                ? t("editor.list.ol")
                : t("editor.list.ul");
        const w = localWindow("lines", from, to);
        // 2026-12-07 定夺（N-CTX-02 D1-B/D3-A）：有选区时列表/引用走切换；动作后菜单收起
        applyOp(
          cmd.list === "quote" ? toggleQuoteOp(w.src, w.from, w.to) : toggleListOp(w.src, w.from, w.to, cmd.list),
          w.base,
          true,
          label,
        );
        break;
      }
      case "clip": {
        const text = v.state.sliceDoc(from, to);
        const doc = v.state.doc;
        if (cmd.action === "selectAll") {
          v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } });
          v.focus();
          return true;
        }
        if (cmd.action === "copy") {
          if (!text) return false;
          try {
            await navigator.clipboard.writeText(text);
            s.toast(t("editorpane.copied"));
          } catch {
            s.toast(t("side.status.clipboardFail"));
          }
          v.focus();
          return true;
        }
        if (cmd.action === "cut") {
          if (!text) return false;
          try {
            await navigator.clipboard.writeText(text);
          } catch {
            s.toast(t("side.status.clipboardFail"));
            return false;
          }
          if (v.state.doc !== doc) return false; // 等待期间文档已变：不作废用户输入
          applyOp({ from, to, insert: "", selFrom: from, selTo: from }, 0, true, t("editor.action.cut"));
          s.toast(t("editorpane.cut"));
          return false;
        }
        if (cmd.action === "delete") {
          if (!text) return false;
          applyOp({ from, to, insert: "", selFrom: from, selTo: from }, 0, true, t("editor.action.delete"));
          return false;
        }
        // paste
        let clip: string | null = null;
        try {
          clip = await navigator.clipboard.readText();
        } catch {
          /* 权限/非安全上下文 */
        }
        if (clip == null) {
          s.toast(t("editorpane.clipboard.readFailed"));
          return false;
        }
        if (!clip) {
          s.toast(t("editorpane.clipboard.empty"));
          return false;
        }
        if (v.state.doc !== doc) return false;
        applyOp(
          { from, to, insert: clip, selFrom: from + clip.length, selTo: from + clip.length },
          0,
          true,
          t("editor.action.paste"),
        );
        s.toast(t("editorpane.pasted"));
        return false;
      }
    }
    return !v.state.selection.main.empty;
  }

  // 双 rAF：等 scrollIntoView 的几何应用稳定后再读顶行——单帧读会在滚动生效前
  // 拿到旧位置，把大纲点击刚设好的 activeSec 覆写回上一章节（差一章的根因之二）
  function syncOutline() {
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        raf = 0;
        const l = topLine();
        const cur = s.current();
        if (l != null && cur) {
          // 章节判定：行号落在哪个 outline 区间（触底时 topLine 已自然到文末 → 末章）
          const ol = cur.outline;
          let sec: number | null = ol.length ? ol[0].sec : null;
          for (const o of ol) if (l >= o.line) sec = o.sec;
          s.setActiveSec(sec);
        }
      });
    });
  }

  function focusEditor() {
    view?.focus();
  }
  function hasSelection() {
    return !!view && !view.state.selection.main.empty;
  }

  /** Tab / Shift-Tab（2026-11-27 编辑窗口优化）：
   *  - 有选区时缩进整行（含 Alt 矩形/多选区），并把列表块内的有序标记整体重排，
   *    使 Tab 进父项后的首个子项从 1 开始（阅读区显示 2.1.）；
   *  - 无选区维持 CM 原行为（光标处插 \t / Shift-Tab 反缩进）。 */
  function tabListIndent(outdent: boolean, forceLine = false): boolean {
    const v = view;
    if (!v) return false;
    const sel = v.state.selection;
    // 单光标无选区：保持 CM 原行为（光标处插 \t / 反缩进）；
    // 编辑栏「缩进/取消缩进」按钮 forceLine=true：即使无选区也按当前行处理。
    if (!forceLine && sel.ranges.length === 1 && sel.ranges[0].empty) return outdent ? indentLess(v) : insertTab(v);
    const doc = v.state.doc;
    const touchedDoc = new Set<number>();
    for (const r of sel.ranges) {
      const a = doc.lineAt(r.from).number;
      let b = doc.lineAt(r.to).number;
      // 选区结束正好落在行首：该行不算被选中（与 paragraph 选区口径一致）
      if (r.to > r.from && doc.lineAt(r.to).from === r.to) b = Math.max(a, b - 1);
      for (let n = a; n <= b; n++) touchedDoc.add(n);
    }
    if (!touchedDoc.size) return false;
    const first = Math.min(...touchedDoc);
    const last = Math.max(...touchedDoc);
    const isList = (n: number) => splitListLine(doc.line(n).text) !== null;
    let start = first,
      end = last;
    while (start > 1) {
      const prev = doc.line(start - 1);
      if (prev.text.trim() !== "" && !splitListLine(prev.text)) break;
      start--;
    }
    while (end < doc.lines) {
      const next = doc.line(end + 1);
      if (next.text.trim() !== "" && !splitListLine(next.text)) break;
      end++;
    }
    let hasList = false;
    for (let n = start; n <= end; n++)
      if (isList(n)) {
        hasList = true;
        break;
      }
    // 选区跨出了列表块 / 块内没有列表：退回 CodeMirror 的行缩进
    if (!hasList || [...touchedDoc].some((n) => n < start || n > end)) {
      return outdent ? indentLess(v) : indentMore(v);
    }
    const lines: string[] = [];
    for (let n = start; n <= end; n++) lines.push(doc.line(n).text);
    const touched = new Set([...touchedDoc].map((n) => n - start));
    const indented = indentBlockLines(lines, touched, "\t", outdent);
    const text = renumberOrderedBlock(indented, touched).join("\n");
    v.dispatch({
      changes: { from: doc.line(start).from, to: doc.line(end).to, insert: text },
      userEvent: "input.indent",
      annotations: editLabel.of(t(outdent ? "editorpane.history.outdent" : "editorpane.history.indent")),
      scrollIntoView: true,
    });
    return true;
  }

  /** 右键 mousedown 先记选区：CM/浏览器可能在 contextmenu 前就把选区收成光标 */
  let savedSel: { from: number; to: number } | null = null;
  function onMouseDown(e: MouseEvent) {
    if (e.button !== 2) return;
    const s = view?.state.selection.main;
    savedSel = s && !s.empty ? { from: s.from, to: s.to } : null;
  }

  /** 编辑窗右键：落在选区内保留原选区；落在选区外把光标移到右键点（方案 §2.1） */
  function onContextMenu(e: MouseEvent) {
    const v = view;
    if (!v) return;
    e.preventDefault();
    const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
    const current = v.state.selection.main;
    const keep = savedSel ?? (current.empty ? null : { from: current.from, to: current.to });
    savedSel = null;
    if (pos != null) {
      if (keep && pos >= keep.from && pos <= keep.to) {
        v.dispatch({ selection: { anchor: keep.from, head: keep.to } });
      } else {
        v.dispatch({ selection: { anchor: pos } });
      }
    }
    const after = v.state.selection.main;
    ui.setCtxMenu({ kind: "editor", x: e.clientX, y: e.clientY, hasSelection: !after.empty });
  }

  // 软换行 / Obsidian 语法开关变化会改变 mdToHtml 输出：分栏预览开着时重渲
  createEffect(
    on(
      () => [s.settings().softBreakBr, s.settings().obsidianSyntax] as const,
      () => {
        if (split()) schedulePreview(0);
      },
      { defer: true },
    ),
  );

  // 主题切换：mermaid SVG 是烘焙配色，必须原位重渲（与阅读窗同口径）；MathJax 用 currentColor 会自动跟随
  createEffect(
    on(
      () => s.settings().theme,
      (theme, prev) => {
        if (prev === undefined || theme === prev || !split() || !previewEl) return;
        void renderMermaid(previewEl, undefined, theme, previewRenderOptions());
        void renderZenuml(previewEl, theme, previewRenderOptions());
      },
      { defer: true },
    ),
  );

  onMount(() => {
    ui.setEditorTouched(false); // 用户真的滚动过才算（滚轮/指针按下/翻页键）
    window.addEventListener("resize", schedulePreviewSelectionSync);
    // 新编辑会话：历史随编辑器清空，下拉列表也从空开始
    setJournal(emptyJournal());
    setOpenHist(null);
    const extensions = [
      ...folioSetup,
      autocompletion({ override: [owCompletionSource] }),
      EditorView.domEventHandlers({
        mousedown: (e, v) => {
          if (!(e.ctrlKey || e.metaKey) || e.button !== 0) return false;
          const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos == null || !findOwTokenAt(v.state.doc.toString(), pos)) return false;
          e.preventDefault();
          void jumpOwAt(pos);
          return true;
        },
        keydown: (e, v) => {
          if (!(e.ctrlKey || e.metaKey) || e.key !== "Enter") return false;
          const pos = v.state.selection.main.head;
          if (!findOwTokenAt(v.state.doc.toString(), pos)) return false;
          e.preventDefault();
          void jumpOwAt(pos);
          return true;
        },
      }),
      md(), // GFM 解析器配置见 lib/mdEditor.ts（默认 CommonMark 会丢删除线/任务/表格着色）
      // 着色必须接在基本编辑扩展之后：其 defaultHighlightStyle 是 fallback，
      // 我们定义过的 tag 才不会被那套通用浅色配色覆盖（原型对齐见 mdstyle.ts）
      syntaxHighlighting(mdHighlight),
      mdStructural,
      EditorView.lineWrapping,
      // Tab = 制表符（需求方 2026-11-19 定夺）。CM 默认不绑 Tab（焦点切换给浏览器），
      // 这里插回制表语义：无选择→光标处插 \t；有选择→整段行首加 \t；Shift-Tab 反操作。
      // indentUnit 设为 "\t" 让缩进落的是制表符而不是空格；需要焦点导航时 Ctrl+M 切换
      // （basicSetup 自带 toggleTabFocusMode）。
      indentUnit.of("\t"),
      keymap.of([
        // Alt+drag 矩形选择 / 多选区输入删除由 basicSetup 的 rectangularSelection +
        // allowMultipleSelections 提供；Tab 对选区走 tabListIndent（整行缩进 + 有序列表重排）。
        { key: "Tab", run: () => tabListIndent(false), shift: () => tabListIndent(true) },
        // 撤销/重做方案 v1.0：补 Windows 默认未绑定的 Ctrl+Shift+Z 重做别名
        //（basicSetup 已含 Mod-z / Mod-y，不重复绑定）
        { key: "Mod-Shift-z", run: () => runRedo(), preventDefault: true },
      ]),
      // 中英混排文档里浏览器拼写检查满屏红波浪线（把 focus.css、拼音词全判"错拼"）——
      // contenteditable 默认 spellcheck=true，显式关闭
      EditorView.contentAttributes.of({ spellcheck: "false" }),
      EditorView.contentAttributes.of({ autocorrect: "off", autocapitalize: "off" }),
      EditorView.updateListener.of((u) => {
        // 用户自己点/选/输入时恢复正常文字选区显示；预览发起的“只显示行底色”到此结束
        // （预览 dispatch 在本监听之后才加 class，不会被这一句立刻清掉）
        if (u.docChanged || u.selectionSet) u.view.dom.classList.remove("line-only-selection");
        // P1-3：按键热路径不再 toString + 全文比较；只挂脏，正文快照由 store 防抖取一次
        if (u.docChanged) {
          s.markDraftChanged();
          // 撤销/重做方案 v1.0：历史深度回写 ui 信号，驱动「文档」菜单可用性
          const h = historyDepths(u.state);
          ui.setEditorHistoryDepth(h.undo, h.redo);
          // Word 式下拉：用 undoDepth 当锚同步步骤日志（命令事务带 editLabel / userEvent）
          const nav = u.transactions.some((tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo"));
          const editTr = nav ? undefined : u.transactions.find((tr) => tr.docChanged);
          const texts = editTr ? txTexts(editTr) : { added: "", removed: "" };
          setJournal((j) =>
            reduceJournal(j, {
              undoDepth: h.undo,
              redoDepth: h.redo,
              navigation: nav,
              added: texts.added,
              removed: texts.removed,
              label: editTr?.annotation(editLabel),
            }),
          );
          if (!nav) setOpenHist(null);
          // 实时预览：编辑变化防抖重渲右侧预览
          schedulePreview();
        }
        if (u.viewportChanged || u.selectionSet) syncOutline();
        if (u.selectionSet) schedulePreviewSelectionSync();
        // 折叠占位胶囊文案（已折叠 N 行）随折叠/正文变化更新；每帧最多一次
        if (!foldRaf) {
          foldRaf = requestAnimationFrame(() => {
            foldRaf = 0;
            if (view) syncFoldPlaceholders(view);
          });
        }
      }),
    ];
    view = new EditorView({ doc: s.draftSrc(), parent: host, extensions });
    view.scrollDOM.addEventListener("scroll", onEditorScroll);
    // 撤销/重做（方案 v1.0）：经桥暴露，历史深度由 updateListener 同步；成功后把焦点还给编辑器
    function runUndo() {
      const v = view;
      if (!v) return false;
      const ok = undoOnce(v);
      if (ok) v.focus();
      return ok;
    }
    function runRedo() {
      const v = view;
      if (!v) return false;
      const ok = redoOnce(v);
      if (ok) v.focus();
      return ok;
    }
    /* 外部刷新：整篇换内容时重建 EditorState——撤销历史与 Word 式步骤日志都指向旧正文，
     * 必须一起清空；光标按旧行号夹取恢复。focus=false 供阅读预览态使用（不抢焦点）。 */
    function cursorLine(): number {
      const v = view;
      if (!v) return 1;
      return v.state.doc.lineAt(v.state.selection.main.head).number;
    }
    /** 编辑栏「缩进 / 取消缩进」按钮：无选区时也按当前行缩进 */
    function indentLines(outdent: boolean) {
      tabListIndent(outdent, true);
    }
    /** 主选区文本（格式化按钮用；空选区 = 整篇） */
    function getSelection(): { from: number; to: number; text: string } | null {
      const v = view;
      if (!v) return null;
      // 矩形/多光标时主选区可能为空：取第一个非空范围，避免误判成"无选区"去格式化全文
      const r = v.state.selection.ranges.find((x) => !x.empty);
      if (!r) return null;
      return { from: r.from, to: r.to, text: v.state.sliceDoc(r.from, r.to) };
    }
    /** 局部格式化：替换指定区间，一次事务入历史 */
    function replaceRange(from: number, to: number, text: string) {
      const v = view;
      if (!v) return;
      const len = v.state.doc.length;
      const a = Math.max(0, Math.min(from, len));
      const b = Math.max(a, Math.min(to, len));
      v.dispatch({
        changes: { from: a, to: b, insert: text },
        selection: { anchor: a + text.length },
        userEvent: "insert.command",
        annotations: editLabel.of(t("app.menu.document.format")),
        scrollIntoView: true,
      });
      v.focus();
    }
    function reloadText(text: string, line: number, focus = true) {
      const v = view;
      if (!v) return;
      lineEnding = detectEol(text);
      const hadFocus = v.hasFocus;
      v.setState(EditorState.create({ doc: text, extensions }));
      setJournal(emptyJournal());
      setOpenHist(null);
      ui.setEditorHistoryDepth(0, 0);
      const target = Math.max(1, Math.min(line, v.state.doc.lines));
      const pos = v.state.doc.line(target).from;
      v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "nearest" }) });
      if (focus || hadFocus) v.focus();
      syncOutline();
    }
    ui.registerEditorBridge({
      jumpToLine,
      jumpToLineStart,
      focusLineStart,
      topLine,
      docText: () => currentEditorText(),
      replaceAll,
      hasSelection,
      runEditorCommand,
      focusEditor,
      runUndo,
      runRedo,
      cursorLine,
      reloadText,
      indentLines,
      getSelection,
      replaceRange,
    });
    // 挂桥时写入初始深度（正常为 0/0——新编辑器历史为空）
    {
      const h0 = historyDepths(view.state);
      ui.setEditorHistoryDepth(h0.undo, h0.redo);
    }
    // 撤销/重做下拉：点外面关闭；Esc 优先关下拉，不触发“放弃修改”
    const onHistDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement | null)?.closest?.(".hgroup")) setOpenHist(null);
    };
    const onHistKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && openHist()) {
        e.preventDefault();
        e.stopPropagation();
        setOpenHist(null);
      }
    };
    document.addEventListener("mousedown", onHistDown);
    document.addEventListener("keydown", onHistKey, true);
    view.contentDOM.addEventListener("mousedown", onMouseDown, true);
    view.contentDOM.addEventListener("contextmenu", onContextMenu);
    const pj = ui.takePendingEditorJump();
    if (pj != null && pj >= 0) jumpToLine(pj); // 0 是合法首行（就地编辑点第一段）
    // 就地编辑：视口同步完再补光标落点（等高对齐：行位与阅读窗口一致）
    const pc = ui.takePendingEditorCursor();
    if (pc && pc.line >= 0) focusLineStart(pc.line, pc.off);
    // 基线：跳转落定后的顶行（用户没滚动前一直有效）
    requestAnimationFrame(() => requestAnimationFrame(() => ui.setEditorBaseline(topLine())));
    // 用户真实滚动输入（滚轮/滚动条拖动/翻页键）才标记 touched；程序跳转与显隐测量不算
    const markTouched = () => ui.setEditorTouched(true);
    view.scrollDOM.addEventListener("wheel", markTouched, { passive: true });
    view.scrollDOM.addEventListener("pointerdown", markTouched);
    view.contentDOM.addEventListener(
      "keydown",
      (e) => {
        if (!e.ctrlKey && !e.metaKey && ["PageDown", "PageUp", "Home", "End", "ArrowDown", "ArrowUp"].includes(e.key))
          markTouched();
      },
      true,
    );
    const cleanupTouched = () => {
      view?.scrollDOM.removeEventListener("wheel", markTouched);
      view?.scrollDOM.removeEventListener("pointerdown", markTouched);
    };
    onCleanup(cleanupTouched);
    view.focus();
    syncOutline();
    // 预览阅读（v1.1）：display:none 期间 CodeMirror 量不到尺寸，重新显示时强制重测
    createEffect(() => {
      if (s.mode() === "edit" && view) view.requestMeasure();
    });
    onCleanup(() => {
      ui.registerEditorBridge(null);
      document.removeEventListener("mousedown", onHistDown);
      document.removeEventListener("keydown", onHistKey, true);
      view?.contentDOM.removeEventListener("mousedown", onMouseDown, true);
      view?.contentDOM.removeEventListener("contextmenu", onContextMenu);
      view?.scrollDOM.removeEventListener("scroll", onEditorScroll);
      if (raf) cancelAnimationFrame(raf);
      if (foldRaf) cancelAnimationFrame(foldRaf);
      window.clearTimeout(previewTimer);
      cancelAnimationFrame(syncRaf);
      cancelAnimationFrame(selSyncRaf);
      window.removeEventListener("resize", schedulePreviewSelectionSync);
      clearPreviewSelection();
      view?.destroy();
    });
  });

  return (
    <div class="editor-wrap" classList={{ "is-hidden": s.mode() !== "edit", split: split() }}>
      <div class="editor-bar">
        {/* Word 式撤销/重做：按钮单击走一步，箭头展开操作列表（最新在上） */}
        <div class="hgroup">
          <div class="hwrap">
            <button
              type="button"
              class="hbtn"
              title={t("editorpane.history.undoTitle")}
              aria-label={t("editorpane.history.undo")}
              disabled={!ui.editorCanUndo()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setOpenHist(null);
                ui.getEditorBridge()?.runUndo();
              }}
            >
              <svg class="ico">
                <use href="#i-undo" />
              </svg>
            </button>
            <button
              type="button"
              class="harrow"
              title={t("editorpane.history.undoHistory")}
              aria-label={t("editorpane.history.undoHistory")}
              disabled={!ui.editorCanUndo()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleHist("undo")}
            >
              ▾
            </button>
            <Show when={openHist() === "undo"}>
              <div class="hmenu" role="menu">
                <For each={undoItems()}>
                  {(step, i) => (
                    <button
                      type="button"
                      class="hitem"
                      classList={{ hot: i() === 0 }}
                      role="menuitem"
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setHoverN(i() + 1)}
                      onClick={() => jumpHistory(step.depth - 1)}
                    >
                      {stepLabel(step)}
                    </button>
                  )}
                </For>
                <div class="hfoot">{tp("editorpane.history.undoCount", hoverN(), { n: hoverN() })}</div>
              </div>
            </Show>
          </div>
          <div class="hwrap">
            <button
              type="button"
              class="hbtn"
              title={t("editorpane.history.redoTitle")}
              aria-label={t("editorpane.history.redo")}
              disabled={!ui.editorCanRedo()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setOpenHist(null);
                ui.getEditorBridge()?.runRedo();
              }}
            >
              <svg class="ico">
                <use href="#i-redo" />
              </svg>
            </button>
            <button
              type="button"
              class="harrow"
              title={t("editorpane.history.redoHistory")}
              aria-label={t("editorpane.history.redoHistory")}
              disabled={!ui.editorCanRedo()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleHist("redo")}
            >
              ▾
            </button>
            <Show when={openHist() === "redo"}>
              <div class="hmenu" role="menu">
                <For each={redoItems()}>
                  {(step, i) => (
                    <button
                      type="button"
                      class="hitem"
                      classList={{ hot: i() === 0 }}
                      role="menuitem"
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setHoverN(i() + 1)}
                      onClick={() => jumpHistory(step.depth)}
                    >
                      {stepLabel(step)}
                    </button>
                  )}
                </For>
                <div class="hfoot">{tp("editorpane.history.redoCount", hoverN(), { n: hoverN() })}</div>
              </div>
            </Show>
          </div>
        </div>
        <span class="hsep" />
        {/* 缩进 / 取消缩进：对选中行统一增减一级；有序列表随缩进重排层级序号 */}
        <button
          type="button"
          class="hbtn"
          title={t("editorpane.indent")}
          aria-label={t("editorpane.indent")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => ui.getEditorBridge()?.indentLines(false)}
        >
          <svg class="ico">
            <use href="#i-indent" />
          </svg>
        </button>
        <button
          type="button"
          class="hbtn"
          title={t("editorpane.outdent")}
          aria-label={t("editorpane.outdent")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => ui.getEditorBridge()?.indentLines(true)}
        >
          <svg class="ico">
            <use href="#i-outdent" />
          </svg>
        </button>
        <button
          type="button"
          class="hbtn"
          title={t("editorpane.format")}
          aria-label={t("editorpane.format")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void formatSelectionOrDocument(s)}
        >
          <svg class="ico">
            <use href="#i-format" />
          </svg>
        </button>
        <span class="hsep" />
        {/* 实时分栏预览（原型 folio-live-preview-prototype.html）：左源码、右只读预览 */}
        <button
          type="button"
          class="hbtn preview-toggle"
          classList={{ on: split() }}
          title={t(split() ? "editorpane.livePreview.off" : "editorpane.livePreview")}
          aria-label={t(split() ? "editorpane.livePreview.off" : "editorpane.livePreview")}
          aria-pressed={split() ? "true" : "false"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleSplit}
        >
          <svg class="ico">
            <use href="#i-eye" />
          </svg>
        </button>
        <span class="sp" />
        <Show when={s.dirty()}>
          <span class="hint" style={{ color: "var(--amber)" }}>
            {t("editorpane.dirty")}
          </span>
        </Show>
        {/* §8.2 按钮组口径：等宽、dismiss（放弃修改）居左 */}
        <span class="mfb">
          <button class="btn" title={t("editorpane.discard.title")} onClick={() => s.discard()}>
            {t("editorpane.discard")}
          </button>
          <button
            class="btn primary"
            title={t("editorpane.save.title")}
            disabled={s.saving()}
            onClick={() => void s.saveAndReturn()}
          >
            <svg class="ico ico-14">
              <use href="#i-save" />
            </svg>
            {t("editorpane.saveAndReturn")}
          </button>
        </span>
      </div>
      <div class="editor-main">
        <div class="cm-host" ref={host} />
      </div>
      <Show when={split()}>
        <div
          class="preview-pane"
          ref={(el) => {
            paneEl = el;
          }}
          onScroll={onPreviewScroll}
        >
          <div
            class="preview-line-layer"
            ref={(el) => {
              previewBandEl = el;
            }}
          />
          <article
            class="prose"
            ref={(el) => {
              previewEl = el;
            }}
            classList={{
              sans: !s.settings().serif,
              "density-compact": s.settings().tableDensity === "compact",
              "density-loose": s.settings().tableDensity === "loose",
              "show-block-ids": s.settings().showBlockIds === true,
            }}
            onClick={onPreviewClick}
            onMouseUp={onPreviewMouseUp}
          />
        </div>
      </Show>
    </div>
  );
}
