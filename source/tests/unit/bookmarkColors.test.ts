import assert from "node:assert/strict";
import test from "node:test";
import {
  type BookmarkColor,
  bookmarkColorLabelKey,
  bookmarkColorValue,
  bookmarkMatchesFilter,
  DEFAULT_BOOKMARK_COLOR,
  normalizeBookmarkColor,
} from "../../src/lib/bookmarkColors.ts";

const LABELS: Record<BookmarkColor, string> = {
  teal: "青绿",
  amber: "琥珀",
  red: "朱砂",
  blue: "黛蓝",
};
const labelOf = (color: BookmarkColor) => LABELS[color];

test("书签颜色：合法语义色保留，未知/旧数据回退青绿", () => {
  assert.equal(normalizeBookmarkColor("amber"), "amber");
  assert.equal(normalizeBookmarkColor("red"), "red");
  assert.equal(normalizeBookmarkColor("blue"), "blue");
  assert.equal(normalizeBookmarkColor(undefined), DEFAULT_BOOKMARK_COLOR);
  assert.equal(normalizeBookmarkColor("legacy-custom"), DEFAULT_BOOKMARK_COLOR);
});

test("书签颜色：主题变量与翻译 key 一一对应", () => {
  assert.equal(bookmarkColorValue("teal"), "var(--bm-teal)");
  assert.equal(bookmarkColorValue(undefined), "var(--bm-teal)");
  assert.equal(bookmarkColorLabelKey("amber"), "anno.color.amber");
  assert.equal(bookmarkColorLabelKey("unknown"), "anno.color.teal");
});

test("书签筛选：颜色与搜索词交集，旧数据按 teal 参与筛选", () => {
  const items = [
    { quote: "索引只保存派生数据", note: "评审说明", section: "3. 检索", color: "amber" },
    { quote: "Markdown 是事实源", note: "青绿笔记", section: "1. 目标", color: "teal" },
    { quote: "旧书签没有颜色字段", note: "", section: "", color: undefined },
    { quote: "外部修改不得静默覆盖", note: "冲突", section: "4. 安全", color: "red" },
  ];
  assert.deepEqual(
    items.filter((it) => bookmarkMatchesFilter(it, "amber", "", labelOf)).map((it) => it.quote),
    ["索引只保存派生数据"],
  );
  // 旧数据 color 缺失 → teal 筛选命中，而不是落入"未知"口袋
  assert.deepEqual(
    items.filter((it) => bookmarkMatchesFilter(it, "teal", "", labelOf)).map((it) => it.quote),
    ["Markdown 是事实源", "旧书签没有颜色字段"],
  );
  // 搜索 + 颜色必须同时生效；不可见色名也可作为检索词
  assert.deepEqual(
    items.filter((it) => bookmarkMatchesFilter(it, "teal", "青绿", labelOf)).map((it) => it.quote),
    ["Markdown 是事实源", "旧书签没有颜色字段"],
  );
  assert.equal(items.filter((it) => bookmarkMatchesFilter(it, "all", "冲突", labelOf)).length, 1);
  assert.equal(items.filter((it) => bookmarkMatchesFilter(it, "blue", "冲突", labelOf)).length, 0);
});
