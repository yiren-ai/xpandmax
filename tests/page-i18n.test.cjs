const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const read = file => fs.readFileSync(`extension/${file}`, 'utf8');
const pageI18n = read('page-i18n.js');
const channel = 'x-follower-count-v1';
const tick = () => new Promise(resolve => setTimeout(resolve, 45));
const PAGE_SCRIPTS = ['content.js', 'velocity.js', 'share.js', 'follow.js', 'not-interested.js', 'special-follow.js', 'translation.js', 'article.js'];

function setup(html, { lang, languages = ['en-US'], url = 'https://x.com/home', scripts = [] } = {}) {
  const dom = new JSDOM(`<html${lang ? ` lang="${lang}"` : ''}><body>${html}</body></html>`, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  Object.defineProperty(w.navigator, 'languages', { value: languages });
  const observers = [];
  const NativeObserver = w.MutationObserver;
  w.MutationObserver = class extends NativeObserver { constructor(callback) { super(callback); observers.push(this); } };
  const close = w.close.bind(w);
  w.close = () => { observers.forEach(observer => observer.disconnect()); close(); };
  w.postMessage = data => w.dispatchEvent(new w.MessageEvent('message', { data, origin: w.location.origin, source: w }));
  w.eval(pageI18n);
  for (const script of scripts) w.eval(read(script));
  return { dom, w };
}

const cell = handle => `<div data-testid="UserCell"><div data-testid="UserAvatar-Container-${handle}"></div><div><a href="/${handle}">${handle}</a></div><a href="/${handle}">@${handle}</a></div>`;
const author = id => `<article><div data-testid="User-Name"><a href="/demo/status/${id}"><time>1h</time></a></div></article>`;
const counts = (w, users) => w.dispatchEvent(new w.MessageEvent('message', { data: { channel, type: 'counts', users }, origin: w.location.origin, source: w }));
const tweets = (w, list) => w.dispatchEvent(new w.MessageEvent('message', { data: { channel, type: 'tweets', tweets: list }, origin: w.location.origin, source: w }));

test('every page label has an English entry', () => {
  const keys = new Set([...pageI18n.matchAll(/^ {4}'([^']+)':/gm)].map(match => match[1]));
  const missing = [];
  for (const file of PAGE_SCRIPTS) {
    for (const match of read(file).matchAll(/\btr\('([^']+)'/g)) if (!keys.has(match[1])) missing.push(`${file}: ${match[1]}`);
  }
  assert.deepEqual(missing, []);
});

test('labels follow the X page language and keep Chinese when it is unset or Chinese', async () => {
  const joined = Date.UTC(2014, 5, 1);
  for (const [lang, badge, meta] of [
    ['en', '104.9K followers', 'Joined 2014 · Mutual'],
    ['zh', '粉丝 10.5万', '2014年 · 互关'],
    ['', '粉丝 10.5万', '2014年 · 互关']
  ]) {
    const { dom, w } = setup(`<main>${cell('Alice')}${cell('Solo')}</main>`, { lang, url: 'https://x.com/demo/followers', scripts: ['content.js'] });
    try {
      counts(w, [
        { handle: 'Alice', count: 104912, createdAt: joined, followedBy: true, following: true },
        { handle: 'Solo', count: 1 }
      ]);
      await tick();
      const badges = [...w.document.querySelectorAll('[data-xfc-badge]')].map(node => node.textContent);
      assert.equal(badges[0], badge, lang);
      assert.equal(w.document.querySelector('[data-xfc-list-meta]').textContent, meta, lang);
      if (lang === 'en') assert.equal(badges[1], '1 follower');
    } finally { dom.window.close(); }
  }
});

test('English pages show velocity in K/hr with English badges and details', async () => {
  const html = author('1').replace('</article>', '<div role="group"><button data-testid="like"></button></div></article>');
  const { dom, w } = setup(html, { lang: 'en', scripts: ['velocity.js'] });
  try {
    const now = Date.now();
    tweets(w, [{
      id: '1', valid: true, observedAt: now, createdAt: now - 3600000, views: 22000, likes: 100, reposts: 10, replies: 5, bookmarks: 80,
      authorHandle: 'demo', authorFollowers: 1000
    }]);
    await tick();
    const badge = w.document.querySelector('[data-xfc-velocity]');
    assert.equal(badge.textContent, '22K/hr');
    const views = w.document.querySelector('[data-xfc-views]');
    assert.equal(views.textContent, '22K');
    assert.equal(views.title, 'Views: 22,000');
    assert.match(badge.title, /^Views: 22,000$/m);
    assert.match(badge.title, /^Velocity: 22,000\/hr/m);
    const signals = [...w.document.querySelectorAll('[data-xfc-signal]')].map(node => node.textContent);
    assert.deepEqual(signals, ['Breakout 22x', 'Saved a lot']);
    assert.doesNotMatch(badge.title + signals.join(''), /[\u4e00-\u9fff]/);
  } finally { dom.window.close(); }
});

test('bios are translated into Chinese only for people who read Chinese', () => {
  const cases = [['en', ['en-US'], false], ['en', ['en-US', 'zh-CN'], true], ['zh', ['en-US'], true]];
  for (const [lang, languages, expected] of cases) {
    const { dom, w } = setup('', { lang, languages });
    try {
      w.Translator = { create: async () => ({ translate: async text => text }) };
      w.LanguageDetector = { create: async () => ({ detect: async () => [{ detectedLanguage: 'en' }] }) };
      w.eval(read('translation.js'));
      assert.equal(w.xpandmaxTranslations.accepts('Building small tools'), expected, `${lang} ${languages}`);
    } finally { dom.window.close(); }
  }
});
