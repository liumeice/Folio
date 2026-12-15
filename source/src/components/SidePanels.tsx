import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { confirmBox, pickAndOpen, pickFolderAndScan, renameFile, renameFolder } from "../lib/actions";
import { api } from "../lib/api";
import {
  BOOKMARK_COLOR_OPTIONS,
  type BookmarkColorFilter,
  bookmarkColorLabelKey,
  bookmarkColorValue,
  bookmarkMatchesFilter,
} from "../lib/bookmarkColors";
import { encLabel } from "../lib/encoding";
import { baseNameLen } from "../lib/filename";
import { t, tp } from "../lib/i18n";
import { dayKind, formatNumber, formatPercent } from "../lib/i18n/format";
import {
  allDirKeys,
  buildLibTree,
  type DirNode,
  flattenAll,
  isDirOpen,
  leafName,
  revealKeys,
  rootOf,
  type TreeRow,
} from "../lib/libtree";
import { stripOwBlockIdText } from "../lib/obsidian";
import { allOutlineFoldKeys, ancestorChain, buildOutlineTree, flattenOutline } from "../lib/oltree";
import { type SideView, useStore } from "../lib/store";
import { runWindow } from "../lib/translation/runwindow";
import type { DocMeta, RecentDoc, RecentReport } from "../lib/types";
import * as ui from "../lib/ui";
import { countWords } from "../lib/wordcount";

/* 今天/昨天走译文，更早仍显示 MM-DD；分组判定用 dayKind（本地零点差，CON-12 口径），
 * 不再比较中文字面量，语言切换后由渲染期的 t() 追踪 locale 自动更新。 */
function dayLabel(mtime: number): string {
  const d = new Date(mtime * 1000);
  const kind = dayKind(mtime * 1000);
  if (kind === "today") return t("date.today");
  if (kind === "yesterday") return t("date.yesterday");
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 历史行的右侧标签：今天给时刻，昨天给「昨天」，更早给日期 */
function recentLabel(openedAt: number): string {
  const d = new Date(openedAt * 1000);
  if (dayKind(openedAt * 1000) !== "today") return dayLabel(openedAt);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function Rail() {
  const s = useStore();
  const toggle = (v: Exclude<SideView, null>) => s.setSide(s.side() === v ? "outline" : v);
  return (
    <div class="rail">
      {/* 打开文件快捷钮（2026-11-16 增，需求方指定放文档库上方、图标与「文件→打开文档…」菜单项一致）：瞬时动作，不保持选中态 */}
      <button title={t("rail.openFile")} onClick={() => void pickAndOpen(s)}>
        <svg class="ico ico-20">
          <use href="#i-open-file" />
        </svg>
      </button>
      <button title={t("rail.folder")} classList={{ on: s.side() === "library" }} onClick={() => toggle("library")}>
        <svg class="ico ico-20">
          <use href="#i-open-folder" />
        </svg>
      </button>
      <button title={t("rail.recents")} classList={{ on: s.side() === "recents" }} onClick={() => toggle("recents")}>
        <svg class="ico ico-20">
          <use href="#i-recent" />
        </svg>
      </button>
      <button title={t("rail.outline")} classList={{ on: s.side() === "outline" }} onClick={() => s.setSide("outline")}>
        <svg class="ico ico-20">
          <use href="#i-outline" />
        </svg>
      </button>
      <button
        title={t("rail.bookmarks")}
        classList={{ on: s.side() === "bookmarks" }}
        onClick={() => toggle("bookmarks")}
      >
        <svg class="ico ico-20">
          <use href="#i-bookmark" />
        </svg>
      </button>
      {/* 2026-11-16：rail 底部 ⚙ 与 ⊕ 搜索钮都已撤——搜索入口=标题栏钮 / Ctrl+F / 「文档」菜单 */}
    </div>
  );
}

export function LibraryPanel() {
  const s = useStore();
  const [q, setQ] = createSignal("");
  /** 展开状态在 ui 层（跨面板切换保留）；这里只是别名 */
  const dirState = ui.libExpand;
  const kw = createMemo(() => q().trim().toLowerCase());
  /** 文档库成员 = 「打开文件夹…」扫进来的条目；内置文档不算（它们只在「最近打开」出现） */
  const libDocs = createMemo(() => s.docs().filter((d) => d.inLibrary && !d.builtin));
  const filtered = createMemo(() => {
    const k = kw();
    const docs = [...libDocs()];
    return k ? docs.filter((d) => (d.fileName + " " + d.dir + " " + d.path).toLowerCase().includes(k)) : docs;
  });
  const pinnedList = createMemo(() => filtered().filter((d) => d.pinned));
  /** 正在读的文档所在目录链：默认展开，否则收起后当前文档在树里隐身 */
  const revealNow = createMemo(() => revealKeys(s.current()?.meta.dir, s.roots()));
  /** 软展开（ui.libSoftOpen）与当前链的并集：曾经 reveal 过的目录切走后不塌，
   *  否则旧分支收起会抽走树高、把滚动位置夹回顶部（与目录树 libSoftOpen 同口径）。 */
  const reveal = createMemo(() => {
    const chain = revealNow();
    const soft = ui.libSoftOpen();
    if (!chain.size) return soft;
    const out = new Set(soft);
    for (const k of chain) out.add(k);
    return out;
  });
  createEffect(() => {
    const chain = revealNow();
    if (chain.size) ui.softOpenLibrary(chain);
  });
  /* 点击树内文件只切换文档，树本身不该滚动（2026-12-13 二次反馈：v1.1.4 仍偶发跳顶）。
   * 软展开已消除「旧分支塌陷、树高缩短」这个根因；这里再按点击瞬间的 scrollTop 显式锚定，
   * 兜住行列表整批重建时 WebView2 滚动锚定/触摸板惯性把位置夹走的时序问题。
   * 用户在等待打开期间自己滚轮/拖滚动条/按键滚动则不回填（不跟用户抢滚动）。 */
  let bodyEl: HTMLDivElement | undefined;
  let openSeq = 0;
  let rowAnchorSeq = 0;
  onCleanup(() => {
    if (bodyEl) ui.unbindLibScrollHost(bodyEl);
    bodyEl = undefined;
  });
  /** 行列表整批重建（展开/收起、全部展开）后的下一帧回填点击瞬间位置。
   *  只在用户随后自己滚动时放弃；点击本身不算“用户在滚”。 */
  function anchorRowRebuild(top: number) {
    const el = bodyEl;
    if (!el || top <= 0) return;
    const seq = ++rowAnchorSeq;
    let userMoved = false;
    const mark = () => {
      userMoved = true;
    };
    el.addEventListener("wheel", mark, { passive: true, once: true });
    el.addEventListener("touchmove", mark, { passive: true, once: true });
    el.addEventListener("pointerdown", mark, { once: true });
    el.addEventListener("keydown", mark, { once: true });
    requestAnimationFrame(() => {
      el.removeEventListener("wheel", mark);
      el.removeEventListener("touchmove", mark);
      el.removeEventListener("pointerdown", mark);
      el.removeEventListener("keydown", mark);
      if (seq !== rowAnchorSeq || userMoved || !bodyEl) return;
      if (bodyEl.scrollTop !== top) bodyEl.scrollTop = top;
      ui.rememberLibScroll(curRoot(), bodyEl.scrollTop); // 读回实际值：内容变短时按浏览器的夹取结果记
    });
  }
  function openFromTree(d: DocMeta) {
    const seq = ++openSeq;
    const el = bodyEl;
    const top = el?.scrollTop ?? 0;
    // 点击瞬间的位置就是用户位置：即使后续打开失败/被夹走，下一次重建也从这里恢复
    ui.rememberLibScroll(curRoot(), top);
    if (!el || top <= 0) {
      void s.openMeta(d);
      return;
    }
    let userMoved = false;
    const mark = () => {
      userMoved = true;
    };
    el.addEventListener("wheel", mark, { passive: true, once: true });
    el.addEventListener("touchmove", mark, { passive: true, once: true });
    el.addEventListener("pointerdown", mark, { once: true });
    el.addEventListener("keydown", mark, { once: true });
    void s.openMeta(d).then(() => {
      // 行列表重建后的布局/滚动锚定要到下一帧才稳定，rAF 里回填不会让用户看到中间态
      requestAnimationFrame(() => {
        el.removeEventListener("wheel", mark);
        el.removeEventListener("touchmove", mark);
        el.removeEventListener("pointerdown", mark);
        el.removeEventListener("keydown", mark);
        if (seq !== openSeq || userMoved || !bodyEl) return;
        if (bodyEl.scrollTop !== top) bodyEl.scrollTop = top;
        ui.rememberLibScroll(curRoot(), bodyEl.scrollTop); // 读回实际值（内容变短时可能被夹）
      });
    });
  }
  /** 树本身（"全部展开/全部收起"与行序列共用）；筛选词非空时不画树 */
  const tree = createMemo(() =>
    buildLibTree(
      s.roots(),
      filtered().filter((d) => !d.pinned),
    ),
  );
  /** 有筛选词→平铺命中（附路径提示）；没有→目录树 */
  const rows = createMemo<TreeRow[]>(() => {
    if (kw())
      return filtered()
        .filter((d) => !d.pinned)
        .map((doc) => ({ kind: "file", doc, depth: 0 }));
    return flattenAll(tree(), dirState(), reveal());
  });
  /* 目录树虚拟化：行高固定 27px；只渲染视口附近的行，其余用上下占位撑滚动条。
   * 万级文件全展开时不再一次创建上万个 DOM 行。 */
  const LIB_ROW_PITCH = 27;
  const LIB_OVERSCAN = 8;
  let treeWrapEl: HTMLDivElement | undefined;
  const [treeView, setTreeView] = createSignal({ top: 0, height: 0 });
  function measureTreeView() {
    const body = bodyEl;
    const wrap = treeWrapEl;
    if (!body || !wrap) return;
    const offset = wrap.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    setTreeView({ top: body.scrollTop - offset, height: body.clientHeight });
  }
  onMount(() => {
    requestAnimationFrame(measureTreeView);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measureTreeView());
    if (ro && bodyEl) ro.observe(bodyEl);
    onCleanup(() => ro?.disconnect());
  });
  createEffect(() => {
    rows();
    requestAnimationFrame(measureTreeView);
  });
  const visibleTreeRows = createMemo(() => {
    const all = rows();
    // 小树直接全量渲染（≤200 行，保持既有行为/E2E 可定位性）；大树才窗口化。
    if (all.length <= 200) return { first: 0, last: all.length, padTop: 0, padBottom: 0, rows: all };
    const view = treeView();
    const win = runWindow(all.length, view.top, view.height, 0, LIB_ROW_PITCH, LIB_OVERSCAN);
    return { ...win, rows: all.slice(win.first, win.last) };
  });
  function toggleDir(key: string, openNow: boolean) {
    const top = bodyEl?.scrollTop ?? 0;
    ui.setLibExpand((prev) => new Map(prev).set(key, !openNow));
    anchorRowRebuild(top);
  }
  /** 批量展开/收起：整批写显式记录，不留"跟随默认"的暧昧 */
  function setAll(open: boolean) {
    const top = bodyEl?.scrollTop ?? 0;
    ui.setLibExpand(new Map(allDirKeys(tree()).map((k) => [k, open])));
    anchorRowRebuild(top);
  }
  /** chip 代表"眼前这一个库"，所以刷新也只刷这一个 */
  async function rescanOne(r: string) {
    ui.holdLibScroll(); // 重扫后的行重建与通知不改变用户当前浏览位置
    try {
      const rep = await api.scanFolder(r);
      s.toast(
        t("side.library.rescanResult", {
          name: leafName(r),
          inserted: formatNumber(rep.inserted),
          updated: formatNumber(rep.updated),
          unchanged: formatNumber(rep.unchanged),
          removed: formatNumber(rep.removed),
        }) +
          (rep.skipped ? t("side.library.rescanSkipped", { count: formatNumber(rep.skipped) }) : "") +
          (rep.truncated ? t("side.library.rescanTruncated", { count: formatNumber(rep.truncated) }) : ""),
      );
      void s.refreshDocs();
    } catch (e) {
      s.toast(t("side.library.rescanFailed") + String(e)); // UI-15：旧版裸 await，失败无声无息
    } finally {
      ui.finishLibScrollHold();
    }
  }
  /** 当前库 = 正在读那篇文档所属的库根；没开文档（或文档不在任何库内）时退到第一个。
   *  多个库不靠"N 个"标签表达——树里每个库根本身就是一个顶层节点。 */
  const curRoot = createMemo(() => {
    const rs = s.roots();
    if (!rs.length) return null;
    const dir = s.current()?.meta.dir;
    return (dir ? rs.find((r) => rootOf(dir, [r]) !== null) : undefined) ?? rs[0];
  });
  const underCur = createMemo(() => {
    const r = curRoot();
    return r ? libDocs().filter((d) => rootOf(d.dir, [r]) !== null).length : 0;
  });
  /** 把树滚回指定位置（内容变短时由浏览器夹到新的最大值） */
  function restoreLibScroll(root: string | null, top: number) {
    requestAnimationFrame(() => {
      if (!bodyEl || curRoot() !== root) return;
      bodyEl.scrollTop = Math.min(top, Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight));
    });
  }
  /* 所有树行重建（docs/roots/current/软展开变化）后，回到用户最后一次主动滚动的位置。
   * 用户正在滚动（wheel/触摸/拖滚动条/键盘）时不干预；行重建本身、扫描夹取、
   * 翻译登记后的 refreshDocs 都不会覆盖这个位置。 */
  createEffect(() => {
    s.docs();
    s.roots();
    s.current();
    ui.libSoftOpen();
    requestAnimationFrame(() => {
      if (!bodyEl || ui.libScrollScrolling()) return;
      const root = curRoot();
      const top = ui.libScrollFor(root);
      if (top == null) return;
      const max = Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight);
      const y = Math.min(top, max);
      if (Math.abs(bodyEl.scrollTop - y) > 1) bodyEl.scrollTop = y;
    });
  });
  /* 同库重新打开/重扫：scanBusy 退场时再回填一次（覆盖原生选择框期间被夹走的情况）；
   * 面板重挂载时该 effect 也会跑一次，恢复切侧栏前的位置。 */
  createEffect(() => {
    if (ui.scanBusy()) return;
    const root = curRoot();
    const top = ui.libScrollFor(root);
    if (top != null) restoreLibScroll(root, top);
  });
  /* 「打开文件夹」选择框结束后的显式回填：取消选择也会走到这里，
   * 不依赖期间是否发生 refreshDocs（选择框抢焦点本身可能把树滚回顶部）。 */
  createEffect(() => {
    const n = ui.libScrollRestoreReq();
    if (!n) return;
    requestAnimationFrame(() => {
      if (!bodyEl) return;
      const root = curRoot();
      const top = ui.takeLibScrollRestore(root);
      if (top != null) restoreLibScroll(root, top);
    });
  });
  async function closeLibrary() {
    const r = curRoot();
    if (!r) {
      await pickFolderAndScan(s);
      return;
    } // 没有库时这个位置就是「打开文件夹…」
    const extra =
      s.roots().length > 1
        ? tp("side.library.closeOtherRoots", s.roots().length - 1, { count: formatNumber(s.roots().length - 1) })
        : "";
    // 应用内询问框（§8.6）：白话文案 + 新旧信息分行；取消/Esc/遮罩 = 零副作用
    const ok = await ui.ask({
      icon: "i-x",
      title: t("side.library.closeFolderTitle"),
      sub: t("side.library.closeSub"),
      rows: [
        [t("side.library.closeRowFolder"), r],
        [t("side.library.closeRowDocs"), tp("side.library.docCount", underCur(), { count: formatNumber(underCur()) })],
      ],
      note: t("side.library.closeNote", { extra }),
      ok: t("side.library.closeFolderTitle"),
    });
    if (!ok) return;
    let n: number;
    try {
      n = await api.removeRoot(r);
    } catch (e) {
      s.toast(t("side.library.closeFailed") + String(e));
      return;
    } // UI-15
    await s.refreshDocs();
    s.toast(
      n
        ? t("side.library.closedWithCount", { name: leafName(r), count: formatNumber(n) })
        : t("side.library.closed", { name: leafName(r) }),
    );
  }
  return (
    <>
      <div class="side-head">
        <div class="side-title">
          {t("side.library.title")}
          <span class="sp" />
          <span class="act" id="lib-expand" title={t("side.library.expandAll")} onClick={() => setAll(true)}>
            <svg class="ico ico-12">
              <use href="#i-chev-d" />
            </svg>
          </span>
          <span class="act" id="lib-collapse" title={t("side.library.collapseAll")} onClick={() => setAll(false)}>
            <svg class="ico ico-12">
              <use href="#i-chev-u" />
            </svg>
          </span>
        </div>
        {/* chip = 当前这一个库：只显示路径，刷新与关闭都在框内；点路径打开库根管理器（多库切换/添加/关闭） */}
        <Show
          keyed
          when={curRoot()}
          fallback={
            <div class="root-chip none" title={t("side.library.pickHint")} onClick={() => void pickFolderAndScan(s)}>
              <span class="ri">
                <svg class="ico ico-14">
                  <use href="#i-folder" />
                </svg>
              </span>
              <span class="rp ellip">{t("side.library.noFolderChip")}</span>
            </div>
          }
        >
          {(path: string) => (
            <div
              class="root-chip"
              id="lib-root-chip"
              title={path + "\n" + t("side.library.currentFolder")}
              onClick={() => void pickFolderAndScan(s)}
            >
              <span class="ri">
                <svg class="ico ico-14">
                  <use href="#i-folder-open" />
                </svg>
              </span>
              <span class="rp ellip">{path}</span>
              <span
                class="ract"
                id="lib-rescan"
                title={t("side.library.rescan")}
                onClick={(e) => {
                  e.stopPropagation();
                  void rescanOne(path);
                }}
              >
                <svg class="ico ico-12">
                  <use href="#i-refresh" />
                </svg>
              </span>
              <span
                class="ract"
                id="lib-close"
                title={t("side.library.closeFolder", { count: formatNumber(underCur()) })}
                onClick={(e) => {
                  e.stopPropagation();
                  void closeLibrary();
                }}
              >
                <svg class="ico ico-12">
                  <use href="#i-x" />
                </svg>
              </span>
            </div>
          )}
        </Show>
        <div class="searchf">
          <svg class="ico ico-14">
            <use href="#i-search" />
          </svg>
          <input
            id="lib-search"
            placeholder={t("side.library.filter")}
            spellcheck="false"
            style={{ flex: "1", "min-width": "0", "font-size": "12.5px", color: "var(--text)" }}
            value={q()}
            onInput={(e) => setQ(e.currentTarget.value)}
          />
          <Show when={q()}>
            <span
              class="iconbtn"
              style={{ width: "22px", height: "22px" }}
              title={t("common.action.clear")}
              onClick={() => setQ("")}
            >
              <svg class="ico ico-12">
                <use href="#i-x" />
              </svg>
            </span>
          </Show>
        </div>
      </div>
      <div
        class="side-body"
        ref={(el) => {
          bodyEl = el;
          ui.bindLibScrollHost(el, curRoot);
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          const root = curRoot();
          measureTreeView();
          // 对话框/重扫回填后的短时护栏：焦点延迟归还、扫描后布局重建等非用户滚动
          // 一律拉回快照位置；用户真正滚动前 wheel/触摸/按键会先清掉护栏。
          const guard = ui.libScrollGuardFor(root);
          if (guard != null) {
            const max = Math.max(0, el.scrollHeight - el.clientHeight);
            const y = Math.min(guard, max);
            if (Math.abs(el.scrollTop - y) > 1) el.scrollTop = y;
            return;
          }
          // 只有用户主动滚动产生的 scroll 才更新“用户位置”；
          // 行重建/夹取造成的 scroll 不覆盖，否则会记住被夹到的 0。
          if (!ui.libScrollUserActive()) return;
          ui.rememberLibScroll(root, el.scrollTop);
          ui.extendLibScrollUserWindow(); // 连续滚动/惯性期间续窗（不清选择框前快照）
        }}
        onWheel={() => ui.markLibScrollUserScroll()}
        onTouchMove={() => ui.markLibScrollUserScroll()}
        onPointerDown={(e) => {
          // 只有事件目标就是滚动容器（滚动条）才算滚动开始；点行/按钮不干扰快照与护栏
          if (e.target === e.currentTarget) ui.markLibScrollUserScroll();
        }}
        onKeyDown={(e) => {
          if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key))
            ui.markLibScrollUserScroll();
        }}
      >
        <Show when={filtered().length === 0}>
          <div class="ol-empty">
            {kw() ? (
              t("side.library.emptyFilter", { query: kw() })
            ) : (
              <>
                {s.roots().length ? t("side.library.emptyNoDocs") : t("side.library.emptyNoFolder")}
                <br />
                <button class="btn primary" style={{ "margin-top": "6px" }} onClick={() => void pickFolderAndScan(s)}>
                  {t("side.library.openFolder")}
                </button>
                <br />
                <span style={{ "font-size": "11.5px" }}>{t("side.library.standaloneNote")}</span>
              </>
            )}
          </div>
        </Show>
        <Show when={pinnedList().length > 0}>
          <div class="sec-h">
            {t("side.library.pinned")}
            <span class="sp" />
          </div>
          <For each={pinnedList()}>{(d) => <LibItem d={d} showPath={!!kw()} onOpen={openFromTree} />}</For>
        </Show>
        <div ref={(el) => (treeWrapEl = el)}>
          <Show when={visibleTreeRows().padTop > 0}>
            <div style={{ height: `${visibleTreeRows().padTop}px` }} aria-hidden="true" />
          </Show>
          <For each={visibleTreeRows().rows}>
            {(row) =>
              row.kind === "dir" ? (
                <DirRow
                  node={row.node}
                  open={isDirOpen(row.node, dirState(), reveal())}
                  onToggle={() => toggleDir(row.node.key, isDirOpen(row.node, dirState(), reveal()))}
                />
              ) : (
                <LibItem d={row.doc} depth={row.depth} showPath={!!kw()} onOpen={openFromTree} />
              )
            }
          </For>
          <Show when={visibleTreeRows().padBottom > 0}>
            <div style={{ height: `${visibleTreeRows().padBottom}px` }} aria-hidden="true" />
          </Show>
        </div>
      </div>
      <div class="side-foot">
        <span class="dot-ok" />
        <span>{t("side.library.storage")}</span>
        <span class="sp" />
        <span>
          {libDocs().length
            ? tp("side.library.count", libDocs().length, { count: formatNumber(libDocs().length) })
            : t("side.library.countNone")}
        </span>
      </div>
    </>
  );
}

/** 库列表行。depth 只用于缩进（筛选态为 0），showPath 在平铺态补出所在目录。 */
/* 目录树「重命名」就地编辑框（《Folio-目录树文件重命名方案》§4.4 + 增强 2026-11-20）：
 * 文件默认选中主文件名（扩展名不选，打字换名不换型），文件夹整名选中；
 * Enter 提交、**点击别处失焦也提交**（需求方增强 3：不用必须回车），Esc 显式取消；
 * 校验失败/写盘被拒：顶部 toast 说明原因并保持在编辑态（不抢回焦点——用户可能已去别处，
 * 想改回来点一下该行即可，行在编辑态不响应打开）。
 * 两道闸门：settling=提交异步进行中（防 Enter 与紧随的 blur 双触发）；
 * escCancel=Esc 收起引发的卸载 blur 不当提交。 */
function RenameBox(props: { kind: "file" | "dir"; initial: string; onSubmit: (name: string) => Promise<boolean> }) {
  let el: HTMLInputElement | undefined;
  let settling = false;
  let escCancel = false;
  const commit = async () => {
    if (settling || escCancel) return;
    settling = true;
    const ok = await props.onSubmit(el?.value ?? "");
    if (ok) ui.setRenaming(null);
    else settling = false; // 保持在编辑态，输入不丢
  };
  onMount(() => {
    if (!el) return;
    el.value = props.initial;
    el.focus();
    el.setSelectionRange(0, props.kind === "file" ? baseNameLen(props.initial) : props.initial.length);
  });
  return (
    <input
      ref={(node) => {
        el = node;
      }}
      class="rename-input"
      spellcheck={false}
      title={t("side.rename.tip")}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onDblClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          void commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          escCancel = true;
          ui.setRenaming(null);
        } else e.stopPropagation(); // 方向键等输入框内动作不外洐给全局快捷键（UI-01 口径）
      }}
      onBlur={() => {
        void commit();
      }}
    />
  );
}

function LibItem(props: { d: DocMeta; depth?: number; showPath?: boolean; onOpen?: (d: DocMeta) => void }) {
  const s = useStore();
  const on = () => s.current()?.meta.id === props.d.id;
  const editing = () => {
    const r = ui.renaming();
    return !!r && r.kind === "file" && r.path === props.d.path;
  };
  /* 点行/回车走同一入口：文档库面板传入 openFromTree（锚定树滚动），最近打开等复用默认打开 */
  const open = () => {
    if (props.onOpen) props.onOpen(props.d);
    else void s.openMeta(props.d);
  };
  return (
    <div
      class="tf"
      classList={{ on: on() }}
      tabindex={0}
      title={props.d.path}
      style={{ "padding-left": 6 + (props.depth ?? 0) * 13 + "px" }}
      onClick={() => {
        if (!editing()) open();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        ui.setCtxMenu({ kind: "doc", from: "library", x: e.clientX, y: e.clientY, meta: props.d });
      }}
      onKeyDown={(e) => {
        if (editing()) return; // 重命名编辑态里方向键/回车归输入框（Esc 由 RenameBox 就地处理）
        if (e.key === "F2") {
          // 增强 2：行聚焦态 F2 = 就地重命名（资源管理器口径）
          e.preventDefault();
          e.stopPropagation();
          ui.setRenaming({ kind: "file", path: props.d.path });
          return;
        }
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      }}
    >
      <svg class="ico ico-14" style={{ color: on() ? "var(--accent)" : "var(--text-3)" }}>
        <use href="#i-md" />
      </svg>
      <Show when={editing()} fallback={<span class="nm">{props.d.fileName}</span>}>
        <RenameBox kind="file" initial={props.d.fileName} onSubmit={(n) => renameFile(s, props.d, n)} />
      </Show>
      <Show when={props.showPath && props.d.dir}>
        <span class="src-dir ellip">{leafName(props.d.dir)}</span>
      </Show>
      <Show when={props.d.builtin}>
        <span class="badge">{t("side.badge.builtin")}</span>
      </Show>
      <span class="mt">{dayLabel(props.d.mtime)}</span>
    </div>
  );
}

/** 目录行：点击展开/收起，右侧是含子目录的总数；右键/F2 走文件夹重命名（增强 1，2026-11-20） */
function DirRow(props: { node: DirNode; open: boolean; onToggle: () => void }) {
  const s = useStore();
  const editing = () => {
    const r = ui.renaming();
    return !!r && r.kind === "dir" && r.path === props.node.key;
  };
  return (
    <div
      class={"tf dir" + (props.node.depth === 0 ? " root" : "")}
      style={{ "padding-left": 6 + props.node.depth * 13 + "px" }}
      title={props.node.key}
      tabindex={0}
      onClick={() => {
        if (!editing()) props.onToggle();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        ui.setCtxMenu({ kind: "dir", x: e.clientX, y: e.clientY, path: props.node.key });
      }}
      onKeyDown={(e) => {
        if (editing()) return;
        if (e.key === "F2") {
          e.preventDefault();
          e.stopPropagation();
          ui.setRenaming({ kind: "dir", path: props.node.key });
          return;
        }
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          props.onToggle();
        }
      }}
    >
      <svg class="ico ico-14 chev">
        <use href={props.open ? "#i-folder-open" : "#i-folder"} />
      </svg>
      <Show when={editing()} fallback={<span class="nm">{props.node.name}</span>}>
        <RenameBox kind="dir" initial={props.node.name} onSubmit={(n) => renameFolder(s, props.node.key, n)} />
      </Show>
      <span class="mt">{props.node.count}</span>
    </div>
  );
}

/* ══════════════ 最近打开（v3：独立面板 = 打开历史，与库无关）══════════════ */

export function RecentsPanel() {
  const s = useStore();
  const [q, setQ] = createSignal("");
  const kw = createMemo(() => q().trim().toLowerCase());
  const items = createMemo(() => {
    const k = kw();
    const list = s.recents();
    return k
      ? list.filter((r) => (r.meta.fileName + " " + r.meta.dir + " " + r.meta.path).toLowerCase().includes(k))
      : list;
  });
  /** 按「今天 / 昨天 / MM-DD」分组；列表已按时间倒序，所以相邻同组直接并档 */
  const groups = createMemo(() => {
    const out: { label: string; items: RecentDoc[] }[] = [];
    for (const r of items()) {
      const label = dayLabel(r.openedAt);
      const last = out[out.length - 1];
      if (last && last.label === label) last.items.push(r);
      else out.push({ label, items: [r] });
    }
    return out;
  });
  async function clearAll() {
    const ok = await confirmBox(t("side.recents.clearAsk"), t("side.recents.clearTitle"));
    if (!ok) return;
    // UI-15：清空失败必须有声——旧版裸 await，命令排队/异常时静默无反应，看起来像"没清掉"
    let rep: RecentReport;
    try {
      rep = await api.clearRecents();
    } catch (e) {
      s.toast(t("side.recents.clearFailed") + String(e));
      return;
    }
    await s.refreshDocs();
    s.toast(
      rep.pruned
        ? t("side.recents.clearedPruned", { count: formatNumber(rep.cleared), pruned: formatNumber(rep.pruned) })
        : t("side.recents.cleared", { count: formatNumber(rep.cleared) }),
    );
  }
  return (
    <>
      <div class="side-head">
        <div class="side-title">
          {t("side.recents.title")}
          <span class="sp" />
          <span id="rec-clear" class="sec-act" title={t("side.recents.clearTip")} onClick={() => void clearAll()}>
            <svg class="ico ico-12">
              <use href="#i-trash" />
            </svg>
          </span>
          <span
            id="rec-add"
            title={t("rail.openFile")}
            style={{ cursor: "pointer", display: "inline-grid" }}
            onClick={() => void pickAndOpen(s)}
          >
            <svg class="ico ico-14" style={{ color: "var(--text-3)" }}>
              <use href="#i-plus" />
            </svg>
          </span>
        </div>
        <div class="searchf">
          <svg class="ico ico-14">
            <use href="#i-search" />
          </svg>
          <input
            id="rec-search"
            placeholder={t("side.recents.filter")}
            spellcheck="false"
            style={{ flex: "1", "min-width": "0", "font-size": "12.5px", color: "var(--text)" }}
            value={q()}
            onInput={(e) => setQ(e.currentTarget.value)}
          />
          <Show when={q()}>
            <span
              class="iconbtn"
              style={{ width: "22px", height: "22px" }}
              title={t("common.action.clear")}
              onClick={() => setQ("")}
            >
              <svg class="ico ico-12">
                <use href="#i-x" />
              </svg>
            </span>
          </Show>
        </div>
      </div>
      <div class="side-body">
        <Show when={items().length === 0}>
          <div class="ol-empty">
            {t("side.recents.empty")}
            <br />
            {t("side.recents.emptyHint")}
          </div>
        </Show>
        <For each={groups()}>
          {(g) => (
            <>
              <div class="sec-h">
                {g.label}
                <span class="sp" />
              </div>
              <For each={g.items}>{(r) => <RecentItem r={r} />}</For>
            </>
          )}
        </For>
      </div>
      <div class="side-foot">
        <span>{t("side.recents.history")}</span>
        <span class="sp" />
        <span>{tp("side.recents.entries", s.recents().length, { count: formatNumber(s.recents().length) })}</span>
      </div>
    </>
  );
}

function RecentItem(props: { r: RecentDoc }) {
  const s = useStore();
  const d = () => props.r.meta;
  const on = () => s.current()?.meta.id === d().id;
  async function remove(e: MouseEvent) {
    e.stopPropagation();
    try {
      const purged = await api.removeRecent(d().id);
      await s.refreshDocs();
      s.toast(purged ? t("side.recents.removedPruned") : t("side.recents.removed"));
    } catch (err) {
      s.toast(t("side.recents.removeFailed") + String(err)); // UI-15：失败必须有声
    }
  }
  return (
    <div
      class="tf rec"
      classList={{ on: on() }}
      tabindex={0}
      title={d().path}
      onClick={() => void s.openMeta(d())}
      onContextMenu={(e) => {
        e.preventDefault();
        ui.setCtxMenu({ kind: "doc", from: "recents", x: e.clientX, y: e.clientY, meta: d() });
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          void s.openMeta(d());
        }
      }}
    >
      <svg class="ico ico-14" style={{ color: on() ? "var(--accent)" : "var(--text-3)" }}>
        <use href="#i-md" />
      </svg>
      <span class="nm">{d().fileName}</span>
      {/* 需求方 2026-11-17：历史行不显示上级文件夹小字；时间右移贴住关闭按钮留位 */}
      <Show when={d().inLibrary}>
        <span class="badge">{t("side.badge.folder")}</span>
      </Show>
      <Show when={d().builtin}>
        <span class="badge">{t("side.badge.builtin")}</span>
      </Show>
      <span class="mt">{recentLabel(props.r.openedAt)}</span>
      <span class="iconbtn row-x" title={t("side.recents.remove")} onClick={(e) => void remove(e)}>
        <svg class="ico ico-12">
          <use href="#i-x" />
        </svg>
      </span>
    </div>
  );
}

/** 书签面板（方案 2026-11-30，交互与卡片样式按原型）：当前文档书签列表；
 *  数据源是 Reader 解析后的 ui.annoItems（含 ok/moved/dead 状态）；点击经 gotoAnno 回跳。 */
export function BookmarksPanel() {
  const s = useStore();
  const items = () => ui.annoItems();
  const [query, setQuery] = createSignal("");
  const [color, setColor] = createSignal<BookmarkColorFilter>("all");
  const colorFilters = [{ id: "all" as const, labelKey: "anno.color.all" as const }, ...BOOKMARK_COLOR_OPTIONS];
  const filtered = createMemo(() =>
    items().filter((it) => bookmarkMatchesFilter(it, color(), query(), (c) => t(bookmarkColorLabelKey(c)))),
  );
  const alive = createMemo(() => filtered().filter((x) => x.state !== "dead"));
  const dead = createMemo(() => filtered().filter((x) => x.state === "dead"));
  return (
    <>
      <div class="side-head anno-filter-head">
        <div class="side-title">
          {t("side.bookmarks.title")}
          <span class="sp" />
          <span class="anno-count">{String(filtered().length)}</span>
        </div>
        <label class="anno-search">
          <svg class="ico ico-12">
            <use href="#i-search" />
          </svg>
          <input
            type="search"
            value={query()}
            placeholder={t("anno.searchPlaceholder")}
            onInput={(e) => setQuery(e.currentTarget.value)}
            spellcheck={false}
          />
        </label>
        <div class="anno-color-filters" role="group" aria-label={t("anno.color.label")}>
          <For each={colorFilters}>
            {(item) => (
              <button
                type="button"
                classList={{ on: color() === item.id }}
                class={item.id === "all" ? "all" : "swatch"}
                style={item.id === "all" ? undefined : { "--bm-color": bookmarkColorValue(item.id) }}
                title={t(item.labelKey)}
                aria-label={t(item.labelKey)}
                aria-pressed={color() === item.id}
                onClick={() => setColor(item.id)}
              >
                <Show when={item.id === "all"} fallback={<i />}>
                  {t("anno.color.all")}
                </Show>
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="side-body">
        <Show
          when={items().length > 0}
          fallback={
            <div class="anno-empty">
              {t("anno.empty")}
              <br />
              {t("anno.emptyHint")}
            </div>
          }
        >
          <Show when={filtered().length > 0} fallback={<div class="anno-empty">{t("anno.emptyFilter")}</div>}>
            <div id="anno-list">
              <For each={alive()}>
                {(it) => (
                  <div
                    class="anno-card"
                    style={{ "--bm-color": bookmarkColorValue(it.color) }}
                    role="button"
                    tabindex="0"
                    title={t("anno.gotoHint")}
                    onClick={() => ui.gotoAnno(it.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        ui.gotoAnno(it.id);
                      }
                    }}
                  >
                    <div class="anno-card-head">
                      <span class="anno-sec">{it.quote || t("anno.markTitle")}</span>
                      <span class="anno-acts">
                        <button
                          class="anno-act"
                          type="button"
                          title={t("anno.delete")}
                          onClick={(e) => {
                            e.stopPropagation();
                            s.removeBookmark(it.id);
                            s.toast(t("anno.deleted"));
                          }}
                        >
                          <svg class="ico ico-12">
                            <use href="#i-x" />
                          </svg>
                        </button>
                      </span>
                    </div>
                    <Show when={it.note}>
                      <div class="anno-note">{it.note}</div>
                    </Show>
                    <div class="anno-meta">
                      <Show when={it.section}>
                        <span class="anno-meta-sec">{it.section}</span>
                        <span class="sep">·</span>
                      </Show>
                      <span class="anno-meta-line">{t("reader.lineLabel", { line: it.line })}</span>
                      {it.state === "moved" ? <span>· {t("anno.moved")}</span> : null}
                    </div>
                  </div>
                )}
              </For>
              <Show when={dead().length > 0}>
                <div class="anno-sep-title">{t("anno.dead")}</div>
                <For each={dead()}>
                  {(it) => (
                    <div class="anno-card dead" style={{ "--bm-color": bookmarkColorValue(it.color) }}>
                      <div class="anno-card-head">
                        <span class="anno-sec">{it.quote || t("anno.markTitle")}</span>
                        <span class="anno-acts">
                          <button
                            class="anno-act"
                            type="button"
                            title={t("anno.delete")}
                            onClick={() => {
                              s.removeBookmark(it.id);
                              s.toast(t("anno.deleted"));
                            }}
                          >
                            <svg class="ico ico-12">
                              <use href="#i-x" />
                            </svg>
                          </button>
                        </span>
                      </div>
                      <div class="anno-meta">
                        <Show when={it.section}>
                          <span class="anno-meta-sec">{it.section}</span>
                          <span class="sep">·</span>
                        </Show>
                        <span class="anno-meta-line">{t("reader.lineLabel", { line: it.line })}</span>
                      </div>
                    </div>
                  )}
                </For>
              </Show>
            </div>
          </Show>
        </Show>
      </div>
      <div class="side-foot">{t("anno.foot")}</div>
    </>
  );
}

export function OutlinePanel() {
  const s = useStore();
  let body!: HTMLDivElement;
  const tree = createMemo(() => buildOutlineTree(s.displayDoc()?.outline ?? []));
  const rows = createMemo(() => flattenOutline(tree(), ui.olExpand()));
  const foldKeys = createMemo(() => allOutlineFoldKeys(tree()));

  /* 当前节落在收起的子树里时，高亮显示在最近可见的上级条目上
   * （否则当前行不渲染，用户看不到焦点在哪）。主动跳转会硬展开目标分支，
   * 此时最近可见祖先就是目标本身；被动滚动只切换高亮，不展开。 */
  const shownActive = createMemo(() => {
    const sec = s.activeSec();
    if (sec == null) return null;
    const visible = new Set(rows().map((r) => r.node.item.sec));
    if (visible.has(sec)) return sec;
    const chain = ancestorChain(tree(), sec);
    if (!chain) return null;
    for (let i = chain.length - 1; i >= 0; i--) {
      if (visible.has(chain[i])) return chain[i];
    }
    return null;
  });

  /* 主动跳转的一次性定位（2026-11-18 需求修正）：把目标行直接滚入大纲视口。
   * 被动滚动只切换 active 高亮，不滚面板、不展开分支——避免滚动时逐项跟随/来回滚。
   * 硬展开由 store.revealOutline 在跳转时完成；这里等行渲染后量几何。 */
  createEffect(() => {
    const req = ui.olScrollTo();
    if (!req) return;
    const sec = req.sec;
    ui.setOlScrollTo(null); // 一次性消费：面板重挂载时不重放旧跳转
    requestAnimationFrame(() => {
      const row = body?.querySelector<HTMLElement>(`.ol-row[data-ol-sec="${sec}"]`);
      if (!row) return;
      // 只有焦点本来就在大纲里时才把键盘焦点移到目标条目；阅读区触发跳转不抢焦点
      const fromOutline = !!(document.activeElement as HTMLElement | null)?.closest?.(".out-body");
      const box = body.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      const pad = 12;
      if (r.top < box.top + pad) body.scrollTop -= box.top + pad - r.top;
      else if (r.bottom > box.bottom - pad) body.scrollTop += r.bottom - (box.bottom - pad);
      if (fromOutline) row.querySelector<HTMLElement>(".ol-text")?.focus({ preventScroll: true });
    });
  });

  function focusText(sec: number) {
    body?.querySelector<HTMLElement>(`.ol-row[data-ol-sec="${sec}"] .ol-text`)?.focus();
  }

  function toggle(sec: number, open: boolean) {
    ui.setOutlineOpen(sec, !open);
    queueMicrotask(() => focusText(sec)); // 重排后 DOM 可能重建，焦点留在原行
  }

  /* FR-12：↑↓ 移动，← 收起 / 回父级，→ 展开 / 进首个子项，Enter/Space 跳转 */
  function onKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (!el.closest(".ol-text")) return;
    const row = el.closest<HTMLElement>(".ol-row");
    if (!row) return;
    // 只吞自己消费的键：Home / Enter 在全局还有「回顶部」「命中下一处」语义，
    // 大纲内的同名键必须先截住，否则会串台（Ctrl+S 等其余键照常冒泡）。
    // Solid 的 keydown 走 document 委托，stopPropagation 挡不住同节点上的全局监听，
    // 必须用 stopImmediatePropagation（CLAUDE.md「Solid 事件委托」同款坑）。
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Enter", " ", "Home", "End"].includes(e.key)) return;
    e.stopImmediatePropagation();
    const sec = Number(row.dataset.olSec);
    const all = [...body.querySelectorAll<HTMLElement>(".ol-row")];
    const idx = all.indexOf(row);
    const expanded = row.getAttribute("aria-expanded");
    const focusAt = (n: number) => all[n]?.querySelector<HTMLElement>(".ol-text")?.focus();
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        focusAt(Math.min(idx + 1, all.length - 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        focusAt(Math.max(idx - 1, 0));
        break;
      case "ArrowRight":
        e.preventDefault();
        if (expanded === "false") toggle(sec, false);
        else focusAt(idx + 1); // 已展开 → 进第一个子项
        break;
      case "ArrowLeft": {
        e.preventDefault();
        if (expanded === "true") toggle(sec, true);
        else {
          const parent = ancestorChain(tree(), sec)?.at(-1);
          if (parent != null) focusText(parent);
        }
        break;
      }
      case "Enter":
      case " ":
        e.preventDefault();
        s.requestAnchor(sec, true);
        break;
      case "Home":
        e.preventDefault();
        focusAt(0);
        break;
      case "End":
        e.preventDefault();
        focusAt(all.length - 1);
        break;
    }
  }

  return (
    <>
      <div class="out-head">
        {t("side.outline.title")}
        <span class="sp" />
        <span style={{ "font-family": "var(--font-mono)", "font-size": "10.5px" }}>
          {tp("side.outline.count", s.displayDoc()?.outline.length ?? 0, {
            count: formatNumber(s.displayDoc()?.outline.length ?? 0),
          })}
        </span>
        <button
          class="head-btn"
          title={t("side.outline.expandAll")}
          aria-label={t("side.outline.expandAll")}
          onClick={() => ui.setAllOutlineOpen(foldKeys(), true)}
        >
          <svg class="ico">
            <use href="#i-ol-expand" />
          </svg>
        </button>
        <button
          class="head-btn"
          title={t("side.outline.collapseAll")}
          aria-label={t("side.outline.collapseAll")}
          onClick={() => ui.setAllOutlineOpen(foldKeys(), false)}
        >
          <svg class="ico">
            <use href="#i-ol-collapse" />
          </svg>
        </button>
      </div>
      <div class="out-body" ref={body} role="tree" aria-label={t("side.outline.docOutline")} onKeyDown={onKey}>
        <Show
          when={s.displayDoc()?.outline.length}
          fallback={
            <div class="ol-empty">
              {t("side.outline.empty1")}
              <br />
              {t("side.outline.empty2")}
            </div>
          }
        >
          <For each={rows()}>
            {(r) => {
              const it = r.node.item;
              const label = () => (s.settings().obsidianSyntax ? stripOwBlockIdText(it.text) : it.text);
              const active = () => shownActive() === it.sec;
              return (
                <div
                  class="ol-row"
                  classList={{ on: active(), d2: r.depth === 2, d3: r.depth >= 3 }}
                  data-ol-sec={it.sec}
                  data-line={it.line}
                  role="treeitem"
                  aria-level={r.depth + 1}
                  aria-selected={active()}
                  aria-expanded={r.hasKids ? r.open : undefined}
                  style={{ "padding-left": `${4 + r.depth * 18}px` }}
                >
                  <Show when={r.hasKids} fallback={<span class="ol-chev-sp" />}>
                    <button
                      type="button"
                      class="ol-chev"
                      classList={{ open: r.open }}
                      tabIndex={-1}
                      title={r.open ? t("side.outline.collapse") : t("side.outline.expand")}
                      aria-label={r.open ? t("side.outline.collapse") : t("side.outline.expand")}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(it.sec, r.open);
                      }}
                    >
                      <svg class="ico">
                        <use href="#i-chev-r" />
                      </svg>
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="ol-text"
                    title={"h" + it.level + " · " + label()}
                    onClick={() => s.requestAnchor(it.sec, true)}
                  >
                    {label()}
                  </button>
                </div>
              );
            }}
          </For>
        </Show>
      </div>
    </>
  );
}

export function PaneBar() {
  const s = useStore();
  return (
    <div class="pane-bar">
      <button class="tbtn" disabled={s.histIdx() <= 0} title={t("side.status.back")} onClick={() => void s.back()}>
        <svg class="ico ico-14">
          <use href="#i-arrow-left" />
        </svg>
      </button>
      <button
        class="tbtn"
        disabled={s.histIdx() >= s.histLen() - 1}
        title={t("side.status.forward")}
        onClick={() => void s.forward()}
      >
        <svg class="ico ico-14">
          <use href="#i-arrow-right" />
        </svg>
      </button>
      <span class="divv" />
      <button class="tbtn" title={t("side.status.prev")} onClick={() => ui.navSection(-1)}>
        <svg class="ico ico-14">
          <use href="#i-chev-u" />
        </svg>
      </button>
      <button class="tbtn" title={t("side.status.next")} onClick={() => ui.navSection(1)}>
        <svg class="ico ico-14">
          <use href="#i-chev-d" />
        </svg>
      </button>
      <span class="sp" />
      <span class="divv" />
      <button
        type="button"
        class="tbtn"
        disabled={!s.current() && s.roots().length === 0}
        title={t("app.toolbar.translateTitle")}
        onClick={() => ui.openTranslate(s.current() ? "doc" : "folder")}
      >
        <svg class="ico ico-14">
          <use href="#i-translate" />
        </svg>
        {t("app.toolbar.translate")}
      </button>
    </div>
  );
}

export function CrumbBar() {
  const s = useStore();
  // 分隔符跟随路径风格：Windows 登记路径是反斜杠，硬编码 "/" 会拼出
  // `d:\a\b/ 文件名` 这种正斜杠混排（需求方 2026-11-17 指正）；mock 的 demo/ 路径仍用 "/"。
  const crumb = () => {
    const c = s.current();
    const dir = c?.meta.dir ?? "";
    const sep = dir.includes("\\") ? "\\" : "/";
    return { dir: dir || t("side.crumb.folder"), sep, name: c?.meta.fileName ?? t("side.pane.noDoc") };
  };
  return (
    <div class="crumb-bar">
      <span class="path ellip">
        <svg class="ico">
          <use href="#i-folder" />
        </svg>
        {/* 目录、分隔符、文件名必须是同一段连续文本：旧写法三个 flex 子项被 gap 拉开，
            窄窗下还会把最后的 \ 挤到单独一行（2026-11-25 需求方指正） */}
        <span class="path-text" title={crumb().dir + crumb().sep + crumb().name}>
          <span>{crumb().dir}</span>
          <i>{crumb().sep}</i>
          <b>{crumb().name}</b>
        </span>
      </span>
    </div>
  );
}

export function StatusBar() {
  const s = useStore();
  const secText = createMemo(() => {
    const sec = s.activeSec();
    const o = sec != null ? s.displayDoc()?.outline[sec - 1] : undefined;
    const text = o ? (s.settings().obsidianSyntax ? stripOwBlockIdText(o.text) : o.text) : "";
    return o ? "§ " + text : "§ —";
  });
  function link() {
    // 可读原文（§10.9 v1.1）：中文 slug 不做 percent 编码；消费端 parse_folio 解码是恒等
    const c = s.current();
    return c ? "folio://open?doc=" + c.meta.slug : "—";
  }
  const charCount = createMemo(() => {
    const c = s.current();
    return c ? countWords(c.src) : null;
  });
  const secCount = createMemo(() => s.current()?.meta.secCount ?? null);
  return (
    <footer class="status">
      <span class="si ellip" title={t("side.status.info")}>
        <svg class="ico ico-14">
          <use href="#i-md" />
        </svg>
        <b>{s.current()?.meta.fileName ?? "—"}</b>
      </span>
      {/* 2026-11-16 两轮顺序调整：①当前章节紧跟文件名；②统计与编码右移、贴在「阅读%」左侧 */}
      <span class="si" id="stat-sec">
        <span class="ellip">{secText()}</span>
      </span>
      <span class="sp" />
      {/* 正文口径字数（公式/图表源码不计，2026-11-17 需求定夺）：从 src 现算，不走 DB 旧口径 */}
      <span class="si">
        {charCount() != null
          ? tp("side.status.chars", charCount()!, { count: formatNumber(charCount()!) })
          : t("side.status.charsNone")}
      </span>
      <span class="si">
        {secCount() != null
          ? tp("side.status.sections", secCount()!, { count: formatNumber(secCount()!) })
          : t("side.status.sectionsNone")}
      </span>
      <span class="si" id="stat-enc" onClick={() => ui.setPropsOpen(true)} title={t("side.status.viewInfo")}>
        {encLabel(s.current()?.encoding)}
      </span>
      {/* 阅读百分比整句走 t("side.status.reading")；原 .pct-slot 定宽槽（防位数抖动）随整句迁移移除，见多语言迁移报告 */}
      <span class="si">{t("side.status.reading", { pct: formatPercent(ui.readPct()) })}</span>
      <span
        class="si acc"
        id="stat-link-btn"
        title={t("side.status.copyLink")}
        onClick={() => {
          const c = s.current();
          if (!c) {
            s.toast(t("side.status.noDoc"));
            return;
          }
          navigator.clipboard
            ?.writeText(link())
            .then(() => ui.showCopied(t("side.status.linkCopied"), link()))
            .catch(() => s.toast(t("side.status.clipboardFail")));
        }}
      >
        <code>{link()}</code>
      </span>
    </footer>
  );
}
