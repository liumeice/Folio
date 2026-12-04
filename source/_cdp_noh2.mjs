/* 2026-12-01 验收：无标题多行段落 —— 标注行号按选择文本所在行（不取标题） */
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
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};
const escKey=async()=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});};

for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }

/* A. 既有书签（.mk 里 startLine=1，实际在第 7 行）：解析后旗标/卡片行号应为 7 */
const mark=await evalJs(`(()=>{const m=document.querySelector('.anno-mark');if(!m)return null;const r=m.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,top:Math.round(r.top)}})()`);
console.log('mark',JSON.stringify(mark));
check('A1 既有书签旗标出现',!!mark,mark);
// 第 7 行文本 "请移步其" 的可视行矩形
const line7=await evalJs(`(()=>{const p=document.querySelector('article p[data-line-start]');
  const w=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);let t;
  while((t=w.nextNode())){ if((t.nodeValue||'').includes('请移步其')) break; }
  if(!t)return null;const i=t.nodeValue.indexOf('请移步其');
  const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+4);
  const b=r.getBoundingClientRect();return {top:Math.round(b.top),cy:Math.round(b.top+b.height/2)}})()`);
console.log('line7',JSON.stringify(line7));
check('A2 旗标垂直对齐第 7 行（±18px）',mark&&line7&&Math.abs(mark.top+9-line7.cy)<=18,{mark,line7});
if(mark){
  await mouse('mouseMoved',mark.x,mark.y); await sleep(300);
  const tip=await evalJs(`(()=>{const t=document.querySelector('.anno-tip');if(!t)return null;return {line:t.querySelector('.anno-tip-line')?.textContent,sec:t.querySelector('.anno-tip-sec')?.textContent,note:t.querySelector('.anno-tip-note')?.textContent}})()`);
  console.log('tip',JSON.stringify(tip));
  check('A3 悬停卡行号=第 7 行（旧数据自愈，不按标题）',tip&&tip.line==='第 7 行',tip);
  await shot('_v24_tip_line7.png');
  await mouse('mouseMoved',mark.x-200,mark.y); await sleep(400);
}

/* B. 新建标注：选择第 6 行文本 → 弹窗行号应为第 6 行 */
const sel=await evalJs(`(()=>{const p=document.querySelector('article p[data-line-start]');
  const w=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);let t;
  while((t=w.nextNode())){ if((t.nodeValue||'').includes('恶意刷屏')) break; }
  if(!t)return {err:'not found'};const i=t.nodeValue.indexOf('恶意刷屏');
  const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+4);
  const s=getSelection();s.removeAllRanges();s.addRange(r);
  document.dispatchEvent(new Event('selectionchange'));
  return {quote:s.toString(),rect:(()=>{const b=r.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y}})()}})()`);
console.log('sel',JSON.stringify(sel));
await sleep(450);
const bar=await evalJs(`(()=>{const b=document.querySelector('.anno-selbar button');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
console.log('bar',JSON.stringify(bar));
check('B1 选区浮动条出现',!!bar,bar);
if(bar){
  await mouse('mousePressed',bar.x,bar.y,'left',1); await mouse('mouseReleased',bar.x,bar.y,'left',1); await sleep(450);
  const pop=await evalJs(`(()=>{const p=document.querySelector('.anno-pop');if(!p)return null;return {line:p.querySelector('.anno-pop-line')?.textContent,sec:p.querySelector('.anno-pop-sec')?.textContent,btns:[...p.querySelectorAll('.anno-pop-actions button')].map(b=>b.querySelector('use')?.getAttribute('href'))}})()`);
  console.log('pop',JSON.stringify(pop));
  check('B2 新建弹窗行号=第 6 行',pop&&pop.line==='第 6 行',pop);
  await shot('_v24_new_line6.png');
  // 取消（isNew 的关闭按钮）→ 撤回这条测试书签
  const x=await evalJs(`(()=>{const b=[...document.querySelectorAll('.anno-pop-actions button')].find(x=>x.querySelector('use')?.getAttribute('href')==='#i-x');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  if(x){ await mouse('mousePressed',x.x,x.y,'left',1); await mouse('mouseReleased',x.x,x.y,'left',1); await sleep(500); }
  check('B3 取消后测试书签撤回',await evalJs(`document.querySelectorAll('.anno-mark').length`)===1);
}

/* C. 刷新后仍按 .mk 的 quote 解析到第 7 行 */
await send('Page.reload',{ignoreCache:true}); await sleep(3500);
for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
const after=await evalJs(`(()=>{const m=document.querySelector('.anno-mark');if(!m)return null;return {top:parseFloat(m.style.top)}})()`);
check('C1 刷新后旗标仍在（书签持久）',!!after,after);
const gutter7=await evalJs(`(()=>{const ns=[...document.querySelectorAll('.lineno-gutter .lineno')];const x=ns.find(n=>n.textContent==='7');return x?{top:parseInt(x.style.top)}:null})()`);
// 两者同为滚动内容坐标：旗标中心 ≈ 行号行顶 + 行高一半
check('C2 旗标仍对齐第 7 行号位置',after&&gutter7&&Math.abs(after.top+9-gutter7.top)<=12,{after,gutter7});
console.log('RESULT pass',pass,'fail',fail);
ws.close();