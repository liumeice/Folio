/* 翻译对话框（方案 v0.3 §7.7 / §7.8；界面严格对齐原型 2.2）。
 * 边翻边写：后端每完成一个文件即原子落盘；取消后保留已完成文件。 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { revealInFolder } from "../lib/actions";
import { type MessageKey, t } from "../lib/i18n";
import { rootOf } from "../lib/libtree";
import { useStore } from "../lib/store";
import { translationApi } from "../lib/translation/api";
import { LANG_TAGS, langLabel, langName } from "../lib/translation/langs";
import type {
  CancelledEvent,
  ErrorEvent,
  ErrorInfo,
  FileResult,
  FolderScan,
  NamingPreview,
  ProgressEvent,
  StartRequest,
  TranslationConfig,
  TranslationSummary,
} from "../lib/translation/types";
import * as ui from "../lib/ui";

type Phase = "setup" | "running" | "done" | "cancelled" | "failed";

function baseName(path: string | null | undefined): string {
  if (!path) return "";
  return path.split(/[\\/]/).pop() ?? path;
}

function dirName(path: string | null | undefined): string {
  if (!path) return "";
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i > 0 ? path.slice(0, i) : path;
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
  const [targetLang, setTargetLang] = createSignal("en");
  const [outputMode, setOutputMode] = createSignal<"same_dir" | "other_dir">("same_dir");
  const [outputDir, setOutputDir] = createSignal<string | null>(null);
  const [translateFrontmatter, setTranslateFrontmatter] = createSignal(false);
  const [openAfter, setOpenAfter] = createSignal(true);
  const [preview, setPreview] = createSignal<NamingPreview | null>(null);
  const [scan, setScan] = createSignal<FolderScan | null>(null);
  const [dirError, setDirError] = createSignal(false);
  const [starting, setStarting] = createSignal(false);
  const [jobId, setJobId] = createSignal<string | null>(null);
  const [progress, setProgress] = createSignal<ProgressEvent | null>(null);
  /** 最近一个分片事件的单文件进度；文件夹总进度改用文件完成数，避免多文件交错时回跳。 */
  const [chunkProgress, setChunkProgress] = createSignal<{ done: number; total: number } | null>(null);
  const [results, setResults] = createSignal<FileResult[]>([]);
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
  let lastRequest: StartRequest | null = null;
  let completedJobId: string | null = null;
  let previewSeq = 0;
  let scanSeq = 0;

  const currentDoc = createMemo(() => s.current());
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
    const dir = currentDoc()?.meta.dir;
    return (dir ? rootOf(dir, rs)?.raw : undefined) ?? rs[0] ?? null;
  });
  const scopePath = createMemo(() => (scope() === "doc" ? (currentDoc()?.meta.path ?? "") : (folderPath() ?? "")));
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
  const failedCount = createMemo(() => results().filter((r) => r.status === "failed").length);
  const skippedCount = createMemo(() => results().filter((r) => r.status === "skipped").length);
  const okCount = createMemo(() => results().filter((r) => r.status === "done").length);
  const outputFolder = createMemo(() => {
    if (outputMode() === "other_dir" && outputDir()) return outputDir()!;
    const first = results().find((r) => r.outputPath)?.outputPath;
    return first ? dirName(first) : (folderPath() ?? "");
  });
  const docSub = createMemo(() => {
    const d = currentDoc();
    if (!d) return "";
    return t("translation.dialog.scope.docMeta", {
      name: d.meta.fileName,
      words: fmtWords(d.meta.wordCount),
      sections: d.outline.length,
    });
  });
  const folderSub = createMemo(() => {
    const sc = scan();
    if (!sc) return folderPath() ?? "";
    return t("translation.dialog.scope.folderMeta", {
      name: sc.folderName,
      files: sc.fileCount,
      words: fmtWords(sc.totalWords),
    });
  });
  const previewParts = createMemo(() => {
    const name = scope() === "doc" ? (preview()?.resolvedName ?? "guide.en.md") : (scan()?.folderName ?? "—");
    const label = defaults().suffixStyle === "name" ? langName(targetLang()) : targetLang();
    const marker = `.${label}.`;
    const i = name.lastIndexOf(marker);
    if (i >= 0) return { stem: name.slice(0, i), label, ext: name.slice(i + marker.length) };
    return { stem: name, label: "", ext: "" };
  });
  const previewPath = createMemo(() => {
    if (scope() === "doc") return preview()?.relativePath ?? folderPath() ?? "—";
    return outputMode() === "other_dir" ? (outputDir() ?? "—") : (folderPath() ?? "—");
  });
  const estimateChunks = createMemo(() => {
    const words = scope() === "folder" ? (scan()?.totalWords ?? 0) : (currentDoc()?.meta.wordCount ?? 0);
    return Math.max(1, Math.ceil(words / 400));
  });
  const runningTitle = createMemo(() => {
    if (scope() === "folder") return t("translation.dialog.running.titleFolder");
    return t("translation.dialog.running.titleDoc", {
      name: progress()?.currentFile ?? currentDoc()?.meta.fileName ?? "",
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
    return t("translation.dialog.doneSubDoc", {
      name: out ? baseName(out) : `${previewParts().stem}.${previewParts().label}.${previewParts().ext}`,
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
        return outputMode() === "other_dir" && !outputDir()
          ? t("translation.dialog.needDirFirst")
          : t("translation.dialog.foot.setup");
    }
  });

  function resetState() {
    setPhase("setup");
    setResults([]);
    resultIndex.clear();
    setSummary(null);
    setError(null);
    setProgress(null);
    setChunkProgress(null);
    setOpenedDocPath(null);
    setJobId(null);
    setPreview(null);
    setScan(null);
    setDirError(false);
  }

  async function load() {
    resetState();
    setScope(ui.translateScope());
    setTargetLang(s.settings().translation.targetLang);
    setOutputMode(s.settings().translation.outputMode === "other_dir" ? "other_dir" : "same_dir");
    setOutputDir(s.settings().translation.outputDir);
    setTranslateFrontmatter(s.settings().translation.translateFrontmatter);
    setOpenAfter(s.settings().translation.openAfterSave);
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
      setOpenAfter(cfg.settings.translation.openAfterSave);
    } catch (e) {
      s.toast(t("settings.translation.loadFailed") + ui.fmtErr(e));
    }
    if (currentDoc()) void refreshPreview();
    void refreshScan();
  }

  async function refreshPreview() {
    const doc = currentDoc();
    if (!doc || scope() !== "doc") return;
    const seq = ++previewSeq;
    try {
      const pv = await translationApi.pickOutput({
        docPath: doc.meta.path,
        targetLang: targetLang(),
        suffixStyle: defaults().suffixStyle,
        outputMode: outputMode(),
        outputDir: outputMode() === "other_dir" ? outputDir() : null,
        preserveStructure: defaults().preserveStructure,
        conflictPolicy: defaults().conflictPolicy,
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
        suffixStyle: defaults().suffixStyle,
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
    targetLang();
    outputMode();
    outputDir();
    if (scope() === "folder") void refreshScan();
    else void refreshPreview();
  });

  onMount(() => {
    ui.registerTranslateCloser(() => requestClose());
  });
  onCleanup(() => ui.registerTranslateCloser(undefined));

  onMount(() => {
    const subs: Promise<() => void>[] = [
      translationApi.onProgress((p) => {
        if (p.jobId !== jobId()) return;
        setProgress(p);
        if (p.unit === "chunk") {
          const done = p.fileDone ?? p.done;
          const total = p.fileTotal ?? p.total;
          if (total > 0) setChunkProgress({ done, total });
        } else if (p.phase === "preparing") {
          setChunkProgress(null);
        }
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
        if (p.openedDocPath && openAfter()) {
          void s.openPath(p.openedDocPath).catch(() => undefined);
        }
      }),
      translationApi.onError((p) => {
        if (p.jobId !== jobId()) return;
        const ev = p as ErrorEvent;
        setError(ev.error);
        replaceResults(ev.saved ?? []);
        completedJobId = p.jobId;
        setPhase("failed");
        setJobId(null);
      }),
      translationApi.onCancelled((p) => {
        if (p.jobId !== jobId()) return;
        const ev = p as CancelledEvent;
        setSummary(ev.summary);
        replaceResults(ev.results);
        completedJobId = p.jobId;
        setPhase("cancelled");
        setJobId(null);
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
    setDirError(false);
    setOutputDir(path);
  }

  async function preflight(): Promise<{ decision?: string; overwrite: boolean; cancel?: boolean }> {
    const d = defaults();
    if (scope() === "doc") {
      const pv = preview();
      if (!pv || pv.conflict === "none" || pv.conflict === "numbered") {
        return { decision: pv?.conflict === "numbered" ? "number" : undefined, overwrite: false };
      }
      if (d.conflictPolicy === "number") return { decision: "number", overwrite: false };
      if (d.conflictPolicy === "overwrite") {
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
    if (!sc || sc.conflictCount === 0) return { overwrite: false };
    if (d.conflictPolicy !== "ask") return { overwrite: false };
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
    const doc = currentDoc();
    if (!p) {
      s.toast(t("translation.dialog.noProvider"));
      return;
    }
    if (scope() === "doc" && !doc) return;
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
        docPath: doc?.meta.path ?? null,
        folderPath: folderPath(),
        providerId: p.profileKey,
        targetLang: targetLang(),
        suffixStyle: d.suffixStyle,
        options: {
          translateFrontmatter: translateFrontmatter(),
          addTranslatedMetadata: d.addTranslatedMetadata,
          openAfterSave: openAfter(),
          chunkChars: d.chunkChars,
          concurrency: d.concurrency,
          glossaryText: d.glossaryText,
          customPrompt: d.customPrompt,
          outputMode: outputMode(),
          outputDir: outputMode() === "other_dir" ? outputDir() : null,
          preserveStructure: d.preserveStructure,
          conflictPolicy: d.conflictPolicy,
          conflictDecision: pre.decision ?? null,
          overwriteConfirmed: pre.overwrite,
        },
      };
      lastRequest = req;
      const { jobId: id } = await translationApi.start(req);
      setJobId(id);
      setResults([]);
      resultIndex.clear();
      setSummary(null);
      setError(null);
      setProgress(null);
      setChunkProgress(null);
      setPhase("running");
      s.saveSettings({
        translation: {
          ...s.settings().translation,
          targetLang: targetLang(),
          outputMode: outputMode(),
          outputDir: outputDir(),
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
      const { jobId: next } = await translationApi.retryFailed(id);
      setJobId(next);
      setResults([]);
      resultIndex.clear();
      setSummary(null);
      setError(null);
      setProgress(null);
      setChunkProgress(null);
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
    ui.setSettingsOpen(true);
  }

  function resultClass(status: FileResult["status"]): string {
    if (status === "done") return "ok";
    if (status === "failed") return "fail";
    if (status === "skipped") return "skip";
    return "active";
  }

  return (
    <Show when={ui.translateOpen()}>
      <div
        class="tr-panel open"
        id="translate-panel"
        onMouseDown={(e) => {
          // 翻译进行中点击遮罩不弹取消确认，也不改变任务状态。
          if (e.target === e.currentTarget && phase() !== "running" && !starting()) requestClose();
        }}
      >
        <div class="tr-win tr-simple" role="dialog" aria-modal="true" aria-label={t("translation.dialog.title")}>
          <header class="tr-head">
            <div class="hi">
              <svg class="ico ico-18">
                <use href="#i-translate" />
              </svg>
            </div>
            <div class="ht">
              <h2>{t("translation.dialog.title")}</h2>
              <div class="sub">{headSub()}</div>
            </div>
            <button type="button" class="tr-close" title={t("translation.dialog.close")} onClick={() => requestClose()}>
              <svg class="ico ico-18">
                <use href="#i-x" />
              </svg>
            </button>
          </header>

          <div class="tr-body">
            <section class="tr-phase" id="trSetup" classList={{ on: phase() === "setup" }}>
              <div class="tsy-top">
                <div class="tsy-top-main">
                  <header class="tsy-sec-h">
                    <span class="tsy-sec-ic">
                      <svg class="ico ico-16">
                        <use href="#i-folder" />
                      </svg>
                    </span>
                    <div class="tsy-sec-t">
                      <b>{t("translation.dialog.scope")}</b>
                      <span>{t("translation.dialog.scopeSub")}</span>
                    </div>
                  </header>

                  <div class="tr-scope">
                    <button
                      type="button"
                      class="tsx-scope-card tr-scope-card"
                      aria-pressed={scope() === "doc"}
                      disabled={!currentDoc()}
                      onClick={() => setScope("doc")}
                    >
                      <span class="ts-ic">
                        <svg class="ico ico-18">
                          <use href="#i-md" />
                        </svg>
                      </span>
                      <span class="ts-main">
                        <b>{t("translation.dialog.scope.doc")}</b>
                        <span>{docSub()}</span>
                      </span>
                      <span class="ts-check">
                        <svg class="ico ico-12">
                          <use href="#i-check" />
                        </svg>
                      </span>
                    </button>
                    <button
                      type="button"
                      class="tsx-scope-card tr-scope-card"
                      aria-pressed={scope() === "folder"}
                      disabled={!folderPath()}
                      onClick={() => setScope("folder")}
                    >
                      <span class="ts-ic">
                        <svg class="ico ico-18">
                          <use href="#i-folder" />
                        </svg>
                      </span>
                      <span class="ts-main">
                        <b>{t("translation.dialog.scope.folder")}</b>
                        <span>{folderSub()}</span>
                      </span>
                      <span class="ts-check">
                        <svg class="ico ico-12">
                          <use href="#i-check" />
                        </svg>
                      </span>
                    </button>
                  </div>
                  <div class="tr-scope-path" title={scopePath()}>
                    <svg class="ico ico-12">
                      <use href={scope() === "doc" ? "#i-md" : "#i-folder"} />
                    </svg>
                    <span>{scopePath() || (scope() === "folder" ? t("translation.dialog.scope.pathEmpty") : "—")}</span>
                  </div>

                  <div class="tr-out-row">
                    <div class="tsx-field tsy-field">
                      <label for="trTargetLang">{t("translation.dialog.target")}</label>
                      <div class="tsx-field-row">
                        <select
                          class="tp-sel"
                          id="trTargetLang"
                          value={targetLang()}
                          onChange={(e) => setTargetLang(e.currentTarget.value)}
                        >
                          <For each={LANG_TAGS}>{(tag) => <option value={tag}>{langLabel(tag)}</option>}</For>
                        </select>
                      </div>
                    </div>
                    <div class="tsx-field tsy-field">
                      <label for="trPickDir">{t("translation.dialog.output")}</label>
                      <div class="tr-save-opts">
                        <button
                          type="button"
                          class="proto"
                          aria-pressed={outputMode() === "same_dir"}
                          onClick={() => setOutputMode("same_dir")}
                        >
                          <i />
                          {t("translation.dialog.output.same")}
                        </button>
                        <button
                          type="button"
                          class="proto"
                          aria-pressed={outputMode() === "other_dir"}
                          onClick={() => {
                            setOutputMode("other_dir");
                            if (!outputDir()) void pickDir();
                          }}
                        >
                          <i />
                          {t("translation.dialog.output.other")}
                        </button>
                        <button
                          type="button"
                          class="iconbtn"
                          id="trPickDir"
                          disabled={outputMode() !== "other_dir"}
                          title={t("translation.dialog.selectDir")}
                          aria-label={t("translation.dialog.selectDir")}
                          onClick={() => void pickDir()}
                        >
                          <svg class="ico ico-16">
                            <use href="#i-reload" />
                          </svg>
                        </button>
                      </div>
                      <div
                        class="tr-save-hint"
                        classList={{ warn: outputMode() === "other_dir" && (!outputDir() || dirError()) }}
                      >
                        {outputMode() === "other_dir"
                          ? outputDir()
                            ? t("translation.dialog.dirSelected", { path: outputDir()! })
                            : t("translation.dialog.noDirPickHint")
                          : t("translation.dialog.sameDirHint", {
                              dir:
                                baseName(scope() === "doc" ? currentDoc()?.meta.dir : folderPath()) ||
                                t("side.crumb.folder"),
                            })}
                      </div>
                    </div>
                  </div>

                  <div class="tsx-options">
                    <label class="tsx-option">
                      <input
                        type="checkbox"
                        checked={translateFrontmatter()}
                        onChange={(e) => setTranslateFrontmatter(e.currentTarget.checked)}
                      />
                      <span>{t("translation.dialog.frontmatter")}</span>
                    </label>
                    <label class="tsx-option">
                      <input
                        type="checkbox"
                        checked={openAfter()}
                        onChange={(e) => setOpenAfter(e.currentTarget.checked)}
                      />
                      <span>{t("translation.dialog.openAfter")}</span>
                    </label>
                  </div>
                </div>

                <aside class="tsy-provider">
                  <div class="tsy-provider-top">
                    <span class={"tp-status " + (provider() ? "ok" : "bad")}>
                      <span class="d" />
                      {provider() ? providerKind() : t("translation.dialog.noProvider")}
                    </span>
                    <button type="button" class="linkbtn" onClick={changeProvider}>
                      {t("translation.dialog.change")}
                    </button>
                  </div>
                  <b>{provider()?.name ?? t("translation.dialog.noProvider")}</b>
                  <span>{providerMeta()}</span>
                </aside>
              </div>

              <div class="tsy-divider" />

              <div class="tsy-bottom">
                <header class="tsy-sec-h">
                  <span class="tsy-sec-ic plain">
                    <svg class="ico ico-16">
                      <use href="#i-info" />
                    </svg>
                  </span>
                  <div class="tsy-sec-t">
                    <b>{t("translation.dialog.overview")}</b>
                    <span>{t("translation.dialog.overviewSub")}</span>
                  </div>
                </header>

                <div class="tsy-summary-grid">
                  <div class="tsy-sum-col out">
                    <span class="tsy-row-label">{t("translation.dialog.outputFile")}</span>
                    <div class="tsx-output">
                      <svg class="ico ico-14">
                        <use href="#i-file" />
                      </svg>
                      <span>
                        {previewParts().stem}
                        {previewParts().label ? "." : ""}
                        <Show when={previewParts().label}>
                          <em>{previewParts().label}</em>
                        </Show>
                        {previewParts().label ? "." : ""}
                        {previewParts().ext}
                      </span>
                    </div>
                    <span class="tsx-row-hint">{t("translation.dialog.outputHint", { path: previewPath() })}</span>
                  </div>
                  <div class="tsy-sum-col est">
                    <span class="tsy-row-label">{t("translation.dialog.estimate")}</span>
                    <div class="tr-estimate-line">
                      <span>
                        <svg class="ico ico-12">
                          <use href="#i-clock" />
                        </svg>
                        {t("translation.dialog.estimate.time")}
                      </span>
                      <span>
                        <svg class="ico ico-12">
                          <use href="#i-list" />
                        </svg>
                        {t("translation.dialog.estimate.chunks", { count: estimateChunks() })}
                      </span>
                      <span>
                        <svg class="ico ico-12">
                          <use href="#i-shield" />
                        </svg>
                        {t("translation.dialog.estimate.local")}
                      </span>
                    </div>
                  </div>
                </div>

                <Show when={scope() === "doc" && preview() && !preview()!.pathLengthOk}>
                  <div class="tr-done-note bad">{t("translation.dialog.pathTooLong")}</div>
                </Show>
                <Show when={scope() === "folder" && scan()?.truncated}>
                  <div class="tr-done-note warn">{t("translation.dialog.scanTruncated")}</div>
                </Show>
                <Show when={scope() === "folder" && (scan()?.oversizedCount ?? 0) > 0}>
                  <div class="tr-done-note warn">
                    {t("translation.dialog.scanOversized", { count: scan()!.oversizedCount })}
                  </div>
                </Show>
                <Show when={scope() === "folder" && (scan()?.excludedCount ?? 0) > 0}>
                  <div class="tr-done-note warn">
                    {t("translation.dialog.scanExcluded", { count: scan()!.excludedCount })}
                  </div>
                </Show>

                <div class="tsx-privacy">
                  <svg class="ico ico-14">
                    <use href="#i-shield" />
                  </svg>
                  <span>{t("translation.dialog.privacy")}</span>
                </div>
              </div>
            </section>

            <section class="tr-phase" id="trRunning" classList={{ on: phase() === "running" }}>
              <div class="tsx-run-card">
                <div class="tr-run-head">
                  <div class="tsx-run-copy">
                    <h3>{runningTitle()}</h3>
                    <Show when={scope() === "folder" && folderPath()}>
                      <p class="tr-run-path" title={folderPath()!}>
                        {folderPath()}
                      </p>
                    </Show>
                    <p>{runningSub()}</p>
                  </div>
                  <div class="tr-run-pct">{percent()}%</div>
                </div>
                <div class="tr-run-bar">
                  <i style={{ width: `${percent()}%` }} />
                </div>
                <div class="tr-run-meta">
                  <span>
                    {t("translation.dialog.run.chunks", {
                      done: chunkMeta()?.done ?? 0,
                      total: chunkMeta()?.total ?? 0,
                    })}
                  </span>
                  <span>
                    {t("translation.dialog.run.fileElapsed", {
                      time: fmtElapsed(progress()?.fileElapsedMs ?? 0),
                    })}
                  </span>
                  <span>{t("translation.dialog.run.state")}</span>
                  <span class="sp" />
                  <span class="tp-action-note">{t("translation.dialog.run.note")}</span>
                </div>
              </div>
              <Show when={scope() === "folder"}>
                <div class="tr-file-list">
                  <div class="tr-fl-head">
                    <span />
                    <span>{t("translation.dialog.fileCol")}</span>
                    <b>{t("translation.dialog.words")}</b>
                    <b>{t("translation.dialog.elapsed")}</b>
                  </div>
                  <For each={results()}>
                    {(r) => (
                      <>
                        <div class={"tr-file-row " + (r.status === "running" ? "active" : r.status)}>
                          <span class="st">
                            {r.status === "done"
                              ? "✓"
                              : r.status === "failed"
                                ? "✕"
                                : r.status === "skipped"
                                  ? "−"
                                  : "●"}
                          </span>
                          <span class="fn" title={r.sourcePath}>
                            {r.fileName}
                          </span>
                          <span class="fw">{r.words ? fmtWords(r.words) : "—"}</span>
                          <span class="ft">{r.elapsedMs ? fmtElapsed(r.elapsedMs) : "—"}</span>
                        </div>
                        <Show when={r.status === "failed" && !!r.reason}>
                          <div class="tr-reason-row">
                            <svg class="ico ico-12">
                              <use href="#i-warn" />
                            </svg>
                            <Show when={r.errorCode}>
                              <span class="tr-reason-code">{r.errorCode}</span>
                            </Show>
                            <span class="tr-reason-text" title={r.reason ?? ""}>
                              {errText(r.errorCode)}
                              {r.reason ? ` · ${r.reason}` : ""}
                            </span>
                          </div>
                        </Show>
                      </>
                    )}
                  </For>
                </div>
              </Show>
            </section>

            <section class="tr-phase" id="trFailed" classList={{ on: phase() === "failed" }}>
              <div class="tsx-done-card">
                <div class="tr-done-head">
                  <div class="tr-done-ic bad">
                    <svg class="ico ico-18">
                      <use href="#i-warn" />
                    </svg>
                  </div>
                  <div class="tsx-done-copy">
                    <h3>
                      {t("translation.dialog.failedTitle")} · {error()?.code ?? "unknown"}
                    </h3>
                    <p>{errText(error()?.code)}</p>
                  </div>
                </div>
                <Show when={error()?.detail}>
                  {(detail) => (
                    <div class="tr-reason-box">
                      <b>{t("translation.dialog.reasonLabel")}</b>
                      <span>{detail()}</span>
                    </div>
                  )}
                </Show>
                <div class="tr-done-note">
                  {t("translation.dialog.failedDetail", { code: error()?.code ?? "unknown" })}
                </div>
                <Show
                  when={results().length > 0}
                  fallback={<div class="tr-done-note">{t("translation.dialog.nothingSaved")}</div>}
                >
                  <div class="tr-done-note ok">{t("translation.dialog.savedFiles", { count: results().length })}</div>
                  <div class="tr-result-list">
                    <div class="tr-fl-head res">
                      <span />
                      <span>{t("translation.dialog.fileCol")}</span>
                      <b>{t("translation.dialog.words")}</b>
                      <b>{t("translation.dialog.elapsed")}</b>
                      <b>{t("translation.dialog.status")}</b>
                    </div>
                    <For each={results()}>
                      {(r) => (
                        <div class={"tr-result-row " + resultClass(r.status)}>
                          <span class="st">{r.status === "done" ? "✓" : r.status === "failed" ? "✕" : "−"}</span>
                          <span class="fn">{r.fileName}</span>
                          <span class="fw">{r.words ? fmtWords(r.words) : "—"}</span>
                          <span class="ft">{r.elapsedMs ? fmtElapsed(r.elapsedMs) : "—"}</span>
                          <span class="st-tag">{t("translation.dialog.status.saved")}</span>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            </section>

            <section class="tr-phase" id="trDone" classList={{ on: phase() === "done" || phase() === "cancelled" }}>
              <div class="tsx-done-card">
                <div class="tr-done-head">
                  <div class="tr-done-ic">
                    <svg class="ico ico-18">
                      <use href="#i-check" />
                    </svg>
                  </div>
                  <div class="tsx-done-copy">
                    <h3>
                      {phase() === "cancelled"
                        ? t("translation.dialog.cancelledTitle")
                        : scope() === "folder"
                          ? t("translation.dialog.folderDoneTitle")
                          : t("translation.dialog.doneTitle")}
                    </h3>
                    <p>{doneSub()}</p>
                  </div>
                </div>
                <div class="tr-done-stats">
                  <div class="ok">
                    <b>{summary()?.ok ?? okCount()}</b>
                    <span>{t("translation.dialog.stat.ok")}</span>
                  </div>
                  <div class="fail" classList={{ zero: (summary()?.fail ?? failedCount()) === 0 }}>
                    <b>{summary()?.fail ?? failedCount()}</b>
                    <span>{t("translation.dialog.stat.fail")}</span>
                  </div>
                  <div class="skip" classList={{ zero: (summary()?.skip ?? skippedCount()) === 0 }}>
                    <b>{summary()?.skip ?? skippedCount()}</b>
                    <span>{t("translation.dialog.stat.skip")}</span>
                  </div>
                  <div>
                    <b>{fmtElapsed(summary()?.elapsedMs ?? 0)}</b>
                    <span>{t("translation.dialog.stat.elapsed")}</span>
                  </div>
                </div>
                <div class="tr-result-list">
                  <div class="tr-fl-head res">
                    <span />
                    <span>{t("translation.dialog.fileCol")}</span>
                    <b>{t("translation.dialog.words")}</b>
                    <b>{t("translation.dialog.elapsed")}</b>
                    <b>{t("translation.dialog.status")}</b>
                  </div>
                  <For each={results()}>
                    {(r) => (
                      <>
                        <div
                          class={"tr-result-row " + resultClass(r.status)}
                          title={
                            r.reason ?? (r.status === "skipped" ? t("translation.dialog.reason.exists") : undefined)
                          }
                        >
                          <span class="st">{r.status === "done" ? "✓" : r.status === "failed" ? "✕" : "−"}</span>
                          <span class="fn" title={r.sourcePath}>
                            {r.outputPath ? `${r.fileName} → ${baseName(r.outputPath)}` : r.fileName}
                          </span>
                          <span class="fw">{r.words ? fmtWords(r.words) : "—"}</span>
                          <span class="ft">{r.elapsedMs ? fmtElapsed(r.elapsedMs) : "—"}</span>
                          <span class="st-tag">
                            {r.status === "done"
                              ? t("translation.dialog.status.saved")
                              : r.status === "failed"
                                ? t("translation.dialog.status.failed")
                                : t("translation.dialog.status.skippedShort")}
                          </span>
                        </div>
                        <Show when={r.status === "failed" && !!r.reason}>
                          <div class="tr-reason-row">
                            <svg class="ico ico-12">
                              <use href="#i-warn" />
                            </svg>
                            <Show when={r.errorCode}>
                              <span class="tr-reason-code">{r.errorCode}</span>
                            </Show>
                            <span class="tr-reason-text" title={r.reason ?? ""}>
                              {errText(r.errorCode)}
                              {r.reason ? ` · ${r.reason}` : ""}
                            </span>
                          </div>
                        </Show>
                      </>
                    )}
                  </For>
                </div>
                <div class="tr-done-note">
                  <Show
                    when={phase() === "cancelled"}
                    fallback={
                      <span class="summary">
                        {t("translation.dialog.doneSummary", {
                          ok: summary()?.ok ?? okCount(),
                          skip: summary()?.skip ?? skippedCount(),
                          fail: summary()?.fail ?? failedCount(),
                        })}
                      </span>
                    }
                  >
                    <span class="warn">{t("translation.dialog.cancelledSummary")}</span>
                  </Show>
                </div>
              </div>
            </section>
          </div>

          <footer class="tr-foot">
            <span class="hint">{footHint()}</span>
            <span class="sp" />
            <Show when={phase() === "setup"}>
              <button type="button" class="btn" onClick={() => ui.setTranslateOpen(false)}>
                {t("common.action.cancel")}
              </button>
              <button
                type="button"
                class="btn primary"
                disabled={
                  starting() ||
                  !provider() ||
                  (scope() === "folder" && !folderPath()) ||
                  (outputMode() === "other_dir" && (!outputDir() || dirError())) ||
                  (scope() === "doc" && preview() != null && !preview()!.pathLengthOk)
                }
                onClick={() => void start()}
              >
                <svg class="ico ico-14">
                  <use href="#i-play" />
                </svg>
                {starting() ? t("translation.dialog.preparing") : t("translation.dialog.start")}
              </button>
            </Show>
            <Show when={phase() === "running"}>
              <button type="button" class="btn danger" onClick={() => void confirmCancel()}>
                <svg class="ico ico-14">
                  <use href="#i-stop" />
                </svg>
                {t("translation.dialog.cancel")}
              </button>
            </Show>
            <Show when={phase() === "done" || phase() === "cancelled"}>
              <Show when={phase() === "done" && failedCount() > 0}>
                <button type="button" class="btn" onClick={() => void retryFailed()}>
                  <svg class="ico ico-14">
                    <use href="#i-reload" />
                  </svg>
                  {t("translation.dialog.retryFailed", { count: failedCount() })}
                </button>
              </Show>
              <button type="button" class="btn" onClick={() => ui.setTranslateOpen(false)}>
                {t("translation.dialog.finish")}
              </button>
              <Show when={phase() === "done" && scope() === "folder"}>
                <button type="button" class="btn primary" onClick={() => void openFolder()}>
                  <svg class="ico ico-14">
                    <use href="#i-folder" />
                  </svg>
                  {t("translation.dialog.openFolder")}
                </button>
              </Show>
              <Show
                when={
                  phase() === "done" && scope() === "doc" && (openedDocPath() || results().some((r) => r.outputPath))
                }
              >
                <button type="button" class="btn primary" onClick={() => void openDoc()}>
                  <svg class="ico ico-14">
                    <use href="#i-open-file" />
                  </svg>
                  {t("translation.dialog.openDoc")}
                </button>
              </Show>
            </Show>
            <Show when={phase() === "failed"}>
              <button type="button" class="btn" onClick={changeProvider}>
                {t("translation.dialog.back")}
              </button>
              <button
                type="button"
                class="btn"
                onClick={() => {
                  setPhase("setup");
                  if (lastRequest) void start();
                }}
              >
                {t("translation.dialog.retry")}
              </button>
              <button type="button" class="btn primary" onClick={() => ui.setTranslateOpen(false)}>
                {t("translation.dialog.close")}
              </button>
            </Show>
          </footer>
        </div>
      </div>
    </Show>
  );
}
