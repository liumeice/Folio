import { expect, test } from "@playwright/test";

test("搜索：Ctrl+F 打开浮层并命中当前文档", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.keyboard.press("Control+f");
  const overlay = page.locator("#search-overlay");
  await expect(overlay).toHaveClass(/open/);
  await page.locator("#search-input").fill("Markdown");
  await expect(page.locator("#search-results")).toContainText(/Markdown/i);
});
