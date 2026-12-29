const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const notInterestedCode = fs.readFileSync('extension/not-interested.js', 'utf8');
const followCode = fs.readFileSync('extension/follow.js', 'utf8');
const contentCode = fs.readFileSync('extension/content.js', 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 40));

function setup({ path = '/home', forYouSelected = true, withTabs = true, caretWrapped = false } = {}) {
  const tabs = withTabs ? `
    <div role="tablist">
      <button role="tab" id="tab-foryou" aria-selected="${forYouSelected ? 'true' : 'false'}">为你推荐</button>
      <button role="tab" id="tab-following" aria-selected="${forYouSelected ? 'false' : 'true'}">正在关注</button>
    </div>` : '';
  const headerRight = caretWrapped
    ? `<div id="right-cluster" style="display:flex;flex-direction:row"><button id="grok" type="button">G</button><div id="caret-wrap" style="display:flex;flex-direction:column"><button data-testid="caret" type="button">···</button></div></div>`
    : `<button data-testid="caret" type="button">···</button>`;
  const dom = new JSDOM(`<!doctype html><html><body>
    <a data-testid="AppTabBar_Profile_Link" href="/Me">Me</a>
    <main data-testid="primaryColumn">
      ${tabs}
      <article id="post-1">
        <div id="header-row" style="display:flex;flex-direction:row;justify-content:space-between">
          <div data-testid="User-Name">
            <a href="/Alice">Alice</a>
            <a href="/Alice/status/101"><time>1h</time></a>
          </div>
          ${headerRight}
        </div>
        <div role="link">
          <div data-testid="User-Name"><a href="/Bob">Bob</a></div>
          <button data-testid="caret" type="button">···</button>
        </div>
      </article>
      <article id="post-own">
        <div style="display:flex;flex-direction:row;justify-content:space-between">
          <div data-testid="User-Name">
            <a href="/Me">Me</a>
            <a href="/Me/status/102"><time>1h</time></a>
          </div>
          <button data-testid="caret" type="button">···</button>
        </div>
      </article>
    </main>
  </body></html>`, { url: `https://x.com${path}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const observers = [];
  const NativeObserver = w.MutationObserver;
  w.MutationObserver = class extends NativeObserver {
    constructor(cb) { super(cb); observers.push(this); }
  };
  const close = w.close.bind(w);
  w.close = () => { observers.forEach(observer => observer.disconnect()); close(); };
  w.eval(fs.readFileSync('extension/settings.js', 'utf8'));
  w.eval(followCode);
  w.eval(notInterestedCode);
  w.eval(contentCode);
  const article = w.document.getElementById('post-1');
  const caret = article.querySelector('[data-testid="caret"]');
  let clicks = 0;
  function sendUsers(users) {
    w.dispatchEvent(new w.MessageEvent('message', {
      data: { channel: 'x-follower-count-v1', type: 'counts', users },
      origin: w.location.origin,
      source: w
    }));
  }
  function sendTweets(tweets) {
    w.dispatchEvent(new w.MessageEvent('message', {
      data: { channel: 'x-follower-count-v1', type: 'tweets', tweets },
      origin: w.location.origin,
      source: w
    }));
  }
  function nativeMenu(labels = ['对这条帖子不感兴趣', '关注 @Alice', '屏蔽 @Alice'], { removeArticle = true } = {}) {
    caret.addEventListener('click', () => {
      const existing = w.document.querySelector('[role="menu"]');
      if (existing) {
        existing.remove();
        caret.setAttribute('aria-expanded', 'false');
        return;
      }
      caret.setAttribute('aria-expanded', 'true');
      const menu = w.document.createElement('div');
      menu.setAttribute('role', 'menu');
      for (const text of labels) {
        const item = w.document.createElement('div');
        item.setAttribute('role', 'menuitem');
        item.textContent = text;
        item.addEventListener('click', () => {
          clicks++;
          menu.remove();
          caret.setAttribute('aria-expanded', 'false');
          if (removeArticle) article.innerHTML = '<div>已减少此类推荐</div>';
        });
        menu.append(item);
      }
      w.document.body.append(menu);
    });
  }
  async function ready(extra = {}) {
    sendUsers([
      { handle: 'Alice', count: 5000, following: false, ...extra },
      { handle: 'Bob', count: 300, following: false },
      { handle: 'Me', count: 800, following: false }
    ]);
    await tick();
  }
  function start() {
    const button = article.querySelector('[data-xfc-not-interested]');
    return w.xpandmaxNotInterested.start({
      button,
      article,
      handle: button.dataset.xfcHandle,
      postKey: button.dataset.xfcPostKey
    });
  }
  return { dom, w, article, caret, sendUsers, sendTweets, nativeMenu, ready, start, clicks: () => clicks };
}

test('一键不感兴趣只出现在首页「为你推荐」的未关注非广告主帖上，切 Tab 与开关即时生效', async () => {
  const f = setup();
  try {
    await f.ready();
    assert.equal(f.w.document.querySelectorAll('[data-xfc-not-interested]').length, 1);
    const btn = f.article.querySelector('[data-xfc-not-interested]');
    assert.equal(btn.dataset.xfcHandle, 'alice');
    assert.equal(btn.dataset.xfcPushRight, 'true');
    assert.equal(btn.nextElementSibling, f.caret);

    // 切到「正在关注」立刻隐藏，切回「为你推荐」恢复
    f.w.document.getElementById('tab-foryou').setAttribute('aria-selected', 'false');
    f.w.document.getElementById('tab-following').setAttribute('aria-selected', 'true');
    await tick();
    assert.equal(f.w.document.querySelector('[data-xfc-not-interested]'), null);

    f.w.document.getElementById('tab-foryou').setAttribute('aria-selected', 'true');
    f.w.document.getElementById('tab-following').setAttribute('aria-selected', 'false');
    await tick();
    assert.equal(f.w.document.querySelectorAll('[data-xfc-not-interested]').length, 1);

    // 关闭作者信息卡时按钮仍独立可用；关闭不感兴趣开关时隐藏
    f.w.document.documentElement.setAttribute('data-xfc-show-author-profile', 'false');
    await tick();
    assert.equal(f.w.document.querySelectorAll('[data-xfc-not-interested]').length, 1);

    f.w.document.documentElement.setAttribute('data-xfc-show-not-interested', 'false');
    await tick();
    assert.equal(f.w.document.querySelector('[data-xfc-not-interested]'), null);

    f.w.document.documentElement.setAttribute('data-xfc-show-not-interested', 'true');
    await tick();
    assert.equal(f.w.document.querySelectorAll('[data-xfc-not-interested]').length, 1);

    // 广告帖、已关注、已请求关注或被屏蔽不显示
    f.sendTweets([{ id: '101', valid: false, promoted: true, observedAt: Date.now() }]);
    await tick();
    assert.equal(f.w.document.querySelector('[data-xfc-not-interested]'), null);

    // 真实 X 部分无 /status/ 时间链接的广告卡片也不显示
    const adArticle = f.w.document.createElement('article');
    adArticle.innerHTML = '<div style="display:flex;flex-direction:row;justify-content:space-between"><div data-testid="User-Name"><a href="/AdBrand">AdBrand</a><span>Ad</span></div><button data-testid="caret" type="button">···</button></div>';
    f.w.document.querySelector('main').append(adArticle);
    f.sendUsers([{ handle: 'AdBrand', count: 5000, following: false }]);
    await tick();
    assert.equal(adArticle.querySelector('[data-xfc-not-interested]'), null);
  } finally { f.dom.window.close(); }

  const detail = setup({ path: '/Alice/status/101' });
  try {
    await detail.ready();
    assert.equal(detail.w.document.querySelector('[data-xfc-not-interested]'), null);
  } finally { detail.dom.window.close(); }
});

test('真实 X 的包裹容器结构下按钮插在右侧横排且不移动原生 caret', async () => {
  const f = setup({ caretWrapped: true });
  try {
    await f.ready();
    const btn = f.article.querySelector('[data-xfc-not-interested]');
    const cluster = f.w.document.getElementById('right-cluster');
    const wrap = f.w.document.getElementById('caret-wrap');
    assert.equal(btn.parentElement, cluster);
    assert.equal(btn.nextElementSibling, wrap);
    assert.equal(f.caret.parentElement, wrap);
    assert.equal(btn.dataset.xfcPushRight, undefined);
  } finally { f.dom.window.close(); }
});

test('网页伪造点击不能触发不感兴趣', async () => {
  const f = setup();
  let calls = 0;
  try {
    await f.ready();
    f.w.xpandmaxNotInterested.start = () => { calls++; };
    f.article.querySelector('[data-xfc-not-interested]').click();
    await tick();
    assert.equal(calls, 0);
  } finally { f.dom.window.close(); }
});

test('支持中英文原生菜单精确匹配并静默触发一次，不误点广告或拉黑', async () => {
  for (const label of ['对这条帖子不感兴趣', 'Not interested in this post']) {
    const f = setup();
    try {
      await f.ready();
      f.nativeMenu([label, '关注 @Alice', '屏蔽 @Alice']);
      await f.start();
      await tick();
      assert.equal(f.clicks(), 1);
      assert.equal(f.w.document.querySelector('[role="menu"]'), null);
      assert.equal(f.w.document.documentElement.hasAttribute('data-xfc-follow-menu'), false);
    } finally { f.dom.window.close(); }
  }

  const wrong = setup();
  try {
    await wrong.ready();
    wrong.nativeMenu(['对这条广告不感兴趣', 'Not interested in this ad', '隐藏 @Alice', '屏蔽 @Alice']);
    await wrong.start();
    await tick();
    assert.equal(wrong.clicks(), 0);
    assert.equal(wrong.w.document.querySelector('[role="menu"]'), null);
    assert.equal(wrong.w.document.documentElement.hasAttribute('data-xfc-follow-menu'), false);
    assert.equal(wrong.article.querySelector('[data-xfc-not-interested]').dataset.xfcDismissState, 'error');
  } finally { wrong.dom.window.close(); }
});

test('已有弹窗或菜单打开时中止操作，避免冲突', async () => {
  const f = setup();
  try {
    await f.ready();
    const dialog = f.w.document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    f.w.document.body.append(dialog);
    f.nativeMenu();
    await f.start();
    await tick();
    assert.equal(f.clicks(), 0);
    assert.equal(f.article.querySelector('[data-xfc-not-interested]').dataset.xfcDismissState, 'error');
  } finally { f.dom.window.close(); }
});

test('pinned home tabs exclude other tablists and a closing Base UI menu', async () => {
  const f = setup();
  try {
    const doc = f.w.document;
    doc.querySelector('#tab-foryou').dataset.pinnedTimeline = 'for-you';
    doc.querySelector('#tab-following').dataset.pinnedTimeline = 'following';
    doc.querySelector('main').insertAdjacentHTML('afterbegin',
      '<div role="tablist"><span role="tab"></span><span role="tab" aria-selected="true">Following</span></div>');
    doc.body.insertAdjacentHTML('beforeend', '<div data-closed data-ending-style role="menu"><div role="menuitem">对此帖子不感兴趣</div></div>');
    await f.ready();
    f.caret.dataset.slot = 'xds-menu-trigger';
    let clicks = 0;
    f.caret.onclick = () => {
      f.caret.ariaExpanded = 'true';
      const menu = doc.createElement('div');
      menu.role = 'menu';
      doc.body.append(menu);
      f.w.setTimeout(() => {
        menu.innerHTML = '<div role="menuitem">对此帖子不感兴趣</div>';
        menu.firstChild.onclick = () => {
          clicks++;
          f.caret.ariaExpanded = 'false';
          menu.setAttribute('data-ending-style', '');
        };
      }, 25);
    };
    await f.start();
    assert.equal(clicks, 1);
    assert.equal(doc.documentElement.hasAttribute('data-xfc-follow-menu'), false);
    doc.querySelector('#tab-foryou').ariaSelected = 'false';
    doc.querySelector('#tab-following').ariaSelected = 'true';
    assert.equal(f.w.xpandmaxNotInterested.isForYouTimeline(), false);
  } finally { f.w.close(); }
});

for (const label of ['Kein Interesse an diesem Post',"Ce post ne m'intéresse pas",'Il post non mi interessa',
  '이 게시물에 관심 없음','Esse post não me interessa']) {
  test('localized dismissal: '+label,async t=>{
    const f=setup();t.after(()=>f.w.close());
    await f.ready(); f.nativeMenu([label]);await f.start();
    assert.equal(f.clicks(),1);
  });
}
