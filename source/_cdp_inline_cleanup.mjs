/* 清理探针残留：编辑 mock guide.md 删除 XYZ / 第二段草稿，保存后退回阅读。 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const targets=await fetch('http://127.0.0.1:9335/json').then(r=>r.json());
const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const evalJs=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true});if(r.result.exceptionDetails)console.log('ERR',(r.result.exceptionDetails.exception?.description||'').split('\n')[0]);return r.result.result?.value;};
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(1300);
const pats=['XYZ草稿标记','第二段草稿','XYZ'];
const cleaned=await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;if(!v)return {err:'no view'};
  let d=v.state.doc.toString();const ps=${JSON.stringify(pats)};
  for(const pat of ps){let i=d.indexOf(pat);let guard=0;while(i>-1&&guard++<20){v.dispatch({changes:{from:i,to:i+pat.length}});d=v.state.doc.toString();i=d.indexOf(pat);}}
  return {hasXYZ:d.includes('XYZ'),has2:d.includes('第二段草稿')}})()`);
console.log('cleaned',JSON.stringify(cleaned));
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2});
await send('Input.dispatchKeyEvent',{type:'keyUp',key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2}); await sleep(900);
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(600);
console.log('final',{mode:await evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`),
  ctx:await evalJs(`document.querySelectorAll('.reader-ctx').length`),
  pencilOn:await evalJs(`document.querySelector('.read-pencil')?.classList.contains('on')`),
  sel:await evalJs(`window.getSelection()?.toString()||''`)});
ws.close();
