(() => {
  'use strict';
  // 别的脚本反复撤销或改写插件节点时（同时装了旧版、翻译类扩展等），每次渲染都要重做一遍，
  // 双方会逐帧互相覆盖直到页面卡死。短时间内连续多次渲染都真的改了页面，就降为低频渲染，
  // 对方停手后的第一次无改动渲染会恢复正常节奏。
  // Keep a bounded working set on pages that append hundreds of articles.
  // Small timelines (including virtual lists) need no layout reads here.
  // Share article list & viewport window across content.js / velocity.js within the
  // same animation frame, then drop all DOM references right after the frame ends.
  let frameCache = null;
  let frameCacheTimer = 0;
  function clearFrameCache() {
    if (frameCacheTimer) {
      clearTimeout(frameCacheTimer);
      frameCacheTimer = 0;
    }
    frameCache = null;
  }
  function ensureFrameCache(frameTs) {
    if (typeof frameTs !== 'number' || frameTs <= 0) return null;
    if (frameCache && frameCache.frameTs === frameTs) return frameCache;
    frameCache = { frameTs, articles: null, hasWindow: false, window: null };
    if (!frameCacheTimer) frameCacheTimer = setTimeout(clearFrameCache, 0);
    return frameCache;
  }
  globalThis.xpandmaxClearFrameCache = clearFrameCache;
  globalThis.xpandmaxArticles = frameTs => {
    const cache = ensureFrameCache(frameTs);
    if (cache?.articles) return cache.articles;
    const rows = [...document.querySelectorAll('article')];
    if (cache) cache.articles = rows;
    return rows;
  };
  globalThis.xpandmaxWindow = frameTs => {
    const cache = ensureFrameCache(frameTs);
    if (cache?.hasWindow) return cache.window;
    const rows = cache ? globalThis.xpandmaxArticles(frameTs) : document.querySelectorAll('article');
    let near = null;
    if (rows.length > 48) {
      near = new Set();
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom >= -innerHeight && rect.top <= 2 * innerHeight) near.add(row);
        if (near.size >= 48) break;
      }
    }
    if (cache) {
      cache.hasWindow = true;
      cache.window = near;
    }
    return near;
  };

  // Only identifiers already used by the renderer. Never retain DOM nodes.
  const users = new Set(), posts = new Set();
  globalThis.xpandmaxWorkingSet = { users, posts, trim(map, protectedKeys, limit = 5000) {
    if (map.size <= limit) return;
    for (const key of map.keys()) {
      if (!protectedKeys.has(key)) map.delete(key);
      if (map.size <= limit) break;
    }
    while (map.size > limit) map.delete(map.keys().next().value);
  } };

  const BURST = 40;
  const WINDOW_MS = 3000;
  const INPUT_MS = 1000;
  const ACTIVE_DELAY_MS = 250;
  const IDLE_DELAY_MS = 2000;
  const SLOW_RENDER_MS = 8;
  const SLOW_COOLDOWN_MS = 120;
  const SLOW_CONFLICT_STREAK = 12;
  // 只认真实输入：互相覆盖引起的版面变化也会产生 scroll 事件，不能当作用户在操作。
  let lastInput = -Infinity;
  for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) {
    window.addEventListener(type, () => { lastInput = performance.now(); }, { capture: true, passive: true });
  }

  // render 之后调用 changed()，返回这次渲染自己有没有改动页面。
  // 返回的 schedule(true) 表示由页面变更触发，可被限速；其余调用（用户操作、数据到达）立即渲染。
  globalThis.xpandmaxPace = (render, changed) => {
    const recent = [];
    let pending = false;
    let timer = 0;
    let throttled = false;
    let slowUntil = -Infinity;
    let pendingReactive = true;
    let conflictSince = -Infinity;
    let conflictStreak = 0;
    const frame = () => {
      timer = 0;
      requestAnimationFrame(run);
    };
    function schedule(reactive) {
      const isReactive = reactive === true;
      if (!isReactive) pendingReactive = false;
      if (isReactive && throttled) {
        if (pending) return;
        pending = true;
        pendingReactive = true;
        timer = setTimeout(frame, performance.now() - lastInput < INPUT_MS ? ACTIVE_DELAY_MS : IDLE_DELAY_MS);
        return;
      }
      const now = performance.now();
      if (isReactive && now < slowUntil) {
        if (pending) return;
        pending = true;
        pendingReactive = true;
        timer = setTimeout(frame, Math.max(16, Math.ceil(slowUntil - now)));
        return;
      }
      if (timer) {
        clearTimeout(timer);
        frame();
      } else if (!pending) {
        pending = true;
        pendingReactive = isReactive;
        requestAnimationFrame(run);
      }
    }
    function run(frameTs) {
      const wasReactive = pendingReactive;
      pending = false;
      pendingReactive = true;
      const start = performance.now();
      render(frameTs);
      const end = performance.now();
      if (wasReactive && end - start >= SLOW_RENDER_MS) {
        slowUntil = end + SLOW_COOLDOWN_MS;
      } else if (end >= slowUntil) {
        slowUntil = -Infinity;
      }
      if (!changed()) {
        throttled = false;
        conflictSince = -Infinity;
        conflictStreak = 0;
        return;
      }
      if (conflictStreak === 0) conflictSince = end;
      conflictStreak += 1;
      recent.push(end);
      if (recent.length > BURST) recent.shift();
      if (
        (recent.length === BURST && end - recent[0] < WINDOW_MS)
        || (conflictStreak >= SLOW_CONFLICT_STREAK && end - conflictSince >= WINDOW_MS)
      ) {
        throttled = true;
      }
      schedule(true);
    }
    return schedule;
  };
})();
