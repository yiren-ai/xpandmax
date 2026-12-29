const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const translation = fs.readFileSync('extension/translation.js', 'utf8');
const article = fs.readFileSync('extension/article.js', 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 45));

const block = (tag, text, attributes = '') => `<${tag} data-block="true"${attributes}><div class="public-DraftStyleDefault-block"><span><span data-text="true">${text}</span></span></div></${tag}>`;

function page(title, blocks) {
  return `<article data-testid="tweet"><article data-testid="twitterArticleReadView"><div>
    <div><div data-testid="twitter-article-title"><span>${title}</span></div></div>
    <div data-testid="twitterArticleRichTextView"><div class="DraftEditor-root"><div data-testid="longformRichTextComponent" contenteditable="false"><div>${blocks}</div></div></div></div>
  </div></article></article>`;
}

const english = page('How I Built an AI Team', [
  block('h2', '1. The result first'),
  block('div', 'Before I show you the workflow, here is why it matters.'),
  '<section data-block="true" contenteditable="false"><img alt="Cover"><p>Media caption</p></section>',
  block('blockquote', 'Views do not pay for anything.'),
  block('li', 'Pick one niche'),
  block('div', '这一段已经是中文'),
  block('div', '1.4M views\n944K views')
].join(''));

function setup(html, translate = async text => `译：${text}`) {
  const dom = new JSDOM(`<main>${html}</main>`, { url: 'https://x.com/demo/status/1', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const observers = [];
  const NativeObserver = w.MutationObserver;
  w.MutationObserver = class extends NativeObserver {
    constructor(callback) { super(callback); observers.push(this); }
  };
  const calls = { detect: [], create: [], translate: [] };
  w.LanguageDetector = { create: async () => ({ detect: async text => {
    calls.detect.push(text);
    return [{ detectedLanguage: text.includes('How I Built') ? 'en' : 'fr' }];
  } }) };
  w.Translator = { create: async options => {
    calls.create.push(options.sourceLanguage);
    return { translate: async text => { calls.translate.push(text); return translate(text); } };
  } };
  w.eval(translation);
  w.eval(article);
  const $ = selector => w.document.querySelector(selector);
  return { w, calls, $, close: () => { observers.forEach(observer => observer.disconnect()); w.close(); } };
}

const shown = (w, unit) => unit.hasAttribute('data-xfc-article-translated')
  ? unit.querySelector(':scope > [data-xfc-article-text]').textContent
  : [...unit.childNodes].filter(node => !node.hasAttribute?.('data-xfc-article-text')).map(node => node.textContent).join('');

test('外文长文标题下出现翻译全文按钮，点击前不翻译', async () => {
  const { w, calls, $, close } = setup(english);
  try {
    await tick();
    const bar = $('[data-xfc-article-bar]');
    assert.equal(bar.previousElementSibling, $('[data-testid="twitter-article-title"]'));
    assert.equal($('[data-xfc-article-toggle]').textContent, '翻译全文');
    assert.equal($('[data-xfc-article-status]').hidden, true);
    assert.equal($('[data-xfc-article-retry]').hidden, true);
    assert.equal(calls.translate.length, 0);
    assert.equal(w.document.querySelectorAll('[data-xfc-article-text]').length, 0);
  } finally { close(); }
});

test('点击后按整篇语言逐段翻成中文，跳过媒体和中文段落，再点切回原文', async () => {
  const { w, calls, $, close } = setup(english);
  try {
    await tick();
    $('[data-xfc-article-toggle]').click();
    await tick(); await tick(); await tick();
    const units = [$('[data-testid="twitter-article-title"]'), ...w.document.querySelectorAll('[data-block="true"]')];
    assert.deepEqual(units.map(unit => shown(w, unit)), [
      '译：How I Built an AI Team', '译：1. The result first', '译：Before I show you the workflow, here is why it matters.',
      'Media caption', '译：Views do not pay for anything.', '译：Pick one niche', '这一段已经是中文', '译：1.4M views\n944K views'
    ]);
    assert.deepEqual([...new Set(calls.create)], ['en']);
    assert.ok(calls.detect.length > 0 && calls.detect.every(text => text.startsWith('How I Built an AI Team\n1. The result first') && !text.includes('中文')));
    assert.equal(calls.translate.length, 6);
    assert.equal($('section [data-xfc-article-text]'), null);
    assert.equal($('[data-xfc-article-toggle]').textContent, '显示原文');
    assert.equal($('[data-xfc-article-status]').hidden, true);

    $('[data-xfc-article-toggle]').click();
    await tick();
    assert.equal(w.document.querySelectorAll('[data-xfc-article-translated]').length, 0);
    assert.equal(shown(w, $('h2')), '1. The result first');
    assert.equal($('[data-xfc-article-toggle]').textContent, '翻译全文');

    $('[data-xfc-article-toggle]').click();
    await tick();
    assert.equal(shown(w, $('h2')), '译：1. The result first');
    assert.equal(calls.translate.length, 6);
  } finally { close(); }
});

test('部分段落失败时保留原文并提供重试', async () => {
  let broken = true;
  const { w, $, close } = setup(english, async text => {
    if (broken && text.startsWith('Views')) throw new Error('model failed');
    return `译：${text}`;
  });
  try {
    await tick();
    $('[data-xfc-article-toggle]').click();
    await tick(); await tick(); await tick();
    assert.equal(shown(w, $('blockquote')), 'Views do not pay for anything.');
    assert.equal($('[data-xfc-article-status]').textContent, '1 段未能翻译');
    assert.equal($('[data-xfc-article-retry]').hidden, false);
    assert.equal($('[data-xfc-article-retry]').textContent, '重试');
    broken = false;
    $('[data-xfc-article-retry]').click();
    await tick(); await tick(); await tick();
    assert.equal(shown(w, $('blockquote')), '译：Views do not pay for anything.');
    assert.equal($('[data-xfc-article-retry]').hidden, true);
  } finally { close(); }
});

test('中文长文和时间线里的长文预览不显示按钮', async () => {
  const chinese = page('我如何搭建 AI 团队', [block('div', '先说结果。'), block('div', '再讲流程。')].join(''));
  const preview = '<article data-testid="tweet"><div data-testid="article-cover-image"></div><div>How I Built an AI Team</div></article>';
  const { $, close } = setup(chinese + preview);
  try {
    await tick();
    assert.equal($('[data-xfc-article-bar]'), null);
  } finally { close(); }
});

test('X 重新渲染段落后自动补回译文', async () => {
  const { w, $, close } = setup(english);
  try {
    await tick();
    $('[data-xfc-article-toggle]').click();
    await tick(); await tick(); await tick();
    $('li [data-xfc-article-text]').remove();
    await tick();
    assert.equal(shown(w, $('li')), '译：Pick one niche');
    const fresh = w.document.createElement('div');
    fresh.innerHTML = block('div', 'A brand new paragraph.');
    $('[data-testid="longformRichTextComponent"] > div').append(fresh.firstElementChild);
    await tick(); await tick(); await tick();
    assert.equal(shown(w, [...w.document.querySelectorAll('[data-block="true"]')].at(-1)), '译：A brand new paragraph.');
  } finally { close(); }
});

test('滚到评论区后长文被卸载再挂载，仍保持中文且不重复翻译', async () => {
  const { w, calls, $, close } = setup(english);
  try {
    await tick();
    $('[data-xfc-article-toggle]').click();
    await tick(); await tick(); await tick();
    const translated = calls.translate.length;
    $('main').innerHTML = '';
    await tick();
    $('main').innerHTML = english;
    await tick(); await tick();
    assert.equal($('[data-xfc-article-toggle]').textContent, '显示原文');
    assert.equal(shown(w, $('h2')), '译：1. The result first');
    assert.equal(calls.translate.length, translated);
  } finally { close(); }
});

test('新版长文只翻译标题和正文叶段落，跳过引用、媒体与代码，支持切回', async () => {
  const { w, calls, $, close } = setup(`<article><div>
    <h1 data-article-part="title">How I Built an AI Team</h1>
    <div data-article-part="byline">A name</div>
    <div data-article-part="body"><div data-article-body-html>
      <p><span>A paragraph in the article.</span></p>
      <blockquote><p>A quote from the article.</p></blockquote>
      <figure><p>Caption only</p></figure><pre><code>sample code</code></pre>
      <div data-slot="embedded-tweet-frame"><article><p>A different post</p></article></div>
    </div></div></div></article>`);
  try {
    await tick();
    assert.equal(calls.translate.length, 0);
    $('h1 + [data-xfc-article-bar] button').click();
    await tick(); await tick(); await tick();
    assert.equal(shown(w, $('h1')), '译：How I Built an AI Team');
    assert.equal(shown(w, $('blockquote p')), '译：A quote from the article.');
    assert.equal(calls.translate.length, 3);
    $('[data-xfc-article-toggle]').click();
    await tick();
    assert.equal($('[data-xfc-article-translated]'), null);
  } finally { close(); }
});
