const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const bridge = fs.readFileSync('extension/bridge.js', 'utf8');
const api = 'https://api.x.com';
const wait = () => new Promise(resolve => setTimeout(resolve, 35));

function setup(t) {
  const dom = new JSDOM('', { url: 'https://x.com/home', runScripts: 'outside-only' });
  const w = dom.window;
  t.after(() => w.close());
  const messages = [];
  w.postMessage = data => messages.push(JSON.parse(JSON.stringify(data)));
  w.fetch = async (url, { json }) => ({ url, ok: true, clone: () => ({ json: async () => json }) });
  w.XMLHttpRequest = class extends w.EventTarget {
    open(method, url) { this.responseURL = url; }
    send() { this.dispatchEvent(new w.Event('loadend')); }
  };
  w.eval(bridge);
  return { w, messages };
}

test('web client accepts only the required HTTPS host and GraphQL path shape, for fetch and XHR', async t => {
  const { w, messages } = setup(t);
  const json = { core: { screen_name: 'fixture' }, relationship_counts: { followers: 43 } };
  for (const url of [
    'http://api.x.com/graphql/key/HomeTimeline', 'https://api.x.com.evil.example/graphql/key/HomeTimeline',
    'https://api.x.com:8443/graphql/key/HomeTimeline', 'https://unrelated.example/graphql/key/HomeTimeline',
    api + '/graphql/key/HomeTimeline/other', api + '/graphql//DirectMessages',
    api + '/other/key/Other?op=/graphql/key/HomeTimeline', api + '/1.1/session/update.json',
    api + '/1.1/guest/activate.json', api + '/1.1/help/settings.json', api + '/1.1/hashflags.json',
    api + '/1.1/friendships/list.json', api + '/1.1/blocks/create.json/extra'
  ]) {
    await w.fetch(url, { json });
    Object.assign(new w.XMLHttpRequest(), { responseURL: url, status: 200, responseType: 'json', response: json }).send();
  }
  await wait();
  assert.deepEqual(messages, []);
  for (const operation of ['TweetResultByRestId', 'TweetDetail', 'UserByScreenName', 'UserOriginalsTimeline', 'HomeLatestTimeline']) {
    Object.assign(new w.XMLHttpRequest(), { responseURL: api + '/graphql/test-x_1/' + operation,
      status: 200, responseType: 'json', response: json }).send();
  }
  assert.equal(messages.length, 5);
  await w.fetch(api + '/1.1/friendships/create.json', { json: { screen_name: 'fixture' } });
  await wait();
  assert.equal(messages.at(-1).users[0].following, true);
  await w.fetch(api + '/1.1/blocks/create.json', { json: { screen_name: 'fixture' } });
  await wait();
  assert.equal(messages.at(-1).users[0].followBlocked, true);
});

test('web posts preserve zero, counts, profile time, text ranges, media and quotes without accepting disabled or promoted metrics', async t => {
  const { w, messages } = setup(t);
  const created = Date.now() - 3600000;
  const user = { core: { screen_name: 'Example', created_at_ms: String(created) }, relationship_counts: { followers: 10 } };
  const post = { rest_id: '100', __typename: 'Tweet', views: { count: '0' }, core: { user_results: { result: user } },
    details: { created_at_ms: String(created), full_text: 'x😀 https://t.co/a!', display_text_range: [1, 17] },
    url_entities: [{ url: 'https://t.co/a', expanded_url: 'https://example.org/long' }],
    counts: { favorite_count: 4, reply_count: 0, retweet_count: 1, bookmark_count: 3 },
    quoted_tweet_results: { rest_id: '200' }, media_entities2: [{ type: 'photo', media_url_https: 'https://example.org/image' }] };
  await w.fetch(api + '/graphql/id/TweetDetail', { json: { data: [
    post, { ...post, rest_id: '101', views: { state: 'Disabled', count: '5' } },
    { ...post, rest_id: '102', views: { count: '3.5' } },
    { ...post, rest_id: '103', details: { created_at_ms: created + 7200000 } },
    { ...post, rest_id: '104', details: { created_at_ms: '123junk' } },
    { entry_id: 'promoted-105', content: { ...post, rest_id: '105' } }
  ] } });
  await wait();
  const tweets = messages.find(m => m.type === 'tweets').tweets;
  assert.equal(tweets.length, 6);
  assert.deepEqual(tweets.filter(r => r.valid).map(r => r.id), ['100']);
  const record = tweets.find(r => r.valid);
  assert.deepEqual([record.createdAt, record.views, record.likes, record.replies, record.reposts, record.bookmarks,
    record.authorHandle, record.authorFollowers], [created, 0, 4, 0, 1, 3, 'example', 10]);
  const texts = messages.find(m => m.type === 'texts').texts;
  const text = texts.find(r => r.id === '100');
  assert.deepEqual([text.text, text.quotedId, text.createdAt, text.media[0].url],
    ['😀 https://example.org/long', '200', created, 'https://example.org/image']);
  assert.ok(!texts.some(r => r.id === '105'));
  assert.equal(messages.find(m => m.type === 'counts').users[0].createdAt, created);
});

test('new list paths preserve ownership and member mutation scope', async t => {
  const { w, messages } = setup(t);
  const list = { id_str: '101', name: '特别关注', mode: 'Private',
    user_results: { result: { user: { core: { screen_name: 'fixture_me' } } } } };
  await w.fetch(api + '/graphql/id/PinnedTimelines', { json: { data: { pinned_timelines: {
    pinned_timelines: [{ __typename: 'ListPinnedTimeline', list }] } } } });
  await w.fetch(api + '/graphql/id/ListAddMember', { body: JSON.stringify({ variables: { userId: '42', listId: '101' } }), json: { data: { list } } });
  await wait();
  const lists = messages.filter(m => m.type === 'lists');
  assert.equal(lists[0].lists[0].ownerHandle, 'fixture_me');
  assert.deepEqual([lists[1].kind, lists[1].ok, lists[1].listId, lists[1].userId], ['member-mutation', true, '101', '42']);
});

const list = { rest_id: '321', id: 'TGlzdDozMjE=', name: 'VIP', accessibility: 'Private', is_member: false };
const alice = { core: { screen_name: 'Alice' }, relationship_counts: { followers: 20 }, relationship_perspectives: { following: true } };
const web = name => api + '/graphql/id/' + name;
const body = JSON.stringify({ variables: { listId: '321', userId: '88', other: 'do-not-forward' } });

test('renamed web queries, partial profiles and fresh cache replay preserve relationship fields', async t => {
  const { w, messages } = setup(t);
  await w.fetch(web('HomeLatestTimelineQuery'), { json: { data: { home: { home_timeline_urt: [alice] } } } });
  await wait();
  await w.fetch(web('someFutureComponentQuery'), { json: { data: { result: {
    core: alice.core, profile_bio: { description: 'bio' }, relationship_counts: { followers: null },
    relationship_perspectives: { following: null } } } } });
  await wait();
  w.dispatchEvent(new w.MessageEvent('message', { origin: w.location.origin, source: w, data: { channel: 'x-follower-count-v1', type: 'ready' } }));
  const user = messages.at(-1)?.users[0];
  assert.deepEqual([user?.count, user?.following, user?.bio], [20, true, 'bio']);
});

test('private responses, invalid JSON and multipart data do not publish account or post events', async t => {
  const { w, messages } = setup(t);
  for (const [op, root] of [['PaymentsWebHostQuery','get_payments_client_config'], ['phoneQuery','phone'],
    ['login_verificationQuery','login_verification'], ['dmReportMessageListSlotQuery','dm_report_message_list']]) {
    const json = { data: { viewer: { [root]: { user: alice, description: 'private', phone_number: 'private' } } } };
    await w.fetch(web(op), { json });
    await w.fetch(web('OtherComponent'), { json });
  }
  for (const responseText of ['not-json', '--boundary\\r\\n{}', '{"data":{}}\\n{}']) {
    Object.assign(new w.XMLHttpRequest(), { responseURL: web('OtherComponent'), status: 200, responseType: 'text', responseText }).send();
  }
  await wait();
  assert.deepEqual(messages, []);
});

test('only four GraphQL mutations access a body, never request headers', async t => {
  const { w } = setup(t);
  const reads = [];
  for (const name of ['HomeTimeline','pinnedTimelinesQuery','listAddMemberSlotQuery','listTimelinesQuery',
    'ListAddMember','ListRemoveMember','ListMemberAdd','setListMembershipRemoveMutation','FakeListAddMember']) {
    await w.fetch(web(name), { json: { data: {} }, get headers() { reads.push('headers'); },
      get body() { reads.push(name); return body; } });
  }
  await w.fetch('https://other.example/graphql/id/ListMemberAdd', { json: {}, get body() { reads.push('other'); } });
  await wait();
  assert.deepEqual(reads, ['ListAddMember','ListRemoveMember','ListMemberAdd','setListMembershipRemoveMutation']);
});

test('read pinned and ownership roots, with raw and Relay aliases, but never a base64 ID', async t => {
  const { w, messages } = setup(t);
  await w.fetch(web('pinnedTimelinesQuery'), { json: { data: { pinned_timelines: { pinned_timelines: [
    { __typename: 'ListPinnedTimeline', list: { name: 'VIP', rest_id: '321', id: list.id } },
    { __typename: 'ListPinnedTimeline', list: { name: 'Ignore', id: list.id } }] } } } });
  for (const alias of [true, false]) {
    const slice = { items: [{ list }, { list: { ...list, rest_id: list.id } }] };
    const user = { ownerships_slice: alias ? { slice } : slice };
    const result = alias ? { user } : user;
    await w.fetch(web('listAddMemberSlotQuery') + '?variables=' + encodeURIComponent(JSON.stringify({ userId: '88', viewerId: '99' })),
      { json: { data: { user_result_by_rest_id: { result } } } });
  }
  await wait();
  const events = messages.filter(m => m.type === 'lists');
  assert.equal(events.length, 3);
  assert.deepEqual(events[0].lists, [{ id: '321', name: 'VIP', pinned: true }]);
  for (const e of events.slice(1)) {
    assert.equal(e.targetUserId, '88');
    assert.deepEqual(e.lists, [{ id: '321', name: 'VIP', mode: 'Private', isMember: false }]);
  }
});

test('list members and posts use the correct root, skip unrelated authors, and preserve partial pages', async t => {
  const { w, messages } = setup(t);
  const user = { __typename: 'TimelineUser', user_results: { result: alice } };
  const tweet = { __typename: 'TimelineTweet', tweet_results: { result: { core: { user_results: { result: alice } } } } };
  const json = { data: { list_by_rest_id_v2: { members_timeline: [user], tweets_timeline: [tweet] } } };
  await w.fetch(web('unknownListQuery') + '?variables=' + encodeURIComponent(JSON.stringify({ listId: '321', cursor: 'page2' })), { json });
  await w.fetch(web('unknownListQuery'), { json });
  await wait();
  const events = messages.filter(m => m.type === 'lists');
  assert.deepEqual(events.map(m => [m.kind, m.listId, m.handles, m.complete]), [
    ['members', '321', ['alice'], false], ['timeline', '321', ['alice'], undefined]]);
});

test('new mutation success requires request IDs, expected root and no errors', async t => {
  const { w, messages } = setup(t);
  const add = { list_member_add_v4: { __typename: 'AddListMemberSuccessResult' } };
  const remove = { list_member_remove_v3: { __typename: 'List' } };
  for (const [op, data, errors] of [['ListMemberAdd', add], ['ListMemberAdd', { list_member_add_v4: {
    __typename: 'AddListMemberInvalidRequestResult', add_list_member_invalid_request_reason: 'MaxMembersExceeded' } }],
    ['ListMemberAdd', add, [{}]], ['setListMembershipRemoveMutation', remove],
    ['setListMembershipRemoveMutation', remove, [{}]], ['setListMembershipRemoveMutation', { list_member_remove_v3: null }]]) {
    await w.fetch(web(op), { json: { data, errors }, body });
  }
  await wait();
  const events = messages.filter(m => m.kind === 'member-mutation');
  assert.deepEqual(events.map(e => e.ok), [true, false, false, true, false, false]);
  assert.ok(events.every(e => e.userId === '88' && e.listId === '321'));
  assert.ok(!JSON.stringify(messages).includes('do-not-forward'));
});

test('XHR reads mutation IDs only for the URL seen at open and resets when reused', t => {
  const { w, messages } = setup(t);
  const xhr = Object.assign(new w.XMLHttpRequest(), { status: 200, responseType: 'json',
    response: { data: { list_member_add_v4: { __typename: 'AddListMemberSuccessResult' } } } });
  const nativeParse = w.JSON.parse;
  let bodyReads = 0;
  w.JSON.parse = value => {
    if (value === body) bodyReads++;
    return nativeParse(value);
  };
  xhr.open('POST', web('ListMemberAdd'));
  xhr.send(body);
  xhr.open('POST', web('listMembersQuery'));
  xhr.send(body);
  xhr.open('POST', 'https://other.example/graphql/id/ListMemberAdd');
  xhr.send(body);
  assert.equal(bodyReads, 1);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].userId, '88');
  assert.equal(messages[0].ok, true);
  assert.doesNotMatch(JSON.stringify(messages), /do-not-forward/);
});

test('new member responses without matching positive identifiers or with malformed variables cannot confirm a write', async t => {
  const { w, messages } = setup(t);
  const json = { data: { list_member_add_v4: { __typename: 'AddListMemberSuccessResult' } } };
  for (const value of ['{}', 'invalid', JSON.stringify({ variables: { listId: list.id, userId: '88' } }),
    JSON.stringify({ variables: { listId: '321', userId: 88 } })]) {
    await w.fetch(web('ListMemberAdd'), { body: value, json });
  }
  await wait();
  assert.deepEqual(messages, []);
});

test('new profile fields take precedence over stale legacy copies and missing fields cannot reset the result', async t => {
  const { w, messages } = setup(t);
  await w.fetch(web('followingQuery'), { json: { data: { result: { ...alice, legacy: {
    screen_name: 'Alice', following: false, followers_count: 0 } } } } });
  await wait();
  const first = messages[0].users[0];
  assert.deepEqual([first.count, first.following], [20, true]);
});

for (const [op, field] of [['followersQuery', 'followers_timeline'], ['followingQuery', 'following_timeline'],
  ['verifiedFollowersQuery', 'blue_verified_followers_timeline'], ['SearchByRawQuery', 'search_timeline']]) {
  test(op + ' extracts account data from its timeline', async t => {
    const { w, messages } = setup(t);
    const result = { [field]: { timeline: [{ __typename: 'TimelineUser', user_results: { result: alice } }] } };
    const data = op === 'SearchByRawQuery' ? { search_by_raw_query: result } : { user_result_by_screen_name: { result } };
    await w.fetch(web(op), { json: { data } });
    await wait();
    assert.equal(messages[0].users[0].count, 20);
  });
}

const legacyListUrl = (name, params = {}) => 'https://x.com/i/api/graphql/sample/' + name
  + '?variables=' + encodeURIComponent(JSON.stringify(params));

test('legacy ownerships never substitutes the viewer for the target, including missing target', async t => {
  const { w, messages } = setup(t);
  const json = { data: { user: { result: { timeline: [] } } } };
  await w.fetch(legacyListUrl('ListOwnerships', { userId: '8081', isListMemberTargetUserId: '8082' }), { json });
  await w.fetch(legacyListUrl('ListOwnerships', { userId: '8081' }), { json });
  await wait();
  assert.deepEqual(messages.map(m => m.targetUserId), ['8082', '']);
});

for (const op of ['ListAddMember', 'ListRemoveMember']) {
  test(op + ' preserves 1.0.6 nested error, root failure and missing body semantics', async t => {
    const { w, messages } = setup(t);
    const list = { id_str: '321', mode: 'Private', name: 'Mock' };
    for (const path of [['list', 'unrelated'], ['list'], undefined]) {
      await w.fetch(legacyListUrl(op), { json: { data: { list }, errors: [{ path }] }, body });
    }
    await w.fetch(legacyListUrl(op), { json: { data: { list } } });
    await wait();
    const results = messages.filter(m => m.kind === 'member-mutation');
    assert.deepEqual(results.map(m => m.ok), [true, false, false, true]);
    assert.equal(results[3].listId, '321');
  });
}

test('legacy ListMembers completes despite optional field errors, except with a cursor', async t => {
  const { w, messages } = setup(t);
  const url = legacyListUrl('ListMembers', { listId: '321' });
  const errors = [{ path: ['list', 'optional'] }];
  await w.fetch(url, { json: { data: {}, errors } });
  await w.fetch(legacyListUrl('ListMembers', { listId: '321', cursor: 'two' }), { json: { data: {}, errors } });
  await w.fetch(url, { json: { data: { cursorType: 'Bottom', value: 'next' }, errors } });
  await wait();
  assert.deepEqual(messages.filter(m => m.kind === 'members').map(m => m.complete), [true, false, false]);
});

test('a late, older response cannot replace a newer tweet, share text or author count', async t => {
  const { w, messages } = setup(t);
  const tweet = (count, text) => ({ __typename:'Tweet', rest_id:'107', views:{ count },
    details:{created_at_ms:Date.now()-60000, full_text:text},
    core:{user_results:{result:{core:{screen_name:'demo'}, relationship_counts:{ followers:count }}}} });
  let resolve;
  const earlier = new Promise(done => { resolve = done; });
  await w.fetch(web('HomeTimeline'), { json: earlier });
  await wait();
  await w.fetch(web('TweetDetail'), { json: { data: tweet(900,'new') } });
  await wait();
  resolve({ data: tweet(100,'old') });
  await wait();
  messages.length = 0;
  w.dispatchEvent(new w.MessageEvent('message', { origin:w.location.origin, source:w, data:{ channel:'x-follower-count-v1',type:'ready' } }));
  assert.deepEqual([messages.find(m=>m.tweets).tweets[0].views, messages.find(m=>m.users).users[0].count,
    messages.find(m=>m.texts).texts[0].text], [900,900,'new']);
});

test('malformed records cannot swallow good neighbours in the same GraphQL response',async t=>{
  const { w,messages }=setup(t);
  const good={ __typename:'Tweet',rest_id:'890',details:{created_at_ms:Date.now()-1000,full_text:'ok'},views:{count:5} };
  await w.fetch(web('HomeTimeline'),{json:{data:[good,{entry_id:{toString:0}}]}});
  await wait();
  assert.equal(messages.find(m=>m.tweets)?.tweets[0].id,'890');
});

for (const modern of [false,true]) test('nested quote stubs preserve complete metrics and text, modern='+modern, async t=>{
  const { w,messages }=setup(t);
  const url=modern?api+'/graphql/q/HomeTimeline':'https://x.com/i/api/graphql/q/UserTweets';
  const id='931', now=Date.now()-3600000;
  const full={__typename:'Tweet',rest_id:id, views:{count:'900',state:'EnabledWithCount'},
    ...(modern?{details:{created_at_ms:now,full_text:'original'}}:{legacy:{created_at:new Date(now).toISOString(),full_text:'original'}})};
  const stub={__typename:'Tweet',rest_id:id,...(modern?{core:{},id:'opaque',edit_control:{},legacy:{}}:{})};
  const parent=modern?{quoted_tweet_results:{result:{quoted_tweet_results:{result:stub}}}}:{quotedRefResult:{result:stub}};
  const deliver=data=>Object.assign(new w.XMLHttpRequest(),{responseURL:url,status:200,responseType:'json',response:{data}}).send();
  const last=field=>messages.flatMap(m=>m[field]||[]).filter(r=>r.id===id).at(-1);
  for(const batch of [[parent,full],[full,parent],[{nested_quoted_tweet_results:{result:stub}}],[parent]]) {
    deliver(batch);
    assert.equal(last('tweets').views,900);
    assert.equal(last('texts').text,'original');
  }
  for (const invalid of [{...full,views:undefined},{...full,views:{state:'Disabled'}},{entry_id:'promoted-tweet-1',content:stub}]) {
    deliver([full,invalid]); assert.equal(last('tweets').valid,false);
  }
});

test('private aliases resolve user identity from typed, wrapped and tweet-author fields only', async t => {
  const {w, messages} = setup(t);
  const person = screen_name => ({core: {screen_name}, profile_bio:{description:'fixture'}});
  const json = {data:[
    {user_result_by_screen_name:{result:{id:'VXNlcjo3MDI=', user:person('wrapped')}}},
    {__typename:'Tweet', rest_id:'991', legacy:{user_id_str:'90071992547409933'},
      core:{user_results:{result:person('author')}}},
    {id:'TGlzdDozMjE=', ...person('wrongtype')},
    {rest_id:'7', user:{...person('unrelated')}},
    {id:90071992547409920, ...person('unsafe')},
    {user_results:{result:{rest_id:'8', user:{rest_id:'9', ...person('ambiguous')}}}}
  ]};
  await w.fetch(api+'/graphql/key/Detail', {json});
  await wait();
  const records = Object.fromEntries(messages.flatMap(m => m.users || []).map(u => [u.handle,u]));
  assert.equal(records.wrapped.userId, '702');
  assert.equal(records.author.userId, '90071992547409933');
  for (const name of ['wrongtype','unrelated','unsafe','ambiguous']) assert.ok(!records[name].userId);
});

test('bridge replays late __INITIAL_STATE__ users on ready and parses application/json entity scripts', async t => {
  const {w, messages} = setup(t);
  w.__INITIAL_STATE__ = { entities: { users: { entities: {
    '701': { id_str: '701', screen_name: 'viewer_late' },
    '702': { id_str: '999', screen_name: 'conflict_user' }
  } } } };
  w.postMessage({ channel: 'x-follower-count-v1', type: 'ready' }, 'https://x.com');
  await wait();
  const records = Object.fromEntries(messages.flatMap(m => m.users || []).map(u => [u.handle, u]));
  assert.equal(records.viewer_late.userId, '701');
  assert.equal(records.conflict_user, undefined);
});
