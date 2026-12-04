/* 观察切换文件夹时的确认框是否出现/自动结算，以及左侧页签与库根 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
const snap = async (label) => {
  const out = await ev(`(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
    const overlays = [...document.querySelectorAll('body > *')].flatMap(e => [...e.children]).filter(vis).map(e => e.className).filter(c => typeof c === 'string' && c && !/^(app|titlebar|main|side|reader)/.test(c));
    const dz = [...document.querySelectorAll('[class*="ask"], [class*="confirm"], [class*="modal"]')].filter(vis).map(e => ({ cls: e.className, t: e.textContent.replace(/\\s+/g,' ').trim().slice(0,200) }));
    const sideTabs = [...document.querySelectorAll('[class*="rail"] button, [class*="side"] [role="tab"], .rail button')].map(e => ({ cls: e.className, title: e.getAttribute('title') || e.getAttribute('aria-label'), on: e.className.includes('on') || e.getAttribute('aria-selected') === 'true' }));
    return { overlays, dz, sideTabs, body: document.body.innerText.slice(0, 400) };
  })()`);
  console.log('---', label, JSON.stringify(out, null, 1));
};
await snap('now');
ws.close();