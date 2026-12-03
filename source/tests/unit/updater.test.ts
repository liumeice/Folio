import assert from "node:assert/strict";
import test from "node:test";
import { classifyUpdateError, shouldCheck, UPDATE_CHECK_INTERVAL_MS } from "../../src/lib/updater.ts";

const NOW = 1_800_000_000_000;

test("shouldCheck：从未检查 / 24h 节流 / 开关", () => {
  assert.equal(shouldCheck(null, NOW, true), true);
  assert.equal(shouldCheck(null, NOW, false), false);
  assert.equal(shouldCheck(NOW - 1, NOW, true), false);
  assert.equal(shouldCheck(NOW - UPDATE_CHECK_INTERVAL_MS + 1, NOW, true), false);
  assert.equal(shouldCheck(NOW - UPDATE_CHECK_INTERVAL_MS, NOW, true), true);
  assert.equal(shouldCheck(NOW - UPDATE_CHECK_INTERVAL_MS * 2, NOW, true), true);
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
