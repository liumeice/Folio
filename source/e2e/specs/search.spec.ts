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

test("搜索：打开的文件夹只列库成员，全部文档含仅打开过、没放进文件夹的文件", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  // 没有打开文件夹时该段禁用（不摆无作用的范围）
  await page.keyboard.press("Control+f");
  await expect(page.locator(".pal-scope button").nth(1)).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem("folio-browser-mock") || "[]");
    const docs = Array.isArray(raw) ? raw : [];
    const extra = [
      {
        id: 901,
        path: "demo/folder-hit.md",
        fileName: "folder-hit.md",
        src: "# 库内\n\nZQFOLDERSCOPE\n",
        mtime: Date.now() / 1000,
      },
      {
        id: 902,
        path: "outside/recent-hit.md",
        fileName: "recent-hit.md",
        src: "# 库外\n\nZQFOLDERSCOPE\n",
        mtime: Date.now() / 1000,
      },
    ];
    localStorage.setItem("folio-browser-mock", JSON.stringify([...docs, ...extra]));
    localStorage.setItem("folio-browser-mock:roots", JSON.stringify(["demo"]));
  });
  await page.reload();
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.keyboard.press("Control+f");
  const buttons = page.locator(".pal-scope button");
  const input = page.locator("#search-input");
  const files = page.locator("#search-tree .tfile");

  // 打开的文件夹：只命中 demo/ 下的库成员
  await buttons.nth(1).click();
  await input.fill("ZQFOLDERSCOPE");
  await expect(files).toHaveCount(1);
  await expect(files.first()).toContainText("folder-hit.md");

  // 全部文档：再带出库外仅最近打开的文件
  await buttons.nth(2).click();
  await expect(files).toHaveCount(2);
  await expect(files.filter({ hasText: "recent-hit.md" })).toHaveCount(1);
});

test("搜索：对话框右下角可拖动调整宽高，双击恢复默认", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.keyboard.press("Control+f");
  const pal = page.locator("#search-overlay .pal");
  const grip = page.locator(".pal-grip");
  await expect(grip).toBeVisible();

  const before = (await pal.boundingBox())!;
  const g = (await grip.boundingBox())!;
  const cx = g.x + g.width / 2;
  const cy = g.y + g.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 120, cy + 100, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await pal.boundingBox())!.width).toBeGreaterThan(before.width + 80);
  await expect.poll(async () => (await pal.boundingBox())!.height).toBeGreaterThan(before.height + 60);

  // 双击恢复默认宽度（当前文档范围 760）与自适应高度
  await grip.dblclick();
  await expect.poll(async () => Math.round((await pal.boundingBox())!.width)).toBe(760);

  // 键盘微调：→ +16
  await grip.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Math.round((await pal.boundingBox())!.width)).toBe(776);
});

test("搜索：左侧目录树与右侧结果可拖动调整宽度", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.keyboard.press("Control+f");
  await page.locator(".pal-scope button").nth(2).click(); // 全部文档
  await page.locator("#search-input").fill("Markdown");
  const tree = page.locator("#search-tree");
  const split = page.locator(".sr-split");
  await expect(tree.locator(".tfile").first()).toBeVisible();
  await expect(split).toBeVisible();

  const box = await split.boundingBox();
  expect(box).not.toBeNull();
  const before = (await tree.boundingBox())!.width;
  const cx = box!.x + box!.width / 2;
  const cy = box!.y + box!.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 80, cy, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await tree.boundingBox())!.width).toBeGreaterThan(before + 60);

  // 双击恢复默认 210；键盘 → 每次 16
  await split.dblclick();
  await expect.poll(async () => Math.round((await tree.boundingBox())!.width)).toBe(210);
  await split.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Math.round((await tree.boundingBox())!.width)).toBe(226);
});

test("搜索：全部文档按文件列出，选中文件再加载逐行结果", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.keyboard.press("Control+f");
  await page.locator(".pal-scope button").nth(2).click(); // 全部文档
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
