/* B 段补验：插桩捕获 clipboard.writeText 实参=选中词；另试真剪贴板（grant+focus） */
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
const P=await evalJs(`(()=>{const e=[...document.querySelectorAll('article p[data-line-start]')].find(x=>{const r=x.getBoundingClientRect();
  return r.height>40&&x.textContent.trim().length>40&&!x.querySelector('a,img,.cbx')&&r.top>150&&r.bottom<680});
  const r=e.getBoundingClientRect();return {x:r.left+80,y:r.top+Math.round(r.height/2)}})()`);
await evalJs(`(()=>{window.__clip='(unset)';const oc=navigator.clipboard&&navigator.clipboard.writeText?navigator.clipboard.writeText.bind(navigator.clipboard):null;
  if(navigator.clipboard){navigator.clipboard.writeText=(t)=>{window.__clip=t;return oc?oc(t):Promise.reject(new Error('no clip'))}}return !!navigator.clipboard})()`);
await mouse('mousePressed',P.x,P.y,'left',1); await mouse('mouseReleased',P.x,P.y,'left',1);
await mouse('mousePressed',P.x,P.y,'left',2); await mouse('mouseReleased',P.x,P.y,'left',2); await sleep(200);
const word=await evalJs(`window.getSelection().toString().trim()`);
await mouse('mousePressed',P.x,P.y,'right',1); await mouse('mouseReleased',P.x,P.y,'right',1); await sleep(280);
const it=await evalJs(`(()=>{const b=[...document.querySelectorAll('.reader-ctx .rc-item')].find(x=>x.dataset.act==='copy');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,disabled:b.disabled}})()`);
await mouse('mousePressed',it.x,it.y,'left',1); await mouse('mouseReleased',it.x,it.y,'left',1); await sleep(350);
const clip=await evalJs(`window.__clip`);
console.log('word=',JSON.stringify(word),'writeText arg=',JSON.stringify(clip));
check('B4 writeText 实参=选中词（非整段）',clip===word&&word.length>0&&word.length<20,{clip,word});
check('B5 菜单已关闭',await evalJs(`document.querySelectorAll('.reader-ctx').length`)===0);
// 真剪贴板 best-effort：grant + bringToFront + 再点一次
await send('Browser.grantPermissions',{permissions:['clipboard-read','clipboard-write'],origin:'http://localhost:5173'}).catch(e=>console.log('grant fail',String(e).slice(0,60)));
await send('Page.bringToFront').catch(()=>{});
await sleep(200);
const clipReal=await evalJs(`navigator.clipboard.readText().catch(e=>String(e))`,true);
console.log('real clipboard read=',JSON.stringify(clipReal));
if(clipReal===word)console.log('EXTRA: 真剪贴板验证也通过');
await evalJs(`window.getSelection().removeAllRanges()`);
console.log('RESULT pass',pass,'fail',fail);
ws.close();
