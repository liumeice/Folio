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
// 阅读态
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(500);
console.log('mode', await evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`));
// 定位并悬停一个列表项
const li=await evalJs(`(()=>{const e=[...document.querySelectorAll('article li[data-line-start]')].find(x=>x.textContent.trim().length>4);if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {line:e.dataset.lineStart,x:r.x,y:r.y,w:r.width,h:r.height,text:e.textContent.trim().slice(0,30)}})()`);
await sleep(300);
const li2=await evalJs(`(()=>{const e=[...document.querySelectorAll('article li[data-line-start]')].find(x=>x.textContent.trim().length>4);const r=e.getBoundingClientRect();return {line:e.dataset.lineStart,x:r.x,y:r.y,w:r.width,h:r.height}})()`);
console.log('li',li2);
if(li2){await mouse('mouseMoved',li2.x+40,li2.y+10);await sleep(200);console.log('li pencil',await evalJs(`(()=>{const p=document.querySelector('.read-pencil');return {on:p.classList.contains('on'),line:p.dataset.line}})()`));}
// 表格行
const tr=await evalJs(`(()=>{const e=[...document.querySelectorAll('article tr[data-line-start]')].find(x=>x.textContent.trim().length>4);if(!e)return null;e.scrollIntoView({block:'center'});return true})()`);
await sleep(300);
const tr2=await evalJs(`(()=>{const e=[...document.querySelectorAll('article tr[data-line-start]')].find(x=>x.textContent.trim().length>4);const r=e.getBoundingClientRect();return {line:e.dataset.lineStart,x:r.x,y:r.y,w:r.width,h:r.height,text:e.textContent.trim().slice(0,30)}})()`);
console.log('tr',tr2);
if(tr2){await mouse('mouseMoved',tr2.x+40,tr2.y+8);await sleep(200);console.log('tr pencil',await evalJs(`(()=>{const p=document.querySelector('.read-pencil');return {on:p.classList.contains('on'),line:p.dataset.line}})()`));}
// 代码块逐行
const pre=await evalJs(`(()=>{const e=[...document.querySelectorAll('article pre[data-line-start]')].find(x=>x.textContent.includes('\n'));if(!e)return null;e.scrollIntoView({block:'center'});return true})()`);
await sleep(300);
const pre2=await evalJs(`(()=>{const e=[...document.querySelectorAll('article pre[data-line-start]')].find(x=>x.textContent.includes('\n'));const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return {line:Number(e.dataset.lineStart),end:Number(e.dataset.lineEnd),x:r.x,y:r.y,w:r.width,h:r.height,lh:parseFloat(cs.lineHeight)||20,pad:parseFloat(cs.paddingTop)||0,text:e.textContent.slice(0,60)}})()`);
console.log('pre',pre2);
if(pre2){
  for(const idx of [0,1,2]){
    const y=pre2.y+pre2.pad+idx*pre2.lh+Math.min(6,pre2.lh/2);
    await mouse('mouseMoved',pre2.x+60,y);await sleep(180);
    console.log('code line idx',idx,'pencil',await evalJs(`(()=>{const p=document.querySelector('.read-pencil');return {on:p.classList.contains('on'),line:p.dataset.line}})()`),'expect',pre2.line+idx);
  }
  await shot('_inline_code.png');
}
// 双击普通段落：保持阅读并选词
const dbl=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.textContent.trim().length>20&&!x.querySelector('a,img,.cbx'));e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+40,y:r.y+10}})()`);
await sleep(250);
if(dbl){await mouse('mousePressed',dbl.x,dbl.y,'left',1);await mouse('mouseReleased',dbl.x,dbl.y,'left',1);await mouse('mousePressed',dbl.x,dbl.y,'left',2);await mouse('mouseReleased',dbl.x,dbl.y,'left',2);await sleep(250);console.log('dblclick',await evalJs(`({mode:document.querySelector('.seg button.on')?.textContent?.trim(),sel:window.getSelection()?.toString()?.slice(0,30)})`));}
ws.close();
