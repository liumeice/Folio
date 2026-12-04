/* 需求12：「复制选中」——无选区禁用置灰；有选区复制选中文本 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0;
function check(n,ok,d){ok?(pass++,console.log('PASS',n)):(fail++,console.log('FAIL',n,JSON.stringify(d??'')))}
const targets=await fetch('http://127.0.0.1:9335/json').then(r=>r.json());
const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const evalJs=async(expr,awaitP=false)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:awaitP});
  if(r.result.exceptionDetails)console.log('EVALERR',(r.result.exceptionDetails.exception?.description||'').split('\n')[0]);
  return r.result.result?.value;};
const mouse=async(type,x,y,button='none',cc=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount:cc});
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};
const findItem=async(act)=>evalJs(`(()=>{const it=[...document.querySelectorAll('.reader-ctx .rc-item')].find(x=>x.dataset.act===${JSON.stringify(act)});if(!it)return null;const r=it.getBoundingClientRect();const cs=getComputedStyle(it);
  return {x:r.x+r.width/2,y:r.y+r.height/2,disabled:it.disabled,opacity:cs.opacity,label:it.querySelector('.rc-label').textContent}})()`);

await send('Page.reload',{ignoreCache:true});
await sleep(3800);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
const P=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>{const r=x.getBoundingClientRect();
  return r.height>40&&x.textContent.trim().length>40&&!x.querySelector('a,img,.cbx')&&r.top>150&&r.bottom<680});
  const r=e.getBoundingClientRect();return {x:r.left+80,y:r.top+Math.round(r.height/2)}})()`);

/* ── A. 无选区右键：copy 项禁用置灰 ── */
await evalJs(`window.getSelection().removeAllRanges()`); await sleep(120);
await mouse('mousePressed',P.x,P.y,'right',1); await mouse('mouseReleased',P.x,P.y,'right',1); await sleep(300);
const copyA=await findItem('copy');
console.log('A copy-no-sel',JSON.stringify(copyA));
check('A1 无选区：copy 项禁用',copyA&&copyA.disabled===true,copyA);
check('A2 无选区：置灰 opacity≈0.4',copyA&&parseFloat(copyA.opacity)<0.5,copyA);
check('A3 文案=复制选中',copyA&&copyA.label==='复制选中',copyA);
const editA=await findItem('edit'); const findA=await findItem('find');
check('A4 编辑此处仍可用',editA&&editA.disabled===false,editA);
await shot('_v12_disabled.png');
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'}); await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'}); await sleep(250);

/* ── B. 双击选词→右键→点复制选中→剪贴板=词 ── */
await mouse('mousePressed',P.x,P.y,'left',1); await mouse('mouseReleased',P.x,P.y,'left',1);
await mouse('mousePressed',P.x,P.y,'left',2); await mouse('mouseReleased',P.x,P.y,'left',2); await sleep(200);
const word=await evalJs(`window.getSelection().toString().trim()`);
await mouse('mousePressed',P.x,P.y,'right',1); await mouse('mouseReleased',P.x,P.y,'right',1); await sleep(300);
const copyB=await findItem('copy');
console.log('B copy-with-sel',JSON.stringify(copyB),'word',JSON.stringify(word));
check('B1 有选区：copy 项可用',copyB&&copyB.disabled===false,copyB);
await send('Browser.grantPermissions',{permissions:['clipboard-read','clipboard-write']}).catch(()=>{});
await mouse('mousePressed',copyB.x,copyB.y,'left',1); await mouse('mouseReleased',copyB.x,copyB.y,'left',1); await sleep(400);
const toast=await evalJs(`[...document.querySelectorAll('.toast')].map(x=>x.textContent).join('|')`);
check('B2 复制成功 toast',/已复制选中内容/.test(toast),toast);
const clip=await evalJs(`navigator.clipboard.readText().then(t=>t,e=>String(e))`,true);
console.log('clipboard=',JSON.stringify(clip));
check('B3 剪贴板=选中词（非整段）',clip===word,{clip,want:word});

/* ── C. 现场恢复 ── */
await evalJs(`window.getSelection().removeAllRanges()`);
await mouse('mouseMoved',1200,80); await sleep(300);
console.log('final',{mode:await evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`),ctx:await evalJs(`document.querySelectorAll('.reader-ctx').length`)});
console.log('RESULT pass',pass,'fail',fail);
ws.close();
