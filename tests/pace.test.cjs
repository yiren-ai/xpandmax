const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const pace = fs.readFileSync('extension/pace.js', 'utf8');
const content = fs.readFileSync('extension/content.js', 'utf8');
const translation = fs.readFileSync('extension/translation.js', 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// 用手动时钟驱动帧和定时器，限速行为不依赖机器快慢。
function manual() {
  const dom = new JSDOM('<main></main>', { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  let clock = 0;
  let sequence = 0;
  let frames = [];
  let timers = [];
  w.requestAnimationFrame = callback => { frames.push(callback); return ++sequence; };
  w.setTimeout = (callback, delay) => { const id = ++sequence; timers.push({ id, at: clock + delay, callback }); return id; };
  w.clearTimeout = id => { timers = timers.filter(timer => timer.id !== id); };
  Object.defineProperty(w, 'performance', { configurable: true, value: { now: () => clock } });
  w.eval(pace);
  const state = { dirty: true, renders: 0 };
  const schedule = w.xpandmaxPace(() => { state.renders += 1; }, () => state.dirty);
  const advance = ms => {
    clock += ms;
    const due = timers.filter(timer => timer.at <= clock);
    timers = timers.filter(timer => timer.at > clock);
    due.forEach(timer => timer.callback());
    const queued = frames;
    frames = [];
    queued.forEach(callback => callback(clock));
  };
  const run = (count, ms = 16) => { for (let index = 0; index < count; index += 1) advance(ms); };
  return { dom, w, state, schedule, advance, run };
}

test('每帧渲染都被别人撤销时降为每两秒一次，对方停手后恢复逐帧渲染', () => {
  const t = manual();
  try {
    t.schedule(true);
    t.run(40);
    assert.equal(t.state.renders, 40);
    t.run(100);
    assert.equal(t.state.renders, 40);
    t.advance(2000);
    assert.equal(t.state.renders, 41);
    t.run(100);
    assert.equal(t.state.renders, 41);
    t.state.dirty = false;
    t.advance(2000);
    assert.equal(t.state.renders, 42);
    t.state.dirty = true;
    t.schedule(true);
    t.run(10);
    assert.equal(t.state.renders, 52);
  } finally { t.dom.window.close(); }
});

test('限速期间，用户操作或数据到达触发的渲染不等待；用户在滚动时限速间隔缩短，页面自己的 scroll 事件不算', () => {
  const t = manual();
  try {
    t.schedule(true);
    t.run(45);
    assert.equal(t.state.renders, 40);
    t.schedule();
    t.advance(16);
    assert.equal(t.state.renders, 41);
    t.run(10);
    assert.equal(t.state.renders, 41);
    t.advance(2000);
    assert.equal(t.state.renders, 42);
    t.advance(1900);
    t.w.dispatchEvent(new t.w.Event('scroll'));
    t.advance(100);
    assert.equal(t.state.renders, 43);
    t.advance(1900);
    assert.equal(t.state.renders, 43);
    t.w.dispatchEvent(new t.w.Event('wheel'));
    t.advance(100);
    assert.equal(t.state.renders, 44);
    t.advance(240);
    assert.equal(t.state.renders, 44);
    t.advance(16);
    assert.equal(t.state.renders, 45);
  } finally { t.dom.window.close(); }
});

test('正常浏览时隔一阵才有新内容要画，不会被限速', () => {
  const t = manual();
  try {
    for (let index = 0; index < 120; index += 1) {
      t.state.dirty = true;
      t.schedule(true);
      t.advance(16);
      t.state.dirty = false;
      t.run(5);
    }
    assert.equal(t.state.renders, 240);
    t.state.dirty = true;
    t.schedule(true);
    t.run(3);
    assert.equal(t.state.renders, 243);
  } finally { t.dom.window.close(); }
});

test('别的脚本持续改写粉丝数文字时，content.js 不会逐帧重写下去', async () => {
  const dom = new JSDOM('<main><div data-testid="UserCell"><div data-testid="UserAvatar-Container-Alice"></div><div><a href="/Alice">Alice</a></div></div></main>', {
    url: 'https://x.com/demo_account/verified_followers', runScripts: 'outside-only', pretendToBeVisual: true
  });
  const w = dom.window;
  const observers = [];
  const NativeObserver = w.MutationObserver;
  w.MutationObserver = class extends NativeObserver {
    constructor(callback) { super(callback); observers.push(this); }
  };
  w.postMessage = data => w.dispatchEvent(new w.MessageEvent('message', { data, origin: w.location.origin, source: w }));
  let rewrites = 0;
  try {
    w.eval(pace);
    w.eval(translation);
    w.eval(content);
    new w.MutationObserver(() => {
      const badge = w.document.querySelector('[data-xfc-badge]');
      if (badge && !badge.textContent.startsWith('译')) { rewrites += 1; badge.textContent = `译${badge.textContent}`; }
    }).observe(w.document, { childList: true, subtree: true, characterData: true });
    w.dispatchEvent(new w.MessageEvent('message', {
      data: { channel: 'x-follower-count-v1', type: 'counts', users: [{ handle: 'Alice', count: 9 }] }, origin: w.location.origin, source: w
    }));
    for (let index = 0; index < 100 && rewrites < 40; index += 1) await wait(50);
    assert.ok(rewrites >= 40, `只改写了 ${rewrites} 次`);
    await wait(100);
    const settled = rewrites;
    await wait(700);
    assert.ok(rewrites - settled <= 1, `限速后 0.7 秒内又改写了 ${rewrites - settled} 次`);
  } finally {
    observers.forEach(observer => observer.disconnect());
    w.close();
  }
});
