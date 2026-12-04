/* 阅读窗就地编辑 全量活体验收（2026-11-30）：连 9335 headless 页，重载后逐项探针。
 * 覆盖验收 §八：铅笔逐行跟随/桥接不消失/列表·表格·代码行精确/右键菜单行号一致/
 * 编辑此处定位/双击选词/预览恢复会话/保存并返回阅读/Ctrl+S 留在编辑。 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const P=(k,v)=>console.log(k,JSON.stringify(v));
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
  if(r.result.exceptionDetails)console.log('EVALERR',r.result.exceptionDetails.exception?.description||r.result.exceptionDetails.text);
  return r.result.result?.value;};
const mouse=async(type,x,y,button='none',clickCount=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount});
const key=async(k,code,mods=2)=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code,windowsVirtualKeyCode:code,modifiers:mods});await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code,windowsVirtualKeyCode:code,modifiers:mods});};
const shot=async(name)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(name,Buffer.from(r.result.data,'base64'));};
const pencil=()=>evalJs(`(()=>{const p=document.querySelector('.read-pencil');if(!p)return null;return {on:p.classList.contains('on'),line:p.dataset.line,left:p.style.left,top:p.style.top}})()`);
const mode=()=>evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`);

/* ── 0. 重载并等挂载 ── */
await send('Page.reload',{ignoreCache:true});
await sleep(4000);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
P('boot',{mode:await mode(), blocks:await evalJs(`document.querySelectorAll('article [data-line-start]').length`)});
check('阅读态启动',(await mode())==='阅读',await mode());

/* 造一份含列表/表格/代码的长文档？mock 自带 guide.md 已有内容；不够则用 store 注入 */
const doc=await evalJs(`(()=>{const g=(n)=>{const es=[...document.querySelectorAll('article '+n+'[data-line-start]')].filter(e=>e.getBoundingClientRect().height>8);return es.length};return {p:g('p'),li:g('li'),tr:g('tr'),pre:g('pre'),bq:g('blockquote')}})()`);
P('doc-kinds',doc);

/* ── 1. 长段落：铅笔垂直跟随每一可视行 ── */
const para=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.getBoundingClientRect().height>=60&&x.textContent.trim().length>40);if(!e)return null;e.scrollIntoView({block:'center'});return true})()`);
let paraRows=[];
if(para){
  await sleep(300);
  const box=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.getBoundingClientRect().height>=60&&x.textContent.trim().length>40);const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,line:Number(e.dataset.lineStart)}})()`);
  const seen=new Set(); const tops=[];
  for(let dy=8;dy<box.h-8;dy+=Math.floor(box.h/6)){
    await mouse('mouseMoved',box.x+60,box.y+dy); await sleep(160);
    const p=await pencil(); tops.push(p?.top); if(p?.on)seen.add(p.line);
  }
  P('para',{line:box.line,h:box.h,pencilTops:tops,distinctLines:[...seen]});
  check('段落 hover 铅笔显示',tops.some(t=>t!=null),tops);
  const uniqTops=[...new Set(tops)].length;
  check('铅笔垂直跟随可视行（≥3 个不同 top）',uniqTops>=3,{tops});
  const ascending=tops.slice(0,-1).every((t,i)=>tops[i+1]>=t);
  check('铅笔自上而下移动',ascending,{tops});
}else{ P('para','SKIP-no-tall-paragraph'); }

/* ── 2. 列表逐项 ── */
const lis=await evalJs(`(()=>{const es=[...document.querySelectorAll('article li[data-line-start]')].filter(e=>e.textContent.trim().length>2);es.sort((a,b)=>a.getBoundingClientRect().top-b.getBoundingClientRect().top);const pick=es.slice(0,8).map(e=>{e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x,y:r.y,h:r.height}});return pick})()`);
let liOk=true, liDet=[];
for(const it of lis.slice(0,5)){
  await mouse('mouseMoved',it.x+40,it.y+Math.min(6,it.h/2)); await sleep(160);
  const p=await pencil(); liDet.push({want:it.line,got:p?.line,on:p?.on});
  if(!p?.on||Number(p.line)!==it.line)liOk=false;
}
P('li',liDet); check('列表项铅笔逐行精确',liOk,liDet);

/* ── 3. 表格行 ── */
const trs=await evalJs(`(()=>{const es=[...document.querySelectorAll('article tr[data-line-start]')].filter(e=>e.textContent.trim().length>2);es.sort((a,b)=>a.getBoundingClientRect().top-b.getBoundingClientRect().top);return es.slice(0,4).map(e=>{e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x,y:r.y,h:r.height}})})()`);
let trOk=true, trDet=[];
for(const it of trs){
  await mouse('mouseMoved',it.x+40,it.y+Math.min(6,it.h/2)); await sleep(160);
  const p=await pencil(); trDet.push({want:it.line,got:p?.line,on:p?.on});
  if(!p?.on||Number(p.line)!==it.line)trOk=false;
}
P('tr',trDet); check('表格行铅笔精确',trOk,trDet);

/* ── 4. 代码块逐行 ── */
const pre=await evalJs(`(()=>{const e=[...document.querySelectorAll('article pre[data-line-start]')].find(x=>x.textContent.split('\\n').length>=3&&x.getBoundingClientRect().height>30);if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return {line:Number(e.dataset.lineStart),end:Number(e.dataset.lineEnd),x:r.x,y:r.y,lh:parseFloat(cs.lineHeight)||20,pad:parseFloat(cs.paddingTop)||0}})()`);
if(pre){
  await sleep(250);
  let cdOk=true,cdDet=[];
  for(let idx=0;idx<3&&pre.line+idx<=pre.end;idx++){
    await mouse('mouseMoved',pre.x+60,pre.y+pre.pad+idx*pre.lh+pre.lh/2); await sleep(160);
    const p=await pencil(); cdDet.push({want:pre.line+idx,got:p?.line,on:p?.on});
    if(!p?.on||Number(p.line)!==pre.line+idx)cdOk=false;
  }
  P('code',cdDet); check('代码块逐行精确',cdOk,cdDet);
}else P('code','SKIP-no-code-block');

/* ── 5. gutter 桥：文字 → 铅笔路径上铅笔不消失 ── */
if(para){
  const b=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.getBoundingClientRect().height>=60&&x.textContent.trim().length>40);const r=e.getBoundingClientRect();return {x:r.x,y:r.y+20}})()`);
  await mouse('mouseMoved',b.x+60,b.y); await sleep(120);
  const p1=await pencil();
  const pt=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');const r=p.getBoundingClientRect();return {cx:r.x+r.width/2,cy:r.y+r.height/2}})()`);
  // 分 6 步从文字走向铅笔
  let stay=true;
  for(let i=1;i<=6;i++){
    const x=b.x+60+(pt.cx-(b.x+60))*i/6, y=b.y+(pt.cy-b.y)*i/6;
    await mouse('mouseMoved',x,y); await sleep(40);
    if(!(await pencil())?.on){ // 允许 ≤120ms 缓冲：再测一次
      await sleep(60); if(!(await pencil())?.on) stay=false;
    }
  }
  await mouse('mouseMoved',pt.cx,pt.cy); await sleep(80);
  const onAtPencil=await pencil();
  P('bridge',{p1:p1?.on,stay,onAtPencil:onAtPencil?.on});
  check('文字→铅笔路径铅笔保持可见',stay&&onAtPencil?.on,onAtPencil);
  await shot('_v5_bridge.png');
}

/* ── 6. 左键双击：只选词，仍在阅读 ── */
{
  const b=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.textContent.trim().length>20&&!x.querySelector('a,img,.cbx'));e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+50,y:r.y+8}})()`);
  await mouse('mousePressed',b.x,b.y,'left',1); await mouse('mouseReleased',b.x,b.y,'left',1);
  await mouse('mousePressed',b.x,b.y,'left',2); await mouse('mouseReleased',b.x,b.y,'left',2);
  await sleep(250);
  const m=await mode(); const sel=await evalJs(`window.getSelection()?.toString()||''`);
  P('dbl',{mode:m,selLen:sel.length});
  check('双击保持阅读态',m==='阅读',m);
}

/* ── 7. 右键菜单：行号与铅笔一致 → 编辑此处 → 定位 ── */
const li2=await evalJs(`(()=>{const es=[...document.querySelectorAll('article li[data-line-start]')].filter(e=>e.textContent.trim().length>3);const e=es[Math.min(3,es.length-1)];e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x+40,y:r.y+6,text:e.textContent.trim().slice(0,30)}})()`);
await mouse('mouseMoved',li2.x,li2.y); await sleep(150);
const penLine=(await pencil())?.line;
await mouse('mousePressed',li2.x,li2.y,'right',1); await mouse('mouseReleased',li2.x,li2.y,'right',1);
await sleep(250);
const menu=await evalJs(`(()=>{const m=document.querySelector('.reader-ctx');if(!m)return null;const r=m.getBoundingClientRect();return {label:m.querySelector('.mgrp')?.textContent,items:[...m.querySelectorAll('.mi .t')].map(x=>x.textContent),inWin:r.x>=0&&r.y>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1}})()`);
P('menu',{...menu,pencilLine:penLine,want:li2.line});
check('菜单行号=目标行',menu?.label===`第 ${li2.line+1} 行`,menu?.label);
check('菜单三项',menu?.items?.length===3&&menu.items[0]==='编辑此处',menu?.items);
check('菜单夹在窗口内',menu?.inWin,menu);
await shot('_v5_menu.png');
await evalJs(`document.querySelector('.reader-ctx .mi')?.click()`);
await sleep(1200);
let edit=await evalJs(`(()=>{const g=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));const a=document.querySelector('.cm-activeLine');const s=document.getSelection?.()||window.getSelection();const cm=document.querySelector('.cm-content');let col=null;try{const r=document.createRange();r.selectNodeContents(cm);col=r.toString()}catch{}
return {editor:!!document.querySelector('.cm-content'),mode:document.querySelector('.seg button.on')?.textContent?.trim(),gutter:g?.textContent,active:a?.textContent?.slice(0,40),toast:[...document.querySelectorAll('.toast')].map(x=>x.textContent).join('|')}})()`);
P('edit-jump',edit);
check('编辑此处→进入编辑',(await mode())==='编辑',await mode());
check('行号高亮一致',edit.gutter&&Number(edit.gutter)===li2.line+1,{gutter:edit.gutter,want:li2.line+1});
const srcLine=await evalJs(`(()=>{const cm=document.querySelector('.cm-editor')?._folio_view||null;return null})()`);
check('toast 已定位提示',/已定位到第\s*\d+\s*行/.test(edit.toast||'')||/Located/.test(edit.toast||''),edit.toast);
await shot('_v5_jump.png');

/* ── 8. 编辑→预览→再点铅笔：同会话（草稿保留） ── */
await evalJs(`(()=>{const cm=document.querySelector('.cm-content');const v=cm?.cmView?.view||window.__cmView;if(v){const p=v.state.selection.main.head;const tr=v.state.replaceSelection?undefined:undefined;} })()`);
// 直接打字（编辑器已 focus）
await send('Input.insertText',{text:'XYZ草稿标记'});
await sleep(400);
const dirty1=await evalJs(`(()=>{return {dirty:!!document.querySelector('.dirtydot')?.offsetParent||document.querySelector('.tab .dot')?.checkVisibility?.()||null, txt:document.querySelector('.cm-content')?.textContent?.includes('XYZ')}})()`);
P('typed',dirty1);
check('键入进入草稿',dirty1.txt,dirty1);
// 预览阅读
await evalJs(`(()=>{const b=[...document.querySelectorAll('.pane-bar button,.tabbar button,button')].find(x=>x.textContent.trim()==='预览'||x.title?.includes('预览'));if(b)b.click()})()`);
await sleep(500);
let m2=await mode();
if(m2!=='阅读'){ // 备选：快捷键 Ctrl+E 或工具按钮
  await evalJs(`(()=>{const segs=[...document.querySelectorAll('.seg button')];segs[0]?.click()})()`); await sleep(500); m2=await mode();
}
P('preview',{mode:m2});
// 预览态点另一段的铅笔
const other=await evalJs(`(()=>{const es=[...document.querySelectorAll('article p[data-line-start]')].filter(x=>x.getBoundingClientRect().height>20);const e=es[es.length-1];e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x+50,y:r.y+8}})()`);
await mouse('mouseMoved',other.x,other.y); await sleep(160);
const pen2=await pencil();
check('预览态铅笔可用',pen2?.on&&Number(pen2.line)===other.line,{pen:pen2,want:other.line});
await evalJs(`(()=>{const p=document.querySelector('.read-pencil');p.click()})()`);
await sleep(900);
const resumed=await evalJs(`(()=>{const g=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));return {mode:document.querySelector('.seg button.on')?.textContent?.trim(),hasXYZ:document.querySelector('.cm-content')?.textContent?.includes('XYZ'),gutter:g?.textContent,want:${other.line}+1}})()`);
P('resumed',resumed);
check('恢复同一编辑会话（草稿不丢）',resumed.hasXYZ,resumed);
check('预览→铅笔跳目标行',resumed.gutter&&Number(resumed.gutter)===resumed.want,{gutter:resumed.gutter,want:resumed.want});
check('undo 历史保留（撤销按钮可用）',await evalJs(`(()=>{const b=document.querySelector('.editor-bar .hbtn:not([disabled])');return !!b})()`));
await shot('_v5_resume.png');

/* ── 9. Ctrl+S 留在编辑 ── */
await key('s',83,2); // Ctrl+S
await sleep(900);
const afterCtrlS=await evalJs(`({mode:document.querySelector('.seg button.on')?.textContent?.trim(),toast:[...document.querySelectorAll('.toast')].map(x=>x.textContent).join('|')})`);
P('ctrlS',afterCtrlS);
check('Ctrl+S 保存并留在编辑',afterCtrlS.mode==='编辑',afterCtrlS);

/* ── 10. 保存并返回阅读 ── */
await send('Input.insertText',{text:'\n第二段草稿'});
await sleep(350);
const btn=await evalJs(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('保存并返回阅读'));const r=b?.getBoundingClientRect();return b?{disabled:b.disabled,x:r.x+r.width/2,y:r.y+r.height/2}:null})()`);
P('saveBtn',btn);
check('按钮存在且可用',btn&&!btn.disabled,btn);
if(btn){ await mouse('mousePressed',btn.x,btn.y,'left',1); await mouse('mouseReleased',btn.x,btn.y,'left',1); await sleep(1200); }
const afterReturn=await evalJs(`(()=>{const g=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));return {mode:document.querySelector('.seg button.on')?.textContent?.trim(),hasXYZ:document.querySelector('.cm-content')?.textContent?.includes('第二段草稿'),dirty:document.querySelector('.tab')?.querySelector('.dot,.dirtydot')?.checkVisibility?.()??null}})()`);
P('return',afterReturn);
check('保存后回到阅读',(await mode())==='阅读',await mode());
// 再进编辑：草稿已保存，内容仍在
await evalJs(`(()=>{const segs=[...document.querySelectorAll('.seg button')];segs[1]?.click()})()`); await sleep(600);
const backEdit=await evalJs(`(()=>({has:document.querySelector('.cm-content')?.textContent?.includes('第二段草稿')}))()`);
check('保存的内容在源中',backEdit.has,backEdit);
// 清理：无改动直接退编辑
await key('Escape',27,0); await sleep(400);
P('final-mode',await mode());

/* ── 11. 现场恢复：阅读态、无悬停铅笔、无菜单 ── */
await evalJs(`(()=>{document.querySelector('.view')?.dispatchEvent(new Event('scroll'));return document.querySelectorAll('.reader-ctx').length})()`);
const clean=await evalJs(`({ctx:document.querySelectorAll('.reader-ctx').length,pencilOn:document.querySelector('.read-pencil')?.classList.contains('on')??false,mode:document.querySelector('.seg button.on')?.textContent?.trim()})`);
P('restore',clean);

console.log('RESULT', 'pass',pass,'fail',fail);
ws.close();
