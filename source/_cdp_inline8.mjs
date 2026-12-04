/* 本轮两需求活体验收：①右键菜单样式对齐原型 #reader-ctx ②设置开关 showEditPencil 控铅笔 */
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
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};
const pencil=()=>evalJs(`(()=>{const p=document.querySelector('.read-pencil');return p?{on:p.classList.contains('on'),line:p.dataset.line}:null})()`);
const esc=async()=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});};

await send('Page.reload',{ignoreCache:true});
await sleep(3500);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }

/* ── ① 菜单样式对齐原型 ── */
const li=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];const e=es[4];e.scrollIntoView({block:'center'});return true})()`);
await sleep(400);
const li2=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];const e=es[4];const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x+50,y:r.y+r.height/2}})()`);
await mouse('mousePressed',li2.x,li2.y,'right',1); await mouse('mouseReleased',li2.x,li2.y,'right',1);
await sleep(300);
const menu=await evalJs(`(()=>{const m=document.querySelector('.reader-ctx');if(!m)return null;const cs=getComputedStyle(m);const items=[...m.querySelectorAll('.rc-item')];
  return {notCtxmenu:!m.classList.contains('ctxmenu'),width:Math.round(m.getBoundingClientRect().width),radius:cs.borderRadius,pad:cs.padding,
    nItems:items.length,acts:items.map(x=>x.dataset.act),itemH:items.map(x=>Math.round(x.getBoundingClientRect().height)),
    editHint:items[0].querySelector('.rc-hint')?.textContent,editKbd:!!items[0].querySelector('kbd'),
    copyKbd:items[1].querySelector('kbd')?.textContent,findKbd:items[2].querySelector('kbd')?.textContent,
    sep:m.querySelectorAll('.rc-sep').length,sepAfterEdit:m.children[1]?.classList?.contains('rc-sep'),
    mgrp:m.querySelectorAll('.mgrp').length,z:cs.zIndex,editWeight:cs.getPropertyValue('--x'),
    editColor:getComputedStyle(items[0]).color,editIconColor:getComputedStyle(items[0].querySelector('.ico')).color}})()`);
console.log('menu-style',JSON.stringify(menu,null,1));
check('菜单结构=编辑/分隔/复制/搜索',menu&&menu.acts.join(',')==='edit,copy,find'&&menu.sep===1&&menu.sepAfterEdit,menu);
check('行号在编辑项行内且无标题行',menu&&menu.editHint===('第 '+(li2.line+1)+' 行')&&!menu.editKbd&&menu.mgrp===0,menu&&{hint:menu.editHint,want:li2.line+1});
check('项高 31 / 宽 224 / 圆角 10',menu&&menu.itemH.every(h=>h===31)&&menu.width===224&&menu.radius==='10px',menu&&{h:menu.itemH,w:menu.width,r:menu.radius});
check('kbd 只在复制/搜索',menu&&menu.copyKbd==='Ctrl C'&&menu.findKbd==='Ctrl F',menu);
const hover=await evalJs(`(()=>{const it=[...document.querySelectorAll('.rc-item')][1];const cs=getComputedStyle(it);const before={bg:cs.backgroundColor};it.dispatchEvent(new MouseEvent('mouseover'));return before})()`);
await shot('_v8_menu.png');
await esc(); await sleep(200);
check('Esc 关菜单',(await evalJs(`document.querySelectorAll('.reader-ctx').length`))===0);

/* ── ② 设置开关 ── */
const swRow=await evalJs(`(()=>{
  const b=[...document.querySelectorAll('span.iconbtn,button')].find(x=>x.querySelector('use')?.getAttribute('href')==='#i-sliders');
  if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
if(!swRow){console.log('FAIL 找不到设置入口');fail++;}
else{
  await mouse('mousePressed',swRow.x,swRow.y,'left',1); await mouse('mouseReleased',swRow.x,swRow.y,'left',1); await sleep(600);
  const sw=await evalJs(`(()=>{const row=[...document.querySelectorAll('.st-row')].find(r=>r.textContent.includes('阅读窗悬停显示编辑铅笔'));
    const btn=row?.querySelector('.st-sw');if(!btn)return null;const r=btn.getBoundingClientRect();
    return {checked:btn.getAttribute('aria-checked'),x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  console.log('switch-row',JSON.stringify(sw));
  check('设置面板出现铅笔开关（默认开）',sw&&sw.checked==='true',sw);
  if(sw){
    await mouse('mousePressed',sw.x,sw.y,'left',1); await mouse('mouseReleased',sw.x,sw.y,'left',1); await sleep(300);
    const c2=await evalJs(`(()=>{const row=[...document.querySelectorAll('.st-row')].find(r=>r.textContent.includes('阅读窗悬停显示编辑铅笔'));return row?.querySelector('.st-sw')?.getAttribute('aria-checked')})()`);
    check('点击开关=关',c2==='false',c2);
  }
  await esc(); await sleep(500);   // Esc 关面板并 flush 落库
  // 关态：悬停正文不出铅笔
  await mouse('mouseMoved',li2.x,li2.y); await sleep(300);
  const pOff=await pencil();
  check('开关关：悬停无铅笔',!pOff?.on,pOff);
  // 关态：右键菜单仍在（不受开关影响）
  await mouse('mousePressed',li2.x,li2.y,'right',1); await mouse('mouseReleased',li2.x,li2.y,'right',1); await sleep(250);
  const ctxOn=await evalJs(`(()=>{const m=document.querySelector('.reader-ctx');const h=m?.querySelector('.rc-hint');return h?.textContent})()`);
  check('开关关：右键菜单仍可用',!!ctxOn,ctxOn);
  await esc(); await sleep(200);
  // 重新打开设置→开回
  await mouse('mousePressed',swRow.x,swRow.y,'left',1); await mouse('mouseReleased',swRow.x,swRow.y,'left',1); await sleep(600);
  const sw2=await evalJs(`(()=>{const row=[...document.querySelectorAll('.st-row')].find(r=>r.textContent.includes('阅读窗悬停显示编辑铅笔'));const btn=row.querySelector('.st-sw');const r=btn.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,checked:btn.getAttribute('aria-checked')}})()`);
  await mouse('mousePressed',sw2.x,sw2.y,'left',1); await mouse('mouseReleased',sw2.x,sw2.y,'left',1); await sleep(250);
  await esc(); await sleep(500);
  // 面板开合可能挪动视口：重新量同一个 li 再悬停
  const re=await evalJs(`(()=>{const e=[...document.querySelectorAll('article li[data-line-start]')].find(x=>Number(x.dataset.lineStart)===${li2.line});e.scrollIntoView({block:'center'});return true})()`);
  await sleep(400);
  const re2=await evalJs(`(()=>{const e=[...document.querySelectorAll('article li[data-line-start]')].find(x=>Number(x.dataset.lineStart)===${li2.line});const r=e.getBoundingClientRect();return {x:r.x+50,y:r.y+r.height/2}})()`);
  await mouse('mouseMoved',re2.x,re2.y); await sleep(300);
  const pOn=await pencil();
  check('开关开回：悬停铅笔恢复',pOn?.on&&Number(pOn.line)===li2.line,pOn);
  // 持久性：reload 后开关状态应保留（开）
  await send('Page.reload',{ignoreCache:true}); await sleep(3800);
  for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
  const li3=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];const e=es[4];e.scrollIntoView({block:'center'});return true})()`);
  await sleep(400);
  const li4=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];const e=es[4];const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x+50,y:r.y+r.height/2}})()`);
  await mouse('mouseMoved',li4.x,li4.y); await sleep(300);
  const pReload=await pencil();
  check('reload 后开关状态持久（开）',pReload?.on,pReload);
}

/* 现场恢复：阅读态、菜单关、选区清 */
await esc();
await mouse('mouseMoved',1200,80); await sleep(300);
console.log('final',{mode:await evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`),ctx:await evalJs(`document.querySelectorAll('.reader-ctx').length`),pencil:await pencil()});
console.log('RESULT pass',pass,'fail',fail);
ws.close();
