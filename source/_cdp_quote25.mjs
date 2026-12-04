/* 2026-12-01 验收：悬停卡/编辑弹窗/侧栏标题显示选择文本（替代章节名） */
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

/* 确保切到示例文档页签（会话恢复可能把别的页签置前） */
const tab=await evalJs(`(()=>{const t=[...document.querySelectorAll('.tab')].find(x=>x.textContent.includes('未命名文档 11'));if(!t)return null;const r=t.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
if(tab){
  await mouse('mousePressed',tab.x,tab.y,'left',1); await mouse('mouseReleased',tab.x,tab.y,'left',1);
  await sleep(900);
}
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('.anno-mark')`)) break; await sleep(700); }

const mark=await evalJs(`(()=>{const m=document.querySelector('.anno-mark');if(!m)return null;const r=m.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
check('A1 书签旗标存在',!!mark,mark);
await mouse('mouseMoved',mark.x,mark.y); await sleep(350);
const tip=await evalJs(`(()=>{const t=document.querySelector('.anno-tip');if(!t)return null;return {quote:t.querySelector('.anno-tip-sec')?.textContent,line:t.querySelector('.anno-tip-line')?.textContent,note:t.querySelector('.anno-tip-note')?.textContent}})()`);
console.log('tip',JSON.stringify(tip));
check('A2 悬停卡标题=选择文本（非章节名）',tip&&tip.quote==='请移步其',tip);
check('A3 悬停卡行号保持第 7 行',tip&&tip.line==='第 7 行',tip);
await shot('_v25_tip_quote.png');

/* 点击悬停卡 → 编辑弹窗标题 */
const tp=await evalJs(`(()=>{const t=document.querySelector('.anno-tip');const r=t.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mousePressed',tp.x,tp.y,'left',1); await mouse('mouseReleased',tp.x,tp.y,'left',1); await sleep(450);
const pop=await evalJs(`(()=>{const p=document.querySelector('.anno-pop');if(!p)return null;return {title:p.querySelector('.anno-pop-sec')?.textContent,line:p.querySelector('.anno-pop-line')?.textContent,hasQuoteInBody:!!p.querySelector('.anno-pop-block')}})()`);
console.log('pop',JSON.stringify(pop));
check('B1 编辑弹窗标题=选择文本',pop&&pop.title==='请移步其',pop);
check('B2 编辑弹窗行号=第 7 行',pop&&pop.line==='第 7 行',pop);
await shot('_v25_pop_quote.png');
await escKey(); await sleep(300);

/* 侧栏书签卡片标题 */
await evalJs(`(()=>{const b=[...document.querySelectorAll('.rail button')].find(x=>x.getAttribute('title')==='书签');b&&b.click();return true})()`); await sleep(500);
const side=await evalJs(`(()=>{const c=document.querySelector('.anno-card');if(!c)return null;return {head:c.querySelector('.anno-sec')?.textContent,meta:c.querySelector('.anno-meta')?.textContent,note:c.querySelector('.anno-note')?.textContent}})()`);
console.log('side',JSON.stringify(side));
check('C1 侧栏卡片标题=选择文本',side&&side.head==='请移步其',side);
await shot('_v25_side_quote.png');
console.log('RESULT pass',pass,'fail',fail);
ws.close();