(() => {
  'use strict';
  const rules = globalThis.xpandmaxFilterRules;
  if (!rules) return;
  const CHANNEL = 'x-follower-count-v1';
  const TTL = 30 * 60 * 1000;
  const FILTERED = 'data-xfc-filtered';
  const AUTHOR = '[data-testid="User-Name"], [data-testid="UserName"]';
  const RESERVED = new Set(['home', 'explore', 'notifications', 'messages', 'i', 'search', 'settings', 'compose', 'tos', 'privacy', 'hashtag', 'lists', 'bookmarks', 'communities', 'jobs', 'premium', 'login', 'logout', 'signup']);
  const defaults = { contentFilterEnabled: false, contentFilterKeywords: null, contentFilterAllowlist: [] };
  const profiles = new Map();
  let enabled = false;
  let compiled = rules.compile(rules.DEFAULT_KEYWORDS);
  let allowlist = new Set();
  let scheduled = false;
  let paced = null;
  let hasFiltered = false;
  const changedSinceLoad = new Set();
  const powered = () => document.documentElement?.getAttribute('data-xfc-enabled') !== 'false';

  function configure(key, value) {
    if (key === 'contentFilterEnabled') enabled = value === true;
    if (key === 'contentFilterKeywords') compiled = rules.compile(Array.isArray(value) ? value : rules.DEFAULT_KEYWORDS);
    if (key === 'contentFilterAllowlist') allowlist = new Set(rules.cleanHandles(value));
  }

  if (globalThis.chrome?.storage?.local) {
    chrome.storage.local.get(defaults, saved => {
      if (chrome.runtime.lastError) return;
      for (const key of Object.keys(defaults)) if (!changedSinceLoad.has(key)) configure(key, saved[key]);
      schedule();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      for (const key of Object.keys(defaults)) {
        if (!Object.hasOwn(changes, key)) continue;
        changedSinceLoad.add(key);
        configure(key, changes[key].newValue);
      }
      schedule();
    });
  }

  function schedule(reactive) {
    if (paced) return paced(reactive);
    if (!scheduled) { scheduled = true; requestAnimationFrame(render); }
  }

  function profile(handle) {
    const cached = profiles.get(handle);
    if (!cached) return {};
    const now = Date.now();
    const output = {};
    for (const [field, entry] of Object.entries(cached)) if (now - entry.at < TTL) output[field] = entry.value;
    return output;
  }

  const ownHandle = globalThis.xpandmaxOwnHandle || globalThis.xpandmaxViewerHandle || (() => '');

  function pageContext() {
    const parts = location.pathname.split('/').filter(Boolean);
    const first = /^[a-zA-Z0-9_]{1,15}$/.test(parts[0] || '') && !RESERVED.has(parts[0].toLowerCase()) ? parts[0].toLowerCase() : '';
    // 详情页不屏蔽正在看的作者（含其串推）；个人主页不屏蔽主页主人。
    if (first && parts[1] === 'status') return { exempt: first };
    if (first && parts.length <= 2) return { exempt: first };
    return { exempt: '' };
  }

  function insideQuote(node, article) {
    const quote = node.closest('[role="link"]');
    return Boolean(quote && quote !== article && article.contains(quote));
  }

  function articleInfo(article) {
    const own = node => !insideQuote(node, article);
    const header = [...article.querySelectorAll(AUTHOR)].find(own);
    let handle = '';
    for (const link of header?.querySelectorAll('a[href]') || []) {
      const match = link.getAttribute('href').match(/^\/([a-zA-Z0-9_]{1,15})$/);
      if (match) { handle = match[1].toLowerCase(); break; }
    }
    const body = [...article.querySelectorAll('[data-testid="tweetText"]')].find(own);
    return { handle, text: body?.textContent || '' };
  }

  function render() {
    scheduled = false;
    const live = new Set();
    if (enabled && powered() && compiled.length) {
      const own = ownHandle();
      const { exempt } = pageContext();
      for (const article of document.querySelectorAll('article')) {
        const post = globalThis.xpandmaxWebPost?.(article);
        if (post ? post.quote || !own : !article.matches('[data-testid="tweet"]')) continue;
        const info = post ? { handle: post.handle, text: post.body?.textContent || '' } : articleInfo(article);
        if (!info.handle || info.handle === own || info.handle === exempt || allowlist.has(info.handle)) continue;
        const record = profile(info.handle);
        if (record.following === true) continue;
        const hit = rules.match(info.text, compiled) || (typeof record.bio === 'string' && rules.match(record.bio, compiled));
        if (!hit) continue;
        if (!article.hasAttribute(FILTERED)) article.setAttribute(FILTERED, '');
        live.add(article);
      }
    }
    for (const article of document.querySelectorAll(`[${FILTERED}]`)) if (!live.has(article)) article.removeAttribute(FILTERED);
    hasFiltered = live.size > 0;
  }

  window.addEventListener('message', event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.channel !== CHANNEL
      || data.type !== 'counts' || !Array.isArray(data.users) || data.users.length > 250) return;
    const now = Date.now();
    let updated = false;
    for (const user of data.users) {
      if (!user || typeof user.handle !== 'string' || !/^[a-zA-Z0-9_]{1,15}$/.test(user.handle)) continue;
      const handle = user.handle.toLowerCase();
      const cached = profiles.get(handle) || {};
      for (const field of ['bio', 'following']) {
        const value = user[field];
        const valid = field === 'bio' ? typeof value === 'string' && value.length <= 2000 : typeof value === 'boolean';
        if (!valid) continue;
        const at = user.observedAt?.[field] ?? now;
        if (!Number.isFinite(at) || at > now || now - at >= TTL || (cached[field] && at < cached[field].at)) continue;
        cached[field] = { value, at };
        updated = true;
      }
      profiles.delete(handle);
      profiles.set(handle, cached);
    }
    const working = globalThis.xpandmaxWorkingSet;
    if (working) working.trim(profiles, working.users);
    else while (profiles.size > 5000) profiles.delete(profiles.keys().next().value);
    if (updated) schedule();
  });

  const watching = () => (enabled && powered()) || hasFiltered;
  const addedHasStaleFiltered = mutations => mutations.some(mutation => {
    for (const node of mutation.addedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (node.hasAttribute(FILTERED) || node.querySelector(`[${FILTERED}]`)) return true;
    }
    return false;
  });
  const observer = new MutationObserver(mutations => {
    if (watching()) {
      schedule(true);
    } else if (addedHasStaleFiltered(mutations)) {
      hasFiltered = true;
      schedule(true);
    }
  });
  observer.observe(document, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'id', 'data-href'] });
  paced = globalThis.xpandmaxPace?.(render, () => {
    const records = observer.takeRecords();
    return records.length > 0 && (watching() || addedHasStaleFiltered(records));
  }) || null;
  window.addEventListener('popstate', schedule);
  window.addEventListener('xpandmax:power', schedule);
  window.postMessage({ channel: CHANNEL, type: 'ready' }, location.origin);
  schedule();
})();
