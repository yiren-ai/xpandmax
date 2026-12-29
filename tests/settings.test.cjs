const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const settingsScript = fs.readFileSync('extension/settings.js', 'utf8');
const popupScript = fs.readFileSync('extension/popup.js', 'utf8');
const css = fs.readFileSync('extension/content.css', 'utf8');

function setupSettings(saved = {}, deferred = false) {
  const dom = new JSDOM(`<style>${css}</style><title>(2) X</title><nav>
    <a href="/notifications" data-testid="AppTabBar_Notifications_Link"><svg id="bell"></svg><span aria-live="polite" id="unread">2</span><span>通知</span></a>
    <a href="/i/chat" data-testid="AppTabBar_DirectMessage_Link"><svg id="chat-icon"></svg><span aria-live="polite" id="messages">5</span><span>聊天</span></a>
    <a href="/i/calls" data-testid="AppTabBar_Calls_Link"><span aria-live="polite" id="calls">1</span><span>呼叫</span></a>
  </nav><div data-testid="chat-drawer-root"><button data-testid="chat-drawer-main"><svg id="drawer-icon"></svg><span id="drawer-unread">3</span></button></div>
  <aside data-testid="sidebarColumn">推荐栏</aside><main>通知内容</main>`, { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  let listener;
  let finishLoad;
  w.chrome = { runtime: {}, storage: {
    local: { get(defaults, callback) { finishLoad = () => callback({ ...defaults, ...saved }); if (!deferred) finishLoad(); } },
    onChanged: { addListener(callback) { listener = callback; } }
  } };
  w.eval(settingsScript);
  return {
    dom,
    w,
    change(value, area = 'local', key = 'hideNotificationCount') { listener({ [key]: { newValue: value } }, area); },
    finishLoad: () => finishLoad()
  };
}

test('默认隐藏通知、聊天消息、呼叫、聊天浮窗和标题中的未读数字，保留图标入口且不再隐藏侧栏', () => {
  const { dom, w } = setupSettings();
  try {
    assert.equal(w.getComputedStyle(w.document.querySelector('#unread')).display, 'none');
    assert.equal(w.getComputedStyle(w.document.querySelector('#messages')).display, 'none');
    assert.equal(w.getComputedStyle(w.document.querySelector('#calls')).display, 'none');
    assert.equal(w.getComputedStyle(w.document.querySelector('#drawer-unread')).display, 'none');
    assert.notEqual(w.getComputedStyle(w.document.querySelector('#bell')).display, 'none');
    assert.notEqual(w.getComputedStyle(w.document.querySelector('#chat-icon')).display, 'none');
    assert.notEqual(w.getComputedStyle(w.document.querySelector('#drawer-icon')).display, 'none');
    assert.notEqual(w.getComputedStyle(w.document.querySelector('[data-testid="sidebarColumn"]')).display, 'none');
    assert.equal(w.document.querySelector('a').getAttribute('href'), '/notifications');
    assert.match(w.document.querySelector('a').textContent, /通知/);
    assert.equal(w.document.querySelector('main').textContent, '通知内容');
    assert.equal(w.document.title, 'X');
    assert.equal(w.document.documentElement.hasAttribute('data-xfc-hide-left-sidebar'), false);
    assert.equal(w.document.documentElement.hasAttribute('data-xfc-hide-sidebar-recommendations'), false);
    const fresh = w.document.createElement('span');
    fresh.setAttribute('aria-live', 'polite'); fresh.textContent = '7';
    w.document.querySelector('#unread').replaceWith(fresh);
    assert.equal(w.getComputedStyle(fresh).display, 'none');
    assert.equal(fresh.textContent, '7');
  } finally { dom.window.close(); }
});

test('保存的开关和跨标签页设置变更即时生效，关闭后恢复原角标与标题数字', () => {
  const { dom, w, change } = setupSettings({ hideNotificationCount: false });
  const badge = w.document.querySelector('#unread');
  const dmBadge = w.document.querySelector('#messages');
  try {
    assert.notEqual(w.getComputedStyle(badge).display, 'none');
    assert.notEqual(w.getComputedStyle(dmBadge).display, 'none');
    assert.equal(w.document.title, '(2) X');
    change(true, 'sync');
    assert.notEqual(w.getComputedStyle(badge).display, 'none');
    change(true);
    assert.equal(w.getComputedStyle(badge).display, 'none');
    assert.equal(w.getComputedStyle(dmBadge).display, 'none');
    assert.equal(w.document.title, 'X');
    change(false);
    assert.notEqual(w.getComputedStyle(badge).display, 'none');
    assert.notEqual(w.getComputedStyle(dmBadge).display, 'none');
    assert.equal(w.document.title, '(2) X');
    assert.equal(badge.textContent, '2');
    change(false, 'local', 'showAuthorProfile');
    assert.equal(w.document.documentElement.getAttribute('data-xfc-show-author-profile'), 'false');
    assert.equal(w.document.documentElement.getAttribute('data-xfc-show-author-bio'), 'true');
    change(false, 'local', 'showAuthorBio');
    assert.equal(w.document.documentElement.getAttribute('data-xfc-show-author-bio'), 'false');
  } finally { dom.window.close(); }
});

test('总开关关闭后所有功能按关闭生效、未读数字恢复，再打开回到原设置', () => {
  const { dom, w, change } = setupSettings({ autoSwitchSpecialFollowTab: true });
  const root = w.document.documentElement;
  const badge = w.document.querySelector('#unread');
  const events = [];
  w.addEventListener('xpandmax:power', () => events.push(root.getAttribute('data-xfc-enabled')));
  const features = ['data-xfc-show-author-profile', 'data-xfc-show-author-bio', 'data-xfc-hide-notification-count', 'data-xfc-show-not-interested', 'data-xfc-show-special-follow', 'data-xfc-auto-switch-special-follow'];
  try {
    assert.equal(root.getAttribute('data-xfc-enabled'), 'true');
    assert.equal(w.document.title, 'X');
    change(false, 'local', 'extensionEnabled');
    assert.equal(root.getAttribute('data-xfc-enabled'), 'false');
    assert.deepEqual(features.map(name => root.getAttribute(name)), features.map(() => 'false'));
    assert.notEqual(w.getComputedStyle(badge).display, 'none');
    assert.equal(w.document.title, '(2) X');
    change(true, 'local', 'extensionEnabled');
    assert.deepEqual(features.map(name => root.getAttribute(name)), features.map(() => 'true'));
    assert.equal(w.getComputedStyle(badge).display, 'none');
    assert.equal(w.document.title, 'X');
    assert.deepEqual(events, ['false', 'true']);
  } finally { dom.window.close(); }
});

test('保存为停用时，页面加载后直接按停用处理', () => {
  const { dom, w } = setupSettings({ extensionEnabled: false });
  try {
    assert.equal(w.document.documentElement.getAttribute('data-xfc-enabled'), 'false');
    assert.equal(w.document.documentElement.getAttribute('data-xfc-show-author-profile'), 'false');
    assert.equal(w.document.title, '(2) X');
  } finally { dom.window.close(); }
});

test('较晚返回的初始设置不覆盖最新开关操作', () => {
  const { dom, w, change, finishLoad } = setupSettings({ hideNotificationCount: false }, true);
  try {
    change(true); finishLoad();
    assert.equal(w.document.documentElement.getAttribute('data-xfc-hide-notification-count'), 'true');
  } finally { dom.window.close(); }
});

test('读取本地设置之前不抢写标题，已关闭的隐藏选项不会在启动时触发一次改写', async () => {
  const { dom, w, finishLoad } = setupSettings({ hideNotificationCount: false }, true);
  try {
    assert.equal(w.document.title, '(2) X');
    w.document.title = '(3) Home / X';
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(w.document.title, '(3) Home / X');
    finishLoad();
    assert.equal(w.document.title, '(3) Home / X');
  } finally { dom.window.close(); }
});

test('页面持续写回未读数时先让出事件循环，短时间内最多隐藏两次，随后停止争抢', async () => {
  const { dom, w, change } = setupSettings({ hideNotificationCount: false });
  let restores = 0;
  const other = new w.MutationObserver(() => {
    // 如果旧逻辑回归，主动截断冲突，避免测试自身挂死。
    if (w.document.title !== 'X' || restores >= 60) return;
    restores++;
    w.document.title = '(' + (restores + 2) + ') X';
  });
  try {
    other.observe(w.document.head, { childList: true, subtree: true, characterData: true });
    change(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(restores, 1);
    await new Promise(resolve => setTimeout(resolve, 420));
    assert.equal(restores, 2);
    assert.equal(w.document.title, '(4) X');
    assert.equal(w.getComputedStyle(w.document.querySelector('#unread')).display, 'none');
    other.disconnect();
    change(false);
    assert.equal(w.document.title, '(4) X');
    change(true);
    assert.equal(w.document.title, 'X');
  } finally { other.disconnect(); dom.window.close(); }
});

test('路由切换与未读数更新只处理最新标题，关闭开关也会取消排队的改写', async () => {
  const { dom, w, change } = setupSettings();
  try {
    const title = w.document.createElement('title');
    title.textContent = '(9) Post / X';
    w.document.querySelector('title').replaceWith(title);
    title.firstChild.data = '(10+) Post / X';
    await new Promise(resolve => setTimeout(resolve, 160));
    assert.equal(w.document.title, 'Post / X');
    change(false);
    assert.equal(w.document.title, '(10+) Post / X');
    change(true);
    w.document.title = '(1) Profile / X';
    await Promise.resolve();
    change(false, 'local', 'extensionEnabled');
    await new Promise(resolve => setTimeout(resolve, 160));
    assert.equal(w.document.title, '(1) Profile / X');
  } finally { dom.window.close(); }
});

test('插件设置只保存布尔开关，保存失败时恢复原状态', () => {
  const dom = new JSDOM(fs.readFileSync('extension/popup.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window;
  const writes = [];
  let fail = false;
  w.chrome = { runtime: {}, storage: { local: {
    get(defaults, callback) { callback({ showAuthorProfile: true, hideNotificationCount: true, showNotInterestedButton: true, showTweetVelocity: true }); },
    set(value, callback) {
      writes.push(value);
      if (fail) w.chrome.runtime.lastError = { message: 'write failed' };
      callback();
      delete w.chrome.runtime.lastError;
    }
  } } };
  try {
    w.eval(popupScript);
    assert.equal(w.document.querySelector('#hide-left-sidebar'), null);
    assert.equal(w.document.querySelector('#hide-sidebar-recommendations'), null);
    const profileToggle = w.document.querySelector('#show-author-profile');
    const toggle = w.document.querySelector('#hide-notification-count');
    assert.equal(profileToggle.checked, true);
    assert.equal(toggle.disabled, false);
    assert.equal(toggle.checked, true);
    const notInterestedToggle = w.document.querySelector('#show-not-interested');
    assert.equal(notInterestedToggle.checked, true);
    assert.equal(notInterestedToggle.disabled, false);
    toggle.checked = false;
    toggle.dispatchEvent(new w.Event('change'));
    assert.equal(JSON.stringify(writes[0]), '{"hideNotificationCount":false}');
    assert.equal(w.document.querySelector('#status').textContent, '');
    fail = true; toggle.checked = true;
    toggle.dispatchEvent(new w.Event('change'));
    assert.equal(toggle.checked, false);
    assert.match(w.document.querySelector('#status').textContent, /没保存成功/);
    assert.equal(toggle.disabled, false);
    fail = false; toggle.checked = true;
    toggle.dispatchEvent(new w.Event('change'));
    assert.equal(w.document.querySelector('#status').textContent, '');
  } finally { dom.window.close(); }
});

test('弹窗总开关关闭后两组设置变灰不可点，保存失败时回到原状态', () => {
  const dom = new JSDOM(fs.readFileSync('extension/popup.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window;
  const writes = [];
  let fail = false;
  w.chrome = { runtime: {}, storage: { local: {
    get(defaults, callback) { callback({ ...defaults }); },
    set(value, callback) {
      writes.push(value);
      if (fail) w.chrome.runtime.lastError = { message: 'write failed' };
      callback();
      delete w.chrome.runtime.lastError;
    }
  } } };
  try {
    w.eval(popupScript);
    const power = w.document.querySelector('#extension-enabled');
    const groups = [...w.document.querySelectorAll('#home .group')];
    const paused = w.document.querySelector('#paused');
    assert.equal(power.checked, true);
    assert.equal(power.disabled, false);
    assert.equal(paused.hidden, true);
    assert.equal(groups.some(group => group.hasAttribute('inert')), false);
    power.checked = false;
    power.dispatchEvent(new w.Event('change'));
    assert.equal(JSON.stringify(writes[0]), '{"extensionEnabled":false}');
    assert.equal(w.document.body.classList.contains('is-off'), true);
    assert.equal(paused.hidden, false);
    assert.equal(groups.every(group => group.hasAttribute('inert')), true);
    assert.equal(w.document.querySelector('.mission a').closest('[inert]'), null);
    fail = true; power.checked = true;
    power.dispatchEvent(new w.Event('change'));
    assert.equal(power.checked, false);
    assert.equal(w.document.body.classList.contains('is-off'), true);
    assert.match(w.document.querySelector('#status').textContent, /没保存成功/);
    fail = false; power.checked = true;
    power.dispatchEvent(new w.Event('change'));
    assert.equal(w.document.body.classList.contains('is-off'), false);
    assert.equal(paused.hidden, true);
    assert.equal(groups.some(group => group.hasAttribute('inert')), false);
  } finally { dom.window.close(); }
});

test('弹窗的信息流简介子开关默认开启，并单独保存', () => {
  const dom = new JSDOM(fs.readFileSync('extension/popup.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window;
  const writes = [];
  w.chrome = { runtime: {}, storage: { local: {
    get(defaults, callback) { callback({ ...defaults }); },
    set(value, callback) { writes.push(value); callback(); }
  } } };
  try {
    w.eval(popupScript);
    const toggle = w.document.querySelector('#show-author-bio');
    assert.equal(toggle.checked, true);
    assert.equal(toggle.disabled, false);
    assert.ok(toggle.closest('.setting-sub'));
    toggle.checked = false;
    toggle.dispatchEvent(new w.Event('change'));
    assert.equal(JSON.stringify(writes[0]), '{"showAuthorBio":false}');
    assert.equal(w.document.querySelector('#status').textContent, '');
  } finally { dom.window.close(); }
});

test('弹窗屏蔽垃圾帖旁显示生效词数，默认词与存储变化一致', () => {
  const dom = new JSDOM(fs.readFileSync('extension/popup.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window;
  let onChanged = null;
  w.chrome = { runtime: {}, storage: {
    local: { get(defaults, callback) { callback({ ...defaults }); }, set(value, callback) { callback(); } },
    onChanged: { addListener(listener) { onChanged = listener; } }
  } };
  try {
    w.eval(fs.readFileSync('extension/filter-rules.js', 'utf8'));
    w.eval(popupScript);
    const count = w.document.querySelector('#filter-keyword-count');
    assert.equal(count.textContent, `${w.xpandmaxFilterRules.DEFAULT_KEYWORDS.length} 个词`);
    assert.equal(count.closest('a').getAttribute('href'), 'filter-options.html');
    onChanged({ contentFilterKeywords: { newValue: ['轻量工具', '轻量工具', ' '] } }, 'local');
    assert.equal(count.textContent, '1 个词');
    onChanged({ contentFilterKeywords: { newValue: undefined } }, 'local');
    assert.equal(count.textContent, `${w.xpandmaxFilterRules.DEFAULT_KEYWORDS.length} 个词`);
  } finally { dom.window.close(); }
});

test('弹窗只询问当前页显示计数，未连接时提醒保存草稿后刷新', async () => {
  for (const scenario of ['normal-X', 'old-X', 'other-site', 'restricted']) {
    const connected = scenario === 'normal-X';
    const popup = new JSDOM(fs.readFileSync('extension/popup.html', 'utf8'), { runScripts: 'outside-only' });
    const page = new JSDOM('<textarea>draft</textarea>', { url: 'https://x.com/home', runScripts: 'outside-only' });
    const calls = [];
    let respond;
    const chrome = {
      runtime: { id: 'xpand', onMessage: { addListener(fn) { respond = fn; } } },
      storage: {
        local: { get(defaults, cb) { cb(defaults); }, set(value, cb) { cb(); } },
        onChanged: { addListener() {} }
      },
      tabs: {
        async query(options) {
          calls.push(options);
          return [{ id: 42, get url() { throw new Error('Do not read tab URLs'); } }];
        },
        async sendMessage(id, message, options) {
          calls.push([id, message, options]);
          if (scenario === 'restricted') throw new Error('Cannot access this page');
          if (scenario === 'other-site') return undefined;
          if (!connected) throw new Error('Receiving end does not exist');
          let result;
          respond(message, { id: 'xpand' }, value => { result = value; });
          return result;
        }
      }
    };
    try {
      page.window.chrome = popup.window.chrome = chrome;
      page.window.xpandmaxPageHealth = () => ({ posts: 2, recognized: 2, authors: 2, rates: 2, stars: 1 });
      page.window.eval(settingsScript);
      popup.window.eval(popupScript);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
        { active: true, currentWindow: true }, [42, { type: 'xpandmax:settings-ping' }, { frameId: 0 }]
      ]);
      const tip = popup.window.document.getElementById('refresh-tip');
      assert.equal(tip.hidden, connected);
      if (!connected) assert.match(tip.textContent, /当前页面没有回应。.*请打开 X。已在 X 时，先保存草稿再刷新。/s);
      assert.doesNotMatch(tip.textContent, /异常|故障|刷新当前/);
      const power = popup.window.document.getElementById('extension-enabled');
      power.click();
      assert.equal(tip.hidden, true);
      power.click();
      assert.equal(tip.hidden, connected);
      assert.equal(page.window.document.querySelector('textarea').value, 'draft');
      assert.equal(calls.length, 2);
    } finally { popup.window.close(); page.window.close(); }
  }
});

for(const enabled of [true,false]) test('restore page switches after hydration, master='+enabled,async t=>{
  const {w}=setupSettings({extensionEnabled:enabled});
  t.after(()=>w.close());
  const el=w.document.documentElement;
  const keys=el.getAttributeNames().filter(k=>k.startsWith('data-xfc-'));
  const before=keys.map(k=>el.getAttribute(k));
  for(const k of keys)el.removeAttribute(k);
  w.document.title='(17) Updated';
  await new Promise(resolve=>setTimeout(resolve,180));
  assert.deepEqual(keys.map(k=>el.getAttribute(k)),before);
  assert.equal(w.document.title,enabled?'Updated':'(17) Updated');
});

test('repeated removal cannot spin forever',async t=>{
  const {w}=setupSettings();t.after(()=>w.close());
  const root=w.document.documentElement;
  let restores=0;
  const other=new w.MutationObserver(()=>{
    if(root.hasAttribute('data-xfc-enabled')&&++restores<50)root.removeAttribute('data-xfc-enabled');
  });
  other.observe(root,{attributes:true,attributeFilter:['data-xfc-enabled']});
  root.removeAttribute('data-xfc-enabled');
  await new Promise(resolve=>setTimeout(resolve,50));
  other.disconnect();
  assert.equal(restores,20);
});

test('unmarked bars stay inside one post, away from media, body and quote buttons',t=>{
  const {w}=setupSettings();t.after(()=>w.close());
  w.document.querySelector('main').innerHTML='<article><div id="bar">'+
    '<div data-engagement-action="like"><button id="like"></button></div>'+
    '<div><button data-engagement-action="share" id="share"></button></div>'+
    '<div data-engagement-action="media"><button id="media"></button></div>'+
    '<div id="r-text"><button data-engagement-action="share" id="text"></button></div>'+
    '<div role="link"><button data-engagement-action="share" id="quote"></button></div>'+
    '<article><button data-engagement-action="share" id="nested"></button></article></div></article>';
  const el=id=>w.document.getElementById(id);
  for(const id of ['media','text','quote','nested'])assert.equal(w.xpandmaxActionBar(el(id)),null,id);
  assert.equal(el('bar').hasAttribute('data-xfc-bar'),false);
  for(const role of [false,true]){
    if(role)el('bar').role='group';
    for(const id of ['like','share'])assert.equal(w.xpandmaxActionBar(el(id)),el('bar'));
    for(const id of ['media','text','quote','nested'])assert.equal(w.xpandmaxActionBar(el(id)),null,id);
  }
});
