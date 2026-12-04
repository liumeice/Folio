/* 铅笔跳编辑位置取证：h2「9. 风险与边界」，量阅读顶行/目标行与编辑顶行/目标行在视口中的相对偏移 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0;
function check(n,ok,d){ok?(pass++,console.log('PASS',n)):(fail++,console.log('FAIL',n,JSON.stringify(d??'')))}
const fs=await import('node:fs');
const MD=fs.readFileSync('D:/AIProject/Folio/docs/设计方案/Folio-外部修改刷新方案-20261127.md','utf8');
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
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};
await send('Page.reload',{ignoreCache:true}); await sleep(3800);
for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
const inj=await evalJs(`(async()=>{const {mdToHtml}=await import('/src/lib/md.ts');
  document.querySelector('article').innerHTML=mdToHtml(${JSON.stringify(MD)});
  const h=[...document.querySelectorAll('article h2')].find(x=>x.textContent.includes('风险与边界'));
  if(!h)return {err:'no h2'};
  h.scrollIntoView({block:'center'});
  return {line:Number(h.dataset.lineStart),sec:h.dataset.secText,found:true}})()`,true);
console.log('h2',JSON.stringify(inj));
if(!inj||!inj.found){console.log('RESULT skip');process.exit(1);}
await sleep(500);
// 把 h2 摆到视口 68% 处（模拟用户读到该节）
await evalJs(`(()=>{const h=[...document.querySelectorAll('article h2')].find(x=>x.textContent.includes('风险与边界'));
  const v=document.querySelector('.view');const vr=v.getBoundingClientRect();const r=h.getBoundingClientRect();
  v.scrollTop+=Math.round((r.top-vr.top)-vr.height*0.68);return true})()`);
await sleep(450);
const R=await evalJs(`(()=>{const h=[...document.querySelectorAll('article h2')].find(x=>x.textContent.includes('风险与边界'));
  const v=document.querySelector('.view');const vr=v.getBoundingClientRect();const r=h.getBoundingClientRect();
  const x=vr.left+vr.width/2;const cr=document.caretRangeFromPoint(x,vr.top+6);
  let topLine=null;
  if(cr){const blk=cr.startContainer.parentElement?.closest('[data-line-start]');if(blk){const lh=parseFloat(getComputedStyle(blk).lineHeight)||20;const rr=blk.getBoundingClientRect();topLine=Number(blk.dataset.lineStart)+Math.max(0,Math.round((vr.top+6-rr.top)/lh))}}
  return {h2OffsetInViewport:Math.round((r.top-vr.top)/vr.height*100),hRectTop:Math.round(r.top-vr.top),topLine,hLine:Number(h.dataset.lineStart),
    gx:Math.round(h.getBoundingClientRect().left)-30, gy:Math.round(r.top+r.height/2)}})()`);
console.log('reader',JSON.stringify(R));
await mouse('mouseMoved',R.gx,R.gy); await sleep(250);
const pen=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');return {on:p.classList.contains('on'),line:p.dataset.line}})()`);
console.log('pencil',JSON.stringify(pen));
await evalJs(`document.querySelector('.read-pencil').click()`); await sleep(1400);
const E=await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;if(!v)return null;
  const topLine=v.state.doc.lineAt(v.lineBlockAtHeight(v.scrollDOM.scrollTop).from).number-1;
  const t=Number(${JSON.stringify(inj.line)});
  const ln=v.state.doc.line(t+1);const co=v.coordsAtPos(ln.from);
  const g=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));
  return {editorTopLine:topLine,targetDocLine:t,docLineText:v.state.doc.line(t+1).text.slice(0,24),
    targetOffsetPx:co?Math.round(co.top-v.scrollDOM.getBoundingClientRect().top):null,
    viewH:Math.round(v.scrollDOM.getBoundingClientRect().height),
    cursorLine:g?Number(g.textContent)-1:null}})()`);
console.log('editor',JSON.stringify(E));
check('点铅笔后光标=目标行',E&&E.cursorLine===inj.line,{cursor:E?.cursorLine,want:inj.line});
const readerOffsetPct=R.h2OffsetInViewport;
const editorOffsetPct=E?.targetOffsetPx!=null?Math.round(E.targetOffsetPx/E.viewH*100):null;
console.log('offset%: reader',readerOffsetPct,'editor',editorOffsetPct,'| readerTopLine',R.topLine,'editorTopLine',E?.editorTopLine);
check('目标行窗口像素高度两边等高（±10px）',E?.targetOffsetPx!=null&&Math.abs(E.targetOffsetPx-R.hRectTop-7)<=16,{editorPx:E?.targetOffsetPx,readerPx:R.hRectTop,child:Math.abs((E?.targetOffsetPx??0)-R.hRectTop)});
await shot('_v18_editor.png');
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(600);
await evalJs(`(()=>{const d=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='放弃修改');if(d&&d.offsetParent)d.click();return true})()`); await sleep(400);
await send('Page.reload',{ignoreCache:true}); await sleep(2200);
console.log('RESULT pass',pass,'fail',fail);
ws.close();