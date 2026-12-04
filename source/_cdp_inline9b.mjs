/* 对照：同一阅读位置下，顶部「编辑」按钮 vs 铅笔进编辑 的 editorTop 差值应一致（同口径=通过） */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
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
const editorTop=()=>evalJs(`(()=>{const v=document.querySelector('.cm-content')?.cmTile?.view;if(!v)return null;
  const lb=v.lineBlockAtHeight(v.scrollDOM.scrollTop+2);return v.state.doc.lineAt(lb.from).number-1})()`);
const readerTop=()=>evalJs(`(()=>{const v=document.querySelector('.view');const vr=v.getBoundingClientRect();
  const es=[...document.querySelectorAll('article [data-line-start]')].filter(e=>{const r=e.getBoundingClientRect();return r.bottom>vr.top+4});
  return es.length?Number(es[0].dataset.lineStart):null})()`);
// 精确阅读顶行（同 store 口径）：caretRangeFromPoint 视口顶+2 处解析
const readerTopExact=()=>evalJs(`(()=>{const v=document.querySelector('.view');const vr=v.getBoundingClientRect();
  const x=vr.left+vr.width/2;const cr=document.caretRangeFromPoint(x,vr.top+6);
  if(cr){const blk=cr.startContainer.parentElement?.closest('[data-line-start]');if(blk){
    const lh=parseFloat(getComputedStyle(blk).lineHeight)||20;const r=blk.getBoundingClientRect();
    return Number(blk.dataset.lineStart)+Math.max(0,Math.round((vr.top+6-r.top)/lh))}}
  const es=[...document.querySelectorAll('article [data-line-start]')].filter(e=>{const r=e.getBoundingClientRect();return r.bottom>vr.top+4});
  return es.length?Number(es[0].dataset.lineStart):null})()`);
async function atTop(scrollTo){ await evalJs(`document.querySelector('.view').scrollTop=${scrollTo}`); await sleep(500); }
let pass=0,fail=0;
function check(n,ok,d){ok?(pass++,console.log('PASS',n)):(fail++,console.log('FAIL',n,JSON.stringify(d??'')))}

// 找一个稳定滚动位（中部）
const ST=await evalJs(`Math.round(document.querySelector('.view').scrollHeight/2)`);
for(const scroll of [ST, ST+1200]){
  await evalJs(`(()=>{document.querySelectorAll('.seg button')[0].click();return true})()`); await sleep(500);
  await atTop(scroll);
  const rt=await readerTop(), rtEx=await readerTopExact();
  // 顶部按钮进编辑
  await evalJs(`(()=>{document.querySelectorAll('.seg button')[1].click();return true})()`); await sleep(1200);
  const etBtn=await editorTop();
  // 回阅读（预览，位置不变）
  await evalJs(`(()=>{document.querySelectorAll('.seg button')[0].click();return true})()`); await sleep(600);
  await atTop(scroll);
  // 铅笔进编辑（目标=视口中一个 li）
  const li=await evalJs(`(()=>{const es=[...document.querySelectorAll('article li[data-line-start]')].filter(x=>x.textContent.trim().length>6);const v=document.querySelector('.view');const vr=v.getBoundingClientRect();
    const e=es.find(x=>{const r=x.getBoundingClientRect();return r.top>vr.top+vr.height*0.4&&r.bottom<vr.bottom-10});
    if(!e)return null;const r=e.getBoundingClientRect();return {line:Number(e.dataset.lineStart),x:r.x+50,y:r.y+r.height/2}})()`);
  if(!li){console.log('SKIP no li at',scroll);continue;}
  await mouse('mouseMoved',li.x,li.y); await sleep(200);
  await evalJs(`document.querySelector('.read-pencil').click()`); await sleep(1300);
  const etPen=await editorTop(); const g=await evalJs(`(()=>{const gg=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));return gg?Number(gg.textContent)-1:null})()`);
  console.log('scroll',scroll,{readerTop:rt,readerTopExact:rtEx,btnTop:etBtn,pencilTop:etPen,target:li.line,cursor:g});
  check('顶行同步同口径（|btn-pen|≤3）',etBtn!=null&&etPen!=null&&Math.abs(etBtn-etPen)<=3,{etBtn,etPen});
  check('两者都≈阅读精确顶行（±3）',rtEx!=null&&Math.abs((etBtn??1e9)-rtEx)<=3&&Math.abs((etPen??1e9)-rtEx)<=3,{rtEx,etBtn,etPen});
  check('光标=目标行',g===li.line,{g,want:li.line});
}
// 现场恢复
await evalJs(`(()=>{document.querySelectorAll('.seg button')[0].click();return true})()`); await sleep(500);
await mouse('mouseMoved',1200,80); await sleep(300);
console.log('RESULT pass',pass,'fail',fail);
ws.close();
