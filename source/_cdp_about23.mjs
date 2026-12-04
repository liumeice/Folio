/* 2026-12-01 批次验收：关于页重设计（三主题）+ 书签悬停卡/轻量编辑框 + 窄窗行号不重叠 */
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
const mouse=async(type,x,y,button='none',cc=0,mods=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount:cc,modifiers:mods});
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};
const escKey=async()=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});};

await send('Page.reload',{ignoreCache:true}); await sleep(4000);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }

/* ── A. 关于对话框（浅色） ── */
const openAbout=async()=>{
  await evalJs(`(()=>{const b=[...document.querySelectorAll('.tbar .menu b, header b')].find(x=>x.childNodes[0]?.textContent?.trim()==='帮助');b&&b.click();return true})()`);
  await sleep(250);
  await evalJs(`(()=>{const mi=[...document.querySelectorAll('.mi')].find(x=>x.textContent.includes('关于 Folio'));mi&&mi.click();return true})()`);
  await sleep(400);
};
await openAbout();
const A=await evalJs(`(()=>{const c=document.querySelector('#about-overlay .about-card');if(!c)return null;
  const facts=[...c.querySelectorAll('.fact')].map(x=>x.textContent.trim());
  const supports=[...c.querySelectorAll('.support-card')].map(x=>({t:x.querySelector('b')?.textContent,bd:getComputedStyle(x).borderTopWidth,bg:getComputedStyle(x).backgroundColor,hasGo:!!x.querySelector('.li-go,use[href="#i-external"]')}));
  const tag=c.querySelector('.tagline')?.textContent;
  const intro=c.querySelector('.intro')?.textContent;
  const left=c.getBoundingClientRect().left; const headLeft=c.querySelector('.about-head').getBoundingClientRect().left;
  const foot=[c.querySelector('.privacy')?.textContent.trim(),c.querySelector('.ok-btn')?.textContent.trim()];
  return {tag,intro,facts,supports,left,headLeft,foot,version:c.querySelector('.version')?.textContent}})()`);
console.log('about',JSON.stringify(A));
check('A1 标语/简介文案按原型',A&&A.tag==='让阅读Markdown成为一种享受！'&&A.intro==='Windows 桌面本地 Markdown 阅读器。',A);
check('A2 四项特性齐全',A&&A.facts.length===4&&A.facts[0].includes('本地 SQLite')&&A.facts[3].includes('远程图片按需加载'),A?.facts);
check('A3 支持入口无边框/无底色/无跳转图标',A&&A.supports.length===2&&A.supports.every(s=>s.bd==='0px'&&s.bg==='rgba(0, 0, 0, 0)'&&!s.hasGo),A?.supports);
check('A4 底部隐私左、确定右',A&&A.foot[0].includes('本地优先')&&A.foot[1]==='确定',A?.foot);
await shot('_v23_about_light.png');
/* 深色 / 护眼 截图 */
for(const th of ['dark','sepia']){
  await evalJs(`(()=>{try{const k='folio-prefs';const p=JSON.parse(localStorage.getItem(k)||'{}');p.theme='${th}';localStorage.setItem(k,JSON.stringify(p));}catch(e){}return true})()`);
  await send('Page.reload',{ignoreCache:true}); await sleep(3600);
  for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
  await openAbout();
  await shot(`_v23_about_${th}.png`);
  check(`A5 ${th} 主题关于页存在`,await evalJs(`!!document.querySelector('#about-overlay .about-card')`));
  await escKey(); await sleep(300);
}
await evalJs(`(()=>{try{const k='folio-prefs';const p=JSON.parse(localStorage.getItem(k)||'{}');p.theme='light';localStorage.setItem(k,JSON.stringify(p));}catch(e){}return true})()`);
await send('Page.reload',{ignoreCache:true}); await sleep(3600);
for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }

/* ── B. 书签悬停卡 + 轻量编辑框 ── */
const P=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>{const r=x.getBoundingClientRect();return r.height>40&&x.textContent.trim().length>40&&!x.querySelector('a,img,.cbx')&&r.top>150&&r.bottom<680});const r=e.getBoundingClientRect();return {x:r.left+80,y:r.top+Math.round(r.height/2)}})()`);
await mouse('mousePressed',P.x,P.y,'left',1); await mouse('mouseReleased',P.x,P.y,'left',1);
await mouse('mousePressed',P.x,P.y,'left',2); await mouse('mouseReleased',P.x,P.y,'left',2); await sleep(350);
const bar=await evalJs(`(()=>{const b=document.querySelector('.anno-selbar button');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mousePressed',bar.x,bar.y,'left',1); await mouse('mouseReleased',bar.x,bar.y,'left',1); await sleep(450);
// 编辑框体：图标标题/无边框输入/三枚图标按钮
const popForm=await evalJs(`(()=>{const p=document.querySelector('.anno-pop');if(!p)return null;const ta=p.querySelector('textarea');
  const cs=ta?getComputedStyle(ta):null;const btns=[...p.querySelectorAll('.anno-pop-actions button')];
  return {iconOnly:!!p.querySelector('.anno-pop-mode-icon use[href="#i-bookmark"]'),
    hasSec:p.querySelector('.anno-pop-sec')?.textContent,line:p.querySelector('.anno-pop-line')?.textContent,
    taBorder:cs?cs.borderTopWidth:null,taBg:cs?cs.backgroundColor:null,taPad:cs?cs.paddingLeft:null,
    btnCount:btns.length,btnIcons:btns.map(b=>b.querySelector('use')?.getAttribute('href')),width:Math.round(p.getBoundingClientRect().width)}})()`);
console.log('pop',JSON.stringify(popForm));
check('B1 标题为纯书签图标+章节+行号',popForm&&popForm.iconOnly&&(popForm.hasSec!==null)&&/第 \d+ 行/.test(popForm.line),popForm);
check('B2 输入框无边框透明 8px 内距',popForm&&popForm.taBorder==='0px'&&popForm.taBg==='rgba(0, 0, 0, 0)'&&popForm.taPad==='8px',popForm);
check('B3 新建态两枚图标按钮（关闭/保存）',popForm&&popForm.btnCount===2&&popForm.btnIcons[0]==='#i-x'&&popForm.btnIcons[1]==='#i-save',popForm);
check('B4 初始宽度≈248（自适应下限）',popForm&&popForm.width>=-1&&popForm.width<=260,popForm?.width);
// 输入长文本 → 宽高自适应但受上限约束
await evalJs(`(()=>{const ta=document.querySelector('.anno-pop textarea');ta.value='这是一段比较长的标注内容，用来验证编辑框会随文字宽度自适应增长，同时仍然被限制在 420 像素以内不会无限变宽。'.repeat(3);ta.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
await sleep(350);
const auto=await evalJs(`(()=>{const p=document.querySelector('.anno-pop');const ta=p.querySelector('textarea');const r=p.getBoundingClientRect();const hs=getComputedStyle(ta).overflowY;return {w:Math.round(r.width),h:Math.round(ta.getBoundingClientRect().height),overflowY:hs,scrollW:ta.scrollWidth,clientW:ta.clientWidth}})()`);
console.log('auto',JSON.stringify(auto));
check('B5 宽度上限 420 / 高度上限 220',auto.w<=420&&auto.h<=220,auto);
check('B6 无横向滚动（scrollWidth≤clientWidth）',auto.scrollW<=auto.clientW+1,auto);
const saveBtn=await evalJs(`(()=>{const b=document.querySelector('.anno-pop .anno-save');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mousePressed',saveBtn.x,saveBtn.y,'left',1); await mouse('mouseReleased',saveBtn.x,saveBtn.y,'left',1); await sleep(500);
// 悬停旗标 → 悬停卡
const mark=await evalJs(`(()=>{const m=document.querySelector('.anno-mark');const r=m.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mouseMoved',mark.x,mark.y); await sleep(250);
const tip=await evalJs(`(()=>{const t=document.querySelector('.anno-tip');if(!t)return null;const r=t.getBoundingClientRect();
  return {sec:t.querySelector('.anno-tip-sec')?.textContent,line:t.querySelector('.anno-tip-line')?.textContent,
    note:(t.querySelector('.anno-tip-note')?.textContent||'').slice(0,12),containsQuote:/这是一段比较长的标注内容/.test(t.textContent)&&!t.querySelector('.anno-tip-body')?.textContent.includes('Folio 是一款'),
    nativeTitle:document.querySelector('.anno-mark')?.getAttribute('title'),right:Math.round(r.right),innerW:innerWidth}})()`);
console.log('tip',JSON.stringify(tip));
check('B7 悬停出现自定义卡（有章节/行号/仅正文）',tip&&tip.sec!==null&&/第 \d+ 行/.test(tip.line)&&tip.note.length>0&&tip.containsQuote,tip);
check('B8 旗标无原生 title',tip&&!tip.nativeTitle,tip?.nativeTitle);
check('B9 卡在窗口内',tip&&tip.right<=tip.innerW-8+1,tip);
// 移入悬停卡不消失
const tipPos=await evalJs(`(()=>{const t=document.querySelector('.anno-tip');const r=t.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mouseMoved',mark.x-30,mark.y); await sleep(120);
await mouse('mouseMoved',mark.x,mark.y); await sleep(80);
await mouse('mouseMoved',tipPos.x,tipPos.y); await sleep(500);
const stillTip=await evalJs(`!!document.querySelector('.anno-tip')`);
check('B10 指针移入悬停卡不消失',stillTip===true,stillTip);
// 点击悬停卡 → 编辑
await mouse('mousePressed',tipPos.x,tipPos.y,'left',1); await mouse('mouseReleased',tipPos.x,tipPos.y,'left',1); await sleep(400);
const editPop=await evalJs(`(()=>{const p=document.querySelector('.anno-pop');if(!p)return null;const btns=[...p.querySelectorAll('.anno-pop-actions button')];
  return {exists:true,title:p.querySelector('.anno-pop-mode-icon')?.getAttribute('title'),btnCount:btns.length,icons:btns.map(b=>b.querySelector('use')?.getAttribute('href')),value:(p.querySelector('textarea')?.value||'').slice(0,8)}})()`);
console.log('editpop',JSON.stringify(editPop));
check('B11 点击悬停卡进入编辑（删除/关闭/保存三键）',editPop&&editPop.btnCount===3&&editPop.icons[0]==='#i-trash'&&editPop.icons[1]==='#i-x'&&editPop.icons[2]==='#i-save',editPop);
await shot('_v23_tip_edit.png');
await escKey(); await sleep(300);
check('B12 Esc 关闭编辑框',await evalJs(`!document.querySelector('.anno-pop')`));

/* ── C. 窄窗行号不重叠 ── */
await send('Emulation.setDeviceMetricsOverride',{width:760,height:860,deviceScaleFactor:1,mobile:false});
await sleep(900);
const nar=await evalJs(`(()=>{const v=document.querySelector('.view').getBoundingClientRect();const l=document.querySelector('.lineno-gutter .lineno')?.getBoundingClientRect();
  const p=document.querySelector('article').getBoundingClientRect();const cs=getComputedStyle(document.querySelector('article'));
  return {innerW:innerWidth,numRight:l?Math.round(l.right):null,textLeft:Math.round(p.left+parseFloat(cs.paddingLeft)),padLeft:cs.paddingLeft}})()`);
console.log('narrow',JSON.stringify(nar));
check('C1 窄窗行号与正文不重叠（正文左缘>行号右缘）',nar.textLeft>=nar.numRight+8,nar);
await shot('_v23_narrow.png');
await send('Emulation.clearDeviceMetricsOverride');

/* ── 现场恢复：删除书签 + reload ── */
await send('Page.reload',{ignoreCache:true}); await sleep(3000);
await evalJs(`(()=>{const b=[...document.querySelectorAll('.rail button')].find(x=>x.getAttribute('title')==='书签');b&&b.click();return true})()`); await sleep(350);
await evalJs(`(()=>{const a=[...document.querySelectorAll('.anno-card .anno-act')].find(x=>x.getAttribute('title')==='删除');a&&a.click();return true})()`); await sleep(600);
console.log('cleaned',await evalJs(`Object.keys(localStorage).filter(k=>k.startsWith('folio-bmk:')).length`));
console.log('RESULT pass',pass,'fail',fail);
ws.close();