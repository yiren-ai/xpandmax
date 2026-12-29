import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function checkPopupHealth(context, check, id, output) {
  const folder = path.join(output, 'health');
  await fs.mkdir(folder, {recursive:true});
  const tab=await context.newPage();
  const worker=context.serviceWorkers()[0];
  await tab.route('https://x.com/home',r=>r.fulfill({contentType:'text/html',body:`
    <!doctype html><meta charset="utf-8"><nav><a href="/sample_me" aria-label="Profile">Me</a></nav>
    <main><article><div class="@container/post">
    <div id="r-author"><a href="/sample_1">Demo</a></div>
    <a id="r-time" href="/sample_1/status/301">1h</a>
    <button aria-label="More">…</button></div>
    <div role="group"><div data-engagement-action="like"><button>10</button></div></div></article></main>`}));
  let response;
  await tab.route('https://api.x.com/graphql/test/HomeTimeline',r=>r.fulfill({
    headers:{'Access-Control-Allow-Origin':'https://x.com'},json:{data:response}
  }));
  await tab.goto('https://x.com/home');
  const current = await worker.evaluate(async()=>{const [t]=await chrome.tabs.query({active:true,currentWindow:true});return {id:t.id,hasUrl:!!t.url};});
  assert.equal(current.hasUrl,false);
  const ping = () => worker.evaluate(tabId=>chrome.tabs.sendMessage(tabId,{type:'xpandmax:settings-ping'},{frameId:0}),current.id);
  const request = () => tab.evaluate(()=>fetch('https://api.x.com/graphql/test/HomeTimeline').then(r=>r.json()).then(()=>true));
  const popup=await context.newPage();
  // A standalone popup.html tab would otherwise query itself. Redirect only
  // that tab selection; the sender, top-frame message and data are native.
  await popup.addInitScript(tabId=>{
    if (location.protocol !== 'chrome-extension:') return;
    chrome.tabs.query=async()=>[{id:window.fixtureDisconnected ? -101 : tabId}];
    const native=chrome.tabs.sendMessage.bind(chrome.tabs);
    chrome.tabs.sendMessage=(...args)=>window.fixtureState ? Promise.resolve(window.fixtureState) : native(...args);
    const all=chrome.permissions.getAll.bind(chrome.permissions);
    chrome.permissions.getAll=async()=>window.fixtureRestricted ? {origins:[]} : all();
  },current.id);
  await popup.goto('chrome-extension://'+id+'/popup.html');
  async function snapshot(lang,name,kind) {
    await popup.waitForFunction(k=>document.querySelector('#refresh-tip').dataset.kind===k,kind,{timeout:5500});
    const dimensions=await popup.evaluate(()=>[document.body.offsetHeight,document.body.scrollWidth]);
    assert.ok(dimensions[0]<=600 && dimensions[1]<=340,name+' '+dimensions);
    await popup.locator('body').screenshot({animations:'disabled',path:path.join(folder,lang+'-'+name+'.png')});
  }
  const user={core:{screen_name:'sample_1'},relationship_counts:{followers:345}};
  for(const lang of ['zh','en']){
    if(lang==='en') await popup.locator('#lang-switch').click();
    await tab.reload();
    await snapshot(lang,'waiting','waiting');
    response={user}; await request();
    await popup.waitForFunction(()=>document.querySelector('.page-state')?.dataset.state==='ok');
    await snapshot(lang,'partial','waiting');
    response={__typename:'Tweet',rest_id:'301',core:{user_results:{result:user}},
      details:{created_at_ms:Date.now()-3600000,full_text:'sample'},views:{count:'6100'}};
    await request();
    await snapshot(lang,'normal','normal');
    const summary=await ping();
    assert.ok(Object.values(summary).every(n=>Number.isSafeInteger(n)));
    assert.equal(summary.authors,1);assert.equal(summary.rates,1);
    // Simulate a genuinely missing total while its rate is still present.
    await tab.addStyleTag({content:'[data-xfc-views]{display:none!important}'});
    const missing=await ping();
    assert.equal(missing.missingViews,1);
    assert.equal(Object.keys(missing).length,Object.keys(summary).length);
    await snapshot(lang,'missing-views','missingViews');
    assert.notEqual(await popup.locator('#show-tweet-velocity').evaluate(el=>el.closest('.row').querySelector('.page-state').dataset.state),'ok');
    await tab.evaluate(()=>document.querySelector('[role="group"]').insertAdjacentHTML('beforeend','<a href="/sample_1/status/301/analytics">統計</a>'));
    await snapshot(lang,'native-views','normal');
    assert.equal((await ping()).missingViews,0);
    await tab.evaluate(()=>document.querySelector('a[href$="/analytics"]').remove());
    await tab.evaluate(()=>[...document.querySelectorAll('style')].find(s=>s.textContent.startsWith('[data-xfc-views]{display:none'))?.remove());
    await tab.waitForFunction(()=>document.querySelector('[data-xfc-views]')?.getClientRects().length>0);
    await popup.locator('#show-tweet-velocity').uncheck();
    await snapshot(lang,'feature-off','normal');
    await popup.locator('#show-tweet-velocity').check();
    await popup.locator('#extension-enabled').uncheck();
    await snapshot(lang,'off','off');
    await popup.locator('#extension-enabled').check();
    await tab.evaluate(()=>document.querySelector('article').innerHTML='<p>Unrecognized post</p>');
    await snapshot(lang,'structure','structure');
    await tab.evaluate(()=>document.querySelector('article').remove());
    await snapshot(lang,'empty','empty');
    await tab.evaluate(()=>{
      document.querySelector('main').innerHTML='<div data-testid="UserCell"><a href="/sample_1">Sample</a></div>';
    });
    await popup.waitForFunction(()=>document.querySelector('#refresh-tip').dataset.kind==='normal',null,{timeout:3500});
    await snapshot(lang,'accounts','normal');
    assert.equal((await ping()).accounts,1);
    await tab.evaluate(()=>{
      document.querySelector('main').innerHTML='<div><div><span><a href="/demo"><div dir="auto">Demo</div></a></span><span><a href="/demo" tabindex="-1"><span dir="ltr">@demo</span></a></span></div><span><button data-slot="xds-button">Follow</button></span></div>';
    });
    await snapshot(lang,'no-count','accountData');
    const pending = await ping();
    assert.deepEqual([pending.accounts, pending.accountCounts], [1, 0]);
    assert.equal(await tab.locator('[data-xfc-badge], [data-xfc-name-row], [data-xfc-list-meta]').count(), 0);
    const savedPost = response;
    response={user:{core:{screen_name:'demo'},relationship_perspectives:{followed_by:true}}};
    await request();
    await tab.locator('a[tabindex="-1"] + [data-xfc-list-meta]').waitFor({timeout:3000});
    assert.equal(await tab.locator('[data-xfc-badge]').count(),0);
    response.user.relationship_counts={followers:0};
    await request();
    await tab.locator('[data-xfc-badge][data-xfc-state="ready"] + [data-xfc-list-meta]').waitFor({timeout:3000});
    const ready = await ping();
    assert.deepEqual([ready.accounts, ready.accountCounts], [1, 1]);
    response = savedPost;
    await tab.evaluate(()=>{document.querySelector('main').replaceChildren();document.title='(4) Demo'});
    await tab.waitForFunction(()=>document.title==='Demo');
    assert.equal((await ping()).visibleUnread,0);
    await tab.evaluate(()=>document.querySelector('nav').insertAdjacentHTML('beforeend','<a href="/notifications"><span aria-label="3" style="display:block!important">3</span></a>'));
    await snapshot(lang,'unread','unread');
    assert.equal((await ping()).visibleUnread,1);
    await tab.evaluate(()=>document.querySelector('nav a[href="/notifications"]').remove());
    await popup.evaluate(()=>{window.fixtureState={posts:1,recognized:1,expiredRates:1,expiredAuthors:1,unreadable:0,visibleUnread:0}});
    await snapshot(lang,'expired','expired');
    await popup.evaluate(()=>{window.fixtureState.unreadable=1});
    await snapshot(lang,'structure-expired','structure');
    await popup.evaluate(()=>{window.fixtureState={posts:3,recognized:1,visibleUnread:1}});
    await popup.waitForFunction(()=>document.querySelector('#hide-notification-count').closest('.row').querySelector('.page-state').dataset.state==='visible',null,{timeout:3500});
    await snapshot(lang,'structure-unread','structure');
    await popup.evaluate(()=>{window.fixtureState=true});
    await snapshot(lang,'unknown','unknown');
    await popup.evaluate(()=>{window.fixtureState={posts:0,loading:1}});
    await snapshot(lang,'loading','loading');
    await popup.evaluate(()=>{window.fixtureState=null;window.fixtureDisconnected=true});
    await snapshot(lang,'disconnected','disconnected');
    await popup.evaluate(()=>{window.fixtureRestricted=true});
    await snapshot(lang,'access','access');
    if(lang==='en'){
      const opened=context.waitForEvent('page');
      await popup.locator('#open-access').click();
      const details=await opened;
      await details.waitForURL('chrome://extensions/?id='+id);
      await details.close();
    }
    await popup.evaluate(()=>{window.fixtureRestricted=false;window.fixtureDisconnected=false});
    await tab.reload();
    await snapshot(lang,'waiting','waiting');
    response={...response,views:{state:'Disabled'}};
    await request();
    await snapshot(lang,'unavailable','unavailable');
    await tab.reload();
    response={__typename:'Tweet',views:{count:'111'}, details:{full_text:'未识别的编号'}};
    await request();
    await snapshot(lang,'bad-data','structure');
  }
  await popup.evaluate(()=>localStorage.removeItem('xpand-lang'));
  await popup.close();await tab.close();
  check('popup-page-health','Bilingual live updates, aggregate-only ping, enabled and disabled states, permission guidance and native details link');
}
