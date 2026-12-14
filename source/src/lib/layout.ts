/* 左右栏宽度：分隔条拖动 + 约束计算。纯函数放这里，便于单测（tests/unit/layout.test.ts）。
 *
 * 约束怎么定的：窗口最小宽 1000（PRD FR-11.2），rail 48 + 分隔条 6 固定，
 * 阅读区至少要留 CENTER_MIN=680（行宽上限 1120 时靠 flex 自然缩，但正文不能挤到没法读），
 * 左侧面板再宽也不超过 SIDE_MAX_STATIC=560（大纲/库列表再宽就是浪费）。
 * 所以 side 的上限 = min(560, 窗口宽 - 680)，并且永远 ≥ 下限 210。 */

export const SIDE_MIN = 210;
export const SIDE_DEFAULT = 266; // 与 app.css 的 --w-side 初值一致，改一处必须改两处
export const SIDE_MAX_STATIC = 560;
export const CENTER_MIN = 680;
export const STEP = 16; // 键盘方向键步长

/* 搜索对话框「打开的文件夹 / 全部文档」双栏：左树宽度可拖动。
 * 约束按 .sr-body 的实际宽度算：右栏至少留 SR_LIST_MIN，左树本身不超过 SR_TREE_MAX_STATIC。 */
export const SR_TREE_MIN = 140;
export const SR_TREE_DEFAULT = 210; // 与 app.css 的 .sr-tree 初值一致
export const SR_TREE_MAX_STATIC = 560;
export const SR_LIST_MIN = 240;

/** 当前对话框宽度下，搜索左树允许的最大宽度 */
export function srTreeMax(bodyWidth: number): number {
  return Math.max(SR_TREE_MIN, Math.min(SR_TREE_MAX_STATIC, Math.floor(bodyWidth) - SR_LIST_MIN));
}

/** 把任意来源的搜索左树宽度夹进合法区间 */
export function clampSrTree(px: number | null | undefined, bodyWidth: number): number {
  const v = Math.round(px ?? SR_TREE_DEFAULT);
  return Math.min(Math.max(v, SR_TREE_MIN), srTreeMax(bodyWidth));
}

/* 搜索对话框本体尺寸：右下角拖动可同时改宽高。
 * 边界跟着窗口走：左右各留 40px 遮罩边距、顶部 96 / 底部 40（与 .overlay 的 padding 一致），
 * 再叠加 max-width:92vw 的旧约束；窄窗口时下限自动让位，避免 min > max。 */
export const SR_PAL_MIN_W = 560;
export const SR_PAL_MIN_H = 180;
export interface SrPalBounds {
  minW: number;
  maxW: number;
  minH: number;
  maxH: number;
}

export function srPalBounds(vw: number, vh: number): SrPalBounds {
  const maxW = Math.max(320, Math.min(Math.floor(vw - 80), Math.floor(vw * 0.92)));
  const maxH = Math.max(220, Math.floor(vh - 136));
  return {
    minW: Math.min(SR_PAL_MIN_W, maxW),
    maxW,
    minH: Math.min(SR_PAL_MIN_H, maxH),
    maxH,
  };
}

/** 当前窗口宽度下，左侧面板允许的最大宽度 */
export function sideMax(innerWidth: number): number {
  return Math.max(SIDE_MIN, Math.min(SIDE_MAX_STATIC, Math.floor(innerWidth) - CENTER_MIN));
}

/** 把任意来源的宽度（含 null/越界/窗口已缩窄）夹进合法区间 */
export function clampSide(px: number | null | undefined, innerWidth: number): number {
  const v = Math.round(px ?? SIDE_DEFAULT);
  return Math.min(Math.max(v, SIDE_MIN), sideMax(innerWidth));
}

/** 写 CSS 变量：侧栏宽度唯一的生效路径（.side{width:var(--w-side)}） */
export function applySide(px: number): void {
  document.documentElement.style.setProperty("--w-side", px + "px");
}
