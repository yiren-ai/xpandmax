(() => {
  'use strict';
  const plural = (count, one, many) => (Number(count) === 1 ? one : many);
  const EN = {
    '返回': 'Back',
    '未开启': 'Off',
    '总开关': 'Turn XPand on or off',
    'XPand 已停用。打开总开关即可恢复。': 'XPand is off. Use the main switch to resume.',
    'XPand 无法自动访问 x.com。': 'XPand lacks automatic access to x.com.',
    '请允许访问 x.com，再刷新 X。': 'Allow x.com, then reload X.',
    '打开扩展详情': 'Open extension details',
    '当前页面没有回应。': 'No response from this tab.',
    '请打开 X。已在 X 时，先保存草稿再刷新。': 'Open X. If already there, save drafts and reload.',
    'XPand 暂时认不出这些帖子。': 'XPand can’t recognize these posts.',
    '请更新插件，已是最新版请反馈。': 'Update XPand or report this if up to date.',
    '帖子数据还没到。': 'Waiting for post data.',
    '请稍等或下滑一屏，仍无数据时保存草稿再刷新。': 'Wait or scroll down. If needed, save drafts and reload.',
    '屏幕附近没有帖子。': 'No posts near the screen.',
    '打开一条帖子即可查看。': 'Open a post to check.',
    '暂时无法确认显示情况。': 'Display status is unknown.',
    '请在有帖子的 X 页面重试。': 'Try again on an X page with posts.',
    'X 没有提供可用的浏览量。': 'No usable view count from X.',
    '请查看其他帖子。': 'Check another post.',
    '部分帖子的总浏览量没有显示。': 'Some view totals are missing.',
    '请保存草稿后刷新 X，仍未显示请反馈。': 'Save drafts and reload X. Report it if totals are still missing.',
    '缺总浏览量': 'Missing totals',
    '页面上的数据已过期。': 'Page data expired.',
    '请先保存草稿，再刷新 X。': 'Save drafts and reload X.',
    '页面或标签页上还有未读数字。': 'An unread count is still visible.',
    '请保存草稿后刷新 X，仍有数字请反馈。': 'Save drafts and reload X. Report it if it stays.',
    'X 暂未提供这些账号的粉丝数。': 'X hasn’t provided follower counts yet.',
    '可将鼠标移到账号名上查看。': 'Try hovering over an account name.',
    '已过期': 'Expired', '未见数字': 'None visible', '仍有数字': 'Still visible',
    '页面还在加载。': 'Page loading.',
    '请稍等片刻。': 'Please wait.',
    '✓ 已显示': '✓ Visible', '等数据': 'Waiting', '已关闭': 'Off', '待确认': 'Unknown',
    '已开启': 'On', '暂无数据': 'No data',
    '在 X 上连接更大的世界': 'Connect with a bigger world on X',
    '看清信息流背后的人，少被噪音打扰。': 'Know the people behind your feed. Skip the noise.',
    '信息增强': 'More context',
    '减少打扰': 'Less noise',
    '作者背景': 'Author info',
    '名字下显示粉丝、账龄和关系': 'Followers, age and relationship',
    '帖子流速': 'Post velocity',
    '显示每小时浏览量，补齐总浏览量': 'Hourly views and missing totals',
    '特别关注': 'Special Follow',
    '列表需要处理': 'List needs attention',
    '给重点的人加星，帖子高亮': 'Star key people, highlight posts',
    '一键不感兴趣': 'One-click Not interested',
    '推荐帖右上角加一个 ×': 'Adds an × to For You posts',
    '隐藏未读数字': 'Hide unread counts',
    '通知和私信不显示未读数': 'No unread badges on alerts or DMs',
    '屏蔽垃圾帖': 'Hide spam posts',
    '色情、赌博等引流帖直接不显示': 'Porn and gambling bait, gone',
    '名字下显示粉丝、关注、账龄、关系和官网，点一下看完整档案。': 'Shows followers, following, account age, relationship and website under names. Click for the full profile.',
    '显示简介': 'Show bio',
    '关掉后只留一行数据，展开档案仍能看': 'Off keeps one line; full bio on expand',
    '简介翻译': 'Bio translation',
    '外文简介翻成中文的方式': 'Translate foreign bios into Chinese',
    '作者名旁显示每小时浏览量，达到门槛就变色，也会标出小号破圈和高收藏。若 X 隐藏总浏览量，XPand 会在帖子底部补上，悬停可看完整数字。': 'Views per hour appear next to the author and change color at your thresholds. Badges highlight breakout posts and frequent bookmarks. When X hides total views, XPand shows them below the post. Hover for the exact count.',
    '变蓝': 'Blue',
    '每小时浏览达到': 'At views per hour',
    '/小时': '/hr',
    '变橙': 'Orange',
    '要比蓝色的数大': 'Must be higher than blue',
    '保存': 'Save',
    '给重点的人加星，存进你的 X 私密列表，他们的帖子在信息流里高亮。': 'Star key people. They go into a private X list, and their posts are highlighted in your feed.',
    '存入列表': 'Save to list',
    '未绑定': 'Not set',
    '选择列表': 'Choose a list',
    '选择列表…': 'Choose a list…',
    '新建': 'New',
    '打开': 'Open',
    '我的列表': 'My lists',
    '解除绑定': 'Unlink',
    '（私密）': ' (private)',
    '（公开）': ' (public)',
    '；': ' · ',
    '公开列表，加人会通知对方': 'Public list: people are notified when added',
    '未置顶，首页不显示': 'Not pinned, so it won’t show on Home',
    '给人加星时会引导你创建': 'You’ll be guided to create one when you star someone',
    '{n} 人': vars => plural(vars.n, '1 person', '{n} people'),
    '打开首页先看特别关注': 'Open Home on Special Follow',
    '进 x.com 首页自动切到这个 Tab': 'Switches to this tab when you open x.com',
    '正文或简介含关键词的帖子，直接从信息流里去掉；只在你的浏览器里隐藏，不会在 X 上拉黑对方。已关注、白名单和你自己的帖子不受影响。': 'Posts whose text or author bio contains a keyword are removed from your feed. They’re hidden only in your browser; nobody gets blocked on X. Accounts you follow, your allowlist and your own posts are never hidden.',
    '关键词与白名单': 'Keywords & allowlist',
    '增删关键词，放行误伤的账号': 'Edit keywords and exceptions',
    '关键词': 'Keywords',
    '{n} 个词': vars => plural(vars.n, '1 word', '{n} words'),
    '橙色的数要比蓝色大': 'Orange must be higher than blue',
    '没保存成功，请重试': 'Couldn’t save. Try again.',
    '解绑没成功，请重试': 'Couldn’t unlink. Try again.',
    '换列表没保存成功，请重试': 'Couldn’t switch lists. Try again.',
    '读取设置失败，请重新打开插件': 'Couldn’t load settings. Reopen the extension.',
    '屏蔽垃圾帖 · XPand': 'Hide spam posts · XPand',
    '官网': 'Website',
    '正文或作者简介命中关键词的帖子直接不显示。已关注、白名单和你自己的帖子不屏蔽。只在这个浏览器里隐藏，不会在 X 上拉黑或静音；规则也只存在这里。': 'Posts whose text or author bio contains a keyword are not shown. Accounts you follow, your allowlist and your own posts are never hidden. Hiding happens only in this browser: nobody is blocked or muted on X, and your rules stay here.',
    '屏蔽关键词': 'Keywords to hide',
    '每行一个；不区分大小写、全半角，忽略空格和隐形字符。': 'One per line. Case and full/half width don’t matter; spaces and invisible characters are ignored.',
    '白名单账号': 'Allowlisted accounts',
    '每行一个 @用户名。被误伤的账号加到这里，它的帖子就会重新显示。': 'One @handle per line. Add a wrongly hidden account here and its posts come back.',
    '恢复默认关键词': 'Restore default keywords',
    '正在读取设置…': 'Loading settings…',
    '屏蔽已开启': 'Hiding is on',
    '屏蔽尚未开启，可在插件弹窗里打开': 'Hiding is off. Turn it on in the extension popup.',
    '已保存 {k} 个关键词、{a} 个白名单账号': vars => `Saved ${plural(vars.k, '1 keyword', '{k} keywords')} and ${plural(vars.a, '1 allowlisted account', '{a} allowlisted accounts')}`,
    '保存失败，请重试': 'Couldn’t save. Try again.',
    '已恢复默认关键词': 'Default keywords restored',
    '恢复失败，请重试': 'Couldn’t restore. Try again.',
    '读取设置失败，请重新打开': 'Couldn’t load settings. Reopen this page.'
  };
  const ATTRIBUTES = ['aria-label', 'title', 'data-title', 'placeholder'];
  const STORAGE_KEY = 'xpand-lang';
  const lang = (() => {
    try { return localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh'; } catch { return 'zh'; }
  })();

  function setLang(next) {
    try { localStorage.setItem(STORAGE_KEY, next === 'en' ? 'en' : 'zh'); } catch {}
  }

  function lookup(text, vars) {
    if (lang !== 'en' || !Object.hasOwn(EN, text)) return text;
    return typeof EN[text] === 'function' ? EN[text](vars) : EN[text];
  }

  function t(text, vars = {}) {
    return lookup(text, vars).replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match));
  }

  function translate(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.data.trim();
      if (text && Object.hasOwn(EN, text)) node.data = node.data.replace(text, () => t(text));
    }
    for (const element of root.querySelectorAll(ATTRIBUTES.map(name => `[${name}]`).join(','))) {
      for (const name of ATTRIBUTES) {
        const value = element.getAttribute(name);
        if (value && Object.hasOwn(EN, value)) element.setAttribute(name, t(value));
      }
    }
  }

  globalThis.xpandmaxI18n = { lang, t, setLang };
  if (lang === 'en') {
    document.documentElement.lang = 'en';
    translate(document.documentElement);
  }
})();
