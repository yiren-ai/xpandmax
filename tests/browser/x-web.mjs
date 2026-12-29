import assert from 'node:assert/strict';

const modern = `<nav><a aria-label="Profile" href="/fixture_me">Profile</a></nav>
<main><div role="tablist"><button role="tab" aria-selected="true">For you</button></div>
<article>
<div class="@container/post" style="display:flex">
  <div id="_r_1_-author"><a href="/fixture_author">测试作者</a></div>
  <a id="_r_1_-time" href="/fixture_author/status/101">1h</a>
  <button aria-label="More" data-slot="xds-menu-trigger">…</button>
</div>
<div id="_r_1_-text">合成正文</div>
<div role="group" id="_r_1_-counts" style="display:flex">
  <div data-engagement-action="like"><button>100</button></div>
  <button data-engagement-action="share" aria-label="Share" aria-haspopup="menu">Share</button>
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
    ['dom', modern, current, same], ['combined', modern, next, api],
    ['permalink-only', modern.replace(' id="_r_1_-time"', ''), next, api]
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
    // Account data and tweet metrics arrive in separate message events.
    // The star can appear before either, so wait for both renders.
    await page.waitForFunction(() => document.querySelector('[data-xfc-inline-profile]')
      && document.querySelector('[data-xfc-velocity]') && document.querySelector('[data-xfc-views]')
      && document.querySelector('[data-xfc-special-follow]'));
    const result = await page.evaluate(inspect);
    if (Object.values(result).every(Boolean)) check('x-web-' + name, result);
    else failures.push({ name, ...result });
    if (name === 'permalink-only') {
      assert.equal(await page.locator('time, [id$="-time"], a[href*="/analytics"]').count(), 0);
      assert.equal(await page.locator('[data-xfc-layout="card"]').getAttribute('data-xfc-handle'), 'fixture_author');
      assert.equal(await page.locator('[data-xfc-views]').textContent(), '6,000');
      assert.match(await page.locator('[data-xfc-velocity]').textContent(), /小时/);
    }
    if (name === 'combined') {
      assert.equal(await page.locator('[data-xfc-views]').textContent(), '6,000');
      assert.equal(await page.locator('[data-xfc-signal="saved"]').count(), 1);
      assert.equal(await page.locator('[data-xfc-follow-slot] + [data-xfc-views]').count(), 1);
      assert.equal(await page.locator('[data-xfc-relation]').textContent(), '关注了你');
      assert.equal(await page.locator('[id$="-time"] + [data-xfc-velocity-group]').count(), 1);
      await page.evaluate(() => {
        document.querySelector('[role="group"]').insertAdjacentHTML('beforeend',
          '<div data-engagement-action="generic"><button aria-label="6000 Views">6K</button></div>');
      });
      await page.waitForFunction(() => !document.querySelector('[data-xfc-views]'));
      await page.evaluate(() => { document.querySelector('[id$="-time"]').href = '/other/status/101'; });
      await page.waitForFunction(() => !document.querySelector('[data-xfc-special-follow], [data-xfc-velocity], [data-xfc-inline-profile]'));
      check('x-web-reuse', 'No duplicate native total or actions left on an inconsistent author/permalink pair');
    }
    await page.close();
  }
  assert.deepEqual(failures, []);
  await checkDetail(context, check, next, tweet);
  await checkControls(context, check);
  for (const [route, data] of [['/home', { home: { home_timeline_urt: [next] } }],
    ['/fixture_author/status/101', { tweet_result_by_rest_id: { result: next } }],
    ['/fixture_author', { user_result_by_screen_name: { result: { profile_user_originals_timeline: [next] } } }]]) {
    const page = await context.newPage();
    const value = JSON.stringify(JSON.stringify({ data, label: "<p>it's a post</p>" }))
      .replaceAll('<', '\\x3C').replaceAll("'", "\\'");
    const assignment = route === '/home' ? '' : '$R[23]=';
    const packet = '<script type="application/json" id="packet">$R[2].next(' + assignment
      + '{kind:1,requestId:2,key:"fixture",value:' + value + '})</script>';
    const body = '<!doctype html><meta charset="utf-8">' + packet + '<script>document.getElementById("packet").remove()</script>' + modern;
    await page.route('https://x.com' + route, request => request.fulfill({ contentType: 'text/html', body }));
    await page.goto('https://x.com' + route);
    await page.locator('[data-xfc-inline-profile]').waitFor({ timeout: 3000 });
    await page.locator('[data-xfc-velocity]').waitFor({ timeout: 3000 });
    assert.equal(await page.locator('#packet').count(), 0);
    assert.equal(await page.locator('[data-xfc-views]').textContent(), '6,000');
    await page.close();
    check('web-inline-stream-' + route, 'Transient, synthetic post JSON with no network response');
  }
}

async function checkDetail(context, check, post, tweet) {
  const page = await context.newPage();
  const detail = 'https://x.com/fixture_author/status/101';
  const quote = tweet('102', 44000, 2);
  const data = { ...post, quoted_tweet_results: { rest_id: '102', result: quote } };
  const markup = `<html lang="en"><article><div class="@container/post">
    <div><div data-anchor-to-hovered-child><a href="/fixture_author">作者</a></div>
      <button aria-label="More">…</button></div>
    <div lang="en">Text</div>
    <div role="link" data-slot="embedded-tweet-frame" data-href="/fixture_quote/status/102">
      <article><div><div><div data-anchor-to-hovered-child><span>@fixture_quote</span></div>
        <span><span data-base-ui-tooltip-trigger>2h</span></span></div><div lang="en">Quote</div></div></article>
    </div>
    <a href="/fixture_author/status/101" data-base-ui-tooltip-trigger>Yesterday</a>
    <a href="/fixture_author/status/101" data-base-ui-tooltip-trigger>6,000 Views</a>
    <div role="group"><div data-engagement-action="like"><button>Like</button></div></div>
  </div></article></html>`;
  await page.route(detail, route => route.fulfill({ contentType: 'text/html', body: markup }));
  await page.route('https://api.x.com/graphql/fixture/TweetDetail', route =>
    route.fulfill({ headers: { 'Access-Control-Allow-Origin': 'https://x.com' }, json: { data } }));
  await page.goto(detail);
  await page.evaluate(() => fetch('https://api.x.com/graphql/fixture/TweetDetail').then(r => r.json()));
  await page.waitForFunction(() => document.querySelectorAll('[data-xfc-velocity]').length === 2);
  assert.equal(await page.locator('[data-xfc-layout="card"]').getAttribute('data-xfc-handle'), 'fixture_author');
  assert.equal(await page.locator('[data-xfc-layout="quote"]').getAttribute('data-xfc-handle'), 'fixture_quote');
  assert.equal(await page.locator('[data-xfc-views], [data-xfc-special-follow], [data-xfc-follow]').count(), 0);
  assert.equal(await page.locator('[data-slot] [data-xfc-velocity]').getAttribute('data-tier'), 'viral');
  await page.close();
  check('x-web-detail', 'Focal and linkless embedded authors and rates are distinct. No duplicate totals or signed-out controls');
}

// Recycle legacy rows but switch to linkless menu items, unmarked checkbox
// and dialog controls. The separate profile case models immediate writes.
async function checkControls(context, check) {
  const page = await context.newPage();
  await page.goto('https://x.com/home');
  await page.waitForFunction(() => document.querySelectorAll('[data-xfc-follow]').length === 2);
  await page.evaluate(() => {
    const root = document.querySelector('main');
    document.querySelector('#tab-foryou').dataset.pinnedTimeline = 'for-you';
    document.querySelector('#tab-following').dataset.pinnedTimeline = 'following';
    root.removeAttribute('data-testid');
    document.querySelector('[data-testid="AppTabBar_Profile_Link"]').ariaLabel = 'Profile';
    document.querySelector('article [role="link"]').remove();
    for (const [i, article] of [...document.querySelectorAll('article')].slice(0, 2).entries()) {
      const row = article.querySelector('.author-row');
      row.classList.add('@container/post');
      const header = row.querySelector('[data-testid="User-Name"]');
      const time = header.querySelector('time').closest('a');
      time.textContent = '1h';
      header.after(time);
      header.id = 'post' + i + '-author';
      time.id = 'post' + i + '-time';
      article.querySelector('p').id = 'post' + i + '-text';
      article.querySelector('[data-testid="like"]').parentElement.dataset.engagementAction = 'like';
      const menu = article.querySelector('[data-testid="caret"]');
      menu.ariaLabel = 'More';
      menu.dataset.slot = 'xds-menu-trigger';
      menu.setAttribute('aria-haspopup', 'menu');
      article.querySelectorAll('[data-xfc-special-follow],[data-xfc-follow],[data-xfc-not-interested]').forEach(n => n.remove());
    }
    document.querySelectorAll('[data-testid]').forEach(n => n.removeAttribute('data-testid'));
  });
  await page.waitForFunction(() => document.querySelectorAll('[data-xfc-special-follow]').length === 2
    && document.title === 'XpandMax isolated extension test');
  assert.equal(await page.locator('#notif-badge').isVisible(), false);
  assert.equal(await page.locator('#chat-badge').isVisible(), false);
  assert.equal(await page.title(), 'XpandMax isolated extension test');
  await page.locator('#share-101').click();
  await page.locator('[data-xfc-copy-markdown]').click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /fixture_author\/status\/101/);
  await page.locator('#tab-following').click();
  await page.waitForFunction(() => !document.querySelector('[data-xfc-not-interested]'));
  await page.locator('#tab-foryou').click();
  await page.locator('[data-xfc-not-interested]').click();
  await page.waitForFunction(() => window.__notInterestedClicks === 1);
  const followed = page.locator('#tweet-followed');
  await followed.locator('[data-xfc-special-follow]').click();
  await page.waitForFunction(() => window.__specialListAddClicks === 1 && document.querySelector('[data-xfc-special-pill]'), null, { timeout: 4000 });
  await followed.locator('[data-xfc-special-follow]').click();
  await page.waitForFunction(() => window.__specialListRemoveClicks === 1 && !document.querySelector('[data-xfc-special-pill]'));
  await followed.locator('[data-xfc-follow]').click();
  await followed.locator('[data-xfc-follow-state="confirm"]').click();
  await page.waitForFunction(() => window.__unfollowClicks === 1);
  await followed.locator('[data-xfc-follow-mode="follow"]').click();
  await page.waitForFunction(() => window.__followClicks === 1 && document.querySelector('[data-xfc-block]'));
  await followed.locator('[data-xfc-block]').click();
  await page.locator('[role="dialog"]').waitFor();
  assert.equal(await page.evaluate(() => window.__blockConfirmClicks), 0);
  await page.close();
  await checkWebProfile(context, check);
  check('x-web-controls', 'Recycled rows without test IDs: unread title and nav, share, For You only, star/unstar, unfollow/follow, block confirmation');
}

async function checkWebProfile(context, check) {
  const page = await context.newPage();
  const url = 'https://x.com/fixture_mutual';
  const body = `<!doctype html><meta charset="utf-8">
    <nav><a aria-label="Profile" href="/fixture_me">Me</a></nav>
    <main><section>
      <div><button id="trigger" data-slot="xds-menu-trigger" aria-haspopup="menu" aria-expanded="false" aria-label="More">…</button></div>
      <div><h1>Fixture</h1><span dir="ltr">@fixture_mutual</span><div><a href="/fixture_mutual/followers">Followers</a></div></div>
    </section>
    <article><button aria-label="More" aria-haspopup="menu" data-slot="xds-menu-trigger">…</button></article></main>`;
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body }));
  const listId = '2129085444763869289';
  await page.route('https://api.x.com/graphql/fixture/**', route => {
    const op = new URL(route.request().url()).pathname.split('/').at(-1);
    const data = op === 'listAddMemberSlotQuery'
      ? { user_result_by_rest_id: { result: { ownerships_slice: { items: [
        { list: { rest_id: listId, name: '特别关注', accessibility: 'Private', is_member: false } }] } } } }
      : op === 'ListMemberAdd'
        ? { list_member_add_v4: { __typename: 'AddListMemberSuccessResult' } }
        : { list_member_remove_v3: { __typename: 'List' } };
    return route.fulfill({ headers: { 'Access-Control-Allow-Origin': 'https://x.com' }, json: { data } });
  });
  await page.goto(url);
  await page.evaluate(listId => {
    window.writes = 0;
    const trigger = document.querySelector('#trigger');
    trigger.onclick = () => {
      trigger.ariaExpanded = 'true';
      const menu = document.createElement('div');
      menu.role = 'menu';
      menu.innerHTML = '<div role="menuitem">Add/remove from Highlights</div>';
      menu.firstChild.onclick = () => window.writes++;
      document.body.append(menu);
      setTimeout(() => {
        const item = document.createElement('div');
        item.role = 'menuitem';
        item.textContent = 'Add/remove from Lists';
        item.onclick = () => {
          trigger.ariaExpanded = 'false';
          menu.setAttribute('data-closed', '');
          menu.setAttribute('data-ending-style', '');
          setTimeout(() => menu.remove(), 100);
          const picker = document.createElement('div');
          picker.role = 'dialog';
          picker.innerHTML = '<span>特别关注</span><button aria-pressed="false">Add</button>';
          const button = picker.querySelector('button');
          const base = 'https://api.x.com/graphql/fixture/';
          const userId = '104';
          button.disabled = true;
          fetch(base + 'listAddMemberSlotQuery?variables=' + encodeURIComponent(JSON.stringify({ userId })))
            .then(r => r.json()).then(() => { button.disabled = false; });
          button.onclick = async () => {
            window.writes++;
            const add = button.ariaPressed !== 'true';
            await fetch(base + (add ? 'ListMemberAdd' : 'setListMembershipRemoveMutation'),
              { method: 'POST', body: JSON.stringify({ variables: { listId, userId } }) });
            button.ariaPressed = String(add);
          };
          document.body.append(picker);
        };
        menu.append(item);
      }, 50);
    };
  }, listId);
  const star = page.locator('[data-xfc-special-follow][data-xfc-context="profile"]');
  await star.click({ timeout: 4000 });
  await page.locator('[data-xfc-special-toast]').waitFor({ timeout: 4000 });
  await page.locator('[role="menu"]').waitFor({ state: 'detached' });
  assert.match(await page.locator('[data-xfc-special-toast]').innerText(), /手动/);
  assert.equal(await page.locator('[role="dialog"] button').isVisible(), true);
  assert.equal(await page.locator('[data-xfc-list-menu]').count(), 0);
  assert.equal(await star.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => window.writes), 0);
  const native = page.locator('[role="dialog"] button');
  for (const expected of ['true', 'false']) {
    await native.click();
    await page.waitForFunction(value => document.querySelector('[data-xfc-context="profile"]').ariaPressed === value,
      expected, { timeout: 2200 });
    assert.doesNotMatch(await page.locator('[data-xfc-special-toast]').innerText(), /手动/);
  }
  assert.equal(await page.evaluate(() => window.writes), 2);
  check('x-web-manual-list-results', 'Only the user operates Add/Remove. Matching receipts sync the profile star and toast');
  await page.close();
  check('x-web-native-list-handoff', 'Profile star opens a lazy linkless menu and leaves immediate Add/Remove to the user');
}
