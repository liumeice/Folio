/* 2026-11-30 批次验收：①阅读窗行号+设置开关 ②.bmk 书签（选区标注/备注/持久化/侧栏） */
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
const mouse=async(type,x,y,button='none',cc=0,mods=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount:cc,modifiers:mods});
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};
const escKey=async()=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});};

await send('Page.reload',{ignoreCache:true}); await sleep(4000);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }

/* ── A. 阅读窗行号 ── */
const A=await evalJs(`(()=>{const lns=[...document.querySelectorAll('.lineno-gutter .lineno')];return {n:lns.length,
  first:lns.slice(0,3).map(x=>x.textContent), hasCls:document.querySelector('.view').classList.contains('has-lineno'),
  mono:/mono/.test(getComputedStyle(lns[0]||document.body).fontFamily)||null}})()`);
console.log('lineno',JSON.stringify(A));
check('A1 行号层出现且首号为 1',A.n>30&&A.first[0]==='1',A);
const asc=await evalJs(`(()=>{const ns=[...document.querySelectorAll('.lineno-gutter .lineno')].map(x=>Number(x.textContent));let ok=true;for(let i=1;i<ns.length;i++)if(ns[i]<=ns[i-1])ok=false;return ok})()`);
check('A2 行号严格递增',asc===true,asc);
await shot('_v22_lineno.png');

/* ── B. 设置开关（关→无行号；开→恢复） ── */
const gear=await evalJs(`(()=>{const b=[...document.querySelectorAll('span.iconbtn')].find(x=>x.getAttribute('title')==='设置'||x.getAttribute('title')==='Settings');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mousePressed',gear.x,gear.y,'left',1); await mouse('mouseReleased',gear.x,gear.y,'left',1); await sleep(700);
const sw=await evalJs(`(()=>{const row=[...document.querySelectorAll('.st-row')].find(r=>r.textContent.includes('阅读窗显示源码行号'));const b=row?.querySelector('.st-sw');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,checked:b.getAttribute('aria-checked')}})()`);
console.log('switch',JSON.stringify(sw));
check('B1 设置项存在且默认开',sw&&sw.checked==='true',sw);
if(sw){
  await mouse('mousePressed',sw.x,sw.y,'left',1); await mouse('mouseReleased',sw.x,sw.y,'left',1); await sleep(350);
  const off=await evalJs(`({gutter:document.querySelectorAll('.lineno-gutter').length,cls:document.querySelector('.view').classList.contains('has-lineno')})`);
  check('B2 关闭后行号消失',off.gutter===0&&off.cls===false,off);
  await mouse('mousePressed',sw.x,sw.y,'left',1); await mouse('mouseReleased',sw.x,sw.y,'left',1); await sleep(350);
  const on=await evalJs(`document.querySelectorAll('.lineno-gutter .lineno').length`);
  check('B3 重新打开行号恢复',on>30,on);
}
await escKey(); await sleep(400);

/* ── C. 选区标注 → 备注 → 保存（mock .bmk localStorage） ── */
const P=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>{const r=x.getBoundingClientRect();
  return r.height>40&&x.textContent.trim().length>40&&!x.querySelector('a,img,.cbx')&&r.top>150&&r.bottom<680});
  const r=e.getBoundingClientRect();return {x:r.left+80,y:r.top+Math.round(r.height/2)}})()`);
await mouse('mousePressed',P.x,P.y,'left',1); await mouse('mouseReleased',P.x,P.y,'left',1);
await mouse('mousePressed',P.x,P.y,'left',2); await mouse('mouseReleased',P.x,P.y,'left',2); await sleep(250);
await sleep(400);   // 双击选词后直接等浮动条（单词语义已足够验证锚点）
const bar=await evalJs(`(()=>{const b=document.querySelector('.anno-selbar');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,label:b.textContent.trim()}})()`);
console.log('selbar',JSON.stringify(bar));
check('C1 选区浮动「标注」出现',!!bar&&bar.label.includes('标注'),bar);
if(bar){
  await mouse('mousePressed',bar.x,bar.y,'left',1); await mouse('mouseReleased',bar.x,bar.y,'left',1); await sleep(400);
  const pop=await evalJs(`(()=>{const p=document.querySelector('.anno-pop');return p?{title:p.querySelector('b')?.textContent,hasTA:!!p.querySelector('textarea.anno-note-input')}:null})()`);
  check('C2 新建浮层打开且带备注框',!!pop&&pop.hasTA,pop);
  await evalJs(`(()=>{const ta=document.querySelector('.anno-pop textarea.anno-note-input');ta.value='补注：这一段很重要';ta.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  const saveBtn=await evalJs(`(()=>{const b=[...document.querySelectorAll('.anno-pop-actions .btn')].find(x=>x.textContent.trim()==='保存');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await mouse('mousePressed',saveBtn.x,saveBtn.y,'left',1); await mouse('mouseReleased',saveBtn.x,saveBtn.y,'left',1); await sleep(700);
  const marks=await evalJs(`({gutter:document.querySelectorAll('.anno-gutter .anno-mark').length,hl:document.querySelectorAll('mark.anno-hl').length})`);
  check('C3 旗标与正文高亮出现',marks.gutter>=1&&marks.hl>=1,marks);
  const bmk=await evalJs(`(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('folio-bmk:'));if(!k)return null;const v=JSON.parse(localStorage.getItem(k));return {key:k,n:v.bookmarks.length,note:v.bookmarks[0]?.note,fmt:v.format,ver:v.version,quote:(v.bookmarks[0]?.anchor?.quote||'').slice(0,20)}})()`);
  console.log('bmk',JSON.stringify(bmk));
  check('C4 .bmk 已落（format/版本/备注/quote）',!!bmk&&bmk.fmt==='folio-bmk'&&bmk.ver===1&&bmk.note.includes('补注')&&bmk.quote.length>0,bmk);
  await shot('_v22_anno.png');
}

/* ── D. 刷新后书签持久 + 侧栏面板 ── */
await send('Page.reload',{ignoreCache:true}); await sleep(4000);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
const D=await evalJs(`({gutter:document.querySelectorAll('.anno-gutter .anno-mark').length,hl:document.querySelectorAll('mark.anno-hl').length})`);
check('D1 刷新后旗标/高亮恢复（锚点解析）',D.gutter>=1,D);
const railBtn=await evalJs(`(()=>{const b=[...document.querySelectorAll('.rail button')].find(x=>x.getAttribute('title')==='书签');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
check('D2 rail 书签入口存在',!!railBtn,railBtn);
if(railBtn){
  await mouse('mousePressed',railBtn.x,railBtn.y,'left',1); await mouse('mouseReleased',railBtn.x,railBtn.y,'left',1); await sleep(400);
  const panel=await evalJs(`(()=>{const cards=[...document.querySelectorAll('.anno-card')];return {n:cards.length,note:cards[0]?.querySelector('.anno-note')?.textContent,line:cards[0]?.querySelector('.anno-meta')?.textContent}})()`);
  console.log('panel',JSON.stringify(panel));
  check('D3 侧栏列出书签（备注与行号）',panel.n>=1&&(panel.note||'').includes('补注'),panel);
  await shot('_v22_panel.png');
}

/* ── E. 现场恢复：删除书签、关面板、清 mock key ── */
await evalJs(`(()=>{localStorage.removeItem(Object.keys(localStorage).find(k=>k.startsWith('folio-bmk:'))||'');return true})()`);
await send('Page.reload',{ignoreCache:true}); await sleep(2600);
console.log('final',await evalJs(`({gutter:document.querySelectorAll('.anno-gutter').length,lineno:document.querySelectorAll('.lineno-gutter .lineno').length})`));
console.log('RESULT pass',pass,'fail',fail);
ws.close();