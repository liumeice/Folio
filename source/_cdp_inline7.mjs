/* 真窗缺陷复测（用户反馈两项）：
 * A. 序列项：鼠标停在序号标记列（li 矩形之外）→ 铅笔行=当前项，不再退化容器首行
 * B. 文字左侧 gutter 上下移动：铅笔跟随（caret/几何回退），跨块换行号
 * C. 右键序号标记 → 菜单行号=当前项 */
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
const pencil=()=>evalJs(`(()=>{const p=document.querySelector('.read-pencil');if(!p)return null;return {on:p.classList.contains('on'),line:p.dataset.line,top:p.style.top}})()`);

await send('Page.reload',{ignoreCache:true});
await sleep(3500);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
if((await evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`))!=='阅读'){ await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(600); }
console.log('blocks',await evalJs(`document.querySelectorAll('article [data-line-start]').length`));

/* ── A. 序号标记列 ── */
for(const idx of [2,4,6]){
  const it=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start],article ol>li[data-line-start]')];const e=es[${idx}];if(!e)return null;e.scrollIntoView({block:'center'});return true})()`);
  await sleep(420);
  const it2=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];const e=es[${idx}];const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),liLeft:r.x,liY:r.y+r.height/2}})()`);
  // 序号画在 li 矩形外：x 取 li 左缘再往外 14px
  await mouse('mouseMoved',it2.liLeft-14,it2.liY); await sleep(180);
  const p=await pencil();
  console.log('marker hover',idx,JSON.stringify({want:it2.line,got:p?.line,on:p?.on}));
  check('A'+idx+' 序号标记列铅笔=当前项',p?.on&&Number(p.line)===it2.line,{want:it2.line,got:p?.line});
}

/* ── B. 文字左侧 gutter 上下移动 ── */
const g=await evalJs(`(()=>{const ar=document.querySelector('article');const vr=document.querySelector('.view').getBoundingClientRect();const cs=getComputedStyle(ar);
  const pad=parseFloat(cs.paddingLeft)||0; const x=ar.getBoundingClientRect().left+Math.max(2,pad-30);
  return {x,vtop:vr.top+60,vbot:vr.bottom-60}})()`);
let lastTop=null,lastLine=null,moved=0,changed=0,anyOn=false,seq=[];
for(let y=g.vtop;y<=g.vbot;y+=36){
  await mouse('mouseMoved',g.x,y); await sleep(130);
  const p=await pencil();
  if(p?.on){anyOn=true;
    const tp=parseFloat(p.top), ltp=parseFloat(lastTop);
    if(!isNaN(tp)&&!isNaN(ltp)&&Math.abs(tp-ltp)>4)moved++;
    if(lastLine!==null&&p.line!==lastLine)changed++;
    lastTop=p.top; lastLine=p.line; seq.push(p.line);
  }
}
console.log('gutter scan',{anyOn,moved,changed,lines:[...new Set(seq)].slice(0,12)});
check('B1 gutter 中铅笔出现',anyOn,seq);
check('B2 gutter 中铅笔垂直跟随',moved>=4,{moved});
check('B3 gutter 中跨块行号切换',changed>=2,{changed});
// 多行段落左侧：行带应逐行变
await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.getBoundingClientRect().height>=60&&x.textContent.trim().length>40);if(e)e.scrollIntoView({block:'center'})})()`);
await sleep(420);
const pg=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.getBoundingClientRect().height>=60&&x.textContent.trim().length>40);const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return {left:r.x,y:r.y+8,h:r.height,lh:parseFloat(cs.lineHeight)||24,line:Number(e.dataset.lineStart)}})()`);
let tops=[];
for(let k=0;k<4&&pg.y+k*pg.lh<pg.y+pg.h-4;k++){
  await mouse('mouseMoved',pg.left-20,pg.y+k*pg.lh+pg.lh/2); await sleep(130);
  const p=await pencil(); tops.push(p?.top);
}
const uniq=[...new Set(tops.filter(Boolean))];
console.log('para-left tops',tops,'uniq',uniq.length);
check('B4 段左空档逐可视行跟随',uniq.length>=3,tops);
await shot('_v7_gutter.png');

/* ── C. 右键序号标记 ── */
const c=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];const e=es[5];e.scrollIntoView({block:'center'});return true})()`);
await sleep(420);
const c2=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];const e=es[5];const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x-14,y:r.y+r.height/2}})()`);
await mouse('mouseMoved',c2.x,c2.y); await sleep(140);
await mouse('mousePressed',c2.x,c2.y,'right',1); await mouse('mouseReleased',c2.x,c2.y,'right',1); await sleep(300);
const lbl=await evalJs(`document.querySelector('.reader-ctx .mgrp')?.textContent`);
console.log('ctxmenu-marker',lbl,'want','第 '+(c2.line+1)+' 行');
check('C 右键序号标记菜单行=当前项',lbl===('第 '+(c2.line+1)+' 行'),{lbl,want:c2.line+1});
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'}); await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
await sleep(200);

/* ── D. 标记列直接点铅笔 → 编辑器落该行 ── */
await mouse('mouseMoved',c2.x,c2.y); await sleep(160);
const pen=await pencil();
await evalJs(`document.querySelector('.read-pencil').click()`); await sleep(1200);
const ed=await evalJs(`(()=>{const g=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));return {mode:document.querySelector('.seg button.on')?.textContent?.trim(),gutter:g?.textContent,want:${c2.line}+1}})()`);
console.log('jump-from-marker',JSON.stringify(ed));
check('D 标记列进编辑落当前项行',ed.mode==='编辑'&&Number(ed.gutter)===ed.want,ed);
await shot('_v7_marker_edit.png');

/* ── 现场恢复：退阅读、清 selection ── */
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(600);
await mouse('mouseMoved',1200,80); await sleep(400);
console.log('final',{mode:await evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`),pencilOn:await evalJs(`document.querySelector('.read-pencil').classList.contains('on')`),ctx:await evalJs(`document.querySelectorAll('.reader-ctx').length`)});
console.log('RESULT pass',pass,'fail',fail);
ws.close();
