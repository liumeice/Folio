/* 脚注铅笔定位端到端（用户样例 markdown样例.md）：注入渲染，synthetic pointermove 拿铅笔行号，
 * 点铅笔验编辑器 gutter 与 toast 行号（行号坐标断言与文档内容无关）。 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0;
function check(n,ok,d){ok?(pass++,console.log('PASS',n)):(fail++,console.log('FAIL',n,JSON.stringify(d??'')))}
const fs=await import('node:fs');
const MD=fs.readFileSync(process.env.HOME+'/Downloads/markdown样例.md','utf8');
const targets=await fetch('http://127.0.0.1:9335/json').then(r=>r.json());
const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const evalJs=async(expr,awaitP=false)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:awaitP});
  if(r.result.exceptionDetails)console.log('EVALERR',(r.result.exceptionDetails.exception?.description||'').split('\n')[0]);
  return r.result.result?.value;};
const mode=()=>evalJs(`document.querySelector('.seg button.on')?.textContent?.trim()`);

await send('Page.reload',{ignoreCache:true});
await sleep(3800);
for(let i=0;i<20;i++){ if(await evalJs(`!!document.querySelector('article [data-line-start]')`)) break; await sleep(700); }
const inj=await evalJs(`(async()=>{const {mdToHtml}=await import('/src/lib/md.ts');
  document.querySelector('article').innerHTML=mdToHtml(${JSON.stringify(MD)});
  const li=document.querySelector('article .footnotes li[data-line-start]');
  return li?{n:document.querySelectorAll('.footnotes li[data-line-start]').length,start:li.dataset.lineStart}:null})()`,true);
console.log('injected',JSON.stringify(inj));
check('脚注 li 带行锚（首枚 start=106）',inj&&inj.n>=2&&inj.start==='106',inj);

for(const [want,sel] of [['106','#fn-1'],['120','#fn-2']]){
  // 合成 pointermove：当帧 rect，避免滚动重放竞态
  const r1=await evalJs(`(()=>{const e=document.querySelector('article .footnotes li${sel}');e.scrollIntoView({block:'nearest'});return true})()`);
  await sleep(400);
  const hover=await evalJs(`(()=>{const e=document.querySelector('article .footnotes li${sel}');const r=e.getBoundingClientRect();
    const x=r.left+r.width*0.4,y=r.top+r.height/2;
    e.dispatchEvent(new PointerEvent('pointermove',{clientX:x,clientY:y,bubbles:true}));
    const p=document.querySelector('.read-pencil');
    return {start:e.dataset.lineStart,on:p.classList.contains('on'),line:p.dataset.line,top:p.style.top}})()`);
  console.log('hover',sel,JSON.stringify(hover));
  check('脚注 '+sel+' 悬停铅笔行='+want,hover.on&&hover.line===want,hover);
  await evalJs(`document.querySelector('.read-pencil').click()`); await sleep(1300);
  const g=await evalJs(`(()=>{const gg=[...document.querySelectorAll('.cm-gutterElement')].find(x=>x.classList.contains('cm-activeLineGutter'));return gg?Number(gg.textContent)-1:null})()`);
  check('脚注 '+sel+' 进编辑落行 '+Number(want),(await mode())==='编辑'&&g===Number(want),{g,want:Number(want)});
  const toasts=await evalJs(`[...document.querySelectorAll('.toast')].map(x=>x.textContent).join('|')`);
  check('脚注 '+sel+' toast=第 '+(Number(want)+1)+' 行',toasts.includes('第 '+(Number(want)+1)+' 行'),toasts);
  await evalJs(`document.querySelectorAll('.seg button')[0]?.click()`); await sleep(600);
  await evalJs(`(()=>{const d=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='放弃修改');if(d&&d.offsetParent)d.click();return true})()`); await sleep(500);
}

await send('Page.reload',{ignoreCache:true}); await sleep(2500);
console.log('final mode',await mode());
console.log('RESULT pass',pass,'fail',fail);
ws.close();
