/* 分栏预览三主题截图 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const targets=await fetch('http://127.0.0.1:9335/json').then(r=>r.json());
const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const evalJs=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true});
  if(r.result.exceptionDetails)console.log('EVALERR',(r.result.exceptionDetails.exception?.description||'').split('\n')[0]);
  return r.result.result?.value;};
const click=async(x,y)=>{await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await sleep(60);await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});};
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};

for (const theme of ["dark","sepia"]) {
  await evalJs(`(()=>{try{const k='folio-browser-mock:settings';const p=JSON.parse(localStorage.getItem(k)||'{}');p.theme='${theme}';localStorage.setItem(k,JSON.stringify(p));}catch(e){}return true})()`);
  await send('Page.reload',{ignoreCache:true}); await sleep(3200);
  for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article')`)) break; await sleep(500); }
  const b=await evalJs(`(()=>{const x=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='编辑');const r=x.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await click(b.x,b.y); await sleep(1800);
  const p=await evalJs(`(()=>{const x=document.querySelector('.preview-toggle');const r=x.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await click(p.x,p.y); await sleep(800);
  console.log(theme,JSON.stringify(await evalJs(`(()=>{const w=document.querySelector('.editor-wrap');const cb=document.querySelector('.preview-pane .codeblock');return {split:w?.classList.contains('split'),theme:document.documentElement.dataset.theme,codeBg:cb?getComputedStyle(cb).backgroundColor:null,codeBorder:cb?getComputedStyle(cb).borderTopColor:null}})()`)));
  await shot(`_v234_split_${theme}.png`);
}
// 还原浅色
await evalJs(`(()=>{try{const k='folio-browser-mock:settings';const p=JSON.parse(localStorage.getItem(k)||'{}');p.theme='light';localStorage.setItem(k,JSON.stringify(p));}catch(e){}return true})()`);
ws.close();