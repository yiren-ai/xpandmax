(() => {
  'use strict';
  const i18n = globalThis.xpandmaxPageI18n || {
    english: () => false,
    t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match)),
    locale: () => 'zh-CN'
  };
  const tr = i18n.t;
  const CHANNEL = 'x-follower-count-v1';
  const STORAGE_KEY = 'specialFollowState';
  const HOME_TAB_STORAGE_KEY = 'xpandmax:lastHomeTabIndex';
  const MAX_MEMBERS = 5000;
  const MAX_KNOWN_LISTS = 100;
  const AUTO_BIND_NAMES = /^(?:特别关注|特別關注|special\s*follow|close\s*friends|vip)$/i;
  const SAVE_LABELS = new Set([
    '保存', 'save', 'guardar', 'enregistrer', 'speichern', 'salva', 'salvar',
    '保存する', '저장', '저장하기'
  ]);

  const actionStates = new Map();
  let storageState = { accounts: {}, lastViewerHandle: '' };
  let storageLoaded = false;
  const pendingListMessages = [];
  let active = false;
  let networkSeq = 0;
  let lastOwnershipsEvent = null;
  let lastMembershipsEvent = null;
  let lastMutationEvent = null;
  let manualTarget = null;
  let legacyTarget = null;
  let pinnedListsLive = null;
  let lastRouteWasHome = false;
  let pendingHomeSwitch = false;
  let pendingReturnToHomeTabUntil = 0;
  let suppressAutoSwitchOnce = false;
  let lastRegularHomeTabIndex = (() => {
    try {
      const raw = window.sessionStorage?.getItem(HOME_TAB_STORAGE_KEY);
      if (raw === '0' || raw === '1') return Number(raw);
    } catch { /* ignore */ }
    return 0;
  })();
  let bindModal = null;
  let toastTimer = null;
  let toastNode = null;

  const normalizeHandle = value => {
    if (typeof value !== 'string') return '';
    const cleaned = value.trim().replace(/^@/, '').toLowerCase();
    return /^[a-z0-9_]{1,15}$/.test(cleaned) ? cleaned : '';
  };

  const normalizeText = value => (value || '').trim().replace(/\s+/g, ' ').toLowerCase();

  function notify() {
    window.dispatchEvent(new Event('xpandmax:specialfollow'));
  }

  function notifyNetwork() {
    window.dispatchEvent(new Event('xpandmax:specialfollow-net'));
  }

  function isHomePath(pathname = location.pathname) {
    return /^\/(?:home\/?)?$/i.test(pathname || '');
  }

  function rememberRegularHomeTabIndex(index) {
    if (index !== 0 && index !== 1) return;
    lastRegularHomeTabIndex = index;
    try { window.sessionStorage?.setItem(HOME_TAB_STORAGE_KEY, String(index)); } catch { /* ignore */ }
  }

  const detectViewerHandle = globalThis.xpandmaxViewerHandle || (() => '');

  function viewerKey() {
    return detectViewerHandle() || storageState.lastViewerHandle || '_default';
  }

  function ensureAccount(key = viewerKey()) {
    if (!storageState.accounts || typeof storageState.accounts !== 'object') storageState.accounts = {};
    if (key !== '_default' && !storageState.accounts[key] && storageState.accounts._default) {
      storageState.accounts[key] = storageState.accounts._default;
      delete storageState.accounts._default;
    }
    const existing = storageState.accounts[key];
    if (existing && typeof existing === 'object') {
      if (!existing.members || typeof existing.members !== 'object') existing.members = {};
      if (!Array.isArray(existing.knownLists)) existing.knownLists = [];
      return existing;
    }
    const fresh = { list: null, members: {}, knownLists: [], manualUnbound: false, updatedAt: 0 };
    storageState.accounts[key] = fresh;
    return fresh;
  }

  function sanitizeList(item) {
    if (!item || typeof item !== 'object') return null;
    const id = typeof item.id === 'string' && /^\d{1,25}$/.test(item.id) ? item.id : '';
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 120) : '';
    if (!id || !name) return null;
    const mode = item.mode === 'Private' || item.mode === 'Public' ? item.mode : '';
    const ownerHandle = normalizeHandle(item.ownerHandle || '');
    const clean = { id, name };
    if (mode) clean.mode = mode;
    if (ownerHandle) clean.ownerHandle = ownerHandle;
    if (typeof item.pinned === 'boolean') clean.pinned = item.pinned;
    if (Number.isSafeInteger(item.memberCount) && item.memberCount >= 0) clean.memberCount = item.memberCount;
    return clean;
  }

  function sanitizeStorage(raw) {
    const next = { accounts: {}, lastViewerHandle: '' };
    if (!raw || typeof raw !== 'object') return next;
    next.lastViewerHandle = normalizeHandle(raw.lastViewerHandle || '');
    const accounts = raw.accounts && typeof raw.accounts === 'object' ? raw.accounts : {};
    for (const [rawKey, entry] of Object.entries(accounts)) {
      const key = rawKey === '_default' ? '_default' : normalizeHandle(rawKey);
      if (!key || !entry || typeof entry !== 'object') continue;
      const members = {};
      if (entry.members && typeof entry.members === 'object') {
        let count = 0;
        for (const [rawHandle, flag] of Object.entries(entry.members)) {
          if (!flag || count >= MAX_MEMBERS) continue;
          const handle = normalizeHandle(rawHandle);
          if (handle) { members[handle] = true; count++; }
        }
      }
      const knownLists = [];
      const seen = new Set();
      if (Array.isArray(entry.knownLists)) {
        for (const item of entry.knownLists) {
          const clean = sanitizeList(item);
          if (clean && !seen.has(clean.id) && knownLists.length < MAX_KNOWN_LISTS) {
            seen.add(clean.id);
            knownLists.push(clean);
          }
        }
      }
      next.accounts[key] = {
        list: sanitizeList(entry.list),
        members,
        knownLists,
        manualUnbound: entry.manualUnbound === true,
        updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0
      };
    }
    return next;
  }

  function persist() {
    const detected = detectViewerHandle();
    if (detected) storageState.lastViewerHandle = detected;
    const account = ensureAccount();
    account.updatedAt = Date.now();
    if (!globalThis.chrome?.storage?.local?.set) return;
    try {
      chrome.storage.local.set({ [STORAGE_KEY]: storageState }, () => { void chrome.runtime?.lastError; });
    } catch { /* ignore storage errors in restricted contexts */ }
  }

  function isFeatureEnabled() {
    return document.documentElement?.getAttribute('data-xfc-show-special-follow') !== 'false';
  }

  function isAutoSwitchEnabled() {
    return document.documentElement?.getAttribute('data-xfc-auto-switch-special-follow') === 'true';
  }

  function getBoundList() {
    return ensureAccount().list || null;
  }

  function getKnownLists() {
    const viewer = detectViewerHandle() || storageState.lastViewerHandle;
    return ensureAccount().knownLists.filter(item => !viewer || !item.ownerHandle || item.ownerHandle === viewer);
  }

  function isMember(handle) {
    const key = normalizeHandle(handle);
    if (!key) return false;
    const account = ensureAccount();
    return Boolean(account.list && account.members[key]);
  }

  function memberCount() {
    const account = ensureAccount();
    return account.list ? Object.keys(account.members).length : 0;
  }

  function updateActionState(handle, status, message = '') {
    const key = normalizeHandle(handle);
    if (!key) return;
    actionStates.delete(key);
    if (status) actionStates.set(key, { status, message, at: Date.now() });
    while (actionStates.size > 100) actionStates.delete(actionStates.keys().next().value);
    notify();
  }

  function actionState(handle) {
    const key = normalizeHandle(handle);
    const entry = key ? actionStates.get(key) : null;
    if (!entry) return undefined;
    if (entry.status !== 'pending' && Date.now() - entry.at > 15000) {
      actionStates.delete(key);
      return undefined;
    }
    return entry;
  }

  function setMemberCached(handle, value, shouldPersist = true) {
    const key = normalizeHandle(handle);
    if (!key) return false;
    const account = ensureAccount();
    if (!account.list) return false;
    const previous = Boolean(account.members[key]);
    if (value) {
      if (!previous && Object.keys(account.members).length < MAX_MEMBERS) {
        account.members[key] = true;
      }
    } else if (previous) {
      delete account.members[key];
    }
    const changed = Boolean(account.members[key]) !== previous;
    if (changed && shouldPersist) persist();
    if (changed) notify();
    return changed;
  }

  function bindList(item, { clearMembers = true } = {}) {
    if (item && !detectViewerHandle() && (storageState.lastViewerHandle || globalThis.xpandmaxOwnHandle?.())) return null;
    const clean = sanitizeList(item);
    const account = ensureAccount();
    if (!clean) {
      account.list = null;
      account.members = {};
      account.manualUnbound = true;
      persist();
      notify();
      return null;
    }
    const switching = account.list?.id !== clean.id;
    account.list = { ...account.list, ...clean };
    account.manualUnbound = false;
    if (switching && clearMembers) account.members = {};
    mergeKnownLists([clean], false);
    persist();
    notify();
    return account.list;
  }

  function mergeKnownLists(lists, allowAutoBind = true, viewerHint = '') {
    if (!Array.isArray(lists) || !lists.length) return false;
    const detected = detectViewerHandle() || normalizeHandle(viewerHint);
    if (!detected && (storageState.lastViewerHandle || globalThis.xpandmaxOwnHandle?.())) return false;
    const key = detected || '_default';
    if (detected && storageState.accounts._default && !storageState.accounts[detected]) {
      storageState.accounts[detected] = storageState.accounts._default;
      delete storageState.accounts._default;
    }
    const account = ensureAccount(key);
    const byId = new Map(account.knownLists.map(entry => [entry.id, { ...entry }]));
    let changed = false;
    for (const raw of lists) {
      const clean = sanitizeList(raw);
      if (!clean) continue;
      if (detected && clean.ownerHandle && clean.ownerHandle !== detected) continue;
      const previous = byId.get(clean.id);
      const merged = previous ? { ...previous, ...clean } : clean;
      if (JSON.stringify(previous) !== JSON.stringify(merged)) changed = true;
      byId.set(clean.id, merged);
      if (account.list && account.list.id === clean.id) {
        const updatedBound = { ...account.list, ...merged };
        if (JSON.stringify(account.list) !== JSON.stringify(updatedBound)) {
          account.list = updatedBound;
          changed = true;
        }
      }
    }
    account.knownLists = [...byId.values()].slice(0, MAX_KNOWN_LISTS);
    if (allowAutoBind && !account.list && !account.manualUnbound) {
      const ownedPrivate = account.knownLists.filter(entry =>
        entry.mode === 'Private' && (!detected || !entry.ownerHandle || entry.ownerHandle === detected)
      );
      const namedMatch = ownedPrivate.find(entry => AUTO_BIND_NAMES.test(entry.name) && entry.pinned)
        || ownedPrivate.find(entry => AUTO_BIND_NAMES.test(entry.name));
      const pinnedPrivate = ownedPrivate.filter(entry => entry.pinned);
      const candidate = namedMatch || (pinnedPrivate.length === 1 ? pinnedPrivate[0] : null);
      if (candidate) {
        account.list = { ...candidate };
        changed = true;
      }
    }
    if (changed) {
      persist();
      notify();
    }
    return changed;
  }

  function mergeMembersFromBridge(listId, handles, complete) {
    const account = ensureAccount();
    if (!account.list || account.list.id !== listId || !Array.isArray(handles)) return;
    const valid = [];
    for (const raw of handles) {
      const handle = normalizeHandle(raw);
      if (handle) valid.push(handle);
    }
    let changed = false;
    if (complete) {
      const next = {};
      for (const handle of valid.slice(0, MAX_MEMBERS)) next[handle] = true;
      if (JSON.stringify(account.members) !== JSON.stringify(next)) {
        account.members = next;
        changed = true;
      }
    } else {
      for (const handle of valid) {
        if (!account.members[handle] && Object.keys(account.members).length < MAX_MEMBERS) {
          account.members[handle] = true;
          changed = true;
        }
      }
    }
    if (changed) {
      persist();
      notify();
    }
  }

  // Correlate a user-operated picker with its author only for this page.
  // The ownerships root belongs to the viewer. Its userId variable, not
  // viewerId, is the person whose membership X is editing.
  function rememberPickerUser(event) {
    const target = manualTarget;
    if (!target || event.seq <= target.openSeq || !/^\d{1,25}$/.test(event.targetUserId)) return;
    if (target.userId && target.userId !== event.targetUserId) {
      manualTarget = null;
      return;
    }
    if (target.dialog && !target.dialog.deref()?.isConnected) return;
    if (!target.dialog && !target.userId && location.pathname !== '/i/lists/add_member') return;
    target.userId = event.targetUserId;
  }

  function syncManualResult(event) {
    const target = manualTarget;
    if (!target) return;
    const bound = getBoundList();
    if (bound?.id !== target.listId || target.viewer !== viewerKey() || !isFeatureEnabled()) {
      manualTarget = null;
      return;
    }
    if (!target.userId || event.userId !== target.userId || event.listId !== target.listId
      || !['add', 'remove'].includes(event.action)) return;
    if (!event.ok) {
      const message = tr('X 未保存列表修改，请稍后重试');
      updateActionState(target.handle, 'error', message);
      showToast(message, 'warn');
      return;
    }
    const added = event.action === 'add';
    setMemberCached(target.handle, added);
    const message = added ? tr('已将 @{h} 加入特别关注', { h: target.handle })
      : tr('已将 @{h} 移出特别关注', { h: target.handle });
    updateActionState(target.handle, 'done', message);
    showToast(message, 'success');
  }

  function handleListsMessage(data) {
    if (!data || typeof data.kind !== 'string') return;
    const now = Date.now();
    networkSeq++;
    if (data.kind === 'pinned') {
      const lists = Array.isArray(data.lists) ? data.lists.map(sanitizeList).filter(Boolean) : [];
      pinnedListsLive = lists;
      const pinnedIds = new Set(lists.map(item => item.id));
      const account = ensureAccount();
      let pinChanged = false;
      for (const item of account.knownLists) {
        const nextPinned = pinnedIds.has(item.id);
        if (item.pinned !== nextPinned) { item.pinned = nextPinned; pinChanged = true; }
      }
      if (account.list) {
        const nextPinned = pinnedIds.has(account.list.id);
        if (account.list.pinned !== nextPinned) { account.list.pinned = nextPinned; pinChanged = true; }
      }
      const merged = mergeKnownLists(lists, true);
      if (pinChanged && !merged) { persist(); notify(); }
      tryAutoSwitchHomeTab();
      notifyNetwork();
      return;
    }
    if (data.kind === 'management' || data.kind === 'ownerships') {
      const rawLists = Array.isArray(data.lists) ? data.lists : [];
      const viewerHint = rawLists.find(item => item?.ownerHandle)?.ownerHandle || '';
      mergeKnownLists(rawLists, true, viewerHint);
      if (data.kind === 'ownerships') {
        const ownedIds = new Set(rawLists.map(item => item?.id).filter(Boolean));
        const membership = new Map(rawLists.filter(item => typeof item?.isMember === 'boolean')
          .map(item => [item.id, item.isMember]));
        lastOwnershipsEvent = { seq: networkSeq, targetUserId: data.targetUserId || '', ownedIds, membership };
        if (legacyTarget && membership.size && ownedIds.has(legacyTarget.listId)) {
          setMemberCached(legacyTarget.handle, membership.get(legacyTarget.listId) === true);
        }
        rememberPickerUser(lastOwnershipsEvent);
      }
      notifyNetwork();
      return;
    }
    if (data.kind === 'memberships') {
      lastMembershipsEvent = { seq: networkSeq, targetUserId: data.targetUserId || '' };
      if (legacyTarget) {
        const lists = Array.isArray(data.lists) ? data.lists : [];
        setMemberCached(legacyTarget.handle, lists.some(item => item?.id === legacyTarget.listId));
      }
      notifyNetwork();
      return;
    }
    if (data.kind === 'members' || data.kind === 'timeline') {
      if (typeof data.listId === 'string' && /^\d{1,25}$/.test(data.listId)) {
        mergeMembersFromBridge(data.listId, data.handles, data.kind === 'members' && data.complete === true);
      }
      return;
    }
    if (data.kind === 'member-mutation') {
      if ((legacyTarget || data.ok === true) && data.list) mergeKnownLists([data.list], false);
      lastMutationEvent = {
        seq: networkSeq,
        action: data.action,
        listId: data.listId || '',
        userId: data.userId || '',
        ok: data.ok === true,
        at: now
      };
      syncManualResult(lastMutationEvent);
      notifyNetwork();
    }
  }

  function pageTheme() {
    const color = getComputedStyle(document.body || document.documentElement).backgroundColor.match(/[\d.]+/g);
    return color && Number(color[0]) + Number(color[1]) + Number(color[2]) < 384
      && (color.length < 4 || Number(color[3]) > 0) ? 'dark' : 'light';
  }

  function showToast(text, tone = 'info') {
    if (!document.body || !text) return;
    if (!toastNode) {
      toastNode = document.createElement('div');
      toastNode.setAttribute('data-xfc-special-toast', '');
      toastNode.setAttribute('role', 'status');
      toastNode.setAttribute('aria-live', 'polite');
      document.body.append(toastNode);
    }
    toastNode.dataset.xfcTheme = pageTheme();
    toastNode.dataset.xfcTone = tone;
    toastNode.textContent = text;
    toastNode.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (toastNode) toastNode.hidden = true; }, 3800);
  }

  function closeBindModal() {
    if (bindModal) {
      bindModal.remove();
      bindModal = null;
    }
  }

  function openBindModal(pendingHandle = '') {
    closeBindModal();
    if (!document.body) return;
    const theme = pageTheme();
    const viewer = detectViewerHandle() || storageState.lastViewerHandle;
    const lists = getKnownLists();
    const bound = getBoundList();
    const listsUrl = viewer ? `https://x.com/${viewer}/lists` : 'https://x.com/i/lists/create';

    const backdrop = document.createElement('div');
    backdrop.setAttribute('data-xfc-special-modal-backdrop', '');
    backdrop.dataset.xfcTheme = theme;

    const card = document.createElement('div');
    card.setAttribute('data-xfc-special-modal', '');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', tr('绑定特别关注列表'));
    card.dataset.xfcTheme = theme;

    const head = document.createElement('div');
    head.setAttribute('data-xfc-special-modal-head', '');
    const title = document.createElement('strong');
    title.textContent = bound ? tr('切换「特别关注」列表') : tr('先绑定一个「特别关注」私密列表');
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('data-xfc-special-modal-close', '');
    closeBtn.setAttribute('aria-label', tr('关闭'));
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', closeBindModal);
    head.append(title, closeBtn);
    card.append(head);

    const desc = document.createElement('p');
    desc.setAttribute('data-xfc-special-modal-desc', '');
    desc.textContent = lists.length
      ? tr('选择一个 X 列表作为特别关注底座（强烈建议使用私密列表，加人不会通知对方，并在列表页点图钉置顶到首页）。')
      : tr('在 X 新建一个「私密」列表并固定到首页 Tab 栏后，回到这里即可一键星标加人、全端同步、不漏帖。');
    card.append(desc);

    const warning = document.createElement('p');
    warning.setAttribute('data-xfc-special-modal-warn', '');
    warning.hidden = true;
    card.append(warning);

    if (lists.length) {
      const listWrap = document.createElement('div');
      listWrap.setAttribute('data-xfc-special-modal-lists', '');
      for (const item of lists) {
        const row = document.createElement('button');
        row.type = 'button';
        row.setAttribute('data-xfc-special-modal-item', '');
        if (bound?.id === item.id) row.dataset.xfcSelected = 'true';
        const nameEl = document.createElement('span');
        nameEl.setAttribute('data-xfc-special-modal-item-name', '');
        nameEl.textContent = item.name;
        const metaEl = document.createElement('span');
        metaEl.setAttribute('data-xfc-special-modal-item-meta', '');
        const tags = [];
        if (item.mode === 'Private') tags.push(tr('私密'));
        else if (item.mode === 'Public') tags.push(tr('公开（会通知对方）'));
        if (item.pinned) tags.push(tr('已置顶'));
        if (Number.isSafeInteger(item.memberCount)) tags.push(tr('{n} 人', { n: item.memberCount }));
        metaEl.textContent = tags.join(' · ') || tr('列表');
        row.append(nameEl, metaEl);
        row.addEventListener('click', () => {
          if (item.mode === 'Public' && row.dataset.xfcPublicConfirmed !== 'true') {
            row.dataset.xfcPublicConfirmed = 'true';
            warning.textContent = tr('「{name}」是公开列表，加人会通知对方。建议新建私密列表；若确认仍要绑定，请再点一次。', { name: item.name });
            warning.hidden = false;
            return;
          }
          if (!bindList(item)) return;
          closeBindModal();
          showToast(pendingHandle
            ? tr('已绑定「{name}」，再点一次星标即可将 @{h} 加入特别关注', { name: item.name, h: pendingHandle })
            : tr('已绑定特别关注列表「{name}」', { name: item.name }));
        });
        listWrap.append(row);
      }
      card.append(listWrap);
    }

    const actions = document.createElement('div');
    actions.setAttribute('data-xfc-special-modal-actions', '');
    const createLink = document.createElement('a');
    createLink.href = 'https://x.com/i/lists/create';
    createLink.setAttribute('data-xfc-special-modal-primary', '');
    createLink.textContent = tr('创建私密列表');
    createLink.addEventListener('click', () => closeBindModal());
    actions.append(createLink);

    if (viewer) {
      const manageLink = document.createElement('a');
      manageLink.href = listsUrl;
      manageLink.setAttribute('data-xfc-special-modal-secondary', '');
      manageLink.textContent = tr('打开我的列表');
      manageLink.addEventListener('click', () => closeBindModal());
      actions.append(manageLink);
    }
    card.append(actions);

    backdrop.addEventListener('click', event => {
      if (event.target === backdrop) closeBindModal();
    });
    backdrop.append(card);
    document.body.append(backdrop);
    bindModal = backdrop;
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

  function primaryCaret(article) {
    const post = globalThis.xpandmaxWebPost?.(article);
    if (post) return post.caret;
    if (!article) return null;
    return [...article.querySelectorAll('[data-testid="caret"]')].find(node => {
      if (owningTweetArticle(node) !== article) return false;
      const quote = node.closest('[role="link"]');
      return !quote || !article.contains(quote);
    }) || null;
  }

  function headerMatchesHandle(header, handle) {
    if (!header?.isConnected) return false;
    return [...header.querySelectorAll('a[href], span')].some(node => {
      if (node.closest('[data-xfc-inline-profile]')) return false;
      if (node.tagName === 'A') {
        try {
          const url = new URL(node.getAttribute('href'), location.href);
          return url.origin === location.origin
            && url.pathname.replace(/^\//, '').replace(/\/$/, '').toLowerCase() === handle;
        } catch { return false; }
      }
      return node.textContent.trim().toLowerCase() === `@${handle}`;
    });
  }

  function extractCheckboxListName(cell, legacy = false) {
    if (!cell) return '';
    if (!legacy && cell.hasAttribute('aria-label')) return cell.getAttribute('aria-label').trim();
    for (const span of cell.querySelectorAll('div[dir="ltr"] span')) {
      if (span.closest('a[role="link"]')) continue;
      const text = span.textContent?.trim();
      if (text) return text;
    }
    const raw = (cell.innerText || cell.textContent || '').trim();
    return raw.split(/\r?\n/).map(line => line.trim()).find(Boolean) || '';
  }

  function findSaveButton(dialog, legacy = false) {
    if (!dialog) return null;
    const buttons = [...dialog.querySelectorAll('button')].filter(btn =>
      btn.getAttribute('data-testid') !== 'app-bar-close' && !btn.closest('[data-testid="listCell"]')
    );
    if (legacy) {
      return buttons.find(btn => SAVE_LABELS.has(normalizeText(btn.textContent)))
        || (buttons.length === 1 ? buttons[0] : null);
    }
    const matches = buttons.filter(btn => !btn.closest('[role="checkbox"]')
      && SAVE_LABELS.has(normalizeText(btn.textContent)));
    return matches.length === 1 ? matches[0] : null;
  }

  function isButtonEnabled(button, legacy = false) {
    return Boolean(button?.isConnected && !button.disabled && (legacy || !button.matches(closing)) && button.getAttribute('aria-disabled') !== 'true');
  }

  function waitFor(check, timeout, signal, timeoutMessage = tr('未确认特别关注结果，请稍后重试')) {
    return new Promise((resolve, reject) => {
      let observer;
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        observer?.disconnect();
        window.removeEventListener('xpandmax:specialfollow-net', inspect);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => { cleanup(); reject(new Error(tr('页面已切换，操作已取消'))); };
      const inspect = () => {
        try {
          const value = check();
          if (value) { cleanup(); resolve(value); }
        } catch (error) { cleanup(); reject(error); }
      };
      observer = new MutationObserver(inspect);
      observer.observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-closed', 'data-ending-style', 'aria-expanded', 'aria-checked', 'aria-disabled', 'disabled', 'role', 'href', 'data-testid']
      });
      window.addEventListener('xpandmax:specialfollow-net', inspect);
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => { cleanup(); reject(new Error(timeoutMessage)); }, timeout);
      inspect();
    });
  }

  // The profile page has several More buttons. Require the route's own
  // account header and exclude navigation, timeline and suggested users.
  function profileTrigger(handle) {
    const legacy = document.querySelector('[data-testid="primaryColumn"] [data-testid="userActions"]');
    if (legacy) return legacy;
    const viewer = (globalThis.xpandmaxOwnHandle || detectViewerHandle)();
    if (!viewer || viewer === handle || location.pathname.split('/')[1]?.toLowerCase() !== handle) return null;
    const matches = new Set();
    for (const link of document.querySelectorAll('main a[href$="/followers"], main a[href$="/verified_followers"]')) {
      if (link.origin !== location.origin || link.pathname.split('/')[1]?.toLowerCase() !== handle
        || link.closest('article, aside, nav, [role="dialog"], [role="alertdialog"]')) continue;
      const section = link.parentElement?.parentElement;
      if (!section?.querySelector('h1') || ![...section.querySelectorAll('span[dir="ltr"]')]
        .some(n => normalizeText(n.textContent) === '@' + handle)) continue;
      for (const button of section.parentElement.querySelectorAll('button[data-slot="xds-menu-trigger"][aria-haspopup="menu"]')) {
        if (!button.closest('article, aside, nav, [role="tablist"], [role="dialog"], [role="alertdialog"]')) matches.add(button);
      }
    }
    return matches.size === 1 ? [...matches][0] : null;
  }

  const listLabels = new Set([
    'add/remove from lists', '从列表中添加/移除', '從列表加入/移除', 'リストから追加/削除', '리스트에서 추가/제거하기',
    'agregar a/eliminar de listas', 'ajouter aux/retirer des listes', 'einfügen in/entfernen aus listen',
    'aggiungi alle liste o rimuovi', 'adicionar/remover das listas'
  ]);

  function findAddMemberItem(menu) {
    const matches = [...menu.querySelectorAll('[role="menuitem"]')].filter(node => {
      if (node.closest('[role="menu"]') !== menu || !isButtonEnabled(node)) return false;
      const href = node.getAttribute('href') ?? node.querySelector('a[href]')?.getAttribute('href');
      if (href != null) return href === '/i/lists/add_member' || href.startsWith('/i/lists/add_member?');
      return listLabels.has(normalizeText(node.textContent));
    });
    return matches.length === 1 ? matches[0] : null;
  }

  const closing = '[data-ending-style], [data-closed], [hidden], [aria-hidden="true"]';
  function findNativeDialog(legacy = false) {
    // The legacy picker wraps its inner dialog in another role=dialog.
    if (legacy) return document.querySelector('[role="dialog"]:not([data-xfc-special-modal])');
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
      .filter(node => !node.hasAttribute('data-xfc-special-modal') && !node.matches(closing));
    return dialogs.length === 1 ? dialogs[0] : null;
  }

  function uniqueCell(dialog, bound) {
    if (!dialog.isConnected || dialog.matches(closing) || dialog.querySelector('button[aria-pressed]')
      || getBoundList()?.id !== bound.id || getBoundList()?.name !== bound.name
      || getKnownLists().some(list => list.name === bound.name && list.id !== bound.id)) return null;
    const matches = [...dialog.querySelectorAll('[role="checkbox"]')].filter(cell =>
      extractCheckboxListName(cell) === bound.name);
    if (matches.length !== 1) return null;
    const cell = matches[0];
    if (!isButtonEnabled(cell) || !['true', 'false'].includes(cell.getAttribute('aria-checked'))) return null;
    for (const link of cell.querySelectorAll('a[href*="/i/lists/"]')) {
      if (link.origin !== location.origin || link.pathname !== '/i/lists/' + bound.id) return null;
    }
    return cell;
  }

  async function toggle({ button, article, context = 'tweet', handle: rawHandle }) {
    const handle = normalizeHandle(rawHandle);
    if (active || !handle || !button?.isConnected || button.disabled) return;
    closeBindModal();

    const bound = getBoundList();
    if (!bound) {
      openBindModal(handle);
      return;
    }

    let trigger = null;
    let header = null;
    if (context === 'profile') {
      const pathHandle = location.pathname.match(/^\/([a-zA-Z0-9_]{1,15})(?:\/|$)/)?.[1]?.toLowerCase() || '';
      if (pathHandle !== handle) return;
      trigger = profileTrigger(handle) || document.querySelector('[data-testid="userActions"]');
    } else {
      if (!article?.isConnected) return;
      header = globalThis.xpandmaxWebPost?.(article)?.header || article.querySelector('[data-testid="User-Name"], [data-testid="UserName"]');
      if (!header || !headerMatchesHandle(header, handle)) return;
      trigger = primaryCaret(article);
    }
    if (!trigger?.isConnected) return;

    // Select once from the native trigger. An XDS picker can also contain
    // checkboxes or hrefs, and must never inherit the legacy save shortcuts.
    const legacy = trigger.matches('[data-testid="caret"], [data-testid="userActions"]')
      && !trigger.matches('[data-slot="xds-menu-trigger"]');
    const busy = legacy ? document.querySelector('[role="menu"]') || findNativeDialog(true)
      : document.documentElement.hasAttribute('data-xfc-block-menu')
        || [...document.querySelectorAll('[role="menu"]')].some(menu => !menu.matches(closing))
        || document.querySelector('[role="dialog"], [role="alertdialog"]');
    if (busy || document.documentElement.hasAttribute('data-xfc-follow-menu')
      || document.documentElement.hasAttribute('data-xfc-list-menu')) {
      updateActionState(handle, 'error', tr('请先关闭当前打开的菜单或弹窗，再点击特别关注'));
      showToast(tr('请先关闭当前打开的菜单或弹窗，再点击特别关注'), 'warn');
      return;
    }

    manualTarget = null;
    if (legacy) legacyTarget = { handle, listId: bound.id };
    const desired = !isMember(handle);
    active = true;
    const aborter = new AbortController();
    let ownedMenu = null;
    let ownedDialog = null;
    let pickerOpened = false;
    let handedOff = false;
    let closeRequested = false;
    let mutationConfirmed = false;
    let beforeOpenSeq = 0;
    let changedCell = null;
    let saveSubmitted = false;
    const manual = () => {
      document.documentElement.removeAttribute('data-xfc-list-menu');
      if (!saveSubmitted && isFeatureEnabled() && bound.id === getBoundList()?.id) {
        const routeId = location.pathname === '/i/lists/add_member' && new URL(location.href).searchParams.get('user_id');
        manualTarget = { handle, listId: bound.id, viewer: viewerKey(), openSeq: beforeOpenSeq,
          userId: /^\d{1,25}$/.test(routeId) ? routeId : '', dialog: ownedDialog && new WeakRef(ownedDialog) };
        if (lastOwnershipsEvent) rememberPickerUser(lastOwnershipsEvent);
      }
      const message = tr('请在 X 中手动添加或移除「{name}」的成员，无需再点星标', { name: bound.name });
      updateActionState(handle, 'manual', message);
      showToast(message, 'info');
    };
    const cancelOnLeave = () => aborter.abort();
    window.addEventListener('pagehide', cancelOnLeave, { once: true });
    updateActionState(handle, 'pending', desired ? tr('正在加入特别关注…') : tr('正在移出特别关注…'));

    try {
      // 复用 X 原生菜单的「从列表中添加/移除」入口，不读授权头、不伪造写入请求。
      document.documentElement.setAttribute('data-xfc-list-menu', '');
      trigger.click();
      if (legacy) {
        ownedMenu = await waitFor(() => trigger.getAttribute('aria-expanded') === 'true'
          && document.querySelector('[role="menu"]'), 2500, aborter.signal, tr('未打开 X 操作菜单，请重试'));
        const link = [...ownedMenu.querySelectorAll('[role="menuitem"]')].find(node => {
          const href = node.getAttribute('href') || node.querySelector('a[href]')?.getAttribute('href') || '';
          return href === '/i/lists/add_member' || href.startsWith('/i/lists/add_member?');
        });
        if (!link) throw new Error(tr('当前菜单没有「从列表中添加/移除」入口'));
        beforeOpenSeq = networkSeq;
        link.click();
        ownedDialog = await waitFor(() => findNativeDialog(true), 6000, aborter.signal, tr('未打开列表选择弹窗，请重试'));
      } else {
        const addItem = await waitFor(() => {
          if (trigger.getAttribute('aria-expanded') !== 'true') return false;
          const menus = [...document.querySelectorAll('[role="menu"]')].filter(node => !node.matches(closing));
          if (menus.length !== 1) return false;
          ownedMenu = menus[0];
          return findAddMemberItem(ownedMenu);
        }, 2500, aborter.signal, tr('当前菜单没有「从列表中添加/移除」入口'));
        if (!button.isConnected || !trigger.isConnected || !ownedMenu.contains(addItem) || ownedMenu.matches(closing)
          || !isButtonEnabled(addItem) || (context === 'profile'
          ? profileTrigger(handle) !== trigger
          : primaryCaret(article) !== trigger || !headerMatchesHandle(header, handle))) {
          throw new Error(tr('页面中的作者已变化，请重新点击'));
        }
        beforeOpenSeq = networkSeq;
        pickerOpened = true;
        addItem.click();
        const picker = await waitFor(() => {
          if (!trigger.isConnected) return 'page';
          return findNativeDialog();
        }, 6000, aborter.signal, tr('未打开列表选择弹窗，请重试'));
        if (picker === 'page') return manual();
        ownedDialog = picker;
      }

      let checkboxesSeenAt = 0;
      let networkReadyAt = 0;
      const readyResult = await new Promise((resolve, reject) => {
        let observer;
        let timer;
        let settleTimer;
        const cleanup = () => {
          clearTimeout(timer);
          clearTimeout(settleTimer);
          observer?.disconnect();
          window.removeEventListener('xpandmax:specialfollow-net', inspect);
          aborter.signal.removeEventListener('abort', abort);
        };
        const abort = () => { cleanup(); reject(new Error(tr('页面已切换，操作已取消'))); };
        const finish = value => { cleanup(); resolve(value); };
        const inspect = () => {
          if (!legacy && (!trigger.isConnected || ownedDialog.matches(closing))) return finish({ kind: 'manual' });
          if (!ownedDialog.isConnected) {
            cleanup();
            reject(new Error(tr('列表弹窗已关闭')));
            return;
          }
          // Current X web Add/Remove buttons write immediately. Do not click
          // them or treat their pressed state as a confirmed membership.
          if (!legacy && ownedDialog.querySelector('button[aria-pressed]')) return finish({ kind: 'manual' });
          const checkboxes = [...ownedDialog.querySelectorAll('[data-testid="listCell"][role="checkbox"], [role="checkbox"]')];
          const gotOwnerships = Boolean(lastOwnershipsEvent && lastOwnershipsEvent.seq > beforeOpenSeq);
          const gotMemberships = Boolean(lastMembershipsEvent && lastMembershipsEvent.seq > beforeOpenSeq);
          const ownershipsEmpty = gotOwnerships && lastOwnershipsEvent.ownedIds.size === 0;
          const emptyState = ownedDialog.querySelector('[data-testid="empty_state_button_text"]');
          if (!checkboxes.length && gotOwnerships && (ownershipsEmpty || emptyState)) {
            finish({ kind: 'empty', checkboxes: [] });
            return;
          }
          if (!checkboxes.length) return;
          if (gotOwnerships && gotMemberships) {
            finish({ kind: 'ready', checkboxes });
            return;
          }
          if ((gotOwnerships || gotMemberships) && !networkReadyAt) {
            networkReadyAt = Date.now();
            clearTimeout(settleTimer);
            settleTimer = setTimeout(() => {
              const fresh = [...ownedDialog.querySelectorAll('[data-testid="listCell"][role="checkbox"], [role="checkbox"]')];
              if (fresh.length) finish({ kind: 'ready', checkboxes: fresh });
            }, 250);
          } else if (!checkboxesSeenAt && (legacy || !networkReadyAt)) {
            checkboxesSeenAt = Date.now();
            settleTimer = setTimeout(() => {
              const fresh = [...ownedDialog.querySelectorAll('[data-testid="listCell"][role="checkbox"], [role="checkbox"]')];
              if (fresh.length) finish({ kind: 'ready', checkboxes: fresh });
            }, 700);
          }
        };
        observer = new MutationObserver(inspect);
        observer.observe(legacy ? ownedDialog : document, { childList: true, subtree: true, attributes: true,
          attributeFilter: legacy ? ['aria-checked', 'role', 'data-testid']
            : ['aria-checked', 'aria-pressed', 'role', 'data-testid', 'data-closed', 'data-ending-style'] });
        window.addEventListener('xpandmax:specialfollow-net', inspect);
        aborter.signal.addEventListener('abort', abort, { once: true });
        timer = setTimeout(() => {
          const fresh = [...ownedDialog.querySelectorAll('[data-testid="listCell"][role="checkbox"], [role="checkbox"]')];
          if (fresh.length) finish({ kind: 'ready', checkboxes: fresh });
          else if (legacy) { cleanup(); reject(new Error(tr('列表弹窗加载超时，请重试'))); }
          else finish({ kind: 'manual' });
        }, legacy ? 8000 : 2500);
        inspect();
      });

      if (readyResult.kind === 'manual') return manual();
      if (readyResult.kind === 'empty') {
        handedOff = true;
        document.documentElement.removeAttribute('data-xfc-list-menu');
        updateActionState(handle, 'error', tr('当前账号暂无列表，请先创建私密列表'));
        showToast(tr('当前账号暂无列表，请先创建一个私密列表'), 'warn');
        return;
      }

      const matches = readyResult.checkboxes.filter(cell => extractCheckboxListName(cell, legacy) === bound.name);
      if (matches.length !== 1) {
        handedOff = true;
        document.documentElement.removeAttribute('data-xfc-list-menu');
        const msg = matches.length > 1
          ? tr('发现多个名为「{name}」的列表，请在弹窗中手动勾选', { name: bound.name })
          : tr('未在弹窗中找到「{name}」，请手动勾选或在插件里重新绑定', { name: bound.name });
        updateActionState(handle, 'error', msg);
        showToast(msg, 'warn');
        return;
      }

      const targetCell = matches[0];
      const currentlyChecked = targetCell.getAttribute('aria-checked') === 'true';
      let expectedUserId;
      if (!legacy) {
        const ids = [lastMembershipsEvent, lastOwnershipsEvent]
          .filter(event => event?.seq > beforeOpenSeq && event.targetUserId).map(event => event.targetUserId);
        if (new Set(ids).size > 1 || (lastOwnershipsEvent?.seq > beforeOpenSeq && !lastOwnershipsEvent.ownedIds.has(bound.id))) return manual();
        expectedUserId = ids[0];
        if (uniqueCell(ownedDialog, bound) !== targetCell || !trigger.isConnected || ownedDialog !== findNativeDialog()) return manual();
        const confirmed = lastOwnershipsEvent?.seq > beforeOpenSeq ? lastOwnershipsEvent.membership.get(bound.id) : undefined;
        if (confirmed !== undefined && confirmed !== currentlyChecked) return manual();
        if (currentlyChecked === desired && confirmed !== desired) return manual();
      }
      if (currentlyChecked === desired) {
        setMemberCached(handle, currentlyChecked);
        const closeBtn = ownedDialog.querySelector('[data-testid="app-bar-close"]');
        if (closeBtn?.isConnected) {
          closeRequested = true;
          closeBtn.click();
          await waitFor(() => !ownedDialog.isConnected, 1500, aborter.signal).catch(() => {});
        }
        updateActionState(handle, 'done', desired ? tr('已在「{name}」中', { name: bound.name }) : tr('已移出「{name}」', { name: bound.name }));
        showToast(desired ? tr('@{h} 已在特别关注中，已同步状态', { h: handle }) : tr('@{h} 已不在特别关注中，已同步状态', { h: handle }), 'info');
        return;
      }

      const save = !legacy && findSaveButton(ownedDialog);
      if (!legacy && (!save || ownedDialog.matches(closing))) return manual();
      changedCell = targetCell;
      targetCell.click();
      const saveBtn = await waitFor(() => {
        if (!ownedDialog.isConnected) throw new Error(tr('列表弹窗提前关闭'));
        if (targetCell.getAttribute('aria-checked') !== String(desired)) return false;
        const candidate = findSaveButton(ownedDialog, legacy);
        return isButtonEnabled(candidate, legacy) ? candidate : false;
      }, 2500, aborter.signal, tr('列表勾选状态未生效，请重试'));

      if (!legacy && (!trigger.isConnected || saveBtn !== save || uniqueCell(ownedDialog, bound) !== targetCell
        || findNativeDialog() !== ownedDialog || !isButtonEnabled(saveBtn))) {
        throw new Error(tr('列表勾选状态未生效，请重试'));
      }
      const beforeSaveSeq = networkSeq;
      saveSubmitted = true;
      saveBtn.click();

      const expectedAction = desired ? 'add' : 'remove';
      const outcome = await waitFor(() => {
        const result = lastMutationEvent;
        if (result && result.seq > beforeSaveSeq && result.action === expectedAction
          && (result.listId === bound.id || (legacy && !result.listId))
          && (legacy || !expectedUserId || result.userId === expectedUserId)) {
          if (!result.ok) throw new Error(tr('X 未保存列表修改，请稍后重试'));
          return 'mutation';
        }
        if (legacy && !ownedDialog.isConnected && location.pathname !== '/i/lists/add_member') return 'closed';
        return false;
      }, 8000, aborter.signal, tr('未确认列表保存结果，请稍后重试'));
      mutationConfirmed = outcome === 'mutation';
      if (mutationConfirmed && ownedDialog.isConnected) {
        await waitFor(() => !ownedDialog.isConnected, 1800, aborter.signal).catch(() => {});
      }
      if (!legacy && getBoundList()?.id !== bound.id) return manual();
      setMemberCached(handle, desired);
      updateActionState(handle, 'done', desired ? tr('已加入「{name}」', { name: bound.name }) : tr('已移出「{name}」', { name: bound.name }));
      showToast(desired ? tr('已将 @{h} 加入特别关注', { h: handle }) : tr('已将 @{h} 移出特别关注', { h: handle }), 'success');
    } catch (error) {
      if (pickerOpened && !saveSubmitted && !aborter.signal.aborted) {
        if (changedCell?.isConnected && ownedDialog?.contains(changedCell) && changedCell.getAttribute('aria-checked') === String(desired)
          && extractCheckboxListName(changedCell) === bound.name) changedCell.click();
        return manual();
      }
      updateActionState(handle, 'error', error.message || tr('特别关注操作失败'));
      showToast(error.message || tr('特别关注操作失败'), 'warn');
    } finally {
      aborter.abort();
      if (legacy && !handedOff) {
        if (!closeRequested && !(saveSubmitted && mutationConfirmed) && ownedDialog?.isConnected) {
          ownedDialog.querySelector('[data-testid="app-bar-close"]')?.click();
        }
        if (ownedMenu?.isConnected && trigger.isConnected && trigger.getAttribute('aria-expanded') === 'true') trigger.click();
      }
      legacyTarget = null;
      if (!legacy && !pickerOpened && ownedMenu?.isConnected && !ownedMenu.matches(closing)
        && trigger?.isConnected && trigger.getAttribute('aria-expanded') === 'true') trigger.click();
      document.documentElement?.removeAttribute('data-xfc-list-menu');
      window.removeEventListener('pagehide', cancelOnLeave);
      active = false;
    }
  }

  function findHomeTablist() {
    if (!isHomePath()) return null;
    const container = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main') || document;
    const tablists = [...container.querySelectorAll('[role="tablist"]')];
    return tablists.find(list => list.querySelector('[role="tab"][data-pinned-timeline="for-you"]'))
      || tablists.find(list => list.querySelectorAll('[role="tab"]').length >= 2) || null;
  }

  function recordActiveRegularHomeTab() {
    const tablist = findHomeTablist();
    if (!tablist) return;
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];
    for (let index = 0; index <= 1 && index < tabs.length; index++) {
      if (tabs[index].getAttribute('aria-selected') === 'true') {
        rememberRegularHomeTabIndex(index);
        return;
      }
    }
  }

  // X measures the selected tab with an aria-hidden duplicate. Skip only
  // hidden descendants, never deduplicate characters in the list name.
  function tabName(tab) {
    if (!tab.querySelector('[aria-hidden="true"]')) return tab.textContent.trim();
    const text = document.createTreeWalker(tab, NodeFilter.SHOW_TEXT);
    let label = '';
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      if (!node.parentElement.closest('[aria-hidden="true"]')) label += node.data;
    }
    return label.trim();
  }

  function findPinnedTabOnHome() {
    const bound = getBoundList();
    if (!bound) return null;
    const tablist = findHomeTablist();
    if (!tablist) return null;
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];
    if (pinnedListsLive && !pinnedListsLive.some(item => item.id === bound.id)) return null;
    // 跳过索引 0/1（「为你推荐」「正在关注」），避免与同名系统标签混淆。
    // 倒序查找：置顶列表在系统主题 Tab 之后，避免命中同名主题标签。
    for (let index = tabs.length - 1; index >= 2; index--) {
      if (tabName(tabs[index]) === bound.name) return tabs[index];
    }
    return null;
  }

  function resetTablistScroll(tablist) {
    let scroller = tablist;
    while (scroller && scroller !== document.body) {
      if (typeof scroller.scrollLeft === 'number' && scroller.scrollLeft > 0) {
        scroller.scrollLeft = 0;
      }
      scroller = scroller.parentElement;
    }
  }

  function tabFlexItem(tablist, tab) {
    let node = tab;
    while (node && node.parentElement !== tablist) {
      node = node.parentElement;
    }
    return node?.parentElement === tablist ? node : null;
  }

  function clearHomeTabOrder(keep) {
    for (const node of document.querySelectorAll('[data-xfc-tab-order]')) {
      if (!keep || !keep.has(node)) node.removeAttribute('data-xfc-tab-order');
    }
  }

  function syncHomeTabOrder() {
    if (!isFeatureEnabled() || !isHomePath()) {
      clearHomeTabOrder();
      return false;
    }
    const tablist = findHomeTablist();
    const pinnedTab = findPinnedTabOnHome();
    if (!tablist || !pinnedTab) {
      clearHomeTabOrder();
      return false;
    }
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];
    if (tabs.length < 3) {
      clearHomeTabOrder();
      return false;
    }
    const firstItem = tabFlexItem(tablist, tabs[0]);
    const specialItem = tabFlexItem(tablist, pinnedTab);
    if (!firstItem || !specialItem || firstItem === specialItem) {
      clearHomeTabOrder();
      return false;
    }
    clearHomeTabOrder(new Set([firstItem, specialItem]));
    const newlyApplied = specialItem.getAttribute('data-xfc-tab-order') !== 'special';
    if (firstItem.getAttribute('data-xfc-tab-order') !== 'first') {
      firstItem.setAttribute('data-xfc-tab-order', 'first');
    }
    if (newlyApplied) {
      specialItem.setAttribute('data-xfc-tab-order', 'special');
      if (pinnedTab.getAttribute('aria-selected') === 'true') {
        resetTablistScroll(tablist);
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (tablist.isConnected) resetTablistScroll(tablist);
          });
        }
      }
    }
    return true;
  }

  function returnToRegularHomeTab() {
    const tablist = findHomeTablist();
    if (!tablist) return false;
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];
    const preferred = lastRegularHomeTabIndex === 1 && tabs[1] ? tabs[1] : tabs[0];
    if (!preferred) return false;
    pendingHomeSwitch = false;
    pendingReturnToHomeTabUntil = 0;
    suppressAutoSwitchOnce = false;
    resetTablistScroll(tablist);
    if (preferred.getAttribute('aria-selected') !== 'true') {
      preferred.click();
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (tablist.isConnected) resetTablistScroll(tablist);
      });
    }
    notify();
    return true;
  }

  function isViewingBoundListTimeline() {
    const bound = getBoundList();
    if (!bound) return false;
    if (location.pathname === `/i/lists/${bound.id}` || location.pathname.startsWith(`/i/lists/${bound.id}/`)) {
      return true;
    }
    const pinnedTab = findPinnedTabOnHome();
    return Boolean(pinnedTab && pinnedTab.getAttribute('aria-selected') === 'true');
  }

  function syncRouteState() {
    if (active || location.pathname === '/i/lists/add_member') return;
    const nowHome = isHomePath();
    if (nowHome && !lastRouteWasHome) {
      if (suppressAutoSwitchOnce) {
        pendingHomeSwitch = false;
        suppressAutoSwitchOnce = false;
      } else {
        pendingHomeSwitch = true;
      }
    } else if (!nowHome) {
      pendingHomeSwitch = false;
    }
    lastRouteWasHome = nowHome;
  }

  function tryAutoSwitchHomeTab() {
    syncRouteState();
    const reordered = syncHomeTabOrder();
    recordActiveRegularHomeTab();
    if (pendingReturnToHomeTabUntil) {
      if (Date.now() > pendingReturnToHomeTabUntil) {
        pendingReturnToHomeTabUntil = 0;
      } else if (isHomePath()) {
        const tablist = findHomeTablist();
        if (tablist) {
          const tabs = [...tablist.querySelectorAll('[role="tab"]')];
          const selected = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
          if (selected) {
            if (isViewingBoundListTimeline()) return returnToRegularHomeTab();
            pendingReturnToHomeTabUntil = 0;
          }
        }
      }
    }
    if (!pendingHomeSwitch || !isFeatureEnabled() || !isAutoSwitchEnabled()) return false;
    const tab = findPinnedTabOnHome();
    if (!tab) return false;
    pendingHomeSwitch = false;
    if (tab.getAttribute('aria-selected') !== 'true') {
      const tablist = findHomeTablist();
      if (reordered && tablist) {
        resetTablistScroll(tablist);
        tab.click();
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (tablist.isConnected) resetTablistScroll(tablist);
          });
        }
      } else {
        tab.scrollIntoView?.({ block: 'nearest', inline: 'center' });
        tab.click();
      }
      return true;
    }
    return false;
  }

  document.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const homeLink = event.target instanceof Element
      ? event.target.closest('[data-testid="AppTabBar_Home_Link"], header[role="banner"] a[href="/home"], nav a[href="/home"], a[href="/home"][aria-label="X"]')
      : null;
    if (homeLink && isFeatureEnabled() && getBoundList()
        && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      if (isHomePath() && isViewingBoundListTimeline()) {
        if (returnToRegularHomeTab()) {
          event.preventDefault();
          event.stopPropagation();
          try {
            if (window.scrollY > 0) window.scrollTo?.(0, 0);
          } catch { /* ignore */ }
        }
        return;
      }
      if (!isHomePath() && (isViewingBoundListTimeline() || !isAutoSwitchEnabled())) {
        pendingReturnToHomeTabUntil = Date.now() + 5000;
        if (isViewingBoundListTimeline()) suppressAutoSwitchOnce = true;
      }
      return;
    }
    const tab = event.target instanceof Element ? event.target.closest('[role="tablist"] [role="tab"]') : null;
    if (tab && isHomePath()) {
      pendingHomeSwitch = false;
      pendingReturnToHomeTabUntil = 0;
      suppressAutoSwitchOnce = false;
      const tablist = findHomeTablist();
      if (tablist && tablist.contains(tab)) {
        const index = [...tablist.querySelectorAll('[role="tab"]')].indexOf(tab);
        if (index === 0 || index === 1) rememberRegularHomeTabIndex(index);
      }
    }
  }, true);

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && bindModal) closeBindModal();
  });

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.channel !== CHANNEL) return;
    if (event.data.type === 'lists') {
      if (!storageLoaded) {
        pendingListMessages.push(event.data);
        if (pendingListMessages.length > 50) pendingListMessages.shift();
      } else {
        handleListsMessage(event.data);
      }
    }
  });

  window.addEventListener('popstate', () => { syncRouteState(); tryAutoSwitchHomeTab(); });
  window.addEventListener('pageshow', () => { syncRouteState(); tryAutoSwitchHomeTab(); });

  syncRouteState();

  if (globalThis.chrome?.storage?.local) {
    chrome.storage.local.get({ [STORAGE_KEY]: null }, saved => {
      if (!chrome.runtime?.lastError && saved?.[STORAGE_KEY]) {
        storageState = sanitizeStorage(saved[STORAGE_KEY]);
      }
      storageLoaded = true;
      while (pendingListMessages.length) handleListsMessage(pendingListMessages.shift());
      notify();
      tryAutoSwitchHomeTab();
    });
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area !== 'local' || !Object.hasOwn(changes, STORAGE_KEY)) return;
      storageState = sanitizeStorage(changes[STORAGE_KEY].newValue);
      storageLoaded = true;
      notify();
      tryAutoSwitchHomeTab();
    });
  } else {
    storageLoaded = true;
  }

  window.xpandmaxSpecialFollow = {
    isFeatureEnabled,
    isAutoSwitchEnabled,
    getBoundList,
    profileTrigger,
    getKnownLists,
    isMember,
    memberCount,
    state: actionState,
    bindList,
    toggle,
    openBindModal,
    closeBindModal,
    returnToRegularHomeTab,
    syncHomeTabOrder,
    isViewingBoundListTimeline,
    tryAutoSwitchHomeTab,
    lastViewer: () => storageState.lastViewerHandle,
    isLoaded: () => storageLoaded
  };
})();
