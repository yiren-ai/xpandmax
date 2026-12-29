const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const content = fs.readFileSync('extension/content.js', 'utf8');
const follow = fs.readFileSync('extension/follow.js', 'utf8');
const bridge = fs.readFileSync('extension/bridge.js', 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 40));
const header = handle => `<div data-testid="User-Name"><div><a href="/${handle}">${handle}</a></div><div><span>@${handle}</span></div></div>`;
const actionBar = (likeTestId = 'like') => `<div role="group"><div><button data-testid="reply">1</button></div><div><button data-testid="retweet">2</button></div><div><button data-testid="${likeTestId}">12</button></div></div>`;
function setup(options = {}) {
  const { withActionBar = true, likeTestId = 'like' } = options;
  const bar = withActionBar ? actionBar(likeTestId) : '';
  const dom = new JSDOM(`<a data-testid="AppTabBar_Profile_Link" href="/Me">我</a><main><article>${header('Alice')}<button data-testid="caret" aria-expanded="false">更多</button><div role="link">${header('Bob')}${actionBar()}</div>${bar}</article><article>${header('Me')}<button data-testid="caret">更多</button>${bar}</article></main>`, {
    url: 'https://x.com/home', runScripts: 'outside-only', pretendToBeVisual: true
  });
  const w = dom.window;
  const observers = [];
  const Observer = w.MutationObserver;
  w.MutationObserver = class extends Observer {
    constructor(callback) { super(callback); observers.push(this); }
  };
  const close = w.close.bind(w);
  w.close = () => { observers.forEach(observer => observer.disconnect()); close(); };
  w.postMessage = data => w.dispatchEvent(new w.MessageEvent('message', { data, origin: w.location.origin, source: w }));
  w.eval(fs.readFileSync('extension/settings.js', 'utf8'));
  w.eval(follow);
  w.eval(content);
  const send = users => w.postMessage({ channel: 'x-follower-count-v1', type: 'counts', users });
  const article = w.document.querySelector('article');
  const caret = article.querySelector('[data-testid="caret"]');
  const state = { following: false };
  let clicks = 0;
  function nativeMenu(label = '关注 @Alice', result) {
    caret.onclick = () => {
      if (caret.getAttribute('aria-expanded') === 'true') {
        caret.setAttribute('aria-expanded', 'false');
        w.document.querySelector('[role="menu"]')?.remove();
        return;
      }
      caret.setAttribute('aria-expanded', 'true');
      const menu = w.document.createElement('div'); menu.role = 'menu';
      const item = w.document.createElement('button'); item.role = 'menuitem'; item.textContent = label;
      item.onclick = () => { clicks++; result?.(); menu.remove(); caret.setAttribute('aria-expanded', 'false'); };
      menu.append(item); w.document.body.append(menu);
    };
  }
  async function ready(extra = {}) { send([{ handle: 'Alice', count: 12500, bio: '简介', following: false, ...extra }, { handle: 'Bob', count: 2, following: false }, { handle: 'Me', count: 3, following: false }]); await tick(); }
  function start() { const details = article.querySelector('[data-xfc-inline-profile]'); return w.xpandmaxFollow.start({ button: article.querySelector('[data-xfc-follow]'), details, handle: 'alice', getProfile: () => state }); }
  return { dom, w, article, caret, send, state, nativeMenu, ready, start, clicks: () => clicks };
}

test('未关注主帖显示关注，已关注主帖显示取关与屏蔽，自己、引用、请求中与已屏蔽不显示', async () => {
  const f = setup();
  try {
    await f.ready();
    assert.equal(f.w.document.querySelectorAll('[data-xfc-follow]').length, 1);
    assert.equal(f.w.document.querySelectorAll('[data-xfc-block]').length, 0);
    const button = f.article.querySelector('[data-xfc-follow]');
    assert.equal(button.textContent, '关注');
    assert.equal(button.dataset.xfcFollowMode, 'follow');
    assert.equal(button.dataset.xfcPlacement, 'actionbar');
    assert.equal(button.parentElement.hasAttribute('data-xfc-follow-slot'), true);
    assert.notEqual(button.parentElement.previousElementSibling.querySelector('[data-testid="like"]'), null);
    assert.equal(f.article.querySelector('[data-xfc-inline-profile] [data-xfc-follow]'), null);
    await f.ready({ following: true, followRequestSent: false, followBlocked: false });
    const followedBtn = f.article.querySelector('[data-xfc-follow]');
    assert.notEqual(followedBtn, null);
    assert.equal(followedBtn.dataset.xfcFollowMode, 'unfollow');
    assert.equal(followedBtn.dataset.xfcFollowState, 'following');
    assert.equal(followedBtn.textContent, '取消关注');
    assert.equal(f.w.document.querySelectorAll('[data-xfc-block]').length, 1);
    const blockBtn = f.article.querySelector('[data-xfc-block]');
    assert.equal(blockBtn.getAttribute('aria-label'), '屏蔽 @alice');
    assert.equal(f.article.querySelector('[role="link"] [data-xfc-block]'), null);
    for (const extra of [{ followRequestSent: true }, { followBlocked: true }]) {
      await f.ready({ following: false, followRequestSent: false, followBlocked: false, ...extra });
      assert.equal(f.w.document.querySelector('[data-xfc-follow]'), null);
      assert.equal(f.w.document.querySelector('[data-xfc-follow-slot]'), null);
      assert.equal(f.w.document.querySelector('[data-xfc-block]'), null);
    }
  } finally { f.dom.window.close(); }
});

test('已点赞状态同样把关注按钮放在点赞旁，无点赞栏时回退到作者信息行', async () => {
  const liked = setup({ likeTestId: 'unlike' });
  try {
    await liked.ready();
    const button = liked.article.querySelector('[data-xfc-follow]');
    assert.equal(button.dataset.xfcPlacement, 'actionbar');
    assert.equal(button.parentElement.hasAttribute('data-xfc-follow-slot'), true);
    assert.notEqual(button.parentElement.previousElementSibling.querySelector('[data-testid="unlike"]'), null);
    liked.w.document.documentElement.setAttribute('data-xfc-show-author-profile', 'false');
    await tick();
    assert.equal(liked.w.document.querySelector('[data-xfc-follow]'), null);
    assert.equal(liked.w.document.querySelector('[data-xfc-follow-slot]'), null);
  } finally { liked.dom.window.close(); }

  const fallback = setup({ withActionBar: false });
  try {
    await fallback.ready();
    const button = fallback.article.querySelector('[data-xfc-follow]');
    assert.equal(button.dataset.xfcPlacement, 'inline');
    assert.notEqual(button.closest('[data-xfc-inline-profile]'), null);
  } finally { fallback.dom.window.close(); }
});

test('网页伪造的点击不能发起关注，关注按钮也不展开简介', async () => {
  const f = setup();
  let calls = 0;
  try {
    await f.ready();
    f.w.xpandmaxFollow.start = () => { calls++; };
    f.article.querySelector('[data-xfc-follow]').click(); await tick();
    assert.equal(calls, 0);
    assert.equal(f.article.querySelector('[data-xfc-expanded]').hidden, true);
  } finally { f.dom.window.close(); }
});

test('只点一次精确匹配的原生关注，等待服务器确认后才显示已关注', async () => {
  const f = setup();
  try {
    await f.ready(); f.nativeMenu();
    const task = f.start(); await tick();
    assert.equal(f.clicks(), 1);
    assert.equal(f.w.xpandmaxFollow.state('alice').status, 'pending');
    assert.equal(f.article.querySelector('[data-xfc-follow]').disabled, true);
    await f.start(); assert.equal(f.clicks(), 1);
    f.state.following = true; f.send([{ handle: 'Alice', following: true }]);
    await task; await tick();
    assert.equal(f.article.querySelector('[data-xfc-follow]').textContent, '已关注');
    assert.equal(f.article.querySelector('[data-xfc-expanded]').hidden, true);
    assert.equal(f.w.document.querySelector('[role="menu"]'), null);
    assert.equal(f.w.document.documentElement.hasAttribute('data-xfc-follow-menu'), false);
  } finally { f.dom.window.close(); }
});

test('原生菜单已是取消关注时不点击，账号不同或菜单不匹配时停止', async () => {
  for (const label of ['取消关注 @Alice', '关注 @Bob', '不再关注 @Alice']) {
    const f = setup();
    try {
      await f.ready(); f.nativeMenu(label); await f.start();
      assert.equal(f.clicks(), 0);
      assert.equal(f.w.xpandmaxFollow.state('alice').status, label.startsWith('取消关注') ? 'success' : 'error');
      assert.equal(f.w.document.querySelector('[role="menu"]'), null);
    } finally { f.dom.window.close(); }
  }
});

test('关注请求待批准显示已请求，响应失败不误报成功', async () => {
  for (const requested of [true, false]) {
    const f = setup();
    try {
      await f.ready();
      const nativeTimeout = f.w.setTimeout.bind(f.w);
      f.w.setTimeout = (fn, delay, ...args) => nativeTimeout(fn, delay === 10000 ? 50 : delay, ...args);
      f.nativeMenu('Follow @Alice', requested ? () => { f.state.followRequestSent = true; f.send([{ handle: 'Alice', followRequestSent: true }]); } : undefined);
      await f.start(); await tick();
      assert.equal(f.clicks(), 1);
      assert.equal(f.w.xpandmaxFollow.state('alice').status, requested ? 'requested' : 'error');
      assert.equal(f.article.querySelector('[data-xfc-follow]').textContent, requested ? '已请求' : '重试关注');
    } finally { f.dom.window.close(); }
  }
});

test('作者 DOM 复用及已打开菜单时不执行关注', async () => {
  const f = setup();
  try {
    await f.ready(); f.nativeMenu();
    f.caret.onclick = () => {
      f.article.querySelector('a').href = '/Carol';
      f.article.querySelector('[data-testid="User-Name"] > div + div span').textContent = '@Carol';
      f.caret.setAttribute('aria-expanded', 'true');
      const menu = f.w.document.createElement('div'); menu.role = 'menu'; menu.textContent = '关注 @Alice'; f.w.document.body.append(menu);
    };
    await f.start(); assert.equal(f.clicks(), 0);
    assert.equal(f.w.xpandmaxFollow.state('alice').status, 'error');
  } finally { f.dom.window.close(); }
});

test('桥接兼容新旧关注状态并读取原生关注结果，同时提取关注你且忽略无关写入响应', async () => {
  const f = setup(); const messages = [];
  try {
    f.w.postMessage = data => messages.push(data);
    let url = 'https://x.com/i/api/graphql/example/Users';
    let body = [{ core: { screen_name: 'Alice' }, relationship_perspectives: { following: false, blocking: false, blocked_by: false, followed_by: true }, follow_request_sent: false }, { legacy: { screen_name: 'Bob', following: true, follow_request_sent: false } }];
    f.w.fetch = async () => ({ ok: true, url, clone: () => ({ json: async () => body }) });
    f.w.eval(bridge); await f.w.fetch('fixture'); await tick();
    const alice = messages[0].users.find(u => u.handle === 'alice');
    assert.equal(alice.following, false); assert.equal(alice.followBlocked, false); assert.equal(alice.followRequestSent, false);
    assert.equal(alice.followedBy, true);
    url = 'https://x.com/i/api/1.1/friendships/create.json'; body = { screen_name: 'Alice', following: false, follow_request_sent: false };
    await f.w.fetch('fixture'); await tick(); assert.equal(messages.at(-1).users[0].following, true);
    const count = messages.length;
    body = { screen_name: 'Alice', following: true, errors: [{ message: 'failed' }] };
    await f.w.fetch('fixture'); await tick(); assert.equal(messages.length, count);
    url = 'https://x.com/i/api/1.1/favorites/create.json'; await f.w.fetch('fixture'); await tick(); assert.equal(messages.length, count);
  } finally { f.dom.window.close(); }
});

test('原生取消关注或取消申请后，旧的成功状态不会锁死关注按钮', async () => {
  for (const requested of [false, true]) {
    const f = setup();
    try {
      await f.ready();
      f.nativeMenu('Follow @Alice', () => {
        if (requested) f.state.followRequestSent = true;
        else f.state.following = true;
        f.send([{ handle: 'Alice', ...f.state }]);
      });
      await f.start(); await tick();
      assert.equal(f.article.querySelector('[data-xfc-follow]').textContent, requested ? '已请求' : '已关注');
      assert.equal(f.article.querySelector('[data-xfc-follow]').disabled, requested);
      // Neither unrelated profile updates nor old relationship replays undo a result.
      f.send([{ handle: 'Alice', count: 12501 }]);
      f.send([{ handle: 'Alice', following: false, followRequestSent: false,
        observedAt: { following: Date.now() - 1000, followRequestSent: Date.now() - 1000 } }]);
      await tick();
      assert.equal(f.article.querySelector('[data-xfc-follow]').textContent, requested ? '已请求' : '已关注');
      assert.equal(f.article.querySelector('[data-xfc-follow]').disabled, requested);
      f.state.following = false;
      f.state.followRequestSent = false;
      f.send([{ handle: 'Alice', ...f.state }]);
      await tick();
      const button = f.article.querySelector('[data-xfc-follow]');
      assert.equal(button.disabled, false);
      assert.equal(button.textContent, '关注');
      assert.equal(button.dataset.xfcFollowMode, 'follow');
    } finally { f.dom.window.close(); }
  }
});

test('关注确认前发出的 Fetch 和 XHR 晚到时不会回退状态，原生取消仍生效', async () => {
  for (const requested of [false, true]) {
    const f = setup();
    try {
      let now = Date.now();
      f.w.Date.now = () => now;
      f.w.XMLHttpRequest = class extends f.w.EventTarget { send() {} };
      const xhr = () => {
        const request = new f.w.XMLHttpRequest();
        request.send();
        return (url, body) => {
          Object.assign(request, { status: 200, responseURL: `https://x.com${url}`, responseType: 'json', response: body });
          request.dispatchEvent(new f.w.Event('loadend'));
        };
      };
      let finishFetch;
      f.w.fetch = () => new Promise(resolve => { finishFetch = resolve; });
      f.w.eval(bridge);
      await f.ready();
      const timeline = '/i/api/graphql/example/Timeline';
      const staleProfile = { screen_name: 'Alice', following: false, follow_request_sent: false };
      const oldFetch = f.w.fetch(timeline);
      const oldXhr = xhr();
      f.nativeMenu('Follow @Alice', () => {
        // A request start and native confirmation can share the same clock tick.
        if (!requested) now += 10;
        f.state.following = !requested;
        f.state.followRequestSent = requested;
        xhr()('/i/api/1.1/friendships/create.json', { ...staleProfile, follow_request_sent: requested });
      });
      await f.start(); await tick();
      const button = () => f.article.querySelector('[data-xfc-follow]');
      assert.equal(button().textContent, requested ? '已请求' : '已关注');

      now += 10;
      finishFetch({ ok: true, url: `https://x.com${timeline}`, clone: () => ({ json: async () => staleProfile }) });
      await oldFetch; await tick();
      assert.equal(button().textContent, requested ? '已请求' : '已关注');

      oldXhr(timeline, { ...staleProfile, followers_count: 12501 });
      await tick();
      assert.equal(button().textContent, requested ? '已请求' : '已关注');
      assert.equal(button().disabled, requested);
      let replay;
      f.w.addEventListener('message', event => {
        if (event.data?.type === 'counts') replay = event.data.users.find(user => user.handle === 'alice');
      });
      f.w.postMessage({ channel: 'x-follower-count-v1', type: 'ready' });
      assert.equal(replay.following, !requested);
      assert.equal(replay.followRequestSent, requested);
      assert.equal(replay.count, 12501);

      now += 10;
      xhr()(`/i/api/1.1/friendships/${requested ? 'cancel' : 'destroy'}.json`, staleProfile);
      await tick();
      assert.equal(button().textContent, '关注');
      assert.equal(button().disabled, false);
    } finally { f.dom.window.close(); }
  }
});

test('关注报错后通过原生界面成功关注，不再保留重试按钮', async () => {
  const f = setup();
  try {
    await f.ready(); f.nativeMenu('关注 @Bob');
    await f.start(); await tick();
    assert.equal(f.article.querySelector('[data-xfc-follow]').textContent, '重试关注');
    f.send([{ handle: 'Alice', following: true }]);
    await tick();
    const button = f.article.querySelector('[data-xfc-follow]');
    assert.notEqual(button, null);
    assert.equal(button.textContent, '取消关注');
    assert.equal(button.dataset.xfcFollowMode, 'unfollow');
    assert.equal(button.dataset.xfcFollowState, 'following');
  } finally { f.dom.window.close(); }
});

test('文章内页嵌套在 twitterArticleReadView 的顶部操作栏与底部操作栏均显示关注按钮，跳过正文内嵌推文并同步关注状态', async () => {
  const dom = new JSDOM(
    `<a data-testid="AppTabBar_Profile_Link" href="/Me">我</a><main>
      <article data-testid="tweet">
        ${header('Alice')}
        <button data-testid="caret" aria-expanded="false">更多</button>
        <article data-testid="twitterArticleReadView">
          <div>
            <div data-testid="twitter-article-title"><span>Longform Title</span></div>
            <div data-top-bar>${actionBar('unlike')}</div>
            <div data-testid="twitterArticleRichTextView">
              <div data-testid="longformRichTextComponent">
                <div data-embedded-bar>${actionBar('like')}</div>
              </div>
            </div>
          </div>
        </article>
        <div data-bottom-bar>${actionBar('unlike')}</div>
      </article>
    </main>`,
    { url: 'https://x.com/Alice/status/123', runScripts: 'outside-only', pretendToBeVisual: true }
  );
  const win = dom.window;
  const observers = [];
  const NativeObserver = win.MutationObserver;
  win.MutationObserver = class extends NativeObserver {
    constructor(callback) { super(callback); observers.push(this); }
  };
  try {
    win.postMessage = data => win.dispatchEvent(new win.MessageEvent('message', { data, origin: win.location.origin, source: win }));
    win.eval(fs.readFileSync('extension/settings.js', 'utf8'));
    win.eval(follow);
    win.eval(content);
    const send = users => win.postMessage({ channel: 'x-follower-count-v1', type: 'counts', users });
    send([{ handle: 'Alice', count: 2249, followingCount: 209, bio: 'Author bio', following: false }]);
    await tick();

    const tweet = win.document.querySelector('article[data-testid="tweet"]');
    const topBar = tweet.querySelector('[data-top-bar]');
    const embeddedBar = tweet.querySelector('[data-embedded-bar]');
    const bottomBar = tweet.querySelector('[data-bottom-bar]');
    const topButton = topBar.querySelector('[data-xfc-follow]');
    const bottomButton = bottomBar.querySelector('[data-xfc-follow]');

    assert.equal(win.document.querySelectorAll('[data-xfc-follow]').length, 2);
    assert.notEqual(topButton, null);
    assert.notEqual(bottomButton, null);
    assert.equal(embeddedBar.querySelector('[data-xfc-follow]'), null);
    assert.equal(topButton.dataset.xfcPlacement, 'actionbar');
    assert.equal(bottomButton.dataset.xfcPlacement, 'actionbar');
    assert.notEqual(topButton.parentElement.previousElementSibling.querySelector('[data-testid="unlike"]'), null);
    assert.notEqual(bottomButton.parentElement.previousElementSibling.querySelector('[data-testid="unlike"]'), null);

    const caret = tweet.querySelector('[data-testid="caret"]');
    const state = { following: false };
    let clicks = 0;
    caret.onclick = () => {
      if (caret.getAttribute('aria-expanded') === 'true') {
        caret.setAttribute('aria-expanded', 'false');
        win.document.querySelector('[role="menu"]')?.remove();
        return;
      }
      caret.setAttribute('aria-expanded', 'true');
      const menu = win.document.createElement('div');
      menu.role = 'menu';
      const item = win.document.createElement('button');
      item.role = 'menuitem';
      item.textContent = '关注 @Alice';
      item.onclick = () => {
        clicks++;
        state.following = true;
        send([{ handle: 'Alice', following: true }]);
        menu.remove();
        caret.setAttribute('aria-expanded', 'false');
      };
      menu.append(item);
      win.document.body.append(menu);
    };

    await win.xpandmaxFollow.start({ button: topButton, details: null, handle: 'alice', getProfile: () => state });
    await tick();
    assert.equal(clicks, 1);
    assert.equal(win.xpandmaxFollow.state('alice').status, 'success');
    assert.equal(topButton.isConnected, true);
    assert.equal(bottomButton.isConnected, true);
    assert.equal(topButton.textContent, '已关注');
    assert.equal(bottomButton.textContent, '已关注');
    assert.equal(topButton.dataset.xfcFollowMode, 'unfollow');
    assert.equal(bottomButton.dataset.xfcFollowMode, 'unfollow');
    assert.equal(topButton.disabled, false);
    assert.equal(bottomButton.disabled, false);

    win.document.documentElement.setAttribute('data-xfc-show-author-profile', 'false');
    await tick();
    assert.equal(win.document.querySelectorAll('[data-xfc-follow]').length, 0);
    assert.equal(win.document.querySelectorAll('[data-xfc-follow-slot]').length, 0);
    assert.equal(win.document.querySelectorAll('[data-xfc-block]').length, 0);
  } finally {
    observers.forEach(observer => observer.disconnect());
    win.close();
  }
});

test('已关注账号支持两步确认取关，确认后静默触发原生取消关注并切回关注态', async () => {
  const f = setup();
  try {
    f.state.following = true;
    await f.ready({ following: true });
    f.nativeMenu('取消关注 @Alice', () => {
      f.state.following = false;
      f.send([{ handle: 'Alice', following: false }]);
    });
    const btn = f.article.querySelector('[data-xfc-follow]');
    assert.equal(btn.dataset.xfcFollowMode, 'unfollow');
    assert.equal(btn.dataset.xfcFollowState, 'following');
    assert.equal(f.article.querySelectorAll('[data-xfc-block]').length, 1);

    // 网页伪造事件既不能进入确认态也不能触发取关或屏蔽
    btn.click();
    f.article.querySelector('[data-xfc-block]').click();
    await tick();
    assert.equal(btn.dataset.xfcFollowState, 'following');
    assert.equal(f.clicks(), 0);

    const details = f.article.querySelector('[data-xfc-inline-profile]');
    const task = f.w.xpandmaxFollow.unfollow({ button: btn, details, handle: 'alice', getProfile: () => f.state });
    await tick();
    assert.equal(f.clicks(), 1);
    await task;
    await tick();
    assert.equal(f.w.xpandmaxFollow.state('alice').status, 'unfollowed');
    assert.equal(btn.dataset.xfcFollowMode, 'follow');
    assert.equal(btn.textContent, '关注');
    assert.equal(btn.disabled, false);
    assert.equal(f.article.querySelector('[data-xfc-block]'), null);
    assert.equal(f.w.document.querySelector('[role="menu"]'), null);
    assert.equal(f.w.document.documentElement.hasAttribute('data-xfc-follow-menu'), false);
  } finally { f.dom.window.close(); }
});

test('取关安全校验：菜单已是关注时不误点，账号不匹配或无取关项时报错可重试', async () => {
  for (const label of ['关注 @Alice', '取消关注 @Bob', '屏蔽 @Alice', '隐藏']) {
    const f = setup();
    try {
      f.state.following = true;
      await f.ready({ following: true });
      f.nativeMenu(label);
      const btn = f.article.querySelector('[data-xfc-follow]');
      const details = f.article.querySelector('[data-xfc-inline-profile]');
      await f.w.xpandmaxFollow.unfollow({ button: btn, details, handle: 'alice', getProfile: () => f.state });
      await tick();
      assert.equal(f.clicks(), 0);
      if (label === '关注 @Alice') {
        assert.equal(f.w.xpandmaxFollow.state('alice').status, 'unfollowed');
      } else {
        assert.equal(f.w.xpandmaxFollow.state('alice').status, 'unfollow-error');
        assert.equal(btn.textContent, '重试取关');
        assert.equal(btn.disabled, false);
      }
      assert.equal(f.w.document.querySelector('[role="menu"]'), null);
      assert.equal(f.w.document.documentElement.hasAttribute('data-xfc-follow-menu'), false);
    } finally { f.dom.window.close(); }
  }
});

test('已关注账号屏蔽按钮仅唤起 X 原生确认弹窗，不自动确认，且严格校验账号与取消屏蔽文案', async () => {
  const f = setup();
  try {
    f.state.following = true;
    await f.ready({ following: true });
    let blockItemClicks = 0;
    let confirmClicks = 0;
    f.caret.onclick = () => {
      if (f.caret.getAttribute('aria-expanded') === 'true') {
        f.caret.setAttribute('aria-expanded', 'false');
        f.w.document.querySelector('[role="menu"]')?.remove();
        return;
      }
      f.caret.setAttribute('aria-expanded', 'true');
      const menu = f.w.document.createElement('div');
      menu.setAttribute('role', 'menu');
      const item = f.w.document.createElement('div');
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-testid', 'block');
      item.textContent = '屏蔽 @Alice';
      item.onclick = () => {
        blockItemClicks++;
        menu.remove();
        f.caret.setAttribute('aria-expanded', 'false');
        const dialog = f.w.document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('data-testid', 'confirmationSheetDialog');
        const confirmBtn = f.w.document.createElement('button');
        confirmBtn.setAttribute('data-testid', 'confirmationSheetConfirm');
        confirmBtn.textContent = '屏蔽';
        confirmBtn.onclick = () => { confirmClicks++; };
        dialog.append(confirmBtn);
        f.w.document.body.append(dialog);
      };
      menu.append(item);
      f.w.document.body.append(menu);
    };
    const blockBtn = f.article.querySelector('[data-xfc-block]');
    const details = f.article.querySelector('[data-xfc-inline-profile]');
    await f.w.xpandmaxFollow.block({ button: blockBtn, details, handle: 'alice', getProfile: () => f.state });
    await tick();
    assert.equal(blockItemClicks, 1);
    assert.equal(confirmClicks, 0);
    assert.notEqual(f.w.document.querySelector('[data-testid="confirmationSheetDialog"]'), null);
    assert.equal(f.w.document.documentElement.hasAttribute('data-xfc-follow-menu'), false);
    assert.equal(f.w.xpandmaxFollow.blockState('alice'), undefined);

    // 确认屏蔽后服务端返回 followBlocked: true，同步移除取关与屏蔽按钮
    f.w.document.querySelector('[data-testid="confirmationSheetDialog"]')?.remove();
    f.state.followBlocked = true;
    f.state.following = false;
    f.send([{ handle: 'Alice', followBlocked: true, following: false }]);
    await tick();
    assert.equal(f.article.querySelector('[data-xfc-follow]'), null);
    assert.equal(f.article.querySelector('[data-xfc-block]'), null);
  } finally { f.dom.window.close(); }

  // 防误点：前缀相近账号 @Alice1 或 取消屏蔽 @Alice 都绝不点击
  for (const label of ['屏蔽 @Alice1', '取消屏蔽 @Alice', 'Unblock @Alice']) {
    const f = setup();
    try {
      f.state.following = true;
      await f.ready({ following: true });
      let blockItemClicks = 0;
      f.caret.onclick = () => {
        if (f.caret.getAttribute('aria-expanded') === 'true') {
          f.caret.setAttribute('aria-expanded', 'false');
          f.w.document.querySelector('[role="menu"]')?.remove();
          return;
        }
        f.caret.setAttribute('aria-expanded', 'true');
        const menu = f.w.document.createElement('div');
        menu.setAttribute('role', 'menu');
        const item = f.w.document.createElement('div');
        item.setAttribute('role', 'menuitem');
        item.setAttribute('data-testid', 'block');
        item.textContent = label;
        item.onclick = () => { blockItemClicks++; menu.remove(); };
        menu.append(item);
        f.w.document.body.append(menu);
      };
      const blockBtn = f.article.querySelector('[data-xfc-block]');
      const details = f.article.querySelector('[data-xfc-inline-profile]');
      await f.w.xpandmaxFollow.block({ button: blockBtn, details, handle: 'alice', getProfile: () => f.state });
      await tick();
      assert.equal(blockItemClicks, 0);
      if (label.startsWith('屏蔽 @Alice1')) {
        assert.equal(f.w.xpandmaxFollow.blockState('alice').status, 'error');
      } else {
        assert.equal(f.w.xpandmaxFollow.blockState('alice').status, 'blocked');
        assert.equal(f.article.querySelector('[data-xfc-block]'), null);
      }
    } finally { f.dom.window.close(); }
  }
});

test('桥接脚本被动读取原生 blocks/create 与 blocks/destroy 响应并过滤错误与保留 blocked_by', async () => {
  const f = setup();
  try {
    const messages = [];
    f.w.addEventListener('message', event => { if (event.data?.type === 'counts') messages.push(...event.data.users); });
    let url = 'https://x.com/i/api/1.1/blocks/create.json';
    let body = { screen_name: 'Alice', following: true, blocking: false };
    f.w.fetch = async () => ({ ok: true, url, clone: () => ({ json: async () => body }) });
    f.w.eval(bridge);

    await f.w.fetch('fixture'); await tick();
    const blocked = messages.at(-1);
    assert.equal(blocked.handle, 'alice');
    assert.equal(blocked.followBlocked, true);
    assert.equal(blocked.following, false);
    assert.equal(blocked.followRequestSent, false);

    url = 'https://x.com/i/api/1.1/blocks/destroy.json';
    body = { screen_name: 'Alice', blocking: false, blocked_by: false };
    await f.w.fetch('fixture'); await tick();
    assert.equal(messages.at(-1).followBlocked, false);

    body = { screen_name: 'Alice', blocking: false, blocked_by: true };
    await f.w.fetch('fixture'); await tick();
    assert.equal(messages.at(-1).followBlocked, true);

    const count = messages.length;
    url = 'https://x.com/i/api/1.1/blocks/create.json';
    body = { screen_name: 'Alice', errors: [{ message: 'failed' }] };
    await f.w.fetch('fixture'); await tick();
    assert.equal(messages.length, count);
  } finally { f.dom.window.close(); }
});

test('屏蔽确认弹窗弹出且原生菜单仍挂载时不重复点 caret；取关发出后原帖卸载仍可确认成功', async () => {
  const fBlock = setup();
  try {
    fBlock.state.following = true;
    await fBlock.ready({ following: true });
    let caretClicks = 0;
    fBlock.caret.onclick = () => {
      caretClicks++;
      if (fBlock.caret.getAttribute('aria-expanded') === 'true') {
        fBlock.caret.setAttribute('aria-expanded', 'false');
        fBlock.w.document.querySelector('[role="menu"]')?.remove();
        fBlock.w.document.querySelector('[data-testid="confirmationSheetDialog"]')?.remove();
        return;
      }
      fBlock.caret.setAttribute('aria-expanded', 'true');
      const menu = fBlock.w.document.createElement('div');
      menu.setAttribute('role', 'menu');
      const item = fBlock.w.document.createElement('div');
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-testid', 'block');
      item.textContent = '屏蔽 @Alice';
      item.onclick = () => {
        const dialog = fBlock.w.document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('data-testid', 'confirmationSheetDialog');
        fBlock.w.document.body.append(dialog);
      };
      menu.append(item);
      fBlock.w.document.body.append(menu);
    };
    const blockBtn = fBlock.article.querySelector('[data-xfc-block]');
    const details = fBlock.article.querySelector('[data-xfc-inline-profile]');
    await fBlock.w.xpandmaxFollow.block({ button: blockBtn, details, handle: 'alice', getProfile: () => fBlock.state });
    await tick();
    assert.equal(caretClicks, 1);
    assert.notEqual(fBlock.w.document.querySelector('[data-testid="confirmationSheetDialog"]'), null);
    assert.equal(fBlock.w.xpandmaxFollow.blockState('alice'), undefined);
    assert.equal(fBlock.w.document.documentElement.hasAttribute('data-xfc-block-menu'), true);

    fBlock.w.document.querySelector('[data-testid="confirmationSheetDialog"]')?.remove();
    await tick();
    assert.equal(caretClicks, 2);
    assert.equal(fBlock.w.document.querySelector('[role="menu"]'), null);
    assert.equal(fBlock.caret.getAttribute('aria-expanded'), 'false');
    assert.equal(fBlock.w.document.documentElement.hasAttribute('data-xfc-block-menu'), false);
  } finally { fBlock.dom.window.close(); }

  const fUnfollow = setup();
  try {
    fUnfollow.state.following = true;
    await fUnfollow.ready({ following: true });
    fUnfollow.nativeMenu('取消关注 @Alice', () => {
      fUnfollow.article.remove();
    });
    const button = fUnfollow.article.querySelector('[data-xfc-follow]');
    const details = fUnfollow.article.querySelector('[data-xfc-inline-profile]');
    const task = fUnfollow.w.xpandmaxFollow.unfollow({ button, details, handle: 'alice', getProfile: () => fUnfollow.state });
    await tick();
    fUnfollow.state.following = false;
    fUnfollow.send([{ handle: 'Alice', following: false }]);
    await task;
    assert.equal(fUnfollow.w.xpandmaxFollow.state('alice').status, 'unfollowed');
  } finally { fUnfollow.dom.window.close(); }
});

test('取消屏蔽后自动关闭 X 重新挂回的原生菜单，Esc 或确认关闭时不误点 caret', async () => {
  const fCancel = setup();
  try {
    fCancel.state.following = true;
    await fCancel.ready({ following: true });
    let caretClicks = 0;
    const mountMenu = () => {
      const menu = fCancel.w.document.createElement('div');
      menu.setAttribute('role', 'menu');
      const item = fCancel.w.document.createElement('div');
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-testid', 'block');
      item.textContent = '屏蔽 @Alice';
      item.onclick = () => {
        menu.remove();
        const dialog = fCancel.w.document.createElement('div');
        dialog.setAttribute('data-testid', 'confirmationSheetDialog');
        const cancelBtn = fCancel.w.document.createElement('button');
        cancelBtn.setAttribute('data-testid', 'confirmationSheetCancel');
        cancelBtn.textContent = '取消';
        cancelBtn.onclick = () => {
          dialog.remove();
          mountMenu();
        };
        dialog.append(cancelBtn);
        fCancel.w.document.body.append(dialog);
      };
      menu.append(item);
      fCancel.w.document.body.append(menu);
    };
    fCancel.caret.onclick = () => {
      caretClicks++;
      if (fCancel.caret.getAttribute('aria-expanded') === 'true') {
        fCancel.caret.setAttribute('aria-expanded', 'false');
        fCancel.w.document.querySelector('[role="menu"]')?.remove();
        return;
      }
      fCancel.caret.setAttribute('aria-expanded', 'true');
      mountMenu();
    };
    const blockBtn = fCancel.article.querySelector('[data-xfc-block]');
    const details = fCancel.article.querySelector('[data-xfc-inline-profile]');
    await fCancel.w.xpandmaxFollow.block({ button: blockBtn, details, handle: 'alice', getProfile: () => fCancel.state });
    await tick();
    assert.equal(caretClicks, 1);
    assert.equal(fCancel.w.document.documentElement.hasAttribute('data-xfc-follow-menu'), false);
    assert.equal(fCancel.w.document.documentElement.hasAttribute('data-xfc-block-menu'), true);

    fCancel.w.document.querySelector('[data-testid="confirmationSheetCancel"]').click();
    await tick();
    assert.equal(caretClicks, 2);
    assert.equal(fCancel.w.document.querySelector('[role="menu"]'), null);
    assert.equal(fCancel.caret.getAttribute('aria-expanded'), 'false');
    assert.equal(fCancel.w.document.documentElement.hasAttribute('data-xfc-block-menu'), false);
  } finally { fCancel.dom.window.close(); }

  const fEsc = setup();
  try {
    fEsc.state.following = true;
    await fEsc.ready({ following: true });
    let caretClicks = 0;
    fEsc.caret.onclick = () => {
      caretClicks++;
      if (fEsc.caret.getAttribute('aria-expanded') === 'true') {
        fEsc.caret.setAttribute('aria-expanded', 'false');
        fEsc.w.document.querySelector('[role="menu"]')?.remove();
        return;
      }
      fEsc.caret.setAttribute('aria-expanded', 'true');
      const menu = fEsc.w.document.createElement('div');
      menu.setAttribute('role', 'menu');
      const item = fEsc.w.document.createElement('div');
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-testid', 'block');
      item.textContent = '屏蔽 @Alice';
      item.onclick = () => {
        menu.remove();
        const dialog = fEsc.w.document.createElement('div');
        dialog.setAttribute('data-testid', 'confirmationSheetDialog');
        fEsc.w.document.body.append(dialog);
      };
      menu.append(item);
      fEsc.w.document.body.append(menu);
    };
    const blockBtn = fEsc.article.querySelector('[data-xfc-block]');
    const details = fEsc.article.querySelector('[data-xfc-inline-profile]');
    await fEsc.w.xpandmaxFollow.block({ button: blockBtn, details, handle: 'alice', getProfile: () => fEsc.state });
    await tick();
    assert.equal(caretClicks, 1);
    assert.equal(fEsc.w.document.documentElement.hasAttribute('data-xfc-block-menu'), true);

    fEsc.w.document.querySelector('[data-testid="confirmationSheetDialog"]').remove();
    fEsc.caret.setAttribute('aria-expanded', 'false');
    await tick();
    assert.equal(caretClicks, 1);
    assert.equal(fEsc.w.document.querySelector('[role="menu"]'), null);
    assert.equal(fEsc.w.document.documentElement.hasAttribute('data-xfc-block-menu'), false);
  } finally { fEsc.dom.window.close(); }
});

test('do not open a native action over an existing alertdialog', async () => {
  const f = setup();
  try {
    await f.ready();
    f.w.document.body.insertAdjacentHTML('beforeend', '<div role="alertdialog"></div>');
    f.nativeMenu('Follow @Alice', () => { f.state.following = true; });
    await f.start();
    assert.equal(f.clicks(), 0);
  } finally { f.w.close(); }
});

for (const [action, label] of [['start', 'Follow @Alice'], ['unfollow', 'Unfollow @Alice'], ['block', 'Block @Alice']]) {
  test('web lazy menu waits for ' + label + ' and skips the exiting menu', async () => {
    const f = setup();
    const doc = f.w.document;
    try {
      f.state.following = action !== 'start';
      await f.ready(f.state);
      f.caret.dataset.slot = 'xds-menu-trigger';
      let calls = 0;
      const decoy = doc.createElement('div');
      decoy.role = 'menu';
      decoy.setAttribute('data-ending-style', '');
      decoy.innerHTML = '<div role="menuitem">' + label + '</div>';
      decoy.firstChild.onclick = () => { calls += 100; };
      doc.body.append(decoy);
      f.caret.onclick = () => {
        f.caret.ariaExpanded = 'true';
        const menu = doc.createElement('div');
        menu.role = 'menu';
        doc.body.append(menu);
        f.w.setTimeout(() => {
          menu.innerHTML = '<div role="menuitem">' + label + '</div>';
          menu.firstChild.onclick = () => {
            calls++;
            f.caret.ariaExpanded = 'false';
            menu.setAttribute('data-closed', '');
            menu.setAttribute('data-ending-style', '');
            if (action === 'block') {
              f.w.setTimeout(() => {
                const dialog = doc.createElement('div');
                dialog.role = 'alertdialog';
                dialog.innerHTML = '<button>Block</button>';
                dialog.firstChild.onclick = () => { calls += 100; };
                doc.body.append(dialog);
              }, 35);
            } else f.state.following = action === 'start';
          };
        }, 30);
      };
      await f.w.xpandmaxFollow[action]({
        button: f.article.querySelector(action === 'block' ? '[data-xfc-block]' : '[data-xfc-follow]'),
        details: f.article.querySelector('[data-xfc-inline-profile]'), handle: 'alice', getProfile: () => f.state
      });
      assert.equal(calls, 1);
      if (action === 'block') assert.ok(doc.querySelector('[role="alertdialog"]'));
      else assert.equal(f.w.xpandmaxFollow.state('alice').status, action === 'start' ? 'success' : 'unfollowed');
      assert.ok(!doc.documentElement.hasAttribute('data-xfc-follow-menu'));
    } finally { f.w.close(); }
  });
}

for(const block of [false,true])test('Portuguese action for the matching account: '+(block?'block':'follow'),async t=>{
  const f=setup();t.after(()=>f.w.close());
  f.state.following=block;
  await f.ready({following:block});
  f.nativeMenu(block?'Bloquear @Alice':'Seguir @Alice',()=>{
    if(block)f.w.document.body.insertAdjacentHTML('beforeend','<div role="alertdialog">Confirm</div>');
    else f.state.following=true;
  });
  if(block)await f.w.xpandmaxFollow.block({button:f.article.querySelector('[data-xfc-block]'),
    details:f.article.querySelector('[data-xfc-inline-profile]'),handle:'alice',getProfile:()=>f.state});
  else await f.start();
  assert.equal(f.clicks(),1);
});
