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

  function say(text) {
    status.textContent = text;
    status.title = text;
  }

  // 已打开的页面在安装后可能没有内容脚本，升级后也可能仍在用旧设置。
  // 只询问当前标签页的顶层脚本，不读网址、不刷新页面。
  async function checkConnection() {
    if (!chrome.tabs?.query || !chrome.tabs.sendMessage) return;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!Number.isInteger(tab?.id)) return;
      if (await chrome.tabs.sendMessage(tab.id, { type: 'xpandmax:settings-ping' }, { frameId: 0 }) === true) return;
    } catch { /* 未注入、旧标签页和非 X 页面都可能没有接收方。 */ }
    $('refresh-tip').hidden = false;
  }
  checkConnection();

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
      if (chrome.runtime.lastError) { say(failMessage); renderSpecialPanel(specialState); return; }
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
      if (chrome.runtime.lastError) { say(t('没保存成功，请重试')); return; }
      say('');
      closePage();
    });
  });

  chrome.storage.local.get({ velocityRisingThreshold: 1000, velocityViralThreshold: 10000, contentFilterKeywords: null, specialFollowState: null }, saved => {
    if (chrome.runtime.lastError) return;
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
    if (chrome.runtime.lastError) { say(t('读取设置失败，请重新打开插件')); return; }
    for (const { key, id } of controls) {
      const toggle = $(id);
      let saved = typeof settings[key] === 'boolean' ? settings[key] : defaults[key];
      toggle.checked = saved;
      toggle.disabled = false;
      if (toggle === power) syncPower();
      toggle.addEventListener('change', () => {
        const next = toggle.checked;
        toggle.disabled = true;
        if (toggle === power) syncPower();
        chrome.storage.local.set({ [key]: next }, () => {
          if (chrome.runtime.lastError) {
            toggle.checked = saved;
            say(t('没保存成功，请重试'));
          } else {
            saved = next;
            say('');
          }
          toggle.disabled = false;
          if (toggle === power) syncPower();
        });
      });
    }
    say('');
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
