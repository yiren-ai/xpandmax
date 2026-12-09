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

test('较晚返回的初始设置不覆盖最新开关操作', () => {
  const { dom, w, change, finishLoad } = setupSettings({ hideNotificationCount: false }, true);
  try {
    change(true); finishLoad();
    assert.equal(w.document.documentElement.getAttribute('data-xfc-hide-notification-count'), 'true');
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
