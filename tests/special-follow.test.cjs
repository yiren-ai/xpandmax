const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const bridgeCode = fs.readFileSync('extension/bridge.js', 'utf8');
const settingsCode = fs.readFileSync('extension/settings.js', 'utf8');
const specialFollowCode = fs.readFileSync('extension/special-follow.js', 'utf8');
const followCode = fs.readFileSync('extension/follow.js', 'utf8');
const notInterestedCode = fs.readFileSync('extension/not-interested.js', 'utf8');
const contentCode = fs.readFileSync('extension/content.js', 'utf8');
const popupHtml = fs.readFileSync('extension/popup.html', 'utf8');
const popupCode = fs.readFileSync('extension/popup.js', 'utf8');
const css = fs.readFileSync('extension/content.css', 'utf8');

const tick = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));

function setupPage({ html = '', url = 'https://x.com/home', saved = {}, deferredStorage = false, withBridge = false } = {}) {
  const dom = new JSDOM(`<style>${css}</style>${html}`, { url, runScripts: 'outside-only' });
  const w = dom.window;
  const observers = [];
  const NativeObserver = w.MutationObserver;
  w.MutationObserver = class extends NativeObserver {
    constructor(cb) { super(cb); observers.push(this); }
  };
  const close = w.close.bind(w);
  w.close = () => { observers.forEach(observer => observer.disconnect()); close(); };
  w.requestAnimationFrame = cb => w.setTimeout(cb, 0);
  w.scrollIntoView = () => {};
  w.HTMLElement.prototype.scrollIntoView = () => {};
  const stored = { ...saved };
  const writes = [];
  const listeners = [];
  let finishStorage = [];
  w.chrome = {
    runtime: {},
    storage: {
      local: {
        get(defaults, cb) {
          const run = () => {
            const result = {};
            for (const [k, v] of Object.entries(defaults)) result[k] = Object.hasOwn(stored, k) ? stored[k] : v;
            cb(result);
          };
          if (deferredStorage) finishStorage.push(run);
          else run();
        },
        set(values, cb) {
          Object.assign(stored, values);
          writes.push(JSON.parse(JSON.stringify(values)));
          if (cb) cb();
        }
      },
      onChanged: {
        addListener(cb) { listeners.push(cb); }
      }
    }
  };
  const emitStorageChange = (key, newValue) => {
    stored[key] = newValue;
    for (const cb of listeners) cb({ [key]: { newValue } }, 'local');
  };
  const sendLists = payload => {
    w.dispatchEvent(new w.MessageEvent('message', {
      data: { channel: 'x-follower-count-v1', type: 'lists', ...payload },
      origin: 'https://x.com',
      source: w
    }));
  };
  const sendCounts = users => {
    w.dispatchEvent(new w.MessageEvent('message', {
      data: { channel: 'x-follower-count-v1', type: 'counts', users },
      origin: 'https://x.com',
      source: w
    }));
  };
  if (withBridge) w.eval(bridgeCode);
  w.eval(settingsCode);
  w.eval(followCode);
  w.eval(notInterestedCode);
  w.eval(specialFollowCode);
  w.eval(contentCode);
  return {
    dom,
    w,
    stored,
    writes,
    emitStorageChange,
    sendLists,
    sendCounts,
    flushStorage: () => { while (finishStorage.length) finishStorage.shift()(); }
  };
}

test('bridge 只读提取置顶列表、成员与外层时间线作者，不误收转推与引用作者，并支持重放', async () => {
  const dom = new JSDOM('', { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  const messages = [];
  w.postMessage = data => messages.push(data);
  const pinnedPayload = {
    data: {
      pinned_timelines: {
        pinned_timelines: [
          { __typename: 'TagPinnedTimeline', name: 'AI', tab_label: 'AI' },
          {
            __typename: 'ListPinnedTimeline',
            list: {
              id_str: '2129085444763869289',
              name: '特别关注',
              mode: 'Private',
              pinning: true,
              member_count: 2,
              user_results: { result: { core: { screen_name: 'yiren_ai' } } }
            }
          }
        ]
      }
    }
  };
  const timelinePayload = {
    data: {
      list: {
        tweets_timeline: {
          timeline: {
            instructions: [{
              type: 'TimelineAddEntries',
              entries: [
                {
                  entryId: 'tweet-1',
                  content: {
                    itemContent: {
                      itemType: 'TimelineTweet',
                      tweet_results: {
                        result: {
                          __typename: 'Tweet',
                          rest_id: '1',
                          core: { user_results: { result: { core: { screen_name: 'MemberA' } } } },
                          legacy: {
                            created_at: new Date().toUTCString(),
                            retweeted_status_result: {
                              result: { core: { user_results: { result: { core: { screen_name: 'RetweetedNonMember' } } } } }
                            }
                          },
                          quoted_status_result: {
                            result: { core: { user_results: { result: { core: { screen_name: 'QuotedNonMember' } } } } }
                          }
                        }
                      }
                    }
                  }
                },
                {
                  entryId: 'promoted-tweet-2',
                  content: {
                    itemContent: {
                      itemType: 'TimelineTweet',
                      promotedMetadata: { impressionId: 'ad' },
                      tweet_results: {
                        result: {
                          __typename: 'Tweet',
                          rest_id: '2',
                          core: { user_results: { result: { core: { screen_name: 'AdAccount' } } } }
                        }
                      }
                    }
                  }
                }
              ]
            }]
          }
        }
      }
    }
  };
  const addMutationPayload = {
    data: { list: { id_str: '2129085444763869289', name: '特别关注', mode: 'Private', member_count: 3 } },
    errors: [{ message: 'BadRequest: DecodeException', path: ['list', 'default_banner_media_results', 'result'], code: 214 }]
  };
  const failedRemovePayload = {
    data: { list: null },
    errors: [{ message: 'Denied', path: ['list'] }]
  };
  const responses = new Map([
    ['https://x.com/i/api/graphql/abc/PinnedTimelines?variables=%7B%7D', pinnedPayload],
    ['https://x.com/i/api/graphql/abc/ListLatestTweetsTimeline?variables=%7B%22listId%22%3A%222129085444763869289%22%7D', timelinePayload],
    ['https://x.com/i/api/graphql/abc/ListAddMember', addMutationPayload],
    ['https://x.com/i/api/graphql/abc/ListRemoveMember', failedRemovePayload]
  ]);
  w.fetch = async url => {
    const payload = responses.get(url);
    return { ok: true, url, clone: () => ({ json: async () => structuredClone(payload) }) };
  };
  try {
    w.eval(bridgeCode);
    await w.fetch('https://x.com/i/api/graphql/abc/PinnedTimelines?variables=%7B%7D');
    await w.fetch('https://x.com/i/api/graphql/abc/ListLatestTweetsTimeline?variables=%7B%22listId%22%3A%222129085444763869289%22%7D');
    await w.fetch('https://x.com/i/api/graphql/abc/ListAddMember', {
      method: 'POST',
      body: JSON.stringify({ variables: { listId: '2129085444763869289', userId: '998877' } })
    });
    await w.fetch('https://x.com/i/api/graphql/abc/ListRemoveMember', {
      method: 'POST',
      body: JSON.stringify({ variables: { listId: '2129085444763869289', userId: '998877' } })
    });
    await tick();
    const listMsgs = messages.filter(m => m.type === 'lists');
    const pinned = listMsgs.find(m => m.kind === 'pinned');
    assert.equal(pinned.lists.length, 1);
    assert.equal(pinned.lists[0].id, '2129085444763869289');
    assert.equal(pinned.lists[0].mode, 'Private');
    assert.equal(pinned.lists[0].ownerHandle, 'yiren_ai');

    const timeline = listMsgs.find(m => m.kind === 'timeline');
    assert.deepEqual(Array.from(timeline.handles), ['membera']);

    const addMutation = listMsgs.find(m => m.kind === 'member-mutation' && m.action === 'add');
    assert.equal(addMutation.listId, '2129085444763869289');
    assert.equal(addMutation.userId, '998877');
    assert.equal(addMutation.ok, true, '非致命子字段 errors 不得把已返回 data.list 的写入误判失败');
    const failedRemove = listMsgs.find(m => m.kind === 'member-mutation' && m.action === 'remove');
    assert.equal(failedRemove.ok, false, '根节点写入失败必须报告 ok: false');

    messages.length = 0;
    w.dispatchEvent(new w.MessageEvent('message', {
      data: { channel: 'x-follower-count-v1', type: 'ready' },
      origin: 'https://x.com',
      source: w
    }));
    const replayed = messages.filter(m => m.type === 'lists');
    assert.ok(replayed.some(m => m.kind === 'pinned' && m.lists[0].id === '2129085444763869289'));
    assert.ok(replayed.some(m => m.kind === 'members' && m.handles.includes('membera')));
  } finally {
    dom.window.close();
  }
});

test('自动绑定同名私密列表且不自动绑定公开列表，手动解绑后不再自动重绑', async () => {
  const html = `<header role="banner"><nav><a data-testid="AppTabBar_Home_Link" href="/home">主页</a><a data-testid="AppTabBar_Profile_Link" href="/yiren_ai">个人资料</a></nav></header>`;
  const { dom, w, sendLists } = setupPage({ html });
  try {
    sendLists({
      kind: 'pinned',
      lists: [{ id: '111', name: '公开榜单', mode: 'Public', pinned: true, ownerHandle: 'yiren_ai' }]
    });
    await tick();
    assert.equal(w.xpandmaxSpecialFollow.getBoundList(), null);

    sendLists({
      kind: 'pinned',
      lists: [{ id: '222', name: '特别关注', mode: 'Private', pinned: true, ownerHandle: 'yiren_ai' }]
    });
    await tick();
    assert.equal(w.xpandmaxSpecialFollow.getBoundList().id, '222');

    w.xpandmaxSpecialFollow.bindList(null);
    assert.equal(w.xpandmaxSpecialFollow.getBoundList(), null);

    sendLists({
      kind: 'pinned',
      lists: [{ id: '222', name: '特别关注', mode: 'Private', pinned: true, ownerHandle: 'yiren_ai' }]
    });
    await tick();
    assert.equal(w.xpandmaxSpecialFollow.getBoundList(), null);
  } finally {
    dom.window.close();
  }
});

test('早于 storage 读取到达的列表消息先排队，不覆盖已保存的成员与解绑状态', async () => {
  const html = `<header role="banner"><nav><a data-testid="AppTabBar_Profile_Link" href="/yiren_ai">个人资料</a></nav></header>`;
  const { dom, w, sendLists, flushStorage } = setupPage({
    html,
    deferredStorage: true,
    saved: {
      specialFollowState: {
        lastViewerHandle: 'yiren_ai',
        accounts: {
          yiren_ai: {
            list: { id: '222', name: '特别关注', mode: 'Private', pinned: true },
            members: { alice: true },
            knownLists: [{ id: '222', name: '特别关注', mode: 'Private', pinned: true }],
            manualUnbound: false
          }
        }
      }
    }
  });
  try {
    sendLists({ kind: 'timeline', listId: '222', handles: ['bob'] });
    assert.equal(w.xpandmaxSpecialFollow.isMember('alice'), false);
    flushStorage();
    await tick();
    assert.equal(w.xpandmaxSpecialFollow.isMember('alice'), true);
    assert.equal(w.xpandmaxSpecialFollow.isMember('bob'), true);
  } finally {
    dom.window.close();
  }
});

test('帖子一键加入与移出特别关注：拦截伪造点击、等列表查询返回再勾选保存、主信息流高亮与微标同步更新', async () => {
  const html = `
    <header role="banner"><nav>
      <a data-testid="AppTabBar_Home_Link" href="/home">主页</a>
      <a data-testid="AppTabBar_Profile_Link" href="/yiren_ai">个人资料</a>
    </nav></header>
    <main><div data-testid="primaryColumn">
      <div role="tablist">
        <div role="tab" aria-selected="true">为你推荐</div>
        <div role="tab" aria-selected="false">正在关注</div>
        <div role="tab" aria-selected="false">特别关注</div>
      </div>
      <article id="post-1">
        <div class="header-row" style="display:flex;flex-direction:row;">
          <div data-testid="User-Name"><a href="/alice">Alice</a><span>@alice</span><a href="/alice/status/101"><time>1h</time></a></div>
          <div class="caret-wrap" style="display:flex;flex-direction:row;">
            <button id="caret-1" data-testid="caret" aria-expanded="false">...</button>
          </div>
        </div>
      </article>
    </div></main>`;
  const { dom, w, sendLists, sendCounts } = setupPage({
    html,
    saved: {
      specialFollowState: {
        lastViewerHandle: 'yiren_ai',
        accounts: {
          yiren_ai: {
            list: { id: '222', name: '特别关注', mode: 'Private', pinned: true },
            members: {},
            knownLists: [{ id: '222', name: '特别关注', mode: 'Private', pinned: true }],
            manualUnbound: false
          }
        }
      }
    }
  });
  let inListOnServer = false;
  let saveClicks = 0;
  let closeClicks = 0;
  const mountNativeFlow = () => {
    const caret = w.document.getElementById('caret-1');
    caret.addEventListener('click', () => {
      const existing = w.document.querySelector('[role="menu"]');
      if (existing) { existing.remove(); caret.setAttribute('aria-expanded', 'false'); return; }
      caret.setAttribute('aria-expanded', 'true');
      const menu = w.document.createElement('div');
      menu.setAttribute('role', 'menu');
      const item = w.document.createElement('a');
      item.setAttribute('role', 'menuitem');
      item.setAttribute('href', '/i/lists/add_member');
      item.textContent = '从列表中添加/移除';
      item.addEventListener('click', ev => {
        ev.preventDefault();
        menu.remove();
        caret.setAttribute('aria-expanded', 'false');
        const dialog = w.document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        const closeBtn = w.document.createElement('button');
        closeBtn.setAttribute('data-testid', 'app-bar-close');
        closeBtn.addEventListener('click', () => { closeClicks++; dialog.remove(); });
        const saveBtn = w.document.createElement('button');
        saveBtn.textContent = '保存';
        saveBtn.disabled = true;
        saveBtn.setAttribute('aria-disabled', 'true');
        // 真实 X 弹窗顶部常驻「创建新列表」链接，且 memberships.json 常先于 ListOwnerships 返回
        const createLink = w.document.createElement('a');
        createLink.setAttribute('href', '/i/lists/create');
        createLink.textContent = '创建新列表';
        const cell = w.document.createElement('div');
        cell.setAttribute('data-testid', 'listCell');
        cell.setAttribute('role', 'checkbox');
        cell.setAttribute('aria-checked', String(inListOnServer));
        cell.innerHTML = `<div dir="ltr"><span>特别关注</span></div><a role="link" href="/yiren_ai">@yiren_ai</a>`;
        let dirty = false;
        cell.addEventListener('click', () => {
          dirty = !dirty;
          const nextChecked = dirty ? !inListOnServer : inListOnServer;
          cell.setAttribute('aria-checked', String(nextChecked));
          saveBtn.disabled = !dirty;
          saveBtn.setAttribute('aria-disabled', String(!dirty));
        });
        saveBtn.addEventListener('click', () => {
          if (saveBtn.disabled) return;
          saveClicks++;
          const action = inListOnServer ? 'remove' : 'add';
          inListOnServer = !inListOnServer;
          sendLists({ kind: 'member-mutation', action, listId: '222', userId: '555', ok: true });
          w.setTimeout(() => dialog.remove(), 25);
        });
        dialog.append(closeBtn, saveBtn, createLink);
        w.document.body.append(dialog);
        w.setTimeout(() => {
          sendLists({ kind: 'memberships', targetUserId: '555', lists: inListOnServer ? [{ id: '222', name: '特别关注', mode: 'Private' }] : [] });
        }, 10);
        w.setTimeout(() => {
          dialog.append(cell);
          sendLists({ kind: 'ownerships', targetUserId: '555', lists: [{ id: '222', name: '特别关注', mode: 'Private', isMember: inListOnServer }] });
        }, 25);
      });
      menu.append(item);
      w.document.body.append(menu);
    });
  };
  try {
    mountNativeFlow();
    sendCounts([{ handle: 'alice', count: 5000, following: true }]);
    await tick(40);

    const article = w.document.getElementById('post-1');
    const starBtn = article.querySelector('[data-xfc-special-follow]');
    const blockBtn = article.querySelector('[data-xfc-block]');
    assert.ok(starBtn, '应渲染星标按钮');
    assert.ok(blockBtn, '已关注作者应同时保留屏蔽按钮');
    assert.equal(blockBtn.nextElementSibling, starBtn, '屏蔽按钮应排在星标按钮之前，避免循环挪位');
    assert.equal(starBtn.nextElementSibling, w.document.getElementById('caret-1'));
    assert.equal(starBtn.dataset.xfcStarred, 'false');

    // 伪造非用户点击不得触发
    starBtn.click();
    await tick(30);
    assert.equal(saveClicks, 0);
    assert.equal(w.xpandmaxSpecialFollow.isMember('alice'), false);

    // 真实点击加入特别关注
    await w.xpandmaxSpecialFollow.toggle({ button: starBtn, article, context: 'tweet', handle: 'alice' });
    await tick(60);
    assert.equal(saveClicks, 1);
    assert.equal(closeClicks, 0, '保存成功后应等待 X 自行关闭弹窗，不能二次触发返回');
    assert.equal(w.xpandmaxSpecialFollow.isMember('alice'), true);
    assert.equal(starBtn.dataset.xfcStarred, 'true');
    assert.equal(article.getAttribute('data-xfc-special-follow-post'), 'true');
    assert.equal(article.getAttribute('data-xfc-special-follow-view'), 'feed');
    assert.equal(article.querySelector('[data-xfc-special-pill]')?.textContent, '★ 特别关注');
    assert.equal(w.document.documentElement.hasAttribute('data-xfc-list-menu'), false);

    // 再点一次移出特别关注
    await w.xpandmaxSpecialFollow.toggle({ button: starBtn, article, context: 'tweet', handle: 'alice' });
    await tick(60);
    assert.equal(saveClicks, 2);
    assert.equal(closeClicks, 0);
    assert.equal(w.xpandmaxSpecialFollow.isMember('alice'), false);
    assert.equal(starBtn.dataset.xfcStarred, 'false');
    assert.equal(article.hasAttribute('data-xfc-special-follow-post'), false);
    assert.equal(article.querySelector('[data-xfc-special-pill]'), null);
  } finally {
    dom.window.close();
  }
});

test('弹窗存在同名列表时立即取消隐藏并交由用户手动勾选，绝不误操作', async () => {
  const html = `
    <header role="banner"><nav><a data-testid="AppTabBar_Profile_Link" href="/yiren_ai">个人资料</a></nav></header>
    <article id="post-1">
      <div data-testid="User-Name"><a href="/alice">Alice</a><span>@alice</span></div>
      <button id="caret-1" data-testid="caret" aria-expanded="false">...</button>
    </article>`;
  const { dom, w, sendLists } = setupPage({
    html,
    saved: {
      specialFollowState: {
        lastViewerHandle: 'yiren_ai',
        accounts: {
          yiren_ai: {
            list: { id: '222', name: '特别关注', mode: 'Private' },
            members: {},
            knownLists: [{ id: '222', name: '特别关注', mode: 'Private' }],
            manualUnbound: false
          }
        }
      }
    }
  });
  let anyCellClicked = false;
  try {
    const caret = w.document.getElementById('caret-1');
    caret.addEventListener('click', () => {
      caret.setAttribute('aria-expanded', 'true');
      const menu = w.document.createElement('div');
      menu.setAttribute('role', 'menu');
      const item = w.document.createElement('a');
      item.setAttribute('role', 'menuitem');
      item.setAttribute('href', '/i/lists/add_member');
      item.addEventListener('click', ev => {
        ev.preventDefault();
        menu.remove();
        caret.setAttribute('aria-expanded', 'false');
        const dialog = w.document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        for (let i = 0; i < 2; i++) {
          const cell = w.document.createElement('div');
          cell.setAttribute('data-testid', 'listCell');
          cell.setAttribute('role', 'checkbox');
          cell.setAttribute('aria-checked', 'false');
          cell.innerHTML = '<div dir="ltr"><span>特别关注</span></div>';
          cell.addEventListener('click', () => { anyCellClicked = true; });
          dialog.append(cell);
        }
        w.document.body.append(dialog);
        setTimeout(() => {
          sendLists({ kind: 'ownerships', targetUserId: '555', lists: [{ id: '222', name: '特别关注', mode: 'Private' }] });
          sendLists({ kind: 'memberships', targetUserId: '555', lists: [] });
        }, 10);
      });
      menu.append(item);
      w.document.body.append(menu);
    });
    await tick(30);
    const article = w.document.getElementById('post-1');
    const starBtn = w.document.querySelector('[data-xfc-special-follow]');
    await w.xpandmaxSpecialFollow.toggle({ button: starBtn, article, context: 'tweet', handle: 'alice' });
    await tick(40);
    assert.equal(anyCellClicked, false);
    assert.equal(w.document.documentElement.hasAttribute('data-xfc-list-menu'), false);
    assert.ok(w.document.querySelector('[role="dialog"]'), '同名歧义时应保留原生弹窗供用户手动选择');
  } finally {
    dom.window.close();
  }
});

test('首页自动切 Tab 默认关闭；不注入左侧栏重复入口，手动切入后点主页可回到原主 Tab，开启自动切后只切一次', async () => {
  const html = `
    <header role="banner"><nav>
      <a data-testid="AppTabBar_Home_Link" href="/home"><span>主页</span></a>
      <a data-testid="AppTabBar_Profile_Link" href="/yiren_ai">个人资料</a>
    </nav></header>
    <main><div data-testid="primaryColumn">
      <div role="tablist">
        <div id="tab-foryou" role="tab" aria-selected="true">为你推荐</div>
        <div id="tab-following" role="tab" aria-selected="false">正在关注</div>
        <div id="tab-ai" role="tab" aria-selected="false">AI</div>
        <div id="tab-sf" role="tab" aria-selected="false">特别关注</div>
      </div>
      <article id="post-1">
        <div data-testid="User-Name"><a href="/alice">Alice</a><span>@alice</span></div>
        <button data-testid="caret">...</button>
      </article>
    </div></main>`;
  const baseSaved = {
    specialFollowState: {
      lastViewerHandle: 'yiren_ai',
      accounts: {
        yiren_ai: {
          list: { id: '222', name: '特别关注', mode: 'Private', pinned: true },
          members: { alice: true },
          knownLists: [{ id: '222', name: '特别关注', mode: 'Private', pinned: true }],
          manualUnbound: false
        }
      }
    }
  };
  const wireTabs = w => {
    const tabs = [...w.document.querySelectorAll('[role="tab"]')];
    for (const tab of tabs) {
      tab.addEventListener('click', () => {
        for (const other of tabs) other.setAttribute('aria-selected', String(other === tab));
      });
    }
  };

  // 默认关闭 autoSwitchSpecialFollowTab：不自动切 Tab，也不向左侧导航栏注入重复入口
  const first = setupPage({ html, saved: baseSaved });
  try {
    wireTabs(first.w);
    first.sendLists({ kind: 'pinned', lists: [{ id: '222', name: '特别关注', mode: 'Private', pinned: true }] });
    await tick(40);
    assert.equal(first.w.document.getElementById('tab-foryou').getAttribute('aria-selected'), 'true');
    assert.equal(first.w.document.getElementById('tab-sf').getAttribute('aria-selected'), 'false');
    assert.equal(first.w.document.querySelector('[data-xfc-special-nav]'), null, '顶部 Tab 已有入口，不再向左侧导航栏注入重复按钮');
    // 先切到「正在关注」，再进「特别关注」，返回主页时应回到「正在关注」并把 Tab 栏滚回左侧
    first.w.document.getElementById('tab-following').click();
    await tick(20);
    const tablist = first.w.document.querySelector('[role="tablist"]');
    tablist.scrollLeft = 180;
    first.w.document.getElementById('tab-sf').click();
    await tick(40);
    assert.equal(first.w.document.getElementById('tab-sf').getAttribute('aria-selected'), 'true');
    assert.equal(first.w.document.getElementById('post-1').getAttribute('data-xfc-special-follow-view'), 'list');

    first.w.xpandmaxSpecialFollow.returnToRegularHomeTab();
    await tick(40);
    assert.equal(first.w.document.getElementById('tab-following').getAttribute('aria-selected'), 'true');
    assert.equal(first.w.document.getElementById('tab-sf').getAttribute('aria-selected'), 'false');
    assert.equal(tablist.scrollLeft, 0);
    assert.equal(first.w.document.getElementById('post-1').getAttribute('data-xfc-special-follow-view'), 'feed');
  } finally {
    first.dom.window.close();
  }

  // 显式开启 autoSwitchSpecialFollowTab：进首页自动切一次，手动切回或从列表弹窗返回都不再抢焦点
  const second = setupPage({ html, deferredStorage: true, saved: { ...baseSaved, autoSwitchSpecialFollowTab: true } });
  try {
    wireTabs(second.w);
    second.flushStorage();
    second.sendLists({ kind: 'pinned', lists: [{ id: '222', name: '特别关注', mode: 'Private', pinned: true }] });
    await tick(40);
    assert.equal(second.w.document.getElementById('tab-sf').getAttribute('aria-selected'), 'true');

    second.w.document.getElementById('tab-foryou').click();
    // 模拟在「为你推荐」中打开并关闭 /i/lists/add_member 弹窗后回到 /home，不得重新抢切 Tab
    second.w.history.pushState({}, '', '/i/lists/add_member');
    second.w.xpandmaxSpecialFollow.tryAutoSwitchHomeTab();
    second.w.history.pushState({}, '', '/home');
    second.w.dispatchEvent(new second.w.PopStateEvent('popstate'));
    second.sendLists({ kind: 'pinned', lists: [{ id: '222', name: '特别关注', mode: 'Private', pinned: true }] });
    await tick(40);
    assert.equal(second.w.document.getElementById('tab-foryou').getAttribute('aria-selected'), 'true');
  } finally {
    second.dom.window.close();
  }
});

test('个人主页渲染星标按钮且支持公开列表二次确认提醒', async () => {
  const html = `
    <header role="banner"><nav><a data-testid="AppTabBar_Profile_Link" href="/yiren_ai">个人资料</a></nav></header>
    <main><div data-testid="primaryColumn">
      <div class="profile-actions">
        <button data-testid="userActions" aria-expanded="false">...</button>
        <button data-testid="123-follow">关注</button>
      </div>
    </div></main>`;
  const { dom, w, sendLists } = setupPage({ html, url: 'https://x.com/alice' });
  try {
    sendLists({
      kind: 'management',
      lists: [{ id: '333', name: '公开观察', mode: 'Public', ownerHandle: 'yiren_ai', memberCount: 5 }]
    });
    await tick(40);
    const btn = w.document.querySelector('[data-xfc-special-follow][data-xfc-context="profile"]');
    assert.ok(btn, '个人主页应渲染星标按钮');
    assert.equal(btn.nextElementSibling, w.document.querySelector('[data-testid="userActions"]'));

    // 未绑定点击打开引导弹窗，公开列表第一次点击先警告不立即绑定，第二次点击确认绑定
    await w.xpandmaxSpecialFollow.toggle({ button: btn, article: null, context: 'profile', handle: 'alice' });
    await tick(20);
    const modal = w.document.querySelector('[data-xfc-special-modal]');
    assert.ok(modal);
    const itemBtn = modal.querySelector('[data-xfc-special-modal-item]');
    itemBtn.click();
    assert.equal(w.xpandmaxSpecialFollow.getBoundList(), null);
    assert.equal(modal.querySelector('[data-xfc-special-modal-warn]').hidden, false);
    itemBtn.click();
    assert.equal(w.xpandmaxSpecialFollow.getBoundList().id, '333');
  } finally {
    dom.window.close();
  }
});

test('popup 展示特别关注开关（自动切 Tab 默认关）与已绑定列表状态，并支持切换和解绑', () => {
  const dom = new JSDOM(popupHtml, { runScripts: 'outside-only' });
  const w = dom.window;
  const writes = [];
  const stored = {
    showAuthorProfile: true,
    hideNotificationCount: true,
    showNotInterestedButton: true,
    showTweetVelocity: true,
    showSpecialFollow: true,
    autoSwitchSpecialFollowTab: false,
    specialFollowState: {
      lastViewerHandle: 'yiren_ai',
      accounts: {
        yiren_ai: {
          list: { id: '222', name: '特别关注', mode: 'Private', pinned: true },
          members: { alice: true, bob: true },
          knownLists: [
            { id: '222', name: '特别关注', mode: 'Private', pinned: true },
            { id: '333', name: 'AI 雷达', mode: 'Private', pinned: false }
          ],
          manualUnbound: false
        }
      }
    }
  };
  w.chrome = {
    runtime: {},
    storage: {
      local: {
        get(defaults, cb) {
          const out = {};
          for (const [k, v] of Object.entries(defaults)) out[k] = Object.hasOwn(stored, k) ? stored[k] : v;
          cb(out);
        },
        set(values, cb) {
          Object.assign(stored, values);
          writes.push(values);
          cb();
        }
      }
    }
  };
  try {
    w.eval(popupCode);
    const showToggle = w.document.getElementById('show-special-follow');
    const autoToggle = w.document.getElementById('auto-switch-special-follow');
    const binding = w.document.getElementById('special-follow-binding');
    const meta = w.document.getElementById('special-follow-meta');
    const note = w.document.getElementById('special-follow-note');
    const select = w.document.getElementById('special-follow-select');

    assert.equal(showToggle.checked, true);
    assert.equal(autoToggle.checked, false);
    assert.equal(binding.textContent, '特别关注');
    assert.equal(meta.textContent, '2 人');
    assert.equal(note.hidden, true);
    assert.equal(w.document.getElementById('special-follow-dot').hidden, true);
    assert.equal(select.hidden, false);
    assert.equal(select.value, '222');
    assert.equal(select.querySelector('option[value="__unbind"]').textContent, '解除绑定');

    autoToggle.checked = true;
    autoToggle.dispatchEvent(new w.Event('change'));
    assert.deepEqual(JSON.parse(JSON.stringify(writes[0])), { autoSwitchSpecialFollowTab: true });

    select.value = '333';
    select.dispatchEvent(new w.Event('change'));
    assert.equal(binding.textContent, 'AI 雷达');
    assert.equal(meta.textContent, '0 人');
    assert.equal(note.hidden, false);
    assert.equal(note.textContent, '未置顶，首页不显示');
    assert.ok(note.classList.contains('warn'));
    assert.equal(w.document.getElementById('special-follow-dot').hidden, false);

    select.value = '__unbind';
    select.dispatchEvent(new w.Event('change'));
    assert.equal(stored.specialFollowState.accounts.yiren_ai.list, null);
    assert.equal(stored.specialFollowState.accounts.yiren_ai.manualUnbound, true);
    assert.equal(select.querySelector('option[value="__unbind"]'), null);
    assert.equal(meta.hidden, true);
    assert.equal(binding.textContent, '选择列表');
    assert.equal(note.textContent, '给人加星时会引导你创建');
    assert.equal(note.classList.contains('warn'), false);
    assert.ok(w.document.getElementById('special-follow-panel').classList.contains('is-empty'));
    assert.equal(w.document.getElementById('special-follow-open').getAttribute('href'), 'https://x.com/yiren_ai/lists');
  } finally {
    dom.window.close();
  }
});

test('首页将特别关注 Tab 排到「正在关注」左侧（通过外层 flex 项 order，不改 React DOM 顺序），关闭或解绑时还原', async () => {
  const html = `
    <header role="banner"><nav>
      <a data-testid="AppTabBar_Home_Link" href="/home"><span>主页</span></a>
      <a data-testid="AppTabBar_Profile_Link" href="/yiren_ai">个人资料</a>
    </nav></header>
    <main><div data-testid="primaryColumn">
      <div role="tablist">
        <div id="wrap-foryou" role="presentation"><div id="tab-foryou" role="tab" aria-selected="false">为你推荐</div></div>
        <div id="wrap-following" role="presentation"><div id="tab-following" role="tab" aria-selected="true">正在关注</div></div>
        <div id="wrap-ai" role="presentation"><div id="tab-ai" role="tab" aria-selected="false">AI</div></div>
        <div id="wrap-sf" role="presentation"><div id="tab-sf" role="tab" aria-selected="false">特别关注</div></div>
      </div>
    </div></main>`;
  const saved = {
    specialFollowState: {
      lastViewerHandle: 'yiren_ai',
      accounts: {
        yiren_ai: {
          list: { id: '222', name: '特别关注', mode: 'Private', pinned: true },
          members: {},
          knownLists: [{ id: '222', name: '特别关注', mode: 'Private', pinned: true }],
          manualUnbound: false
        }
      }
    }
  };
  const { dom, w, sendLists } = setupPage({ html, saved });
  try {
    sendLists({ kind: 'pinned', lists: [{ id: '222', name: '特别关注', mode: 'Private', pinned: true }] });
    await tick(40);
    const wrapForYou = w.document.getElementById('wrap-foryou');
    const wrapFollowing = w.document.getElementById('wrap-following');
    const wrapAi = w.document.getElementById('wrap-ai');
    const wrapSf = w.document.getElementById('wrap-sf');
    const tablist = w.document.querySelector('[role="tablist"]');

    // DOM 子节点顺序保持原样（不破坏 React），通过 flex 外层容器属性把「特别关注」排在「为你推荐」与「正在关注」之间
    assert.deepEqual([...tablist.children].map(node => node.id), ['wrap-foryou', 'wrap-following', 'wrap-ai', 'wrap-sf']);
    assert.equal(wrapForYou.getAttribute('data-xfc-tab-order'), 'first');
    assert.equal(wrapSf.getAttribute('data-xfc-tab-order'), 'special');
    assert.equal(wrapFollowing.getAttribute('data-xfc-tab-order'), null);
    assert.equal(wrapAi.getAttribute('data-xfc-tab-order'), null);

    // 关闭「特别关注」功能开关后立即还原
    w.document.documentElement.setAttribute('data-xfc-show-special-follow', 'false');
    await tick(40);
    assert.equal(w.document.querySelectorAll('[data-xfc-tab-order]').length, 0);

    // 重新开启后恢复排序，解绑列表后再次还原
    w.document.documentElement.setAttribute('data-xfc-show-special-follow', 'true');
    await tick(40);
    assert.equal(wrapForYou.getAttribute('data-xfc-tab-order'), 'first');
    assert.equal(wrapSf.getAttribute('data-xfc-tab-order'), 'special');

    w.xpandmaxSpecialFollow.bindList(null);
    await tick(40);
    assert.equal(w.document.querySelectorAll('[data-xfc-tab-order]').length, 0);
  } finally {
    dom.window.close();
  }
});

async function webList(t, { profile = false, label = 'Add/remove from Lists', role = 'dialog',
  legacyLink = false, mode = 'save', ack = true, lazy = false } = {}) {
  const more = '<button id="more" data-slot="xds-menu-trigger" aria-haspopup="menu" aria-expanded="false" aria-label="More">…</button>';
  const html = '<nav><a href="/me" aria-label="Profile">Me</a></nav><main>' + (profile
    ? '<div><div>' + more + '</div><div><h1>Alice</h1><span dir="ltr">@alice</span><div><a href="/alice/followers">Followers</a></div></div></div><article>' + more.replace('more','decoy') + '</article>'
    : '<article><div class="@container/post"><div id="r-author"><a href="/alice">Alice</a></div><a id="r-time" href="/alice/status/33">1h</a>' + more + '</div></article>') + '</main>';
  const { w, sendLists } = setupPage({ html, url: profile ? 'https://x.com/alice' : 'https://x.com/home' });
  t.after(() => w.close());
  const api = w.xpandmaxSpecialFollow;
  const nativeTimeout = w.setTimeout.bind(w);
  w.setTimeout = (fn, delay, ...args) => nativeTimeout(fn, [2500, 8000].includes(delay) ? 300 : delay, ...args);
  api.bindList({ id: '222', name: 'VIP', mode: 'Private' });
  const doc = w.document;
  const counts = { open: 0, check: 0, save: 0, unsafe: 0 };
  const trigger = doc.querySelector('#more');
  trigger.onclick = () => {
    if (trigger.ariaExpanded === 'true') {
      trigger.ariaExpanded = 'false';
      doc.querySelector('[role="menu"]')?.remove();
      return;
    }
    trigger.ariaExpanded = 'true';
    const menu = doc.createElement('div');
    menu.role = 'menu';
    menu.innerHTML = '<div role="menuitem">Add/remove from Highlights</div>';
    menu.firstChild.onclick = () => counts.unsafe++;
    doc.body.append(menu);
    function populate() {
      const item = doc.createElement(legacyLink ? 'a' : 'div');
      if (legacyLink) item.href = '/i/lists/add_member';
      item.role = 'menuitem';
      item.textContent = label;
      menu.append(item);
      item.onclick = event => {
        event.preventDefault();
        counts.open++;
        trigger.ariaExpanded = 'false';
        menu.setAttribute('data-ending-style', '');
        w.setTimeout(() => menu.remove(), 35);
        if (mode === 'page') {
          w.history.pushState(null, '', '/i/lists/add_member?user_id=555');
          doc.querySelector('main').innerHTML = '<button aria-pressed="false">Add</button>';
          return;
        }
        const dialog = doc.createElement('div');
        dialog.role = role;
        doc.body.append(dialog);
        if (mode === 'immediate') {
          dialog.innerHTML = '<span>VIP</span><button aria-pressed="false">Add</button>';
          dialog.querySelector('button').onclick = () => counts.unsafe++;
          return;
        }
        const cell = doc.createElement('div');
        cell.role = 'checkbox';
        cell.ariaChecked = mode === 'mixed' ? 'mixed' : String(mode === 'unsaved');
        cell.textContent = 'VIP';
        if (mode === 'wrong-list') cell.innerHTML = '<a href="/i/lists/999">VIP</a>';
        const save = doc.createElement('button');
        save.textContent = mode === 'unknown' ? 'Delete' : 'Save';
        save.disabled = true;
        cell.onclick = () => {
          counts.check++;
          cell.ariaChecked = String(cell.ariaChecked !== 'true');
          save.disabled = mode === 'stuck' || cell.ariaChecked === 'false';
        };
        save.onclick = () => {
          counts.save++;
          if (ack) sendLists({ kind: 'member-mutation', action: 'add', listId: '222', userId: ack === 'wrong' ? '999' : '555', ok: true });
          dialog.remove();
        };
        dialog.append(cell, save);
        if (mode === 'duplicate') dialog.append(cell.cloneNode(true));
        sendLists({ kind: 'memberships', targetUserId: '555', lists: [] });
        sendLists({ kind: 'ownerships', targetUserId: '555', lists: [{ id: '222', name: 'VIP', mode: 'Private', isMember: false }] });
      };
    }
    if (lazy) w.setTimeout(populate, 35); else populate();
  };
  await tick(45);
  const context = profile ? 'profile' : 'tweet';
  const button = doc.querySelector('[data-xfc-special-follow][data-xfc-context="' + context + '"]');
  assert.ok(button, 'star on ' + context);
  await api.toggle({ button, article: profile ? null : doc.querySelector('article'), handle: 'alice', context });
  assert.equal(counts.unsafe, 0);
  assert.equal(doc.documentElement.hasAttribute('data-xfc-list-menu'), false);
  return { doc, counts, member: api.isMember('alice'), state: api.state('alice')?.status, sendLists, api };
}

for (const profile of [false, true]) test('linkless list entry, delayed menu and explicit matching result on ' + (profile ? 'profile' : 'post'), async t => {
  const result = await webList(t, { profile, role: profile ? 'alertdialog' : 'dialog', label: profile ? '从列表中添加/移除' : 'Add/remove from Lists', lazy: true });
  assert.equal(result.counts.save, 1);
  assert.equal(result.member, true);
});

for (const mode of ['immediate', 'page', 'unknown', 'mixed', 'duplicate', 'wrong-list', 'unsaved']) test('leave native list UI untouched for ' + mode, async t => {
  const r = await webList(t, { mode, legacyLink: mode === 'unknown' || mode === 'mixed' });
  assert.equal(r.counts.open, 1);
  assert.equal(r.counts.check, 0);
  assert.equal(r.counts.save, 0);
  assert.equal(r.member, false);
  assert.ok(r.doc.querySelector('[role="dialog"], main button[aria-pressed="false"]'));
  assert.match(r.doc.querySelector('[data-xfc-special-toast]').textContent, /手动/);
});
for (const ack of [false, 'wrong']) test('closing a picker cannot confirm a save, result ' + ack, async t => {
  const r = await webList(t, { legacyLink: true, ack });
  assert.equal(r.counts.save, 1);
  assert.equal(r.member, false);
  assert.notEqual(r.state, 'done');
});
test('failed save enablement leaves no unsaved tick', async t => {
  const r = await webList(t, { mode: 'stuck', legacyLink: true });
  assert.equal(r.counts.save, 0);
  assert.equal(r.doc.querySelector('[role="checkbox"]').ariaChecked, 'false');
  assert.equal(r.member, false);
});

test('manual picker sync requires the bound list, matching user and a successful receipt', async t => {
  const { api, counts, sendLists, doc } = await webList(t, { mode: 'immediate' });
  const event = { kind: 'member-mutation', action: 'add', listId: '222', userId: '555', ok: true };
  sendLists(event);
  assert.equal(api.isMember('alice'), false, 'no picker user yet');
  sendLists({ kind: 'ownerships', targetUserId: '555', lists: [{ id: '222', name: 'VIP', mode: 'Private', isMember: false }] });
  for (const patch of [{ ok: false }, { listId: '999' }, { userId: '999' }, { userId: '' }, { action: 'unknown' }]) {
    sendLists({ ...event, ...patch });
    assert.equal(api.isMember('alice'), false);
  }
  sendLists(event);
  assert.equal(api.isMember('alice'), true);
  sendLists({ ...event, action: 'remove', ok: false });
  assert.equal(api.isMember('alice'), true);
  sendLists({ ...event, action: 'remove' });
  assert.equal(api.isMember('alice'), false);
  assert.match(doc.querySelector('[data-xfc-special-toast]').textContent, /移出/);
  assert.equal(counts.unsafe, 0);
});

test('manual full-page list actions sync only the target from the X list route', async t => {
  const { api, sendLists } = await webList(t, { mode: 'page' });
  const ack = { kind: 'member-mutation', action: 'add', listId: '222', ok: true };
  sendLists({ ...ack, userId: '777' });
  assert.equal(api.isMember('alice'), false);
  sendLists({ ...ack, userId: '555' });
  assert.equal(api.isMember('alice'), true);
});

for (const label of ['從列表加入/移除','リストから追加/削除','리스트에서 추가/제거하기','Agregar a/eliminar de Listas',
  'Ajouter aux/retirer des listes','Einfügen in/Entfernen aus Listen','Aggiungi alle liste o rimuovi','Adicionar/remover das Listas']) {
  test('localized list action: '+label, async t=>{
    const result=await webList(t,{label,mode:'page'});
    assert.equal(result.counts.open,1);
    assert.equal(result.counts.save,0);
  });
}

const bottomNav='<nav><a href="/home"></a><a href="/explore"></a><a href="/notifications"></a><a href="/i/chat"></a></nav>';
const avatar=name=>'<button><img alt="@'+name+'"></button>';
const narrowRow='<article><div class="@container/post"><div id="p-author"><a href="/writer">Writer</a></div><a id="p-time" href="/writer/status/7">1h</a><button aria-label="More">...</button></div></article>';

test('narrow account from header survives bottom bar removal, wide navigation takes precedence',async t=>{
  const {w,sendCounts}=setupPage({html:bottomNav+'<main><header>'+avatar('owner')+'</header>'+narrowRow+'</main>'});
  t.after(()=>w.close());const doc=w.document;
  sendCounts([{handle:'writer',count:7,following:true}]);await tick(55);
  const controls=()=>doc.querySelectorAll('[data-xfc-special-follow],[data-xfc-follow],[data-xfc-block]').length;
  assert.equal(w.xpandmaxViewerHandle(),'owner');assert.equal(controls(),3);
  doc.querySelector('nav').remove();doc.querySelector('header').remove();await tick(55);
  assert.equal(w.xpandmaxViewerHandle(),'');assert.equal(w.xpandmaxOwnHandle(),'owner');assert.equal(controls(),3);
  doc.body.insertAdjacentHTML('afterbegin','<nav><a href="/home"></a><a href="/writer"></a></nav>');
  await tick(50);assert.equal(w.xpandmaxOwnHandle(),'writer');assert.equal(controls(),0);
  doc.querySelector('nav').remove();
  assert.equal(w.xpandmaxOwnHandle(),'');
});

test('saved viewer is the narrow binding fallback until navigation identifies the current account', t => {
  const { w, stored } = setupPage({
    html: bottomNav + '<main></main>',
    saved: { specialFollowState: { lastViewerHandle: 'remembered', accounts: {} } }
  });
  t.after(() => w.close());
  const api = w.xpandmaxSpecialFollow;
  assert.equal(w.xpandmaxViewerHandle(), '');
  assert.equal(w.xpandmaxOwnHandle(), 'remembered');
  api.bindList({ id: '654', name: 'VIP', mode: 'Private' });
  assert.equal(api.getBoundList()?.id, '654');
  assert.equal(stored.specialFollowState.accounts.remembered.list.id, '654');
  const nav=w.document.querySelector('nav');
  nav.insertAdjacentHTML('beforeend','<a href="/one"></a><a href="/two"></a>');
  assert.equal(w.xpandmaxOwnHandle(),'');
  nav.innerHTML='<a href="/home" data-testid="AppTabBar_Home_Link"></a><a href="/notifications"></a>';
  assert.equal(w.xpandmaxOwnHandle(),'');
  nav.innerHTML = '<a href="/home"></a><a href="/current" aria-label="Profile"></a>';
  api.bindList({ id: '655', name: 'New list', mode: 'Private' });
  assert.equal(stored.specialFollowState.accounts.current.list.id, '655');
  assert.equal(stored.specialFollowState.accounts.remembered.list.id, '654');
});

test('pinned lists received before navigation bind to the saved viewer and survive navigation mounting', async t => {
  const { w, sendLists, stored } = setupPage({
    html: '<main></main>',
    saved: { specialFollowState: { lastViewerHandle: 'saved_owner', accounts: {} } }
  });
  t.after(() => w.close());
  const api = w.xpandmaxSpecialFollow;
  sendLists({ kind: 'pinned', lists: [{ id: '656', name: 'VIP', mode: 'Private', pinned: true }] });
  await tick();
  assert.equal(api.getBoundList()?.id, '656');
  assert.equal(stored.specialFollowState.accounts.saved_owner.list.id, '656');
  w.document.body.insertAdjacentHTML('afterbegin', '<nav><a href="/home"></a><a href="/saved_owner"></a></nav>');
  await tick();
  assert.equal(api.getBoundList()?.id, '656');
  assert.equal(api.getKnownLists().length, 1);
  assert.equal(api.getKnownLists()[0].id, '656');
});

test('narrow avatar must identify one account outside other UI',t=>{
  const {w}=setupPage({html:bottomNav+'<main><header>'+avatar('demo')+
    ['nav','a','article','aside'].map(tag=>'<'+tag+'>'+avatar('other')+'</'+tag+'>').join('')+
    '<div role="dialog">'+avatar('other')+'</div></header></main>'});
  t.after(()=>w.close());
  assert.equal(w.xpandmaxViewerHandle(),'demo');
  w.document.querySelector('main header').insertAdjacentHTML('beforeend',avatar('second'));
  assert.equal(w.xpandmaxViewerHandle(),'');
  assert.equal(w.xpandmaxOwnHandle(),'');
});

test('tab-only viewer enables a narrow profile trigger but binding uses _default',async t=>{
  const {w,stored}=setupPage({url:'https://x.com/writer',html:bottomNav+
    '<main><section><div><button data-slot="xds-menu-trigger" aria-haspopup="menu">…</button></div>'+
    '<div><h1>Writer</h1><span dir="ltr">@writer</span><div><a href="/writer/followers">Followers</a></div></div></section></main>'});
  t.after(()=>w.close());
  const api=w.xpandmaxSpecialFollow;
  assert.equal(api.profileTrigger('writer'),null);
  w.history.pushState({},'','/home');
  w.document.querySelector('main').insertAdjacentHTML('afterbegin','<header>'+avatar('owner')+'</header>');
  assert.equal(w.xpandmaxViewerHandle(),'owner');
  w.document.querySelector('header').remove();
  w.history.pushState({},'','/writer');
  assert.equal(w.xpandmaxViewerHandle(),'');
  assert.ok(api.profileTrigger('writer'));
  assert.equal(w.xpandmaxOwnHandle(), 'owner');
  assert.equal(api.lastViewer(), '');
  api.bindList({id:'321',name:'VIP',mode:'Private'});
  assert.equal(api.getBoundList()?.id, '321');
  assert.equal(stored.specialFollowState.accounts._default.list.id, '321');
  assert.equal(stored.specialFollowState.accounts.owner?.list ?? null, null);
  assert.equal(stored.specialFollowState.lastViewerHandle, '');
});
