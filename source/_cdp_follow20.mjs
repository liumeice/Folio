/* 复现：编辑窗把 [x] 改回 [ ] 后，预览阅读的勾选态是否跟随 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0;
function check(n,ok,d){ok?(pass++,console.log('PASS',n)):(fail++,console.log('FAIL',n,JSON.stringify(d??'')))}
const targets=await fetch('http://127.0.0.1:9335/json').then(r=>r.json());
const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const evalJs=async(expr,awaitP=false)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:awaitP});
  if(r.result.exceptionDetails)console.log('EVALERR',(r.result.exceptionDetails.exception?.description||'').split('\n')[0]);
  return r.result.result?.value;};
const mode=()=>evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`);
const cmDoc=()=>evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;return v?v.state.doc.toString():null})()`);
const articleTasks=()=>evalJs(`(()=>[...document.querySelectorAll('article li[data-task]')].map(li=>({aria:li.querySelector('.cbx')?.getAttribute('aria-checked'),done:li.classList.contains('done'),txt:li.textContent.trim().slice(0,18)})))()`);

await send('Page.reload',{ignoreCache:true}); await sleep(3800);
for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
/* 进编辑，合成含已勾选任务的文档 */
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(1100);
const origDoc=await cmDoc();
const SYNTH="# Demo\n\n- [x] checked one\n- [ ] unchecked two\n";
await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:${JSON.stringify(SYNTH)}},userEvent:'input'});return true})()`);
await sleep(350);
/* 1) 首次预览：应为 [x]=勾选、[ ]=未勾 */
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(650);
let T=await articleTasks();
console.log('preview1',JSON.stringify(T));
check('P1 预览初始勾选态正确',T.length===2&&T[0].aria==='true'&&T[1].aria==='false',T);
/* 2) 回编辑把 [x] 改成 [ ]（模拟用户改源码） */
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(700);
const editRes=await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;const s=v.state;
  const idx=s.doc.toString().indexOf('- [x] checked one');if(idx<0)return {err:'marker not found'};
  v.dispatch({changes:{from:idx+2,to:idx+5,insert:'[ ]'},userEvent:'input'});
  return {now:v.state.doc.toString().split(String.fromCharCode(10))[2]}})()`);
console.log('edit-flip',JSON.stringify(editRes));
check('E1 编辑器源码已改回 [ ]',(editRes.now||'').startsWith('- [ ] checked one'),editRes);
/* 3) 再切预览：勾选态应跟随变为未勾 */
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(700);
T=await articleTasks();
console.log('preview2',JSON.stringify(T));
check('P2 源码改动后预览勾选态跟随',T.length===2&&T[0].aria==='false',T);
/* 4) 变体：先在预览里点勾选（方案A直写草稿），再回编辑改回，再预览 */
await evalJs(`(()=>{const c=document.querySelector('article li[data-task] .cbx');const r=c.getBoundingClientRect();window.__cx=r.x+r.width/2;window.__cy=r.y+r.height/2;return true})()`);
await send('Input.dispatchMouseEvent',{type:'mousePressed',x:await evalJs(`window.__cx`),y:await evalJs(`window.__cy`),button:'left',clickCount:1});
await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:await evalJs(`window.__cx`),y:await evalJs(`window.__cy`),button:'left',clickCount:1});
await sleep(400);
T=await articleTasks();
check('P3 预览点勾选即时生效',T[0].aria==='true',T[0]);
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(700);
const e2=await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;const s=v.state;
  const idx=s.doc.toString().indexOf('- [x] checked one');if(idx<0)return {err:'nf',doc:s.doc.toString().slice(0,60)};
  v.dispatch({changes:{from:idx+2,to:idx+5,insert:'[ ]'},userEvent:'input'});
  return true})()`);
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(700);
T=await articleTasks();
console.log('preview3',JSON.stringify(T));
check('P4 方案A勾选后再改源码，预览继续跟随',T[0].aria==='false',T);
/* 现场恢复：还原原文档并保存 */
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(600);
await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:${JSON.stringify(origDoc ?? "")}}});return true})()`);
await sleep(300);
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2});
await send('Input.dispatchKeyEvent',{type:'keyUp',key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2});
await sleep(700);
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(400);
await send('Page.reload',{ignoreCache:true}); await sleep(2200);
console.log('final mode',await mode());
console.log('RESULT pass',pass,'fail',fail);
ws.close();