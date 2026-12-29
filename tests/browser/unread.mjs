import assert from 'node:assert/strict';

export async function checkUnread(context, check) {
  const page = await context.newPage();
  const worker = context.serviceWorkers()[0];
  const toggle = value => worker.evaluate(value => chrome.storage.local.set({hideNotificationCount:value}),value);
  const badge = '<span aria-label="8">8</span><span aria-label="label">label</span>';
  const html = '<!doctype html><title>(8) Home</title><nav>' +
    ['/notifications','/i/chat','/messages','/i/calls','/calls'].map(path=>'<a href="'+path+'">'+badge+'</a>').join('') +
    '</nav><button data-slot="xds-dock-launcher">'+badge+'</button><main>'+badge+'</main>';
  await page.route('https://x.com/home', r=>r.fulfill({contentType:'text/html',body:html}));
  await page.goto('https://x.com/home');
  await page.evaluate(()=>{
    window.count=8;
    window.writes=0;
    window.changes=0;
    window.guard=()=>{
      const next='('+window.count+') '+document.title.replace(/^\(\d+\+?\)\s+/,'');
      if(document.title!==next && ++window.writes<100) document.title=next;
    };
    window.guard();
    new MutationObserver(records=>{
      window.changes+=records.length;
      window.guard();
    }).observe(document.head,{childList:true,characterData:true,subtree:true});
  });
  const sample = () => page.evaluate(()=>[document.querySelector('title').textContent,document.title,
    [...document.querySelectorAll('span[aria-label="8"]')].filter(n=>n.getClientRects().length).length,
    [...document.querySelectorAll('span[aria-label="label"]')].filter(n=>n.getClientRects().length).length]);
  const wait = () => page.waitForTimeout(350);
  try {
    await wait();
    const initial=await sample();
    await page.evaluate(()=>{ history.pushState({},'','/demo'); document.title='Profile'; window.count=9; window.guard(); });
    await wait();
    const profile=await sample();
    await page.evaluate(()=>{ window.count=11; document.querySelector('title').firstChild.data='(11) Post'; });
    await wait();
    const direct=await sample();
    for (let i=0;i<2;i++) {
      await toggle(false); await wait();
      assert.deepEqual(await sample(),['(11) Post','(11) Post',7,7]);
      await toggle(true); await wait();
    }
    await page.waitForTimeout(2700);
    const totals=await page.evaluate(()=>[window.writes,window.changes]);
    assert.ok(totals[0]<=10 && totals[1]<=18, JSON.stringify(totals));
    assert.deepEqual(initial,['Home','(8) Home',1,7]);
    assert.deepEqual(profile,['Profile','(9) Profile',1,7]);
    assert.deepEqual(direct,['Post','(11) Post',1,7]);
    assert.deepEqual(await sample(),direct);
    check('modern-title-guard','Native title, page getter, direct title edits, navigation, toggles, bounded 5s writes: '+totals.join('/'));
  } finally { await page.close(); }
}
