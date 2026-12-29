// Deterministic X fixtures, no real profile or outbound requests.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const tabsOnly = process.argv.includes('--tabs');
const quick = process.argv.includes('--quick');
const [label = 'candidate', dir = 'extension'] = process.argv.slice(2).filter(x => !x.startsWith('--'));
const extension = path.resolve(dir);
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'xpand-perf-'));
const output = 'artifacts/p0/' + label + '.json';
await fs.mkdir('artifacts/p0', { recursive: true });
const context = await chromium.launchPersistentContext(profile, {
  headless: true, channel: 'chromium', viewport: { width: 1050, height: 900 },
  args: dir === 'none' ? ['--disable-extensions'] :
    ['--disable-extensions-except=' + extension, '--load-extension=' + extension]
});
const report = { label, chrome: context.browser()?.version(), started: new Date(), results: [] };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fixture(page, modern) {
  const client = await context.newCDPSession(page);
  for (const domain of ['Performance', 'DOM', 'Profiler']) await client.send(domain + '.enable');
  await client.send('Profiler.setSamplingInterval', { interval: 2000 });
  const errors = [];
  await client.send("Emulation.setFocusEmulationEnabled",{enabled:false});
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('https://x.com/home');
  await page.evaluate(web => {
    window.long = 0;
    new PerformanceObserver(list => { window.long += list.getEntries().length; }).observe({ type: 'longtask' });
    const main = document.querySelector('main');
    if (web) main.setAttribute('data-virtualized','');
    window.populate = (start, size = 10) => {
      const data = [];
      for (let i = 0; i < size; i++) {
        const n = start + i, handle = 'demo' + n, name = '/'+handle, id = String(n + 10000);
        const url = name + '/status/' + id;
        const article = main.children[i] || main.appendChild(document.createElement('article'));
        const author = '<a class="author" href="'+name+'">Demo '+n+'</a>';
        const row = web
          ? '<div class="@container/post"><div id="r'+i+'-author">'+author+'</div><a id="r'+i+'-time" href="'+url+'">1h</a><button data-slot="xds-menu-trigger" aria-label="More">…</button></div>'
          : '<div><div data-testid="User-Name">'+author+'<a href="'+url+'"><time>1h</time></a></div><button data-testid="caret">…</button></div>';
        article.innerHTML = '<div>'+row+'</div><div class="text" '+(web?'id="r'+i+'-text"':'data-testid="tweetText"')+'>Sample '+n+'</div><div role="group"><div data-engagement-action="like"><button data-testid="like">Like</button></div></div>';
        if (!web) article.dataset.testid='tweet';
        data.push({ __typename:'Tweet', rest_id:id, core:{user_results:{result:{core:{screen_name:handle},relationship_counts:{followers:n+50},profile_bio:{description:'合成简介'+n}}}},
          views:{state:'EnabledWithCount',count:String(2000+n)},legacy:{created_at:new Date(Date.now()-3600000).toUTCString(),full_text:'Sample '+n}});
      }
      window.fixtureData = data;
      main.parentElement.scrollTop = (Math.floor(start/10)%2)*300;
      return fetch('/i/api/graphql/test/HomeTimeline').then(r=>r.json()).then(()=>true);
    };
  }, modern);
  const populate = (start, size) => page.evaluate(([n,k])=>window.populate(n,k), [start,size]);
  await page.route('https://x.com/i/api/graphql/test/HomeTimeline', async route => {
    const data = await page.evaluate(()=>window.fixtureData);
    return route.fulfill({ json:{data} });
  });
  await populate(0); await sleep(300);
  async function metrics() {
    const {metrics} = await client.send('Performance.getMetrics');
    return Object.fromEntries(metrics.map(m=>[m.name,m.value]));
  }
  let start, before;
  async function begin() {
    await client.send('HeapProfiler.collectGarbage');
    await page.evaluate(()=>window.long=0);
    before = await metrics(); start = Date.now();
    await client.send('Profiler.start');
  }
  async function finish(scenario) {
    const elapsed = Date.now()-start;
    const {profile} = await client.send('Profiler.stop');
    const parents = new Map(), nodes = new Map();
    for (const node of profile.nodes) {
      nodes.set(node.id,node);
      for(const id of node.children||[]) parents.set(id,node.id);
    }
    let sampled = 0;
    for(const id of profile.samples||[]) {
      for(let p=id;p;p=parents.get(p)) if(nodes.get(p)?.callFrame.url.startsWith('chrome-extension://')) {sampled++;break;}
    }
    const after = await metrics();
    await client.send('HeapProfiler.collectGarbage');
    const {detachedNodes} = await client.send('DOM.getDetachedDomNodes');
    const counts = await page.evaluate(()=>({long:window.long,nodes:document.querySelectorAll('*').length,
      cards:document.querySelectorAll('[data-xfc-inline-profile]').length,visible:document.visibilityState,focused:document.hasFocus()}));
    const record = {layout: modern?'new':'old',scenario,elapsed,...counts,
      heapMB:+((await metrics()).JSHeapUsedSize/1048576).toFixed(2),detached:detachedNodes.reduce((n,s)=>n+s.retainedNodeIds.length,0),
      scriptMs:Math.round((after.ScriptDuration-before.ScriptDuration)*1000),
      extensionMs:Math.round(sampled*(profile.endTime-profile.startTime)/1000/(profile.samples?.length||1)),errors:[...errors]};
    report.results.push(record); console.log(JSON.stringify(record));
    await fs.writeFile(output,JSON.stringify(report,null,2));
    if (dir === 'extension') {
      assert.deepEqual(record.errors, []);
      assert.ok(record.heapMB < 48 && record.detached <= 50, JSON.stringify(record));
      assert.ok(record.long <= 12 && record.scriptMs < 4000, JSON.stringify(record));
      assert.ok(record.nodes < 2500 && record.cards > 0 && record.cards <= 48, JSON.stringify(record));
      if (scenario === 'scroll-1000') {
        const first = report.results.find(r=>r.layout===record.layout && r.scenario==='scroll-250');
        assert.ok(record.heapMB < first.heapMB + 12, 'Retained heap grew >12 MiB in 750 posts');
      }
    }
    return record;
  }
  return {page,begin,finish,populate};
}
try {
  if(dir!=='none'&&!context.serviceWorkers().length) await context.waitForEvent('serviceworker');
  await context.route('**/*',route=>route.request().url()==='https://x.com/home'?route.fulfill({
    contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><style>article{min-height:145px}main{width:600px}</style><nav><a data-testid="AppTabBar_Profile_Link" aria-label="Profile" href="/owner">Owner</a></nav><div style="overflow:auto;height:820px"><main></main></div>'
  }):route.abort());
  const groups = [];
  for(const modern of [false,true]) groups.push(await fixture(await context.newPage(),modern));
  if(!quick && !tabsOnly){
    await Promise.all(groups.map(g=>g.begin()));
    await sleep(301000);
    for(const g of groups) await g.finish('idle');
  }
  for(const [index,g] of groups.entries()){
    const {page,begin,finish,populate}=g;
    await page.bringToFront();
    if (!tabsOnly) {
      for(let part=0;part<4;part++){
        await begin();
        for(let i=0;i<25;i++){
          await populate(10+part*250+i*10);
          await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
        }
        await sleep(200);
        await finish('scroll-'+((part+1)*250));
      }
      await begin();
      await populate(2001,100);
      await sleep(1200);
      await finish('burst-100');
      await page.evaluate(()=>document.querySelectorAll('article:nth-child(n+11)').forEach(n=>n.remove()));
      await sleep(200);
      await begin();
      await page.evaluate(async n=>{
        for(let i=0;i<n;i++){
          for(const node of document.querySelectorAll('.text,.author')) node.innerHTML=i%2?'<font><font>Translation</font></font>':'<span>原文</span>';
          for(const card of document.querySelectorAll('[data-xfc-inline-profile]'))card.remove();
          await new Promise(r=>requestAnimationFrame(()=>r()));
        }
      },quick?50:180);
      await sleep(2300);
      await finish('translation');
      await begin();
      for(let i=0;i<50;i++){
        await page.evaluate(i=>{history.pushState(null,'',['/home','/demo1/status/10001','/demo2'][i%3]);dispatchEvent(new PopStateEvent('popstate'));},i);
        await populate(1010+i*10);
        await sleep(40);
      }
      await sleep(300);
      await finish('route-50');
    }
    if(!quick){
      const tabs=[g];
      await page.bringToFront();
      const target = await context.newCDPSession(page);
      for(let i=1;i<10;i++) {
        const pending = context.waitForEvent('page');
        await target.send('Target.createTarget',{url:'about:blank',background:true});
        tabs.push(await fixture(await pending,!!index));
      }
      if (dir!=='none') {
        const active = await context.serviceWorkers()[0].evaluate(async()=>(await chrome.tabs.query({})).map(tab=>tab.active));
        assert.equal(active.filter(Boolean).length,1);
        assert.ok(active.filter(value=>!value).length>=9);
        report.activeTabs = active;
      }
      await Promise.all(tabs.map(t=>t.begin()));
      for(let i=0;i<10;i++){await Promise.all(tabs.map(t=>t.populate(1700+i*10))); await sleep(110);}
      await sleep(1200);
      for(const [i,t] of tabs.entries()){await t.finish('tab-'+i);if(i)await t.page.close();}
    }
  }
} finally {await context.close();await fs.rm(profile,{recursive:true,force:true});}
