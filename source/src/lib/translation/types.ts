/* 翻译前端类型：与 folio-translate / Tauri 命令载荷一一对应（camelCase）。 */
import type { Settings, TranslationSettings } from "../types";

export type ProviderKind = "llm" | "engine" | "ollama";
export type ApiStyle = "openai_chat" | "anthropic_messages" | "gemini_generate";
export type JsonMode = "json_object" | "json_schema_strict" | "prompt_only";
export type OutputMode = "same_dir" | "other_dir";
export type ConflictPolicy = "number" | "ask" | "overwrite";

export interface LlmCaps {
  apiStyle: ApiStyle;
  jsonMode: JsonMode;
  supportsTemperature: boolean;
  supportsStream: boolean;
  hasModelsEndpoint: boolean;
  reasoningDeltaKey?: string | null;
  chatPathTemplate?: string | null;
  authHeader?: string | null;
}

export interface PrivacyAck {
  host: string;
  at: number;
  apiStyle?: string | null;
}

export interface LlmConfig {
  vendor: string;
  apiStyle: ApiStyle;
  baseUrl: string;
  model: string;
  temperature: number;
  maxTokens: number;
  timeoutSecs: number;
  /** 模型上下文窗口；0 = 未知/不检查。 */
  contextTokens?: number;
  firstByteSecs?: number;
  extraHeaders: Record<string, string>;
  caps: LlmCaps;
  privacyAck?: PrivacyAck | null;
  apiVersion?: string | null;
  /** 测试连接成功后置 true；仅用于供应商下拉的已连通标记。 */
  lastTestOk?: boolean;
}

export interface EngineConfig {
  engine: string;
  endpoint: string;
  appId?: string | null;
  region?: string | null;
  formality?: string | null;
  glossaryId?: string | null;
  jsonPath?: string | null;
  extraHeaders: Record<string, string>;
  timeoutSecs: number;
  firstByteSecs?: number;
  batch?: boolean | null;
  /** 测试连接成功后置 true；仅用于引擎下拉的已连通标记。 */
  lastTestOk?: boolean;
}

export interface OllamaConfig {
  baseUrl: string;
  model: string;
  numCtx: number;
  numPredict: number;
  temperature: number;
  keepAlive: string;
  timeoutSecs: number;
  firstByteSecs?: number;
}

export type ProviderConfig = LlmConfig | EngineConfig | OllamaConfig;

export interface ProviderProfile {
  id: string;
  profileKey: string;
  kind: ProviderKind;
  name: string;
  enabled: boolean;
  hasSecret?: boolean;
  /** 后端返回的密钥展示掩码（前 4 + 后 4）；永不包含明文。 */
  secretMask?: string | null;
  config: ProviderConfig;
}

export interface TranslationConfig {
  settings: Settings;
  providers: ProviderProfile[];
}

export interface ProviderStatus {
  ok: boolean;
  latencyMs: number;
  model?: string | null;
  version?: string | null;
  warnings: string[];
  effective?: string | null;
}

export interface ModelInfo {
  id: string;
  name?: string | null;
}

export interface SecretChange {
  profileId: string;
  action: "set" | "clear";
  value?: string;
}

export interface FileResult {
  sourcePath: string;
  fileName: string;
  outputPath?: string | null;
  words: number;
  elapsedMs: number;
  status: "running" | "done" | "failed" | "skipped";
  errorCode?: string | null;
  reason?: string | null;
  /** 前端本地排序用；来自 translation://file 的 index，done 事件结果可能没有。 */
  index?: number;
}

export interface TranslationSummary {
  ok: number;
  fail: number;
  skip: number;
  elapsedMs: number;
}

export interface ProgressEvent {
  jobId: string;
  phase: "preparing" | "running";
  done: number;
  total: number;
  unit: "chunk" | "file";
  elapsedMs: number;
  fileElapsedMs?: number;
  currentFile?: string | null;
  /** v1.1：当前并行文件数。 */
  activeFiles?: number;
  /** v1.1：分片所属文件的源序号。 */
  fileIndex?: number | null;
  /** v1.1：任务级已完成/已登记分片数。 */
  jobDone?: number;
  jobTotal?: number;
  /** v1.1：当前文件内已完成/总分片数。 */
  fileDone?: number;
  fileTotal?: number;
}

export interface ChunkPreviewInfo {
  index: number;
  preview: string;
}

/** 单文件分块计划：运行列表据此显示每块开头文字。 */
export interface ChunkPlanEvent {
  jobId: string;
  fileIndex: number;
  fileName: string;
  chunks: ChunkPreviewInfo[];
}

export interface FileEvent extends FileResult {
  jobId: string;
  index: number;
  total: number;
}

export interface DoneEvent {
  jobId: string;
  summary: TranslationSummary;
  results: FileResult[];
  openedDocPath?: string | null;
}

export interface CancelledEvent {
  jobId: string;
  summary: TranslationSummary;
  results: FileResult[];
  keptFiles: number;
}

export interface ErrorInfo {
  code: string;
  detail: string;
  retryable: boolean;
}

export interface ErrorEvent {
  jobId: string;
  error: ErrorInfo;
  saved: FileResult[];
}

export interface FolderScanFile {
  path: string;
  fileName: string;
  words: number;
  bytes: number;
  conflict: boolean;
}

/** 扫描时被排除的条目：名字 + 可翻译的原因，供对话框逐条展示。 */
export interface FolderScanExcluded {
  path: string;
  /** 相对扫描根目录的路径，优先展示这个，避免长路径截断后看不出是哪个文件。 */
  relativePath: string;
  /** file / dir / symlink */
  kind: string;
  /** hidden / temp / symlink / target_lang / oversized / output_dir / unreadable */
  reason: string;
}

export interface FolderScan {
  folderName: string;
  fileCount: number;
  totalWords: number;
  totalBytes: number;
  excludedCount: number;
  excludedFiles: FolderScanExcluded[];
  oversizedCount: number;
  conflictCount: number;
  files: FolderScanFile[];
  truncated: boolean;
  warnings: string[];
}

export interface NamingPreview {
  baseName: string;
  resolvedName: string;
  relativePath: string;
  conflict: "none" | "numbered" | "skip" | "overwrite";
  pathLengthOk: boolean;
}

export interface GlossaryImportResult {
  text: string;
  imported: number;
  updated: number;
  invalid: number;
  warnings: string[];
}

export interface TranslateOptions {
  translateFrontmatter: boolean;
  addTranslatedMetadata: boolean;
  openAfterSave: boolean;
  chunkChars: number;
  concurrency: number;
  glossaryText: string;
  customPrompt: string;
  outputMode: OutputMode;
  outputDir: string | null;
  preserveStructure: boolean;
  conflictPolicy: ConflictPolicy;
  conflictDecision?: string | null;
  overwriteConfirmed: boolean;
}

export interface StartRequest {
  scope: "doc" | "folder";
  docPath?: string | null;
  folderPath?: string | null;
  providerId: string;
  targetLang: string;
  suffixStyle?: string | null;
  options: TranslateOptions;
}

export type { TranslationSettings };
