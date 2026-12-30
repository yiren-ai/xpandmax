(() => {
  'use strict';
  const i18n = globalThis.xpandmaxPageI18n || {
    english: () => false,
    t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match)),
    locale: () => 'zh-CN'
  };
  const tr = i18n.t;
  const CHANNEL = 'x-follower-count-v1';
  const AUTHOR = '[data-testid="User-Name"], [data-testid="UserName"]';
  const TTL = 30 * 60 * 1000;
  const BREAKOUT_MIN_VIEWS = 10000;
  const BREAKOUT_MAX_FOLLOWERS = 50000;
  const BREAKOUT_MIN_RATIO = 10;
  const SAVED_MIN_LIKES = 20;
  const SAVED_MIN_BOOKMARKS = 20;
  const SAVED_MIN_RATIO = 0.5;
  const RESERVED_HANDLES = new Set(['home', 'explore', 'notifications', 'messages', 'i', 'search', 'settings', 'compose', 'tos', 'privacy']);
  const defaults = { showTweetVelocity: true, velocityRisingThreshold: 1000, velocityViralThreshold: 10000 };
  let settings = { ...defaults };
  const powered = () => document.documentElement?.getAttribute('data-xfc-enabled') !== 'false';
  const changed = new Set();
  const tweets = new Map();
  // Keep only identifiers still in the previous render, never expired metrics.
  const expired = new Set();
  const followersByHandle = new Map();
  let scheduled = false;
  let paced = null;
  const validThresholds = value => Number.isFinite(value.velocityRisingThreshold)
    && value.velocityRisingThreshold > 0 && Number.isFinite(value.velocityViralThreshold)
    && value.velocityViralThreshold > value.velocityRisingThreshold;

  function configure(values) {
    settings = { ...settings, ...values };
    if (typeof settings.showTweetVelocity !== 'boolean') settings.showTweetVelocity = true;
    if (!validThresholds(settings)) {
      settings.velocityRisingThreshold = defaults.velocityRisingThreshold;
      settings.velocityViralThreshold = defaults.velocityViralThreshold;
    }
    schedule();
  }
  if (globalThis.chrome?.storage?.local) {
    chrome.storage.local.get(defaults, saved => {
      if (!chrome.runtime.lastError) configure(Object.fromEntries(Object.entries(saved).filter(([key]) => !changed.has(key))));
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      const values = {};
      for (const key of Object.keys(defaults)) if (Object.hasOwn(changes, key)) {
        changed.add(key); values[key] = changes[key].newValue ?? defaults[key];
      }
      configure(values);
    });
  }
  const number = value => value.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
  function compactCount(value) {
    if (i18n.english()) return i18n.compact(value);
    // Round before choosing a unit so values near a boundary stay readable.
    const rounded = Math.round(value);
    const unit = rounded >= 1e8 ? 1e8 : rounded >= 1e4 ? 1e4 : 1;
    return (rounded / unit).toLocaleString('zh-CN', { maximumFractionDigits: unit === 1 ? 0 : 1 })
      + (unit === 1e8 ? '亿' : unit === 1e4 ? '万' : '');
  }
  function pageTheme() {
    const rgb = getComputedStyle(document.body || document.documentElement).backgroundColor.match(/\d+/g);
    if (!rgb || rgb.length < 3) return 'light';
    return (Number(rgb[0]) * 299 + Number(rgb[1]) * 587 + Number(rgb[2]) * 114) / 1000 < 128 ? 'dark' : 'light';
  }
  function authorHandleFromNode(author) {
    for (const link of author.querySelectorAll('a[href]')) {
      try {
        const url = new URL(link.getAttribute('href'), location.href);
        if (url.origin !== location.origin) continue;
        const match = url.pathname.match(/^\/([a-zA-Z0-9_]{1,15})(?:\/status\/\d+)?\/?$/);
        if (match && !RESERVED_HANDLES.has(match[1].toLowerCase())) return match[1].toLowerCase();
      } catch { /* ignore invalid href */ }
    }
    const textMatch = author.textContent?.match(/@([a-zA-Z0-9_]{1,15})\b/);
    return textMatch ? textMatch[1].toLowerCase() : undefined;
  }
  function resolveFollowers(record, author, now) {
    if (Number.isSafeInteger(record.authorFollowers) && record.authorFollowers >= 0) return record.authorFollowers;
    const handle = record.authorHandle || authorHandleFromNode(author);
    if (!handle) return undefined;
    const cached = followersByHandle.get(handle);
    if (cached && now - cached.at < TTL) return cached.count;
    return undefined;
  }
  function buildSignals(record, followers) {
    const signals = [];
    if (Number.isSafeInteger(followers) && followers > 0 && followers <= BREAKOUT_MAX_FOLLOWERS
      && record.views >= BREAKOUT_MIN_VIEWS) {
      const ratio = record.views / followers;
      if (ratio >= BREAKOUT_MIN_RATIO) {
        signals.push({
          kind: 'breakout',
          text: tr('破圈 {n}x', { n: Math.round(ratio) }),
          title: tr('小号破圈：{views} 浏览 ÷ {followers} 粉丝 = {ratio}x', {
            views: number(record.views), followers: number(followers), ratio: ratio.toFixed(1)
          })
        });
      }
    }
    if (record.likes !== undefined && record.bookmarks !== undefined
      && record.likes >= SAVED_MIN_LIKES && record.bookmarks >= SAVED_MIN_BOOKMARKS) {
      const saveRatio = record.bookmarks / record.likes;
      if (saveRatio >= SAVED_MIN_RATIO) {
        const savePct = Math.round(saveRatio * 100);
        signals.push({
          kind: 'saved',
          text: tr('高收藏'),
          title: tr('高收藏：收藏 {bookmarks} / 点赞 {likes}（{pct}%）', {
            bookmarks: number(record.bookmarks), likes: number(record.likes), pct: savePct
          })
        });
      }
    }
    return signals;
  }
  function description(record, rate, followers) {
    const metric = (label, key) => tr('{label}：{value}', { label: tr(label), value: record[key] === undefined ? '—' : number(record[key]) });
    const complete = ['likes', 'reposts', 'replies', 'bookmarks'].every(key => record[key] !== undefined);
    let score = tr('—（互动字段不完整）');
    if (complete) {
      const ratio = (a, b) => b > 0 ? a / b : 0;
      const clamp = value => Math.min(1, Math.max(0, value));
      score = (40 * clamp(rate / 50000)
        + 25 * clamp(ratio(record.likes + record.reposts + record.replies + record.bookmarks, record.views) / 0.1)
        + 20 * clamp(ratio(record.reposts, record.likes) / 0.5)
        + 15 * clamp(ratio(record.bookmarks, record.likes) / 0.3)).toFixed(1) + '/100';
    }
    const lines = [metric('浏览', 'views'), metric('点赞', 'likes'), metric('转发', 'reposts'), metric('回复', 'replies'), metric('收藏', 'bookmarks'),
      tr('流速：{rate}/小时（发布以来平均，最短按 6 分钟）', { rate: number(rate) }), tr('爆帖指数：{score}', { score })];
    if (Number.isSafeInteger(followers) && followers > 0) {
      lines.push(tr('破圈倍数：{ratio}x（{followers} 粉丝）', { ratio: (record.views / followers).toFixed(1), followers: number(followers) }));
    }
    if (record.likes > 0 && record.bookmarks !== undefined) {
      lines.push(tr('收藏/点赞：{pct}%', { pct: Math.round((record.bookmarks / record.likes) * 100) }));
    }
    lines.push(tr('发布时间：{time}', { time: new Date(record.createdAt).toLocaleString(i18n.locale()) }));
    return lines.join('\n');
  }
  function linkedId(author) {
    const link = [...author.querySelectorAll('a[href]')].find(anchor => anchor.querySelector('time'));
    if (!link) return;
    try {
      const url = new URL(link.getAttribute('href'), location.href);
      if (url.origin === location.origin) return url.pathname.match(/^\/[a-zA-Z0-9_]{1,15}\/status\/(\d+)\/?$/)?.[1];
    } catch { /* Unknown page shape: show nothing. */ }
  }
  function baseId(author) {
    const direct = linkedId(author);
    if (direct) return direct;
    // Detail pages move the permalink timestamp below the body. Only the main
    // author of the article containing that exact permalink may use the route ID.
    const article = author.closest('article');
    const route = location.pathname.match(/^\/([a-zA-Z0-9_]{1,15})\/status\/(\d+)\/?$/);
    if (!route || !article || article.querySelector(AUTHOR) !== author) return;
    const profileMatches = [...author.querySelectorAll('a[href]')].some(link => {
      try {
        const url = new URL(link.getAttribute('href'), location.href);
        return url.origin === location.origin && url.pathname.toLowerCase().replace(/\/$/, '') === '/' + route[1].toLowerCase();
      } catch { return false; }
    });
    if (!profileMatches) return;
    // Edited posts link the detail timestamp to their edit history instead.
    const permalink = location.pathname.replace(/\/$/, '');
    const hasPermalink = [...article.querySelectorAll('a[href]')].some(link => {
      if (!link.querySelector('time') || link.closest('article') !== article) return false;
      try {
        const url = new URL(link.getAttribute('href'), location.href);
        const target = url.pathname.replace(/\/$/, '');
        return url.origin === location.origin && (target === permalink || target === `${permalink}/history`);
      } catch { return false; }
    });
    return hasPermalink ? route[2] : undefined;
  }
  function tweetId(author, fallback) {
    if (fallback?.header === author) return fallback.id;
    const direct = baseId(author);
    if (direct) return direct;
    // X quote cards have a time element but no status link. Resolve through
    // the enclosing tweet's explicit quoted ID, never by display name alone.
    const quote = author.closest('[role="link"]');
    const article = author.closest('article');
    if (!quote || !article || !article.contains(quote)) return;
    const outer = [...article.querySelectorAll(AUTHOR)]
      .find(row => !quote.contains(row) && row.closest('article') === article && baseId(row));
    const outerId = fallback?.id || (outer && baseId(outer));
    const quotedId = outerId && tweets.get(outerId)?.quotedId;
    const record = tweets.get(quotedId);
    const timestamp = Date.parse(author.querySelector('time')?.getAttribute('datetime'));
    if (record && timestamp === record.createdAt) return quotedId;
  }
  // Called only by the active popup. Never expose a post identifier.
  globalThis.xpandmaxMetricState = (header, fallback) => {
    const id = tweetId(header, fallback);
    const record = tweets.get(id);
    if (!id) return 'unknown';
    if (!record) return expired.has(id) ? 'expired' : 'waiting';
    if (Date.now() - record.observedAt >= TTL) return 'expired';
    return record.valid ? 'ready' : 'unavailable';
  };

  function findHandleRow(author) {
    if (getComputedStyle(author).flexDirection !== 'column') return null;
    const rows = [...author.children].filter(node =>
      !node.hasAttribute('data-xfc-velocity-group') && !node.hasAttribute('data-xfc-inline-profile'));
    if (rows.length < 2) return null;
    const row = rows.slice(1).find(node => /@[a-zA-Z0-9_]{1,15}\b/.test(nativeText(node)));
    if (!row) return null;
    const style = getComputedStyle(row);
    return style.display.includes('flex') && style.flexDirection.startsWith('row') ? row : null;
  }
  function nativeText(node) {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: child => child.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT
        : child.hasAttribute('data-xfc-velocity-group') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
    });
    let text = '';
    while (walker.nextNode()) text += walker.currentNode.data;
    return text;
  }
  // Rendering and the on-demand popup check must agree about X's own
  // counter, including the timestamp area outside the action bar.
  function viewTargets(article, id, fallback) {
    const targets = [];
    if (fallback?.nativeViews || article.querySelector(`a[href*="/status/${id}/analytics"]`)) {
      return { native: true, targets };
    }
    let native = false;
    const likes = [...article.querySelectorAll('[data-testid="like"], [data-testid="unlike"], [data-engagement-action="like"] button')];
    if (!likes.length && fallback) {
      for (const button of article.querySelectorAll('[role="group"] button[aria-label]')) {
        if (/(?:^|。)(?:喜欢|取消喜欢)$|(?:^|\. )(?:Like|Unlike)$/i.test(button.getAttribute('aria-label'))) likes.push(button);
      }
    }
    for (const like of likes) {
      const bar = globalThis.xpandmaxActionBar ? globalThis.xpandmaxActionBar(like) : like.parentElement.closest('[role="group"]');
      if (!bar || bar.closest('article') !== article || article.contains(like.closest('[role="link"]'))) continue;
      if (bar.querySelector('a[href*="/analytics"], [data-testid="viewCount"], [data-engagement-action="views"]')
        || [...bar.querySelectorAll('[data-engagement-action="generic"] button[aria-label]')]
          .some(node => /views?|查看|浏览|次观看/i.test(node.getAttribute('aria-label')) && /\d/.test(node.textContent))) {
        native = true;
      } else {
        targets.push({ bar, like });
      }
    }
    return { native, targets };
  }
  globalThis.xpandmaxHasNativeViews = (article, post) => viewTargets(article, post.id, post).native;

  function renderViews(author, record, theme, used, fallback) {
    const article = author.closest('article');
    if (fallback?.quote || !article || (fallback?.header || article.querySelector(AUTHOR)) !== author || article.contains(author.closest('[role="link"]'))) return;
    for (const {bar, like} of viewTargets(article, record.id, fallback).targets) {
      let anchor = like;
      while (anchor.parentElement !== bar) anchor = anchor.parentElement;
      // content.js owns the slot immediately after Like. Never compete for it.
      if (anchor.nextElementSibling?.hasAttribute('data-xfc-follow-slot')) anchor = anchor.nextElementSibling;
      let views = bar.querySelector(':scope > [data-xfc-views]');
      if (used.has(views)) continue;
      if (!views) {
        views = document.createElement('span');
        views.setAttribute('data-xfc-views', '');
        views.setAttribute('role', 'img');
      }
      if (views.previousElementSibling !== anchor) anchor.after(views);
      const text = compactCount(record.views);
      const title = tr('{label}：{value}', { label: tr('浏览'), value: number(record.views) });
      if (views.textContent !== text) views.textContent = text;
      if (views.title !== title) { views.title = title; views.setAttribute('aria-label', title); }
      if (views.dataset.xfcTheme !== theme) views.dataset.xfcTheme = theme;
      used.add(views);
    }
  }
  function render(frameTs) {
    scheduled = false;
    const now = Date.now();
    const previous = globalThis.xpandmaxWorkingSet?.posts;
    for (const id of expired) if (!previous?.has(id) || tweets.has(id)) expired.delete(id);
    for (const [id, record] of tweets) {
      if (now - record.observedAt < TTL) continue;
      if (record.valid && previous?.has(id) && expired.size < 5000) expired.add(id);
      tweets.delete(id);
    }
    for (const [handle, entry] of followersByHandle) if (now - entry.at >= TTL) followersByHandle.delete(handle);
    const used = new Set();
    const usedSignals = new Set();
    const usedGroups = new Set();
    const usedRows = new Set();
    const usedViews = new Set();
    // Phase 1 (Read): gather author layout & computed styles before writing DOM.
    const theme = pageTheme();
    const enabled = settings.showTweetVelocity && powered();
    const scope = enabled && globalThis.xpandmaxWindow?.(frameTs);
    const inferred = enabled && globalThis.xpandmaxFallbackAuthors?.(scope, frameTs);
    const working = globalThis.xpandmaxWorkingSet;
    working?.posts.clear();
    const authors = enabled ? [...document.querySelectorAll(AUTHOR)] : [];
    if (inferred) authors.push(...inferred.extra.keys());
    const entries = [];
    for (const author of authors) {
      try {
        if (scope && !scope.has(author.closest('article'))) continue;
        const fallback = inferred?.primary.get(author.closest('article'));
        const id = tweetId(author, fallback);
        if (id) working?.posts.add(id);
        const record = tweets.get(id);
        if (!record || !record.valid) continue;
        const handle = inferred?.extra.get(author);
        if (handle && record.authorHandle && record.authorHandle !== handle) continue;
        const followers = resolveFollowers(record, author, now);
        const time = author.querySelector('time');
        const webTime = fallback?.link && fallback.row.contains(fallback.link) ? fallback.link : null;
        const timestamp = webTime || time?.closest('a') || time?.parentElement;
        let placement = 'inline';
        let mountParent = null;
        let mountAfter = null;
        let handleRow = null;
        if (timestamp) {
          mountAfter = timestamp;
        } else {
          handleRow = findHandleRow(author);
          if (handleRow) {
            placement = 'detail-inline';
            mountParent = handleRow;
          } else {
            placement = getComputedStyle(author).flexDirection === 'column' ? 'stacked' : 'inline';
            mountParent = author;
          }
        }
        entries.push({ author, record, fallback, handle, followers, webTime, placement, mountParent, mountAfter, handleRow });
      } catch { /* A recycled or malformed row must not stop the next one. */ }
    }

    // Phase 2 (Write): mutate DOM without interleaved getComputedStyle calls.
    for (const { author, record, fallback, handle, followers, webTime, placement, mountParent, mountAfter, handleRow } of entries) {
      try {
        renderViews(author, record, theme, usedViews, fallback);
        if (handleRow) {
          if (!handleRow.hasAttribute('data-xfc-velocity-row')) handleRow.setAttribute('data-xfc-velocity-row', '');
          usedRows.add(handleRow);
        }
        let group = webTime ? webTime.nextElementSibling
          : [...author.querySelectorAll('[data-xfc-velocity-group]')].find(node =>
            handle ? !node.closest(AUTHOR) : node.closest(AUTHOR) === author);
        if (webTime && !group?.hasAttribute('data-xfc-velocity-group')) group = null;
        if (!group) {
          group = document.createElement('span');
          group.setAttribute('data-xfc-velocity-group', '');
        }
        if (group.dataset.xfcPlacement !== placement) group.dataset.xfcPlacement = placement;
        if (mountAfter) {
          if (group.previousElementSibling !== mountAfter) mountAfter.after(group);
        } else if (mountParent && group.parentElement !== mountParent) {
          const inlineProfile = [...mountParent.children].find(node => node.hasAttribute('data-xfc-inline-profile'));
          if (inlineProfile) inlineProfile.before(group);
          else mountParent.append(group);
        }
        usedGroups.add(group);

        let badge = [...group.children].find(node => node.hasAttribute('data-xfc-velocity'));
        if (!badge) {
          badge = document.createElement('span');
          badge.setAttribute('data-xfc-velocity', '');
          badge.tabIndex = 0;
          group.prepend(badge);
        }
        // Keep the rate tied to its view-count snapshot. DOM changes and cleanup
        // timers must not make an unchanged reading tick down on screen.
        const rate = record.views / Math.max((record.observedAt - record.createdAt) / 3600000, 0.1);
        const tier = rate >= settings.velocityViralThreshold ? 'viral' : rate >= settings.velocityRisingThreshold ? 'rising' : 'normal';
        const text = tr('{rate}/小时', { rate: compactCount(rate) });
        const title = description(record, rate, followers);
        if (badge.textContent !== text) badge.textContent = text;
        if (badge.title !== title) { badge.title = title; badge.setAttribute('aria-label', title); }
        if (badge.dataset.tier !== tier) badge.dataset.tier = tier;
        used.add(badge);

        let anchor = badge;
        for (const signal of buildSignals(record, followers)) {
          let tag = [...group.children].find(node => node.getAttribute('data-xfc-signal') === signal.kind);
          if (!tag) {
            tag = document.createElement('span');
            tag.setAttribute('data-xfc-signal', signal.kind);
            tag.tabIndex = 0;
          }
          if (tag.previousElementSibling !== anchor) anchor.after(tag);
          if (tag.textContent !== signal.text) tag.textContent = signal.text;
          if (tag.title !== signal.title) { tag.title = signal.title; tag.setAttribute('aria-label', signal.title); }
          if (tag.dataset.xfcTheme !== theme) tag.dataset.xfcTheme = theme;
          usedSignals.add(tag);
          anchor = tag;
        }
      } catch { /* A recycled or malformed row must not stop the next one. */ }
    }
    for (const node of document.querySelectorAll('[data-xfc-views]')) if (!usedViews.has(node)) node.remove();
    for (const badge of document.querySelectorAll('[data-xfc-velocity]')) if (!used.has(badge)) badge.remove();
    for (const tag of document.querySelectorAll('[data-xfc-signal]')) if (!usedSignals.has(tag)) tag.remove();
    for (const group of document.querySelectorAll('[data-xfc-velocity-group]')) if (!usedGroups.has(group)) group.remove();
    for (const row of document.querySelectorAll('[data-xfc-velocity-row]')) if (!usedRows.has(row)) row.removeAttribute('data-xfc-velocity-row');
  }
  function schedule(reactive) {
    if (paced) return paced(reactive);
    if (!scheduled) { scheduled = true; requestAnimationFrame(render); }
  }
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.channel !== CHANNEL) return;
    const now = Date.now();
    if (data.type === 'counts' && Array.isArray(data.users) && data.users.length <= 250) {
      let changedFollowers = false;
      for (const user of data.users) {
        if (!user || typeof user.handle !== 'string' || !/^[a-zA-Z0-9_]{1,15}$/.test(user.handle)) continue;
        if (!Number.isSafeInteger(user.count) || user.count < 0) continue;
        const handle = user.handle.toLowerCase();
        const at = user.observedAt?.count ?? now;
        if (!Number.isFinite(at) || at > now || now - at >= TTL) continue;
        const prev = followersByHandle.get(handle);
        if (prev && at < prev.at) continue;
        followersByHandle.delete(handle);
        followersByHandle.set(handle, { count: user.count, at });
        changedFollowers = true;
      }
      const working = globalThis.xpandmaxWorkingSet;
      if (working) working.trim(followersByHandle, working.users);
      else while (followersByHandle.size > 5000) followersByHandle.delete(followersByHandle.keys().next().value);
      if (changedFollowers) schedule();
      return;
    }
    if (data.type === 'tweets' && Array.isArray(data.tweets) && data.tweets.length <= 250) {
      for (const record of data.tweets) {
        if (!record || typeof record.id !== 'string' || !/^\d{1,25}$/.test(record.id)
          || !Number.isFinite(record.observedAt) || record.observedAt > now || now - record.observedAt >= TTL
          || (tweets.get(record.id)?.observedAt > record.observedAt)) continue;
        const quotedId = typeof record.quotedId === 'string' && /^\d{1,25}$/.test(record.quotedId) ? record.quotedId : undefined;
        if (record.valid === false) {
          tweets.delete(record.id);
          tweets.set(record.id, { id: record.id, valid: false, observedAt: record.observedAt, quotedId });
          continue;
        }
        if (record.valid !== true || !Number.isSafeInteger(record.views) || record.views < 0
          || !Number.isFinite(record.createdAt) || record.createdAt < 0 || record.createdAt > now) continue;
        const clean = { id: record.id, valid: true, views: record.views, createdAt: record.createdAt, observedAt: record.observedAt, quotedId };
        for (const key of ['likes', 'reposts', 'replies', 'bookmarks']) {
          if (Number.isSafeInteger(record[key]) && record[key] >= 0) clean[key] = record[key];
        }
        if (typeof record.authorHandle === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(record.authorHandle)) {
          clean.authorHandle = record.authorHandle.toLowerCase();
        }
        if (Number.isSafeInteger(record.authorFollowers) && record.authorFollowers >= 0) {
          clean.authorFollowers = record.authorFollowers;
        }
        tweets.delete(record.id); tweets.set(record.id, clean);
      }
      const working = globalThis.xpandmaxWorkingSet;
      if (working) working.trim(tweets, working.posts);
      else while (tweets.size > 5000) tweets.delete(tweets.keys().next().value);
      schedule();
    }
  });
  const relevant = mutations => mutations.some(mutation =>
    !mutation.target.parentElement?.closest('[data-xfc-preview]')
    && !mutation.target.closest?.('[data-xfc-preview]')
    && !mutation.target.closest?.('[data-xfc-special-modal-backdrop]')
    && !mutation.target.closest?.('[data-xfc-special-toast]')
  );
  const observer = new MutationObserver(changes => {
    if (changes.some(m => m.target === document.documentElement && m.attributeName === 'data-theme')) {
      schedule();
    } else if (relevant(changes)) {
      schedule(true);
    }
  });
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'id', 'data-href', 'data-engagement-action', 'data-testid', 'datetime', 'data-theme'] });
  paced = globalThis.xpandmaxPace?.(render, () => relevant(observer.takeRecords())) || null;
  window.addEventListener('popstate', schedule);
  window.addEventListener('xpandmax:power', schedule);
  window.addEventListener('scroll', () => { if (document.getElementsByTagName('article').length > 48) schedule(true); }, { capture: true, passive: true });
  setInterval(schedule, 30000);
  window.postMessage({ channel: CHANNEL, type: 'ready' }, location.origin);
  schedule();
})();
