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
    send() { this.dispatchEvent(new w.Event('loadend')); }
  };
  w.eval(bridge);
  return { w, messages };
}

test('web client accepts only the required HTTPS host and named operations, for fetch and XHR', async t => {
  const { w, messages } = setup(t);
  const json = { core: { screen_name: 'fixture' }, relationship_counts: { followers: 43 } };
  for (const url of [
    'http://api.x.com/graphql/key/HomeTimeline', 'https://api.x.com.evil.example/graphql/key/HomeTimeline',
    'https://api.x.com:8443/graphql/key/HomeTimeline', 'https://unrelated.example/graphql/key/HomeTimeline',
    api + '/graphql/key/HomeTimeline/other', api + '/graphql/key/DirectMessages',
    api + '/graphql/key/Other?op=/graphql/key/HomeTimeline', api + '/1.1/session/update.json',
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
