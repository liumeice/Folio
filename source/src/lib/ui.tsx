/* 弹层/搜索命中等瞬时 UI 态（不进 store——它们不是产品状态，是视图状态）。
 * 命中高亮与浮动条逻辑集中在这里：Reader 注册正文元素，palette 调用。 */
import { createSignal } from "solid-js";
import type { BookmarkColor } from "./bookmarkColors";
import { type MessageKey, t } from "./i18n";
import type { ApiError } from "./i18n/types.ts";
import { escapeHtml } from "./md";
import type { EditorCmd } from "./mdInsert";
import { stripOwBlockIdText } from "./obsidian";
import type { DocMeta } from "./types";

export const [menuOpen, setMenuOpen] = createSignal<string | null>(null);
// 设置中心（右侧面板）：取代原 FontPopover 小浮层与挤在一起的 TypeDrawer
export const [settingsOpen, setSettingsOpen] = createSignal(false);
/** 打开设置时可选定位到某个分组（如 from 翻译对话框「更换」→ translation）。 */
export const [settingsGroup, setSettingsGroup] = createSignal<string | null>(null);
export function openSettings(group?: string) {
  setSettingsGroup(group ?? null);
  setSettingsOpen(true);
}
export const [searchOpen, setSearchOpen] = createSignal(false);
/** 阅读窗「搜索文中」预填词：SearchPalette 打开时消费一次（空串=不预填） */
export const [searchSeed, setSearchSeed] = createSignal("");
// 默认范围与原型一致：当前文档。右侧三段显式切换：
// 当前文档 / 打开的文件夹（目录树库成员） / 全部已登记（库成员 + 仅在最近打开里的文件）
export const [searchScope, setSearchScope] = createSignal<"current" | "folder" | "library">("current");
export const [keysOpen, setKeysOpen] = createSignal(false);
export const [aboutOpen, setAboutOpen] = createSignal(false);
export const [propsOpen, setPropsOpen] = createSignal(false);
export const [imgSrc, setImgSrc] = createSignal<string | null>(null);
/* 翻译对话框（v0.3）：模态四态；范围由菜单入口决定。 */
export const [translateOpen, setTranslateOpen] = createSignal(false);
export const [translateScope, setTranslateScope] = createSignal<"doc" | "folder">("doc");
export function openTranslate(scope: "doc" | "folder") {
  setTranslateScope(scope);
  setTranslateOpen(true);
}
let translateCloser: (() => boolean) | undefined;
export function registerTranslateCloser(fn: (() => boolean) | undefined) {
  translateCloser = fn;
}

/* 复制成功浮层（§8.3 v1.1 追加）：窗口中央小卡，2 秒自动消失；不再贴状态栏下沿弹 toast */
export const [copyPop, setCopyPop] = createSignal<{ msg: string; link?: string } | null>(null);
let copyPopTimer: ReturnType<typeof setTimeout> | undefined;
export function showCopied(msg: string, link?: string) {
  setCopyPop({ msg, link });
  clearTimeout(copyPopTimer);
  copyPopTimer = setTimeout(() => setCopyPop(null), 2000);
}

/* ── 应用内询问框（Promise 桥=视图态）。选择对话框桥（pick/runSaveAs/finishPick）自
 * 2026-11-17 起休眠：打开文件/打开文件夹/另存为已恢复 Windows 原生系统对话框
 * （actions.pickPaths → api.pickFiles/pickFolder、store.save → api.pickSaveDoc）。
 * 桥与 pickReq 暂留（anyOverlayOpen/closeTopOverlay 仍引用）；应用内选择器已删除，
 * 文件/目录/另存为统一走 Windows 原生对话框。 */
export type PickMode = "files" | "dir" | "save";
export type PickVal = string[] | { path: string; name: string } | null;
export interface AskSpec {
  title: string;
  sub?: string;
  icon?: string;
  /** 键值行；第二项给字符串=纯值，给分段数组=行内多段（段可带 onClick 变成链接）；
   * 第三项给回调时整段值可点击（旧用法）。 */
  rows?: [string, string | { text: string; onClick?: () => void }[], (() => void)?][];
  note: string;
  /** 两钮形态的主按钮文案（默认「确定」）；给 buttons 时忽略 */
  ok?: string;
  /** 多钮形态（退出保存选择，需求方 2026-11-18）：「取消」恒在左，本组依序排右；resolve = 按钮 value */
  buttons?: readonly { label: string; value: string; primary?: boolean }[];
  /** note 走 plain 样式：无圆角边框盒、字号加大 2 号（11.5→13.5）——退出警告专用 */
  notePlain?: boolean;
  /** 行间无分隔线、note 无边框盒（清空数据库确认框，2026-11-25） */
  plainBox?: boolean;
}
export const [pickReq, setPickReq] = createSignal<{ mode: PickMode; name?: string; dir?: string | null } | null>(null);
export const [askReq, setAskReq] = createSignal<AskSpec | null>(null);
/** 查看→主题 子菜单展开态（菜单关闭时由 App 的 effect 复位） */
export const [themeSubOpen, setThemeSubOpen] = createSignal(false);
let pickResolve: ((v: PickVal) => void) | null = null;
let askResolve: ((v: boolean | string) => void) | null = null;
export function pick(mode: PickMode): Promise<string[] | null> {
  if (pickResolve) finishPick(null); // 同 ask：覆盖前先把前一个按「取消」结算（UI-03）
  return new Promise((res) => {
    pickResolve = res as (v: PickVal) => void;
    setPickReq({ mode });
  });
}
/** 新建文档首次保存：对话框确认文件名+目录；resolve {path,name}，取消=null */
export function runSaveAs(name: string, dir: string | null): Promise<{ path: string; name: string } | null> {
  if (pickResolve) finishPick(null);
  return new Promise((res) => {
    pickResolve = res as (v: PickVal) => void;
    setPickReq({ mode: "save", name, dir });
  });
}
export function finishPick(vals: PickVal) {
  const r = pickResolve;
  pickResolve = null;
  setPickReq(null);
  r?.(vals);
}
/* 新建草稿路径登记（store.save 据此拦截首次保存走保存对话框；不落库、不进树直到保存确认） */
const draftPaths = new Set<string>();
export function markDraftPath(p: string) {
  draftPaths.add(p);
}
export function isDraftPath(p: string) {
  return draftPaths.has(p);
}
export function clearDraftPath(p: string) {
  draftPaths.delete(p);
}
export function ask(spec: AskSpec): Promise<boolean | string> {
  // UI-03：同一时刻只允许一个询问框。后来者覆盖前必须先把前一个按「取消」结算，
  // 否则前一个 Promise 永远悬挂，等待它的流程（关页签/退出）会卡死。
  if (askResolve) finishAsk(false);
  return new Promise((res) => {
    askResolve = res;
    setAskReq(spec);
  });
}
/** resolve 值：boolean=两钮形态（true 主操作/false 取消），string=多钮形态的按钮 value */
export function finishAsk(v: boolean | string) {
  const r = askResolve;
  askResolve = null;
  setAskReq(null);
  r?.(v);
}
export const [hitCount, setHitCount] = createSignal(0);
export const [hitIdx, setHitIdx] = createSignal(0);
export const [hitNavVisible, setHitNavVisible] = createSignal(false);
export const [readPct, setReadPct] = createSignal(0);
/** 主动跳转时的一次性大纲定位请求：面板收到后把目标行滚入视口。
 *  与「阅读滚动跟随」区分（2026-11-18 需求修正）：被动滚动只切换高亮，
 *  不再滚动面板、不再逐项展开分支；只有主动跳转才一次性定位目标行。 */
export const [olScrollTo, setOlScrollTo] = createSignal<{ sec: number; seq: number } | null>(null);
let olScrollSeq = 0;
export function requestOutlineScroll(sec: number) {
  setOlScrollTo({ sec, seq: ++olScrollSeq });
}

/* 文档库树的展开状态：Map<目录键, 真展开值>。
 * 没有记录的目录按默认规则（只展开库根）；"全部展开/全部收起"整批写记录。
 * 放 ui 层而不是组件里：切到大纲再切回来不该把用户展开的东西吐掉，但也不属于产品状态。 */
export const [libExpand, setLibExpand] = createSignal<Map<string, boolean>>(new Map());

/* 文档库树的软展开集合（2026-12-12 缺陷修复）：当前文档的祖先链会自动展开；
 * 与目录树的显式 overrides 分开记，切到别的文档后**不自动收起**。
 * 否则旧分支在点击文件后的同一次更新里整段塌掉，树高瞬间缩短，滚动位置被夹到顶部
 * （与大纲 olSoftOpen「滚过不自动收起」同口径；用户显式收起仍由 libExpand 优先）。
 * 键是归一后的绝对目录路径，跨文档/跨面板切换都有效；树里不存在的键自然无副作用。 */
export const [libSoftOpen, setLibSoftOpen] = createSignal<Set<string>>(new Set());

export function softOpenLibrary(keys: Iterable<string>) {
  setLibSoftOpen((s) => {
    let next: Set<string> | null = null;
    for (const k of keys) {
      if (s.has(k)) continue;
      if (!next) next = new Set(s);
      next.add(k);
    }
    return next ?? s;
  });
}

/* 文档库树的滚动位置（2026-12-13 反馈：切侧栏/重新打开文件夹后树跳回顶部）。
 * 按库根记录：切回文件夹面板时恢复；换了库根（新树）则作废旧位置。
 * 用普通变量而不是信号——只在面板挂载/同库重扫完成时读一次，滚动路径上不触发渲染。 */
let libScroll: { root: string | null; top: number } = { root: null, top: 0 };
/** 面板挂载时登记的滚动宿主：快照直接读真实 DOM，避免记忆值被此前的程序性滚动污染。 */
let libScrollHost: { el: HTMLElement; root: () => string | null } | null = null;
/** 用户输入后的记忆窗口（wheel/触摸/拖滚动条/键盘）。只有窗内的 scroll 才更新位置，
 *  避免树行重建时引擎把 scrollTop 夹到 0 又被当成“用户滚到了顶部”。 */
let libScrollUserUntil = 0;
/** 真正发生滚动的时间窗：点击/按键只打开上面那个窗口，不代表用户滚动过。
 *  行重建的自动回填只避让“确实在滚动”，不避让“刚点了一下”。 */
let libScrollScrollingUntil = 0;
/** 「打开文件夹」原生选择框打开前的快照：对话框抢/还焦点可能让 WebView 把树滚回顶部，
 *  期间产生的 scroll 不能覆盖它；用户自己滚动则作废（以新位置为准）。 */
let libScrollHold: { root: string | null; top: number } | null = null;
/** 选择框/重扫结束后的一次性回填请求（取消对话框也要回填）。 */
let libScrollRestore: { root: string | null; top: number } | null = null;
/** 回填后的短时护栏：焦点延迟归还 / 扫描后的布局重建可能在回填之后才把树夹到 0，
 *  这段时间内任何非用户 scroll 都拉回快照位置（超出即失效，不长期占用滚动）。 */
let libScrollGuard: { root: string | null; top: number; until: number } | null = null;
const LIB_SCROLL_GUARD_MS = 2000;
/** 单调时钟：桌面程序长期运行可能遇到系统时间跳变，不能再用 Date.now 判断时间窗。 */
const scrollNow = () => performance.now();
const [libScrollRestoreReq, setLibScrollRestoreReq] = createSignal(0);

export { libScrollRestoreReq };

/** 面板挂载/卸载时登记滚动元素与当前库根；快照直接以它为准。 */
export function bindLibScrollHost(el: HTMLElement, root: () => string | null) {
  libScrollHost = { el, root };
}

export function unbindLibScrollHost(el: HTMLElement) {
  if (libScrollHost?.el === el) libScrollHost = null;
}

function snapshotLibScroll(): { root: string | null; top: number } {
  if (libScrollHost) return { root: libScrollHost.root(), top: libScrollHost.el.scrollTop };
  return { root: libScroll.root, top: libScroll.top };
}

/** 用户开始滚动（wheel/触摸/拖滚动条/键盘翻页）：旧快照、回填请求与护栏立即作废，
 *  以用户的新位置为准。仅“点击行”不调用——点击造成的行重建不是用户滚动。 */
export function markLibScrollUserScroll() {
  libScrollUserUntil = scrollNow() + 600;
  libScrollHold = null;
  libScrollRestore = null;
  libScrollGuard = null;
}

/** 只是延长“用户正在滚动”的窗口（连续 scroll/惯性），不动选择框前快照。 */
export function extendLibScrollUserWindow() {
  const until = scrollNow() + 600;
  libScrollUserUntil = until;
  libScrollScrollingUntil = until;
}

export function libScrollUserActive(): boolean {
  return scrollNow() < libScrollUserUntil;
}

/** 用户最近确实滚动过（不是只点了一下）。 */
export function libScrollScrolling(): boolean {
  return scrollNow() < libScrollScrollingUntil;
}

export function rememberLibScroll(root: string | null, top: number) {
  libScroll = { root, top };
}

export function holdLibScroll() {
  // 直接读真实 scrollTop：libScroll 可能已被上一次对话框的程序性滚动污染。
  const h = snapshotLibScroll();
  libScrollHold = h;
  libScroll = { ...h }; // 快照同时成为最新记忆值
}

export function finishLibScrollHold() {
  // 没有用户滚动时 libScroll 可能已被“夹到顶部”，优先用打开选择框前的快照。
  // hold 保留到一次性回填被消费：晚到的 scroll 事件也不能再把它覆盖掉。
  const h = libScrollHold ?? snapshotLibScroll();
  libScrollHold = h;
  libScroll = { ...h };
  libScrollRestore = { ...h };
  libScrollGuard = { ...h, until: scrollNow() + LIB_SCROLL_GUARD_MS };
  setLibScrollRestoreReq((n) => n + 1);
}

/** 取走一次性回填请求；根不一致（换了库）则丢弃。 */
export function takeLibScrollRestore(root: string | null): number | null {
  const r = libScrollRestore;
  libScrollRestore = null;
  libScrollHold = null;
  if (r && r.root === root) {
    // 继续用短时护栏兜住“回填之后才到达”的焦点滚动/布局夹取。
    libScrollGuard = { root, top: r.top, until: scrollNow() + LIB_SCROLL_GUARD_MS };
    libScroll = { root, top: r.top };
    return r.top;
  }
  libScrollGuard = null; // 换了库根：旧位置作废
  return null;
}

/** 护栏中的目标位置；不同类型根或已过期返回 null。 */
export function libScrollGuardFor(root: string | null): number | null {
  if (libScrollHold && libScrollHold.root === root) return libScrollHold.top;
  if (!libScrollGuard || libScrollGuard.root !== root) return null;
  if (scrollNow() > libScrollGuard.until) {
    libScrollGuard = null;
    return null;
  }
  return libScrollGuard.top;
}

/** 该库根上次的滚动位置；选择框/回填护栏期间优先用快照。没有记录（或换了库根）返回 null。 */
export function libScrollFor(root: string | null): number | null {
  if (libScrollHold && libScrollHold.root === root) return libScrollHold.top;
  const guard = libScrollGuardFor(root);
  if (guard != null) return guard;
  return libScroll.root === root ? libScroll.top : null;
}

/* 大纲树的展开状态（2026-11-18，方案《Folio 大纲折叠实现方案》）。与目录树同款三段优先级：
 * olExpand   = 用户显式点过的（含「全部展开 / 全部收起」整批写入），优先级最高；
 * olSoftOpen = 阅读/跳转过程中软展开过的祖先链（不写 overrides，滚过不自动收起）；
 * 默认       = 只展开第一层（depth 0）。
 * sec 是按文档顺序编号的瞬时键：切文档或大纲重建时整组清空（键失效比错位诚实）。 */
export const [olExpand, setOlExpand] = createSignal<Map<number, boolean>>(new Map());
export const [olSoftOpen, setOlSoftOpen] = createSignal<Set<number>>(new Set());

export function resetOutlineFold() {
  setOlExpand(new Map<number, boolean>());
  setOlSoftOpen(new Set<number>());
}

/** 单个节点显式展开 / 收起 */
export function setOutlineOpen(sec: number, open: boolean) {
  setOlExpand((m) => {
    if (m.get(sec) === open) return m;
    const n = new Map(m);
    n.set(sec, open);
    return n;
  });
}

/** 软展开：记入 softOpen；已存在的键不重复写（返回原 Set，避免无谓重渲染） */
export function softOpenOutline(secs: Iterable<number>) {
  setOlSoftOpen((s) => {
    let next: Set<number> | null = null;
    for (const sec of secs) {
      if (s.has(sec)) continue;
      if (!next) next = new Set(s);
      next.add(sec);
    }
    return next ?? s;
  });
}

/** 硬展开（主动跳转）：显式写 true，压过用户此前的收起 */
export function hardOpenOutline(secs: Iterable<number>) {
  const list = [...secs];
  if (!list.length) return;
  setOlExpand((m) => {
    const n = new Map(m);
    for (const sec of list) n.set(sec, true);
    return n;
  });
}

/** 全部展开 / 全部收起：整批写 overrides */
export function setAllOutlineOpen(keys: readonly number[], open: boolean) {
  setOlExpand(new Map(keys.map((k) => [k, open])));
}

/* 右键菜单目标（FR-10.2）：只有文档条目有菜单。from 决定可用动作——
 * library=可置顶、可从库移除；recents=可从历史移除。两者都不碰磁盘。
 * （曾经的 kind:"roots" 分支随 v4 单库策略删除：库根管理并入 chip 自身。） */
export type CtxTarget =
  | { kind: "doc"; from?: "library" | "recents"; x: number; y: number; meta: DocMeta }
  | { kind: "dir"; x: number; y: number; path: string }
  | { kind: "editor"; x: number; y: number; hasSelection: boolean }
  | null;
export const [ctxMenu, setCtxMenu] = createSignal<CtxTarget>(null);
/** 目录树就地重命名的目标（null=无编辑态）。文件与文件夹共用一条编辑线，kind 决定校验与提交走哪条 IPC。
 *  瞬时视图状态：提交成功/取消只复位这里，数据同步由 store.applyRenamed / applyRenamedFolder 一处完成
 *  （《Folio-目录树文件重命名方案》§4.3/§8）。 */
export type RenameTarget = { kind: "file" | "dir"; path: string } | null;
export const [renaming, setRenaming] = createSignal<RenameTarget>(null);

/** 结构化错误判据（P4a，设计 §4.7）：CommandError 对象取 code；
 * 旧字符串（过渡期/浏览器 mock）按已知措辞归一化；识别不了返回 null。 */
export function apiErrorCode(e: unknown): string | null {
  if (e && typeof e === "object" && typeof (e as ApiError).code === "string") {
    return (e as ApiError).code;
  }
  // 旧 Rust 串 "file not found: …" 与 mock 串 "Error: not found: …"（锚定，避免 "main window not found" 之类误判）
  const s = String(e ?? "").replace(/^Error:\s*/i, "");
  if (/^(file )?not found(:|$)/i.test(s)) return "not_found";
  if (/CONFLICT/.test(s)) return "conflict";
  return null;
}

/** 路径末段（Windows/POSIX 混容忍），异常长串截尾兜底——UI 绝不甩全长路径。 */
function baseName(p: string): string {
  let name = (p || "").split(/[\\/]/).pop() || "";
  if (name.length > 36) name = "…" + name.slice(-35);
  return name;
}

/** 错误文案人性化（UI 规范 v1.2 §8.7 L2：失败=动词+原因，白话，不泄原始栈串）。
 * P4a：Rust 命令层已过 {code, reason, detail, path} 结构化错误（CommandError），文案由 i18n 目录按码查；
 * detail 只进日志不进 UI。旧字符串（mock/未迁移调用）保留正则兼容分支；未知码回退 error.unknown。 */
export function fmtErr(e: unknown): string {
  if (e && typeof e === "object" && typeof (e as ApiError).code === "string") {
    const err = e as ApiError;
    if (err.code === "invalid" && err.reason) {
      const rk = `error.invalid.${err.reason}` as MessageKey;
      const rm = t(rk); // 已知子码（EMPTY/EXISTS/…）有专属文案
      return rm === rk ? t("error.invalid") : rm;
    }
    const ck = `error.${err.code}` as MessageKey;
    let cm = t(ck);
    if (cm === ck) {
      if (typeof console !== "undefined")
        console.warn("[fmtErr] unknown error code:", err.code, err.reason ?? "", err.detail ?? "");
      cm = t("error.unknown"); // 未知码：目录里没有这个 key → 通用兜底（detail 只进日志）
    }
    if (err.code === "not_found" && err.path) {
      const name = baseName(err.path);
      return name ? t("error.not_found.path", { name }) : cm;
    }
    return cm;
  }
  const s = String(e ?? "").replace(/^Error:\s*/i, "");
  const nf = s.match(/^file not found:\s*(.*)$/i);
  if (nf) {
    const name = baseName(nf[1] || "");
    return name ? t("error.not_found.path", { name }) : t("error.not_found");
  }
  const ia = /invalid argument: ([A-Z_]+)/.exec(s); // 旧 Rust Invalid 串 → 子码文案（兼容分支）
  if (ia) {
    const rk = `error.invalid.${ia[1]}` as MessageKey;
    const rm = t(rk);
    if (rm !== rk) return rm;
    if (ia[1] === "CONFLICT") return t("error.conflict");
  }
  if (/unsupported/i.test(s)) return t("error.unsupported");
  if (/db mutex|database|sqlite/i.test(s)) return t("error.db");
  return s.length > 80 ? s.slice(0, 80) + "…" : s;
}

export function getArticleHtml(): string {
  return articleEl ? articleEl.innerHTML : "";
}

let articleEl: HTMLElement | null = null;
let marks: HTMLElement[] = [];
let pendingQuery = "";

export function registerArticle(el: HTMLElement | null) {
  articleEl = el;
}

/* ── 导出 PDF（FR-13.2）：在途互斥标记（同时驱动中央浮层）与打印前的正文就绪检查 ── */
export const [exportBusy, setExportBusy] = createSignal(false);
/** 自动更新：发现的版本号、更新提醒弹窗与下载/安装忙碌态（关于页读取） */
export const [updateAvailable, setUpdateAvailable] = createSignal<string | null>(null);
export const [updatePromptOpen, setUpdatePromptOpen] = createSignal(false);
export const [updateBusy, setUpdateBusy] = createSignal(false);

/* ── 打开文件夹扫描进行中浮层（需求方 2026-11-18 样例定稿「仅顶部小卡」）──
 * 值为正在扫描的目录路径；null=不在扫描。扫描走 Rust 后台线程，期间仅顶部小卡反馈，侧栏不动。 */
export const [scanBusy, setScanBusy] = createSignal<string | null>(null);

/** 阅读正文是否还有未达终态的图占位（mermaid/zenuml 渲染在途）→ 导出要拒绝，否则会拍到占位框 */
export function articlePendingFigures(): boolean {
  return !!articleEl?.querySelector("[data-mermaid]:not(.f-ready):not(.f-error)");
}

/** 懒加载图催熟（FR-13.2）：md.ts 产出的 loading=lazy 图在打印时可能尚未解码；
 *  全部转 eager 并等 decode()，总超时后不再等（缺图按现状打，导出不许挂死在这）。 */
export function primeArticleImages(timeoutMs = 3000): Promise<void> {
  if (!articleEl) return Promise.resolve();
  const imgs = [...articleEl.querySelectorAll<HTMLImageElement>("img")];
  imgs.forEach((i) => {
    if (i.loading === "lazy") i.loading = "eager";
  });
  const waits = imgs.map((i) => (i.decode ? i.decode().catch(() => undefined) : Promise.resolve()));
  return Promise.race([Promise.all(waits).then(() => undefined), new Promise<void>((r) => setTimeout(r, timeoutMs))]);
}

/** N-OBS-01：等笔记/画布嵌入全部完成（不再有 data-ow-state=loading）；超时按现状导出。 */
export function primeArticleObsidian(timeoutMs = 5000): Promise<void> {
  if (!articleEl) return Promise.resolve();
  const pending = () => !!articleEl?.querySelector('[data-ow-embed][data-ow-state="loading"]');
  if (!pending()) return Promise.resolve();
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      if (!pending() || Date.now() - t0 > timeoutMs) return resolve();
      setTimeout(tick, 60);
    };
    tick();
  });
}

/** 阅读窗底色 → `#RRGGBB`（导出 PDF 传给 Rust 当页边距衬底色；取不到按白纸）。 */
export function viewBgHex(): string {
  const v = articleEl?.closest?.(".view") ?? document.querySelector(".view");
  const bg = v ? getComputedStyle(v).backgroundColor : "";
  const m = bg.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (!m) return "#FFFFFF";
  const hex = (n: string) => Number(n).toString(16).padStart(2, "0");
  return "#" + hex(m[1]) + hex(m[2]) + hex(m[3]);
}

/** 等正文渲染稳定（2026-11-17 实测教训：长文档初排是渐进的——47k 字文档开文 2.5s 时
 *  只渲染了 15%，此刻导出 PDF 会缺后半正文。连续 N 次采样高度一致才算稳，超时兜底放行
 *  ——打印交给用户重试永远不如自己等一拍）。 */
export function waitArticleStable(sampleMs = 350, need = 3, maxMs = 15000): Promise<void> {
  if (!articleEl) return Promise.resolve();
  return new Promise((resolve) => {
    let same = 0;
    let last = -1;
    const t0 = Date.now();
    const tick = () => {
      const cur = articleEl ? articleEl.scrollHeight : 0;
      same = cur === last ? same + 1 : 0;
      last = cur;
      if (same >= need - 1 || Date.now() - t0 > maxMs) return resolve();
      setTimeout(tick, sampleMs);
    };
    tick();
  });
}

/* UI-01：设置窗/菜单/右键菜单也是「上层」——编辑态按 Esc 时只要有任何弹层压在上面，
 * 就绝不能走丢弃未保存内容的路径（此前漏了 settingsOpen 导致「按 Esc 想关设置，内容没了」） */
export function anyOverlayOpen() {
  return (
    updatePromptOpen() ||
    searchOpen() ||
    keysOpen() ||
    aboutOpen() ||
    propsOpen() ||
    imgSrc() != null ||
    pickReq() != null ||
    askReq() != null ||
    settingsOpen() ||
    translateOpen() ||
    menuOpen() != null ||
    ctxMenu() != null
  );
}

export function closeTopOverlay(): boolean {
  // 更新提醒置于最上层；升级进行中不允许用 Esc 藏掉进度
  if (updatePromptOpen()) {
    if (!updateBusy()) setUpdatePromptOpen(false);
    return true;
  }
  if (menuOpen()) {
    setMenuOpen(null);
    return true;
  }
  if (ctxMenu()) {
    setCtxMenu(null);
    return true;
  } // UI-07：Esc 收起右键菜单
  if (settingsOpen()) {
    setSettingsOpen(false);
    return true;
  }
  // 询问框（Esc=取消，零副作用）→ 选择对话框（§11 裁决链 v1.1）
  if (askReq()) {
    finishAsk(false);
    return true;
  }
  if (pickReq()) {
    finishPick(null);
    return true;
  }
  // 翻译对话框的取消确认也走 ask：ask 必须先于 translate 处理
  if (translateOpen()) {
    if (translateCloser?.()) return true;
    setTranslateOpen(false);
    return true;
  }
  if (searchOpen()) {
    setSearchOpen(false);
    clearHits();
    return true;
  }
  if (propsOpen()) {
    setPropsOpen(false);
    return true;
  }
  if (keysOpen()) {
    setKeysOpen(false);
    return true;
  }
  if (aboutOpen()) {
    setAboutOpen(false);
    return true;
  }
  if (imgSrc()) {
    setImgSrc(null);
    return true;
  }
  if (hitNavVisible()) {
    clearHits();
    return true;
  }
  return false;
}

/** 整篇高亮查询词（TreeWalker；与原型同实现） */
export function highlightAll(q: string) {
  if (!articleEl) return;
  const query = q.toLowerCase();
  const walker = document.createTreeWalker(articleEl, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      const t = n as Text;
      if (!t.parentElement || t.parentElement.tagName === "MARK") return NodeFilter.FILTER_REJECT;
      // MathJax/Mermaid 排版产物（svg/mjx-container）内部不许塞 <mark>——SVG 命名空间下会拆坏图形
      if (t.parentElement.closest("svg, mjx-container")) return NodeFilter.FILTER_REJECT;
      // 嵌入正文不属于宿主源文本坐标：搜索高亮/「第 N 处命中」不得扫进去（N-OBS-01 §9.5）
      if (t.parentElement.closest("[data-ow-embed]")) return NodeFilter.FILTER_REJECT;
      return t.data.toLowerCase().includes(query) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const n of nodes) {
    const data = n.data,
      dl = data.toLowerCase();
    let idx = dl.indexOf(query),
      pos = 0;
    const frag = document.createDocumentFragment();
    while (idx >= 0) {
      if (idx > pos) frag.appendChild(document.createTextNode(data.slice(pos, idx)));
      const m = document.createElement("mark");
      m.className = "hit";
      m.textContent = data.slice(idx, idx + q.length);
      frag.appendChild(m);
      pos = idx + q.length;
      idx = dl.indexOf(query, pos);
    }
    if (!frag.childNodes.length) continue;
    frag.appendChild(document.createTextNode(data.slice(pos)));
    n.replaceWith(frag);
  }
  marks = articleEl ? [...articleEl.querySelectorAll<HTMLElement>("mark.hit")] : [];
  setHitCount(marks.length);
  pendingQuery = q;
}

/** 跨文档跳转：先声明待高亮查询与目标节，Reader 渲染完成后 take 并应用 */
let pendingHighlightValue = "";
let pendingHit: { sec: number | null; text: string | null; line?: number | null } | null = null;
export function setPendingHighlight(
  q: string,
  hit?: { sec: number | null; text: string | null; line?: number | null },
) {
  pendingHighlightValue = q;
  pendingHit = hit ?? null;
}
export function takePendingHighlight(): [
  string,
  { sec: number | null; text: string | null; line?: number | null } | null,
] {
  const v: [string, typeof pendingHit] = [pendingHighlightValue, pendingHit];
  pendingHighlightValue = "";
  pendingHit = null;
  return v;
}

/* Reader 注册的章节导航（Alt+↑↓ / Home），避免 App 直接摸 DOM */
let sectionNav: { dir: (d: number) => void; toTop: () => void } | null = null;
export function registerSectionNav(h: { dir: (d: number) => void; toTop: () => void } | null) {
  sectionNav = h;
}
/* Reader 注册的搜索命中行定位：同文档搜索跳转按源码行精确落位（不再只到章节首命中） */
type SearchReveal = (line: number, sec: number | null, text: string | null) => void;
let searchReveal: SearchReveal | null = null;
export function registerSearchReveal(fn: SearchReveal | null) {
  searchReveal = fn;
}
export function revealSearchHit(line: number, sec: number | null, text: string | null) {
  searchReveal?.(line, sec, text);
}
export function navSection(d: number) {
  sectionNav?.dir(d);
}
export function navTop() {
  sectionNav?.toTop();
}

/* ── 阅读 ⇄ 编辑 滚动同步桥（v1.2：一把尺=小数源码行号 lineFloat；方案 §4.1(c)） ── */
export interface ViewBridge {
  /** 视口顶边（SYNC_TOP+epsilon）对应的小数源码行号；锚点表不可用时 null */
  topLine(): number | null;
  /** 阅读窗精确 scrollTop（内容与布局未变时用于无换算的原地还原） */
  scrollTop(): number | null;
}
export interface EditorBridge {
  /** 精确跳到小数行号：floor 行 scrollIntoView + 下一帧 coordsAtPos 贴顶校正 */
  jumpToLine(line: number): void;
  /** 跳到整数源码行（0 起）行首：阅读窗就地编辑 / 快速定位用 */
  jumpToLineStart(line: number): void;
  /** 光标落到该行行首；off=该行在阅读视口内的像素偏移 → 编辑视口把该行摆到同一窗口高度 */
  focusLineStart(line: number, offsetPx?: number | null): void;
  topLine(): number | null;
  /** 编辑器实时正文（P1-3）：保存/搜索按需取一次，不再每次按键复制整篇 */
  docText(): string;
  /** 整篇替换（源码格式化）：一次事务 → Ctrl+Z 可整体撤销；只替换公共首尾之外的中段，尽量保光标 */
  replaceAll(text: string): void;
  /** 右键菜单：当前是否有选区（格式/剪切/删除的可用性判定） */
  hasSelection(): boolean;
  /** 执行右键菜单命令；返回执行后是否仍有选区（列表连点时刷新置灰态） */
  runEditorCommand(cmd: EditorCmd): Promise<boolean>;
  /** 把键盘焦点还给编辑器（菜单动作 / 关闭后） */
  focusEditor(): void;
  /** 执行一次撤销；返回是否真的有历史可撤销（方案 v1.0，2026-11-23） */
  runUndo(): boolean;
  /** 执行一次重做；返回是否真的有历史可重做 */
  runRedo(): boolean;
  /** 当前光标所在行（1-based）：外部刷新后按行恢复 */
  cursorLine(): number;
  /** 外部刷新：整篇换内容并清空撤销历史；focus=false 用于阅读预览态 */
  reloadText(text: string, line: number, focus?: boolean): void;
  /** 编辑栏缩进按钮：有选区按选区行；无选区按当前行。有序列表随缩进重排序号。 */
  indentLines(outdent: boolean): void;
  /** 当前主选区（空选区返回 null）：格式化按钮据此决定整篇还是局部 */
  getSelection(): { from: number; to: number; text: string } | null;
  /** 局部格式化：替换指定区间（一次事务；Ctrl+Z 可撤销） */
  replaceRange(from: number, to: number, text: string): void;
}
let viewBridge: ViewBridge | null = null;
let editorBridge: EditorBridge | null = null;
export function registerViewBridge(b: ViewBridge | null) {
  viewBridge = b;
}
export function getViewBridge() {
  return viewBridge;
}
export function registerEditorBridge(b: EditorBridge | null) {
  editorBridge = b;
  // 撤销/重做可用性（方案 v1.0）：桥卸载（保存/放弃/切页签）即复位就绪与深度
  setEditorHistoryReady(!!b);
  if (!b) setEditorHistoryDepth(0, 0);
}
export function getEditorBridge() {
  return editorBridge;
}

/** 编辑器历史深度（瞬时视图状态，不进 store）：菜单「撤销/重做」的可用性来源 */
export const [editorUndoDepth, setEditorUndoDepth] = createSignal(0);
export const [editorRedoDepth, setEditorRedoDepth] = createSignal(0);
export const [editorHistoryReady, setEditorHistoryReady] = createSignal(false);
/** 当前是否处于可操作编辑器的模式（编辑态=true；预览/阅读=false——历史保留但菜单置灰） */
export const [editorHistoryEditable, setEditorHistoryEditable] = createSignal(false);
export function setEditorHistoryDepth(undo: number, redo: number) {
  setEditorUndoDepth(undo);
  setEditorRedoDepth(redo);
}
export function editorCanUndo() {
  return editorHistoryEditable() && editorHistoryReady() && editorUndoDepth() > 0;
}
export function editorCanRedo() {
  return editorHistoryEditable() && editorHistoryReady() && editorRedoDepth() > 0;
}

/* 外部修改提示（2026-11-27 方案）：notify 事件 → 顶部操作卡；冲突弹窗由 store 决定。
 * 只放瞬时视图状态：文件名/stamp 来自事件与当前文档，脏标记由 store 现算。 */
export interface FileChangeNotice {
  path: string;
  name: string;
  exists: boolean;
  mtime: number;
  size: number;
}
export const [fileChange, setFileChange] = createSignal<FileChangeNotice | null>(null);
export const [fileConflict, setFileConflict] = createSignal(false);
/** 进入编辑时暂存的"从阅读侧带来的行号"，EditorPane 挂载后消费 */
let pendingEditorJump: number | null = null;
export function setPendingEditorJump(line: number | null) {
  pendingEditorJump = line;
}
/** 编辑器挂载/跳转完成后的基线行（2026-11-24）：用来判断「用户是否在编辑里滚动过」。
 *  阅读⇄编辑未动时按像素还原阅读位置，避免 line↔px 往返的累计漂移。 */
let editorBaselineLine: number | null = null;
export function setEditorBaseline(line: number | null) {
  editorBaselineLine = line;
}
export function getEditorBaseline(): number | null {
  return editorBaselineLine;
}
/** 编辑器是否被用户滚动过（程序跳转/挂载不算）：false 时切回阅读按像素原地还原 */
let editorTouched = false;
export function setEditorTouched(v: boolean) {
  editorTouched = v;
}
export function getEditorTouched(): boolean {
  return editorTouched;
}
export function takePendingEditorJump(): number | null {
  const v = pendingEditorJump;
  pendingEditorJump = null;
  return v;
}
/** 阅读窗就地编辑的"光标落点行"（0 起）：视口照常按阅读顶行同步，挂载后把光标补到该行行首。
 *  off = 目标行在阅读视口内的像素偏移（顶部到行顶）：编辑器把该行摆到同一窗口高度（等高对齐）。 */
let pendingEditorCursor: { line: number; off: number | null } | null = null;
export function setPendingEditorCursor(line: number | null, off: number | null = null) {
  pendingEditorCursor = line == null ? null : { line, off };
}
export function takePendingEditorCursor(): { line: number; off: number | null } | null {
  const v = pendingEditorCursor;
  pendingEditorCursor = null;
  return v;
}

/* 逐块锚点补偿与排版落定标记在 lib/nav.ts（渲染模块只依赖 nav，不经 ui.tsx——ui 含 solid 信号，
 * node --experimental-strip-types 测试链不解析 .tsx）。 */

/** 导出清洗（方案 §4.5）：块锚/预估高度是阅读窗内部坐标，导出文件一律剥除。
 *  md.ts 产出的 min-height 恰为占位预估串，按同形状剥；data-sec/data-task 保留（PDF 书签/回写依赖）。 */
export function cleanExportHtml(html: string): string {
  return (
    html
      // N-OBS-01：Wiki 链接导出为纯文本 span（P0/P1 不写死链；嵌入正文已静态化）
      .replace(/<a\b[^>]*\bclass="[^"]*\bow-link\b[^"]*"[^>]*>([\s\S]*?)<\/a>/g, '<span class="ow-link">$1</span>')
      // 音视频不随行导出：换成文件名文本，避免留下 asset: 死链
      .replace(
        /<(audio|video)\b[^>]*\bdata-ow-target="([^"]*)"[^>]*>[\s\S]*?<\/\1>/g,
        '<span class="ow-media-missing">$2</span>',
      )
      .replace(/ data-ow-[a-z-]+="[^"]*"/g, "")
      .replace(/ data-block-id(?:-dup)?="[^"]*"/g, "")
      .replace(/<button\b[^>]*\bclass="ofc-open"[^>]*>[\s\S]*?<\/button>/g, "")
      .replace(/ data-folio-local="[^"]*"/g, "")
      .replace(/ data-line-start="-?\d+" data-line-end="-?\d+"/g, "")
      .replace(/ style="min-height:\d+px"/g, "")
  ); // 仅 f-block 占位预估用此形状（md.ts 单点产出）
}
export function currentQuery() {
  return pendingQuery;
}

export function showHitNav(startIdx: number) {
  setHitIdx(Math.max(0, Math.min(startIdx, Math.max(0, marks.length - 1))));
  setHitNavVisible(marks.length > 0);
  focusMark(hitIdx());
}

/** 只同步浮动条起点与当前标记，不滚动（跨文档搜索已按源码行一次落位，不能再触发第二段滚动） */
export function setHitNav(startIdx: number, flash = false) {
  setHitIdx(Math.max(0, Math.min(startIdx, Math.max(0, marks.length - 1))));
  setHitNavVisible(marks.length > 0);
  marks.forEach((m) => m.classList.remove("cur", "search-flash"));
  const m = marks[hitIdx()];
  if (m) {
    m.classList.add("cur");
    if (flash) flashMark(m);
  }
}

/** 某节范围内第一个命中 mark 的下标；找不到返回 0（浮动条起始位置） */
export function firstMarkOfSection(secAnchor: number | null, secText: string | null): number {
  if (!articleEl || !marks.length) return 0;
  let from: Element | null = null;
  if (secAnchor != null) from = articleEl.querySelector(`[data-sec="${secAnchor}"]`);
  if (!from && secText) {
    const want = stripOwBlockIdText(secText);
    from =
      [...articleEl.querySelectorAll("h1,h2,h3,h4,h5,h6")].find(
        (x) => !x.closest("[data-ow-embed]") && stripOwBlockIdText(x.textContent || "") === want,
      ) || null;
  }
  if (!from) return 0;
  let to: Element | null = from.nextElementSibling;
  while (to && !/^H[1-6]$/.test(to.tagName)) to = to.nextElementSibling;
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i];
    if (!(from.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (to && !(to.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_PRECEDING)) continue;
    return i;
  }
  return 0;
}

/** 当前命中闪一次背景（伪元素动画），结束后回到普通命中底色 */
function flashMark(m: HTMLElement) {
  m.classList.remove("search-flash");
  void m.offsetWidth; // 连续定位/连点 F3 时重启动画
  m.classList.add("search-flash");
  m.addEventListener("animationend", () => m.classList.remove("search-flash"), { once: true });
}

function focusMark(i: number) {
  marks.forEach((m) => m.classList.remove("cur", "search-flash"));
  const m = marks[i];
  if (m) {
    m.classList.add("cur");
    flashMark(m);
    m.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

export function stepHit(d: number) {
  if (!marks.length) return;
  const n = (hitIdx() + d + marks.length) % marks.length;
  setHitIdx(n);
  focusMark(n);
}

export function clearHits() {
  if (articleEl) {
    articleEl.querySelectorAll("mark.hit").forEach((m) => m.replaceWith(...m.childNodes));
    articleEl.normalize();
  }
  marks = [];
  pendingQuery = "";
  setHitCount(0);
  setHitIdx(0);
  setHitNavVisible(false);
}

export function escapeAttr(s: string) {
  return escapeHtml(s);
}

/* ── 阅读标注书签（方案 2026-11-30）：Reader 解析后的视图供侧栏展示；侧栏点击经桥回跳 ── */
export interface AnnoItem {
  id: string;
  /** 1 起源码行号 */
  line: number;
  state: "ok" | "moved" | "dead";
  /** 选择文本（侧栏卡片标题，替代章节名；2026-12-01 需求） */
  quote: string;
  section: string;
  note: string;
  color: BookmarkColor;
}
export const [annoItems, setAnnoItems] = createSignal<AnnoItem[]>([]);
let annoGoto: ((id: string) => void) | null = null;
export function registerAnnoGoto(fn: ((id: string) => void) | null) {
  annoGoto = fn;
}
export function gotoAnno(id: string) {
  annoGoto?.(id);
}
