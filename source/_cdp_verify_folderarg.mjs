/* 验收：资源管理器右键目录参数 → 直接切换库、无确认框、左侧「文件夹」页签 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const want = process.argv[2] || 'docs';
const targets = await fetch('http://127.0.0.1:9223/json').then((r) => r.json());
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
await new Promise((r) => (ws.onopen = r));
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result.exceptionDetails) console.log('ERR', (r.result.exceptionDetails.exception?.description || '').split('\n')[0]);
  return r.result.result?.value;
};
let st = null;
for (let i = 0; i < 40; i++) {
  st = await ev(`(() => {
    const txt = (e) => e ? e.textContent.replace(/\\s+/g, ' ').trim() : null;
    const chip = document.querySelector('.root-chip');
    const tabs = [...document.querySelectorAll('.rail button')].map(b => ({ title: b.getAttribute('title'), on: b.className.includes('on') }));
    const modal = [...document.querySelectorAll('.modal')].find(m => getComputedStyle(m).display !== 'none' && m.getBoundingClientRect().height > 0);
    return { chip: txt(chip), tabs, modal: modal ? txt(modal).slice(0, 120) : null, busy: !!document.querySelector('.scan-busy, [class*="scanbusy"]') };
  })()`);
  if (st && st.chip && st.chip.toLowerCase().endsWith(want.toLowerCase()) && !st.modal && !st.busy) break;
  await sleep(500);
}
console.log(JSON.stringify(st, null, 1));
const ok = st && st.chip && st.chip.toLowerCase().endsWith(want.toLowerCase()) && !st.modal && st.tabs.some(t => t.title === '文件夹' && t.on);
console.log(ok ? 'VERDICT: PASS' : 'VERDICT: FAIL');
await send('Page.captureScreenshot', { format: 'png' }).then(async (r) => {
  const fs = await import('node:fs');
  fs.writeFileSync('D:/AIProject/Folio/source/_cdp_verify_folderarg.png', Buffer.from(r.result.data, 'base64'));
});
ws.close();