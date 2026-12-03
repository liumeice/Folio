import { expect, test } from "@playwright/test";

test("编辑主路径：切编辑、输入并保存", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.getByTestId("mode-edit").click();
  const editor = page.locator(".cm-content");
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n\nE2E edit");
  await expect(editor).toContainText("E2E edit");
  await page.keyboard.press("Control+s");
  await expect(editor).toBeVisible();
});
