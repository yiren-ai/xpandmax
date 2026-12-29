const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const rulesScript = fs.readFileSync('extension/filter-rules.js', 'utf8');
const filterScript = fs.readFileSync('extension/filter.js', 'utf8');
const optionsScript = fs.readFileSync('extension/filter-options.js', 'utf8');
const css = fs.readFileSync('extension/content.css', 'utf8');
const channel = 'x-follower-count-v1';
const tick = () => new Promise(resolve => setTimeout(resolve, 40));

function tweet(handle, id, text, quote = '') {
  return `<article data-testid="tweet" tabindex="0">
    <div class="native">
      <div data-testid="User-Name"><div><a href="/${handle}"><span>${handle}</span></a></div><div><a href="/${handle}/status/${id}"><time datetime="2026-12-07T06:30:00.000Z">1h</time></a></div></div>
      <div data-testid="tweetText">${text}</div>
      ${quote}
    </div>
  </article>`;
}

function storage(initial = {}) {
  const data = { ...initial };
  const listeners = [];
  const local = {
    get(defaults, callback) {
      const output = {};
      for (const [key, value] of Object.entries(defaults)) output[key] = Object.hasOwn(data, key) ? data[key] : value;
      callback(output);
    },
    set(values, callback) {
      const changes = {};
      for (const [key, value] of Object.entries(values)) { changes[key] = { oldValue: data[key], newValue: value }; data[key] = value; }
      listeners.forEach(listener => listener(changes, 'local'));
      callback?.();
    },
    remove(key, callback) {
      const changes = { [key]: { oldValue: data[key] } };
      delete data[key];
      listeners.forEach(listener => listener(changes, 'local'));
      callback?.();
    }
  };
  return { data, chrome: { runtime: {}, storage: { local, onChanged: { addListener: listener => listeners.push(listener) } } } };
}

function setup(html, saved = { contentFilterEnabled: true }, url = 'https://x.com/home') {
  const dom = new JSDOM(`<style>${css}</style><nav><a data-testid="AppTabBar_Profile_Link" href="/me">我</a></nav><main>${html}</main>`, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const observers = [];
  const frames = new Set();
  const NativeObserver = w.MutationObserver;
  w.MutationObserver = class extends NativeObserver { constructor(callback) { super(callback); observers.push(this); } };
  const nativeFrame = w.requestAnimationFrame.bind(w);
  w.requestAnimationFrame = callback => { const id = nativeFrame(time => { frames.delete(id); callback(time); }); frames.add(id); return id; };
  const close = w.close.bind(w);
  w.close = () => { observers.forEach(observer => observer.disconnect()); frames.forEach(id => w.cancelAnimationFrame(id)); close(); };
  w.postMessage = data => w.dispatchEvent(new w.MessageEvent('message', { data, origin: w.location.origin, source: w }));
  const store = storage(saved);
  w.chrome = store.chrome;
  w.eval(fs.readFileSync('extension/settings.js', 'utf8'));
  w.eval(rulesScript);
  w.eval(filterScript);
  return { dom, w, store, main: w.document.querySelector('main') };
}

function counts(w, users) {
  w.dispatchEvent(new w.MessageEvent('message', { data: { channel, type: 'counts', users }, origin: w.location.origin, source: w }));
}

const blocked = article => article.hasAttribute('data-xfc-filtered');
const cell = html => `<div data-testid="cellInnerDiv"><div>${html}</div></div>`;

test('默认关闭；开启后命中正文的帖子连同所在格子直接隐藏，全角、大小写和零宽字符也能命中', async () => {
  const { dom, w, store, main } = setup(
    cell(tweet('spam1', '1', '同城约\u200b炮私我')) + cell(tweet('spam2', '2', '看我的 ＯｎｌｙＦａｎｓ')) + cell(tweet('normal', '3', '今天写了个插件')),
    {}
  );
  const shown = node => w.getComputedStyle(node).display !== 'none';
  try {
    await tick();
    assert.equal(main.querySelectorAll('[data-xfc-filtered]').length, 0);
    store.chrome.storage.local.set({ contentFilterEnabled: true }); await tick();
    const [a, b, c] = main.querySelectorAll('article');
    assert.deepEqual([a, b, c].map(blocked), [true, true, false]);
    assert.deepEqual([a, b, c].map(shown), [false, false, true]);
    assert.deepEqual([...main.querySelectorAll('[data-testid="cellInnerDiv"]')].map(shown), [false, false, true]);
    assert.equal(main.textContent.includes('已折叠'), false);
    store.chrome.storage.local.set({ contentFilterEnabled: false }); await tick();
    assert.equal(main.querySelectorAll('[data-xfc-filtered]').length, 0);
    assert.deepEqual([a, b, c].map(shown), [true, true, true]);
  } finally { dom.window.close(); }
});

test('总开关关闭后已屏蔽的帖子重新显示，打开后恢复屏蔽', async () => {
  const { dom, w, store, main } = setup(cell(tweet('spam1', '1', '同城约炮私我')) + cell(tweet('normal', '2', '今天写了个插件')));
  const shown = node => w.getComputedStyle(node).display !== 'none';
  try {
    await tick();
    const [a, b] = main.querySelectorAll('article');
    assert.deepEqual([a, b].map(blocked), [true, false]);
    store.chrome.storage.local.set({ extensionEnabled: false }); await tick();
    assert.equal(main.querySelectorAll('[data-xfc-filtered]').length, 0);
    assert.deepEqual([...main.querySelectorAll('[data-testid="cellInnerDiv"]')].map(shown), [true, true]);
    main.append(w.document.createElement('div')); await tick();
    assert.equal(main.querySelectorAll('[data-xfc-filtered]').length, 0);
    store.chrome.storage.local.set({ extensionEnabled: true }); await tick();
    assert.deepEqual([a, b].map(blocked), [true, false]);
  } finally { dom.window.close(); }
});

test('简介命中也隐藏；引用帖正文不算命中', async () => {
  const quote = '<div role="link"><div data-testid="User-Name"><div>q</div></div><div data-testid="tweetText">引用里写了博彩</div></div>';
  const { dom, w, main } = setup(tweet('bioSpam', '1', '早上好') + tweet('quoter', '2', '看看这个', quote));
  try {
    await tick();
    const [a, b] = main.querySelectorAll('article');
    assert.equal(blocked(a), false);
    counts(w, [{ handle: 'bioSpam', bio: '主页有惊喜 💋' }]);
    await tick();
    assert.equal(blocked(a), true);
    assert.equal(blocked(b), false);
  } finally { dom.window.close(); }
});

test('已关注、自己、白名单、详情页作者和主页主人都不屏蔽', async () => {
  const html = tweet('friend', '1', '博彩') + tweet('me', '2', '博彩') + tweet('trusted', '3', '博彩') + tweet('stranger', '4', '博彩');
  const { dom, w, main } = setup(html, { contentFilterEnabled: true, contentFilterAllowlist: ['@Trusted', 'bad handle!'] });
  try {
    counts(w, [{ handle: 'friend', following: true }]);
    await tick();
    assert.deepEqual([...main.querySelectorAll('article')].map(blocked), [false, false, false, true]);
  } finally { dom.window.close(); }
  const detail = setup(tweet('author', '9', '博彩') + tweet('replier', '10', '博彩'), { contentFilterEnabled: true }, 'https://x.com/Author/status/9');
  try {
    await tick();
    assert.deepEqual([...detail.main.querySelectorAll('article')].map(blocked), [false, true]);
  } finally { detail.dom.window.close(); }
  const profile = setup(tweet('owner', '11', '博彩'), { contentFilterEnabled: true }, 'https://x.com/owner/with_replies');
  try {
    await tick();
    assert.equal(blocked(profile.main.querySelector('article')), false);
  } finally { profile.dom.window.close(); }
});

test('设置页加入白名单后，该作者已隐藏的帖子重新显示，其他作者不受影响', async () => {
  const { dom, store, main } = setup(tweet('spam', '1', '博彩') + tweet('spam', '2', '百家乐') + tweet('other', '3', '网赌'));
  try {
    await tick();
    assert.deepEqual([...main.querySelectorAll('article')].map(blocked), [true, true, true]);
    store.chrome.storage.local.set({ contentFilterAllowlist: ['spam'] }); await tick();
    assert.deepEqual([...main.querySelectorAll('article')].map(blocked), [false, false, true]);
  } finally { dom.window.close(); }
});

test('虚拟列表复用节点时按新帖子重新判断', async () => {
  const { dom, w, main } = setup(tweet('spam', '1', '博彩'));
  try {
    await tick();
    const article = main.querySelector('article');
    assert.equal(blocked(article), true);
    const native = article.querySelector('.native');
    native.querySelector('a[href="/spam"]').setAttribute('href', '/clean');
    native.querySelector('time').parentElement.setAttribute('href', '/clean/status/5');
    native.querySelector('[data-testid="tweetText"]').textContent = '正常内容';
    await tick();
    assert.equal(blocked(article), false);
    native.querySelector('a[href="/clean"]').setAttribute('href', '/other');
    native.querySelector('time').parentElement.setAttribute('href', '/other/status/6');
    native.querySelector('[data-testid="tweetText"]').textContent = '纸飞机群拉人';
    await tick();
    assert.equal(blocked(article), true);
  } finally { dom.window.close(); }
});

test('自定义关键词替换默认词，清空后不屏蔽，删除设置后回到默认词', async () => {
  const { dom, store, main } = setup(tweet('a', '1', '博彩') + tweet('b', '2', 'Crypto 空投'));
  try {
    await tick();
    const [a, b] = main.querySelectorAll('article');
    assert.deepEqual([blocked(a), blocked(b)], [true, false]);
    store.chrome.storage.local.set({ contentFilterKeywords: ['空投'] }); await tick();
    assert.deepEqual([blocked(a), blocked(b)], [false, true]);
    store.chrome.storage.local.set({ contentFilterKeywords: [] }); await tick();
    assert.deepEqual([blocked(a), blocked(b)], [false, false]);
    store.chrome.storage.local.remove('contentFilterKeywords'); await tick();
    assert.deepEqual([blocked(a), blocked(b)], [true, false]);
  } finally { dom.window.close(); }
});

test('设置页：缺省显示默认词，保存时去重清洗，恢复默认会删除自定义词', async () => {
  const dom = new JSDOM(fs.readFileSync('extension/filter-options.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window;
  const store = storage({ contentFilterAllowlist: ['alice'] });
  w.chrome = store.chrome;
  try {
    w.eval(rulesScript);
    w.eval(optionsScript);
    const $ = id => w.document.getElementById(id);
    assert.equal($('settings').disabled, false);
    assert.match($('keywords').value, /^约炮\n裸聊/);
    assert.equal($('allowlist').value, '@alice');
    assert.match($('status').textContent, /尚未开启/);
    $('keywords').value = '空投\n  空投 \nＡＢＣ\nabc\n\n加群，私信';
    $('allowlist').value = '@Alice\nhttps://x.com/Bob/status/1\n不合法 handle\n@carol';
    $('filter-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
    assert.deepEqual([...store.data.contentFilterKeywords], ['空投', 'ＡＢＣ', '加群', '私信']);
    assert.deepEqual([...store.data.contentFilterAllowlist], ['alice', 'bob', 'carol']);
    assert.match($('status').textContent, /已保存 4 个关键词、3 个白名单账号/);
    $('reset').click();
    assert.equal(Object.hasOwn(store.data, 'contentFilterKeywords'), false);
    assert.match($('keywords').value, /^约炮/);
  } finally { dom.window.close(); }
});

test('新版正文过滤保留自己、已关注和白名单，引用卡片不影响原帖', async () => {
  const row = (name, id, text) => `<article>
    <div class="@container/post"><div id="r${id}-author"><a href="/${name}">${name}</a></div>
    <a id="r${id}-time" href="/${name}/status/${id}">1h</a></div>
    <span id="r${id}-text">${text}</span></article>`;
  const quote = '<div role="link" data-slot="embedded-tweet-frame" data-href="/other/status/12">' + row('other', 12, '博彩') + '</div>';
  const { w, main } = setup(row('me', 1, '博彩') + row('friend', 2, '博彩') + row('allowed', 3, '博彩') +
    row('spam', 4, '博彩') + row('safe', 5, '正文').replace('</article>', quote + '</article>'),
    { contentFilterEnabled: true, contentFilterAllowlist: ['allowed'] });
  try {
    const nav = w.document.querySelector('nav a');
    nav.removeAttribute('data-testid');
    nav.setAttribute('aria-label', 'Profile');
    w.eval(fs.readFileSync('extension/content.js', 'utf8'));
    counts(w, [{ handle: 'friend', following: true }]);
    await tick();
    const expected = [false, false, false, true, false, false];
    assert.deepEqual([...main.querySelectorAll('article')].map(blocked), expected);
    nav.setAttribute('aria-label', 'プロフィール');
    nav.insertAdjacentHTML('beforebegin','<a href="/home">Home</a>');
    await tick();
    assert.deepEqual([...main.querySelectorAll('article')].map(blocked), expected);
    nav.insertAdjacentHTML('afterend','<a href="/other">Other</a>');
    await tick();
    assert.equal(main.querySelectorAll('[data-xfc-filtered]').length, 0);
  } finally { w.close(); }
});
