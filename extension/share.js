(() => {
  'use strict';
  const i18n = globalThis.xpandmaxPageI18n || {
    english: () => false,
    t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match)),
    locale: () => 'zh-CN'
  };
  const tr = i18n.t;
  const CHANNEL = 'x-follower-count-v1';
  const TTL = 30 * 60 * 1000;
  const MAX_RECORDS = 5000;
  const MAX_TEXT = 30000;
  const ITEM = 'data-xfc-copy-markdown';
  const LABEL = '复制为 Markdown';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICON_PATHS = [
    'M4.5 5h15A1.5 1.5 0 0 1 21 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11A1.5 1.5 0 0 1 4.5 5Z',
    'M6.5 15V9l2.5 3 2.5-3v6',
    'M16.5 9v6',
    'M14.25 12.75l2.25 2.25 2.25-2.25'
  ];
  const COPY_LINK = /复制链接|複製連結|copy link|リンクをコピー/i;
  const texts = new Map();
  let active = null;
  const powered = () => document.documentElement?.getAttribute('data-xfc-enabled') !== 'false';
  let toastTimer = null;

  const validHandle = value => typeof value === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(value);
  const validId = value => typeof value === 'string' && /^\d{1,25}$/.test(value);
  function httpUrl(value) {
    if (typeof value !== 'string' || !value || value.length > 1000) return '';
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
    } catch { return ''; }
  }

  function accept(raw, now) {
    if (!raw || !validId(raw.id) || typeof raw.text !== 'string' || raw.text.length > MAX_TEXT
      || !Number.isFinite(raw.observedAt) || raw.observedAt > now || now - raw.observedAt >= TTL) return null;
    const record = { id: raw.id, text: raw.text, observedAt: raw.observedAt };
    if (validHandle(raw.authorHandle)) record.authorHandle = raw.authorHandle;
    if (typeof raw.authorName === 'string' && raw.authorName.length <= 100) record.authorName = raw.authorName;
    if (Number.isFinite(raw.createdAt)) record.createdAt = raw.createdAt;
    if (validId(raw.quotedId)) record.quotedId = raw.quotedId;
    if (typeof raw.articleTitle === 'string' && raw.articleTitle.length <= 300) record.articleTitle = raw.articleTitle;
    if (Array.isArray(raw.media)) {
      const media = raw.media.slice(0, 10).map(item => ({ kind: item?.kind, url: httpUrl(item?.url) }))
        .filter(item => item.url && ['photo', 'video', 'gif'].includes(item.kind));
      if (media.length) record.media = media;
    }
    return record;
  }

  function fresh(id) {
    const record = texts.get(id);
    return record && Date.now() - record.observedAt < TTL ? record : null;
  }

  function pad(value) { return String(value).padStart(2, '0'); }
  function formatTime(value) {
    if (!Number.isFinite(value)) return '';
    const date = new Date(value);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  const escapeName = value => value.replace(/[\\*_`[\]]/g, '\\$&');
  function byline(record) {
    const name = record.authorName ? `**${escapeName(record.authorName)}**` : '';
    const handle = record.authorHandle ? `@${record.authorHandle}` : '';
    const who = name && handle ? `${name} (${handle})` : name || handle || tr('X 帖子');
    const time = formatTime(record.createdAt);
    return time ? `${who} · ${time}` : who;
  }
  const permalink = record => `https://x.com/${record.authorHandle || 'i/web'}/status/${record.id}`;
  function mediaLines(record) {
    return (record.media || []).map(item => item.kind === 'photo' ? `![${tr('图片')}](${item.url})`
      : `[${item.kind === 'gif' ? 'GIF' : tr('视频')}](${item.url})`);
  }

  function toMarkdown(record, quoted) {
    const blocks = [byline(record)];
    if (record.articleTitle) blocks.push(`**${tr('文章：{title}', { title: record.articleTitle })}**`);
    if (record.text) blocks.push(record.text);
    const media = mediaLines(record);
    if (media.length) blocks.push(media.join('\n'));
    if (quoted) {
      const quoteLines = [tr('引用 {who}', { who: byline(quoted) })];
      if (quoted.text) quoteLines.push('', ...quoted.text.split('\n'));
      const quoteMedia = mediaLines(quoted);
      if (quoteMedia.length) quoteLines.push('', ...quoteMedia);
      quoteLines.push('', permalink(quoted));
      blocks.push(quoteLines.map(line => line ? `> ${line}` : '>').join('\n'));
    } else if (record.quotedId) {
      blocks.push(`> ${tr('引用：{url}', { url: `https://x.com/i/web/status/${record.quotedId}` })}`);
    }
    blocks.push(tr('原帖：{url}', { url: permalink(record) }));
    return `${blocks.join('\n\n')}\n`;
  }

  function insideQuote(node, article) {
    const quote = node.closest('[role="link"]');
    return Boolean(quote && article.contains(quote) && quote !== article);
  }

  function statusId(href) {
    try {
      const url = new URL(href, location.href);
      if (url.origin !== location.origin) return '';
      return url.pathname.match(/^\/[a-zA-Z0-9_]{1,15}\/status\/(\d{1,25})(?:\/|$)/)?.[1] || '';
    } catch { return ''; }
  }

  function tweetIdFor(group, article) {
    const post = globalThis.xpandmaxWebPost?.(article);
    if (post) return post.id;
    for (const link of group.querySelectorAll('a[href*="/status/"]')) {
      const id = statusId(link.getAttribute('href'));
      if (id) return id;
    }
    for (const time of article.querySelectorAll('a[href*="/status/"] time')) {
      const link = time.closest('a');
      if (insideQuote(link, article)) continue;
      const id = statusId(link.getAttribute('href'));
      if (id) return id;
    }
    return '';
  }

  // 数据缺失时退回读取页面上已显示的正文；长帖可能只有折叠前的部分。
  function fromDom(article, id) {
    const record = { id, text: '', observedAt: Date.now(), fromDom: true };
    const post = globalThis.xpandmaxWebPost?.(article);
    const header = post?.header || [...article.querySelectorAll('[data-testid="User-Name"], [data-testid="UserName"]')].find(node => !insideQuote(node, article));
    for (const link of header?.querySelectorAll('a[href]') || []) {
      const handle = link.getAttribute('href').match(/^\/([a-zA-Z0-9_]{1,15})$/)?.[1];
      if (!handle) continue;
      record.authorHandle = handle;
      const name = header.firstElementChild?.textContent.trim();
      if (name) record.authorName = name.slice(0, 100);
      break;
    }
    const time = [...article.querySelectorAll('time[datetime]')].find(node => !insideQuote(node, article));
    const createdAt = Date.parse(time?.getAttribute('datetime'));
    if (Number.isFinite(createdAt)) record.createdAt = createdAt;
    const body = post?.body || [...article.querySelectorAll('[data-testid="tweetText"]')].find(node => !insideQuote(node, article));
    if (body) {
      const copy = body.cloneNode(true);
      for (const img of copy.querySelectorAll('img[alt]')) img.replaceWith(img.getAttribute('alt'));
      for (const link of copy.querySelectorAll('a[href^="https://t.co/"]')) link.textContent = link.getAttribute('href');
      record.text = copy.textContent.replace(/[ \t]+$/gm, '').trim().slice(0, MAX_TEXT);
    }
    const photos = [...article.querySelectorAll('[data-testid="tweetPhoto"] img[src], [data-engagement-action="media"] img[src]')]
      .filter(img => !insideQuote(img, article)).map(img => httpUrl(img.getAttribute('src'))).filter(Boolean);
    if (photos.length) record.media = photos.slice(0, 10).map(url => ({ kind: 'photo', url }));
    record.truncated = Boolean(post?.body?.closest('div[lang]')?.querySelector('button[lang]')
      || [...article.querySelectorAll('[data-testid="tweet-text-show-more-link"]')].find(node => !insideQuote(node, article)));
    return record;
  }

  async function writeClipboard(value) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch { /* 退回到选区复制。 */ }
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.append(area);
    area.select();
    try { return document.execCommand('copy'); } catch { return false; } finally { area.remove(); }
  }

  function pageTheme() {
    const rgb = getComputedStyle(document.body || document.documentElement).backgroundColor.match(/\d+/g);
    if (!rgb || rgb.length < 3) return 'light';
    return Number(rgb[0]) + Number(rgb[1]) + Number(rgb[2]) < 384 && (rgb.length < 4 || Number(rgb[3]) > 0) ? 'dark' : 'light';
  }

  function toast(message, tone = 'ok') {
    let node = document.querySelector('[data-xfc-copy-toast]');
    if (!node) {
      node = document.createElement('div');
      node.setAttribute('data-xfc-copy-toast', '');
      node.setAttribute('role', 'status');
      node.setAttribute('aria-live', 'polite');
      document.body.append(node);
    }
    node.dataset.xfcTheme = pageTheme();
    node.dataset.xfcTone = tone;
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.hidden = true; }, 2200);
  }

  function shareTrigger(target) {
    const button = target instanceof Element ? target.closest('button[aria-haspopup="menu"]') : null;
    const group = globalThis.xpandmaxActionBar ? globalThis.xpandmaxActionBar(button) : button?.closest('[role="group"]');
    const article = group?.closest('article');
    if (!article || /retweet/i.test(button.getAttribute('data-testid') || '')) return null;
    const action = button.closest('[data-engagement-action]');
    if (action) return action.dataset.engagementAction === 'share' ? { button, group, article } : null;
    // X 的分享按钮没有 testid：取帖子操作栏里最后一个带菜单的按钮（转帖除外）。
    const menuButtons = [...group.querySelectorAll('button[aria-haspopup="menu"]')]
      .filter(node => !/retweet/i.test(node.getAttribute('data-testid') || ''));
    return menuButtons[menuButtons.length - 1] === button ? { button, group, article } : null;
  }

  function buildItem(template) {
    const item = template.cloneNode(true);
    for (const node of [item, ...item.querySelectorAll('*')]) {
      node.removeAttribute('id');
      node.removeAttribute('data-testid');
      if (node.tagName === 'A') node.removeAttribute('href');
    }
    item.setAttribute(ITEM, '');
    item.setAttribute('role', 'menuitem');
    item.setAttribute('tabindex', '0');
    const label = [...item.querySelectorAll('span')].reverse().find(node => !node.children.length && node.textContent.trim());
    if (label) label.textContent = tr(LABEL);
    else item.textContent = tr(LABEL);
    const svg = item.querySelector('svg');
    if (svg) {
      svg.replaceChildren();
      svg.setAttribute('viewBox', '0 0 24 24');
      for (const d of ICON_PATHS) {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', d);
        path.setAttribute('style', 'fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round');
        svg.append(path);
      }
    }
    return item;
  }

  function injectInto(menu) {
    const existing = menu.querySelector(`[${ITEM}]`);
    const items = [...menu.querySelectorAll('[role="menuitem"]')].filter(node => node !== existing);
    if (!items.length) return;
    const anchor = items.find(node => COPY_LINK.test(node.textContent || '')) || items[items.length - 1];
    // X 会先挂占位项再整体重绘菜单，已注入的项要跟着回到「复制链接」之后。
    if (existing) {
      if (existing.previousElementSibling !== anchor) anchor.after(existing);
      return;
    }
    if (!active || Date.now() - active.at > 5000 || !active.button.isConnected
      || active.button.getAttribute('aria-expanded') !== 'true') return;
    const item = buildItem(anchor);
    item.dataset.xfcTweetId = active.id;
    anchor.after(item);
  }

  function scanMenus() {
    if (!active) return;
    for (const menu of document.querySelectorAll('[role="menu"]')) injectInto(menu);
  }

  function closeMenu(trigger) {
    if (trigger?.isConnected && trigger.getAttribute('aria-expanded') === 'true') trigger.click();
  }

  async function copyFromItem(item) {
    const context = active;
    const id = item.dataset.xfcTweetId || '';
    const article = context?.id === id && context.article.isConnected ? context.article : null;
    let record = fresh(id);
    let partial = false;
    if (!record && article) {
      record = fromDom(article, id);
      partial = record.truncated;
    }
    closeMenu(context?.button);
    if (!record) {
      toast(tr('没有读到这条帖子的内容，请刷新后重试'), 'warn');
      return;
    }
    const quoted = record.quotedId ? fresh(record.quotedId) : null;
    const copied = await writeClipboard(toMarkdown(record, quoted));
    if (!copied) toast(tr('复制失败，请重试'), 'warn');
    else toast(partial ? tr('已复制为 Markdown（长帖只复制了已展开部分）') : tr('已复制为 Markdown'));
  }

  document.addEventListener('click', event => {
    const item = event.target instanceof Element ? event.target.closest(`[${ITEM}]`) : null;
    if (item) {
      event.preventDefault();
      event.stopPropagation();
      copyFromItem(item);
      return;
    }
    const trigger = shareTrigger(event.target);
    if (!trigger) return;
    if (!powered()) { active = null; return; }
    const id = tweetIdFor(trigger.group, trigger.article);
    active = id ? { ...trigger, id, at: Date.now() } : null;
    if (active) requestAnimationFrame(scanMenus);
  }, true);

  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const item = event.target instanceof Element ? event.target.closest(`[${ITEM}]`) : null;
    if (!item) return;
    event.preventDefault();
    event.stopPropagation();
    copyFromItem(item);
  }, true);

  new MutationObserver(mutations => {
    if (!active) return;
    if (mutations.some(mutation => [...mutation.addedNodes].some(node => node instanceof Element
      && (node.matches('[role="menu"], [role="menuitem"]') || node.querySelector('[role="menu"], [role="menuitem"]'))))) {
      scanMenus();
    }
  }).observe(document, { childList: true, subtree: true });

  window.addEventListener('message', event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.channel !== CHANNEL
      || data.type !== 'texts' || !Array.isArray(data.texts) || data.texts.length > 100) return;
    const now = Date.now();
    for (const raw of data.texts) {
      const record = accept(raw, now);
      if (!record || texts.get(record.id)?.observedAt > record.observedAt) continue;
      texts.delete(record.id);
      texts.set(record.id, record);
    }
    const working = globalThis.xpandmaxWorkingSet;
    if (working) working.trim(texts, working.posts);
    else while (texts.size > MAX_RECORDS) texts.delete(texts.keys().next().value);
  });

  window.xpandmaxShare = Object.freeze({ toMarkdown });
  window.postMessage({ channel: CHANNEL, type: 'ready' }, location.origin);
})();
