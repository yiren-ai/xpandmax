(() => {
  'use strict';
  const controls = [
    { key: 'extensionEnabled', id: 'extension-enabled', defaultValue: true },
    { key: 'showAuthorProfile', id: 'show-author-profile', defaultValue: true },
    { key: 'showAuthorBio', id: 'show-author-bio', defaultValue: true },
    { key: 'hideNotificationCount', id: 'hide-notification-count', defaultValue: true },
    { key: 'showNotInterestedButton', id: 'show-not-interested', defaultValue: true },
    { key: 'showTweetVelocity', id: 'show-tweet-velocity', defaultValue: true },
    { key: 'contentFilterEnabled', id: 'content-filter', defaultValue: false },
    { key: 'showSpecialFollow', id: 'show-special-follow', defaultValue: true },
    { key: 'autoSwitchSpecialFollowTab', id: 'auto-switch-special-follow', defaultValue: false }
  ];
  const $ = id => document.getElementById(id);
  const status = $('status');
  const home = $('home');
  const backBtn = $('back');
  const title = $('title');
  const offTag = $('off-tag');
  const power = $('extension-enabled');
  const paused = $('paused');
  const rising = $('velocity-rising');
  const viral = $('velocity-viral');
  const keywordCount = $('filter-keyword-count');
  const specialPanel = $('special-follow-panel');
  const specialDot = $('special-follow-dot');
  const bindingLabel = $('special-follow-binding');
  const bindingMeta = $('special-follow-meta');
  const specialNote = $('special-follow-note');
  const listSelect = $('special-follow-select');
  const openListLink = $('special-follow-open');
  const filterRules = globalThis.xpandmaxFilterRules;
  const UNBIND = '__unbind';
  const t = globalThis.xpandmaxI18n?.t || ((text, vars = {}) => text.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match)));
  let specialState = null;
  let openEntry = null;

  try {
    const version = globalThis.chrome?.runtime?.getManifest?.()?.version;
    if (version) $('version').textContent = `v${version}`;
  } catch { /* The extension context may have been invalidated. */ }

  function say(text) {
    status.textContent = text;
    status.title = text;
  }

  const tip = $('refresh-tip');
  const access = $('open-access');
  const messages = {
    access: ['XPand 无法自动访问 x.com。', '请允许访问 x.com，再刷新 X。'],
    disconnected: ['当前页面没有回应。', '请打开 X。已在 X 时，先保存草稿再刷新。'],
    structure: ['XPand 暂时认不出这些帖子。', '请更新插件，已是最新版请反馈。'],
    waiting: ['帖子数据还没到。', '请稍等或下滑一屏，仍无数据时保存草稿再刷新。'],
    empty: ['屏幕附近没有帖子。', '打开一条帖子即可查看。'],
    unknown: ['暂时无法确认显示情况。', '请在有帖子的 X 页面重试。'],
    unavailable: ['X 没有提供可用的浏览量。', '请查看其他帖子。'],
    missingViews: ['部分帖子的总浏览量没有显示。', '请保存草稿后刷新 X，仍未显示请反馈。'],
    expired: ['页面上的数据已过期。', '请先保存草稿，再刷新 X。'],
    unread: ['页面或标签页上还有未读数字。', '请保存草稿后刷新 X，仍有数字请反馈。'],
    accountData: ['X 暂未提供这些账号的粉丝数。', '可将鼠标移到账号名上查看。'],
    loading: ['页面还在加载。', '请稍等片刻。']
  };
  const labels = { ok: '✓ 已显示', wait: '等数据', off: '已关闭', unknown: '待确认', on: '已开启', absent: '暂无数据', clear: '未见数字', visible: '仍有数字', expired: '已过期', partial: '缺总浏览量' };
  const badges = new Map();
  for (const id of ['show-author-profile', 'show-tweet-velocity', 'show-special-follow',
    'show-not-interested', 'hide-notification-count', 'content-filter']) {
    const badge = document.createElement('span');
    badge.className = 'page-state';
    $(id).closest('.row').querySelector('.name').append(badge);
    badges.set(id, badge);
  }

  function displayHealth(data, problem) {
    let reason = problem;
    const list = data?.accounts && !data.posts;
    const expiredAuthor = data?.expiredAuthors && $('show-author-profile').checked;
    const missingViews = data?.missingViews && $('show-tweet-velocity').checked;
    const expiredRate = data?.expiredRates && $('show-tweet-velocity').checked;
    if (!reason) {
      if (!list && (data.unreadable || data.posts > data.recognized * 2)) reason = 'structure';
      else if (missingViews) reason = 'missingViews';
      else if (expiredAuthor || expiredRate) reason = 'expired';
      else if (data.visibleUnread && $('hide-notification-count').checked) reason = 'unread';
      else if (list) reason = !data.accountCounts && $('show-author-profile').checked ? 'accountData' : '';
      else if (!data.posts) reason = data.loading ? 'loading' : 'empty';
    }
    function display(count, available, unavailable = false) {
      if (!data || !data.recognized) return 'unknown';
      if (count) return 'ok';
      if (available) return 'unknown';
      return unavailable ? 'absent' : 'wait';
    }
    const states = {
      'show-author-profile': expiredAuthor ? 'expired' : list ? (data.accountCounts ? 'ok' : 'absent') : display(data?.authors, data?.authorData),
      'show-tweet-velocity': missingViews ? 'partial' : expiredRate ? 'expired' : list ? 'on' : display(data?.rates, data?.rateData, data?.unavailable),
      'show-special-follow': data?.stars ? 'ok' : 'unknown',
      'show-not-interested': data?.dismiss ? 'ok' : 'on',
      'hide-notification-count': data?.visibleUnread === 0 ? 'clear' : data?.visibleUnread ? 'visible' : 'unknown', 'content-filter': 'on'
    };
    for (const [id, badge] of badges) {
      const state = power.checked && $(id).checked ? states[id] : 'off';
      if (badge.dataset.state !== state) {
        badge.dataset.state = state;
        badge.textContent = t(labels[state]);
      }
      if (!reason && state === 'wait') reason = 'waiting';
      if (!reason && state === 'absent') reason = 'unavailable';
    }
    if (!reason && ['show-author-profile', 'show-tweet-velocity'].some(id => badges.get(id).dataset.state === 'unknown')) reason = 'unknown';
    if (!power.checked) reason = 'off';
    if (tip.dataset.kind === (reason || 'normal')) return;
    tip.dataset.kind = reason || 'normal';
    tip.hidden = !reason || reason === 'off';
    access.hidden = reason !== 'access';
    $('page-reason').textContent = messages[reason] ? t(messages[reason][0]) : '';
    $('page-next').textContent = messages[reason] ? t(messages[reason][1]) : '';
  }

  access.addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
  });
  // A tab with no listener could be an old X tab or another website. Never
  // inspect its URL. Poll only while the popup document is alive.
  let lastHealth, lastProblem = 'unknown', timer, closed = false;
  async function checkConnection() {
    if (!chrome.tabs?.query || !chrome.tabs.sendMessage) return;
    let result;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (Number.isInteger(tab?.id)) result = await chrome.tabs.sendMessage(tab.id, { type: 'xpandmax:settings-ping' }, { frameId: 0 });
    } catch { /* No listener. */ }
    let problem = result === true ? 'unknown' : '';
    if (!result) {
      problem = 'disconnected';
      try {
        const { origins } = await chrome.permissions.getAll();
        if (Array.isArray(origins) && !origins.some(pattern =>
          ['https://x.com/*', '*://x.com/*', 'https://*/*', '*://*/*', '<all_urls>'].includes(pattern))) problem = 'access';
      } catch { /* A missing permission reading cannot establish a cause. */ }
    }
    if (closed) return;
    lastHealth = result && result !== true ? result : null;
    lastProblem = problem;
    displayHealth(lastHealth, problem);
    timer = setTimeout(checkConnection, 1000);
  }
  window.addEventListener('pagehide', () => { closed = true; clearTimeout(timer); }, { once: true });

  function syncPower() {
    const on = power.checked;
    document.body.classList.toggle('is-off', !on);
    paused.hidden = on;
    for (const node of home.querySelectorAll('.section-title, .group')) node.toggleAttribute('inert', !on);
  }

  function openPage(entry) {
    const page = $(entry.getAttribute('aria-controls'));
    if (!page || openEntry) return;
    document.body.style.minHeight = `${Math.ceil(document.body.getBoundingClientRect().height)}px`;
    home.hidden = true;
    page.hidden = false;
    entry.setAttribute('aria-expanded', 'true');
    document.body.classList.add('in-detail');
    title.textContent = page.dataset.title;
    offTag.hidden = $(page.dataset.switch)?.checked !== false;
    openEntry = entry;
    backBtn.focus();
  }

  function closePage() {
    if (!openEntry) return;
    const entry = openEntry;
    openEntry = null;
    $(entry.getAttribute('aria-controls')).hidden = true;
    entry.setAttribute('aria-expanded', 'false');
    home.hidden = false;
    document.body.classList.remove('in-detail');
    document.body.style.minHeight = '';
    title.textContent = 'XPand';
    offTag.hidden = true;
    entry.focus();
  }

  for (const entry of home.querySelectorAll('.row-main[aria-controls]')) {
    entry.addEventListener('click', () => openPage(entry));
  }
  backBtn.addEventListener('click', closePage);

  // Keep the popup navigable in a plain HTML preview without extension storage.
  if (!globalThis.chrome?.storage?.local) {
    $('velocity-thresholds').querySelector('button[type="submit"]').disabled = true;
    return;
  }

  function renderKeywordCount(stored) {
    const words = Array.isArray(stored) ? stored : filterRules?.DEFAULT_KEYWORDS;
    if (!Array.isArray(words)) { keywordCount.textContent = t('关键词'); return; }
    const count = filterRules ? filterRules.cleanKeywords(words).length : words.length;
    keywordCount.textContent = t('{n} 个词', { n: count });
  }

  function activeSpecialAccount(state) {
    if (!state || typeof state !== 'object' || !state.accounts || typeof state.accounts !== 'object') return null;
    const keys = Object.keys(state.accounts);
    if (!keys.length) return null;
    const viewer = typeof state.lastViewerHandle === 'string' && state.accounts[state.lastViewerHandle]
      ? state.lastViewerHandle
      : keys[0];
    return { viewer, account: state.accounts[viewer] };
  }

  function renderSpecialPanel(state) {
    specialState = state && typeof state === 'object' ? state : null;
    if (!specialPanel) return;
    const resolved = activeSpecialAccount(specialState);
    const viewer = resolved?.viewer && resolved.viewer !== '_default' ? resolved.viewer : '';
    const account = resolved?.account || null;
    const bound = account?.list || null;
    const members = account?.members && typeof account.members === 'object' ? Object.keys(account.members).length : 0;
    const knownLists = (Array.isArray(account?.knownLists) ? account.knownLists : []).filter(item => item?.id && item?.name);

    specialPanel.classList.toggle('is-empty', !bound);
    const warnings = [];
    if (bound) {
      if (bound.mode === 'Public') warnings.push(t('公开列表，加人会通知对方'));
      if (bound.pinned === false) warnings.push(t('未置顶，首页不显示'));
      bindingLabel.textContent = bound.name;
      bindingMeta.textContent = t('{n} 人', { n: members });
      openListLink.href = `https://x.com/i/lists/${encodeURIComponent(bound.id)}`;
      openListLink.textContent = t('打开');
    } else {
      bindingLabel.textContent = t(knownLists.length ? '选择列表' : '未绑定');
      bindingMeta.textContent = '';
      openListLink.href = viewer ? `https://x.com/${encodeURIComponent(viewer)}/lists` : 'https://x.com/i/lists/create';
      openListLink.textContent = t(viewer ? '我的列表' : '新建');
    }
    bindingMeta.hidden = !bound;
    specialNote.textContent = bound ? warnings.join(t('；')) : t('给人加星时会引导你创建');
    specialNote.classList.toggle('warn', warnings.length > 0);
    specialNote.hidden = !specialNote.textContent;
    specialDot.hidden = !warnings.length;

    listSelect.replaceChildren();
    const addOption = (value, text) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = text;
      listSelect.append(opt);
      return opt;
    };
    if (!bound && knownLists.length) {
      const placeholder = addOption('', t('选择列表…'));
      placeholder.disabled = true;
      placeholder.selected = true;
    }
    const options = bound && !knownLists.some(item => item.id === bound.id) ? [bound, ...knownLists] : knownLists;
    for (const item of options) {
      const modeSuffix = item.mode === 'Private' ? t('（私密）') : item.mode === 'Public' ? t('（公开）') : '';
      const opt = addOption(item.id, `${item.name}${modeSuffix}`);
      if (bound?.id === item.id) opt.selected = true;
    }
    if (bound) addOption(UNBIND, t('解除绑定'));
    listSelect.hidden = !listSelect.options.length;
  }

  function saveSpecialAccount(resolved, nextAccount, failMessage) {
    const nextState = {
      ...specialState,
      accounts: { ...specialState.accounts, [resolved.viewer]: nextAccount }
    };
    chrome.storage.local.set({ specialFollowState: nextState }, () => {
      if (chrome.runtime?.lastError) { say(failMessage); renderSpecialPanel(specialState); return; }
      say('');
      renderSpecialPanel(nextState);
    });
  }

  listSelect.addEventListener('change', () => {
    const selectedId = listSelect.value;
    const resolved = activeSpecialAccount(specialState);
    if (!selectedId || !resolved?.account) return;
    if (selectedId === UNBIND) {
      saveSpecialAccount(resolved, {
        ...resolved.account,
        list: null,
        members: {},
        manualUnbound: true,
        updatedAt: Date.now()
      }, t('解绑没成功，请重试'));
      return;
    }
    const picked = (resolved.account.knownLists || []).find(item => item.id === selectedId);
    if (!picked) return;
    const switching = resolved.account.list?.id !== picked.id;
    saveSpecialAccount(resolved, {
      ...resolved.account,
      list: { ...picked },
      members: switching ? {} : (resolved.account.members || {}),
      manualUnbound: false,
      updatedAt: Date.now()
    }, t('换列表没保存成功，请重试'));
  });

  $('velocity-thresholds').addEventListener('submit', event => {
    event.preventDefault();
    const low = Number(rising.value), high = Number(viral.value);
    if (!Number.isFinite(low) || !Number.isFinite(high) || low <= 0 || high <= low) {
      say(t('橙色的数要比蓝色大')); return;
    }
    chrome.storage.local.set({ velocityRisingThreshold: low, velocityViralThreshold: high }, () => {
      if (chrome.runtime?.lastError) { say(t('没保存成功，请重试')); return; }
      say('');
      closePage();
    });
  });

  chrome.storage.local.get({ velocityRisingThreshold: 1000, velocityViralThreshold: 10000, contentFilterKeywords: null, specialFollowState: null }, saved => {
    if (chrome.runtime?.lastError) return;
    const low = Number(saved.velocityRisingThreshold ?? 1000), high = Number(saved.velocityViralThreshold ?? 10000);
    rising.value = low;
    viral.value = high;
    renderKeywordCount(saved.contentFilterKeywords);
    renderSpecialPanel(saved.specialFollowState || null);
  });
  chrome.storage.onChanged?.addListener?.((changes, area) => {
    if (area !== 'local') return;
    if (Object.hasOwn(changes, 'specialFollowState')) renderSpecialPanel(changes.specialFollowState.newValue || null);
    if (Object.hasOwn(changes, 'contentFilterKeywords')) renderKeywordCount(changes.contentFilterKeywords.newValue);
  });

  const defaults = Object.fromEntries(controls.map(({ key, defaultValue }) => [key, defaultValue]));
  chrome.storage.local.get(defaults, settings => {
    if (chrome.runtime?.lastError) { say(t('读取设置失败，请重新打开插件')); return; }
    for (const { key, id } of controls) {
      const toggle = $(id);
      let saved = typeof settings[key] === 'boolean' ? settings[key] : defaults[key];
      toggle.checked = saved;
      toggle.disabled = false;
      if (toggle === power) syncPower();
      toggle.addEventListener('change', () => {
        const next = toggle.checked;
        displayHealth(lastHealth, lastProblem);
        toggle.disabled = true;
        if (toggle === power) syncPower();
        chrome.storage.local.set({ [key]: next }, () => {
          if (chrome.runtime?.lastError) {
            toggle.checked = saved;
            say(t('没保存成功，请重试'));
          } else {
            saved = next;
            say('');
          }
          toggle.disabled = false;
          if (toggle === power) syncPower();
          displayHealth(lastHealth, lastProblem);
        });
      });
    }
    say('');
    checkConnection();
  });

  const langSwitch = $('lang-switch');
  const i18n = globalThis.xpandmaxI18n;
  if (langSwitch && i18n?.setLang) {
    const next = i18n.lang === 'en' ? 'zh' : 'en';
    langSwitch.textContent = next === 'en' ? 'English' : '中文';
    langSwitch.lang = next === 'en' ? 'en' : 'zh-CN';
    langSwitch.addEventListener('click', () => {
      i18n.setLang(next);
      location.reload();
    });
  }
})();
