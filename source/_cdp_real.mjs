/* 真 WebView2 窗口取证：任务清单 li 的真实结构/样式/命中规则 */
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const targets=await fetch('http://127.0.0.1:9223/json').then(r=>r.json());
const page=targets.find(t=>t.type==='page');
console.log('target:',page.title,page.url);
const ws=new WebSocket(page.webSocketDebuggerUrl);
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await new Promise(r=>ws.onopen=r);
const ev=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true});
  if(r.result.exceptionDetails)console.log('ERR',(r.result.exceptionDetails.exception?.description||'').split('\n')[0]);
  return r.result.result?.value;};
await sleep(1500);
console.log('ua:', await ev(`navigator.userAgent`));
const dom=await ev(`(()=>{const lis=[...document.querySelectorAll('article li[data-task],article li.task,article li.done')];
  const head=lis.slice(0,3).map(li=>({cls:li.className,parent:li.parentElement.tagName+'.'+String(li.parentElement.className).split(' ')[0],
    kids:[...li.children].map(c=>c.tagName+'.'+String(c.className).split(' ')[0]),
    liDisp:getComputedStyle(li).display,liML:getComputedStyle(li).marginLeft,
    cbxDisp:li.querySelector('.cbx')?getComputedStyle(li.querySelector('.cbx')).display:null,
    matchesTask:li.matches('.prose li.task'),matchesHas:(()=>{try{return li.matches('li:has(>.cbx)')}catch(e){return 'ERR:'+e.message}})()}));
  return {n:lis.length,head,articleCls:document.querySelector('article')?.className}})()`);
console.log('DOM:',JSON.stringify(dom,null,1));
/* 命中规则（真 CSS 引擎视角） */
await send('CSS.enable').catch(()=>{});
const docR=await send('DOM.getDocument',{depth:-1});
const q=await send('DOM.querySelector',{nodeId:docR.result.root.nodeId,selector:'article li[data-task]'});
if(q.result?.nodeId){
  const ms=await send('CSS.getMatchedStylesForNode',{nodeId:q.result.nodeId});
  const rules=(ms.result?.matchedCSSRules||[]).map(r=>r.rule);
  const relevant=rules.filter(r=>String(r.selectorList?.text||'').includes('cbx')||String(r.selectorList?.text||'').includes('task')||String(r.selectorList?.text||'').includes('li'));
  console.log('MATCHED relevant rules:');
  for(const r of relevant) { console.log(' sel:',r.selectorList?.text,'| origin:',r.origin,'| style:',(r.style?.cssProperties||[]).map(p=>p.name+':'+p.value).join(';').slice(0,200)); }
}else console.log('no node for matched styles');
ws.close();