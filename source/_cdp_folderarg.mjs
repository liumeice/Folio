/* 复现：右键文件夹参数传入后，前端是否弹出切换库确认 / 当前库根是什么 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const targets = await fetch('http://127.0.0.1:9223/json').then((r) => r.json());
const page = targets.find((t) => t.type === 'page');
console.log('target:', page.title, page.url);
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
await new Promise((r) => (ws.onopen = r));
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result.exceptionDetails) console.log('ERR', (r.result.exceptionDetails.exception?.description || '').split('\n')[0]);
  return r.result.result?.value;
};
await sleep(2500);
const out = await ev(`(() => {
  const txt = (el) => (el ? el.textContent.replace(/\\s+/g, ' ').trim() : null);
  const dialogs = [...document.querySelectorAll('[role="dialog"], .modal, .dialog, .ask, .overlay')].filter(e => e.offsetParent !== null);
  const rootChips = [...document.querySelectorAll('.root-chip, .rootchips *, [class*="root"]')].slice(0, 12).map(e => ({ cls: e.className, t: txt(e)?.slice(0, 120) }));
  const libTitle = document.querySelector('.lib-head, .side-head, .panel-head');
  return {
    dialogs: dialogs.map(d => ({ cls: d.className, t: txt(d)?.slice(0, 300) })),
    bodyHasSwitch: document.body.innerText.includes('切换'),
    rootChips,
    libTitle: txt(libTitle),
    title: document.title,
  };
})()`);
console.log(JSON.stringify(out, null, 1));
await send('Page.captureScreenshot', { format: 'png' }).then(async (r) => {
  const fs = await import('node:fs');
  fs.writeFileSync('D:/AIProject/Folio/source/_cdp_folderarg.png', Buffer.from(r.result.data, 'base64'));
  console.log('shot saved');
});
ws.close();