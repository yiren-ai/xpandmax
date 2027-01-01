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
  const BADGE = 'data-xfc-badge';
  const FIELDS = [
    'userId', 'count', 'followingCount', 'createdAt',
    'bio', 'location', 'website', 'followedBy',
    'affiliate', 'category', 'pinnedTweetId', 'parodyLabel',
    'following', 'followRequestSent', 'followBlocked'
  ];
  const MIN_CREATED_AT = Date.UTC(2006, 0, 1);
  const counts = new Map();
  const promotedTweets = new Map();
  const TTL = 30 * 60 * 1000;
  let scheduled = false;
  let paced = null;
  let preview;
  let previewAnchor;
  let expandedProfile = null;
  let pendingUnfollowConfirm = null;

  function clearUnfollowConfirm(shouldSchedule = false) {
    if (!pendingUnfollowConfirm) return;
    clearTimeout(pendingUnfollowConfirm.timer);
    pendingUnfollowConfirm = null;
    if (shouldSchedule) schedule();
  }

  function armUnfollowConfirm(button, handle) {
    clearUnfollowConfirm(false);
    pendingUnfollowConfirm = {
      button,
      handle,
      timer: setTimeout(() => clearUnfollowConfirm(true), 4000)
    };
    schedule();
  }

  function profileData(handle) {
    const cached = counts.get(handle) || {};
    const now = Date.now();
    const profile = {};
    for (const field of FIELDS) {
      if (cached[field] && now - cached[field].at < TTL) profile[field] = cached[field].value;
    }
    return profile;
  }

  function pageTheme() {
    const color = getComputedStyle(document.body || document.documentElement).backgroundColor.match(/[\d.]+/g);
    return color && Number(color[0]) + Number(color[1]) + Number(color[2]) < 384
      && (color.length < 4 || Number(color[3]) > 0) ? 'dark' : 'light';
  }

  function aliasTheme() {
    const rootTheme = document.documentElement?.dataset?.theme;
    if (rootTheme === 'dim') return 'dim';
    if (rootTheme === 'dark') return 'dark';
    const color = getComputedStyle(document.body || document.documentElement).backgroundColor.match(/[\d.]+/g);
    if (!color || (color.length >= 4 && Number(color[3]) === 0)) return 'light';
    const sum = Number(color[0]) + Number(color[1]) + Number(color[2]);
    if (sum >= 384) return 'light';
    return sum >= 40 ? 'dim' : 'dark';
  }

  function formatCount(value) {
    if (i18n.english()) return i18n.compact(value);
    if (value >= 100000000) return `${Number((value / 100000000).toFixed(1))}亿`;
    if (value >= 10000) return `${Number((value / 10000).toFixed(1))}万`;
    return value.toLocaleString('zh-CN');
  }

  function formatJoined(createdAt, now) {
    if (!Number.isFinite(createdAt)) return null;
    const date = new Date(createdAt);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const days = Math.max(0, (now - createdAt) / 86400000);
    const startOfDay = value => new Date(value).setHours(0, 0, 0, 0);
    const calendarDays = Math.max(0, Math.round((startOfDay(now) - startOfDay(createdAt)) / 86400000));
    const fresh = calendarDays < 180;
    if (fresh) {
      const age = calendarDays < 1 ? tr('今天') : tr('{n}天', { n: calendarDays });
      return {
        short: calendarDays < 1 ? tr('新号 · 今天注册') : tr('新号 · {n}天', { n: calendarDays }),
        full: tr('{y}年{m}月{d}日加入（{age}）', {
          y: year, m: month, d: date.getDate(), age,
          date: date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
        }),
        fresh
      };
    }
    const totalMonths = Math.round(days / 30.4375);
    const years = Math.floor(totalMonths / 12);
    const restMonths = totalMonths % 12;
    const age = years
      ? (restMonths ? tr('{years}年{months}个月', { years, months: restMonths }) : tr('{years}年', { years }))
      : tr('{months}个月', { months: totalMonths });
    const monthLabel = date.toLocaleDateString('en-US', { year: 'numeric', month: 'short' });
    return { short: tr('{y}年', { y: year }), full: tr('{y}年{m}月加入（{age}）', { y: year, m: month, month: monthLabel, age }), fresh };
  }

  function formatParody(label) {
    const name = { Parody: '模仿号', Commentary: '评论号', Fan: '粉丝号' }[label];
    return name ? tr(name) : label;
  }

  function validWebsite(value) {
    if (!value || typeof value !== 'object') return false;
    if (typeof value.label !== 'string' || !value.label || value.label.length > 120) return false;
    if (typeof value.url !== 'string' || !value.url || value.url.length > 500) return false;
    try {
      const parsed = new URL(value.url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch { return false; }
  }

  function hidePreview() {
    previewAnchor?.removeAttribute('aria-describedby');
    previewAnchor = null;
    if (preview) preview.hidden = true;
  }

  function showPreview(anchor) {
    if (!anchor?.isConnected || !document.body) return hidePreview();
    if (previewAnchor !== anchor) hidePreview();
    if (!preview) {
      preview = document.createElement('div');
      preview.id = 'xpandmax-profile-preview';
      preview.setAttribute('data-xfc-preview', '');
      preview.setAttribute('role', 'tooltip');
      document.body.append(preview);
    }
    previewAnchor = anchor;
    const handle = anchor.dataset.xfcHandle;
    const profile = profileData(handle);
    const now = Date.now();
    preview.replaceChildren();
    const addLine = (tag, text, kind) => {
      const line = document.createElement(tag);
      line.textContent = text;
      line.dataset.xfcPreviewLine = kind;
      preview.append(line);
    };
    const relationLabel = profile.followedBy ? (profile.following ? tr('互关') : tr('关注了你')) : '';
    const heading = [
      `@${handle}`,
      relationLabel,
      profile.parodyLabel ? formatParody(profile.parodyLabel) : ''
    ].filter(Boolean).join(' · ');
    addLine('strong', heading, 'handle');
    const summary = [];
    if (profile.count !== undefined) summary.push(tr('{n} 位粉丝', { n: profile.count.toLocaleString('zh-CN') }));
    if (profile.followingCount !== undefined) summary.push(tr('{n} 关注', { n: profile.followingCount.toLocaleString('zh-CN') }));
    if (summary.length) addLine('div', summary.join(' · '), 'summary');
    const joined = formatJoined(profile.createdAt, now);
    if (joined) addLine('div', joined.full, 'meta');
    const rawBio = profile.bio?.trim();
    const translatedBio = rawBio && window.xpandmaxTranslations?.inspect?.(rawBio);
    const displayBio = translatedBio?.state === 'ready' ? translatedBio.text : rawBio;
    if (displayBio) addLine('p', displayBio, 'bio');
    if (profile.website) addLine('p', tr('官网：{site}', { site: profile.website.label }), 'website');
    const identity = [
      profile.affiliate ? tr('隶属 {org}', { org: profile.affiliate }) : '',
      profile.category || '',
      profile.location?.trim() || ''
    ].filter(Boolean);
    if (identity.length) addLine('p', identity.join(' · '), 'location');
    if (!displayBio && !identity.length && !profile.website && !joined) {
      addLine('p', profile.bio !== undefined && profile.location !== undefined
        ? tr('这个账号尚未填写简介和所在地。') : tr('页面尚未返回简介或所在地。'), 'empty');
    }
    // 跟随 X 当前的页面底色，不要求用户另外设置主题。
    preview.dataset.xfcTheme = pageTheme();
    preview.hidden = false;
    anchor.setAttribute('aria-describedby', preview.id);
    const rect = anchor.getBoundingClientRect();
    const margin = 10;
    const width = preview.offsetWidth;
    const height = preview.offsetHeight;
    preview.style.left = `${Math.max(margin, Math.min(rect.left, innerWidth - width - margin))}px`;
    const below = rect.bottom + 8;
    preview.style.top = `${Math.max(margin, below + height <= innerHeight - margin ? below : rect.top - height - 8)}px`;
  }

  function profileLink(cell) {
    // 优先头像对应的账号，避免把简介里提到的其他人误认成该行用户。
    const avatar = cell.querySelector('[data-testid^="UserAvatar-Container-"]');
    const avatarHandle = avatar?.getAttribute('data-testid').slice('UserAvatar-Container-'.length).toLowerCase();
    for (const link of cell.querySelectorAll('a[href]')) {
      let url;
      try { url = new URL(link.getAttribute('href'), location.href); }
      catch { continue; }
      const match = url.pathname.match(/^\/([a-zA-Z0-9_]{1,15})\/?$/);
      if (url.origin !== location.origin || !match || link.getAttribute('aria-hidden') === 'true') continue;
      const handle = match[1].toLowerCase();
      if (avatarHandle && handle !== avatarHandle) continue;
      if (!link.textContent.trim()) continue;
      return { link, handle };
    }
    return null;
  }

  // Match the two independent profile links in the name column. Only its
  // sibling action belongs to this account, never a button higher in the list.
  function modernAccountRows() {
    const targets = [];
    const followLabel = /^(?:follow(?:ing| back)?|unfollow|requested|关注|正在关注|回关|已关注|取消关注|已请求|追蹤|正在追蹤|跟隨|關注)$/i;
    for (const account of document.querySelectorAll('a[tabindex="-1"][href^="/"] > span[dir="ltr"]')) {
      const link = account.parentElement;
      const handle = link.pathname.match(/^\/([a-zA-Z0-9_]{1,15})$/)?.[1]?.toLowerCase();
      if (!handle || link.origin !== location.origin || account.textContent.trim().toLowerCase() !== '@' + handle) continue;
      const column = link.parentElement?.parentElement;
      const row = column?.parentElement;
      if (!row || row.closest('article, nav, header, [role="menu"], [role="dialog"], [role="tooltip"], [data-testid="UserCell"], [data-slot*="hover"], [data-slot*="popover"], [data-base-ui-portal]')) continue;
      const names = [...column.querySelectorAll(':scope > span > a[href]')].filter(a =>
        a !== link && a.origin === location.origin && a.pathname.toLowerCase() === '/' + handle && a.querySelector(':scope > div[dir="auto"]'));
      const buttons = row.querySelectorAll(':scope > span > button[data-slot="xds-button"]');
      if (names.length !== 1 || buttons.length !== 1) continue;
      const button = buttons[0];
      const known = followLabel.test(button.textContent.trim());
      // If the button names a target, require the whole account, even
      // when the short button text is familiar. RTL labels can end in @.
      const label = (button.getAttribute('aria-label') || '').replace(/[\u061c\u200e\u200f\u2066-\u2069]/g, '');
      const targetsInLabel = [...label.matchAll(/@(\w+)|(\w+)@/g)];
      if (targetsInLabel.length || !known) {
        if (targetsInLabel.length !== 1 || (targetsInLabel[0][1] || targetsInLabel[0][2]).toLowerCase() !== handle) continue;
      }
      targets.push({ root: row, anchor: link, handle, mode: 'after', modernAccount: true });
    }
    return targets;
  }

  function authorHeader(header) {
    const name = header.firstElementChild;
    if (!name) return null;
    // 仅看这个作者标题内的链接，不向外查找，避免引用帖认成外层作者。
    const profile = profileLink(header);
    if (profile) return { anchor: name, handle: profile.handle, mode: 'append' };
    // 引用帖中的名字不是链接；从标题的账号一栏读取完整 @handle。
    const handle = quoteHandle(header);
    return handle ? { anchor: name, handle, mode: 'append' } : null;
  }

  function quoteHandle(header) {
    const handles = new Set();
    for (const accountColumn of [...header.children].slice(1)) {
      if (accountColumn.hasAttribute('data-xfc-alias') || accountColumn.hasAttribute('data-xfc-inline-profile')) continue;
      for (const node of accountColumn.querySelectorAll('span, div')) {
        // 整页翻译可能给文本套多层 font。仍核对原账号栏的完整文本，避免截取局部提及。
        if (node.children.length && (node.firstElementChild.localName !== 'font' || node.querySelector(':not(font)'))) continue;
        const match = node.textContent.trim().match(/^@([a-zA-Z0-9_]{1,15})$/);
        if (match) handles.add(match[1].toLowerCase());
      }
    }
    if (handles.size !== 1) return null;
    return [...handles][0];
  }

  // X web uses an opaque React ID prefix, not the post ID. Pair fields in
  // the same article and verify the permalink against its author. In particular,
  // a nested embedded post must never supply the outer post's menu or ID.
  function webPost(article) {
    if (!article) return null;
    const own = node => node.closest('article') === article && !node.closest('[data-xfc-inline-profile], [id$="-text"]');
    const frame = article.closest('[role="link"][data-slot="embedded-tweet-frame"][data-href]');
    let headers = [...article.querySelectorAll('[id$="-author"]')].filter(own);
    // These overlays keep the focal post mounted. Quotes and edit history
    // are separate pages, even if they contain links to the same post.
    const detail = !headers.length && !frame && location.pathname.match(
      /^(\/\w{1,15}\/status\/\d{1,25})(?:\/(?:photo\/\d+|video\/\d+|analytics|people))?\/?$/i
    )?.[1].toLowerCase();
    // Focal posts and the nested article in an embedded card omit the IDs.
    if (!headers.length && (detail || frame)) {
      headers = [...article.querySelectorAll('[data-anchor-to-hovered-child]')].filter(own);
    }
    if (headers.length !== 1) return null;
    const header = headers[0];
    const prefix = header.id.endsWith('-author') && header.id.slice(0, -7);
    const field = suffix => {
      const node = prefix && document.getElementById(prefix + suffix);
      return node && node.closest('article') === article ? node : null;
    };
    const row = header.closest('[class*="@container/post"]');
    let time = field('-time');
    // A header may expose only a plain permalink. Never fall through to a
    // body mention, photo, action or embedded post, even during row reuse.
    if (!time && !detail && !frame && row && own(row)) {
      const links = [...row.querySelectorAll('a[href*="/status/"]')].filter(node =>
        own(node) && !node.closest('div[lang], [role="group"], [role="link"], [data-engagement-action]')
        && !node.id.endsWith('-time') && /^\/\w{1,15}\/status\/\d{1,25}\/?$/.test(node.pathname));
      if (links.length === 1) time = links[0];
    }
    const samePost = detail ? [...article.querySelectorAll('a[data-base-ui-tooltip-trigger][href]')]
      .filter(node => own(node) && node.origin === location.origin
        && node.pathname.replace(/\/(?:history\/?)?$/i, '').toLowerCase() === detail
        && !node.closest('div[lang]')) : [];
    const href = frame?.getAttribute('data-href') ?? (detail ? samePost[0]?.getAttribute('href')
      : time?.matches('a[href]') && own(time) && time.getAttribute('href'));
    if (!href) return null;
    let url;
    try { url = new URL(href, location.href); } catch { return null; }
    const match = url.pathname.match(/^\/(\w{1,15})\/status\/(\d{1,25})(?:\/history)?\/?$/);
    if (url.origin !== location.origin || !match) return null;
    const handle = match[1].toLowerCase();
    if (RESERVED_PROFILE_PATHS.has(handle)) return null;
    const profile = profileLink(header);
    if (profile && profile.handle !== handle) return null;
    if (!profile && !(frame && [...header.querySelectorAll('span,div')].some(
      node => node.textContent.trim().toLowerCase() === '@' + handle))) return null;
    if (detail && !row) return null;
    const container = detail || frame ? header.parentElement : row && own(row) ? row : header;
    if (container === article || !own(container)) return null;
    const link = time || (frame && container.querySelector('span[data-base-ui-tooltip-trigger]'));
    const body = field('-text') || (detail || frame ? [...article.querySelectorAll('div[lang]')].find(own) : null);
    const nativeViews = samePost.some(node => /views?|查看|浏览|次观看/i.test(node.textContent));
    const menus = frame ? [] : [...container.querySelectorAll('button')].filter(node =>
      own(node) && !node.closest('[role="group"], [data-engagement-action]') && (/^(?:More|更多|更多选项)$/i.test(node.getAttribute('aria-label'))
        || node.matches('[data-slot="xds-menu-trigger"][aria-haspopup="menu"]')));
    return { header, handle, id: match[2], row: container, link, body, nativeViews,
      quote: !!frame, caret: menus.length === 1 ? menus[0] : null };
  }
  globalThis.xpandmaxWebPost = webPost;

  const viewer = globalThis.xpandmaxOwnHandle || globalThis.xpandmaxViewerHandle || (() => '');

  // X can omit the author test ID. Require a timestamp permalink and a matching
  // profile link in the same post. Never infer an author from body mentions.
  function fallbackAuthors(scope) {
    const primary = new Map();
    const extra = new Map();
    for (const article of scope || document.querySelectorAll('article')) {
      try {
        const own = node => node.closest('article') === article
          && !article.contains(node.closest('[role="link"], [data-testid="tweetText"], [data-xfc-inline-profile]'));
        if ([...article.querySelectorAll(AUTHOR)].some(own)) continue;
        const post = webPost(article);
        if (post) {
          primary.set(article, post);
          extra.set(post.header, post.handle);
          continue;
        }
        const links = [...article.querySelectorAll('a[href*="/status/"] time')]
          .map(time => time.closest('a')).filter(link => own(link.parentElement));
        if (links.length !== 1) continue;
        const link = links[0];
        let url;
        try { url = new URL(link.getAttribute('href'), location.href); } catch { continue; }
        const match = url.pathname.match(/^\/([a-zA-Z0-9_]{1,15})\/status\/(\d{1,25})(?:\/history)?\/?$/);
        if (url.origin !== location.origin || !match) continue;
        const handle = match[1].toLowerCase();
        if (RESERVED_PROFILE_PATHS.has(handle)) continue;
        const boundary = '[data-testid="tweetText"], [role="group"], [data-testid="caret"], article';
        const isHeader = node => {
          if (!node || node === article || !article.contains(node) || !own(node) || node.querySelector(boundary)) return false;
          const profile = profileLink(node);
          return profile?.handle === handle && !profile.link.closest('[data-xfc-inline-profile]')
            && Boolean(profile.link.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING);
        };
        // Both timeline and detail articles normally reference the name row in
        // aria-labelledby. Detail pages put the timestamp below the post body.
        const detail = location.pathname.replace(/\/$/, '') === url.pathname.replace(/(?:\/history)?\/?$/, '');
        const labels = (article.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
        let header = labels.map(id => document.getElementById(id))
          .find(node => isHeader(node) && (node.contains(link) || (detail && !node.querySelector('time'))));
        if (!header) {
          // Without ARIA labels use only a compact ancestor of the timestamp.
          for (let node = link.parentElement; node && node !== article; node = node.parentElement) {
            if (node.querySelector(boundary)) break;
            if (isHeader(node)) { header = node; break; }
          }
        }
        if (header) {
          primary.set(article, { header, id: match[2] });
          extra.set(header, handle);
        }
      } catch { /* A recycled or malformed row must not stop the next one. */ }
    }
    // Linkless quote cards have a name column and an @handle + time column.
    // Stop at the quote boundary, never look in its outer post for an account.
    for (const time of document.querySelectorAll('article [role="link"] time[datetime]')) {
      if (scope && !scope.has(time.closest('article'))) continue;
      if (time.closest('a, [data-testid="tweetText"]') || time.closest(AUTHOR)) continue;
      const quote = time.closest('[role="link"]');
      if (!quote || !time.closest('article')?.contains(quote) || quote.querySelector(AUTHOR)
        || !Number.isFinite(Date.parse(time.dateTime))) continue;
      for (let node = time.parentElement; node && node !== quote; node = node.parentElement) {
        if (node.querySelector('[data-testid="tweetText"]')) break;
        const handleCol = [...node.children].slice(1).find(child => !child.hasAttribute('data-xfc-alias'));
        if (!handleCol?.contains(time) || !node.firstElementChild.textContent.trim()) continue;
        const handle = quoteHandle(node);
        if (handle) { extra.set(node, handle); break; }
      }
    }
    return { primary, extra };
  }
  // velocity.js runs in the same isolated world, independently of the profile toggle.
  globalThis.xpandmaxFallbackAuthors = fallbackAuthors;

  function visibleUnread() {
    if (/^\(\d+\+?\)\s+/.test(document.title)) return 1;
    const scopes = 'nav a:is([href="/notifications"],[href="/messages"],[href="/i/chat"],[href="/i/calls"],[href="/calls"]), ' +
      'button[data-slot="xds-dock-launcher"], [data-testid="chat-drawer-main"], [data-testid="DMDrawerHeader"], ' +
      '[data-testid="AppTabBar_Notifications_Link"], [data-testid="AppTabBar_DirectMessage_Link"], [data-testid="AppTabBar_Calls_Link"]';
    for (const scope of document.querySelectorAll(scopes)) {
      for (const node of scope.querySelectorAll('span, [aria-live="polite"], [aria-label]')) {
        if (!node.getClientRects().length || getComputedStyle(node).visibility === 'hidden') continue;
        if (/^\d+\+?$/.test(node.getAttribute('aria-label') || '') || (!node.childElementCount && /^\d+\+?$/.test(node.textContent.trim()))) return 1;
      }
    }
    return 0;
  }

  let unreadableAt = 0;
  // This walk is demand-driven. Only aggregate counts leave the isolated world.
  globalThis.xpandmaxPageHealth = () => {
    const result = { posts: 0, recognized: 0, authors: 0, rates: 0, missingViews: 0, stars: 0, dismiss: 0,
      accounts: 0, accountCounts: 0, expiredAuthors: 0, expiredRates: 0, visibleUnread: visibleUnread(),
      authorData: 0, rateData: 0, unavailable: 0, unreadable: 0, loading: Number(document.readyState !== 'complete') };
    const expiredCount = handle => Date.now() - counts.get(handle)?.count?.at >= TTL;
    const nearby = row => {
      const box = row.getBoundingClientRect();
      return box.height && box.bottom >= -innerHeight && box.top <= innerHeight * 2;
    };
    const near = new Set();
    for (const row of document.querySelectorAll('article')) {
      if (row.closest('[data-slot="embedded-tweet-frame"], [data-testid="placementTracking"], [data-testid="twitterArticleReadView"]')) continue;
      if (row.closest('li[data-key^="promoted-"]')) continue;
      if (nearby(row)) near.add(row);
    }
    const inferred = fallbackAuthors(near);
    for (const row of near) {
      result.posts++;
      try {
        const post = inferred.primary.get(row);
        const header = post?.header || row.querySelector(AUTHOR);
        if (!header) continue;
        const handle = inferred.extra.get(header) || authorHeader(header)?.handle;
        const metric = globalThis.xpandmaxMetricState?.(header, post);
        if (!handle || !metric || metric === 'unknown') continue;
        result.recognized++;
        if (expiredCount(handle)) result.expiredAuthors++;
        if (metric === 'expired') result.expiredRates++;
        const has = selector => [...row.querySelectorAll(selector)].some(node =>
          node.closest('article') === row && !row.contains(node.closest('[role="link"]')) && node.getClientRects().length);
        const data = profileData(handle);
        if (data.count !== undefined || data.bio || data.createdAt) result.authorData++;
        if (metric === 'ready') result.rateData++;
        if (metric === 'unavailable') result.unavailable++;
        if (has('[data-xfc-layout="card"] [data-xfc-state="ready"]')) result.authors++;
        if (has('[data-xfc-velocity]')) {
          result.rates++;
          if (post?.row && !post.quote && !has('[data-xfc-views]')
            && globalThis.xpandmaxHasNativeViews?.(row, post) === false) result.missingViews++;
        }
        if (has('[data-xfc-special-follow]')) result.stars++;
        if (has('[data-xfc-not-interested]')) result.dismiss++;
      } catch { /* Leave this row unrecognized. */ }
    }
    // Account-only pages have no post velocity. Do not let sidebar
    // recommendations mask an unrecognized home timeline.
    if (!result.posts) {
      const accounts = modernAccountRows();
      for (const cell of document.querySelectorAll('[data-testid="UserCell"]')) {
        const profile = profileLink(cell);
        if (profile) accounts.push({ root: cell, handle: profile.handle });
      }
      for (const { root, handle } of accounts) {
        if (!nearby(root)) continue;
        result.accounts++;
        if (expiredCount(handle)) result.expiredAuthors++;
        if (root.querySelector('[data-xfc-badge][data-xfc-state="ready"]')?.getClientRects().length) result.accountCounts++;
      }
    }
    result.unreadable = Number(unreadableAt > 0 && Date.now() - unreadableAt < 30000 && !result.rateData);
    return result;
  };

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function part(parent, attribute, tag = 'span') {
    let node = [...parent.children].find(child => child.hasAttribute(attribute));
    if (!node) {
      node = document.createElement(tag);
      node.setAttribute(attribute, '');
      parent.append(node);
    }
    return node;
  }

  function setOptionalPart(parent, attribute, text, tag = 'span') {
    if (!text) {
      parent.querySelector(`[${attribute}]`)?.remove();
      return null;
    }
    const node = part(parent, attribute, tag);
    setText(node, text);
    return node;
  }

  function syncLink(parent, attribute, label, href, title) {
    if (!label || !href) {
      parent.querySelector(`[${attribute}]`)?.remove();
      return null;
    }
    const link = part(parent, attribute, 'a');
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (title) link.title = title;
    setText(link, label);
    return link;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    chevron: ['M3.5 5.25L7 8.75L10.5 5.25'],
    calendar: ['M3 4.5h8a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1Z', 'M4.75 2.75v2', 'M9.25 2.75v2', 'M2 7h10'],
    org: ['M2.5 11.25h9', 'M3.5 11.25V3.5a.75.75 0 0 1 .75-.75h5.5a.75.75 0 0 1 .75.75v7.75', 'M5.75 5.25h.5', 'M7.75 5.25h.5', 'M5.75 7.5h.5', 'M7.75 7.5h.5'],
    tag: ['M2.75 7.25V3.5a.75.75 0 0 1 .75-.75h3.75l4.25 4.25a.75.75 0 0 1 0 1.06l-3.44 3.44a.75.75 0 0 1-1.06 0L2.75 7.25Z', 'M5.25 5.25h.01'],
    pin: ['M7 11.75s4-3.15 4-6.25a4 4 0 1 0-8 0c0 3.1 4 6.25 4 6.25Z', 'M7 7a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z'],
    shield: ['M7 2.25l4.25 1.75v3.1c0 2.55-1.8 4.45-4.25 5.15-2.45-.7-4.25-2.6-4.25-5.15V4L7 2.25Z'],
    link: ['M5.75 8.25l2.5-2.5', 'M4.5 9.5a2.12 2.12 0 0 1 0-3l1.25-1.25a2.12 2.12 0 0 1 3 0', 'M9.5 4.5a2.12 2.12 0 0 1 0 3L8.25 8.75a2.12 2.12 0 0 1-3 0'],
    bookmark: ['M4 2.75h6a.75.75 0 0 1 .75.75v8.25L7 9.5l-3.75 2.25V3.5A.75.75 0 0 1 4 2.75Z'],
    userPlus: {
      viewBox: '0 0 24 24',
      strokeWidth: '1.9',
      paths: [
        'M10.5 3.7a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7Z',
        'M4.2 19.7c.4-3.25 2.9-5.45 6.3-5.45c1.05 0 2.02.22 2.85.62',
        'M18.2 14.6v5.2',
        'M15.6 17.2h5.2'
      ]
    },
    userCheck: {
      viewBox: '0 0 24 24',
      strokeWidth: '1.9',
      paths: [
        'M10.5 3.7a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7Z',
        'M4.2 19.7c.4-3.25 2.9-5.45 6.3-5.45c1.05 0 2.02.22 2.85.62',
        'M15.3 17.4l1.9 1.9 3.7-3.9'
      ]
    },
    userMinus: {
      viewBox: '0 0 24 24',
      strokeWidth: '1.9',
      paths: [
        'M10.5 3.7a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7Z',
        'M4.2 19.7c.4-3.25 2.9-5.45 6.3-5.45c1.05 0 2.02.22 2.85.62',
        'M15.6 17.2h5.2'
      ]
    },
    block: {
      viewBox: '0 0 24 24',
      strokeWidth: '1.9',
      paths: [
        'M12 3.75a8.25 8.25 0 1 0 0 16.5a8.25 8.25 0 1 0 0-16.5Z',
        'M6.2 6.2l11.6 11.6'
      ]
    },
    close: {
      viewBox: '0 0 24 24',
      strokeWidth: '2',
      paths: ['M18 6L6 18', 'M6 6l12 12']
    },
    star: {
      viewBox: '0 0 24 24',
      strokeWidth: '1.9',
      paths: ['M12 2.9l2.75 5.57 6.15.9-4.45 4.34 1.05 6.13L12 16.95l-5.5 2.89 1.05-6.13-4.45-4.34 6.15-.9L12 2.9Z']
    },
    starFilled: {
      viewBox: '0 0 24 24',
      strokeWidth: '1.5',
      fill: 'currentColor',
      paths: ['M12 2.9l2.75 5.57 6.15.9-4.45 4.34 1.05 6.13L12 16.95l-5.5 2.89 1.05-6.13-4.45-4.34 6.15-.9L12 2.9Z']
    }
  };

  function syncIcon(parent, name, size = 13) {
    let svg = [...parent.children].find(child => child.hasAttribute('data-xfc-icon'));
    if (svg && svg.getAttribute('data-xfc-icon') !== name) {
      svg.remove();
      svg = null;
    }
    if (!svg) {
      const spec = ICONS[name];
      const paths = Array.isArray(spec) ? spec : spec?.paths || [];
      const viewBox = Array.isArray(spec) ? '0 0 14 14' : spec?.viewBox || '0 0 14 14';
      const strokeWidth = Array.isArray(spec) ? '1.45' : spec?.strokeWidth || '1.45';
      const fill = Array.isArray(spec) ? 'none' : spec?.fill || 'none';
      svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('data-xfc-icon', name);
      svg.setAttribute('viewBox', viewBox);
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('fill', fill);
      svg.setAttribute('aria-hidden', 'true');
      for (const d of paths) {
        const stroke = document.createElementNS(SVG_NS, 'path');
        stroke.setAttribute('d', d);
        stroke.setAttribute('stroke', 'currentColor');
        stroke.setAttribute('stroke-width', strokeWidth);
        stroke.setAttribute('stroke-linecap', 'round');
        stroke.setAttribute('stroke-linejoin', 'round');
        svg.append(stroke);
      }
      parent.prepend(svg);
    }
    return svg;
  }

  function syncFollowIcon(iconWrap, defaultName, hoverName = null, size = 18.75) {
    for (const child of [...iconWrap.children]) {
      if (child.hasAttribute('data-xfc-icon')) child.remove();
    }
    const defaultSlot = part(iconWrap, 'data-xfc-follow-icon-default');
    syncIcon(defaultSlot, defaultName, size);
    if (hoverName) {
      const hoverSlot = part(iconWrap, 'data-xfc-follow-icon-hover');
      syncIcon(hoverSlot, hoverName, size);
    } else {
      iconWrap.querySelector('[data-xfc-follow-icon-hover]')?.remove();
    }
  }

  function resolveFollowPresentation(record, followState, button, handle) {
    const rawStatus = followState?.status || '';
    const isConfirming = record.following === true
      && pendingUnfollowConfirm?.button === button
      && pendingUnfollowConfirm.handle === handle;
    if (rawStatus === 'pending') {
      return { mode: 'follow', state: 'pending', label: tr('关注中…'), disabled: true, defaultIcon: 'userPlus', hoverIcon: null, ariaLabel: tr('关注中… @{h}', { h: handle }), title: tr('关注中…') };
    }
    if (rawStatus === 'unfollowing') {
      return { mode: 'unfollow', state: 'unfollowing', label: tr('取关中…'), disabled: true, defaultIcon: 'userMinus', hoverIcon: null, ariaLabel: tr('取关中… @{h}', { h: handle }), title: tr('正在取消关注…') };
    }
    if (rawStatus === 'requested') {
      return { mode: 'follow', state: 'requested', label: tr('已请求'), disabled: true, defaultIcon: 'userCheck', hoverIcon: null, ariaLabel: tr('已请求 @{h}', { h: handle }), title: tr('已发送关注请求') };
    }
    if (rawStatus === 'error') {
      return { mode: 'follow', state: 'error', label: tr('重试关注'), disabled: false, defaultIcon: 'userPlus', hoverIcon: null, ariaLabel: tr('重试关注 @{h}', { h: handle }), title: followState.message || tr('重试关注 @{h}', { h: handle }) };
    }
    if (rawStatus === 'unfollow-error' && record.following === true) {
      return { mode: 'unfollow', state: 'unfollow-error', label: tr('重试取关'), disabled: false, defaultIcon: 'userMinus', hoverIcon: null, ariaLabel: tr('重试取关 @{h}', { h: handle }), title: followState.message || tr('重试取消关注 @{h}', { h: handle }) };
    }
    if (rawStatus === 'unfollowed') {
      if (record.following === false) {
        return { mode: 'follow', state: 'unfollowed', label: tr('关注'), disabled: false, defaultIcon: 'userPlus', hoverIcon: null, ariaLabel: tr('关注 @{h}', { h: handle }), title: tr('已取消关注，点击可重新关注 @{h}', { h: handle }) };
      }
      return { mode: 'follow', state: 'unfollowed-stale', label: tr('已取关'), disabled: true, defaultIcon: 'userPlus', hoverIcon: null, ariaLabel: tr('已取关 @{h}', { h: handle }), title: tr('已取消关注 @{h}', { h: handle }) };
    }
    if (rawStatus === 'success') {
      if (record.following === true) {
        if (isConfirming) {
          return { mode: 'unfollow', state: 'confirm', label: tr('确认取关'), disabled: false, defaultIcon: 'userMinus', hoverIcon: null, ariaLabel: tr('确认取消关注 @{h}', { h: handle }), title: tr('再次点击确认取消关注 @{h}', { h: handle }) };
        }
        return { mode: 'unfollow', state: 'success', label: tr('已关注'), disabled: false, defaultIcon: 'userCheck', hoverIcon: 'userMinus', ariaLabel: tr('已关注 @{h}', { h: handle }), title: tr('已关注 @{h}（点击可取消关注）', { h: handle }) };
      }
      return { mode: 'unfollow', state: 'success', label: tr('已关注'), disabled: true, defaultIcon: 'userCheck', hoverIcon: null, ariaLabel: tr('已关注 @{h}', { h: handle }), title: tr('已关注 @{h}', { h: handle }) };
    }
    if (record.following === true) {
      if (isConfirming) {
        return { mode: 'unfollow', state: 'confirm', label: tr('确认取关'), disabled: false, defaultIcon: 'userMinus', hoverIcon: null, ariaLabel: tr('确认取消关注 @{h}', { h: handle }), title: tr('再次点击确认取消关注 @{h}', { h: handle }) };
      }
      return { mode: 'unfollow', state: 'following', label: tr('取消关注'), disabled: false, defaultIcon: 'userCheck', hoverIcon: 'userMinus', ariaLabel: tr('取消关注 @{h}', { h: handle }), title: tr('取消关注 @{h}', { h: handle }) };
    }
    return { mode: 'follow', state: 'idle', label: tr('关注'), disabled: false, defaultIcon: 'userPlus', hoverIcon: null, ariaLabel: tr('关注 @{h}', { h: handle }), title: tr('关注 @{h}', { h: handle }) };
  }

  function syncIconPart(parent, attribute, text, iconName, tag = 'span') {
    if (!text) {
      parent.querySelector(`[${attribute}]`)?.remove();
      return null;
    }
    const node = part(parent, attribute, tag);
    syncIcon(node, iconName, 12);
    setText(part(node, 'data-xfc-chip-text'), text);
    return node;
  }

  function syncIconLink(parent, attribute, label, href, title, iconName) {
    if (!label || !href) {
      parent.querySelector(`[${attribute}]`)?.remove();
      return null;
    }
    const link = part(parent, attribute, 'a');
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (title) link.title = title;
    syncIcon(link, iconName, 12);
    setText(part(link, 'data-xfc-link-text'), label);
    return link;
  }

  function resolveInlineHost(header, article, isQuote) {
    if (!article) return header;
    const inferred = !header.matches(AUTHOR);
    const headersIn = node => node.querySelectorAll(AUTHOR).length + (inferred && node.contains(header) ? 1 : 0);
    if (!isQuote) {
      let node = header.parentElement;
      while (node && node !== article) {
        if (node.querySelector('[data-testid="caret"]') && !node.querySelector('[data-testid="tweetText"]') && headersIn(node) === 1) {
          const wrapper = node.parentElement;
          if (wrapper && wrapper !== article && !wrapper.querySelector('[data-testid="tweetText"]') && headersIn(wrapper) === 1) {
            return wrapper;
          }
          return node;
        }
        node = node.parentElement;
      }
      return header;
    }
    const quoteBox = header.closest('[role="link"]');
    if (!quoteBox || !article.contains(quoteBox)) return header;
    let best = header;
    let node = header.parentElement;
    while (node && node !== quoteBox) {
      if (node.parentElement === quoteBox || node.querySelector('[data-testid="tweetText"]') || headersIn(node) > 1) break;
      best = node;
      node = node.parentElement;
    }
    return best;
  }

  function owningTweetArticle(node) {
    let article = node?.closest?.('article') || null;
    while (article?.getAttribute('data-testid') === 'twitterArticleReadView') {
      const parent = article.parentElement?.closest('article');
      if (!parent) break;
      article = parent;
    }
    return article;
  }

  function findLikeSlots(article) {
    const likes = [...article.querySelectorAll('[data-testid="like"], [data-testid="unlike"], [data-engagement-action="like"] button')];
    const seen = new Set();
    const slots = [];
    for (const button of likes) {
      if (owningTweetArticle(button) !== article) continue;
      const quote = button.closest('[role="link"]');
      if (quote && article.contains(quote)) continue;
      const richText = button.closest('[data-testid="twitterArticleRichTextView"], [data-testid="longformRichTextComponent"]');
      if (richText && article.contains(richText)) continue;
      const group = globalThis.xpandmaxActionBar ? globalThis.xpandmaxActionBar(button) : button.closest('[role="group"]');
      if (!group || !article.contains(group) || seen.has(group)) continue;
      let slot = button.parentElement;
      while (slot && slot.parentElement !== group) {
        slot = slot.parentElement;
      }
      if (slot && slot.parentElement === group) {
        seen.add(group);
        slots.push({ group, after: slot });
      }
    }
    return slots;
  }

  function renderDossier(body, profile, record, location, now) {
    const dossier = part(body, 'data-xfc-dossier', 'div');
    const joined = formatJoined(record.createdAt, now);
    const hasFacts = record.count !== undefined || record.followingCount !== undefined || Boolean(joined);
    if (!hasFacts) {
      dossier.querySelector('[data-xfc-dossier-facts]')?.remove();
    } else {
      const factsRow = part(dossier, 'data-xfc-dossier-facts', 'div');
      factsRow.dataset.xfcDossierRow = 'facts';
      if (record.count !== undefined) {
        const node = part(factsRow, 'data-xfc-fact-followers');
        setText(part(node, 'data-xfc-fact-num', 'strong'), record.count.toLocaleString('zh-CN'));
        setText(part(node, 'data-xfc-fact-label'), tr(' 粉丝', { n: record.count }));
      } else factsRow.querySelector('[data-xfc-fact-followers]')?.remove();
      if (record.followingCount !== undefined) {
        const node = part(factsRow, 'data-xfc-fact-following');
        setText(part(node, 'data-xfc-fact-num', 'strong'), record.followingCount.toLocaleString('zh-CN'));
        setText(part(node, 'data-xfc-fact-label'), tr(' 关注'));
      } else factsRow.querySelector('[data-xfc-fact-following]')?.remove();
      if (joined) {
        syncIconPart(factsRow, 'data-xfc-fact-joined', joined.full, 'calendar');
      } else {
        factsRow.querySelector('[data-xfc-fact-joined]')?.remove();
      }
    }

    const hasIdentity = Boolean(location || record.affiliate || record.category || record.parodyLabel);
    if (!hasIdentity) dossier.querySelector('[data-xfc-dossier-identity]')?.remove();
    else {
      const identityRow = part(dossier, 'data-xfc-dossier-identity', 'div');
      identityRow.dataset.xfcDossierRow = 'identity';
      syncIconPart(identityRow, 'data-xfc-inline-affiliate', record.affiliate ? tr('隶属 {org}', { org: record.affiliate }) : '', 'org');
      syncIconPart(identityRow, 'data-xfc-inline-category', record.category || '', 'tag');
      syncIconPart(identityRow, 'data-xfc-inline-parody', record.parodyLabel ? formatParody(record.parodyLabel) : '', 'shield');
      syncIconPart(identityRow, 'data-xfc-inline-location', location ? location.replace(/\r\n?/g, '\n') : '', 'pin');
    }

    const hasLinks = Boolean(record.website || record.pinnedTweetId);
    if (!hasLinks) dossier.querySelector('[data-xfc-dossier-links]')?.remove();
    else {
      const linksRow = part(dossier, 'data-xfc-dossier-links', 'div');
      linksRow.dataset.xfcDossierRow = 'links';
      syncIconLink(linksRow, 'data-xfc-dossier-website', record.website ? record.website.label : '', record.website?.url, record.website?.url, 'link');
      syncIconLink(
        linksRow,
        'data-xfc-dossier-pinned',
        record.pinnedTweetId ? tr('查看置顶帖') : '',
        record.pinnedTweetId ? `https://x.com/${encodeURIComponent(profile.handle)}/status/${record.pinnedTweetId}` : '',
        tr('打开 @{h} 的置顶帖', { h: profile.handle }),
        'bookmark'
      );
    }
    dossier.hidden = dossier.children.length === 0;
  }

  // Small timelines already have all their cards. Only an untranslated bio
  // crossing the preload boundary can change them on a scroll alone.
  let windowed = false;
  const deferredBios = [];
  const nearViewport = node => {
    const rect = node.getBoundingClientRect();
    return rect.bottom >= 0 && rect.top < innerHeight + 300;
  };

  function nodeContainsHandle(node, handle) {
    if (!node || !handle) return false;
    const target = '@' + handle.toLowerCase();
    if (node.textContent.trim().toLowerCase() === target) return true;
    return [...node.querySelectorAll('span, div, a')].some(el => {
      if (el.closest('[data-xfc-alias], [data-xfc-inline-profile]')) return false;
      return !el.children.length && el.textContent.trim().toLowerCase() === target;
    });
  }

  function findHandleElement(root, handle) {
    if (!root || !handle) return null;
    const target = '@' + handle.toLowerCase();
    const skip = '[data-xfc-alias], [data-xfc-inline-profile]';
    const matches = [];
    const visit = node => {
      if (node.nodeType !== Node.ELEMENT_NODE || node.matches(skip)) return;
      const text = node.textContent.trim().toLowerCase();
      if (text !== target && !text.includes(target)) return;
      let childMatched = false;
      for (const child of node.children) {
        if (child.matches(skip)) continue;
        const childText = child.textContent.trim().toLowerCase();
        if (childText === target || childText.includes(target)) {
          visit(child);
          childMatched = true;
        }
      }
      if (!childMatched && text === target) matches.push(node);
    };
    visit(root);
    return matches.length ? matches[matches.length - 1] : null;
  }

  function nodeHasPrecedingContent(target) {
    for (let cur = target.previousSibling; cur; cur = cur.previousSibling) {
      if (cur.nodeType === Node.TEXT_NODE) {
        if (cur.textContent.trim()) return true;
        continue;
      }
      if (cur.nodeType !== Node.ELEMENT_NODE) continue;
      if (cur.matches('[data-xfc-alias], [data-xfc-inline-profile]')) continue;
      if (cur.textContent.trim()) return true;
      if (cur.matches('svg, img') || cur.querySelector('svg, img')) return true;
    }
    return false;
  }

  function resolveAliasLabelMount(header, handle) {
    if (!header) return null;
    const handleEl = findHandleElement(header, handle);
    if (header.tagName === 'A' && header.parentElement && !handleEl) {
      return { parent: header.parentElement, after: header, markRow: true };
    }
    if (handleEl && handleEl !== header) {
      // Walk up from the exact @handle node and stop at the first ancestor
      // that has display name / badge content before the handle column.
      let node = handleEl;
      while (node && node !== header) {
        const parent = node.parentElement;
        if (!parent) break;
        if (nodeHasPrecedingContent(node)) {
          return { parent, after: null, before: node, markRow: true };
        }
        node = parent;
      }
    }
    // No @handle column with preceding name/badge: append at the end, never before the name.
    return { parent: header, after: null, before: null, markRow: true };
  }

  function findProfileHero(handle) {
    const excluded = 'article, aside, nav, [role="dialog"], [role="alertdialog"], [data-testid="UserCell"], [role="link"]';
    const hasHandle = container => [...container.querySelectorAll('span, div')].some(node => {
      if (node.closest('[data-xfc-profile-alias], [data-xfc-alias]')) return false;
      if (node.children.length) return false;
      return node.textContent.trim().toLowerCase() === '@' + handle;
    });
    const classic = [...document.querySelectorAll('[data-testid="primaryColumn"] [data-testid="UserName"]')]
      .filter(node => !node.closest(excluded) && hasHandle(node));
    if (classic.length === 1) {
      const root = classic[0];
      const nameRow = root.firstElementChild;
      return { root, nameRow, anchor: root, kind: 'classic' };
    }
    const headings = [...document.querySelectorAll('main h1')].filter(h1 => !h1.closest(excluded));
    for (const h1 of headings) {
      const section = h1.closest('section') || h1.parentElement?.parentElement;
      if (!section || section.closest(excluded)) continue;
      if (!hasHandle(section)) continue;
      const hasFollowers = [...section.querySelectorAll('a[href$="/followers"], a[href$="/verified_followers"]')]
        .some(a => a.origin === location.origin && a.pathname.split('/')[1]?.toLowerCase() === handle);
      const hasActions = Boolean(section.querySelector('[data-testid="userActions"], button[data-slot="xds-menu-trigger"][aria-haspopup="menu"]'));
      if (hasFollowers || hasActions || section.querySelector('h1')) {
        return { root: h1.parentElement, nameRow: h1, anchor: h1.parentElement, kind: 'web' };
      }
    }
    return null;
  }

  function cleanTextWithoutBadges(node) {
    if (!node) return '';
    const clone = node.cloneNode(true);
    clone.querySelectorAll('[data-xfc-alias], [data-xfc-badge], [data-xfc-list-meta], [data-xfc-profile-alias], svg, [aria-hidden="true"]').forEach(el => el.remove());
    return clone.textContent.replace(/\s+/g, ' ').trim();
  }

  function findProfileStickyHeading(heroNameText) {
    const scope = document.querySelector('[data-testid="primaryColumn"], main') || document;
    const backs = [...scope.querySelectorAll('[data-testid="app-bar-back"], button[aria-label="Back"], button[aria-label="返回"], button[aria-label="戻る"], a[aria-label="Back"], a[aria-label="返回"]')]
      .filter(el => !el.closest('article, [data-testid="UserName"], [role="dialog"], [role="alertdialog"]'));
    const normalizedHero = (heroNameText || '').replace(/\s+/g, ' ').trim().toLowerCase();
    for (const back of backs) {
      let bar = back.parentElement;
      while (bar && bar !== scope && bar !== document.body) {
        if (bar.querySelector('article, [data-testid="UserName"], h1')) break;
        const headings = [...bar.querySelectorAll('h2[role="heading"], h2, [role="heading"]')]
          .filter(el => !el.closest('article, [data-testid="UserName"], button, a'));
        let match = headings.find(h => {
          const text = cleanTextWithoutBadges(h).toLowerCase();
          return text && (!normalizedHero || text === normalizedHero || text.startsWith(normalizedHero));
        }) || null;
        if (!match && normalizedHero) {
          const candidates = [...bar.querySelectorAll('div, span')]
            .filter(el => !el.closest('button, a, [data-xfc-alias]') && cleanTextWithoutBadges(el).toLowerCase() === normalizedHero);
          if (candidates.length) {
            // Pick the innermost element with exact name text, then climb past verified badge siblings.
            match = candidates[candidates.length - 1];
            while (match.parentElement && match.parentElement !== bar) {
              const parent = match.parentElement;
              if (parent.contains(back) || parent.querySelector('button, a')) break;
              const parentText = cleanTextWithoutBadges(parent).toLowerCase();
              if (parentText !== normalizedHero) break;
              match = parent;
            }
          }
        }
        if (match) return match;
        bar = bar.parentElement;
      }
    }
    return null;
  }

  function renderProfileAlias(enabled, currentAliasTheme, aliases, aliasViewer, resolveViewerId, currentId, liveAliasHosts, liveAliasRows, liveProfileBars, liveProfileNameRows) {
    if (!enabled || !aliases) return;
    const profileHandle = currentProfilePageHandle();
    if (!profileHandle) return;
    const visibleViewer = aliasViewer?.handle;
    const viewerId = aliasViewer?.id;
    const record = profileData(profileHandle);
    const aliasAvailable = profileHandle !== visibleViewer && !(viewerId && viewerId === record.userId);
    if (!aliasAvailable) return;
    const hero = findProfileHero(profileHandle);
    if (!hero) return;
    const aliasKey = aliases.key(viewerId, record.userId);
    const currentKey = () => {
      if (!hero.root.isConnected || currentProfilePageHandle() !== profileHandle
          || document.documentElement.getAttribute('data-xfc-show-author-profile') === 'false') return null;
      return aliases.key(globalThis.xpandmaxAliasViewer?.(resolveViewerId)?.id, currentId(profileHandle));
    };

    const nameContainer = hero.nameRow;
    const rawNameSource = hero.kind === 'classic'
      ? ([...nameContainer?.children || []].find(c => !c.hasAttribute('data-xfc-alias') && !c.hasAttribute('data-xfc-badge') && !c.hasAttribute('data-xfc-list-meta') && !c.hasAttribute('data-xfc-profile-alias')) || nameContainer)
      : nameContainer;
    const heroNameText = cleanTextWithoutBadges(rawNameSource);

    // Always place [data-xfc-profile-alias] AFTER display name AND verified/official badges.
    const barParent = hero.kind === 'classic' ? (nameContainer || hero.root) : hero.root;
    let bar = [...barParent.children].find(child => child.hasAttribute('data-xfc-profile-alias')) || null;
    const handleSibling = hero.kind === 'web'
      ? [...barParent.children].find(child => !child.hasAttribute('data-xfc-profile-alias')
          && child !== nameContainer && !child.contains(nameContainer) && nodeContainsHandle(child, profileHandle))
      : null;
    if (!bar) {
      bar = document.createElement('div');
      bar.setAttribute('data-xfc-profile-alias', '');
    }
    if (handleSibling) {
      if (bar.parentElement !== barParent || bar.nextElementSibling !== handleSibling) {
        barParent.insertBefore(bar, handleSibling);
      }
    } else {
      if (bar.parentElement !== barParent || bar.nextElementSibling !== null) {
        barParent.append(bar);
      }
      if (!handleSibling) {
        barParent.setAttribute('data-xfc-profile-alias-row', '');
        liveProfileNameRows.add(barParent);
      }
    }
    bar.dataset.xfcTheme = themeForAlias(currentAliasTheme);
    bar.dataset.xfcHandle = profileHandle;
    liveProfileBars.add(bar);

    if (aliasKey && aliases.has(aliasKey)) {
      const labelSlot = part(bar, 'data-xfc-profile-alias-label-slot', 'span');
      aliases.mount(labelSlot, 'label', aliasKey, profileHandle, currentKey, liveAliasHosts,
        { theme: currentAliasTheme });
    } else {
      bar.querySelector('[data-xfc-profile-alias-label-slot]')?.remove();
    }

    if (aliasKey && aliases.has(aliasKey)) {
      const sticky = findProfileStickyHeading(heroNameText);
      if (sticky) {
        sticky.setAttribute('data-xfc-alias-row', '');
        liveAliasRows.add(sticky);
        aliases.mount(sticky, 'sticky-label', aliasKey, profileHandle, currentKey, liveAliasHosts,
          { theme: currentAliasTheme });
      }
    }

    let aliasHint = '';
    if (!aliasKey) {
      if (!aliasViewer) aliasHint = tr('私人备注：请在 X 导航中确认当前登录账号。');
      else if (!viewerId) aliasHint = tr('私人备注：请在本标签页打开自己的 X 主页，再返回这条帖子。');
      else aliasHint = tr('私人备注：等待作者的账号 ID，请打开该作者主页后再试。');
    }
    setOptionalPart(bar, 'data-xfc-alias-hint', aliasHint, 'div');
    if (aliasKey) {
      const editorSlot = part(bar, 'data-xfc-profile-alias-editor-slot', 'span');
      aliases.mount(editorSlot, 'profile-editor', aliasKey, profileHandle, currentKey, liveAliasHosts,
        { theme: currentAliasTheme });
    } else {
      bar.querySelector('[data-xfc-profile-alias-editor-slot]')?.remove();
    }
  }

  function themeForAlias(t) {
    return t === 'light' ? 'light' : 'dark';
  }

  function render() {
    scheduled = false;
    const enabled = document.documentElement?.getAttribute('data-xfc-show-author-profile') !== 'false';
    const showBio = document.documentElement?.getAttribute('data-xfc-show-author-bio') !== 'false';
    const theme = pageTheme();
    const now = Date.now();
    const targets = [];
    const scope = globalThis.xpandmaxWindow?.();
    windowed = Boolean(scope);
    deferredBios.length = 0;
    const inferred = fallbackAuthors(scope);
    const working = globalThis.xpandmaxWorkingSet;
    working?.users.clear();
    if (enabled) {
      targets.push(...modernAccountRows());
      for (const cell of document.querySelectorAll('[data-testid="UserCell"]')) {
        const profile = profileLink(cell);
        if (profile) targets.push({ root: cell, anchor: profile.link, handle: profile.handle, mode: 'after' });
      }
      for (const header of document.querySelectorAll(AUTHOR)) {
        if (scope && header.closest('article') && !scope.has(header.closest('article'))) continue;
        if (header.closest('[data-testid="UserCell"]')) continue;
        const profile = authorHeader(header);
        if (profile) targets.push({ root: header, ...profile });
      }
      for (const [header, handle] of inferred.extra) {
        targets.push({ root: header, handle, mode: 'append' });
      }
    }
    const liveBadges = new Set();
    const liveListMeta = new Set();
    const liveProfiles = new Set();
    const liveHosts = new Set();
    const liveRows = new Set();
    const liveFollows = new Set();
    const liveFollowSlots = new Set();
    const ownHandle = viewer();
    const aliases = globalThis.xpandmaxAliases;
    const currentAliasTheme = aliasTheme();
    const currentId = handle => profileData(handle).userId;
    const resolveViewerId = handle => {
      const live = currentId(handle);
      if (live === '') return '';
      if (live) return live;
      return aliases?.cachedViewerId?.(handle) || '';
    };
    const aliasViewer = aliases && globalThis.xpandmaxAliasViewer?.(resolveViewerId);
    const visibleViewer = aliasViewer?.handle;
    if (visibleViewer) working?.users.add(visibleViewer);
    const viewerId = aliasViewer?.id;
    if (aliases && visibleViewer && viewerId) {
      const liveViewerId = currentId(visibleViewer);
      if (liveViewerId === viewerId || liveViewerId === undefined) {
        aliases.rememberViewer?.(visibleViewer, viewerId);
      }
    }
    const liveAliasHosts = new Set();
    const liveAliasRows = new Set();
    const liveProfileBars = new Set();
    const liveProfileNameRows = new Set();
    for (const profile of targets) {
      try {
        working?.users.add(profile.handle);
        const record = profileData(profile.handle);
        const known = record.count !== undefined;
        const bio = record.bio?.trim();
        const location = record.location?.trim();
        const joined = formatJoined(record.createdAt, now);
        const aliasKey = aliases?.key(viewerId, record.userId);
        const aliasAvailable = aliases && profile.handle !== visibleViewer && !(viewerId && viewerId === record.userId);
        const hasAnyData = Boolean(
          known || bio || location || record.followingCount !== undefined || joined
          || record.website || record.followedBy || record.affiliate || record.category
          || record.pinnedTweetId || record.parodyLabel
        );
        const inline = profile.mode === 'append' && !!profile.root.closest('article');
        if (inline) {
          if (!hasAnyData && !(aliasAvailable && record.userId)) continue;
          const article = profile.root.closest('article');
          const post = inferred.primary.get(article);
          const isQuote = post?.quote || Boolean(profile.root.closest('[role="link"]') && article?.contains(profile.root.closest('[role="link"]')));
          const row = post?.header === profile.root && post.row;
          const host = row ? row.parentElement : resolveInlineHost(profile.root, article, isQuote);
          const details = part(host, 'data-xfc-inline-profile', 'div');
          if (row && row.nextElementSibling !== details) row.after(details);
          if (details.dataset.xfcHandle !== profile.handle) {
            if (expandedProfile === details) expandedProfile = null;
            delete details.dataset.xfcShowOriginal;
          }
          details.dataset.xfcHandle = profile.handle;
          details.dataset.xfcTheme = theme;
          details.dataset.xfcLayout = isQuote ? 'quote' : 'card';

          const hasDetails = Boolean(
            aliasAvailable || bio || location || record.website || joined
            || record.followingCount !== undefined || record.affiliate || record.category
            || record.pinnedTweetId || record.parodyLabel
          );
          if (!hasDetails && expandedProfile === details) expandedProfile = null;
          const open = expandedProfile === details;
          details.dataset.xfcOpen = String(open);
          // 关闭信息流简介时，只有展开档案才请求翻译，避免为看不到的简介消耗翻译额度。
          const translations = window.xpandmaxTranslations;
          let translation = bio && translations?.inspect(bio);
          if (!translation && bio && (showBio || open) && translations?.accepts(bio)) {
            if (nearViewport(details)) translation = translations.request(bio);
            else if (!windowed) deferredBios.push(details);
          }
          const translated = translation?.state === 'ready';
          const displayedBio = translated && details.dataset.xfcShowOriginal !== 'true' ? translation.text : bio;

          const inlineRow = part(details, 'data-xfc-inline-row', 'div');
          const countToggle = part(inlineRow, 'data-xfc-count-toggle', 'button');
          countToggle.setAttribute('data-xfc-toggle', '');
          countToggle.type = 'button';
          countToggle.disabled = !hasDetails;
          countToggle.setAttribute('aria-expanded', String(open));

          const badge = part(countToggle, BADGE);
          badge.dataset.xfcHandle = profile.handle;
          badge.dataset.xfcState = known ? 'ready' : 'pending';
          badge.dataset.xfcTheme = theme;
          setText(part(badge, 'data-xfc-count'), known ? formatCount(record.count) : '—');
          setText(part(badge, 'data-xfc-count-label'), tr('粉丝', { n: record.count }));
          badge.title = known ? tr('{n} 位粉丝', { n: record.count.toLocaleString('zh-CN') }) : tr('粉丝数暂缺');
          liveBadges.add(badge);

          if (!isQuote && record.followingCount !== undefined) {
            const followingNode = part(countToggle, 'data-xfc-following-count');
            setText(part(followingNode, 'data-xfc-following-num'), formatCount(record.followingCount));
            setText(part(followingNode, 'data-xfc-following-label'), tr(' 关注'));
          } else {
            countToggle.querySelector('[data-xfc-following-count]')?.remove();
          }
          const joinedNode = setOptionalPart(countToggle, 'data-xfc-joined', joined ? joined.short : '');
          if (joinedNode) {
            if (joined.fresh) joinedNode.dataset.xfcFresh = 'true';
            else delete joinedNode.dataset.xfcFresh;
            joinedNode.title = joined.full;
          }
          setOptionalPart(countToggle, 'data-xfc-location-inline', !isQuote && location ? location : '');
          const relationNode = setOptionalPart(
            countToggle,
            'data-xfc-relation',
            record.followedBy ? (record.following ? tr('互关') : tr('关注了你')) : ''
          );
          if (relationNode) relationNode.dataset.xfcRelationKind = record.following ? 'mutual' : 'follows';
          setOptionalPart(countToggle, 'data-xfc-parody', !isQuote && record.parodyLabel ? formatParody(record.parodyLabel) : '');
          const showSpecialPill = !isQuote
            && window.xpandmaxSpecialFollow?.isFeatureEnabled?.()
            && window.xpandmaxSpecialFollow?.isMember?.(profile.handle)
            && !window.xpandmaxSpecialFollow?.isViewingBoundListTimeline?.();
          setOptionalPart(countToggle, 'data-xfc-special-pill', showSpecialPill ? tr('★ 特别关注') : '');

          const primaryHeader = post?.row ? post.header : article.querySelector(AUTHOR);
          const followState = window.xpandmaxFollow?.state(profile.handle);
          const isPrimaryAuthor = !isQuote && primaryHeader === profile.root;
          const canManageFollow = isPrimaryAuthor && !!primaryArticleCaret(article, post)
            && (!post?.row || (ownHandle && !promotedTweets.has(post.id)))
            && profile.handle !== ownHandle && !record.followBlocked
            && ((record.following === false && !record.followRequestSent) || record.following === true || !!followState);
          let inlineFollow = null;
          if (isPrimaryAuthor) {
            const likeSlots = canManageFollow ? findLikeSlots(article) : [];
            const ownedFollows = [...article.querySelectorAll('[data-xfc-follow]')].filter(node => {
              if (owningTweetArticle(node) !== article) return false;
              const quote = node.closest('[role="link"]');
              return !quote || !article.contains(quote);
            });
            if (!canManageFollow) {
              for (const button of ownedFollows) button.remove();
            } else {
              const configureFollow = button => {
                const ui = resolveFollowPresentation(record, followState, button, profile.handle);
                button.type = 'button';
                button.dataset.xfcHandle = profile.handle;
                button.dataset.xfcTheme = theme;
                button.dataset.xfcFollowMode = ui.mode;
                button.dataset.xfcFollowState = ui.state;
                button.disabled = ui.disabled;
                button.setAttribute('aria-label', ui.ariaLabel);
                button.title = ui.title;
                return ui;
              };
              if (likeSlots.length) {
                const reusable = ownedFollows.filter(node => !node.closest('[data-xfc-follow-slot]'));
                for (const likeSlot of likeSlots) {
                  let slot = [...likeSlot.group.children].find(child => child.hasAttribute('data-xfc-follow-slot'));
                  if (!slot) {
                    slot = document.createElement('div');
                    slot.setAttribute('data-xfc-follow-slot', '');
                  }
                  if (slot.parentElement !== likeSlot.group || slot.previousElementSibling !== likeSlot.after) {
                    likeSlot.after.insertAdjacentElement('afterend', slot);
                  }
                  let button = [...slot.children].find(child => child.hasAttribute('data-xfc-follow')) || reusable.shift() || null;
                  if (!button) {
                    button = document.createElement('button');
                    button.setAttribute('data-xfc-follow', '');
                  }
                  const ui = configureFollow(button);
                  button.dataset.xfcPlacement = 'actionbar';
                  const iconWrap = part(button, 'data-xfc-follow-icon');
                  iconWrap.setAttribute('aria-hidden', 'true');
                  syncFollowIcon(iconWrap, ui.defaultIcon, ui.hoverIcon, 18.75);
                  setText(part(button, 'data-xfc-follow-label'), ui.label);
                  if (button.parentElement !== slot) slot.append(button);
                  liveFollowSlots.add(slot);
                  liveFollows.add(button);
                }
              } else {
                let button = ownedFollows.find(node => node.parentElement === inlineRow) || ownedFollows[0] || null;
                if (!button) {
                  button = document.createElement('button');
                  button.setAttribute('data-xfc-follow', '');
                }
                const ui = configureFollow(button);
                button.dataset.xfcPlacement = 'inline';
                button.querySelector('[data-xfc-follow-icon]')?.remove();
                setText(part(button, 'data-xfc-follow-label'), ui.label);
                if (button.parentElement !== inlineRow) inlineRow.append(button);
                inlineFollow = button;
                liveFollows.add(button);
              }
            }
          }

          if (isQuote) {
            inlineRow.querySelector('[data-xfc-expand-toggle]')?.remove();
            details.querySelector('[data-xfc-bio-row]')?.remove();
            const toggle = part(inlineRow, 'data-xfc-summary-toggle', 'button');
            toggle.setAttribute('data-xfc-toggle', '');
            toggle.type = 'button';
            toggle.disabled = !hasDetails;
            toggle.setAttribute('aria-expanded', String(open));
            const summary = part(toggle, 'data-xfc-summary');
            setText(summary, (displayedBio || '').replace(/\s+/g, ' '));
            summary.hidden = open || !displayedBio || !showBio;
            const closeLabel = part(toggle, 'data-xfc-close-label');
            setText(closeLabel, tr('收起'));
            closeLabel.hidden = !open;
            const chevron = part(toggle, 'data-xfc-chevron');
            syncIcon(chevron, 'chevron', 13);
            chevron.setAttribute('aria-hidden', 'true');
            chevron.hidden = !hasDetails;
          } else {
            inlineRow.querySelector('[data-xfc-summary-toggle]')?.remove();
            const expandToggle = part(inlineRow, 'data-xfc-expand-toggle', 'button');
            expandToggle.setAttribute('data-xfc-toggle', '');
            expandToggle.type = 'button';
            expandToggle.hidden = !hasDetails;
            expandToggle.disabled = !hasDetails;
            expandToggle.setAttribute('aria-expanded', String(open));
            expandToggle.setAttribute('aria-label', open ? tr('收起作者档案') : tr('展开作者档案'));
            const closeLabel = part(expandToggle, 'data-xfc-close-label');
            setText(closeLabel, tr('收起'));
            closeLabel.hidden = !open;
            const chevron = part(expandToggle, 'data-xfc-chevron');
            syncIcon(chevron, 'chevron', 13);
            chevron.setAttribute('aria-hidden', 'true');
            if (inlineFollow && inlineFollow.parentElement === inlineRow && inlineFollow.nextElementSibling !== expandToggle) {
              inlineRow.insertBefore(inlineFollow, expandToggle);
            }

            const bioRow = part(details, 'data-xfc-bio-row', 'div');
            const hasBioRowContent = Boolean(displayedBio || record.website);
            bioRow.hidden = open || !hasBioRowContent || !showBio;
            const summaryToggle = part(bioRow, 'data-xfc-summary-toggle', 'button');
            summaryToggle.setAttribute('data-xfc-toggle', '');
            summaryToggle.type = 'button';
            summaryToggle.disabled = !hasDetails;
            summaryToggle.hidden = !displayedBio;
            summaryToggle.setAttribute('aria-expanded', String(open));
            const summary = part(summaryToggle, 'data-xfc-summary');
            setText(summary, (displayedBio || '').replace(/\s+/g, ' '));
            summary.hidden = open || !displayedBio;
            syncLink(bioRow, 'data-xfc-website', record.website ? record.website.label : '', record.website?.url, record.website?.url);
          }

          const body = part(details, 'data-xfc-expanded', 'div');
          body.hidden = !open;
          setOptionalPart(body, 'data-xfc-inline-bio', displayedBio ? displayedBio.replace(/\r\n?/g, '\n') : '', 'div');
          let control = body.querySelector('[data-xfc-translation]');
          const action = translated ? 'toggle' : ['activate', 'failed'].includes(translation?.state) ? 'enable' : null;
          if (!action) control?.remove();
          else {
            control = control || part(body, 'data-xfc-translation', 'button');
            control.type = 'button';
            control.dataset.xfcAction = action;
            setText(control, action === 'toggle' ? (details.dataset.xfcShowOriginal === 'true' ? tr('查看中文') : tr('查看原文'))
              : translation.state === 'failed' ? tr('重试中文翻译') : tr('启用中文翻译'));
            control.title = action === 'enable' ? (translation.error || tr('本地翻译首次使用可能需要下载语言包；可在插件设置中选择翻译方式')) : '';
          }
          if (translated) details.setAttribute('data-xfc-translated', '');
          else details.removeAttribute('data-xfc-translated');
          if (['queued', 'translating'].includes(translation?.state)) setText(part(body, 'data-xfc-translation-status'), tr('正在翻译…'));
          else if (translation?.state === 'failed' && translation.error) setText(part(body, 'data-xfc-translation-status'), translation.error);
          else body.querySelector('[data-xfc-translation-status]')?.remove();
          renderDossier(body, profile, record, location, now);
          let aliasHint = '';
          if (open && aliasAvailable && !aliasKey) {
            if (!aliasViewer) aliasHint = tr('私人备注：请在 X 导航中确认当前登录账号。');
            else if (!viewerId) aliasHint = tr('私人备注：请在本标签页打开自己的 X 主页，再返回这条帖子。');
            else aliasHint = tr('私人备注：等待作者的账号 ID，请打开该作者主页后再试。');
          }
          setOptionalPart(body, 'data-xfc-alias-hint', aliasHint, 'div');
          if (aliasKey) {
            const currentKey = () => {
              if (!profile.root.isConnected || !details.isConnected || details.dataset.xfcHandle !== profile.handle
                  || document.documentElement.getAttribute('data-xfc-show-author-profile') === 'false') return null;
              const actual = profile.root.matches(AUTHOR) ? authorHeader(profile.root)?.handle
                : fallbackAuthors(new Set([article])).extra.get(profile.root);
              if (actual !== profile.handle) return null;
              return aliases.key(globalThis.xpandmaxAliasViewer?.(resolveViewerId)?.id, currentId(actual));
            };
            const labelMount = resolveAliasLabelMount(profile.root, profile.handle);
            if (labelMount && aliases.has?.(aliasKey)) {
              if (labelMount.markRow) {
                labelMount.parent.setAttribute('data-xfc-alias-row', '');
                liveAliasRows.add(labelMount.parent);
              }
              aliases.mount(labelMount.parent, 'label', aliasKey, profile.handle, currentKey, liveAliasHosts,
                { theme: currentAliasTheme, after: labelMount.after, before: labelMount.before });
            }
            if (open) aliases.mount(body, 'editor', aliasKey, profile.handle, currentKey, liveAliasHosts,
              { theme: currentAliasTheme });
          }
          if (body.previousElementSibling !== (isQuote ? inlineRow : details.querySelector('[data-xfc-bio-row]'))) {
            details.append(body);
          }
          const hostFlex = host !== profile.root && getComputedStyle(host).display.includes('flex') && !getComputedStyle(host).flexDirection.startsWith('column');
          host.setAttribute('data-xfc-inline-host', host === profile.root || hostFlex ? 'header' : 'wrapper');
          liveHosts.add(host);
          liveProfiles.add(details);
        } else {
          const row = profile.mode === 'after' ? profile.anchor.parentElement : profile.anchor;
          let badge = null;
          if (known || !profile.modernAccount) {
            badge = [...row.children].find(child => child.hasAttribute(BADGE));
            if (badge && badge.dataset.xfcHandle !== profile.handle) { badge.remove(); badge = null; }
            if (!badge) {
              badge = document.createElement('span');
              badge.setAttribute(BADGE, '');
              badge.tabIndex = 0;
              if (profile.mode === 'after') profile.anchor.insertAdjacentElement('afterend', badge);
              else profile.anchor.append(badge);
            }
            badge.dataset.xfcHandle = profile.handle;
            badge.dataset.xfcTheme = theme;
            badge.dataset.xfcState = known ? 'ready' : 'pending';
            setText(badge, known ? tr('粉丝 {n}', { n: formatCount(record.count) }) : tr('粉丝 —'));
            liveBadges.add(badge);
          }
          const listMetaParts = [];
          if (joined) listMetaParts.push(joined.short);
          if (record.followedBy) listMetaParts.push(record.following ? tr('互关') : tr('关注了你'));
          let listMeta = [...row.children].find(child => child.hasAttribute('data-xfc-list-meta'));
          if (listMetaParts.length && profile.mode === 'after') {
            if (!listMeta) {
              listMeta = document.createElement('span');
              listMeta.setAttribute('data-xfc-list-meta', '');
              (badge || profile.anchor).insertAdjacentElement('afterend', listMeta);
            }
            listMeta.dataset.xfcTheme = theme;
            setText(listMeta, listMetaParts.join(' · '));
            liveListMeta.add(listMeta);
          } else if (listMeta) {
            listMeta.remove();
          }
          if (badge || listMetaParts.length) {
            row.setAttribute('data-xfc-name-row', '');
            liveRows.add(row);
          }
        }
      } catch { /* A recycled or malformed row must not stop the next one. */ }
    }
    renderProfileAlias(enabled, currentAliasTheme, aliases, aliasViewer, resolveViewerId, currentId, liveAliasHosts, liveAliasRows, liveProfileBars, liveProfileNameRows);
    aliases?.prune(liveAliasHosts);
    document.querySelectorAll('[data-xfc-alias-row]').forEach(node => { if (!liveAliasRows.has(node)) node.removeAttribute('data-xfc-alias-row'); });
    document.querySelectorAll('[data-xfc-profile-alias-row]').forEach(node => { if (!liveProfileNameRows.has(node)) node.removeAttribute('data-xfc-profile-alias-row'); });
    document.querySelectorAll('[data-xfc-profile-alias]').forEach(node => { if (!liveProfileBars.has(node)) node.remove(); });
    document.querySelectorAll(`[${BADGE}]`).forEach(node => { if (!liveBadges.has(node)) node.remove(); });
    document.querySelectorAll('[data-xfc-relationship]').forEach(node => node.remove());
    document.querySelectorAll('[data-xfc-list-meta]').forEach(node => { if (!liveListMeta.has(node)) node.remove(); });
    document.querySelectorAll('[data-xfc-inline-profile]').forEach(node => { if (!liveProfiles.has(node)) node.remove(); });
    document.querySelectorAll('[data-xfc-inline-host]').forEach(node => { if (!liveHosts.has(node)) node.removeAttribute('data-xfc-inline-host'); });
    document.querySelectorAll('[data-xfc-name-row]').forEach(node => { if (!liveRows.has(node)) node.removeAttribute('data-xfc-name-row'); });
    document.querySelectorAll('[data-xfc-follow]').forEach(node => { if (!liveFollows.has(node)) node.remove(); });
    document.querySelectorAll('[data-xfc-follow-slot]').forEach(node => { if (!liveFollowSlots.has(node)) node.remove(); });
    if (pendingUnfollowConfirm && (
      !pendingUnfollowConfirm.button.isConnected
      || !liveFollows.has(pendingUnfollowConfirm.button)
      || pendingUnfollowConfirm.button.dataset.xfcHandle !== pendingUnfollowConfirm.handle
      || profileData(pendingUnfollowConfirm.handle).following !== true
    )) {
      clearUnfollowConfirm(false);
    }
    renderNotInterested(theme, now, inferred.primary, scope);
    renderBlock(theme, now, inferred.primary, scope);
    renderSpecialFollow(theme, now, inferred.primary, scope);
    if (expandedProfile && !liveProfiles.has(expandedProfile)) expandedProfile = null;
    if (previewAnchor) {
      if (previewAnchor.isConnected) showPreview(previewAnchor);
      else hidePreview();
    }
  }

  function primaryTweetId(article, header) {
    for (const link of header.querySelectorAll('a[href]')) {
      try {
        const url = new URL(link.getAttribute('href'), location.href);
        if (url.origin !== location.origin) continue;
        const match = url.pathname.match(/^\/[a-zA-Z0-9_]{1,15}\/status\/(\d{1,25})\/?$/);
        if (match) return match[1];
      } catch { /* ignore invalid href */ }
    }
    return '';
  }

  function primaryArticleCaret(article, post) {
    if (post?.row) return post.caret;
    return [...article.querySelectorAll('[data-testid="caret"]')].find(node => {
      if (owningTweetArticle(node) !== article) return false;
      const quote = node.closest('[role="link"]');
      return !quote || !article.contains(quote);
    }) || null;
  }

  function placeCaretActionButton(button, caret, primaryHeader, isRightmost = false) {
    const parent = caret.parentElement;
    if (!parent) return;
    const grand = parent.parentElement;
    const parentContainsHeader = parent.contains(primaryHeader);
    const resolveAnchor = (container, fallback) => {
      if (isRightmost) return fallback;
      const starSibling = [...container.children].find(child => child.hasAttribute('data-xfc-special-follow'));
      return starSibling || fallback;
    };
    if (!parentContainsHeader && getComputedStyle(parent).flexDirection.startsWith('row')) {
      delete button.dataset.xfcPushRight;
      const anchor = resolveAnchor(parent, caret);
      if (button.parentElement !== parent || button.nextElementSibling !== anchor) {
        parent.insertBefore(button, anchor);
      }
      return;
    }
    if (!parentContainsHeader && grand && !grand.contains(primaryHeader)
      && getComputedStyle(grand).flexDirection.startsWith('row')) {
      delete button.dataset.xfcPushRight;
      const anchor = resolveAnchor(grand, parent);
      if (button.parentElement !== grand || button.nextElementSibling !== anchor) {
        grand.insertBefore(button, anchor);
      }
      return;
    }
    const anchor = resolveAnchor(parent, caret);
    const hasPrecedingAction = isRightmost && [...parent.children].some(child =>
      child !== button && (child.hasAttribute('data-xfc-not-interested') || child.hasAttribute('data-xfc-block'))
    );
    if (parentContainsHeader && !hasPrecedingAction) button.dataset.xfcPushRight = 'true';
    else delete button.dataset.xfcPushRight;
    if (button.parentElement !== parent || button.nextElementSibling !== anchor) {
      parent.insertBefore(button, anchor);
    }
  }

  function renderNotInterested(theme, now, primary, scope) {
    for (const [id, at] of promotedTweets) if (now - at >= TTL) promotedTweets.delete(id);
    const enabled = document.documentElement?.getAttribute('data-xfc-show-not-interested') !== 'false';
    const liveButtons = new Set();
    if (enabled && window.xpandmaxNotInterested?.isForYouTimeline?.()) {
      const ownHandle = viewer();
      for (const article of scope || document.querySelectorAll('article')) {
        try {
          const post = primary.get(article);
          if (post?.quote || (post?.row && !ownHandle)) continue;
          const primaryHeader = post?.row ? post.header : article.querySelector(AUTHOR);
          if (!primaryHeader) continue;
          const quote = primaryHeader.closest('[role="link"]');
          if (quote && article.contains(quote)) continue;
          const profile = authorHeader(primaryHeader);
          if (!profile || !profile.handle || profile.handle === ownHandle) continue;
          const record = profileData(profile.handle);
          if (record.following !== false || record.followRequestSent || record.followBlocked) continue;
          if (article.closest('[data-testid="placementTracking"]')) continue;
          const tweetId = post?.id || primaryTweetId(article, primaryHeader);
          if (!tweetId || promotedTweets.has(tweetId)) continue;
          const caret = primaryArticleCaret(article, post);
          if (!caret) continue;
          const postKey = tweetId;
          const state = window.xpandmaxNotInterested.state(article, postKey);
          if (state?.status === 'done') continue;
          let button = [...article.querySelectorAll('[data-xfc-not-interested]')].find(node => {
            if (node.closest('article') !== article) return false;
            const btnQuote = node.closest('[role="link"]');
            return !btnQuote || !article.contains(btnQuote);
          }) || null;
          if (!button) {
            button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('data-xfc-not-interested', '');
          }
          const status = state?.status || 'idle';
          const ariaLabel = status === 'pending' ? tr('正在标记不感兴趣…') : tr('不感兴趣');
          const title = state?.message || tr('不感兴趣（减少此类推荐）');
          if (button.dataset.xfcHandle !== profile.handle) button.dataset.xfcHandle = profile.handle;
          if (button.dataset.xfcPostKey !== postKey) button.dataset.xfcPostKey = postKey;
          if (button.dataset.xfcTheme !== theme) button.dataset.xfcTheme = theme;
          if (button.dataset.xfcDismissState !== status) button.dataset.xfcDismissState = status;
          if (button.disabled !== (status === 'pending')) button.disabled = status === 'pending';
          if (button.getAttribute('aria-label') !== ariaLabel) button.setAttribute('aria-label', ariaLabel);
          if (button.title !== title) button.title = title;
          syncIcon(button, 'close', 16);
          placeCaretActionButton(button, caret, primaryHeader);
          liveButtons.add(button);
        } catch { /* A recycled or malformed row must not stop the next one. */ }
      }
    }
    document.querySelectorAll('[data-xfc-not-interested]').forEach(node => {
      if (!liveButtons.has(node)) node.remove();
    });
  }

  function renderBlock(theme, now, primary, scope) {
    for (const [id, at] of promotedTweets) if (now - at >= TTL) promotedTweets.delete(id);
    const enabled = document.documentElement?.getAttribute('data-xfc-show-author-profile') !== 'false';
    const liveBlocks = new Set();
    if (enabled) {
      const ownHandle = viewer();
      for (const article of scope || document.querySelectorAll('article')) {
        try {
          if (article.getAttribute('data-testid') === 'twitterArticleReadView') continue;
          const post = primary.get(article);
          if (post?.quote || (post?.row && !ownHandle)) continue;
          const primaryHeader = post?.row ? post.header : article.querySelector(AUTHOR);
          if (!primaryHeader) continue;
          const quote = primaryHeader.closest('[role="link"]');
          if (quote && article.contains(quote)) continue;
          const profile = authorHeader(primaryHeader);
          if (!profile || !profile.handle || profile.handle === ownHandle) continue;
          const record = profileData(profile.handle);
          const followState = window.xpandmaxFollow?.state?.(profile.handle);
          const blockState = window.xpandmaxFollow?.blockState?.(profile.handle);
          if (record.following !== true || record.followBlocked) continue;
          if (followState?.status === 'unfollowed' || blockState?.status === 'blocked') continue;
          if (article.closest('[data-testid="placementTracking"]')) continue;
          const tweetId = post?.id || primaryTweetId(article, primaryHeader);
          if (tweetId && promotedTweets.has(tweetId)) continue;
          const caret = primaryArticleCaret(article, post);
          if (!caret) continue;
          let button = [...article.querySelectorAll('[data-xfc-block]')].find(node => {
            if (owningTweetArticle(node) !== article) return false;
            const btnQuote = node.closest('[role="link"]');
            return !btnQuote || !article.contains(btnQuote);
          }) || null;
          if (!button) {
            button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('data-xfc-block', '');
          }
          const status = blockState?.status || 'idle';
          const ariaLabel = status === 'pending' ? tr('正在打开屏蔽确认…') : tr('屏蔽 @{h}', { h: profile.handle });
          const title = blockState?.message || tr('屏蔽 @{h}', { h: profile.handle });
          if (button.dataset.xfcHandle !== profile.handle) button.dataset.xfcHandle = profile.handle;
          if (button.dataset.xfcTheme !== theme) button.dataset.xfcTheme = theme;
          if (button.dataset.xfcBlockState !== status) button.dataset.xfcBlockState = status;
          if (button.disabled !== (status === 'pending')) button.disabled = status === 'pending';
          if (button.getAttribute('aria-label') !== ariaLabel) button.setAttribute('aria-label', ariaLabel);
          if (button.title !== title) button.title = title;
          syncIcon(button, 'block', 16);
          placeCaretActionButton(button, caret, primaryHeader);
          liveBlocks.add(button);
        } catch { /* A recycled or malformed row must not stop the next one. */ }
      }
    }
    document.querySelectorAll('[data-xfc-block]').forEach(node => {
      if (!liveBlocks.has(node)) node.remove();
    });
  }

  const RESERVED_PROFILE_PATHS = new Set([
    'home', 'explore', 'notifications', 'messages', 'settings', 'search', 'compose',
    'i', 'lists', 'bookmarks', 'communities', 'tos', 'privacy', 'login', 'signup', 'logout', 'intent', 'hashtag'
  ]);

  function currentProfilePageHandle() {
    const match = location.pathname.match(/^\/([a-zA-Z0-9_]{1,15})(?:\/(?:with_replies|highlights|articles|media|likes)?)?\/?$/i);
    if (!match) return '';
    const candidate = match[1].toLowerCase();
    return RESERVED_PROFILE_PATHS.has(candidate) ? '' : candidate;
  }

  function renderSpecialFollow(theme, now, primary, scope) {
    const specialFollow = window.xpandmaxSpecialFollow;
    if (!specialFollow) return;
    specialFollow.syncHomeTabOrder?.();
    specialFollow.tryAutoSwitchHomeTab?.();
    for (const [id, at] of promotedTweets) if (now - at >= TTL) promotedTweets.delete(id);
    const enabled = specialFollow.isFeatureEnabled?.() !== false;
    const liveButtons = new Set();
    const liveArticles = new Set();
    if (enabled) {
      const ownHandle = viewer();
      const bound = specialFollow.getBoundList?.();
      const viewingList = Boolean(specialFollow.isViewingBoundListTimeline?.());

      const configureStarButton = (button, handle, context) => {
        const starred = Boolean(specialFollow.isMember?.(handle));
        const state = specialFollow.state?.(handle);
        const status = state?.status || 'idle';
        const isPending = status === 'pending';
        const ariaLabel = isPending
          ? tr('正在更新特别关注…')
          : starred ? tr('移出特别关注 @{h}', { h: handle }) : tr('加入特别关注 @{h}', { h: handle });
        const title = state?.message
          || (starred
            ? tr('已特别关注 @{h}（点击移出「{list}」）', { h: handle, list: bound?.name || tr('特别关注') })
            : bound
              ? tr('将 @{h} 加入特别关注「{list}」', { h: handle, list: bound.name })
              : tr('特别关注 @{h}（点击先绑定私密列表）', { h: handle }));
        if (button.dataset.xfcHandle !== handle) button.dataset.xfcHandle = handle;
        if (button.dataset.xfcContext !== context) button.dataset.xfcContext = context;
        if (button.dataset.xfcTheme !== theme) button.dataset.xfcTheme = theme;
        if (button.dataset.xfcStarred !== String(starred)) button.dataset.xfcStarred = String(starred);
        if (button.dataset.xfcSpecialState !== status) button.dataset.xfcSpecialState = status;
        if (button.disabled !== isPending) button.disabled = isPending;
        if (button.getAttribute('aria-pressed') !== String(starred)) button.setAttribute('aria-pressed', String(starred));
        if (button.getAttribute('aria-label') !== ariaLabel) button.setAttribute('aria-label', ariaLabel);
        if (button.title !== title) button.title = title;
        syncIcon(button, starred ? 'starFilled' : 'star', context === 'profile' ? 18 : 16);
      };

      for (const article of scope || document.querySelectorAll('article')) {
        try {
          if (article.getAttribute('data-testid') === 'twitterArticleReadView') continue;
          const post = primary.get(article);
          if (post?.quote || (post?.row && !ownHandle)) continue;
          const primaryHeader = post?.row ? post.header : article.querySelector(AUTHOR);
          if (!primaryHeader) continue;
          const quote = primaryHeader.closest('[role="link"]');
          if (quote && article.contains(quote)) continue;
          const profile = authorHeader(primaryHeader);
          if (!profile || !profile.handle || profile.handle === ownHandle) continue;
          if (article.closest('[data-testid="placementTracking"]')) continue;
          const tweetId = post?.id || primaryTweetId(article, primaryHeader);
          if (tweetId && promotedTweets.has(tweetId)) continue;

          const starred = Boolean(specialFollow.isMember?.(profile.handle));
          if (starred) {
            if (article.getAttribute('data-xfc-special-follow-post') !== 'true') {
              article.setAttribute('data-xfc-special-follow-post', 'true');
            }
            if (article.getAttribute('data-xfc-special-follow-theme') !== theme) {
              article.setAttribute('data-xfc-special-follow-theme', theme);
            }
            const view = viewingList ? 'list' : 'feed';
            if (article.getAttribute('data-xfc-special-follow-view') !== view) {
              article.setAttribute('data-xfc-special-follow-view', view);
            }
            liveArticles.add(article);
          }

          const caret = primaryArticleCaret(article, post);
          if (!caret) continue;
          let button = [...article.querySelectorAll('[data-xfc-special-follow]')].find(node => {
            if (owningTweetArticle(node) !== article) return false;
            const btnQuote = node.closest('[role="link"]');
            return !btnQuote || !article.contains(btnQuote);
          }) || null;
          if (!button) {
            button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('data-xfc-special-follow', '');
          }
          configureStarButton(button, profile.handle, 'tweet');
          placeCaretActionButton(button, caret, primaryHeader, true);
          liveButtons.add(button);
        } catch { /* A recycled or malformed row must not stop the next one. */ }
      }

      const profileHandle = currentProfilePageHandle();
      const userActions = profileHandle && profileHandle !== ownHandle
        ? specialFollow.profileTrigger(profileHandle)
        : null;
      if (userActions?.parentElement) {
        let button = [...userActions.parentElement.children].find(child => child.hasAttribute('data-xfc-special-follow')) || null;
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          button.setAttribute('data-xfc-special-follow', '');
        }
        configureStarButton(button, profileHandle, 'profile');
        if (button.parentElement !== userActions.parentElement || button.nextElementSibling !== userActions) {
          userActions.parentElement.insertBefore(button, userActions);
        }
        liveButtons.add(button);
      }
    }
    document.querySelectorAll('[data-xfc-special-follow]').forEach(node => {
      if (!liveButtons.has(node)) node.remove();
    });
    document.querySelectorAll('article[data-xfc-special-follow-post]').forEach(node => {
      if (!liveArticles.has(node)) {
        node.removeAttribute('data-xfc-special-follow-post');
        node.removeAttribute('data-xfc-special-follow-theme');
        node.removeAttribute('data-xfc-special-follow-view');
      }
    });
  }

  function schedule(reactive) {
    if (paced) return paced(reactive);
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(render);
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin
        || event.data?.channel !== CHANNEL) return;
    if (event.data.type === 'unrecognized-posts' && event.data.count > 0) unreadableAt = Date.now();
    if (event.data.type === 'tweets' && Array.isArray(event.data.tweets) && event.data.tweets.length <= 250) {
      unreadableAt = 0;
      let changedPromoted = false;
      const now = Date.now();
      for (const item of event.data.tweets) {
        if (!item || typeof item.id !== 'string' || !/^\d{1,25}$/.test(item.id)) continue;
        if (item.promoted === true) {
          promotedTweets.delete(item.id);
          promotedTweets.set(item.id, now);
          changedPromoted = true;
        }
      }
      while (promotedTweets.size > 2000) promotedTweets.delete(promotedTweets.keys().next().value);
      if (changedPromoted) schedule();
      return;
    }
    if (event.data.type !== 'counts'
        || !Array.isArray(event.data.users) || event.data.users.length > 250) return;
    for (const user of event.data.users) {
      if (!user || typeof user.handle !== 'string' || !/^[a-zA-Z0-9_]{1,15}$/.test(user.handle)) continue;
      const handle = user.handle.toLowerCase();
      const cached = counts.get(handle) || {};
      const accepted = {};
      let updated = false;
      const now = Date.now();
      for (const field of FIELDS) {
        const value = user[field];
        const valid = ['count', 'followingCount'].includes(field) ? Number.isSafeInteger(value) && value >= 0
          : field === 'userId' ? value === '' || (typeof value === 'string' && /^[1-9]\d{0,24}$/.test(value))
          : field === 'createdAt' ? Number.isFinite(value) && value >= MIN_CREATED_AT && value <= now + 86400000
          : ['following', 'followedBy', 'followRequestSent', 'followBlocked'].includes(field) ? typeof value === 'boolean'
          : field === 'website' ? validWebsite(value)
          : field === 'pinnedTweetId' ? typeof value === 'string' && /^\d{1,25}$/.test(value)
          : field === 'bio' ? typeof value === 'string' && value.length <= 2000
          : field === 'location' ? typeof value === 'string' && value.length <= 300
          : field === 'affiliate' ? typeof value === 'string' && value.length > 0 && value.length <= 120
          : field === 'category' ? typeof value === 'string' && value.length > 0 && value.length <= 100
          : field === 'parodyLabel' ? typeof value === 'string' && value.length > 0 && value.length <= 40
          : false;
        if (!valid) continue;
        const at = user.observedAt?.[field] ?? now;
        if (!Number.isFinite(at) || at > now || now - at >= TTL || (cached[field] && at < cached[field].at)) continue;
        cached[field] = { value, at };
        accepted[field] = cached[field];
        updated = true;
      }
      if (!updated) continue;
      counts.delete(handle);
      counts.set(handle, cached);
      window.xpandmaxFollow?.sync?.(handle, accepted);
    }
    const working = globalThis.xpandmaxWorkingSet;
    if (working) working.trim(counts, working.users);
    else while (counts.size > 5000) counts.delete(counts.keys().next().value);
    window.dispatchEvent(new Event('xpandmax:profiles'));
    schedule();
  });

  function previewTarget(event) {
    const target = event.target instanceof Element ? event.target.closest(`[${BADGE}]`) : null;
    return target?.closest('[data-xfc-inline-profile]') ? null : target;
  }
  document.addEventListener('click', event => {
    if (pendingUnfollowConfirm && (!(event.target instanceof Element) || !pendingUnfollowConfirm.button.contains(event.target))) {
      clearUnfollowConfirm(true);
    }
    const externalLink = event.target instanceof Element ? event.target.closest('[data-xfc-website], [data-xfc-dossier-website], [data-xfc-dossier-pinned]') : null;
    if (externalLink) {
      event.stopPropagation();
      return;
    }
    const follow = event.target instanceof Element ? event.target.closest('[data-xfc-follow]') : null;
    if (follow) {
      event.preventDefault();
      event.stopPropagation();
      // 只有真实点击或键盘激活可以关注/取关；网页伪造事件不会触发账号操作。
      if (!event.isTrusted || follow.disabled) return;
      const details = follow.closest('[data-xfc-inline-profile]')
        || owningTweetArticle(follow)?.querySelector('[data-xfc-inline-profile][data-xfc-layout="card"]')
        || null;
      const handle = follow.dataset.xfcHandle || details?.dataset.xfcHandle || '';
      if (!handle) return;
      if (follow.dataset.xfcFollowMode === 'unfollow') {
        if (follow.dataset.xfcFollowState === 'confirm' || follow.dataset.xfcFollowState === 'unfollow-error') {
          clearUnfollowConfirm(false);
          window.xpandmaxFollow?.unfollow?.({ button: follow, details, handle, getProfile: profileData });
        } else {
          armUnfollowConfirm(follow, handle);
        }
        return;
      }
      window.xpandmaxFollow?.start({ button: follow, details, handle, getProfile: profileData });
      return;
    }
    const blockBtn = event.target instanceof Element ? event.target.closest('[data-xfc-block]') : null;
    if (blockBtn) {
      event.preventDefault();
      event.stopPropagation();
      // 只有真实点击或键盘激活可以唤起屏蔽确认；网页伪造事件不会触发账号操作。
      if (!event.isTrusted || blockBtn.disabled) return;
      const article = owningTweetArticle(blockBtn);
      const details = article?.querySelector('[data-xfc-inline-profile][data-xfc-layout="card"]') || null;
      const handle = blockBtn.dataset.xfcHandle || '';
      if (!article || !handle) return;
      window.xpandmaxFollow?.block?.({ button: blockBtn, details, handle, getProfile: profileData });
      return;
    }
    const dismiss = event.target instanceof Element ? event.target.closest('[data-xfc-not-interested]') : null;
    if (dismiss) {
      event.preventDefault();
      event.stopPropagation();
      // 只有真实点击或键盘激活可以标记不感兴趣；网页伪造事件不会触发账号操作。
      if (!event.isTrusted || dismiss.disabled) return;
      const article = dismiss.closest('article');
      const handle = dismiss.dataset.xfcHandle || '';
      const postKey = dismiss.dataset.xfcPostKey || handle;
      if (!article || !handle) return;
      window.xpandmaxNotInterested?.start({ button: dismiss, article, handle, postKey });
      return;
    }
    const specialBtn = event.target instanceof Element ? event.target.closest('[data-xfc-special-follow]') : null;
    if (specialBtn) {
      event.preventDefault();
      event.stopPropagation();
      // 只有真实点击或键盘激活可以触发特别关注操作；网页伪造事件不会触发账号操作。
      if (!event.isTrusted || specialBtn.disabled) return;
      const context = specialBtn.dataset.xfcContext || 'tweet';
      const article = context === 'tweet' ? owningTweetArticle(specialBtn) : null;
      const handle = specialBtn.dataset.xfcHandle || '';
      if (!handle || (context === 'tweet' && !article)) return;
      window.xpandmaxSpecialFollow?.toggle?.({ button: specialBtn, article, context, handle });
      return;
    }
    const toggle = event.target instanceof Element ? event.target.closest('[data-xfc-toggle]') : null;
    if (toggle && !toggle.disabled) {
      event.preventDefault();
      event.stopPropagation();
      const details = toggle.closest('[data-xfc-inline-profile]');
      expandedProfile = expandedProfile === details ? null : details;
      hidePreview();
      schedule();
      return;
    }
    const control = event.target instanceof Element ? event.target.closest('[data-xfc-translation]') : null;
    if (control) {
      event.preventDefault();
      event.stopPropagation();
      if (control.dataset.xfcAction === 'enable') window.xpandmaxTranslations?.enable();
      else {
        const details = control.closest('[data-xfc-inline-profile]');
        details.dataset.xfcShowOriginal = details.dataset.xfcShowOriginal === 'true' ? 'false' : 'true';
      }
      schedule();
      return;
    }
    if (event.target instanceof Element && event.target.closest('[data-xfc-inline-profile]')) {
      event.stopPropagation();
    }
  }, true);
  window.addEventListener('xpandmax:aliases', schedule);
  window.addEventListener('xpandmax:translation', schedule);
  window.addEventListener('xpandmax:followstate', schedule);
  window.addEventListener('xpandmax:notinterestedstate', schedule);
  window.addEventListener('xpandmax:specialfollow', schedule);
  document.addEventListener('mouseover', event => {
    const anchor = previewTarget(event);
    if (anchor) showPreview(anchor);
  });
  document.addEventListener('mouseout', event => {
    const anchor = previewTarget(event);
    if (anchor && (!(event.relatedTarget instanceof Node) || !anchor.contains(event.relatedTarget))) hidePreview();
  });
  document.addEventListener('focusin', event => {
    const anchor = previewTarget(event);
    if (anchor) showPreview(anchor);
  });
  document.addEventListener('focusout', event => { if (previewTarget(event)) hidePreview(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') { clearUnfollowConfirm(false); hidePreview(); expandedProfile = null; schedule(); }
  });
  let checkingBios = false;
  window.addEventListener('scroll', () => {
    hidePreview();
    if (windowed) return schedule(true);
    if (!deferredBios.length || checkingBios) return;
    checkingBios = true;
    requestAnimationFrame(() => {
      checkingBios = false;
      // Re-resolve the author during render, since X recycles these nodes.
      if (deferredBios.some(node => node.isConnected && nearViewport(node))) schedule(true);
    });
  }, { capture: true, passive: true });
  window.addEventListener('resize', hidePreview);

  // 监听路由、列表追加、虚拟列表复用和名字变化。自身标签变化不会重复写入。
  // 预览自身的文本和位置更新不触发下一次渲染，避免悬停时循环刷新。
  const relevant = mutations => mutations.some(mutation => {
    if (mutation.type === 'attributes' && ['data-xfc-show-author-profile', 'data-xfc-show-author-bio', 'data-xfc-show-not-interested', 'data-xfc-show-special-follow', 'data-xfc-auto-switch-special-follow'].includes(mutation.attributeName)) {
      return mutation.target === document.documentElement;
    }
    if (mutation.type === 'attributes' && mutation.attributeName === 'aria-selected') {
      return mutation.target.getAttribute?.('role') === 'tab';
    }
    if (mutation.attributeName === 'alt') return mutation.target.matches('main header button img');
    if (mutation.attributeName === 'data-theme') return mutation.target === document.documentElement;
    if (mutation.type === 'attributes' && ['class', 'style'].includes(mutation.attributeName)) {
      return mutation.target === document.body || mutation.target === document.documentElement;
    }
    return !mutation.target.parentElement?.closest('[data-xfc-preview]')
      && !mutation.target.closest?.('[data-xfc-preview]')
      && !mutation.target.closest?.('[data-xfc-special-modal-backdrop]')
      && !mutation.target.closest?.('[data-xfc-special-toast]');
  });
  const observer = new MutationObserver(mutations => {
    if (mutations.some(m => m.attributeName === 'data-theme' && m.target === document.documentElement)) {
      // A theme switch should not wait for the mutation throttle. Floating
      // controls can outlive the render that opened them.
      const theme = pageTheme();
      for (const node of document.querySelectorAll('[data-xfc-special-modal-backdrop], [data-xfc-special-modal], [data-xfc-special-toast], [data-xfc-copy-toast], [data-xfc-preview]')) {
        if (node.dataset.xfcTheme !== theme) node.dataset.xfcTheme = theme;
      }
      schedule();
    } else if (relevant(mutations)) schedule(true);
  });
  observer.observe(document, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ['href', 'alt', 'id', 'data-href', 'data-engagement-action', 'data-testid', 'class', 'style', 'data-theme', 'data-xfc-show-author-profile', 'data-xfc-show-author-bio', 'data-xfc-show-not-interested', 'data-xfc-show-special-follow', 'data-xfc-auto-switch-special-follow', 'aria-selected']
  });
  paced = globalThis.xpandmaxPace?.(render, () => relevant(observer.takeRecords())) || null;
  window.addEventListener('popstate', schedule);
  window.addEventListener('pageshow', schedule);
  setInterval(schedule, 30000);
  window.postMessage({ channel: CHANNEL, type: 'ready' }, location.origin);
  schedule();
})();
