const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const wait = () => new Promise(r=>setTimeout(r,90));
const row = n => '<article><div data-testid="User-Name"><a href="/demo'+n+'">demo</a><a href="/demo'+n+'/status/'+n+'"><time>1h</time></a></div></article>';
function setup(t,html){
  const {window:w}=new JSDOM(html,{url:'https://x.com/home',runScripts:'outside-only',pretendToBeVisual:true});
  const observers=[];
  w.MutationObserver=class extends w.MutationObserver{constructor(cb){super(cb); observers.push(this);}};
  t.after(()=>{observers.forEach(o=>o.disconnect());w.close();});
  w.postMessage=data=>w.dispatchEvent(new w.MessageEvent('message',{data,source:w,origin:w.location.origin}));
  for(const file of ['pace','content','velocity']) w.eval(fs.readFileSync('extension/'+file+'.js','utf8'));
  function send(start,count){
    const ids=Array.from({length:count},(_,i)=>start+i);
    const channel='x-follower-count-v1';
    w.postMessage({channel,type:'counts',users:ids.map(n=>({handle:'demo'+n,count:n}))});
    w.postMessage({channel,type:'tweets',tweets:ids.map(n=>({id:String(n),observedAt:Date.now(),createdAt:Date.now()-10000,valid:true,views:n}))});
  }
  return {w,send,doc:w.document};
}
test('active author and post survive FIFO pressure past 5000 records',async t=>{
  const {doc,send}=setup(t,row(1));
  send(1,1);await wait();
  for(let i=2;i<5252;i+=250)send(i,250);
  await wait();
  assert.equal(doc.querySelectorAll('[data-xfc-velocity]').length,1);
  assert.equal(doc.querySelector('[data-xfc-count]')?.textContent,'1');
});
test('a failing post cannot suppress subsequent author or rate rendering',async t=>{
  const {w,doc,send}=setup(t,row(1)+row(2));
  w.addEventListener('error',event=>event.preventDefault());
  const first=doc.querySelector('article');
  first.querySelectorAll=()=>{throw new Error('simulated malformed post')};
  send(1,2);await wait();
  assert.equal(doc.querySelector('article:last-child [data-xfc-count]')?.textContent,'2');
  assert.ok(doc.querySelector('article:last-child [data-xfc-velocity]'));
});

for(const modern of [false,true]) test('health distinguishes ads, unavailable rows and expired data, modern='+modern,async t=>{
  const article=modern?'<article><div class="@container/post"><div id="p-author"><a href="/demo1">Demo</a></div><a id="p-time" href="/demo1/status/1">1h</a></div></article>':row(1);
  const ad=modern?'<li data-index="1" data-key="promoted-tweet-2"><article></article></li>':'<li data-testid="placementTracking"><article></article></li>';
  const {w,doc,send}=setup(t,'<ul><li>'+article+'</li>'+ad+ad+'</ul>');
  for(const n of doc.querySelectorAll('article'))n.getBoundingClientRect=()=>({height:100,bottom:100,top:0});
  send(1,1);await wait();
  const health=()=>w.xpandmaxPageHealth();
  assert.equal(health().posts,1);
  assert.equal(health().rateData,1);
  assert.equal(health().expiredRates,0);
  const now=Date.now();
  w.Date.now=()=>now+31*60*1000;
  w.dispatchEvent(new w.Event('popstate'));await wait();
  assert.equal(doc.querySelector('[data-xfc-velocity]'),null);
  assert.equal(health().expiredRates,1);
  assert.equal(health().expiredAuthors,1);
});

test('missing totals ignore legacy posts, embedded quotes and native detail analytics',async t=>{
  const detail='<article><div class="@container/post"><div><div data-anchor-to-hovered-child><a href="/demo1">Author</a></div></div>'+
    '<a data-base-ui-tooltip-trigger href="/demo1/status/1">now</a><a href="/demo1/status/1/analytics">統計</a></div></article>';
  const quote='<div data-slot="embedded-tweet-frame" role="link" data-href="/demo3/status/3">'+row(3)+'</div>';
  const {w,send}=setup(t,detail+row(2)+quote);
  w.history.replaceState(null,'','/demo1/status/1');
  w.Element.prototype.getBoundingClientRect=()=>({top:0,bottom:50,height:50});
  w.Element.prototype.getClientRects=()=>[{}];
  send(1,3);await wait();
  const s=w.xpandmaxPageHealth();
  assert.deepEqual([s.posts,s.rates,s.missingViews],[2,2,0]);
  assert.equal(Object.keys(s).length,17); // prior 16 counters plus missingViews
});
