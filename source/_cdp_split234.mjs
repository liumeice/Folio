/* 2026-12-01 验收：编辑窗实时分栏预览 + 折叠/行号带新口径
 * 本脚本未覆盖分栏 ON 时切回阅读（0.3.1.237 漏检项），见 _cdp_split237.mjs。 */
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
const click=async(x,y)=>{await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await sleep(60);await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});};
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};

for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article')`)) break; await sleep(500); }
if (!(await evalJs(`!!document.querySelector('.cm-editor')`))) {
  const b=await evalJs(`(()=>{const x=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='编辑');const r=x.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await click(b.x,b.y); await sleep(1800);
}
console.log('editor',await evalJs(`!!document.querySelector('.cm-editor')`));

/* A. 按钮 */
const btn=await evalJs(`(()=>{const b=document.querySelector('.editor-bar .preview-toggle');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,title:b.title,icon:b.querySelector('use')?.getAttribute('href'),cls:b.className,w:Math.round(r.width),h:Math.round(r.height)}})()`);
console.log('btn',JSON.stringify(btn));
check('A1 工具栏有实时预览按钮（眼睛图标，22–26 热区）',!!btn&&btn.icon==='#i-eye'&&btn.w>=22&&btn.w<=27&&btn.h>=22&&btn.h<=26,btn);
await click(btn.x,btn.y); await sleep(700);
const st=await evalJs(`(()=>{const w=document.querySelector('.editor-wrap');const bar=document.querySelector('.editor-bar');const main=document.querySelector('.editor-main');const pane=document.querySelector('.preview-pane');const art=pane?.querySelector('article');const cs=getComputedStyle(w);return {split:w.classList.contains('split'),cols:cs.gridTemplateColumns,barW:Math.round(bar.getBoundingClientRect().width),wrapW:Math.round(w.getBoundingClientRect().width),mainW:main?Math.round(main.getBoundingClientRect().width):null,paneW:pane?Math.round(pane.getBoundingClientRect().width):null,btnOn:document.querySelector('.preview-toggle')?.classList.contains('on'),previewText:art?.textContent?.slice(0,30),hasTitleBar:!!pane?.querySelector('.editor-bar'),anno:document.querySelectorAll('.preview-pane .anno-mark,.preview-pane .read-pencil').length}})()`);
console.log('split',JSON.stringify(st));
check('A2 进入等宽分栏且工具栏通栏',st.split&&st.cols&&Math.abs((st.mainW||0)-(st.paneW||0))<=2&&Math.abs(st.barW-st.wrapW)<=2,st);
check('A3 右侧有预览且无额外标题栏/旗标/铅笔',!!st.previewText&&!st.hasTitleBar&&st.anno===0,st);
check('A4 按钮激活态',st.btnOn===true,st);
await shot('_v234_split.png');

/* B. 实时更新 */
await evalJs(`document.querySelector('.cm-content')?.focus()`);
await send('Input.insertText',{text:'\n\nPREVIEWTEST_ZZ'});
await sleep(700);
const upd=await evalJs(`document.querySelector('.preview-pane article')?.textContent?.includes('PREVIEWTEST_ZZ')`);
check('B1 编辑内容实时同步到预览',upd===true,upd);

/* C. 代码块样式（预览内） */
const code=await evalJs(`(()=>{const cb=document.querySelector('.preview-pane .codeblock');if(!cb)return null;const pre=cb.querySelector('pre');const cs=getComputedStyle(cb);const ps=getComputedStyle(pre);const cr=getComputedStyle(cb.firstElementChild||cb);return {border:cs.borderTopWidth+' '+cs.borderTopColor,radius:cs.borderTopLeftRadius,bg:cs.backgroundColor,preBg:ps.backgroundColor}})()`);
console.log('codeblock',JSON.stringify(code));
check('C1 预览代码块有外框/圆角/底色，内部独立底色',!!code&&code.border.startsWith('1px')&&code.radius!=='0px'&&code.bg!==code.preBg,code);

/* D. 双向滚动同步 */
await evalJs(`(()=>{const v=document.querySelector('.cm-scroller');v.scrollTop=1200;return true})()`);
await sleep(500);
const s1=await evalJs(`({ed:document.querySelector('.cm-scroller')?.scrollTop,pv:document.querySelector('.preview-pane')?.scrollTop})`);
console.log('sync1',JSON.stringify(s1));
check('D1 源码滚动 → 预览跟随',s1.pv>0,s1);
await evalJs(`(()=>{const p=document.querySelector('.preview-pane');p.scrollTop=Math.min(300,p.scrollHeight-p.clientHeight);return true})()`);
await sleep(500);
const s2=await evalJs(`({ed:document.querySelector('.cm-scroller')?.scrollTop,pv:document.querySelector('.preview-pane')?.scrollTop})`);
console.log('sync2',JSON.stringify(s2));
check('D2 预览滚动 → 源码跟随（scrollTop 变化）',Math.abs(s2.ed-1200)>2,s2);

/* E. 折叠/行号带新口径 */
const fold=await evalJs(`(()=>{const ic=document.querySelector('.cm-foldIcon');const g=document.querySelector('.cm-gutters');return {iconColor:ic?getComputedStyle(ic).color:null,gutterBorder:g?getComputedStyle(g).borderRightWidth:null}})()`);
console.log('fold',JSON.stringify(fold));
check('E1 折叠图标默认中性色',fold.iconColor==='rgb(91, 104, 129)'||/rgb\(9\d, 10\d, 12\d\)/.test(fold.iconColor||''),fold);
check('E2 行号带与折叠图标间无竖线',fold.gutterBorder==='0px',fold);

/* F. 退出分栏 */
const b2=await evalJs(`(()=>{const b=document.querySelector('.editor-bar .preview-toggle');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await click(b2.x,b2.y); await sleep(500);
const off=await evalJs(`({split:document.querySelector('.editor-wrap')?.classList.contains('split'),pane:!!document.querySelector('.preview-pane')})`);
check('F1 再次点击退出分栏',off.split===false&&off.pane===false,off);
await shot('_v234_single.png');
console.log('RESULT pass',pass,'fail',fail);
ws.close();