/* 勾选框-文本垂直居中验证 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0;
function check(n,ok,d){ok?(pass++,console.log('PASS',n)):(fail++,console.log('FAIL',n,JSON.stringify(d??'')))}
const fs=await import('node:fs');
const MD=fs.readFileSync('D:/AIProject/Folio/docs/设计方案/Folio-外部修改刷新方案-20261127.md','utf8');
const targets=await fetch('http://127.0.0.1:9335/json').then(r=>r.json());
const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const evalJs=async(expr,awaitP=false)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:awaitP});
  if(r.result.exceptionDetails)console.log('EVALERR',(r.result.exceptionDetails.exception?.description||'').split('\n')[0]);
  return r.result.result?.value;};
await send('Page.reload',{ignoreCache:true}); await sleep(3800);
for(let i=0;i<16;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
await evalJs(`(async()=>{const {mdToHtml}=await import('/src/lib/md.ts');
  document.querySelector('article').innerHTML=mdToHtml(${JSON.stringify(MD)});return true})()`,true);
await sleep(300);
const M=await evalJs(`(()=>{const lis=[...document.querySelectorAll('article li[data-task]')];
  const rows=lis.map((li,i)=>{const c=li.querySelector('.cbx').getBoundingClientRect();const t=li.querySelector('.tline').getBoundingClientRect();
    const lh=parseFloat(getComputedStyle(li).lineHeight)||28.7;const firstCenter=t.top+lh/2;
    return {i,lines:Math.round(t.height/lh),cbxCenter:+(c.top+c.height/2).toFixed(1),firstLineCenter:+firstCenter.toFixed(1),delta:+(c.top+c.height/2-firstCenter).toFixed(1)}});
  return rows})()`);
for(const r of M)console.log('item',r.i,'lines',r.lines,'Δ',r.delta,'px');
check('居中偏差全部 ≤1.5px',M.every(r=>Math.abs(r.delta)<=1.5),M);
check('单项与双行项均覆盖',M.some(r=>r.lines===1)&&M.some(r=>r.lines>=2),M.map(r=>r.lines));
await send('Page.reload',{ignoreCache:true}); await sleep(2200);
console.log('RESULT pass',pass,'fail',fail);
ws.close();