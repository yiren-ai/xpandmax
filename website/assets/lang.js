'use strict';
(() => {
  const root = document.documentElement;
  let lang = null;
  try { lang = localStorage.getItem('xpand-lang'); } catch {}
  if (lang !== 'zh' && lang !== 'en') {
    const preferred = (navigator.languages && navigator.languages[0]) || navigator.language || '';
    lang = /^zh\b/i.test(preferred) ? 'zh' : 'en';
  }
  root.dataset.lang = lang;
  root.lang = lang === 'zh' ? 'zh-CN' : 'en';
  const title = lang === 'zh' ? root.dataset.titleZh : root.dataset.titleEn;
  if (title) document.title = title;
})();
