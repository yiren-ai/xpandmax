'use strict';
const root = document.documentElement;

for (const button of document.querySelectorAll('[data-lang-switch]')) {
  button.addEventListener('click', () => {
    const lang = root.dataset.lang === 'zh' ? 'en' : 'zh';
    root.dataset.lang = lang;
    root.lang = lang === 'zh' ? 'zh-CN' : 'en';
    const title = lang === 'zh' ? root.dataset.titleZh : root.dataset.titleEn;
    if (title) document.title = title;
    try { localStorage.setItem('xpand-lang', lang); } catch {}
  });
}

const shots = document.getElementById('shots');
if (shots) {
  const tabs = [...shots.querySelectorAll('[data-shot-tab]')];
  const panels = [...shots.querySelectorAll('[data-shot]')];
  const show = name => {
    for (const tab of tabs) {
      const selected = tab.dataset.shotTab === name;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.dataset.shot !== name;
  };
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => show(tab.dataset.shotTab));
    tab.addEventListener('keydown', event => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const next = tabs[(index + step + tabs.length) % tabs.length];
      next.focus();
      show(next.dataset.shotTab);
    });
  });
  for (const note of shots.querySelectorAll('[data-note]')) {
    const panel = note.closest('[data-shot]');
    const marks = panel.querySelectorAll(`[data-mark="${note.dataset.note}"]`);
    const point = on => {
      panel.classList.toggle('is-pointing', on);
      for (const mark of marks) mark.classList.toggle('is-on', on);
    };
    note.addEventListener('mouseenter', () => point(true));
    note.addEventListener('mouseleave', () => point(false));
  }
}
