/* 2026-12-01 书签编辑窗：焦点/快捷键/删除二次确认/窗口内定位 + 右键打开所在目录 */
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
const mouse=async(type,x,y,button='none',cc=0,mods=0)=>send('Input.dispatchMouseEvent',{type,x,y,button,clickCount:cc,modifiers:mods});
const leftClick=async(x,y)=>{await mouse('mouseMoved',x,y);await sleep(50);await mouse('mousePressed',x,y,'left',1);await mouse('mouseReleased',x,y,'left',1);};
const rightClick=async(x,y)=>{await mouse('mouseMoved',x,y);await sleep(50);await mouse('mousePressed',x,y,'right',1);await mouse('mouseReleased',x,y,'right',1);};
const key=async(k,code,mods=0)=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code,windowsVirtualKeyCode:k==='Escape'?27:13,modifiers:mods});await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code,windowsVirtualKeyCode:k==='Escape'?27:13,modifiers:mods});};
const shot=async(n)=>{const r=await send('Page.captureScreenshot',{format:'png'});const fs=await import('node:fs');fs.writeFileSync(n,Buffer.from(r.result.data,'base64'));};

await evalJs(`Object.keys(localStorage).filter(k=>k.startsWith('folio-bmk:')).forEach(k=>localStorage.removeItem(k))`);
await send('Page.reload',{ignoreCache:true}); await sleep(3200);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article p[data-line-start]')`)) break; await sleep(500); }

const selectWord=async(needle)=>{
  const r=await evalJs(`(()=>{const p=[...document.querySelectorAll('article p[data-line-start]')].find(x=>x.textContent.includes(${JSON.stringify(needle)})&&x.getBoundingClientRect().height>0);
    if(!p)return null;const w=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);let t;while((t=w.nextNode())){if((t.nodeValue||'').includes(${JSON.stringify(needle)}))break;}
    if(!t)return null;const i=t.nodeValue.indexOf(${JSON.stringify(needle)});const rg=document.createRange();rg.setStart(t,i);rg.setEnd(t,i+${JSON.stringify(needle)}.length);
    const s=getSelection();s.removeAllRanges();s.addRange(rg);const b=rg.getBoundingClientRect();return {quote:s.toString(),x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  return r;
};
const menuItemRect=async(act)=>evalJs(`(()=>{const b=document.querySelector('.reader-ctx [data-act="${act}"]');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,label:b.querySelector('.rc-label')?.textContent,disabled:b.disabled}})()`);
const popRect=()=>evalJs(`(()=>{const p=document.querySelector('.anno-pop');if(!p)return null;const r=p.getBoundingClientRect();return {l:Math.round(r.left),t:Math.round(r.top),r:Math.round(r.right),b:Math.round(r.bottom),w:Math.round(r.width),h:Math.round(r.height),vw:innerWidth,vh:innerHeight}})()`);
const inside=(r)=>r&&r.l>=7&&r.t>=7&&r.r<=r.vw-7&&r.b<=r.vh-7;

/* A. 新建书签：打开即聚焦输入区；Esc 取消 */
const a=await selectWord('Folio');
await rightClick(a.x,a.y); await sleep(350);
let mi=await menuItemRect('bookmark');
console.log('menuBookmark',JSON.stringify(mi));
await leftClick(mi.x,mi.y); await sleep(450);
const focus=await evalJs(`(()=>{const ta=document.querySelector('.anno-pop textarea');return {active:document.activeElement===ta,blink:ta?ta.matches(':focus'):false}})()`);
console.log('focus',JSON.stringify(focus));
check('A1 打开编辑窗焦点落在输入区',focus&&focus.active===true,focus);
await shot('_v229_popup_focus.png');
await key('Escape','Escape'); await sleep(400);
check('A2 Esc 取消关闭编辑窗并撤回新书签',await evalJs(`!document.querySelector('.anno-pop')&&document.querySelectorAll('.anno-mark').length===0`));

/* B. Ctrl+Enter 保存 */
const b=await selectWord('Folio');
await rightClick(b.x,b.y); await sleep(350);
mi=await menuItemRect('bookmark'); await leftClick(mi.x,mi.y); await sleep(450);
await key('Enter','Enter',2); await sleep(450);
check('B1 Ctrl+Enter 保存并关闭编辑窗',await evalJs(`!document.querySelector('.anno-pop')&&document.querySelectorAll('.anno-mark').length===1`));

/* C. 删除二次确认：第一次点垃圾桶只进入确认态；Esc 取消确认；再点才删除 */
const mark=await evalJs(`(()=>{const m=document.querySelector('.anno-mark');const r=m.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await leftClick(mark.x,mark.y); await sleep(450);
const trash=await evalJs(`(()=>{const b=document.querySelector('.anno-pop-actions .anno-del');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await leftClick(trash.x,trash.y); await sleep(300);
const ask1=await evalJs(`({ask:document.querySelector('.anno-del-ask')?.textContent||null,marks:document.querySelectorAll('.anno-mark').length,pop:!!document.querySelector('.anno-pop')})`);
console.log('ask1',JSON.stringify(ask1));
check('C1 第一次点删除进入二次确认（尚未删除）',ask1.ask==='确认删除？'&&ask1.marks===1&&ask1.pop,ask1);
await key('Escape','Escape'); await sleep(300);
const ask2=await evalJs(`({ask:document.querySelector('.anno-del-ask')?.textContent||null,pop:!!document.querySelector('.anno-pop'),marks:document.querySelectorAll('.anno-mark').length})`);
check('C2 Esc 先取消删除确认，编辑窗保留',ask2.ask===null&&ask2.pop&&ask2.marks===1,ask2);
const trash2=await evalJs(`(()=>{const b=document.querySelector('.anno-pop-actions .anno-del');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await leftClick(trash2.x,trash2.y); await sleep(250);
const confirm=await evalJs(`(()=>{const b=document.querySelector('.anno-pop-actions .anno-del');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await leftClick(confirm.x,confirm.y); await sleep(450);
const afterDel=await evalJs(`({pop:!!document.querySelector('.anno-pop'),marks:document.querySelectorAll('.anno-mark').length})`);
check('C3 确认后删除成功',!afterDel.pop&&afterDel.marks===0,afterDel);

/* D. 右键「打开所在目录」（浏览器 mock 提示不可用） */
await evalJs(`document.getSelection()?.removeAllRanges()`); await sleep(150);
await rightClick(b.x,b.y); await sleep(350);
const rev=await menuItemRect('reveal');
console.log('reveal',JSON.stringify(rev));
check('D1 右键菜单含「打开所在目录」',!!rev&&rev.label==='打开所在目录',rev);
await leftClick(rev.x,rev.y); await sleep(450);
const toast=await evalJs(`document.querySelector('.toast-zone')?.textContent||''`);
console.log('toast',JSON.stringify(toast.slice(0,60)));
check('D2 动作已触发（浏览器 demo 提示）',toast.includes('资源管理器'),toast);

/* E. 小窗口 + 底部书签：编辑窗始终夹在窗口内 */
await send('Emulation.setDeviceMetricsOverride',{width:640,height:360,deviceScaleFactor:1,mobile:false});
await sleep(800);
const c=await evalJs(`(()=>{const v=document.querySelector('.view');v.scrollTop=Math.max(0,v.scrollHeight-v.clientHeight-320);return v.scrollTop})()`);
await sleep(400);
const d=await evalJs(`(()=>{const v=document.querySelector('.view');const vr=v.getBoundingClientRect();
  // 直接从视口底部附近取词：caretRangeFromPoint 命中最近的文本
  for(const dy of [60,90,120,150,180]){
    const x=vr.left+Math.min(260,vr.width-60), y=vr.bottom-dy;
    let rg=document.caretRangeFromPoint?document.caretRangeFromPoint(x,y):null;
    if(!rg){const cp=document.caretPositionFromPoint?.(x,y);if(cp&&cp.offsetNode&&cp.offsetNode.nodeType===3){rg=document.createRange();rg.setStart(cp.offsetNode,cp.offset);}}
    if(!rg||!rg.startContainer||rg.startContainer.nodeType!==3)continue;
    const t=rg.startContainer;const i=Math.max(0,t.nodeValue.search(/\\S/));if(t.nodeValue.trim().length<6)continue;
    const r2=document.createRange();r2.setStart(t,i);r2.setEnd(t,Math.min(t.nodeValue.length,i+6));
    const s=getSelection();s.removeAllRanges();s.addRange(r2);const b=r2.getBoundingClientRect();
    if(b.height>0)return {x:b.x+b.width/2,y:b.y+b.height/2,quote:s.toString()};
  }
  return null})()`);
console.log('bottomSel',JSON.stringify(d));
await rightClick(d.x,d.y); await sleep(350);
mi=await menuItemRect('bookmark'); await leftClick(mi.x,mi.y); await sleep(500);
const p1=await popRect(); console.log('pop1',JSON.stringify(p1));
check('E1 小窗口底部打开时编辑窗在窗口内',inside(p1),p1);
// 输入长备注 → 自动增高后仍在窗口内
await evalJs(`(()=>{const ta=document.querySelector('.anno-pop textarea');ta.value='长备注'.repeat(120);ta.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
await sleep(600);
const p2=await popRect(); console.log('pop2',JSON.stringify(p2));
check('E2 长备注增高后仍在窗口内',inside(p2),p2);
await shot('_v229_small_popup.png');
// 窗口再缩小 → resize 后仍夹在窗口内
await send('Emulation.setDeviceMetricsOverride',{width:420,height:280,deviceScaleFactor:1,mobile:false});
await sleep(900);
const p3=await popRect(); console.log('pop3',JSON.stringify(p3));
check('E3 窗口缩小后仍在窗口内',inside(p3),p3);

/* 清理 */
await evalJs(`Object.keys(localStorage).filter(k=>k.startsWith('folio-bmk:')).forEach(k=>localStorage.removeItem(k))`);
await send('Emulation.clearDeviceMetricsOverride');
console.log('RESULT pass',pass,'fail',fail);
ws.close();