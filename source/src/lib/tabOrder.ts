/* 页签拖拽排序的纯索引换算（TitleBar 只负责手势与视觉反馈）。
 * slot 是拖拽时的「插入间隙」：0..n，表示插到第 slot 项之前；
 * 源项从数组移除后，其右侧的间隙会左移一格，所以最终下标要按 dropIndex 换算。 */

export function moveTabItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return list.slice();
  const target = Math.max(0, Math.min(to, list.length - 1));
  if (target === from) return list.slice();
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item);
  return next;
}

/** 插入间隙 slot（按移除前的原数组计）→ 移除源项后的最终下标。 */
export function dropIndex(from: number, slot: number, length: number): number {
  const s = Math.max(0, Math.min(slot, length));
  return s > from ? s - 1 : s;
}
