/* 折叠补充验收：展开恢复、局部折叠行数、点胶囊展开 */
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
const clickAt=async(x,y)=>{await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x-25,y});await sleep(60);await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await sleep(100);await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});};
const iconAt=async(idx)=>evalJs(`(()=>{const icons=[...document.querySelectorAll('.cm-foldGutter .cm-foldIcon')].filter(x=>x.getBoundingClientRect().height>0&&getComputedStyle(x).visibility!=='hidden');const el=icons[${idx}];if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,cls:el.className}})()`);

// 先展开当前整篇折叠
if (await evalJs(`!!document.querySelector('.cm-foldPlaceholder')`)) {
  const i0=await iconAt(0);
  if(i0) await clickAt(i0.x,i0.y);
  await sleep(500);
}
console.log('unfolded',JSON.stringify(await evalJs(`({ph:!!document.querySelector('.cm-foldPlaceholder'),lines:document.querySelectorAll('.cm-line').length})`)));

// 折叠第 7 行附近的可折叠块（取第二个可见图标）
const i1=await iconAt(1);
console.log('icon1',JSON.stringify(i1));
if(i1){
  await clickAt(i1.x,i1.y); await sleep(600);
  const ph=await evalJs(`(()=>{const p=document.querySelector('.cm-foldPlaceholder');const i=[...document.querySelectorAll('.cm-foldGutter .cm-foldIcon')].filter(x=>x.getBoundingClientRect().height>0&&getComputedStyle(x).visibility!=='hidden')[0];return {text:p?.textContent,ph:!!p,iconCls:i?.className,iconPaths:i?[...i.querySelectorAll('path')].map(x=>x.getAttribute('d')):null}})()`);
  console.log('folded7',JSON.stringify(ph));
  // 点击胶囊展开
  const pr=await evalJs(`(()=>{const p=document.querySelector('.cm-foldPlaceholder');if(!p)return null;const r=p.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  if(pr){await clickAt(pr.x,pr.y);await sleep(500);}
  console.log('afterPillClick',JSON.stringify(await evalJs(`({ph:!!document.querySelector('.cm-foldPlaceholder'),iconCls:[...document.querySelectorAll('.cm-foldGutter .cm-foldIcon')].filter(x=>x.getBoundingClientRect().height>0&&getComputedStyle(x).visibility!=='hidden')[0]?.className})`)));
}
ws.close();