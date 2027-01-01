(() => {
  'use strict';
  const sync = globalThis.chrome?.storage?.sync;
  const local = globalThis.chrome?.storage?.local;
  if (!sync) return;
  const prefix = 'userAlias.v1.';
  const viewerCacheKey = 'aliasViewerIds.v1';
  const id = /^[1-9]\d{0,24}$/;
  const validHandle = /^[a-z0-9_]{1,15}$/;
  const validKey = /^userAlias\.v1\.[1-9]\d{0,24}\.[1-9]\d{0,24}$/;
  const values = new Map();
  const viewerCache = new Map();
  const views = new Map();
  const retryCounts = new WeakMap();
  const origin = chrome.runtime.getURL('').replace(/\/$/, '');
  const NEAR_MARGIN_PX = 400;
  let state = 'loading';
  let pending = new Map();
  const notify = () => window.dispatchEvent(new Event('xpandmax:aliases'));
  const clean = value => typeof value === 'string' && value.length <= 64 ? value.trim() : '';
  const themeScheme = theme => theme === 'light' ? 'light' : 'dark';
  const isNearViewport = node => {
    try {
      const box = node.getBoundingClientRect();
      return box.bottom >= -NEAR_MARGIN_PX && box.top <= (innerHeight || 800) + NEAR_MARGIN_PX;
    } catch { return true; }
  };
  const viewByHost = new WeakMap();
  const observer = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver(entries => {
        for (const entry of entries) {
          const view = viewByHost.get(entry.target);
          if (!view || views.get(view.parent) !== view) {
            observer.unobserve(entry.target);
            continue;
          }
          view.inView = entry.isIntersecting;
          if (entry.isIntersecting) {
            if (!view.srcSet) startFrameLoad(view);
            else if (!view.ready && !view.loadStartedAt) view.loadStartedAt = Date.now();
          }
        }
      }, { rootMargin: `${NEAR_MARGIN_PX}px 0px` })
    : null;

  function update(key, value) {
    const name = clean(value);
    if (name) values.set(key, name);
    else values.delete(key);
  }
  function loadViewerCache(raw) {
    viewerCache.clear();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    for (const [rawHandle, rawId] of Object.entries(raw)) {
      const handle = typeof rawHandle === 'string' ? rawHandle.toLowerCase() : '';
      if (validHandle.test(handle) && typeof rawId === 'string' && id.test(rawId)) {
        viewerCache.delete(handle);
        viewerCache.set(handle, rawId);
        if (viewerCache.size > 20) viewerCache.delete(viewerCache.keys().next().value);
      }
    }
  }
  function cachedViewerId(handle) {
    const normalized = typeof handle === 'string' ? handle.toLowerCase() : '';
    return validHandle.test(normalized) ? (viewerCache.get(normalized) || '') : '';
  }
  function rememberViewer(handle, viewerId) {
    const normalized = typeof handle === 'string' ? handle.toLowerCase() : '';
    if (!validHandle.test(normalized) || typeof viewerId !== 'string' || !id.test(viewerId)) return;
    if (viewerCache.get(normalized) === viewerId) return;
    for (const [existingHandle, existingId] of [...viewerCache.entries()]) {
      if (existingId === viewerId && existingHandle !== normalized) viewerCache.delete(existingHandle);
    }
    viewerCache.delete(normalized);
    viewerCache.set(normalized, viewerId);
    while (viewerCache.size > 20) viewerCache.delete(viewerCache.keys().next().value);
    if (local?.set) {
      try {
        local.set({ [viewerCacheKey]: Object.fromEntries(viewerCache) }, () => { void chrome.runtime?.lastError; });
      } catch { /* ignore storage errors */ }
    }
  }
  async function load() {
    state = 'loading';
    pending = new Map();
    const tasks = [sync.get(null)];
    if (local?.get) tasks.push(local.get(viewerCacheKey).catch(() => ({})));
    try {
      const [items, localItems] = await Promise.all(tasks);
      values.clear();
      for (const [key, value] of Object.entries(items)) if (validKey.test(key)) update(key, value);
      for (const [key, value] of pending) update(key, value);
      if (localItems && Object.hasOwn(localItems, viewerCacheKey)) loadViewerCache(localItems[viewerCacheKey]);
      state = 'ready';
    } catch { state = 'error'; }
    pending = null;
    notify();
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync') {
      let touched = false;
      for (const [key, change] of Object.entries(changes)) {
        if (!validKey.test(key)) continue;
        pending?.set(key, change.newValue);
        update(key, change.newValue);
        touched = true;
      }
      if (touched) notify();
      return;
    }
    if (area === 'local' && Object.hasOwn(changes, viewerCacheKey)) {
      loadViewerCache(changes[viewerCacheKey].newValue);
      notify();
    }
  });
  load();

  function key(viewer, author) {
    return typeof viewer === 'string' && typeof author === 'string' && id.test(viewer) && id.test(author)
      && viewer !== author ? prefix + viewer + '.' + author : null;
  }
  function has(storageKey) {
    return values.has(storageKey);
  }
  function remove(view) {
    observer?.unobserve(view.host);
    viewByHost.delete(view.host);
    view.port?.close();
    view.port = null;
    view.host.remove();
    if (views.get(view.parent) === view) views.delete(view.parent);
  }
  function isLabelMode(mode) {
    return mode === 'label' || mode === 'sticky-label';
  }
  function isEditorMode(mode) {
    return mode === 'editor' || mode === 'profile-editor';
  }
  function syncScheme(view, theme) {
    const scheme = themeScheme(theme);
    view.host.style.colorScheme = scheme;
    view.frame.style.colorScheme = scheme;
  }
  function applyDimensions(view, data) {
    if (!data || typeof data !== 'object') return;
    if (typeof data.expanded === 'boolean') {
      view.expanded = data.expanded;
      if (view.mode === 'profile-editor') {
        view.host.dataset.xfcAliasExpanded = String(data.expanded);
      }
    }
    if (isLabelMode(view.mode)) {
      const maxW = view.mode === 'sticky-label' ? 220 : 340;
      if (Number.isFinite(data.width) && data.width > 0) {
        const w = Math.max(24, Math.min(maxW, Math.ceil(data.width)));
        view.host.style.width = w + 'px';
      }
      if (Number.isFinite(data.height) && data.height > 0) {
        const h = Math.max(18, Math.min(24, Math.ceil(data.height)));
        view.host.style.height = h + 'px';
      }
    } else if (view.mode === 'profile-editor') {
      if (view.expanded) {
        view.host.style.width = '100%';
      } else if (Number.isFinite(data.width) && data.width > 0) {
        const w = Math.max(56, Math.min(260, Math.ceil(data.width)));
        view.host.style.width = w + 'px';
      }
      if (Number.isFinite(data.height) && data.height > 0) {
        const h = Math.max(26, Math.min(180, Math.ceil(data.height)));
        view.host.style.height = h + 'px';
      }
    } else if (view.mode === 'editor') {
      if (Number.isFinite(data.height) && data.height > 0) {
        const h = Math.max(28, Math.min(180, Math.ceil(data.height)));
        view.host.style.height = h + 'px';
      }
    }
  }
  function send(view, result) {
    if (!view.port) return;
    if (view.currentKey() !== view.key) { remove(view); return; }
    view.port.postMessage({
      mode: view.mode,
      handle: view.handle,
      value: values.get(view.key) || '',
      state,
      result,
      theme: view.theme || 'light',
      english: globalThis.xpandmaxPageI18n?.english() || false
    });
  }
  async function act(view, data) {
    const current = () => views.get(view.parent) === view && view.host.parentElement === view.parent
      && !view.parent.closest('[hidden]') && view.currentKey() === view.key;
    if (!isEditorMode(view.mode) || view.busy) return;
    if (!current()) { remove(view); notify(); return; }
    if (state === 'error' && data?.retry) { await load(); return; }
    if (state !== 'ready' || typeof data?.draft !== 'string' || data.draft.length > 64
        || typeof data.base !== 'string') return;
    view.busy = true;
    try {
      const latest = clean((await sync.get(view.key))[view.key]);
      if (!current()) { remove(view); return; }
      if (latest !== data.base) {
        update(view.key, latest);
        send(view, 'conflict');
      } else {
        const name = clean(data.draft);
        if (name) await sync.set({ [view.key]: name });
        else await sync.remove(view.key);
        if (current()) send(view, 'saved');
      }
    } catch { if (current()) send(view, 'failed'); }
    finally { view.busy = false; notify(); }
  }
  function placeHost(parent, host, after, before) {
    if (before && before.parentElement === parent) {
      if (host.nextElementSibling !== before || host.parentElement !== parent) {
        parent.insertBefore(host, before);
      }
      return;
    }
    if (after && after.parentElement === parent) {
      if (after.nextElementSibling !== host) after.insertAdjacentElement('afterend', host);
      return;
    }
    if (host.parentElement !== parent) parent.append(host);
  }
  function startFrameLoad(view) {
    if (view.srcSet || views.get(view.parent) !== view) return;
    view.srcSet = true;
    view.loadStartedAt = Date.now();
    syncScheme(view, view.theme);
    const frame = view.frame;
    if (!frame.isConnected) view.shadow.append(frame);
    frame.src = chrome.runtime.getURL('alias-frame.html')
      + '?theme=' + encodeURIComponent(view.theme || 'light')
      + '#' + view.nonce;
  }
  function mount(parent, mode, storageKey, handle, currentKey, live, options = {}) {
    if (isLabelMode(mode) && !values.has(storageKey)) {
      const stale = views.get(parent);
      if (stale && isLabelMode(stale.mode)) remove(stale);
      return null;
    }
    const theme = options.theme || 'light';
    const after = options.after || null;
    const before = options.before || null;
    let view = views.get(parent);
    if (view && (view.key !== storageKey || view.host.parentElement !== parent
        || view.handle !== handle || view.mode !== mode
        || (view.srcSet && !view.frame.isConnected))) {
      remove(view);
      view = null;
    }
    // Only retry if the iframe has actually entered near-viewport and started loading.
    if (view && !view.ready && view.srcSet && view.inView && view.loadStartedAt
        && Date.now() - view.loadStartedAt > 1500) {
      const retries = retryCounts.get(parent) || 0;
      if (retries < 3) {
        retryCounts.set(parent, retries + 1);
        remove(view);
        view = null;
      }
    }
    const version = JSON.stringify([state, values.get(storageKey), globalThis.xpandmaxPageI18n?.english(), theme]);
    if (view) {
      view.currentKey = currentKey;
      view.theme = theme;
      syncScheme(view, theme);
      placeHost(parent, view.host, after, before);
      live.add(view);
      const near = isEditorMode(mode) || isNearViewport(parent);
      if (near) view.inView = true;
      if (!view.srcSet && near) startFrameLoad(view);
      else if (view.version !== version) { view.version = version; send(view); }
      return view.host;
    }
    const host = document.createElement('span');
    host.setAttribute('data-xfc-alias', mode);
    host.dataset.xfcAliasReady = 'false';
    if (mode === 'profile-editor') host.dataset.xfcAliasExpanded = 'false';
    const shadow = host.attachShadow({ mode: 'closed' });
    const frame = document.createElement('iframe');
    const hint = document.createElement('span');
    if (isEditorMode(mode)) {
      hint.textContent = globalThis.xpandmaxPageI18n?.english()
        ? 'Loading private alias editor… If it stays here, reload XPand and refresh this tab.'
        : '正在加载私人备注编辑器… 若一直停在这里，请重新加载 XPand 并刷新此页。';
      hint.setAttribute('role', 'status');
      hint.setAttribute('data-xfc-alias-loading', '');
      host.append(hint);
      shadow.append(document.createElement('slot'));
    }
    const nonce = crypto.randomUUID();
    const scheme = themeScheme(theme);
    frame.title = globalThis.xpandmaxPageI18n?.english() ? 'Private alias' : '私人备注名';
    frame.setAttribute('allowtransparency', 'true');
    frame.style.cssText = `width:100%;height:100%;border:0;display:block;background:transparent;color-scheme:${scheme}`;
    host.style.colorScheme = scheme;
    if (isLabelMode(mode)) frame.tabIndex = -1;
    view = {
      parent, host, shadow, frame, nonce, mode, key: storageKey, currentKey, handle, version, theme,
      ready: false, expanded: false, srcSet: false, inView: false, loadStartedAt: 0
    };
    frame.addEventListener('load', () => {
      if (views.get(parent) !== view || !frame.contentWindow) return;
      const channel = new MessageChannel();
      view.port?.close();
      view.port = channel.port1;
      view.ready = false;
      host.dataset.xfcAliasReady = 'false';
      if (isEditorMode(mode)) {
        hint.hidden = false;
        frame.style.visibility = 'hidden';
        frame.style.width = '1px';
        frame.style.height = '1px';
      }
      view.port.onmessage = event => {
        const data = event.data;
        if (!data || typeof data !== 'object') return;
        if (data.ready === true) {
          view.ready = true;
          retryCounts.delete(parent);
          host.dataset.xfcAliasReady = 'true';
          applyDimensions(view, data);
          if (isEditorMode(mode)) {
            hint.hidden = true;
            frame.style.visibility = 'visible';
            frame.style.width = '100%';
            frame.style.height = '100%';
          }
          return;
        }
        if (data.resize === true) {
          applyDimensions(view, data);
          return;
        }
        act(view, data);
      };
      frame.contentWindow.postMessage({ nonce }, origin, [channel.port2]);
      send(view);
    });
    views.set(parent, view);
    viewByHost.set(host, view);
    live.add(view);
    placeHost(parent, host, after, before);
    if (isLabelMode(mode) && observer) observer.observe(host);
    if (isEditorMode(mode) || !observer || isNearViewport(parent)) {
      view.inView = true;
      startFrameLoad(view);
    }
    return host;
  }
  function prune(live) {
    for (const view of views.values()) if (!live.has(view)) remove(view);
  }
  globalThis.xpandmaxAliases = { key, has, cachedViewerId, rememberViewer, mount, prune };
})();
