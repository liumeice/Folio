import { expect, test } from "@playwright/test";

test("设置：打开面板并可切换主题", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("settings-open").click();
  await expect(page.locator("#settings-panel")).toBeVisible();
  const before = await page.locator("html").getAttribute("data-theme");
  const dark = page.getByRole("button", { name: /深色|Dark/i }).first();
  if (await dark.count()) {
    await dark.click();
    await expect(page.locator("html")).not.toHaveAttribute("data-theme", before ?? "");
  }
});
