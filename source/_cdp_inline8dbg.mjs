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
const ic=await evalJs(`(()=>{const b=[...document.querySelectorAll('span.iconbtn')].find(x=>x.querySelector('use')?.getAttribute('href')==='#i-sliders');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
console.log('iconbtn',JSON.stringify(ic));
if(ic){await mouse('mousePressed',ic.x,ic.y,'left',1); await mouse('mouseReleased',ic.x,ic.y,'left',1); await sleep(700);}
console.log('panel?',await evalJs(`(()=>({ov:!!document.querySelector('.overlay,.st-panel,.settings,[class*=set]'),classes:[...new Set([...document.querySelectorAll('body *')].slice(0,4000).map(e=>String(e.className).split(' ')[0]).filter(c=>c&&/st|set|panel|overlay/.test(c)))].slice(0,15)}))()`));
const dump=await evalJs(`(()=>{const sws=[...document.querySelectorAll('.st-sw')];return sws.map(s=>{const row=s.closest('.st-row')||s.parentElement?.parentElement;return {rowCls:String(row?.className||''),txt:(row?.textContent||'').slice(0,30),checked:s.getAttribute('aria-checked')}})})()`);
console.log('switches',JSON.stringify(dump,null,1));
ws.close();
