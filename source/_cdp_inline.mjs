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
await sleep(2500);
const p=await evalJs(`(()=>{const es=[...document.querySelectorAll('article [data-line-start]')].filter(e=>{const r=e.getBoundingClientRect();return r.top>150&&r.bottom<700&&r.height>10});const e=es[0];if(!e)return null;const r=e.getBoundingClientRect();return {tag:e.tagName,line:e.dataset.lineStart,x:r.x,y:r.y,w:r.width,h:r.height,text:e.textContent.slice(0,40)}})()`);
console.log('block',p);
await mouse('mouseMoved',p.x+60,p.y+12);
await sleep(250);
console.log('pencil',await evalJs(`(()=>{const p=document.querySelector('.read-pencil');return p?{on:p.classList.contains('on'),line:p.dataset.line,top:p.style.top,left:p.style.left}:null})()`));
await shot('_inline_hover.png');
// right click a visible list item
const li=await evalJs(`(()=>{const es=[...document.querySelectorAll('article li[data-line-start]')].filter(e=>{const r=e.getBoundingClientRect();return r.top>150&&r.bottom<700&&r.height>10});const e=es[0];if(!e)return null;const r=e.getBoundingClientRect();return {line:e.dataset.lineStart,x:r.x,y:r.y,w:r.width,h:r.height,text:e.textContent.slice(0,40)}})()`);
console.log('li',li);
if(li){
  await mouse('mouseMoved',li.x+40,li.y+10);
  await mouse('mousePressed',li.x+40,li.y+10,'right',1);
  await mouse('mouseReleased',li.x+40,li.y+10,'right',1);
  await sleep(250);
  console.log('menu',await evalJs(`(()=>{const m=document.querySelector('.reader-ctx');if(!m)return null;return {open:m.classList.contains('open'),label:m.querySelector('.mgrp')?.textContent,items:[...m.querySelectorAll('.mi .t')].map(x=>x.textContent)}})()`));
  await shot('_inline_menu.png');
  await evalJs(`document.querySelector('.reader-ctx .mi')?.click()`);
  await sleep(700);
  console.log('edit',await evalJs(`(()=>{const w=document.querySelector('.editor-wrap');return {editorVisible:w? !w.classList.contains('is-hidden'):false, mode:document.querySelector('.seg button.on')?.textContent?.trim(), toast:document.querySelector('.toast-zone')?.textContent?.trim(), active:document.querySelector('.cm-activeLine')?.textContent?.slice(0,40)}})()`));
  await shot('_inline_edit.png');
}
ws.close();
