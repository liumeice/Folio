const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const fs=await import('node:fs');
const MD=fs.readFileSync(process.env.HOME+'/Downloads/markdown样例.md','utf8');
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
console.log('state0',await evalJs(`({mode:document.querySelector('.seg button.on')?.textContent?.trim(),pencilExists:!!document.querySelector('.read-pencil')})`));
await evalJs(`(async()=>{const {mdToHtml}=await import('/src/lib/md.ts');
  document.querySelector('article').innerHTML=mdToHtml(${JSON.stringify(MD)});return true})()`,true);
await sleep(600);
const geom=await evalJs(`(()=>{const e=document.querySelector('article .footnotes li[data-line-start]');if(!e)return {gone:true};
  e.scrollIntoView({block:'center'});return {ok:true}})()`);
await sleep(500);
const P=await evalJs(`(()=>{const e=document.querySelector('article .footnotes li[data-line-start]');if(!e)return null;
  const r=e.getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),h:Math.round(r.height),start:e.dataset.lineStart}})()`);
console.log('geom',geom&&JSON.stringify(geom),'pos',JSON.stringify(P));
if(P){
  await mouse('mouseMoved',P.x+60,P.y+4); await sleep(250);
  const diag=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');
    const el=document.elementFromPoint(${P.x+60},${P.y+4});
    const cls=el?el.closest('[data-line-start]'):null;
    return {pencilExists:!!p,on:p?.classList.contains('on'),line:p?.dataset.line,
      elAt:el?el.tagName+'.'+String(el.className).split(' ')[0]:null,
      closestStart:cls?cls.dataset.lineStart:null,
      inArticle:cls?document.querySelector('article').contains(cls):null,
      mode:document.querySelector('.seg button.on')?.textContent?.trim()}})()`);
  console.log('after-move',JSON.stringify(diag));
}
ws.close();
