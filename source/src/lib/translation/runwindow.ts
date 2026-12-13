/* 翻译运行列表的虚拟窗口（纯函数，单测在 tests/unit/translation-runwindow.test.ts）。
 *
 * 列表行高固定（.tr3-chunk-row 44px + 行间 1px），表头 sticky 在滚动内容顶部。
 * 之前用「当前文件附近 200 行」的硬窗口，目录超过 200 个文件时用户看不到完整清单；
 * 这里改为按滚动位置算出完整列表中的可见区间，JSX 只渲染这一段，上下用等高占位撑住
 * 滚动条。total 可到 20000（批量上限），每次进度更新也只重建视口附近几十行。 */

export interface RunWindow {
  /** 可见区间 [first, last) */
  first: number;
  last: number;
  /** 上方/下方占位高度（px） */
  padTop: number;
  padBottom: number;
}

/** @param total 总行数
 *  @param scrollTop 滚动容器 scrollTop
 *  @param viewH 滚动容器 clientHeight
 *  @param headerH sticky 表头高度（占滚动内容顶部，不算可见行区）
 *  @param pitch 行距（行高 + 行间 gap）
 *  @param overscan 上下各多渲染几行，减少快速滚动白屏 */
export function runWindow(
  total: number,
  scrollTop: number,
  viewH: number,
  headerH: number,
  pitch: number,
  overscan: number,
): RunWindow {
  const n = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0;
  if (n === 0) return { first: 0, last: 0, padTop: 0, padBottom: 0 };
  const p = Number.isFinite(pitch) && pitch > 0 ? pitch : 1;
  const head = Number.isFinite(headerH) ? Math.max(0, headerH) : 0;
  const view = Number.isFinite(viewH) ? Math.max(0, viewH) : 0;
  const over = Number.isFinite(overscan) ? Math.max(0, Math.floor(overscan)) : 0;
  const top = Math.max(0, (Number.isFinite(scrollTop) ? scrollTop : 0) - head);
  // 可见行数：表头以下的空间 / 行距；至少 1 行，避免未测量时算出空列表
  const visible = Math.max(1, Math.ceil(Math.max(0, view - head) / p) + 1);
  // first 也要夹到 total：触底/回弹时 scrollTop 可能超过内容高度
  const first = Math.min(n, Math.max(0, Math.floor(top / p) - over));
  const last = Math.min(n, first + visible + over * 2);
  return { first, last, padTop: first * p, padBottom: (n - last) * p };
}
