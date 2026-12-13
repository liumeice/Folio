import { expect, test } from "@playwright/test";

async function openTranslate(page: import("@playwright/test").Page) {
  await page.getByTitle("翻译 Markdown").click();
  await expect(page.locator(".tr3-win")).toBeVisible();
}

/** 单文档翻译的种子数据：源文档 + mock 会产出的译文（让自动打开/按钮打开都能命中）。 */
async function seedDocTranslation(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("folio-browser-mock:settings", JSON.stringify({ language: "zh-CN" }));
    localStorage.setItem("folio-browser-mock:roots", JSON.stringify(["demo"]));
    localStorage.setItem(
      "folio-browser-mock",
      JSON.stringify([
        { id: 9101, path: "demo/welcome.md", fileName: "welcome.md", src: "# Welcome\n\nbody\n", mtime: 1797000000 },
        {
          id: 9102,
          path: "demo/welcome.en.md",
          fileName: "welcome.en.md",
          src: "# Welcome\n\nbody\n",
          mtime: 1797000001,
        },
      ]),
    );
    localStorage.setItem(
      "folio:sessionTabs",
      JSON.stringify({ paths: ["demo/welcome.md"], active: "demo/welcome.md" }),
    );
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.reload();
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await openTranslate(page);
}

async function startDocTranslation(page: import("@playwright/test").Page) {
  await page.locator(".tr3-btn.primary", { hasText: "开始翻译" }).click();
  const confirm = page.getByRole("button", { name: "确认并开始" });
  await expect(confirm).toBeVisible();
  await confirm.click();
  await expect(page.locator("#trDone")).toHaveClass(/on/, { timeout: 10_000 });
}

test("无文档时翻译对话框显示未就绪", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("folio-browser-mock:settings", JSON.stringify({ language: "zh-CN" }));
    localStorage.setItem("folio-browser-mock:roots", JSON.stringify(["demo"]));
    localStorage.setItem("folio:tabsEmpty", "1");
    localStorage.removeItem("folio:sessionTabs");
  });
  await page.reload();
  await page.waitForTimeout(600);
  await openTranslate(page);
  // 没有当前文档时工具钮默认开「文件夹」范围；切到「文档」范围即无源文件
  await page.locator(".tr3-scope-tab", { hasText: "文档" }).click();
  const state = page.locator(".tr3-state");
  await expect(state).toHaveText("未就绪");
  await expect(state).toHaveClass(/idle/);
  await expect(page.locator(".tr3-source-name")).toContainText("尚未选择文件");
  await expect(page.locator(".tr3-btn.primary")).toBeDisabled();
});

test("有文档且条件齐备时显示准备就绪", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("folio-browser-mock:settings", JSON.stringify({ language: "zh-CN" }));
    localStorage.setItem(
      "folio:sessionTabs",
      JSON.stringify({ paths: ["demo/welcome.md"], active: "demo/welcome.md" }),
    );
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.reload();
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await openTranslate(page);
  const state = page.locator(".tr3-state");
  await expect(state).toHaveText("准备就绪");
  await expect(state).not.toHaveClass(/idle/);
});

/* 回归（2026-12-13）：文件夹翻译进行中，清单此前只保留当前文件附近 200 行，
 * 超过 200 个文件时用户看不到完整列表。现在完整列表参与滚动条高度，DOM 只渲染视口附近。 */
test("文件夹翻译进行中：清单可浏览全部 260 个文件", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("folio-browser-mock:settings", JSON.stringify({ language: "zh-CN" }));
    localStorage.setItem("folio-browser-mock:roots", JSON.stringify(["demo"]));
    // 浏览器 mock 大目录钩子（Tauri 走真实扫描）
    localStorage.setItem("folio-browser-mock:translation-big", "260");
    localStorage.setItem(
      "folio-browser-mock",
      JSON.stringify([
        { id: 9001, path: "demo/welcome.md", fileName: "welcome.md", src: "# Welcome\n\nbody\n", mtime: 1797000000 },
      ]),
    );
    localStorage.setItem(
      "folio:sessionTabs",
      JSON.stringify({ paths: ["demo/welcome.md"], active: "demo/welcome.md" }),
    );
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.reload();
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await openTranslate(page);

  await page.locator(".tr3-scope-tab", { hasText: "文件夹" }).click();
  await expect(page.locator(".tr3-source-copy")).toContainText("260 个文件");
  await page.locator(".tr3-btn.primary", { hasText: "开始翻译" }).click();
  // 云端供应商首次发送确认
  const confirm = page.getByRole("button", { name: "确认并开始" });
  await expect(confirm).toBeVisible();
  await confirm.click();
  await expect(page.locator("#trRunning")).toHaveClass(/on/);
  await expect(page.locator(".tr3-run-meta")).toContainText("260");

  const list = page.locator("#trRunning .tr3-chunk-list");
  const initial = await list.evaluate((el) => ({
    h: el.scrollHeight,
    rows: el.querySelectorAll(".tr3-chunk-row").length,
  }));
  // 滚动条覆盖完整 260 行，而不是 200 行窗口
  expect(initial.h).toBeGreaterThan(260 * 44);
  // 虚拟列表：DOM 只保留视口附近的行
  expect(initial.rows).toBeLessThan(60);

  // 用户滚到底部：最后一行可达，且不再被“跟随当前文件”抢回去
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.locator("#trRunning .tr3-chunk-row", { hasText: "f-259.md" })).toBeVisible();
});

/* 回归（2026-12-13 需求方定夺）：单文档翻译完成不再自动打开译文。
 * 完成页保留「打开新文档」按钮，由用户手动打开；对话框不会被页签切换打断。 */
test("单文档翻译：完成后不自动打开译文，按钮手动打开", async ({ page }) => {
  await seedDocTranslation(page);
  await startDocTranslation(page);
  // 完成页出现时仍停留在源文档页签
  await expect(page.locator(".tab.on")).toHaveText(/welcome\.md/);
  const openBtn = page.locator(".tr3-foot .tr3-btn", { hasText: "打开新文档" });
  await expect(openBtn).toBeVisible();
  await openBtn.click();
  await expect(page.locator(".tr3-win")).not.toBeVisible();
  await expect(page.locator(".tab.on")).toContainText("welcome.en.md");
});
