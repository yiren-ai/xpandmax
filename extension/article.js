(() => {
  'use strict';
  const i18n = globalThis.xpandmaxPageI18n || {
    english: () => false,
    t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match)),
    locale: () => 'zh-CN'
  };
  const tr = i18n.t;
  const VIEW = '[data-testid="twitterArticleReadView"]';
  const WEB_TITLE = 'h1[data-article-part="title"]';
  const TITLE = '[data-testid="twitter-article-title"], ' + WEB_TITLE;
  const BODY = '[data-testid="longformRichTextComponent"], [data-article-part="body"]';
  const TEXT = 'data-xfc-article-text';
  const MARK = 'data-xfc-article-translated';
  const BAR = 'data-xfc-article-bar';
  const enabled = new Set();
  const rendered = new WeakMap();
  const samples = new WeakMap();
  const near = new WeakSet();
  const watched = new WeakSet();
  let scheduled = false;
  let paced = null;
  let hasArticleUi = false;
  const powered = () => document.documentElement?.getAttribute('data-xfc-enabled') !== 'false';

  const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(items => {
    for (const item of items) {
      if (item.isIntersecting) near.add(item.target);
      else near.delete(item.target);
    }
    schedule();
  }, { rootMargin: '50% 0px 150% 0px' }) : null;

  function schedule(reactive) {
    if (paced) return paced(reactive);
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(render);
  }

  function sourceText(node) {
    let text = '';
    for (const child of node.childNodes) {
      if (child.nodeType !== Node.ELEMENT_NODE || !child.hasAttribute(TEXT)) text += child.textContent;
    }
    return text.trim();
  }

  function units(title, body) {
    if (body.matches('[data-article-part="body"]')) {
      // Translate leaf paragraphs only, never an embedded post or media caption.
      const selector = 'p, h2, h3, h4, h5, h6, blockquote, li';
      return [title, ...[...body.querySelectorAll(selector)].filter(node =>
        !node.querySelector(selector + ', img, video, button, code, [data-slot="embedded-tweet-frame"]')
        && !node.closest('pre, figure, [data-slot="embedded-tweet-frame"]')
        && node.closest('article') === body.closest('article'))];
    }
    const blocks = [...body.querySelectorAll('[data-block="true"]')].filter(block =>
      /^(?:H[1-6]|DIV|P|BLOCKQUOTE|LI)$/.test(block.tagName)
      && block.getAttribute('contenteditable') !== 'false' && !block.closest('pre'));
    return [title, ...blocks];
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function setMark(unit, on) {
    if (on !== unit.hasAttribute(MARK)) unit.toggleAttribute(MARK, on);
  }

  function showTranslation(unit, text) {
    let node = [...unit.children].find(child => child.hasAttribute(TEXT));
    if (!node) {
      node = document.createElement('div');
      node.setAttribute(TEXT, '');
      node.lang = 'zh-CN';
      if (unit.closest('[data-article-part]')) {
        // Modern titles can be bare text nodes, without a span to hide.
        const style = getComputedStyle(unit);
        node.style.fontSize = style.fontSize;
        node.style.lineHeight = style.lineHeight;
      }
      unit.append(node);
    }
    setText(node, text);
  }

  function pageTheme() {
    const color = getComputedStyle(document.body || document.documentElement).backgroundColor.match(/[\d.]+/g);
    return color && Number(color[0]) + Number(color[1]) + Number(color[2]) < 384
      && (color.length < 4 || Number(color[3]) > 0) ? 'dark' : 'light';
  }

  function articleKey(view) {
    const title = view.querySelector(TITLE);
    return location.pathname.match(/\/(?:status|article)\/(\d+)/)?.[1] || (title ? sourceText(title) : '');
  }

  function syncBar(view, title, progress) {
    let bar = view.querySelector(`[${BAR}]`);
    if (!progress) { bar?.remove(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.setAttribute(BAR, '');
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.setAttribute('data-xfc-article-toggle', '');
      const status = document.createElement('span');
      status.setAttribute('data-xfc-article-status', '');
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.setAttribute('data-xfc-article-retry', '');
      bar.append(toggle, status, retry);
    }
    if (title.nextElementSibling !== bar) title.after(bar);
    const theme = pageTheme();
    if (bar.dataset.xfcTheme !== theme) bar.dataset.xfcTheme = theme;
    const on = enabled.has(articleKey(view));
    const toggle = bar.querySelector('[data-xfc-article-toggle]');
    const status = bar.querySelector('[data-xfc-article-status]');
    const retry = bar.querySelector('[data-xfc-article-retry]');
    setText(toggle, on ? tr('显示原文') : tr('翻译全文'));
    toggle.setAttribute('aria-pressed', String(on));
    const blocked = on && !progress.pending && (progress.activate || progress.failed);
    setText(status, !on ? '' : progress.pending ? tr('正在翻译…') : progress.activate ? tr('首次使用需下载浏览器语言包')
      : progress.failed ? tr('{n} 段未能翻译', { n: progress.failed }) : '');
    status.hidden = !status.textContent;
    setText(retry, progress.activate ? tr('启用翻译') : tr('重试'));
    retry.hidden = !blocked;
    retry.title = blocked ? progress.error || '' : '';
  }

  function render() {
    scheduled = false;
    if (!powered()) {
      enabled.clear();
      for (const bar of document.querySelectorAll(`[${BAR}]`)) bar.remove();
      for (const unit of document.querySelectorAll(`[${MARK}]`)) setMark(unit, false);
      hasArticleUi = false;
      return;
    }
    const api = window.xpandmaxTranslations;
    const views = new Set(document.querySelectorAll(VIEW));
    for (const title of document.querySelectorAll(WEB_TITLE)) views.add(title.parentElement);
    for (const view of views) {
      const title = view.querySelector(TITLE);
      const body = view.querySelector(BODY);
      if (!title || !body) { syncBar(view, title, null); continue; }
      const on = enabled.has(articleKey(view));
      const list = on || !samples.has(view) ? units(title, body) : null;
      if (!samples.has(view) && list.length > 1) samples.set(view, list.slice(0, 12).map(sourceText).filter(Boolean));
      const sample = samples.get(view) || [];
      const foreign = api?.accepts ? sample.filter(text => api.accepts(text)) : [];
      const context = foreign.join('\n').slice(0, 2000);
      if (!foreign.length || foreign.length * 2 < sample.length) {
        syncBar(view, title, null);
        for (const unit of view.querySelectorAll(`[${MARK}]`)) setMark(unit, false);
        continue;
      }
      const progress = { pending: 0, failed: 0, activate: 0, error: '' };
      if (!on) {
        for (const unit of view.querySelectorAll(`[${MARK}]`)) setMark(unit, false);
        syncBar(view, title, progress);
        continue;
      }
      for (const unit of list) {
        if (observer && !watched.has(unit)) { watched.add(unit); observer.observe(unit); }
        const source = sourceText(unit);
        if (!source) continue;
        const done = rendered.get(unit);
        const entry = done?.source === source ? { state: 'ready', text: done.text }
          : !observer || near.has(unit) ? api.request(source, context) : api.inspect(source);
        if (entry?.state === 'ready') {
          showTranslation(unit, entry.text);
          rendered.set(unit, { source, text: entry.text });
          setMark(unit, true);
          continue;
        }
        setMark(unit, false);
        if (['queued', 'translating'].includes(entry?.state)) progress.pending++;
        else if (entry?.state === 'activate') progress.activate++;
        else if (entry?.state === 'failed') { progress.failed++; progress.error ||= entry.error || ''; }
      }
      syncBar(view, title, progress);
    }
    hasArticleUi = views.size > 0 || Boolean(document.querySelector(`[${BAR}], [${MARK}]`));
  }

  document.addEventListener('click', event => {
    const control = event.target instanceof Element ? event.target.closest('[data-xfc-article-toggle], [data-xfc-article-retry]') : null;
    if (!control) return;
    event.preventDefault();
    event.stopPropagation();
    const view = control.closest(VIEW) || control.closest('[data-xfc-article-bar]')?.parentElement;
    if (!view) return;
    const key = articleKey(view);
    if (control.hasAttribute('data-xfc-article-toggle') && enabled.has(key)) enabled.delete(key);
    else {
      enabled.add(key);
      while (enabled.size > 200) enabled.delete(enabled.values().next().value);
      window.xpandmaxTranslations?.enable();
    }
    schedule();
  }, true);
  window.addEventListener('xpandmax:translation', schedule);
  window.addEventListener('xpandmax:power', schedule);
  const hasArticleContext = () => hasArticleUi || Boolean(document.querySelector(`${VIEW}, ${WEB_TITLE}`));
  const mutationObserver = new MutationObserver(changes => {
    if (!hasArticleContext()) return;
    const themeChanged = changes.some(m => m.target === document.documentElement && m.attributeName === 'data-theme');
    schedule(!themeChanged);
  });
  mutationObserver.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-theme'] });
  paced = globalThis.xpandmaxPace?.(render, () => mutationObserver.takeRecords().length > 0 && hasArticleContext()) || null;
  schedule();
})();
