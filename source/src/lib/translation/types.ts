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
}

export interface OllamaConfig {
  baseUrl: string;
  model: string;
  numCtx: number;
  numPredict: number;
  temperature: number;
  keepAlive: string;
  timeoutSecs: number;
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

export interface FolderScan {
  folderName: string;
  fileCount: number;
  totalWords: number;
  totalBytes: number;
  excludedCount: number;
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
