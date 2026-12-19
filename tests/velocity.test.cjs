const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const tick = () => new Promise(resolve => setTimeout(resolve, 40));
const author = id => `<div data-testid="User-Name"><a href="/demo/status/${id}"><time>1h</time></a></div>`;
const actions = `<div role="group"><div><button data-testid="reply"></button></div>
  <div><button data-testid="like"></button></div><div><button data-testid="bookmark"></button></div></div>`;

test('UserName author rows retain velocity badges on timelines and detail pages', async () => {
  const t = setup(`<article>${author('1').replace('User-Name', 'UserName')}</article><article><div data-testid="UserName"><a href="/demo">Main author</a></div><a href="/demo/status/2"><time>1h</time></a></article>`);
  try {
    t.w.history.replaceState({}, '', '/demo/status/2');
    send(t.w, [record('1'), record('2')]);
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 2);
  } finally { t.dom.window.close(); }
});
test('edited detail posts link the timestamp to edit history and still show the main velocity badge', async () => {
  const t = setup(`<article><div data-testid="User-Name"><a href="/demo">Main author</a></div><a href="/demo/status/2/history"><time>1h</time></a></article><article><div data-testid="User-Name"><a href="/other">Other</a></div><a href="/other/status/3/history"><time>1h</time></a></article>`);
  try {
    t.w.history.replaceState({}, '', '/demo/status/2');
    send(t.w, [record('2'), record('3')]);
    await tick();
    const badges = t.w.document.querySelectorAll('[data-xfc-velocity]');
    assert.equal(badges.length, 1);
    assert.equal(badges[0].closest('article'), t.w.document.querySelector('article'));
  } finally { t.dom.window.close(); }
});
function setup(html = author('1'), saved = {}, late = false) {
  const dom = new JSDOM(html, { url: 'https://x.com/home', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const observers = [];
  const NativeObserver = w.MutationObserver;
  w.MutationObserver = class extends NativeObserver { constructor(cb) { super(cb); observers.push(this); } };
  const close = w.close.bind(w);
  w.close = () => { observers.forEach(observer => observer.disconnect()); close(); };
  let listener, finish;
  w.chrome = { runtime: {}, storage: { local: { get(defaults, cb) { finish = () => cb({ ...defaults, ...saved }); if (!late) finish(); } }, onChanged: { addListener(cb) { listener = cb; } } } };
  w.postMessage = data => w.dispatchEvent(new w.MessageEvent('message', { data, origin: w.location.origin, source: w }));
  w.eval(fs.readFileSync('extension/velocity.js', 'utf8'));
  return { dom, w, finish: () => finish(), change(values) { listener(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { newValue: v }])), 'local'); } };
}
const record = (id, overrides = {}) => ({ id, valid: true, observedAt: Date.now(), createdAt: Date.now() - 3600000, views: 10000, likes: 100, reposts: 10, replies: 5, bookmarks: 3, ...overrides });
function send(w, tweets, origin = w.location.origin) { w.dispatchEvent(new w.MessageEvent('message', { data: { channel: 'x-follower-count-v1', type: 'tweets', tweets }, origin, source: w })); }

test('master switch off removes velocity badges and view totals and turning it on restores them', async () => {
  const t = setup(`<article>${author('1')}${actions}</article>`);
  try {
    t.w.eval(fs.readFileSync('extension/settings.js', 'utf8'));
    send(t.w, [record('1')]);
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 1);
    assert.equal(t.w.document.querySelector('[data-xfc-views]').textContent, '1万');
    t.change({ extensionEnabled: false });
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity], [data-xfc-velocity-group], [data-xfc-velocity-row], [data-xfc-views]').length, 0);
    send(t.w, [record('1')]);
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 0);
    t.change({ extensionEnabled: true });
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 1);
    assert.equal(t.w.document.querySelectorAll('[data-xfc-views]').length, 1);
  } finally { t.dom.window.close(); }
});

test('missing totals use the exact snapshot, keep the follow slot and yield to native analytics', async () => {
  const t = setup(`<article>${author('1')}${actions}</article>`);
  const doc = t.w.document;
  try {
    const now = Date.now();
    send(t.w, [record('1', { views: 85432, createdAt: now - 3 * 3600000, observedAt: now })]);
    await tick();
    const views = doc.querySelector('[data-xfc-views]');
    const like = doc.querySelector('[data-testid="like"]');
    assert.equal(views.previousElementSibling, like.parentElement);
    assert.equal(views.textContent, '8.5万');
    assert.equal(views.title, '浏览：85,432');
    assert.equal(views.getAttribute('aria-label'), views.title);
    assert.equal(doc.querySelector('[data-xfc-velocity]').textContent, '2.8万/小时');
    like.dataset.testid = 'unlike';
    like.parentElement.insertAdjacentHTML('afterend', '<div data-xfc-follow-slot></div>');
    send(t.w, [record('1', { views: 90000 })]);
    await tick();
    assert.equal(views.previousElementSibling, doc.querySelector('[data-xfc-follow-slot]'));
    assert.equal(views.textContent, '9万');
    assert.equal(views.title, '浏览：90,000');
    let mutations = 0;
    const observer = new t.w.MutationObserver(changes => { mutations += changes.length; });
    observer.observe(views.parentElement, { subtree: true, childList: true, attributes: true });
    t.w.dispatchEvent(new t.w.PopStateEvent('popstate'));
    await tick();
    observer.disconnect();
    assert.equal(mutations, 0, 'stable totals must not mutate the action bar');
    views.after(Object.assign(doc.createElement('a'), { href: '/demo/status/1/analytics', textContent: '9万' }));
    await tick();
    assert.equal(doc.querySelector('[data-xfc-views]'), null);
    doc.querySelector('a[href$="/analytics"]').remove();
    await tick();
    assert.equal(doc.querySelectorAll('[data-xfc-views]').length, 1);
    t.change({ showTweetVelocity: false });
    await tick();
    assert.equal(doc.querySelector('[data-xfc-views]'), null);
  } finally { t.dom.window.close(); }
});

test('native detail views, quotes, reused articles and unavailable data never get a stale total', async () => {
  const t = setup(`<article><div data-testid="User-Name"><a href="/demo">Author</a></div>
    <a href="/demo/status/1"><time>1h</time></a><a href="/demo/status/1/analytics">1万</a>${actions}</article>
    <article>${author('2')}<div role="link">${author('3')}${actions}</div>${actions}</article>`);
  const doc = t.w.document;
  try {
    t.w.history.replaceState({}, '', '/demo/status/1');
    send(t.w, [record('1'), record('2', { views: 0 }), record('3', { views: 50000 })]);
    await tick();
    assert.equal(doc.querySelectorAll('[data-xfc-velocity]').length, 3);
    assert.deepEqual([...doc.querySelectorAll('[data-xfc-views]')].map(n => n.textContent), ['0']);
    assert.equal(doc.querySelector('[role="link"] [data-xfc-views]'), null);
    doc.querySelector('a[href="/demo/status/2"]').href = '/demo/status/4';
    await tick();
    assert.equal(doc.querySelector('[data-xfc-views]'), null);
    send(t.w, [record('4', { views: 1345 })]);
    await tick();
    assert.equal(doc.querySelector('[data-xfc-views]').textContent, '1,345');
    send(t.w, [record('4', { valid: false })]);
    await tick();
    assert.equal(doc.querySelector('[data-xfc-views]'), null);
  } finally { t.dom.window.close(); }
});

test('velocity stays stable between snapshots and updates when fresh data arrives', async () => {
  const t = setup();
  try {
    const now = Date.now();
    t.w.Date.now = () => now;
    const snapshot = record('1', { observedAt: now, createdAt: now - 3600000, views: 1772921 });
    send(t.w, [snapshot]);
    await tick();
    const badge = t.w.document.querySelector('[data-xfc-velocity]');
    assert.equal(badge.textContent, '177.3万/小时');
    const title = badge.title;
    const tier = badge.dataset.tier;
    t.w.Date.now = () => now + 600000;
    t.w.document.querySelector('time').textContent = '70m';
    t.w.dispatchEvent(new t.w.PopStateEvent('popstate'));
    await tick();
    assert.equal(badge.textContent, '177.3万/小时');
    assert.equal(badge.title, title);
    assert.equal(badge.dataset.tier, tier);
    send(t.w, [{ ...snapshot, observedAt: now + 600000, views: 2100000 }]);
    await tick();
    assert.equal(badge.textContent, '180万/小时');
    assert.match(badge.title, /流速：1,800,000\/小时/);
  } finally { t.dom.window.close(); }
});

test('velocity display rounds small counts and abbreviates large counts', async () => {
  const values = [0, 999, 10000, 15000, 100000000];
  const t = setup(values.map((_, i) => author(String(i + 1))).join(''));
  try {
    const now = Date.now();
    send(t.w, values.map((value, i) => record(String(i + 1), {
      observedAt: now, createdAt: now - 3600000, views: value,
    })));
    await tick();
    assert.deepEqual([...t.w.document.querySelectorAll('[data-xfc-velocity]')].map(b => b.textContent),
      ['0/小时', '999/小时', '1万/小时', '1.5万/小时', '1亿/小时']);
  } finally { t.dom.window.close(); }
});

function bridgeSetup() {
  const { dom, w } = setup(author('1') + author('2') + author('3'));
  const messages = [];
  w.addEventListener('message', event => { if (event.data.type === 'tweets') messages.push(...event.data.tweets); });
  let response;
  w.fetch = () => Promise.resolve({ ok: true, url: 'https://x.com/i/api/graphql/abc/HomeTimeline', clone: () => ({ json: () => Promise.resolve(response) }) });
  w.eval(fs.readFileSync('extension/bridge.js', 'utf8'));
  return { dom, w, messages, async receive(value) { response = value; await w.fetch('/ignored'); await tick(); } };
}
const tweet = (id, extra = {}) => ({ __typename: 'Tweet', rest_id: id, views: { state: 'EnabledWithCount', count: '10000' }, legacy: { created_at: new Date(Date.now() - 3600000).toUTCString(), favorite_count: 100, retweet_count: 10, reply_count: 5, bookmark_count: 3 }, ...extra });

test('bridge extracts original and quoted tweet IDs, excludes promoted/missing/disabled/invalid counts, does not mutate response', async () => {
  const t = bridgeSetup();
  try {
    const payload = { timeline: [tweet('1', { quoted_status_result: { result: tweet('2') } }), { entryId: 'promoted-3', content: tweet('3') }, tweet('4', { views: { state: 'Disabled', count: '42' } }), tweet('5', { views: { state: 'EnabledWithCount', count: '-1' } })] };
    const before = JSON.stringify(payload);
    await t.receive(payload);
    assert.equal(JSON.stringify(payload), before);
    assert.deepEqual(t.messages.filter(x => x.valid).map(x => x.id).sort(), ['1', '2']);
    assert.deepEqual(t.messages.filter(x => !x.valid).map(x => x.id).sort(), ['3', '4', '5']);
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 2);
    t.messages.length = 0;
    t.w.postMessage({ channel: 'x-follower-count-v1', type: 'ready' });
    assert.equal(t.messages.length, 5);
    await t.receive({ promotedMetadata: {}, result: tweet('1') });
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 1);
  } finally { t.dom.window.close(); }
});

test('six minute floor, zero views, missing interaction fields and bounded score remain explicit', async () => {
  const t = setup(author('1') + author('2'));
  try {
    send(t.w, [record('1', { views: 5000, createdAt: Date.now(), likes: 1000, reposts: 1000, replies: 1000, bookmarks: 1000 }), record('2', { views: 0, bookmarks: undefined })]);
    await tick();
    const badges = t.w.document.querySelectorAll('[data-xfc-velocity]');
    assert.equal(badges[0].textContent, '5万/小时');
    assert.equal(badges[0].dataset.tier, 'viral');
    assert.match(badges[0].title, /爆帖指数：100.0\/100/);
    assert.equal(badges[1].textContent, '0/小时');
    assert.match(badges[1].title, /收藏：—/);
    assert.match(badges[1].title, /互动字段不完整/);
  } finally { t.dom.window.close(); }
});

test('quote mapping, DOM reuse, settings changes and invalid timestamps remove stale badges', async () => {
  const t = setup(`<article>${author('1')}<div role="link">${author('2')}</div></article>`);
  try {
    send(t.w, [record('1', { views: 500 }), record('2', { views: 5000 })]);
    await tick();
    let badges = t.w.document.querySelectorAll('[data-xfc-velocity]');
    assert.deepEqual([...badges].map(x => x.dataset.tier), ['normal', 'rising']);
    t.change({ velocityRisingThreshold: 100, velocityViralThreshold: 1000 });
    await tick();
    assert.deepEqual([...badges].map(x => x.dataset.tier), ['rising', 'viral']);
    t.w.document.querySelector('a').href = '/demo/status/999';
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 1);
    t.change({ showTweetVelocity: false }); await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 0);
    t.change({ showTweetVelocity: true }); await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 1);
    send(t.w, [record('2', { valid: false })]); await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 0);
    send(t.w, [record('2', { observedAt: Date.now() - 1800001 })]);
    send(t.w, [record('2', { createdAt: Date.now() + 100000 })]);
    send(t.w, [record('2')], 'https://evil.example'); await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 0);
  } finally { t.dom.window.close(); }
});

test('late settings read cannot override toggle, invalid thresholds fall back, timer expires records', async () => {
  const t = setup(author('1'), { showTweetVelocity: true }, true);
  try {
    t.change({ showTweetVelocity: false }); t.finish();
    send(t.w, [record('1')]); await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 0);
    t.change({ showTweetVelocity: true, velocityRisingThreshold: -1, velocityViralThreshold: 0 });
    send(t.w, [record('1', { views: 5000 })]); await tick();
    assert.equal(t.w.document.querySelector('[data-xfc-velocity]').dataset.tier, 'rising');
    const now = Date.now(); t.w.Date.now = () => now + 1800001;
    t.w.dispatchEvent(new t.w.PopStateEvent('popstate')); await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 0);
  } finally { t.dom.window.close(); }
});

test('popup rejects reversed and nonpositive thresholds and stores valid pair atomically', () => {
  const dom = new JSDOM(fs.readFileSync('extension/popup.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window, writes = [];
  w.chrome = { runtime: {}, storage: { local: { get(defaults, cb) { cb(defaults); }, set(values, cb) { writes.push(values); cb(); } } } };
  try {
    w.eval(fs.readFileSync('extension/popup.js', 'utf8'));
    const low = w.document.querySelector('#velocity-rising'), high = w.document.querySelector('#velocity-viral');
    const submit = () => w.document.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
    low.value = '100'; high.value = '50'; submit(); assert.equal(writes.length, 0);
    assert.match(w.document.querySelector('#status').textContent, /橙色的数要比蓝色大/);
    low.value = '0'; high.value = '50'; submit(); assert.equal(writes.length, 0);
    low.value = '500'; high.value = '5000'; submit();
    assert.equal(JSON.stringify(writes), '[{"velocityRisingThreshold":500,"velocityViralThreshold":5000}]');
    assert.equal(w.document.querySelector('#status').textContent, '');
  } finally { dom.window.close(); }
});

test('popup threshold button opens the inline editor with saved values and closes after saving', () => {
  const dom = new JSDOM(fs.readFileSync('extension/popup.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window;
  w.chrome = { runtime: {}, storage: { local: { get(defaults, cb) { cb({ ...defaults, velocityRisingThreshold: 800, velocityViralThreshold: 20000 }); }, set(values, cb) { cb(); } } } };
  try {
    w.eval(fs.readFileSync('extension/popup.js', 'utf8'));
    const toggle = w.document.querySelector('#velocity-threshold-toggle');
    const panel = w.document.querySelector('#velocity-advanced');
    assert.equal(panel.hidden, true);
    toggle.click();
    assert.equal(panel.hidden, false);
    assert.equal(w.document.querySelector('#home').hidden, true);
    assert.equal(w.document.querySelector('#title').textContent, '帖子流速');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(w.document.querySelector('#velocity-rising').value, '800');
    assert.equal(w.document.querySelector('#velocity-viral').value, '20000');
    w.document.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
    assert.equal(panel.hidden, true);
    assert.equal(w.document.querySelector('#home').hidden, false);
    assert.equal(w.document.querySelector('#title').textContent, 'XPand');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  } finally { dom.window.close(); }
});

test('real X quote cards without links use explicit quoted ID and matching timestamp', async () => {
  const createdAt = Date.now() - 3600000;
  const t = setup(`<article>${author('1')}<div role="link"><div data-testid="User-Name"><span>quoted author</span><div><time datetime="${new Date(createdAt).toISOString()}">1h</time></div></div></div></article>`);
  try {
    send(t.w, [record('1', { quotedId: '2', valid: false }), record('2', { createdAt, views: 5000 })]);
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 1);
    assert.equal(t.w.document.querySelector('[role="link"] [data-xfc-velocity]').textContent, '5,000/小时');
    t.w.document.querySelector('[role="link"] time').setAttribute('datetime', new Date(createdAt - 1000).toISOString());
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 0);
  } finally { t.dom.window.close(); }
});

test('bridge retains explicit quote relationship and wraps visibility results', async () => {
  const t = bridgeSetup();
  try {
    await t.receive(tweet('1', { views: { state: 'Disabled' }, quoted_status_result: { result: { __typename: 'TweetWithVisibilityResults', tweet: tweet('2') } } }));
    assert.equal(t.messages.find(x => x.id === '1').quotedId, '2');
    assert.equal(t.messages.find(x => x.id === '1').valid, false);
    assert.equal(t.messages.find(x => x.id === '2').valid, true);
  } finally { t.dom.window.close(); }
});

test('detail permalink outside author row maps only the matching main author and its quote', async () => {
  const createdAt = Date.now() - 3600000;
  const t = setup(`<article><div data-testid="User-Name"><a href="/demo">Main author</a></div><p>Body</p><a href="/demo/status/1"><time>1h</time></a><div role="link"><div data-testid="User-Name"><span>Quote author</span><time datetime="${new Date(createdAt).toISOString()}">1h</time></div></div></article><article><div data-testid="User-Name"><a href="/other">Other author</a></div><a href="/other/status/3"><time>1h</time></a></article>`);
  try {
    t.w.history.replaceState({}, '', '/demo/status/1');
    send(t.w, [record('1', { quotedId: '2' }), record('2', { createdAt }), record('3')]);
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 2);
    assert.equal(t.w.document.querySelectorAll('article')[1].querySelector('[data-xfc-velocity]'), null);
    t.w.history.replaceState({}, '', '/someone_else/status/1');
    t.w.dispatchEvent(new t.w.PopStateEvent('popstate'));
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-velocity]').length, 0);
  } finally { t.dom.window.close(); }
});

test('小号破圈与高收藏微标按阈值精确显示，大号与低样本不误报，关闭流速时一并隐藏', async () => {
  const html = [
    `<article><div data-testid="User-Name"><a href="/small_gem">Small</a><a href="/small_gem/status/1"><time>2h</time></a></div></article>`,
    `<article><div data-testid="User-Name"><a href="/big_acct">Big</a><a href="/big_acct/status/2"><time>1h</time></a></div></article>`,
    `<article><div data-testid="User-Name"><a href="/tiny_sample">Tiny</a><a href="/tiny_sample/status/3"><time>1h</time></a></div></article>`,
    `<article><div data-testid="User-Name"><a href="/from_counts">Counts</a><a href="/from_counts/status/4"><time>2h</time></a></div></article>`
  ].join('');
  const t = setup(html);
  try {
    const now = Date.now();
    send(t.w, [
      record('1', { observedAt: now, createdAt: now - 7200000, views: 56200, likes: 310, bookmarks: 486, authorFollowers: 820 }),
      record('2', { observedAt: now, createdAt: now - 3600000, views: 600000, likes: 500, bookmarks: 50, authorFollowers: 55000 }),
      record('3', { observedAt: now, createdAt: now - 3600000, views: 5000, likes: 5, bookmarks: 5, authorFollowers: 100 }),
      record('4', { observedAt: now, createdAt: now - 7200000, views: 25000, likes: 100, bookmarks: 60 })
    ]);
    t.w.dispatchEvent(new t.w.MessageEvent('message', {
      data: { channel: 'x-follower-count-v1', type: 'counts', users: [{ handle: 'from_counts', count: 1000 }] },
      origin: t.w.location.origin,
      source: t.w
    }));
    await tick();
    const articles = t.w.document.querySelectorAll('article');
    const s1 = [...articles[0].querySelectorAll('[data-xfc-signal]')];
    assert.deepEqual(s1.map(n => [n.dataset.xfcSignal, n.textContent]), [['breakout', '破圈 69x'], ['saved', '高收藏']]);
    assert.match(s1[0].title, /小号破圈：56,200 浏览 ÷ 820 粉丝 = 68.5x/);
    assert.match(s1[1].title, /高收藏：收藏 486 \/ 点赞 310（157%）/);
    assert.equal(articles[1].querySelectorAll('[data-xfc-signal]').length, 0);
    assert.equal(articles[2].querySelectorAll('[data-xfc-signal]').length, 0);
    const s4 = [...articles[3].querySelectorAll('[data-xfc-signal]')];
    assert.deepEqual(s4.map(n => [n.dataset.xfcSignal, n.textContent]), [['breakout', '破圈 25x'], ['saved', '高收藏']]);

    t.change({ showTweetVelocity: false });
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-signal]').length, 0);
    t.change({ showTweetVelocity: true });
    await tick();
    assert.equal(t.w.document.querySelectorAll('[data-xfc-signal]').length, 4);
  } finally { t.dom.window.close(); }
});

test('bridge 提取作者粉丝数与推广标记，供破圈和广告过滤复用', async () => {
  const t = bridgeSetup();
  try {
    await t.receive({
      timeline: [
        tweet('1', {
          views: { state: 'EnabledWithCount', count: '30000' },
          core: { user_results: { result: { core: { screen_name: 'SmallDev' }, relationship_counts: { followers: 1200 } } } }
        }),
        { entryId: 'promoted-3', content: tweet('3') }
      ]
    });
    const normal = t.messages.find(x => x.id === '1');
    const promo = t.messages.find(x => x.id === '3');
    assert.equal(normal.authorHandle, 'smalldev');
    assert.equal(normal.authorFollowers, 1200);
    assert.equal(promo.valid, false);
    assert.equal(promo.promoted, true);
  } finally { t.dom.window.close(); }
});

test('详情页纵向作者栏把流速与微标收拢到 @handle 同行横向分组，缺少 handle 行时回退左对齐横排并支持关闭清理', async () => {
  const detailHtml = `
    <article>
      <div data-testid="User-Name" style="display:flex;flex-direction:column">
        <div id="name-row" style="display:flex;flex-direction:row"><a href="/TodayKan">Today</a></div>
        <div id="handle-row" style="display:flex;flex-direction:row"><a href="/TodayKan">@TodayKan</a></div>
      </div>
      <p>正文</p>
      <a href="/TodayKan/status/10"><time>1h</time></a>
    </article>`;
  const t = setup(detailHtml);
  try {
    const now = Date.now();
    t.w.history.replaceState({}, '', '/TodayKan/status/10');
    send(t.w, [record('10', { observedAt: now, createdAt: now - 3600000, views: 250000, likes: 400, bookmarks: 350, authorFollowers: 3856 })]);
    await tick();
    const handleRow = t.w.document.getElementById('handle-row');
    const group = handleRow.querySelector('[data-xfc-velocity-group]');
    assert.ok(group);
    assert.equal(group.dataset.xfcPlacement, 'detail-inline');
    assert.equal(handleRow.hasAttribute('data-xfc-velocity-row'), true);
    assert.deepEqual([...group.children].map(n => n.textContent), ['25万/小时', '破圈 65x', '高收藏']);

    t.change({ showTweetVelocity: false });
    await tick();
    assert.equal(t.w.document.querySelector('[data-xfc-velocity-group]'), null);
    assert.equal(handleRow.hasAttribute('data-xfc-velocity-row'), false);
  } finally { t.dom.window.close(); }

  const fallbackHtml = `
    <article>
      <div data-testid="User-Name" style="display:flex;flex-direction:column">
        <a href="/TodayKan">Today</a>
        <div data-xfc-inline-profile=""></div>
      </div>
      <a href="/TodayKan/status/11"><time>1h</time></a>
    </article>`;
  const fallback = setup(fallbackHtml);
  try {
    const now = Date.now();
    fallback.w.history.replaceState({}, '', '/TodayKan/status/11');
    send(fallback.w, [record('11', { observedAt: now, createdAt: now - 3600000, views: 250000, likes: 400, bookmarks: 350, authorFollowers: 3856 })]);
    await tick();
    const userName = fallback.w.document.querySelector('[data-testid="User-Name"]');
    const group = userName.querySelector('[data-xfc-velocity-group]');
    assert.ok(group);
    assert.equal(group.dataset.xfcPlacement, 'stacked');
    assert.equal(group.nextElementSibling?.hasAttribute('data-xfc-inline-profile'), true);
  } finally { fallback.dom.window.close(); }
});

test('详情页 @handle 后紧跟数字流速时保持同行，不在同行与换行之间来回跳', async () => {
  const html = `
    <article>
      <div data-testid="User-Name" style="display:flex;flex-direction:column">
        <div style="display:flex;flex-direction:row"><a href="/magpie_router">Magpie</a></div>
        <div id="handle-row" style="display:flex;flex-direction:row"><a href="/magpie_router">@magpie_router</a></div>
      </div>
      <a href="/magpie_router/status/12"><time>1h</time></a>
    </article>`;
  const t = setup(html);
  try {
    const now = Date.now();
    t.w.history.replaceState({}, '', '/magpie_router/status/12');
    send(t.w, [record('12', { observedAt: now, createdAt: now - 3600000, views: 643 })]);
    await tick();
    const handleRow = t.w.document.getElementById('handle-row');
    assert.equal(handleRow.querySelector('[data-xfc-velocity]')?.textContent, '643/小时');
    let moves = 0;
    const observer = new t.w.MutationObserver(list => { moves += list.filter(m => m.type === 'childList').length; });
    observer.observe(t.w.document.querySelector('[data-testid="User-Name"]'), { childList: true, subtree: true });
    await tick(); await tick(); await tick();
    observer.disconnect();
    assert.equal(moves, 0);
    assert.equal(handleRow.querySelector('[data-xfc-velocity-group]')?.dataset.xfcPlacement, 'detail-inline');
  } finally { t.dom.window.close(); }
});
