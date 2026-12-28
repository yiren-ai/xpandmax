(() => {
  'use strict';
  const CHANNEL = 'x-follower-count-v1';
  const MAX_USERS = 5000;
  const users = new Map();
  const tweets = new Map();
  const texts = new Map();
  const MAX_TEXT = 30000;
  let pinnedListsCache = null;
  const ownedListsCache = new Map();
  const listMembersCache = new Map();
  const TTL = 30 * 60 * 1000;
  const FOLLOW_FIELDS = new Set(['following', 'followRequestSent', 'followBlocked']);
  const FIELDS = [
    'count', 'followingCount', 'createdAt',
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

  // 只提取展示所需的账号字段，不保存原始响应、Cookie 或授权头。
  function extractUsers(root) {
    const output = new Map();
    const stack = [root];
    let visited = 0;
    while (stack.length && visited++ < 50000) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      const handle = node.core?.screen_name ?? node.legacy?.screen_name ?? node.screen_name;
      const count = node.relationship_counts?.followers ?? node.legacy?.followers_count ?? node.followers_count;
      if (typeof handle === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(handle)) {
        const key = handle.toLowerCase();
        const record = { handle: key };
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
      for (const value of Object.values(node)) {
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
  function consumeTweets(root) {
    const stack = [{ node: root, promoted: false }];
    const records = new Map();
    const textRecords = new Map();
    let visited = 0;
    const now = Date.now();
    while (stack.length && visited++ < 50000) {
      const { node, promoted: inherited } = stack.pop();
      if (!node || typeof node !== 'object') continue;
      const promoted = inherited || Object.hasOwn(node, 'promotedMetadata')
        || Object.hasOwn(node, 'promoted_metadata') || /^promoted-/.test(node.entryId || node.entry_id || '');
      const id = node.rest_id ?? node.legacy?.id_str;
      if ((node.__typename === 'Tweet' || node.legacy?.created_at || node.details?.created_at_ms != null) && /^\d{1,25}$/.test(id || '')) {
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
      for (const value of Object.values(node)) {
        if (value && typeof value === 'object') stack.push({ node: value, promoted });
      }
    }
    for (const [id, record] of records) { tweets.delete(id); tweets.set(id, record); }
    for (const [id, record] of tweets) if (now - record.observedAt >= TTL) tweets.delete(id);
    while (tweets.size > MAX_USERS) tweets.delete(tweets.keys().next().value);
    publishTweets([...records.values()]);
    for (const [id, record] of textRecords) { texts.delete(id); texts.set(id, record); }
    for (const [id, record] of texts) if (now - record.observedAt >= TTL) texts.delete(id);
    while (texts.size > MAX_USERS) texts.delete(texts.keys().next().value);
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

  function parseListObject(node) {
    if (!node || typeof node !== 'object') return null;
    const id = typeof node.id_str === 'string' ? node.id_str : '';
    const name = typeof node.name === 'string' ? node.name.trim() : '';
    if (!/^\d{1,25}$/.test(id) || !name) return null;
    if (node.mode === undefined && node.member_count === undefined && node.pinning === undefined && node.is_member === undefined) {
      return null;
    }
    const rawMode = typeof node.mode === 'string' ? node.mode.toLowerCase() : '';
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
      for (const value of Object.values(node)) {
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
      if (node.cursorType === 'Bottom' && typeof node.value === 'string' && !/^0\|/.test(node.value)) {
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
      for (const value of Object.values(node)) {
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
          const tweet = rawResult?.__typename === 'TweetWithVisibilityResults' ? rawResult.tweet : rawResult;
          const authorNode = resultUser(tweet?.core?.user_results?.result);
          const rawHandle = authorNode?.core?.screen_name ?? authorNode?.legacy?.screen_name ?? authorNode?.screen_name;
          if (typeof rawHandle === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(rawHandle)) {
            handles.add(rawHandle.toLowerCase());
          }
        }
        continue;
      }
      for (const value of Object.values(node)) {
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

  function consumeLists(json, url, requestBody, now) {
    if (typeof url !== 'string' || !json || typeof json !== 'object') return;
    let parsedUrl;
    try { parsedUrl = new URL(url, location.href); } catch { return; }
    const path = parsedUrl.origin === 'https://api.x.com' ? '/i/api' + parsedUrl.pathname : parsedUrl.pathname;
    const queryVars = parseJsonSafe(parsedUrl.searchParams.get('variables'));

    if (/\/i\/api\/graphql\/[^/]+\/PinnedTimelines$/.test(path)) {
      const items = json?.data?.pinned_timelines?.pinned_timelines;
      if (!Array.isArray(items)) return;
      const lists = [];
      for (const item of items) {
        if (item?.__typename !== 'ListPinnedTimeline') continue;
        const parsed = parseListObject(item.list);
        if (!parsed) continue;
        parsed.pinned = true;
        lists.push(parsed);
        mergeOwnedList(parsed, now);
      }
      pinnedListsCache = { lists, at: now };
      publishLists({ kind: 'pinned', lists, observedAt: now });
      return;
    }

    if (/\/i\/api\/graphql\/[^/]+\/(?:ListsManagementPageTimeline|ListOwnerships)$/.test(path)) {
      const isOwnerships = path.endsWith('/ListOwnerships');
      const lists = extractListsFromTree(json);
      for (const item of lists) mergeOwnedList(item, now);
      const rawTarget = queryVars?.isListMemberTargetUserId;
      const targetUserId = typeof rawTarget === 'string' && /^\d{1,25}$/.test(rawTarget) ? rawTarget : '';
      publishLists({ kind: isOwnerships ? 'ownerships' : 'management', lists, targetUserId, observedAt: now });
      return;
    }

    if (/^\/i\/api\/1\.1\/lists\/memberships\.json$/.test(path)) {
      const rawTarget = parsedUrl.searchParams.get('user_id');
      const targetUserId = typeof rawTarget === 'string' && /^\d{1,25}$/.test(rawTarget) ? rawTarget : '';
      const rawLists = Array.isArray(json.lists) ? json.lists : [];
      const lists = [];
      for (const item of rawLists) {
        const parsed = parseListObject(item);
        if (!parsed) continue;
        parsed.isMember = true;
        lists.push(parsed);
      }
      publishLists({ kind: 'memberships', lists, targetUserId, observedAt: now });
      return;
    }

    if (/\/i\/api\/graphql\/[^/]+\/ListMembers$/.test(path)) {
      const rawListId = queryVars?.listId ?? queryVars?.rest_id;
      const listId = typeof rawListId === 'string' && /^\d{1,25}$/.test(rawListId) ? rawListId : '';
      if (!listId) return;
      const { handles, hasBottomCursor } = extractListMemberHandles(json);
      const complete = !queryVars?.cursor && !hasBottomCursor;
      rememberListMembers(listId, handles, complete, now);
      publishLists({ kind: 'members', listId, handles, complete, observedAt: now });
      return;
    }

    if (/\/i\/api\/graphql\/[^/]+\/ListLatestTweetsTimeline$/.test(path)) {
      const rawListId = queryVars?.listId;
      const listId = typeof rawListId === 'string' && /^\d{1,25}$/.test(rawListId) ? rawListId : '';
      if (!listId) return;
      const handles = extractListTimelineAuthors(json);
      if (handles.length) rememberListMembers(listId, handles, false, now);
      publishLists({ kind: 'timeline', listId, handles, observedAt: now });
      return;
    }

    const mutationMatch = path.match(/\/i\/api\/graphql\/[^/]+\/(ListAddMember|ListRemoveMember)$/);
    if (mutationMatch) {
      const action = mutationMatch[1] === 'ListAddMember' ? 'add' : 'remove';
      const bodyJson = parseJsonSafe(requestBody);
      const reqVars = bodyJson?.variables && typeof bodyJson.variables === 'object' ? bodyJson.variables : {};
      const parsedList = parseListObject(json?.data?.list);
      const rawListId = parsedList?.id ?? (typeof reqVars.listId === 'string' ? reqVars.listId : '');
      const listId = /^\d{1,25}$/.test(rawListId) ? rawListId : '';
      const userId = typeof reqVars.userId === 'string' && /^\d{1,25}$/.test(reqVars.userId) ? reqVars.userId : '';
      // X 在列表写入成功返回 data.list 时仍可能附带子字段（如 default_banner_media_results）非致命解码错误。
      const fatalError = Array.isArray(json?.errors)
        && json.errors.some(err => !Array.isArray(err?.path) || err.path.length <= 1);
      const ok = !fatalError && Boolean(parsedList || (!json?.errors?.length && json?.data));
      if (parsedList) mergeOwnedList(parsedList, now);
      publishLists({ kind: 'member-mutation', action, listId, userId, list: parsedList || undefined, ok, observedAt: now });
    }
  }

  function shouldCaptureRequestBody(url) {
    return typeof url === 'string' && isUserResponse(url)
      && /\/graphql\/[^/]+\/(?:ListAddMember|ListRemoveMember)$/.test(new URL(url, location.href).pathname);
  }

  function consume(json, url, startedAt, requestBody = null) {
    const records = extractUsers(json);
    consumeTweets(json);
    const path = new URL(url, location.href).pathname;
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
        cached[field] = { value: record[field], at };
        update[field] = record[field];
        if (followField) (update.observedAt ||= {})[field] = at;
      }
      if (Object.keys(update).length === 1) continue;
      users.delete(record.handle);
      users.set(record.handle, cached);
      updates.push(update);
    }
    while (users.size > MAX_USERS) users.delete(users.keys().next().value);
    publish(updates);
    consumeLists(json, url, requestBody, now);
  }

  // The new client calls a separate origin. Include only operations used by
  // existing timeline, profile, search, detail and list features.
  const WEB_QUERIES = new Set([
    'HomeTimeline', 'HomeLatestTimeline', 'TweetDetail', 'TweetResultByRestId',
    'UserByScreenName', 'UserOriginalsTimeline', 'UserTweets', 'UserTweetsAndReplies', 'UserMedia',
    'SearchTimeline', 'Followers', 'Following', 'BlueVerifiedFollowers', 'FollowersYouKnow',
    'PinnedTimelines', 'ListsManagementPageTimeline', 'ListOwnerships', 'ListMembers',
    'ListLatestTweetsTimeline', 'ListAddMember', 'ListRemoveMember'
  ]);
  function isUserResponse(url) {
    try {
      const parsed = new URL(url, location.href);
      const action = /^\/1\.1\/(?:friendships\/(?:create|destroy|cancel)|blocks\/(?:create|destroy)|lists\/memberships)\.json$/;
      if (parsed.origin === 'https://api.x.com' && !parsed.username && !parsed.password) {
        const name = parsed.pathname.match(/^\/graphql\/[\w-]+\/(\w+)$/)?.[1];
        return WEB_QUERIES.has(name) || action.test(parsed.pathname);
      }
      return parsed.origin === location.origin && parsed.pathname.startsWith('/i/api/')
        && (parsed.pathname.startsWith('/i/api/graphql/') || action.test(parsed.pathname.slice('/i/api'.length)));
    } catch { return false; }
  }

  // Read only the Relay data carried in the initial document. Do not run the
  // surrounding JavaScript or install a hook on the page's stream objects.
  function initialRoute() {
    const path = location.pathname;
    if (/^\/(?:home\/?)?$/.test(path)) return 'home';
    if (/^\/\w{1,15}\/status\/\d{1,25}\/?$/.test(path)) return 'detail';
    const profile = path.match(/^\/(\w{1,15})(?:\/(?:with_replies|media|highlights|articles|likes))?\/?$/i);
    const reserved = ['i', 'home', 'explore', 'notifications', 'messages', 'settings', 'search',
      'compose', 'lists', 'bookmarks', 'communities', 'tos', 'privacy', 'login', 'logout',
      'signup', 'intent', 'hashtag', 'jobs', 'premium', 'chat', 'calls', 'history', 'grok'];
    if (!profile || reserved.includes(profile[1].toLowerCase())) return;
    return 'profile';
  }

  function initialResults(route, data) {
    if (!data || typeof data !== 'object') return;
    if (route === 'home') return data.home?.home_timeline_urt;
    if (route === 'detail') {
      // ArticleByTweetId can use the same outer field but has no post payload.
      const result = data.tweet_result_by_rest_id?.result;
      const tweet = result?.tweet ?? result;
      const focal = (tweet?.details || tweet?.legacy) ? tweet : data.tweetResult ?? data.tweet_result;
      const replies = data.threaded_conversation_with_injections_v2;
      return focal && replies ? [focal, replies] : focal || replies;
    }
    // UserByScreenName and UserOriginalsTimeline share the same response
    // root. Don't traverse other profile features (e.g. sports).
    const user = data.user_result_by_screen_name?.result;
    if (!user) return;
    const timeline = user.profile_user_originals_timeline;
    if (!user.core?.screen_name) return timeline;
    const profile = {};
    for (const key of ['core', 'relationship_counts', 'relationship_perspectives', 'legacy',
      'profile_bio', 'location', 'affiliates_highlighted_label', 'professional',
      'pinned_items', 'parody_commentary_fan_label', 'follow_request_sent']) {
      if (Object.hasOwn(user, key)) profile[key] = user[key];
    }
    return timeline ? [profile, timeline] : profile;
  }

  // Skip escaped pairs as a unit. A literal backslash followed by x41 must
  // survive both the JS string layer and the enclosed JSON layer.
  function stringEnd(source, start) {
    if (source[start] !== '"') return -1;
    for (let i = start + 1; i < source.length; i++) {
      if (source[i] === '"') return i + 1;
      if (source[i] === '\\') i++;
    }
    return source.length; // Incomplete literal cannot have a following delimiter.
  }

  function readPackets(source, accept) {
    // The cursor advances past each whole key and value, including malformed
    // tails. No backtracking over large strings or repeated suffix searches.
    const prefix = /\$R\[\d+\]\.next\(\s*(?:\$R\[\d+\]\s*=\s*)?\{\s*"?kind"?\s*:\s*1\s*,\s*"?requestId"?\s*:\s*/g;
    const number = /\d+/y;
    const key = /\s*,\s*"?key"?\s*:\s*/y;
    const value = /\s*,\s*"?value"?\s*:\s*/y;
    const close = /\s*\}\s*\)/y;
    while (prefix.test(source)) {
      let pos = prefix.lastIndex;
      number.lastIndex = pos;
      pos = number.test(source) ? number.lastIndex : stringEnd(source, pos);
      if (pos < 0) continue;
      prefix.lastIndex = key.lastIndex = pos;
      if (!key.test(source)) continue;
      pos = stringEnd(source, key.lastIndex);
      if (pos < 0) continue;
      prefix.lastIndex = value.lastIndex = pos;
      if (!value.test(source)) continue;
      const start = value.lastIndex;
      const end = stringEnd(source, start);
      if (end < 0) continue;
      prefix.lastIndex = close.lastIndex = end;
      if (!close.test(source)) continue;
      const literal = source.slice(start, end).replace(/\\(?:x[\da-fA-F]{2}|.)/gs, pair => {
        if (pair[1] === "'") return "'";
        if (pair[1] === 'x' && pair.length === 4) return '\\u00' + pair.slice(2);
        return pair;
      });
      const json = parseJsonSafe(literal);
      if (typeof json === 'string') accept(json);
    }
  }

  function observeInitialPosts() {
    const route = initialRoute();
    if (!route || document.readyState !== 'loading') return;
    const path = location.pathname;
    const seen = new Set();
    function inspect(node) {
      if (node.localName !== 'script' || node.hasAttribute('src')) return;
      const source = node.textContent;
      if (!source || source.length > 2000000 || !source.includes('.next(')) return;
      readPackets(source, json => {
        if (seen.has(json)) return;
        const result = initialResults(route, parseJsonSafe(json)?.data);
        if (!result || typeof result !== 'object') return;
        seen.add(json);
        consume(result, location.href, Date.now());
      });
    }
    function drain(changes) {
      if (location.pathname !== path) return observer.disconnect();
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
      if (location.pathname === path) for (const script of document.scripts) inspect(script);
      seen.clear();
    }, { once: true });
  }
  observeInitialPosts();

  // 克隆响应，不消耗 X 自己需要读取的正文；额外处理失败不能影响原请求。
  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const startedAt = Date.now();
    const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url;
    const rawBody = args[1]?.body;
    const requestBody = shouldCaptureRequestBody(reqUrl) && typeof rawBody === 'string' && rawBody.length <= 20000 ? rawBody : null;
    const pending = Reflect.apply(originalFetch, this, args);
    pending.then(response => {
      if (response.ok && isUserResponse(response.url)) {
        response.clone().json().then(json => consume(json, response.url, startedAt, requestBody)).catch(() => {});
      }
    }).catch(() => {});
    return pending;
  };

  // X 当前使用 XHR，兼容将来改用 fetch 的情况。
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    const startedAt = Date.now();
    const rawBody = args[0];
    const bodySnapshot = typeof rawBody === 'string' && rawBody.length <= 20000 ? rawBody : null;
    this.addEventListener('loadend', () => {
      try {
        if (this.status < 200 || this.status >= 300 || !isUserResponse(this.responseURL)) return;
        const requestBody = shouldCaptureRequestBody(this.responseURL) ? bodySnapshot : null;
        if (this.responseType === 'json') consume(this.response, this.responseURL, startedAt, requestBody);
        else if (!this.responseType || this.responseType === 'text') consume(JSON.parse(this.responseText), this.responseURL, startedAt, requestBody);
      } catch { /* 非 JSON 或接口异常时，不改动页面行为。 */ }
    }, { once: true });
    return Reflect.apply(originalSend, this, args);
  };

  // 两个脚本启动顺序不固定，界面准备好时重放本次页面收到的数据。
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin
        || event.data?.channel !== CHANNEL || event.data.type !== 'ready') return;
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
