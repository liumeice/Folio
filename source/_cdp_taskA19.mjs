/* 方案A验收：预览阅读点勾选直写编辑器草稿（一步撤销、脏点、Ctrl+S 落盘、无 toast） */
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

await send('Page.reload',{ignoreCache:true}); await sleep(3800);
for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
const ORIG=await cmDoc().catch(()=>null);   // 编辑态未挂载时为空
/* 1. 进编辑，把文档换成含任务标记的合成文本 */
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(1100);
const origDoc=await cmDoc();
const SYNTH="# Task Demo\n\n- [ ] alpha task one\n- [ ] beta task two\n\n尾部段落。\n";
await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:${JSON.stringify(SYNTH)}}});return true})()`);
await sleep(400);
check('S1 合成文档就位',(await cmDoc()).includes('alpha task one'),(await cmDoc()).slice(0,40));
/* 2. 回阅读（预览） */
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(700);
check('S2 预览阅读态',(await mode())==='阅读',await mode());
/* 3. 点第一个任务勾选框 */
const cbx=await evalJs(`(()=>{const c=document.querySelector('article li[data-task] .cbx');if(!c)return null;c.scrollIntoView({block:'center'});const r=c.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
check('S3 阅读窗有任务勾选框',!!cbx,cbx);
await mouse('mousePressed',cbx.x,cbx.y,'left',1); await mouse('mouseReleased',cbx.x,cbx.y,'left',1); await sleep(500);
const after=await evalJs(`(()=>{const li=document.querySelector('article li[data-task]');
  return {done:li.classList.contains('done'),aria:li.querySelector('.cbx').getAttribute('aria-checked'),
    toasts:[...document.querySelectorAll('.toast')].map(x=>x.textContent).join('|'),
    dirty:!!document.querySelector('.dirtydot')?.checkVisibility?.()||!!document.querySelector('.tab .dot')?.checkVisibility?.()}})()`);
console.log('after-click',JSON.stringify(after));
check('S4 勾选框即时变选中（原地）',after.done===true&&after.aria==='true',after);
check('S5 无旧提示 toast',!/预览中/.test(after.toasts||''),after.toasts);
check('S6 仍在阅读态',(await mode())==='阅读',await mode());
const draft=await cmDoc();
check('S7 编辑器草稿已翻转 [x]',draft.includes('- [x] alpha task one')&&draft.includes('- [ ] beta task two'),draft);
check('S8 脏标记亮起',after.dirty===true,after.dirty);
/* 4. 回编辑按一次 Ctrl+Z：勾选撤销、合成内容仍在（一步撤销） */
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(600);
await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;v.focus();return true})()`);
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:2});
await send('Input.dispatchKeyEvent',{type:'keyUp',key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:2});
await sleep(350);
const undone=await cmDoc();
check('S9 一步撤销回到未勾选且内容保留',undone.includes('- [ ] alpha task one')&&undone.includes('alpha task one'),undone);
/* 5. 再勾一次并 Ctrl+S 落盘 */
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(600);
await mouse('mousePressed',cbx.x,cbx.y,'left',1); await mouse('mouseReleased',cbx.x,cbx.y,'left',1); await sleep(400);
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2});
await send('Input.dispatchKeyEvent',{type:'keyUp',key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2});
await sleep(900);
const saved=await evalJs(`(()=>{const li=document.querySelector('article li[data-task]');
  return {dirty:!!document.querySelector('.dirtydot')?.checkVisibility?.(),liDone:li?li.classList.contains('done'):null,
    aria:li?li.querySelector('.cbx')?.getAttribute('aria-checked'):null}})()`);
check('S10 Ctrl+S 后脏点消失且文章勾选保留',saved.dirty===false&&saved.liDone===true&&saved.aria==='true',saved);
/* 6. 现场恢复：还原合成前的文档并保存 */
await evalJs(`document.querySelectorAll('.seg button')[1]?.click()`); await sleep(600);
await evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:${JSON.stringify(origDoc ?? "")}}});return true})()`);
await sleep(300);
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2});
await send('Input.dispatchKeyEvent',{type:'keyUp',key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2});
await sleep(700);
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(500);
await send('Page.reload',{ignoreCache:true}); await sleep(2500);
console.log('final mode',await mode());
console.log('RESULT pass',pass,'fail',fail);
ws.close();