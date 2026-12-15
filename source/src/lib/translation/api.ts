/* 翻译 API：Tauri invoke + 事件；浏览器回退用 localStorage 与定时器模拟流程。 */
import { DEFAULT_SETTINGS, normalizeSettings } from "../defaults";
import type { Settings } from "../types";
import type {
  CancelledEvent,
  ChunkPlanEvent,
  DoneEvent,
  ErrorEvent,
  FileEvent,
  FolderScan,
  GlossaryImportResult,
  LlmConfig,
  ModelInfo,
  NamingPreview,
  ProgressEvent,
  ProviderProfile,
  ProviderStatus,
  SecretChange,
  StartRequest,
  TranslationConfig,
} from "./types";

type AnyWin = Record<string, unknown>;
export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in (window as unknown as AnyWin);

let coreModule: Promise<typeof import("@tauri-apps/api/core")> | null = null;
function loadCore() {
  return (coreModule ??= import("@tauri-apps/api/core"));
}
async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await loadCore();
  return invoke<T>(cmd, args);
}

const LS_CONFIG = "folio:translationConfig";

function demoProvider(): ProviderProfile {
  const config: LlmConfig = {
    vendor: "openai",
    apiStyle: "openai_chat",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    temperature: 0.2,
    maxTokens: 4096,
    timeoutSecs: 600,
    extraHeaders: {},
    caps: {
      apiStyle: "openai_chat",
      jsonMode: "json_object",
      supportsTemperature: true,
      hasModelsEndpoint: true,
    },
    privacyAck: null,
  };
  return {
    id: "llm:openai",
    profileKey: "llm:openai",
    kind: "llm",
    name: "OpenAI · gpt-4.1-mini",
    enabled: true,
    hasSecret: false,
    config,
  };
}

function defaultConfig(): TranslationConfig {
  return { settings: structuredClone(DEFAULT_SETTINGS), providers: [demoProvider()] };
}

function readMockConfig(): TranslationConfig {
  try {
    const raw = localStorage.getItem(LS_CONFIG);
    if (raw) {
      const parsed = JSON.parse(raw) as TranslationConfig;
      return {
        settings: { ...DEFAULT_SETTINGS, ...parsed.settings },
        providers: parsed.providers?.length ? parsed.providers : [demoProvider()],
      };
    }
  } catch {
    /* ignore */
  }
  return defaultConfig();
}

function writeMockConfig(c: TranslationConfig) {
  try {
    localStorage.setItem(LS_CONFIG, JSON.stringify(c));
  } catch {
    /* ignore */
  }
}

/* ── 模拟事件总线 ─────────────────────────────────────────────────────── */

type Listener = (payload: unknown) => void;
const mockBus = new Map<string, Set<Listener>>();
function mockOn(name: string, cb: Listener): () => void {
  let set = mockBus.get(name);
  if (!set) {
    set = new Set();
    mockBus.set(name, set);
  }
  set.add(cb);
  return () => set?.delete(cb);
}
function mockEmit(name: string, payload: unknown) {
  for (const cb of mockBus.get(name) ?? []) cb(payload);
}

interface MockJob {
  jobId: string;
  request: StartRequest;
  timer?: number;
  cancelled: boolean;
  results: FileEvent[];
  started: number;
}
let mockJob: MockJob | null = null;

/** 浏览器 E2E/演示钩子：`folio-browser-mock:translation-big=<n>` 时模拟 n 个文件的目录翻译。
 *  只影响浏览器 mock（Tauri 走真实扫描），用于验证大清单的虚拟滚动。 */
function mockFolderFileCount(): number {
  try {
    if (typeof localStorage === "undefined") return 0;
    const n = Number(localStorage.getItem("folio-browser-mock:translation-big") ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.min(20000, Math.floor(n)) : 0;
  } catch {
    return 0;
  }
}

function mockFiles(req: StartRequest): { sourcePath: string; fileName: string }[] {
  if (req.scope === "doc") {
    const p = req.docPath ?? "D:/notes/guide.md";
    return [{ sourcePath: p, fileName: p.split(/[\\/]/).pop() ?? "guide.md" }];
  }
  const root = (req.folderPath ?? "D:/notes").replace(/[\\/]+$/, "");
  const big = mockFolderFileCount();
  if (big > 0) {
    return Array.from({ length: big }, (_, i) => {
      const name = `f-${String(i).padStart(3, "0")}.md`;
      return { sourcePath: `${root}/${name}`, fileName: name };
    });
  }
  return ["guide.md", "chapter-1.md", "chapter-2.md"].map((name) => ({
    sourcePath: `${root}/${name}`,
    fileName: name,
  }));
}

function mockStart(req: StartRequest): { jobId: string } {
  const jobId = `mock-${Date.now()}`;
  const files = mockFiles(req);
  const job: MockJob = { jobId, request: req, cancelled: false, results: [], started: Date.now() };
  mockJob = job;
  const total = files.length;
  files.forEach((f, index) => {
    const result: FileEvent = {
      jobId,
      index,
      total,
      sourcePath: f.sourcePath,
      fileName: f.fileName,
      outputPath: null,
      words: 1200 + index * 300,
      elapsedMs: 0,
      status: "running",
      errorCode: null,
      reason: null,
    };
    job.results.push(result);
  });
  let tick = 0;
  const step = () => {
    if (job.cancelled) return;
    tick += 1;
    const elapsed = Date.now() - job.started;
    mockEmit("translation://progress", {
      jobId,
      phase: tick === 1 ? "preparing" : "running",
      done: Math.min(tick - 1, total),
      total,
      unit: "file",
      elapsedMs: elapsed,
      currentFile: files[Math.min(tick - 1, total - 1)]?.fileName,
    } satisfies ProgressEvent);
    if (tick <= total) {
      const r = job.results[tick - 1];
      const ok = !r.fileName.includes("chapter-2");
      const updated: FileEvent = {
        ...r,
        status: ok ? "done" : "failed",
        outputPath: ok ? `${r.sourcePath.replace(/\.md$/, "")}.en.md` : null,
        elapsedMs: 800 + tick * 120,
        errorCode: ok ? null : "INVALID_RESPONSE",
        reason: ok ? null : "mock failure",
      };
      job.results[tick - 1] = updated;
      mockEmit("translation://file", updated);
      job.timer = window.setTimeout(step, 420);
      return;
    }
    const results = job.results.map((r) => ({ ...r }));
    const ok = results.filter((r) => r.status === "done").length;
    const fail = results.filter((r) => r.status === "failed").length;
    mockEmit("translation://done", {
      jobId,
      summary: { ok, fail, skip: 0, elapsedMs: Date.now() - job.started },
      results,
      openedDocPath: results.find((r) => r.status === "done")?.outputPath ?? null,
    } satisfies DoneEvent);
    mockJob = null;
  };
  job.timer = window.setTimeout(step, 120);
  return { jobId };
}

function mockCancel(jobId: string): boolean {
  const job = mockJob;
  if (!job || job.jobId !== jobId) return false;
  job.cancelled = true;
  if (job.timer) window.clearTimeout(job.timer);
  const results = job.results.map((r) => ({ ...r }));
  const kept = results.filter((r) => r.status === "done");
  mockEmit("translation://cancelled", {
    jobId,
    summary: {
      ok: kept.length,
      fail: results.filter((r) => r.status === "failed").length,
      skip: 0,
      elapsedMs: Date.now() - job.started,
    },
    results,
    keptFiles: kept.length,
  } satisfies CancelledEvent);
  mockJob = null;
  return true;
}

/* ── 配置 ─────────────────────────────────────────────────────────────── */

async function getConfig(): Promise<TranslationConfig> {
  if (isTauri) return invoke("translation_config_get");
  return readMockConfig();
}

function maskSecret(value: string): string {
  const chars = [...value];
  if (chars.length <= 8) return "•".repeat(Math.max(8, chars.length));
  return `${chars.slice(0, 4).join("")}${"•".repeat(Math.min(12, chars.length - 8))}${chars.slice(-4).join("")}`;
}

async function saveConfig(
  settings: Settings,
  providers: ProviderProfile[],
  secrets: SecretChange[],
): Promise<TranslationConfig> {
  if (isTauri) return invoke("translation_config_save", { settings: normalizeSettings(settings), providers, secrets });
  const marked = providers.map((p) => {
    const change = secrets.find((s) => s.profileId === p.profileKey && s.action === "set");
    return {
      ...p,
      hasSecret: p.hasSecret || !!change,
      secretMask: change?.value ? maskSecret(change.value) : p.secretMask,
    };
  });
  const cfg = { settings, providers: marked };
  writeMockConfig(cfg);
  return cfg;
}

async function testProvider(profile: ProviderProfile, secret?: string): Promise<ProviderStatus> {
  if (isTauri) return invoke("translation_provider_test", { profile, secret: secret ?? null });
  await new Promise((r) => setTimeout(r, 260));
  const model = (profile.config as { model?: string }).model;
  return { ok: true, latencyMs: 128, model, warnings: [], effective: profile.kind };
}

async function listModels(profile: ProviderProfile, secret?: string): Promise<ModelInfo[]> {
  if (isTauri) return invoke("translation_models_list", { profile, secret: secret ?? null });
  await new Promise((r) => setTimeout(r, 180));
  return [{ id: "demo-model" }, { id: "demo-model-mini" }];
}

/* ── 目录 / 命名 ──────────────────────────────────────────────────────── */

async function scanFolder(args: {
  folderPath: string;
  includeSubdirs: boolean;
  targetLang: string;
  suffixStyle: string;
  outputMode: string;
  outputDir: string | null;
  preserveStructure: boolean;
}): Promise<FolderScan> {
  if (isTauri) return invoke("translation_scan_folder", args);
  const files = mockFiles({
    scope: "folder",
    folderPath: args.folderPath,
    providerId: "",
    targetLang: args.targetLang,
    options: {},
  } as unknown as StartRequest);
  return {
    folderName:
      args.folderPath
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() ?? "notes",
    fileCount: files.length,
    totalWords: 5400,
    totalBytes: 24000,
    excludedCount: 0,
    excludedFiles: [],
    oversizedCount: 0,
    conflictCount: 0,
    files: files.map((f, i) => ({
      path: f.sourcePath,
      fileName: f.fileName,
      words: 1200 + i * 300,
      bytes: 8000,
      conflict: false,
    })),
    truncated: false,
    warnings: [],
  };
}

async function pickDir(): Promise<string | null> {
  if (isTauri) return invoke("translation_pick_dir");
  return null;
}

async function validateDir(path: string): Promise<{ ok: boolean; reason?: string }> {
  if (isTauri) return invoke("translation_validate_dir", { path });
  return { ok: !!path.trim() };
}

async function pickOutput(args: {
  docPath: string;
  targetLang: string;
  suffixStyle: string;
  outputMode: string;
  outputDir: string | null;
  preserveStructure: boolean;
  conflictPolicy: string;
}): Promise<NamingPreview> {
  if (isTauri) return invoke("translation_pick_output", args);
  const name = args.docPath.split(/[\\/]/).pop() ?? "guide.md";
  const stem = name.replace(/\.(md|markdown)$/i, "");
  const ext = name.endsWith(".markdown") ? "markdown" : "md";
  const resolved = `${stem}.${args.targetLang}.${ext}`;
  return {
    baseName: resolved,
    resolvedName: resolved,
    relativePath: resolved,
    conflict: "none",
    pathLengthOk: true,
  };
}

/* ── 翻译任务 ─────────────────────────────────────────────────────────── */

async function start(req: StartRequest): Promise<{ jobId: string }> {
  if (isTauri) return invoke("translation_start", { req });
  return mockStart(req);
}

async function cancel(jobId: string): Promise<boolean> {
  if (isTauri) return invoke("translation_cancel", { jobId });
  return mockCancel(jobId);
}

async function retryFailed(jobId: string): Promise<{ jobId: string }> {
  if (isTauri) return invoke("translation_retry_failed", { jobId });
  if (!mockJob) throw new Error("no failed job");
  return mockStart(mockJob.request);
}

/* ── 术语表 ───────────────────────────────────────────────────────────── */

async function glossaryImport(currentText: string): Promise<GlossaryImportResult | null> {
  if (isTauri) return invoke("translation_glossary_import", { currentText });
  return null;
}

async function glossaryExport(text: string, format: "csv" | "json"): Promise<string | null> {
  if (isTauri) return invoke("translation_glossary_export", { text, format });
  const body = format === "json" ? text : `source,target\n${text.replace(/=/g, ",")}`;
  const blob = new Blob([body], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `folio-glossary.${format}`;
  a.click();
  URL.revokeObjectURL(a.href);
  return a.download;
}

/* ── 事件订阅 ─────────────────────────────────────────────────────────── */

async function subscribe<T>(name: string, cb: (p: T) => void): Promise<() => void> {
  if (!isTauri) return mockOn(name, cb as Listener);
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(name, (e) => cb(e.payload));
}

export const translationApi = {
  getConfig,
  saveConfig,
  testProvider,
  listModels,
  scanFolder,
  pickDir,
  validateDir,
  pickOutput,
  start,
  cancel,
  retryFailed,
  glossaryImport,
  glossaryExport,
  onProgress: (cb: (p: ProgressEvent) => void) => subscribe("translation://progress", cb),
  onChunkPlan: (cb: (p: ChunkPlanEvent) => void) => subscribe("translation://chunks", cb),
  onFile: (cb: (p: FileEvent) => void) => subscribe("translation://file", cb),
  onDone: (cb: (p: DoneEvent) => void) => subscribe("translation://done", cb),
  onError: (cb: (p: ErrorEvent) => void) => subscribe("translation://error", cb),
  onCancelled: (cb: (p: CancelledEvent) => void) => subscribe("translation://cancelled", cb),
};

export type { ProviderProfile, TranslationConfig };
