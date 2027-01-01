(() => {
  'use strict';
  // All page scripts use the same account, including before storage loads.
  const reserved = new Set(['home','explore','notifications','messages','i','search','settings','compose',
    'tos','privacy','hashtag','lists','bookmarks','communities','jobs','premium','login','logout','signup','intent','calls']);
  let narrow = false;
  let tabViewer = '';
  let ambiguous = false;

  function visibleViewer() {
    const handle = link => link.getAttribute('href')?.match(/^\/(\w{1,15})\/?$/)?.[1].toLowerCase();
    const known = document.querySelectorAll('[data-testid="AppTabBar_Profile_Link"], nav a[aria-label="Profile"], nav a[aria-label="个人资料"]');
    if (known.length) {
      narrow = false;
      return known.length === 1 ? handle(known[0]) || '' : '';
    }
    const navs = [...document.querySelectorAll('nav')].filter(nav => nav.querySelector('a[href="/home"]'));
    // Scrolling down unmounts the entire bottom bar. Absence alone
    // neither establishes a narrow layout nor switches one back to wide.
    if (navs.length) {
      narrow = false;
      if (navs.length !== 1) return '';
      const nav = navs[0];
      const candidates = [...nav.querySelectorAll('a[href]')].map(handle).filter(h => h && !reserved.has(h));
      if (candidates.length) return candidates.length === 1 ? candidates[0] : '';
      narrow = !!nav.querySelector('a[href="/notifications"]') && !nav.matches('[data-testid]') && !nav.querySelector('[data-testid]');
    }
    if (!narrow) return '';
    const names = new Set();
    for (const image of document.querySelectorAll('main header button img[alt^="@"]')) {
      if (image.closest('article, aside, nav, a, [role="dialog"], [role="alertdialog"]')) continue;
      const name = image.alt.match(/^@(\w{1,15})$/)?.[1];
      if (name) names.add(name.toLowerCase());
    }
    ambiguous = names.size > 1;
    return names.size === 1 ? [...names][0] : '';
  }

  // A remembered handle is a hint for rendering, not proof of list ownership.
  globalThis.xpandmaxViewerHandle = () => {
    const current = visibleViewer();
    if (current) tabViewer = current;
    return current;
  };
  globalThis.xpandmaxOwnHandle = () => globalThis.xpandmaxViewerHandle()
    || (narrow && !ambiguous ? tabViewer || globalThis.xpandmaxSpecialFollow?.lastViewer?.() || '' : '');

  // Private aliases require current account evidence. A profile route or
  // remembered account alone cannot identify the viewer.
  globalThis.xpandmaxAliasViewer = resolveId => {
    const names = new Set();
    const ids = new Set();
    const profileLinks = document.querySelectorAll('[data-testid="AppTabBar_Profile_Link"], nav a[aria-label="Profile"], nav a[aria-label="个人资料"], nav a[aria-label="個人資料"]');
    for (const link of profileLinks) {
      if (link.origin !== location.origin) return null;
      const name = link.pathname.match(/^\/(\w{1,15})\/?$/)?.[1];
      const id = link.pathname.match(/^\/i\/user\/([1-9]\d{0,24})\/?$/)?.[1];
      if (name && !reserved.has(name.toLowerCase())) names.add(name.toLowerCase());
      else if (id) ids.add(id);
      else return null;
    }
    for (const button of document.querySelectorAll('[data-testid="SideNav_AccountSwitcher_Button"]')) {
      if (button.closest('article, [role="dialog"], [role="menu"]')) continue;
      for (const node of button.querySelectorAll('span, img[alt]')) {
        const handle = (node.getAttribute('alt') || node.textContent).trim().match(/^@(\w{1,15})$/)?.[1];
        if (handle) names.add(handle.toLowerCase());
      }
    }
    if (!names.size && !ids.size) {
      const nav = visibleViewer();
      // Require an identifiable profile link or current narrow-layout avatar.
      const navProfile = nav && [...document.querySelectorAll('nav a[href]')].some(a =>
        a.origin === location.origin && a.pathname.toLowerCase() === '/' + nav
        && /^(?:profile|个人资料|個人資料)$/i.test(a.textContent.trim()));
      if (nav && (navProfile || (narrow && !ambiguous))) names.add(nav);
    }
    if (names.size > 1 || ids.size > 1) return null;
    const [handle] = names;
    const [direct] = ids;
    const observed = handle && resolveId(handle);
    if (direct && handle && observed !== direct) return null;
    return handle || direct ? { handle, id: direct || observed } : null;
  };

  // Zero-interaction posts have no group role. Stay within the current
  // post and require a direct like slot even for a deeply wrapped share.
  globalThis.xpandmaxActionBar = button => {
    const article = button?.closest('article');
    if (!article) return null;
    const boundary = button.closest('[role="link"], [id$="-text"], [data-testid="tweetText"], div[lang], [data-slot="embedded-tweet-frame"]');
    if ((boundary && article.contains(boundary)) || article.closest('[data-slot="embedded-tweet-frame"]')) return null;
    const action = button.closest('[data-engagement-action]');
    if (action && !action.matches('[data-engagement-action="like"], [data-engagement-action="share"]')) return null;
    const group = button.closest('[role="group"]');
    if (group && group.closest('article') === article) return group;
    if (!action || !article.contains(action)) return null;
    for (let bar = action.parentElement; bar && bar !== article; bar = bar.parentElement) {
      if (!bar.querySelector(':scope > [data-engagement-action="like"]')) continue;
      if (!bar.hasAttribute('data-xfc-bar')) bar.setAttribute('data-xfc-bar', '');
      return bar;
    }
    return null;
  };

  const defaults = {
    extensionEnabled: true,
    showAuthorProfile: true,
    showAuthorBio: true,
    hideNotificationCount: true,
    showNotInterestedButton: true,
    showSpecialFollow: true,
    autoSwitchSpecialFollowTab: false
  };
  const settings = { ...defaults };
  const attributes = {
    showAuthorProfile: 'data-xfc-show-author-profile',
    showAuthorBio: 'data-xfc-show-author-bio',
    hideNotificationCount: 'data-xfc-hide-notification-count',
    showNotInterestedButton: 'data-xfc-show-not-interested',
    showSpecialFollow: 'data-xfc-show-special-follow',
    autoSwitchSpecialFollowTab: 'data-xfc-auto-switch-special-follow'
  };
  const changedSinceLoad = new Set();
  const UNREAD_TITLE = /^\(\d+\+?\)\s+/;
  const TITLE_DELAY_MS = 100;
  const TITLE_WINDOW_MS = 1500;
  let settingsReady = !globalThis.chrome?.storage?.local;
  let titleTimer = null;
  let previousWrite = -Infinity;
  let lastWrite = -Infinity;
  let savedUnreadTitle = null;
  let powered = defaults.extensionEnabled;
  // 总开关关闭时，各功能按“已关闭”生效，页面上的标记由各脚本自行清理。
  const active = key => settings.extensionEnabled && settings[key];

  const syncTitle = () => {
    clearTimeout(titleTimer);
    titleTimer = null;
    if (!settingsReady) return;
    const title = document.title;
    // Synchronous, payload-free handoff. The isolated world keeps the old
    // bounded fallback when the page has no modern title guard.
    const syncPageTitle = () => !window.dispatchEvent(new Event('xpandmax:sync-title', { cancelable: true }));
    if (!active('hideNotificationCount')) {
      syncPageTitle();
      previousWrite = lastWrite = -Infinity;
      if (savedUnreadTitle && savedUnreadTitle.replace(UNREAD_TITLE, '') === title) {
        document.title = savedUnreadTitle;
      }
      savedUnreadTitle = null;
      return;
    }
    if (!UNREAD_TITLE.test(title)) {
      syncPageTitle();
      if (savedUnreadTitle?.replace(UNREAD_TITLE, '') !== title) savedUnreadTitle = null;
      return;
    }
    // 页面连续恢复未读数时让出标题，不用定时器重试。保留页面内的角标隐藏。
    const now = performance.now();
    if (syncPageTitle()) {
      savedUnreadTitle = null;
      return;
    }
    if (now - previousWrite < TITLE_WINDOW_MS) {
      savedUnreadTitle = null;
      return;
    }
    previousWrite = lastWrite;
    lastWrite = now;
    savedUnreadTitle = title;
    document.title = title.replace(UNREAD_TITLE, '');
  };

  const apply = () => {
    document.documentElement?.setAttribute('data-xfc-enabled', String(settings.extensionEnabled));
    for (const [key, attribute] of Object.entries(attributes)) {
      document.documentElement?.setAttribute(attribute, String(active(key)));
    }
    syncTitle();
    if (powered !== settings.extensionEnabled) {
      powered = settings.extensionEnabled;
      window.dispatchEvent(new Event('xpandmax:power'));
    }
  };

  const observeTitle = () => {
    if (!document.head) return false;
    // MutationObserver 内直接写标题会与另一个观察器在同一轮微任务中互相唤醒，
    // 导致浏览器无法处理输入，甚至无法加载用户保存的关闭设置。
    new MutationObserver(changes => {
      if (!settingsReady || !active('hideNotificationCount') || titleTimer !== null) return;
      if (!changes.some(({ target, addedNodes, removedNodes }) =>
        target.nodeName === 'TITLE' || target.parentNode?.nodeName === 'TITLE'
        || [...addedNodes, ...removedNodes].some(node => node.nodeName === 'TITLE'))) return;
      titleTimer = setTimeout(syncTitle, TITLE_DELAY_MS);
    }).observe(document.head, { childList: true, subtree: true, characterData: true });
    return true;
  };

  document.addEventListener('DOMContentLoaded', () => {
    if (settingsReady && active('hideNotificationCount') && document.querySelector('[data-slot^="xds-"],ul[data-virtualized]')) syncTitle();
  }, { once:true });
  // React can discard all attributes during hydration. Restore the current
  // settings, with a document-wide limit if another script keeps erasing them.
  let repairs = 0;
  let watchedRoot;
  const marks = new MutationObserver(() => {
    if (watchedRoot?.hasAttribute('data-xfc-enabled') || repairs >= 20) return;
    repairs++;
    if (repairs === 20) marks.disconnect();
    apply();
  });
  function watchRoot() {
    const root = document.documentElement;
    if (!root || watchedRoot === root || repairs >= 20) return;
    if (watchedRoot) repairs++;
    watchedRoot = root;
    marks.disconnect();
    apply();
    if (repairs < 20) marks.observe(root, { attributes: true, attributeFilter: ['data-xfc-enabled'] });
  }
  new MutationObserver(watchRoot).observe(document, { childList: true });
  watchRoot();
  let titleObserved = observeTitle();
  if (!document.documentElement || !titleObserved) {
    const observer = new MutationObserver(() => {
      watchRoot();
      if (!titleObserved) titleObserved = observeTitle();
      if (document.documentElement && titleObserved) observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
  }
  if (!globalThis.chrome?.storage?.local) return;
  chrome.runtime.onMessage?.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'xpandmax:settings-ping') return;
    try { reply(globalThis.xpandmaxPageHealth?.() ?? true); }
    catch { reply(true); }
  });
  chrome.storage.local.get(defaults, saved => {
    if (chrome.runtime.lastError) return;
    settingsReady = true;
    for (const key of Object.keys(settings)) {
      if (!changedSinceLoad.has(key)) {
        settings[key] = typeof saved[key] === 'boolean' ? saved[key] : defaults[key];
      }
    }
    apply();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of Object.keys(settings)) {
      if (!Object.hasOwn(changes, key)) continue;
      changedSinceLoad.add(key);
      const value = changes[key].newValue;
      settings[key] = typeof value === 'boolean' ? value : defaults[key];
    }
    apply();
  });
})();
