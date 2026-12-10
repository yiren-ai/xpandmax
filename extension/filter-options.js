(() => {
  'use strict';
  const rules = globalThis.xpandmaxFilterRules;
  const $ = id => document.getElementById(id);
  const status = $('status');
  const t = globalThis.xpandmaxI18n?.t || ((text, vars = {}) => text.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match)));
  let dirty = false;
  let enabled = false;

  function fill(keywords, allowlist) {
    $('keywords').value = keywords.join('\n');
    $('allowlist').value = allowlist.map(handle => `@${handle}`).join('\n');
  }

  function stateNote() {
    return t(enabled ? '屏蔽已开启' : '屏蔽尚未开启，可在插件弹窗里打开');
  }

  function write(values, message) {
    $('settings').disabled = true;
    chrome.storage.local.set(values, () => {
      $('settings').disabled = false;
      if (chrome.runtime.lastError) { status.textContent = t('保存失败，请重试'); return; }
      dirty = false;
      status.textContent = `${message}${t('；')}${stateNote()}`;
    });
  }

  $('filter-form').addEventListener('input', () => { dirty = true; });
  $('filter-form').addEventListener('submit', event => {
    event.preventDefault();
    const keywords = rules.cleanKeywords(rules.parseLines($('keywords').value));
    const allowlist = rules.cleanHandles(rules.parseLines($('allowlist').value));
    fill(keywords, allowlist);
    write({ contentFilterKeywords: keywords, contentFilterAllowlist: allowlist },
      t('已保存 {k} 个关键词、{a} 个白名单账号', { k: keywords.length, a: allowlist.length }));
  });
  $('reset').addEventListener('click', () => {
    $('settings').disabled = true;
    chrome.storage.local.remove('contentFilterKeywords', () => {
      $('settings').disabled = false;
      if (chrome.runtime.lastError) { status.textContent = t('恢复失败，请重试'); return; }
      dirty = false;
      $('keywords').value = rules.DEFAULT_KEYWORDS.join('\n');
      status.textContent = `${t('已恢复默认关键词')}${t('；')}${stateNote()}`;
    });
  });
  chrome.storage.onChanged?.addListener?.((changes, area) => {
    if (area !== 'local') return;
    if (Object.hasOwn(changes, 'contentFilterEnabled')) enabled = changes.contentFilterEnabled.newValue === true;
    if (Object.hasOwn(changes, 'contentFilterAllowlist') && !dirty) {
      $('allowlist').value = rules.cleanHandles(changes.contentFilterAllowlist.newValue).map(handle => `@${handle}`).join('\n');
    }
  });
  chrome.storage.local.get({ contentFilterEnabled: false, contentFilterKeywords: null, contentFilterAllowlist: [] }, saved => {
    if (chrome.runtime.lastError) { status.textContent = t('读取设置失败，请重新打开'); return; }
    enabled = saved.contentFilterEnabled === true;
    const keywords = Array.isArray(saved.contentFilterKeywords) ? rules.cleanKeywords(saved.contentFilterKeywords) : [...rules.DEFAULT_KEYWORDS];
    fill(keywords, rules.cleanHandles(saved.contentFilterAllowlist));
    $('settings').disabled = false;
    status.textContent = stateNote();
  });
})();
