// CI-only probe. Fresh disposable Chromium, synthetic accounts, no outgoing page requests.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'xpand-lifecycle-'));
const extension = path.join(tmp, 'extension');
await fs.cp('extension', extension, { recursive: true });
const manifestPath = path.join(extension, 'manifest.json');
const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
const version = async version => fs.writeFile(manifestPath, JSON.stringify({ ...manifest, version }));
await version('1.0.4');
const ctx = await chromium.launchPersistentContext(path.join(tmp, 'user'), {
  channel: 'chromium', headless: true, locale: 'zh-CN',
  ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging']
});
try {
  const created = new Date(Date.now() - 3600000).toUTCString();
  const row = id => '<article data-testid="tweet"><div data-testid="User-Name"><div><a href="/author' + id + '">Name</a></div><div><a href="/author' + id + '/status/' + id + '"><time>2m</time></a></div></div><div role="group"><div><button data-testid="like">Like</button></div></div></article>';
  const html = '<!doctype html><html lang="en"><title>Test</title><body><textarea>Draft</textarea><button role="tab" aria-selected="true">For you</button><button role="tab">Following</button><main></main><script>' +
    'const row=' + row.toString() + ';' +
    'async function stream(start, append){const posts=await (await fetch("/i/api/graphql/fixture/HomeTimeline?start="+start)).json();const main=document.querySelector("main");if (!append)main.replaceChildren();main.insertAdjacentHTML("beforeend",posts.map(post=>row(post.rest_id)).join(""));}' +
    'document.querySelectorAll("[role=tab]").forEach((b,i,buttons)=>b.onclick=()=>{for(let t of buttons)t.ariaSelected=String(t===b);stream(i?11:1,false)});stream(1,false)</script></body></html>';
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.protocol === 'chrome-extension:') return route.continue();
    if (url.origin === 'https://example.test') return route.fulfill({contentType: 'text/html', body:'<!doctype html><title>Unrelated</title>'});
    if (url.origin !== 'https://x.com') return route.abort();
    if (url.pathname === '/home') return route.fulfill({ contentType: 'text/html', body: html });
    if (url.pathname !== '/i/api/graphql/fixture/HomeTimeline') return route.abort();
    const start = Number(url.searchParams.get('start'));
    const posts = Array.from({ length: 4 }, (_, i) => ({
      __typename: 'Tweet', rest_id: String(start+i), legacy: { created_at: created, full_text: 'test' },
      views: { state: 'EnabledWithCount', count: '200' },
      core: { user_results: { result: { core: { screen_name: 'author' + (start+i) }, relationship_counts: { followers: 15 } } } }
    }));
    return route.fulfill({ json: posts });
  });
  const page = await ctx.newPage();
  ctx.setDefaultTimeout(8000);
  const session = ctx.browser() ? await ctx.browser().newBrowserCDPSession() : await ctx.newCDPSession(page);
  const snap = async label => {
    await page.bringToFront();
    await page.evaluate(async () => {for(let i=0;i<10;i++)await new Promise(r=>requestAnimationFrame(r))});
    const state = await page.evaluate(() => {
      const n = s => document.querySelectorAll(s).length;
      return { enabled: document.documentElement.dataset.xfcEnabled || '-', posts: n('article'), cards: n('[data-xfc-inline-profile]'), rates: n('[data-xfc-velocity]'), views: n('[data-xfc-views]'), draft: document.querySelector('textarea').value === 'keep' };
    });
    console.log('STAGE', label, JSON.stringify(state));
    return state;
  };
  await page.goto('https://x.com/home');
  await page.waitForSelector('article');
  await page.fill('textarea', 'keep');
  await snap('before-install');
  const install = () => session.send('Extensions.loadUnpacked', {path: extension});
  const {id} = await install();
  let popup;
  const open = async (missing = true, target = page) => {
    popup = await ctx.newPage();
    await target.bringToFront();
    await popup.goto('chrome-extension://' + id + '/popup.html');
    await popup.waitForSelector('#extension-enabled:enabled');
    await popup.waitForTimeout(350);
    const tip = await popup.locator('#refresh-tip').isVisible();
    const height = await popup.evaluate(() => document.body.offsetHeight);
    console.log('TIP', { missing, tip, height });
    assert.equal(tip, missing);
    if (tip) assert.match(await popup.locator('#refresh-tip').innerText(), /^如果 X 页面没有变化，请在新标签页打开 X，或保存草稿后刷新 X 页面。$/);
    assert.ok(height <= 600);
    console.log('POPUP', await popup.evaluate(() => [chrome.runtime.getManifest().version, ...['extension-enabled','show-author-profile','show-tweet-velocity'].map(id=>document.getElementById(id).checked)]));
  };
  const power = async value => {
    await popup.bringToFront();
    await popup.locator('#extension-enabled').setChecked(value);
    await popup.waitForSelector('#extension-enabled:enabled');
    console.log('POWER',await popup.evaluate(async () => (await chrome.storage.local.get({ extensionEnabled:true })).extensionEnabled));
  };
  const more = async label => {
    await page.bringToFront();
    await page.getByRole('tab', { name: 'Following' }).click();
    await page.waitForSelector('a[href="/author11"]');
    await snap(label+'-switch');
    await page.evaluate(() => stream(21,true));
    const appended = await snap(label+'-append');
    assert.equal(appended.cards, label === 'updated-on' ? 8 : 0);
  };
  const refresh = async label => {
    await page.reload();
    await page.waitForSelector('article');
    const data = await snap(label+'-refresh');
    assert.equal(data.cards, label === 'off' ? 0 : 4);
    await popup.close();
    await open(false);
  };
  await open();
  assert.equal((await snap('installed')).cards, 0);
  await power(false); await power(true);
  await snap('installed-cycle');
  await popup.close();
  for (const [label, target, missing] of [['other-site','https://example.test/',true],['restricted','chrome://newtab/',true],['new-X','https://x.com/home',false]]) {
    const other = await ctx.newPage();
    await other.goto(target);
    if (!missing) await other.waitForFunction(()=>document.querySelectorAll('[data-xfc-velocity]').length===4);
    await open(missing, other);
    console.log('CONTEXT',label,'OK');
    await popup.close();
    await other.close();
  }
  assert.equal((await snap('original-after-new-tab')).draft,true);
  await open(true);
  await more('installed');
  await refresh('installed');
  await power(false); await snap('old-off');
  await refresh('off');
  await more('off');
  await power(true); assert.equal((await snap('enabled-without-refresh')).cards, 8);
  await power(false); await snap('before-update-disabled');
  const upgrade = async next => {
    await popup.close();
    await version(next);
    assert.equal((await install()).id, id);
    await open();
    assert.equal(await popup.evaluate(()=>chrome.runtime.getManifest().version), next);
  };
  await page.fill('textarea','keep');
  await upgrade('1.0.5');
  await power(true); assert.equal((await snap('updated-then-enabled')).enabled, 'false');
  await more('updated-then-enabled');
  await refresh('updated-then-enabled');
  await page.fill('textarea','keep');
  await upgrade('1.0.6');
  await snap('updated-while-on');
  await power(false); await snap('updated-off');
  await power(true); await snap('updated-back-on');
  await more('updated-on');
  await refresh('updated-on');
} finally {
  await ctx.close();
  await fs.rm(tmp, { recursive:true, force:true });
}
