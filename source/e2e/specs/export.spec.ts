import fs from "node:fs";
import { expect, test } from "@playwright/test";

test("导出主路径：浏览器 mock 导出 HTML", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page
    .locator("#menubar")
    .getByText(/文件|File/)
    .first()
    .click();
  const downloadPromise = page.waitForEvent("download", { timeout: 10_000 });
  await page
    .getByText(/导出为 HTML|Export as HTML/)
    .first()
    .click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.html?$/i);
  const file = await download.path();
  const html = fs.readFileSync(file!, "utf8");
  expect(html).toContain("<article");
});
