/* 行尾还原/比较（2026-12-03）：CRLF 文档从编辑切回阅读不得误报未保存。
 * 运行：node --experimental-strip-types --test tests/unit/eol.test.ts */

import assert from "node:assert/strict";
import { test } from "node:test";
import { detectEol, normalizeEol, withEol } from "../../src/lib/eol.ts";

test("detectEol：LF / CRLF / CR / 混合取多数 / 空文档", () => {
  assert.equal(detectEol("a\nb\n"), "\n");
  assert.equal(detectEol("a\r\nb\r\n"), "\r\n");
  assert.equal(detectEol("a\rb\r"), "\r");
  assert.equal(detectEol("a\r\nb\r\nc\n"), "\r\n");
  assert.equal(detectEol("a\r\nb\nc\n"), "\n");
  assert.equal(detectEol("no newline"), "\n");
  assert.equal(detectEol(""), "\n");
});

test("withEol：统一输入行尾后转目标行尾", () => {
  assert.equal(withEol("a\nb", "\r\n"), "a\r\nb");
  assert.equal(withEol("a\r\nb\rc", "\n"), "a\nb\nc");
  assert.equal(withEol("a\r\nb", "\r\n"), "a\r\nb");
  assert.equal(withEol("", "\r\n"), "");
});

test("normalizeEol：CRLF / CR 折叠为 LF", () => {
  assert.equal(normalizeEol("a\r\nb\rc\nd"), "a\nb\nc\nd");
  assert.equal(normalizeEol("a\r\nb"), "a\nb");
  assert.equal(normalizeEol("a\nb"), "a\nb");
});
