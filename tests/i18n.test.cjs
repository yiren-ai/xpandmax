const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const i18nScript = fs.readFileSync('extension/i18n.js', 'utf8');
const rulesScript = fs.readFileSync('extension/filter-rules.js', 'utf8');
const popupScript = fs.readFileSync('extension/popup.js', 'utf8');
const CJK = /[\u4e00-\u9fff]/;

function load(file, language, stored = {}, extra = [], uiLang = null) {
  const dom = new JSDOM(fs.readFileSync(`extension/${file}`, 'utf8'), { runScripts: 'outside-only', url: `https://xpand.test/${file}`, virtualConsole: new VirtualConsole() });
  const w = dom.window;
  Object.defineProperty(w.navigator, 'languages', { value: [language] });
  if (uiLang) w.localStorage.setItem('xpand-lang', uiLang);
  const writes = [];
  w.chrome = { runtime: {}, storage: {
    local: {
      get(defaults, callback) { const out = {}; for (const [key, value] of Object.entries(defaults)) out[key] = Object.hasOwn(stored, key) ? stored[key] : value; callback(out); },
      set(values, callback) { writes.push(values); callback?.(); },
      remove(key, callback) { callback?.(); }
    },
    onChanged: { addListener() {} }
  } };
  w.eval(i18nScript);
  w.eval(rulesScript);
  for (const script of extra) w.eval(fs.readFileSync(`extension/${script}`, 'utf8'));
  return { dom, w, writes, $: id => w.document.getElementById(id) };
}

function leftoverChinese(document) {
  const found = [];
  const walker = document.createTreeWalker(document.documentElement, document.defaultView.NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (CJK.test(node.data) && !node.parentElement.closest('textarea, select, #special-follow-binding, #lang-switch')) found.push(node.data.trim());
  }
  for (const element of document.querySelectorAll('[aria-label], [title], [data-title], [placeholder]')) {
    for (const name of ['aria-label', 'title', 'data-title', 'placeholder']) {
      const value = element.getAttribute(name);
      if (value && CJK.test(value)) found.push(`${name}=${value}`);
    }
  }
  return found;
}

const special = {
  lastViewerHandle: 'demo',
  accounts: { demo: { list: { id: '3', name: '我的雷达', mode: 'Public', pinned: false }, members: { a: true }, knownLists: [{ id: '3', name: '我的雷达', mode: 'Public', pinned: false }], manualUnbound: false } }
};

test('弹窗默认中文，英文浏览器也一样，带 slogan、使命介绍和切换英文入口', () => {
  const { dom, w, $ } = load('popup.html', 'en-US', { specialFollowState: special }, ['popup.js']);
  try {
    assert.equal(w.xpandmaxI18n.lang, 'zh');
    assert.equal($('lang-switch').textContent, 'English');
    assert.equal(w.document.documentElement.lang, 'zh-CN');
    assert.equal(w.document.querySelector('.tagline').textContent, '在 X 上连接更大的世界');
    assert.match(w.document.querySelector('.mission').textContent, /看清信息流背后的人/);
    assert.equal(w.document.querySelector('.mission a').getAttribute('href'), 'https://xpandmax.com/');
    assert.equal(w.document.querySelector('#title').textContent, 'XPand');
    assert.equal(w.document.querySelector('.mission a').textContent, '官网');
    assert.equal($('filter-keyword-count').textContent, `${w.xpandmaxFilterRules.DEFAULT_KEYWORDS.length} 个词`);
    assert.equal($('special-follow-meta').textContent, '1 人');
    assert.equal($('special-follow-note').textContent, '公开列表，加人会通知对方；未置顶，首页不显示');
  } finally { dom.window.close(); }
});

test('中英文弹窗读取安装版本，设置页隐藏，返回首页只显示一次', () => {
  for (const [lang, version] of [['zh', '2.3.4'], ['en', '12.34.56.78']]) {
    const { dom, w, $ } = load('popup.html', 'zh-CN', {}, [], lang);
    try {
      const style = w.document.createElement('style');
      style.textContent = fs.readFileSync('extension/popup.css', 'utf8');
      w.document.head.append(style);
      w.chrome.runtime.getManifest = () => ({ version });
      w.eval(popupScript);
      assert.equal($('title').nextElementSibling, $('version'));
      assert.equal($('version').textContent, `v${version}`);
      $('velocity-threshold-toggle').click();
      assert.equal(w.getComputedStyle($('version')).display, 'none');
      $('back').click();
      assert.notEqual(w.getComputedStyle($('version')).display, 'none');
      assert.equal($('title').parentElement.textContent.replace(/\s/g, ''), `XPandv${version}`);
    } finally { dom.window.close(); }
  }
});

test('无法读取版本时留空，已有的总开关仍可用，纯网页预览也不报错', () => {
  for (const runtime of [undefined, {}, { getManifest() { throw new Error('invalidated'); } }]) {
    const { dom, w, $, writes } = load('popup.html', 'zh-CN');
    try {
      w.chrome.runtime = runtime;
      w.eval(popupScript);
      assert.equal($('version').textContent, '');
      $('extension-enabled').click();
      assert.equal(writes[0].extensionEnabled, false);
    } finally { dom.window.close(); }
  }
  const { dom, w, $ } = load('popup.html', 'zh-CN');
  try {
    delete w.chrome;
    w.eval(popupScript);
    assert.equal($('version').textContent, '');
    $('velocity-threshold-toggle').click();
    assert.equal($('home').hidden, true);
    $('back').click();
    assert.equal($('title').textContent, 'XPand');
  } finally { dom.window.close(); }
});

test('点 English 后记住选择；英文弹窗整页切换，动态文字和设置页标题也翻译，用户数据不动', () => {
  const zh = load('popup.html', 'zh-CN', { specialFollowState: special }, ['popup.js']);
  try {
    zh.$('lang-switch').click();
    assert.equal(zh.w.localStorage.getItem('xpand-lang'), 'en');
  } finally { zh.dom.window.close(); }
  const { dom, w, $ } = load('popup.html', 'zh-CN', { specialFollowState: special }, ['popup.js'], 'en');
  try {
    assert.equal(w.xpandmaxI18n.lang, 'en');
    assert.equal($('lang-switch').textContent, '中文');
    assert.equal(w.document.documentElement.lang, 'en');
    assert.equal($('open-access').textContent, 'Open extension details');
    assert.match(w.xpandmaxI18n.t('请打开 X。已在 X 时，先保存草稿再刷新。'), /save drafts and reload/);
    assert.deepEqual(leftoverChinese(w.document), []);
    assert.equal(w.document.querySelector('.tagline').textContent, 'Connect with a bigger world on X');
    assert.deepEqual([...w.document.querySelectorAll('.section-title')].map(node => node.textContent), ['More context', 'Less noise']);
    assert.equal($('filter-keyword-count').textContent, `${w.xpandmaxFilterRules.DEFAULT_KEYWORDS.length} words`);
    assert.equal($('special-follow-binding').textContent, '我的雷达');
    assert.equal($('special-follow-meta').textContent, '1 person');
    assert.equal($('special-follow-note').textContent, 'Public list: people are notified when added · Not pinned, so it won’t show on Home');
    assert.deepEqual([...$('special-follow-select').options].map(option => option.textContent), ['我的雷达 (public)', 'Unlink']);
    w.document.querySelector('[aria-controls="filter-settings"]').click();
    assert.equal($('title').textContent, 'Hide spam posts');
    assert.equal($('off-tag').textContent, 'Off');
    $('back').click();
    $('velocity-rising').value = '100';
    $('velocity-viral').value = '50';
    w.document.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
    assert.equal($('status').textContent, 'Orange must be higher than blue');
  } finally { dom.window.close(); }
});

test('关键词设置页跟随弹窗选的语言，保存提示用英文复数', () => {
  const zh = load('filter-options.html', 'en-GB', {}, ['filter-options.js']);
  try {
    assert.equal(zh.w.document.querySelector('h1').textContent, '屏蔽垃圾帖');
    assert.match(zh.$('status').textContent, /尚未开启/);
  } finally { zh.dom.window.close(); }
  const en = load('filter-options.html', 'zh-CN', { contentFilterEnabled: true }, ['filter-options.js'], 'en');
  try {
    assert.deepEqual(leftoverChinese(en.w.document), []);
    assert.equal(en.w.document.title, 'Hide spam posts · XPand');
    assert.equal(en.$('status').textContent, 'Hiding is on');
    en.$('keywords').value = 'airdrop';
    en.$('allowlist').value = '@alice\n@bob';
    en.$('filter-form').dispatchEvent(new en.w.Event('submit', { cancelable: true }));
    assert.equal(en.$('status').textContent, 'Saved 1 keyword and 2 allowlisted accounts · Hiding is on');
  } finally { en.dom.window.close(); }
});

test('英文词典没有失效的条目：每个静态中文都能在页面或脚本里找到', () => {
  const sources = ['popup.html', 'popup.js', 'filter-options.html', 'filter-options.js'].map(file => fs.readFileSync(`extension/${file}`, 'utf8')).join('\n');
  const keys = [...i18nScript.matchAll(/^ {4}'([^']+)':/gm)].map(match => match[1]);
  assert.ok(keys.length > 50);
  assert.deepEqual(keys.filter(key => !sources.includes(key)), []);
});
