/* 缺陷流程验证：渲染过任务文档后，编辑源码 [x]→[ ] 并保存，再切预览——勾选态必须跟随；
 * 同时回归勾选快路径（点勾选不整篇重建 DOM）。 */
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
const mouse=async(type,x,y,button='none',cc=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount:cc});
const mode=()=>evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`);
const cmDoc=()=>evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;return v?v.state.doc.toString():null})()`);
const aria=()=>evalJs(`(()=>[...document.querySelectorAll('article li[data-task]')].map(li=>li.querySelector('.cbx')?.getAttribute('aria-checked')))()`);
const save=async()=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2});await sleep(800);};

await send('Page.reload',{ignoreCache:true}); await sleep(3800);
for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(1100);
const origDoc=await cmDoc();
const SYNTH="# Demo"+String.fromCharCode(10)+String.fromCharCode(10)+"- [x] checked one"+String.fromCharCode(10)+"- [ ] unchecked two"+String.fromCharCode(10);
await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:${JSON.stringify(SYNTH)}},userEvent:'input'});return true})()`);
await sleep(250); await save();
/* a) 进预览渲染任务文档 */
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(700);
check('R1 预览渲染 [x] 勾选',(await aria())[0]==='true',await aria());
/* b) 编辑仅把 [x] 改 [ ] 并保存（留在编辑） */
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(700);
await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;const idx=v.state.doc.toString().indexOf('- [x]');v.dispatch({changes:{from:idx+2,to:idx+5,insert:'[ ]'},userEvent:'input'});return true})()`);
await sleep(250); await save();
/* c) 切预览：必须跟随为未勾选 */
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(750);
const A=await aria();
check('R2 编辑保存后切预览勾选态跟随',A[0]==='false',A);
/* d) 快路径回归：在阅读里点勾选，文章 DOM 不应整篇重建 */
const domMark=await evalJs(`(()=>{const first=document.querySelector('article li[data-task]');if(!first)return null;first.__probe=1;return true})()`);
const cbox=await evalJs(`(()=>{const c=document.querySelector('article li[data-task] .cbx');c.scrollIntoView({block:'center'});const r=c.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mousePressed',cbox.x,cbox.y,'left',1); await mouse('mouseReleased',cbox.x,cbox.y,'left',1); await sleep(400);
const P=await evalJs(`(()=>{const first=document.querySelector('article li[data-task]');return {markKept:first&&first.__probe===1,aria:first?.querySelector('.cbx')?.getAttribute('aria-checked')}})()`);
check('R3 勾选快路径：DOM 就地更新不重建',P.markKept===true&&P.aria==='true',P);
/* 现场恢复 */
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(600);
await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:${JSON.stringify(origDoc ?? "")}},userEvent:'input'});return true})()`);
await sleep(200); await save();
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(400);
await send('Page.reload',{ignoreCache:true}); await sleep(2200);
console.log('final mode',await mode());
console.log('RESULT pass',pass,'fail',fail);
ws.close();