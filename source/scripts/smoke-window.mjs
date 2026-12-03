/* 真实窗口冒烟（2026-12-03，T-26）：启动 exe → CDP → 渲染/任务保存/PDF 导出。
 * 用法：node scripts/smoke-window.mjs --exe target/release/folio-app.exe [--port 9223] [--keep]
 * 不做的事：不驱动原生文件夹选择器（不在 WebView DOM 里）；文件夹树由 Playwright/mock 覆盖。
 * 失败时把截图与 DOM dump 写到 artifacts/smoke-<ts>/，退出码 1。 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const exe = path.resolve(root, opt("--exe", "target/release/folio-app.exe"));
const port = Number(opt("--port", "9223"));
const keep = argv.includes("--keep");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => {
  throw new Error(msg);
};

async function portOpen() {
  try {
    await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1200) });
    return true;
  } catch {
    return false;
  }
}

async function waitForPage(timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) }).then((r) =>
        r.json(),
      );
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      /* retry */
    }
    await sleep(300);
  }
  fail(`CDP page not found on port ${port} within ${timeout}ms`);
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("CDP WebSocket error"));
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg);
    }
  };
  const send = (method, params = {}, timeout = 60000) =>
    new Promise((resolve, reject) => {
      const i = ++id;
      const timer = setTimeout(() => {
        pending.delete(i);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeout);
      pending.set(i, { resolve, reject, timer });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  return { send, close: () => ws.close() };
}

async function main() {
  if (!fs.existsSync(exe)) fail(`exe not found: ${exe}`);
  if (await portOpen()) fail(`port ${port} already in use; close the existing Folio/CDP instance or pass --port`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "folio-smoke-"));
  const library = path.join(work, "library");
  fs.mkdirSync(library, { recursive: true });
  const fixtureSrc = path.join(root, "e2e/fixtures/library");
  for (const name of fs.readdirSync(fixtureSrc)) {
    fs.copyFileSync(path.join(fixtureSrc, name), path.join(library, name));
  }
  const doc = path.join(library, "alpha.md");
  const pdf = path.join(work, "smoke.pdf");

  const child = spawn(exe, [doc], {
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
    stdio: "ignore",
    windowsHide: false,
  });

  let cdp;
  const artifactDir = path.join(root, "artifacts", `smoke-${Date.now()}`);
  try {
    const page = await waitForPage();
    cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    const evalJs = async (expression, awaitPromise = false) => {
      const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true }, 90000);
      if (r.result?.exceptionDetails) {
        throw new Error(`page exception: ${r.result.exceptionDetails.exception?.description ?? expression}`);
      }
      return r.result?.result?.value;
    };
    const waitFor = async (fn, timeout, label) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (await fn()) return;
        await sleep(300);
      }
      fail(`timeout: ${label}`);
    };

    await waitFor(() => evalJs("!!document.querySelector('article')"), 20000, "article rendered");
    await waitFor(
      () => evalJs("(document.querySelector('article')?.innerText || '').includes('Alpha Smoke')"),
      10000,
      "fixture title rendered",
    );
    if (!(await evalJs("!!document.querySelector('article pre code')"))) fail("code block missing");
    if (!(await evalJs("!!document.querySelector('article table')"))) fail("table missing");
    console.log("✔ render: title / code / table");

    // 搜索：Ctrl+F 打开浮层，输入 fixture 关键词，等待结果非空。
    await evalJs("document.dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true,bubbles:true}))");
    await waitFor(() => evalJs("!!document.querySelector('#search-input')"), 8000, "search input");
    await evalJs(`(() => {
      const i = document.querySelector('#search-input');
      i.value = 'smoke-alpha';
      i.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await waitFor(
      () => evalJs("(document.querySelector('#search-results')?.innerText || '').includes('smoke-alpha')"),
      12000,
      "search result",
    );
    console.log("✔ search: smoke-alpha hit");
    await evalJs("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");

    // 任务勾选并落盘。
    const clicked = await evalJs(`(() => {
      const cb = document.querySelector('article li[data-task] .cbx');
      if (!cb) return false;
      cb.click();
      return true;
    })()`);
    if (!clicked) fail("task checkbox missing");
    // 阅读态勾选只翻内存并挂脏（2026-11-18 手动保存定夺）；显式 Ctrl+S 落盘后再验磁盘。
    await sleep(300);
    await evalJs("document.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true}))");
    const deadline = Date.now() + 15000;
    let saved = false;
    while (Date.now() < deadline) {
      const text = fs.readFileSync(doc, "utf8");
      if (text.includes("- [x]")) {
        saved = true;
        break;
      }
      await sleep(400);
    }
    if (!saved) fail("task toggle did not persist to disk");
    console.log("✔ task: toggle persisted");

    // PDF 导出：直接调 Rust 命令，绕过原生保存框；等正文稳定 1s。
    await sleep(1000);
    const pdfJson = JSON.stringify(pdf);
    await evalJs(`window.__TAURI_INTERNALS__.invoke("export_pdf", { path: ${pdfJson}, bgColor: "#ffffff" })`, true);
    const pdfBytes = fs.readFileSync(pdf);
    if (pdfBytes.subarray(0, 5).toString() !== "%PDF-") fail("PDF header missing");
    if (pdfBytes.length < 1024) fail("PDF too small");
    console.log(`✔ pdf: ${pdfBytes.length} bytes`);

    console.log("SMOKE OK");
  } catch (e) {
    fs.mkdirSync(artifactDir, { recursive: true });
    try {
      if (cdp) {
        const shot = await cdp.send("Page.captureScreenshot", { format: "png" }, 15000);
        fs.writeFileSync(path.join(artifactDir, "failure.png"), Buffer.from(shot.result.data, "base64"));
        const dom = await cdp.send("Runtime.evaluate", {
          expression: "document.documentElement.outerHTML",
          returnByValue: true,
        });
        fs.writeFileSync(path.join(artifactDir, "failure.html"), dom.result?.result?.value ?? "");
      }
    } catch {
      /* best effort */
    }
    console.error(`SMOKE FAILED: ${e.message}`);
    if (process.env.GITHUB_ACTIONS === "true") {
      // 让失败原因进入 check-run annotation；日志无权限时也能在 Actions 页面看到。
      const msg = String(e.message).replace(/%/g, "%25").replace(/\r?\n/g, "%0A");
      console.error(`::error title=Smoke failed::${msg}`);
    }
    console.error(`artifacts: ${artifactDir}`);
    process.exitCode = 1;
  } finally {
    try {
      cdp?.close();
    } catch {
      /* ignore */
    }
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    if (!keep && !process.exitCode) fs.rmSync(work, { recursive: true, force: true });
    if (keep) console.log(`kept work dir: ${work}`);
  }
}

main().catch((e) => {
  console.error(`SMOKE FAILED: ${e.stack ?? e}`);
  process.exit(1);
});
