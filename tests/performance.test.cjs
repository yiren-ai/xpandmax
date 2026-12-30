const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const pace = fs.readFileSync('extension/pace.js', 'utf8');
const content = fs.readFileSync('extension/content.js', 'utf8');
const velocity = fs.readFileSync('extension/velocity.js', 'utf8');
const filterRules = fs.readFileSync('extension/filter-rules.js', 'utf8');
const filter = fs.readFileSync('extension/filter.js', 'utf8');
const article = fs.readFileSync('extension/article.js', 'utf8');

// 集成测试只验证调度路径。固定 performance.now，避免慢 CI 机器上
// 渲染耗时 >= 8ms 触发 pace.js 慢渲染冷却，让 rAF 改走 setTimeout。
// 冷却本身由前两项手动时钟测试覆盖。
const freezeClock = w => Object.defineProperty(w, 'performance', { configurable: true, value: { now: () => 0 } });

test('pace.js 在慢速响应式渲染（>=8ms）后进入短冷却，显式调用仍立即渲染', () => {
  const dom = new JSDOM('<main></main>', { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  let clock = 0;
  let seq = 0;
  let frames = [];
  let timers = [];
  let renders = 0;
  let renderCost = 10;
  w.requestAnimationFrame = cb => { frames.push(cb); return ++seq; };
  w.setTimeout = (cb, delay) => { const id = ++seq; timers.push({ id, at: clock + delay, cb }); return id; };
  w.clearTimeout = id => { timers = timers.filter(t => t.id !== id); };
  Object.defineProperty(w, 'performance', { configurable: true, value: { now: () => clock } });
  const advance = ms => {
    clock += ms;
    const due = timers.filter(t => t.at <= clock);
    timers = timers.filter(t => t.at > clock);
    due.forEach(t => t.cb());
    const q = frames;
    frames = [];
    q.forEach(cb => cb(clock));
  };
  try {
    w.eval(pace);
    const schedule = w.xpandmaxPace(() => {
      renders += 1;
      clock += renderCost;
    }, () => false);

    schedule(true);
    advance(16);
    assert.equal(renders, 1);

    // 冷却期内再次响应式触发不会在下一帧立即跑
    schedule(true);
    advance(16);
    assert.equal(renders, 1);
    advance(50);
    assert.equal(renders, 1);
    // 超过 120ms 冷却期后恢复执行
    advance(80);
    assert.equal(renders, 2);

    // 慢渲染刚结束，但显式 schedule()（如用户点击/数据到达）不等待冷却
    schedule();
    advance(16);
    assert.equal(renders, 3);
  } finally {
    w.close();
  }
});

test('pace.js 耗时 10ms 的持续冲突在 3 秒后仍会进入 2000ms 深度限速，对方停手后恢复', () => {
  const dom = new JSDOM('<main></main>', { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  let clock = 0;
  let seq = 0;
  let frames = [];
  let timers = [];
  let renders = 0;
  let dirty = true;
  w.requestAnimationFrame = cb => { frames.push(cb); return ++seq; };
  w.setTimeout = (cb, delay) => { const id = ++seq; timers.push({ id, at: clock + delay, cb }); return id; };
  w.clearTimeout = id => { timers = timers.filter(t => t.id !== id); };
  Object.defineProperty(w, 'performance', { configurable: true, value: { now: () => clock } });
  const step = ms => {
    clock += ms;
    const due = timers.filter(t => t.at <= clock);
    timers = timers.filter(t => t.at > clock);
    due.forEach(t => t.cb());
    const q = frames;
    frames = [];
    q.forEach(cb => cb(clock));
  };
  try {
    w.eval(pace);
    const schedule = w.xpandmaxPace(() => {
      renders += 1;
      clock += 10;
    }, () => dirty);

    schedule(true);
    // 跑 4 秒，确认已进入 2000ms 深度限速
    for (let i = 0; i < 250; i += 1) step(16);
    const at4s = renders;
    // 接下来 1.8 秒（空闲无用户输入）应几乎不再渲染（最多 1 次）
    for (let i = 0; i < 110; i += 1) step(16);
    assert.ok(renders - at4s <= 1, `进入深度限速后 1.8s 内渲染次数过多: ${renders - at4s}`);

    // 对方停手（dirty=false），等到下一轮限速检查通过后恢复响应
    dirty = false;
    for (let i = 0; i < 140; i += 1) step(16);
    const settled = renders;
    dirty = true;
    schedule(true);
    step(16);
    assert.equal(renders, settled + 1, '冲突停止后应恢复正常渲染');
  } finally {
    w.close();
  }
});

test('filter.js 关闭过滤后，重新插入之前被虚拟列表移出的已过滤帖子仍会自动取消隐藏', async () => {
  const dom = new JSDOM(`
    <main id="feed">
      <article id="t1" data-testid="tweet">
        <div data-testid="User-Name"><a href="/Spammer">Spammer</a></div>
        <div data-testid="tweetText">买币返佣广告</div>
      </article>
    </main>
  `, { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  let seq = 0;
  let frames = [];
  let onChangedCb = null;
  const observers = [];
  const NativeMO = w.MutationObserver;
  w.MutationObserver = class extends NativeMO {
    constructor(cb) { super(cb); observers.push(this); }
  };
  w.requestAnimationFrame = cb => { frames.push(cb); return ++seq; };
  w.postMessage = () => {};
  w.chrome = {
    runtime: { lastError: null },
    storage: {
      local: {
        get: (defaults, cb) => cb({ ...defaults, contentFilterEnabled: true, contentFilterKeywords: ['返佣'] })
      },
      onChanged: { addListener: cb => { onChangedCb = cb; } }
    }
  };
  const flush = ts => { const q = frames; frames = []; q.forEach(cb => cb(ts)); };

  try {
    freezeClock(w);
    w.eval(pace);
    w.eval(filterRules);
    w.eval(filter);
    flush(100);
    const feed = w.document.getElementById('feed');
    const t1 = w.document.getElementById('t1');
    assert.equal(t1.hasAttribute('data-xfc-filtered'), true, '开启过滤时命中关键词应标记隐藏');

    // 虚拟列表移出帖子
    t1.remove();
    await new Promise(r => setTimeout(r, 10));
    flush(116);

    // 关闭过滤
    onChangedCb({ contentFilterEnabled: { newValue: false } }, 'local');
    flush(132);
    await new Promise(r => setTimeout(r, 10));
    flush(148);

    // 虚拟列表把带旧标记的帖子重新插回文档
    feed.append(t1);
    await new Promise(r => setTimeout(r, 10));
    assert.ok(frames.length > 0, '重新插入带残留过滤标记的节点应调度清理');
    flush(164);
    assert.equal(t1.hasAttribute('data-xfc-filtered'), false, '关闭过滤后重插旧帖必须移除隐藏标记');
  } finally {
    observers.forEach(o => o.disconnect());
    w.close();
  }
});

test('IntersectionObserver 可用时，scroll 不触发全页重渲且渲染期不调用 getBoundingClientRect，进入视口后才翻译简介，分离卡片自动取消监听', () => {
  const dom = new JSDOM(`
    <main>
      <article>
        <div data-testid="User-Name">
          <a href="/Alice"><span>Alice</span></a>
          <div><span>@Alice</span><a href="/Alice/status/101"><time datetime="2026-12-30T10:00:00Z">1h</time></a></div>
        </div>
        <div data-testid="tweetText">Hello</div>
      </article>
    </main>
  `, { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  let seq = 0;
  let frames = [];
  let ioCallback = null;
  const observed = new Set();
  const requestedBios = [];
  const inspectedBios = [];
  let rectCalls = 0;
  const observers = [];
  const NativeMO = w.MutationObserver;
  w.MutationObserver = class extends NativeMO {
    constructor(cb) { super(cb); observers.push(this); }
  };

  w.requestAnimationFrame = cb => { frames.push(cb); return ++seq; };
  w.IntersectionObserver = class {
    constructor(cb, options) {
      ioCallback = cb;
      this.options = options;
    }
    observe(el) { observed.add(el); }
    unobserve(el) { observed.delete(el); }
    disconnect() { observed.clear(); }
  };
  w.xpandmaxTranslations = {
    request(bio) { requestedBios.push(bio); return { state: 'queued' }; },
    inspect(bio) { inspectedBios.push(bio); return null; }
  };
  const origRect = w.Element.prototype.getBoundingClientRect;
  w.Element.prototype.getBoundingClientRect = function (...args) {
    rectCalls += 1;
    return origRect.apply(this, args);
  };
  w.postMessage = () => {};
  const flushFrames = ts => {
    const q = frames;
    frames = [];
    q.forEach(cb => cb(ts));
  };

  try {
    freezeClock(w);
    w.eval(pace);
    w.eval(content);
    w.dispatchEvent(new w.MessageEvent('message', {
      data: { channel: 'x-follower-count-v1', type: 'counts', users: [{ handle: 'Alice', count: 120, bio: 'Build fast things.' }] },
      origin: w.location.origin,
      source: w
    }));
    flushFrames(100);
    // 第一次插入节点后 pace.js 会做一次稳态确认帧，再之后不应再排队
    flushFrames(116);
    assert.equal(frames.length, 0, '稳态确认帧之后不应再有排队渲染');

    const details = w.document.querySelector('[data-xfc-inline-profile]');
    assert.ok(details, '应已挂载作者简介卡片');
    assert.ok(observed.has(details), '应由 IntersectionObserver 监听简介卡片');
    assert.equal(rectCalls, 0, '有 IntersectionObserver 时渲染期不应调 getBoundingClientRect');
    assert.equal(requestedBios.length, 0, '进入视口前不应请求翻译');
    assert.ok(inspectedBios.includes('Build fast things.'));

    // 滚动事件本身在 <=48 贴时不应再触发 schedule -> rAF
    w.dispatchEvent(new w.Event('scroll'));
    assert.equal(frames.length, 0, 'scroll 时不应调度全页重渲');

    // IO 报告卡片进入视口（含 300px 预加载区）后请求翻译
    ioCallback([{ target: details, isIntersecting: true }]);
    assert.ok(frames.length > 0, '进入视口应调度渲染');
    flushFrames(132);
    assert.deepEqual(requestedBios, ['Build fast things.']);
    assert.equal(rectCalls, 0);

    // 模拟外部虚拟滚动卸载卡片，下一次渲染必须及时 unobserve 防止分离节点泄漏
    details.remove();
    w.dispatchEvent(new w.Event('popstate'));
    flushFrames(148);
    assert.equal(observed.has(details), false, '外部卸载的卡片应从 IntersectionObserver 取消监听');
  } finally {
    observers.forEach(o => o.disconnect());
    w.close();
  }
});

test('content.js 与 velocity.js 同帧复用 article 扫描和 fallbackAuthors，且时间线渲染先批读样式再写 DOM', () => {
  const dom = new JSDOM(`
    <main>
      <article aria-labelledby="hdr-1">
        <div id="hdr-1">
          <a href="/Bob">Bob</a>
          <a href="/Bob/status/202"><time datetime="2026-12-30T10:00:00Z">1h</time></a>
        </div>
        <div data-testid="tweetText">Post</div>
        <div role="group"><button data-testid="like">10</button></div>
        <button data-testid="caret">...</button>
      </article>
    </main>
  `, { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  let seq = 0;
  let frames = [];
  const observers = [];
  const NativeMO = w.MutationObserver;
  w.MutationObserver = class extends NativeMO {
    constructor(cb) { super(cb); observers.push(this); }
  };
  w.requestAnimationFrame = cb => { frames.push(cb); return ++seq; };
  w.postMessage = () => {};

  const origQSA = w.document.querySelectorAll.bind(w.document);
  let articleScans = 0;
  w.document.querySelectorAll = sel => {
    if (sel === 'article') articleScans += 1;
    return origQSA(sel);
  };

  let tracking = false;
  let sawWriteInCurrentRender = false;
  let readAfterWriteCount = 0;
  const origGetComputedStyle = w.getComputedStyle.bind(w);
  w.getComputedStyle = (...args) => {
    if (tracking && sawWriteInCurrentRender) readAfterWriteCount += 1;
    return origGetComputedStyle(...args);
  };
  const origSetAttr = w.Element.prototype.setAttribute;
  w.Element.prototype.setAttribute = function (...args) {
    if (tracking && String(args[0]).startsWith('data-xfc-')) sawWriteInCurrentRender = true;
    return origSetAttr.apply(this, args);
  };

  try {
    freezeClock(w);
    w.eval(pace);
    w.eval(content);
    w.eval(velocity);
    w.dispatchEvent(new w.MessageEvent('message', {
      data: { channel: 'x-follower-count-v1', type: 'counts', users: [{ handle: 'Bob', count: 500 }] },
      origin: w.location.origin,
      source: w
    }));
    w.dispatchEvent(new w.MessageEvent('message', {
      data: {
        channel: 'x-follower-count-v1',
        type: 'tweets',
        tweets: [{ id: '202', valid: true, views: 3000, createdAt: Date.now() - 3600000, observedAt: Date.now(), authorHandle: 'Bob' }]
      },
      origin: w.location.origin,
      source: w
    }));

    articleScans = 0;
    const q = frames;
    frames = [];
    // 同一动画帧时间戳驱动 content.js 和 velocity.js，分别核对每个渲染回调内不会写后再读 getComputedStyle
    for (const cb of q) {
      tracking = true;
      sawWriteInCurrentRender = false;
      cb(500);
      tracking = false;
    }
    assert.equal(articleScans, 1, `同帧内只应全页查询 article 一次，实际为 ${articleScans}`);
    assert.equal(readAfterWriteCount, 0, `渲染写阶段不应再穿插 getComputedStyle，实际为 ${readAfterWriteCount}`);
    assert.ok(w.document.querySelector('[data-xfc-velocity]'), 'velocity 徽章仍应正常渲染');
  } finally {
    observers.forEach(o => o.disconnect());
    w.close();
  }
});

test('虚拟滚动修改推文容器 style/class 不再触发 content.js 观察器重渲，根节点主题与 data-theme 仍正常响应', async () => {
  const dom = new JSDOM(`
    <main>
      <div id="cell" style="transform: translateY(0px)">
        <article>
          <div data-testid="User-Name">
            <a href="/Carol"><span>Carol</span></a>
            <div><span>@Carol</span><a href="/Carol/status/303"><time datetime="2026-12-30T10:00:00Z">1h</time></a></div>
          </div>
        </article>
      </div>
      <div data-xfc-copy-toast data-xfc-theme="light"></div>
    </main>
  `, { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  let seq = 0;
  let frames = [];
  const observers = [];
  const NativeMO = w.MutationObserver;
  w.MutationObserver = class extends NativeMO {
    constructor(cb) { super(cb); observers.push(this); }
  };
  w.requestAnimationFrame = cb => { frames.push(cb); return ++seq; };
  w.postMessage = () => {};

  try {
    freezeClock(w);
    w.eval(pace);
    w.eval(content);
    const flush = ts => { const q = frames; frames = []; q.forEach(cb => cb(ts)); };
    flush(100);
    await new Promise(r => setTimeout(r, 10));
    flush(116);
    frames = [];

    // 模拟 X 虚拟列表滚动狂改卡片 transform 和 class
    const cell = w.document.getElementById('cell');
    cell.style.transform = 'translateY(640px)';
    cell.className = 'scrolled-item';
    await new Promise(r => setTimeout(r, 10));
    assert.equal(frames.length, 0, '非根节点 style/class 变化不应唤醒 content.js 渲染');

    // 但 document.body 切换主题色依然要正常响应
    w.document.body.style.backgroundColor = 'rgb(0, 0, 0)';
    await new Promise(r => setTimeout(r, 10));
    assert.ok(frames.length > 0, 'body 主题变化仍应正常触发重渲');
    flush(132);
    await new Promise(r => setTimeout(r, 10));
    frames = [];

    // 新版 X 切换 html[data-theme] 仍应立即更新浮层主题并调度重渲
    w.document.documentElement.setAttribute('data-theme', 'dark');
    await new Promise(r => setTimeout(r, 10));
    assert.ok(frames.length > 0, 'html[data-theme] 变化仍应正常触发重渲');
    assert.equal(w.document.querySelector('[data-xfc-copy-toast]').dataset.xfcTheme, 'dark');
  } finally {
    observers.forEach(o => o.disconnect());
    w.close();
  }
});

test('filter.js 未启用且无过滤节点、article.js 无长文视图时，DOM 变化不调度多余 rAF', async () => {
  const dom = new JSDOM('<main><div id="feed"></div></main>', { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  let seq = 0;
  let frames = [];
  const observers = [];
  const NativeMO = w.MutationObserver;
  w.MutationObserver = class extends NativeMO {
    constructor(cb) { super(cb); observers.push(this); }
  };
  w.requestAnimationFrame = cb => { frames.push(cb); return ++seq; };
  w.postMessage = () => {};

  try {
    freezeClock(w);
    w.eval(pace);
    w.eval(filterRules);
    w.eval(filter);
    w.eval(article);
    const q = frames; frames = []; q.forEach(cb => cb(100));
    await new Promise(r => setTimeout(r, 10));
    frames = [];

    const item = w.document.createElement('div');
    item.textContent = 'ordinary timeline tweet';
    w.document.getElementById('feed').append(item);
    await new Promise(r => setTimeout(r, 10));
    assert.equal(frames.length, 0, '无过滤启用且无长文视图时不应调度 rAF');

    // 新版长文标题挂载后 article.js 应正常唤醒
    const h1 = w.document.createElement('h1');
    h1.setAttribute('data-article-part', 'title');
    h1.textContent = 'A Modern Article Title';
    w.document.getElementById('feed').append(h1);
    await new Promise(r => setTimeout(r, 10));
    assert.ok(frames.length > 0, '挂载新版长文标题时 article.js 应调度渲染');
  } finally {
    observers.forEach(o => o.disconnect());
    w.close();
  }
});

test('超过 48 条帖子启用窗口裁剪时，即使存在 IntersectionObserver，scroll 仍会调度更新视口内新帖', () => {
  const rows = Array.from({ length: 50 }, (_, i) =>
    `<article><div data-testid="User-Name"><a href="/u${i}">u${i}</a></div></article>`
  ).join('');
  const dom = new JSDOM(`<main>${rows}</main>`, { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  let seq = 0;
  let frames = [];
  const observers = [];
  const NativeMO = w.MutationObserver;
  w.MutationObserver = class extends NativeMO {
    constructor(cb) { super(cb); observers.push(this); }
  };
  w.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  w.requestAnimationFrame = cb => { frames.push(cb); return ++seq; };
  w.postMessage = () => {};
  try {
    freezeClock(w);
    w.eval(pace);
    w.eval(content);
    const q = frames; frames = []; q.forEach(cb => cb(100));
    frames = [];
    w.dispatchEvent(new w.Event('scroll'));
    assert.ok(frames.length > 0, '超过 48 条帖子触发窗口裁剪时，scroll 应调度渲染视口附近新帖');
  } finally {
    observers.forEach(o => o.disconnect());
    w.close();
  }
});
