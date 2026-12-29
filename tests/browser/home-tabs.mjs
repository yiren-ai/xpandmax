import assert from 'node:assert/strict';

// The native links only record whether the browser was left in control.
// Cancel actual navigation in the fixture, after the extension's capture hook.
export async function checkHomeTabs(context, check) {
  const worker = context.serviceWorkers()[0];
  const keys = ['specialFollowState', 'autoSwitchSpecialFollowTab'];
  const previous = await worker.evaluate(keys => chrome.storage.local.get(keys), keys);
  const failures = [];
  try {
    for (const [lang, first, second] of [['zh-tw', '為你推薦', '正在跟隨'], ['ja', 'おすすめ', 'フォロー中']]) {
      for (const auto of [false, true]) {
        const list = { id:'777', name:auto ? '哈哈' : 'Reading', mode:'Private', pinned:true };
        const account = { list, members:{}, knownLists:[list], manualUnbound:false };
        await worker.evaluate(data => chrome.storage.local.set(data), {
          specialFollowState:{ lastViewerHandle:'tab_owner', accounts:{tab_owner:account} },
          autoSwitchSpecialFollowTab:auto
        });
        const page = await context.newPage();
        try {
          // A same-name topic precedes the list. The final single "哈" must
          // never match "哈哈" just because its hidden copy doubles it.
          const labels = [first, second, list.name, list.name, '哈'];
          const tabs = labels.map((label,i)=>'<div role="presentation"><button id="t'+i+'" role="tab" aria-selected="'+(i===0)+'">'+
            '<span aria-hidden="true"><b>'+label+'</b></span><span>'+label+'</span></button></div>').join('');
          const markup = '<!doctype html><meta charset="utf-8"><a id="logo" aria-label="X" href="/home"><span>X</span></a>'+
            '<nav aria-label="Main"><a id="home" href="/home"><span>Home</span></a><a href="/tab_owner">Profile</a></nav>'+
            '<main><div role="tablist" style="display:flex">'+tabs+'</div></main>';
          await page.route('https://x.com/home', route=>route.fulfill({contentType:'text/html',body:markup}));
          await page.addInitScript(()=>{
            window.nativeClicks = 0;
            // macOS handles Ctrl-click as the native context menu.
            document.addEventListener('contextmenu', event=>{
              if (event.target.closest('a[href="/home"]') && !event.defaultPrevented) window.nativeClicks++;
              event.preventDefault();
            });
            document.addEventListener('click',event=>{
              const tab=event.target.closest('[role="tab"]');
              if (tab) for (const t of document.querySelectorAll('[role="tab"]')) t.ariaSelected=String(tab===t);
              if (event.target.closest('a[href="/home"]')) {
                if (!event.defaultPrevented) window.nativeClicks++;
                event.preventDefault();
              }
            });
          });
          await page.goto('https://x.com/home');
          await page.waitForFunction(()=>document.querySelector('[data-xfc-tab-order="special"]'),null,{timeout:1200}).catch(()=>{});
          const selected = () => page.locator('[aria-selected="true"]').getAttribute('id');
          const verify = (what,observed,want) => {
            if (observed!==want) failures.push({lang, auto, what, observed, want});
          };
          verify('first',await page.locator('#t0').evaluate(t=>t.parentElement.dataset.xfcTabOrder),'first');
          verify('special',await page.evaluate(()=>document.querySelector('[data-xfc-tab-order="special"] button')?.id),'t3');
          verify('initial selection',await selected(),auto?'t3':'t0');
          await page.locator('#t1').click();
          await page.locator('#t3').click();
          for (const key of ['Meta','Control','Shift']) {
            const before=await page.evaluate(()=>window.nativeClicks);
            await page.locator('#home span').click({modifiers:[key]});
            verify(key,await selected(),'t3');
            verify(key+' default',await page.evaluate(()=>window.nativeClicks)>before,true);
          }
          for (const link of ['#home span','#logo span']) {
            await page.locator('#t3').click();
            await page.locator(link).click();
            verify(link,await selected(),'t1');
          }
          // Simulate the site's client router leaving and re-entering home.
          for (const path of ['/profile_demo','/i/lists/777']) {
            await page.evaluate(path=>{
              history.pushState({},'',path);
              window.dispatchEvent(new Event('popstate'));
            },path);
            await page.locator('#home span').click();
            await page.evaluate(()=>{
              history.pushState({},'','/home');
              window.dispatchEvent(new Event('popstate'));
            });
            verify(path,await selected(),auto && path==='/profile_demo'?'t3':'t1');
          }
        } finally { await page.close(); }
      }
    }
    assert.deepEqual(failures,[]);
    check('localized-home-tabs','Hidden labels, same-name topic, repeated characters, default/auto, Home, X logo and browser modifiers in zh-tw and ja');
  } finally {
    await worker.evaluate(async ({keys,previous})=>{
      await chrome.storage.local.remove(keys);
      await chrome.storage.local.set(previous);
    },{keys,previous});
  }
}
