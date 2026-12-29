import assert from 'node:assert/strict';

const route = '/panel_writer/status/701';
const more = '<button class="more" data-slot="xds-menu-trigger" aria-label="More" aria-haspopup="menu"><svg width="18" height="18"><circle cx="9" cy="9" r="3"/></svg></button>';
const actions = '<div class="actions" role="group"><div data-engagement-action="like"><button>Like</button></div></div>';
const markup = `<!doctype html><html lang="zh-CN" data-theme="light"><meta charset="utf-8">
<style>
  body{background:white;font:14px/20px Arial}
  html[data-theme="dark"] body{background:rgb(15,20,25)}
  .post{container:post / inline-size;width:540px}
  .row{display:flex;align-items:center}
  .actions{display:flex;height:20px;margin-top:14px}
  .identity{display:flex;flex-wrap:wrap;padding-inline-start:48px}
  .name{display:flex;flex:1;min-width:0;align-items:center}
  .name a{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .handle{flex-basis:100%}
  .more{width:30px;height:20px;padding:0}
</style>
<nav><a href="/viewer" aria-label="Profile">Account</a></nav>
<main>
<article id="focal"><div id="panel" class="post @container/post">
  <div class="identity"><div class="name" data-anchor-to-hovered-child><a href="/panel_writer">Example Author</a></div>
    ${more}<div class="handle"><span>@panel_writer</span></div>
  </div>
  <a id="timestamp" data-base-ui-tooltip-trigger href="${route}">Today</a>
  <a href="${route}/analytics">統計</a>${actions}
</div></article>
<article id="regular">
  <div class="post row @container/post"><div id="r-author" class="name"><a href="/panel_writer">Second post</a></div>
    <a id="r-time" href="/panel_writer/status/702">1h</a>${more}</div>
  ${actions}
  <div role="link" data-slot="embedded-tweet-frame" data-href="/quoted/status/703">
    <article id="quote"><div class="row"><div data-anchor-to-hovered-child><span>@quoted</span></div>
      <span data-base-ui-tooltip-trigger>2h</span></div></article>
  </div>
</article>
<section><h1 data-article-part="title">Notes on building a reader</h1>
<div data-article-part="body"><p>This is a synthetic article with a translation control.</p></div></section>
</main></html>`;

export async function checkPostPanels(context, check) {
  const worker = context.serviceWorkers()[0];
  const previous = await worker.evaluate(() => chrome.storage.local.get('translationConfig'));
  const page = await context.newPage();
  const failures = [];
  const themeMs = {};
  const panelSamples = [];
  const expect = (ok, name, actual) => { if (!ok) failures.push({ name, actual }); };
  const settle = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  try {
    // Make the translation bar available even without an installed language
    // model. No biographies, activation or translation requests in this page.
    await worker.evaluate(() => chrome.storage.local.set({translationConfig:{provider:'google'}}));
    const posts = ['701','702','703'].map(id => ({
      __typename:'Tweet', rest_id:id, views:{count:'460000'},
      core:{user_results:{result:{core:{screen_name:id==='703'?'quoted':'panel_writer'},
        relationship_counts:{followers:1000},relationship_perspectives:{following:true}}}},
      counts:{favorite_count:100,bookmark_count:60},
      details:{created_at_ms:Date.now()-3600000,full_text:'Sample '+id}
    }));
    await page.route('https://x.com'+route, r=>r.fulfill({contentType:'text/html',body:markup}));
    await page.route('https://x.com/i/api/graphql/demo/Detail', r=>r.fulfill({json:{data:posts}}));
    await page.goto('https://x.com'+route);
    await page.evaluate(()=>fetch('/i/api/graphql/demo/Detail').then(r=>r.json()));
    await page.waitForFunction(()=>document.querySelectorAll('[data-xfc-velocity]').length===3
      && document.querySelector('[data-xfc-article-bar]'),null,{timeout:5000});
    await settle();

    for (const theme of ['dark','light']) {
      const state=await page.evaluate(async target=>{
        const start=performance.now();
        document.documentElement.dataset.theme=target;
        const stale=()=>[...document.querySelectorAll('[data-xfc-theme]')].filter(n=>n.dataset.xfcTheme!==target);
        while(stale().length && performance.now()-start<1000) await new Promise(r=>requestAnimationFrame(r));
        return {ms:Math.round(performance.now()-start),stale:stale().map(n=>n.getAttributeNames().find(k=>k.startsWith('data-xfc-'))),
          bar:document.querySelector('[data-xfc-article-bar]').dataset.xfcTheme};
      },theme);
      themeMs[theme] = state.ms;
      expect(!state.stale.length && state.bar===theme && state.ms<=1000,'theme '+theme,state);
    }

    const inspect = () => page.evaluate(()=>{
      const main=document.querySelector('#focal');
      return {height:main.offsetHeight, count:main.querySelector('[data-xfc-count]')?.textContent,
        controls:['inline-profile','velocity','special-follow','block'].map(k=>main.querySelectorAll('[data-xfc-'+k+']').length),
        extras:main.querySelectorAll('[data-xfc-views]').length};
    });
    const initial=await inspect();
    const complete=s=>s.count==='1,000' && s.controls.every(n=>n===1) && !s.extras;
    assert.ok(complete(initial),JSON.stringify(initial));
    const changeRoute=async path=>{
      await page.evaluate(path=>{history.pushState({},'',path);dispatchEvent(new PopStateEvent('popstate'));},path);
      await settle();
      return inspect();
    };
    for(const suffix of ['/photo/1','/video/1','/analytics','/people']){
      for(const path of [route+suffix,route]){
        const s=await changeRoute(path);
        expect(complete(s)&&s.height===initial.height,'stable '+path,s);
      }
    }
    await page.locator('#timestamp').evaluate(a=>a.href+='/history');
    await settle();
    const edited=await inspect();
    expect(complete(edited),'edited timestamp',edited);
    for(const suffix of ['/quotes','/history','/other']){
      const s=await changeRoute(route+suffix);
      expect(s.controls.every(n=>n===0),'exclude '+suffix,s);
    }
    const other=await changeRoute('/panel_writer/status/709/photo/1');
    expect(other.controls.every(n=>n===0),'exclude different ID',other);
    await page.locator('#timestamp').evaluate((a,path)=>a.href=path,route);
    await changeRoute(route+'/photo/1');
    // A route failure must not prevent independent geometry comparisons.
    if (!complete(await inspect())) await changeRoute(route);
    for (const width of [501,460,459,454,453,360,317,280,279]) {
      await page.evaluate(w=>document.querySelectorAll('.post').forEach(n=>n.style.width=w+'px'),width);
      await settle();
      const r=await page.evaluate(()=>{
        const visible=selector=>[...document.querySelectorAll(selector)].filter(n=>n.getClientRects().length).length;
        const box=s=>document.querySelector('#panel '+s).getBoundingClientRect();
        const rate=box('[data-xfc-velocity]'), name=box('.name a'), handle=box('.handle span');
        const icons=[...document.querySelectorAll('#panel .identity button svg')].filter(n=>n.getClientRects().length);
        const hits=b=>rate.left<b.right&&rate.right>b.left&&rate.top<b.bottom&&rate.bottom>b.top;
        return {name:name.width,signals:visible('#r-time + [data-xfc-velocity-group] [data-xfc-signal]'),
          follow:visible('#panel [data-xfc-follow]'), block:visible('#regular > .row [data-xfc-block]'),
          tooltip:document.querySelector('#panel [data-xfc-velocity]').title,
          inline:Math.abs(rate.top-handle.top)<5 && rate.left>=handle.right,
          icons:icons.length, collision:hits(name)||hits(handle)||icons.some(n=>hits(n.getBoundingClientRect()))};
      });
      panelSamples.push({width, nameWidth:r.name, signals:r.signals, follow:r.follow, block:r.block, handleLine:r.inline, iconOrTextOverlap:r.collision});
      expect(r.follow===Number(width>=454),'main follow '+width,r.follow);
      expect(r.signals===(width<460?0:2),'header signals '+width,r.signals);
      expect(r.block===Number(width>=280),'header block '+width,r.block);
      expect(r.tooltip.includes('460.0x') && r.tooltip.includes('60%'),'rate tooltip '+width,r.tooltip);
      if(width<=360)expect(r.name>0 && r.inline && r.icons>=2 && !r.collision,'narrow panel '+width,r);
    }
    for(const width of [481,480,390]){
      await page.setViewportSize({width,height:800});
      await settle();
      const signals=await page.locator('#quote [data-xfc-signal]:visible').count();
      expect(signals===(width<=480?0:2),'quote signals '+width,signals);
    }
    // Cold-load a standalone edited post, with no ordinary time link.
    const direct='https://x.com'+route+'?edited=1';
    await page.route(direct,r=>r.fulfill({contentType:'text/html',body:markup.replace(
      'id="timestamp" data-base-ui-tooltip-trigger href="'+route+'"',
      'id="timestamp" data-base-ui-tooltip-trigger href="'+route+'/history"')}));
    await page.goto(direct);
    await page.evaluate(()=>fetch('/i/api/graphql/demo/Detail').then(r=>r.json()));
    await page.waitForFunction(()=>document.querySelector('#regular [data-xfc-velocity]'));
    await settle();
    const standalone=await inspect();
    expect(complete(standalone),'cold edited post',standalone);
    assert.deepEqual(failures,[]);
    check('post-panel-routes','Focal data stable across photo, video, analytics, people and edited timestamps, excluding history and quotes pages');
    check('post-panel-theme',{themeMs, articleBar:true});
    check('post-panel-geometry',{panelSamples, quoteThreshold:480, metricsInTooltip:true});
  } finally {
    await page.close();
    await worker.evaluate(async old=>{
      await chrome.storage.local.remove('translationConfig');
      await chrome.storage.local.set(old);
    },previous);
  }
}
