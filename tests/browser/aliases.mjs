import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { expect } from 'playwright/test';

function contrastRatio(fgRgb, bgRgb) {
  const lum = ([r, g, b]) => {
    const ch = [r, g, b].map(v => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const l1 = lum(fgRgb);
  const l2 = lum(bgRgb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function parseColor(css) {
  const m = css.match(/rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)/);
  if (!m) throw new Error('Unparseable color: ' + css);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function composite(fg, bg) {
  const a = fg[3];
  return [
    Math.round(fg[0] * a + bg[0] * (1 - a)),
    Math.round(fg[1] * a + bg[1] * (1 - a)),
    Math.round(fg[2] * a + bg[2] * (1 - a)),
    1
  ];
}

// Minimal pure-Node PNG decoder (8-bit RGB/RGBA, non-interlaced) for real screenshot pixel checks.
function decodePng(buffer) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'Invalid PNG signature');
  let offset = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') break;
  }
  assert.equal(bitDepth, 8, `Unsupported bitDepth ${bitDepth}`);
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(bpp > 0, `Unsupported colorType ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const rowStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[pos++];
      const a = x >= bpp ? out[rowStart + x - bpp] : 0;
      const b = y > 0 ? out[rowStart - stride + x] : 0;
      const c = y > 0 && x >= bpp ? out[rowStart - stride + x - bpp] : 0;
      if (filter === 0) out[rowStart + x] = val;
      else if (filter === 1) out[rowStart + x] = (val + a) & 0xff;
      else if (filter === 2) out[rowStart + x] = (val + b) & 0xff;
      else if (filter === 3) out[rowStart + x] = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out[rowStart + x] = (val + paeth(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter ${filter}`);
    }
  }
  return {
    width, height,
    at(x, y) {
      const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
      const iy = Math.max(0, Math.min(height - 1, Math.round(y)));
      const i = iy * stride + ix * bpp;
      return [out[i], out[i + 1], out[i + 2]];
    }
  };
}

function colorDist(a, b) {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

export async function checkAliases(context, check) {
  const page = await context.newPage();
  const worker = context.serviceWorkers()[0];
  const key = 'userAlias.v1.701.702';
  let author = 'writer';
  const html = `<html lang="en"><a data-testid="AppTabBar_Profile_Link" href="/reader">Me</a>
    <article><div data-testid="User-Name"><div><a href="/writer">Writer</a></div><div>@writer</div></div></article>
    <script>fetch('/i/api/graphql/fixture/AliasUsers')</script></html>`;
  await page.route('https://x.com/home', route => route.fulfill({ contentType: 'text/html', body: html.replaceAll('/writer', '/' + author) }));
  await page.route('**/AliasUsers', route => route.fulfill({ json: { data: ['reader', author, 'second'].map((screen_name, i) =>
    ({ __typename: 'User', rest_id: String(701 + i), core: { screen_name } })) } }));
  async function waitFrame(targetPage, selector) {
    let frame;
    await expect.poll(async () => {
      for (const candidate of targetPage.frames().filter(f => f.url().includes('/alias-frame.html'))) {
        if (await candidate.locator(selector).count()) { frame = candidate; return true; }
      }
      return false;
    }).toBe(true);
    return frame;
  }
  const editor = async (targetPage = page) => {
    await targetPage.locator('[data-xfc-count-toggle]').click();
    return waitFrame(targetPage, '#edit:not([hidden])');
  };

  // 1. Cold profile with no cached viewerId and no bootstrap shows hint until CurrentProfile arrives.
  const direct = 'https://x.com/writer/status/9101';
  let bootstrap = false;
  await page.route(direct, route => route.fulfill({ contentType: 'text/html', body:
    '<html lang="en"><button data-testid="SideNav_AccountSwitcher_Button"><span>@reader</span></button>'
    + '<article><div data-testid="User-Name"><div><a href="/writer">Writer</a></div><div>@writer</div></div></article>'
    + (bootstrap ? '<script>window.__INITIAL_STATE__={entities:{users:{entities:{701:{id_str:"701",screen_name:"reader"}}}}}</script>' : '')
    + '<script>fetch("/i/api/graphql/fixture/AuthorProfile")</script></html>' }));
  await page.route('**/AuthorProfile', route => route.fulfill({ json: {data: { user_result_by_screen_name: {result: {
    id: 'VXNlcjo3MDI=', user: { core: {screen_name: 'writer'}, profile_bio: {description: 'Biography'},
      relationship_counts: {followers: 897, following: 2310} } } } } } }));
  await page.route('**/CurrentProfile', route => route.fulfill({ json: {data: { user: {result: {
    core: {screen_name:'reader'}, id: 'VXNlcjo3MDE=' } } } } }));
  await page.goto(direct);
  await page.locator('[data-xfc-count-toggle]').click();
  await expect(page.locator('[data-xfc-alias-hint]')).toContainText(/own X profile|自己的 X 主页/);
  await expect(page.locator('[data-xfc-alias="editor"]')).toHaveCount(0);
  await page.evaluate(() => fetch('/i/api/graphql/fixture/CurrentProfile'));
  await waitFrame(page, '#edit:not([hidden])');
  // Conflict check: second conflicting profile link hides editor.
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.dataset.testid = 'AppTabBar_Profile_Link';
    link.href = '/someone_else';
    document.body.append(link);
  });
  await expect(page.locator('[data-xfc-alias-hint]')).toContainText(/signed-in account|当前登录账号/);
  await expect(page.locator('[data-xfc-alias="editor"]')).toHaveCount(0);
  await page.evaluate(() => {
    document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]').remove();
    document.querySelector('[data-testid="AppTabBar_Profile_Link"]').href = '/i/user/701';
  });
  await waitFrame(page, '#edit:not([hidden])');

  // 2. Refresh WITHOUT visiting own profile and WITHOUT bootstrap still resolves viewerId from validated cache.
  await page.reload();
  await editor();
  await expect(page.locator('[data-xfc-alias-loading]')).toBeHidden();
  bootstrap = true;
  await page.reload();
  await editor();
  await expect(page.locator('[data-xfc-alias-loading]')).toBeHidden();

  // 3. Full CRUD, quota retry, conflict protection, privacy isolation, account switch, rename & delete.
  await page.goto('https://x.com/home');
  const setRemote = value => worker.evaluate(([k, v]) => chrome.storage.sync.set({ [k]: v }), [key, value]);
  const read = () => worker.evaluate(async k => (await chrome.storage.sync.get(k))[k], key);
  let frame = await editor();
  await frame.locator('#edit').click();
  const fillers = Array.from({ length: 512 }, (_, i) => 'quota-fixture-' + i);
  await worker.evaluate(keys => chrome.storage.sync.set(Object.fromEntries(keys.map(k => [k, 1]))), fillers);
  await frame.locator('input').fill('<Private>');
  await frame.locator('#save').click();
  await expect(frame.locator('#status')).toContainText(/失败|failed/);
  await expect(frame.locator('input')).toHaveValue('<Private>');
  await worker.evaluate(keys => chrome.storage.sync.remove(keys), fillers);
  await frame.locator('#save').click();
  await expect.poll(read).toBe('<Private>');
  const label = await waitFrame(page, '#name:text-is("<Private>")');
  assert.equal(await page.locator('article').textContent().then(t => t.includes('<Private>')), false);
  assert.equal(await label.locator('#name').innerHTML(), '&lt;Private&gt;');
  assert.equal(await page.evaluate(() => Array.from(window.frames).every(frame => {
    try { void frame.document; return false; }
    catch (error) { return error.name === 'SecurityError'; }
  })), true);
  await frame.locator('#edit').click();
  await frame.locator('input').fill('Draft');
  await setRemote('Work');
  await expect(frame.locator('#save')).toBeDisabled();
  await expect(frame.locator('input')).toHaveValue('Draft');
  await frame.locator('#cancel').click();
  await frame.locator('#edit').click();
  await expect(frame.locator('input')).toHaveValue('Work');
  await page.locator('[data-testid="AppTabBar_Profile_Link"]').evaluate(node => node.href = '/second');
  await expect.poll(() => frame.isDetached()).toBe(true);
  await expect(page.locator('[data-xfc-alias="label"]')).toHaveCount(0);
  author = 'renamed_writer';
  await page.reload();
  await waitFrame(page, '#name:text-is("Work")');
  frame = await editor();
  await frame.locator('#edit').click();
  await frame.locator('input').fill('');
  await frame.locator('#save').click();
  await expect.poll(read).toBeUndefined();
  await setRemote('Received');
  await waitFrame(page, '#name:text-is("Received")');
  await worker.evaluate(k => chrome.storage.sync.remove(k), key);
  await expect(page.locator('[data-xfc-alias="label"]')).toHaveCount(0);
  await frame.locator('#edit').click();
  await page.locator('[data-testid="User-Name"] a').evaluate(node => node.href = '/second');
  await expect.poll(() => frame.isDetached()).toBe(true);
  await page.locator('[data-testid="AppTabBar_Profile_Link"]').evaluate(node => node.remove());
  await expect(page.locator('[data-xfc-alias]')).toHaveCount(0);
  await page.close();

  // 4. Real X-like profile page @thsottiaux with html { color-scheme: dark } at 1200px:
  //    - Real PNG screenshot pixel checks prove ZERO white iframe backgrounds in Dark (#000) & Dim (#15202b)
  //    - Profile hero keeps "Tibo" + Verified badge glued together, with alias + Edit AFTER the badge
  //    - Sticky top bar (modern structure without h2[role="heading"]) displays alias
  //    - Quote tweet with avatar + name + Verified + @handle places alias AFTER badge and BEFORE @handle
  //    - Below-the-fold posts (4-8, separated by 1600px spacer) lazy-load via IntersectionObserver without empty iframes
  const tiboKey = 'userAlias.v1.701.888';
  const aliasText = 'OpenAi Codex负责人';
  await worker.evaluate(([k, v]) => chrome.storage.sync.set({ [k]: v }), [tiboKey, aliasText]);
  const profileUrl = 'https://x.com/thsottiaux';
  const makeTweetHtml = (i, withQuote = false) => `
    <article data-testid="tweet" data-post-index="${i}" style="padding:12px 16px;border-bottom:1px solid #2f3336">
      <div class="author-row" style="display:flex;align-items:center;justify-content:space-between">
        <div data-testid="User-Name" style="display:flex;flex-direction:row;align-items:center;flex-wrap:nowrap;min-width:0;max-width:100%;height:20px;overflow:hidden;white-space:nowrap">
          <div style="display:flex;flex-direction:column;min-width:0;flex-shrink:1">
            <a href="/thsottiaux" style="display:flex;flex-direction:column;text-decoration:none;color:inherit">
              <div style="display:flex;flex-direction:row;align-items:center;gap:2px">
                <span class="display-name">Tibo</span>
                <svg class="verified" aria-label="Verified account" width="16" height="16" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#1d9bf0"/></svg>
              </div>
            </a>
          </div>
          <div class="handle-col" style="display:flex;flex-direction:row;align-items:center;gap:4px;margin-left:4px;color:#71767b;flex-shrink:0">
            <span>@thsottiaux</span><span>·</span>
            <a href="/thsottiaux/status/${5000 + i}" style="color:inherit;text-decoration:none"><time>${i + 1}h</time></a>
          </div>
        </div>
        <button data-testid="caret" type="button" style="border:0;background:none;color:inherit">···</button>
      </div>
      <div data-testid="tweetText">Post number ${i + 1}</div>
      ${withQuote ? (i === 0 ? `
      <div role="link" data-quote-kind="wrapped-user-name" style="margin-top:8px;padding:12px;border:1px solid #2f3336;border-radius:12px">
        <div data-testid="User-Name" style="display:flex;flex-direction:row;align-items:center;flex-wrap:nowrap;min-width:0;height:20px;overflow:hidden;white-space:nowrap">
          <div class="quote-avatar" style="width:18px;height:18px;border-radius:50%;background:#333;flex:0 0 auto;margin-right:4px"></div>
          <div class="quote-meta" style="display:flex;flex-direction:row;align-items:center;flex-wrap:nowrap;min-width:0">
            <div class="quote-name-wrap" style="display:flex;flex-direction:row;align-items:center;gap:2px;flex-shrink:0">
              <span class="display-name">Tibo</span>
              <svg class="verified" aria-label="Verified account" width="16" height="16" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#1d9bf0"/></svg>
            </div>
            <div class="quote-handle" style="display:flex;flex-direction:row;align-items:center;gap:4px;margin-left:4px;color:#71767b;flex-shrink:0">
              <span>@thsottiaux</span><span>·</span><time datetime="2026-12-30T10:00:00.000Z">9h</time>
            </div>
          </div>
        </div>
        <div data-testid="tweetText">Quoted post by Tibo</div>
      </div>` : i === 1 ? `
      <div role="link" data-quote-kind="nested-link" style="margin-top:8px;padding:12px;border:1px solid #2f3336;border-radius:12px">
        <div data-testid="User-Name" style="display:flex;flex-direction:row;align-items:center;flex-wrap:nowrap;min-width:0;height:20px;overflow:hidden;white-space:nowrap">
          <div class="quote-avatar" style="width:18px;height:18px;border-radius:50%;background:#333;flex:0 0 auto;margin-right:4px"></div>
          <a href="/thsottiaux/status/5009" style="display:flex;flex-direction:row;align-items:center;flex-wrap:nowrap;min-width:0;text-decoration:none;color:inherit">
            <span class="display-name">Tibo</span>
            <svg class="verified" aria-label="Verified account" width="16" height="16" viewBox="0 0 24 24" style="margin-left:2px;flex-shrink:0"><circle cx="12" cy="12" r="10" fill="#1d9bf0"/></svg>
            <span class="quote-handle" style="margin-left:4px;color:#71767b;flex-shrink:0">@thsottiaux</span>
            <span style="margin-left:4px;color:#71767b;flex-shrink:0">·</span>
            <time datetime="2026-12-30T10:00:00.000Z" style="margin-left:4px;color:#71767b;flex-shrink:0">9h</time>
          </a>
        </div>
        <div data-testid="tweetText">Nested link quoted post by Tibo</div>
      </div>` : `
      <div role="link" data-slot="embedded-tweet-frame" data-quote-kind="embedded-frame" data-href="/thsottiaux/status/5010" style="margin-top:8px;padding:12px;border:1px solid #2f3336;border-radius:12px">
        <article>
          <div>
            <div data-anchor-to-hovered-child style="display:flex;flex-direction:row;align-items:center;flex-wrap:nowrap;min-width:0;height:20px;overflow:hidden;white-space:nowrap">
              <div class="quote-avatar" style="width:18px;height:18px;border-radius:50%;background:#333;flex:0 0 auto;margin-right:4px"></div>
              <div class="quote-meta" style="display:flex;flex-direction:row;align-items:center;flex-wrap:nowrap;min-width:0">
                <div class="quote-name-wrap" style="display:flex;flex-direction:row;align-items:center;gap:2px;flex-shrink:0">
                  <span class="display-name">Tibo</span>
                  <svg class="verified" aria-label="Verified account" width="16" height="16" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#1d9bf0"/></svg>
                </div>
                <div class="quote-handle" style="display:flex;flex-direction:row;align-items:center;gap:4px;margin-left:4px;color:#71767b;flex-shrink:0">
                  <span dir="ltr"><span>@</span><span>thsottiaux</span></span><span>·</span><time datetime="2026-12-30T10:00:00.000Z">9h</time>
                </div>
              </div>
            </div>
            <div lang="en">Embedded quote post by Tibo</div>
          </div>
        </article>
      </div>`) : ''}
    </article>`;
  const tiboHtml = `<!doctype html><html lang="en" data-theme="dark" style="color-scheme: dark"><head><meta charset="utf-8"><style>
    body { margin:0; font:15px system-ui, -apple-system, sans-serif; background:#000000; color:#e7e9ea; }
    main { width:600px; margin:0 auto; border-inline:1px solid #2f3336; }
  </style></head><body>
    <nav><a data-testid="AppTabBar_Profile_Link" href="/reader">Profile</a></nav>
    <main>
      <div class="sticky-bar" style="position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;padding:8px 16px;background:#000000">
        <div style="display:flex;align-items:center;gap:16px;min-width:0;flex:1">
          <button type="button" aria-label="Back">←</button>
          <div style="min-width:0">
            <div class="sticky-title" style="display:flex;align-items:center;gap:4px">
              <span style="font-size:20px;font-weight:700">Tibo</span>
              <svg class="sticky-verified" aria-label="Verified account" width="16" height="16" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#1d9bf0"/></svg>
            </div>
            <div style="color:#71767b;font-size:13px">3,894 posts</div>
          </div>
        </div>
        <div class="sticky-actions" style="display:flex;gap:8px;flex:0 0 auto"><button type="button">Grok</button><button type="button">Search</button></div>
      </div>
      <section class="profile-hero" style="padding:12px 16px;border-bottom:1px solid #2f3336">
        <div style="display:flex;justify-content:flex-end"><button data-slot="xds-menu-trigger" aria-haspopup="menu" type="button">···</button></div>
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px">
          <h1 style="margin:0;font-size:20px;font-weight:700">Tibo</h1>
          <svg class="hero-verified" aria-label="Verified account" width="18" height="18" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#1d9bf0"/></svg>
          <div class="hero-handle" style="flex:0 0 100%;color:#71767b"><span>@thsottiaux</span></div>
        </div>
        <div><a href="/thsottiaux/followers">1.4M Followers</a></div>
      </section>
      <div id="feed">
        ${Array.from({ length: 3 }, (_, i) => makeTweetHtml(i, true)).join('')}
        <div style="height:1600px" data-spacer></div>
        ${Array.from({ length: 5 }, (_, i) => makeTweetHtml(i + 3, false)).join('')}
      </div>
    </main>
    <script>fetch('/i/api/graphql/fixture/TiboProfile')</script>
  </body></html>`;
  const tiboPage = await context.newPage();
  await tiboPage.setViewportSize({ width: 1200, height: 850 });
  await tiboPage.route(profileUrl, route => route.fulfill({ contentType: 'text/html', body: tiboHtml }));
  await tiboPage.route('**/TiboProfile', route => route.fulfill({ json: { data: {
    user_result_by_screen_name: { result: { __typename: 'User', rest_id: '888',
      core: { screen_name: 'thsottiaux', name: 'Tibo' },
      relationship_counts: { followers: 1400000, following: 83 },
      profile_bio: { description: 'Codex & ChatGPT @OpenAI' } } }
  } } }));
  await tiboPage.goto(profileUrl);

  // Visible region immediately renders: 1 hero label + 1 sticky label + 3 visible tweets + 3 quotes = 8 ready labels!
  await expect.poll(async () => tiboPage.locator('[data-xfc-alias="label"][data-xfc-alias-ready="true"], [data-xfc-alias="sticky-label"][data-xfc-alias-ready="true"]').count()).toBe(8);
  await expect(tiboPage.locator('[data-xfc-alias="profile-editor"][data-xfc-alias-ready="true"]')).toHaveCount(1);

  // Below-the-fold posts (4-8, >1600px below viewport) must NOT create empty rendered alias iframes before scroll!
  const beforeScrollEmpty = await tiboPage.evaluate(() => {
    return [...document.querySelectorAll('article[data-post-index]')]
      .filter(a => Number(a.dataset.postIndex) >= 3)
      .filter(a => a.querySelector('[data-xfc-alias="label"]')?.dataset.xfcAliasReady === 'true').length;
  });
  assert.equal(beforeScrollEmpty, 0, 'Expected far-below-the-fold posts to stay lazy until scrolled near viewport');
  for (const f of tiboPage.frames().filter(f => f.url().includes('/alias-frame.html'))) {
    const mode = await f.evaluate(() => document.body.dataset.mode);
    if (mode === 'label' || mode === 'sticky-label') {
      assert.equal(await f.locator('#name').textContent(), aliasText, 'Found empty rendered alias iframe before scroll');
    }
  }

  // Assert Profile Hero keeps Tibo + Verified glued together on the same line, with alias + Edit AFTER Verified!
  const heroLayout = await tiboPage.locator('.profile-hero').evaluate(hero => {
    const h1 = hero.querySelector('h1').getBoundingClientRect();
    const badge = hero.querySelector('.hero-verified').getBoundingClientRect();
    const aliasBar = hero.querySelector('[data-xfc-profile-alias]').getBoundingClientRect();
    const handle = hero.querySelector('.hero-handle').getBoundingClientRect();
    return {
      h1CenterY: h1.top + h1.height / 2,
      badgeCenterY: badge.top + badge.height / 2,
      h1Right: h1.right,
      badgeLeft: badge.left,
      badgeRight: badge.right,
      aliasLeft: aliasBar.left,
      aliasTop: aliasBar.top,
      handleTop: handle.top
    };
  });
  assert.ok(Math.abs(heroLayout.h1CenterY - heroLayout.badgeCenterY) <= 4,
    `Hero Tibo and Verified split across rows: ${JSON.stringify(heroLayout)}`);
  assert.ok(heroLayout.badgeLeft >= heroLayout.h1Right - 1 && heroLayout.badgeLeft - heroLayout.h1Right <= 20,
    `Hero Verified badge separated from Tibo: ${JSON.stringify(heroLayout)}`);
  assert.ok(heroLayout.aliasLeft >= heroLayout.badgeRight - 1 || heroLayout.aliasTop >= heroLayout.badgeCenterY,
    `Hero alias appeared before Verified badge: ${JSON.stringify(heroLayout)}`);
  assert.ok(heroLayout.aliasTop < heroLayout.handleTop,
    `Hero alias should appear above @handle: ${JSON.stringify(heroLayout)}`);

  // Assert Sticky Top Bar matches modern X layout (no h2[role="heading"]) and keeps alias after Tibo + Verified.
  const stickyLayout = await tiboPage.locator('.sticky-bar').evaluate(bar => {
    const verified = bar.querySelector('.sticky-verified').getBoundingClientRect();
    const alias = bar.querySelector('[data-xfc-alias="sticky-label"]').getBoundingClientRect();
    const actions = bar.querySelector('.sticky-actions').getBoundingClientRect();
    return {
      verifiedCenterY: verified.top + verified.height / 2,
      aliasCenterY: alias.top + alias.height / 2,
      verifiedRight: verified.right,
      aliasLeft: alias.left,
      aliasRight: alias.right,
      actionsLeft: actions.left,
      aliasWidth: alias.width
    };
  });
  assert.ok(Math.abs(stickyLayout.aliasCenterY - stickyLayout.verifiedCenterY) <= 4,
    `Sticky alias not aligned on title line: ${JSON.stringify(stickyLayout)}`);
  assert.ok(stickyLayout.aliasLeft >= stickyLayout.verifiedRight - 1,
    `Sticky alias placed before Verified badge: ${JSON.stringify(stickyLayout)}`);
  assert.ok(stickyLayout.aliasRight <= stickyLayout.actionsLeft + 1,
    `Sticky alias overlapped Grok/Search actions: ${JSON.stringify(stickyLayout)}`);
  assert.ok(stickyLayout.aliasWidth >= 110, `Sticky alias width crushed: ${stickyLayout.aliasWidth}px`);

  // Assert Quote Tweet order (both DOM order and visual x coordinate) across all real X quote shapes:
  // [avatar] [Tibo] [Verified] [ALIAS] [@thsottiaux · 9h]!
  for (const kind of ['wrapped-user-name', 'nested-link', 'embedded-frame']) {
    const quoteLayout = await tiboPage.locator(`[data-quote-kind="${kind}"]`).evaluate(quote => {
      const nameEl = quote.querySelector('.display-name');
      const badgeEl = quote.querySelector('.verified');
      const aliasEl = quote.querySelector('[data-xfc-alias="label"]');
      const handleEl = quote.querySelector('.quote-handle');
      const name = nameEl.getBoundingClientRect();
      const badge = badgeEl.getBoundingClientRect();
      const aliasHost = aliasEl.getBoundingClientRect();
      const handle = handleEl.getBoundingClientRect();
      const domOrder = {
        nameBeforeBadge: Boolean(nameEl.compareDocumentPosition(badgeEl) & Node.DOCUMENT_POSITION_FOLLOWING),
        badgeBeforeAlias: Boolean(badgeEl.compareDocumentPosition(aliasEl) & Node.DOCUMENT_POSITION_FOLLOWING),
        aliasBeforeHandle: Boolean(aliasEl.compareDocumentPosition(handleEl) & Node.DOCUMENT_POSITION_FOLLOWING)
      };
      return {
        domOrder,
        nameCenterY: name.top + name.height / 2,
        aliasCenterY: aliasHost.top + aliasHost.height / 2,
        badgeRight: badge.right,
        aliasLeft: aliasHost.left,
        aliasRight: aliasHost.right,
        handleLeft: handle.left,
        aliasWidth: aliasHost.width
      };
    });
    assert.deepEqual(quoteLayout.domOrder,
      { nameBeforeBadge: true, badgeBeforeAlias: true, aliasBeforeHandle: true },
      `Quote (${kind}) DOM order invalid: ${JSON.stringify(quoteLayout)}`);
    assert.ok(Math.abs(quoteLayout.aliasCenterY - quoteLayout.nameCenterY) <= 4,
      `Quote (${kind}) alias wrapped: ${JSON.stringify(quoteLayout)}`);
    assert.ok(quoteLayout.aliasLeft >= quoteLayout.badgeRight - 1,
      `Quote (${kind}) alias rendered BEFORE Tibo/Verified: ${JSON.stringify(quoteLayout)}`);
    assert.ok(quoteLayout.aliasRight <= quoteLayout.handleLeft + 2,
      `Quote (${kind}) alias rendered AFTER @handle: ${JSON.stringify(quoteLayout)}`);
    assert.ok(quoteLayout.aliasWidth >= 120,
      `Quote (${kind}) alias width crushed: ${quoteLayout.aliasWidth}px`);
  }

  // REAL PNG SCREENSHOT PIXEL CHECKS with html { color-scheme: dark } for Dark (#000000) and Dim (#15202b)!
  const pixelSamples = {};
  for (const [themeName, bgHex, expectedRgb] of [['dark', '#000000', [0, 0, 0]], ['dim', '#15202b', [21, 32, 43]]]) {
    await tiboPage.evaluate(([t, bg]) => {
      document.documentElement.dataset.theme = t;
      document.documentElement.style.colorScheme = 'dark';
      document.body.style.backgroundColor = bg;
      document.querySelector('.sticky-bar').style.backgroundColor = bg;
    }, [themeName, bgHex]);
    const labelFrame = await waitFrame(tiboPage, 'body[data-mode="label"] #name:text-is("' + aliasText + '")');
    await expect.poll(() => labelFrame.evaluate(() => document.documentElement.dataset.theme)).toBe(themeName);
    await tiboPage.waitForTimeout(120);

    const png = decodePng(await tiboPage.screenshot({ type: 'png' }));
    const pillBox = await tiboPage.locator('article[data-post-index="0"] .author-row [data-xfc-alias="label"]').boundingBox();
    const quotePillBox = await tiboPage.locator('[data-quote-kind="wrapped-user-name"] [data-xfc-alias="label"]').boundingBox();
    const editBox = await tiboPage.locator('[data-xfc-alias="profile-editor"]').boundingBox();

    // Sample outer top-left corner pixel of pill iframe (outside rounded pill border) & Edit iframe interior.
    const pillCorner = png.at(pillBox.x + 1, pillBox.y + 1);
    const pillInner = png.at(pillBox.x + 6, pillBox.y + pillBox.height / 2);
    const quotePillCorner = png.at(quotePillBox.x + 1, quotePillBox.y + 1);
    const quotePillInner = png.at(quotePillBox.x + 6, quotePillBox.y + quotePillBox.height / 2);
    const editCorner = png.at(editBox.x + 1, editBox.y + 1);
    const editInner = png.at(editBox.x + 10, editBox.y + editBox.height / 2);

    // Must NEVER be solid white (#ffffff) or bright canvas!
    for (const [name, rgb] of [['pillCorner', pillCorner], ['pillInner', pillInner], ['quotePillCorner', quotePillCorner], ['quotePillInner', quotePillInner], ['editCorner', editCorner], ['editInner', editInner]]) {
      assert.ok(!(rgb[0] > 200 && rgb[1] > 200 && rgb[2] > 200),
        `Theme ${themeName} ${name} rendered white/bright canvas: rgb(${rgb.join(',')})`);
    }
    assert.ok(colorDist(pillCorner, expectedRgb) <= 18,
      `Theme ${themeName} pill outer corner rgb(${pillCorner.join(',')}) != page bg rgb(${expectedRgb.join(',')})`);
    assert.ok(colorDist(quotePillCorner, expectedRgb) <= 18,
      `Theme ${themeName} quote pill outer corner rgb(${quotePillCorner.join(',')}) != page bg rgb(${expectedRgb.join(',')})`);
    assert.ok(colorDist(editCorner, expectedRgb) <= 18,
      `Theme ${themeName} edit outer corner rgb(${editCorner.join(',')}) != page bg rgb(${expectedRgb.join(',')})`);

    // Verify computed text contrast against actual sampled pill interior background pixel!
    const textColor = parseColor(await labelFrame.evaluate(() => getComputedStyle(document.querySelector('#name')).color));
    const ratio = contrastRatio(textColor, pillInner);
    const quoteRatio = contrastRatio(textColor, quotePillInner);
    assert.ok(ratio >= 4.5, `Theme ${themeName} contrast ratio against sampled pixel ${ratio.toFixed(2)} < 4.5 (fg=${textColor.slice(0,3)}, bg=${pillInner})`);
    assert.ok(quoteRatio >= 4.5, `Theme ${themeName} quote contrast ratio against sampled pixel ${quoteRatio.toFixed(2)} < 4.5 (fg=${textColor.slice(0,3)}, bg=${quotePillInner})`);
    pixelSamples[themeName] = { pillCorner, pillInner, quotePillCorner, quotePillInner, editCorner, editInner, contrast: Number(ratio.toFixed(2)), quoteContrast: Number(quoteRatio.toFixed(2)) };
  }

  // Also check Light theme (#ffffff with color-scheme: light)
  await tiboPage.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
    document.documentElement.style.colorScheme = 'light';
    document.body.style.backgroundColor = '#ffffff';
    document.body.style.color = '#0f1419';
    document.querySelector('.sticky-bar').style.backgroundColor = '#ffffff';
  });
  const lightLabelFrame = await waitFrame(tiboPage, 'body[data-mode="label"] #name:text-is("' + aliasText + '")');
  await expect.poll(() => lightLabelFrame.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  const lightColors = await lightLabelFrame.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('#name'));
    return { color: cs.color, bg: cs.backgroundColor };
  });
  const lightRatio = contrastRatio(parseColor(lightColors.color), composite(parseColor(lightColors.bg), [255, 255, 255, 1]));
  assert.ok(lightRatio >= 4.5, `Light theme contrast ${lightRatio.toFixed(2)} < 4.5`);
  pixelSamples.light = { contrast: Number(lightRatio.toFixed(2)) };

  // Switch back to Dark and test profile editing updates all surfaces!
  await tiboPage.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.colorScheme = 'dark';
    document.body.style.backgroundColor = '#000000';
    document.body.style.color = '#e7e9ea';
    document.querySelector('.sticky-bar').style.backgroundColor = '#000000';
  });
  const profileEditor = await waitFrame(tiboPage, 'body[data-mode="profile-editor"] #edit:not([hidden])');
  await profileEditor.locator('#edit').click();
  await expect(tiboPage.locator('[data-xfc-alias="profile-editor"]')).toHaveAttribute('data-xfc-alias-expanded', 'true');
  await profileEditor.locator('input').fill('Codex Lead');
  await profileEditor.locator('#save').click();
  await expect.poll(() => worker.evaluate(async k => (await chrome.storage.sync.get(k))[k], tiboKey)).toBe('Codex Lead');
  await waitFrame(tiboPage, 'body[data-mode="sticky-label"] #name:text-is("Codex Lead")');
  await waitFrame(tiboPage, 'body[data-mode="label"] #name:text-is("Codex Lead")');

  // Scroll down past the 1600px spacer to posts 4-8: EVERY single one must lazy-load and complete handshake!
  await tiboPage.locator('article[data-post-index="7"]').scrollIntoViewIfNeeded();
  await expect.poll(async () => {
    const hosts = await tiboPage.locator('[data-xfc-alias="label"], [data-xfc-alias="sticky-label"]').evaluateAll(nodes =>
      nodes.map(n => n.dataset.xfcAliasReady));
    return hosts.length === 13 && hosts.every(r => r === 'true');
  }).toBe(true);
  for (const f of tiboPage.frames().filter(f => f.url().includes('/alias-frame.html'))) {
    const info = await f.evaluate(() => {
      const mode = document.body.dataset.mode;
      const el = document.querySelector('#name');
      return { mode, text: el?.textContent || '', scrollW: el?.scrollWidth || 0, clientW: el?.clientWidth || 0 };
    });
    if (info.mode === 'label' || info.mode === 'sticky-label') {
      assert.equal(info.text, 'Codex Lead', `Empty or stale alias after scroll in ${info.mode}: "${info.text}"`);
      assert.ok(info.scrollW <= info.clientW + 1, `Truncated alias after scroll: ${JSON.stringify(info)}`);
    }
  }
  assert.equal(await tiboPage.locator('article').first().textContent().then(t => t.includes('Codex Lead')), false);

  await worker.evaluate(k => chrome.storage.sync.remove(k), tiboKey);
  await tiboPage.close();

  check('private aliases', {
    summary: 'Auto viewer ID resolution, color-scheme dark transparent PNG pixel checks, hero/sticky/quote order, lazy below-the-fold scroll handshake, and isolation/conflict protection',
    pixelSamples
  });
}
