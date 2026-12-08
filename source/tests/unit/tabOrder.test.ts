/* 页签拖拽排序的索引换算。运行：
 * node --experimental-strip-types --test tests/unit/tabOrder.test.ts */

import assert from "node:assert/strict";
import { test } from "node:test";
import { dropIndex, moveTabItem } from "../../src/lib/tabOrder.ts";

const abc = ["a", "b", "c"] as const;

test("moveTabItem：向后 / 向前移动落到最终下标", () => {
  assert.deepEqual(moveTabItem(abc, 0, 2), ["b", "c", "a"]);
  assert.deepEqual(moveTabItem(abc, 2, 0), ["c", "a", "b"]);
  assert.deepEqual(moveTabItem(abc, 1, 2), ["a", "c", "b"]);
  assert.deepEqual(moveTabItem(abc, 2, 1), ["a", "c", "b"]);
});

test("moveTabItem：原地、越界源、空数组都不破坏内容", () => {
  assert.deepEqual(moveTabItem(abc, 1, 1), ["a", "b", "c"]);
  assert.deepEqual(moveTabItem(abc, -1, 0), ["a", "b", "c"]);
  assert.deepEqual(moveTabItem(abc, 3, 0), ["a", "b", "c"]);
  assert.deepEqual(moveTabItem([], 0, 0), []);
});

test("dropIndex：源项右侧的间隙要左移一格", () => {
  assert.equal(dropIndex(0, 0, 3), 0, "插到自己前面 = 不动");
  assert.equal(dropIndex(0, 1, 3), 0, "插到自己后面 = 不动");
  assert.equal(dropIndex(0, 2, 3), 1, "插到第二项后面 → 最终下标 1");
  assert.equal(dropIndex(0, 3, 3), 2, "拖到末尾");
  assert.equal(dropIndex(2, 0, 3), 0, "拖到最前");
  assert.equal(dropIndex(2, 1, 3), 1, "插到第一项后面");
  assert.equal(dropIndex(2, 2, 3), 2, "插到自己前面 = 不动");
  assert.equal(dropIndex(2, 3, 3), 2, "插到自己后面 = 不动");
});

test("dropIndex：slot 越界时夹到合法范围", () => {
  assert.equal(dropIndex(1, -4, 3), 0);
  assert.equal(dropIndex(1, 99, 3), 2);
});
