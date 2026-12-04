const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const targets=await fetch('http://127.0.0.1:9335/json').then(r=>r.json());
const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const evalJs=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true});
  if(r.result.exceptionDetails)console.log('ERR',(r.result.exceptionDetails.exception?.description||'').split('\n')[0]);
  return r.result.result?.value;};
const mouse=async(type,x,y,button='none',cc=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount:cc});
const g=await evalJs(`(()=>{const ar=document.querySelector('article');const vr=document.querySelector('.view').getBoundingClientRect();const cs=getComputedStyle(ar);
  const pad=parseFloat(cs.paddingLeft)||0; const x=ar.getBoundingClientRect().left+Math.max(2,pad-30);
  return {x,vtop:Math.round(vr.top+60),vbot:Math.round(vr.bottom-60),pad,arLeft:Math.round(ar.getBoundingClientRect().left)}})()`);
console.log('geom',JSON.stringify(g));
for(let y=g.vtop;y<=g.vbot;y+=80){
  await mouse('mouseMoved',g.x,y); await sleep(140);
  const row=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');
    const cr=document.caretRangeFromPoint(${g.x},${y});
    const crRect=cr?cr.getBoundingClientRect():null;
    const elAt=document.elementFromPoint(${g.x},${y});
    const cblk=cr&&cr.startContainer.parentElement?cr.startContainer.parentElement.closest('[data-line-start]'):null;
    return {top:p.style.top,line:p.dataset.line,on:p.classList.contains('on'),
      caret:cblk?cblk.tagName+':'+cblk.dataset.lineStart:null,
      caretTop:crRect?Math.round(crRect.top):null,
      hit:elAt?elAt.tagName+'.'+String(elAt.className||'').split(' ')[0]:'null'})()`);
  console.log('y='+y,JSON.stringify(row));
}
ws.close();
