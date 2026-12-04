import assert from "node:assert/strict";
import test from "node:test";
import { classifyUpdateError, progressPercent, shouldCheck, UPDATE_CHECK_INTERVAL_MS } from "../../src/lib/updater.ts";

const NOW = 1_800_000_000_000;

test("shouldCheck：从未检查 / 24h 节流 / 开关", () => {
  assert.equal(shouldCheck(null, NOW, true), true);
  assert.equal(shouldCheck(null, NOW, false), false);
  assert.equal(shouldCheck(NOW - 1, NOW, true), false);
  assert.equal(shouldCheck(NOW - UPDATE_CHECK_INTERVAL_MS + 1, NOW, true), false);
  assert.equal(shouldCheck(NOW - UPDATE_CHECK_INTERVAL_MS, NOW, true), true);
  assert.equal(shouldCheck(NOW - UPDATE_CHECK_INTERVAL_MS * 2, NOW, true), true);
});

test("progressPercent：未知总量 / 0 / 正常 / 越界夹取", () => {
  assert.equal(progressPercent(0, null), null);
  assert.equal(progressPercent(10, 0), null);
  assert.equal(progressPercent(0, 100), 0);
  assert.equal(progressPercent(50, 100), 50);
  assert.equal(progressPercent(99, 100), 99);
  assert.equal(progressPercent(150, 100), 100);
  assert.equal(progressPercent(-5, 100), 0);
});

test("classifyUpdateError：签名 / 网络 / 其他", () => {
  assert.equal(classifyUpdateError(new Error("invalid signature: minisign verify failed")), "signature");
  assert.equal(classifyUpdateError(new Error("pubkey mismatch")), "signature");
  assert.equal(classifyUpdateError(new Error("network timeout")), "network");
  assert.equal(classifyUpdateError(new Error("offline: dns resolve failed")), "network");
  assert.equal(classifyUpdateError(new Error("tls certificate expired")), "network");
  assert.equal(classifyUpdateError("boom"), "other");
  assert.equal(classifyUpdateError(null), "other");
});
