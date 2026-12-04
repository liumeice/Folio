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
const rows=await ev(`(()=>{const lis=[...document.querySelectorAll('article li[data-task]')];
  return lis.map((li,i)=>{const r=li.getBoundingClientRect();const cbx=li.querySelector('.cbx');
    const cr=cbx?cbx.getBoundingClientRect():null;const t=li.querySelector('.tline');const tr=t?t.getBoundingClientRect():null;
    return {i,cls:li.className,start:li.dataset.lineStart,h:Math.round(r.height),
      kids:[...li.children].map(c=>c.tagName+'.'+String(c.className).split(' ')[0]+(c.children.length?'['+[...c.children].map(g=>g.tagName+'.'+String(g.className).split(' ')[0]).join('|')+']':'')),
      cbxY:cr?Math.round(cr.y):null,tY:tr?Math.round(tr.y):null,
      head:li.textContent.trim().slice(0,16)}})})()`);
console.log(JSON.stringify(rows,null,1));
ws.close();