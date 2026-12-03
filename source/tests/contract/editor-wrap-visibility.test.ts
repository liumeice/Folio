/* 编辑窗显示态顺序守卫（0.3.1.238）。
 *
 * 背景：`.editor-wrap.split{display:grid}` 与 `.editor-wrap.is-hidden{display:none}` 同权重，
 * 后者若写在前面就会被顶掉。分栏预览开着时切阅读，编辑器仍盖在阅读窗上（0.3.0.231–0.3.1.237）。
 *
 * 局限：本文件不是 CSS 引擎，只模拟「纯类选择器 + display 声明」这一种竞争；不解析媒体查询、
 * :where/:is、伪元素、属性选择器，也不处理 !important 之外的层叠来源。它的价值是顺序守卫：
 * 将来任何人再往 `.editor-wrap.is-hidden` 后面追加 `.editor-wrap.*{display:…}`，这里会直接红。
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../../src/styles/app.css", import.meta.url), "utf8");

interface CssRule {
  selector: string;
  decl: string;
}

/** 只收顶层规则；@media/@supports 等 at-rule 整块跳过（媒体态不在本守卫范围）。 */
function topLevelRules(source: string): CssRule[] {
  const out: CssRule[] = [];
  let i = 0;
  let depth = 0;
  let buf = "";
  let selector = "";
  let declStart = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) {
        selector = buf.trim();
        buf = "";
        declStart = i + 1;
      }
      depth++;
      i++;
      continue;
    }
    if (ch === "}") {
      depth--;
      if (depth === 0) {
        const decl = source.slice(declStart, i);
        if (selector && !selector.startsWith("@")) out.push({ selector, decl });
        selector = "";
      }
      i++;
      continue;
    }
    if (depth === 0) {
      if (ch === ";") buf = "";
      else buf += ch;
    }
    i++;
  }
  return out;
}

const rules = topLevelRules(css);

/** 给定类名集合，按「类名个数=权重、同权重取后写」返回最终 display（无匹配返回 null）。 */
function displayFor(classes: string[]): string | null {
  const set = new Set(classes);
  let best: { weight: number; index: number; value: string } | null = null;
  for (const [index, rule] of rules.entries()) {
    // 复合类选择器：形如 .a.b.c（不含空格、伪类、属性选择器）
    if (!/^(?:\.[A-Za-z0-9_-]+)+$/.test(rule.selector.trim())) continue;
    for (const part of rule.selector.split(",")) {
      const sel = part.trim();
      if (!/^(?:\.[A-Za-z0-9_-]+)+$/.test(sel)) continue;
      const names = [...sel.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
      if (!names.every((n) => set.has(n))) continue;
      const m = /(?:^|;)\s*display\s*:\s*([^;]+)/.exec(rule.decl);
      if (!m) continue;
      const value = m[1].trim().replace(/\s*!important$/, "");
      if (!best || names.length > best.weight || (names.length === best.weight && index >= best.index)) {
        best = { weight: names.length, index, value };
      }
    }
  }
  return best?.value ?? null;
}

test("editor-wrap 显示态：分栏与隐藏同时存在时，隐藏仍生效", () => {
  // 先确认解析器确实读到了 editor-wrap 的 display 规则，避免空表假绿
  assert.equal(displayFor(["editor-wrap"]), "flex");
  assert.equal(displayFor(["editor-wrap", "is-hidden"]), "none");
  assert.equal(displayFor(["editor-wrap", "split"]), "grid");
  assert.equal(displayFor(["editor-wrap", "is-hidden", "split"]), "none");
});
