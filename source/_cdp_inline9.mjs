/* 204 视口口径修正验收：点铅笔=视口按阅读顶行同步（与顶部切换一致），光标落目标行行首、不顶贴。 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0;
function check(n,ok,d){ok?(pass++,console.log('PASS',n)):(fail++,console.log('FAIL',n,JSON.stringify(d??'')))}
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
const mode=()=>evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`);
const cmView=()=>evalJs(`(()=>{const c=document.querySelector('.cm-content');const v=c?.cmTile?.view;return !!v})()`);
const editorTop=()=>evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;if(!v)return null;
  const lb=v.lineBlockAtHeight(v.scrollDOM.scrollTop+2);return v.state.doc.lineAt(lb.from).number-1})()`);
const readerTop=()=>evalJs(`(()=>{const v=document.querySelector('.view');const vr=v.getBoundingClientRect();
  const es=[...document.querySelectorAll('article [data-line-start]')].filter(e=>{const r=e.getBoundingClientRect();return r.bottom>vr.top+4});
  return es.length?Number(es[0].dataset.lineStart):null})()`);
const activeGutter=()=>evalJs(`(()=>{const g=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));return g?Number(g.textContent)-1:null})()`);

await send('Page.reload',{ignoreCache:true});
await sleep(3500);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }

/* ── A. 新会话：目标行在视口下半部时点铅笔 ── */
// 选一个距阅读顶行 ≥6 行的 li：先滚到列表区中部，取屏幕下方 2/3 处的项
// 索引锁定一个 li，把它精确摆到视口 72% 高度处（保证距顶行 ≥ 数行）
await evalJs(`(()=>{window.__liK=0;const es=[...document.querySelectorAll('article li[data-line-start]')].filter(x=>x.textContent.trim().length>6&&x.getBoundingClientRect().height>12);
  const k=Math.floor(es.length/2);window.__liK=k;const e=es[k];e.scrollIntoView({block:'start'});
  const v=document.querySelector('.view');const vr=v.getBoundingClientRect();const r=e.getBoundingClientRect();
  v.scrollTop+=Math.round((r.top-vr.top)-vr.height*0.72);return true})()`);
await sleep(500);
const A=await evalJs(`(()=>{const es=[...document.querySelectorAll('article li[data-line-start]')].filter(x=>x.textContent.trim().length>6&&x.getBoundingClientRect().height>12);
  const e=es[window.__liK];const r=e.getBoundingClientRect();const vr=document.querySelector('.view').getBoundingClientRect();
  return {line:Number(e.dataset.lineStart),x:r.x+50,y:r.y+r.height/2,band:Math.round((r.top-vr.top)/vr.height*100),top:Math.round(r.top-vr.top)}})()`);
if(A)console.log('A-band%',A.band);
console.log('pick-A',JSON.stringify(A));
const rtA=await readerTop();
await mouse('mouseMoved',A.x,A.y); await sleep(250);
await evalJs(`document.querySelector('.read-pencil').click()`); await sleep(1300);
const topA=await editorTop(); const gutterA=await activeGutter();
console.log('A',{readerTop:rtA,editorTop:topA,cursor:gutterA,target:A.line});
check('A1 光标在目标行行首',gutterA===A.line,{gutterA,want:A.line});
check('A2 编辑器顶行≈阅读顶行（同步不顶贴）',topA!=null&&Math.abs(topA-rtA)<=4,{topA,rtA});
check('A3 目标行未被顶贴',Math.abs(topA-A.line)>=3,{topA,target:A.line});
// 回阅读
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(700);

/* ── B. 预览会话（编辑器已挂载）：另取一个更靠后的 li，同样摆到 72% 处 ── */
await evalJs(`(()=>{const es=[...document.querySelectorAll('article li[data-line-start]')].filter(x=>x.textContent.trim().length>6&&x.getBoundingClientRect().height>12);
  const k=window.__liK+14;window.__liK2=k;const e=es[k]||es[es.length-1];e.scrollIntoView({block:'start'});
  const v=document.querySelector('.view');const vr=v.getBoundingClientRect();const r=e.getBoundingClientRect();
  v.scrollTop+=Math.round((r.top-vr.top)-vr.height*0.72);return true})()`);
await sleep(500);
const B2=await evalJs(`(()=>{const es=[...document.querySelectorAll('article li[data-line-start]')].filter(x=>x.textContent.trim().length>6&&x.getBoundingClientRect().height>12);
  const e=es[window.__liK2]||es[es.length-1];const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x+50,y:r.y+r.height/2}})()`);
const rtB=await readerTop();
await mouse('mouseMoved',B2.x,B2.y); await sleep(250);
await evalJs(`document.querySelector('.read-pencil').click()`); await sleep(1300);
const topB=await editorTop(); const gutterB=await activeGutter();
console.log('B',{readerTop:rtB,editorTop:topB,cursor:gutterB,target:B2.line});
check('B1 预览恢复会话光标=目标行',gutterB===B2.line,{gutterB,want:B2.line});
check('B2 预览恢复视口同步',topB!=null&&Math.abs(topB-rtB)<=4,{topB,rtB});
// 草稿/历史仍在会话里（不新开会话）：撤销按钮可用即可（204 已有断言口径），此处仅确认模式
check('B3 处于编辑态',(await mode())==='编辑',await mode());

/* ── C. toast 口径不变 ── */
const toastTxt=await evalJs(`[...document.querySelectorAll('.toast')].map(x=>x.textContent).join('|')`);
check('C 定位提示仍显目标行',toastTxt.includes('第 '+(B2.line+1)+' 行'),toastTxt);

/* ── 现场恢复 ── */
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(600);
await mouse('mouseMoved',1200,80); await sleep(350);
console.log('final',{mode:await mode(),ctx:await evalJs(`document.querySelectorAll('.reader-ctx').length`)});
console.log('RESULT pass',pass,'fail',fail);
ws.close();
