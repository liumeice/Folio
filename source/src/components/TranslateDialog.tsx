/* 翻译对话框（方案 v0.3 §7.7 / §7.8；界面严格对齐原型 2.2）。
 * 边翻边写：后端每完成一个文件即原子落盘；取消后保留已完成文件。 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { pickPaths, revealInFolder } from "../lib/actions";
import { type MessageKey, t } from "../lib/i18n";
import { rootOf } from "../lib/libtree";
import { sameDir } from "../lib/paths";
import { useStore } from "../lib/store";
import { translationApi } from "../lib/translation/api";
import { LANG_TAGS, langLabel, langName, langNative, stripLangSuffix } from "../lib/translation/langs";
import { runWindow } from "../lib/translation/runwindow";
import type {
  CancelledEvent,
  ErrorEvent,
  ErrorInfo,
  FileResult,
  FolderScan,
  FolderScanExcluded,
  NamingPreview,
  ProgressEvent,
  StartRequest,
  TranslationConfig,
  TranslationSummary,
} from "../lib/translation/types";
import * as ui from "../lib/ui";

/** 排除清单默认展开的条数；其余只报数量，避免大目录把对话框撑爆。 */
const EXCLUDED_SHOWN_MAX = 8;
/** 运行列表行距：.tr3-chunk-row 44px + 相邻行 1px 间距（见 translation.css）。 */
const RUN_ROW_PITCH = 45;
/** 虚拟列表上下各多渲染几行，快速滚动时不白屏。 */
const RUN_OVERSCAN = 6;

type Phase = "setup" | "running" | "done" | "cancelled" | "failed";
type RunRowStatus = FileResult["status"] | "queued";
type RunRow = {
  key: string;
  index: number;
  name: string;
  note: string;
  status: RunRowStatus;
  elapsedMs: number;
};

function baseName(path: string | null | undefined): string {
  if (!path) return "";
  return path.split(/[\\/]/).pop() ?? path;
}

function dirName(path: string | null | undefined): string {
  if (!path) return "";
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i > 0 ? path.slice(0, i) : path;
}

type SuffixStyle = "tag" | "name" | "none";

/** 「无」只在另存到其它文件夹时成立；同原文件加载时自动回落到语言标签。 */
function normalizeSuffixStyle(style: string | null | undefined, mode: "same_dir" | "other_dir"): SuffixStyle {
  if (style === "none" && mode === "other_dir") return "none";
  return style === "name" ? "name" : "tag";
}

function fmtWords(n: number): string {
  return n.toLocaleString();
}

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function errText(code: string | null | undefined): string {
  if (!code) return t("translation.error.unknown");
  const key = `translation.error.${code}` as MessageKey;
  const v = t(key);
  return v === key ? t("translation.error.unknown") : v;
}

export default function TranslateDialog() {
  const s = useStore();
  const [phase, setPhase] = createSignal<Phase>("setup");
  const [config, setConfig] = createSignal<TranslationConfig | null>(null);
  const [providerId, setProviderId] = createSignal<string | null>(null);
  const [scope, setScope] = createSignal<"doc" | "folder">("doc");
  /** 未打开文档时从磁盘临时选择的源文件（只用于翻译，不在阅读器里打开）。 */
  const [pickedPath, setPickedPath] = createSignal<string | null>(null);
  const [targetLang, setTargetLang] = createSignal("en");
  const [outputMode, setOutputMode] = createSignal<"same_dir" | "other_dir">("same_dir");
  const [outputDir, setOutputDir] = createSignal<string | null>(null);
  const [translateFrontmatter, setTranslateFrontmatter] = createSignal(false);
  const [suffixStyle, setSuffixStyle] = createSignal<SuffixStyle>("tag");
  const [conflictPolicy, setConflictPolicy] = createSignal<"number" | "ask" | "overwrite">("number");
  const [preview, setPreview] = createSignal<NamingPreview | null>(null);
  const [scan, setScan] = createSignal<FolderScan | null>(null);
  const [dirError, setDirError] = createSignal(false);
  const [starting, setStarting] = createSignal(false);
  const [jobId, setJobId] = createSignal<string | null>(null);
  const [progress, setProgress] = createSignal<ProgressEvent | null>(null);
  /** 最近一个分片事件的单文件进度；文件夹总进度改用文件完成数，避免多文件交错时回跳。 */
  const [chunkProgress, setChunkProgress] = createSignal<{ done: number; total: number } | null>(null);
  const [results, setResults] = createSignal<FileResult[]>([]);
  /** 单文档分块计划：chunk index → 首段文字预览。 */
  const [chunkPreviews, setChunkPreviews] = createSignal<Record<number, string>>({});
  // 文件事件乱序到达时按源 index 插入；Map 避免每个事件都全表扫描。
  const resultIndex = new Map<string, number>();
  function replaceResults(list: FileResult[]) {
    resultIndex.clear();
    list.forEach((row, i) => resultIndex.set(row.sourcePath, i));
    setResults(list);
  }
  const [summary, setSummary] = createSignal<TranslationSummary | null>(null);
  const [error, setError] = createSignal<ErrorInfo | null>(null);
  const [openedDocPath, setOpenedDocPath] = createSignal<string | null>(null);
  let completedJobId: string | null = null;
  let previewSeq = 0;
  let scanSeq = 0;
  /** 计划事件可能早于 start 的返回值到达；记下 job 以便迟到的响应核对。 */
  let planJobId: string | null = null;

  const currentDoc = createMemo(() => s.current());
  const pickedMeta = createMemo(() => {
    const p = pickedPath();
    return p ? (s.docs().find((d) => d.path === p) ?? null) : null;
  });
  /** 文件范围的源文件：优先当前打开文档，其次手动选择的文件。 */
  const docPath = createMemo(() => currentDoc()?.meta.path ?? pickedPath() ?? "");
  const docMeta = createMemo(() => currentDoc()?.meta ?? pickedMeta());
  const docDir = createMemo(() => currentDoc()?.meta.dir ?? (pickedPath() ? dirName(pickedPath()) : ""));
  const defaults = createMemo(() => config()?.settings.translation ?? s.settings().translation);
  const providers = createMemo(() => config()?.providers ?? []);
  const provider = createMemo(() => {
    const list = providers();
    return list.find((p) => p.profileKey === providerId()) ?? list.find((p) => p.id === providerId()) ?? list[0];
  });
  const providerMeta = createMemo(() => {
    const p = provider();
    if (!p) return "";
    const c = p.config as { baseUrl?: string; endpoint?: string };
    const host = hostOf(c.baseUrl || c.endpoint || "") || p.name;
    const local = p.kind === "ollama" || host === "127.0.0.1" || host === "localhost" || host === "::1";
    return `${host} · ${local ? t("translation.dialog.kind.local") : t("translation.dialog.kind.cloud")}`;
  });
  const providerKind = createMemo(() => {
    const p = provider();
    if (!p) return "";
    return t(`translation.dialog.kind.${p.kind}` as MessageKey);
  });
  /* 批量范围跟左侧栏「打开文件夹」的库根一致：优先当前文档所属库根，没开文档时退到第一个库。
   * 不再取当前文档所在目录，否则在库的子目录里阅读时只会翻译那个子目录。 */
  const folderPath = createMemo(() => {
    const rs = s.roots();
    if (!rs.length) return null;
    const dir = currentDoc()?.meta.dir || (pickedPath() ? dirName(pickedPath()) : "");
    return (dir ? rootOf(dir, rs)?.raw : undefined) ?? rs[0] ?? null;
  });
  const scopePath = createMemo(() => (scope() === "doc" ? docPath() : (folderPath() ?? "")));
  /** 源文件所在目录：单文档取文档目录，文件夹取库根。用于判断「同原文件」是否会落回原文。 */
  const scopeSourceDir = createMemo(() => (scope() === "doc" ? docDir() : (folderPath() ?? "")));
  /** 「同原文件」命名只在另存到其它文件夹时出现；具体目录是否是源目录交给 pickDir/启动前拦截。 */
  const noneAllowed = createMemo(() => outputMode() === "other_dir");
  /** 请求/预览/保存一律用这个值，避免界面还没回落时把 none 送到后端。 */
  const effectiveSuffixStyle = createMemo<SuffixStyle>(() =>
    suffixStyle() === "none" && !noneAllowed() ? "tag" : suffixStyle(),
  );
  createEffect(() => {
    if (outputMode() === "same_dir" && suffixStyle() === "none") setSuffixStyle("tag");
  });
  /** 另存目录恰好是源目录时「同原文件」无法安全落盘：清掉本次目录，让用户重选。 */
  createEffect(() => {
    if (outputMode() !== "other_dir" || suffixStyle() !== "none") return;
    const base = scopeSourceDir();
    const out = outputDir();
    if (base && out && sameDir(base, out)) setOutputDir(null);
  });
  const excludedItems = createMemo(() => scan()?.excludedFiles ?? []);
  const excludedShown = createMemo(() => excludedItems().slice(0, EXCLUDED_SHOWN_MAX));
  const excludedHasDir = createMemo(() => excludedItems().some((e) => e.kind === "dir"));
  const excludedTitle = createMemo(() =>
    t(excludedHasDir() ? "translation.dialog.excludedTitleMixed" : "translation.dialog.excludedTitle", {
      count: excludedItems().length,
    }),
  );
  /** 扫描完成且一个候选都不剩：底部与提示区都要明确说“没得翻”，不能只显示排除数。 */
  const noFolderFiles = createMemo(() => scope() === "folder" && scan() != null && (scan()?.fileCount ?? 0) === 0);
  function excludedReasonText(e: FolderScanExcluded): string {
    const dir = e.kind === "dir";
    switch (e.reason) {
      case "hidden":
        return t(dir ? "translation.dialog.excludedReason.hiddenDir" : "translation.dialog.excludedReason.hiddenFile");
      case "temp":
        return t(dir ? "translation.dialog.excludedReason.tempDir" : "translation.dialog.excludedReason.tempFile");
      case "symlink":
        return t("translation.dialog.excludedReason.symlink");
      case "target_lang":
        return t("translation.dialog.excludedReason.targetLang", { lang: langName(targetLang()) });
      case "oversized":
        return t("translation.dialog.excludedReason.oversized");
      case "output_dir":
        return t("translation.dialog.excludedReason.outputDir");
      case "unreadable":
        return t(
          dir ? "translation.dialog.excludedReason.unreadableDir" : "translation.dialog.excludedReason.unreadable",
        );
      default:
        return e.reason;
    }
  }
  const running = createMemo(() => phase() === "running");
  const percent = createMemo(() => {
    // 文件夹模式按“已完成文件 / 总文件”给总进度；多文件并行时分片进度会来回跳。
    if (scope() === "folder") {
      const total = scan()?.fileCount ?? 0;
      if (total > 0) {
        const done = results().filter((r) => r.status !== "running").length;
        return Math.min(100, Math.round((done / total) * 100));
      }
    }
    const cp = chunkProgress();
    if (!cp || cp.total <= 0) return running() ? 4 : 0;
    return Math.min(100, Math.round((cp.done / cp.total) * 100));
  });
  const jobChunkProgress = createMemo(() => {
    const p = progress();
    if (!p?.jobTotal) return null;
    return { done: p.jobDone ?? 0, total: p.jobTotal };
  });
  const chunkMeta = createMemo(() =>
    scope() === "folder" ? (jobChunkProgress() ?? chunkProgress()) : chunkProgress(),
  );
  function runDoneCount(): number {
    return scope() === "folder" ? results().filter((r) => r.status !== "running").length : (chunkMeta()?.done ?? 0);
  }
  function runTotalCount(): number {
    return scope() === "folder"
      ? Math.max(scan()?.fileCount ?? 0, results().length)
      : Math.max(1, chunkMeta()?.total ?? estimateChunks());
  }
  const failedCount = createMemo(() => results().filter((r) => r.status === "failed").length);
  const skippedCount = createMemo(() => results().filter((r) => r.status === "skipped").length);
  const okCount = createMemo(() => results().filter((r) => r.status === "done").length);
  const outputFolder = createMemo(() => {
    if (outputMode() === "other_dir" && outputDir()) return outputDir()!;
    const first = results().find((r) => r.outputPath)?.outputPath;
    return first ? dirName(first) : (folderPath() ?? "");
  });
  const sampleName = createMemo(() => docMeta()?.fileName || baseName(docPath()) || "guide.md");
  const sampleExt = createMemo(() => sampleName().split(".").pop() || "md");
  const sampleStem = createMemo(() => {
    const stem = sampleName().replace(/\.[^.]+$/, "");
    // 「无」保持原文件名，不做语言后缀剥离；其它风格仍按“替换最后一层语言后缀”处理。
    return suffixStyle() === "none" ? stem : stripLangSuffix(stem);
  });
  const previewParts = createMemo(() => {
    if (suffixStyle() === "none") {
      const name = scope() === "doc" ? (preview()?.resolvedName ?? sampleName()) : (scan()?.folderName ?? "—");
      const dot = name.lastIndexOf(".");
      return dot > 0
        ? { stem: name.slice(0, dot), label: "", ext: name.slice(dot + 1) }
        : { stem: name, label: "", ext: "" };
    }
    const name = scope() === "doc" ? (preview()?.resolvedName ?? "guide.en.md") : (scan()?.folderName ?? "—");
    const label = suffixStyle() === "name" ? langNative(targetLang()) : targetLang();
    const marker = `.${label}.`;
    const i = name.lastIndexOf(marker);
    if (i >= 0) return { stem: name.slice(0, i), label, ext: name.slice(i + marker.length) };
    return { stem: name, label: "", ext: "" };
  });
  const previewPath = createMemo(() => {
    if (scope() === "doc") return preview()?.relativePath ?? (docPath() || "—");
    return outputMode() === "other_dir" ? (outputDir() ?? "—") : (folderPath() ?? "—");
  });
  const estimateChunks = createMemo(() => {
    const words = scope() === "folder" ? (scan()?.totalWords ?? 0) : (docMeta()?.wordCount ?? 0);
    return Math.max(1, Math.ceil(words / 400));
  });
  /**
   * 粗略耗时：按分块数 × 单块耗时 / 并发车道估算。
   * 云端 LLM 每块约 10 秒；引擎按批处理 3 秒、逐条 6 秒；Ollama 按 20 秒。
   * 引擎受请求节流、Ollama 受单机算力限制，统一按单车道；范围给 0.75–1.4 倍。
   */
  const estimateTime = createMemo(() => {
    const chunks = estimateChunks();
    const p = provider();
    const kind = p?.kind ?? "llm";
    const batch = kind === "engine" && (p?.config as { batch?: boolean | null } | undefined)?.batch === true;
    const perChunk = kind === "ollama" ? 20 : kind === "engine" ? (batch ? 3 : 6) : 10;
    const lanes = kind === "llm" ? Math.max(1, defaults().concurrency) : 1;
    const waves = Math.ceil(chunks / lanes);
    const overhead = scope() === "folder" ? 8 + (scan()?.fileCount ?? 0) * 0.4 : 4;
    const mid = waves * perChunk + overhead;
    return { min: mid * 0.75, max: mid * 1.4 };
  });
  const estimateText = createMemo(() => {
    const { min, max } = estimateTime();
    if (max <= 90) {
      const lo = Math.max(5, Math.floor(min / 5) * 5);
      const hi = Math.max(lo + 5, Math.ceil(max / 5) * 5);
      return t("translation.dialog.estimate.seconds", { min: lo, max: hi });
    }
    if (max <= 5400) {
      const lo = Math.max(1, Math.floor(min / 60));
      const hi = Math.max(lo + 1, Math.ceil(max / 60));
      return t("translation.dialog.estimate.minutes", { min: lo, max: hi });
    }
    return t("translation.dialog.estimate.hours", { min: (min / 3600).toFixed(1), max: (max / 3600).toFixed(1) });
  });
  const runningTitle = createMemo(() => {
    if (scope() === "folder") return t("translation.dialog.running.titleFolder");
    return t("translation.dialog.running.titleDoc", {
      name: progress()?.currentFile ?? docMeta()?.fileName ?? baseName(docPath()),
    });
  });
  const runningSub = createMemo(() => {
    const p = progress();
    if (!p || p.phase === "preparing") {
      return scope() === "folder"
        ? t("translation.dialog.runningSubFolderPreparing", { count: scan()?.fileCount ?? results().length })
        : t("translation.dialog.preparing");
    }
    const time = fmtElapsed(p.elapsedMs);
    if (scope() === "folder") {
      const total = scan()?.fileCount ?? Math.max(results().length, 1);
      return t("translation.dialog.running.fileMeta", { done: okCount(), total, time });
    }
    return t("translation.dialog.running.docMeta", { time });
  });
  const doneSub = createMemo(() => {
    const dir = outputFolder() || "—";
    if (phase() === "cancelled") {
      return scope() === "folder"
        ? t("translation.dialog.cancelledSubFolder", { count: summary()?.ok ?? 0 })
        : t("translation.dialog.cancelledSubDoc");
    }
    if (scope() === "folder") {
      return t("translation.dialog.doneSubFolder", {
        ok: summary()?.ok ?? okCount(),
        total: results().length,
        dir,
      });
    }
    const out = results().find((r) => r.outputPath)?.outputPath;
    const parts = previewParts();
    return t("translation.dialog.doneSubDoc", {
      name: out ? baseName(out) : `${parts.stem}${parts.label ? `.${parts.label}` : ""}.${parts.ext}`,
      dir,
    });
  });
  const headSub = createMemo(() => {
    switch (phase()) {
      case "running":
        return t("translation.dialog.head.running");
      case "done":
        return t("translation.dialog.head.done");
      case "cancelled":
        return t("translation.dialog.head.cancelled");
      case "failed":
        return t("translation.dialog.head.failed");
      default:
        return t("translation.dialog.head.setup");
    }
  });
  const footHint = createMemo(() => {
    switch (phase()) {
      case "running":
        return t("translation.dialog.foot.running");
      case "done":
        return t("translation.dialog.foot.done");
      case "cancelled":
        return t("translation.dialog.cancelledNote", { count: summary()?.ok ?? 0 });
      case "failed":
        return t("translation.dialog.foot.failed");
      default:
        if (noFolderFiles()) return t("translation.dialog.foot.noFiles");
        return outputMode() === "other_dir" && !outputDir()
          ? t("translation.dialog.needDirFirst")
          : t("translation.dialog.foot.setup");
    }
  });

  const suffixLabel = createMemo(() => {
    if (suffixStyle() === "none") return "";
    return suffixStyle() === "name" ? langNative(targetLang()) : targetLang();
  });
  const sourceName = createMemo(() =>
    scope() === "doc"
      ? (docMeta()?.fileName ?? baseName(docPath()))
      : (scan()?.folderName ?? baseName(folderPath()) ?? t("side.crumb.folder")),
  );
  const sourceMeta = createMemo(() => {
    if (scope() === "folder") {
      return t("translation.dialog.sourceMetaFolder", {
        files: scan()?.fileCount ?? 0,
        words: fmtWords(scan()?.totalWords ?? 0),
      });
    }
    const meta = docMeta();
    if (meta) {
      return t("translation.dialog.sourceMetaDoc", {
        words: fmtWords(meta.wordCount),
        sections: meta.secCount,
      });
    }
    return docPath() ? t("translation.dialog.sourceMetaPicked") : "";
  });
  const namingHint = createMemo(() => {
    if (scope() === "doc") {
      return suffixStyle() === "none" ? sampleName() : `${sampleStem()}.${suffixLabel()}.${sampleExt()}`;
    }
    return suffixStyle() === "none"
      ? t("translation.dialog.folderNamingHintNone")
      : t("translation.dialog.folderNamingHint", { label: suffixLabel() });
  });
  const conflictHint = createMemo(() => t(`translation.dialog.conflictHint.${conflictPolicy()}` as MessageKey));
  const saveDir = createMemo(() =>
    outputMode() === "other_dir" ? (outputDir() ?? "") : scope() === "doc" ? docDir() : (folderPath() ?? ""),
  );
  const outputPreviewName = createMemo(() =>
    scope() === "doc"
      ? `${previewParts().stem}${previewParts().label ? `.${previewParts().label}` : ""}.${previewParts().ext}`
      : t("translation.dialog.folderOutputCount", { count: scan()?.fileCount ?? 0 }),
  );
  const outputPath = createMemo(() =>
    scope() === "doc" ? (preview()?.relativePath ?? previewPath()) : outputFolder(),
  );
  const routeSourceSub = createMemo(() => {
    if (scope() === "folder") return t("translation.dialog.routeSourceFolder", { files: scan()?.fileCount ?? 0 });
    const meta = docMeta();
    if (meta) return t("translation.dialog.routeSourceDoc", { words: fmtWords(meta.wordCount) });
    return docPath() ? t("translation.dialog.routeSourceFile") : "";
  });
  const langMark = createMemo(() => targetLang().split("-")[0].slice(0, 2).toUpperCase());
  /* 运行清单用可细粒度更新的 store：文件事件只改对应行，不再每次 results 变化都重造全表。
   * 虚拟列表仍只 slice 视口附近的行；行内状态由 store 字段独立更新。 */
  const [runRows, setRunRows] = createStore<RunRow[]>([]);
  const runRowIndexByPath = new Map<string, number>();
  const runRowIndexByName = new Map<string, number>();
  const [runRunningIdx, setRunRunningIdx] = createSignal<number | null>(null);
  let lastChunkDone = 0;

  function installRunRows(rows: RunRow[]) {
    runRowIndexByPath.clear();
    runRowIndexByName.clear();
    rows.forEach((r, i) => {
      runRowIndexByPath.set(r.key, i);
      if (!runRowIndexByName.has(r.name)) runRowIndexByName.set(r.name, i);
    });
    setRunRows(reconcile(rows, { key: "key" }));
    const pending = rows.findIndex((r) => r.status === "running" || r.status === "queued");
    setRunRunningIdx(pending >= 0 ? pending : null);
    lastChunkDone = 0;
  }

  function buildFolderRows() {
    const files = scan()?.files ?? [];
    if (files.length) {
      installRunRows(
        files.map((f, i) => ({
          key: f.path,
          index: i,
          name: f.fileName,
          note: t("translation.dialog.wordsCount", { count: fmtWords(f.words) }),
          status: "queued" as RunRowStatus,
          elapsedMs: 0,
        })),
      );
      return;
    }
    // 兜底：扫描结果尚未到达时，用已有 results 建行（untrack 避免 results 更新反复重建）。
    const list = untrack(() => results());
    installRunRows(
      list.map((r, i) => ({
        key: r.sourcePath,
        index: r.index ?? i,
        name: r.fileName,
        note: t("translation.dialog.wordsCount", { count: fmtWords(r.words) }),
        status: r.status,
        elapsedMs: r.elapsedMs,
      })),
    );
  }

  function buildChunkRows() {
    const total = Math.max(1, chunkMeta()?.total ?? estimateChunks());
    const previews = chunkPreviews();
    installRunRows(
      Array.from({ length: total }, (_, i) => ({
        key: `chunk-${i}`,
        index: i,
        name: t("translation.dialog.chunkN", { n: i + 1 }),
        note: previews[i] ?? "",
        status: "queued" as RunRowStatus,
        elapsedMs: 0,
      })),
    );
  }

  createEffect(
    on(
      [scope, scan],
      () => {
        if (scope() === "folder") buildFolderRows();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      [scope, () => chunkMeta()?.total, chunkPreviews, estimateChunks],
      () => {
        if (scope() !== "folder") buildChunkRows();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(phase, (p) => {
      if (p === "running") {
        if (scope() === "folder") buildFolderRows();
        else buildChunkRows();
        return;
      }
      if (p === "done" || p === "failed" || p === "cancelled") {
        for (const r of untrack(() => results())) {
          const i = runRowIndexByPath.get(r.sourcePath);
          if (i !== undefined) setRunRows(i, { status: r.status, elapsedMs: r.elapsedMs });
        }
        setRunRunningIdx(null);
      }
    }),
  );
  const currentRow = createMemo(() => {
    const i = runRunningIdx();
    return i == null ? null : (runRows[i] ?? null);
  });
  const activityTitle = createMemo(() =>
    scope() === "folder" ? t("translation.dialog.activity.files") : t("translation.dialog.activity.chunks"),
  );
  const activitySub = createMemo(() =>
    scope() === "folder" ? t("translation.dialog.activity.filesSub") : t("translation.dialog.activity.chunksSub"),
  );
  const activityNote = createMemo(() =>
    scope() === "folder" ? t("translation.dialog.activity.filesNote") : t("translation.dialog.activity.chunksNote"),
  );
  /* 运行列表虚拟化（2026-12-13 缺陷修复：文件夹翻译进行中只显示 200 个文件）。
   * 之前用「当前文件附近 200 行」的硬窗口，超出部分在清单里根本不存在；
   * 现在完整列表只参与滚动条高度，DOM 只渲染视口附近的行（行高固定 44+1px）。
   * 表头 sticky 在滚动内容顶部，计算可见行时先扣掉表头高度。 */
  const [runView, setRunView] = createSignal({ top: 0, height: 0, header: 28 });
  let runListEl: HTMLDivElement | undefined;
  let runHeadEl: HTMLDivElement | undefined;
  /** 运行中是否跟随当前文件；用户手动滚离当前行后置 false，滚回当前行再恢复。 */
  let runFollow = true;
  const visibleRunRows = createMemo(() => {
    const rows = runRows;
    const view = runView();
    const header = view.header || 28;
    const height = view.height > 0 ? view.height : 420;
    const win = runWindow(rows.length, view.top, height, header, RUN_ROW_PITCH, RUN_OVERSCAN);
    return { ...win, rows: rows.slice(win.first, win.last) };
  });
  function measureRunList() {
    const el = runListEl;
    if (!el) return;
    setRunView({ top: el.scrollTop, height: el.clientHeight, header: runHeadEl?.offsetHeight || 28 });
  }
  function onRunListScroll() {
    const el = runListEl;
    if (!el) return;
    const header = runHeadEl?.offsetHeight || 28;
    setRunView({ top: el.scrollTop, height: el.clientHeight, header });
    const row = currentRow();
    if (!row) return;
    const rowTop = header + row.index * RUN_ROW_PITCH;
    // 当前文件在视口内 → 恢复跟随；滚离它 → 让用户自己看，别把滚动抢回去
    runFollow = rowTop + RUN_ROW_PITCH > el.scrollTop + header && rowTop < el.scrollTop + el.clientHeight;
  }
  function followCurrentRow() {
    const row = currentRow();
    const el = runListEl;
    if (!row || !el) return;
    const header = runHeadEl?.offsetHeight || 28;
    const viewH = el.clientHeight;
    if (viewH <= 0) return;
    const target = Math.max(0, header + row.index * RUN_ROW_PITCH - Math.max(0, (viewH - header - RUN_ROW_PITCH) / 2));
    const y = Math.min(Math.max(0, el.scrollHeight - viewH), target);
    if (Math.abs(el.scrollTop - y) > 2) {
      el.scrollTop = y;
      setRunView({ top: y, height: viewH, header });
    }
  }
  /* 新一次运行：重新跟随当前文件，并等一帧量列表尺寸（此时运行屏刚显示） */
  createEffect(() => {
    if (phase() !== "running") return;
    runFollow = true;
    requestAnimationFrame(() => {
      measureRunList();
      if (runFollow) followCurrentRow();
    });
  });
  /* 当前文件推进时保持可见；用户手动滚离当前行后不再抢滚动 */
  createEffect(() => {
    const row = currentRow();
    if (!row || phase() !== "running" || !runFollow) return;
    followCurrentRow();
  });
  function headerTitle(): string {
    if (phase() === "setup") return t("translation.dialog.title");
    if (phase() === "running") return t("translation.dialog.head.runningTitle");
    return doneTitleText();
  }
  const runStatusText = createMemo(() => {
    switch (phase()) {
      case "running":
        return t("translation.dialog.run.state");
      case "done":
        return t("translation.dialog.state.done");
      case "failed":
        return t("translation.dialog.state.failed");
      case "cancelled":
        return t("translation.dialog.state.cancelled");
      default:
        return t("translation.dialog.state.setup");
    }
  });
  function rowStateText(status: RunRowStatus): string {
    switch (status) {
      case "done":
        return t("translation.dialog.status.done");
      case "failed":
        return t("translation.dialog.status.failed");
      case "skipped":
        return t("translation.dialog.status.skippedShort");
      case "running":
        return t("translation.dialog.status.running");
      default:
        return t("translation.dialog.status.pending");
    }
  }
  function rowMark(row: RunRow): string {
    if (row.status === "done") return "✓";
    if (row.status === "failed") return "×";
    if (row.status === "skipped") return "−";
    if (row.status === "running") return "●";
    return String(row.index + 1);
  }
  const doneOutputName = createMemo(() =>
    scope() === "doc"
      ? results().find((r) => r.outputPath)?.outputPath
        ? baseName(results().find((r) => r.outputPath)!.outputPath!)
        : outputPreviewName()
      : t("translation.dialog.folderOutputCount", { count: okCount() }),
  );
  const doneOutputPath = createMemo(() =>
    scope() === "doc" ? (results().find((r) => r.outputPath)?.outputPath ?? outputPath()) : outputFolder(),
  );
  const doneTitleText = createMemo(() => {
    if (phase() === "cancelled") return t("translation.dialog.cancelledTitle");
    if (phase() === "failed") return t("translation.dialog.failedTitle");
    return scope() === "folder" ? t("translation.dialog.folderDoneTitle") : t("translation.dialog.doneTitle");
  });
  /** 「准备就绪」与启动按钮同一个可用性口径：缺源文件、接口、译文目录，或路径超长、
   *  文件夹里没有可翻文件，都不算就绪（此前 setup 阶段无条件显示绿点「准备就绪」）。 */
  const setupReady = createMemo(() => {
    if (!provider()) return false;
    if (scope() === "doc" ? !docPath() : !folderPath()) return false;
    if (outputMode() === "other_dir" && (!outputDir() || dirError())) return false;
    const p = preview();
    if (scope() === "doc" && p != null && !p.pathLengthOk) return false;
    return !noFolderFiles();
  });
  const headStateText = createMemo(() => {
    switch (phase()) {
      case "running":
        return t("translation.dialog.state.running");
      case "done":
        return t("translation.dialog.state.done");
      case "cancelled":
        return t("translation.dialog.state.cancelled");
      case "failed":
        return t("translation.dialog.state.failed");
      default:
        return setupReady() ? t("translation.dialog.state.setup") : t("translation.dialog.state.notReady");
    }
  });
  const headerIcon = createMemo(() => {
    if (phase() === "failed") return "#i-warn-tri";
    if (phase() === "cancelled") return "#i-stop";
    if (phase() === "done") return "#i-check";
    return "#i-translate";
  });
  function stepClass(n: number): string {
    if (phase() === "setup") return n === 1 ? "on" : "";
    if (phase() === "running") return n === 1 ? "done" : n === 2 ? "on" : "";
    return n === 3 ? "on" : "done";
  }
  function lineDone(n: number): boolean {
    if (phase() === "running") return n === 1;
    return phase() !== "setup" && n <= 2;
  }
  async function copyOutputPath() {
    const path = doneOutputPath();
    if (!path) return;
    try {
      await navigator.clipboard.writeText(path);
      s.toast(t("translation.dialog.copied"));
    } catch {
      s.toast(t("translation.dialog.copyFailed"));
    }
  }

  function resetState() {
    setPhase("setup");
    setResults([]);
    resultIndex.clear();
    setSummary(null);
    setError(null);
    setProgress(null);
    setChunkProgress(null);
    setChunkPreviews({});
    planJobId = null;
    setOpenedDocPath(null);
    setJobId(null);
    setPreview(null);
    setScan(null);
    setDirError(false);
    setPickedPath(null);
  }

  async function load() {
    resetState();
    setScope(ui.translateScope());
    setTargetLang(s.settings().translation.targetLang);
    setOutputMode(s.settings().translation.outputMode === "other_dir" ? "other_dir" : "same_dir");
    setOutputDir(s.settings().translation.outputDir);
    setTranslateFrontmatter(s.settings().translation.translateFrontmatter);
    setSuffixStyle(
      normalizeSuffixStyle(
        s.settings().translation.suffixStyle,
        s.settings().translation.outputMode === "other_dir" ? "other_dir" : "same_dir",
      ),
    );
    setConflictPolicy(
      s.settings().translation.conflictPolicy === "ask" || s.settings().translation.conflictPolicy === "overwrite"
        ? (s.settings().translation.conflictPolicy as "ask" | "overwrite")
        : "number",
    );
    try {
      const cfg = await translationApi.getConfig();
      setConfig(cfg);
      const list = cfg.providers;
      const preferred = list.find((p) => p.profileKey === cfg.settings.translation.defaultProviderId) ?? list[0];
      setProviderId(preferred?.profileKey ?? null);
      setTargetLang(cfg.settings.translation.targetLang || "en");
      setOutputMode(cfg.settings.translation.outputMode === "other_dir" ? "other_dir" : "same_dir");
      setOutputDir(cfg.settings.translation.outputDir);
      setTranslateFrontmatter(cfg.settings.translation.translateFrontmatter);
      setSuffixStyle(
        normalizeSuffixStyle(
          cfg.settings.translation.suffixStyle,
          cfg.settings.translation.outputMode === "other_dir" ? "other_dir" : "same_dir",
        ),
      );
      setConflictPolicy(
        cfg.settings.translation.conflictPolicy === "ask" || cfg.settings.translation.conflictPolicy === "overwrite"
          ? (cfg.settings.translation.conflictPolicy as "ask" | "overwrite")
          : "number",
      );
    } catch (e) {
      s.toast(t("settings.translation.loadFailed") + ui.fmtErr(e));
    }
    if (docPath()) void refreshPreview();
    void refreshScan();
  }

  async function refreshPreview() {
    const path = docPath();
    if (!path || scope() !== "doc") return;
    const seq = ++previewSeq;
    try {
      const pv = await translationApi.pickOutput({
        docPath: path,
        targetLang: targetLang(),
        suffixStyle: effectiveSuffixStyle(),
        outputMode: outputMode(),
        outputDir: outputMode() === "other_dir" ? outputDir() : null,
        preserveStructure: defaults().preserveStructure,
        conflictPolicy: conflictPolicy(),
      });
      if (seq === previewSeq) setPreview(pv);
    } catch {
      if (seq === previewSeq) setPreview(null);
    }
  }

  async function refreshScan() {
    const path = folderPath();
    if (!path) return;
    const seq = ++scanSeq;
    try {
      const sc = await translationApi.scanFolder({
        folderPath: path,
        includeSubdirs: true,
        targetLang: targetLang(),
        suffixStyle: effectiveSuffixStyle(),
        outputMode: outputMode(),
        outputDir: outputMode() === "other_dir" ? outputDir() : null,
        preserveStructure: defaults().preserveStructure,
      });
      if (seq === scanSeq) setScan(sc);
    } catch {
      if (seq === scanSeq) setScan(null);
    }
  }

  createEffect(
    on(ui.translateOpen, (open) => {
      if (open) void load();
    }),
  );

  createEffect(() => {
    if (!ui.translateOpen() || phase() !== "setup") return;
    scope();
    pickedPath();
    targetLang();
    outputMode();
    outputDir();
    suffixStyle();
    conflictPolicy();
    if (scope() === "folder") void refreshScan();
    else void refreshPreview();
  });

  onMount(() => {
    ui.registerTranslateCloser(() => requestClose());
  });
  onCleanup(() => ui.registerTranslateCloser(undefined));

  /* 对话框尺寸/列表可视高度变化（窗口缩放、语言切换、运行屏显隐）后重算虚拟窗口。
   * jsdom 等没有 ResizeObserver 的环境静默跳过；运行开始时另有一次 rAF 量尺。 */
  onMount(() => {
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measureRunList());
    if (runListEl) ro.observe(runListEl);
    if (runHeadEl) ro.observe(runHeadEl);
    onCleanup(() => ro.disconnect());
  });

  onMount(() => {
    const subs: Promise<() => void>[] = [
      translationApi.onProgress((p) => {
        if (p.jobId !== jobId()) return;
        setProgress(p);
        if (p.unit === "chunk") {
          const done = p.fileDone ?? p.done;
          const total = p.fileTotal ?? p.total;
          if (total > 0) setChunkProgress({ done, total });
          // 只推进新增完成的块，避免每个进度事件全表扫描。
          if (done > lastChunkDone) {
            for (let i = lastChunkDone; i < done && i < runRows.length; i++) setRunRows(i, { status: "done" });
            lastChunkDone = done;
          }
          if (done < runRows.length) {
            setRunRows(done, { status: "running" });
            setRunRunningIdx(done);
          } else {
            setRunRunningIdx(null);
          }
        } else if (p.phase === "preparing") {
          setChunkProgress(null);
        } else if (p.currentFile) {
          const idx = runRowIndexByName.get(p.currentFile);
          if (idx !== undefined) {
            setRunRows(idx, { status: "running" });
            setRunRunningIdx(idx);
          }
        }
      }),
      translationApi.onChunkPlan((p) => {
        // 文件夹模式运行列表展示的是文件，不需要分块预览；完成/取消后迟到的计划也不回填。
        if (scope() !== "doc") return;
        if (phase() !== "setup" && phase() !== "running") return;
        const current = jobId();
        if (current !== null && p.jobId !== current) return;
        planJobId = p.jobId;
        const next: Record<number, string> = {};
        for (const c of p.chunks) next[c.index] = c.preview;
        setChunkPreviews(next);
        // 计划事件带全量分块数：不等第一块完成，列表立刻按完整块数铺开；
        // 若进度事件已先到，保留已完成的 done，避免把进度打回 0。
        setChunkProgress((prev) =>
          p.chunks.length > 0 && (!prev || prev.total !== p.chunks.length) ? { done: 0, total: p.chunks.length } : prev,
        );
      }),
      translationApi.onFile((p) => {
        if (p.jobId !== jobId()) return;
        setResults((prev) => {
          const row: FileResult = {
            sourcePath: p.sourcePath,
            fileName: p.fileName,
            outputPath: p.outputPath,
            words: p.words,
            elapsedMs: p.elapsedMs,
            status: p.status,
            errorCode: p.errorCode,
            reason: p.reason,
            index: p.index,
          };
          // 文件事件可能乱序到达：按源 index 插入，不能简单 append。
          const existing = resultIndex.get(p.sourcePath);
          if (existing !== undefined && prev[existing]?.sourcePath === p.sourcePath) {
            const next = prev.slice();
            next[existing] = row;
            return next;
          }
          if (prev.length === 0 || (prev[prev.length - 1].index ?? -1) < p.index) {
            resultIndex.set(p.sourcePath, prev.length);
            return [...prev, row];
          }
          let at = prev.findIndex((r) => (r.index ?? Number.MAX_SAFE_INTEGER) > p.index);
          if (at < 0) at = prev.length;
          const next = [...prev.slice(0, at), row, ...prev.slice(at)];
          for (let i = at; i < next.length; i++) resultIndex.set(next[i].sourcePath, i);
          return next;
        });
        const rowIdx = runRowIndexByPath.get(p.sourcePath);
        if (rowIdx !== undefined) {
          setRunRows(rowIdx, { status: p.status, elapsedMs: p.elapsedMs });
          if (p.status === "running") setRunRunningIdx(rowIdx);
          else if (runRunningIdx() === rowIdx) setRunRunningIdx(null);
        }
      }),
      translationApi.onDone((p) => {
        if (p.jobId !== jobId()) return;
        setSummary(p.summary);
        replaceResults(p.results);
        setOpenedDocPath(p.openedDocPath ?? null);
        completedJobId = p.jobId;
        setPhase("done");
        setJobId(null);
        s.refreshDocs().catch(() => undefined);
        // 2026-12-13 需求方定夺：不再自动打开译文页签。完成页保留「打开新文档」按钮，
        // 由用户决定何时查看结果；对话框也不会在完成瞬间被页签切换打断。
      }),
      translationApi.onError((p) => {
        if (p.jobId !== jobId()) return;
        const ev = p as ErrorEvent;
        setError(ev.error);
        replaceResults(ev.saved ?? []);
        completedJobId = p.jobId;
        setPhase("failed");
        setJobId(null);
        // 失败前已落盘的译文同样已在后端登记，刷新左栏即可见
        s.refreshDocs().catch(() => undefined);
      }),
      translationApi.onCancelled((p) => {
        if (p.jobId !== jobId()) return;
        const ev = p as CancelledEvent;
        setSummary(ev.summary);
        replaceResults(ev.results);
        completedJobId = p.jobId;
        setPhase("cancelled");
        setJobId(null);
        // 取消前已完成的译文保留并已登记，刷新左栏即可见
        s.refreshDocs().catch(() => undefined);
      }),
    ];
    onCleanup(() => {
      for (const sub of subs) void sub.then((off) => off());
    });
  });

  async function pickDir() {
    const path = await translationApi.pickDir();
    if (!path) return;
    const check = await translationApi.validateDir(path);
    if (!check.ok) {
      setDirError(true);
      s.toast(t("translation.dialog.dirInvalid"));
      return;
    }
    const base = scopeSourceDir();
    if (suffixStyle() === "none" && base && sameDir(path, base)) {
      s.toast(t("translation.dialog.outputDirSameAsSource"));
      return;
    }
    setDirError(false);
    setOutputDir(path);
  }

  /** 没有打开文档时，从磁盘选一个 Markdown 作为文件范围的源；不切换到阅读器。 */
  async function pickDoc() {
    const ps = await pickPaths("files");
    if (!ps?.length) return;
    const path = ps.find((p) => /\.(md|markdown)$/i.test(p));
    if (!path) {
      s.toast(t("translation.dialog.onlyMarkdown"));
      return;
    }
    setPickedPath(path);
    setPreview(null);
  }

  async function preflight(): Promise<{ decision?: string; overwrite: boolean; cancel?: boolean }> {
    const policy = conflictPolicy();
    if (scope() === "doc") {
      const pv = preview();
      if (!pv || pv.conflict === "none" || pv.conflict === "numbered") {
        return { decision: pv?.conflict === "numbered" ? "number" : undefined, overwrite: false };
      }
      if (policy === "number") return { decision: "number", overwrite: false };
      if (policy === "overwrite") {
        const ok = await ui.ask({
          title: t("translation.dialog.overwriteTitle"),
          note: t("translation.dialog.overwriteNote"),
          icon: "i-warn-tri",
          ok: t("translation.dialog.confirmOverwrite"),
        });
        return { decision: "overwrite", overwrite: ok === true, cancel: ok !== true };
      }
      const chosen = await ui.ask({
        title: t("translation.dialog.conflictTitle"),
        note: t("translation.dialog.conflictNote"),
        icon: "i-warn-tri",
        buttons: [
          { label: t("translation.dialog.overwrite"), value: "overwrite" },
          { label: t("translation.dialog.number"), value: "number" },
          { label: t("translation.dialog.skip"), value: "skip" },
        ],
      });
      if (chosen === false) return { cancel: true, overwrite: false };
      if (chosen === "overwrite") {
        const ok = await ui.ask({
          title: t("translation.dialog.overwriteTitle"),
          note: t("translation.dialog.overwriteNote"),
          icon: "i-warn-tri",
          ok: t("translation.dialog.confirmOverwrite"),
        });
        return { decision: "overwrite", overwrite: ok === true, cancel: ok !== true };
      }
      return { decision: String(chosen), overwrite: false };
    }
    const sc = scan();
    // 文件夹模式选了「冲突时覆盖」也要二次确认；扫描未完成时不当作“无冲突”，
    // 否则后端会按未确认拒绝覆盖。
    if (policy === "overwrite") {
      if (sc && sc.conflictCount === 0) return { overwrite: false };
      const ok = await ui.ask({
        title: t("translation.dialog.overwriteTitle"),
        note: t("translation.dialog.overwriteNote"),
        icon: "i-warn-tri",
        ok: t("translation.dialog.confirmOverwrite"),
      });
      return { decision: "overwrite", overwrite: ok === true, cancel: ok !== true };
    }
    if (!sc || sc.conflictCount === 0) return { overwrite: false };
    if (policy !== "ask") return { overwrite: false };
    const chosen = await ui.ask({
      title: t("translation.dialog.batchConflictTitle"),
      note: t("translation.dialog.batchConflictNote", { count: sc.conflictCount }),
      icon: "i-warn-tri",
      buttons: [
        { label: t("translation.dialog.overwriteBatch"), value: "overwrite" },
        { label: t("translation.dialog.numberBatch"), value: "number" },
        { label: t("translation.dialog.skipBatch"), value: "skip" },
      ],
    });
    if (chosen === false) return { cancel: true, overwrite: false };
    if (chosen === "overwrite") {
      const ok = await ui.ask({
        title: t("translation.dialog.overwriteTitle"),
        note: t("translation.dialog.overwriteNote"),
        icon: "i-warn-tri",
        ok: t("translation.dialog.confirmOverwrite"),
      });
      return { decision: "overwrite", overwrite: ok === true, cancel: ok !== true };
    }
    return { decision: String(chosen), overwrite: false };
  }

  function hostOf(url: string): string {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  }

  async function ensurePrivacy(): Promise<boolean> {
    const p = provider();
    const cfg = config();
    if (!p || !cfg || p.kind !== "llm") return true;
    const c = p.config as {
      baseUrl: string;
      caps?: { apiStyle?: string };
      privacyAck?: { host: string; apiStyle?: string | null };
    };
    const host = hostOf(c.baseUrl);
    if (!host || host === "127.0.0.1" || host === "localhost" || host === "::1") return true;
    const style = c.caps?.apiStyle ?? "openai_chat";
    const ack = c.privacyAck;
    if (ack && ack.host.toLowerCase() === host.toLowerCase() && (!ack.apiStyle || ack.apiStyle === style)) return true;
    const ok = await ui.ask({
      title: t("translation.dialog.privacyTitle"),
      note: t("translation.dialog.privacyNote", { host }),
      icon: "i-warn-tri",
      ok: t("translation.dialog.privacyConfirm"),
    });
    if (ok !== true) return false;
    const updated = cfg.providers.map((x) =>
      x.profileKey === p.profileKey
        ? { ...x, config: { ...x.config, privacyAck: { host, at: Math.floor(Date.now() / 1000), apiStyle: style } } }
        : x,
    );
    const saved = await translationApi.saveConfig(cfg.settings, updated, []);
    setConfig(saved);
    return true;
  }

  async function start() {
    if (starting() || running()) return;
    const p = provider();
    const path = docPath();
    if (!p) {
      s.toast(t("translation.dialog.noProvider"));
      return;
    }
    if (scope() === "doc" && !path) return;
    if (scope() === "folder" && !folderPath()) return;
    if (outputMode() === "other_dir" && !outputDir()) {
      s.toast(t("translation.dialog.noDir"));
      return;
    }
    setStarting(true);
    try {
      const pre = await preflight();
      if (pre.cancel) return;
      if (!(await ensurePrivacy())) return;
      const d = defaults();
      const req: StartRequest = {
        scope: scope(),
        docPath: path || null,
        folderPath: folderPath(),
        providerId: p.profileKey,
        targetLang: targetLang(),
        suffixStyle: effectiveSuffixStyle(),
        options: {
          translateFrontmatter: translateFrontmatter(),
          addTranslatedMetadata: d.addTranslatedMetadata,
          // 自动打开新文档已移除（2026-12-13）；字段保留用于协议兼容
          openAfterSave: false,
          chunkChars: d.chunkChars,
          concurrency: d.concurrency,
          glossaryText: d.glossaryText,
          customPrompt: d.customPrompt,
          outputMode: outputMode(),
          outputDir: outputMode() === "other_dir" ? outputDir() : null,
          preserveStructure: d.preserveStructure,
          conflictPolicy: conflictPolicy(),
          conflictDecision: pre.decision ?? null,
          overwriteConfirmed: pre.overwrite,
        },
      };
      setJobId(null);
      setChunkPreviews({});
      planJobId = null;
      setChunkProgress(null);
      const { jobId: id } = await translationApi.start(req);
      setJobId(id);
      setResults([]);
      resultIndex.clear();
      setSummary(null);
      setError(null);
      setProgress(null);
      if (planJobId && planJobId !== id) {
        planJobId = null;
        setChunkPreviews({});
        setChunkProgress(null);
      }
      setPhase("running");
      s.saveSettings({
        translation: {
          ...s.settings().translation,
          targetLang: targetLang(),
          outputMode: outputMode(),
          outputDir: outputDir(),
          suffixStyle: effectiveSuffixStyle(),
          conflictPolicy: conflictPolicy(),
        },
      });
    } catch (e) {
      setError({ code: "unknown", detail: ui.fmtErr(e), retryable: false });
      setPhase("failed");
    } finally {
      setStarting(false);
    }
  }

  async function confirmCancel() {
    const id = jobId();
    if (!id) return;
    const ok = await ui.ask({
      title: t("translation.dialog.cancelConfirmTitle"),
      note: t("translation.dialog.cancelConfirmNote"),
      icon: "i-warn-tri",
      ok: t("translation.dialog.cancel"),
    });
    if (ok === true) await translationApi.cancel(id);
  }

  async function retryFailed() {
    const id = completedJobId ?? jobId();
    if (!id) return;
    try {
      setJobId(null);
      setChunkPreviews({});
      planJobId = null;
      setChunkProgress(null);
      const { jobId: next } = await translationApi.retryFailed(id);
      setJobId(next);
      setResults([]);
      resultIndex.clear();
      setSummary(null);
      setError(null);
      setProgress(null);
      if (planJobId && planJobId !== next) {
        planJobId = null;
        setChunkPreviews({});
        setChunkProgress(null);
      }
      setPhase("running");
    } catch (e) {
      s.toast(ui.fmtErr(e));
    }
  }

  function requestClose(): boolean {
    if (phase() === "running") {
      void confirmCancel();
      return true;
    }
    if (starting()) return true;
    ui.setTranslateOpen(false);
    return true;
  }

  async function openFolder() {
    const dir = outputFolder();
    if (!dir) {
      s.toast(t("translation.dialog.openFolderFailed"));
      return;
    }
    // 完成页的「打开文件夹」是收尾动作：先关对话框，再唤起资源管理器。
    ui.setTranslateOpen(false);
    await revealInFolder(dir, s);
  }

  async function openDoc() {
    const path = openedDocPath() ?? results().find((r) => r.outputPath)?.outputPath;
    if (!path) return;
    ui.setTranslateOpen(false);
    await s.openPath(path);
  }

  function changeProvider() {
    ui.setTranslateOpen(false);
    ui.openSettings("translation");
  }

  return (
    <Show when={ui.translateOpen()}>
      <div
        class="tr-panel open"
        id="translate-panel"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && phase() !== "running" && !starting()) requestClose();
        }}
      >
        <div
          class="tr3-win"
          data-phase={phase()}
          role="dialog"
          aria-modal="true"
          aria-label={t("translation.dialog.title")}
        >
          <header class="tr3-head">
            <div class="tr3-mark">
              <svg class="ico ico-18" aria-hidden="true">
                <use href={headerIcon()} />
              </svg>
            </div>
            <div class="tr3-head-copy">
              <h2>{headerTitle()}</h2>
              <p>{headSub()}</p>
            </div>
            <span class="tr3-state" classList={{ idle: phase() === "setup" && !setupReady() }}>
              <span class="dot" />
              <span>{headStateText()}</span>
            </span>
            <button
              type="button"
              class="tr3-close"
              title={t("translation.dialog.close")}
              aria-label={t("translation.dialog.close")}
              onClick={() => requestClose()}
            >
              <svg class="ico ico-18" aria-hidden="true">
                <use href="#i-x" />
              </svg>
            </button>
          </header>

          <div class="tr3-steps" role="group" aria-label={t("translation.dialog.steps")}>
            <div class={"tr3-step " + stepClass(1)}>
              <span class="tr3-step-dot">
                <span class="num">1</span>
                <svg class="ico ico-12 check" aria-hidden="true">
                  <use href="#i-check" />
                </svg>
              </span>
              <span class="tr3-step-copy">
                <b>{t("translation.dialog.step.setup")}</b>
                <small>{t("translation.dialog.step.setupSub")}</small>
              </span>
            </div>
            <i class={"tr3-line" + (lineDone(1) ? " done" : "")} aria-hidden="true" />
            <div class={"tr3-step " + stepClass(2)}>
              <span class="tr3-step-dot">
                <span class="num">2</span>
                <svg class="ico ico-12 check" aria-hidden="true">
                  <use href="#i-check" />
                </svg>
              </span>
              <span class="tr3-step-copy">
                <b>{t("translation.dialog.step.running")}</b>
                <small>{t("translation.dialog.step.runningSub")}</small>
              </span>
            </div>
            <i class={"tr3-line" + (lineDone(2) ? " done" : "")} aria-hidden="true" />
            <div class={"tr3-step " + stepClass(3)}>
              <span class="tr3-step-dot">
                <span class="num">3</span>
                <svg class="ico ico-12 check" aria-hidden="true">
                  <use href="#i-check" />
                </svg>
              </span>
              <span class="tr3-step-copy">
                <b>{t("translation.dialog.step.done")}</b>
                <small>{t("translation.dialog.step.doneSub")}</small>
              </span>
            </div>
          </div>

          <div class="tr3-body">
            <section class="tr3-screen tr3-setup" classList={{ on: phase() === "setup" }} id="trSetup">
              <section class="tr3-section">
                <div class="tr3-section-head">
                  <div class="tr3-section-title">
                    <span class="tr3-section-index">01</span>
                    <h3>{t("translation.dialog.section.content")}</h3>
                  </div>
                  <span class="tr3-section-hint">{t("translation.dialog.section.contentHint")}</span>
                </div>
                <div class="tr3-scope-tabs" role="group" aria-label={t("translation.dialog.scope")}>
                  <button
                    type="button"
                    class="tr3-scope-tab"
                    classList={{ selected: scope() === "doc" }}
                    aria-pressed={scope() === "doc"}
                    disabled={!docPath() && !folderPath()}
                    onClick={() => setScope("doc")}
                  >
                    <svg class="ico ico-14" aria-hidden="true">
                      <use href="#i-file" />
                    </svg>
                    {t("translation.dialog.scope.doc")}
                  </button>
                  <button
                    type="button"
                    class="tr3-scope-tab"
                    classList={{ selected: scope() === "folder" }}
                    aria-pressed={scope() === "folder"}
                    disabled={!folderPath()}
                    onClick={() => setScope("folder")}
                  >
                    <svg class="ico ico-14" aria-hidden="true">
                      <use href="#i-folder" />
                    </svg>
                    {t("translation.dialog.scope.folder")}
                  </button>
                </div>
                <div class="tr3-source-card">
                  <div class="tr3-source-copy">
                    <div class="tr3-source-name">
                      <svg class="ico ico-14" aria-hidden="true">
                        <use href={scope() === "doc" ? "#i-file" : "#i-folder"} />
                      </svg>
                      <b>
                        {sourceName() ||
                          (scope() === "doc"
                            ? t("translation.dialog.scope.fileEmpty")
                            : t("translation.dialog.scope.pathEmpty"))}
                      </b>
                    </div>
                    <span>{sourceMeta()}</span>
                  </div>
                  <div class="tr3-source-path">
                    <Show
                      when={scope() === "folder" || docPath()}
                      fallback={
                        <button type="button" class="tr3-link" onClick={() => void pickDoc()}>
                          {t("translation.dialog.pickFile")}
                        </button>
                      }
                    >
                      <span>{t("translation.dialog.location")}</span>
                      <code title={scopePath()}>{scopePath() || t("translation.dialog.scope.pathEmpty")}</code>
                    </Show>
                  </div>
                </div>
              </section>

              <section class="tr3-section">
                <div class="tr3-section-head">
                  <div class="tr3-section-title">
                    <span class="tr3-section-index">02</span>
                    <h3>{t("translation.dialog.section.settings")}</h3>
                  </div>
                </div>
                <div class="tr3-settings-grid">
                  <div class="tr3-field">
                    <label for="trTargetLang">{t("translation.dialog.target")}</label>
                    <div class="tr3-select-wrap">
                      <select
                        id="trTargetLang"
                        value={targetLang()}
                        onChange={(e) => setTargetLang(e.currentTarget.value)}
                      >
                        <For each={LANG_TAGS}>{(tag) => <option value={tag}>{langLabel(tag)}</option>}</For>
                      </select>
                      <svg class="ico tr3-select-chev" aria-hidden="true">
                        <use href="#i-chev-d" />
                      </svg>
                    </div>
                    <div class="tr3-field-note">{t("translation.dialog.autoSource")}</div>
                  </div>
                  <div class="tr3-field">
                    <label for="trSuffixStyle">{t("translation.dialog.fileNaming")}</label>
                    <div class="tr3-select-wrap">
                      <select
                        id="trSuffixStyle"
                        value={suffixStyle()}
                        onChange={(e) => {
                          const v = e.currentTarget.value;
                          if (v === "none") {
                            if (!noneAllowed()) {
                              setSuffixStyle("tag");
                              return;
                            }
                            setSuffixStyle("none");
                            const base = scopeSourceDir();
                            const out = outputDir();
                            if (base && out && sameDir(base, out)) {
                              setOutputDir(null);
                              void pickDir();
                            }
                            return;
                          }
                          setSuffixStyle(v === "name" ? "name" : "tag");
                        }}
                      >
                        <option value="tag">{t("translation.dialog.naming.tag")}</option>
                        <option value="name">{t("translation.dialog.naming.name")}</option>
                        <option value="none" disabled={!noneAllowed()}>
                          {t("translation.dialog.naming.none")}
                        </option>
                      </select>
                      <svg class="ico tr3-select-chev" aria-hidden="true">
                        <use href="#i-chev-d" />
                      </svg>
                    </div>
                    <div class="tr3-field-note">
                      <code>{namingHint()}</code>
                    </div>
                  </div>
                  <div class="tr3-field">
                    <label for="trConflict">{t("translation.dialog.conflict")}</label>
                    <div class="tr3-select-wrap">
                      <select
                        id="trConflict"
                        value={conflictPolicy()}
                        onChange={(e) =>
                          setConflictPolicy(
                            e.currentTarget.value === "ask" || e.currentTarget.value === "overwrite"
                              ? (e.currentTarget.value as "ask" | "overwrite")
                              : "number",
                          )
                        }
                      >
                        <option value="number">{t("translation.dialog.conflict.number")}</option>
                        <option value="ask">{t("translation.dialog.conflict.ask")}</option>
                        <option value="overwrite">{t("translation.dialog.conflict.overwrite")}</option>
                      </select>
                      <svg class="ico tr3-select-chev" aria-hidden="true">
                        <use href="#i-chev-d" />
                      </svg>
                    </div>
                    <div class="tr3-field-note">{conflictHint()}</div>
                  </div>
                </div>

                <div class="tr3-save-line">
                  <span class="tr3-save-label">{t("translation.dialog.saveLocation")}</span>
                  <div class="tr3-save-tabs" role="group" aria-label={t("translation.dialog.saveLocation")}>
                    <button
                      type="button"
                      class="tr3-save-tab"
                      classList={{ active: outputMode() === "same_dir" }}
                      aria-pressed={outputMode() === "same_dir"}
                      onClick={() => {
                        setOutputMode("same_dir");
                        if (suffixStyle() === "none") setSuffixStyle("tag");
                      }}
                    >
                      <span class="radio" aria-hidden="true" />
                      {t("translation.dialog.output.same")}
                    </button>
                    <button
                      type="button"
                      class="tr3-save-tab"
                      classList={{ active: outputMode() === "other_dir" }}
                      aria-pressed={outputMode() === "other_dir"}
                      onClick={() => {
                        setOutputMode("other_dir");
                        if (!outputDir()) void pickDir();
                      }}
                    >
                      <span class="radio" aria-hidden="true" />
                      {t("translation.dialog.output.other")}
                    </button>
                  </div>
                  <button
                    type="button"
                    class="tr3-pick-dir"
                    id="trPickDir"
                    disabled={outputMode() !== "other_dir"}
                    title={t("translation.dialog.selectDir")}
                    aria-label={t("translation.dialog.selectDir")}
                    onClick={() => void pickDir()}
                  >
                    <svg class="ico ico-14" aria-hidden="true">
                      <use href="#i-reload" />
                    </svg>
                  </button>
                  <code
                    class="tr3-save-path"
                    classList={{ warn: outputMode() === "other_dir" && (!outputDir() || dirError()) }}
                    title={saveDir()}
                  >
                    {saveDir() || t("translation.dialog.noDirPickHint")}
                  </code>
                </div>

                <div class="tr3-options">
                  <label class="tr3-option">
                    <input
                      type="checkbox"
                      checked={translateFrontmatter()}
                      onChange={(e) => setTranslateFrontmatter(e.currentTarget.checked)}
                    />
                    <span class="tr3-switch" aria-hidden="true" />
                    <span class="tr3-option-copy">
                      <b>{t("translation.dialog.frontmatter")}</b>
                      <small>{t("translation.dialog.frontmatterHint")}</small>
                    </span>
                  </label>
                </div>
              </section>

              <section class="tr3-section">
                <div class="tr3-section-head">
                  <div class="tr3-section-title">
                    <span class="tr3-section-index">03</span>
                    <h3>{t("translation.dialog.overview")}</h3>
                  </div>
                  <span class="tr3-section-hint">{t("translation.dialog.overviewSub")}</span>
                </div>
                <div class="tr3-route">
                  <div class="tr3-route-node">
                    <span class="tr3-route-kicker">{t("translation.dialog.route.source")}</span>
                    <div class="tr3-route-value">
                      <svg class="ico" aria-hidden="true">
                        <use href={scope() === "doc" ? "#i-file" : "#i-folder"} />
                      </svg>
                      <b>{sourceName() || "—"}</b>
                    </div>
                    <span class="tr3-route-sub">{routeSourceSub()}</span>
                  </div>
                  <div class="tr3-route-arrow" aria-hidden="true">
                    <svg class="ico">
                      <use href="#i-arrow-right" />
                    </svg>
                  </div>
                  <div class="tr3-route-node">
                    <span class="tr3-route-kicker">{t("translation.dialog.route.target")}</span>
                    <div class="tr3-route-value">
                      <span class="tr3-lang-mark">{langMark()}</span>
                      <b>{langName(targetLang())}</b>
                    </div>
                    <span class="tr3-route-sub">{t("translation.dialog.autoSource")}</span>
                  </div>
                  <div class="tr3-route-arrow" aria-hidden="true">
                    <svg class="ico">
                      <use href="#i-arrow-right" />
                    </svg>
                  </div>
                  <div class="tr3-route-node">
                    <span class="tr3-route-kicker">{t("translation.dialog.route.output")}</span>
                    <div class="tr3-route-value">
                      <svg class="ico" aria-hidden="true">
                        <use href="#i-file" />
                      </svg>
                      <b class="mono">{outputPreviewName()}</b>
                    </div>
                    <span class="tr3-route-sub">
                      {t("translation.dialog.outputHint", { path: outputPath() || "—" })}
                    </span>
                  </div>
                </div>
                <div class="tr3-overview-meta">
                  <span id="trEstimate">
                    <span>
                      <svg class="ico" aria-hidden="true">
                        <use href="#i-clock" />
                      </svg>
                      {estimateText()}
                    </span>
                    <span>
                      <svg class="ico" aria-hidden="true">
                        <use href="#i-list" />
                      </svg>
                      {t("translation.dialog.estimate.chunks", { count: estimateChunks() })}
                    </span>
                    <span>
                      <svg class="ico" aria-hidden="true">
                        <use href="#i-shield" />
                      </svg>
                      {t("translation.dialog.estimate.local")}
                    </span>
                  </span>
                  <span class="spacer" style={{ flex: "1" }} />
                  <div class="tr3-provider">
                    <span class={"tp-status " + (provider() ? "ok" : "bad")}>
                      <span class="d" />
                      {provider() ? providerKind() : t("translation.dialog.noProvider")}
                    </span>
                    <b>{provider()?.name ?? t("translation.dialog.noProvider")}</b>
                    <span class="tr3-provider-meta">{providerMeta()}</span>
                    <button type="button" class="tr3-link" onClick={changeProvider}>
                      {t("translation.dialog.change")}
                    </button>
                  </div>
                </div>

                <Show when={scope() === "doc" && preview() && !preview()!.pathLengthOk}>
                  <div class="tr3-warn bad">
                    <svg class="ico" aria-hidden="true">
                      <use href="#i-warn" />
                    </svg>
                    <span>{t("translation.dialog.pathTooLong")}</span>
                  </div>
                </Show>
                <Show when={scope() === "folder" && scan()?.truncated}>
                  <div class="tr3-warn">
                    <svg class="ico" aria-hidden="true">
                      <use href="#i-warn" />
                    </svg>
                    <span>{t("translation.dialog.scanTruncated")}</span>
                  </div>
                </Show>
                <Show when={scope() === "folder" && excludedItems().length > 0}>
                  <div class="tr3-excluded">
                    <div class="tr3-excluded-head">
                      <svg class="ico" aria-hidden="true">
                        <use href="#i-warn" />
                      </svg>
                      <div>
                        <b>{excludedTitle()}</b>
                        <span classList={{ bad: noFolderFiles() }}>
                          {noFolderFiles()
                            ? t("translation.dialog.excludedNone")
                            : t("translation.dialog.excludedRemaining", { count: scan()?.fileCount ?? 0 })}
                        </span>
                      </div>
                    </div>
                    <ul class="tr3-excluded-list">
                      <For each={excludedShown()}>
                        {(e) => (
                          <li>
                            <code title={e.path}>{e.relativePath}</code>
                            <span>{excludedReasonText(e)}</span>
                          </li>
                        )}
                      </For>
                    </ul>
                    <Show when={excludedItems().length > EXCLUDED_SHOWN_MAX}>
                      <span class="tr3-excluded-more">
                        {t("translation.dialog.excludedMore", { count: excludedItems().length - EXCLUDED_SHOWN_MAX })}
                      </span>
                    </Show>
                  </div>
                </Show>

                <div class="tr3-privacy">
                  <svg class="ico" aria-hidden="true">
                    <use href="#i-shield" />
                  </svg>
                  <span>{t("translation.dialog.privacy")}</span>
                </div>
              </section>
            </section>

            <section class="tr3-screen tr3-running" classList={{ on: phase() === "running" }} id="trRunning">
              <div class="tr3-run-card">
                <div class="tr3-run-head">
                  <div class="tr3-run-orb">
                    <svg class="ico" aria-hidden="true">
                      <use href="#i-translate" />
                    </svg>
                  </div>
                  <div class="tr3-run-copy">
                    <span class="tr3-eyebrow">{t("translation.dialog.run.eyebrow")}</span>
                    <h3>{runningTitle()}</h3>
                    <p>{runningSub()}</p>
                  </div>
                  <div class="tr3-run-pct">{percent()}%</div>
                </div>
                <div class="tr3-run-track">
                  <i style={{ width: `${percent()}%` }} />
                </div>
                <div class="tr3-run-meta">
                  <span>
                    <small>{t("translation.dialog.elapsed")}</small>
                    <b>{fmtElapsed(progress()?.elapsedMs ?? 0)}</b>
                  </span>
                  <span>
                    <small>{t("translation.dialog.completed")}</small>
                    <b>
                      {runDoneCount()} / {runTotalCount()}
                    </b>
                  </span>
                  <span>{runStatusText()}</span>
                </div>
              </div>

              <div class="tr3-activity-card">
                <div class="tr3-activity-head">
                  <div>
                    <b>{activityTitle()}</b>
                    <span>{activitySub()}</span>
                  </div>
                  <span>{activityNote()}</span>
                </div>
                <div class="tr3-chunk-list" ref={(el) => (runListEl = el)} onScroll={onRunListScroll}>
                  <div class="tr3-list-head" ref={(el) => (runHeadEl = el)}>
                    <span />
                    <span>{t("translation.dialog.index")}</span>
                    <span>
                      {scope() === "folder" ? t("translation.dialog.fileCol") : t("translation.dialog.chunk")}
                    </span>
                    <b>{t("translation.dialog.elapsed")}</b>
                    <em>{t("translation.dialog.status")}</em>
                  </div>
                  <Show when={visibleRunRows().padTop > 0}>
                    <div style={{ height: `${visibleRunRows().padTop}px` }} aria-hidden="true" />
                  </Show>
                  <For each={visibleRunRows().rows}>
                    {(row) => (
                      <div
                        class="tr3-chunk-row"
                        classList={{
                          done: row.status === "done",
                          active: row.status === "running",
                          failed: row.status === "failed",
                          skipped: row.status === "skipped",
                        }}
                      >
                        <span class="tr3-chunk-status">{rowMark(row)}</span>
                        <span class="tr3-chunk-num">{String(row.index + 1).padStart(2, "0")}</span>
                        <span class="tr3-chunk-main">
                          <b title={row.name}>{row.name}</b>
                          <Show when={row.note}>
                            <small>{row.note}</small>
                          </Show>
                        </span>
                        <span class="tr3-chunk-time">{row.elapsedMs ? fmtElapsed(row.elapsedMs) : "—"}</span>
                        <span class="tr3-chunk-state">{rowStateText(row.status)}</span>
                      </div>
                    )}
                  </For>
                  <Show when={visibleRunRows().padBottom > 0}>
                    <div style={{ height: `${visibleRunRows().padBottom}px` }} aria-hidden="true" />
                  </Show>
                </div>
              </div>
            </section>

            <section
              class="tr3-screen tr3-done"
              classList={{
                on: phase() === "done" || phase() === "cancelled" || phase() === "failed",
                bad: phase() === "failed",
                warn: phase() === "cancelled",
              }}
              id="trDone"
            >
              <div class="tr3-done-hero">
                <div class="tr3-done-icon">
                  <svg class="ico" aria-hidden="true">
                    <use
                      href={phase() === "failed" ? "#i-warn-tri" : phase() === "cancelled" ? "#i-stop" : "#i-check"}
                    />
                  </svg>
                </div>
                <div class="tr3-done-copy">
                  <span class="tr3-eyebrow">
                    {phase() === "failed"
                      ? t("translation.dialog.eyebrow.failed")
                      : phase() === "cancelled"
                        ? t("translation.dialog.eyebrow.cancelled")
                        : t("translation.dialog.eyebrow.done")}
                  </span>
                  <h3>{doneTitleText()}</h3>
                  <p>{phase() === "failed" ? errText(error()?.code) : doneSub()}</p>
                </div>
                <Show when={doneOutputPath()}>
                  <button type="button" class="tr3-ghost" onClick={() => void copyOutputPath()}>
                    <svg class="ico ico-12" aria-hidden="true">
                      <use href="#i-copy" />
                    </svg>
                    {t("translation.dialog.copyPath")}
                  </button>
                </Show>
              </div>

              <div class="tr3-done-card">
                <div class="tr3-done-card-head">
                  <span>{t("translation.dialog.outputFile")}</span>
                  <Show when={doneOutputPath()}>
                    <button type="button" class="tr3-link" onClick={() => void revealInFolder(doneOutputPath(), s)}>
                      {t("translation.dialog.reveal")}
                    </button>
                  </Show>
                </div>
                <div class="tr3-done-file">
                  <div class="tr3-file-icon">
                    <svg class="ico ico-18" aria-hidden="true">
                      <use href="#i-file" />
                    </svg>
                  </div>
                  <div class="tr3-done-file-copy">
                    <b title={doneOutputName()}>{doneOutputName() || "—"}</b>
                    <code title={doneOutputPath()}>{doneOutputPath() || "—"}</code>
                  </div>
                </div>
                <div class="tr3-done-metrics">
                  <span>
                    {t("translation.dialog.stat.ok")} <b>{summary()?.ok ?? okCount()}</b>
                  </span>
                  <i />
                  <span>
                    {t("translation.dialog.stat.fail")} <b>{summary()?.fail ?? failedCount()}</b>
                  </span>
                  <i />
                  <span>
                    {t("translation.dialog.stat.skip")} <b>{summary()?.skip ?? skippedCount()}</b>
                  </span>
                  <i />
                  <span>
                    {t("translation.dialog.stat.elapsed")} <b>{fmtElapsed(summary()?.elapsedMs ?? 0)}</b>
                  </span>
                </div>
              </div>

              <Show when={phase() === "failed"}>
                <div class="tr3-error-box">
                  <b>{t("translation.dialog.reasonLabel")}</b>
                  <span>{errText(error()?.code)}</span>
                  <Show when={error()?.detail}>
                    <code>{error()!.detail}</code>
                  </Show>
                  <span>{t("translation.dialog.failedDetail", { code: error()?.code ?? "unknown" })}</span>
                </div>
              </Show>

              <Show
                when={
                  results().length > 0 &&
                  (phase() === "failed" ||
                    phase() === "cancelled" ||
                    (phase() === "done" && scope() === "folder" && (failedCount() > 0 || skippedCount() > 0)))
                }
              >
                <div class="tr3-activity-card tr3-result-card">
                  <div class="tr3-activity-head">
                    <div>
                      <b>{t("translation.dialog.resultFiles")}</b>
                      <span>{t("translation.dialog.resultFilesSub")}</span>
                    </div>
                  </div>
                  <div class="tr3-chunk-list">
                    <div class="tr3-list-head">
                      <span />
                      <span>{t("translation.dialog.index")}</span>
                      <span>{t("translation.dialog.fileCol")}</span>
                      <b>{t("translation.dialog.elapsed")}</b>
                      <em>{t("translation.dialog.status")}</em>
                    </div>
                    <For each={results()}>
                      {(r) => (
                        <div
                          class="tr3-chunk-row"
                          classList={{
                            done: r.status === "done",
                            failed: r.status === "failed",
                            skipped: r.status === "skipped",
                          }}
                        >
                          <span class="tr3-chunk-status">
                            {r.status === "done" ? "✓" : r.status === "failed" ? "×" : "−"}
                          </span>
                          <span class="tr3-chunk-num">{String((r.index ?? 0) + 1).padStart(2, "0")}</span>
                          <span class="tr3-chunk-main">
                            <b title={r.sourcePath}>{r.fileName}</b>
                            <Show when={r.status === "failed" && r.reason}>
                              <small title={r.reason ?? ""}>{r.reason}</small>
                            </Show>
                          </span>
                          <span class="tr3-chunk-time">{r.elapsedMs ? fmtElapsed(r.elapsedMs) : "—"}</span>
                          <span class="tr3-chunk-state">{rowStateText(r.status)}</span>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>

              <Show when={phase() === "done"}>
                <div class="tr3-done-checks">
                  <span>
                    <svg class="ico" aria-hidden="true">
                      <use href="#i-check" />
                    </svg>
                    {t("translation.dialog.check.structure")}
                  </span>
                  <span>
                    <svg class="ico" aria-hidden="true">
                      <use href="#i-check" />
                    </svg>
                    {t("translation.dialog.check.links")}
                  </span>
                  <span>
                    <svg class="ico" aria-hidden="true">
                      <use href="#i-shield" />
                    </svg>
                    {t("translation.dialog.check.original")}
                  </span>
                </div>
              </Show>

              <Show when={phase() === "done" && (failedCount() > 0 || skippedCount() > 0)}>
                <div class="tr3-field-note">
                  {t("translation.dialog.doneSummary", {
                    ok: summary()?.ok ?? okCount(),
                    skip: summary()?.skip ?? skippedCount(),
                    fail: summary()?.fail ?? failedCount(),
                  })}
                </div>
              </Show>
              <Show when={phase() === "cancelled"}>
                <div class="tr3-field-note">{t("translation.dialog.cancelledSummary")}</div>
              </Show>
            </section>
          </div>

          <footer class="tr3-foot">
            <span class="tr3-foot-hint">
              <svg class="ico ico-14" aria-hidden="true">
                <use href={phase() === "failed" ? "#i-warn" : phase() === "cancelled" ? "#i-stop" : "#i-shield"} />
              </svg>
              <span>{footHint()}</span>
            </span>
            <span class="sp" />
            <Show when={phase() === "setup"}>
              <button type="button" class="tr3-btn" onClick={() => ui.setTranslateOpen(false)}>
                {t("common.action.cancel")}
              </button>
              <button
                type="button"
                class="tr3-btn primary"
                disabled={
                  starting() ||
                  !provider() ||
                  (scope() === "doc" && !docPath()) ||
                  (scope() === "folder" && !folderPath()) ||
                  (outputMode() === "other_dir" && (!outputDir() || dirError())) ||
                  (scope() === "doc" && preview() != null && !preview()!.pathLengthOk) ||
                  noFolderFiles()
                }
                onClick={() => void start()}
              >
                {starting() ? t("translation.dialog.preparing") : t("translation.dialog.start")}
                <svg class="ico ico-14" aria-hidden="true">
                  <use href="#i-arrow-right" />
                </svg>
              </button>
            </Show>
            <Show when={phase() === "running"}>
              <button type="button" class="tr3-btn danger" onClick={() => void confirmCancel()}>
                <svg class="ico ico-14" aria-hidden="true">
                  <use href="#i-stop" />
                </svg>
                {t("translation.dialog.cancel")}
              </button>
            </Show>
            <Show when={phase() === "done" || phase() === "cancelled"}>
              <Show when={phase() === "done" && failedCount() > 0}>
                <button type="button" class="tr3-btn" onClick={() => void retryFailed()}>
                  <svg class="ico ico-14" aria-hidden="true">
                    <use href="#i-reload" />
                  </svg>
                  {t("translation.dialog.retryFailed", { count: failedCount() })}
                </button>
              </Show>
              <button type="button" class="tr3-btn" onClick={() => ui.setTranslateOpen(false)}>
                {t("translation.dialog.finish")}
              </button>
              <Show when={scope() === "folder" && doneOutputPath()}>
                <button type="button" class="tr3-btn primary" onClick={() => void openFolder()}>
                  <svg class="ico ico-14" aria-hidden="true">
                    <use href="#i-folder-open" />
                  </svg>
                  {t("translation.dialog.openFolder")}
                </button>
              </Show>
              <Show when={scope() === "doc" && (openedDocPath() !== null || results().some((r) => r.outputPath))}>
                <button type="button" class="tr3-btn primary" onClick={() => void openDoc()}>
                  <svg class="ico ico-14" aria-hidden="true">
                    <use href="#i-open-file" />
                  </svg>
                  {t("translation.dialog.openDoc")}
                </button>
              </Show>
            </Show>
            <Show when={phase() === "failed"}>
              <button type="button" class="tr3-btn" onClick={changeProvider}>
                {t("translation.dialog.back")}
              </button>
              <button
                type="button"
                class="tr3-btn"
                onClick={() => {
                  setPhase("setup");
                  void start();
                }}
              >
                {t("translation.dialog.retry")}
              </button>
              <button type="button" class="tr3-btn primary" onClick={() => ui.setTranslateOpen(false)}>
                {t("translation.dialog.close")}
              </button>
            </Show>
          </footer>
        </div>
      </div>
    </Show>
  );
}
