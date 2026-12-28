import assert from 'node:assert/strict';

const modern = `<nav><a aria-label="Profile" href="/fixture_me">Profile</a></nav>
<main><div role="tablist"><button role="tab" aria-selected="true">For you</button></div>
<article>
<div class="@container/post" style="display:flex">
  <div id="101-author"><a href="/fixture_author">测试作者</a></div>
  <a id="101-time" href="/fixture_author/status/101">1h</a>
  <button aria-label="More" data-slot="xds-menu-trigger">…</button>
</div>
<div id="101-text">合成正文</div>
<div role="group" id="101-counts" style="display:flex">
  <div data-engagement-action="like"><button>100</button></div>
  <button aria-label="Share" aria-haspopup="menu">Share</button>
</div>
</article></main>`;

export async function checkWebLayouts(context, check, html, tweet) {
  const old = html.slice(0, html.indexOf('<div role="link">')) +
    html.slice(html.indexOf('<div role="group"'), html.indexOf('</article>')) + '</article></main>';
  const { legacy, core, rest_id, __typename, views } = tweet('101', 6000, 1);
  const next = { rest_id, __typename, views: { count: views.count },
    core: { user_results: { result: { user: core.user_results.result } } },
    details: { created_at_ms: Date.parse(legacy.created_at), full_text: '合成正文全篇', display_text_range: [0, 6] },
    counts: { favorite_count: 100, bookmark_count: 60, retweet_count: 20, reply_count: 5 } };
  const current = { legacy, core, rest_id, __typename, views };
  const same = 'https://x.com/i/api/graphql/fixture/HomeTimeline';
  const api = 'https://api.x.com/graphql/fixture/HomeTimeline';
  const failures = [];
  for (const [name, markup, data, url] of [
    ['control', old, current, same], ['fields', old, next, same], ['origin', old, current, api],
    ['dom', modern, current, same], ['combined', modern, next, api]
  ]) {
    const page = await context.newPage();
    await page.route('https://x.com/home', route => route.fulfill({ contentType: 'text/html', body: markup }));
    await page.route(url, route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': 'https://x.com' }, json: { data } }));
    await page.goto('https://x.com/home');
    await page.evaluate(async url => {
      window.received = {};
      window.addEventListener('message', ({ data }) => {
        if (data?.channel === 'x-follower-count-v1') window.received[data.type] = data;
      });
      await (await fetch(url)).json();
    }, url);
    const inspect = () => {
      const has = key => !!document.querySelector('[data-xfc-' + key + ']');
      return { user: window.received.counts?.users[0]?.count === 123400,
        valid: !!window.received.tweets?.tweets[0]?.valid, text: !!window.received.texts?.texts[0]?.text,
        profile: has('inline-profile'), views: has('views'), velocity: has('velocity'), star: has('special-follow') };
    };
    await page.waitForFunction(() => document.querySelector('[data-xfc-velocity]') && document.querySelector('[data-xfc-special-follow]'), null, { timeout: 1800 }).catch(() => {});
    const result = await page.evaluate(inspect);
    if (Object.values(result).every(Boolean)) check('x-web-' + name, result);
    else failures.push({ name, ...result });
    await page.close();
  }
  assert.deepEqual(failures, []);
}
