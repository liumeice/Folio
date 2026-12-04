/* C 单独复测：ol>li[5] 序号标记列右键 → 菜单行号 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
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
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
for(const idx of [2,5,8]){
  await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];es[${idx}].scrollIntoView({block:'center'});return true})()`);
  await sleep(450);
  const c2=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];const e=es[${idx}];const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:Math.round(r.x-14),y:Math.round(r.y+r.height/2)}})()`);
  await mouse('mouseMoved',c2.x,c2.y); await sleep(140);
  const pen=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');return {on:p.classList.contains('on'),line:p.dataset.line}})()`);
  await mouse('mousePressed',c2.x,c2.y,'right',1); await mouse('mouseReleased',c2.x,c2.y,'right',1); await sleep(300);
  const lbl=await evalJs(`document.querySelector('.reader-ctx .rc-hint')?.textContent`);
  console.log('idx',idx,'want',c2.line,'pen',JSON.stringify(pen),'menu',JSON.stringify(lbl),lbl===('第 '+(c2.line+1)+' 行')?'OK':'MISMATCH');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'}); await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'}); await sleep(200);
}
ws.close();
