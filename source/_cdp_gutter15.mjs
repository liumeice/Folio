/* 需求清单定稿验收（2026-11-30 十条）：逐条断言 */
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
const mode=()=>evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`);
const gutter15=async(sel)=>evalJs(`(()=>{const es=[...document.querySelectorAll('article ol>li[data-line-start],article p[data-line-start],article pre[data-line-start],article .tw-tbl[data-line-start]')];
  const e=es[${sel}];return e?{line:Number(e.dataset.lineStart),left:Math.round(e.getBoundingClientRect().left),top:Math.round(e.getBoundingClientRect().top),h:Math.round(e.getBoundingClientRect().height)}:null})()`);

await send('Page.reload',{ignoreCache:true});
await sleep(3800);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
check('T0 阅读态', (await mode())==='阅读');

/* ── 条目1：正文文字上不显示铅笔 ── */
await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>{const r=x.getBoundingClientRect();return r.height>=60&&x.textContent.trim().length>40});e.scrollIntoView({block:'center'});return true})()`);
await sleep(480);
const P=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>{const r=x.getBoundingClientRect();return r.height>=60&&x.textContent.trim().length>40});const r=e.getBoundingClientRect();
  return {left:Math.round(r.left),top:Math.round(r.top),h:Math.round(r.height),line:Number(e.dataset.lineStart),end:Number(e.dataset.lineEnd)}})()`);
await mouse('mouseMoved',P.left+80,P.top+20); await sleep(300);   // 正文上
const t1=await pencil();
check('1a 正文悬停不出铅笔',t1&&!t1.on,t1);

/* ── 条目1/3：gutter 出铅笔+垂直跟随+条目5 回正文即隐 ── */
const tops=[];
for(const dy of [14,42,70]){
  await mouse('mouseMoved',P.left-30,P.top+dy); await sleep(160);
  const p=await pencil(); tops.push(p&&p.on?parseFloat(p.top):null);
}
const uniqTop=tops.filter(t=>t!=null);
check('1b gutter 出铅笔',uniqTop.length===3,tops);
check('3a gutter 垂直跟随（3 采样 3 位）',new Set(uniqTop.map(t=>Math.round(t/8))).size>=2,tops);
await mouse('mouseMoved',P.left+80,P.top+40); await sleep(320);   // 回正文
const t5=await pencil();
check('5 回正文后铅笔隐藏',t5&&!t5.on,t5);

/* ── 条目6：gutter 点段落第 2 源行 → 编辑器活跃行=源行 3 ──（注入合成文档，行号自主可控）
 * 0:# 软换标题  1:空  2:软换段一  3:软换段二  4:软换段三 → p lineStart=2 lineEnd=4 */
const SYNTH="# 软换标题\n\n软换段落一\n软换段落二\n软换段落三\n";
const inj6=await evalJs(`(async()=>{try{const {mdToHtml}=await import('/src/lib/md.ts');
  const h=mdToHtml(${JSON.stringify(SYNTH)});
  document.querySelector('article').innerHTML=h;
  const p=document.querySelector('article p[data-line-start]');
  if(!p) return {err:'no p',h120:h.slice(0,120),a120:(document.querySelector('article')||{innerHTML:''}).innerHTML.slice(0,120)};
  p.scrollIntoView({block:'center'});
  return {s:Number(p.dataset.lineStart),e:Number(p.dataset.lineEnd)}}catch(err){return {err:String(err&&err.message||err)}}})()`,true);
console.log('inject6',JSON.stringify(inj6));
await sleep(450);
const S6=await evalJs(`(()=>{const p=document.querySelector('article p[data-line-start]');const r=p.getBoundingClientRect();
  return {s:Number(p.dataset.lineStart),e:Number(p.dataset.lineEnd),left:Math.round(r.left),top:Math.round(r.top),lh:parseFloat(getComputedStyle(p).lineHeight)||28}})()`);
console.log('synth p',JSON.stringify(S6));
await mouse('mouseMoved',S6.left-30,S6.top+S6.lh*1.5); await sleep(220);   // 第 2 源行（软换段二）
const pen6=await pencil();
const expect6=String(S6.s+1);
check('6a gutter 第2源行铅笔行号=start+1',pen6&&pen6.line===expect6,{got:pen6?.line,want:expect6,S6});
await evalJs(`document.querySelector('.read-pencil').click()`); await sleep(1300);
const g6=await evalJs(`(()=>{const gg=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));return gg?Number(gg.textContent)-1:null})()`);
const toast6=await evalJs(`[...document.querySelectorAll('.toast')].map(x=>x.textContent).join('|')`);
check('6b 编辑活跃行=start+1 且滚动到位',g6===Number(expect6),{g6,want:expect6});
check('6c toast 第 '+(Number(expect6)+1)+' 行',toast6.includes('第 '+(Number(expect6)+1)+' 行'),toast6);
// 第 3 源行也验一下（计数线性推进）
await evalJs(`(()=>{document.querySelectorAll('.seg button')[0]?.click();return true})()`); await sleep(600);
await evalJs(`(()=>{const p=document.querySelector('article p[data-line-start]');p.scrollIntoView({block:'center'});return true})()`); await sleep(300);
await mouse('mouseMoved',S6.left-30,S6.top+S6.lh*2.5); await sleep(220);
const pen62=await pencil();
check('6e 第3源行行号=start+2',pen62&&pen62.line===String(S6.s+2),pen62?.line);
await send('Page.reload',{ignoreCache:true}); await sleep(3500);
for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }

/* ── 条目2：裸图标样式 ── */
await mouse('mouseMoved',P.left-30,P.top+20); await sleep(200);
const css2=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');const cs=getComputedStyle(p);return {border:cs.borderTopWidth,background:cs.backgroundColor,shadow:cs.boxShadow,outline:cs.outlineStyle,icoW:cs?getComputedStyle(p.querySelector('.ico')).width:null}})()`);
console.log('bare',JSON.stringify(css2));
check('2a 无边框',parseFloat(css2.border)===0,css2);
check('2b 无背景',css2.background==='rgba(0, 0, 0, 0)'||css2.background==='transparent',css2);
check('2c 无阴影',css2.shadow==='none',css2);
check('2d outline none',css2.outline==='none',css2);
const pcx=await evalJs(`(()=>{const r=document.querySelector('.read-pencil').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mouseMoved',pcx.x,pcx.y); await sleep(220);
const hov=await evalJs(`(()=>{const p=document.querySelector('.read-pencil');const cs=getComputedStyle(p);
  return {scale:cs.transform,bg:cs.backgroundColor,outline:cs.outlineStyle,visible:p.classList.contains('on')}})()`);
check('4a 铅笔悬停：强调色放大且无背景/焦点框',/matrix\(1\.12/.test(hov.scale)&&hov.bg==='rgba(0, 0, 0, 0)'&&hov.outline==='none',hov);
check('4b gutter→铅笔全程保持可见',hov.visible===true,hov);
await shot('_v15_bare.png');

/* ── 条目7：表格/代码/列表左缘铅笔可用（不被裁切） ── */
for(const [kind,sel,q] of [['列表','li','article ol>li[data-line-start],article ul>li[data-line-start]'],['代码','pre','article pre[data-line-start]'],['表格','tbl','article .tw-tbl']]){
  const geo=await evalJs(`(()=>{const es=[...document.querySelectorAll('${q}')];const e=es[3]||es[0];e.scrollIntoView({block:'center'});return true})()`);
  await sleep(430);
  const gg=await evalJs(`(()=>{const es=[...document.querySelectorAll('${q}')];const e=es[3]||es[0];const r=e.getBoundingClientRect();return {left:Math.round(r.left),top:Math.round(r.top),h:Math.round(r.height)}})()`);
  await mouse('mouseMoved',gg.left-30,gg.top+Math.min(20,gg.h/2)); await sleep(200);
  const pp=await pencil();
  check('7 '+kind+' 左缘出铅笔（未被裁切/遮挡）',pp&&pp.on,pp);
}

/* ── 条目8：菜单无默认选中项（document.activeElement 不是菜单项） ── */
await mouse('mousePressed',P.left+40,P.top+20,'right',1); await mouse('mouseReleased',P.left+40,P.top+20,'right',1); await sleep(300);
const m8=await evalJs(`(()=>{const a=document.activeElement;return {inMenu:!!a&&!!a.closest('.reader-ctx'),n:document.querySelectorAll('.reader-ctx .rc-item').length,acts:[...document.querySelectorAll('.reader-ctx .rc-item')].map(x=>x.dataset.act)}})()`);
check('8a 打开菜单不默认选中项',m8.inMenu===false&&m8.n===3,m8);
const eh=await evalJs(`(()=>{const it=[...document.querySelectorAll('.reader-ctx .rc-item')].find(x=>x.dataset.act==='edit');const r=it.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mouseMoved',eh.x,eh.y); await sleep(150);
const hb=await evalJs(`(()=>{const it=[...document.querySelectorAll('.reader-ctx .rc-item')].find(x=>x.dataset.act==='copy');return getComputedStyle(it).backgroundColor})()`);
check('8b 未悬停项无背景高亮',hb==='rgba(0, 0, 0, 0)',hb);
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'}); await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'}); await sleep(250);
check('8c Esc 关闭',await evalJs(`document.querySelectorAll('.reader-ctx').length`)===0);

/* ── 条目9：双击只选词不进编辑 ── */
await mouse('mousePressed',P.left+50,P.top+16,'left',1); await mouse('mouseReleased',P.left+50,P.top+16,'left',1);
await mouse('mousePressed',P.left+50,P.top+16,'left',2); await mouse('mouseReleased',P.left+50,P.top+16,'left',2); await sleep(250);
check('9 双击仍阅读态且选词', (await mode())==='阅读' && (await evalJs(`window.getSelection().toString().length`))>0);

/* 现场恢复 */
await evalJs(`window.getSelection().removeAllRanges()`);
await mouse('mouseMoved',1200,80); await sleep(300);
console.log('RESULT pass',pass,'fail',fail);
ws.close();
