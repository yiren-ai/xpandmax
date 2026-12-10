(() => {
  'use strict';
  // 默认词偏保守：只收明显的色情引流和赌博词，不收「加V」「私信领取」这类正常商务也会用的词。
  const DEFAULT_KEYWORDS = Object.freeze([
    '约炮', '裸聊', '福利姬', '反差婊', '私密视频', 'onlyfans', '主页有惊喜', '点我主页', '看我主页',
    '电报群', '纸飞机群', '博彩', '百家乐', '网赌', '娱乐城'
  ]);
  const MAX_KEYWORDS = 500;
  const MAX_KEYWORD_LENGTH = 50;
  const MAX_ALLOWLIST = 2000;
  const IGNORED = /[\s\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;

  function normalize(value) {
    return String(value ?? '').normalize('NFKC').toLowerCase().replace(IGNORED, '');
  }

  function parseLines(text) {
    return String(text ?? '').split(/[\r\n,，]+/).map(line => line.trim()).filter(Boolean);
  }

  function cleanKeywords(list) {
    const seen = new Set();
    const output = [];
    for (const raw of Array.isArray(list) ? list : []) {
      if (typeof raw !== 'string') continue;
      const keyword = raw.trim().slice(0, MAX_KEYWORD_LENGTH);
      const key = normalize(keyword);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      output.push(keyword);
      if (output.length >= MAX_KEYWORDS) break;
    }
    return output;
  }

  function cleanHandles(list) {
    const output = new Set();
    for (const raw of Array.isArray(list) ? list : []) {
      if (typeof raw !== 'string') continue;
      const handle = raw.trim().replace(/^@/, '').replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i, '').replace(/\/.*$/, '').toLowerCase();
      if (/^[a-z0-9_]{1,15}$/.test(handle)) output.add(handle);
      if (output.size >= MAX_ALLOWLIST) break;
    }
    return [...output];
  }

  function compile(keywords) {
    return cleanKeywords(keywords).map(keyword => ({ keyword, key: normalize(keyword) }));
  }

  function match(text, compiled) {
    const haystack = normalize(text);
    if (!haystack) return null;
    return compiled.find(entry => haystack.includes(entry.key))?.keyword || null;
  }

  globalThis.xpandmaxFilterRules = Object.freeze({ DEFAULT_KEYWORDS, normalize, parseLines, cleanKeywords, cleanHandles, compile, match });
})();
