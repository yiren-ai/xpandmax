const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const bridge = fs.readFileSync('extension/bridge.js', 'utf8');
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const post = { __typename: 'Tweet', rest_id: '123', views: { count: '82' },
  details: { created_at_ms: Date.now() - 3600000, full_text: 'A "post" with braces {}' },
  core: { user_results: { result: { core: { screen_name: 'test' }, relationship_counts: { followers: 18 } } } } };
const detail = { threaded_conversation_with_injections_v2: { entries: [post] } };
const timeline = { home: { home_timeline_urt: { entries: [post] } } };
function mount(t, path) {
  const { window: w } = new JSDOM('', { url: 'https://x.com' + path, runScripts: 'outside-only' });
  t.after(() => w.close());
  const messages = [];
  w.postMessage = m => messages.push(m);
  w.fetch = () => assert.fail('No network calls');
  w.eval(bridge);
  function inject(data, { src, kind = 1, invalid } = {}) {
    const script = w.document.createElement('script');
    if (src) script.src = src;
    const value = invalid || JSON.stringify(JSON.stringify({ data }));
    script.textContent = 'window.ran = true; $R[4].next({kind:' + kind + ',requestId:1,key:"query",value:' + value + '});';
    w.document.head.append(script);
    script.remove();
  }
  return { w, messages, inject };
}

for (const [route, data] of [['/home', timeline], ['/test/status/123', detail]]) {
  test('temporary inline packet on ' + route + ' delivers scoped post JSON without executing the source', async t => {
    const { w, messages, inject } = mount(t, route);
    inject({ ...data, unrelated: { ...post, rest_id: '345' } });
    await settle();
    assert.equal(w.ran, undefined);
    assert.equal(w.document.scripts.length, 0);
    assert.equal(messages.find(m => m.type === 'counts').users[0].count, 18);
    assert.equal(messages.find(m => m.type === 'texts').texts[0].text, post.details.full_text);
    const records = messages.find(m => m.type === 'tweets').tweets;
    assert.equal(records.length, 1);
    assert.equal(records[0].id, post.rest_id);
    assert.equal(records[0].views, 82);
    const before = messages.length;
    inject(data);
    await settle();
    assert.equal(messages.length, before);
  });
}
test('ignore unrelated locations, external scripts, invalid packets and mismatched roots', async t => {
  const off = mount(t, '/messages');
  off.inject(detail);
  const { messages, inject } = mount(t, '/test/status/123');
  inject(timeline);
  inject(detail, { kind: 2 });
  inject(detail, { src: 'https://example.org/test.js' });
  inject(detail, { invalid: '"invalid"' });
  inject(detail, { invalid: 'window.someFunction()' });
  inject({ data: 'x'.repeat(2000001), ...detail });
  await settle();
  assert.equal(off.messages.length, 0);
  assert.equal(messages.length, 0);
});

function packet(data, assign = false) {
  const wire = JSON.stringify(JSON.stringify({ data })).replaceAll('<', '\\x3C').replaceAll("'", "\\'");
  const target = assign ? '$R[26] = ' : '';
  return '($R=$R[12].next(' + target + '{kind:1,requestId:8,key:"k{\\"id\\":2}",value:' + wire + '}))';
}

function append(w, source) {
  const node = w.document.createElement('script');
  node.textContent = source;
  w.document.head.append(node);
  return node;
}

const records = messages => messages.filter(m => m.type === 'tweets').flatMap(m => m.tweets);

test('assigned packet and JS-only escapes preserve literal backslashes, quotes and Unicode', async t => {
  const { w, messages } = mount(t, '/home');
  const text = "<p>it's \\\\x41 and \\x41</p> 🌐";
  const item = { ...post, details: { ...post.details, full_text: text } };
  append(w, packet({ home: { home_timeline_urt: [item] } }, true));
  await settle();
  assert.equal(messages.find(m => m.type === 'texts')?.texts[0].text, text);
  assert.equal(w.$R, undefined);
});

test('plain packet accepts JS hex and escaped apostrophe without changing a literal hex sequence', async t => {
  const { w, messages } = mount(t, '/test/status/123');
  const text = "a'<b>\\x41";
  append(w, packet({ threaded_conversation_with_injections_v2: [{ ...post, details: { ...post.details, full_text: text } }] }));
  await settle();
  assert.equal(messages.find(m => m.type === 'texts')?.texts[0].text, text);
});

test('single-post and conversation roots in one response are both consumed', async t => {
  const { w, messages } = mount(t, '/test/status/123');
  append(w, packet({ ...detail, tweet_result_by_rest_id: { result: { ...post, rest_id: '987' } } }));
  await settle();
  assert.deepEqual(records(messages).map(r => r.id).sort(), ['123', '987']);
});

test('a large partial script completed just before removal is retried and duplicate payloads are ignored', async t => {
  const { w, messages } = mount(t, '/home');
  const whole = packet({ home: { home_timeline_urt: { entries: [post], padding: 'x'.repeat(220000) } } });
  const script = append(w, whole.slice(0, 800));
  await Promise.resolve();
  script.firstChild.appendData(whole.slice(800));
  script.remove();
  await settle();
  assert.equal(records(messages).length, 1);
});

test('identical data in multiple nodes or a repeated packet is delivered once', async t => {
  const { w, messages } = mount(t, '/home');
  const source = packet(timeline);
  append(w, source + ';' + source).remove();
  append(w, '/* other wrapper */' + source);
  await settle();
  assert.equal(records(messages).length, 1);
});

test('final queued mutations at load are drained before disconnecting', async t => {
  const { w, messages } = mount(t, '/home');
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  append(w, packet(timeline)).remove();
  w.dispatchEvent(new w.Event('load'));
  await settle();
  assert.equal(records(messages).length, 1);
});

for (const tab of ['', '/with_replies', '/media', '/articles', '/highlights', '/likes']) {
  test('profile fields and originals on /test' + tab, async t => {
    const { w, messages } = mount(t, '/test' + tab);
    const user = { core: { screen_name: 'test' }, relationship_counts: { followers: 98 } };
    const account = { user_result_by_screen_name: { result: user } };
    const feed = { user_result_by_screen_name: { result: { profile_user_originals_timeline: { entries: [post] } } } };
    append(w, packet(account) + ';' + packet(feed, true));
    await settle();
    assert.equal(messages.find(m => m.type === 'counts')?.users[0].count, 98);
    assert.equal(records(messages).length, 1);
  });
}

test('reserved routes and unrelated profile, article and list data stay out of the bridge', async t => {
  const profile = { user_result_by_screen_name: { result: post.core.user_results.result } };
  const checks = ['/messages', '/i/chat', '/explore', '/search', '/settings', '/test/unknown', '/test/status/123/photo/1']
    .map(path => mount(t, path));
  for (const { w } of checks) append(w, packet(profile) + packet(detail) + packet(timeline));
  const page = mount(t, '/test');
  append(page.w, packet({ user_result_by_screen_name: { result: { sports: [post] } } }));
  const status = mount(t, '/test/status/123');
  append(status.w, packet({ tweet_result_by_rest_id: { result: { article: {}, core: post.core } } }));
  append(status.w, packet({ pinned_timelines: [post] }));
  await settle();
  for (const { messages } of [...checks, page, status]) assert.equal(messages.length, 0);
});

test('ignore malformed literals and scripts after route changes, leave stream globals intact', async t => {
  const { w, messages } = mount(t, '/home');
  const original = Object.freeze({ untouched: true });
  w.$R = original;
  const source = packet(timeline);
  append(w, source.replace('home_timeline_urt', '\\xZZ'));
  append(w, source.replace('value:', 'value:window.run() + '));
  append(w, source.slice(0, -4));
  await Promise.resolve();
  w.history.pushState(null, '', '/settings');
  append(w, source);
  await settle();
  assert.equal(w.$R, original);
  assert.equal(messages.length, 0);
});

test('final sweep catches a remaining script completed by a text edit, not only removed scripts', async t => {
  const { w, messages } = mount(t, '/home');
  const source = packet(timeline, true);
  const script = append(w, source.slice(0, -10));
  await Promise.resolve();
  script.firstChild.appendData(source.slice(-10));
  w.dispatchEvent(new w.Event('load'));
  assert.equal(records(messages).length, 1);
});
