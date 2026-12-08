import { expect, test } from "@playwright/test";

/** P2：块 ID 渲染/导航、同文档块嵌入、Canvas 降级卡片与设置子项（浏览器 mock）。 */
test("P2 阅读窗口：块 ID、块嵌入、Canvas 卡片与显示块 ID 开关", async ({ page }) => {
  await page.goto("/");
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const src = [
      "# P2 测试",
      "",
      "段落块 ^intro",
      "",
      "[[#^intro]]",
      "",
      "![[#^intro]]",
      "",
      "![[board.canvas]]",
      "",
      "## 第二节",
      "",
      "另一段 ^second",
    ].join("\n");
    localStorage.setItem(
      "folio-browser-mock",
      JSON.stringify([{ id: 100, path: "demo/p2.md", fileName: "p2.md", src, mtime: Date.now() / 1000 }]),
    );
    localStorage.setItem("folio:sessionTabs", JSON.stringify({ paths: ["demo/p2.md"], active: "demo/p2.md" }));
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.reload();

  const article = page.getByTestId("reader-article");
  await expect(article).toContainText("段落块");
  await expect(article.locator("[data-block-id]")).toHaveCount(2);
  await expect(article.locator(".ow-embed-body")).toContainText("段落块");
  await expect(article.locator(".ow-file-card.broken")).toContainText(/未找到该文件|File not found/);
  await expect(article.locator("a.ow-link[data-ow-block]")).toHaveText("^intro");

  // 块链接：同文档定位并闪烁（.flash 与原型共用）
  await article.locator("a.ow-link[data-ow-block]").first().click();
  await expect(article.locator(".flash")).toHaveCount(1);

  // 设置：显示块 ID 是 Obsidian 链接语法的缩进子项；主开关关闭时置灰
  await page.getByTestId("settings-open").click();
  await expect(page.locator("#settings-panel")).toBeVisible();
  const showRow = page.locator(".st-row").filter({ hasText: /显示块 ID|Show block IDs/ });
  await expect(showRow.locator(".st-info")).toHaveCSS("padding-left", "20px");
  await showRow.locator(".st-sw").click();
  await expect(article).toHaveClass(/show-block-ids/);
  await page
    .locator(".st-row")
    .filter({ hasText: /Obsidian/ })
    .locator(".st-sw")
    .click();
  await expect(showRow.locator(".st-sw")).toBeDisabled();
  await expect(article.locator("[data-block-id]")).toHaveCount(0);
});
