/* 任务项双修验证：长文本项不再掉行 + 铅笔与文本行居中（tline 探测） */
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
await send('Page.reload',{ignoreCache:true}); await sleep(3800);
for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
const inj=await evalJs(`(async()=>{const {mdToHtml}=await import('/src/lib/md.ts');
  document.querySelector('article').innerHTML=mdToHtml(${JSON.stringify(MD)});
  const lis=[...document.querySelectorAll('article li[data-task]')];
  const li=lis[2];li.scrollIntoView({block:'center'});
  return {n:lis.length}})()`,true);
console.log('inject',JSON.stringify(inj));
await sleep(500);
/* A. 长文本任务项：勾选框与文字同一行（li 高度=两行文本高） */
const A=await evalJs(`(()=>{const li=[...document.querySelectorAll('article li[data-task]')][2];
  const r=li.getBoundingClientRect(),c=li.querySelector('.cbx').getBoundingClientRect(),t=li.querySelector('.tline').getBoundingClientRect();
  return {liH:Math.round(r.height),cbxY:Math.round(c.y),tY:Math.round(t.y),tH:Math.round(t.height),delta:Math.abs(c.top-t.top)}})()`);
console.log('A',JSON.stringify(A));
check('A1 长文本项勾选框与文字同行',A.delta<8&&A.liH<80,A);
/* B. 铅笔与文本行居中（gutter x=li 左缘外 30，y=文本行中心） */
const B=await evalJs(`(()=>{const li=[...document.querySelectorAll('article li[data-task]')][2];
  const lr=li.getBoundingClientRect(),t=li.querySelector('.tline').getBoundingClientRect();
  const lines=t.height>34?2:1;const lh=t.height/lines;
  return {gx:Math.round(lr.left)-30,gy:Math.round(t.top+lh/2),tTop:Math.round(t.top),lh:Math.round(lh)}})()`);
await mouse('mouseMoved',B.gx,B.gy); await sleep(220);
const penc=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');if(!p||!p.classList.contains('on'))return null;
  const pr=p.getBoundingClientRect();const li=[...document.querySelectorAll('article li[data-task]')][2];
  const t=li.querySelector('.tline').getBoundingClientRect();const lines=t.height>34?2:1;const lh=t.height/lines;
  return {pencilCenter:Math.round(pr.top+pr.height/2),firstLineCenter:Math.round(t.top+lh/2),line:p.dataset.line}})()`);
console.log('B',JSON.stringify(B),JSON.stringify(penc));
check('B1 铅笔中心≈任务文本首行中心（±4px）',penc&&Math.abs(penc.pencilCenter-penc.firstLineCenter)<=4,penc);
await send('Page.reload',{ignoreCache:true}); await sleep(2500);
console.log('RESULT pass',pass,'fail',fail);
ws.close();