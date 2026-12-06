import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../../src/styles/app.css", import.meta.url), "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`${escaped}\\{([^}]*)\\}`))?.[1] ?? "";
}

test("彩色书签：三套主题都定义四种语义色 token", () => {
  for (const theme of ["dark", "light", "sepia"]) {
    const block = css.match(new RegExp(`\\[data-theme="${theme}"\\]\\{([\\s\\S]*?)\\n\\}`))?.[1] ?? "";
    assert.ok(block, `缺少 ${theme} 主题块`);
    for (const color of ["teal", "amber", "red", "blue"]) {
      assert.match(block, new RegExp(`--bm-${color}:#[0-9A-Fa-f]{6}`), `${theme} 缺少 --bm-${color}`);
    }
  }
});

test("彩色书签：筛选按钮无外边框、无方块底色，选中只有同色光辉", () => {
  const filterButton = rule(".anno-color-filters button");
  assert.match(filterButton, /border:0/);
  assert.match(filterButton, /background:transparent/);
  assert.match(rule(".anno-color-filters button:hover"), /background:transparent/);
  assert.match(rule(".anno-color-filters button.on"), /background:transparent/);
  assert.match(rule(".anno-color-filters button.swatch.on"), /outline:none/);
  const activeSwatch = rule(".anno-color-filters button.swatch.on i");
  assert.match(activeSwatch, /box-shadow:0 0 0 3px color-mix/);
  assert.doesNotMatch(activeSwatch, /border:/);
  assert.doesNotMatch(activeSwatch, /background:/);
  // 色块是圆角矩形，不是圆形
  for (const selector of [".anno-color-filters i", ".anno-color-option i", ".anno-color-dot"]) {
    const body = rule(selector);
    assert.match(body, /border-radius:3px/, `${selector} 应为小圆角矩形`);
    assert.doesNotMatch(body, /border-radius:50%/, `${selector} 不得为圆形`);
  }
});

test("彩色书签：浮动色条是独立横向 fixed 层，不是编辑窗内网格", () => {
  const strip = rule(".anno-color-strip");
  assert.match(strip, /position:fixed/);
  assert.match(strip, /display:flex/);
  assert.doesNotMatch(strip, /display:grid/);
  const option = rule(".anno-color-option");
  assert.match(option, /border:0/);
  assert.match(rule(".anno-color-option.on"), /background:transparent/);
  assert.match(rule(".anno-color-option.on i"), /box-shadow:0 0 0 3px color-mix/);
  // 箭头按钮悬停/展开都无底色、无边框
  const flat = rule(".anno-color-flat");
  assert.match(flat, /border:1px solid transparent/);
  assert.match(flat, /background:transparent/);
  assert.match(rule('.anno-color-flat:hover,.anno-color-flat[aria-expanded="true"]'), /background:transparent/);
});

test("彩色书签：悬停卡备注 2px 与编辑窗 textarea 4px 互不影响", () => {
  assert.match(rule(".anno-tip-note"), /padding-left:2px/);
  const textarea = rule(".anno-pop textarea");
  assert.match(textarea, /padding:4px 8px 6px 4px/);
  assert.doesNotMatch(textarea, /padding-left:2px/);
});

test("彩色书签：卡片章节/行号信息左对齐，行号下移 2px", () => {
  const meta = rule(".anno-meta");
  assert.match(meta, /justify-content:flex-start/);
  assert.doesNotMatch(meta, /justify-content:center/);
  assert.match(rule(".anno-meta .sep,.anno-meta-line"), /top:2px/);
});

test("彩色书签：正文高亮继承正文颜色，不染成书签色", () => {
  const highlight = rule(".prose mark.anno-hl");
  assert.match(highlight, /color:inherit/);
  assert.doesNotMatch(highlight, /color:var\(--bm-color/);
});

test("右下角深链使用 Inter 字体", () => {
  assert.match(rule(".status .acc code"), /font-family:"Inter"/);
});
