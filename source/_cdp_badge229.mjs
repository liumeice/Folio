/* 2026-12-01 诊断：同一段两条以上书签时右上角数字角标的颜色/几何 */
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
const mouse=async(type,x,y,button='none',cc=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount:cc});
const click=async(x,y)=>{await mouse('mouseMoved',x,y);await sleep(50);await mouse('mousePressed',x,y,'left',1);await mouse('mouseReleased',x,y,'left',1);};
const rclick=async(x,y)=>{await mouse('mouseMoved',x,y);await sleep(50);await mouse('mousePressed',x,y,'right',1);await mouse('mouseReleased',x,y,'right',1);};
const key=async(k,mods=0)=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:k==='Escape'?'Escape':'Enter',windowsVirtualKeyCode:k==='Escape'?27:13,modifiers:mods});await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:k==='Escape'?'Escape':'Enter',windowsVirtualKeyCode:k==='Escape'?27:13,modifiers:mods});};
const shot=async(n,clip)=>{const r=await send('Page.captureScreenshot',{format:'png',clip});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};

const allKeys=await evalJs(`Object.keys(localStorage).filter(k=>k.startsWith('folio-bmk:'))`);
for(const k of allKeys) await evalJs(`localStorage.removeItem(${JSON.stringify(k)})`);
await send('Page.reload',{ignoreCache:true}); await sleep(3200);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article p[data-line-start]')`)) break; await sleep(500); }

for (const word of ["Folio","Windows"]) {
  const s=await evalJs(`(()=>{const p=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.textContent.includes('Folio 是一款')&&x.getBoundingClientRect().height>0);
    const w=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);let t;while((t=w.nextNode())){if((t.nodeValue||'').includes(${JSON.stringify(word)}))break;}
    if(!t)return null;const i=t.nodeValue.indexOf(${JSON.stringify(word)});const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+${word.length});
    const sel=getSelection();sel.removeAllRanges();sel.addRange(r);const b=r.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  await rclick(s.x,s.y); await sleep(350);
  const mi=await evalJs(`(()=>{const b=document.querySelector('.reader-ctx [data-act=bookmark]');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await click(mi.x,mi.y); await sleep(450);
  await key('Enter',2); await sleep(450);
}
const info=await evalJs(`(()=>{const m=document.querySelector('.anno-mark');if(!m)return null;const b=m.querySelector('.anno-badge');
  const mr=m.getBoundingClientRect();const br=b?b.getBoundingClientRect():null;const cs=b?getComputedStyle(b):null;
  return {marks:document.querySelectorAll('.anno-mark').length,badgeText:b?.textContent||null,
    mark:{x:Math.round(mr.x),y:Math.round(mr.y),w:Math.round(mr.width),h:Math.round(mr.height)},
    badge:br?{x:Math.round(br.x),y:Math.round(br.y),w:Math.round(br.width),h:Math.round(br.height)}:null,
    badgeBg:cs?.backgroundColor,badgeColor:cs?.color,markClip:getComputedStyle(m).clipPath,
    theme:document.documentElement.dataset.theme}})()`);
console.log('badgeInfo',JSON.stringify(info));
const mr=await evalJs(`(()=>{const m=document.querySelector('.anno-mark');const r=m.getBoundingClientRect();return {x:r.x,y:r.y}})()`);
if(mr) await shot('_v229_badge.png',{x:mr.x-24,y:mr.y-20,width:80,height:70,scale:4});
ws.close();