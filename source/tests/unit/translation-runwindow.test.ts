/* 翻译运行列表虚拟窗口（纯函数）。
 * 运行：node --experimental-strip-types --test tests/unit/translation-runwindow.test.ts
 * 覆盖：空列表、短列表全渲染、中段窗口与上下占位、触底、非法输入夹取。 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { runWindow } from "../../src/lib/translation/runwindow.ts";

const PITCH = 45;
const HEAD = 30;
const OVER = 6;

test("空列表：不渲染、不占位", () => {
  assert.deepEqual(runWindow(0, 0, 400, HEAD, PITCH, OVER), { first: 0, last: 0, padTop: 0, padBottom: 0 });
});

test("短列表：全部渲染，无占位", () => {
  const w = runWindow(3, 0, 400, HEAD, PITCH, OVER);
  assert.equal(w.first, 0);
  assert.equal(w.last, 3);
  assert.equal(w.padTop, 0);
  assert.equal(w.padBottom, 0);
});

test("顶部：从第 0 行开始，底部占位覆盖剩余行", () => {
  const w = runWindow(260, 0, 400, HEAD, PITCH, OVER);
  assert.equal(w.first, 0);
  assert.equal(w.padTop, 0);
  // 可见 10 行 + 上下 overscan 各 6 行
  assert.equal(w.last, 22);
  assert.equal(w.padBottom, (260 - 22) * PITCH);
});

test("中段：窗口跟着 scrollTop 走，上下占位撑住完整滚动条", () => {
  const scrollTop = HEAD + 100 * PITCH; // 第 100 行贴视口顶
  const w = runWindow(260, scrollTop, 400, HEAD, PITCH, OVER);
  assert.equal(w.first, 94); // 100 - overscan
  assert.equal(w.last, 116);
  assert.equal(w.padTop, 94 * PITCH);
  assert.equal(w.padBottom, (260 - 116) * PITCH);
  // 上下占位 + 渲染行 ≈ 全量高度（差值为渲染行本身）
  assert.equal(w.padTop + (w.last - w.first) * PITCH + w.padBottom, 260 * PITCH);
});

test("触底：窗口夹到最后一行，底部无占位", () => {
  const w = runWindow(260, HEAD + 260 * PITCH, 400, HEAD, PITCH, OVER);
  assert.equal(w.last, 260);
  assert.equal(w.padBottom, 0);
  assert.ok(w.first <= w.last);
  assert.ok(w.first > 200);
});

test("零高度/非法输入：至少给出一行候选，不返回负值", () => {
  const w = runWindow(10, Number.NaN, 0, -5, 0, Number.NaN);
  assert.equal(w.first, 0);
  assert.ok(w.last >= 1 && w.last <= 10);
  assert.equal(w.padTop, 0);
  assert.ok(w.padBottom >= 0);
});

test("窗口永远落在 [0, total] 内", () => {
  for (const total of [1, 2, 50, 201, 260, 20000]) {
    for (const scrollTop of [0, 1, 999, 12345, 10 ** 7]) {
      const w = runWindow(total, scrollTop, 360, HEAD, PITCH, OVER);
      assert.ok(w.first >= 0, `first<0 total=${total} top=${scrollTop}`);
      assert.ok(w.last <= total, `last>total total=${total} top=${scrollTop}`);
      assert.ok(w.first <= w.last);
      assert.ok(w.padTop >= 0 && w.padBottom >= 0);
    }
  }
});
