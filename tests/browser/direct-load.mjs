import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Generated outside the project with seroval 1.9.11 crossSerialize and
// crossSerializeStream. The wire envelopes are inert text, never evaluated.
// Restore synthetic data in the two JSON strings so timestamps stay fresh.
const envelopes = JSON.parse(await readFile(new URL('./initial-packets.json', import.meta.url)));

function inlineData(sources, payloads) {
  return sources.map(source => {
    for (const [index, data] of payloads.entries()) {
      const placeholder = JSON.stringify(JSON.stringify({ data: 'PAYLOAD_' + (index + 1) }));
      const value = JSON.stringify(JSON.stringify({ data })).replaceAll('<', '\\x3C');
      source = source.replace(placeholder, () => value);
    }
    return '<script type="application/json">' + source + '</script>' +
      '<script>document.currentScript.previousElementSibling.remove()</script>';
  }).join('');
}

function fixture(detail, sources) {
  const created = Date.now() - 60000;
  const user = n => ({ core: { screen_name: 'demo_' + n },
    relationship_counts: { followers: 100 + n }, profile_bio: { description: '合成简介' + n } });
  const post = n => ({ __typename: 'Tweet', rest_id: String(500 + n),
    core: { user_results: { result: user(n) } }, views: { count: String(600 + n) },
    details: { created_at_ms: created, full_text: '合成正文 <' + n + '>' } });
  const first = post(1);
  const quote = post(4);
  first.quoted_tweet_results = { rest_id: quote.rest_id, result: quote };
  const payloads = detail ? [
    { tweet_result_by_rest_id: { result: first } },
    { threaded_conversation_with_injections_v2: { entries: [post(2), post(3)] } }
  ] : [
    { user_result_by_screen_name: { result: user(1) } },
    { user_result_by_screen_name: { result: { profile_user_originals_timeline: { entries: [
      { ...first, core: { user_results: { result: { core: user(1).core } } } }, post(2), post(3)
    ] } } } }
  ];
  const embedded = `<div role="link" data-slot="embedded-tweet-frame" data-href="/demo_4/status/504">
    <article id="p4"><div><div><div data-anchor-to-hovered-child><span>@demo_4</span></div>
    <span data-base-ui-tooltip-trigger>1m</span></div><div lang="zh">引用</div></div></article></div>`;
  function row(n) {
    const focal = detail && n === 1;
    const time = `<a href="/demo_${n}/status/${500 + n}" ${focal ? 'data-base-ui-tooltip-trigger' : 'id="r' + n + '-time"'}>1m</a>`;
    const author = `<div ${focal ? 'data-anchor-to-hovered-child' : 'id="r' + n + '-author"'}><a href="/demo_${n}">作者${n}</a></div>`;
    return `<article id="p${n}"><div class="@container/post">
      ${focal ? '<div>' + author + '</div>' : author + time}
      <button data-slot="xds-menu-trigger" aria-label="更多">…</button>
      </div><div id="r${n}-text">合成正文</div>${n === 1 ? embedded : ''}${focal ? time : ''}
      <div role="group"><div data-engagement-action="like"><button>喜欢</button></div></div></article>`;
  }
  return '<!doctype html><html lang="zh"><meta charset="utf-8">' + inlineData(sources, payloads)
    + '<main>' + [1, 2, 3].map(row).join('') + '</main></html>';
}

async function inspect(page) {
  return page.evaluate(() => [1, 2, 3, 4].map(n => {
    const article = document.getElementById('p' + n);
    const own = selector => [...article.querySelectorAll(selector)].filter(node => node.closest('article') === article);
    const [card] = own('[data-xfc-inline-profile]');
    const [badge] = own('[data-xfc-velocity]');
    return {
      handle: card?.dataset.xfcHandle, followers: card?.querySelector('[data-xfc-count]')?.textContent,
      bio: card?.textContent.includes('合成简介' + n),
      rate: badge?.textContent, totalInTitle: badge?.title.includes('浏览：' + (600 + n)),
      totals: own('[data-xfc-views]').map(node => node.textContent),
      cards: own('[data-xfc-inline-profile]').length, rates: own('[data-xfc-velocity]').length
    };
  }));
}

export async function checkDirectLoads(context, check) {
  const expected = [1, 2, 3, 4].map(n => ({
    handle: 'demo_' + n, followers: String(100 + n), bio: true,
    rate: (6000 + n * 10).toLocaleString('zh-CN') + '/小时', totalInTitle: true,
    // Quote cards have no native action bar. Verify the quote's own total in
    // its tooltip and ensure it never receives a second, independent slot.
    totals: n === 4 ? [] : [String(600 + n)], cards: 1, rates: 1
  }));
  for (const detail of [true, false]) for (const [mode, sources] of Object.entries(envelopes)) {
    const name = 'direct-' + (detail ? 'post-' : 'profile-') + mode;
    const url = 'https://x.com/demo_1' + (detail ? '/status/501' : '');
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      if (route.request().url() === url && route.request().resourceType() === 'document') {
        return route.fulfill({ contentType: 'text/html', body: fixture(detail, sources) });
      }
      errors.push('Unexpected request: ' + route.request().resourceType());
      return route.abort();
    });
    await page.goto(url);
    for (const step of ['open', 'reload']) {
      if (step === 'reload') await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('[data-xfc-velocity]').length >= 4
        && document.querySelectorAll('[data-xfc-inline-profile]').length >= 4
        && document.querySelectorAll('[data-xfc-views]').length >= 3, null, { timeout: 3000 });
      assert.deepEqual(await inspect(page), expected, name + '-' + step);
      assert.equal(await page.locator('script[type="application/json"]').count(), 0);
      assert.deepEqual(errors, []);
      check(name + '-' + step, 'Four distinct profiles, follower counts, rates and totals. No API traffic.');
    }
    await page.close();
  }
}
