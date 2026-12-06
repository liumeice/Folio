/* 命令面板（FR-6）：输入即搜（防抖 200ms，首字符立即）、文档→§ 分组、
 * 标题命中=分组头即结果行、Enter/F3 循环、跳转先退出编辑（v1 P0-3）。 */
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { api } from "../lib/api";
import { locale, t, tp } from "../lib/i18n";
import { formatNumber } from "../lib/i18n/format";
import { buildLibTree, type DirNode } from "../lib/libtree";
import { escapeHtml, renderSnippet } from "../lib/md";
import { useStore } from "../lib/store";
import type { DocMeta, SearchHit } from "../lib/types";
import * as ui from "../lib/ui";

const SEARCH_HIT_LIMIT = 200; // 当前文档 / 选中文件的逐行结果上限
const LIB_FILE_LIMIT = 500; // 全库概览的文件上限（每个文件一条，不受大文件命中数挤占）
const [query, setQuery] = createSignal("");
const [hits, setHits] = createSignal<SearchHit[]>([]); // 全库概览：每个命中文件一条（count=文件总次数）
const [fileHits, setFileHits] = createSignal<SearchHit[]>([]); // 全库模式选中文件的逐行命中
const [fileLoading, setFileLoading] = createSignal(false);
const [libraryQuery, setLibraryQuery] = createSignal(""); // 左树概览对应的查询词
const [selectedDoc, setSelectedDoc] = createSignal<number | null>(null); // 全库模式左树选中的文档
const [sel, setSel] = createSignal(-1); // -1 = 不默认选中任何结果；首次 ↑/↓ 才落选
// 空闲状态跟随范围（untrack：语言 effect 只跟 locale，不因切范围把结果状态刷回 idle）
const idleStatus = () => t(untrack(ui.searchScope) === "library" ? "sr.scope.idleAll" : "sr.scope.idle");
const [status, setStatus] = createSignal(idleStatus());
let inputEl!: HTMLInputElement;
let debTimer: number | undefined;
/** 请求序号守卫（P2-5）：快速输入时旧查询晚到不得覆盖新结果 */
let querySeq = 0;
/** 选中文件的逐行搜索序号：切文件/换词时旧响应不得覆盖新结果 */
let fileSeq = 0;

type SearchTreeRow =
  | { kind: "dir"; key: string; name: string; depth: number }
  | { kind: "file"; doc: DocMeta; depth: number };

/** 搜索左树：全部目录展开；buildLibTree 已按 UI 语言的自然序排好目录与文件 */
function flattenSearchTree(nodes: DirNode[]): SearchTreeRow[] {
  const out: SearchTreeRow[] = [];
  const walk = (n: DirNode) => {
    out.push({ kind: "dir", key: n.key, name: n.name, depth: n.depth });
    for (const c of n.dirs) walk(c);
    for (const f of n.files) out.push({ kind: "file", doc: f, depth: n.depth + 1 });
  };
  for (const n of nodes) walk(n);
  return out;
}

function firstFileId(rows: SearchTreeRow[]): number | null {
  return rows.find((r) => r.kind === "file")?.doc.id ?? null;
}

/** 选中的文件：优先保留仍有命中的旧选择；否则当前文档（有命中/在树里）；再退第一个命中文件或树首文件 */
function pickSearchDoc(
  rows: SearchTreeRow[],
  hitsList: SearchHit[],
  currentId: number | null,
  keepId: number | null,
): number | null {
  const ids = new Set(rows.filter((r) => r.kind === "file").map((r) => r.doc.id));
  const hitIds = new Set(hitsList.map((h) => h.docId));
  if (keepId != null && ids.has(keepId) && (!hitsList.length || hitIds.has(keepId))) return keepId;
  if (hitsList.length) {
    if (currentId != null && hitIds.has(currentId) && ids.has(currentId)) return currentId;
    return hitsList.find((h) => ids.has(h.docId))?.docId ?? null;
  }
  if (keepId != null && ids.has(keepId)) return keepId;
  if (currentId != null && ids.has(currentId)) return currentId;
  return firstFileId(rows);
}

export default function SearchPalette() {
  const s = useStore();
  // 全库双栏：左树只列本次查询有命中的文件；无关键词/无命中时保持空白（双栏框架仍在）
  const matchedDocs = createMemo(() => {
    const ids = new Set(hits().map((h) => h.docId));
    return s.docs().filter((d) => ids.has(d.id));
  });
  const treeRows = createMemo(() => flattenSearchTree(buildLibTree(s.roots(), matchedDocs())));
  const docCounts = createMemo(() => {
    const m = new Map<number, number>();
    for (const h of hits()) m.set(h.docId, (m.get(h.docId) ?? 0) + h.count);
    return m;
  });
  // 右侧只渲染左树选中文件的逐行命中；单文档范围直接用全部命中。
  // 全库概览的 hits 只负责文件/计数，不能拿来当结果列表（大文件会把其余文件挤掉）。
  const visibleHits = createMemo(() => {
    if (ui.searchScope() !== "library") return hits();
    return fileHits();
  });
  // 结果序号=累计出现次数起点（与底部命中条 7 / 80 同一套计数）
  const hitSeqStarts = createMemo(() => {
    let seq = 1;
    return visibleHits().map((h) => {
      const start = seq;
      seq += Math.max(1, h.count || 1);
      return start;
    });
  });
  createEffect(() => {
    if (!ui.searchOpen() || ui.searchScope() !== "library") return;
    const rows = treeRows();
    const cur = selectedDoc();
    const inTree = cur != null && rows.some((r) => r.kind === "file" && r.doc.id === cur);
    if (!inTree) setSelectedDoc(pickSearchDoc(rows, hits(), s.current()?.meta.id ?? null, null));
  });
  // 全库模式：左树概览只到文件级；选中文件后再按 Current 范围取该文件的完整逐行结果
  createEffect(() => {
    const open = ui.searchOpen();
    const scope = ui.searchScope();
    const text = query().trim();
    const overview = libraryQuery();
    const id = selectedDoc();
    if (!open || scope !== "library" || !text || text !== overview || id == null) {
      fileSeq++; // 作废在途请求，避免旧文件结果晚到
      setFileHits([]);
      setFileLoading(false);
      return;
    }
    loadFileHits(id, text);
  });

  createEffect(() => {
    if (!ui.searchOpen()) return;
    // 从底部命中条返回（或命中条仍在时再次打开）→ 选中项对齐当前命中；否则不预选
    if (!untrack(() => syncSelFromHit(false))) setSel(-1);
    requestAnimationFrame(() => {
      inputEl.focus();
      inputEl.select();
    });
  });
  // 对话框保持打开时按 F3 / Enter 切命中 → 结果选中行跟随命中条当前处
  createEffect(() => {
    if (!ui.searchOpen()) return;
    ui.hitIdx();
    if (!ui.hitNavVisible()) return;
    fileHits(); // 全库：等选中文件的逐行结果到位后再同步选中行
    untrack(() => syncSelFromHit(true));
  });
  // 阅读窗「搜索文中」：打开时消费一次预填词（空串不处理）
  createEffect(() => {
    if (!ui.searchOpen()) return;
    const seed = ui.searchSeed();
    if (!seed) return;
    ui.setSearchSeed("");
    onInput(seed);
  });
  // 语言切换后结果状态回到 idle，不残留旧语言字符串（多语言设计 §2.4-3）
  createEffect(() => {
    locale();
    setStatus(idleStatus());
  });

  function runQuery(text: string) {
    const seq = ++querySeq;
    if (!text.trim()) {
      setHits([]);
      setSel(-1);
      setLibraryQuery("");
      if (ui.searchScope() === "library") {
        setSelectedDoc(pickSearchDoc(treeRows(), [], s.current()?.meta.id ?? null, selectedDoc()));
      }
      setStatus(idleStatus());
      return;
    }
    const scope = ui.searchScope();
    // 当前文档：只有「眼前正文 ≠ 磁盘」时才随请求传 src（编辑缓冲 / 未保存打勾）。
    // 干净阅读态不传——Rust 读盘走 OS 缓存，省下一次整篇 IPC 序列化（大文档收益明显）。
    const src =
      scope === "current" && (s.mode() === "edit" || s.dirty())
        ? s.mode() === "edit"
          ? (ui.getEditorBridge()?.docText() ?? s.draftSrc())
          : (s.displayDoc()?.src ?? null)
        : null;
    void (async () => {
      try {
        const r = await api.search({
          text,
          scope,
          docId: scope === "current" ? (s.current()?.meta.id ?? 0) : null,
          limit: scope === "library" ? LIB_FILE_LIMIT : SEARCH_HIT_LIMIT,
          src,
        });
        if (seq !== querySeq) return; // 旧请求：结果作废，不覆盖新查询
        setHits(r);
        setSel(-1);
        if (scope === "library") {
          setSelectedDoc(pickSearchDoc(treeRows(), r, s.current()?.meta.id ?? null, selectedDoc()));
          setLibraryQuery(text); // 文件级概览就绪 → 触发选中文件的逐行加载
        } else {
          setSelectedDoc(null);
          setLibraryQuery("");
        }
        const total = r.reduce((a, h) => a + h.count, 0);
        // UI-11：状态文案不许说谎——当前文档是现算不是 FTS；达上限时明示截断
        const engine = scope === "library" ? t("sr.scope.all") : t("sr.scope.current");
        const capped =
          scope === "library"
            ? r.length >= LIB_FILE_LIMIT
              ? t("sr.status.cappedFiles", { limit: formatNumber(LIB_FILE_LIMIT) })
              : ""
            : r.length >= SEARCH_HIT_LIMIT
              ? t("sr.status.capped")
              : "";
        setStatus(tp("sr.status.matches", total, { count: formatNumber(total), scope: engine, capped }));
      } catch (e) {
        if (seq !== querySeq) return;
        setStatus(t("sr.searchFailed") + String(e));
      }
    })();
  }

  // FR-6.1：清空/首个字符立即查询，后续 200ms 防抖（防击键风暴稀释 P95）
  let hadNonEmpty = false;
  function onInput(v: string) {
    setQuery(v);
    window.clearTimeout(debTimer);
    if (!v.trim()) {
      hadNonEmpty = false;
      runQuery(v);
      return;
    }
    if (!hadNonEmpty) {
      hadNonEmpty = true;
      runQuery(v);
      return;
    }
    debTimer = window.setTimeout(() => runQuery(v), 200);
  }
  createEffect(() => {
    if (!ui.searchOpen()) {
      hadNonEmpty = false;
      window.clearTimeout(debTimer);
    }
  });
  onCleanup(() => window.clearTimeout(debTimer));

  function closeSearch() {
    inputEl.blur(); // 关闭后把焦点还给阅读区，↑/↓ 才能切命中而不是继续操作隐藏的结果列表
    ui.setSearchOpen(false);
    ui.clearHits();
  }
  function selectDoc(id: number) {
    if (selectedDoc() === id) return;
    setSelectedDoc(id);
    setSel(-1);
    requestAnimationFrame(() => inputEl.focus()); // 点完文件还能继续输入筛选词
  }

  async function jump(i: number) {
    const h = visibleHits()[i];
    if (!h) return;
    if (s.mode() === "edit") {
      if (s.dirty()) await s.save(t("sr.toast.savedBeforeJump"));
      else s.toggleEdit();
    }
    inputEl.blur(); // 跳转后对话框收起：焦点回到阅读区，↑/↓ 直接切命中
    ui.setSearchOpen(false);
    ui.clearHits();
    const q = query().trim();
    if (s.current()?.meta.id === h.docId) {
      ui.highlightAll(q);
      ui.revealSearchHit(h.line, h.secAnchor, h.sec || null); // 按源码行精确落位
      s.revealOutline(h.secAnchor); // 搜索命中=主动跳转：硬展开目标章节的祖先链
      s.pushHist({ docId: h.docId, path: h.docPath, sec: h.secAnchor, secText: h.sec || null, top: null, ratio: null });
    } else {
      ui.setPendingHighlight(q, { sec: h.secAnchor, text: h.sec || null, line: h.line });
      await s.openPath(h.docPath);
      s.revealOutline(h.secAnchor);
    }
  }

  function onKey(ev: KeyboardEvent) {
    // UI-03：只吞自己消费的键。此前对**所有**按键 stopPropagation，
    // 搜索框里的 Ctrl+S/Ctrl+F 到不了全局处理，可能漏给浏览器默认行为（弹"保存网页"）。
    const handled = ev.key === "Escape" || ev.key === "ArrowDown" || ev.key === "ArrowUp" || ev.key === "Enter";
    if (!handled) return;
    ev.stopPropagation();
    if (ev.key === "Escape") {
      closeSearch();
      return;
    }
    const n = visibleHits().length;
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      if (n) setSel(sel() < 0 ? 0 : (sel() + 1) % n);
      scrollSel();
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      if (n) setSel(sel() < 0 ? n - 1 : (sel() - 1 + n) % n);
      scrollSel();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (sel() >= 0) void jump(sel());
    }
  }
  function scrollSel() {
    requestAnimationFrame(() => {
      document.querySelector("#search-results .sel")?.scrollIntoView({ block: "nearest" });
    });
  }
  /** 命中条当前出现次数 → 覆盖该次数的结果行；找不到返回 false */
  function syncSelFromHit(scroll: boolean) {
    if (!ui.hitNavVisible()) return false;
    // 全库模式：命中条只对当前打开的文档有意义；左树选了别的文件时不做跨文件错配
    if (ui.searchScope() === "library" && selectedDoc() !== s.current()?.meta.id) return false;
    const occ = ui.hitIdx() + 1;
    const idx = visibleHits().findIndex((h, i) => {
      const start = hitSeqStarts()[i];
      return occ >= start && occ < start + Math.max(1, h.count || 1);
    });
    if (idx < 0) return false;
    setSel(idx);
    if (scroll) scrollSel();
    return true;
  }
  /** 全库模式选中文件的完整逐行命中（Current 范围按 docId 现查，不受概览配额影响） */
  function loadFileHits(id: number, text: string) {
    const seq = ++fileSeq;
    setFileHits([]);
    setFileLoading(true);
    void (async () => {
      try {
        const r = await api.search({ text, scope: "current", docId: id, limit: SEARCH_HIT_LIMIT });
        if (seq === fileSeq) setFileHits(r);
      } catch {
        if (seq === fileSeq) setFileHits([]);
      } finally {
        if (seq === fileSeq) setFileLoading(false);
      }
    })();
  }

  // 范围切换：纯文字分段（与书签色筛选同口径），点当前段不重复检索
  function setScope(next: "current" | "library") {
    if (ui.searchScope() === next) return;
    ui.setSearchScope(next);
    fileSeq++;
    setHits([]);
    setFileHits([]);
    setFileLoading(false);
    setLibraryQuery("");
    setSel(-1);
    if (next === "library") {
      setSelectedDoc(pickSearchDoc(treeRows(), [], s.current()?.meta.id ?? null, selectedDoc()));
    } else {
      setSelectedDoc(null);
    }
    if (query()) runQuery(query());
    else setStatus(idleStatus());
  }

  return (
    <div
      class={"overlay" + (ui.searchOpen() ? " open" : "")}
      id="search-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeSearch();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        closeSearch();
      }}
    >
      <div class="pal" classList={{ lib: ui.searchScope() === "library" }}>
        <div class="pal-in">
          <svg class="ico">
            <use href="#i-search" />
          </svg>
          <input
            id="search-input"
            ref={inputEl}
            spellcheck="false"
            autocomplete="off"
            placeholder={ui.searchScope() === "library" ? t("sr.placeholder.all") : t("sr.placeholder.current")}
            value={query()}
            onInput={(e) => onInput(e.currentTarget.value)}
            onKeyDown={onKey}
          />
          <div class="pal-scope" role="group" aria-label={t("sr.scope.group")}>
            <button
              type="button"
              classList={{ on: ui.searchScope() === "current" }}
              aria-pressed={ui.searchScope() === "current"}
              title={t("sr.scope.currentTitle")}
              onClick={() => setScope("current")}
            >
              {t("sr.scope.current")}
            </button>
            <button
              type="button"
              classList={{ on: ui.searchScope() === "library" }}
              aria-pressed={ui.searchScope() === "library"}
              title={t("sr.scope.allTitle")}
              onClick={() => setScope("library")}
            >
              {t("sr.scope.all")}
            </button>
          </div>
          <button
            type="button"
            class="pal-x"
            title={t("sr.closeTitle")}
            aria-label={t("sr.closeTitle")}
            onClick={closeSearch}
          >
            <svg class="ico">
              <use href="#i-x" />
            </svg>
          </button>
        </div>
        <div class="sr-body" classList={{ "tree-on": ui.searchScope() === "library" }}>
          <div
            class="sr-tree"
            id="search-tree"
            hidden={ui.searchScope() !== "library"}
            role="group"
            aria-label={t("sr.fileTree")}
          >
            <For each={treeRows()}>
              {(r) =>
                r.kind === "dir" ? (
                  <div class="tfold" style={{ "padding-left": `${10 + r.depth * 12}px` }}>
                    <svg class="ico">
                      <use href="#i-folder-open" />
                    </svg>
                    <span class="tname">{r.name}</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    class="tfile"
                    classList={{ on: selectedDoc() === r.doc.id }}
                    style={{ "padding-left": `${10 + r.depth * 12}px` }}
                    title={r.doc.fileName}
                    aria-pressed={selectedDoc() === r.doc.id}
                    onClick={() => selectDoc(r.doc.id)}
                  >
                    <svg class="ico">
                      <use href="#i-file-text" />
                    </svg>
                    <span class="tname">{r.doc.fileName}</span>
                    <Show when={(docCounts().get(r.doc.id) ?? 0) > 0}>
                      <span class="tcnt">{formatNumber(docCounts().get(r.doc.id) ?? 0)}</span>
                    </Show>
                  </button>
                )
              }
            </For>
          </div>
          <div class="pal-list" id="search-results">
            <Show when={!query().trim()}>
              <div class="sr-empty">
                {t("sr.empty.scope", {
                  scope: ui.searchScope() === "library" ? t("sr.empty.scopeAll") : t("sr.empty.scopeCurrent"),
                })}
                <br />
                {t("sr.empty.hint")}
              </div>
            </Show>
            <Show
              when={
                query().trim() &&
                !visibleHits().length &&
                !fileLoading() &&
                (ui.searchScope() !== "library" || query().trim() === libraryQuery())
              }
            >
              <div class="sr-empty">{t("sr.noResults", { query: escapeHtml(query().trim()) })}</div>
            </Show>
            <Show when={ui.searchScope() === "library" && query().trim() && fileLoading()}>
              <div class="sr-empty">{t("sr.loadingFile")}</div>
            </Show>
            <For each={visibleHits()}>
              {(h, i) => (
                <div class="hit" classList={{ sel: i() === sel() }} onClick={() => void jump(i())}>
                  <span class="hidx">{formatNumber(hitSeqStarts()[i()])}</span>
                  <div class="hx" innerHTML={renderSnippet(h.snippet)} />
                  <span class="hmeta">
                    {t("sr.line", { line: h.line })}
                    <Show when={h.count > 1}>
                      {" · "}
                      {tp("sr.count", h.count, { count: formatNumber(h.count) })}
                    </Show>
                  </span>
                </div>
              )}
            </For>
            <Show when={ui.searchScope() === "library" && fileHits().length >= SEARCH_HIT_LIMIT}>
              <div class="sr-empty">{t("sr.fileCapped", { limit: formatNumber(SEARCH_HIT_LIMIT) })}</div>
            </Show>
          </div>
        </div>
        <div class="pal-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> {t("sr.footer.select")}
          </span>
          <span>
            <kbd>Enter</kbd> {t("sr.footer.go")}
          </span>
          <span>
            <kbd>F3</kbd> {t("sr.footer.cycle")}
          </span>
          <span>
            <kbd>Esc</kbd> {t("sr.footer.close")}
          </span>
          <span class="sp" />
          <span>{status()}</span>
        </div>
      </div>
    </div>
  );
}
