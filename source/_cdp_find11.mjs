/* 需求11：①「搜索选中」只搜选中文本（无选区回退段落）②铅笔与文本行居中对齐 */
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

await send('Page.reload',{ignoreCache:true});
await sleep(3800);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }

/* ── 找一个多词段落，先量词再双击选词 ── */
const P=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>{const r=x.getBoundingClientRect();
  return r.height>40&&x.textContent.trim().length>40&&!x.querySelector('a,img,.cbx')&&x.getBoundingClientRect().top>150&&x.getBoundingClientRect().bottom<680});
  if(!e)return null;const r=e.getBoundingClientRect();
  const cr=document.caretRangeFromPoint(r.left+80,r.top+Math.round(r.height/2));
  return {x:r.left+80,y:r.top+Math.round(r.height/2)}})()`);
if(!P){console.log('SKIP no paragraph');process.exit(1);}

/* ── A. 铅笔居中：悬停行中心，铅笔中心 vs caret 行盒中心 ── */
await mouse('mouseMoved',P.x,P.y); await sleep(220);
const align=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');const pr=p.getBoundingClientRect();
  const cr=document.caretRangeFromPoint(${P.x},${P.y});const rs=cr?cr.getClientRects():[];
  let hit=null;for(const r of rs){if(${P.y}>=r.top-4&&${P.y}<=r.bottom+4){hit=r;break}}
  if(!hit&&rs[0])hit=rs[0];if(!hit){const b=cr?cr.getBoundingClientRect():null;hit=b}
  return {pencilCenter:Math.round(pr.top+pr.height/2),lineCenter:hit?Math.round(hit.top+hit.height/2):null,
    hDelta:hit?Math.abs((pr.top+pr.height/2)-(hit.top+hit.height/2)):null,on:p.classList.contains('on')}})()`);
console.log('align',JSON.stringify(align));
check('A1 铅笔出现',align.on===true,align);
check('A2 铅笔与文本行居中（Δ≤3px）',align.hDelta!=null&&align.hDelta<=3,align);

/* ── B. 选词后右键→搜索选中：预填=选中词，非整段 ── */
await mouse('mousePressed',P.x,P.y,'left',1); await mouse('mouseReleased',P.x,P.y,'left',1);
await mouse('mousePressed',P.x,P.y,'left',2); await mouse('mouseReleased',P.x,P.y,'left',2); await sleep(200);
const word=await evalJs(`window.getSelection().toString().trim()`);
console.log('word selected:',JSON.stringify(word));
await mouse('mousePressed',P.x,P.y,'right',1); await mouse('mouseReleased',P.x,P.y,'right',1); await sleep(300);
const menu=await evalJs(`(()=>{const m=document.querySelector('.reader-ctx');if(!m)return null;
  return {items:[...m.querySelectorAll('.rc-label')].map(x=>x.textContent),
    selHeld:(document.getSelection()?.toString()||'').trim().length>0}})()`);
check('B1 菜单项文案=搜索选中',menu&&menu.items[2]==='搜索选中',menu);
const findItem=await evalJs(`(()=>{const it=[...document.querySelectorAll('.reader-ctx .rc-item')].find(x=>x.dataset.act==='find');const r=it.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mousePressed',findItem.x,findItem.y,'left',1); await mouse('mouseReleased',findItem.x,findItem.y,'left',1); await sleep(500);
const seed=await evalJs(`document.querySelector('#search-input')?.value`);
const paraFull=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.getBoundingClientRect().height>40&&x.textContent.trim().length>40);return e?e.textContent.trim():''})()`);
console.log('seed',JSON.stringify(seed),'word',JSON.stringify(word),'paraLen',paraFull.length);
check('B2 搜索框预填=选中词（非整段）',seed===word,seed);
check('B3 预填短于段落全文',seed.length<paraFull.length,{seedLen:seed.length,paraLen:paraFull.length});
await evalJs(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='关闭'||x.getAttribute('aria-label')?.includes('close'));b?.click()})()`);
await evalJs(`document.dispatchEvent?null:null;const ov=document.querySelector('.overlay');ov?.click();return true`);
await evalJs(`(()=>{const i=document.querySelector('#search-input');const k=new KeyboardEvent('keydown',{key:'Escape',bubbles:true});i&&i.dispatchEvent(k);return true})()`); await sleep(300);
// 确保搜索面板关闭：Escape 走全局
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'}); await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'}); await sleep(300);

/* ── C. 无选区右键→搜索选中：回退段落文本 ── */
await evalJs(`window.getSelection().removeAllRanges()`); await sleep(150);
const C=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>{const r=x.getBoundingClientRect();return r.height>40&&x.textContent.trim().length>40&&r.top>150&&r.bottom<680});const r=e.getBoundingClientRect();return {x:r.left+80,y:r.top+12,textLen:e.textContent.trim().length}})()`);
await mouse('mousePressed',C.x,C.y,'right',1); await mouse('mouseReleased',C.x,C.y,'right',1); await sleep(280);
const f2=await evalJs(`(()=>{const it=[...document.querySelectorAll('.reader-ctx .rc-item')].find(x=>x.dataset.act==='find');if(!it)return null;const r=it.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mousePressed',f2.x,f2.y,'left',1); await mouse('mouseReleased',f2.x,f2.y,'left',1); await sleep(500);
const seed2=await evalJs(`document.querySelector('#search-input')?.value||''`);
check('C 无选区回退段落文本（非空且有长度）',seed2.length>10&&seed2.length<=60,{len:seed2.length});
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'}); await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'}); await sleep(300);

/* 现场恢复 */
await evalJs(`window.getSelection().removeAllRanges()`);
await mouse('mouseMoved',1200,80); await sleep(300);
console.log('final',{mode:await evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`),ctx:await evalJs(`document.querySelectorAll('.reader-ctx').length`),search:await evalJs(`!!document.querySelector('#search-input')`)});
console.log('RESULT pass',pass,'fail',fail);
ws.close();
