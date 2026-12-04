const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const targets=await fetch('http://127.0.0.1:9335/json').then(r=>r.json());
const ws=new WebSocket(targets[0].webSocketDebuggerUrl);
let id=0; const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id) pending.get(m.id)?.(m);};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const evalJs=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true});return r.result.result?.value;};
const mouse=async(type,x,y,button='none',clickCount=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount});
const shot=async(name)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(name,Buffer.from(r.result.data,'base64'));};
// 1) 编辑态输入 XYZ（草稿 + 历史）
await send('Input.insertText',{text:'XYZ'});
await sleep(200);
console.log('typed', await evalJs(`({dirty:document.querySelector('.dirtydot')?.checkVisibility?.() ?? null, undoDisabled:document.querySelector('.editor-bar .hbtn')?.disabled, content:document.querySelector('.cm-content')?.textContent?.slice(0,30)})`));
// 2) 点击阅读 -> 预览
await evalJs(`document.querySelector('.seg button')?.click()`);
await sleep(500);
console.log('preview mode', await evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`));
// 3) 找一个可见标题/段落，悬停后点铅笔
const b=await evalJs(`(()=>{const es=[...document.querySelectorAll('article [data-line-start]')].filter(e=>{const r=e.getBoundingClientRect();return r.top>200&&r.bottom<700&&r.height>10});const e=es[1]||es[0];if(!e)return null;const r=e.getBoundingClientRect();return {tag:e.tagName,line:e.dataset.lineStart,x:r.x,y:r.y,w:r.width,h:r.height,text:e.textContent.slice(0,30)}})()`);
console.log('preview block', b);
await mouse('mouseMoved',b.x+50,b.y+12); await sleep(200);
const pen=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');const r=p.getBoundingClientRect();return {on:p.classList.contains('on'),line:p.dataset.line,x:r.x+r.width/2,y:r.y+r.height/2}})()`);
console.log('preview pencil', pen);
await mouse('mousePressed',pen.x,pen.y,'left',1); await mouse('mouseReleased',pen.x,pen.y,'left',1); await sleep(900);
console.log('resumed', await evalJs(`(()=>{const w=document.querySelector('.editor-wrap');return {editor:w? !w.classList.contains('is-hidden'):false, mode:document.querySelector('.seg button.on')?.textContent?.trim(), toast:document.querySelector('.toast-zone')?.textContent?.trim(), hasXYZ:document.querySelector('.cm-content')?.textContent?.includes('XYZ'), active:document.querySelector('.cm-activeLine')?.textContent?.slice(0,50), activeLine:[...document.querySelectorAll('.cm-gutterElement')].find(g=>g.classList?.contains('cm-activeLineGutter'))?.textContent}})()`));
await shot('_inline_resume.png');
ws.close();
