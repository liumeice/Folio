/* 2026-12-01 验收：编辑窗折叠图标（日型/田型）、已折叠胶囊 */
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

if (!(await evalJs(`!!document.querySelector('.cm-editor')`))) {
  const btn=await evalJs(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='编辑');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  if(btn){await sleep(300);await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:btn.x,y:btn.y});await send('Input.dispatchMouseEvent',{type:'mousePressed',x:btn.x,y:btn.y,button:'left',clickCount:1});await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:btn.x,y:btn.y,button:'left',clickCount:1});await sleep(1800);}
}
const geo=await evalJs(`(()=>{const icons=[...document.querySelectorAll('.cm-foldGutter .cm-foldIcon')].filter(x=>x.getBoundingClientRect().height>0&&getComputedStyle(x).visibility!=='hidden');const first=icons[0];if(!first)return null;const r=first.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,cls:first.className,title:first.title,n:icons.length,paths:[...first.querySelectorAll('path')].map(p=>p.getAttribute('d'))}})()`);
console.log('icon',JSON.stringify(geo));
if(geo){
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:geo.x-30,y:geo.y});await sleep(80);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:geo.x,y:geo.y});await sleep(200);
  console.log('hover',JSON.stringify(await evalJs(`(()=>{const el=document.elementFromPoint(${geo.x},${geo.y});const icon=el?.closest('.cm-foldIcon');return {at:el?.className,opacity:icon?getComputedStyle(icon).opacity:null}})()`)));
  await send('Input.dispatchMouseEvent',{type:'mousePressed',x:geo.x,y:geo.y,button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:geo.x,y:geo.y,button:'left',clickCount:1});
  await sleep(700);
  const after=await evalJs(`(()=>{const icons=[...document.querySelectorAll('.cm-foldGutter .cm-foldIcon')].filter(x=>x.getBoundingClientRect().height>0&&getComputedStyle(x).visibility!=='hidden');const ph=document.querySelector('.cm-foldPlaceholder');const pr=ph?ph.getBoundingClientRect():null;const cs=ph?getComputedStyle(ph):null;const icon=icons[0];return {phText:ph?.textContent,phTitle:ph?.title,phRect:pr?{x:Math.round(pr.x),y:Math.round(pr.y),w:Math.round(pr.width),h:Math.round(pr.height)}:null,phStyle:cs?{bg:cs.backgroundColor,border:cs.borderTopWidth,color:cs.color,radius:cs.borderTopLeftRadius,font:cs.fontFamily,fs:cs.fontSize}:null,iconCls:icon?.className,iconTitle:icon?.title,iconPaths:icon?[...icon.querySelectorAll('path')].map(x=>x.getAttribute('d')):null,lines:document.querySelectorAll('.cm-line').length}})()`);
  console.log('after',JSON.stringify(after,null,1));
  const shot=await send('Page.captureScreenshot',{format:'png',clip:{x:300,y:120,width:560,height:170,scale:2}});const fs=await import('node:fs');fs.writeFileSync('_v232_fold_collapsed.png',Buffer.from(shot.result.data,'base64'));
}
ws.close();