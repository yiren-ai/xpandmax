const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const bridge = fs.readFileSync('extension/bridge.js', 'utf8');
const share = fs.readFileSync('extension/share.js', 'utf8');
const channel = 'x-follower-count-v1';
const tick = () => new Promise(resolve => setTimeout(resolve, 30));
const pad = value => String(value).padStart(2, '0');
const localTime = value => {
  const date = new Date(value);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const MENU = `<div role="menu"><div><div data-testid="Dropdown">
  <div role="menuitem" tabindex="0"><div><svg viewBox="0 0 24 24"><g><path d="M1 1"></path></g></svg></div><div><div style="color: rgb(15, 20, 25);"><span>通过聊天发送</span></div></div></div>
  <div role="menuitem" tabindex="0" data-testid="copy-like"><div><svg viewBox="0 0 24 24"><g><path d="M2 2"></path></g></svg></div><div><div style="color: rgb(15, 20, 25);"><span>复制链接</span></div></div></div>
  <div role="menuitem" tabindex="0"><div><svg viewBox="0 0 24 24"><g><path d="M3 3"></path></g></svg></div><div><div><span>收藏到文件夹</span></div></div></div>
</div></div></div>`;

function article(id, handle, extra = '') {
  return `<article data-testid="tweet">
    <div data-testid="User-Name"><div><a href="/${handle}"><span>${handle} 名字</span></a></div><div><a href="/${handle}"><span>@${handle}</span></a><a href="/${handle}/status/${id}"><time datetime="2026-12-07T06:30:00.000Z">1h</time></a></div></div>
    <div data-testid="tweetText">页面正文 <a href="https://t.co/dom">example.com/…</a><img alt="🔥"></div>
    ${extra}
    <div role="group">
      <button data-testid="reply"></button>
      <button data-testid="retweet" aria-haspopup="menu" aria-expanded="false"></button>
      <button data-testid="like"></button>
      <a href="/${handle}/status/${id}/analytics"></a>
      <button data-testid="bookmark"></button>
      <button class="share" aria-label="分享帖子" aria-haspopup="menu" aria-expanded="false"></button>
    </div>
  </article>`;
}

function setup(html) {
  const dom = new JSDOM(`<main>${html}</main><div id="layers"></div>`, { url: 'https://x.com/home', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.postMessage = data => w.dispatchEvent(new w.MessageEvent('message', { data, origin: w.location.origin, source: w }));
  const writes = [];
  w.fetch = async () => ({ ok: true, url: 'https://x.com/i/api/graphql/test/HomeTimeline', clone: () => ({ json: async () => w.testPayload }) });
  Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: { writeText: async text => { writes.push(text); } } });
  // 模拟 X：点击菜单按钮切换 aria-expanded，并在 #layers 中挂载或卸载菜单。
  for (const button of w.document.querySelectorAll('button[aria-haspopup="menu"]')) {
    button.addEventListener('click', () => {
      const layers = w.document.querySelector('#layers');
      if (button.getAttribute('aria-expanded') === 'true') {
        button.setAttribute('aria-expanded', 'false');
        layers.replaceChildren();
      } else {
        button.setAttribute('aria-expanded', 'true');
        layers.innerHTML = MENU;
      }
    });
  }
  return { dom, w, writes };
}

function tweetNode({ id, handle, name, text, range, urls, media, quotedId, quoted, note, createdAt = 'Mon Dec 07 06:30:00 +0000 2026' }) {
  const node = {
    __typename: 'Tweet',
    rest_id: id,
    core: { user_results: { result: { core: { name, screen_name: handle } } } },
    legacy: { created_at: createdAt, full_text: text, entities: { urls: urls || [] } }
  };
  if (range) node.legacy.display_text_range = range;
  if (media) node.legacy.extended_entities = { media };
  if (quotedId) node.legacy.quoted_status_id_str = quotedId;
  if (quoted) node.quoted_status_result = { result: quoted };
  if (note) node.note_tweet = { note_tweet_results: { result: note } };
  return node;
}

async function feed(w, tweets) {
  w.testPayload = { data: { home: { instructions: [{ entries: tweets.map(result => ({ content: { itemContent: { tweet_results: { result } } } })) }] } } };
  await w.fetch('/i/api/graphql/test/HomeTimeline');
  await tick();
}

const escapedText = '@bob Short &amp; sweet &lt;3 😀 https://t.co/link https://t.co/media https://t.co/quote';
const unescaped = '@bob Short & sweet <3 😀 https://t.co/link https://t.co/media https://t.co/quote';
const quotedTweet = tweetNode({ id: '200', handle: 'Bob', name: 'Bob', text: 'Quoted line 1\nline 2', createdAt: 'Sun Dec 06 01:00:00 +0000 2026' });
const mainTweet = tweetNode({
  id: '100', handle: 'Alice', name: 'Alice *Dev*', text: escapedText,
  // X 按反转义后的 Unicode 码点给出范围；按 UTF-16 截取会切坏末尾链接。
  range: [5, Array.from(unescaped).length],
  urls: [
    { url: 'https://t.co/link', expanded_url: 'https://example.com/a?b=1&c=2' },
    { url: 'https://t.co/quote', expanded_url: 'https://x.com/Bob/status/200' }
  ],
  media: [
    { type: 'photo', url: 'https://t.co/media', media_url_https: 'https://pbs.twimg.com/media/p1.jpg' },
    { type: 'video', url: 'https://t.co/media', media_url_https: 'https://pbs.twimg.com/thumb.jpg', expanded_url: 'https://x.com/Alice/status/100/video/1' },
    { type: 'photo', url: 'https://t.co/media', media_url_https: 'javascript:alert(1)' }
  ],
  quotedId: '200',
  quoted: quotedTweet
});
const noteTweet = tweetNode({
  id: '300', handle: 'Carol', name: 'Carol', text: 'Long text trunc… https://t.co/n1', range: [0, 16],
  note: { text: 'Long text full body\n\nsecond paragraph https://t.co/n1', entity_set: { urls: [{ url: 'https://t.co/n1', expanded_url: 'https://long.example/' }] } }
});

test('桥接脚本整理正文：长帖全文、码点范围、HTML 实体、短链展开、媒体与引用', async () => {
  const { dom, w } = setup('');
  const messages = [];
  const original = w.postMessage;
  w.postMessage = data => { messages.push(data); original(data); };
  try {
    w.eval(bridge);
    await feed(w, [mainTweet, noteTweet]);
    const records = messages.filter(m => m.type === 'texts').flatMap(m => m.texts);
    const main = records.find(r => r.id === '100');
    assert.equal(main.text, 'Short & sweet <3 😀 https://example.com/a?b=1&c=2');
    assert.equal(main.authorHandle, 'Alice');
    assert.equal(main.authorName, 'Alice *Dev*');
    assert.equal(main.quotedId, '200');
    assert.deepEqual(JSON.parse(JSON.stringify(main.media)), [
      { kind: 'photo', url: 'https://pbs.twimg.com/media/p1.jpg' },
      { kind: 'video', url: 'https://x.com/Alice/status/100/video/1' }
    ]);
    assert.equal(records.find(r => r.id === '200').text, 'Quoted line 1\nline 2');
    assert.equal(records.find(r => r.id === '300').text, 'Long text full body\n\nsecond paragraph https://long.example/');
    const tweetsMessage = messages.find(m => m.type === 'tweets');
    assert.equal(tweetsMessage.tweets.some(r => Object.hasOwn(r, 'text')), false);
  } finally { dom.window.close(); }
});

test('分享菜单在「复制链接」后注入复制为 Markdown，复制完整帖子与引用后关闭菜单', async () => {
  const { dom, w, writes } = setup(article('100', 'Alice'));
  try {
    w.eval(bridge); w.eval(share);
    await feed(w, [mainTweet]);
    const shareButton = w.document.querySelector('button.share');
    shareButton.click(); await tick();
    const items = [...w.document.querySelectorAll('[role="menuitem"]')];
    assert.deepEqual(items.map(node => node.textContent.trim()), ['通过聊天发送', '复制链接', '复制为 Markdown', '收藏到文件夹']);
    const item = w.document.querySelector('[data-xfc-copy-markdown]');
    assert.equal(item.dataset.xfcTweetId, '100');
    assert.equal(item.hasAttribute('data-testid'), false);
    assert.equal(item.querySelectorAll('svg path').length, 4);
    // X 重绘菜单时可能把已注入项挤到最前，需回到「复制链接」之后。
    item.parentElement.prepend(item); await tick();
    assert.equal(item.previousElementSibling.textContent.trim(), '复制链接');
    item.click(); await tick();
    assert.equal(writes.length, 1);
    assert.equal(writes[0], [
      `**Alice \\*Dev\\*** (@Alice) · ${localTime(Date.parse('2026-12-07T06:30:00Z'))}`,
      '',
      'Short & sweet <3 😀 https://example.com/a?b=1&c=2',
      '',
      '![图片](https://pbs.twimg.com/media/p1.jpg)',
      '[视频](https://x.com/Alice/status/100/video/1)',
      '',
      `> 引用 **Bob** (@Bob) · ${localTime(Date.parse('2026-12-06T01:00:00Z'))}`,
      '>',
      '> Quoted line 1',
      '> line 2',
      '>',
      '> https://x.com/Bob/status/200',
      '',
      '原帖：https://x.com/Alice/status/100',
      ''
    ].join('\n'));
    assert.equal(shareButton.getAttribute('aria-expanded'), 'false');
    assert.equal(w.document.querySelector('[role="menu"]'), null);
    assert.equal(w.document.querySelector('[data-xfc-copy-toast]').textContent, '已复制为 Markdown');
  } finally { dom.window.close(); }
});

test('转帖菜单不注入；晚启动可收到重放数据；没有接口数据时退回页面正文并提示长帖不完整', async () => {
  const { dom, w, writes } = setup(article('300', 'Carol') + article('999', 'Dave', '<a data-testid="tweet-text-show-more-link" href="/Dave/status/999">显示更多</a>'));
  try {
    w.eval(bridge);
    await feed(w, [noteTweet]);
    w.eval(share); await tick();
    const [carol, dave] = w.document.querySelectorAll('article');
    carol.querySelector('[data-testid="retweet"]').click(); await tick();
    assert.equal(w.document.querySelector('[data-xfc-copy-markdown]'), null);
    carol.querySelector('[data-testid="retweet"]').click(); await tick();

    carol.querySelector('button.share').click(); await tick();
    w.document.querySelector('[data-xfc-copy-markdown]').click(); await tick();
    assert.match(writes[0], /^\*\*Carol\*\* \(@Carol\)/);
    assert.match(writes[0], /Long text full body\n\nsecond paragraph https:\/\/long\.example\//);

    dave.querySelector('button.share').click(); await tick();
    w.document.querySelector('[data-xfc-copy-markdown]').click(); await tick();
    assert.match(writes[1], /^\*\*Dave 名字\*\* \(@Dave\)/);
    assert.match(writes[1], /页面正文 https:\/\/t\.co\/dom🔥/);
    assert.match(writes[1], /原帖：https:\/\/x\.com\/Dave\/status\/999\n$/);
    assert.match(w.document.querySelector('[data-xfc-copy-toast]').textContent, /长帖只复制了已展开部分/);
  } finally { dom.window.close(); }
});

test('来自其他来源或格式不对的正文消息被忽略', async () => {
  const { dom, w, writes } = setup(article('100', 'Alice'));
  try {
    w.eval(share);
    const now = Date.now();
    w.dispatchEvent(new w.MessageEvent('message', { data: { channel, type: 'texts', texts: [{ id: '100', text: '伪造', observedAt: now }] }, origin: 'https://evil.example', source: w }));
    w.dispatchEvent(new w.MessageEvent('message', { data: { channel, type: 'texts', texts: [{ id: 'abc', text: '坏数据', observedAt: now }, { id: '100', text: 42, observedAt: now }] }, origin: w.location.origin, source: w }));
    w.document.querySelector('button.share').click(); await tick();
    w.document.querySelector('[data-xfc-copy-markdown]').click(); await tick();
    assert.doesNotMatch(writes[0], /伪造|坏数据/);
    assert.match(writes[0], /页面正文/);
  } finally { dom.window.close(); }
});
