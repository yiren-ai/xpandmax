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
