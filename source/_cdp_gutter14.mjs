/* left-gutter 原型移植验收：①块左缘热区触发出铅笔+垂直跟随 ②hover 放大1.12+光晕+图标15px
 * ③定位口径回归=正式版（段落=块首行，不逐行递增；li 逐项精确）。 */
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
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};
const pencil=()=>evalJs(`(()=>{const p=document.querySelector('.read-pencil');if(!p)return null;return {on:p.classList.contains('on'),line:p.dataset.line,top:p.style.top}})()`);

await send('Page.reload',{ignoreCache:true});
await sleep(3800);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }

/* ── A. 热区带触发+垂直跟随（块左缘 -34..-12 区间） ── */
await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>{const r=x.getBoundingClientRect();return r.height>=60&&x.textContent.trim().length>40});e.scrollIntoView({block:'center'});return true})()`);
await sleep(500);
const A=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>{const r=x.getBoundingClientRect();return r.height>=60&&x.textContent.trim().length>40});const r=e.getBoundingClientRect();return {left:Math.round(r.left),top:Math.round(r.top),h:Math.round(r.height),line:Number(e.dataset.lineStart)}})()`);
const hit=await evalJs(`(()=>{const el=document.elementFromPoint(${A.left-30},${A.top+20});return el?el.tagName+'.'+String(el.className).split(' ')[0]:null})()`);
const tops=[];const lines=[];
const carets=[];
for(const dy of [16,40,64,88]){
  if(A.top+dy>A.top+A.h-8)break;
  await mouse('mouseMoved',A.left-30,A.top+dy); await sleep(120);
  const p=await pencil(); tops.push(p?.on?p.top:null); lines.push(p?.on?p.line:null);
  carets.push(await evalJs(`(()=>{const cr=document.caretRangeFromPoint(${A.left-30},${A.top+dy});if(!cr)return null;const rs=[...cr.getClientRects()];const b=cr.getBoundingClientRect();
    return {node:cr.startContainer.nodeType,txt:(cr.startContainer.textContent||'').slice(0,12),rects:rs.length,bTop:Math.round(b.top),bH:Math.round(b.height)}})()`));
}
console.log('gutter',{hit,A,tops,lines,carets});
check('A1 热区命中归属块本身(elementFromPoint=p)',/^P/.test(hit||''),hit);
check('A2 热区悬停出铅笔',tops.every(t=>t!=null),tops);
const uq=[...new Set(tops.filter(Boolean))];
check('A3 铅笔垂直跟随热区行位',uq.length>=3,tops);
check('A4 段落目标行=块首行(不逐行递增)',lines.every(l=>l===String(A.line)),lines);

/* ── B. hover 反馈：放大+光晕+图标 15px ── */
const pc=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');const r=p.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mouseMoved',pc.x,pc.y); await sleep(200);
const fx=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');const cs=getComputedStyle(p);const ico=cs?getComputedStyle(p.querySelector('.ico')):null;
  return {transform:cs.transform,filter:cs.filter||'(n/a)',icoFilter:getComputedStyle(p.querySelector('.ico')).filter,icoW:ico?.width,color:cs.color}})()`);
console.log('hover-fx',JSON.stringify(fx));
check('B1 悬停放大 1.12',/matrix\(1\.12/.test(fx.transform),fx.transform);
check('B2 图标光晕 drop-shadow',/drop-shadow/.test(fx.icoFilter),fx.icoFilter);
check('B3 图标 15px',fx.icoW==='15px',fx.icoW);
await shot('_v14_gutter.png');

/* ── C. 定位口径回归：li 逐项（207 语义不动） ── */
for(const idx of [1,3]){
  await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];es[${idx}].scrollIntoView({block:'center'});return true})()`);
  await sleep(420);
  const it=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];const e=es[${idx}];const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:Math.round(r.left)-30,y:Math.round(r.y+r.height/2)}})()`);
  await mouse('mouseMoved',it.x,it.y); await sleep(130);
  const p=await pencil();
  check('C'+idx+' 列表项热区目标行=该项',p?.on&&p.line===String(it.line),{p,want:it.line});
}
/* 点铅笔进编辑仍落对行（gutter14 语义=正式版） */
const last=await evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start]')];const e=es[3];const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:Math.round(r.left)-30,y:Math.round(r.y+r.height/2)}})()`);
await mouse('mouseMoved',last.x,last.y); await sleep(150);
await evalJs(`document.querySelector('.read-pencil').click()`); await sleep(1300);
const g=await evalJs(`(()=>{const gg=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));return gg?Number(gg.textContent)-1:null})()`);
check('C5 热区点铅笔进编辑落该项行',g===last.line,{g,want:last.line});
await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(600);
await evalJs(`(()=>{const d=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='放弃修改');if(d&&d.offsetParent)d.click();return true})()`); await sleep(500);

/* ── D. 现场恢复 ── */
await mouse('mouseMoved',1200,80); await sleep(300);
console.log('final',{mode:await evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`),ctx:await evalJs(`document.querySelectorAll('.reader-ctx').length`),pencil:await pencil()});
console.log('RESULT pass',pass,'fail',fail);
ws.close();
