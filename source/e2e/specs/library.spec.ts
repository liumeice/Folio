import { expect, test } from "@playwright/test";

/* 回归：当前文档在子目录 a（祖先链被 reveal 自动展开）时，滚动到根下文件点击，
 * 旧分支不得自动收起——否则树高瞬间缩短，.side-body 的滚动位置会被夹回顶部。
 * 口径见 ui.tsx 的 libSoftOpen（与大纲 olSoftOpen「滚过不自动收起」一致）。 */
test("文档库：滚动到下方点文件，目录树不跳回顶端", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const docs = [];
    let id = 100;
    for (let i = 0; i < 30; i++) {
      const name = `a-${String(i).padStart(2, "0")}.md`;
      docs.push({
        id: id++,
        path: `demo/a/${name}`,
        fileName: name,
        src: `# ${name}\n\nbody ${i}\n`,
        mtime: Date.now() / 1000,
      });
    }
    for (let i = 0; i < 5; i++) {
      const name = `z-${i}.md`;
      docs.push({
        id: id++,
        path: `demo/${name}`,
        fileName: name,
        src: `# ${name}\n\nbody ${i}\n`,
        mtime: Date.now() / 1000,
      });
    }
    localStorage.setItem("folio-browser-mock", JSON.stringify(docs));
    localStorage.setItem("folio-browser-mock:roots", JSON.stringify(["demo"]));
    localStorage.setItem("folio:sessionTabs", JSON.stringify({ paths: ["demo/a/a-00.md"], active: "demo/a/a-00.md" }));
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.reload();
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);

  await page.locator(".rail button").nth(1).click(); // 文件夹视图
  const body = page.locator(".side-body");
  await expect(body.locator(".tf", { hasText: "a-00.md" })).toBeVisible();

  const target = body.locator(".tf", { hasText: "z-4.md" });
  await target.scrollIntoViewIfNeeded();
  const before = await body.evaluate((el) => el.scrollTop);
  expect(before).toBeGreaterThan(0);

  await target.click();
  await page.waitForTimeout(300);

  expect(await body.evaluate((el) => el.scrollTop)).toBe(before);
  // 旧分支仍在：a 目录没有被自动收起
  await expect(body.locator(".tf", { hasText: "a-00.md" })).toBeVisible();
});
