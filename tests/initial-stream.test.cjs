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
    inject({ ...data, dm_report_message_list: { ...post, rest_id: '345' } });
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
test('ignore external scripts and invalid or oversized packets', async t => {
  const { messages, inject } = mount(t, '/test/status/123');
  inject(detail, { kind: 2 });
  inject(detail, { src: 'https://example.org/test.js' });
  inject(detail, { invalid: '"invalid"' });
  inject(detail, { invalid: 'window.someFunction()' });
  inject({ data: 'x'.repeat(2000001), ...detail });
  await settle();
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

test('all X routes accept initial GraphQL data, including pinned lists and search results', async t => {
  const pages = ['/home', '/search', '/test/followers', '/i/lists/321', '/i/lists/321/members']
    .map(path => mount(t, path));
  for (const { w } of pages) {
    append(w, packet({ search_results: [post], pinned_timelines: { pinned_timelines: [
      { __typename: 'ListPinnedTimeline', list: { rest_id: '321', name: 'VIP' } }] } }, true));
  }
  await settle();
  for (const { messages } of pages) {
    assert.equal(records(messages).length, 1);
    assert.equal(messages.find(m => m.kind === 'pinned')?.lists[0]?.id, '321');
  }
});

test('sensitive embedded responses do not emit even if a nested author is present', async t => {
  const { w, messages } = mount(t, '/messages');
  for (const root of ['payments', 'login_verification', 'phone', 'dm_report_message_list']) append(w, packet({ [root]: post }));
  await settle();
  assert.equal(messages.length, 0);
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

const templates = require('./browser/initial-packets.json');
function fill(source) {
  for (const index of [1, 2]) {
    const sample = JSON.stringify(JSON.stringify({ data: 'PAYLOAD_' + index }));
    const item = { ...post, rest_id: String(index) };
    source = source.replaceAll(sample, () => JSON.stringify(JSON.stringify({ data: { item } })));
  }
  return source;
}

for (const [kind, chunks] of Object.entries(templates)) {
  test('seroval ' + kind + ' delivers both completed responses exactly once', async t => {
    const { w, messages } = mount(t, '/test/status/123');
    for (const chunk of chunks) append(w, fill(chunk)).remove();
    await settle();
    assert.deepEqual(records(messages).map(r => r.id), ['1', '2']);
  });
}

test('unassigned nested success and previous flat encoding share the same deduplication set', async t => {
  const { w, messages } = mount(t, '/test');
  append(w, fill(templates.stream[1]).replace(/\$R\[\d+\]=/g, ''));
  append(w, fill(templates.array[0]));
  append(w, packet({ item: { ...post, rest_id: '2' } }));
  await settle();
  assert.deepEqual(records(messages).map(r => r.id), ['1', '2']);
});

test('bad JSON, failed results and started messages do not hide later successes', async t => {
  const { w, messages } = mount(t, '/test');
  const first = fill(templates.stream[1]);
  const bad = first.replace('value:"{', 'value:"!');
  const failed = first.replace('kind:0,value:', 'kind:1,value:');
  const started = first.replace('kind:1,requestId:', 'kind:0,requestId:');
  const array = fill(templates.array[0]).replace('value:"{', 'value:"!');
  append(w, [bad, failed, started, array, fill(templates.stream[3])].join(';'));
  await settle();
  assert.deepEqual(records(messages).map(r => r.id), ['2']);
});

test('only direct members of the named array are messages, with or without references', async t => {
  const { w, messages } = mount(t, '/test');
  const bare = fill(templates.array[0]).replace(/\$R\[\d+\]=/g, '').replace('messagesBeforeDehydration:', '"messagesBeforeDehydration":');
  append(w, bare.replace('messagesBeforeDehydration', 'unrelated'));
  append(w, bare.replace('kind:1,requestId:1', 'kind:0,requestId:1'));
  await settle();
  assert.deepEqual(records(messages).map(r => r.id), ['2']);
});

test('message-shaped text in post bodies, quoted literals and comments is inert', async t => {
  const { w, messages } = mount(t, '/test');
  const mimic = [packet(detail), fill(templates.stream[1]), fill(templates.array[0])].join(';');
  append(w, "const body='" + mimic + "';\n// " + mimic + "\n/*" + mimic + "*/");
  append(w, 'const template=' + String.fromCharCode(96) + mimic + String.fromCharCode(96));
  append(w, packet({ item: { ...post, rest_id: '99', details: { ...post.details, full_text: mimic } } }));
  await settle();
  assert.deepEqual(records(messages).map(r => r.id), ['99']);
  assert.equal(messages.find(m => m.type === 'texts')?.texts[0].text, mimic);
  assert.equal(w.$R, undefined);
});

test('canonicalizing a permalink during load preserves later data for the same post only', async t => {
  const a = mount(t, '/i/status/123');
  const b = mount(t, '/i/status/123');
  a.w.history.replaceState(null, '', '/test/status/123');
  b.w.history.replaceState(null, '', '/test/status/124');
  for (const { w } of [a, b]) append(w, packet(detail)).remove();
  await settle();
  assert.equal(records(a.messages).length, 1);
  assert.equal(records(b.messages).length, 0);
});

test('a malformed result object cannot abort other array and stream messages in this script', async t => {
  const { w, messages } = mount(t, '/test');
  const errors = [];
  w.addEventListener('error', e => { errors.push(e.message); e.preventDefault(); });
  const invalid = JSON.stringify(JSON.stringify({ data: { entry_id: { toString: 'bad' } } }));
  const sample = JSON.stringify(JSON.stringify({ data: 'PAYLOAD_1' }));
  const broken = templates.array[0].replace(sample, invalid);
  append(w, fill(broken) + ';' + fill(templates.stream[1]));
  await settle();
  assert.deepEqual(errors, []);
  assert.deepEqual(records(messages).map(r => r.id), ['2', '1']);
});

test('nested successful messages still decode Seroval escapes and only literal values', async t => {
  const { w, messages } = mount(t, '/test');
  const full_text = "<b>it's literal \\x41</b>";
  const data = { item: { ...post, details: { ...post.details, full_text } } };
  const nested = packet(data, true).replace('value:', 'result:$R[7]={kind:0,value:').replace('}))', '}}))');
  append(w, nested.replace('value:', 'value:window.run(') + ';' + nested);
  await settle();
  assert.equal(messages.find(m => m.type === 'texts')?.texts[0].text, full_text);
  assert.equal(records(messages).length, 1);
});
