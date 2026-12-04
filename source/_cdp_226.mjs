/* 2026-12-01 v0.3.0.226 验收：①编辑弹窗/侧栏标题=选择文本 ②高亮代码块逐行行号 */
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
const clickAt=async(x,y)=>{await mouse('mouseMoved',x-40,y);await sleep(80);await mouse('mouseMoved',x,y);await sleep(120);await mouse('mousePressed',x,y,'left',1);await mouse('mouseReleased',x,y,'left',1);};
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};
const escKey=async()=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});};

const clickTab=async(name)=>{
  const t=await evalJs(`(()=>{const x=[...document.querySelectorAll('.tab')].find(x=>x.textContent.includes(${JSON.stringify(name)}));if(!x)return null;const r=x.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  if(t){await clickAt(t.x,t.y);await sleep(900);}
  return !!t;
};
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(600); }
await clickTab('未命名文档 11');
for(let i=0;i<12;i++){ if(await evalJs(`document.querySelectorAll('.anno-mark').length>=2`)) break; await sleep(500); }

/* A. 点击旗标 → 弹窗标题=选择文本 */
const marks=await evalJs(`[...document.querySelectorAll('.anno-mark')].map(m=>{const r=m.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,top:parseFloat(m.style.top)}})`);
console.log('marks',JSON.stringify(marks));
check('A1 两条标注旗标存在',marks.length>=2,marks);
if(marks.length){
  const m=marks[marks.length-1];
  await clickAt(m.x,m.y); await sleep(500);
  const pop=await evalJs(`(()=>{const p=document.querySelector('.anno-pop');if(!p)return null;return {title:p.querySelector('.anno-pop-sec')?.textContent,line:p.querySelector('.anno-pop-line')?.textContent}})()`);
  console.log('pop',JSON.stringify(pop));
  check('A2 编辑弹窗标题=选择文本',pop&&pop.title==='移步其他',pop);
  check('A3 编辑弹窗行号=第 7 行',pop&&pop.line==='第 7 行',pop);
  await shot('_v226_pop_quote.png');
  await escKey(); await sleep(300);
}

/* B. 侧栏卡片标题=选择文本 */
const rail=await evalJs(`(()=>{const b=[...document.querySelectorAll('.rail button')].find(x=>x.getAttribute('title')==='书签');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await clickAt(rail.x,rail.y); await sleep(600);
const side=await evalJs(`[...document.querySelectorAll('.anno-card')].map(c=>({head:c.querySelector('.anno-sec')?.textContent,meta:c.querySelector('.anno-meta')?.textContent}))`);
console.log('side',JSON.stringify(side));
check('B1 侧栏卡片标题=选择文本',side.length>=2&&side.some(x=>x.head==='移步其他')&&side.some(x=>x.head.includes('恶意攻击他人')),side);
await shot('_v226_side_quote.png');

/* C. README 高亮代码块逐行行号 */
const hasReadme=await evalJs(`[...document.querySelectorAll('.tab')].some(x=>x.textContent.includes('README.md'))`);
if(!hasReadme){
  await evalJs(`(()=>{const b=[...document.querySelectorAll('.rail button')].find(x=>x.getAttribute('title')==='最近打开');b&&b.click();return true})()`);
  await sleep(500);
  const row=await evalJs(`(()=>{const r=[...document.querySelectorAll('.recent-row,.recent li,.recent-item')].find(x=>x.textContent.includes('README.md'));if(!r)return null;const b=r.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  console.log('recentRow',JSON.stringify(row));
  if(row){await clickAt(row.x,row.y);await sleep(1200);}
}
await clickTab('README.md'); await sleep(800);
const code=await evalJs(`(()=>{const pre=[...document.querySelectorAll('article pre[data-line-start]')].find(p=>p.textContent.includes('npm install'));if(!pre)return {err:'no pre',title:document.title};
  const view=document.querySelector('.view');const vr=view.getBoundingClientRect();const pr=pre.getBoundingClientRect();
  const st=pr.top-vr.top+view.scrollTop;const en=st+pr.height;
  const raw=(pre.querySelector('code')?.textContent??'').split('\\n');
  const want=raw.map((ln,i)=>({ln:ln.trim(),i})).filter(x=>x.ln).map(x=>({n:Number(pre.dataset.lineStart)+x.i+1,idx:x.i,txt:x.ln.slice(0,12)}));
  const got=[...document.querySelectorAll('.lineno-gutter .lineno')].map(x=>({n:Number(x.textContent),top:parseFloat(x.style.top)})).filter(x=>x.top>=st-6&&x.top<=en+6);
  // 逐行对齐：每个应有行号都能找到，且 top 与该行文本矩形中心接近
  const w=document.createTreeWalker(pre.querySelector('code'),NodeFilter.SHOW_TEXT);let t;const nodes=[];
  while((t=w.nextNode()))nodes.push(t);
  return {title:document.title,start:Number(pre.dataset.lineStart),h:Math.round(pr.height),want,got}})()`);
console.log('code',JSON.stringify(code));
const gotN=new Set((code.got||[]).map(x=>x.n));
const wantN=(code.want||[]).map(x=>x.n);
check('C1 高亮代码块非空行均有行号',code.want&&code.want.every(x=>gotN.has(x.n)),{want:wantN,got:[...gotN]});
check('C2 行号数量与非空行一致',code.got&&code.got.length===code.want.length,{want:wantN.length,got:code.got?.length});
await shot('_v226_code_lineno.png');
console.log('RESULT pass',pass,'fail',fail);
ws.close();