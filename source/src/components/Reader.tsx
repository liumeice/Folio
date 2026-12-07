/* 阅读视图：渲染 + 滚动联动 + 位置源注册 + 导航执行 + 任务勾选/外链/图片。
 * 语义全部对齐 PRD：FR-2（渲染）、FR-3（大纲联动/判据）、FR-4（恢复）、FR-5（历史）、FR-7.6（勾选）。 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { revealInFolder } from "../lib/actions";
import { api } from "../lib/api";
import {
  BOOKMARK_COLOR_OPTIONS,
  type BookmarkColor,
  bookmarkColorLabelKey,
  bookmarkColorValue,
  DEFAULT_BOOKMARK_COLOR,
  normalizeBookmarkColor,
} from "../lib/bookmarkColors";
import { type BlockView, bmkNorm, newRangeBookmark, type ResolvedBookmark, resolveBookmarks } from "../lib/bookmarks";
import { applyColorChips } from "../lib/colorchip";
import { t, tp } from "../lib/i18n";
import { detectContentLang } from "../lib/i18n/detect";
import { formatNumber } from "../lib/i18n/format";
import { typesetMathIn } from "../lib/mathjax";
import {
  flipTaskInSrc,
  headingsOfSrc,
  mdToHtml,
  type RenderOptions,
  renderEmbeddedHtml,
  setSoftBreakBr,
  taskOrdinalOf,
} from "../lib/md";
import { renderMermaid } from "../lib/mermaidRender";
import {
  ACTIVE_SEC_ZONE,
  type AnchorBlk,
  HEAD_OFFSET,
  lineFromAnchors,
  lineOffFromLine,
  markTypesetSettled,
  pxFromLine,
  registerAnchorCompensate,
  SYNC_EPSILON,
} from "../lib/nav";
import { normalizeOwHeading, owBaseName } from "../lib/obsidian";
import { buildRenderOptions } from "../lib/renderOptions";
import { useStore } from "../lib/store";
import { commonEditRange } from "../lib/textedit";
import type { DocFull, OwResolved, OwTargetRef } from "../lib/types";
import * as ui from "../lib/ui";
import { countWords } from "../lib/wordcount";
import { renderZenuml } from "../lib/zenumlRender";

/** 大纲坐标系：只认携带 data-sec 的标题（引用块/提示块内的标题无锚点，见 lib/md.ts CON-02） */
const HSEC = "h1[data-sec],h2[data-sec],h3[data-sec],h4[data-sec],h5[data-sec],h6[data-sec]";

const clip = (u: string) => (u.length > 48 ? u.slice(0, 48) + "…" : u);
function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
/** 词法拼接 base + rel（相对 .md 链接用；与 folio-fs::normalize_join 同思路，不触盘）。
 *  保留盘符/共享名根，".." 最多退到根为止，不越界。 */
function joinDocPath(baseDir: string, rel: string): string | null {
  if (!baseDir) return null;
  const sep = baseDir.includes("\\") ? "\\" : "/";
  const parts = baseDir.split(/[\\/]/);
  for (const seg of rel.split(/[\\/]/)) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 1) parts.pop();
    } else parts.push(seg);
  }
  return parts.length ? parts.join(sep) : null;
}

/* 空态模板按语言重建（多语言设计 §4.4.7）：kbd 加粗由调用方以占位值传入，消息本身不含 HTML */
const emptyHtml = () => `
  <div class="empty-state">
    <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" style="margin:0 auto;opacity:.5">
      <path d="M6 2h8l4 4v16H6z"/><path d="M14 2v4h4"/><path d="M9 13h6M9 17h4"/>
    </svg>
    <h3>${t("reader.empty.title")}</h3>
    <p>${t("reader.empty.hint1", { kbd: "<b>Ctrl+O</b>" })}<br>
    ${t("reader.empty.hint2")}</p>
  </div>`;

export default function Reader() {
  const s = useStore();
  let view!: HTMLDivElement;
  let article!: HTMLElement;
  /* 阅读窗就地编辑（2026-11-30）：全文共享一支铅笔 + 右键菜单。
   * 铅笔在 .view 内绝对定位（随内容滚动），垂直跟随光标所在可视行；目标行取
   * closest("[data-line-start]") 的精确 0 起行号，代码块再按行内光标/行高细分。 */
  let pencil!: HTMLButtonElement;
  let pencilHideTimer = 0;
  const [readerCtx, setReaderCtx] = createSignal<{
    x: number;
    y: number;
    line: number;
    off: number | null;
    text: string;
    sel: string;
    raw: string;
    /** 选区书签数据（右键时采集；无选区为 null，「添加书签」置灰） */
    bm: {
      line: number;
      endLine: number;
      quote: string;
      blockText: string;
      section?: string;
      sectionLine?: number;
      ax: number;
      yb: number;
    } | null;
  } | null>(null);

  /* 渲染 chrome 文案（P4b，设计 §4.6.1）：随 locale() 重算；mdToHtml/图表渲染器共用这一份。
   * callout 五标签复用 editor.callout.*（与编辑右键菜单同术语）。 */
  const renderOptions = createMemo<RenderOptions>(() =>
    buildRenderOptions({ obsidianSyntax: s.settings().obsidianSyntax === true, embed: "live" }),
  );

  /* ══ 滚动同步坐标设施（方案 v1.2 §4.1/§4.2）══
   * 一把尺：小数源码行号 lineFloat；阅读窗几何一律经 data-line-start/end 锚点块表换算。 */
  let layoutEpoch = 0; // 排版/主题/尺寸变化 → 锚点表几何失效
  let _lastNav: ReturnType<typeof s.navRequest> = null; // 等待"终局重放"的定位请求
  let _replayRounds = 0;
  let _settleDeadline = 0;
  let scrollGuardUntil = 0; // 程序滚动豁免窗（ms）
  let pendingImages: Promise<void> = Promise.resolve();
  let pendingObsidian: Promise<void> = Promise.resolve();
  let lastTopLine = 0; // 视口顶行号（设置变更后原位还原用）
  let lastWordCount = 0; // 最近一次渲染的字数（任务勾选 fast path 增量维护）
  let curDoc: DocFull | null = null; // 补偿路径同步读文档（避开信号）
  const lineCountCache = new WeakMap<DocFull, number>();

  /** 所有程序写 scrollTop 的唯一通道（applyNav/补偿/重放/设置还原）：
   *  写后开豁免窗——scroll 事件异步且可能被合并，onScroll 内滚动会滚动续窗（滚动续窗见 onScroll）。 */
  function programScroll(fn: () => void) {
    fn();
    scrollGuardUntil = Date.now() + 100;
  }

  interface AnchorSet {
    blks: AnchorBlk[];
    els: HTMLElement[];
    docLines: number;
  }
  let anchorsCache: { key: string; set: AnchorSet } | null = null;
  /** 影响排版几何的设置签名（不含 theme：颜色不改度量，图表变色由补偿层接住）+ 视口宽（侧栏/焦点模式） */
  function typeSig(): string {
    const st = s.settings();
    return [
      st.serif,
      st.fsSerif,
      st.fsSans,
      st.width,
      st.lh,
      st.letterSpacing,
      st.paraSpacing,
      st.align,
      st.codeFs,
      st.tableDensity,
      view ? view.clientWidth : 0,
    ].join("|");
  }
  function anchors(doc: DocFull): AnchorSet | null {
    if (!view || !article?.isConnected) return null;
    const key = doc.meta.id + "|" + renderSeq + "|" + layoutEpoch + "|" + typeSig();
    if (anchorsCache && anchorsCache.key === key) return anchorsCache.set;
    const raw = [...article.querySelectorAll<HTMLElement>("[data-line-start]")];
    if (!raw.length) return null;
    const vr = view.getBoundingClientRect();
    const baseTop = vr.top - view.scrollTop;
    const pairs = raw
      .map((el) => {
        const st = Number(el.getAttribute("data-line-start"));
        const enRaw = Number(el.getAttribute("data-line-end"));
        const en = Number.isFinite(enRaw) && enRaw >= st ? enRaw : st;
        const r = el.getBoundingClientRect();
        const top = Math.max(0, r.top - baseTop);
        return { el, blk: { start: st, end: en, top, bottom: Math.max(top, r.bottom - baseTop) } };
      })
      .filter((p) => Number.isFinite(p.blk.start));
    // 二分不变量=按 top 升序（文档序通常成立；防御性同键双排序保持 els 配对）
    pairs.sort((a, b) => a.blk.top - b.blk.top || a.blk.start - b.blk.start);
    let n = lineCountCache.get(doc);
    if (n == null) {
      n = doc.src.replace(/\r\n/g, "\n").split("\n").length;
      lineCountCache.set(doc, n);
    }
    const set: AnchorSet = { blks: pairs.map((p) => p.blk), els: pairs.map((p) => p.el), docLines: n };
    anchorsCache = { key, set };
    return set;
  }
  /** 仍是同一篇文档？（任务勾选 fast path 会换 DocFull 对象但 DOM 不换；
   *  异步排版链必须按 id 判活，否则一次勾选就会让在途的公式/图表/图片水合提前中止） */
  function sameDoc(doc: DocFull): boolean {
    return s.current()?.meta.id === doc.meta.id;
  }

  /** 落位后把浮动条当前命中对到目标纵向位置附近的命中（搜索默认视口 1/4 处） */
  function focusHitAtFraction(sec: number | null, text: string | null, frac = 0.25) {
    if (!view || !article) return;
    const areaTop = view.getBoundingClientRect().top;
    const targetY = areaTop + view.clientHeight * frac;
    const marks = [...article.querySelectorAll<HTMLElement>("mark.hit")];
    let best = -1;
    let bestD = Number.POSITIVE_INFINITY;
    marks.forEach((m, i) => {
      const r = m.getBoundingClientRect();
      const d = Math.abs((r.top + r.bottom) / 2 - targetY);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    ui.setHitNav(best >= 0 ? best : ui.firstMarkOfSection(sec, text), true);
  }

  /** 小数行号 → 阅读窗像素并落位；topFrac=把目标行留在视口顶部的比例（搜索用 0.25） */
  function scrollToLine(line: number, doc: DocFull, topFrac = 0) {
    lastTopLine = line;
    const A = anchors(doc);
    if (!A) {
      programScroll(() => {
        view.scrollTop = 0;
      });
      return;
    }
    const y = pxFromLine(A.blks, line, A.docLines);
    if (y != null)
      programScroll(() => {
        view.scrollTop = Math.max(0, y - view.clientHeight * topFrac);
      });
  }
  /** 勾选保存的"同文"判定：归一化行尾 + 抹平勾选状态（[ ] / [x]），其余字节必须一致。
   *  保存链路可能因编码/写盘把 CRLF 归一成 LF；不归一化会被误判成整篇变化而重渲染（跳因）。 */
  function _stripTaskMarks(src: string): string {
    return src.replace(/\r\n?/g, "\n").replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[(?: |x|X)\]/gm, "$1[ ]");
  }

  /** 视口顶（SYNC_TOP + 1px 亚像素 epsilon，与编辑侧对称）→ 小数行号 */
  function topLineOf(doc: DocFull): number | null {
    const A = anchors(doc);
    if (!A) return null;
    return lineFromAnchors(A.blks, view.scrollTop + SYNC_EPSILON, A.docLines);
  }
  /** 逐块锚点补偿：包住每次原地 DOM 替换（排版/水合/重渲），块顶位移即时抵消——
   *  用户正在读也不跳（二轮评审 3.1/3.3）；不受"让路"约束（它抵消移动，不移动内容） */
  function compensateDom(fn: () => void) {
    const doc = curDoc;
    const A = doc && s.mode() === "read" ? anchors(doc) : null;
    if (!A) {
      fn();
      layoutEpoch++;
      return;
    }
    const y = view.scrollTop;
    let idx = A.blks.findIndex((b) => b.bottom > y + 1);
    if (idx < 0) idx = A.blks.length - 1;
    const el = A.els[idx];
    if (!el?.isConnected) {
      fn();
      layoutEpoch++;
      return;
    }
    const before = el.getBoundingClientRect().top;
    fn();
    layoutEpoch++;
    const dy = el.getBoundingClientRect().top - before;
    if (Math.abs(dy) >= 1) {
      programScroll(() => {
        view.scrollTop = Math.max(0, view.scrollTop + dy);
      });
    }
  }

  /* ── 渲染（同文档对象不重刷：编辑⇄阅读互切只需要 nav，不需要重渲染） ── */
  let lastRendered: DocFull | null | undefined;
  /** 跨文档搜索首跳：等排版稳定后一次性落位（避免先滚一次、再校正一次的二次跳转） */
  let pendingSearchFocus: {
    seq: number;
    docId: number;
    line: number | null;
    sec: number | null;
    text: string | null;
  } | null = null;
  let lastSoftBr = false; // 软换行显示策略（设置项）：变化要整篇重渲染
  let lastOwSyntax = false; // Obsidian 语法开关（N-OBS-01）：变化同样整篇重渲染
  let renderSeq = 0; // 防异步图片/高亮落到更新的渲染结果上
  createEffect(() => {
    // v1.1：预览态渲染预览草稿（displayDoc 预览优先），返回编辑后回到磁盘文档
    const doc = s.displayDoc();
    const nav = s.navRequest();
    // 设置项依赖（需求 2026-11-23 / N-OBS-01）：读取即注册依赖，开关切换时本 effect 重跑并重渲染
    const softBr = s.settings().softBreakBr === true;
    const owSyntax = s.settings().obsidianSyntax === true;
    // 编辑态不渲染隐藏的阅读视图（评审 P2-2）：格式化大文档时省掉一次整篇 mdToHtml；
    // mode 是本 effect 的依赖，endEdit 设回 read 时会重跑并按新正文补渲染。
    if (s.mode() === "edit") return;
    if (!doc) {
      if (lastRendered !== null) {
        article.removeAttribute("lang"); // 空态是 UI chrome：不残留上一篇文档的语言判定（P5）
        article.innerHTML = emptyHtml();
        ui.setReadPct(0);
        s.setActiveSec(null);
        lastRendered = null;
      }
      return;
    }
    if (doc !== lastRendered || softBr !== lastSoftBr || owSyntax !== lastOwSyntax) {
      /* 阅读态勾选/保存的快路径：勾选点击处理器已手动把新 doc 登记为 lastRendered，
       * 保存产生的同文新对象 src 与 lastRendered 完全一致——两者都可跳过 DOM 重建
       *（整篇重渲染会重建图片元素导致位置跳动，2026-11-24）。
       * 注意不能放宽成"仅任务标记不同也跳过"（旧 stripTaskMarks 口径）：从编辑窗把
       * [x] 改成 [ ] 后保存再切预览，差异恰好只在任务标记、DOM 无人就地更新，
       * 会永远显示旧勾选（需求方 2026-11-30 缺陷）。 */
      const sameSrc =
        lastRendered != null &&
        softBr === lastSoftBr &&
        owSyntax === lastOwSyntax &&
        doc.meta.id === lastRendered.meta.id &&
        doc.src === lastRendered.src;
      lastRendered = doc;
      lastSoftBr = softBr;
      lastOwSyntax = owSyntax;
      setSoftBreakBr(softBr); // 渲染前落开关（App 级 effect 已设一次，这里兜顺序）
      // 只跳过 DOM 重建；下方 rAF 里的 applyNav（像素原位还原）仍要执行
      if (!sameSrc) render(doc);
    }
    // 跨文档搜索：先不滚（也不应用保存位置），等排版稳定后只滚一次到命中行
    const [pq, hit] = ui.takePendingHighlight();
    let searchPending = false;
    if (pq) {
      ui.highlightAll(pq);
      if (ui.hitCount()) {
        const startIdx = ui.firstMarkOfSection(hit?.sec ?? null, hit?.text ?? null);
        ui.setHitNav(startIdx); // 只亮出浮动条，不滚动
        pendingSearchFocus = {
          seq: renderSeq,
          docId: doc.meta.id,
          line: hit?.line ?? null,
          sec: hit?.sec ?? null,
          text: hit?.text ?? null,
        };
        searchPending = true;
        programScroll(() => {
          view.scrollTop = 0; // 搜索首跳从顶部起算，避免沿用上一篇的滚动位置
        });
      }
    }
    requestAnimationFrame(() => {
      if (!searchPending) applyNav(nav, doc); // 搜索待定位时，保存位置不再单独滚一次
      if (nav) s.clearNav();
    });
  });

  /** 元信息四段各自一个消息 key（设计 §4.6.5）：语序由目录模板决定，数字走 Intl；
   *  勾选 fast path 每次即时调用本函数，语言切换后不会残留旧文案缓存。 */
  function subHtml(wc: number, doc: DocFull): string {
    const mins = Math.max(1, Math.round(wc / 400));
    return (
      '<div class="sub"><svg class="ico"><use href="#i-file-text"/></svg><span>' +
      tp("reader.chars", wc, { count: formatNumber(wc) }) +
      "</span><span>·</span><span>" +
      tp("reader.minutes", mins, { count: formatNumber(mins) }) +
      "</span><span>·</span><span>" +
      tp("reader.sections", doc.meta.secCount, { count: formatNumber(doc.meta.secCount) }) +
      "</span><span>·</span><span>" +
      t("reader.updated", { date: fmtDate(doc.meta.mtime) }) +
      "</span></div>"
    );
  }
  /** 任务勾选 fast path 的 .sub 同步：只换一小段 HTML，不重算整篇字数 */
  function updateSubStats(wc: number, doc: DocFull) {
    const sub = article.querySelector(".sub");
    if (sub) sub.outerHTML = subHtml(wc, doc);
  }

  function render(doc: DocFull) {
    ui.clearHits(); // 旧命中标记随 DOM 消亡，浮动条状态同步清零
    pendingSearchFocus = null; // 新一版 DOM：旧的搜索落位作废
    const seq = ++renderSeq;
    curDoc = doc;
    anchorsCache = null; // 新 DOM：锚点表作废
    lastTopLine = 0;
    markTypesetSettled(-1); // 新一版内容尚未排版：ratio 落定门重新关闸（同文档重开也不豁免）
    performance.mark("folio:render:start");
    // P5（设计 §4.13 / §4.6.6）：正文语言按文档内容判定，与 UI locale 解耦——
    // 切换界面语言不改变 article lang；判不出（null）就不设，交给浏览器默认。
    const docLang = detectContentLang(doc.src);
    if (docLang) article.setAttribute("lang", docLang);
    else article.removeAttribute("lang");
    article.innerHTML = mdToHtml(doc.src, renderOptions());
    performance.mark("folio:render:innerHTML");
    performance.measure("folio:render", "folio:render:start", "folio:render:innerHTML");
    // 色值前置色块（规范 §4.5）。性能审查 v3.0 P1-2：两处改动——
    // ① src 预筛：正文没有任何颜色 token 的文档直接跳过（大文档省 55–63 ms DOM 遍历）；
    // ② 有颜色的延后一帧：色块纯装饰，不参与锚点/大纲/进度几何，首帧文字先出。
    if (/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(doc.src)) {
      requestAnimationFrame(() => {
        if (seq === renderSeq) applyColorChips(article);
      });
    }
    const h1 = article.querySelector("h1");
    if (h1) {
      // 字数/阅读时长按正文口径现算（公式/图表源码不计，需求方 2026-11-17；lib/wordcount.ts 与 Rust stats 同规则）
      lastWordCount = countWords(doc.src);
      h1.insertAdjacentHTML("afterend", subHtml(lastWordCount, doc));
    }
    scheduleLineNumbers(); // 行号层：DOM 就绪即建（图片/图表落定后 ResizeObserver 再重建）
    refreshAnnotations(); // 标注层：解析锚点、画旗标与引用高亮
    // P0-3 让路首屏：文字（含 .sub）已进 DOM，图片水合与代码着色挪到下一帧；
    // codehl 模块本身也是动态的（P0-2），highlight.js 不进入口包。
    requestAnimationFrame(() => {
      if (seq !== renderSeq) return;
      const run = () => {
        if (seq !== renderSeq) return;
        performance.mark("folio:images:start");
        // N-OBS-01：先水合 Wiki 链接/嵌入（嵌入会新增图片），再跑普通图片水合
        pendingObsidian = hydrateObsidian(doc, seq).catch(() => undefined);
        pendingImages = pendingObsidian
          .then(() => hydrateImages(doc, seq))
          .finally(() => {
            // v1.2：图片水合收编进 typesetDone 组成项（二轮评审 3.2）
            performance.mark("folio:images:end");
            performance.measure("folio:images", "folio:images:start", "folio:images:end");
          });
        void pendingObsidian.then(() => {
          if (seq !== renderSeq) return;
          void import("../lib/codehl").then((m) => {
            if (seq === renderSeq) void m.highlightCodeBlocks(article);
          });
        });
        void typesetDoc(doc, seq); // 公式 → 图表（内部自守卫；库缺失时各自退化 pre，不惊主流程）
      };
      // P2-4：让完一帧再让完空闲——主线程忙时压后处理，800ms 超时兜底保证最终执行
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 800 });
      else window.setTimeout(run, 120);
    });
  }

  /* 主题 ⇄ 图表配色（需求方反馈：切亮色流程图仍黑）：mermaid SVG 是烘焙色，主题变化必须原位重渲。
   * 主题值直接取 settings 信号传入——App 落 data-theme 的 effect 与本效果同源不同序，读 DOM 会慢半拍。
   * MathJax 公式用 currentColor，自动随主题，无需重排。defer 跳过首轮（首排在 typesetDoc 链里）。 */
  createEffect(
    on(
      () => s.settings().theme,
      (theme, prev) => {
        if (prev === undefined || theme === prev) return;
        void renderMermaid(article, undefined, theme, renderOptions());
        void renderZenuml(article, theme, renderOptions());
      },
      { defer: true },
    ),
  );

  /* 公式/图表排版链（MathJax + Mermaid 集成 §3.1；v1.2 升级为显式排版完成信号）：
   * innerHTML 之后才准排版。顺序：math 在前、mermaid await math ——mermaid 内部要调 MathJax
   * （math mode 标签），且同容器二次 innerHTML 会抹掉首次排版产物（易错点 #9/#10）。
   * 三道守卫：renderSeq（重渲丢弃）、el.isConnected（模块内，切文档静默中止）、visibilityState
   * （隐藏页 mermaid 测量文本尺寸需要布局，恢复可见再排——易错点 #4）。
   * 链尾（含图片水合）= typesetDone：标记落定（ratio 门）+ 对 lastNav 做一次终局重放（第一层
   * 补偿保证过程不跳，这一步保证终点对；采样稳定后再兜一轮，方案 §4.2 第二/三层）。 */
  async function typesetDoc(doc: DocFull, seq: number) {
    performance.mark("folio:typeset:start");
    try {
      await whenVisible();
      if (seq !== renderSeq) return;
      // 排版阶段的连续布局补偿由下方 ResizeObserver 承担（尺寸一变就在绘制前平移滚动），
      // 这里保持普通 await，不再做阶段级补偿（2026-11-24）。
      await typesetMathIn(article, undefined, undefined, renderOptions());
      if (seq !== renderSeq || !sameDoc(doc)) return; // 或 article.contains(el)：容器已换即停
      await renderMermaid(article, undefined, s.settings().theme, renderOptions());
      if (seq !== renderSeq || !sameDoc(doc)) return;
      await renderZenuml(article, s.settings().theme, renderOptions()); // zenuml 原生通道（@zenuml/core，mermaid v11 已不含该类型）
      await pendingImages; // 远程/本地图片尺寸落定（load 迟到由兜底层再收）
      if (seq !== renderSeq || !sameDoc(doc)) return;
      onTypesetSettled(doc, seq);
      // 第三层兜底：排版链 resolve 后仍可能有迟到尺寸（未测高远程图、字体到达）——采样稳定后再补一次
      void ui.waitArticleStable(350, 3, 4000).then(() => {
        if (seq === renderSeq && sameDoc(doc)) {
          layoutEpoch++;
          replayNav(doc);
          if (pendingSearchFocus && pendingSearchFocus.seq === seq && pendingSearchFocus.docId === doc.meta.id) {
            const focus = pendingSearchFocus;
            pendingSearchFocus = null;
            if (focus.line != null && focus.line > 0) {
              // 稳定后按源码行一次落位：目标行留在视口从上往下 1/4 处
              scrollToLine(focus.line - 1, doc, 0.25);
              focusHitAtFraction(focus.sec, focus.text, 0.25);
            } else if (ui.hitCount()) {
              ui.showHitNav(ui.firstMarkOfSection(focus.sec, focus.text));
            }
          }
        }
      });
    } finally {
      performance.mark("folio:typeset:end");
      performance.measure("folio:typeset", "folio:typeset:start", "folio:typeset:end");
    }
  }

  function onTypesetSettled(doc: DocFull, seq: number) {
    if (seq !== renderSeq || !sameDoc(doc)) return;
    layoutEpoch++;
    markTypesetSettled(doc.meta.id);
    /* 不在这里立即重放（2026-11-24 修"切回阅读要跳一下"）：排版刚结束时字体/图片尺寸可能还在变，
     * 此时按锚点校正会先偏一段，等稳定采样再校正回来——两次可见位移。改为只由下方
     * waitArticleStable 的单次重放收口：布局本来就稳时位置不动，真有位移也只跳一次。 */
  }

  /** 终局重放：把最近一次定位请求在"已稳定布局"上再施加一次。
   *  2026-11-24：连续布局补偿（ResizeObserver）接管后，这一步会把已稳定的位置再"纠"一次
   *  （表现为切回阅读跳一下）——暂停调用，保留入口以便回滚。 */
  function replayNav(doc: DocFull) {
    void doc;
    void 0;
  }

  function whenVisible(): Promise<void> {
    if (document.visibilityState !== "hidden") return Promise.resolve();
    return new Promise((res) => {
      const f = () => {
        document.removeEventListener("visibilitychange", f);
        res();
      };
      document.addEventListener("visibilitychange", f);
    });
  }

  /** 今天/昨天走目录（date.today/date.yesterday）；更早日期保持现有 YYYY-MM-DD 显示口径不变（P4b 定夺） */
  function fmtDate(ts: number): string {
    const d = new Date(ts * 1000);
    const now = Date.now();
    if (now - ts * 1000 < 86400000) return t("date.today");
    if (now - ts * 1000 < 172800000) return t("date.yesterday");
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  /* ── 导航执行（FR-4/5） ── */
  function headingBy(anchor: number | null, text: string | null): HTMLElement | null {
    if (anchor != null) {
      const h = article.querySelector<HTMLElement>(`[data-sec="${anchor}"]`);
      if (h) return h;
    }
    if (text) {
      const hs = [...article.querySelectorAll<HTMLElement>(HSEC)];
      return hs.find((x) => x.textContent === text) ?? null;
    }
    return null;
  }

  /** 定位请求入口：登记 lastNav（供排版完成后的终局重放）并立即施加。
   *  即时首落不等排版完成——过程稳定由逐块补偿层负责，方案 §4.2 二轮评审 3.3 的取舍。 */
  function applyNav(nav: ReturnType<typeof s.navRequest>, doc: DocFull) {
    if (!nav) return;
    _lastNav = nav;
    _replayRounds = 0;
    _settleDeadline = Date.now() + 8000;
    navApply(nav, doc);
  }

  function navApply(nav: Exclude<ReturnType<typeof s.navRequest>, null>, doc: DocFull) {
    if (nav.kind === "top") {
      programScroll(() => {
        view.scrollTop = 0;
      });
      return;
    }
    // 版式不变的原位更新（勾选翻转等）：原始像素直接复位，不经 line↔px 换算（见 nav.ts pixel 注释）
    if (nav.kind === "pixel") {
      programScroll(() => {
        view.scrollTop = Math.max(0, nav.y);
      });
      return;
    }
    if (nav.kind === "line") {
      scrollToLine(nav.line, doc);
      return;
    }
    if (nav.kind === "anchor") {
      const h = headingBy(nav.sec, doc.outline.find((o) => o.sec === nav.sec)?.text ?? null);
      if (h) {
        h.scrollIntoView({ behavior: "smooth", block: "start" });
        flash(h);
      }
      return;
    }
    // restore：prefer=position → ratio 绝对优先；否则锚点+偏移优先、ratio 兜底（FR-4.1 / FR-5.2）。
    // secOff 与保存式子镜像对称（存 scrollTop-(offsetTop-HEAD_OFFSET)，恢复 +(HEAD_OFFSET)，R3 收口）
    const max = view.scrollHeight - view.clientHeight;
    if (nav.prefer !== "position") {
      const h = headingBy(nav.sec, nav.secText);
      if (h) {
        programScroll(() => {
          view.scrollTop = Math.max(0, h.offsetTop - HEAD_OFFSET + (nav.secOff ?? 0));
        });
        return;
      }
    }
    if (max > 0)
      programScroll(() => {
        view.scrollTop = nav.ratio * max;
      });
  }

  function flash(el: HTMLElement) {
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
    window.setTimeout(() => el.classList.remove("flash"), 1600);
  }

  /** 迟到解码防推挤（方案 §4.2 图片路）。
   *  2026-11-24：停用——每次重渲染图片元素都会重建，load 补偿逐轮累计，表现为反复切换
   *  阅读位置持续下移。尺寸已由 imgIntrinsic / imgCache 预占位；未知尺寸首轮到达可能有一次
   *  轻微位移，但不再累计。 */
  function watchLateShift(img: HTMLImageElement) {
    void img;
  }

  /* ── 本地图片资源水合（FR-2.1）：相对/根绝对路径按文档位置解析 → asset: 协议 ── */
  const IMG_CACHE_MAX = 300;
  const imgCache = new Map<string, { url: string; path: string; w: number; h: number } | null>(); // null = 未找到（P2-3：尺寸随 url 一起缓存）
  /* P2-7：缓存上限 + LRU。长时间打开大量含图文档时，按「文档路径|src」累积的 URL/尺寸
   * 不能无界增长；命中即刷新插入序，超限淘汰最久未用。 */
  function imgCacheGet(key: string) {
    const v = imgCache.get(key);
    if (v !== undefined) {
      imgCache.delete(key);
      imgCache.set(key, v);
    }
    return v;
  }
  function imgCacheSet(key: string, val: { url: string; path: string; w: number; h: number } | null) {
    if (imgCache.has(key)) imgCache.delete(key);
    else if (imgCache.size >= IMG_CACHE_MAX) {
      const oldest = imgCache.keys().next().value;
      if (oldest !== undefined) imgCache.delete(oldest);
    }
    imgCache.set(key, val);
  }
  function markMissing(img: HTMLImageElement, src: string) {
    img.classList.add("img-missing");
    img.title = t("reader.localAssetMissing", { path: src });
  }
  /** 远程/asset 图加载失败 → 可见占位态（不再空白）；缓存失败竞态用 complete 判定兜底 */
  /** 图片固有尺寸内存表（2026-11-24，本地/远程/data 通用，键=源码原始 src）：
   *  重渲染时先写回宽高再加载，避免每轮"塌缩→加载撑开"被 watchLateShift 累计补偿，
   *  导致反复切换阅读位置逐次下移。 */
  const imgIntrinsic = new Map<string, { w: number; h: number }>();

  function watchImg(img: HTMLImageElement, src: string) {
    if (img.complete && img.naturalWidth === 0 && !src.startsWith("data:")) {
      markMissing(img, src);
      return;
    }
    img.addEventListener("error", () => markMissing(img, src), { once: true });
    const record = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0)
        imgIntrinsic.set(src, { w: img.naturalWidth, h: img.naturalHeight });
    };
    if (img.complete) record();
    else img.addEventListener("load", record, { once: true });
  }

  /* 远程图片=自动加载（需求方 2026-11-16 定夺，占位点击方案废弃）：渲染层直接产出
   * <img src loading=lazy>；失败态由 hydrateImages 的 watchImg 统一挂 .img-missing。 */
  async function openExternal(url: string) {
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

  async function hydrateImages(doc: DocFull, seq: number) {
    type Local = { img: HTMLImageElement; src: string; lookup: string; base: string; key: string };
    const locals: Local[] = [];
    const setSize = (img: HTMLImageElement, w?: number, h?: number) => {
      // 尺寸图片（Wiki 嵌入 / ![Alt|600]）只由行内样式控制，不写 width/height 属性
      if (img.classList.contains("ow-sized") || /(?:^|;)\s*width:/.test(img.getAttribute("style") || "")) return;
      if (w && h && !img.getAttribute("width")) {
        img.width = w;
        img.height = h;
      }
    };
    // 整段扫描批进一次补偿：缓存命中图的尺寸写回是同步布局改动，批前批后各测一次可见锚（不逐图测，防布局抖动）
    compensateDom(() => {
      article.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
        if (img.dataset.owHydrated) return; // Wiki 图片已由 hydrateObsidian 处理
        const src = img.getAttribute("src") || "";
        if (/^(https?:|data:|blob:|asset:)/i.test(src) || /^https?:\/\/asset\.localhost/i.test(src)) {
          const known = imgIntrinsic.get(src);
          if (known) setSize(img, known.w, known.h);
          watchImg(img, src);
          if (!known) watchLateShift(img); // 已知尺寸的图不再迟到，无需二次补偿
          return;
        }
        if (!s.isTauri) return; // 浏览器 mock 无本地文件系统，保留原样
        const base = img.closest<HTMLElement>("[data-ow-base]")?.dataset.owBase || doc.meta.path;
        const lookup = /%[0-9A-Fa-f]{2}/.test(src) ? decodeSafe(src) : src;
        const key = base + "|" + src;
        const c = imgCacheGet(key);
        if (c !== undefined) {
          if (c) {
            const know = imgIntrinsic.get(src);
            setSize(img, c.w > 0 ? c.w : know?.w, c.h > 0 ? c.h : know?.h);
            img.src = c.url;
            img.dataset.folioLocal = c.path; // FR-13.1 导出随行：src 已被 asset URL 顶掉，磁盘路径留痕于此
            watchImg(img, src); // 记录固有尺寸供下次渲染
          } else markMissing(img, src);
          return;
        }
        locals.push({ img, src, lookup, base, key });
      });
    });
    if (!locals.length) return;
    // 按 base 分组：嵌入正文里的相对图按嵌入源文档解析（§7.5）
    const groups = new Map<string, { queries: Set<string>; locals: Local[] }>();
    for (const l of locals) {
      let g = groups.get(l.base);
      if (!g) {
        g = { queries: new Set(), locals: [] };
        groups.set(l.base, g);
      }
      g.queries.add(l.lookup);
      if (l.lookup !== l.src) g.queries.add(l.src); // 解码失败时按原样兜底
      g.locals.push(l);
    }
    try {
      const resolved = new Map<string, { url: string; path: string; w: number; h: number } | null>();
      await Promise.all(
        [...groups.entries()].map(async ([base, g]) => {
          const uniq = [...g.queries];
          const info = await api.resolveImages(base, uniq);
          const urls = await api.toAssetSrcs(info.map((r) => (r ? r[0] : null)));
          uniq.forEach((u, i) => {
            resolved.set(
              base + "\0" + u,
              info[i] && urls[i] ? { url: urls[i]!, path: info[i]![0], w: info[i]![1], h: info[i]![2] } : null,
            );
          });
        }),
      );
      if (seq !== renderSeq || !sameDoc(doc)) return; // 文档已切换/已重渲，旧结果不再应用
      compensateDom(() => {
        for (const l of locals) {
          const r = resolved.get(l.base + "\0" + l.lookup) ?? resolved.get(l.base + "\0" + l.src) ?? null;
          imgCacheSet(l.key, r ? { url: r.url, path: r.path, w: r.w, h: r.h } : null);
          if (r) {
            const know = imgIntrinsic.get(l.src);
            setSize(l.img, r.w > 0 ? r.w : know?.w, r.h > 0 ? r.h : know?.h);
            l.img.src = r.url;
            l.img.title = r.path;
            l.img.dataset.folioLocal = r.path; // FR-13.1 导出随行：src 已被 asset URL 顶掉，磁盘路径留痕于此
            watchImg(l.img, l.src);
            if (!(r.w > 0 && r.h > 0) && !know) watchLateShift(l.img);
          } else {
            markMissing(l.img, l.src);
          }
        }
      });
    } catch {
      for (const l of locals) {
        imgCacheSet(l.key, null);
        markMissing(l.img, l.src);
      }
    }
  }

  /* ── Obsidian 链接/嵌入水合（N-OBS-01 §7.5）──────────────────────────────
   * 解析全部走 Rust；这里只发一次批量 IPC、回填链接/图片/媒体/笔记嵌入。
   * 嵌入递归：深度 ≤ 2、单文档 ≤ 20、循环链检测；正文插入后清宿主坐标属性。 */
  function owFailText(status: OwResolved["status"]): string {
    if (status === "ambiguous") return t("markdown.ow.linkAmbiguous");
    if (status === "outside") return t("markdown.ow.linkOutside");
    if (status === "unsupported") return t("markdown.ow.unsupported");
    return t("markdown.ow.linkMissing");
  }

  function owEmbedError(el: HTMLElement, msg: string) {
    el.dataset.owState = "broken";
    el.classList.add("ow-broken");
    const b = el.querySelector(".ow-embed-loading");
    if (!b) return;
    const box = document.createElement("div");
    box.className = "ow-embed-error";
    box.textContent = "⚠ " + msg;
    b.replaceWith(box);
  }

  function cleanEmbedDom(root: HTMLElement) {
    root.querySelectorAll("[data-line-start],[data-line-end],[data-sec],[data-task]").forEach((el) => {
      el.removeAttribute("data-line-start");
      el.removeAttribute("data-line-end");
      el.removeAttribute("data-sec");
      el.removeAttribute("data-task");
    });
    root.querySelectorAll('[id^="sec-"],[id^="fn-"],[id^="fnref-"]').forEach((el) => el.removeAttribute("id"));
  }

  /** 章节切片（§7.4）：`#一级#二级` 按 outline 层级链下钻；找不到返回 null。 */
  function sliceEmbedByHeading(src: string, anchor: string): string | null {
    const want = anchor.split("#").map(normalizeOwHeading).filter(Boolean);
    if (!want.length) return src;
    const hs = headingsOfSrc(src);
    let startIdx = -1;
    let level = 0;
    let pi = 0;
    for (let k = 0; k < hs.length; k++) {
      const h = hs[k];
      const text = normalizeOwHeading(h.text);
      if (pi === 0) {
        if (text === want[0]) {
          startIdx = k;
          level = h.level;
          pi = 1;
          if (pi >= want.length) break;
        }
        continue;
      }
      if (pi < want.length && h.level > level && text === want[pi]) {
        pi++;
        level = h.level;
        if (pi >= want.length) break;
      }
    }
    if (startIdx < 0 || pi < want.length) return null;
    const lines = src.replace(/\r\n?/g, "\n").split("\n");
    let end = lines.length;
    for (let k = startIdx + 1; k < hs.length; k++) {
      if (hs[k].level <= level) {
        end = hs[k].line;
        break;
      }
    }
    return lines.slice(hs[startIdx].line, end).join("\n");
  }

  async function hydrateObsidian(doc: DocFull, seq: number): Promise<void> {
    if (!s.settings().obsidianSyntax) return;
    const vaultRoot = s.settings().libraryRoot;
    const budget = { n: 0 };

    async function hydrateRoot(rootEl: ParentNode, basePath: string, depth: number, chain: string[]): Promise<void> {
      // 标准 Markdown 相对链接收编到同一解析/点击链路（文档目录优先，vault 回退）
      rootEl.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
        if (a.dataset.owHydrated || a.classList.contains("ow-link")) return;
        const href = (a.getAttribute("href") || "").trim();
        if (!href || href.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(href)) return;
        const [rawPath, rawFrag] = href.split("#");
        const path = decodeSafe(rawPath.split("?")[0]);
        if (!/\.(md|markdown|txt)$/i.test(path)) return;
        a.dataset.owLink = "1";
        a.dataset.owStandard = "1";
        a.dataset.owTarget = path;
        a.classList.add("ow-link");
        a.removeAttribute("target");
        if (rawFrag) {
          a.dataset.owAnchorKind = "heading";
          a.dataset.owAnchor = decodeSafe(rawFrag);
        }
      });

      type Item = { el: HTMLElement; type: "link" | "image" | "media" | "embed"; base: string };
      const items: Item[] = [];
      const refs: OwTargetRef[] = [];
      const seen = new Set<string>();
      const push = (el: HTMLElement, type: Item["type"], mode: "link" | "embed", preferBase = false) => {
        if (el.dataset.owHydrated) return;
        const base = el.closest<HTMLElement>("[data-ow-base]")?.dataset.owBase || basePath;
        const target = el.dataset.owTarget ?? "";
        if (type === "link" && el.hasAttribute("data-ow-block")) {
          el.dataset.owHydrated = "1";
          el.classList.add("ow-broken");
          el.title = t("markdown.ow.blockUnsupported");
          return;
        }
        if (!target) {
          // 同文档链接：路径即宿主；空锚点无动作
          el.dataset.owHydrated = "1";
          el.dataset.owState = "ok";
          el.dataset.owPath = basePath;
          el.dataset.owKind = "doc";
          return;
        }
        const key = base + "\0" + mode + "\0" + target;
        if (seen.has(key)) {
          // 同一目标多个 DOM：单独入 items，但只发一次 ref
          items.push({ el, type, base });
        } else {
          seen.add(key);
          items.push({ el, type, base });
          refs.push({ target, mode, basePath: base, preferBase });
        }
      };

      rootEl
        .querySelectorAll<HTMLElement>("[data-ow-link]")
        .forEach((el) => push(el, "link", "link", el.dataset.owStandard === "1"));
      rootEl
        .querySelectorAll<HTMLImageElement>('img[data-ow-embed="image"]')
        .forEach((el) => push(el, "image", "embed"));
      rootEl
        .querySelectorAll<HTMLMediaElement>("audio[data-ow-embed],video[data-ow-embed]")
        .forEach((el) => push(el, "media", "embed"));
      rootEl
        .querySelectorAll<HTMLElement>('[data-ow-embed="note"],[data-ow-embed="canvas"],[data-ow-embed="base"]')
        .forEach((el) => push(el, "embed", "embed"));

      if (!items.length) return;
      const resolved = await api.resolveObsidianTargets(vaultRoot, refs);
      if (seq !== renderSeq || !sameDoc(doc)) return;
      const byKey = new Map<string, OwResolved>();
      for (let i = 0; i < refs.length; i++)
        byKey.set(refs[i].basePath + "\0" + refs[i].mode + "\0" + refs[i].target, resolved[i]);

      const assets: (string | null)[] = resolved.map((r) =>
        (r.status === "ok" || r.status === "ambiguous") &&
        r.path &&
        (r.kind === "image" || r.kind === "audio" || r.kind === "video")
          ? r.path
          : null,
      );
      const assetUrls = await api.toAssetSrcs(assets);
      if (seq !== renderSeq || !sameDoc(doc)) return;

      for (const it of items) {
        const r = byKey.get(
          it.base + "\0" + (it.type === "link" ? "link" : "embed") + "\0" + (it.el.dataset.owTarget ?? ""),
        );
        if (!r) continue;
        if (it.type === "link") {
          it.el.dataset.owHydrated = "1";
          it.el.dataset.owState = r.status;
          if ((r.status === "ok" || r.status === "ambiguous") && r.path) {
            it.el.dataset.owPath = r.path;
            it.el.dataset.owKind = r.kind;
            if (r.status === "ambiguous") {
              it.el.classList.add("ow-ambiguous");
              it.el.title = t("markdown.ow.linkAmbiguous");
            }
            if (r.kind === "pdf") it.el.title = t("markdown.ow.pdfLinkTitle");
          } else {
            it.el.classList.add("ow-broken");
            it.el.title = owFailText(r.status);
          }
          continue;
        }
        if (it.type === "image") {
          const img = it.el as HTMLImageElement;
          img.dataset.owHydrated = "1";
          const idx = resolved.indexOf(r);
          const url = assetUrls[idx];
          if ((r.status === "ok" || r.status === "ambiguous") && r.path && url) {
            img.src = url;
            img.dataset.folioLocal = r.path;
            img.dataset.owPath = r.path;
            img.dataset.owState = r.status;
            img.dataset.owKind = "image";
          } else {
            img.dataset.owState = r.status;
            img.classList.add("img-missing");
            img.alt = owBaseName(img.dataset.owTarget || "") + " · " + owFailText(r.status);
            img.title = img.alt;
          }
          continue;
        }
        if (it.type === "media") {
          const media = it.el as HTMLMediaElement;
          media.dataset.owHydrated = "1";
          const idx = resolved.indexOf(r);
          const url = assetUrls[idx];
          if ((r.status === "ok" || r.status === "ambiguous") && r.path && url) {
            media.src = url;
            media.dataset.owPath = r.path;
            media.dataset.owState = r.status;
          } else {
            const ph = document.createElement("span");
            ph.className = "ow-media-missing";
            ph.textContent = "⚠ " + (media.dataset.owTarget || "") + " · " + owFailText(r.status);
            media.replaceWith(ph);
          }
          continue;
        }
        // 笔记/画布/数据库块级嵌入
        const el = it.el;
        el.dataset.owHydrated = "1";
        if ((r.status !== "ok" && r.status !== "ambiguous") || !r.path) {
          owEmbedError(el, owFailText(r.status));
          continue;
        }
        if (r.kind === "canvas" || r.kind === "base") {
          el.dataset.owState = "ready";
          const b = el.querySelector(".ow-embed-loading");
          if (b) {
            const card = document.createElement("div");
            card.className = "ow-broken-card";
            card.textContent = (r.kind === "canvas" ? "Canvas" : "Base") + " · " + t("markdown.ow.embedUnsupported");
            b.replaceWith(card);
          }
          continue;
        }
        if (r.kind !== "doc") {
          owEmbedError(el, t("markdown.ow.embedUnsupported"));
          continue;
        }
        if (chain.includes(r.path)) {
          owEmbedError(el, t("markdown.ow.embedCycle") + " · " + owBaseName(r.path));
          continue;
        }
        if (depth >= 2) {
          owEmbedError(el, t("markdown.ow.embedDepth") + " · " + owBaseName(r.path));
          continue;
        }
        if (budget.n >= 20) {
          owEmbedError(el, t("markdown.ow.embedDepth"));
          continue;
        }
        const anchorKind = el.dataset.owAnchorKind || (el.dataset.owAnchor ? "heading" : "none");
        if (anchorKind === "block") {
          owEmbedError(el, t("markdown.ow.blockUnsupported"));
          continue;
        }
        let src: string;
        try {
          src = await api.readEmbedDoc(doc.meta.path, vaultRoot, r.path);
        } catch {
          owEmbedError(el, t("markdown.ow.embedMissing"));
          continue;
        }
        if (seq !== renderSeq || !sameDoc(doc)) return;
        let body = src;
        if (anchorKind === "heading" && el.dataset.owAnchor) {
          const sliced = sliceEmbedByHeading(body, el.dataset.owAnchor);
          if (sliced == null) {
            owEmbedError(el, t("markdown.ow.embedNoHeading"));
            continue;
          }
          body = sliced;
        }
        budget.n++;
        const holder = document.createElement("div");
        holder.innerHTML = renderEmbeddedHtml(body, {
          basePath: r.path,
          depth: depth + 1,
          renderOptions: renderOptions(),
        });
        const box = holder.firstElementChild as HTMLElement | null;
        if (!box) {
          owEmbedError(el, t("markdown.ow.embedMissing"));
          continue;
        }
        cleanEmbedDom(box);
        el.querySelector(".ow-embed-loading")?.remove();
        el.appendChild(box);
        el.dataset.owState = "ready";
        const st = el.querySelector(".eh-status");
        if (st) st.textContent = owBaseName(r.path);
        applyColorChips(box);
        await hydrateRoot(box, r.path, depth + 1, chain.concat([r.path]));
        if (seq !== renderSeq || !sameDoc(doc)) return;
      }
    }

    await hydrateRoot(article, doc.meta.path, 0, [doc.meta.path]);
  }

  /* ── 滚动联动（FR-3.2）与位置源（FR-4.1/4.3） ── */
  function onScroll() {
    hidePencilNow();
    closeReaderCtx();
    // 让路判定：程序滚动豁免窗内续窗（平滑滚动/补偿连发的 scroll 事件异步到达，窗口太窄会误判）；
    // 窗外的 scroll 事件才是用户滚动 → 作废终局重放（方案 §4.2；防"补偿滚动判成用户滚动→重放永不执行"）
    const t = Date.now();
    if (t <= scrollGuardUntil) scrollGuardUntil = t + 60;
    else _lastNav = null;
    if (s.mode() === "edit") return;
    if (!s.current()) return;
    const max = view.scrollHeight - view.clientHeight;
    const pct = max > 0 ? Math.min(1, view.scrollTop / max) : 0;
    ui.setReadPct(pct);
    // 高亮与滚动位置同帧：同步算（原 rAF 会让高亮晚一帧；快速滚动时肉眼可见）
    updateActive();
    s.schedulePosition();
  }

  /* 标题表缓存（性能复检 2026-11-18 P2）：每次 scroll 不再 querySelectorAll + 逐项读
   * offsetTop。键与锚点表同源（renderSeq / layoutEpoch / typeSig），DOM 或排版一变即重建；
   * 当前节用二分找最后一个 top <= 阈值，2,000 标题下也是 O(log n)。 */
  let headCache: { key: string; tops: number[]; secs: number[] } | null = null;
  function headingTable(doc: DocFull | null) {
    const key = (doc?.meta.id ?? "none") + "|" + renderSeq + "|" + layoutEpoch + "|" + typeSig();
    if (headCache?.key === key) return headCache;
    const els = [...article.querySelectorAll<HTMLElement>(HSEC)];
    headCache = {
      key,
      tops: els.map((h) => h.offsetTop),
      secs: els.map((h) => Number(h.dataset.sec) || 0),
    };
    return headCache;
  }

  function updateActive() {
    const doc = s.current();
    if (doc) {
      const tl = topLineOf(doc);
      if (tl != null) lastTopLine = tl;
    }
    const t = headingTable(doc);
    if (!t.tops.length) {
      s.setActiveSec(null);
      return;
    }
    const st = view.scrollTop + ACTIVE_SEC_ZONE; // 大纲判据专用常量，不参与任何交接（R3）
    let lo = 0,
      hi = t.tops.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (t.tops[mid] <= st) lo = mid + 1;
      else hi = mid;
    }
    let idx = Math.max(0, lo - 1); // 最后一个 top <= st；首个标题之前也取首项
    const max = view.scrollHeight - view.clientHeight;
    if (max > 4 && view.scrollTop >= max - 4) idx = t.tops.length - 1; // 触底强制末节；短文档不触发（v2 N2）
    s.setActiveSec(t.secs[idx] || null);
  }

  /* 位置源：Reader 是唯一知道滚动真相的人。
   * v1.2：主坐标 = 章节内行偏移 secLineOff（布局无关，塌陷期采集也真实，R6 防污染）；
   * srcLine 供历史条目；ratio 是布局依赖值，落盘门在 store.flushPosition（未落定时沿用旧值）。 */
  function currentPosition() {
    const doc = s.current();
    if (!doc || s.mode() === "edit") return null;
    const max = view.scrollHeight - view.clientHeight;
    const ratio = max > 0 ? Math.min(1, view.scrollTop / max) : 0;
    const srcLine = topLineOf(doc);
    const offRes = srcLine != null ? lineOffFromLine(doc.outline, srcLine) : { sec: null as number | null, off: -1 };
    const sec = offRes.sec ?? s.activeSec();
    const h = sec != null ? article.querySelector<HTMLElement>(`[data-sec="${sec}"]`) : null;
    return {
      ratio,
      sec,
      secText: h?.textContent ?? null,
      secOff: h ? Math.max(0, view.scrollTop - (h.offsetTop - HEAD_OFFSET)) : 0, // 与恢复式子镜像对称
      secLineOff: offRes.off,
      srcLine,
      scrollY: view.scrollTop,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  }

  /* ── 章节导航（Alt+↑↓ / Home）：原型语义移植，先回章首再跳上章 ── */
  function jumpSection(dir: number) {
    const cur = s.current();
    if (!cur) return;
    if (s.mode() === "edit") {
      // 编辑态翻章：作用于编辑器（大纲跟随由 EditorPane 的 viewport 同步保证）
      const ol = cur.outline;
      if (!ol.length) return;
      const secNow = s.activeSec() ?? ol[0].sec;
      let i = ol.findIndex((o) => o.sec === secNow);
      if (i < 0) i = 0;
      if (dir > 0) {
        if (i >= ol.length - 1) {
          s.toast(t("reader.lastSection"));
          return;
        }
        s.requestAnchor(ol[i + 1].sec, true);
      } else {
        s.requestAnchor(ol[Math.max(0, i - 1)].sec, true);
      }
      return;
    }
    const hs = [...article.querySelectorAll<HTMLElement>(HSEC)];
    if (!hs.length) return;
    const sec = s.activeSec();
    let idx = hs.findIndex((h) => Number(h.dataset.sec) === sec);
    if (idx < 0) idx = 0;
    if (dir > 0) {
      if (idx >= hs.length - 1) {
        s.toast(t("reader.lastSection"));
        return;
      }
      goHeading(hs[idx + 1]);
    } else {
      const cur = hs[idx];
      if (cur && view.scrollTop > cur.offsetTop + 40) goHeading(cur);
      else if (idx > 0) goHeading(hs[idx - 1]);
      else view.scrollTo({ top: 0, behavior: "smooth" });
    }
  }
  function goHeading(h: HTMLElement) {
    const sec = Number(h.dataset.sec);
    if (sec) s.requestAnchor(sec, true);
  }
  function toTop() {
    view.scrollTo({ top: 0, behavior: "smooth" });
  }

  /* ── 阅读窗就地编辑：共享铅笔 + 右键菜单（2026-11-30） ──
   * 目标行一律取 closest("[data-line-start]") 的 0 起行号；列表项/表格行/代码块 pre 各自带锚。
   * 代码块没有逐行元素：用行内光标（caretRangeFromPoint）或行高把鼠标 Y 折算到 pre 的某一行。 */
  function hidePencilNow() {
    if (pencil) pencil.classList.remove("on");
  }
  function cancelPencilHide() {
    window.clearTimeout(pencilHideTimer);
  }
  function schedulePencilHide() {
    window.clearTimeout(pencilHideTimer);
    pencilHideTimer = window.setTimeout(hidePencilNow, 120);
  }
  type LineRect = { top: number; height: number };

  function caretRangeAt(x: number, y: number): Range | null {
    const d = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    if (typeof d.caretRangeFromPoint === "function") return d.caretRangeFromPoint(x, y);
    if (typeof d.caretPositionFromPoint === "function") {
      const pos = d.caretPositionFromPoint(x, y);
      if (!pos) return null;
      const r = document.createRange();
      r.setStart(pos.offsetNode, pos.offset);
      r.collapse(true);
      return r;
    }
    return null;
  }
  /** gutter 探测点：热区坐标离文字太远时 Chrome caret 会吸附到错误行，
   *  把 x 夹到块内文字列左缘，y 保持——caret 的行命中即精确（需求条目 3/6，2026-11-30 清单）。
   *  任务项的内容左缘是勾选框（caret 会绑到框上），须夹到 .tline 文本列，铅笔才与文字行居中。 */
  function gutterProbe(el: HTMLElement, e: MouseEvent | PointerEvent): { x: number; y: number } {
    const tline = el.querySelector<HTMLElement>(":scope > .tline");
    const cs = getComputedStyle(el);
    const base = tline
      ? tline.getBoundingClientRect().left
      : el.getBoundingClientRect().left + (parseFloat(cs.paddingLeft) || 0);
    return { x: Math.max(e.clientX, base + 2), y: e.clientY };
  }
  /** 块内可视行对应的源码行偏移（相对块首行，0 起）：逐行显示模式软换行落为 <br>、
   *  折叠模式落为文本节点 \n——两者都一次换行计一格；长句折行的多个可视行不新增计数，
   *  自然归回同一源行（比按行高除法精确）。caret 不可用时返回 null，调用方回退块首行。 */
  function sourceLineIdxInBlock(el: HTMLElement, x: number, y: number): number | null {
    const range = caretRangeAt(x, y);
    if (!range || !el.contains(range.startContainer)) return null;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let idx = 0;
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (node === range.startContainer) {
        if (node.nodeType === Node.TEXT_NODE)
          idx += ((node.textContent || "").slice(0, range.startOffset).match(/\n/g) || []).length;
        return idx;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        if ((node as HTMLElement).tagName === "BR") idx += 1;
      } else {
        idx += ((node.textContent || "").match(/\n/g) || []).length;
      }
    }
    return null;
  }
  function caretLineRect(container: HTMLElement, x: number, y: number): LineRect | null {
    const range = caretRangeAt(x, y);
    if (!range || !container.contains(range.startContainer)) return null;
    const rects = Array.from(range.getClientRects());
    const hit = rects.find((r) => y >= r.top - 2 && y <= r.bottom + 2) ?? rects[0];
    if (hit && hit.height > 0) return { top: hit.top, height: hit.height };
    const b = range.getBoundingClientRect();
    return b.height > 0 ? { top: b.top, height: b.height } : null;
  }
  function codeLineHeight(pre: HTMLElement): number {
    const cs = getComputedStyle(pre);
    const lh = parseFloat(cs.lineHeight);
    if (lh > 0) return lh;
    return (parseFloat(cs.fontSize) || 12.5) * 1.6;
  }
  /** 代码块内当前行下标（0 起，相对 pre 首内容行） */
  function codeLineIndex(pre: HTMLElement, x: number, y: number): number {
    const code = pre.querySelector("code") ?? pre;
    const range = caretRangeAt(x, y);
    if (range && (code.contains(range.startContainer) || pre.contains(range.startContainer))) {
      try {
        const before = document.createRange();
        before.setStart(code, 0);
        before.setEnd(range.startContainer, range.startOffset);
        return before.toString().split("\n").length - 1;
      } catch {
        /* 跨节点测量失败：走行高估算 */
      }
    }
    const cs = getComputedStyle(pre);
    const padTop = parseFloat(cs.paddingTop) || 0;
    const top = pre.getBoundingClientRect().top + padTop - pre.scrollTop;
    return Math.floor((y - top) / codeLineHeight(pre));
  }
  /* ── 阅读窗源码行号层（需求 2026-11-30，样式按原型 folio-annotation-bookmark-prototype）──
   * 仅在 prose 左侧内边距带内绝对定位；行号 = data-line-start（0 起）+1；每个源码行只在
   * 其首个可视行出号。分段口径与定位算法同源：<br> 分隔可视行、li 逐项、tr 逐行、pre 逐代码行；
   * 显示受设置 showLineNumbers 控制。图片/图表落定改变布局时由 ResizeObserver 重建。 */
  let linenoRaf = 0;
  let linenoTimer = 0;
  function scheduleLineNumbers() {
    cancelAnimationFrame(linenoRaf);
    linenoRaf = requestAnimationFrame(buildLineNumbers);
  }
  function scheduleLineNumbersSoon() {
    window.clearTimeout(linenoTimer);
    linenoTimer = window.setTimeout(() => {
      scheduleLineNumbers();
      refreshAnnotations();
    }, 160);
  }
  /* ── 文本行拆分（行号层与标注共用）：块内顶层 <br> 软换行分段；PRE 按换行；TR 单行。
   * 选择文本所在行 = 块 data-line-start + 该文本前的分段数（不用标题/章节兜底）。 */
  const firstText = (n: Node): Text | null => {
    if (n.nodeType === Node.TEXT_NODE) return (n.textContent || "").trim() ? (n as Text) : null;
    const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    let t: Node | null;
    while ((t = w.nextNode())) if ((t.textContent || "").trim()) return t as Text;
    return null;
  };
  const rectAt = (t: Text, off: number): DOMRect | null => {
    const end = Math.min((t.nodeValue || "").length, off + 1);
    if (end <= off) return null;
    const r = document.createRange();
    r.setStart(t, off);
    r.setEnd(t, end);
    const b = r.getBoundingClientRect();
    return b.height > 0 ? b : null;
  };
  const segRect = (nodes: Node[]): DOMRect | null => {
    for (const n of nodes) {
      const t = firstText(n);
      if (!t) continue;
      const b = rectAt(t, Math.max(0, (t.nodeValue || "").search(/\S/)));
      if (b) return b;
    }
    return null;
  };
  const segments = (el: HTMLElement): Node[][] => {
    const parts: Node[][] = [];
    let cur: Node[] = [];
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === Node.ELEMENT_NODE) {
        const tag = (n as HTMLElement).tagName;
        if (tag === "BR") {
          if (cur.length) parts.push(cur);
          cur = [];
          continue;
        }
        if (tag === "OL" || tag === "UL" || tag === "PRE" || tag === "TABLE" || tag === "BLOCKQUOTE") continue;
        const cls = (n as HTMLElement).classList;
        if (cls.contains("f-block") || cls.contains("callout") || cls.contains("footnotes")) continue;
      }
      cur.push(n);
    }
    if (cur.length) parts.push(cur);
    return parts.filter((p) => p.some((x) => (x.textContent || "").trim()));
  };
  /** 块按渲染行拆出的文本（与行号层同口径） */
  function blockLineTexts(el: HTMLElement): string[] {
    if (el.tagName === "TR") return [el.textContent ?? ""];
    if (el.tagName === "PRE") {
      const code = el.querySelector("code") ?? el;
      return (code.textContent ?? "").split("\n");
    }
    return segments(el).map((seg) => seg.map((n) => n.textContent ?? "").join(""));
  }
  /** 代码块逐行矩形：语法高亮会把一行拆成多个 span/文本节点，必须遍历代码内全部文本节点，
   *  按整体文本的行首偏移定位（旧实现只取首个文本节点，高亮块只有第一行有行号）。空行不发行号。 */
  function codeLineRects(code: HTMLElement): { idx: number; rect: DOMRect }[] {
    const nodes: Text[] = [];
    const starts: number[] = [];
    let full = "";
    const w = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = w.nextNode())) {
      const t = n as Text;
      starts.push(full.length);
      nodes.push(t);
      full += t.nodeValue ?? "";
    }
    const out: { idx: number; rect: DOMRect }[] = [];
    let off = 0;
    let idx = 0;
    for (const ln of full.split("\n")) {
      if (ln.trim()) {
        const at = off + (ln.length - ln.trimStart().length);
        let i = 0;
        while (i < nodes.length - 1 && starts[i] + (nodes[i].nodeValue?.length ?? 0) <= at) i++;
        const len = nodes[i]?.nodeValue?.length ?? 0;
        const b = len > 0 ? rectAt(nodes[i], Math.max(0, Math.min(at - starts[i], len - 1))) : null;
        if (b) out.push({ idx, rect: b });
      }
      off += ln.length + 1;
      idx++;
    }
    return out;
  }
  /** 选区端点相对块起始行的偏移（0 起）：块内 <br> 软换行 / PRE 内换行；表格行恒 0 */
  function lineOffsetInBlock(block: HTMLElement, node: Node, offset: number): number {
    if (block.tagName === "TR") return 0;
    if (block.tagName === "PRE") {
      const code = block.querySelector("code") ?? block;
      const r = document.createRange();
      try {
        r.setStart(code, 0);
        r.setEnd(node, offset);
      } catch {
        return 0;
      }
      return (r.toString().match(/\n/g) ?? []).length;
    }
    const at = document.createRange();
    try {
      at.setStart(node, offset);
    } catch {
      return 0;
    }
    let idx = 0;
    for (const br of Array.from(block.querySelectorAll("br"))) {
      let before = false;
      try {
        before = at.comparePoint(br, 0) < 0;
      } catch {
        before = false;
      }
      if (!before) break;
      idx++;
    }
    return idx;
  }

  function buildLineNumbers() {
    view.querySelectorAll(":scope > .lineno-gutter").forEach((el) => el.remove());
    const on = s.settings().showLineNumbers && s.mode() !== "edit";
    view.classList.toggle("has-lineno", on);
    if (!on || !article.firstElementChild) return;
    const vr = view.getBoundingClientRect();
    const rows: { n: number; top: number }[] = [];
    // 行号层挂在 .view（阅读窗口）内：left 固定 4px；top 换到滚动内容坐标（随内容滚动）
    const push = (line: number, rect: DOMRect) => {
      if (rect.height <= 0) return;
      const top = rect.top - vr.top + view.scrollTop + Math.max(0, (rect.height - 16) / 2);
      rows.push({ n: line + 1, top });
    };
    for (const el of Array.from(article.querySelectorAll<HTMLElement>("[data-line-start]"))) {
      const tag = el.tagName;
      if (
        tag === "OL" ||
        tag === "UL" ||
        tag === "TABLE" ||
        el.classList.contains("tw-tbl") ||
        tag === "BLOCKQUOTE" ||
        el.classList.contains("callout")
      )
        continue;
      const start = Number(el.dataset.lineStart ?? 0);
      if (tag === "TR") {
        push(start, el.getBoundingClientRect());
        continue;
      }
      if (tag === "PRE") {
        const code = el.querySelector("code") ?? el;
        for (const r of codeLineRects(code)) push(start + r.idx, r.rect);
        continue;
      }
      segments(el).forEach((seg, i) => {
        const b = segRect(seg);
        if (b) push(start + i, b);
      });
    }
    if (!rows.length) return;
    rows.sort((a, b) => a.top - b.top);
    const seenN = new Set<number>();
    const seenTop = new Set<number>();
    const out = rows.filter((r) => {
      if (seenN.has(r.n)) return false;
      const k = Math.round(r.top);
      if (seenTop.has(k)) return false;
      seenN.add(r.n);
      seenTop.add(k);
      return true;
    });
    const layer = document.createElement("div");
    layer.className = "lineno-gutter";
    layer.setAttribute("aria-hidden", "true");
    // 原型口径：行号层直接挂在阅读窗口里、left 由 CSS 固定 4px——窗口缩放不会漂
    const frag = document.createDocumentFragment();
    for (const r of out) {
      const cell = document.createElement("span");
      cell.className = "lineno";
      cell.textContent = String(r.n);
      cell.style.top = Math.max(0, Math.round(r.top)) + "px";
      frag.appendChild(cell);
    }
    layer.appendChild(frag);
    view.appendChild(layer);
  }

  /* ── 阅读标注书签 UI（方案 2026-11-30，交互与样式按原型 folio-annotation-bookmark-prototype）──
   * 数据：store 按路径缓存的 .mk；每次渲染/书签变化用 resolveBookmarks 解析到行号（1 起）。
   * 交互：选区浮动「标注」→ 建书签（quote+前后文+章节锚点）；右侧旗标按行分组（多枚带角标）；
   * 点击旗标/高亮打开备注浮层；取消新建会撤回刚建的书签（同原型）。 */
  const [annoPop, setAnnoPop] = createSignal<{
    ids: string[];
    ax: number;
    ay: number;
    mode: "mark" | "sel";
    isNew: boolean;
  } | null>(null);
  /** 悬停卡（原型 .anno-tip）：旗标指针悬停 300ms 内保持，可移入卡内 */
  const [annoTip, setAnnoTip] = createSignal<{ id: string; ax: number; ay: number } | null>(null);
  const [annoEditId, setAnnoEditId] = createSignal<string | null>(null);
  const [annoNote, setAnnoNote] = createSignal("");
  const [annoDraftColor, setAnnoDraftColor] = createSignal<BookmarkColor>(DEFAULT_BOOKMARK_COLOR);
  /** 对话框内选色但尚未保存：只做预览，取消时回退；保存后由 store 正式落值。 */
  const [annoColorPreview, setAnnoColorPreview] = createSignal<{ id: string; color: BookmarkColor } | null>(null);
  const [annoColorOpen, setAnnoColorOpen] = createSignal(false);
  const [annoTick, setAnnoTick] = createSignal(0);
  let annoTipTimer = 0;
  let annoPopEl: HTMLDivElement | undefined;
  let annoTaEl: HTMLTextAreaElement | undefined;
  let annoColorBtnEl: HTMLButtonElement | undefined;
  let annoColorStripEl: HTMLDivElement | undefined;

  function annoLeafAnchors(): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const el of Array.from(article.querySelectorAll<HTMLElement>("[data-line-start]"))) {
      const tag = el.tagName;
      if (
        tag === "OL" ||
        tag === "UL" ||
        tag === "TABLE" ||
        el.classList.contains("tw-tbl") ||
        tag === "BLOCKQUOTE" ||
        el.classList.contains("callout")
      )
        continue;
      out.push(el);
    }
    return out;
  }
  /** 标注定位块表：按“渲染行”逐条给文本（选择文本 + 所在行口径，不受标题/章节影响） */
  function annoBlocks(): BlockView[] {
    const seen = new Map<number, string>();
    for (const el of annoLeafAnchors()) {
      const start = Number(el.dataset.lineStart ?? 0);
      blockLineTexts(el).forEach((text, i) => {
        const line = start + i + 1;
        if (!seen.has(line)) seen.set(line, text);
      });
    }
    return Array.from(seen, ([line, text]) => ({ line, text }));
  }
  const annoResolved = createMemo<ResolvedBookmark[]>(() => {
    annoTick();
    s.displayDoc();
    s.bookmarks();
    // 组件 setup 阶段 memo 先于 ref 赋值执行：article 未挂载前直接空表（挂载后的 render 会刷新）
    if (!article?.firstElementChild || s.mode() === "edit") return [];
    return resolveBookmarks(s.bookmarkFile(), annoBlocks());
  });
  function refreshAnnotations() {
    setAnnoTick((x) => x + 1);
  }
  /** 卡片/弹窗行号：优先解析结果（选择文本所在行），不取标题/章节兜底 */
  function annoLineOf(id: string): number {
    const r = annoResolved().find((x) => x.bm.id === id);
    if (r) return r.line;
    return s.bookmarks().find((b) => b.id === id)?.anchor.startLine ?? 1;
  }
  /** 卡片/弹窗标题：显示选择文本（2026-12-01 需求，替代章节名称） */
  function annoQuoteOf(id: string | null): string {
    if (!id) return "";
    return s.bookmarks().find((b) => b.id === id)?.anchor.quote ?? "";
  }
  /** 书签当前应显示的颜色：对话框里的未保存选色优先，保证正文/旗标/侧栏同步预览。 */
  function annoColorOf(id: string | null | undefined): string {
    if (!id) return bookmarkColorValue(DEFAULT_BOOKMARK_COLOR);
    const preview = annoColorPreview();
    const saved = s.bookmarks().find((b) => b.id === id)?.color;
    return bookmarkColorValue(preview?.id === id ? preview.color : saved);
  }
  /** 行 → 所属块与可视行矩形：按 data-line-start/end 覆盖取最内层块（跨行段落/代码/列表均可） */
  function annoAnchorFor(line: number): { el: HTMLElement; rect: DOMRect | null } | null {
    const want = line - 1;
    let best: HTMLElement | null = null;
    let bestStart = -1;
    for (const el of Array.from(article.querySelectorAll<HTMLElement>("[data-line-start]"))) {
      const s = Number(el.dataset.lineStart ?? 0);
      const e = Number(el.dataset.lineEnd ?? s);
      if (want < s || want > e) continue;
      if (s >= bestStart) {
        best = el;
        bestStart = s;
      }
    }
    if (!best) return null;
    return { el: best, rect: lineRectIn(best, want - bestStart) };
  }
  /** 块内第 idx 个渲染行的矩形：PRE 按代码行文本，其余按 <br> 分段 */
  function lineRectIn(el: HTMLElement, idx: number): DOMRect | null {
    if (idx < 0) return null;
    if (el.tagName === "TR") return el.getBoundingClientRect();
    if (el.tagName === "PRE") {
      const code = el.querySelector("code") ?? el;
      return codeLineRects(code).find((r) => r.idx === idx)?.rect ?? null;
    }
    const segs = segments(el);
    return segs[idx] ? segRect(segs[idx]) : null;
  }
  function annoElementFor(line: number): HTMLElement | null {
    const a = annoAnchorFor(line);
    if (a) return a.el;
    const all = Array.from(article.querySelectorAll<HTMLElement>(`[data-line-start="${line - 1}"]`));
    for (let i = all.length - 1; i >= 0; i--) {
      if (all[i].getBoundingClientRect().height > 0) return all[i];
    }
    return all[0] ?? null;
  }
  function paintAnnoMarks(list: ResolvedBookmark[]) {
    if (!article) return;
    hideAnnoTip();
    view.querySelectorAll(":scope > .anno-gutter").forEach((el) => el.remove());
    if (s.mode() === "edit" || !list.length) return;
    const vr = view.getBoundingClientRect();
    const byLine = new Map<number, ResolvedBookmark[]>();
    for (const r of list) {
      const arr = byLine.get(r.line) ?? [];
      arr.push(r);
      byLine.set(r.line, arr);
    }
    const layer = document.createElement("div");
    layer.className = "anno-gutter";
    // 原型口径：旗标层挂阅读窗口（横向铺满窗口，右距由 CSS 定），纵向 top 用滚动内容坐标
    for (const [line, items] of byLine) {
      const a = annoAnchorFor(line);
      if (!a) continue;
      const rect = a.rect ?? a.el.getBoundingClientRect();
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "anno-mark";
      // 正在改色的那条优先驱动旗标颜色（同一行多书签时也能看到即时预览）
      const previewId = annoColorPreview()?.id;
      const shown = previewId ? items.find((x) => x.bm.id === previewId) : undefined;
      btn.style.setProperty("--bm-color", bookmarkColorValue(shown?.bm.color ?? items[0]?.bm.color));
      btn.style.top = Math.max(0, rect.top - vr.top + view.scrollTop + Math.max(0, (rect.height - 18) / 2) - 4) + "px";
      // 悬停信息由自定义卡承载（2026-12-01 需求：替代原生 title）；title 只留给读屏
      btn.setAttribute("aria-label", items.length > 1 ? t("anno.multi", { n: items.length }) : t("anno.markTitle"));
      if (items.length > 1) {
        const badge = document.createElement("i");
        badge.className = "anno-badge";
        badge.textContent = String(items.length);
        btn.appendChild(badge);
      }
      btn.addEventListener("pointerenter", () => showAnnoTip(items[0].bm.id, btn));
      btn.addEventListener("pointerleave", scheduleAnnoTipHide);
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideAnnoTip();
        const r = btn.getBoundingClientRect();
        openAnnoPop(
          items.map((x) => x.bm.id),
          { ax: r.left, ay: r.top + r.height / 2, mode: "mark" },
          false,
        );
      });
      layer.appendChild(btn);
    }
    view.appendChild(layer);
  }
  function unwrapAnnoMarks() {
    if (!article) return;
    article.querySelectorAll("mark.anno-hl").forEach((m) => {
      const parent = m.parentNode;
      if (!parent) return;
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      parent.removeChild(m);
    });
    article.normalize();
  }
  function wrapQuoteIn(el: HTMLElement, id: string, quote: string, color: string) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    const starts: number[] = [];
    let full = "";
    let n: Node | null;
    while ((n = walker.nextNode())) {
      const tn = n as Text;
      if (tn.parentElement?.closest("mark.anno-hl, .cbx, svg, .f-block")) continue;
      starts.push(full.length);
      nodes.push(tn);
      full += tn.nodeValue ?? "";
    }
    if (!nodes.length) return;
    let idx = full.indexOf(quote);
    if (idx < 0) idx = full.indexOf(quote.slice(0, Math.min(12, quote.length)));
    if (idx < 0) return;
    const end = Math.min(full.length, idx + quote.length);
    let si = -1;
    let ei = -1;
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] <= idx) si = i;
      if (starts[i] < end) ei = i;
    }
    if (si < 0 || ei < 0) return;
    const range = document.createRange();
    try {
      range.setStart(nodes[si], Math.max(0, idx - starts[si]));
      range.setEnd(nodes[ei], Math.min((nodes[ei].nodeValue ?? "").length, end - starts[ei]));
      const mark = document.createElement("mark");
      mark.className = "anno-hl";
      mark.dataset.annoId = id;
      mark.style.setProperty("--bm-color", color);
      range.surroundContents(mark);
    } catch {
      /* 跨节点边界包裹失败：保留旗标标记即可 */
    }
  }
  function paintAnnoHighlights(list: ResolvedBookmark[]) {
    unwrapAnnoMarks();
    if (s.mode() === "edit") return;
    for (const r of list) {
      const quote = bmkNorm(r.bm.anchor.quote);
      if (!quote) continue;
      const el = annoElementFor(r.line);
      if (el) wrapQuoteIn(el, r.bm.id, quote, bookmarkColorValue(r.bm.color));
    }
  }
  createEffect(() => {
    const preview = annoColorPreview();
    const base = annoResolved();
    // 预览只替换这一条书签的颜色字段；不改 store、不写盘，取消后由原数据重绘回退。
    const list = preview
      ? base.map((r) => (r.bm.id === preview.id ? { ...r, bm: { ...r.bm, color: preview.color } } : r))
      : base;
    s.mode();
    paintAnnoMarks(list);
    paintAnnoHighlights(list);
    ui.setAnnoItems(
      list.map((r) => ({
        id: r.bm.id,
        line: r.line,
        state: r.state,
        quote: r.bm.anchor.quote ?? "",
        section: r.bm.anchor.section ?? "",
        note: r.bm.note,
        color: normalizeBookmarkColor(r.bm.color),
      })),
    );
  });
  function sectionOf(block: HTMLElement): { section?: string; sectionLine?: number } {
    let found: { section?: string; sectionLine?: number } = {};
    for (const h of Array.from(article.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"))) {
      if (h === block || h.contains(block)) break;
      if (h.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING) {
        found = { section: h.textContent ?? "", sectionLine: Number(h.dataset.lineStart ?? 0) + 1 };
      } else break;
    }
    return found;
  }
  /** 当前选区 → 书签采集数据（行号取选择文本所在行；无有效选区返回 null）。
   * 2026-12-01 需求：不再弹浮动「标注」，改由阅读窗右键菜单「添加书签」触发。 */
  function selectionBookmarkInfo(): {
    line: number;
    endLine: number;
    quote: string;
    blockText: string;
    section?: string;
    sectionLine?: number;
    ax: number;
    yb: number;
  } | null {
    if (s.mode() !== "read") return null;
    const sel = document.getSelection();
    if (!sel?.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    const start = range.startContainer;
    const el = start.nodeType === Node.ELEMENT_NODE ? (start as HTMLElement) : start.parentElement;
    if (!el || !article.contains(el)) return null;
    const block = el.closest<HTMLElement>("[data-line-start]");
    if (!block) return null;
    if (!sel.toString().trim()) return null;
    const r = range.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    // 直接取选择文本所在行：块起始行 + 选区起点前的 <br>（软换行）或 PRE 内换行数
    const base = Number(block.dataset.lineStart ?? 0);
    const line = base + lineOffsetInBlock(block, range.startContainer, range.startOffset) + 1;
    const endEl =
      range.endContainer.nodeType === Node.ELEMENT_NODE
        ? (range.endContainer as HTMLElement)
        : range.endContainer.parentElement;
    const endBlock = endEl?.closest<HTMLElement>("[data-line-start]") ?? block;
    const endLine = Math.max(
      line,
      Number(endBlock.dataset.lineStart ?? 0) + lineOffsetInBlock(endBlock, range.endContainer, range.endOffset) + 1,
    );
    return {
      line,
      endLine,
      quote: sel.toString(),
      blockText: blockLineTexts(block).join("\n"),
      ...sectionOf(block),
      ax: r.left + r.width / 2,
      yb: r.bottom,
    };
  }
  function showAnnoTip(id: string, anchor: HTMLElement) {
    if (annoPop()) return; // 编辑窗已打开：不再叠加悬浮卡（2026-12-01 需求）
    cancelAnnoTipHide();
    const r = anchor.getBoundingClientRect();
    setAnnoTip({ id, ax: r.left, ay: r.top + r.height / 2 });
  }
  function hideAnnoTip() {
    window.clearTimeout(annoTipTimer);
    annoTipTimer = 0;
    setAnnoTip(null);
  }
  function scheduleAnnoTipHide() {
    window.clearTimeout(annoTipTimer);
    annoTipTimer = window.setTimeout(hideAnnoTip, 300);
  }
  function cancelAnnoTipHide() {
    window.clearTimeout(annoTipTimer);
    annoTipTimer = 0;
  }
  /** 编辑框高度自适应：宽度固定 288（原型口径，不再按备注内容测宽）。
   *  只有备注区高度在 54–220 之间变化；颜色浮动层是独立 fixed 层，不参与这里的测量。 */
  function sizeAnnoPop() {
    if (!annoPopEl || !annoTaEl || !annoPopEl.isConnected || !annoTaEl.isConnected) return;
    // 先清掉上一轮的窗口高度兜底，按当前内容重新量（窗口放大后能恢复自然尺寸）
    annoPopEl.style.maxHeight = "";
    annoPopEl.style.overflowY = "";
    annoTaEl.style.height = "auto";
    const naturalH = annoTaEl.scrollHeight;
    let th = Math.round(Math.max(54, Math.min(220, naturalH)));
    annoTaEl.style.height = th + "px";
    // 窗口高度兜底：整窗放不下时先压输入区，再不够让弹窗自身滚动——保证弹窗不跑出窗口
    const maxTotal = Math.max(120, window.innerHeight - 16);
    const chrome = Math.max(0, annoPopEl.offsetHeight - annoTaEl.offsetHeight);
    if (annoPopEl.offsetHeight > maxTotal) {
      th = Math.max(54, maxTotal - chrome);
      annoTaEl.style.height = th + "px";
    }
    annoTaEl.style.overflowY = naturalH > th ? "auto" : "hidden";
    if (annoPopEl.offsetHeight > maxTotal) {
      annoPopEl.style.maxHeight = maxTotal + "px";
      annoPopEl.style.overflowY = "auto";
    } else {
      annoPopEl.style.maxHeight = "";
      annoPopEl.style.overflowY = "";
    }
  }
  /** 打开/切换书签后焦点落到输入区（光标闪动），不触发页面滚动 */
  function focusAnnoTa() {
    const ta = annoTaEl;
    if (!ta?.isConnected) return;
    ta.focus({ preventScroll: true });
    try {
      const n = ta.value.length;
      ta.setSelectionRange(n, n);
    } catch {
      /* 老内核忽略 */
    }
  }
  /** 编辑框定位：旗标锚 → 左侧竖中对齐；选区锚 → 下方展开（越界上翻）；四周夹在窗口内。 */
  function positionAnnoPop() {
    const cur = annoPop();
    if (!cur || !annoPopEl) return;
    const multi = cur.mode === "mark" && cur.ids.length > 1 && !annoEditId();
    // 多书签弹层固定 288 宽：清掉单条编辑态可能残留的内联宽度/高度
    if (multi) {
      annoPopEl.style.width = "";
      annoPopEl.style.maxHeight = "";
      annoPopEl.style.overflowY = "";
    }
    const w = annoPopEl.offsetWidth;
    const h = annoPopEl.offsetHeight;
    let left: number;
    let top: number;
    if (multi) {
      // 原型口径：优先落在旗标左上方，避免盖住被标注的源码行；上方不足时翻到下方
      left = cur.ax - w - 10;
      top = cur.ay - 9 - h - 8;
      if (top < 12) top = cur.ay + 9 + 8;
      annoPopEl.style.left = Math.max(12, Math.min(left, window.innerWidth - w - 12)) + "px";
      annoPopEl.style.top = Math.max(12, Math.min(top, window.innerHeight - h - 12)) + "px";
      return;
    }
    if (cur.mode === "mark") {
      left = cur.ax - w - 13;
      top = cur.ay - h / 2;
    } else {
      left = cur.ax - w / 2;
      top = cur.ay + 10;
      if (top + h > window.innerHeight - 8) top = cur.ay - h - 10;
    }
    annoPopEl.style.left = Math.max(8, Math.min(left, window.innerWidth - w - 8)) + "px";
    annoPopEl.style.top = Math.max(8, Math.min(top, window.innerHeight - h - 8)) + "px";
  }
  function openAnnoPop(ids: string[], anchor: { ax: number; ay: number; mode: "mark" | "sel" }, isNew: boolean) {
    hideAnnoTip();
    setAnnoPop({ ids, ax: anchor.ax, ay: anchor.ay, mode: anchor.mode, isNew });
    const first = ids.length === 1 ? ids[0] : null;
    const bookmark = first ? s.bookmarks().find((b) => b.id === first) : null;
    setAnnoEditId(first);
    setAnnoNote(bookmark?.note ?? "");
    setAnnoDraftColor(normalizeBookmarkColor(bookmark?.color));
    setAnnoColorPreview(null);
    setAnnoColorOpen(false);
  }
  function closeAnnoPop() {
    setAnnoPop(null);
    setAnnoEditId(null);
    setAnnoNote("");
    setAnnoColorPreview(null);
    setAnnoColorOpen(false);
  }
  function cancelAnnoPop() {
    const p = annoPop();
    const id = annoEditId();
    if (p?.isNew && id) {
      s.removeBookmark(id);
      refreshAnnotations();
    }
    closeAnnoPop();
  }
  function saveAnnoPop() {
    const id = annoEditId();
    if (!id) return;
    s.updateBookmark(id, { note: annoNote().trim(), color: annoDraftColor() });
    closeAnnoPop();
    s.toast(t("anno.saved"));
  }
  function deleteAnnoNow() {
    const id = annoEditId();
    if (!id) return;
    s.removeBookmark(id);
    refreshAnnotations();
    closeAnnoPop();
    s.toast(t("anno.deleted"));
  }
  function pickAnnoFromList(id: string) {
    const bookmark = s.bookmarks().find((b) => b.id === id);
    setAnnoEditId(id);
    setAnnoNote(bookmark?.note ?? "");
    setAnnoDraftColor(normalizeBookmarkColor(bookmark?.color));
    setAnnoColorPreview(null);
    setAnnoColorOpen(false);
    requestAnimationFrame(() => {
      sizeAnnoPop();
      positionAnnoPop();
      positionAnnoColorStrip();
      focusAnnoTa();
    });
  }
  /** 浮动颜色条是独立 fixed 层，只按触发按钮定位；不参与编辑窗尺寸计算。 */
  function positionAnnoColorStrip() {
    if (!annoColorOpen() || !annoColorBtnEl || !annoColorStripEl) return;
    const br = annoColorBtnEl.getBoundingClientRect();
    const w = annoColorStripEl.offsetWidth;
    const h = annoColorStripEl.offsetHeight;
    let left = br.right + 1;
    let top = br.top + (br.height - h) / 2;
    if (left + w > window.innerWidth - 8) left = br.left - w - 6;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    annoColorStripEl.style.left = left + "px";
    annoColorStripEl.style.top = top + "px";
  }
  function toggleAnnoColorMenu() {
    setAnnoColorOpen((open) => !open);
    requestAnimationFrame(positionAnnoColorStrip);
  }
  function chooseAnnoColor(color: BookmarkColor) {
    const id = annoEditId();
    setAnnoDraftColor(color);
    // 未保存选色立即预览到正文高亮 / 右侧旗标 / 侧栏；取消或 Esc 时清空预览自动回退。
    setAnnoColorPreview(id ? { id, color } : null);
    setAnnoColorOpen(false);
    annoColorBtnEl?.focus({ preventScroll: true });
  }

  /* ── 目标块解析（2026-11-30 真窗缺陷修复）──
   * ① ol/ul/table 容器自身也带 data-line-start；list-style 为 outside 时序号画在 li 矩形之外，
   *    closest() 落到容器 → 行号退化成第一项。故容器锚一律按指针 Y 下钻到所涵盖的 li/tr。
   * ② 文字左侧空白（prose 内边距、块间缝、页边）不属于任何块元素：closest 落空 → 铅笔不跟随。
   *    回落顺序：caretRangeFromPoint 最近文字位所在块 → 全文档锚按 Y 找最内层涵盖块
   *    （无涵盖取最近，缝隙>120px 视为块外不显示）。 */
  const isContainerAnchor = (el: HTMLElement) =>
    el.tagName === "OL" || el.tagName === "UL" || el.tagName === "TABLE" || el.classList.contains("tw-tbl");
  /** 候选里垂直涵盖 y 的最内层（高度最小）；无涵盖取最近（>120px 放弃） */
  function verticalRefine(cands: HTMLElement[], y: number): HTMLElement | null {
    let best: HTMLElement | null = null,
      bestH = Infinity;
    let near: HTMLElement | null = null,
      nearGap = Infinity;
    for (const el of cands) {
      const r = el.getBoundingClientRect();
      if (r.height <= 0) continue;
      if (y >= r.top && y <= r.bottom) {
        if (r.height < bestH) {
          best = el;
          bestH = r.height;
        }
      } else {
        const gap = y < r.top ? r.top - y : y - r.bottom;
        if (gap < nearGap) {
          near = el;
          nearGap = gap;
        }
      }
    }
    return best ?? (nearGap <= 120 ? near : null);
  }
  function refineAnchor(el: HTMLElement, y: number): HTMLElement {
    if (!isContainerAnchor(el)) return el;
    const kids = [...el.querySelectorAll<HTMLElement>("li[data-line-start],tr[data-line-start]")];
    return verticalRefine(kids, y) ?? el;
  }
  function anchorFor(e: MouseEvent | PointerEvent): HTMLElement | null {
    const tgt = e.target as HTMLElement;
    const hit = tgt.closest<HTMLElement>("[data-line-start]");
    if (hit && article.contains(hit)) return refineAnchor(hit, e.clientY);
    const range = caretRangeAt(e.clientX, e.clientY); // 找"哪一块"用原始点即可；行级精确由 probe 负责
    const cn = range?.startContainer;
    const cel = cn ? (cn.nodeType === 3 ? cn.parentElement : (cn as HTMLElement)) : null;
    if (cel && article.contains(cel)) {
      const c = cel.closest<HTMLElement>("[data-line-start]");
      if (c) return refineAnchor(c, e.clientY);
    }
    return verticalRefine([...article.querySelectorAll<HTMLElement>("[data-line-start]")], e.clientY);
  }
  /** 当前指针所在块的精确 0 起源码行（需求清单条目 6，2026-11-30 定稿）：
   *  - 段落/标题：可视行对应的源码行——<br>/\n 精确计数（正式版算法，非原型行高除法）；
   *  - 列表项=该项行、表格行=该行、代码=该行：各元素自带逐行精确锚；
   *  - 引用等复合块取 caret 命中的内层段落；计数不可用时回退块首行。 */
  function targetLineOf(el: HTMLElement, e: MouseEvent | PointerEvent): number {
    const start = Number(el.dataset.lineStart ?? 0);
    if (el.tagName === "PRE") {
      const end = Number(el.dataset.lineEnd ?? start);
      const pr = gutterProbe(el, e);
      return Math.min(end, Math.max(start, start + codeLineIndex(el, pr.x, pr.y)));
    }
    if (el.tagName === "P" || /^H[1-6]$/.test(el.tagName)) {
      const end = Number(el.dataset.lineEnd ?? start);
      if (end > start) {
        const pr = gutterProbe(el, e);
        const idx = sourceLineIdxInBlock(el, pr.x, pr.y);
        if (idx != null) return Math.min(end, start + idx);
      }
    }
    return start;
  }
  function lineRectOf(el: HTMLElement, e: MouseEvent | PointerEvent): LineRect | null {
    if (el.tagName === "PRE") {
      const start = Number(el.dataset.lineStart ?? 0);
      const idx = targetLineOf(el, e) - start;
      const lh = codeLineHeight(el);
      const padTop = parseFloat(getComputedStyle(el).paddingTop) || 0;
      return { top: el.getBoundingClientRect().top + padTop - el.scrollTop + idx * lh, height: lh };
    }
    // 探测点夹到块内容左缘后 caret 行命中即精确（热区/正文同一口径，需求条目 3 垂直跟随）
    const pr = gutterProbe(el, e);
    const hit = caretLineRect(el, pr.x, pr.y);
    if (hit) return hit;
    const r = el.getBoundingClientRect();
    if (e.clientX < r.left - 4 || e.clientX > r.right + 4) {
      const lh = Math.max(12, parseFloat(getComputedStyle(el).lineHeight) || 24);
      return { top: e.clientY - lh / 2, height: lh };
    }
    return { top: r.top, height: Math.max(18, r.height) };
  }
  function showPencil(el: HTMLElement, e: MouseEvent | PointerEvent) {
    if (!pencil || s.mode() === "edit") return;
    const rect = lineRectOf(el, e);
    if (!rect) return;
    const vr = view.getBoundingClientRect();
    const ar = article.getBoundingClientRect();
    const padLeft = parseFloat(getComputedStyle(article).paddingLeft) || 0;
    const left = Math.max(4, ar.left + padLeft - vr.left - 34);
    // 铅笔与文本行居中对齐：top = 行框中心 − 半个按钮（行框矮于 24px 时也要居中，不得钳到 0）
    const top = rect.top - vr.top + view.scrollTop + (rect.height - 24) / 2;
    pencil.style.left = left + "px";
    pencil.style.top = top + "px";
    pencil.dataset.line = String(targetLineOf(el, e));
    // 等高对齐用：该行在阅读视口内的像素偏移（顶→行顶），点击时带给编辑器
    pencil.dataset.off = String(Math.round(rect.top - vr.top));
    pencil.classList.add("on");
    cancelPencilHide();
  }
  /* pointermove 合流到每帧一次（原型 gutterRaf 口径）：热区/正文高频移动只在 rAF 里做一次
   * caret 与几何解析，避免每事件全表扫描。 */
  let moveRaf = 0;
  let movePending: { clientX: number; clientY: number; target: HTMLElement } | null = null;
  function onReaderPointerMove(e: PointerEvent) {
    if (s.mode() === "edit" || !s.settings().showEditPencil) {
      hidePencilNow();
      return;
    }
    movePending = { clientX: e.clientX, clientY: e.clientY, target: e.target as HTMLElement };
    if (moveRaf) return;
    moveRaf = requestAnimationFrame(() => {
      moveRaf = 0;
      const p = movePending;
      movePending = null;
      if (p) handleReaderMove(p);
    });
  }
  /* 触发面（需求清单条目 1/4/5，2026-11-30 定稿）：只有鼠标进入块左缘 gutter 带才显示铅笔；
   * 正文文字区与带外一律隐藏。鼠标滑向铅笔时由铅笔自身的 pointerenter/邻近续命兜住，
   * 保持可见可点；铅笔为裸图标，不再有块级 ::before 热区（避免被表格/代码的 overflow 裁切，条目 7）。 */
  function handleReaderMove(p: { clientX: number; clientY: number; target: HTMLElement }) {
    const e = p as unknown as MouseEvent;
    if (p.target.closest(".read-pencil")) {
      cancelPencilHide();
      return;
    }
    const el = anchorFor(e);
    if (el) {
      const r = el.getBoundingClientRect();
      if (p.clientX < r.left - 2 && p.clientX > r.left - 64) {
        showPencil(el, e);
        return;
      }
    }
    // 带与铅笔按钮之间 2px 缝：进入铅笔外圈即续命（条目 4），但不覆盖正文区
    if (pencil?.classList.contains("on")) {
      const pr = pencil.getBoundingClientRect();
      if (
        p.clientX >= pr.left - 6 &&
        p.clientX <= pr.right + 6 &&
        p.clientY >= pr.top - 8 &&
        p.clientY <= pr.bottom + 8
      ) {
        cancelPencilHide();
        return;
      }
    }
    schedulePencilHide();
  }
  function closeReaderCtx() {
    setReaderCtx(null);
  }
  function onReaderContextMenu(e: MouseEvent) {
    if (s.mode() === "edit") return;
    const tgt = e.target as HTMLElement;
    const el = anchorFor(e);
    if (!el) return;
    e.preventDefault();
    const line = targetLineOf(el, e);
    const node = tgt.closest<HTMLElement>("li,tr,pre") ?? el;
    const text = (node.textContent || node.textContent || "").trim();
    // 等高对齐：目标行在阅读视口内的像素偏移（与铅笔同口径）
    const lr = lineRectOf(el, e);
    const off = lr ? Math.round(lr.top - view.getBoundingClientRect().top) : null;
    // 选中文本存两份：raw=原样（保留换行，供「复制选中」，2026-11-30 缺陷修正：
    // 上一版把折叠空白的归一化文本拿去复制，多行列表会混成一段）；
    // sel=折叠归一（供「搜索选中」，行内软换行与源文本空白差异不影响检索）。无选区搜索回退段落。
    const raw = document.getSelection()?.toString() || "";
    const sel = raw.replace(/\s+/g, " ").trim();
    const bm = selectionBookmarkInfo();
    hidePencilNow();
    setReaderCtx({ x: e.clientX, y: e.clientY, line, off, text, sel, raw, bm });
  }
  function onPencilClick(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const line = Number(pencil.dataset.line ?? "0");
    const off = Number(pencil.dataset.off);
    hidePencilNow();
    s.enterEditAt(line, Number.isFinite(off) ? off : null);
  }
  function ctxEdit() {
    const c = readerCtx();
    if (!c) return;
    closeReaderCtx();
    s.enterEditAt(c.line, c.off);
  }
  function ctxCopy() {
    const c = readerCtx();
    if (!c) return;
    closeReaderCtx();
    // 「复制选中」：原样复制选区文本（含换行）；无选区时该项已禁用
    if (!c.sel) return;
    navigator.clipboard
      ?.writeText(c.raw)
      .then(() => s.toast(t("reader.copyParagraph")))
      .catch(() => s.toast(t("side.status.clipboardFail")));
  }
  function ctxFind() {
    const c = readerCtx();
    if (!c) return;
    closeReaderCtx();
    // 有选区只搜选中文本；无选区回退段落内容（原「搜索文中」行为）
    const q = c.sel || c.text.replace(/\s+/g, " ").trim();
    ui.setSearchSeed(q.slice(0, 60));
    ui.setSearchOpen(true);
  }
  /** 右键「打开所在目录」：资源管理器定位到当前文档（复用标题栏/目录树同款动作） */
  function ctxReveal() {
    closeReaderCtx();
    const p = s.current()?.meta.path;
    if (!p) return;
    void revealInFolder(p, s);
  }
  /** 右键「添加书签」：用右键时采集的选区数据建书签，并直接打开编辑窗 */
  function ctxAddBookmark() {
    const c = readerCtx();
    if (!c?.bm) return;
    closeReaderCtx();
    const bm = newRangeBookmark({
      line: c.bm.line,
      endLine: c.bm.endLine,
      quote: c.bm.quote.trim(),
      blockText: c.bm.blockText,
      section: c.bm.section,
      sectionLine: c.bm.sectionLine,
    });
    s.addBookmark(bm);
    document.getSelection()?.removeAllRanges();
    refreshAnnotations();
    openAnnoPop([bm.id], { ax: c.bm.ax, ay: c.bm.yb, mode: "sel" }, true);
    s.toast(t("anno.added"));
  }

  /* 文档/模式/铅笔开关变化：旧铅笔/菜单指向旧内容或已禁用，立即收起 */
  createEffect(() => {
    s.displayDoc();
    s.mode();
    s.settings().showEditPencil;
    s.settings().showLineNumbers;
    hidePencilNow();
    closeReaderCtx();
    scheduleLineNumbers();
    refreshAnnotations();
  });

  /* ── 正文交互：复制代码块 / 任务勾选 / 外链拦截 / 图片放大 ── */
  /** Obsidian Wiki 链接点击（N-OBS-01 §7.6）：文档目标走 openAt/requestHeading；
   *  图片/音频/视频/PDF 交系统默认程序；断链/越界/不支持给 toast。 */
  async function handleOwLink(el: HTMLElement) {
    if (el.dataset.owUns === "search") {
      s.toast(t("markdown.ow.unsupported"));
      return;
    }
    if (el.hasAttribute("data-ow-block") || el.dataset.owAnchorKind === "block") {
      s.toast(t("markdown.ow.blockUnsupported"));
      return;
    }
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
    if (kind === "pdf" || kind === "image" || kind === "audio" || kind === "video") {
      const cur = s.current();
      try {
        await api.openLocalFile(cur?.meta.path ?? "", s.settings().libraryRoot, path);
      } catch {
        s.toast(t("reader.linkUnsupported", { url: clip(path) }));
      }
      return;
    }
    s.toast(t("markdown.ow.unsupported"));
  }

  async function onArticleClick(e: MouseEvent) {
    const tgt = e.target as HTMLElement; // 命名避开 i18n 的 t()
    // 标注高亮点击 → 打开备注浮层（原型同交互）
    const annoHl = tgt.closest<HTMLElement>("mark.anno-hl");
    if (annoHl?.dataset.annoId) {
      const r = annoHl.getBoundingClientRect();
      openAnnoPop([annoHl.dataset.annoId], { ax: r.left + r.width / 2, ay: r.bottom, mode: "sel" }, false);
      return;
    }

    // 可折叠 callout（[!NOTE]- / +）：点击标题切换
    const coHead = tgt.closest(".co-head");
    if (coHead) {
      const box = coHead.closest<HTMLElement>(".callout");
      if (box?.dataset.fold) {
        const folded = box.classList.toggle("folded");
        coHead.setAttribute("aria-expanded", String(!folded));
      }
      return;
    }

    const copy = tgt.closest(".cb-copy");
    if (copy) {
      const code = copy.closest(".codeblock")?.querySelector("code")?.textContent ?? "";
      try {
        await navigator.clipboard.writeText(code);
        s.toast(tp("reader.codeCopied", code.length, { count: code.length }));
      } catch {
        s.toast(t("reader.copyFailedClipboard"));
      }
      return;
    }

    const cbx = tgt.closest(".cbx");
    if (cbx) {
      const li = cbx.closest("li[data-task]");
      if (!li) return;
      const nth = taskOrdinalOf(article, li as HTMLElement);
      /* 预览阅读中阅读窗显示的是编辑器草稿（需求 2026-11-30 方案 A）：
       * 勾选直写编辑器草稿——flipTaskInSrc 在草稿文本上翻转，最小编辑区间经 replaceRange
       * 落成一次事务（Ctrl+Z 一步撤销），不碰磁盘基线；store 镜像新草稿（脏标记+防抖持久化）。
       * 编辑器桥不可用或翻转失败时才回退旧提示。 */
      if (s.editorSessionAlive()) {
        const b = ui.getEditorBridge();
        const draft = b?.docText() ?? null;
        const flipped = draft != null ? flipTaskInSrc(draft, nth) : null;
        if (!b || draft == null || flipped == null) {
          s.toast(t("reader.previewTaskHint"));
          return;
        }
        const range = commonEditRange(draft, flipped);
        if (!range) return;
        b.replaceRange(range.from, range.to, range.insert);
        const nowDone = !li.classList.contains("done");
        li.classList.toggle("done", nowDone);
        li.classList.toggle("task", !nowDone);
        const cbxPrev = li.querySelector<HTMLElement>(".cbx");
        if (cbxPrev) {
          cbxPrev.classList.toggle("done", nowDone);
          cbxPrev.setAttribute("aria-checked", String(nowDone));
        }
        s.noteDraftTick(flipped);
        return;
      }
      const doc = s.current();
      if (!doc) return;
      /* 手动保存模式（需求方 2026-11-18：「打勾不要马上落盘，程序不要擅自做客户认知以外的事」）：
       * 翻转只改内存 src（flipTaskInSrc 与 folio-core::toggle_task 同坐标系）并挂脏标记，
       * 页签橙点即反馈；落盘统一走「保存」/Ctrl+S。 */
      const flipped = flipTaskInSrc(doc.src, nth);
      if (flipped == null) {
        s.toast(t("reader.taskFlipMissed"));
        return;
      }
      /* P1-4：勾选只改当前 <li> 的一个状态位，不整篇 mdToHtml + innerHTML 重渲染。
       * DOM 先原地改好，再把新 DocFull 登记为 lastRendered——Reader 的渲染 effect 看到
       * doc === lastRendered 就直接跳过 render()；滚动复位仍由 applySaved 的 pixel 导航负责。 */
      const nowDone = !li.classList.contains("done");
      li.classList.toggle("done", nowDone);
      li.classList.toggle("task", !nowDone);
      const cbxEl = li.querySelector<HTMLElement>(".cbx");
      if (cbxEl) {
        cbxEl.classList.toggle("done", nowDone);
        cbxEl.setAttribute("aria-checked", String(nowDone));
      }
      const next: DocFull = { ...doc, src: flipped };
      lastRendered = next;
      curDoc = next;
      // 任务标记从 "[ ]"→"[x]" 净增 1 个非空白字符（反之 -1），.sub 字数同步无需重扫全文
      lastWordCount = Math.max(0, lastWordCount + (nowDone ? 1 : -1));
      updateSubStats(lastWordCount, next);
      const prevSec = s.activeSec();
      s.applySaved(next);
      s.setActiveSec(prevSec); // applySaved→setDoc 会清空 activeSec；勾选不该让大纲高亮闪断
      return;
    }

    const uns = tgt.closest<HTMLElement>("[data-ow-uns]");
    if (uns) {
      e.preventDefault();
      s.toast(t("markdown.ow.unsupported"));
      return;
    }
    const ow = tgt.closest<HTMLElement>("[data-ow-link]");
    if (ow) {
      e.preventDefault();
      await handleOwLink(ow);
      return;
    }

    const img = tgt.closest("img");
    if (img) {
      ui.setImgSrc(img.getAttribute("src"));
      return;
    }

    const a = tgt.closest("a");
    if (a) {
      // SEC-03：正文内任何超链接点击都被应用接管，绝不让 WebView 自己导航（FR-2.1 安全边界）
      e.preventDefault();
      const href = (a.getAttribute("href") ?? "").trim();
      if (href.startsWith("#")) {
        // UI-05：文档内锚点——按 id 或标题文本定位并滚动（此前只 preventDefault，点了没反应）。
        // 2026-11-22 起先全库按 id 找（脚注 #fn-N/#fnref-N 等正文自带锚点），再回落 data-sec 标题。
        const want = decodeSafe(href.slice(1));
        let byId: HTMLElement | null = null;
        try {
          byId = article.querySelector<HTMLElement>(`[id="${want.replace(/["\\]/g, "\\$&")}"]`);
        } catch {
          /* 非法 id 字符：回落标题路径 */
        }
        if (byId) {
          // 脚注回跳（↩ → #fnref-N）：目标压在视口最顶部会像"顶到窗口顶部"；
          // 下沉一行留出上下文（需求 2026-11-24）。其余锚点维持 block:start。
          if (byId.id.startsWith("fnref-") || byId.classList.contains("fnref")) {
            const lh = parseFloat(getComputedStyle(byId.closest("p") ?? byId).lineHeight) || 24;
            const vr = view.getBoundingClientRect();
            const y = byId.getBoundingClientRect().top - vr.top + view.scrollTop - lh;
            programScroll(() => {
              view.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
            });
          } else {
            byId.scrollIntoView({ behavior: "smooth", block: "start" });
          }
          flash(byId);
          return;
        }
        const hs = [...article.querySelectorAll<HTMLElement>(HSEC)];
        const h = hs.find((x) => x.id === want) ?? hs.find((x) => (x.textContent ?? "").trim() === want);
        if (h) {
          h.scrollIntoView({ behavior: "smooth", block: "start" });
          flash(h);
        } else s.toast(want ? t("reader.noHeading", { heading: clip(want) }) : t("reader.noHeadingBare"));
        return;
      }
      const sm = href.match(/^([A-Za-z][A-Za-z0-9+.-]*):/);
      const scheme = sm ? sm[1].toLowerCase() : null;
      if (scheme === null) {
        const clean = decodeSafe(href.split(/[?#]/)[0]);
        if (/\.(md|markdown|txt)$/i.test(clean) && !clean.startsWith("/")) {
          const cur = s.current();
          const baseDir = cur ? cur.meta.path.replace(/[\\/][^\\/]*$/, "") : "";
          const resolved = joinDocPath(baseDir, clean);
          if (resolved) {
            void s.openPath(resolved);
            return;
          }
        }
        s.toast(t("reader.linkUnsupported", { url: clip(href) }));
        return;
      }
      if (scheme === "http" || scheme === "https" || scheme === "mailto") {
        void openExternal(href);
        return;
      }
      // data: / javascript: / file: / 任意未知 scheme —— 一律拦截（SEC-03 白名单口径）
      s.toast(t("reader.linkBlocked", { url: scheme ?? "" }));
    }
  }

  onMount(() => {
    ui.registerArticle(article);
    ui.registerSectionNav({ dir: jumpSection, toTop });
    ui.registerSearchReveal((line, sec, text) => {
      const doc = curDoc;
      if (!doc || s.mode() === "edit") return;
      scrollToLine(Math.max(0, line - 1), doc, 0.25); // 源码行落在视口从上往下 1/4 处
      focusHitAtFraction(sec, text, 0.25);
    });
    s.providePositionSource(currentPosition);
    // 编辑⇄阅读同步桥（v1.2 一把尺）：视口顶的小数源码行号即交接值
    ui.registerViewBridge({
      topLine(): number | null {
        const doc = s.current();
        if (!doc || s.mode() === "edit") return null;
        return topLineOf(doc);
      },
      scrollTop(): number | null {
        return view ? view.scrollTop : null;
      },
    });
    registerAnchorCompensate(compensateDom);
    // 高度变化（排版/图片/字体）→ 锚点表失效重建；ResizeObserver 在 jsdom 缺席时静默（探针环境）
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        layoutEpoch++;
        scheduleLineNumbersSoon();
      });
      ro.observe(article);
    }
    // 排印/栏宽变更原位还原（方案 §4.4）：两帧延迟等 App 的 typeVars 落 DOM；还原值用变更前沿在的 lastTopLine
    createEffect(
      on(
        () => typeSig(),
        (sig, prev) => {
          if (prev === undefined || sig === prev || s.mode() !== "read") return;
          layoutEpoch++;
          const doc = s.current();
          if (!doc) return;
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              if (sameDoc(doc) && s.mode() === "read") scrollToLine(lastTopLine, doc);
            }),
          );
        },
      ),
    );
    view.addEventListener("scroll", onScroll, { passive: true });
    article.addEventListener("click", onArticleClick);
    // 就地编辑：共享铅笔跟随 + 右键菜单（仅阅读态；编辑态由 EditorPane 自己的菜单接管）
    view.addEventListener("pointermove", onReaderPointerMove);
    view.addEventListener("pointerleave", schedulePencilHide);
    article.addEventListener("contextmenu", onReaderContextMenu);
    const onReaderDocClick = (e: MouseEvent) => {
      if (readerCtx() && !(e.target as HTMLElement | null)?.closest?.(".reader-ctx")) closeReaderCtx();
    };
    const onReaderEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (ui.askReq()) return; // 询问框打开时交给全局弹层关闭链（Esc=取消询问）
      if (annoTip()) {
        e.preventDefault();
        e.stopPropagation();
        hideAnnoTip();
        return;
      }
      if (annoColorOpen()) {
        e.preventDefault();
        e.stopPropagation();
        setAnnoColorOpen(false);
        annoColorBtnEl?.focus({ preventScroll: true });
        return;
      }
      if (annoPop()) {
        e.preventDefault();
        e.stopPropagation();
        cancelAnnoPop();
        return;
      }
      if (readerCtx()) {
        e.preventDefault();
        e.stopPropagation();
        closeReaderCtx();
        return;
      }
      if (pencil?.classList.contains("on")) {
        e.preventDefault();
        e.stopPropagation();
        hidePencilNow();
      }
    };
    document.addEventListener("click", onReaderDocClick);
    document.addEventListener("keydown", onReaderEsc, true);
    // 书签：外部关闭 / 滚动收起 / 侧栏回跳桥
    const onAnnoSelHide = () => {
      hideAnnoTip();
    };
    const onAnnoOutside = (e: MouseEvent) => {
      if (!annoPop()) return;
      const tg = e.target as HTMLElement | null;
      if (tg?.closest?.(".anno-pop, .anno-color-strip, .anno-mark, .anno-tip")) return;
      cancelAnnoPop();
    };
    // 点击浮动颜色条之外的任何地方（包括编辑窗内的输入区）只收起颜色层，不关闭编辑窗。
    const onAnnoColorOutside = (e: MouseEvent) => {
      if (!annoColorOpen()) return;
      const tg = e.target as HTMLElement | null;
      if (tg?.closest?.(".anno-color-strip, .anno-color-flat")) return;
      setAnnoColorOpen(false);
    };
    const onAnnoResize = () => {
      hideAnnoTip();
      if (annoPop()) {
        sizeAnnoPop();
        positionAnnoPop();
        positionAnnoColorStrip();
      }
    };
    document.addEventListener("mousedown", onAnnoOutside);
    document.addEventListener("mousedown", onAnnoColorOutside);
    view.addEventListener("scroll", onAnnoSelHide);
    window.addEventListener("resize", onAnnoResize);
    let annoGotoToken = 0;
    ui.registerAnnoGoto((id) => {
      const token = ++annoGotoToken;
      const r = annoResolved().find((x) => x.bm.id === id);
      if (!r) return;
      const a = annoAnchorFor(r.line);
      if (!a) return;
      const findMark = () =>
        Array.from(article.querySelectorAll<HTMLElement>("mark.anno-hl")).find((m) => m.dataset.annoId === id) ?? null;
      /** 阅读位置滚定后再量锚点：与直接点击正文书签高亮使用同一锚点口径。 */
      const flashAndOpen = () => {
        if (token !== annoGotoToken) return;
        const mark = findMark();
        const line = annoAnchorFor(r.line);
        const target = mark ?? a.el;
        const rect = mark?.getBoundingClientRect() ?? line?.rect ?? a.el.getBoundingClientRect();
        target.classList.remove("flash");
        void target.offsetWidth;
        target.classList.add("flash");
        window.setTimeout(() => target.classList.remove("flash"), 1600);
        openAnnoPop([id], { ax: rect.left + rect.width / 2, ay: rect.bottom, mode: "sel" }, false);
      };
      const target = findMark() ?? a.el;
      const vr = view.getBoundingClientRect();
      const tr = target.getBoundingClientRect();
      // 文本完整可见：直接按当前高亮位置弹窗；否则先平滑滚动，等滚动稳定后再量位置。
      const fullyVisible = tr.top >= vr.top + 8 && tr.bottom <= vr.bottom - 8;
      if (fullyVisible) {
        flashAndOpen();
        return;
      }
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      let lastTop = view.scrollTop;
      let steadyFrames = 0;
      let frames = 0;
      const waitScroll = () => {
        if (token !== annoGotoToken) return;
        frames++;
        const top = view.scrollTop;
        if (Math.abs(top - lastTop) < 0.5) steadyFrames++;
        else steadyFrames = 0;
        lastTop = top;
        // 3 帧稳定≈滚动结束；长文档平滑滚动最多等约 2 秒。
        if (steadyFrames >= 3 || frames > 120) {
          flashAndOpen();
          return;
        }
        requestAnimationFrame(waitScroll);
      };
      requestAnimationFrame(waitScroll);
    });
    article.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && (e.target as HTMLElement).closest(".co-head")) {
        e.preventDefault();
        (e.target as HTMLElement).closest(".co-head")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      }
    });
    onCleanup(() => {
      view.removeEventListener("scroll", onScroll);
      article.removeEventListener("click", onArticleClick);
      view.removeEventListener("pointermove", onReaderPointerMove);
      view.removeEventListener("pointerleave", schedulePencilHide);
      article.removeEventListener("contextmenu", onReaderContextMenu);
      document.removeEventListener("click", onReaderDocClick);
      document.removeEventListener("keydown", onReaderEsc, true);
      document.removeEventListener("mousedown", onAnnoOutside);
      document.removeEventListener("mousedown", onAnnoColorOutside);
      view.removeEventListener("scroll", onAnnoSelHide);
      window.removeEventListener("resize", onAnnoResize);
      window.clearTimeout(annoTipTimer);
      ui.registerAnnoGoto(null);
      ui.setAnnoItems([]);
      window.clearTimeout(pencilHideTimer);
      if (moveRaf) cancelAnimationFrame(moveRaf);
      moveRaf = 0;
      movePending = null;
      cancelAnimationFrame(linenoRaf);
      window.clearTimeout(linenoTimer);
      ui.registerArticle(null);
      ui.registerSectionNav(null);
      ui.registerSearchReveal(null);
      ui.registerViewBridge(null);
      registerAnchorCompensate(null);
      ro?.disconnect();
    });
  });

  return (
    <>
      <div class="view" id="scroll-area" ref={view}>
        <div class="pgbar">
          <i style={{ width: (ui.readPct() * 100).toFixed(1) + "%" }} />
        </div>
        <article
          class="prose"
          data-testid="reader-article"
          ref={article}
          classList={{
            sans: !s.settings().serif,
            "density-compact": s.settings().tableDensity === "compact",
            "density-loose": s.settings().tableDensity === "loose",
          }}
        />
        {/* 共享铅笔：全页一支，pointermove 时定位到光标所在可视行（目标行取 data-line-start） */}
        <button
          type="button"
          class="read-pencil"
          ref={pencil}
          title={t("reader.ctx.edit")}
          aria-label={t("reader.ctx.edit")}
          onPointerEnter={cancelPencilHide}
          onPointerLeave={schedulePencilHide}
          onClick={onPencilClick}
        >
          <svg class="ico ico-14" aria-hidden="true">
            <use href="#i-edit" />
          </svg>
        </button>
      </div>
      <Show when={readerCtx()}>
        {(c) => (
          <div
            class="reader-ctx"
            role="menu"
            style={{ left: c().x + "px", top: c().y + "px" }}
            ref={(el) => {
              queueMicrotask(() => {
                const cur = readerCtx();
                if (!cur || !el) return;
                const w = el.offsetWidth,
                  h = el.offsetHeight;
                el.style.left = Math.max(8, Math.min(cur.x, window.innerWidth - w - 8)) + "px";
                el.style.top = Math.max(8, Math.min(cur.y, window.innerHeight - h - 8)) + "px";
                // 需求条目 8：菜单打开不默认选中任何项（不抢焦点），悬停才有背景高亮
              });
            }}
          >
            {/* 结构与视觉按原型 folio-inline-edit-prototype-standalone.html #reader-ctx 口径：
                编辑项行内右侧显目标行，编辑与复制/搜索之间一条分隔线 */}
            <button type="button" class="rc-item" role="menuitem" data-act="edit" onClick={ctxEdit}>
              <svg class="ico ico-14" aria-hidden="true">
                <use href="#i-edit" />
              </svg>
              <span class="rc-label">{t("reader.ctx.edit")}</span>
              <span class="rc-hint">{t("reader.lineLabel", { line: c().line + 1 })}</span>
            </button>
            <div class="rc-sep" role="separator" />
            <button
              type="button"
              class="rc-item"
              role="menuitem"
              data-act="bookmark"
              disabled={!c().bm}
              onClick={ctxAddBookmark}
            >
              <svg class="ico ico-14" aria-hidden="true">
                <use href="#i-bookmark" />
              </svg>
              <span class="rc-label">{t("reader.ctx.bookmark")}</span>
            </button>
            <button type="button" class="rc-item" role="menuitem" data-act="copy" disabled={!c().sel} onClick={ctxCopy}>
              <svg class="ico ico-14" aria-hidden="true">
                <use href="#i-copy" />
              </svg>
              <span class="rc-label">{t("reader.ctx.copy")}</span>
              <kbd>Ctrl C</kbd>
            </button>
            <button type="button" class="rc-item" role="menuitem" data-act="find" onClick={ctxFind}>
              <svg class="ico ico-14" aria-hidden="true">
                <use href="#i-search" />
              </svg>
              <span class="rc-label">{t("reader.ctx.find")}</span>
              <kbd>Ctrl F</kbd>
            </button>
            <div class="rc-sep" role="separator" />
            <button type="button" class="rc-item" role="menuitem" data-act="reveal" onClick={ctxReveal}>
              <svg class="ico ico-14" aria-hidden="true">
                <use href="#i-folder-open" />
              </svg>
              <span class="rc-label">{t("ctx.reveal")}</span>
            </button>
          </div>
        )}
      </Show>
      {/* 悬停卡（原型 .anno-tip）：顶部书签图标→选择文本→行号；正文只显示书签备注；
          指针可从旗标移入卡内不消失，点击进入编辑 */}
      <Show when={annoTip()}>
        {(tp) => {
          const bm = () => s.bookmarks().find((b) => b.id === tp().id);
          return (
            <div
              class="anno-tip"
              role="tooltip"
              style={{
                left: tp().ax + "px",
                top: tp().ay + "px",
                "--bm-color": annoColorOf(tp().id),
              }}
              ref={(el) => {
                queueMicrotask(() => {
                  const cur = annoTip();
                  if (!cur || !el) return;
                  const w = el.offsetWidth,
                    h = el.offsetHeight;
                  el.style.left = Math.max(8, Math.min(cur.ax - w - 13, window.innerWidth - w - 8)) + "px";
                  el.style.top = Math.max(8, Math.min(cur.ay - h / 2, window.innerHeight - h - 8)) + "px";
                });
              }}
              onPointerEnter={cancelAnnoTipHide}
              onPointerLeave={scheduleAnnoTipHide}
              onClick={() => {
                const cur = annoTip();
                if (!cur) return;
                hideAnnoTip();
                openAnnoPop([cur.id], { ax: cur.ax, ay: cur.ay, mode: "mark" }, false);
              }}
            >
              <div class="anno-tip-head">
                <span class="anno-tip-glyph">
                  <svg class="ico">
                    <use href="#i-bookmark" />
                  </svg>
                </span>
                <span class="anno-tip-sec">{annoQuoteOf(tp().id)}</span>
                <span class="anno-tip-line">{t("reader.lineLabel", { line: annoLineOf(tp().id) })}</span>
              </div>
              <div class="anno-tip-body">
                <div class="anno-tip-note" classList={{ "is-empty": !bm()?.note }}>
                  {bm()?.note || t("anno.tipEmpty")}
                </div>
              </div>
            </div>
          );
        }}
      </Show>
      {/* 编辑弹窗（原型轻量扁平版）：书签图标 + 章节/行号；输入区无边框透明；
          右下角垃圾桶/关闭/保存小图标；宽高随内容自适应并限制在窗口内 */}
      <Show when={annoPop()}>
        {(p2) => (
          <>
            <div
              class="anno-pop"
              classList={{ multi: p2().ids.length > 1 && !annoEditId() }}
              ref={(el) => {
                annoPopEl = el;
                queueMicrotask(() => {
                  sizeAnnoPop();
                  positionAnnoPop();
                  focusAnnoTa();
                });
              }}
              onKeyDown={(e) => {
                // 保存快捷键 Ctrl+Enter（Mac 上 Meta+Enter 同效）
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  e.stopPropagation();
                  saveAnnoPop();
                }
              }}
              style={{
                left: p2().ax + "px",
                top: p2().ay + "px",
                "--bm-color": bookmarkColorValue(annoDraftColor()),
              }}
            >
              <div class="anno-pop-head">
                <span
                  class="anno-pop-mode-icon"
                  role="img"
                  title={p2().isNew ? t("anno.newTitle") : t("anno.editTitle")}
                  aria-label={p2().isNew ? t("anno.newTitle") : t("anno.editTitle")}
                >
                  <svg class="ico">
                    <use href="#i-bookmark" />
                  </svg>
                </span>
                <Show
                  when={p2().ids.length > 1 && !annoEditId()}
                  fallback={
                    <>
                      <span class="anno-pop-sec">{annoQuoteOf(annoEditId())}</span>
                      <span class="anno-pop-line">
                        {t("reader.lineLabel", {
                          line: annoEditId() ? annoLineOf(annoEditId()!) : p2().ids[0] ? annoLineOf(p2().ids[0]) : 1,
                        })}
                      </span>
                    </>
                  }
                >
                  <span class="anno-pop-sec">
                    {t("reader.lineLabel", { line: p2().ids[0] ? annoLineOf(p2().ids[0]) : 1 })}
                  </span>
                  <span class="sp" />
                  <span class="bm-count">{t("anno.count", { n: p2().ids.length })}</span>
                </Show>
              </div>
              <Show when={p2().ids.length > 1 && !annoEditId()}>
                <div class="bm-list">
                  <For each={p2().ids}>
                    {(id, i) => (
                      <button
                        type="button"
                        class="bm-row"
                        style={{ "--bm-color": annoColorOf(id) }}
                        onClick={() => pickAnnoFromList(id)}
                      >
                        <span class="bm-idx">{i() + 1}</span>
                        <span class="bm-quote">{annoQuoteOf(id) || t("anno.markTitle")}</span>
                        <span class="bm-note">{s.bookmarks().find((b) => b.id === id)?.note ?? ""}</span>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={p2().ids.length === 1 || annoEditId()}>
                <textarea
                  ref={(el) => {
                    annoTaEl = el;
                  }}
                  placeholder={t("anno.notePlaceholder")}
                  value={annoNote()}
                  onInput={(e) => {
                    setAnnoNote(e.currentTarget.value);
                    requestAnimationFrame(() => {
                      sizeAnnoPop();
                      positionAnnoPop();
                      positionAnnoColorStrip();
                    });
                  }}
                />
                <div class="anno-pop-actions">
                  <button
                    class="anno-color-flat"
                    type="button"
                    ref={(el) => {
                      annoColorBtnEl = el;
                    }}
                    title={`${t("anno.color.change")}：${t(bookmarkColorLabelKey(annoDraftColor()))}`}
                    aria-label={`${t("anno.color.label")}：${t(bookmarkColorLabelKey(annoDraftColor()))}`}
                    aria-haspopup="listbox"
                    aria-expanded={annoColorOpen()}
                    onClick={toggleAnnoColorMenu}
                  >
                    <i class="anno-color-dot" />
                    <svg class="ico">
                      <use href="#i-chev-r" />
                    </svg>
                  </button>
                  <span class="sp" />
                  <Show when={!p2().isNew}>
                    <button
                      class="anno-icon-btn anno-del"
                      type="button"
                      title={t("anno.delete")}
                      aria-label={t("anno.delete")}
                      onClick={deleteAnnoNow}
                    >
                      <svg class="ico">
                        <use href="#i-trash" />
                      </svg>
                    </button>
                  </Show>
                  <button
                    class="anno-icon-btn"
                    type="button"
                    title={t("anno.cancel")}
                    aria-label={t("anno.cancel")}
                    onClick={cancelAnnoPop}
                  >
                    <svg class="ico">
                      <use href="#i-x" />
                    </svg>
                  </button>
                  <button
                    class="anno-icon-btn anno-save"
                    type="button"
                    title={t("anno.save")}
                    aria-label={t("anno.save")}
                    onClick={saveAnnoPop}
                  >
                    <svg class="ico">
                      <use href="#i-save" />
                    </svg>
                  </button>
                </div>
              </Show>
            </div>
            {/* 颜色选择器是编辑窗的兄弟节点：position:fixed 横条，绝不参与编辑窗宽高计算 */}
            <Show when={annoColorOpen() && (p2().ids.length === 1 || annoEditId())}>
              <div
                class="anno-color-strip"
                role="listbox"
                aria-label={t("anno.color.label")}
                ref={(el) => {
                  annoColorStripEl = el;
                  positionAnnoColorStrip();
                }}
                onKeyDown={(e) => {
                  const opts = [...e.currentTarget.querySelectorAll<HTMLElement>(".anno-color-option")];
                  const idx = opts.indexOf(document.activeElement as HTMLElement);
                  let next = -1;
                  if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (idx + 1) % opts.length;
                  else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (idx - 1 + opts.length) % opts.length;
                  else if (e.key === "Home") next = 0;
                  else if (e.key === "End") next = opts.length - 1;
                  if (next >= 0) {
                    e.preventDefault();
                    opts[next]?.focus();
                  }
                }}
              >
                <For each={BOOKMARK_COLOR_OPTIONS}>
                  {(item) => (
                    <button
                      type="button"
                      class="anno-color-option"
                      classList={{ on: annoDraftColor() === item.id }}
                      role="option"
                      aria-selected={annoDraftColor() === item.id}
                      title={t(item.labelKey)}
                      aria-label={t(item.labelKey)}
                      style={{ "--bm-color": bookmarkColorValue(item.id) }}
                      onClick={() => chooseAnnoColor(item.id)}
                    >
                      <i />
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </>
        )}
      </Show>
    </>
  );
}
