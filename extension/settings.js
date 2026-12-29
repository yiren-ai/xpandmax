(() => {
  'use strict';
  // All page scripts use the same account, including before storage loads.
  const reserved = new Set(['home','explore','notifications','messages','i','search','settings','compose',
    'tos','privacy','hashtag','lists','bookmarks','communities','jobs','premium','login','logout','signup','intent','calls']);
  globalThis.xpandmaxViewerHandle = () => {
    const handle = link => link.getAttribute('href')?.match(/^\/([a-zA-Z0-9_]{1,15})\/?$/)?.[1].toLowerCase();
    const known = document.querySelectorAll('[data-testid="AppTabBar_Profile_Link"], nav a[aria-label="Profile"], nav a[aria-label="个人资料"]');
    if (known.length) return known.length === 1 ? handle(known[0]) || '' : '';
    const navs = [...document.querySelectorAll('nav')].filter(nav => nav.querySelector('a[href="/home"]'));
    if (navs.length !== 1) return '';
    const candidates = [...navs[0].querySelectorAll('a[href]')].map(handle).filter(h => h && !reserved.has(h));
    return candidates.length === 1 ? candidates[0] : '';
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
  apply();
  let titleObserved = observeTitle();
  if (!document.documentElement || !titleObserved) {
    const observer = new MutationObserver(() => {
      if (document.documentElement) apply();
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
