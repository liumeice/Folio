import { expect, test } from "@playwright/test";

/** 页签拖拽排序：从左拖到最右，顺序持久化到会话，且拖拽松手不误切活动页签。 */
test("页签拖拽调整顺序", async ({ page }) => {
  await page.goto("/");
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const docs = ["a.md", "b.md", "c.md"].map((name, i) => ({
      id: 300 + i,
      path: `demo/${name}`,
      fileName: name,
      src: `# ${name}`,
      mtime: Date.now() / 1000,
    }));
    localStorage.setItem("folio-browser-mock", JSON.stringify(docs));
    localStorage.setItem("folio:sessionTabs", JSON.stringify({ paths: docs.map((d) => d.path), active: docs[1].path }));
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.reload();

  const tabs = page.locator(".tabs .tab");
  await expect(tabs).toHaveCount(3);
  await expect(page.locator(".tabs .tab.on")).toContainText("b.md");

  const src = await tabs.nth(0).boundingBox();
  const dst = await tabs.nth(2).boundingBox();
  const active = await tabs.nth(1).boundingBox();
  expect(src).not.toBeNull();
  expect(dst).not.toBeNull();
  expect(active).not.toBeNull();
  if (!src || !dst || !active) return;

  // 只有纵向位移不启动拖拽（在活动页签上试，松手仍是普通单击）
  await page.mouse.move(active.x + active.width / 2, active.y + active.height / 2);
  await page.mouse.down();
  await page.mouse.move(active.x + active.width / 2, active.y + active.height / 2 + 60, { steps: 6 });
  await expect(page.locator(".tab-ghost")).toHaveCount(0);
  await page.mouse.up();

  await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
  await page.mouse.down();
  // 让浮层左缘落在第三个页签内部（浮层本身不平移磁吸），光标条则磁吸到第三签左缘
  const targetX = dst.x + 20 + src.width / 2;
  await page.mouse.move(targetX, dst.y + dst.height / 2, { steps: 8 });

  const ghost = page.locator(".tab-ghost");
  await expect(ghost).toBeVisible();
  const line = page.locator(".tab-drop-line");
  await expect(line).toBeVisible();
  const ghostBox = await ghost.boundingBox();
  expect(ghostBox).not.toBeNull();
  if (ghostBox) expect(Math.abs(ghostBox.x - (dst.x + 20))).toBeLessThanOrEqual(1);

  // 光标条磁吸缓动到第三签左缘，且始终在浮层左侧、层级低于浮层
  await expect
    .poll(async () => {
      const b = await line.boundingBox();
      return b ? Math.abs(b.x - (dst.x - 4)) : 999;
    })
    .toBeLessThanOrEqual(1);
  const lineBox = await line.boundingBox();
  expect(lineBox).not.toBeNull();
  if (ghostBox && lineBox) expect(lineBox.x + lineBox.width).toBeLessThanOrEqual(ghostBox.x);
  expect(await line.evaluate((el) => getComputedStyle(el).zIndex)).toBe("9998");
  expect(await ghost.evaluate((el) => getComputedStyle(el).zIndex)).toBe("9999");

  // 页签只能水平移动：指针上下移动时浮层的 y 不变
  const ghostBefore = await ghost.boundingBox();
  expect(ghostBefore).not.toBeNull();
  await page.mouse.move(targetX, dst.y + dst.height / 2 + 60);
  const ghostAfter = await ghost.boundingBox();
  expect(ghostAfter).not.toBeNull();
  if (ghostBefore && ghostAfter) expect(Math.abs(ghostAfter.y - ghostBefore.y)).toBeLessThanOrEqual(1);

  await page.mouse.up();

  await expect(tabs.nth(0)).toContainText("b.md");
  await expect(tabs.nth(1)).toContainText("a.md");
  await expect(tabs.nth(2)).toContainText("c.md");
  // 拖的是非活动页签，松手不得因合成 click 切走当前文档
  await expect(page.locator(".tabs .tab.on")).toContainText("b.md");

  // 顺序写入会话页签（下次启动按拖拽后的顺序恢复）
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem("folio:sessionTabs");
        return raw ? (JSON.parse(raw) as { paths: string[] }).paths : [];
      }),
    )
    .toEqual(["demo/b.md", "demo/a.md", "demo/c.md"]);

  // 指针捕获不能弄坏普通单击切换
  await tabs.nth(2).click();
  await expect(page.locator(".tabs .tab.on")).toContainText("c.md");
});
