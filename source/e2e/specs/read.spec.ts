import { expect, test } from "@playwright/test";

test("阅读主路径：启动后渲染正文", async ({ page }) => {
  await page.goto("/");
  const article = page.getByTestId("reader-article");
  await expect(article).toBeVisible();
  await expect(article).toHaveText(/\S/);
});
