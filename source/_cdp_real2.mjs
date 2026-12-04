const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const targets=await fetch('http://127.0.0.1:9223/json').then(r=>r.json());
const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const ev=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true});
  if(r.result.exceptionDetails)console.log('ERR',(r.result.exceptionDetails.exception?.description||'').split('\n')[0]);
  return r.result.result?.value;};
const rects=await ev(`(()=>{const li=[...document.querySelectorAll('article li[data-task]')][0];
  if(!li)return null;li.scrollIntoView({block:'center'});
  const lr=li.getBoundingClientRect(),cr=li.querySelector('.cbx').getBoundingClientRect(),tr=li.querySelector('.tline').getBoundingClientRect();
  const tlCs=getComputedStyle(li.querySelector('.tline'));
  return {li:{x:Math.round(lr.x),y:Math.round(lr.y),w:Math.round(lr.width),h:Math.round(lr.height)},
    cbx:{x:Math.round(cr.x),y:Math.round(cr.y),w:Math.round(cr.width),h:Math.round(cr.height)},
    tline:{x:Math.round(tr.x),y:Math.round(tr.y),w:Math.round(tr.width),h:Math.round(tr.height)},
    tlineFlex:tlCs.flex,tlineMinW:tlCs.minWidth,text:li.textContent.slice(0,24)}})()`);
console.log(JSON.stringify(rects,null,1));
await sleep(400);
const shot=await send('Page.captureScreenshot',{format:'png'});
const fs=await import('node:fs');fs.writeFileSync('_real_now.png',Buffer.from(shot.result.data,'base64'));
ws.close();