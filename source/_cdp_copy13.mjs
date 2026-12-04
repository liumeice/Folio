/* 缺陷修正验证：跨多行选区——复制保留换行原样，搜索仍归一为单行 */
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

await send('Page.reload',{ignoreCache:true});
await sleep(3800);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
await evalJs(`(()=>{window.__clip='(unset)';const oc=navigator.clipboard.writeText.bind(navigator.clipboard);
  navigator.clipboard.writeText=(t)=>{window.__clip=t;return Promise.resolve()};return true})()`);
// 找一条 ≥3 项、每项一行文字量足、整体在视口中的连续 ol>li 序列
const box=await evalJs(`(()=>{const ols=[...document.querySelectorAll('article ol[data-line-start],article ul[data-line-start]')];
  for(const ol of ols){const items=[...ol.children].filter(x=>x.tagName==='LI'&&x.textContent.trim().length>8);if(items.length<3)continue;
    ol.scrollIntoView({block:'center'});}
  return true})()`);
await sleep(450);
const seg=await evalJs(`(()=>{const ols=[...document.querySelectorAll('article ol[data-line-start],article ul[data-line-start]')];
  for(const ol of ols){const items=[...ol.children].filter(x=>x.tagName==='LI'&&x.textContent.trim().length>8);
    if(items.length<3)continue;const a=items[0].getBoundingClientRect(),b=items[2].getBoundingClientRect();
    const vr=document.querySelector('.view').getBoundingClientRect();
    if(a.top>vr.top+20&&b.bottom<vr.bottom-20){
      return {x1:Math.round(a.left+12),y1:Math.round(a.top+a.height/2),x2:Math.round(b.left+12),y2:Math.round(b.top+b.height/2)};}}
  return null})()`);
if(!seg){console.log('SKIP no visible 3-item list');process.exit(1);}
console.log('drag seg',JSON.stringify(seg));
// 原生路径构造跨行选区：双击首项选词（存活率已验证）→ Shift+点按第三项尾部扩选
await mouse('mousePressed',seg.x1,seg.y1,'left',1); await mouse('mouseReleased',seg.x1,seg.y1,'left',1);
await mouse('mousePressed',seg.x1,seg.y1,'left',2); await mouse('mouseReleased',seg.x1,seg.y1,'left',2); await sleep(150);
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Shift',code:'ShiftLeft',windowsVirtualKeyCode:16,modifiers:8});
await mouse('mousePressed',seg.x2,seg.y2,'left',1,8); await mouse('mouseReleased',seg.x2,seg.y2,'left',1,8);
await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Shift',code:'ShiftLeft',windowsVirtualKeyCode:16});
await sleep(200);
const selTxt=await evalJs(`window.getSelection().toString()`);
const lineCnt=(selTxt.match(/\n/g)||[]).length;
console.log('selection lines:',lineCnt+1,JSON.stringify(selTxt.slice(0,60)));
check('S1 跨行选区确实含换行',lineCnt>=2,selTxt);
await mouse('mousePressed',seg.x2,seg.y2,'right',1); await mouse('mouseReleased',seg.x2,seg.y2,'right',1); await sleep(300);
const it=await evalJs(`(()=>{const b=[...document.querySelectorAll('.reader-ctx .rc-item')].find(x=>x.dataset.act==='copy');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,disabled:b.disabled}})()`);
check('S2 有选区时复制项可用',!it.disabled,it);
await mouse('mousePressed',it.x,it.y,'left',1); await mouse('mouseReleased',it.x,it.y,'left',1); await sleep(350);
const clip=await evalJs(`window.__clip`);
check('S3 复制文本保留换行',clip===selTxt&&(clip.match(/\n/g)||[]).length>=2,{clipLen:clip.length,clipNL:(clip.match(/\n/g)||[]).length,selNL:lineCnt});
// 搜索选中：应归一为单行
await mouse('mousePressed',seg.x2,seg.y2,'right',1); await mouse('mouseReleased',seg.x2,seg.y2,'right',1); await sleep(300);
const fi=await evalJs(`(()=>{const b=[...document.querySelectorAll('.reader-ctx .rc-item')].find(x=>x.dataset.act==='find');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mousePressed',fi.x,fi.y,'left',1); await mouse('mouseReleased',fi.x,fi.y,'left',1); await sleep(500);
const seed=await evalJs(`document.querySelector('#search-input')?.value||''`);
check('S4 搜索预填无换行（归一单行）',seed.length>0&&!seed.includes('\n'),seed);
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'}); await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'}); await sleep(300);
await evalJs(`window.getSelection().removeAllRanges()`);
await mouse('mouseMoved',1200,80); await sleep(300);
console.log('final',{mode:await evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`),ctx:await evalJs(`document.querySelectorAll('.reader-ctx').length`)});
console.log('RESULT pass',pass,'fail',fail);
ws.close();
