import { expect, test } from "@playwright/test";

async function openTranslate(page: import("@playwright/test").Page) {
  await page.getByTitle("翻译 Markdown").click();
  await expect(page.locator(".tr3-win")).toBeVisible();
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
