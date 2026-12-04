/* 复检三项疑似探针误报 + 保存并返回停编辑器顶行。连 9335。 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0;
function check(name,ok,detail){ if(ok){pass++;console.log('PASS',name);}else{fail++;console.log('FAIL',name,JSON.stringify(detail??''));} }
const targets=await fetch('http://127.0.0.1:9335/json').then(r=>r.json());
const page=targets.find(t=>t.type==='page');
const ws=new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const evalJs=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true});
  if(r.result.exceptionDetails)console.log('EVALERR',(r.result.exceptionDetails.exception?.description||'').slice(0,200));
  return r.result.result?.value;};
const mouse=async(type,x,y,button='none',clickCount=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount});
const shot=async(name)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(name,Buffer.from(r.result.data,'base64'));};
const pencil=()=>evalJs(`(()=>{const p=document.querySelector('.read-pencil');if(!p)return null;return {on:p.classList.contains('on'),line:p.dataset.line}})()`);
const mode=()=>evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`);
/* CM6 全量文档文本（绕开虚拟滚动） */
const cmDoc=()=>evalJs(`(()=>{const c=document.querySelector('.cm-content');const v=c?.cmTile?.view;return v?v.state.doc.toString():null})()`);
const cmTopLine=()=>evalJs(`(()=>{const c=document.querySelector('.cm-content');const v=c?.cmTile?.view;if(!v)return null;const lb=v.lineBlockAtHeight(v.scrollDOM.scrollTop+2);return lb.number-1})()`);
const MARK='MK'+(Date.now()%1000000);

// 先确保阅读态（重载清空上次探针残留的草稿标记）
await send('Page.reload',{ignoreCache:true});
await sleep(3500);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
if((await mode())!=='阅读'){ await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(600); }
await evalJs(`document.querySelector('.view').scrollTop=0`); await sleep(400);

/* ── A. 列表项：一次一项（滚动→量→移→验） ── */
const liLines=await evalJs(`[...document.querySelectorAll('article li[data-line-start]')].map(e=>Number(e.dataset.lineStart)).slice(0,40)`);
let liOk=true,liDet=[];
for(let k=0;k<6;k++){
  const idx=Math.floor(k*liLines.length/6);
  const rect=await evalJs(`(()=>{const es=[...document.querySelectorAll('article li[data-line-start]')];const e=es[${idx}];e.scrollIntoView({block:'center'});return true})()`);
  await sleep(420);
  const it=await evalJs(`(()=>{const es=[...document.querySelectorAll('article li[data-line-start]')];const e=es[${idx}];const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x,y:r.y,h:r.height}})()`);
  await mouse('mouseMoved',it.x+50,it.y+Math.min(5,it.h/2)); await sleep(170);
  const p=await pencil(); liDet.push({want:it.line,got:p?.line});
  if(!p?.on||Number(p.line)!==it.line)liOk=false;
}
console.log('li',JSON.stringify(liDet)); check('列表项铅笔逐行精确（修正探针）',liOk,liDet);

/* ── B. gutter 桥：文字→铅笔路径全程保持 ── */
await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.getBoundingClientRect().height>=50&&x.textContent.trim().length>40);if(e)e.scrollIntoView({block:'center'})})()`);
await sleep(420);
const pb=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.getBoundingClientRect().height>=50&&x.textContent.trim().length>40);const r=e.getBoundingClientRect();return {x:r.x+70,y:r.y+18}})()`);
await mouse('mouseMoved',pb.x,pb.y); await sleep(150);
const p0=await pencil();
const pc=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');const r=p.getBoundingClientRect();return {cx:r.x+r.width/2,cy:r.y+r.height/2,r}})()`);
let stay=true, trail=[];
for(let i=1;i<=8;i++){
  const x=pb.x+(pc.cx-pb.x)*i/8, y=pb.y+(pc.cy-pb.y)*i/8;
  await mouse('mouseMoved',x,y); await sleep(45);
  const on=(await pencil())?.on; trail.push(on?1:0); if(!on)stay=false;
}
await mouse('mouseMoved',pc.cx,pc.cy); await sleep(90);
const penEnd=await pencil();
console.log('bridge trail',trail.join(''),'startOn',p0?.on,'endOn',penEnd?.on);
check('文字→铅笔铅笔全程可见',p0?.on&&stay&&penEnd?.on,{p0,stay,penEnd,trail});
await shot('_v6_bridge.png');

/* ── C. 预览恢复会话：草稿在 CM 全量 doc + 撤销历史 ── */
if((await mode())!=='阅读'){ await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(600); }
const tgt=await evalJs(`(()=>{const e=[...document.querySelectorAll('article li[data-line-start]')][12];e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x+50,y:r.y+5}})()`);
await mouse('mouseMoved',tgt.x,tgt.y); await sleep(200);
await evalJs(`document.querySelector('.read-pencil').click()`); await sleep(1000);
check('铅笔进入编辑',(await mode())==='编辑',await mode());
await send('Input.insertText',{text:MARK}); await sleep(350);
const doc1=await cmDoc();
check('编辑 doc 含标记',doc1?.includes(MARK),doc1?.slice(0,40));
// 预览
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(700);
const prevHas=await evalJs(`document.querySelector('article')?.textContent.includes(${JSON.stringify(MARK)})`);
check('预览渲染草稿内容',prevHas,true);
// 预览态点远处另一块铅笔
const far=await evalJs(`(()=>{const es=[...document.querySelectorAll('article p[data-line-start]')].filter(x=>x.getBoundingClientRect().height>20);const e=es[es.length-1];e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x+60,y:r.y+8}})()`);
await mouse('mouseMoved',far.x,far.y); await sleep(200);
await evalJs(`document.querySelector('.read-pencil').click()`); await sleep(1100);
const doc2=await cmDoc();
const g2=await evalJs(`(()=>{const g=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));return g?.textContent})()`);
check('恢复会话：草稿仍在（全量 doc）',doc2?.includes(MARK),doc2?doc2.length:null);
check('恢复会话：跳到铅笔目标行',Number(g2)===far.line+1,{gutter:g2,want:far.line+1});
// 撤销一步：标记应消失
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:2});
await send('Input.dispatchKeyEvent',{type:'keyUp',key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:2});
await sleep(350);
const doc3=await cmDoc();
check('撤销历史跨预览保留',doc3&&!doc3.includes(MARK),{lost:doc3?.includes(MARK)});
await shot('_v6_resume.png');

/* ── D. 保存并返回：停在编辑器视口顶行 ── */
// 当前在编辑态。把光标+视口移到 320 行再点保存并返回
await evalJs(`(()=>{const c=document.querySelector('.cm-content');const v=c?.cmTile?.view;const ln=v.state.doc.line(320);v.dispatch({selection:{anchor:ln.from},effects:v.constructor.scrollIntoView(ln.from,{y:'start'})});return true})()`);
await sleep(400);
const topBefore=await cmTopLine();
console.log('editor topLine before save-return',topBefore);
const btn=await evalJs(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('保存并返回阅读'));const r=b?.getBoundingClientRect();return b?{disabled:b.disabled,x:r.x+r.width/2,y:r.y+r.height/2}:null})()`);
if(btn&&!btn.disabled){await mouse('mousePressed',btn.x,btn.y,'left',1);await mouse('mouseReleased',btn.x,btn.y,'left',1);await sleep(1300);}
const afterMode=await mode();
const readerTop=await evalJs(`(()=>{const v=document.querySelector('.view');const vr=v.getBoundingClientRect();const es=[...document.querySelectorAll('article [data-line-start]')].filter(e=>{const r=e.getBoundingClientRect();return r.bottom>vr.top+40&&r.top<vr.top+220});return es.length?Number(es[0].dataset.lineStart):null})()`);
console.log('after',{mode:afterMode,editorTop:topBefore,readerTopLine:readerTop});
check('保存并返回→阅读态',afterMode==='阅读',afterMode);
check('回阅读停在编辑器顶行附近',topBefore!=null&&readerTop!=null&&Math.abs(readerTop-topBefore)<=8,{topBefore,readerTop});

/* ── E. 现场恢复 ── */
await evalJs(`(()=>{const v=document.querySelector('.view');v.dispatchEvent(new Event('scroll'));window.getSelection()?.removeAllRanges();return true})()`);
const fin={mode:await mode(),ctx:await evalJs(`document.querySelectorAll('.reader-ctx').length`),pencil:await pencil()};
console.log('final',JSON.stringify(fin));
console.log('RESULT pass',pass,'fail',fail);
ws.close();
