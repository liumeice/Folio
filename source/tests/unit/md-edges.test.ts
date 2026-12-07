/* Markdown 解析的边缘分支（从 md.test.ts 的大回归面中独立出来）：
 * 列表项内缩进代码、实体 alt、跨行引用定义、列表打断段落规则、脚注续行、
 * 表格内未闭合反引号、任务序号 DOM 查询。 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { installDom } from "../helpers/dom.ts";

const dom = installDom();
const { mdToHtml, taskOrdinalOf, flipTaskInSrc } = await import("../../src/lib/md.ts");

test("列表项内再深 4 列的段落 → 项内缩进代码块", () => {
  const h = mdToHtml("- item\n\n      code line\n");
  assert.ok(h.includes('<div class="codeblock"'), h);
  assert.ok(h.includes("code line"), h);
  assert.ok(h.includes('data-line-start="2"'), "代码块锚到源行号");
});

test("图片 alt 的实体只透传不二次转义", () => {
  const h = mdToHtml("![AT&amp;T](/u)\n");
  assert.ok(h.includes('alt="AT&amp;T"'), h);
  assert.ok(!h.includes("&amp;amp;"), "不得二次转义：" + h);
});

test("参考式链接定义可跨行（目标在下一行）", () => {
  const h = mdToHtml('[ref]:\n  https://example.com "t"\n\nsee [ref]\n');
  assert.ok(h.includes('href="https://example.com"'), h);
  assert.ok(h.includes('title="t"'), h);
  assert.ok(!h.includes("[ref]:"), "定义行被消费");
});

test("有序列表从 3 开始不能打断段落（CommonMark 5.2）", () => {
  const h = mdToHtml("para\n3. item\n");
  assert.ok(!h.includes("<ol"), h);
  assert.ok(h.includes("3. item"), "原文保留为段落文本：" + h);
});

test("列表项内段落被反缩进编号闭合：非 1 有序项继续成项（GFM 5.2 补充，2026-12-07）", () => {
  // 需求方截图缺陷：1. 标题 + 续行正文后接 3./5./… 被旧状态机当懒延续吞进首项。
  // GFM 实测：标记反缩进到项内容列之前时列表项先闭合，非 1 编号可起新项。
  const src = "1. **A**\n正文一\n3. **B**\n正文二\n5. **C**\n";
  const h = mdToHtml(src);
  assert.equal((h.match(/<ol[\s>]/g) ?? []).length, 1, "同一有序容器：" + h);
  assert.equal((h.match(/<li[\s>]/g) ?? []).length, 3, "3/5 不得被吞成首项文本：" + h);
  assert.ok(/<li[^>]*><strong>A<\/strong><br>正文一<\/li>/.test(h), "软换行边界与段内同策略：" + h);
  // 列模型阈值：标记缩进 < 项内容列（"1. "=3）→ 新项；缩进到内容列 → 仍是段落文字
  assert.equal((mdToHtml("1. a\nbody\n  3. b\n").match(/<li[\s>]/g) ?? []).length, 2, "2 列 < 3：闭合");
  assert.equal((mdToHtml("1. a\nbody\n   3. b\n").match(/<li[\s>]/g) ?? []).length, 1, "3 列 = 内容列：懒延续");
  // 嵌套同口径：内层段落闭合后 3. 仍是内层兄弟项
  const n = mdToHtml("1. a\n   1. x\n   body\n   3. y\n2. b\n");
  assert.equal((n.match(/<li[\s>]/g) ?? []).length, 4, "内层 2 项 + 外层 2 项：" + n);
  assert.ok(n.includes(`--mnr:'1.1. '"`) && n.includes(`--mnr:'1.2. '"`), "内层层级编号续排：" + n);
  // 反缩进后 "-"/"---" 不再充当项内段落的 Setext（GFM 实测：空项 / hr）
  assert.ok(/<ul[^>]*><li[^>]*><\/li><\/ul>/.test(mdToHtml("1. a\nbody\n-\n")), "空项开新 ul");
  assert.ok(mdToHtml("1. a\nbody\n---\n").includes("<hr"), "--- 是 hr");
});

test("GFM 5.2 补充：闭合后的非 1 序号任务与 Rust toggle_task 同坐标系", () => {
  const src = "1. a\nbody\n3. [ ] t\n";
  assert.equal(flipTaskInSrc(src, 0), "1. a\nbody\n3. [x] t\n");
  assert.equal(flipTaskInSrc(src, 1), null);
  assert.equal((mdToHtml(src).match(/data-task/g) ?? []).length, 1, "渲染只产出一枚可勾选任务");
});

test("脚注定义的 ≥2 列缩进续行并入脚注正文", () => {
  const h = mdToHtml("text[^1]\n\n[^1]: first\n    second\n");
  assert.ok(h.includes("first"), h);
  assert.ok(h.includes("second"), h);
  assert.ok(h.includes('class="footnotes"'), h);
});

test("表格单元格里的未闭合反引号按字面保留，不误开 code span", () => {
  const h = mdToHtml("| a | b |\n| - | - |\n| `x | y |\n");
  assert.ok(h.includes("<td>`x</td>"), h);
  assert.ok(!h.includes("<code>"), h);
});

test("taskOrdinalOf：按 [data-task] 文档序返回 0 起序号", () => {
  const doc = dom.window.document;
  const art = doc.createElement("article");
  art.innerHTML = '<span data-task="1"></span><li data-task="2">a</li><li data-task="3">b</li>';
  const lis = art.querySelectorAll("li");
  assert.equal(taskOrdinalOf(art, lis[0]), 1, "隐藏占位计入序号");
  assert.equal(taskOrdinalOf(art, lis[1]), 2);
});
