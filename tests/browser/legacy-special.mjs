import assert from 'node:assert/strict';

// Synthetic legacy X. Use real page fetch calls and the installed MV3 bridge.
// Nothing dispatches list messages directly to the isolated content script.
const viewer = 'mock_owner5';
const author = 'mock_writer5';
const viewerId = '50501';
const memberId = '50502';
const listId = '50503';
const list = { id_str: listId, name: 'VIP', mode: 'Private', pinning: true,
  user_results: { result: { core: { screen_name: viewer } } } };

// A bottom bar has no profile link. Exercise the real popup click and
// storage write for both layouts, without requesting any X operations.
async function checkNarrowBinding(context, check) {
  const worker = context.serviceWorkers()[0];
  const previous = await worker.evaluate(() => chrome.storage.local.get('specialFollowState'));
  const failures = [];
  try {
    for (const modern of [false, true]) {
      const layout = modern ? 'modern' : 'legacy';
      const page = await context.newPage();
      try {
        const known = { id: listId, name: 'VIP', mode: 'Private', pinned: true };
        await worker.evaluate(state => chrome.storage.local.set({ specialFollowState: state }), {
          lastViewerHandle: viewer,
          accounts: { [viewer]: { list: null, members: {}, knownLists: [known], manualUnbound: true } }
        });
        await page.setViewportSize({ width: 400, height: 800 });
        const nav = modern
          ? '<a href="/home"></a><a href="/notifications"></a><a href="/i/chat"></a>'
          : '<a data-testid="AppTabBar_Home_Link" href="/home"></a><a data-testid="AppTabBar_Notifications_Link" href="/notifications"></a>';
        const name = '<a href="/' + author + '">Writer</a>';
        const post = modern
          ? '<div class="@container/post"><div id="r-author">' + name + '</div><a id="r-time" href="/' + author + '/status/50504">1h</a><button aria-label="More">…</button></div>'
          : '<div data-testid="User-Name">' + name + '<a href="/' + author + '/status/50504"><time>1h</time></a></div><button data-testid="caret">…</button>';
        await page.route('https://x.com/home', route => route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><meta charset="UTF-8"><nav>' + nav + '</nav><main><article>' + post + '</article></main>'
        }));
        await page.goto('https://x.com/home');
        await page.locator('article [data-xfc-special-follow]').click({ timeout: 4000 });
        await page.locator('[data-xfc-special-modal-item]').click({ timeout: 4000 });
        const modal = await page.locator('[data-xfc-special-modal]').count();
        const toast = await page.locator('[data-xfc-special-toast]').allTextContents();
        const state = await worker.evaluate(async () => (await chrome.storage.local.get('specialFollowState')).specialFollowState);
        const account = state.accounts[viewer];
        if (modal || !toast.some(text => text.includes('已绑定') && text.includes('VIP'))
            || account?.list?.id !== listId || account.manualUnbound || state.accounts._default?.list) {
          failures.push({ layout, modal, toast, savedList: account?.list?.id });
        } else {
          check('narrow-binding-' + layout, 'Star opens picker, choice persists for the saved viewer, picker closes and confirmation appears');
        }
      } finally { await page.close(); }
    }
  } finally {
    await worker.evaluate(async old => {
      await chrome.storage.local.remove('specialFollowState');
      await chrome.storage.local.set(old);
    }, previous);
  }
  assert.deepEqual(failures, []);
}

export async function checkLegacyPicker(context, check) {
  await checkNarrowBinding(context, check);
  const page = await context.newPage();
  const url = 'https://x.com/' + author;
  const errors = [];
  const writes = [];
  let member = false;
  let scenario;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request();
    const target = new URL(req.url());
    if (target.href === url) return route.fulfill({ contentType: 'text/html', body: `
      <!doctype html><meta charset="UTF-8">
      <nav><a data-testid="AppTabBar_Profile_Link" href="/${viewer}">Me</a></nav>
      <main data-testid="primaryColumn">
        <div><button data-testid="userActions">More</button></div>
        <article><div data-testid="User-Name"><a href="/${author}">Writer</a>
        <a href="/${author}/status/50504"><time>1h</time></a></div>
        <button data-testid="caret">More</button></article>
      </main>` });
    const path = target.pathname;
    if (target.origin === 'https://x.com') {
      if (path === '/i/api/graphql/demo/PinnedTimelines') return route.fulfill({ json: { data: {
        pinned_timelines: { pinned_timelines: [{ __typename: 'ListPinnedTimeline', list }] }
      } } });
      if (path === '/i/api/1.1/lists/memberships.json') return route.fulfill({ json: { lists: member ? [list] : [] } });
      if (path === '/i/api/graphql/demo/ListOwnerships') {
        if (scenario.slow) await new Promise(resolve => setTimeout(resolve, 4000));
        return route.fulfill({ json: { data: { user: { result: { timeline: {
          entries: [{ list: { ...list, is_member: member } }]
        } } } } } });
      }
      if (['/i/api/graphql/demo/ListAddMember', '/i/api/graphql/demo/ListRemoveMember'].includes(path)) {
        writes.push({ op: path.split('/').pop(), variables: req.postDataJSON().variables });
        if (scenario.closed) return route.fulfill({ status: 204 });
        if (scenario.fatal) return route.fulfill({ json: { data: { list: null }, errors: [{ path: ['list'] }] } });
        member = path.endsWith('/ListAddMember');
        return route.fulfill({ json: { data: { list }, errors: [{ path: ['list', 'optional_field'] }] } });
      }
    }
    errors.push('Unexpected request: ' + path);
    return route.abort();
  });
  await page.goto(url);
  await page.evaluate(async ({ viewerId, memberId, listId }) => {
    window.results = [];
    window.closeClicks = 0;
    window.addEventListener('message', e => {
      if (e.data?.type === 'lists') window.results.push(e.data);
    });
    for (const trigger of document.querySelectorAll('button[data-testid]')) {
      trigger.onclick = () => {
        trigger.ariaExpanded = 'true';
        const menu = document.createElement('div');
        menu.role = 'menu';
        menu.innerHTML = '<a role="menuitem" href="/i/lists/add_member">Lists</a>';
        document.body.append(menu);
        menu.firstChild.onclick = async e => {
          e.preventDefault();
          trigger.ariaExpanded = 'false';
          menu.remove();
          const shell = document.createElement('div');
          shell.role = 'dialog';
          shell.innerHTML = '<div role="dialog"><button data-testid="app-bar-close">Close</button><button disabled>儲存</button></div>';
          const inner = shell.firstChild;
          const [close, save] = inner.querySelectorAll('button');
          close.onclick = () => { window.closeClicks++; shell.remove(); };
          document.body.append(shell);
          const variables = { userId: viewerId, isListMemberTargetUserId: memberId };
          await fetch('/i/api/1.1/lists/memberships.json?user_id=' + memberId);
          const response = await fetch('/i/api/graphql/demo/ListOwnerships?variables=' + encodeURIComponent(JSON.stringify(variables)));
          const { data } = await response.json();
          const initial = data.user.result.timeline.entries[0].list.is_member;
          const cell = document.createElement('div');
          cell.role = 'checkbox';
          cell.dataset.testid = 'listCell';
          cell.ariaChecked = String(initial);
          cell.innerHTML = '<div dir="ltr"><span>VIP</span></div>';
          cell.onclick = () => { cell.ariaChecked = String(!initial); save.disabled = false; };
          inner.append(cell);
          save.onclick = async () => {
            const op = initial ? 'ListRemoveMember' : 'ListAddMember';
            const result = await fetch('/i/api/graphql/demo/' + op, {
              method: 'POST', body: JSON.stringify({ variables: { listId, userId: memberId } })
            });
            if (result.status === 204) shell.remove();
            else if ((await result.json()).data.list) setTimeout(() => shell.remove(), 40);
          };
        };
      };
    }
    await fetch('/i/api/graphql/demo/PinnedTimelines');
  }, { viewerId, memberId, listId });
  const profile = page.locator('[data-xfc-context="profile"]');
  await page.waitForFunction(() => document.querySelector('[data-xfc-context="profile"]')?.title.includes('VIP'));
  assert.equal(await profile.evaluate(el=>getComputedStyle(el).marginBottom),'12px');
  for (scenario of [
    { name: 'profile-add', profile: true, slow: true },
    { name: 'post-remove' },
    { name: 'post-add' },
    { name: 'profile-remove', profile: true },
    { name: 'already-member', profile: true, already: true },
    { name: 'failed-remove', fatal: true },
    { name: 'closed-after-save', closed: true }
  ]) {
    const star = scenario.profile ? profile : page.locator('article [data-xfc-special-follow]');
    if (scenario.already) {
      assert.equal(await star.getAttribute('aria-pressed'), 'false');
      member = true;
    }
    const before = member;
    const previous = writes.length;
    const start = Date.now();
    await page.evaluate(() => { window.results.length = 0; window.closeClicks = 0; });
    await star.click();
    await page.waitForFunction(() => window.results.some(m => m.kind === 'ownerships')
      && !document.documentElement.hasAttribute('data-xfc-list-menu')
      && document.querySelector('[data-xfc-context="profile"]').dataset.xfcSpecialState !== 'pending');
    const result = await page.evaluate(() => ({
      target: window.results.find(m => m.kind === 'ownerships')?.targetUserId,
      mutation: window.results.find(m => m.kind === 'member-mutation')?.ok,
      dialogs: document.querySelectorAll('[role="dialog"]').length, closes: window.closeClicks,
      state: document.querySelector('[data-xfc-context="profile"]').dataset.xfcSpecialState
    }));
    const elapsedMs = Date.now() - start;
    assert.equal(result.dialogs, 0, scenario.name + ': nested picker left open');
    assert.equal(result.target, memberId);
    assert.equal(result.state, scenario.fatal ? 'error' : 'done');
    assert.equal(result.closes, scenario.already || scenario.fatal ? 1 : 0);
    if (scenario.slow) assert.ok(elapsedMs >= 4000);
    const expected = scenario.already || scenario.fatal ? before : !before;
    await page.waitForFunction(value => {
      const buttons = document.querySelectorAll('[data-xfc-special-follow]');
      return buttons.length === 2 && [...buttons].every(node => node.ariaPressed === value);
    }, String(expected));
    assert.equal(writes.length, previous + (scenario.already ? 0 : 1));
    if (!scenario.already) {
      assert.deepEqual(writes.at(-1), { op: before ? 'ListRemoveMember' : 'ListAddMember', variables: { listId, userId: memberId } });
      if (!scenario.closed) assert.equal(result.mutation, !scenario.fatal);
    }
    check('legacy-picker-' + scenario.name, { elapsedMs, ...result });
  }
  assert.deepEqual(errors, []);
  await page.close();
}
