/* 2026-12-01 验收：①编辑窗打开时不再弹悬停卡 ②一行多书签弹窗：顶部行号一次、行内显示选择文本 ③删除恢复直接删除 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0;
function check(n,ok,d){ok?(pass++,console.log('PASS',n)):(fail++,console.log('FAIL',n,JSON.stringify(d??'')))}
const targets=await fetch('http://127.0.0.1:9335/json').then(r=>r.json());
const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const evalJs=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true});
  if(r.result.exceptionDetails)console.log('EVALERR',(r.result.exceptionDetails.exception?.description||'').split('\n')[0]);
  return r.result.result?.value;};
const mouse=async(type,x,y,button='none',cc=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount:cc});
const leftClick=async(x,y)=>{await mouse('mouseMoved',x,y);await sleep(50);await mouse('mousePressed',x,y,'left',1);await mouse('mouseReleased',x,y,'left',1);};
const rightClick=async(x,y)=>{await mouse('mouseMoved',x,y);await sleep(50);await mouse('mousePressed',x,y,'right',1);await mouse('mouseReleased',x,y,'right',1);};
const key=async(k,mods=0)=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:k==='Escape'?'Escape':'Enter',windowsVirtualKeyCode:k==='Escape'?27:13,modifiers:mods});await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:k==='Escape'?'Escape':'Enter',windowsVirtualKeyCode:k==='Escape'?27:13,modifiers:mods});};
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};

const keys=await evalJs(`Object.keys(localStorage).filter(k=>k.startsWith('folio-bmk:'))`);
for(const k of keys) await evalJs(`localStorage.removeItem(${JSON.stringify(k)})`);
await send('Page.reload',{ignoreCache:true}); await sleep(3200);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article p[data-line-start]')`)) break; await sleep(500); }

const addBm=async(word)=>{
  const s=await evalJs(`(()=>{const p=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.textContent.includes('Folio 是一款')&&x.getBoundingClientRect().height>0);
    const w=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);let t;while((t=w.nextNode())){if((t.nodeValue||'').includes(${JSON.stringify(word)}))break;}
    const i=t.nodeValue.indexOf(${JSON.stringify(word)});const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+${word.length});
    const sel=getSelection();sel.removeAllRanges();sel.addRange(r);const b=r.getBoundingClientRect();
    return {x:b.x+b.width/2,y:b.y+b.height/2,line:Number(p.dataset.lineStart)+1}})()`);
  await rightClick(s.x,s.y); await sleep(350);
  const mi=await evalJs(`(()=>{const b=document.querySelector('.reader-ctx [data-act=bookmark]');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await leftClick(mi.x,mi.y); await sleep(450);
  await key('Enter',2); await sleep(450);
  return s;
};
const lineOf=await addBm('Folio');
await addBm('Windows');

/* 打开多书签弹窗 */
const mark=await evalJs(`(()=>{const m=document.querySelector('.anno-mark');const r=m.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,badge:m.querySelector('.anno-badge')?.textContent||null}})()`);
console.log('mark',JSON.stringify(mark),'paragraphLine',lineOf.line);
check('A1 同一行两条书签带角标',mark&&mark.badge==='2',mark);
await leftClick(mark.x,mark.y); await sleep(500);
const multi=await evalJs(`(()=>{const p=document.querySelector('.anno-pop');if(!p)return null;const rows=[...p.querySelectorAll('.anno-pick')];
  return {headerLine:p.querySelector('.anno-pop-line')?.textContent,headerSec:p.querySelector('.anno-pop-sec')?.textContent,
    rows:rows.map(b=>({quote:b.querySelector('.anno-pick-quote')?.textContent,note:b.querySelector('.anno-pick-note')?.textContent,all:b.textContent})),hasAsk:!!p.querySelector('.anno-del-ask')}})()`);
console.log('multi',JSON.stringify(multi));
check('A2 顶部显示一次行号',multi&&multi.headerLine===`第 ${lineOf.line} 行`,multi);
check('A3 行内显示选择文本（不再重复行号）',multi&&multi.rows.length===2&&multi.rows.every(r=>!r.all.includes('第 '))&&multi.rows.some(r=>r.quote==='Folio')&&multi.rows.some(r=>r.quote==='Windows'),multi);
await shot('_v230_multi.png');

/* 编辑窗打开时悬停旗标：不再弹卡 */
await mouse('mouseMoved',mark.x-40,mark.y); await sleep(80);
await mouse('mouseMoved',mark.x,mark.y); await sleep(400);
const tipOpen=await evalJs(`!!document.querySelector('.anno-tip')`);
check('A4 编辑窗打开时悬停旗标不弹悬停卡',tipOpen===false,tipOpen);

/* 选第一条 → 直接删除（无二次确认） */
const first=await evalJs(`(()=>{const b=document.querySelector('.anno-pick');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await leftClick(first.x,first.y); await sleep(400);
const single=await evalJs(`(()=>{const p=document.querySelector('.anno-pop');return {quote:p?.querySelector('.anno-pop-sec')?.textContent,line:p?.querySelector('.anno-pop-line')?.textContent,ask:!!p?.querySelector('.anno-del-ask')}})()`);
check('B1 选择后进入单条编辑（标题=选择文本）',single&&single.quote==='Folio',single);
const trash=await evalJs(`(()=>{const b=document.querySelector('.anno-pop-actions .anno-del');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await leftClick(trash.x,trash.y); await sleep(400);
const del=await evalJs(`({pop:!!document.querySelector('.anno-pop'),marks:document.querySelectorAll('.anno-mark').length,badge:document.querySelector('.anno-badge')?.textContent||null})`);
console.log('del',JSON.stringify(del));
check('B2 垃圾桶一次点击直接删除（无二次确认）',!del.pop&&del.marks===1,del);

/* 清理 */
const keys2=await evalJs(`Object.keys(localStorage).filter(k=>k.startsWith('folio-bmk:'))`);
for(const k of keys2) await evalJs(`localStorage.removeItem(${JSON.stringify(k)})`);
console.log('RESULT pass',pass,'fail',fail);
ws.close();