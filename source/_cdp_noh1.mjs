/* 2026-12-01 诊断：无标题文档的行号/标注行标签 */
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
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }

const outline=await evalJs(`(()=>{const a=document.querySelector('article');
  return {title:document.title,
    blocks:[...a.querySelectorAll('[data-line-start]')].map(e=>({tag:e.tagName,cls:e.className,ls:e.dataset.lineStart,le:e.dataset.lineEnd,
      brs:e.querySelectorAll(':scope > br').length,text:(e.textContent||'').slice(0,14),h:Math.round(e.getBoundingClientRect().height)}))}})()`);
console.log('OUTLINE',JSON.stringify(outline));

const lns=await evalJs(`[...document.querySelectorAll('.lineno-gutter .lineno')].map(x=>({n:x.textContent,top:x.style.top}))`);
console.log('LINENO',JSON.stringify(lns));

const sel=await evalJs(`(()=>{const a=document.querySelector('article');
  const w=document.createTreeWalker(a,NodeFilter.SHOW_TEXT);let t;
  while((t=w.nextNode())){ if((t.nodeValue||'').includes('恶意刷屏')) break; }
  if(!t)return {err:'text not found'};
  const i=t.nodeValue.indexOf('恶意刷屏');
  const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+4);
  const s=getSelection();s.removeAllRanges();s.addRange(r);
  document.dispatchEvent(new Event('selectionchange'));
  const el=t.parentElement;const block=el.closest('[data-line-start]');
  return {quote:s.toString(),blockTag:block.tagName,blockLineStart:block.dataset.lineStart,
    blockLineEnd:block.dataset.lineEnd,
    textBeforeInBlock:(()=>{const pre=document.createRange();pre.setStart(block,0);pre.setEnd(t,i);return pre.toString().length})(),
    rectTop:Math.round(r.getBoundingClientRect().top)}})()`);
console.log('SEL',JSON.stringify(sel));
await sleep(500);
const selbar=await evalJs(`(()=>{const b=document.querySelector('.anno-selbar');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,label:b.textContent.trim()}})()`);
console.log('SELBAR',JSON.stringify(selbar));
const hint=await evalJs(`document.querySelector('.anno-selbar')?.textContent||''`);
console.log('HINT',JSON.stringify(hint));
ws.close();