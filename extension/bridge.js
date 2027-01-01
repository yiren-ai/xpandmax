(() => {
  'use strict';
  const CHANNEL = 'x-follower-count-v1';
  // On x-web the site's title observer continuously compares document.title
  // to its own unread prefix. Keep that logical value in the page world only.
  // The browser and isolated world see the actual, cleaned title element.
  const title = Object.getOwnPropertyDescriptor(Document.prototype, 'title');
  let logical, displayed;
  let lastDirect = '', directAt = -Infinity;
  function readTitle() {
    const actual = title.get.call(document);
    return actual === displayed ? logical : actual;
  }
  function writeTitle(value) {
    const raw = String(value);
    const clean = raw.replace(/^\(\d+\+?\)\s+/, '');
    if (title.get.call(document) !== clean) title.set.call(document, clean);
    displayed = title.get.call(document);
    logical = raw.slice(0, raw.length - clean.length) + displayed;
  }
  window.addEventListener('xpandmax:sync-title', event => {
    const own = Object.getOwnPropertyDescriptor(document, 'title');
    if (!title?.get || !title.set || (own && (own.get !== readTitle || own.set !== writeTitle))) return;
    if (document.documentElement?.dataset.xfcHideNotificationCount !== 'true') {
      if (!own) return;
      const restore = readTitle();
      delete document.title;
      if (document.title !== restore) document.title = restore;
      displayed = logical = undefined;
      lastDirect = '';
      return;
    }
    if (!own) {
      if (document.getElementById('react-root') || !document.querySelector('[data-slot^="xds-"],ul[data-virtualized]')) return;
      Object.defineProperty(document, 'title', { configurable: true, get: readTitle, set: writeTitle });
    }
    const raw = title.get.call(document);
    // Another tool may write <title> directly. Don't battle repeated
    // identical writes, even though the isolated observer already defers.
    if (/^\(\d+\+?\)\s+/.test(raw) && (raw !== lastDirect || performance.now() - directAt > 1500)) {
      writeTitle(raw);
      lastDirect = raw;
      directAt = performance.now();
    }
    event.preventDefault();
  });

  const MAX_USERS = 5000;
  const users = new Map();
  // Arrival order is not request order. Keep provenance local; SSR predates
  // in-page requests and separate requests can start in the same millisecond.
  let requestOrder = 0;
  const orderOf = new WeakMap();
  const tweets = new Map();
  const texts = new Map();
  const MAX_TEXT = 30000;

  // Only under eviction pressure, keep keys used by posts near the viewport.
  function trim(map, profiles = false) {
    if (map.size <= MAX_USERS) return;
    const keep = new Set();
    const selector = profiles ? '[data-xfc-handle]' : 'article a[href*="/status/"], [data-slot="embedded-tweet-frame"][data-href]';
    for (const node of document.querySelectorAll(selector)) {
      const box = node.getBoundingClientRect();
      if (box.bottom < -innerHeight || box.top > innerHeight * 2) continue;
      const key = profiles ? node.dataset.xfcHandle : (node.getAttribute('href') || node.dataset.href)?.match(/\/status\/(\d+)/)?.[1];
      if (key) keep.add(key);
    }
    for (const key of map.keys()) {
      if (!keep.has(key)) map.delete(key);
      if (map.size <= MAX_USERS) return;
    }
    while (map.size > MAX_USERS) map.delete(map.keys().next().value);
  }
  let pinnedListsCache = null;
  const ownedListsCache = new Map();
  const listMembersCache = new Map();
  const TTL = 30 * 60 * 1000;
  const FOLLOW_FIELDS = new Set(['following', 'followRequestSent', 'followBlocked']);
  const FIELDS = [
    'userId', 'count', 'followingCount', 'createdAt',
    'bio', 'location', 'website', 'followedBy',
    'affiliate', 'category', 'pinnedTweetId', 'parodyLabel',
    ...FOLLOW_FIELDS
  ];
  const MIN_CREATED_AT = Date.UTC(2006, 0, 1);

  function parseWebUrl(entry) {
    if (typeof entry?.expanded_url !== 'string' || !entry.expanded_url) return null;
    try {
      const target = new URL(entry.expanded_url);
      if (target.protocol !== 'http:' && target.protocol !== 'https:') return null;
      const label = (target.hostname.replace(/^www\./, '') + target.pathname.replace(/\/$/, '')).slice(0, 120);
      if (!label) return null;
      return { label, url: target.href.slice(0, 500) };
    } catch { return null; }
  }

  function readableBio(text, urls) {
    let result = text;
    if (!Array.isArray(urls)) return result;
    for (const entry of urls.slice(0, 30)) {
      if (typeof entry?.url !== 'string' || !entry.url || typeof entry.expanded_url !== 'string') continue;
      try {
        const target = new URL(entry.expanded_url);
        if (target.protocol !== 'http:' && target.protocol !== 'https:') continue;
        // 仅用 X 已返回的网址生成可读文字，不访问短链接或额外请求网站。
        const label = target.hostname.replace(/^www\./, '') + target.pathname.replace(/\/$/, '');
        result = result.split(entry.url).join(label);
      } catch { /* 无法解析的链接保留原文。 */ }
    }
    return result;
  }

  // Apply the same exclusions to embedded and network results, including
  // private subtrees returned alongside otherwise public fields.
  const privateField = key => /payment|login_?verification|phone|direct_?messages?|dm_?report|^dm_|^chat_/i.test(key);
  function publicChildren(node) {
    if (Array.isArray(node)) return node;
    const children = [];
    for (const key in node) {
      if (Object.hasOwn(node, key) && typeof node[key] === 'object' && node[key] && !privateField(key)) children.push(node[key]);
    }
    return children;
  }

  function publicUserId(raw) {
    if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw > 0 ? String(raw) : '';
    if (typeof raw !== 'string') return '';
    if (/^[1-9]\d{0,24}$/.test(raw)) return raw;
    if (raw.length <= 44 && raw.startsWith('VXNlcj')) {
      try { return atob(raw).match(/^User:([1-9]\d{0,24})$/)?.[1] || ''; } catch {}
    }
    return '';
  }

  // 只提取展示所需的账号字段，不保存原始响应、Cookie 或授权头。
  function extractUsers(root) {
    const output = new Map();
    const enclosingIds = new WeakMap();
    const stack = [root];
    let visited = 0;
    while (stack.length && visited++ < 50000) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      // An operation result can wrap the user fields one level below its ID.
      // Only transfer IDs along a user-result edge, never from a post or list.
      for (const field of ['user_results', 'user_result', 'user_result_by_screen_name', 'user_result_by_rest_id']) {
        const result = node[field]?.result;
        const user = result && resultUser(result);
        if (!user || typeof user !== 'object') continue;
        const ids = [];
        if (user !== result) ids.push(result.rest_id, result.id_str, result.id);
        if (ids.length) enclosingIds.set(user, [...(enclosingIds.get(user) || []), ...ids]);
      }
      if (node.__typename === 'Tweet' && node.legacy?.user_id_str) {
        const author = resultUser(node.core?.user_results?.result);
        if (author && typeof author === 'object') {
          enclosingIds.set(author, [...(enclosingIds.get(author) || []), node.legacy.user_id_str]);
        }
      }
      const handle = node.core?.screen_name ?? node.legacy?.screen_name ?? node.screen_name;
      const count = node.relationship_counts?.followers ?? node.legacy?.followers_count ?? node.followers_count;
      if (typeof handle === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(handle)) {
        const key = handle.toLowerCase();
        const record = { handle: key };
        const ids = new Set([node.rest_id, node.id_str, node.legacy?.id_str, node.id,
          ...(enclosingIds.get(node) || [])].map(publicUserId).filter(Boolean));
        if (ids.size) {
          const previous = output.get(key)?.userId;
          if (previous !== undefined) ids.add(previous);
          record.userId = ids.size === 1 ? [...ids][0] : '';
        }
        const following = node.relationship_perspectives?.following ?? node.legacy?.following ?? node.following;
        const followedBy = node.relationship_perspectives?.followed_by ?? node.legacy?.followed_by ?? node.followed_by;
        const requested = node.follow_request_sent ?? node.legacy?.follow_request_sent;
        const blocking = node.relationship_perspectives?.blocking ?? node.legacy?.blocking ?? node.blocking;
        const blockedBy = node.relationship_perspectives?.blocked_by ?? node.legacy?.blocked_by ?? node.blocked_by;
        if (typeof following === 'boolean') record.following = following;
        if (typeof followedBy === 'boolean') record.followedBy = followedBy;
        if (typeof requested === 'boolean') record.followRequestSent = requested;
        if (typeof blocking === 'boolean' || typeof blockedBy === 'boolean') record.followBlocked = blocking === true || blockedBy === true;
        if (Number.isSafeInteger(count) && count >= 0) record.count = count;
        const followingCount = node.relationship_counts?.following ?? node.legacy?.friends_count ?? node.friends_count;
        if (Number.isSafeInteger(followingCount) && followingCount >= 0) record.followingCount = followingCount;
        const rawCreatedAt = node.core?.created_at ?? node.legacy?.created_at ?? node.created_at;
        if (node.core?.created_at_ms != null || (typeof rawCreatedAt === 'string' && rawCreatedAt)) {
          const parsedCreatedAt = node.core?.created_at_ms != null ? timestampMs(node.core.created_at_ms) : Date.parse(rawCreatedAt);
          if (Number.isFinite(parsedCreatedAt) && parsedCreatedAt >= MIN_CREATED_AT && parsedCreatedAt <= Date.now() + 86400000) {
            record.createdAt = parsedCreatedAt;
          }
        }
        const bio = node.profile_bio?.description ?? node.legacy?.description ?? node.description;
        const location = node.location?.location ?? node.legacy?.location ?? node.location;
        if (typeof bio === 'string') {
          const urls = node.profile_bio?.entities?.description?.urls
            ?? node.legacy?.entities?.description?.urls ?? node.entities?.description?.urls;
          record.bio = readableBio(bio, urls).slice(0, 2000);
        }
        if (typeof location === 'string') record.location = location.slice(0, 300);
        const urlEntities = node.profile_bio?.entities?.url?.urls
          ?? node.legacy?.entities?.url?.urls ?? node.entities?.url?.urls;
        if (Array.isArray(urlEntities) && urlEntities.length) {
          const website = parseWebUrl(urlEntities[0]);
          if (website) record.website = website;
        }
        const affiliate = node.affiliates_highlighted_label?.label?.description;
        if (typeof affiliate === 'string' && affiliate.trim()) record.affiliate = affiliate.trim().slice(0, 120);
        const categories = node.professional?.category;
        if (Array.isArray(categories) && typeof categories[0]?.name === 'string' && categories[0].name.trim()) {
          record.category = categories[0].name.trim().slice(0, 100);
        }
        const pinned = node.pinned_items?.tweet_ids_str ?? node.legacy?.pinned_tweet_ids_str;
        if (Array.isArray(pinned) && typeof pinned[0] === 'string' && /^\d{1,25}$/.test(pinned[0])) {
          record.pinnedTweetId = pinned[0];
        }
        const parody = node.parody_commentary_fan_label;
        if (typeof parody === 'string' && parody.trim() && parody.trim() !== 'None') {
          record.parodyLabel = parody.trim().slice(0, 40);
        }
        if (Object.keys(record).length > 1) output.set(key, { ...output.get(key), ...record });
      }
      for (const value of publicChildren(node)) {
        // These user fields were resolved above with per-field precedence.
        // Do not let a stale legacy subobject overwrite the modern result.
        if (handle && value === node.legacy && value?.screen_name) continue;
        if (value && typeof value === 'object') stack.push(value);
      }
    }
    return [...output.values()];
  }

  function httpUrl(value) {
    if (typeof value !== 'string' || !value) return '';
    try {
      const target = new URL(value);
      return target.protocol === 'http:' || target.protocol === 'https:' ? target.href.slice(0, 1000) : '';
    } catch { return ''; }
  }

  function timestampMs(ms) {
    const value = typeof ms === 'string' && /^\d{13}$/.test(ms) ? Number(ms) : ms;
    return Number.isSafeInteger(value) && value >= MIN_CREATED_AT ? value : NaN;
  }

  function postTime(node) {
    return node.details?.created_at_ms == null ? Date.parse(node.legacy?.created_at ?? node.created_at)
      : timestampMs(node.details.created_at_ms);
  }

  function resultUser(result) {
    return result?.core || result?.legacy ? result : result?.user ?? result;
  }

  // 只为「复制为 Markdown」整理 X 已返回的正文，不额外请求，仅在内存中短暂保留。
  function tweetTextRecord(node, id, quotedId, now) {
    const legacy = node.legacy || {};
    const body = typeof node.details?.full_text === 'string' ? node.details : legacy;
    const note = node.note_tweet?.note_tweet_results?.result;
    const unescape = value => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    let text;
    let urls;
    if (typeof note?.text === 'string' && note.text) {
      text = unescape(note.text);
      urls = note.entity_set?.urls;
    } else if (typeof body.full_text === 'string') {
      // X 的 display_text_range 按反转义后的 Unicode 码点计数。
      text = unescape(body.full_text);
      const range = body.display_text_range;
      if (Array.isArray(range) && Number.isSafeInteger(range[0]) && Number.isSafeInteger(range[1]) && range[0] >= 0 && range[1] >= range[0]) {
        text = Array.from(text).slice(range[0], range[1]).join('');
      }
      urls = body.url_entities ?? node.url_entities ?? legacy.entities?.urls;
    } else return null;
    const mediaEntities = Array.isArray(node.media_entities2) ? node.media_entities2
      : Array.isArray(legacy.extended_entities?.media) ? legacy.extended_entities.media
      : Array.isArray(legacy.entities?.media) ? legacy.entities.media : [];
    for (const item of mediaEntities.slice(0, 20)) {
      if (typeof item?.url === 'string' && item.url) text = text.split(item.url).join('');
    }
    if (Array.isArray(urls)) {
      for (const entry of urls.slice(0, 50)) {
        if (typeof entry?.url !== 'string' || !entry.url) continue;
        const expanded = httpUrl(entry.expanded_url);
        if (!expanded) continue;
        const linksQuote = quotedId && expanded.match(/\/status(?:es)?\/(\d{1,25})/)?.[1] === quotedId;
        text = text.split(entry.url).join(linksQuote ? '' : expanded);
      }
    }
    text = text.replace(/[ \t]+$/gm, '').trim().slice(0, MAX_TEXT);
    const record = { id, text, observedAt: now };
    const author = resultUser(node.core?.user_results?.result);
    const handle = author?.core?.screen_name ?? author?.legacy?.screen_name;
    const name = author?.core?.name ?? author?.legacy?.name;
    if (typeof handle === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(handle)) record.authorHandle = handle;
    if (typeof name === 'string' && name.trim()) record.authorName = name.trim().slice(0, 100);
    const createdAt = postTime(node);
    if (Number.isFinite(createdAt) && createdAt <= now + 86400000) record.createdAt = createdAt;
    if (quotedId) record.quotedId = quotedId;
    const media = [];
    for (const item of mediaEntities.slice(0, 10)) {
      const poster = httpUrl(item?.media_url_https);
      if (item?.type === 'photo' && poster) media.push({ kind: 'photo', url: poster });
      else if ((item?.type === 'video' || item?.type === 'animated_gif') && httpUrl(item.expanded_url)) {
        media.push({ kind: item.type === 'video' ? 'video' : 'gif', url: httpUrl(item.expanded_url) });
      }
    }
    if (media.length) record.media = media;
    const articleTitle = node.article?.article_results?.result?.title;
    if (typeof articleTitle === 'string' && articleTitle.trim()) record.articleTitle = articleTitle.trim().slice(0, 300);
    return record;
  }

  // Never request tweet details: these metrics come only from responses X already received.
  function consumeTweets(root, order) {
    const stack = [{ node: root, promoted: false }];
    const records = new Map();
    const textRecords = new Map();
    let postCandidates = 0;
    let visited = 0;
    const now = Date.now();
    while (stack.length && visited++ < 50000) {
      const { node, promoted: inherited } = stack.pop();
      if (!node || typeof node !== 'object') continue;
      let promoted = inherited;
      try {
        promoted = inherited || Object.hasOwn(node, 'promotedMetadata')
          || Object.hasOwn(node, 'promoted_metadata') || /^promoted-/.test(node.entryId || node.entry_id || '');
        const id = node.rest_id ?? node.legacy?.id_str;
        // A nested reference is not an observation, even when it carries legacy metadata.
        const reference = !promoted && !Object.hasOwn(node, 'views') && node.details?.created_at_ms == null
          && node.legacy?.created_at == null && node.created_at == null;
        if (!reference && !promoted && node.__typename === 'Tweet') postCandidates++;
        if (!reference && (node.__typename === 'Tweet' || (node.legacy?.created_at && !node.legacy.screen_name) || node.details?.created_at_ms != null) && /^\d{1,25}$/.test(id || '')) {
          const raw = node.views?.count;
          const views = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
          const createdAt = postTime(node);
          const visible = node.views?.state === 'EnabledWithCount'
            || (node.details?.created_at_ms != null && node.views && !Object.hasOwn(node.views, 'state'));
          const record = { id, observedAt: now, valid: !promoted && !!visible
            && Number.isSafeInteger(views) && views >= 0 && Number.isFinite(createdAt) && createdAt <= now };
          if (promoted) record.promoted = true;
          const quoted = node.quoted_tweet_results?.result ?? node.quoted_status_result?.result;
          const quotedId = node.legacy?.quoted_status_id_str ?? node.quoted_tweet_results?.rest_id ?? quoted?.rest_id ?? quoted?.tweet?.rest_id;
          if (typeof quotedId === 'string' && /^\d{1,25}$/.test(quotedId)) record.quotedId = quotedId;
          if (!promoted) {
            const textRecord = tweetTextRecord(node, id, record.quotedId, now);
            if (textRecord) textRecords.set(id, textRecord);
          }
          if (record.valid) {
            Object.assign(record, { views, createdAt });
            for (const [field, source] of Object.entries({ likes: 'favorite_count', reposts: 'retweet_count', replies: 'reply_count', bookmarks: 'bookmark_count' })) {
              const value = node.counts?.[source] ?? node.legacy?.[source];
              if (Number.isSafeInteger(value) && value >= 0) record[field] = value;
            }
            const authorNode = resultUser(node.core?.user_results?.result);
            const authorHandle = authorNode?.core?.screen_name ?? authorNode?.legacy?.screen_name ?? authorNode?.screen_name;
            if (typeof authorHandle === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(authorHandle)) {
              record.authorHandle = authorHandle.toLowerCase();
            }
            const authorFollowers = authorNode?.relationship_counts?.followers
              ?? authorNode?.legacy?.followers_count ?? authorNode?.followers_count;
            if (Number.isSafeInteger(authorFollowers) && authorFollowers >= 0) {
              record.authorFollowers = authorFollowers;
            }
          }
          // If any occurrence belongs to an ad, fail closed for that response.
          if (records.get(id)?.valid !== false || (promoted && !records.get(id)?.promoted)) records.set(id, record);
        }
      } catch { continue; } // Malformed data is confined to this record.
      for (const value of publicChildren(node)) {
        if (value && typeof value === 'object') stack.push({ node: value, promoted });
      }
    }
    if (postCandidates && !records.size) {
      window.postMessage({ channel: CHANNEL, type: 'unrecognized-posts', count: postCandidates }, location.origin);
    }
    for (const [id, record] of records) {
      if (orderOf.get(tweets.get(id)) > order) {
        records.delete(id);
        textRecords.delete(id);
        continue;
      }
      orderOf.set(record, order);
      tweets.delete(id);
      tweets.set(id, record);
    }
    for (const [id, record] of tweets) if (now - record.observedAt >= TTL) tweets.delete(id);
    trim(tweets);
    publishTweets([...records.values()]);
    for (const [id, record] of textRecords) {
      if (orderOf.get(texts.get(id)) > order) { textRecords.delete(id); continue; }
      orderOf.set(record, order);
      texts.delete(id);
      texts.set(id, record);
    }
    for (const [id, record] of texts) if (now - record.observedAt >= TTL) texts.delete(id);
    trim(texts);
    publishTexts([...textRecords.values()]);
  }

  function publishTweets(records) {
    for (let i = 0; i < records.length; i += 250) {
      window.postMessage({ channel: CHANNEL, type: 'tweets', tweets: records.slice(i, i + 250) }, location.origin);
    }
  }

  function publishTexts(records) {
    for (let i = 0; i < records.length; i += 100) {
      window.postMessage({ channel: CHANNEL, type: 'texts', texts: records.slice(i, i + 100) }, location.origin);
    }
  }

  function publish(records) {
    for (let i = 0; i < records.length; i += 250) {
      window.postMessage({ channel: CHANNEL, type: 'counts', users: records.slice(i, i + 250) }, location.origin);
    }
  }

  function publishLists(payload) {
    window.postMessage({ channel: CHANNEL, type: 'lists', ...payload }, location.origin);
  }

  function parseJsonSafe(raw) {
    if (typeof raw !== 'string' || !raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  function parseListObject(node, knownList = false) {
    if (!node || typeof node !== 'object') return null;
    const id = numericId(node.rest_id ?? node.id_str);
    const name = typeof node.name === 'string' ? node.name.trim() : '';
    if (!/^\d{1,25}$/.test(id) || !name) return null;
    if (!knownList && node.mode === undefined && node.member_count === undefined && node.pinning === undefined && node.is_member === undefined) {
      return null;
    }
    const modeField = node.accessibility ?? node.mode;
    const rawMode = typeof modeField === 'string' ? modeField.toLowerCase() : '';
    const mode = rawMode === 'private' ? 'Private' : rawMode === 'public' ? 'Public' : '';
    const owner = resultUser(node.user_results?.result);
    const rawOwner = owner?.core?.screen_name ?? owner?.legacy?.screen_name
      ?? node.user?.screen_name;
    const ownerHandle = typeof rawOwner === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(rawOwner)
      ? rawOwner.toLowerCase()
      : '';
    const record = { id, name: name.slice(0, 120) };
    if (mode) record.mode = mode;
    if (ownerHandle) record.ownerHandle = ownerHandle;
    if (typeof node.pinning === 'boolean') record.pinned = node.pinning;
    if (Number.isSafeInteger(node.member_count) && node.member_count >= 0) record.memberCount = node.member_count;
    if (typeof node.is_member === 'boolean') record.isMember = node.is_member;
    return record;
  }

  function mergeOwnedList(record, now) {
    const previous = ownedListsCache.get(record.id)?.value || {};
    const merged = { ...previous, ...record };
    delete merged.isMember;
    ownedListsCache.set(record.id, { value: merged, at: now });
    while (ownedListsCache.size > 200) ownedListsCache.delete(ownedListsCache.keys().next().value);
  }

  function extractListsFromTree(root) {
    const output = new Map();
    const stack = [root];
    let visited = 0;
    while (stack.length && visited++ < 50000) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      const parsed = parseListObject(node);
      if (parsed) {
        const existing = output.get(parsed.id) || {};
        output.set(parsed.id, { ...existing, ...parsed });
      }
      for (const value of publicChildren(node)) {
        if (value && typeof value === 'object') stack.push(value);
      }
    }
    return [...output.values()];
  }

  function extractListMemberHandles(root) {
    const handles = new Set();
    let hasBottomCursor = false;
    const stack = [root];
    let visited = 0;
    while (stack.length && visited++ < 50000) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if ((node.cursorType ?? node.cursor_type) === 'Bottom' && typeof node.value === 'string' && !/^0\|/.test(node.value)) {
        hasBottomCursor = true;
      }
      if (node.itemType === 'TimelineUser' || node.__typename === 'TimelineUser') {
        const user = resultUser(node.user_results?.result);
        const rawHandle = user?.core?.screen_name ?? user?.legacy?.screen_name ?? user?.screen_name;
        if (typeof rawHandle === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(rawHandle)) {
          handles.add(rawHandle.toLowerCase());
        }
        continue;
      }
      for (const value of publicChildren(node)) {
        if (value && typeof value === 'object') stack.push(value);
      }
    }
    return { handles: [...handles], hasBottomCursor };
  }

  function extractListTimelineAuthors(root) {
    const handles = new Set();
    const stack = [{ node: root, promoted: false }];
    let visited = 0;
    while (stack.length && visited++ < 50000) {
      const { node, promoted: inherited } = stack.pop();
      if (!node || typeof node !== 'object') continue;
      const promoted = inherited || Object.hasOwn(node, 'promotedMetadata')
        || Object.hasOwn(node, 'promoted_metadata') || /^promoted-/.test(node.entryId || node.entry_id || '');
      if (node.itemType === 'TimelineTweet' || node.__typename === 'TimelineTweet') {
        if (!promoted) {
          const rawResult = node.tweet_results?.result;
          const tweet = rawResult?.tweet ?? rawResult;
          const authorNode = resultUser(tweet?.core?.user_results?.result);
          const rawHandle = authorNode?.core?.screen_name ?? authorNode?.legacy?.screen_name ?? authorNode?.screen_name;
          if (typeof rawHandle === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(rawHandle)) {
            handles.add(rawHandle.toLowerCase());
          }
        }
        continue;
      }
      for (const value of publicChildren(node)) {
        if (value && typeof value === 'object') stack.push({ node: value, promoted });
      }
    }
    return [...handles];
  }

  function rememberListMembers(listId, handles, complete, now) {
    const cached = listMembersCache.get(listId);
    const set = complete ? new Set() : new Set(cached?.handles || []);
    for (const handle of handles) {
      if (set.size >= MAX_USERS) break;
      set.add(handle);
    }
    listMembersCache.set(listId, { handles: [...set], complete: Boolean(complete || cached?.complete), at: now });
    while (listMembersCache.size > 30) listMembersCache.delete(listMembersCache.keys().next().value);
  }

  const numericId = value => typeof value === 'string' && /^\d{1,25}$/.test(value) ? value : '';
  const memberOps = new Map([
    ['ListAddMember', 'add'], ['ListRemoveMember', 'remove'],
    ['ListMemberAdd', 'add'], ['setListMembershipRemoveMutation', 'remove']
  ]);

  function memberOperation(url) {
    if (!url || !isUserResponse(url)) return;
    const name = new URL(url, location.href).pathname.match(/^\/(?:i\/api\/)?graphql\/[^/]+\/(\w+)$/)?.[1];
    return memberOps.has(name) ? name : undefined;
  }

  function memberIds(body) {
    if (typeof body !== 'string' || body.length > 20000) return;
    const variables = parseJsonSafe(body)?.variables;
    const listId = numericId(variables?.listId);
    const userId = numericId(variables?.userId);
    return { listId, userId };
  }

  function consumeLists(json, url, ids, now) {
    // Inline packets have no request URL or variables. Never take IDs from
    // the current page's query string or from Relay's opaque node ID.
    const parsed = url ? new URL(url, location.href) : null;
    const path = parsed?.pathname || '';
    const operation = path.match(/^\/(?:i\/api\/)?graphql\/[^/]+\/(\w+)$/)?.[1];
    const vars = parseJsonSafe(parsed?.searchParams.get('variables'));
    const data = json.data;
    const items = data?.pinned_timelines?.pinned_timelines;
    if (Array.isArray(items)) {
      const lists = [];
      for (const item of items) {
        if (item?.__typename !== 'ListPinnedTimeline') continue;
        const list = parseListObject(item.list, true);
        if (!list) continue;
        list.pinned = true;
        lists.push(list);
        mergeOwnedList(list, now);
      }
      pinnedListsCache = { lists, at: now };
      publishLists({ kind: 'pinned', lists, observedAt: now });
    }

    const owner = data?.user_result_by_rest_id?.result;
    const slice = owner?.ownerships_slice ?? owner?.user?.ownerships_slice;
    const rows = slice?.slice?.items ?? slice?.items;
    if (Array.isArray(rows) || operation === 'ListsManagementPageTimeline' || operation === 'ListOwnerships') {
      const isOwnerships = Array.isArray(rows) || operation === 'ListOwnerships';
      const lists = Array.isArray(rows) ? rows.map(row => parseListObject(row?.list, true)).filter(Boolean)
        : extractListsFromTree(json);
      for (const list of lists) mergeOwnedList(list, now);
      // Legacy userId identifies the viewer. Only the new slice uses it for the member.
      const targetUserId = numericId(operation !== 'ListOwnerships' && Array.isArray(rows)
        ? vars?.userId : vars?.isListMemberTargetUserId);
      publishLists({ kind: isOwnerships ? 'ownerships' : 'management', lists, targetUserId, observedAt: now });
    }

    if (/^\/(?:i\/api\/)?1\.1\/lists\/memberships\.json$/.test(path)) {
      const targetUserId = numericId(parsed.searchParams.get('user_id'));
      const lists = [];
      for (const item of Array.isArray(json.lists) ? json.lists : []) {
        const list = parseListObject(item);
        if (list) lists.push({ ...list, isMember: true });
      }
      publishLists({ kind: 'memberships', lists, targetUserId, observedAt: now });
    }

    const root = data?.list_by_rest_id_v2;
    const legacyMembers = operation === 'ListMembers';
    const listId = numericId(vars?.listId ?? vars?.rest_id ?? (legacyMembers ? null : root?.rest_id));
    if (listId && (legacyMembers || !root?.rest_id || root.rest_id === listId)) {
      const members = legacyMembers ? json : root?.members_timeline;
      if (members) {
        const { handles, hasBottomCursor } = extractListMemberHandles(members);
        // ListMembers reports pagination independently of optional field errors.
        const complete = !vars?.cursor && !hasBottomCursor
          && (legacyMembers || (!json.errors?.length && !!vars && handles.length > 0));
        if (legacyMembers || handles.length) {
          rememberListMembers(listId, handles, complete, now);
          publishLists({ kind: 'members', listId, handles, complete, observedAt: now });
        }
      }
      const posts = root?.tweets_timeline ?? (operation === 'ListLatestTweetsTimeline' && !root ? json : null);
      if (posts) {
        const handles = extractListTimelineAuthors(posts);
        if (handles.length) rememberListMembers(listId, handles, false, now);
        publishLists({ kind: 'timeline', listId, handles, observedAt: now });
      }
    }

    const action = memberOps.get(operation);
    if (!action) return;
    if (operation === 'ListAddMember' || operation === 'ListRemoveMember') {
      // 1.0.6 accepts a returned list despite errors on nested optional fields.
      const list = parseListObject(data?.list);
      const fatal = Array.isArray(json.errors)
        && json.errors.some(err => !Array.isArray(err?.path) || err.path.length <= 1);
      const ok = !fatal && Boolean(list || (!json.errors?.length && data));
      if (list) mergeOwnedList(list, now);
      publishLists({ kind: 'member-mutation', action, listId: list?.id || ids?.listId || '',
        userId: ids?.userId || '', list: list || undefined, ok, observedAt: now });
      return;
    }
    if (!ids?.listId || !ids.userId) return;
    const noErrors = json.errors == null || (Array.isArray(json.errors) && json.errors.length === 0);
    let ok = false;
    if (data && Object.hasOwn(data, 'list_member_add_v4')) {
      ok = action === 'add' && noErrors && data.list_member_add_v4?.__typename === 'AddListMemberSuccessResult';
    } else if (data && Object.hasOwn(data, 'list_member_remove_v3')) {
      const removed = data.list_member_remove_v3;
      ok = action === 'remove' && noErrors && !!removed && typeof removed === 'object' && !Array.isArray(removed);
    }
    publishLists({ kind: 'member-mutation', action, ...ids, ok, observedAt: now });
  }

  function consume(json, url, startedAt, ids = null, order = 0) {
    if (!json || typeof json !== 'object') return;
    const path = url ? new URL(url, location.href).pathname : '';
    if (privateField(path.split('/').pop())) return;
    const payload = Object.hasOwn(json, 'data') ? json.data : json;
    const records = extractUsers(payload);
    consumeTweets(payload, order);
    const friendshipAction = path.match(/\/friendships\/(create|destroy|cancel)\.json$/)?.[1];
    const blockAction = path.match(/\/blocks\/(create|destroy)\.json$/)?.[1];
    const action = friendshipAction || blockAction;
    if (action && json?.errors) return;
    // 原生关注/屏蔽接口成功时状态字段仍可能是操作前的值，以成功动作和请求中标识为准。
    const rawTarget = json?.screen_name ?? json?.legacy?.screen_name;
    const targetHandle = typeof rawTarget === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(rawTarget) ? rawTarget.toLowerCase() : null;
    if (action && targetHandle && !records.some(record => record.handle === targetHandle)) {
      records.push({ handle: targetHandle });
    }
    if (friendshipAction && targetHandle) {
      for (const record of records) {
        if (record.handle !== targetHandle) continue;
        record.following = friendshipAction === 'create' && record.followRequestSent !== true;
        if (friendshipAction !== 'create') record.followRequestSent = false;
      }
    }
    if (blockAction && targetHandle) {
      for (const record of records) {
        if (record.handle !== targetHandle) continue;
        if (blockAction === 'create') {
          record.followBlocked = true;
          record.following = false;
          record.followRequestSent = false;
        } else {
          record.followBlocked = (json?.blocked_by ?? json?.legacy?.blocked_by) === true;
        }
      }
    }
    const now = Date.now();
    const updates = [];
    for (const record of records) {
      const cached = users.get(record.handle) || {};
      const update = { handle: record.handle };
      for (const field of FIELDS) {
        if (!Object.hasOwn(record, field)) continue;
        const followField = FOLLOW_FIELDS.has(field);
        // A late profile read may describe the relationship before a completed follow action.
        const at = followField && !action ? startedAt : now;
        const previous = cached[field]?.at;
        if (followField && (previous > at || (!action && previous === at))) continue;
        if (!followField && cached[field]?.order > order) continue;
        cached[field] = { value: record[field], at, order };
        update[field] = record[field];
        if (followField) (update.observedAt ||= {})[field] = at;
      }
      if (Object.keys(update).length === 1) continue;
      users.delete(record.handle);
      users.set(record.handle, cached);
      updates.push(update);
    }
    trim(users, true);
    publish(updates);
    consumeLists(json, url, ids, now);
  }

  function isUserResponse(url) {
    try {
      const parsed = new URL(url, location.href);
      const action = /^\/1\.1\/(?:friendships\/(?:create|destroy|cancel)|blocks\/(?:create|destroy)|lists\/memberships)\.json$/;
      if (parsed.origin === 'https://api.x.com' && !parsed.username && !parsed.password) {
        return /^\/graphql\/[\w-]+\/[\w-]+$/.test(parsed.pathname) || action.test(parsed.pathname);
      }
      return parsed.origin === location.origin && parsed.pathname.startsWith('/i/api/')
        && (parsed.pathname.startsWith('/i/api/graphql/') || action.test(parsed.pathname.slice('/i/api'.length)));
    } catch { return false; }
  }

  // Skip each literal and its escaped pairs as a unit. Text inside a post
  // can itself look like a stream call or a serialized array.
  function stringEnd(source, start) {
    const quote = source[start];
    for (let i = start + 1; i < source.length; i++) {
      if (source[i] === quote) return i + 1;
      if (source[i] === '\\') i++;
    }
    return source.length;
  }

  function readPackets(source, accept) {
    // Sticky patterns consume only the next field. Large strings are walked
    // forward, never matched by a backtracking expression.
    const stream = /\$R\[\d+\]\.next\(\s*/y;
    const array = /(?:messagesBeforeDehydration|"messagesBeforeDehydration")\s*:\s*(?:\$R\[\d+\]\s*=\s*)?\[/y;
    const completed = /\s*(?:\$R\[\d+\]\s*=\s*)?\{\s*"?kind"?\s*:\s*1\s*,\s*"?requestId"?\s*:\s*/y;
    const number = /\d+/y;
    const key = /\s*,\s*"?key"?\s*:\s*/y;
    const ok = /\s*,\s*"?result"?\s*:\s*(?:\$R\[\d+\]\s*=\s*)?\{\s*"?kind"?\s*:\s*0/y;
    const value = /\s*,\s*"?value"?\s*:\s*/y;
    const endResult = /\s*\}/y;
    const endCall = /\s*\}\s*\)/y;
    const endItem = /\s*\}\s*(?=[,\]])/y;
    function take(pattern, pos) {
      pattern.lastIndex = pos;
      return pattern.test(source) ? pattern.lastIndex : -1;
    }
    function message(start, terminator) {
      let pos = take(completed, start);
      if (pos < 0) return start;
      pos = source[pos] === '"' ? stringEnd(source, pos) : take(number, pos);
      if (pos < 0) return start;
      pos = take(key, pos);
      if (pos < 0 || source[pos] !== '"') return start;
      pos = stringEnd(source, pos);
      // Completed packets now carry result: {kind: 0, value: ...}.
      // A flat value is still accepted, but never an error result.
      const result = take(ok, pos);
      const begin = take(value, result < 0 ? pos : result);
      if (begin < 0 || source[begin] !== '"') return start;
      const end = stringEnd(source, begin);
      pos = result < 0 ? end : take(endResult, end);
      if (pos < 0) return start;
      const next = take(terminator, pos);
      if (next < 0) return start;
      const literal = source.slice(begin, end).replace(/\\(?:x[\da-fA-F]{2}|.)/gs, pair => {
        if (pair[1] === "'") return "'";
        if (pair[1] === 'x' && pair.length === 4) return '\\u00' + pair.slice(2);
        return pair;
      });
      const json = parseJsonSafe(literal);
      if (typeof json === 'string') accept(json);
      return next;
    }

    // Only direct elements of the named array qualify. Unrecognized entries
    // are skipped structurally, so the next sibling can still be decoded.
    let depth = 0;
    for (let i = 0; i < source.length;) {
      const ch = source[i];
      if (!depth && ch === '$') {
        const start = take(stream, i);
        if (start >= 0) { i = message(start, endCall); continue; }
      }
      if (!depth && (ch === 'm' || ch === '"') && !/[\w$]/.test(source[i - 1] || '')) {
        const start = take(array, i);
        if (start >= 0) {
          depth = 1;
          i = message(start, endItem);
          continue;
        }
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        i = stringEnd(source, i);
        continue;
      }
      if (ch === '/' && source[i + 1] === '/') {
        const end = source.indexOf('\n', i + 2);
        if (end < 0) break;
        i = end + 1;
        continue;
      }
      if (ch === '/' && source[i + 1] === '*') {
        const end = source.indexOf('*/', i + 2);
        if (end < 0) break;
        i = end + 2;
        continue;
      }
      if (depth === 1 && ch === ',') {
        i = message(i + 1, endItem);
        continue;
      }
      if (depth) {
        if (ch === '[' || ch === '{' || ch === '(') depth++;
        if (ch === ']' || ch === '}' || ch === ')') depth--;
      }
      i++;
    }
  }

  // X can replace /i/status/123 with /author/status/123 during initial load.
  // Keep the stream for that post, but stop on a different SPA destination.
  function initialPage(path) {
    const id = path.match(/^\/(?:i\/web|\w{1,15})\/status\/(\d{1,25})\/?$/i)?.[1];
    return id ? 'status:' + id : path.replace(/\/$/, '').toLowerCase();
  }

  // Read initial GraphQL payloads without evaluating page code or installing
  // hooks on the page's stream objects.
  function observeInitialPosts() {
    if (document.readyState !== 'loading') return;
    const page = initialPage(location.pathname);
    const seen = new Set();
    let retained = 0;
    function inspect(node) {
      if (node.localName !== 'script' || node.hasAttribute('src')) return;
      const source = node.textContent;
      if (!source || source.length > 2000000) return;
      if (node.type === 'application/json' && !source.includes('.next(') && !source.includes('messagesBeforeDehydration')) {
        if (source.includes('entities') && source.includes('screen_name')) {
          const parsed = parseJsonSafe(source);
          const records = extractEntityUsers(parsed?.entities?.users?.entities);
          if (records.length) {
            try { consume({ data: records }, null, Date.now(), null, 0); } catch { /* Ignore malformed data. */ }
          }
        }
        return;
      }
      if (!source.includes('.next(') && !source.includes('messagesBeforeDehydration')) return;
      readPackets(source, json => {
        if (seen.has(json)) return;
        const packet = parseJsonSafe(json);
        if (!packet?.data || typeof packet.data !== 'object') return;
        // Bound both the number and total length of transient packet keys.
        while (seen.size >= 256 || retained + json.length > 4000000) {
          const oldest = seen.values().next().value;
          retained -= oldest.length;
          seen.delete(oldest);
        }
        seen.add(json);
        retained += json.length;
        // Keep unexpected field types in one response isolated from siblings.
        try { consume(packet, null, Date.now()); } catch { /* Ignore malformed data. */ }
      });
    }
    function drain(changes) {
      if (initialPage(location.pathname) !== page) return observer.disconnect();
      for (const change of changes) {
        for (const node of change.addedNodes) inspect(node);
        // The parser can append text incrementally before a script removes
        // itself. Retry the complete node, not every intermediate text edit.
        for (const node of change.removedNodes) inspect(node);
      }
    }
    const observer = new MutationObserver(drain);
    observer.observe(document, { childList: true, subtree: true });
    window.addEventListener('load', () => {
      drain(observer.takeRecords());
      observer.disconnect();
      if (initialPage(location.pathname) === page) for (const script of document.scripts) inspect(script);
      seen.clear();
    }, { once: true });
  }
  observeInitialPosts();

  // Classic pages can bootstrap the signed-in user's public profile before
  // the first observed request. Read only the public users table, once.
  let readInitialUsers = false;
  function extractEntityUsers(entities) {
    if (!entities || typeof entities !== 'object') return [];
    const records = [];
    for (const key of Object.keys(entities).slice(0, MAX_USERS)) {
      const user = entities[key];
      const screen_name = user?.screen_name;
      const id = publicUserId(key);
      if (!id || typeof screen_name !== 'string' || !/^[a-zA-Z0-9_]{1,15}$/.test(screen_name)) continue;
      if ([user.id, user.id_str].map(publicUserId).some(other => other && other !== id)) continue;
      records.push({ screen_name, id_str: id });
    }
    return records;
  }
  function replayInitialUsers() {
    if (readInitialUsers) return;
    const records = extractEntityUsers(window.__INITIAL_STATE__?.entities?.users?.entities);
    if (!records.length) return;
    readInitialUsers = true;
    consume({ data: records }, null, Date.now(), null, 0);
  }
  document.addEventListener('DOMContentLoaded', replayInitialUsers, { once: true });
  window.addEventListener('load', replayInitialUsers, { once: true });
  replayInitialUsers();

  // 克隆响应，不消耗 X 自己需要读取的正文；额外处理失败不能影响原请求。
  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const startedAt = Date.now();
    const order = ++requestOrder;
    const input = args[0];
    const operation = memberOperation(typeof input === 'string' ? input : input?.url ?? input?.href);
    let ids;
    if (operation) {
      try {
        const body = args[1]?.body;
        if (body != null) ids = memberIds(body);
        else if (typeof Request !== 'undefined' && input instanceof Request) {
          ids = input.clone().text().then(memberIds).catch(() => null);
        }
      } catch { /* Leave X's request untouched. */ }
    }
    const pending = Reflect.apply(originalFetch, this, args);
    pending.then(response => {
      if (response.ok && isUserResponse(response.url)) {
        response.clone().json().then(async json => {
          const matched = operation && operation === memberOperation(response.url);
          consume(json, response.url, startedAt, matched ? await ids : null, order);
        }).catch(() => {});
      }
    }).catch(() => {});
    return pending;
  };

  // X 当前使用 XHR，兼容将来改用 fetch 的情况。
  // Decide at open(), before touching the body. Keep just the operation
  // identifier, never the URL, body or headers of unrelated XHRs.
  const xhrOps = new WeakMap();
  const originalOpen = XMLHttpRequest.prototype.open;
  if (originalOpen) {
    XMLHttpRequest.prototype.open = function (...args) {
      const result = Reflect.apply(originalOpen, this, args);
      const operation = memberOperation(args[1]);
      if (operation) xhrOps.set(this, operation);
      else xhrOps.delete(this);
      return result;
    };
  }
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    const startedAt = Date.now();
    const order = ++requestOrder;
    const operation = xhrOps.get(this);
    const ids = operation ? memberIds(args[0]) : null;
    this.addEventListener('loadend', () => {
      try {
        if (this.status < 200 || this.status >= 300 || !isUserResponse(this.responseURL)) return;
        const matched = operation && operation === memberOperation(this.responseURL);
        if (this.responseType === 'json') consume(this.response, this.responseURL, startedAt, matched ? ids : null, order);
        else if (!this.responseType || this.responseType === 'text') consume(JSON.parse(this.responseText), this.responseURL, startedAt, matched ? ids : null, order);
      } catch { /* 非 JSON 或接口异常时，不改动页面行为。 */ }
    }, { once: true });
    return Reflect.apply(originalSend, this, args);
  };

  // 两个脚本启动顺序不固定，界面准备好时重放本次页面收到的数据。
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin
        || event.data?.channel !== CHANNEL || event.data.type !== 'ready') return;
    replayInitialUsers();
    const now = Date.now();
    const records = [];
    for (const [handle, cached] of users) {
      const record = { handle, observedAt: {} };
      for (const field of FIELDS) {
        if (cached[field] && now - cached[field].at < TTL) {
          record[field] = cached[field].value;
          record.observedAt[field] = cached[field].at;
        }
      }
      if (Object.keys(record.observedAt).length) records.push(record);
    }
    publish(records);
    publishTweets([...tweets.values()].filter(record => now - record.observedAt < TTL));
    publishTexts([...texts.values()].filter(record => now - record.observedAt < TTL));
    if (pinnedListsCache && now - pinnedListsCache.at < TTL) {
      publishLists({ kind: 'pinned', lists: pinnedListsCache.lists, observedAt: pinnedListsCache.at });
    }
    const owned = [];
    for (const [id, entry] of ownedListsCache) {
      if (now - entry.at < TTL) owned.push(entry.value);
      else ownedListsCache.delete(id);
    }
    if (owned.length) publishLists({ kind: 'management', lists: owned, observedAt: now });
    for (const [listId, entry] of listMembersCache) {
      if (now - entry.at < TTL) publishLists({ kind: 'members', listId, handles: entry.handles, complete: entry.complete, observedAt: entry.at });
      else listMembersCache.delete(listId);
    }
  });
})();
