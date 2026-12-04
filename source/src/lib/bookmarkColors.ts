/** 彩色书签的稳定存储值。.mk 中保存语义色名，主题切换只改变 CSS token。 */
import type { MessageKey } from "./i18n";

export const BOOKMARK_COLOR_OPTIONS = [
  { id: "teal", labelKey: "anno.color.teal" },
  { id: "amber", labelKey: "anno.color.amber" },
  { id: "red", labelKey: "anno.color.red" },
  { id: "blue", labelKey: "anno.color.blue" },
] as const satisfies ReadonlyArray<{ id: string; labelKey: MessageKey }>;

export type BookmarkColor = (typeof BOOKMARK_COLOR_OPTIONS)[number]["id"];

export const DEFAULT_BOOKMARK_COLOR: BookmarkColor = "teal";

/** 未知/旧数据统一落到青绿，保证 UI 始终有确定的主题色。 */
export function normalizeBookmarkColor(color: string | null | undefined): BookmarkColor {
  return BOOKMARK_COLOR_OPTIONS.some((item) => item.id === color) ? (color as BookmarkColor) : DEFAULT_BOOKMARK_COLOR;
}

export function bookmarkColorValue(color: string | null | undefined): string {
  return `var(--bm-${normalizeBookmarkColor(color)})`;
}

export function bookmarkColorLabelKey(color: string | null | undefined): MessageKey {
  const id = normalizeBookmarkColor(color);
  return BOOKMARK_COLOR_OPTIONS.find((item) => item.id === id)!.labelKey;
}

export type BookmarkColorFilter = "all" | BookmarkColor;

export interface BookmarkFilterView {
  quote: string;
  note: string;
  section: string;
  color?: string | null;
}

/** 左侧书签栏的搜索 + 颜色筛选（交集）。颜色名只参与匹配，不进入任何可见文案。 */
export function bookmarkMatchesFilter(
  item: BookmarkFilterView,
  filter: BookmarkColorFilter,
  term: string,
  colorLabel: (color: BookmarkColor) => string,
): boolean {
  const color = normalizeBookmarkColor(item.color);
  if (filter !== "all" && color !== filter) return false;
  const q = term.trim().toLocaleLowerCase();
  if (!q) return true;
  return [item.quote, item.note, item.section, colorLabel(color)].join(" ").toLocaleLowerCase().includes(q);
}
