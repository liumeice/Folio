/* 跨组件共享的动作（标题栏菜单、快捷键、按钮都调这里） */

import type { ImageRef } from "./api";
import { api } from "./api";
import { leafNameOf, validateDirName, validateFileName } from "./filename";
import { detectContentLang } from "./i18n/detect.ts";
import { formatNumber } from "./i18n/format.ts";
import { locale, type MessageKey, t, tp } from "./i18n/index.ts";
import { stripOwBlockIdText } from "./obsidian";
import { leaf, normalizeRoot, parseFolioUrl, sameDir } from "./paths";
import { pdfExportName } from "./pdfname";
import type { Store } from "./store";
import type { DocMeta, FormatOptions, FormatResult, OpenKind, OpenSource } from "./types";
import * as ui from "./ui";
import { checkForUpdate, classifyUpdateError, UPDATE_LAST_CHECK_KEY } from "./updater";

/** 选择统一入口：2026-11-17 起恢复 Windows 原生系统对话框（tauri-plugin-dialog），
 *  替代 2026-11-16 的应用内 PickDialog；文件模式多选，目录模式单选目录。
 *  浏览器回退层仍走遗留 input（浏览器自身行为，mock 也没有磁盘树）。 */
export async function pickPaths(mode: "files" | "dir"): Promise<string[] | null> {
  if (mode === "files") {
    if (api.isTauriRuntime()) {
      const ps = await api.pickFiles();
      return ps.length ? ps : null;
    }
    const p = await api.pickFile();
    return p ? [p] : null;
  }
  const d = await api.pickFolder();
  return d ? [d] : null;
}

/** 文件→新建文档：创建内存草稿（应用数据目录 drafts/，不进库不进树），打开并直接进编辑。
 *  首次保存（store.save 的草稿拦截）才弹「保存」对话框确认文件名与目录；取消=不保存继续编辑。 */
export async function newDoc(s: Store) {
  try {
    const p = await api.newDocDraft();
    ui.markDraftPath(p);
    await s.openPath(p);
    s.setSide("outline");
    if (s.mode() !== "edit") s.toggleEdit();
    s.toast(t("act.newDocCreated"));
  } catch (e) {
    s.toast(t("act.newFailed") + String(e));
  }
}

export async function pickAndOpen(s: Store) {
  const ps = await pickPaths("files");
  if (!ps?.length) return;
  let list = ps;
  let clipped = false;
  if (ps.length > 100) {
    list = ps.slice(0, 100);
    clipped = true;
  } // FR-1.2 批量上限
  // 反序逐个走「打开」漏斗：其余登记 + 进历史，最后打开的第一个即当前展示
  for (const p of [...list].reverse()) {
    try {
      await s.openPath(p);
    } catch (e) {
      s.toast(t("act.openFailed") + String(e));
    }
  }
  s.setSide("outline"); // 2026-11-16：打开文件后自动切到大纲面板（与打开文件夹→文档库对称）
  if (clipped) s.toast(t("app.toast.manyFiles", { count: formatNumber(100) }));
  if (list.length > 1) s.toast(tp("act.openedDocs", list.length, { count: formatNumber(list.length) }));
}

/* ── 源码自动格式化（《Folio 源码自动格式化方案》v1.0 §5.1，2026-11-18）──
 * 权威实现在 Rust（crates/folio-core/src/format.rs）；这里只负责触发与应用：
 *  - 编辑态：一次 CodeMirror 事务就地替换，Ctrl+Z 可整体撤销；
 *  - 阅读态：先按当前内存正文格式化，确有变化才进入编辑态展示结果（无变化不打扰模式）；
 *  - 只改内存、绝不写盘（手动保存纪律）；大纲/统计按格式化后文本立即换新。 */
const FORMAT_OPTIONS: FormatOptions = {
  eol: "preserve", // 保持原文件 CRLF/LF
  maxBlankLines: 1, // 连续空行压到 1 条
  normalizeHeadings: true, // ##标题 → ## 标题
  normalizeLists: true, // -item / 1.item / - [x]done 补空格
  normalizeQuotes: true, // >quote → > quote
  normalizeFences: true, // 围栏语言小写 + 未闭合补闭合
  trimTableCells: true, // 表格单元格首尾空白
  ensureFinalNewline: true, // 文末恰好一个换行
};

/** 等编辑器挂载（阅读态切编辑是懒加载组件，桥要等 Suspense 落定） */
function waitEditorBridge(ms = 1500): Promise<ui.EditorBridge | null> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      const b = ui.getEditorBridge();
      if (b) return resolve(b);
      if (Date.now() - t0 >= ms) return resolve(null);
      setTimeout(tick, 30);
    };
    tick();
  });
}

/** 并发守卫（评审 P3-3）：快速连按两次 Shift+Alt+F 不产生两个在途请求 */
let formatBusy = false;

/** 格式化 warning：Rust/TS 侧只传稳定 code（unclosed_fence / unclosed_math / demo_noop），
 *  文案按 format.warn.<code> 查目录（设计 §4.6 完善性检查 P4b 定夺）；未知码原样显示并告警。 */
function warnText(code: string): string {
  const k = `format.warn.${code}` as MessageKey;
  const m = t(k);
  if (m === k && import.meta.env?.DEV && typeof console !== "undefined")
    console.warn("[format] unknown warning code:", code);
  return m === k ? code : m;
}
const warnJoin = (ws: string[]): string => ws.map(warnText).join(t("format.warnSep"));

export async function formatDocument(s: Store) {
  if (formatBusy) {
    s.toast(t("format.busy"));
    return;
  }
  formatBusy = true;
  try {
    await runFormat(s);
  } finally {
    formatBusy = false;
  }
}

async function runFormat(s: Store) {
  const cur = s.current();
  if (!cur) {
    s.toast(t("format.noDoc"));
    return;
  }
  const docId = cur.meta.id;
  const inEdit = s.mode() === "edit";
  // v1.1：会话期（编辑或预览）都从编辑器读草稿，格式化不吃磁盘旧文
  const bridge = inEdit || s.editorSessionAlive() ? ui.getEditorBridge() : null;
  if (inEdit && !bridge) {
    s.toast(t("format.editorNotReady"));
    return;
  }
  const src = bridge ? bridge.docText() : cur.src;

  let r: FormatResult;
  try {
    r = await api.formatMarkdown(src, FORMAT_OPTIONS);
  } catch (e) {
    s.toast(t("format.failed") + ui.fmtErr(e));
    return;
  }
  if (s.current()?.meta.id !== docId) return; // 格式化期间已切换文档：结果作废
  if (!r.changed) {
    // 完善性检查 §7.2：警告可能多条（围栏补闭合、$$ 未闭合等），合并展示而不是只显示第一条
    s.toast(r.warnings.length ? warnJoin(r.warnings) : t("format.alreadyClean"), r.warnings.length ? 3200 : undefined);
    return;
  }

  if (inEdit) {
    // 格式化期间用户可能继续输入或退出编辑：两者都放弃本次结果，绝不覆盖现场
    if (s.mode() !== "edit") {
      s.toast(t("format.leftEdit"));
      return;
    }
    const b = ui.getEditorBridge();
    if (!b) {
      s.toast(t("format.editorNotReady"));
      return;
    }
    if (b.docText() !== src) {
      s.toast(t("format.changedDuring"));
      return;
    }
    b.replaceAll(r.text);
  } else {
    // 阅读态：确有变化才进编辑态——结果可见，且 Ctrl+Z 能整体撤销
    s.enterEdit();
    const b = await waitEditorBridge(2500);
    if (!b) {
      // 评审 P2-3：编辑器没挂载成功时退回阅读态，不留用户停在未格式化的编辑模式
      if (s.current()?.meta.id === docId && s.mode() === "edit") s.cancelEdit();
      s.toast(t("format.editorNotReadyReturned"));
      return;
    }
    if (s.current()?.meta.id !== docId || s.mode() !== "edit") return;
    b.replaceAll(r.text);
  }
  s.applyFormatted(r);
  const msg = tp("format.changed", r.changedLines, { count: formatNumber(r.changedLines) });
  s.toast(r.warnings.length ? `${msg}（${warnJoin(r.warnings)}）` : msg, 3200);
}

/** 编辑栏「格式化」按钮（2026-11-27 编辑窗口优化）：
 *  无选区 = 整篇（走既有 formatDocument，编辑态不退出）；有选区 = 只格式化选中文本，
 *  结果以一次事务替换选区，Ctrl+Z 一步撤销。格式化期间的并发守卫与整篇一致。 */
export async function formatSelectionOrDocument(s: Store) {
  const b = ui.getEditorBridge();
  if (!b) {
    s.toast(t("format.editorNotReady"));
    return;
  }
  const sel = b.getSelection();
  if (!sel) {
    await formatDocument(s);
    return;
  }
  if (formatBusy) {
    s.toast(t("format.busy"));
    return;
  }
  formatBusy = true;
  try {
    await runFormatSelection(s, sel);
  } finally {
    formatBusy = false;
  }
}

async function runFormatSelection(s: Store, sel: { from: number; to: number; text: string }) {
  const cur = s.current();
  if (!cur) {
    s.toast(t("format.noDoc"));
    return;
  }
  const docId = cur.meta.id;
  const b0 = ui.getEditorBridge();
  if (!b0) {
    s.toast(t("format.editorNotReady"));
    return;
  }
  const full = b0.docText();
  let r: FormatResult;
  try {
    r = await api.formatMarkdown(sel.text, FORMAT_OPTIONS);
  } catch (e) {
    s.toast(t("format.failed") + ui.fmtErr(e));
    return;
  }
  if (s.current()?.meta.id !== docId) return; // 切换文档：结果作废
  if (s.mode() !== "edit") {
    s.toast(t("format.leftEdit"));
    return;
  }
  const b = ui.getEditorBridge();
  if (!b || b.docText() !== full) {
    s.toast(t("format.changedDuring"));
    return;
  }
  if (!r.changed) {
    s.toast(r.warnings.length ? warnJoin(r.warnings) : t("format.alreadyClean"), r.warnings.length ? 3200 : undefined);
    return;
  }
  b.replaceRange(sel.from, sel.to, r.text);
  const msg = tp("format.changed", r.changedLines, { count: formatNumber(r.changedLines) });
  s.toast(r.warnings.length ? `${msg}（${warnJoin(r.warnings)}）` : msg, 3200);
}

/** 外部唤起统一分流：深链 / 目录 / 文件 / 缺失。运行中事件带 kind/source，冷启动走 pathKind。 */
export async function openExternalPath(
  s: Store,
  raw: string,
  sec: string | null = null,
  known?: OpenKind,
  source?: OpenSource,
): Promise<void> {
  if (raw.startsWith("folio://")) {
    const parsed = parseFolioUrl(raw);
    if (!parsed) return;
    if (parsed.slug) {
      await s.openSlug(parsed.slug, parsed.sec);
      return;
    }
    if (parsed.path) {
      const k = await api.pathKind(parsed.path).catch(() => "missing" as const);
      if (k === "dir") {
        s.toast(t("act.openPath.deepLinkDir"));
        return;
      }
      if (k === "file") {
        await s.openPath(parsed.path, parsed.sec);
        return;
      }
      s.toast(t("act.openPath.missing", { name: leaf(parsed.path) }));
    }
    return;
  }

  // 冷启动没有 Rust 事件载荷，pathKind 返回 "dir"；统一映射到 OpenKind 的 "folder"
  const probed = known ?? (await api.pathKind(raw).catch(() => "missing" as const));
  const kind: OpenKind = probed === "dir" ? "folder" : probed;
  // 深链只开文档：运行中的 folio-open 事件带 source=deep-link，目录一律拒绝
  if (source === "deep-link" && kind === "folder") {
    s.toast(t("act.openPath.deepLinkDir"));
    return;
  }
  if (kind === "folder") {
    // 资源管理器右键「用 Folio 打开」是明确指向该目录的动作：直接切换，不弹切换确认；
    // 左侧同时回到「文件夹」页签（2026-12-04 需求方定夺）
    s.setSide("library");
    await openFolderByPath(s, raw, { rescanSame: false, confirm: false });
    return;
  }
  if (kind === "file") {
    await s.openPath(raw, sec);
    return;
  }
  if (kind === "slug") {
    await s.openSlug(raw, sec);
    return;
  }
  s.toast(t("act.openPath.missing", { name: leaf(raw) }));
}

export interface OpenFolderOpts {
  /** true = 「打开文件夹…」选择器；重选当前目录时仍重扫 */
  rescanSame?: boolean;
  /** false = 跳过「切换文件夹？」确认（资源管理器右键＝明确指向，直接切换）；默认 true */
  confirm?: boolean;
}

let folderChain: Promise<void> = Promise.resolve();

/** 所有文件夹扫描的唯一入口：串行队列，避免库根/库成员交错。 */
export function openFolderByPath(s: Store, raw: string, opts: OpenFolderOpts = {}): Promise<void> {
  const run = folderChain.then(() => doOpenFolderByPath(s, raw, opts));
  folderChain = run.catch(() => undefined);
  return run;
}

/** 「打开文件夹…」= 切换文档库（v4 单库策略：同时只允许一个库根）。
 *  顺序是"先选后确认"：选完目录才弹应用内询问框（新旧两路径同屏才有比较价值），
 *  取消/✕/点遮罩/Esc 都零副作用（旧库继续开着）。文案白话口径见 UI 规范 v1.1 §8.6。 */
async function doOpenFolderByPath(s: Store, raw: string, opts: OpenFolderOpts): Promise<void> {
  const dir = normalizeRoot(raw);
  const cur = s.roots()[0] ?? null;

  if (cur && sameDir(cur, dir) && !opts.rescanSame) {
    s.setSide("library"); // 明确打开文件夹的动作，左侧回到「文件夹」页签
    s.toast(t("act.openFolder.alreadyOpen", { name: leaf(dir) }), 1600);
    return;
  }

  if (cur && !sameDir(cur, dir) && opts.confirm !== false) {
    let n = 0;
    try {
      n = await api.mdCount(dir);
    } catch {
      /* 计数失败不拦确认 */
    }
    const cn = s.docs().filter((d) => d.inLibrary && !d.builtin).length;
    const ok = await ui.ask({
      icon: "i-folder-open",
      title: t("act.switchFolder.title"),
      sub: t("act.switchFolder.sub"),
      rows: [
        [t("act.switchFolder.rowCur"), t("act.switchFolder.curValue", { name: cur, count: formatNumber(cn) })],
        [t("act.switchFolder.rowTarget"), t("act.switchFolder.targetValue", { name: dir, count: formatNumber(n) })],
      ],
      // 旧版两行字符串拼接合并为整句 key（P4b 片段合并口径，对照表 v2.0 #21+#22）
      note: t("act.switchFolder.note"),
      ok: t("act.switchFolder.title"),
    });
    if (!ok) return;
  }

  ui.setScanBusy(dir); // 扫描进行中顶部小卡（需求方 2026-11-18 定稿「仅顶部小卡」；扫描走 Rust 后台线程，动画不停）
  try {
    const r = await api.scanFolder(dir);
    s.saveSettings({ libraryRoot: dir });
    await s.refreshDocs();
    s.setSide("library"); // 2026-11-16：打开/切换文件夹后自动切到文档库面板，让结果立刻可见
    // P0：不完整扫描已保留未读登记；不显示“已打开”成功口径，避免界面说谎
    if (!r.complete) {
      s.toast(
        r.truncated
          ? t("act.scan.truncatedIncomplete", { count: formatNumber(r.truncated) })
          : t("act.scan.incomplete", {
              ioErrors: formatNumber(r.ioErrors),
              readFailed: formatNumber(r.readFailed),
            }),
        3200,
      );
      return;
    }
    // PERF-01：截断口径真实化——truncated>0 时明说"还有多少没登记"，不再让 UI 宣称假数字
    const truncNote = r.truncated
      ? t("act.scan.truncated", { indexed: formatNumber(r.total - r.truncated), truncated: formatNumber(r.truncated) })
      : "";
    // 扫描成功通知停留 1s（需求方 2026-11-18）：刚完成大扫描，视线要回到内容上，一句话扫过即可
    if (r.prevRoot) {
      s.toast(
        t("act.scan.switched", {
          name: leaf(r.root),
          total: formatNumber(r.total),
          trunc: r.truncated ? t("act.scan.truncFlag") : "",
          prev: leaf(r.prevRoot),
          demoted: formatNumber(r.prevDemoted),
        }),
        1000,
      );
    } else if (cur && sameDir(cur, dir)) {
      s.toast(
        t("side.library.rescanResult", {
          name: leaf(dir),
          inserted: formatNumber(r.inserted),
          updated: formatNumber(r.updated),
          unchanged: formatNumber(r.unchanged),
          removed: formatNumber(r.removed),
        }) +
          (r.skipped ? t("side.library.rescanSkipped", { count: formatNumber(r.skipped) }) : "") +
          truncNote,
        1000,
      );
    } else {
      s.toast(t("act.scan.opened", { name: leaf(dir), total: formatNumber(r.total), trunc: truncNote }), 1000);
    }
  } catch (e) {
    if (ui.apiErrorCode(e) === "scan_busy") s.toast(t("act.scan.busy"));
    else s.toast(t("act.scan.failed") + ui.fmtErr(e));
  } finally {
    ui.setScanBusy(null); // 统计通知（成功口径含篇数/失败原因）此刻接管，小卡退场
  }
}

export async function pickFolderAndScan(s: Store) {
  // 原生选择框打开前先记住文档库树的滚动位置：选择框抢焦点/扫描都可能把树夹回顶部。
  ui.holdLibScroll();
  try {
    const ps = await pickPaths("dir");
    if (!ps?.length) return;
    await openFolderByPath(s, ps[0], { rescanSame: true });
  } finally {
    ui.finishLibScrollHold(); // 取消选择也回填；换库根时由 takeLibScrollRestore 丢弃
  }
}

export async function quitApp(s: Store) {
  // UI-02 全链路：先同步等待阅读位置落盘（此前只在 beforeunload 里 void 异步刷，关窗时未必写完），
  // 再做脏检查。标题栏 ✕ / 菜单退出 / Alt+F4（经 Rust CloseRequested 广播）现在共用这一条路径。
  try {
    await s.flushPosition();
  } catch {
    /* 位置写盘失败不拦退出 */
  }
  await s.flushSettings(); // 设置滑杆的防抖写入在退出前必须落地
  if (s.dirty()) {
    // 三钮形态（需求方 2026-11-18）：「取消」= 关对话框回主界面；「放弃保存」= 不写盘直接退；
    // 「保存退出」= 先落盘再退。Esc / ✕ / 点遮罩空白恒=取消，零副作用。
    // 保存失败或冲突框里点了取消 ⇒ 不退出（退出不能吃掉内容，§6.8 同根纪律）。
    const r = await ui.ask({
      icon: "i-info",
      title: t("act.quit.title"),
      note: t("act.quit.note"),
      notePlain: true,
      buttons: [
        { label: t("act.quit.discard"), value: "discard" },
        { label: t("act.quit.save"), value: "save", primary: true },
      ],
    });
    if (r === "save") {
      if (!(await s.save())) return;
    } else if (r !== "discard") return;
  }
  if (s.isTauri) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    // destroy 而非 close：close 会再触发 CloseRequested → Rust 拦截 → 又广播事件 → 死循环；
    // destroy 不再走 CloseRequested，直接关窗（需要 capability core:window:allow-destroy）
    await getCurrentWindow().destroy();
  } else {
    s.toast(t("act.quit.browserDemo"));
  }
}

// toggleTheme（深/浅二态互斥钮）退役（2026-11-16）：主题三选走「查看→主题▸」子菜单与设置配色卡，
// 直接 s.saveSettings({ theme:"dark"|"light"|"sepia" })，两入口天然同步（App 的 theme effect）。

/** 「帮助 → Folio 使用指南」：打开内置 guide.md（Rust setup 解到应用数据目录并登记为 builtin）。
 *  先查登记表（builtin 优先，防同名用户文档抢占）；查不到走 slug 兜底（未命中由 openSlug 自带提示）。
 *  浏览器回退层的 demo/guide.md 同路径口径，一并命中。 */
export async function openGuide(s: Store) {
  const isGuide = (p: string) => /(^|[\\/])guide\.md$/i.test(p);
  const g = s.docs().find((d) => d.builtin && isGuide(d.path)) ?? s.docs().find((d) => isGuide(d.path));
  if (g) {
    await s.openPath(g.path);
    return;
  }
  await s.openSlug("guide");
}

/** 「帮助 → 检查更新」：发现新版本弹提醒框；无更新/失败用 toast 反馈。
 *  已发现版本时直接回到提醒框，不重复联网；下载/安装由 UpdatePrompt 负责。 */
export async function checkForUpdates(s: Store) {
  if (ui.updateBusy()) return;
  if (ui.updateAvailable()) {
    ui.setUpdatePromptOpen(true);
    return;
  }
  ui.setUpdateBusy(true);
  try {
    const version = await checkForUpdate();
    localStorage.setItem(UPDATE_LAST_CHECK_KEY, String(Date.now()));
    if (version) {
      ui.setUpdateAvailable(version);
      ui.setUpdatePromptOpen(true);
    } else {
      ui.setUpdateAvailable(null);
      s.toast(t("about.update.latest"));
    }
  } catch (e) {
    const kind = classifyUpdateError(e);
    s.toast(kind === "signature" ? t("about.update.signatureFailed") : t("about.update.failed"));
  } finally {
    ui.setUpdateBusy(false);
  }
}

export function copyDeepLink(s: Store) {
  const cur = s.current();
  if (!cur) {
    s.toast(t("side.status.noDoc"));
    return;
  }
  // 显示与复制都用可读原文（§10.9 v1.1）：中文 slug/标题不 percent 编码——
  // 消费端 parse_folio 本就 percent-decode（不编码时解码是恒等），粘贴进浏览器由浏览器自动编码。
  const link = "folio://open?doc=" + cur.meta.slug;
  const sec = s.activeSec();
  const raw = sec != null ? cur.outline[sec - 1]?.text : null;
  const secText = raw != null && s.settings().obsidianSyntax ? stripOwBlockIdText(raw) : raw;
  const full = secText ? link + "&sec=" + secText : link;
  navigator.clipboard
    ?.writeText(full)
    .then(() => ui.showCopied(t("side.status.linkCopied"), full)) // 中央浮层 2s 自隐（不再贴状态栏弹 toast）
    .catch(() => s.toast(t("act.clipboardUnavailable") + full));
}

/** 撤销 / 重做（《Folio-编辑窗撤销/重做功能方案》v1.0，2026-11-23）：
 *  仅编辑态；无历史或编辑器未挂载时静默返回。是否可用由菜单禁用态与快捷键守卫负责，
 *  这里不弹 toast（避免重复提示）。 */
export function undoDocument(s: Store): boolean {
  if (s.mode() !== "edit") return false;
  return ui.getEditorBridge()?.runUndo() ?? false;
}
export function redoDocument(s: Store): boolean {
  if (s.mode() !== "edit") return false;
  return ui.getEditorBridge()?.runRedo() ?? false;
}

export function openSearchFromAnywhere() {
  ui.setSearchOpen(true);
}

/** 系统原生确认框退役（2026-11-16）：一律走应用内询问框（§8.6）。
 *  多行 msg 原文进说明盒（CSS 保留换行）。取消=false，零副作用。 */
export async function confirmBox(msg: string, title = "Folio"): Promise<boolean> {
  return (await ui.ask({ icon: "i-info", title, note: msg, ok: t("common.action.ok") })) === true;
}

/** 在系统文件管理器中打开所在目录（FR-10.2） */
export async function revealInFolder(path: string, s: Store) {
  if (!api.isTauriRuntime()) {
    s.toast(t("act.reveal.browserDemo"));
    return;
  }
  try {
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path);
  } catch {
    s.toast(t("act.reveal.failed"));
  }
}

/** 目录树右键「重命名」（《Folio-目录树文件重命名方案》§4）：
 *  本地先拦一道校验（人话文案），过 IPC 让 Rust 权威校验 + 磁盘改名 + 落库，
 *  成功后 store.applyRenamed 同步清单/页签/历史/当前文档，再补一次全量刷新对齐 DB。
 *  返回 true=已改名或同名空操作（调用方收起编辑态）；false=校验或写盘被拒（保持现场）。
 *  失败一律顶部提示原因（铁律：提示不进窗口底沿），且原名保持不动（Rust 侧回滚保证）。 */
export async function renameFile(s: Store, meta: DocMeta, newName: string): Promise<boolean> {
  const name = newName.trim();
  const bad = validateFileName(name);
  if (bad) {
    s.toast(t(`filename.error.${bad}` as MessageKey));
    return false;
  }
  if (name === meta.fileName) return true; // 完全同名 = 空操作（只改大小写不算）
  try {
    const next = await api.renameDoc(meta.path, name);
    s.applyRenamed(meta.path, next);
    void s.refreshDocs();
    s.toast(t("act.rename.done", { name: next.fileName }));
    return true;
  } catch (e) {
    // P4a：Rust 权威拒绝为 {code:"invalid", reason}，fmtErr 直接查 filename 同文案（error.invalid.<reason>）
    s.toast(t("act.rename.failed") + ui.fmtErr(e));
    return false;
  }
}

/** 目录树文件夹「重命名」（增强 2026-11-20）：交互与文件同线（Enter/失焦提交、Esc 取消），
 *  校验少一条扩展名规则；成功后 store.applyRenamedFolder 搬整个子树 + refreshDocs 对齐 roots。 */
export async function renameFolder(s: Store, oldPath: string, newName: string): Promise<boolean> {
  const name = newName.trim();
  const bad = validateDirName(name);
  if (bad) {
    s.toast(t(`filename.error.${bad}` as MessageKey));
    return false;
  }
  if (name === leafNameOf(oldPath)) return true; // 完全同名 = 空操作（只改大小写不算）
  try {
    const next = await api.renameDir(oldPath, name);
    s.applyRenamedFolder(oldPath, next);
    void s.refreshDocs();
    s.toast(t("act.rename.folderDone", { name }));
    return true;
  } catch (e) {
    // P4a：Rust 权威拒绝为 {code:"invalid", reason}，fmtErr 直接查 filename 同文案（error.invalid.<reason>）
    s.toast(t("act.rename.failed") + ui.fmtErr(e));
    return false;
  }
}

/* 导出 PDF（FR-13.2）：把当前阅读视图按屏幕样式打成 PDF（A4，大纲 h1–h6 → PDF 书签，
 * 整页底色=阅读窗底色——页边距环带由 Rust 临时改 WebView2 衬底实现「边框随主题」）。
 * 守卫顺序即契约：无文档/在途提前退；编辑态先切回阅读；渲染稳定等待后再复检图表；
 * 正文=屏幕所见（含未保存草稿）；取消保存对话框=零副作用。版式在 app.css `@media print`。 */
export async function exportPdf(s: Store) {
  const cur = s.current();
  if (!cur) {
    s.toast(t("act.export.noDoc"));
    return;
  }
  if (ui.exportBusy()) {
    s.toast(t("act.export.busy"));
    return;
  }
  if (s.mode() === "edit") {
    s.toggleEdit();
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  }
  if (!ui.getArticleHtml()) {
    s.toast(t("act.export.notDisplayed"));
    return;
  }
  if (ui.articlePendingFigures()) {
    s.toast(t("act.export.diagramsPending"));
    return;
  }
  ui.clearHits();
  let target: string | null = null;
  try {
    target = await api.pickSavePath(pdfExportName(cur.meta.fileName));
  } catch (e) {
    s.toast(t("act.export.failed") + ui.fmtErr(e));
    return;
  }
  if (!target) return; // 用户取消
  if (!/\.pdf$/i.test(target)) target += ".pdf"; // 对话框里删了后缀也兜住
  ui.setExportBusy(true);
  const prevTitle = document.title;
  try {
    await ui.waitArticleStable(); // 长文档初排渐进：截在半途会缺后半正文
    if (ui.articlePendingFigures()) {
      s.toast(t("act.export.diagramsPending"));
      return;
    }
    await ui.primeArticleObsidian();
    await ui.primeArticleImages();
    document.title = cur.meta.title; // PDF 书签根节点取 <title>——洗净文件名尾巴
    await api.exportPdf(target, ui.viewBgHex()); // 页边距衬底 = 阅读窗底色（边框随主题）
    ui.showCopied(t("act.export.pdfDone"), target); // 中央浮层（铁律：不贴窗口底沿）
  } catch (e) {
    s.toast(t("act.export.failed") + ui.fmtErr(e));
  } finally {
    document.title = prevTitle;
    ui.setExportBusy(false);
  }
}

/* 导出单文档为自包含 HTML（FR-13.1）。样式为独立精简集，与阅读视图观感一致但不含主题变量。 */
const EXPORT_CSS = `
body{margin:0;background:#FCFCFD;color:#18212F;font-family:Georgia,'Noto Serif SC','Segoe UI','Microsoft YaHei UI',serif}
article{max-width:820px;margin:0 auto;padding:40px 24px 80px;line-height:1.85;font-size:16px}
h1{font-size:30px;line-height:1.3;margin:6px 0}h2{font-size:22px;border-bottom:1px solid #C2CBDA;padding-bottom:8px;margin:34px 0 12px}
h3{font-size:17.5px;margin:26px 0 8px}h4,h5,h6{font-size:13px;margin:16px 0 6px;color:#46536A}
p{margin:0 0 15px}a{color:#0D9488}code{font-family:Consolas,monospace;font-size:.85em;background:#EDF3F2;color:#0B6156;border:1px solid #CFD7E3;border-radius:5px;padding:2px 6px}
pre{background:#0F1626;color:#E7EEF9;padding:14px 16px;border-radius:10px;overflow:auto;border:1px solid #CFD7E3}
pre code{background:none;border:none;color:inherit;padding:0}
blockquote{border-left:3px solid #0D9488;color:#46536A;margin:0 0 16px;padding:2px 0 2px 18px}
table{border-collapse:collapse;width:100%;font-size:14px}th,td{border:1px solid #CFD7E3;padding:8px 12px;text-align:left}
th{background:#F2F4F8;font-weight:600}img{max-width:100%;height:auto;border-radius:8px;border:1px solid #CFD7E3;display:block;margin:8px auto}
p.imgrow{text-align:center}p.imgrow img{display:inline-block;margin:1px 2px;vertical-align:middle}p.imgrow>a{display:inline-block;vertical-align:middle}p.imgrow>a img{margin:0}
.f-block{text-align:center;margin:14px 0}.f-block svg{max-width:100%;height:auto}.f-block[data-mermaid]>svg,.f-block[data-math="block"] svg{display:block;margin:0 auto}.fb-box,.f-error{text-align:left}
ul li::marker{color:#EA580C}hr{border:none;height:1px;background:#CFD7E3;margin:28px 0}
.sub{display:none}
.ow-link{color:#0D9488;text-decoration:none}.ow-link.ow-broken{color:#6B7280;text-decoration:underline dashed}.ow-embed{border-left:2px solid #CFD7E3;padding:2px 0 2px 14px;margin:10px 0}.ow-embed-head{font-size:11.5px;color:#6B7280;margin-bottom:2px}.ow-embed-body{min-width:0}.ow-embed-error,.ow-broken-card{border:1px solid #CFD7E3;border-radius:8px;padding:10px 12px;background:#F7F8FA;color:#B45309;font-size:12.5px}.ow-media{max-width:min(720px,100%)}`;

/* 导出单文档为 HTML（FR-13.1）。样式为独立精简集，与阅读视图观感一致但不含主题变量。
 * 图片随行（需求方 2026-11-17）：正文引用的全部图片实体化到 <HTML 同级>/images/——本地图按
 * 水合留痕（data-folio-local）从磁盘复制、远程图由 Rust 侧下载（webview CSP 拦前端 fetch），
 * src 重写为相对路径；Mermaid/MathJax 是内联 svg，本随正文导出。落盘失败的图保留原始 src
 * （远程=留链接，联网可看）。取消保存对话框=零副作用；守卫与 PDF 导出同口径。
 * 浏览器回退层没有磁盘目录概念：维持 blob 下载、图片留原链（mock 非产品行为）。 */
export async function exportHtml(s: Store) {
  const cur = s.current();
  if (!cur) {
    s.toast(t("act.export.noDoc"));
    return;
  }
  ui.clearHits();
  const body0 = ui.getArticleHtml();
  if (!body0) {
    s.toast(t("act.export.notDisplayed"));
    return;
  }
  // P5（设计 §4.8.1）：导出语言 = 正文判定 ?? 当前 UI 语言；<html> 与 <article> 同一 lang。
  // 品牌尾注走 t("export.html.title")（Folio 导出 / Exported with Folio）。
  const docLang = detectContentLang(cur.src) ?? locale();
  const wrap = (inner: string) =>
    `<!DOCTYPE html><html lang="${docLang}"><head><meta charset="UTF-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1.0"><title>` +
    cur.meta.title.replace(/</g, "&lt;") +
    ` · ${t("export.html.title")}</title><style>${EXPORT_CSS}</style></head>` +
    `<body><article lang="${docLang}">${inner}</article></body></html>`;
  const name = cur.meta.fileName.replace(/\.(md|markdown|txt)$/i, ".html");

  if (!api.isTauriRuntime()) {
    try {
      const r = await api.saveFileAs(name, wrap(ui.cleanExportHtml(body0)));
      if (!r) return;
      s.toast(r === "downloaded" ? t("act.export.htmlBrowser") : t("act.export.htmlTo") + r);
    } catch (e) {
      s.toast(t("act.export.failed") + String(e));
    }
    return;
  }

  if (ui.exportBusy()) {
    s.toast(t("act.export.busy"));
    return;
  }
  let target: string | null = null;
  try {
    target = await api.pickSavePath(name, "html");
  } catch (e) {
    s.toast(t("act.export.failed") + ui.fmtErr(e));
    return;
  }
  if (!target) return; // 用户取消
  if (!/\.html?$/i.test(target)) target += ".html"; // 对话框里删了后缀也兜住
  ui.setExportBusy(true);
  try {
    await ui.waitArticleStable(); // 长文初排渐进：截在半途会缺后半正文/图表（与 PDF 同判据）
    await ui.primeArticleObsidian(); // N-OBS-01：嵌入正文先到位，避免导出「加载中」
    const holder = document.createElement("div");
    holder.innerHTML = ui.getArticleHtml() || body0;
    const imgs = [...holder.querySelectorAll<HTMLImageElement>("img")];
    const refs: ImageRef[] = [];
    for (const img of imgs) {
      if (img.classList.contains("img-missing")) continue; // 屏幕已裂的图不复制死文件
      if (img.dataset.folioLocal) refs.push({ source: img.dataset.folioLocal, kind: "file" });
      else if (/^https?:/i.test(img.getAttribute("src") || ""))
        refs.push({ source: img.getAttribute("src")!, kind: "url" });
    }
    const map = await api.exportImages(target, refs);
    let ok = 0,
      kept = 0;
    for (const img of imgs) {
      const src = img.getAttribute("src") || "";
      const local = img.dataset.folioLocal || "";
      delete img.dataset.folioLocal; // 导出文件里不留内部痕迹
      if (img.classList.contains("img-missing")) continue;
      const key = local || (/^https?:/i.test(src) ? src : "");
      if (!key) continue; // data:/blob: 内联图原样随文
      const nm = map[key];
      if (nm) {
        img.setAttribute("src", "images/" + nm);
        ok++;
      } else kept++; // 落盘失败→保留原始 src 兜底
    }
    await api.writeFile(target, wrap(ui.cleanExportHtml(holder.innerHTML)));
    const tail = refs.length
      ? t("act.export.images", {
          ok: formatNumber(ok),
          kept: kept ? t("act.export.imagesKept", { kept: formatNumber(kept) }) : "",
        })
      : "";
    ui.showCopied(t("act.export.htmlDone") + tail, target); // 中央浮层（铁律：不贴窗口底沿）
  } catch (e) {
    s.toast(t("act.export.failed") + ui.fmtErr(e));
  } finally {
    ui.setExportBusy(false);
  }
}
