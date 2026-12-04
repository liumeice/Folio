/* 自动更新（2026-12-03，方案 T-22）。
 * 纯判定与错误分类放在这里，便于单测；真正的 check/download 只在 Tauri 运行时动态加载插件。
 * 约束：启动检查必须异步、不阻塞首屏；网络/离线失败静默或轻提示。 */
/** 本地判断，避免 import api.ts 把 ?raw markdown 带进 Node 单测。 */
const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>);

export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const UPDATE_LAST_CHECK_KEY = "folio.lastUpdateCheck";

export type UpdatePhase = "idle" | "checking" | "available" | "downloading" | "installing" | "ready" | "error";
export type UpdateErrorKind = "network" | "signature" | "other";

/** 24h 节流 + 开关；lastTs 为 null 表示从未检查过。 */
export function shouldCheck(lastTs: number | null, now: number, enabled = true): boolean {
  if (!enabled) return false;
  if (lastTs == null) return true;
  return now - lastTs >= UPDATE_CHECK_INTERVAL_MS;
}

/** 更新失败的可读分类：签名校验失败必须显式提示，网络问题可静默/轻提示。 */
export function classifyUpdateError(e: unknown): UpdateErrorKind {
  const msg = (e instanceof Error ? e.message : String(e ?? "")).toLowerCase();
  if (/signature|minisign|verify|invalid signature|pubkey/.test(msg)) return "signature";
  if (/network|offline|dns|connect|timeout|tls|certificate|proxy/.test(msg)) return "network";
  return "other";
}

/** 下载进度：total 为空表示服务端未给 content-length，UI 走不确定进度条。 */
export interface UpdateDownloadProgress {
  received: number;
  total: number | null;
}

/** 已下载字节 → 百分比；总量未知/非法时返回 null。 */
export function progressPercent(received: number, total: number | null): number | null {
  if (total == null || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((received / total) * 100)));
}

/** 只检查，不下载；返回新版本号（无更新/非 Tauri 返回 null）。 */
export async function checkForUpdate(): Promise<string | null> {
  if (!isTauri) return null;
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check();
  return update?.version ?? null;
}

/**
 * 检查 → 下载 → 安装 → 重启。onPhase 用于 UI 进度；返回是否真的走了更新流程。
 * 调用方负责把异常交给 classifyUpdateError 分类。
 */
export async function checkAndInstall(
  onPhase: (phase: UpdatePhase, detail?: string) => void,
  onProgress?: (progress: UpdateDownloadProgress) => void,
): Promise<boolean> {
  if (!isTauri) return false;
  onPhase("checking");
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check();
  if (!update) {
    onPhase("idle");
    return false;
  }
  onPhase("available", update.version);
  onPhase("downloading", update.version);
  let received = 0;
  let total: number | null = null;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") {
      total = event.data.contentLength ?? null;
      received = 0;
      onProgress?.({ received, total });
    } else if (event.event === "Progress") {
      received += event.data.chunkLength;
      onProgress?.({ received, total });
    } else if (event.event === "Finished") {
      // 部分 CDN 不给 content-length；完成时补成 100%，避免指示条停在未知态。
      onProgress?.({ received: total ?? received, total: total ?? received });
      onPhase("installing", update.version);
    }
  });
  onPhase("ready", update.version);
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
  return true;
}
