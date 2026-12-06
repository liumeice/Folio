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

test("设置：清空本地数据库后不恢复旧会话", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  // 模拟上次退出时还开着页签：旧实现清库后 reload 会按会话重新 open_doc、重新登记
  await page.evaluate(() => {
    localStorage.setItem("folio:sessionTabs", JSON.stringify({ paths: ["demo/guide.md"], active: "demo/guide.md" }));
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.getByTestId("settings-open").click();
  await page.locator(".st-danger-zone .st-action").click();
  await expect(page.locator("#ask-overlay")).toBeVisible();
  await page
    .locator("#ask-overlay .modal-f .btn.primary")
    .click({ noWaitAfter: true })
    .catch(() => undefined);
  await expect(page.locator(".empty-state")).toBeVisible({ timeout: 15_000 });
  const state = await page.evaluate(() => {
    const raw = localStorage.getItem("folio:sessionTabs");
    return {
      tabsEmpty: localStorage.getItem("folio:tabsEmpty"),
      sessionPaths: raw ? ((JSON.parse(raw) as { paths?: string[] }).paths ?? []) : [],
    };
  });
  expect(state.tabsEmpty).toBe("1");
  expect(state.sessionPaths).toEqual([]);
});
