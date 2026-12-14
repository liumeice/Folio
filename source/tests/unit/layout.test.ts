/* 左右栏宽度约束的纯函数断言（分隔条的行为核心都在这里）。
 * 运行：node --experimental-strip-types --test tests/unit/layout.test.ts */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CENTER_MIN,
  clampSide,
  clampSrTree,
  SIDE_DEFAULT,
  SIDE_MAX_STATIC,
  SIDE_MIN,
  SR_LIST_MIN,
  SR_PAL_MIN_H,
  SR_PAL_MIN_W,
  SR_TREE_DEFAULT,
  SR_TREE_MAX_STATIC,
  SR_TREE_MIN,
  sideMax,
  srPalBounds,
  srTreeMax,
} from "../../src/lib/layout.ts";

test("缺省与非法值都落到合法区间", () => {
  assert.equal(clampSide(null, 1280), SIDE_DEFAULT);
  assert.equal(clampSide(undefined, 1280), SIDE_DEFAULT);
  assert.equal(clampSide(-5, 1280), SIDE_MIN, "负数 → 下限");
  assert.equal(clampSide(9999, 1280), SIDE_MAX_STATIC, "过大 → 静态上限");
  assert.equal(clampSide(266.4, 1280), 266, "四舍五入取整");
});

test("窗口越窄，上限越紧，但绝不超过静态 560", () => {
  assert.equal(sideMax(1000), 1000 - CENTER_MIN); // 最小窗口：320
  assert.equal(sideMax(1240), SIDE_MAX_STATIC); // 1240-680=560 正好触顶
  assert.equal(sideMax(2000), SIDE_MAX_STATIC, "再宽也不给超过 560");
  assert.equal(sideMax(600), SIDE_MIN, "窗口小于最小值时也要留得下侧栏");
});

test("记住的宽度在窗口缩窄后被重新夹紧", () => {
  assert.equal(clampSide(500, 1000), 320, "500 在 1000 宽的窗口里放不下 → 让位给阅读区");
  assert.equal(clampSide(300, 1000), 300, "本来就合规的宽度不动");
  assert.equal(clampSide(100, 1400), SIDE_MIN, "低于下限的偏好被抬回来");
});

test("拖动区间始终单调：下限 ≤ 任意夹紧值 ≤ 上限", () => {
  for (const w of [800, 1000, 1280, 1920, 3840]) {
    for (const v of [0, 120, 209, 210, 266, 559, 560, 561, 1200]) {
      const px = clampSide(v, w);
      assert.ok(px >= SIDE_MIN && px <= sideMax(w), `${w}/${v} → ${px} 越界`);
    }
  }
});

test("搜索左树宽度：默认/越界/右栏最小宽度", () => {
  assert.equal(clampSrTree(null, 760), SR_TREE_DEFAULT);
  assert.equal(clampSrTree(undefined, 760), SR_TREE_DEFAULT);
  assert.equal(clampSrTree(0, 760), SR_TREE_MIN, "负数/过小 → 下限");
  assert.equal(clampSrTree(9999, 760), 760 - SR_LIST_MIN, "给右栏留出最小宽度");
  assert.equal(clampSrTree(9999, 2000), SR_TREE_MAX_STATIC, "再宽也不超过静态上限");
  assert.equal(clampSrTree(260.4, 760), 260, "四舍五入取整");
});

test("搜索左树宽度：拖动区间始终覆盖默认值且不挤掉结果栏", () => {
  for (const body of [420, 600, 760, 860]) {
    for (const v of [0, 139, 140, 210, 520, 560, 1200]) {
      const px = clampSrTree(v, body);
      assert.ok(px >= SR_TREE_MIN && px <= srTreeMax(body), `${body}/${v} → ${px} 越界`);
      assert.ok(body - px >= Math.min(SR_LIST_MIN, body - SR_TREE_MIN), `${body}/${v} → 右栏被挤没`);
    }
    assert.ok(srTreeMax(body) >= SR_TREE_DEFAULT || body < SR_TREE_DEFAULT + SR_LIST_MIN);
  }
});

test("搜索对话框尺寸边界：窗口越大上限越宽，窄窗口下限自动让位", () => {
  const wide = srPalBounds(1280, 820);
  assert.equal(wide.maxW, Math.min(1280 - 80, Math.floor(1280 * 0.92)));
  assert.equal(wide.maxH, 820 - 136);
  assert.equal(wide.minW, SR_PAL_MIN_W);
  assert.equal(wide.minH, SR_PAL_MIN_H);

  const small = srPalBounds(600, 400);
  assert.ok(small.minW <= small.maxW && small.minH <= small.maxH, "窄窗口 min 不得大于 max");
  assert.equal(small.maxH, Math.max(220, 400 - 136));

  const tiny = srPalBounds(320, 240);
  assert.ok(tiny.maxW >= 320 && tiny.minW <= tiny.maxW);
});

test("applySide：唯一生效路径写 --w-side 像素值", async () => {
  const { applySide } = await import("../../src/lib/layout.ts");
  const writes: Array<[string, string]> = [];
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = g.document;
  g.document = { documentElement: { style: { setProperty: (k: string, v: string) => writes.push([k, v]) } } };
  try {
    applySide(320);
    assert.deepEqual(writes, [["--w-side", "320px"]]);
  } finally {
    g.document = saved;
  }
});
