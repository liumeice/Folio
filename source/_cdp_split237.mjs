/* 0.3.1.238 真窗口验收：分栏预览开着时切回阅读窗（0.3.1.237 漏检项）。
 *
 * 前置（CLAUDE.md 199/214）：旧实例会转发退出，探针必须连到新前端。
 *   taskkill /IM folio-app.exe /F
 *   set WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223
 *   启动 target/release/Folio-Portable.exe
 * 运行：node _cdp_split237.mjs
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(n, ok, d) { ok ? (pass++, console.log("PASS", n)) : (fail++, console.log("FAIL", n, JSON.stringify(d ?? ""))); }

const targets = await fetch("http://127.0.0.1:9223/json").then((r) => r.json());
const page = targets.find((t) => t.type === "page");
if (!page) { console.log("NO_PAGE"); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
await new Promise((r) => (ws.onopen = r));
const evalJs = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
  if (r.result.exceptionDetails) console.log("EVALERR", (r.result.exceptionDetails.exception?.description || "").split("\n")[0]);
  return r.result.result?.value;
};
const click = async (x, y) => {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await sleep(60);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
};
const shot = async (n) => { const r = await send("Page.captureScreenshot", { format: "png" }); const fs = await import("node:fs"); fs.writeFileSync(n, Buffer.from(r.result.data, "base64")); };
/* 只点标题栏分段钮（.seg），避开页签/菜单中同名文字 */
const clickSeg = async (txt) => {
  const p = await evalJs(`(()=>{const b=[...document.querySelectorAll('.seg button')].find(x=>x.textContent.trim()===${JSON.stringify(txt)});if(!b)return null;const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  if (!p) throw new Error(`seg button not found: ${txt}`);
  await click(p.x, p.y);
};
const wrapDisplay = () => evalJs(`(()=>{const w=document.querySelector('.editor-wrap');return w?getComputedStyle(w).display:null})()`);
const readerVisible = () => evalJs(`(()=>{const a=document.querySelector('article.prose')||document.querySelector('.view article');if(!a)return false;const r=a.getBoundingClientRect();return r.width>0&&r.height>0})()`);
const segState = () => evalJs(`(()=>[...document.querySelectorAll('.seg button')].map(b=>({t:b.textContent.trim(),on:b.classList.contains('on')})))()`);
const editorVisible = () => evalJs(`!!document.querySelector('.editor-wrap:not(.is-hidden)')`);
const ensureEdit = async () => {
  for (let i = 0; i < 3; i++) {
    if (await editorVisible()) return true;
    await clickSeg("编辑");
    await sleep(1200);
  }
  return editorVisible();
};
const ensureSplit = async (on) => {
  for (let i = 0; i < 3; i++) {
    const cur = await evalJs(`document.querySelector('.editor-wrap')?.classList.contains('split')`);
    if (cur === on) return true;
    const p = await evalJs(`(()=>{const b=document.querySelector('.editor-bar .preview-toggle');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
    if (!p) return false;
    await click(p.x, p.y);
    await sleep(800);
  }
  return false;
};

for (let i = 0; i < 30; i++) { if (await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(500); }
console.log("DOC", await evalJs("document.title"));
check("前置：进入编辑态", await ensureEdit());
check("前置：分栏已开启", await ensureSplit(true));

/* 打一段未落盘草稿 */
const DRAFT = "SPLIT237_DRAFT_ZZ";
const beforeLen = await evalJs(`document.querySelector('.cm-content')?.textContent?.length ?? 0`);
await evalJs(`document.querySelector('.cm-content')?.focus()`);
await send("Input.insertText", { text: "\n\n" + DRAFT });
await sleep(700);
const afterLen = await evalJs(`document.querySelector('.cm-content')?.textContent?.length ?? 0`);
const hasDraft = await evalJs(`document.querySelector('.cm-content')?.textContent?.includes(${JSON.stringify(DRAFT)})`);
const dirty1 = await evalJs(`!!document.querySelector('.editor-bar .hint')`);
check("前置：草稿已输入并标记未保存", hasDraft && dirty1, { hasDraft, dirty1, beforeLen, afterLen });

/* G1 */
const g1 = await wrapDisplay();
check("G1 编辑 + 分栏 ON：editor-wrap display=grid", g1 === "grid", { display: g1 });

/* G2/G3/G4：点阅读 */
await clickSeg("阅读"); await sleep(1000);
const g2 = await wrapDisplay();
const g3 = { visible: await readerVisible(), draft: await evalJs(`document.body.textContent.includes(${JSON.stringify(DRAFT)})`) };
const g4 = await segState();
check("G2 点阅读后 editor-wrap display=none（本 BUG 主断言）", g2 === "none", { display: g2 });
check("G3 阅读窗可见且含刚打草稿", g3.visible && g3.draft === true, g3);
check("G4 分段钮：阅读亮、编辑灭", g4.some((b) => b.t === "阅读" && b.on) && g4.some((b) => b.t === "编辑" && !b.on), g4);
await shot("_split237_read.png");

/* G5：回编辑，验撤销与历史 */
await clickSeg("编辑"); await sleep(1200);
const g5on = await wrapDisplay();
const g5pane = await evalJs(`!!document.querySelector('.preview-pane')`);
const g5editable = await evalJs(`document.querySelector('.cm-content')?.getAttribute('contenteditable') === 'true'`);
check("G5a 再点编辑：grid 且预览在、CodeMirror 可编辑", g5on === "grid" && g5pane && g5editable, { display: g5on, pane: g5pane, editable: g5editable });
await evalJs(`document.querySelector('.cm-content')?.focus()`);
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
await sleep(600);
const undone = await evalJs(`!document.querySelector('.cm-content')?.textContent?.includes(${JSON.stringify(DRAFT)})`);
check("G5b Ctrl+Z 一步回到上一文本", undone === true, { undone });
/* 重新输入草稿，保留脏态供 G6/G7 */
await evalJs(`document.querySelector('.cm-content')?.focus()`);
await send("Input.insertText", { text: "\n\n" + DRAFT });
await sleep(700);
const reLen = await evalJs(`document.querySelector('.cm-content')?.textContent?.length ?? 0`);
const reDraft = await evalJs(`document.querySelector('.cm-content')?.textContent?.includes(${JSON.stringify(DRAFT)})`);
check("G5c 重新输入草稿恢复脏态", reDraft === true, { reDraft, reLen });
await shot("_split237_edit.png");

/* G6：关分栏再回阅读（原链路不回归） */
check("G6a 分栏已关闭", await ensureSplit(false));
await clickSeg("阅读"); await sleep(900);
const g6 = { display: await wrapDisplay(), visible: await readerVisible() };
check("G6b 关分栏后点阅读仍 display=none 且阅读窗可见", g6.display === "none" && g6.visible, g6);

/* G7：脏态跨往返保留 */
await clickSeg("编辑"); await sleep(1100);
const g7 = {
  hint: await evalJs(`!!document.querySelector('.editor-bar .hint')`),
  len: await evalJs(`document.querySelector('.cm-content')?.textContent?.length ?? 0`),
  draft: await evalJs(`document.querySelector('.cm-content')?.textContent?.includes(${JSON.stringify(DRAFT)})`),
};
check("G7 切阅读→编辑后脏提示仍在、内容长度不变", g7.hint && g7.len === reLen && g7.draft, { ...g7, reLen, dirty1 });

/* 清理草稿：撤销到干净状态 */
await evalJs(`document.querySelector('.cm-content')?.focus()`);
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
await sleep(500);
console.log("RESULT pass", pass, "fail", fail);
ws.close();