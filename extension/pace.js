(() => {
  'use strict';
  // 别的脚本反复撤销或改写插件节点时（同时装了旧版、翻译类扩展等），每次渲染都要重做一遍，
  // 双方会逐帧互相覆盖直到页面卡死。短时间内连续多次渲染都真的改了页面，就降为低频渲染，
  // 对方停手后的第一次无改动渲染会恢复正常节奏。
  // Keep a bounded working set on pages that append hundreds of articles.
  // Small timelines (including virtual lists) need no layout reads here.
  globalThis.xpandmaxWindow = () => {
    const rows = document.querySelectorAll('article');
    if (rows.length <= 48) return null;
    const near = new Set();
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom >= -innerHeight && rect.top <= 2 * innerHeight) near.add(row);
      if (near.size >= 48) break;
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
    const frame = () => {
      timer = 0;
      requestAnimationFrame(run);
    };
    function schedule(reactive) {
      if (reactive === true && throttled) {
        if (pending) return;
        pending = true;
        timer = setTimeout(frame, performance.now() - lastInput < INPUT_MS ? ACTIVE_DELAY_MS : IDLE_DELAY_MS);
        return;
      }
      if (timer) {
        clearTimeout(timer);
        frame();
      } else if (!pending) {
        pending = true;
        requestAnimationFrame(run);
      }
    }
    function run() {
      pending = false;
      render();
      if (!changed()) {
        throttled = false;
        return;
      }
      const now = performance.now();
      recent.push(now);
      if (recent.length > BURST) recent.shift();
      if (recent.length === BURST && now - recent[0] < WINDOW_MS) throttled = true;
      schedule(true);
    }
    return schedule;
  };
})();
