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

/* 回归（2026-12-13 二次反馈「程序开始不会，过一阵还是会出现」）：
 * 长会话里通过搜索/链接先后打开多个分支（这些分支只靠 reveal 自动展开，没有手点过的
 * overrides 记录），再滚到树的下方点根级文件——此前自动展开的**所有**分支都要保留，
 * .side-body 的滚动位置不得被夹回去。旧实现只保留当前链，每换一篇文档就收起上一分支，
 * 分支越多、树高掉得越多，滚动位置从“部分回跳”一直到“跳回顶部”。 */
test("文档库：长会话打开多个分支后点下方文件，滚动位置不跳", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const docs: { id: number; path: string; fileName: string; src: string; mtime: number }[] = [];
    let id = 100;
    const mk = (path: string, name: string) => {
      // 标题里带文件名：搜索「全部文档」时能命中，不需要打开目录树手点
      docs.push({ id: id++, path, fileName: name, src: `# ${name}\n\nbody\n`, mtime: Date.now() / 1000 });
    };
    for (let a = 0; a < 6; a++) {
      for (let b = 0; b < 3; b++) {
        for (let c = 0; c < 3; c++) {
          const name = `f-${a}-${b}-${c}.md`;
          mk(`demo/root${a}/sub${b}/${name}`, name);
        }
      }
    }
    for (let i = 0; i < 20; i++) mk(`demo/z-root-${String(i).padStart(2, "0")}.md`, `z-root-${i}.md`);
    localStorage.setItem("folio-browser-mock", JSON.stringify(docs));
    localStorage.setItem("folio-browser-mock:roots", JSON.stringify(["demo"]));
    localStorage.setItem(
      "folio:sessionTabs",
      JSON.stringify({ paths: ["demo/root0/sub0/f-0-0-0.md"], active: "demo/root0/sub0/f-0-0-0.md" }),
    );
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.reload();
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);

  await page.locator(".rail button").nth(1).click(); // 文件夹视图
  const body = page.locator(".side-body");
  await expect(body.locator(".tf", { hasText: "f-0-0-0.md" })).toBeVisible();

  /** 搜索（全部文档）打开目标分支：与点目录树不同，不写 libExpand 的显式记录，
   *  该分支只由「当前文档祖先链」自动展开——正是旧实现会收起的对象。 */
  const openViaSearch = async (a: number, b: number, c: number) => {
    const name = `f-${a}-${b}-${c}.md`;
    await page.keyboard.press("Control+f");
    const inp = page.locator("#search-input");
    await expect(inp).toBeVisible();
    await page.locator(".pal-scope button").nth(2).click(); // 全部文档
    await inp.fill(name);
    const hit = page.locator("#search-results .hit").first();
    await expect(hit).toBeVisible();
    await hit.click();
    // 面板留在文件夹视图；新分支被 reveal 自动展开，目标文件行可见
    await expect(body.locator(`.tf[title="demo/root${a}/sub${b}/${name}"]`)).toBeVisible({ timeout: 8_000 });
  };

  const clickBottomRootFile = async (i: number) => {
    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const before = await body.evaluate((el) => ({ top: el.scrollTop, h: el.scrollHeight }));
    expect(before.top).toBeGreaterThan(0);
    // 用 DOM click 避免 Playwright 的 scrollIntoViewIfNeeded 改动观测值；
    // 与鼠标点击走同一个 onClick（键盘 Enter 也复用）。
    await page.evaluate(
      (path) => {
        document.querySelector<HTMLElement>(`.side-body .tf[title="${path}"]`)?.click();
      },
      `demo/z-root-${String(i).padStart(2, "0")}.md`,
    );
    await page.waitForTimeout(350);
    const after = await body.evaluate((el) => ({ top: el.scrollTop, h: el.scrollHeight }));
    // 树只能变高（新链软展开），不能变矮把滚动位置夹走
    expect(after.h).toBeGreaterThanOrEqual(before.h);
    expect(after.top).toBe(before.top);
  };

  await clickBottomRootFile(19);
  await openViaSearch(3, 2, 1);
  // 第一个自动展开的分支在换文档后仍在
  await expect(body.locator('.tf[title="demo/root0/sub0/f-0-0-0.md"]')).toBeVisible();
  await clickBottomRootFile(15);
  await openViaSearch(5, 1, 2);
  await expect(body.locator('.tf[title="demo/root0/sub0/f-0-0-0.md"]')).toBeVisible();
  await expect(body.locator('.tf[title="demo/root3/sub2/f-3-2-1.md"]')).toBeVisible();
  await clickBottomRootFile(11);
});

/* 回归（2026-12-13 二次反馈的加固）：软展开消除了“树高缩短”的根因，但行列表整批重建时，
 * WebView2 的滚动锚定/惯性滚动仍可能把 .side-body 的 scrollTop 夹走。点树内文件期间
 * 以点击瞬间的位置为锚，下一帧回填（用户自己滚轮/拖滚动条则不干预）。 */
test("文档库：打开文件期间树被夹回顶部，下一帧回到点击位置", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const docs: { id: number; path: string; fileName: string; src: string; mtime: number }[] = [];
    let id = 100;
    for (let i = 0; i < 40; i++) {
      const name = `z-root-${String(i).padStart(2, "0")}.md`;
      docs.push({
        id: id++,
        path: `demo/${name}`,
        fileName: name,
        src: `# ${name}\n\nbody\n`,
        mtime: Date.now() / 1000,
      });
    }
    localStorage.setItem("folio-browser-mock", JSON.stringify(docs));
    localStorage.setItem("folio-browser-mock:roots", JSON.stringify(["demo"]));
    localStorage.setItem(
      "folio:sessionTabs",
      JSON.stringify({ paths: ["demo/z-root-00.md"], active: "demo/z-root-00.md" }),
    );
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.reload();
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);

  await page.locator(".rail button").nth(1).click();
  const body = page.locator(".side-body");
  await expect(body.locator(".tf", { hasText: "z-root-00.md" })).toBeVisible();
  await body.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const before = await body.evaluate((el) => el.scrollTop);
  expect(before).toBeGreaterThan(0);

  // 同一任务里模拟“行列表重建时引擎把滚动夹回顶部”：点击后立刻清零
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.side-body .tf[title="demo/z-root-39.md"]');
    el?.focus();
    el?.click();
    const box = document.querySelector<HTMLElement>(".side-body");
    if (box) box.scrollTop = 0;
  });
  await page.waitForTimeout(400);
  expect(await body.evaluate((el) => el.scrollTop)).toBe(before);
});

/* 回归（2026-12-14 全面排查）：展开/收起文件夹同样会整批重建行列表，
 * WebView2 夹取 scrollTop 的时序问题与点文件一致——点击瞬间的位置必须锚定。 */
test("文档库：展开/收起文件夹期间树被夹回顶部，下一帧回到点击位置", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const docs: { id: number; path: string; fileName: string; src: string; mtime: number }[] = [];
    let id = 100;
    for (const dir of ["a", "b", "c"]) {
      for (let i = 0; i < 30; i++) {
        const name = `f-${dir}-${String(i).padStart(2, "0")}.md`;
        docs.push({
          id: id++,
          path: `demo/${dir}/${name}`,
          fileName: name,
          src: `# ${name}\n\nbody\n`,
          mtime: Date.now() / 1000,
        });
      }
    }
    localStorage.setItem("folio-browser-mock", JSON.stringify(docs));
    localStorage.setItem("folio-browser-mock:roots", JSON.stringify(["demo"]));
    localStorage.setItem(
      "folio:sessionTabs",
      JSON.stringify({ paths: ["demo/a/f-a-00.md"], active: "demo/a/f-a-00.md" }),
    );
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.reload();
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.locator(".rail button").nth(1).click();
  const body = page.locator(".side-body");
  await expect(body.locator(".tf.dir").first()).toBeVisible();

  // 当前文档在 a 下，a 已由 reveal 自动展开；再展开 b、c 让树足够高
  for (const dir of ["b", "c"]) {
    await body.locator(".tf.dir", { hasText: dir }).first().click();
  }
  await expect(body.locator(".tf").nth(60)).toBeVisible();
  await body.evaluate((el) => {
    el.scrollTop = 800;
  });
  const before = await body.evaluate((el) => el.scrollTop);
  expect(before).toBeGreaterThan(0);

  // 收起 b：同一任务里模拟引擎把滚动夹回顶部，下一帧应回到点击位置
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>(".side-body .tf.dir")];
    const row = rows.find((el) => el.querySelector(".nm")?.textContent === "b");
    row?.click();
    const box = document.querySelector<HTMLElement>(".side-body");
    if (box) box.scrollTop = 0;
  });
  await page.waitForTimeout(400);
  expect(await body.evaluate((el) => el.scrollTop)).toBe(before);
});

/* 回归（2026-12-13）：切到其他侧栏再回到「文件夹」，目录树滚动位置保留；
 * 同库根刷新（根目录刷新钮 / 重新打开同一文件夹）也不得把树滚回顶部。 */
async function seedLibraryScroll(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.evaluate(() => {
    const docs: { id: number; path: string; fileName: string; src: string; mtime: number }[] = [];
    let id = 100;
    for (let i = 0; i < 40; i++) {
      const name = `z-root-${String(i).padStart(2, "0")}.md`;
      docs.push({
        id: id++,
        path: `demo/${name}`,
        fileName: name,
        src: `# ${name}\n\nbody\n`,
        mtime: Date.now() / 1000,
      });
    }
    localStorage.setItem("folio-browser-mock", JSON.stringify(docs));
    localStorage.setItem("folio-browser-mock:roots", JSON.stringify(["demo"]));
    localStorage.setItem(
      "folio:sessionTabs",
      JSON.stringify({ paths: ["demo/z-root-00.md"], active: "demo/z-root-00.md" }),
    );
    localStorage.removeItem("folio:tabsEmpty");
  });
  await page.reload();
  await expect(page.getByTestId("reader-article")).toHaveText(/\S/);
  await page.locator(".rail button").nth(1).click();
  const body = page.locator(".side-body");
  await expect(body.locator(".tf").first()).toBeVisible();
  // 必须用真实滚轮（UI 层只在用户输入后的 scroll 才记住位置）
  const box = await body.boundingBox();
  if (!box) throw new Error("side body has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(300);
  const top = await body.evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  return { body, top };
}

test("文档库：切到其他侧栏再回来，目录树滚动位置保留", async ({ page }) => {
  const { body, top } = await seedLibraryScroll(page);
  await page.locator(".rail button").nth(2).click(); // 最近打开
  await page.waitForTimeout(200);
  await page.locator(".rail button").nth(1).click(); // 回到文件夹
  await expect(body.locator(".tf").first()).toBeVisible();
  await expect.poll(async () => body.evaluate((el) => el.scrollTop)).toBe(top);
});

test("文档库：同库根刷新后，目录树滚动位置保留", async ({ page }) => {
  const { body, top } = await seedLibraryScroll(page);
  await page.locator("#lib-rescan").click();
  await expect.poll(async () => body.evaluate((el) => el.scrollTop)).toBe(top);
});

/* 回归（2026-12-14 再次反馈）：慢速原生选择框期间用户滚动窗口已过期，
 * 选择框/焦点归还产生的程序性 scroll 不得污染“用户位置”；
 * 回填后的短时护栏要兜住迟到的回滚，护栏过期后切面板仍恢复快照位置。 */
test("文档库：慢速打开文件夹后，滚动记忆不被程序性 scroll 污染", async ({ page }) => {
  const { body, top } = await seedLibraryScroll(page);
  await page.evaluate(() => {
    localStorage.setItem("folio-browser-mock:pick-folder", "demo");
    localStorage.setItem("folio-browser-mock:pick-folder-reset-scroll", "1");
    localStorage.setItem("folio-browser-mock:pick-folder-wait", "700");
  });
  await page.locator("#lib-root-chip").click();
  await expect.poll(async () => body.evaluate((el) => el.scrollTop), { timeout: 8_000 }).toBe(top);

  // 焦点延迟归还：回填之后再把树夹到 0，短时护栏应拉回
  await page.waitForTimeout(800);
  await body.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect.poll(async () => body.evaluate((el) => el.scrollTop)).toBe(top);

  // 护栏过期后切走再切回：记忆值必须仍是快照位置（旧实现会被 0 污染）
  await page.waitForTimeout(2_300);
  await page.locator(".rail button").nth(2).click(); // 最近打开
  await page.waitForTimeout(200);
  await page.locator(".rail button").nth(1).click(); // 回到文件夹
  await expect(body.locator(".tf").first()).toBeVisible();
  await expect.poll(async () => body.evaluate((el) => el.scrollTop)).toBe(top);
});

/* 回归（2026-12-13）：原生「打开文件夹」选择框抢/还焦点可能把树滚回顶部，
 * 甚至用户取消选择也会发生。选择框打开前的快照必须能回填（含取消）。 */
test("文档库：打开文件夹选择框把树夹回顶部后，关闭时恢复位置", async ({ page }) => {
  const { body, top } = await seedLibraryScroll(page);
  await page.evaluate(() => {
    localStorage.setItem("folio-browser-mock:pick-folder", "demo");
    localStorage.setItem("folio-browser-mock:pick-folder-reset-scroll", "1");
  });
  // 模拟“刚滚完就点打开文件夹”：用户滚动窗口仍在，选择框把树夹到 0 的
  // scroll 事件会被误当成用户滚动；必须靠打开选择框前的快照回填。
  await body.evaluate((el) => {
    el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 0 }));
  });
  await page.locator("#lib-root-chip").click();
  await expect.poll(async () => body.evaluate((el) => el.scrollTop), { timeout: 8_000 }).toBe(top);
});
