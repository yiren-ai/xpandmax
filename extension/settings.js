(() => {
  'use strict';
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
  let savedUnreadTitle = null;
  let powered = defaults.extensionEnabled;
  // 总开关关闭时，各功能按“已关闭”生效，页面上的标记由各脚本自行清理。
  const active = key => settings.extensionEnabled && settings[key];

  const syncTitle = () => {
    if (!document.title) return;
    if (active('hideNotificationCount')) {
      if (UNREAD_TITLE.test(document.title)) {
        savedUnreadTitle = document.title;
        document.title = document.title.replace(UNREAD_TITLE, '');
      } else if (savedUnreadTitle && savedUnreadTitle.replace(UNREAD_TITLE, '') !== document.title) {
        savedUnreadTitle = null;
      }
    } else if (savedUnreadTitle && savedUnreadTitle.replace(UNREAD_TITLE, '') === document.title) {
      const restore = savedUnreadTitle;
      savedUnreadTitle = null;
      document.title = restore;
    }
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
    new MutationObserver(syncTitle).observe(document.head, { childList: true, subtree: true, characterData: true });
    return true;
  };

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
  chrome.storage.local.get(defaults, saved => {
    if (chrome.runtime.lastError) return;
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
