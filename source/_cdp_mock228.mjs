/* 2026-12-01 v0.3.0.228 验收（浏览器 mock 同源代码）：
 * ①选区不再弹浮动「标注」 ②右键菜单「添加书签」（无选区置灰）③悬停卡在编辑窗之上 */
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
const leftClick=async(x,y)=>{await mouse('mouseMoved',x,y);await sleep(60);await mouse('mousePressed',x,y,'left',1);await mouse('mouseReleased',x,y,'left',1);};
const rightClick=async(x,y)=>{await mouse('mouseMoved',x,y);await sleep(60);await mouse('mousePressed',x,y,'right',1);await mouse('mouseReleased',x,y,'right',1);};

/* 清空 mock 书签并刷新 */
await evalJs(`Object.keys(localStorage).filter(k=>k.startsWith('folio-bmk:')).forEach(k=>localStorage.removeItem(k))`);
await send('Page.reload',{ignoreCache:true}); await sleep(3000);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article p[data-line-start]')`)) break; await sleep(500); }

/* 选中第 5 行段落里的 “Folio” */
const sel=await evalJs(`(()=>{const p=document.querySelector('article p[data-line-start="4"]');const w=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);let t;while((t=w.nextNode())){if((t.nodeValue||'').includes('Folio'))break;}if(!t)return null;const i=t.nodeValue.indexOf('Folio');const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+5);const s=getSelection();s.removeAllRanges();s.addRange(r);const b=r.getBoundingClientRect();return {quote:s.toString(),x:b.x+b.width/2,y:b.y+b.height/2}})()`);
console.log('sel',JSON.stringify(sel));
check('S1 选区建立',!!sel&&sel.quote==='Folio',sel);
await sleep(500);
const barCount=await evalJs(`document.querySelectorAll('.anno-selbar').length`);
check('S2 选区不再弹浮动「标注」',barCount===0,barCount);

/* 右键 → 菜单「添加书签」 */
await rightClick(sel.x,sel.y); await sleep(400);
const menu=await evalJs(`(()=>{const m=document.querySelector('.reader-ctx');if(!m)return null;return {items:[...m.querySelectorAll('.rc-item')].map(b=>({act:b.dataset.act,label:b.querySelector('.rc-label')?.textContent,disabled:b.disabled}))}})()`);
console.log('menu',JSON.stringify(menu));
check('M1 右键菜单含「添加书签」',!!menu&&menu.items.some(i=>i.act==='bookmark'&&i.label==='添加书签'),menu);
check('M2 有选区时「添加书签」可用',menu&&menu.items.find(i=>i.act==='bookmark')?.disabled===false,menu);
check('M3 其余菜单项保留',menu&&['edit','copy','find'].every(a=>menu.items.some(i=>i.act===a)),menu);
const bmItem=await evalJs(`(()=>{const b=document.querySelector('.reader-ctx [data-act="bookmark"]');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await leftClick(bmItem.x,bmItem.y); await sleep(500);
const pop=await evalJs(`(()=>{const p=document.querySelector('.anno-pop');if(!p)return null;return {title:p.querySelector('.anno-pop-sec')?.textContent,line:p.querySelector('.anno-pop-line')?.textContent,marks:document.querySelectorAll('.anno-mark').length}})()`);
console.log('pop',JSON.stringify(pop));
check('M4 点「添加书签」建书签并开编辑窗（标题=选择文本）',!!pop&&pop.title==='Folio',pop);
check('M5 行号=第 5 行',pop&&pop.line==='第 5 行',pop);

/* 悬停旗标：悬停卡应在编辑窗之上（z-index 235 > 230） */
const mark=await evalJs(`(()=>{const m=document.querySelector('.anno-mark');if(!m)return null;const r=m.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await mouse('mouseMoved',mark.x-40,mark.y); await sleep(100);
await mouse('mouseMoved',mark.x,mark.y); await sleep(400);
const layer=await evalJs(`(()=>{const t=document.querySelector('.anno-tip');const p=document.querySelector('.anno-pop');const m=document.querySelector('.anno-mark');if(!t)return null;const tr=t.getBoundingClientRect();const at=document.elementFromPoint(tr.x+tr.width/2,tr.y+tr.height/2);return {tipZ:getComputedStyle(t).zIndex,popZ:p?getComputedStyle(p).zIndex:null,tipText:t.querySelector('.anno-tip-sec')?.textContent,at:at?at.className:null,markRight:Math.round(m.getBoundingClientRect().right),tipRight:Math.round(tr.right)}})()`);
console.log('layer',JSON.stringify(layer));
check('T1 编辑窗打开时悬停旗标仍弹卡',!!layer&&layer.tipText==='Folio',layer);
check('T2 悬停卡层级高于编辑窗',layer&&Number(layer.tipZ)>Number(layer.popZ),layer);
check('T3 悬停卡命中测试可见（未被编辑窗遮挡）',layer&&/anno-tip/.test(layer.at||''),layer);

/* 取消新建（x 图标）→ 书签撤回 */
const x=await evalJs(`(()=>{const b=[...document.querySelectorAll('.anno-pop-actions button')].find(x=>x.querySelector('use')?.getAttribute('href')==='#i-x');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
if(x){await leftClick(x.x,x.y);await sleep(500);}
check('M6 取消后测试书签撤回',await evalJs(`document.querySelectorAll('.anno-mark').length`)===0);

/* 无选区：右键「添加书签」置灰 */
await evalJs(`document.getSelection()?.removeAllRanges()`);
await sleep(200);
await rightClick(sel.x,sel.y); await sleep(400);
const menu2=await evalJs(`(()=>{const m=document.querySelector('.reader-ctx');if(!m)return null;const b=m.querySelector('[data-act="bookmark"]');return {exists:!!b,disabled:b?.disabled}})()`);
console.log('menu2',JSON.stringify(menu2));
check('M7 无选区时「添加书签」置灰',menu2&&menu2.exists&&menu2.disabled===true,menu2);
await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);

/* 现场清理：清 mock 书签 */
await evalJs(`Object.keys(localStorage).filter(k=>k.startsWith('folio-bmk:')).forEach(k=>localStorage.removeItem(k))`);
console.log('RESULT pass',pass,'fail',fail);
ws.close();