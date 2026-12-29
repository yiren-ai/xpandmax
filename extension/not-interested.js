(() => {
  'use strict';
  const i18n = globalThis.xpandmaxPageI18n || {
    english: () => false,
    t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match)),
    locale: () => 'zh-CN'
  };
  const tr = i18n.t;
  const states = new WeakMap();
  let active = false;

  const FOR_YOU_LABELS = new Set([
    'for you', '为你推荐', '為你推薦', 'おすすめ', '추천',
    'para ti', 'pour vous', 'für dich', 'per te', 'para você'
  ]);
  const FOLLOWING_LABELS = new Set([
    'following', '正在关注', '正在關注', '跟隨中', '追蹤中', 'フォロー中', '팔로잉',
    'siguiendo', 'abonnements', 'folge ich', 'seguiti', 'seguindo'
  ]);
  const NOT_INTERESTED_LABELS = new Set([
    'not interested in this post',
    'not interested in this tweet',
    '对这条帖子不感兴趣',
    '对此帖子不感兴趣',
    '对这条推文不感兴趣',
    '对此推文不感兴趣',
    '對這則貼文不感興趣',
    '對此貼文不感興趣',
    '對這則推文不感興趣',
    '對此推文不感興趣',
    'このポストに興味がない',
    'このツイートに興味がない',
    '이 게시물에 관심이 없음',
    '이 트윗에 관심이 없음',
    'no me interesa este post',
    'no me interesa esta publicación',
    'pas intéressé par ce post',
    'dieser post interessiert mich nicht',
    'non mi interessa questo post',
    'não tenho interesse neste post',
    'kein interesse an diesem post',
    "ce post ne m'intéresse pas",
    'il post non mi interessa',
    '이 게시물에 관심 없음',
    'esse post não me interessa'
  ]);

  const normalize = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();

  function notify() {
    window.dispatchEvent(new Event('xpandmax:notinterestedstate'));
  }

  function update(article, key, status, message = '') {
    if (!article) return;
    states.set(article, { key, status, message, at: Date.now() });
    notify();
  }

  function state(article, key) {
    const entry = article ? states.get(article) : null;
    if (!entry || entry.key !== key) return undefined;
    return entry;
  }

  function isNotInterestedMenuItem(text) {
    return NOT_INTERESTED_LABELS.has(normalize(text));
  }

  function isForYouTimeline() {
    if (!/^\/(?:home\/?)?$/i.test(location.pathname || '')) return false;
    const container = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main') || document;
    const lists = [...container.querySelectorAll('[role="tablist"]')];
    const tablist = lists.find(list => list.querySelector('[role="tab"][data-pinned-timeline="for-you"]'))
      || lists.find(list => list.querySelectorAll('[role="tab"]').length >= 2);
    if (!tablist) return false;
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];
    const selected = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
    if (!selected) return false;
    if (tablist.querySelector('[data-pinned-timeline]')) return selected.dataset.pinnedTimeline === 'for-you';
    const label = normalize(selected.textContent);
    if (FOLLOWING_LABELS.has(label)) return false;
    if (FOR_YOU_LABELS.has(label)) return true;
    return selected === tabs[0];
  }

  function primaryCaret(article) {
    const post = globalThis.xpandmaxWebPost?.(article);
    if (post) return post.caret;
    return [...article.querySelectorAll('[data-testid="caret"]')].find(node => {
      if (node.closest('article') !== article) return false;
      const quote = node.closest('[role="link"]');
      return !quote || !article.contains(quote);
    }) || null;
  }

  function waitFor(check, timeout, signal) {
    return new Promise((resolve, reject) => {
      let observer, timer;
      const cleanup = () => {
        clearTimeout(timer);
        observer?.disconnect();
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
      observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded', 'role', 'data-ending-style', 'data-closed'] });
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => { cleanup(); reject(new Error(tr('未确认操作结果，请稍后重试'))); }, timeout);
      inspect();
    });
  }

  async function start({ button, article, handle, postKey }) {
    if (active || !article?.isConnected || !button?.isConnected || button.disabled) return;
    const caret = primaryCaret(article);
    if (!caret) return;
    const openMenu = '[role="menu"]:not([data-closed], [data-ending-style], [hidden], [aria-hidden="true"])';
    if (document.documentElement.matches('[data-xfc-follow-menu], [data-xfc-block-menu], [data-xfc-list-menu]')
      || document.querySelector(openMenu + ', [role="dialog"], [role="alertdialog"]')) {
      update(article, postKey, 'error', tr('请先关闭打开的菜单或弹窗，再点击不感兴趣'));
      return;
    }

    active = true;
    const aborter = new AbortController();
    let ownedMenu;
    const stillSamePost = () => {
      const post = globalThis.xpandmaxWebPost?.(article);
      if ((post && (post.handle !== handle || post.id !== postKey || post.caret !== caret))
        || !button.isConnected || button.closest('article') !== article
        || button.dataset.xfcHandle !== handle || (button.dataset.xfcPostKey || '') !== postKey) {
        throw new Error(tr('页面中的帖子已变化，请重新点击'));
      }
    };
    const cancelOnLeave = () => aborter.abort();
    window.addEventListener('pagehide', cancelOnLeave, { once: true });
    update(article, postKey, 'pending');
    try {
      // 复用 X 原生菜单的「不感兴趣」动作，不保存登录态，不构造写入请求。
      document.documentElement.setAttribute('data-xfc-follow-menu', '');
      caret.click();
      await waitFor(() => {
        stillSamePost();
        if (caret.getAttribute('aria-expanded') !== 'true') return false;
        const menus = document.querySelectorAll(openMenu);
        if (menus.length !== 1) return false;
        ownedMenu = menus[0];
        return !caret.matches('[data-slot="xds-menu-trigger"]') || [...ownedMenu.querySelectorAll('[role="menuitem"]')]
          .some(item => isNotInterestedMenuItem(item.textContent));
      }, 2000, aborter.signal);
      stillSamePost();
      const items = [...ownedMenu.querySelectorAll('[role="menuitem"]')];
      const matching = items.filter(node => isNotInterestedMenuItem(node.textContent)
        && !node.disabled && !node.matches('[aria-disabled="true"], [hidden]'));
      const match = matching.length === 1 && matching[0];
      if (!match) {
        throw new Error(tr('X 当前没有提供「不感兴趣」入口'));
      }
      match.click();
      await waitFor(() => !ownedMenu.isConnected || !ownedMenu.matches(openMenu) || !caret.isConnected || !article.isConnected, 4000, aborter.signal);
      update(article, postKey, 'done');
    } catch (error) {
      update(article, postKey, 'error', error.message);
    } finally {
      aborter.abort();
      if (ownedMenu?.isConnected && ownedMenu.matches(openMenu) && caret?.isConnected && caret.getAttribute('aria-expanded') === 'true') caret.click();
      document.documentElement.removeAttribute('data-xfc-follow-menu');
      window.removeEventListener('pagehide', cancelOnLeave);
      active = false;
    }
  }

  window.xpandmaxNotInterested = { isForYouTimeline, isNotInterestedMenuItem, start, state };
})();
