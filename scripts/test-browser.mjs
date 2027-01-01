// Dedicated test Chromium. Never opens or reuses a personal browser profile.
import { checkDirectLoads } from '../tests/browser/direct-load.mjs';
import { checkAliases } from '../tests/browser/aliases.mjs';
import { checkAccuracy } from '../tests/browser/accuracy.mjs';
import { checkPopupHealth } from '../tests/browser/health.mjs';
import { checkPostPanels } from '../tests/browser/post-panels.mjs';
import { checkActionBars } from '../tests/browser/action-bars.mjs';
import { checkHomeTabs } from '../tests/browser/home-tabs.mjs';
import { checkLocalized } from '../tests/browser/localized.mjs';
import { checkUnread } from '../tests/browser/unread.mjs';
import { checkLegacyPicker } from '../tests/browser/legacy-special.mjs';
import { checkWebLayouts } from '../tests/browser/x-web.mjs';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateChromeEvidence } from './extension-evidence.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const live = process.argv.includes('--live');
const liveURL = 'https://x.com/bcherny/status/2111158659971699136';
const output = path.join(root, 'artifacts/browser-tests', live ? 'live' : 'isolated');
await fs.mkdir(output, { recursive: true });
if (live && process.env.XPANDMAX_LIVE_EVIDENCE) {
  const evidence = await validateChromeEvidence(process.env.XPANDMAX_LIVE_EVIDENCE, path.join(root, 'extension'));
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ status: 'passed', mode: evidence.mode, candidateDelivery: evidence.candidateDelivery,
    verifiedAt: evidence.verifiedAt, extensionDigest: evidence.extensionDigest, samples: evidence.samples }, null, 2));
  process.exit(0);
}
const profile = live ? path.join(os.homedir(), '.local/share/xpandmax-test/browser-profile')
  : await fs.mkdtemp(path.join(os.tmpdir(), 'xpandmax-test-'));
if (live) await fs.mkdir(profile, { recursive: true, mode: 0o700 });
const report = { mode: live ? 'real-x-dedicated-session' : 'isolated-extension', startedAt: new Date().toISOString(), checks: [], status: 'running' };
let context;
const check = (name, evidence) => report.checks.push({ name, evidence, status: 'passed' });
async function launch() {
  const extension = path.join(root, 'extension');
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: !live, viewport: { width: 1100, height: 850 }, locale: 'zh-CN',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--lang=zh-CN']
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
  const manifest = await worker.evaluate(() => ({ id: chrome.runtime.id, version: chrome.runtime.getManifest().version }));
  assert.equal(manifest.version, JSON.parse(await fs.readFile(path.join(root, 'extension/manifest.json'), 'utf8')).version);
  report.extension = manifest;
  return manifest.id;
}
try {
  const id = await launch();
  check('actual-extension-loaded', report.extension.version);
  if (live) {
    // No route mocks, copied cookies, injected scripts or fabricated postMessage data.
    const page = await context.newPage();
    let graphqlResponses = 0;
    page.on('response', response => {
      if (new URL(response.url()).pathname.startsWith('/i/api/graphql/')) graphqlResponses++;
    });
    try {
      const response = await page.goto(liveURL, { waitUntil: 'domcontentloaded', timeout: 45000 });
      report.navigation = { url: liveURL, status: response?.status() };
      if (!response?.ok()) throw new Error(`X returned HTTP ${response?.status()}`);
      await page.locator('[data-xfc-velocity]').first().waitFor({ timeout: 30000 });
    }
    catch (cause) {
      report.cause = cause.message;
      report.pageModel = { graphqlResponses, authorRows: await page.locator('[data-testid="User-Name"]').count(),
        articleCount: await page.locator('article').count() };
      report.sessionSetup = 'npm run test:browser:login';
      report.status = 'blocked';
      report.reason = 'Real X did not expose the required GraphQL data and velocity badge to the dedicated test session. Anonymous SSR pages are not a positive feature test. Complete the dedicated browser login if needed; this is not a passing live test.';
      await page.screenshot({ path: path.join(output, 'live-blocked.png') }).catch(() => {});
      throw new Error(report.reason);
    }
    const badges = await page.locator('[data-xfc-velocity]').evaluateAll(nodes => nodes.map(n => ({ text: n.textContent, title: n.title })));
    assert.ok(badges.length > 0);
    assert.ok(badges.every(b => b.title.includes('发布时间：') && b.title.includes('流速：')));
    check('real-x-rendered-badges', badges);
    await page.screenshot({ path: path.join(output, 'real-x.png') });
  } else {
    const now = Date.now();
    const quoteTime = new Date(now - 7200000).toISOString();
    const fixtureURL = `https://x.com/home?quoteTime=${encodeURIComponent(quoteTime)}`;
    const html = await fs.readFile(path.join(root, 'tests/browser/fixture.html'), 'utf8');
    const tweet = (id, views, hours, extra = {}) => ({ __typename: 'Tweet', rest_id: id,
      views: { state: 'EnabledWithCount', count: String(views) },
      core: { user_results: { result: {
        core: {
          screen_name: id === '102' ? 'fixture_quote' : id === '104' ? 'fixture_mutual' : 'fixture_author',
          name: id === '102' ? '引用作者' : id === '104' ? '已关作者' : '测试作者',
          created_at: id === '102' ? new Date(now - 30 * 86400000).toUTCString() : id === '104' ? 'Tue Apr 03 06:03:55 +0000 2023' : 'Tue Apr 03 06:03:55 +0000 2014'
        },
        relationship_counts: { followers: id === '102' ? 980 : id === '104' ? 64000 : 123400, following: id === '102' ? 600 : id === '104' ? 1102 : 180 },
        relationship_perspectives: { following: id === '104', followed_by: id !== '102' },
        tweet_counts: { tweets: 3420 },
        location: { location: id === '102' ? '' : id === '104' ? 'Australia' : 'Singapore' },
        affiliates_highlighted_label: id === '102' ? {} : { label: { description: 'XpandMax' } },
        professional: id === '102' ? undefined : { category: [{ name: '软件开发' }] },
        pinned_items: id === '102' ? undefined : { tweet_ids_str: ['1969488604771594628'] },
        profile_bio: {
          description: id === '102' ? '引用作者的简短测试简介' : id === '104' ? '互关测试账号简介' : '构建给 X 用户看清作者背景的轻量工具',
          entities: id === '102' ? {} : { url: { urls: [{ expanded_url: 'https://xpandmax.com' }] } }
        }
      } } },
      legacy: { created_at: new Date(now - hours * 3600000).toUTCString(), favorite_count: 100, retweet_count: 20, reply_count: 5, bookmark_count: id === '101' ? 60 : 10,
        full_text: id === '101' ? '原帖与引用帖 &lt;测试&gt; https://t.co/fixture1' : `合成正文 ${id}`,
        entities: id === '101' ? { urls: [{ url: 'https://t.co/fixture1', expanded_url: 'https://xpandmax.com/docs' }] } : {} }, ...extra });
    // X returns whole-second timestamps. Keep the fixture equally precise.
    const preciseQuoteTime = new Date(new Date(quoteTime).setMilliseconds(0)).toISOString();
    const url = fixtureURL.replace(encodeURIComponent(quoteTime), encodeURIComponent(preciseQuoteTime));
    const payload = { data: [tweet('101', 6000, 1, { quoted_status_result: { result: tweet('102', 44000, 2) } }), tweet('104', 1200, 2), { entryId: 'promoted-103', content: tweet('103', 10000, 1) }] };
    const unexpected = [];
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://x.com' });
    await context.route('**/*', async route => {
      const requestURL = new URL(route.request().url());
      if (requestURL.origin === 'https://x.com' && requestURL.pathname === '/home') return route.fulfill({ contentType: 'text/html', body: html });
      if (requestURL.origin === 'https://x.com' && requestURL.pathname === '/i/api/graphql/fixture/HomeTimeline') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) });
      if (requestURL.origin === 'https://x.com' && requestURL.pathname === '/i/api/graphql/fixture/PinnedTimelines') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { pinned_timelines: { pinned_timelines: [{ __typename: 'ListPinnedTimeline', list: { id_str: '2129085444763869289', name: '特别关注', mode: 'Private', pinning: true, member_count: 0, user_results: { result: { core: { screen_name: 'fixture_me' } } } } }] } } }) });
      if (requestURL.origin === 'https://x.com' && requestURL.pathname === '/i/api/1.1/lists/memberships.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ lists: [] }) });
      if (requestURL.origin === 'https://x.com' && requestURL.pathname === '/i/api/graphql/fixture/ListOwnerships') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { user: { result: { timeline: { timeline: { instructions: [{ entries: [{ content: { itemContent: { list: { id_str: '2129085444763869289', name: '特别关注', mode: 'Private', is_member: requestURL.searchParams.get('fixtureMember') === 'true', user_results: { result: { core: { screen_name: 'fixture_me' } } } } } } }] }] } } } } } }) });
      if (requestURL.origin === 'https://x.com' && (requestURL.pathname === '/i/api/graphql/fixture/ListAddMember' || requestURL.pathname === '/i/api/graphql/fixture/ListRemoveMember')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { list: { id_str: '2129085444763869289', name: '特别关注', mode: 'Private', member_count: 1 } }, errors: [{ message: 'BadRequest: DecodeException', path: ['list', 'default_banner_media_results', 'result'], code: 214 }] }) });
      if (requestURL.origin === 'https://x.com' && requestURL.pathname === '/i/api/1.1/friendships/destroy.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ screen_name: 'fixture_mutual', following: false }) });
      if (requestURL.origin === 'https://x.com' && requestURL.pathname === '/i/api/1.1/friendships/create.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ screen_name: 'fixture_mutual', following: true }) });
      if (requestURL.origin === 'https://x.com' && requestURL.pathname === '/i/api/1.1/blocks/create.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ screen_name: 'fixture_mutual', blocking: true, following: false }) });
      if (requestURL.protocol === 'chrome-extension:') return route.continue();
      unexpected.push(requestURL.origin + requestURL.pathname); return route.abort();
    });
    await checkAliases(context, check);
    await checkAccuracy(context, check);
    await checkPopupHealth(context, check, id, output);
    await checkPostPanels(context, check);
    await checkActionBars(context, check);
    await checkHomeTabs(context, check);
    await checkLocalized(context, check);
    await checkUnread(context, check);
    await checkDirectLoads(context, check);
    await checkLegacyPicker(context, check);
    await checkWebLayouts(context, check, html, tweet);
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => document.querySelectorAll('[data-xfc-velocity]').length === 3);
    assert.equal(await page.locator('article').nth(2).locator('[data-xfc-velocity]').count(), 0);
    assert.equal(await page.locator('[role="link"] [data-xfc-velocity]').getAttribute('data-tier'), 'viral');
    assert.equal(await page.locator('[data-xfc-signal="saved"]').count(), 1);
    assert.equal(await page.locator('[data-xfc-signal="saved"]').first().textContent(), '高收藏');
    assert.equal(await page.locator('[role="link"] [data-xfc-signal="breakout"]').count(), 1);
    assert.equal(await page.locator('[role="link"] [data-xfc-signal="breakout"]').textContent(), '破圈 45x');
    await page.locator('[data-xfc-inline-profile]').first().waitFor();
    assert.equal(await page.locator('[data-xfc-inline-profile]').first().getAttribute('data-xfc-layout'), 'card');
    assert.equal(await page.locator('[role="link"] [data-xfc-inline-profile]').getAttribute('data-xfc-layout'), 'quote');
    assert.equal(await page.locator('[data-xfc-follow]').count(), 2);
    assert.equal(await page.locator('[data-xfc-follow]').first().getAttribute('data-xfc-placement'), 'actionbar');
    assert.equal(await page.locator('[data-xfc-views]').count(), 1);
    assert.equal(await page.locator('[data-xfc-follow-slot] + [data-xfc-views]').textContent(), '6,000');
    assert.equal(await page.locator('#tweet-followed [data-xfc-views]').count(), 0);
    check('missing-view-count', 'Only the post without native analytics gets its own total next to Follow');
    assert.equal(await page.locator('#tweet-followed [data-xfc-follow]').getAttribute('data-xfc-follow-mode'), 'unfollow');
    assert.equal(await page.locator('#tweet-followed [data-xfc-follow]').getAttribute('data-xfc-follow-state'), 'following');
    assert.equal(await page.locator('[data-xfc-block]').count(), 1);
    assert.equal(await page.locator('#tweet-followed [data-xfc-block]').count(), 1);
    assert.equal(await page.locator('#tweet-followed [data-xfc-not-interested]').count(), 0);
    assert.equal(await page.locator('[data-xfc-not-interested]').count(), 1);
    const actions = '[data-xfc-not-interested], [data-xfc-block], [data-xfc-special-follow]';
    assert.equal(await page.locator('[role="link"]').locator(actions).count(), 0);
    for (const width of [1100, 375]) {
      await page.setViewportSize({ width, height: 900 });
      for (const dark of [false, true]) {
        await page.evaluate(dark => {
          document.body.style.backgroundColor = dark ? '#15202b' : 'white';
          document.body.style.color = dark ? 'white' : '#0f1419';
        }, dark);
        await page.waitForFunction(theme => document.querySelector('[data-xfc-block]')?.dataset.xfcTheme === theme,
          dark ? 'dark' : 'light');
        const rows = await page.locator('.author-row').all();
        assert.equal(rows.length, 2);
        for (const row of rows) {
          await row.scrollIntoViewIfNeeded();
          const metrics = await row.evaluate((row, selector) => {
            const buttons = [...row.querySelectorAll(selector)];
            const layout = () => {
              const name = row.querySelector('[data-testid="User-Name"]').getBoundingClientRect();
              const profile = row.parentElement.querySelector('[data-xfc-inline-profile]').getBoundingClientRect();
              const offsets = [...row.querySelectorAll('[data-testid="caret"], [aria-label="Grok"]')].map(icon => {
                const box = icon.getBoundingClientRect();
                return box.top + box.height / 2 - name.top - name.height / 2;
              });
              return { height: row.offsetHeight, gap: profile.top - name.bottom, offsets };
            };
            const enabled = layout();
            const styles = buttons.map(button => button.style.cssText);
            buttons.forEach(button => button.style.setProperty('display', 'none', 'important'));
            const disabled = layout();
            buttons.forEach((button, index) => { button.style.cssText = styles[index]; });
            const reachable = buttons.every(button => {
              const box = button.getBoundingClientRect();
              return box.width === 30 && box.height === 30 && button.tabIndex === 0 && button.ariaLabel
                && [1, 15, 29].every(y => button.contains(document.elementFromPoint(box.left + 15, box.top + y)));
            });
            return { enabled, disabled, reachable, count: buttons.length };
          }, actions);
          assert.equal(metrics.count, 2);
          assert.equal(metrics.disabled.height, 20);
          assert.deepEqual(metrics.enabled, metrics.disabled);
          assert.ok(metrics.reachable);
        }
      }
    }
    await page.evaluate(() => { document.body.removeAttribute('style'); });
    await page.setViewportSize({ width: 1100, height: 850 });
    check('author-row', 'Both action pairs preserve native geometry and 30px hit targets on narrow and wide, light and dark timelines');
    await page.locator('#tab-following').click();
    await page.waitForFunction(() => !document.querySelector('[data-xfc-not-interested]'));
    assert.equal(await page.locator('#tweet-followed [data-xfc-block]').count(), 1);
    await page.locator('#tab-foryou').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-xfc-not-interested]').length === 1);
    assert.match(await page.locator('[data-xfc-inline-profile]').first().innerText(), /12\.3万.*180\s+关注.*2014年.*Singapore.*关注了你/s);
    assert.equal(await page.locator('[data-xfc-website]').first().getAttribute('href'), 'https://xpandmax.com/');
    await page.locator('[data-xfc-inline-profile]').first().locator('[data-xfc-toggle]').first().click();
    assert.match(await page.locator('[data-xfc-dossier]').first().innerText(), /123,400\s+粉丝.*180\s+关注.*2014年4月加入.*隶属 XpandMax.*软件开发.*Singapore.*查看置顶帖/s);
    assert.doesNotMatch(await page.locator('[data-xfc-dossier]').first().innerText(), /粉关比|3,420 帖/);
    await page.locator('[data-xfc-inline-profile]').first().locator('[data-xfc-expand-toggle]').click();
    assert.equal(await page.locator('#notif-badge').isVisible(), false);
    assert.equal(await page.locator('#chat-badge').isVisible(), false);
    assert.equal(await page.locator('#drawer-badge').isVisible(), false);
    assert.equal(await page.title(), 'XpandMax isolated extension test');
    check('manifest-bridge-content-isolated-world', 'Original, linkless quote, profiles and promoted filtering render through the installed extension');
    await page.bringToFront();
    await page.locator('#share-101').click();
    await page.locator('[data-xfc-copy-markdown]').waitFor();
    assert.equal(await page.locator('[data-xfc-copy-markdown]').evaluate(node => node.previousElementSibling?.textContent), '复制链接');
    assert.equal(await page.locator('[data-xfc-copy-markdown]').innerText(), '复制为 Markdown');
    await page.locator('[data-xfc-copy-markdown]').click();
    await page.waitForFunction(() => !document.querySelector('[role="menu"]') && document.querySelector('#share-101').getAttribute('aria-expanded') === 'false');
    assert.equal(await page.locator('[data-xfc-copy-toast]').innerText(), '已复制为 Markdown');
    const markdown = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(markdown, /^\*\*测试作者\*\* \(@fixture_author\) · \d{4}-\d{2}-\d{2} \d{2}:\d{2}\n\n原帖与引用帖 <测试> https:\/\/xpandmax\.com\/docs\n\n> 引用 \*\*引用作者\*\* \(@fixture_quote\) · [^\n]+\n>\n> 合成正文 102\n>\n> https:\/\/x\.com\/fixture_quote\/status\/102\n\n原帖：https:\/\/x\.com\/fixture_author\/status\/101\n$/);
    assert.equal(await page.evaluate(() => window.__copyLinkClicks), 0);
    check('share-menu-copy-markdown', 'Share menu gains 复制为 Markdown after 复制链接; one click writes author, time, expanded text, quote and permalink to the clipboard and closes the menu');
    await page.locator('[data-testid="User-Name"]').evaluateAll(nodes => nodes.forEach(node => node.setAttribute('data-testid', 'UserName')));
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="UserName"] [data-xfc-velocity]').length === 3);
    check('alternate-author-rows', 'UserName rows retain original and linkless quote velocity badges');
    const unmarked = await page.evaluate(async () => {
      const posts = [...document.querySelectorAll('article')].slice(0, 2);
      const headers = posts.flatMap(post => [...post.querySelectorAll('[data-testid="UserName"]')]);
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      try {
        headers.forEach(header => header.removeAttribute('data-testid'));
        await settle();
        return posts.map(post => ({
          cards: [...post.querySelectorAll('[data-xfc-layout="card"]')].filter(n => n.checkVisibility()).length,
          rates: [...post.querySelectorAll('[data-xfc-velocity]')].filter(n => n.checkVisibility()).length,
          totals: post.querySelectorAll('[data-xfc-views]').length
        }));
      } finally {
        headers.forEach(header => header.setAttribute('data-testid', 'UserName'));
        await settle();
      }
    });
    assert.deepEqual(unmarked, [{ cards: 1, rates: 2, totals: 1 }, { cards: 1, rates: 1, totals: 0 }]);
    check('missing-author-markers', unmarked);
    await page.screenshot({ path: path.join(output, 'desktop.png') });
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup.locator('#show-author-profile').uncheck();
    await page.waitForFunction(() => !document.querySelector('[data-xfc-inline-profile]') && !document.querySelector('[data-xfc-block]'));
    await popup.locator('#show-author-profile').check();
    await page.waitForFunction(() => document.querySelectorAll('[data-xfc-inline-profile]').length === 3 && document.querySelectorAll('[data-xfc-block]').length === 1);
    const bioShown = () => [...document.querySelectorAll('[data-xfc-bio-row]')].some(node => node.checkVisibility())
      && [...document.querySelectorAll('[role="link"] [data-xfc-summary]')].some(node => node.checkVisibility());
    await page.waitForFunction(bioShown);
    await popup.locator('[aria-controls="author-settings"]').click();
    assert.equal(await popup.locator('#home').isHidden(), true);
    await popup.locator('#show-author-bio').uncheck();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-xfc-show-author-bio') === 'false'
      && document.querySelectorAll('[data-xfc-inline-profile]').length === 3
      && ![...document.querySelectorAll('[data-xfc-bio-row], [data-xfc-summary]')].some(node => node.checkVisibility()));
    await popup.locator('#show-author-bio').check();
    await page.waitForFunction(bioShown);
    await popup.locator('#back').click();
    check('author-bio-toggle', 'Turning off 显示简介 hides card bio rows and quote summaries while keeping the one-line cards; turning it on restores them');
    await popup.locator('#hide-notification-count').uncheck();
    await page.waitForFunction(() => document.title.startsWith('(5)'));
    assert.equal(await page.locator('#chat-badge').isVisible(), true);
    await popup.locator('#hide-notification-count').check();
    await page.waitForFunction(() => !document.title.startsWith('(5)'));
    const contention = await page.evaluate(async () => {
      const cleanTitle = document.title;
      const unread = '(5) ' + cleanTitle;
      let restores = 0;
      const other = new MutationObserver(() => {
        if (document.title === cleanTitle && restores < 60) {
          restores++;
          document.title = unread;
        }
      });
      other.observe(document.head, { childList: true, subtree: true, characterData: true });
      try {
        document.title = unread;
        await new Promise(resolve => setTimeout(resolve, 0));
        const beforeNextTask = restores;
        await new Promise(resolve => setTimeout(resolve, 500));
        return { beforeNextTask, restores, yielded: document.title === unread };
      } finally { other.disconnect(); }
    });
    assert.equal(contention.beforeNextTask, 0);
    assert.ok(contention.restores > 0 && contention.restores <= 2 && contention.yielded);
    await popup.locator('#hide-notification-count').uncheck();
    await page.waitForFunction(() => document.documentElement.dataset.xfcHideNotificationCount === 'false');
    await popup.locator('#hide-notification-count').check();
    await page.waitForFunction(() => !document.title.startsWith('(5)'));
    check('title-contention', contention);
    await popup.locator('#show-not-interested').uncheck();
    await page.waitForFunction(() => !document.querySelector('[data-xfc-not-interested]'));
    await popup.locator('#show-not-interested').check();
    await page.waitForFunction(() => document.querySelectorAll('[data-xfc-not-interested]').length === 1);
    await popup.locator('#show-tweet-velocity').uncheck();
    await page.waitForFunction(() => !document.querySelector('[data-xfc-velocity], [data-xfc-signal], [data-xfc-views]'));
    await popup.locator('#show-tweet-velocity').check();
    await page.waitForFunction(() => document.querySelectorAll('[data-xfc-velocity]').length === 3 && document.querySelectorAll('[data-xfc-signal]').length === 2);
    await popup.locator('#velocity-threshold-toggle').click();
    assert.equal(await popup.locator('#velocity-rising').inputValue(), '1000');
    await popup.locator('#velocity-rising').fill('100');
    await popup.locator('#velocity-viral').fill('500');
    await popup.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('[data-xfc-velocity]')].every(n => n.dataset.tier === 'viral'));
    assert.equal(await popup.locator('#velocity-advanced').isHidden(), true);
    await popup.reload();
    await popup.locator('#velocity-threshold-toggle').click();
    assert.equal(await popup.locator('#velocity-viral').inputValue(), '500');
    check('real-popup-storage-change-and-reload', 'Toggle and thresholds propagate through chrome.storage and persist after popup reload');
    await popup.locator('#back').click();
    assert.equal(await popup.locator('#home').isVisible(), true);
    assert.ok(await popup.evaluate(() => document.body.getBoundingClientRect().height) <= 600);
    assert.equal(await popup.locator('.tagline').innerText(), '在 X 上连接更大的世界');
    check('popup-fits-one-screen', 'Grouped popup fits within the 600px Chrome popup limit without scrolling');
    await popup.waitForTimeout(250);
    await popup.locator('body').screenshot({ path: path.join(output, 'popup.png') });
    const injected = '[data-xfc-velocity], [data-xfc-views], [data-xfc-signal], [data-xfc-inline-profile], [data-xfc-not-interested], [data-xfc-block], [data-xfc-special-follow]';
    await popup.locator('#extension-enabled').uncheck();
    await page.waitForFunction(selector => !document.querySelector(selector) && document.title.startsWith('(5)')
      && document.documentElement.getAttribute('data-xfc-enabled') === 'false', injected);
    assert.equal(await popup.locator('#paused').isVisible(), true);
    assert.equal(await popup.locator('#home .group[inert]').count(), 2);
    await popup.waitForTimeout(250);
    await popup.locator('body').screenshot({ path: path.join(output, 'popup-off.png') });
    await popup.locator('#extension-enabled').check();
    await page.waitForFunction(() => document.querySelectorAll('[data-xfc-velocity]').length === 3
      && document.querySelectorAll('[data-xfc-inline-profile]').length === 3 && !document.title.startsWith('(5)'));
    assert.equal(await popup.locator('#paused').isHidden(), true);
    check('master-switch', 'Master switch off removes every injected control and restores unread counts; turning it back on restores features');
    const second = await context.newPage(); await second.goto(url);
    await second.waitForFunction(() => document.querySelectorAll('[data-xfc-velocity][data-tier="viral"]').length === 3);
    check('second-tab-storage', 'A new X tab reads saved settings');
    await page.locator('#reuse').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-xfc-velocity]').length === 1);
    assert.equal(await page.locator('[data-xfc-views]').count(), 0);
    await page.locator('#restore').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-xfc-velocity]').length === 3);
    check('virtual-list-reuse', 'Old original and quote badges disappear together, then recover without duplicates');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator('[data-xfc-views]').evaluate(node =>
      node.getBoundingClientRect().bottom <= node.parentElement.querySelector('[data-testid="like"]').getBoundingClientRect().top), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(output, 'narrow.png') });
    check('narrow-layout', '390px viewport has no horizontal overflow');
    await page.locator('[data-xfc-not-interested]').click();
    await page.waitForFunction(() => window.__notInterestedClicks === 1 && !document.querySelector('[data-xfc-not-interested]'));
    assert.equal(await page.locator('article').first().getAttribute('data-dismissed'), 'true');
    check('one-click-not-interested', 'Trusted click invokes native menu item silently and clears button');
    // Two-step unfollow confirmation on followed tweet: 1st click arms confirm, Escape cancels, 2nd click unfollows
    await page.locator('#tweet-followed [data-xfc-follow]').click();
    await page.waitForFunction(() => document.querySelector('#tweet-followed [data-xfc-follow]')?.dataset.xfcFollowState === 'confirm');
    assert.equal(await page.evaluate(() => window.__unfollowClicks), 0);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#tweet-followed [data-xfc-follow]')?.dataset.xfcFollowState === 'following');
    await page.locator('#tweet-followed [data-xfc-follow]').click();
    await page.waitForFunction(() => document.querySelector('#tweet-followed [data-xfc-follow]')?.dataset.xfcFollowState === 'confirm');
    await page.locator('#tweet-followed [data-xfc-follow]').click();
    await page.waitForFunction(() => window.__unfollowClicks === 1 && document.querySelector('#tweet-followed [data-xfc-follow]')?.dataset.xfcFollowMode === 'follow');
    assert.equal(await page.locator('#tweet-followed [data-xfc-block]').count(), 0);
    check('two-step-unfollow', 'Followed author requires inline confirm before invoking native unfollow and reverts to follow state');
    // Re-follow then test top-right block button: opens native confirmation dialog without auto-confirming
    await page.locator('#tweet-followed [data-xfc-follow]').click();
    await page.waitForFunction(() => window.__followClicks === 1 && document.querySelector('#tweet-followed [data-xfc-block]'));
    await page.locator('#tweet-followed [data-xfc-block]').click();
    await page.locator('[data-testid="confirmationSheetDialog"]').waitFor();
    assert.equal(await page.evaluate(() => window.__blockMenuClicks), 1);
    assert.equal(await page.evaluate(() => window.__blockConfirmClicks), 0);
    await page.locator('[data-testid="confirmationSheetCancel"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="confirmationSheetDialog"]'));
    await page.waitForFunction(() => (
      !document.querySelector('[role="menu"]')
      && document.querySelector('#tweet-followed [data-testid="caret"]')?.getAttribute('aria-expanded') === 'false'
      && !document.documentElement.hasAttribute('data-xfc-block-menu')
    ));
    assert.equal(await page.locator('#tweet-followed [data-xfc-block]').count(), 1);
    await page.locator('#tweet-followed [data-xfc-block]').click();
    await page.locator('[data-testid="confirmationSheetConfirm"]').click();
    await page.waitForFunction(() => window.__blockConfirmClicks === 1 && !document.querySelector('#tweet-followed [data-xfc-block]') && !document.querySelector('#tweet-followed [data-xfc-follow]'));
    check('followed-block-native-confirm', 'Top-right block opens native confirmation dialog, respects cancel, and clears controls after block');
    // Special follow: auto-bound private list, auto-switch off by default, trusted star/unstar + sidebar jump + popup status
    assert.equal(await page.locator('#tab-foryou').getAttribute('aria-selected'), 'true');
    assert.equal(await popup.locator('#auto-switch-special-follow').isChecked(), false);
    await page.waitForFunction(() => {
      const forYou = document.getElementById('tab-foryou')?.getBoundingClientRect().x;
      const special = document.getElementById('tab-special')?.getBoundingClientRect().x;
      const following = document.getElementById('tab-following')?.getBoundingClientRect().x;
      return forYou < special && special < following;
    });
    await popup.locator('#show-special-follow').uncheck();
    await page.waitForFunction(() => {
      const forYou = document.getElementById('tab-foryou')?.getBoundingClientRect().x;
      const following = document.getElementById('tab-following')?.getBoundingClientRect().x;
      const special = document.getElementById('tab-special')?.getBoundingClientRect().x;
      return forYou < following && following < special;
    });
    await popup.locator('#show-special-follow').check();
    await page.waitForFunction(() => {
      const forYou = document.getElementById('tab-foryou')?.getBoundingClientRect().x;
      const special = document.getElementById('tab-special')?.getBoundingClientRect().x;
      const following = document.getElementById('tab-following')?.getBoundingClientRect().x;
      return forYou < special && special < following;
    });
    await page.locator('#tweet-followed [data-xfc-special-follow]').click();
    await page.waitForFunction(() => window.__specialListAddClicks === 1 && document.querySelector('#tweet-followed')?.getAttribute('data-xfc-special-follow-post') === 'true');
    assert.equal(await page.locator('#tweet-followed [data-xfc-special-pill]').textContent(), '★ 特别关注');
    await popup.waitForFunction(() => document.getElementById('special-follow-binding')?.textContent === '特别关注'
      && document.getElementById('special-follow-meta')?.textContent === '1 人');
    await page.locator('#tab-following').click();
    await page.waitForFunction(() => document.getElementById('tab-following')?.getAttribute('aria-selected') === 'true');
    assert.equal(await page.locator('[data-xfc-special-nav]').count(), 0);
    await page.locator('#tab-special').click();
    await page.waitForFunction(() => document.getElementById('tab-special')?.getAttribute('aria-selected') === 'true' && document.querySelector('#tweet-followed')?.getAttribute('data-xfc-special-follow-view') === 'list');
    await page.locator('[data-testid="AppTabBar_Home_Link"]').click();
    await page.waitForFunction(() => document.getElementById('tab-following')?.getAttribute('aria-selected') === 'true' && document.querySelector('#tweet-followed')?.getAttribute('data-xfc-special-follow-view') === 'feed');
    await page.locator('#tweet-followed [data-xfc-special-follow]').click();
    await page.waitForFunction(() => window.__specialListRemoveClicks === 1 && !document.querySelector('#tweet-followed')?.hasAttribute('data-xfc-special-follow-post'));
    check('special-follow-list-flow', 'Auto-bound private list reorders tab left of Following without sidebar clutter, supports trusted star/unstar, Home click return, and popup state sync');
    const filterOptions = await context.newPage();
    await filterOptions.goto(`chrome-extension://${id}/filter-options.html`);
    await filterOptions.waitForFunction(() => !document.getElementById('settings').disabled);
    assert.match(await filterOptions.locator('#keywords').inputValue(), /^约炮\n/);
    assert.match(await filterOptions.locator('#status').innerText(), /尚未开启/);
    assert.equal(await popup.locator('#content-filter').isChecked(), false);
    assert.equal(await popup.locator('#filter-keyword-count').innerText(), '15 个词');
    await popup.locator('#content-filter').check();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-xfc-filtered]').count(), 0);
    await filterOptions.locator('#keywords').fill('轻量工具');
    await filterOptions.locator('#save').click();
    await filterOptions.waitForFunction(() => document.getElementById('status').textContent.includes('已保存 1 个关键词'));
    await popup.waitForFunction(() => document.getElementById('filter-keyword-count')?.textContent === '1 个词');
    for (const target of [page, second]) {
      await target.waitForFunction(() => document.querySelectorAll('[data-xfc-filtered]').length === 1);
      assert.equal(await target.locator('article[data-xfc-filtered]').evaluate(node => node.checkVisibility()), false);
      assert.equal(await target.locator('[data-xfc-filter-bar]').count(), 0);
    }
    await page.locator('article[data-xfc-filtered]').evaluate(node => node.setAttribute('data-test-was-hidden', ''));
    await popup.locator('#content-filter').uncheck();
    await page.waitForFunction(() => !document.querySelector('[data-xfc-filtered]'));
    assert.equal(await page.locator('[data-test-was-hidden]').isVisible(), true);
    await popup.locator('#content-filter').check();
    await page.waitForFunction(() => document.querySelectorAll('[data-xfc-filtered]').length === 1);
    await filterOptions.locator('#allowlist').fill('@fixture_author');
    await filterOptions.locator('#save').click();
    await filterOptions.waitForFunction(() => document.getElementById('status').textContent.includes('1 个白名单账号'));
    for (const target of [page, second]) await target.waitForFunction(() => !document.querySelector('[data-xfc-filtered]'));
    assert.deepEqual(await popup.evaluate(() => chrome.storage.local.get(['contentFilterAllowlist', 'contentFilterKeywords'])), { contentFilterAllowlist: ['fixture_author'], contentFilterKeywords: ['轻量工具'] });
    await filterOptions.locator('#reset').click();
    await filterOptions.waitForFunction(() => document.getElementById('keywords').value.startsWith('约炮\n'));
    check('local-content-filter', 'Off by default; popup switch and options-page keywords hide a bio-matched post outright on every tab with no leftover bar, turning off restores it, and an options-page allowlist entry brings it back');
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    check('no-page-errors-or-extra-requests', 'No unexpected request left the synthetic fixture');
  }
  report.status = 'passed';
} catch (error) {
  if (report.status !== 'blocked') report.status = 'failed';
  report.error = error.message;
  if (!live) console.error(error.stack);
  process.exitCode = report.status === 'blocked' ? 2 : 1;
} finally {
  await context?.close();
  if (!live) await fs.rm(profile, { recursive: true, force: true });
  report.finishedAt = new Date().toISOString();
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
