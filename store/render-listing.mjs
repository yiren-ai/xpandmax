// 渲染 Chrome 商店截图（1280×800）和小宣传图（440×280），中英各一套。
// 帖子画面用 website/assets/shots 里的真实截图，弹窗由本地插件现场渲染。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const site = path.join(root, 'website');
const out = path.join(root, 'store');
const ORIGIN = 'http://xpand.local';

const MARK = '<svg viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="13" fill="#14161b"/><path d="M32.58 24.39A11 11 0 1 1 23.66 15.47" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><circle cx="35.19" cy="12.86" r="4.6" fill="#ffc933"/></svg>';
const RING = '<svg viewBox="6.5 6.5 35 35" aria-hidden="true"><path d="M32.58 24.39A11 11 0 1 1 23.66 15.47" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><circle cx="35.19" cy="12.86" r="4.6" fill="#ffc933"/></svg>';
const TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

const SHOTS = {
  author: {
    'zh-CN': ['author.webp', 1200, 278, [['dossier', 'l'], ['relation', 'r'], ['bio', 'l']]],
    en: ['author-en.webp', 1200, 245, [['dossier', 'l'], ['bio', 'l'], ['site', 'r']]]
  },
  heat: {
    'zh-CN': ['heat.webp', 1200, 249, [['velocity', 't', 1], ['breakout', 't', 2], ['fans', 'l', 2], ['saved', 't', 3]]],
    en: ['heat-en.webp', 1200, 249, [['velocity', 't', 1], ['breakout', 't', 2], ['fans', 'l', 2], ['saved', 't', 3]]]
  },
  special: {
    'zh-CN': ['special.webp', 1200, 400, [['star', 'b'], ['pill', 'r'], ['tab', 'tl']]],
    en: ['special-en.webp', 1200, 384, [['star', 'b'], ['pill', 'r'], ['tab', 'tl']]]
  },
  quiet: {
    'zh-CN': ['quiet.webp', 1200, 474, [['nav', 'r'], ['notInterested', 'tr']]],
    en: ['quiet-en.webp', 1200, 474, [['nav', 'r'], ['notInterested', 'tr']]]
  }
};

const COPY = {
  'zh-CN': {
    slogan: '在 X 上连接更大的世界',
    scenes: [
      ['author', '还没读帖子，<em>先知道是谁在说话</em>', '粉丝、关注、注册年份、所在地和官网，直接写在名字下面。',
        ['粉丝、关注、注册年份和所在地，一眼看到', '你们的关系：互关，还是对方关注了你', '一行简介和官网，不用点进主页']],
      ['heat', '哪条帖子正在火，<em>一眼看到</em>', '每小时浏览量写在名字旁边，小号破圈、被大量收藏的帖子单独标出来。',
        ['每小时有多少人在看，越热颜色越醒目', '破圈 15x：作者只有 2,658 粉丝，浏览量是粉丝的 15 倍', '高收藏：收藏数到了点赞的一半以上']],
      ['special', '重要的人，<em>一条都不漏</em>', '给他们加颗星，帖子在信息流里高亮；首页多一个「特别关注」，只看这些人。',
        ['点一下星标，把这个人加进特别关注', '他的帖子整条高亮，名字下面带标记', '首页多一个「特别关注」，只看这些人']],
      ['quiet', '<em>少一点噪音</em>，多一点专注', '通知和私信的未读数字默认隐藏；推荐里不想看的，点 × 就走。',
        ['通知和私信不显示未读数字，想看时再点开', '推荐帖右上角的 ×，点一下就是「不感兴趣」']],
      ['popup', '每个功能，<em>一个开关</em>', '分成「信息增强」和「减少打扰」两组，用不上的关掉就行。',
        ['不用注册，不用 API Key', '数据只在你的浏览器里处理', '默认中文，底部一键切英文']]
    ]
  },
  en: {
    slogan: 'Connect with a bigger world on X',
    scenes: [
      ['author', 'Know who’s talking <em>before you read</em>', 'Followers, following, join year, location and website, right under the name.',
        ['Followers, following, join year and location at a glance', 'Their bio in one line, no profile visit needed', 'Their website, one click away']],
      ['heat', 'See which posts are <em>taking off</em>', 'Views per hour next to every name. Breakouts and much-saved posts get their own badge.',
        ['Views per hour. Hotter posts get louder colors', 'Breakout 718x: 67 followers, yet 718 times that many views', 'Saved a lot: bookmarks reach half the likes or more']],
      ['special', 'Never miss <em>the people who matter</em>', 'Star them and their posts stand out in your feed, with their own tab on Home.',
        ['Tap the star to add someone to Special Follow', 'Their posts are highlighted and tagged', 'A Special Follow tab on Home shows only them']],
      ['quiet', '<em>Less noise</em>, more focus', 'Unread counts stay hidden by default. Tap × on For You posts you don’t want.',
        ['No unread counts on notifications or messages', 'The × on For You posts means “Not interested”']],
      ['popup', 'One switch <em>per feature</em>', 'Grouped into More context and Less noise. Turn off what you don’t need.',
        ['No sign-up, no API key', 'Your data stays in your browser', 'English or Chinese, one click to switch']]
    ]
  }
};

const STYLE = `
html, body { margin: 0; width: 1280px; height: 800px; overflow: hidden; }
body { background: var(--paper); color: var(--ink); font-family: var(--sans); -webkit-font-smoothing: antialiased; }
.frame { position: relative; width: 1280px; height: 800px; box-sizing: border-box; padding: 44px 80px 40px; display: flex; flex-direction: column; overflow: hidden; }
.frame::before { content: ""; position: absolute; right: -200px; top: -280px; width: 820px; height: 660px; background: radial-gradient(closest-side, rgba(255, 201, 51, .32), rgba(255, 201, 51, 0)); pointer-events: none; }
.frame > * { position: relative; }
.brand { display: flex; align-items: center; gap: 12px; font: 700 23px/1 var(--display); letter-spacing: -.01em; }
.brand svg { width: 34px; height: 34px; }
.brand .slogan { margin-left: auto; font: 500 16px/1 var(--sans); color: var(--muted); }
.title { margin: 34px 0 0; font: 800 52px/1.14 var(--display); letter-spacing: -.025em; }
.title em { font-style: normal; background: linear-gradient(transparent 62%, var(--highlight) 62%, var(--highlight) 92%, transparent 92%); }
.sub { margin: 14px 0 0; font: 500 21px/1.5 var(--sans); color: var(--muted); max-width: 1060px; }
.stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; margin-top: 24px; }
.stage .shot-canvas { width: 1120px; }
.stage .shot-canvas img { border-radius: 14px; }
.m { border-width: 3px; border-radius: 8px; }
.d, .m .d { width: 28px; height: 28px; font-size: 15px; }
.m .d-l { left: -38px; margin-top: -14px; }
.m .d-r { right: -38px; margin-top: -14px; }
.m .d-t { top: -38px; margin-left: -14px; }
.m .d-b { bottom: -38px; margin-left: -14px; }
.m .d-tl { top: -16px; left: -16px; }
.m .d-tr { top: -26px; right: -26px; }
.notes { display: flex; gap: 32px; margin: 20px 0 0; padding: 0; list-style: none; }
.notes li { flex: 1; display: flex; gap: 12px; align-items: flex-start; font: 500 18px/28px var(--sans); color: var(--ink-2); }
.split { display: flex; align-items: center; gap: 64px; flex: 1; min-height: 0; }
.split .copy { flex: 1; }
.split .title { margin-top: 0; }
.ticks { margin: 34px 0 0; padding: 0; list-style: none; display: grid; gap: 16px; }
.ticks li { display: flex; align-items: center; gap: 14px; font: 600 20px/1.4 var(--sans); color: var(--ink-2); }
.ticks svg { width: 22px; height: 22px; padding: 5px; border-radius: 50%; background: var(--ink); color: var(--light); flex: none; }
.popup { flex: none; height: 604px; border-radius: 22px; overflow: hidden; box-shadow: 0 1px 2px rgba(20, 22, 27, .08), 0 40px 80px -36px rgba(20, 22, 27, .45); border: 1px solid #e3e2dd; }
.popup img { display: block; height: 100%; width: auto; }
.promo { position: relative; width: 440px; height: 280px; overflow: hidden; background: var(--ink); color: #fff; display: flex; align-items: center; justify-content: center; gap: 20px; }
.promo::before { content: ""; position: absolute; right: -120px; top: -150px; width: 420px; height: 380px; background: radial-gradient(closest-side, rgba(255, 201, 51, .38), rgba(255, 201, 51, 0)); }
.promo > * { position: relative; }
.promo svg { width: 92px; height: 92px; flex: none; }
.promo b { display: block; font: 800 54px/1 var(--display); letter-spacing: -.03em; }
.promo span { display: block; margin-top: 12px; font: 500 16px/1.3 var(--sans); color: #c9cbd1; }
`;

const page = body => `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/assets/site.css"><style>${STYLE}</style></head><body>${body}</body></html>`;

function shotScene(lang, [name, title, sub, notes]) {
  const [file, width, height, marks] = SHOTS[name][lang];
  const spans = marks.map(([key, side, number], index) => `<span class="m m-${key}"><b class="d d-${side}">${number || index + 1}</b></span>`).join('');
  const items = notes.map((text, index) => `<li><b class="d">${index + 1}</b><span>${text}</span></li>`).join('');
  return page(`<div class="frame"><div class="brand">${MARK}XPand<span class="slogan">${COPY[lang].slogan}</span></div>
<h1 class="title">${title}</h1><p class="sub">${sub}</p>
<div class="stage"><figure class="shot shot-${name}" style="margin:0"><div class="shot-canvas" lang="${lang}"><img src="/assets/shots/${file}" width="${width}" height="${height}" alt="">${spans}</div></figure></div>
<ol class="notes">${items}</ol></div>`);
}

function popupScene(lang, [, title, sub, ticks]) {
  const items = ticks.map(text => `<li>${TICK}<span>${text}</span></li>`).join('');
  return page(`<div class="frame"><div class="brand">${MARK}XPand<span class="slogan">${COPY[lang].slogan}</span></div>
<div class="split"><div class="copy"><h1 class="title">${title}</h1><p class="sub">${sub}</p><ul class="ticks">${items}</ul></div>
<div class="popup"><img src="/popup-${lang}.png" alt=""></div></div></div>`);
}

const promoPage = lang => page(`<div class="promo">${RING}<div><b>XPand</b><span>${COPY[lang].slogan}</span></div></div>`)
  .replace('html, body { margin: 0; width: 1280px; height: 800px;', 'html, body { margin: 0; width: 440px; height: 280px;');

async function renderPopups() {
  const extension = path.join(root, 'extension');
  const shots = {};
  for (const lang of Object.keys(COPY)) {
    const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'xpand-listing-'));
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true, viewport: { width: 340, height: 760 }, deviceScaleFactor: 2, locale: lang === 'en' ? 'en-US' : 'zh-CN', colorScheme: 'light',
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
    });
    try {
      const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
      const id = await worker.evaluate(() => chrome.runtime.id);
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${id}/popup.html`);
      await popup.evaluate(value => localStorage.setItem('xpand-lang', value), lang === 'en' ? 'en' : 'zh');
      await popup.reload();
      await popup.waitForTimeout(500);
      const height = await popup.evaluate(() => Math.ceil(document.body.scrollHeight));
      shots[lang] = await popup.screenshot({ clip: { x: 0, y: 0, width: 340, height } });
    } finally {
      await context.close();
      await fs.rm(profile, { recursive: true, force: true });
    }
  }
  return shots;
}

async function main() {
  const popups = await renderPopups();
  const browser = await chromium.launch({ channel: 'chromium' });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme: 'light' });
  let html = '';
  await context.route(`${ORIGIN}/**`, route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/page.html') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    const popup = pathname.match(/^\/popup-(.+)\.png$/);
    if (popup) return route.fulfill({ contentType: 'image/png', body: popups[popup[1]] });
    const file = path.join(site, decodeURIComponent(pathname));
    if (!file.startsWith(site + path.sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  const report = [];
  const shoot = async (markup, file, size) => {
    html = markup;
    const tab = await context.newPage();
    await tab.setViewportSize(size);
    await tab.goto(`${ORIGIN}/page.html`, { waitUntil: 'networkidle' });
    await tab.evaluate(() => document.fonts.ready);
    const check = await tab.evaluate(({ width, height }) => {
      const images = [...document.images].every(img => img.complete && img.naturalWidth > 0);
      const inside = [...document.querySelectorAll('.frame *, .promo *')].every(el => {
        const r = el.getBoundingClientRect();
        return r.width === 0 || (r.left >= 0 && r.top >= 0 && r.right <= width && r.bottom <= height);
      });
      return { images, inside };
    }, size);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await tab.screenshot({ path: file, type: 'jpeg', quality: 92 });
    await tab.close();
    report.push({ file: path.relative(root, file), ...check });
  };
  for (const [lang, { scenes }] of Object.entries(COPY)) {
    for (const [index, scene] of scenes.entries()) {
      const markup = scene[0] === 'popup' ? popupScene(lang, scene) : shotScene(lang, scene);
      await shoot(markup, path.join(out, 'screenshots', lang, `${index + 1}-${scene[0]}.jpg`), { width: 1280, height: 800 });
    }
    await shoot(promoPage(lang), path.join(out, 'promo', `${lang}-440x280.jpg`), { width: 440, height: 280 });
  }
  await browser.close();
  console.log(JSON.stringify(report));
  if (report.some(item => !item.images || !item.inside)) process.exitCode = 1;
}

await main();
