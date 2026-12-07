import { expect, test } from "@playwright/test";

test("搜索：Ctrl+F 打开浮层并命中当前文档", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.keyboard.press("Control+f");
  const overlay = page.locator("#search-overlay");
  await expect(overlay).toHaveClass(/open/);
  await page.locator("#search-input").fill("Markdown");
  await expect(page.locator("#search-results")).toContainText(/Markdown/i);
  // 三列结果：累计序号 | 匹配文本（两行截断） | 第 N 行 · M 处
  const first = page.locator("#search-results .hit").first();
  await expect(first.locator(".hidx")).toHaveText("1");
  await expect(first.locator(".hx")).toContainText(/Markdown/i);
  await expect(first.locator(".hmeta")).toContainText(/第 \d+ 行|Line \d+/);
});

test("搜索：命中条返回/隐藏对话框保留结果与高亮", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.keyboard.press("Control+f");
  const overlay = page.locator("#search-overlay");
  await page.locator("#search-input").fill("Markdown");
  const rows = page.locator("#search-results .hit");
  const rowCount = await rows.count();
  expect(rowCount).toBeGreaterThan(1);

  // 点击结果跳转 → 对话框收起，底部命中条出现并显示“返回搜索”
  await rows.first().click();
  await expect(overlay).not.toHaveClass(/open/);
  const hitNav = page.locator(".hitnav");
  await expect(hitNav).toBeVisible();
  const navBtn = hitNav.locator(".hn-search");
  await expect(navBtn).toHaveText(/返回搜索|Back to search/);
  await expect(page.locator('[data-testid="reader-article"] mark.hit').first()).toBeVisible();

  // 跳转后焦点离开搜索框：↑ / ↓ = 上一处 / 下一处
  const arrowBase = await hitNav.locator("b").textContent();
  await page.keyboard.press("ArrowDown");
  await expect(hitNav.locator("b")).not.toHaveText(arrowBase ?? "");
  await page.keyboard.press("ArrowUp");
  await expect(hitNav.locator("b")).toHaveText(arrowBase ?? "");

  // 返回搜索 → 对话框重新打开，结果仍在，并选中当前命中；按钮切换为“隐藏搜索”
  await navBtn.click();
  await expect(overlay).toHaveClass(/open/);
  await expect(navBtn).toHaveText(/隐藏搜索|Hide search/);
  await expect(navBtn).toHaveAttribute("title", /隐藏搜索对话框|Hide search dialog/);
  await expect(rows).toHaveCount(rowCount);
  await expect(page.locator("#search-results .hit.sel")).toHaveCount(1);

  // 命中条切到下一处（对话框保持打开）→ 结果选中行跟随
  const c0 = await hitNav.locator("b").textContent();
  const selSeq0 = await page.locator("#search-results .hit.sel .hidx").textContent();
  const nextHit = hitNav.locator("button").nth(1);
  await nextHit.click();
  await nextHit.click();
  await expect(hitNav.locator("b")).not.toHaveText(c0 ?? "");
  await expect(page.locator("#search-results .hit.sel")).toHaveCount(1);
  await expect(page.locator("#search-results .hit.sel .hidx")).not.toHaveText(selSeq0 ?? "");

  // 隐藏搜索 → 仅收起对话框，命中条、结果与高亮都保留
  await navBtn.click();
  await expect(overlay).not.toHaveClass(/open/);
  await expect(navBtn).toHaveText(/返回搜索|Back to search/);
  await expect(hitNav).toBeVisible();
  await expect(rows).toHaveCount(rowCount);
  await expect(page.locator('[data-testid="reader-article"] mark.hit').first()).toBeVisible();

  // 提示只保留「Esc 清除」（不再有 Enter 下一处），且可用鼠标点击
  const hint = hitNav.locator(".hn-hint");
  await expect(hint).toHaveCount(1);
  await expect(hint).toHaveText(/Esc/);
  await expect(hint).toContainText(/关闭|Close/);
  await expect(hint).not.toContainText(/Enter/);
  await hint.click();
  await expect(hitNav).toBeHidden();
  await expect(page.locator('[data-testid="reader-article"] mark.hit')).toHaveCount(0);
});

test("搜索：全部文档按文件列出，选中文件再加载逐行结果", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.keyboard.press("Control+f");
  await page.locator(".pal-scope button").nth(1).click(); // 全部文档
  await page.locator("#search-input").fill("Markdown");
  const files = page.locator("#search-tree .tfile");
  await expect(files.first()).toBeVisible();
  expect(await files.count()).toBeGreaterThan(1);
  // 概览按文件返回：每行一个文件，计数是该文件总出现次数
  await expect(files.first().locator(".tcnt")).toHaveText(/\d+/);
  // 选中另一个文件 → 右栏按该文件单独加载逐行结果
  await files.nth(1).click();
  await expect(files.nth(1)).toHaveClass(/on/);
  await expect(page.locator("#search-results .hit").first()).toBeVisible();
});
