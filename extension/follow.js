(() => {
  'use strict';
  const i18n = globalThis.xpandmaxPageI18n || {
    english: () => false,
    t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match)),
    locale: () => 'zh-CN'
  };
  const tr = i18n.t;
  const states = new Map();
  const blockStates = new Map();
  let active = false;
  let clearBlockMenuWatch = null;
  const BLOCK_DIALOG_SELECTOR = '[data-testid="confirmationSheetDialog"], [data-testid="confirmationSheetConfirm"], [role="dialog"], [role="alertdialog"]';
  const closing = '[data-closed], [data-ending-style], [aria-hidden="true"], [hidden]';
  const findBlockDialog = () => [...document.querySelectorAll(BLOCK_DIALOG_SELECTOR)].find(n => !n.matches(closing));
  const activeMenu = () => {
    const menus = [...document.querySelectorAll('[role="menu"]')].filter(n => !n.matches(closing));
    return menus.length === 1 ? menus[0] : null;
  };
  const menuItems = menu => [...menu.querySelectorAll('[role="menuitem"]')].filter(node =>
    !node.disabled && !node.matches(closing) && node.getAttribute('aria-disabled') !== 'true'
    && node.closest('[role="menu"]') === menu);
  const menuBusy = () => document.documentElement.matches('[data-xfc-follow-menu], [data-xfc-list-menu], [data-xfc-block-menu]')
    || findBlockDialog() || [...document.querySelectorAll('[role="menu"]')].some(n => !n.matches(closing));

  const UNBLOCK_PATTERNS = [
    /^取消屏蔽\s/, /^解除封[锁鎖]\s/, /^unblock\s/, /^desbloquear\s/,
    /^débloquer\s/, /^sblocca\s/, /ブロックを解除/, /차단\s*해제/, /entblocken$/
  ];

  const textOf = node => node.textContent.trim().replace(/\s+/g, ' ').toLowerCase();
  const followLabels = suffix => [
    `关注 ${suffix}`, `關注 ${suffix}`, `跟隨 ${suffix}`, `追蹤 ${suffix}`, `follow ${suffix}`,
    `${suffix}さんをフォロー`, `${suffix}をフォロー`,
    `${suffix} 님 팔로우하기`, `${suffix} 님 팔로우`,
    `seguir a ${suffix}`, `seguir ${suffix}`, `suivre ${suffix}`, `${suffix} folgen`, `segui ${suffix}`
  ];
  const unfollowLabels = suffix => [
    `取消关注 ${suffix}`, `取消關注 ${suffix}`, `取消跟隨 ${suffix}`, `取消追蹤 ${suffix}`, `unfollow ${suffix}`,
    `${suffix}さんのフォローを解除`, `${suffix}のフォローを解除`,
    `${suffix} 님 언팔로우하기`, `${suffix} 님 언팔로우`,
    `dejar de seguir a ${suffix}`, `se désabonner de ${suffix}`,
    `${suffix} entfolgen`, `smetti di seguire ${suffix}`, `deixar de seguir ${suffix}`
  ];
  const blockLabels = suffix => [
    `屏蔽 ${suffix}`, `封鎖 ${suffix}`, `封锁 ${suffix}`, `block ${suffix}`,
    `${suffix}さんをブロック`, `${suffix}をブロック`,
    `${suffix} 님 차단하기`, `${suffix} 님 차단`,
    `bloquear a ${suffix}`, `bloquear ${suffix}`, `bloquer ${suffix}`, `${suffix} blockieren`, `blocca ${suffix}`
  ];
  const isUnblockText = text => UNBLOCK_PATTERNS.some(pattern => pattern.test(text));
  const containsHandle = (text, handle) => new RegExp(`@${handle}(?![a-z0-9_])`, 'i').test(text);

  function readyMenu(menu, caret, suffix, block = false) {
    if (!menu) return false;
    if (!caret.matches('[data-slot="xds-menu-trigger"]')) return true;
    // New menus can mount a placeholder before the author actions arrive.
    const labels = block ? blockLabels(suffix) : [...followLabels(suffix), ...unfollowLabels(suffix)];
    return menuItems(menu).some(node => {
      const text = textOf(node);
      return labels.includes(text) || (block && isUnblockText(text) && containsHandle(text, suffix.slice(1)));
    });
  }

  function update(handle, status, message = '') {
    states.delete(handle);
    states.set(handle, { status, message, at: Date.now() });
    while (states.size > 100) states.delete(states.keys().next().value);
    window.dispatchEvent(new Event('xpandmax:followstate'));
  }

  function updateBlock(handle, status, message = '') {
    blockStates.delete(handle);
    if (status) blockStates.set(handle, { status, message, at: Date.now() });
    while (blockStates.size > 100) blockStates.delete(blockStates.keys().next().value);
    window.dispatchEvent(new Event('xpandmax:followstate'));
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

  function belongsTo(header, handle) {
    if (!header?.isConnected) return false;
    return [...header.querySelectorAll('a[href], span')].some(node => {
      if (node.closest('[data-xfc-inline-profile]')) return false;
      if (node.tagName === 'A') {
        try {
          const url = new URL(node.getAttribute('href'), location.href);
          return url.origin === location.origin && url.pathname.replace(/^\//, '').replace(/\/$/, '').toLowerCase() === handle;
        } catch { return false; }
      }
      return node.textContent.trim().toLowerCase() === `@${handle}`;
    });
  }

  function waitFor(check, timeout, signal, eventName, timeoutMessage = tr('未确认关注结果，请稍后重试')) {
    return new Promise((resolve, reject) => {
      let observer;
      let timer;
      const cleanup = () => {
        observer?.disconnect();
        clearTimeout(timer);
        window.removeEventListener(eventName, inspect);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => { cleanup(); reject(new Error(tr('操作已取消'))); };
      const inspect = () => {
        try {
          const result = check();
          if (result) { cleanup(); resolve(result); }
        } catch (error) { cleanup(); reject(error); }
      };
      observer = new MutationObserver(inspect);
      observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-testid', 'href', 'role', 'aria-expanded', 'data-closed', 'data-ending-style', 'aria-disabled'] });
      window.addEventListener(eventName, inspect);
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => { cleanup(); reject(new Error(timeoutMessage)); }, timeout);
      inspect();
    });
  }

  function watchBlockDialogMenu({ caret, dialog }) {
    clearBlockMenuWatch?.();
    if (!dialog?.isConnected) return;
    const docEl = document.documentElement;
    docEl.setAttribute('data-xfc-block-menu', '');

    let observer = null;
    let settleTimer = null;
    let dialogClosed = false;
    let closeSent = false;
    let finished = false;

    const cleanup = () => {
      if (finished) return;
      finished = true;
      clearTimeout(settleTimer);
      observer?.disconnect();
      window.removeEventListener('pagehide', cleanup);
      docEl.removeAttribute('data-xfc-block-menu');
      if (clearBlockMenuWatch === cleanup) clearBlockMenuWatch = null;
    };

    const closeRestoredMenu = () => {
      if (finished) return;
      const menu = activeMenu();
      const expanded = Boolean(caret?.isConnected && caret.getAttribute('aria-expanded') === 'true');
      if (!menu && !expanded) {
        cleanup();
        return;
      }
      if (!closeSent && menu && expanded) {
        closeSent = true;
        caret.click();
        if (!activeMenu() && caret.getAttribute('aria-expanded') !== 'true') {
          cleanup();
          return;
        }
      }
      if (!settleTimer) {
        settleTimer = setTimeout(cleanup, 300);
      }
    };

    const inspect = () => {
      if (finished) return;
      if (!dialogClosed) {
        if (dialog.isConnected && findBlockDialog()) return;
        dialogClosed = true;
      }
      closeRestoredMenu();
    };

    observer = new MutationObserver(inspect);
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-expanded', 'role', 'data-testid']
    });
    window.addEventListener('pagehide', cleanup, { once: true });
    clearBlockMenuWatch = cleanup;
    inspect();
  }

  function resolveContext({ button, details, handle }) {
    const post = globalThis.xpandmaxWebPost?.(owningTweetArticle(button));
    if (post) return post.caret && post.handle === handle
      ? { article: owningTweetArticle(button), header: post.header, caret: post.caret } : null;
    const header = details?.closest('[data-testid="User-Name"], [data-testid="UserName"]')
      || details?.closest('[data-xfc-inline-host]')?.querySelector('[data-testid="User-Name"], [data-testid="UserName"]')
      || owningTweetArticle(button)?.querySelector('[data-testid="User-Name"], [data-testid="UserName"]');
    const article = owningTweetArticle(header);
    const caret = primaryCaret(article);
    if (!article || !belongsTo(header, handle) || article.querySelector('[data-testid="User-Name"], [data-testid="UserName"]') !== header || !caret) {
      return null;
    }
    return { header, article, caret };
  }

  async function start({ button, details, handle, getProfile }) {
    if (active || !/^[a-zA-Z0-9_]{1,15}$/.test(handle) || button?.disabled) return;
    handle = handle.toLowerCase();
    const context = resolveContext({ button, details, handle });
    const original = getProfile(handle);
    if (!context || original.following !== false || original.followRequestSent || original.followBlocked) return;
    const { header, article, caret } = context;
    if (menuBusy()) {
      update(handle, 'error', tr('请先关闭打开的菜单或弹窗，再点击关注'));
      return;
    }

    active = true;
    const aborter = new AbortController();
    let ownedMenu;
    const stillSameAuthor = () => {
      if (!button.isConnected || owningTweetArticle(button) !== article || !belongsTo(header, handle)
        || (details && details.dataset.xfcHandle !== handle)
        || (button.dataset.xfcHandle && button.dataset.xfcHandle !== handle)) {
        throw new Error(tr('页面中的作者已变化，请重新点击关注'));
      }
    };
    const cancelOnLeave = () => aborter.abort();
    window.addEventListener('pagehide', cancelOnLeave, { once: true });
    update(handle, 'pending');
    try {
      // 复用 X 原生菜单的关注动作，不保存登录信息，不自己构造写入请求。
      document.documentElement.setAttribute('data-xfc-follow-menu', '');
      caret.click();
      const suffix = `@${handle}`;
      await waitFor(() => {
        stillSameAuthor();
        if (caret.getAttribute('aria-expanded') !== 'true') return false;
        ownedMenu = activeMenu();
        return readyMenu(ownedMenu, caret, suffix);
      }, 2000, aborter.signal, 'xpandmax:profiles');
      stillSameAuthor();
      const items = menuItems(ownedMenu);
      const match = items.find(node => followLabels(suffix).includes(textOf(node)));
      if (!match) {
        const already = items.some(node => unfollowLabels(suffix).includes(textOf(node)));
        if (already) { update(handle, 'success'); return; }
        throw new Error(tr('X 当前没有提供关注入口，请打开作者主页查看'));
      }
      match.click();
      if (!caret.matches('[data-slot="xds-menu-trigger"]') && caret.getAttribute('aria-expanded') === 'true' && ownedMenu.isConnected) caret.click();
      document.documentElement.removeAttribute('data-xfc-follow-menu');
      const result = await waitFor(() => {
        stillSameAuthor();
        const profile = getProfile(handle);
        return profile.followRequestSent ? 'requested' : profile.following === true ? 'success' : false;
      }, 10000, aborter.signal, 'xpandmax:profiles');
      update(handle, result);
    } catch (error) {
      update(handle, 'error', error.message);
    } finally {
      aborter.abort();
      if (ownedMenu?.isConnected && !ownedMenu.matches(closing) && caret?.isConnected && caret.getAttribute('aria-expanded') === 'true') caret.click();
      document.documentElement.removeAttribute('data-xfc-follow-menu');
      window.removeEventListener('pagehide', cancelOnLeave);
      active = false;
    }
  }

  async function unfollow({ button, details, handle, getProfile }) {
    if (active || !/^[a-zA-Z0-9_]{1,15}$/.test(handle) || button?.disabled) return;
    handle = handle.toLowerCase();
    const context = resolveContext({ button, details, handle });
    const original = getProfile(handle);
    if (!context || original.following !== true || original.followBlocked) return;
    const { header, article, caret } = context;
    if (menuBusy()) {
      update(handle, 'unfollow-error', tr('请先关闭打开的菜单或弹窗，再点击取关'));
      return;
    }

    active = true;
    const aborter = new AbortController();
    let ownedMenu;
    const stillSameAuthor = () => {
      if (!button.isConnected || owningTweetArticle(button) !== article || !belongsTo(header, handle)
        || (details && details.dataset.xfcHandle !== handle)
        || (button.dataset.xfcHandle && button.dataset.xfcHandle !== handle)) {
        throw new Error(tr('页面中的作者已变化，请重新点击取关'));
      }
    };
    const cancelOnLeave = () => aborter.abort();
    window.addEventListener('pagehide', cancelOnLeave, { once: true });
    update(handle, 'unfollowing');
    try {
      // 复用 X 原生菜单的取消关注动作，不保存登录信息，不自己构造写入请求。
      document.documentElement.setAttribute('data-xfc-follow-menu', '');
      caret.click();
      const suffix = `@${handle}`;
      await waitFor(() => {
        stillSameAuthor();
        if (caret.getAttribute('aria-expanded') !== 'true') return false;
        ownedMenu = activeMenu();
        return readyMenu(ownedMenu, caret, suffix);
      }, 2000, aborter.signal, 'xpandmax:profiles', tr('未确认取消关注结果，请稍后重试'));
      stillSameAuthor();
      const items = menuItems(ownedMenu);
      const match = items.find(node => unfollowLabels(suffix).includes(textOf(node)));
      if (!match) {
        const already = items.some(node => followLabels(suffix).includes(textOf(node)));
        if (already) { update(handle, 'unfollowed'); return; }
        throw new Error(tr('X 当前没有提供取消关注入口，请打开作者主页查看'));
      }
      match.click();
      if (!caret.matches('[data-slot="xds-menu-trigger"]') && caret.getAttribute('aria-expanded') === 'true' && ownedMenu.isConnected) caret.click();
      document.documentElement.removeAttribute('data-xfc-follow-menu');
      await waitFor(() => {
        return getProfile(handle).following === false;
      }, 10000, aborter.signal, 'xpandmax:profiles', tr('未确认取消关注结果，请稍后重试'));
      update(handle, 'unfollowed');
    } catch (error) {
      update(handle, 'unfollow-error', error.message);
    } finally {
      aborter.abort();
      if (ownedMenu?.isConnected && !ownedMenu.matches(closing) && caret?.isConnected && caret.getAttribute('aria-expanded') === 'true') caret.click();
      document.documentElement.removeAttribute('data-xfc-follow-menu');
      window.removeEventListener('pagehide', cancelOnLeave);
      active = false;
    }
  }

  async function block({ button, details, handle, getProfile }) {
    if (active || !/^[a-zA-Z0-9_]{1,15}$/.test(handle) || button?.disabled) return;
    handle = handle.toLowerCase();
    const context = resolveContext({ button, details, handle });
    const original = getProfile(handle);
    if (!context || original.following !== true || original.followBlocked) return;
    const { header, article, caret } = context;
    if (menuBusy()) {
      updateBlock(handle, 'error', tr('请先关闭打开的菜单或弹窗，再点击屏蔽'));
      return;
    }

    active = true;
    const aborter = new AbortController();
    let ownedMenu;
    let blockHandled = false;
    const stillSameAuthor = () => {
      if (!button.isConnected || owningTweetArticle(button) !== article || !belongsTo(header, handle)
        || (details && details.dataset.xfcHandle !== handle)
        || (button.dataset.xfcHandle && button.dataset.xfcHandle !== handle)) {
        throw new Error(tr('页面中的作者已变化，请重新点击屏蔽'));
      }
    };
    const cancelOnLeave = () => aborter.abort();
    window.addEventListener('pagehide', cancelOnLeave, { once: true });
    updateBlock(handle, 'pending');
    try {
      // 复用 X 原生屏蔽入口并交由 X 原生确认弹窗执行，绝不跳过确认。
      document.documentElement.setAttribute('data-xfc-follow-menu', '');
      caret.click();
      const suffix = `@${handle}`;
      await waitFor(() => {
        stillSameAuthor();
        if (caret.getAttribute('aria-expanded') !== 'true') return false;
        ownedMenu = activeMenu();
        return readyMenu(ownedMenu, caret, suffix, true);
      }, 2000, aborter.signal, 'xpandmax:profiles', tr('未打开屏蔽确认弹窗，请稍后重试'));
      stillSameAuthor();
      const items = menuItems(ownedMenu);
      const alreadyUnblock = items.find(node => {
        const text = textOf(node);
        return containsHandle(text, handle) && isUnblockText(text);
      });
      if (alreadyUnblock) {
        updateBlock(handle, 'blocked');
        return;
      }
      const byTestId = items.find(node => {
        if (node.getAttribute('data-testid') !== 'block') return false;
        const text = textOf(node);
        return containsHandle(text, handle) && !isUnblockText(text);
      });
      const match = byTestId || items.find(node => blockLabels(suffix).includes(textOf(node)));
      if (!match) {
        throw new Error(tr('X 当前没有提供屏蔽入口，请打开作者主页查看'));
      }
      match.click();
      await waitFor(() => {
        return Boolean(
          findBlockDialog()
          || getProfile(handle).followBlocked === true
        );
      }, 3000, aborter.signal, 'xpandmax:profiles', tr('未打开屏蔽确认弹窗，请稍后重试'));
      const dialog = findBlockDialog();
      if (dialog && (caret.getAttribute('aria-expanded') === 'true' || activeMenu())) {
        watchBlockDialogMenu({ caret, dialog });
      }
      document.documentElement.removeAttribute('data-xfc-follow-menu');
      blockHandled = true;
      if (getProfile(handle).followBlocked === true) updateBlock(handle, 'blocked');
      else updateBlock(handle, '');
    } catch (error) {
      updateBlock(handle, 'error', error.message);
    } finally {
      aborter.abort();
      if (!blockHandled && ownedMenu?.isConnected && !ownedMenu.matches(closing) && caret?.isConnected && caret.getAttribute('aria-expanded') === 'true') caret.click();
      document.documentElement.removeAttribute('data-xfc-follow-menu');
      window.removeEventListener('pagehide', cancelOnLeave);
      active = false;
    }
  }

  function sync(handle, fields) {
    const state = states.get(handle);
    if (state && state.status !== 'pending' && state.status !== 'unfollowing') {
      const fresh = (key, value) => fields[key]?.at > state.at && fields[key].value === value;
      if ((state.status === 'success' && fresh('following', false))
        || (state.status === 'unfollowed' && fresh('following', true))
        || (state.status === 'requested' && (fresh('followRequestSent', false) || fresh('following', true)))
        || (state.status === 'error' && (fresh('following', true) || fresh('followRequestSent', true)))
        || (state.status === 'unfollow-error' && fresh('following', false))
        || fresh('followBlocked', true)) {
        states.delete(handle);
      }
    }
    const bState = blockStates.get(handle);
    if (bState && bState.status !== 'pending') {
      const bFresh = (key, value) => fields[key]?.at > bState.at && fields[key].value === value;
      if ((bState.status === 'blocked' && bFresh('followBlocked', false))
        || (bState.status === 'error' && (bFresh('followBlocked', true) || bFresh('following', false)))) {
        blockStates.delete(handle);
      }
    }
  }

  window.xpandmaxFollow = {
    start,
    unfollow,
    block,
    sync,
    state: handle => states.get(handle),
    blockState: handle => blockStates.get(handle)
  };
})();
