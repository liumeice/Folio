import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import {
  checkForUpdates,
  copyDeepLink,
  exportHtml,
  exportPdf,
  formatDocument,
  newDoc,
  openGuide,
  pickAndOpen,
  pickFolderAndScan,
  quitApp,
  redoDocument,
  undoDocument,
} from "../lib/actions";
import { t, tp } from "../lib/i18n";
import { type Tab, useStore } from "../lib/store";
import { dropIndex } from "../lib/tabOrder";
import * as ui from "../lib/ui";
import { APP_VERSION, IS_DEV } from "../lib/version";

/** theme 字段只给「主题▸」子项：与 settings().theme 相等时打 accent 点（单选可视化） */
interface MItem {
  act: string;
  label: string;
  kbd?: string;
  icon?: string;
  theme?: "dark" | "light" | "sepia";
  sub?: MItem[];
  /** 返回 false 时菜单项置灰且不可执行（撤销/重做方案 v1.0）；省略表示始终可用 */ enabled?: () => boolean;
}
interface Menu {
  name: string;
  items: (MItem | { sep: true })[];
}

export default function TitleBar() {
  const s = useStore();
  const bs: HTMLElement[] = []; // 注意：不能写 `let bs!:T`——运行时是 undefined，ref 赋值会炸
  let kb = -1;
  const [_ovf, _setOvf] = createSignal(false);

  /* 菜单是模块加载时求值的重灾区（设计 §3.5）：改为 createMemo 依赖 locale()，
   * 语言切换即整体重建；撤销/重做的 enabled() 置灰逻辑原样保留。 */
  const menus = createMemo<Menu[]>(() => [
    {
      name: t("app.menu.file"),
      items: [
        { act: "new-doc", label: t("app.menu.file.new"), kbd: "Ctrl N", icon: "i-new-file" },
        { act: "open", label: t("app.menu.file.open"), kbd: "Ctrl O", icon: "i-open-file" },
        { act: "open-dir", label: t("app.menu.file.openFolder"), icon: "i-open-folder" },
        { sep: true },
        { act: "save", label: t("app.menu.file.save"), kbd: "Ctrl S", icon: "i-save" },
        { act: "save-as", label: t("app.menu.file.saveAs"), kbd: "Ctrl Shift S", icon: "i-save-as" },
        { sep: true },
        { act: "export", label: t("app.menu.file.exportHtml"), icon: "i-external" },
        { act: "export-pdf", label: t("app.menu.file.exportPdf"), icon: "i-download" },
        { sep: true },
        { act: "quit", label: t("app.menu.file.quit"), kbd: "Ctrl Q", icon: "i-x" },
      ],
    },
    {
      name: t("app.menu.view"),
      items: [
        { act: "focus", label: t("app.menu.view.focus"), icon: "i-panel-l" },
        { act: "library", label: t("app.menu.view.libraryPanel"), icon: "i-open-folder" },
        { act: "recents", label: t("app.menu.view.recentsPanel"), icon: "i-recent" },
        { act: "outline", label: t("app.menu.view.outlinePanel"), icon: "i-outline" },
        { sep: true },
        // 原「深色 / 浅色主题」二态互斥项退役（2026-11-16）→ 主题子菜单三选（当前项打点）
        {
          act: "theme-sub",
          label: t("app.menu.view.theme"),
          icon: "i-contrast",
          sub: [
            { act: "theme-dark", label: t("app.menu.view.theme.dark"), icon: "i-moon", theme: "dark" },
            { act: "theme-light", label: t("app.menu.view.theme.light"), icon: "i-sun", theme: "light" },
            { act: "theme-sepia", label: t("app.menu.view.theme.sepia"), icon: "i-contrast", theme: "sepia" },
          ],
        },
        { act: "font", label: t("app.menu.view.settings"), icon: "i-sliders" },
        { sep: true },
        { act: "top", label: t("app.menu.view.top"), kbd: "Home", icon: "i-arrow-up" },
      ],
    },
    {
      name: t("app.menu.document"),
      items: [
        // 撤销/重做（方案 v1.0，2026-11-23）：编辑动作放最上方一组；阅读态/空历史/编辑器未挂载置灰
        {
          act: "undo",
          label: t("app.menu.document.undo"),
          kbd: "Ctrl Z",
          icon: "i-undo",
          enabled: () => ui.editorCanUndo(),
        },
        {
          act: "redo",
          label: t("app.menu.document.redo"),
          kbd: "Ctrl Y",
          icon: "i-redo",
          enabled: () => ui.editorCanRedo(),
        },
        { act: "reload-doc", label: t("app.menu.document.reload"), icon: "i-reload", enabled: () => !!s.current() },
        { sep: true },
        { act: "prev-sec", label: t("app.menu.document.prevSection"), kbd: "Alt ↑", icon: "i-arrow-up" },
        { act: "next-sec", label: t("app.menu.document.nextSection"), kbd: "Alt ↓", icon: "i-arrow-down" },
        { sep: true },
        { act: "search", label: t("app.menu.document.search"), kbd: "Ctrl F", icon: "i-search" },
        {
          act: "translate-doc",
          label: t("app.menu.file.translate"),
          icon: "i-translate",
          enabled: () => !!s.current(),
        },
        {
          act: "translate-folder",
          label: t("app.menu.file.translateFolder"),
          icon: "i-translate",
          enabled: () => s.roots().length > 0,
        },
        { sep: true },
        { act: "edit", label: t("app.menu.document.toggleEdit"), kbd: "Ctrl E", icon: "i-type" },
        // 源码自动格式化（2026-11-18）：结构空白归一，不改代码块内容；结果可 Ctrl+Z 整体撤销
        { act: "format", label: t("app.menu.document.format"), kbd: "Shift Alt F", icon: "i-format" },
        { sep: true },
        { act: "props", label: t("app.menu.document.props"), icon: "i-info" },
        { act: "link", label: t("app.menu.document.copyLink"), icon: "i-copy" },
      ],
    },
    {
      name: t("app.menu.help"),
      items: [
        { act: "guide", label: t("app.menu.help.guide"), icon: "i-md" },
        { act: "keys", label: t("app.menu.help.keys"), kbd: "Ctrl /", icon: "i-md" },
        {
          act: "check-updates",
          label: t("app.menu.help.checkUpdates"),
          icon: "i-refresh",
          enabled: () => !ui.updateBusy(),
        },
        { sep: true },
        { act: "about", label: t("app.menu.help.about"), icon: "i-info" },
      ],
    },
  ]);

  function act(a: string) {
    switch (a) {
      case "new-doc":
        void newDoc(s);
        break;
      case "open":
        void pickAndOpen(s);
        break;
      case "open-dir":
        void pickFolderAndScan(s);
        break;
      case "quit":
        void quitApp(s);
        break;
      case "export":
        void exportHtml(s);
        break;
      case "export-pdf":
        void exportPdf(s);
        break;
      case "translate-doc":
        ui.openTranslate("doc");
        break;
      case "translate-folder":
        ui.openTranslate("folder");
        break;
      case "focus":
        s.toggleFocus();
        break;
      case "library":
        s.setSide("library");
        break;
      case "recents":
        s.setSide("recents");
        break;
      case "outline":
        s.setSide("outline");
        break;
      case "theme-sub":
        ui.setThemeSubOpen(!ui.themeSubOpen());
        break;
      case "theme-dark":
        s.saveSettings({ theme: "dark" });
        break;
      case "theme-light":
        s.saveSettings({ theme: "light" });
        break;
      case "theme-sepia":
        s.saveSettings({ theme: "sepia" });
        break;
      case "font":
        ui.setSettingsOpen(!ui.settingsOpen());
        break;
      case "top":
        ui.navTop();
        break;
      case "prev-sec":
        ui.navSection(-1);
        break;
      case "next-sec":
        ui.navSection(1);
        break;
      case "search":
        ui.setSearchOpen(true);
        break;
      case "edit":
        s.toggleEdit();
        break;
      case "undo":
        undoDocument(s);
        break;
      case "redo":
        redoDocument(s);
        break;
      case "reload-doc":
        void s.manualReload();
        break;
      case "format":
        void formatDocument(s);
        break;
      case "save":
        void s.saveSmart();
        break;
      case "save-as":
        void s.saveAs();
        break;
      case "props":
        ui.setPropsOpen(true);
        break;
      case "link":
        copyDeepLink(s);
        break;
      case "guide":
        void openGuide(s);
        break;
      case "keys":
        ui.setKeysOpen(true);
        break;
      case "check-updates":
        void checkForUpdates(s);
        break;
      case "about":
        ui.setAboutOpen(true);
        break;
    }
  }

  function onKey(ev: KeyboardEvent) {
    const open = ui.menuOpen();
    if (!open) return;
    if (ev.ctrlKey || ev.altKey || ev.metaKey) return; // v2 N12：修饰键组合归全局导航
    const host =
      open === "ovf"
        ? document.getElementById("ovf-drop")
        : bs.find((b) => b.classList.contains("open"))?.querySelector(".mdrop");
    const items = host ? [...host.querySelectorAll<HTMLElement>(".mi[data-act]:not(.dis)")] : [];
    if (!items.length) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      kb = (kb + (ev.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items.forEach((el, i) => el.classList.toggle("kb", i === kb));
      items[kb].scrollIntoView({ block: "nearest" });
      // 键盘光标进入子菜单项：自动展开（可见即可达，与鼠标 hover 同语义）
      if (items[kb].closest(".sub-drop")) ui.setThemeSubOpen(true);
    } else if (ev.key === "Enter") {
      if (kb >= 0 && items[kb]) {
        ev.preventDefault();
        const a = items[kb].dataset.act!;
        if (a === "theme-sub") {
          ui.setThemeSubOpen(true);
        } // 父项回车=展开，不关菜单
        else {
          act(a);
          ui.setMenuOpen(null);
          kb = -1;
        }
      } else ui.setMenuOpen(null);
    } else if ((ev.key === "ArrowRight" || ev.key === "ArrowLeft") && open !== "ovf") {
      ev.preventDefault();
      const idx = Number(open);
      const next = bs[(idx + (ev.key === "ArrowRight" ? 1 : -1) + menus().length) % menus().length];
      kb = -1;
      ui.setMenuOpen(next.dataset.menu!);
      (next.querySelector(".mi[data-act]:not(.dis)") as HTMLElement | null)?.focus();
    }
  }
  onMount(() => {
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  });

  async function winCmd(kind: "min" | "max" | "close") {
    if (!s.isTauri) {
      s.toast(t("titlebar.win.browserOnly"));
      return;
    }
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const w = getCurrentWindow();
    if (kind === "min") await w.minimize();
    else if (kind === "max") await w.toggleMaximize();
    else await quitApp(s);
  }

  /* ── Tab 标签右键菜单（prototype/tab-ctxmenu.html，2026-12-07）──────────────
   * 右键页签：先激活该页签，再在页签下方弹出「文件头 + 分隔线 + 三个动作」。
   * 关闭其他/右侧只动非活动页签（右键已激活目标），不触发未保存确认；✕/Ctrl+W 仍走 closeTab。 */
  interface TabMenuState {
    tab: Tab;
    x: number;
    y: number;
  }
  const [tabMenu, setTabMenu] = createSignal<TabMenuState | null>(null);
  let tabMenuEl: HTMLDivElement | undefined;

  const tabMenuButtons = (): HTMLButtonElement[] =>
    tabMenuEl ? [...tabMenuEl.querySelectorAll<HTMLButtonElement>(".ctx-list .mi:not(:disabled)")] : [];

  function closeTabMenu(restoreFocus = false) {
    const m = tabMenu();
    setTabMenu(null);
    if (!restoreFocus || !m) return;
    queueMicrotask(() => {
      document.querySelector<HTMLElement>(`.tabs .tab[data-tab-id="${m.tab.docId}"]`)?.focus({ preventScroll: true });
    });
  }

  function focusTabMenuItem(i: number) {
    const items = tabMenuButtons();
    if (!items.length) return;
    items[(i + items.length) % items.length]?.focus();
  }

  function onTabMenuKey(e: KeyboardEvent) {
    if (!tabMenu()) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeTabMenu(true);
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      closeTabMenu();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const items = tabMenuButtons();
    if (!items.length) return;
    const cur = document.activeElement as HTMLButtonElement | null;
    const idx = cur ? items.indexOf(cur) : -1;
    if (e.key === "Home") focusTabMenuItem(0);
    else if (e.key === "End") focusTabMenuItem(items.length - 1);
    else if (e.key === "ArrowDown") focusTabMenuItem(idx < 0 ? 0 : idx + 1);
    else focusTabMenuItem(idx < 0 ? items.length - 1 : idx - 1);
  }

  async function openTabMenu(tabEl: HTMLElement, tab: Tab) {
    setTabMenu(null); // 右键另一页签时先收旧菜单，激活完成后再重开
    ui.setMenuOpen(null); // 标题栏下拉菜单与页签菜单互斥
    const r = tabEl.getBoundingClientRect();
    if (s.activeTabId() !== tab.docId) {
      const ok = await s.openPath(tab.path);
      if (!ok) return;
    }
    const y0 = r.bottom - 1; // 比初始位置（页签下方 8px）上移 9px
    // 菜单左边与页签左边对齐
    setTabMenu({ tab, x: Math.max(10, r.left), y: Math.max(10, y0) });
    // 等一帧拿到菜单实际尺寸后按窗口翻转/夹取
    requestAnimationFrame(() => {
      const m = tabMenuEl;
      if (!m) return;
      const mw = m.offsetWidth;
      const mh = m.offsetHeight;
      const x = Math.max(10, Math.min(r.left, innerWidth - mw - 10));
      let y = y0;
      if (y + mh > innerHeight - 10) y = Math.max(10, r.top - mh - 8);
      setTabMenu((prev) => (prev ? { ...prev, x, y } : prev));
      m.focus({ preventScroll: true });
    });
  }

  async function closeOtherTabs() {
    const keep = tabMenu()?.tab;
    if (!keep) return;
    const others = s.tabs().filter((x) => x.docId !== keep.docId);
    closeTabMenu();
    if (!others.length) {
      s.toast(t("titlebar.tab.menu.noOthers"));
      return;
    }
    for (const x of others) await s.closeTab(x.docId);
    s.toast(tp("titlebar.tab.menu.closedOthers", others.length, { count: others.length }));
  }

  async function closeRightTabs() {
    const keep = tabMenu()?.tab;
    if (!keep) return;
    const all = s.tabs();
    const idx = all.findIndex((x) => x.docId === keep.docId);
    const right = idx < 0 ? [] : all.slice(idx + 1);
    closeTabMenu();
    if (!right.length) {
      s.toast(t("titlebar.tab.menu.noRight"));
      return;
    }
    for (const x of right) await s.closeTab(x.docId);
    s.toast(tp("titlebar.tab.menu.closedRight", right.length, { count: right.length }));
  }

  async function copyTabPath() {
    const tab = tabMenu()?.tab;
    closeTabMenu();
    if (!tab) return;
    try {
      await navigator.clipboard.writeText(tab.path);
      s.toast(t("titlebar.tab.menu.copied"));
    } catch {
      s.toast(t("titlebar.tab.menu.copyFailed"));
    }
  }

  function closeTabFromMenu() {
    const tab = tabMenu()?.tab;
    closeTabMenu();
    if (tab) void s.closeTab(tab.docId);
  }

  /* ── 页签拖拽排序（2026-12-08）────────────────────────────────────────────
   * 指针拖动超过阈值才进入拖拽，避免抢走单击切换；原页签留位淡化，
   * 浮层只做水平移动，光标条贴在浮层左侧且不叠在其上，松手才写一次顺序（会话 effect 负责持久化）。
   * 页签自身没有 data-tauri-drag-region，不会被 Tauri 当成拖窗口区域。 */
  interface TabGhost {
    tab: Tab;
    x: number;
    y: number;
    width: number;
    height: number;
  }
  const [tabGhost, setTabGhost] = createSignal<TabGhost | null>(null);
  const [tabLineX, setTabLineX] = createSignal(0);
  let tabsEl: HTMLDivElement | undefined;
  let dragCleanup: (() => void) | null = null;
  /** 拖拽结束后的合成 click 不得当成「切换页签」；下一次按下时复位。 */
  let suppressTabClick = false;

  /** 以拖拽浮层的左缘为准找插入间隙：落在哪个页签的水平范围内，就插到它前面。
   *  这样光标条永远在该页签左缘（浮层左侧），不会跑到浮层下面。 */
  function tabSlotAtLeft(left: number): number {
    if (!tabsEl) return 0;
    const els = [...tabsEl.querySelectorAll<HTMLElement>(".tab")];
    for (let i = 0; i < els.length; i++) {
      const r = els[i].getBoundingClientRect();
      if (left < r.left) return i;
      if (left <= r.right) return i;
    }
    return els.length;
  }

  /** 磁吸落点 x：插到第 slot 项之前；slot=n 时贴最后一项右侧。 */
  function tabSlotX(slot: number): number | null {
    if (!tabsEl) return null;
    const els = [...tabsEl.querySelectorAll<HTMLElement>(".tab")];
    if (!els.length) return null;
    if (slot >= els.length) return els[els.length - 1].getBoundingClientRect().right;
    return els[Math.max(0, slot)].getBoundingClientRect().left;
  }

  function beginTabDrag(e: PointerEvent, tab: Tab, el: HTMLElement) {
    // 任何新的按下都意味着上一轮拖拽的合成 click 已经过去（或不该再拦截）
    suppressTabClick = false;
    if (e.button !== 0 || (e.target as Element | null)?.closest(".tabx")) return;
    if (dragCleanup || tabGhost() || s.tabs().length < 2) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const pid = e.pointerId;
    let dragging = false;
    let lastX = startX;
    let lastY = startY;
    let offX = 0;
    let top = 0;
    let width = 0;
    let height = 0;
    let slot = 0;
    let edge = 0;
    let scrollRaf = 0;
    let ghostLeft = startX;
    let lineX = 0;
    let lineTarget = 0;
    let lineInit = false;
    let lineRaf = 0;

    const drawLine = () => {
      // 兜底：极少数拖到页签条最左侧时，磁吸点可能跑到浮层右边，仍夹回浮层左侧
      setTabLineX(Math.min(lineX, ghostLeft - 4));
    };

    // 光标条磁吸缓动：目标间隙跳变时用逐帧插值滑过去，不硬切。
    const stepLine = () => {
      lineRaf = 0;
      const d = lineTarget - lineX;
      if (Math.abs(d) < 0.5) {
        lineX = lineTarget;
        drawLine();
        return;
      }
      lineX += d * 0.42;
      drawLine();
      lineRaf = requestAnimationFrame(stepLine);
    };

    const sync = () => {
      if (!dragging) return;
      // 浮层平滑跟随指针（只水平），不参与磁吸。
      ghostLeft = lastX - offX;
      setTabGhost({ tab, x: ghostLeft, y: top, width, height });
      // 光标条按浮层左缘磁吸到页签间隙。
      slot = tabSlotAtLeft(ghostLeft);
      const snap = tabSlotX(slot);
      lineTarget = (snap ?? ghostLeft) - 4;
      if (!lineInit) {
        lineX = lineTarget;
        lineInit = true;
        drawLine();
      } else if (!lineRaf && Math.abs(lineTarget - lineX) >= 0.5) {
        lineRaf = requestAnimationFrame(stepLine);
      }
    };

    // 拖到页签条左右边缘时自动滚动，保证被裁掉的页签也能成为落点。
    const scrollTick = () => {
      scrollRaf = 0;
      if (!dragging || !tabsEl || !edge) return;
      const before = tabsEl.scrollLeft;
      tabsEl.scrollLeft += edge * 10;
      if (tabsEl.scrollLeft === before) {
        edge = 0; // 已到两端：停止空转，指针再动时 updateEdge 会重新触发
        return;
      }
      sync();
      scrollRaf = requestAnimationFrame(scrollTick);
    };
    const updateEdge = () => {
      if (!tabsEl) return;
      const r = tabsEl.getBoundingClientRect();
      if (lastY < r.top - 24 || lastY > r.bottom + 24) edge = 0;
      else edge = lastX < r.left + 30 ? -1 : lastX > r.right - 30 ? 1 : 0;
      if (edge && !scrollRaf) scrollRaf = requestAnimationFrame(scrollTick);
    };

    function finish(commit: boolean) {
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
      if (lineRaf) cancelAnimationFrame(lineRaf);
      lineRaf = 0;
      lineInit = false;
      try {
        if (el.hasPointerCapture(pid)) el.releasePointerCapture(pid);
      } catch {
        /* ignore */
      }
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKey, true);
      document.body.classList.remove("tab-dragging");
      if (dragging) {
        suppressTabClick = true; // pointerup 之后的合成 click 仍可能落在页签上
        if (commit) {
          const all = s.tabs();
          const from = all.findIndex((x) => x.docId === tab.docId);
          if (from >= 0) {
            const to = dropIndex(from, slot, all.length);
            if (to !== from) s.moveTab(tab.docId, to);
          }
        }
      }
      dragging = false;
      setTabGhost(null);
      dragCleanup = null;
    }

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!dragging) {
        // 只认横向位移：纵向拖动不启动页签拖拽
        if (Math.abs(lastX - startX) < 5) return;
        dragging = true;
        const r = el.getBoundingClientRect();
        width = r.width;
        height = r.height;
        top = r.top;
        offX = startX - r.left;
        document.body.classList.add("tab-dragging");
        closeTabMenu();
        ui.setMenuOpen(null);
      }
      updateEdge();
      sync();
    };

    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (dragging) sync();
      finish(true);
    };
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      finish(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !dragging) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };

    // 指针捕获：拖出窗口/页签条后仍能收到 move/up，松手不会把拖拽卡住
    try {
      el.setPointerCapture(pid);
    } catch {
      /* 合成事件或旧内核不支持：window 监听仍覆盖窗口内拖拽 */
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onKey, true);
    dragCleanup = () => finish(false);
  }

  onCleanup(() => dragCleanup?.());

  // 目标页签被其他路径关掉时，菜单自动收起
  createEffect(() => {
    const m = tabMenu();
    if (m && !s.tabs().some((x) => x.docId === m.tab.docId)) closeTabMenu();
  });

  onMount(() => {
    const onDown = (e: PointerEvent) => {
      if (!tabMenu()) return;
      const tgt = e.target as Element | null;
      if (tgt?.closest(".ctxmenu.tabmenu")) return;
      if (e.button === 2 && tgt?.closest(".tabs .tab")) return; // 右键另一页签：交给 contextmenu 重开
      closeTabMenu();
    };
    const onScroll = () => {
      if (tabMenu()) closeTabMenu();
    };
    const onResize = () => {
      if (tabMenu()) closeTabMenu();
    };
    const onEsc = (e: KeyboardEvent) => {
      if (!tabMenu() || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closeTabMenu(true);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("keydown", onEsc, true);
    window.addEventListener("resize", onResize);
    onCleanup(() => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("keydown", onEsc, true);
      window.removeEventListener("resize", onResize);
    });
  });

  const MenuItems = (props: { items: (MItem | { sep: true })[]; group?: string }) => (
    <>
      <Show when={props.group}>
        <div class="mgrp">{props.group}</div>
      </Show>
      <For each={props.items}>
        {(it) =>
          "sep" in it ? (
            <div class="msep" />
          ) : it.sub ? (
            <>
              {/* 子菜单父项：与兄弟项同字体同高；点击/悬停展开右侧 flyout，不关整菜单 */}
              <div
                class="mi sub"
                data-act={it.act}
                role="menuitem"
                tabindex={-1}
                aria-haspopup="true"
                onClick={(e) => {
                  e.stopImmediatePropagation();
                  ui.setThemeSubOpen(!ui.themeSubOpen());
                }}
              >
                <svg class="ico ico-14">
                  <use href={"#" + (it.icon ?? "i-md")} />
                </svg>
                <span class="t">{it.label}</span>
                <svg class="ico ico-12">
                  <use href="#i-chev-r" />
                </svg>
                <div class="sub-drop" classList={{ open: ui.themeSubOpen() }} role="menu">
                  <For each={it.sub}>
                    {(c) => (
                      <div
                        class="mi"
                        data-act={c.act}
                        role="menuitem"
                        tabindex={-1}
                        onClick={(e) => {
                          e.stopImmediatePropagation();
                          ui.setMenuOpen(null);
                          ui.setThemeSubOpen(false);
                          act(c.act);
                        }}
                      >
                        <span
                          class="ck"
                          style={{ visibility: c.theme && s.settings().theme === c.theme ? "visible" : "hidden" }}
                        />
                        <svg class="ico ico-14">
                          <use href={"#" + (c.icon ?? "i-md")} />
                        </svg>
                        <span class="t">{c.label}</span>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </>
          ) : (
            (() => {
              // 禁用态（撤销/重做方案 v1.0）：置灰、不响应点击、键盘导航跳过（:not(.dis)）
              const dis = () => !!it.enabled && !it.enabled();
              return (
                <div
                  class="mi"
                  data-act={it.act}
                  role="menuitem"
                  tabindex={-1}
                  classList={{ dis: dis() }}
                  aria-disabled={dis() ? "true" : undefined}
                  onClick={(e) => {
                    e.stopImmediatePropagation();
                    if (dis()) return;
                    ui.setMenuOpen(null);
                    act(it.act);
                  }}
                >
                  <Show when={!props.group}>
                    <svg class="ico ico-14">
                      <use href={"#" + (it.icon ?? "i-md")} />
                    </svg>
                  </Show>
                  <span class="t">{it.label}</span>
                  <Show when={it.kbd}>
                    <kbd>{it.kbd}</kbd>
                  </Show>
                </div>
              );
            })()
          )
        }
      </For>
    </>
  );

  return (
    <header class="tbar" data-tauri-drag-region>
      <div class="brand" data-tauri-drag-region>
        <span class="mark">F</span>
        <span class="brand-name">Folio</span>
        <span class="brand-chip" title={t("titlebar.chip.version", { version: APP_VERSION })}>
          v{APP_VERSION} {IS_DEV ? t("titlebar.chip.dev") : t("titlebar.chip.release")}
        </span>
      </div>

      <nav class="menu" role="menubar" id="menubar">
        <For each={menus()}>
          {(m, i) => (
            <b
              ref={(el) => {
                bs[i()] = el;
              }}
              data-menu={String(i())}
              classList={{ open: ui.menuOpen() === String(i()) }}
              tabindex={0}
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                kb = -1;
                const cur = ui.menuOpen();
                ui.setMenuOpen(cur === String(i()) ? null : String(i()));
                if (ui.menuOpen() !== null) {
                  (e.currentTarget.querySelector(".mi[data-act]:not(.dis)") as HTMLElement | null)?.focus();
                }
              }}
            >
              {m.name}
              <div class="mdrop" role="menu">
                <MenuItems items={m.items} />
              </div>
            </b>
          )}
        </For>
        {/* 窄窗溢出（仅 ≤980px 显示；生产 minWidth=1000 下为休眠档位，保留以对齐原型降级链） */}
        <b
          id="menu-ovf"
          data-menu="ovf"
          classList={{ open: ui.menuOpen() === "ovf" }}
          tabindex={0}
          role="menuitem"
          onClick={(e) => {
            e.stopPropagation();
            kb = -1;
            ui.setMenuOpen(ui.menuOpen() === "ovf" ? null : "ovf");
          }}
        >
          {t("app.menu.overflow")}
          <div class="mdrop" id="ovf-drop" role="menu">
            <For each={menus()}>{(m) => <MenuItems items={m.items} group={m.name} />}</For>
          </div>
        </b>
      </nav>

      {/* data-tauri-drag-region：Tauri 只对「被点中的那个元素」查属性（不冒泡）——tabs 条是
          header 里最宽的"空白区"，缺这属性时 Tab 可见段整条拖不动窗口（需求反馈 #2） */}
      <div
        class="tabs"
        data-tauri-drag-region
        role="tablist"
        aria-label={t("titlebar.tabs")}
        ref={(el) => {
          tabsEl = el;
        }}
      >
        <For each={s.tabs()}>
          {(tab) => (
            <div
              class="tab"
              data-tab-id={tab.docId}
              role="tab"
              aria-selected={s.activeTabId() === tab.docId}
              tabIndex={s.activeTabId() === tab.docId ? 0 : -1}
              classList={{
                on: s.activeTabId() === tab.docId,
                "tab-drag-src": tabGhost()?.tab.docId === tab.docId,
              }}
              title={
                tab.path + "\n" + t("titlebar.tab.switch") + (s.tabs().length > 1 ? "\n" + t("titlebar.tab.drag") : "")
              }
              onClick={() => {
                // 拖拽松手后的合成 click 不得切换页签
                if (suppressTabClick) {
                  suppressTabClick = false;
                  return;
                }
                if (s.activeTabId() !== tab.docId) void s.openPath(tab.path);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void openTabMenu(e.currentTarget as HTMLElement, tab);
              }}
              onKeyDown={(e) => {
                if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
                  e.preventDefault();
                  void openTabMenu(e.currentTarget as HTMLElement, tab);
                }
              }}
              onPointerDown={(e) => beginTabDrag(e, tab, e.currentTarget as HTMLElement)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  void s.closeTab(tab.docId);
                }
              }}
            >
              <svg class="ico ico-14 fi">
                <use href="#i-md" />
              </svg>
              <span class="tn">{tab.fileName}</span>
              <Show when={s.activeTabId() === tab.docId && s.dirty()}>
                <span class="dirtydot" title={t("titlebar.tab.unsaved")} />
              </Show>
              <span
                class="tabx"
                title={t("titlebar.tab.close")}
                onClick={(e) => {
                  e.stopPropagation();
                  if (suppressTabClick) {
                    suppressTabClick = false;
                    return;
                  }
                  void s.closeTab(tab.docId);
                }}
              >
                <svg class="ico ico-12">
                  <use href="#i-x" />
                </svg>
              </span>
            </div>
          )}
        </For>
      </div>

      <div class="tbar-right">
        <div class="seg">
          <button
            data-testid="mode-read"
            classList={{ on: s.mode() !== "edit" }}
            title={t("titlebar.mode.read.title")}
            onClick={() => {
              if (s.mode() !== "read") s.toggleEdit();
            }}
          >
            <svg class="ico ico-14">
              <use href="#i-eye" />
            </svg>
            {t("titlebar.mode.read")}
          </button>
          <button
            data-testid="mode-edit"
            classList={{ on: s.mode() === "edit" }}
            title={t("titlebar.mode.edit.title")}
            onClick={() => {
              if (s.mode() !== "edit") s.toggleEdit();
            }}
          >
            <svg class="ico ico-14">
              <use href="#i-type" />
            </svg>
            {t("titlebar.mode.edit")}
          </button>
        </div>
        <span style={{ width: "1px", height: "15px", background: "var(--line)", margin: "0 3px" }} />
        {/* 与原型同款按钮集：搜索 + 专注 + ⚙设置 + 窗口三钮。主题切换收进「查看」菜单（原型同款）；
            2026-11-16：设置入口从 rail 底部迁到标题栏（专注右边，唯一快捷入口，rail 钮已撤） */}
        <span class="iconbtn" title={t("titlebar.icon.search")} onClick={() => ui.setSearchOpen(true)}>
          <svg class="ico ico-18">
            <use href="#i-search" />
          </svg>
        </span>
        <span
          class="iconbtn"
          classList={{ on: s.focusMode() }}
          title={t("titlebar.icon.focus")}
          onClick={() => s.toggleFocus()}
        >
          <svg class="ico ico-18">
            <use href="#i-panel-l" />
          </svg>
        </span>
        <span
          class="iconbtn"
          data-testid="settings-open"
          classList={{ on: ui.settingsOpen() }}
          title={t("titlebar.icon.settings")}
          onClick={() => ui.setSettingsOpen(!ui.settingsOpen())}
        >
          <svg class="ico ico-18">
            <use href="#i-sliders" />
          </svg>
        </span>
        <div class="wctl">
          <i title={t("titlebar.win.min")} onClick={() => void winCmd("min")}>
            <svg class="ico ico-14">
              <use href="#i-minus" />
            </svg>
          </i>
          <i title={t("titlebar.win.max")} onClick={() => void winCmd("max")}>
            <svg class="ico ico-14">
              <use href="#i-max" />
            </svg>
          </i>
          <i class="close" title={t("titlebar.win.close")} onClick={() => void winCmd("close")}>
            <svg class="ico ico-14">
              <use href="#i-x" />
            </svg>
          </i>
        </div>
      </div>
      <Portal mount={document.body}>
        <Show when={tabGhost()}>
          {(g) => (
            <>
              {/* 光标条磁吸到页签间隙并缓动；始终在浮层左侧，z-index 低于浮层 */}
              <div
                class="tab-drop-line"
                style={{
                  left: `${tabLineX()}px`,
                  top: `${g().y + 4}px`,
                  height: `${Math.max(0, g().height - 8)}px`,
                }}
                aria-hidden="true"
              />
              <div
                class="tab tab-ghost"
                style={{ left: `${g().x}px`, top: `${g().y}px`, width: `${g().width}px` }}
                aria-hidden="true"
              >
                <svg class="ico ico-14 fi">
                  <use href="#i-md" />
                </svg>
                <span class="tn">{g().tab.fileName}</span>
              </div>
            </>
          )}
        </Show>
      </Portal>
      <Portal mount={document.body}>
        <Show when={tabMenu()}>
          {(m) => {
            const tab = m().tab;
            const rightDisabled = () => {
              const all = s.tabs();
              const i = all.findIndex((x) => x.docId === tab.docId);
              return i < 0 || i >= all.length - 1;
            };
            return (
              <div
                class="ctxmenu tabmenu"
                ref={(el) => {
                  tabMenuEl = el;
                }}
                role="menu"
                aria-label={t("titlebar.tab.menu")}
                tabIndex={-1}
                style={{ left: `${m().x}px`, top: `${m().y}px` }}
                onClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onKeyDown={onTabMenuKey}
              >
                <div class="ctx-head">
                  <div class="ctx-name" title={tab.fileName}>
                    {tab.fileName}
                  </div>
                  <div class="ctx-path" title={tab.path}>
                    {tab.path}
                  </div>
                  <button
                    type="button"
                    class="ctx-close"
                    title={t("titlebar.tab.close")}
                    aria-label={t("titlebar.tab.close")}
                    onClick={closeTabFromMenu}
                  >
                    <svg class="ico">
                      <use href="#i-x" />
                    </svg>
                  </button>
                </div>
                <div class="ctx-sep" />
                <div class="ctx-list">
                  <button
                    type="button"
                    class="mi"
                    role="menuitem"
                    disabled={s.tabs().length <= 1}
                    onClick={() => void closeOtherTabs()}
                  >
                    <span class="mi-ic">
                      <svg class="ico">
                        <use href="#i-close-others" />
                      </svg>
                    </span>
                    <span>{t("titlebar.tab.menu.closeOthers")}</span>
                  </button>
                  <button
                    type="button"
                    class="mi"
                    role="menuitem"
                    disabled={rightDisabled()}
                    onClick={() => void closeRightTabs()}
                  >
                    <span class="mi-ic">
                      <svg class="ico">
                        <use href="#i-arrow-right" />
                      </svg>
                    </span>
                    <span>{t("titlebar.tab.menu.closeRight")}</span>
                  </button>
                  <button type="button" class="mi" role="menuitem" onClick={() => void copyTabPath()}>
                    <span class="mi-ic">
                      <svg class="ico">
                        <use href="#i-copy" />
                      </svg>
                    </span>
                    <span>{t("titlebar.tab.menu.copyPath")}</span>
                  </button>
                </div>
              </div>
            );
          }}
        </Show>
      </Portal>
    </header>
  );
}
