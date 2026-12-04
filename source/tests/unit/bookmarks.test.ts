/* 阅读标注书签重定位（方案 2026-11-30 §5.3）：行号 1 起；定位顺序
 * 原行命中（含跨行选区）→ 全文唯一 quote → 上文+quote+下文 → 失效；
 * 2026-12-01 需求方定夺：不按标题/章节兜底，直接取选择文本和所在行号。 */

import assert from "node:assert/strict";
import test from "node:test";
import { type BlockView, bmkNorm, newRangeBookmark, resolveBookmarks } from "../../src/lib/bookmarks.ts";
import type { BookmarkFile } from "../../src/lib/types.ts";

const blocks: BlockView[] = [
  { line: 1, text: "第一章 总览" },
  { line: 2, text: "左侧有两个入口：打开文件夹负责目录。" },
  { line: 5, text: "最近打开负责回到读过的文档。" },
  { line: 9, text: "保存文档不会改变它属于哪个文件夹。" },
  { line: 12, text: "第二章 细节" },
  { line: 13, text: "保存文档不会改变它属于哪个文件夹。见第二章说明。" },
];

function file(bookmarks: BookmarkFile["bookmarks"]): BookmarkFile {
  return { format: "folio-bmk", version: 1, doc: "a.md", updatedAt: "", bookmarks };
}
const mk = (anchor: BookmarkFile["bookmarks"][number]["anchor"]) => ({
  id: "x" + Math.random(),
  kind: "range" as const,
  anchor,
  note: "",
  createdAt: "",
  updatedAt: "",
});

test("原行命中：quote 在 startLine 块内 → ok", () => {
  const r = resolveBookmarks(file([mk({ startLine: 2, endLine: 2, quote: "打开文件夹负责目录" })]), blocks);
  assert.equal(r[0].state, "ok");
  assert.equal(r[0].line, 2);
});

test("空白归一：跨行/多空格 quote 仍能命中", () => {
  const r = resolveBookmarks(file([mk({ startLine: 2, endLine: 2, quote: "左侧有两个入口：   打开文件夹" })]), blocks);
  assert.equal(r[0].state, "ok");
});

test("行号漂移：quote 全文唯一 → moved 到新行", () => {
  const r = resolveBookmarks(file([mk({ startLine: 3, endLine: 3, quote: "最近打开负责回到读过的文档" })]), blocks);
  assert.equal(r[0].state, "moved");
  assert.equal(r[0].line, 5);
});

test("quote 多处出现：上下文唯一命中 → moved", () => {
  const r = resolveBookmarks(
    file([mk({ startLine: 4, endLine: 4, quote: "保存文档不会改变", suffix: "它属于哪个文件夹。见" })]),
    blocks,
  );
  // 上下文 = quote+suffix，仅第 13 行块包含（第 9 行块后没有"见"）
  assert.equal(r[0].state, "moved");
  assert.equal(r[0].line, 13);
});

test("不取标题：quote 全丢 → dead，不按 section 标题行兜底", () => {
  const r = resolveBookmarks(
    file([mk({ startLine: 30, endLine: 30, quote: "不存在的句子", section: "第二章 细节" })]),
    blocks,
  );
  assert.equal(r[0].state, "dead");
  assert.equal(r[0].line, 13); // 夹到末行；若按章节兜底会是标题行 12
});

test("全失效 → dead 且保留记录（不删除）", () => {
  const r = resolveBookmarks(file([mk({ startLine: 30, endLine: 30, quote: "不存在的句子" })]), blocks);
  assert.equal(r[0].state, "dead");
  assert.equal(r.length, 1);
});

test("行书签越界 → 夹到末行并标 moved", () => {
  const r = resolveBookmarks(file([mk({ startLine: 99, endLine: 99 })]), blocks);
  assert.equal(r[0].state, "moved");
  assert.equal(r[0].line, 13);
  const ok = resolveBookmarks(file([mk({ startLine: 5, endLine: 5 })]), blocks);
  assert.equal(ok[0].state, "ok");
  assert.equal(ok[0].line, 5);
});

test("空文件/空数组 → 空结果", () => {
  assert.deepEqual(resolveBookmarks(null, blocks), []);
  assert.deepEqual(resolveBookmarks(file([]), blocks), []);
});

test("选区建书签：quote/前后文按块内渲染文本截取（1 起行号），endLine 随选区", () => {
  const bm = newRangeBookmark({
    line: 2,
    endLine: 3,
    quote: "打开文件夹负责目录",
    blockText: "左侧有两个入口：打开文件夹负责目录。",
    section: "第一章 总览",
    sectionLine: 1,
  });
  assert.equal(bm.kind, "range");
  assert.equal(bm.anchor.startLine, 2);
  assert.equal(bm.anchor.endLine, 3);
  assert.equal(bm.anchor.quote, "打开文件夹负责目录");
  assert.equal(bm.anchor.prefix, "左侧有两个入口：");
  assert.equal(bm.anchor.suffix, "。");
  assert.equal(bm.anchor.sectionLine, 1);
  assert.equal(bm.color, "teal");
  assert.ok(bm.id.length >= 6);
});

test("无标题多行段落：逐行块表按选择文本所在行定位", () => {
  // 一个段落（3 行源文本）在渲染层按 <br> 拆成逐行块
  const lines: BlockView[] = [
    { line: 1, text: "第一条规则" },
    { line: 2, text: "第二条规则" },
    { line: 3, text: "第三条：请移步其他板块" },
  ];
  const ok = resolveBookmarks(file([mk({ startLine: 3, endLine: 3, quote: "请移步其他板块" })]), lines);
  assert.equal(ok[0].state, "ok");
  assert.equal(ok[0].line, 3);
  // 旧数据 startLine=1（整段起点）：quote 唯一命中第 3 行 → 自愈为 moved 3
  const old = resolveBookmarks(file([mk({ startLine: 1, endLine: 1, quote: "请移步其他板块" })]), lines);
  assert.equal(old[0].state, "moved");
  assert.equal(old[0].line, 3);
});

test("跨行选区：startLine..endLine 连续行拼接命中 → ok", () => {
  const lines: BlockView[] = [
    { line: 1, text: "第一行内容" },
    { line: 2, text: "第二行内容" },
    { line: 3, text: "第三行内容" },
  ];
  const r = resolveBookmarks(file([mk({ startLine: 2, endLine: 3, quote: "第二行内容 第三行内容" })]), lines);
  assert.equal(r[0].state, "ok");
  assert.equal(r[0].line, 2);
});

test("bmkNorm：换行与连续空白折叠", () => {
  assert.equal(bmkNorm(" a\n\t b  c "), "a b c");
  assert.equal(bmkNorm(null), "");
});
