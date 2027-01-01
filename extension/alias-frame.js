(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const applyScheme = theme => {
    const resolvedTheme = theme === 'dark' || theme === 'dim' ? theme : 'light';
    const scheme = resolvedTheme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.style.colorScheme = scheme;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.content = scheme;
  };
  applyScheme(new URLSearchParams(location.search).get('theme'));
  let port, snapshot, base, busy = false, statusTimer = null;
  let lastSize = '';
  const t = (zh, en) => snapshot.english ? en : zh;
  const isLabel = mode => mode === 'label' || mode === 'sticky-label';
  function reportSize(isFirst) {
    if (!port || !snapshot) return;
    const mode = snapshot.mode;
    const editing = base !== undefined;
    let width = 0;
    let height = 0;
    if (isLabel(mode)) {
      const el = $('#name');
      const prevWidth = el.style.width;
      const prevMax = el.style.maxWidth;
      const prevShrink = el.style.flexShrink;
      const prevPos = el.style.position;
      el.style.position = 'fixed';
      el.style.flexShrink = '0';
      el.style.width = 'max-content';
      el.style.maxWidth = 'none';
      width = Math.ceil(el.getBoundingClientRect().width) + 2;
      height = 20;
      el.style.position = prevPos;
      el.style.flexShrink = prevShrink;
      el.style.width = prevWidth;
      el.style.maxWidth = prevMax;
    } else if (mode === 'profile-editor') {
      const hasStatus = Boolean($('#status').textContent.trim());
      if (editing) {
        height = Math.max(36, Math.ceil(document.body.scrollHeight) + 2);
      } else {
        const btn = $('#edit');
        const prevWidth = btn.style.width;
        const prevShrink = btn.style.flexShrink;
        const prevPos = btn.style.position;
        btn.style.position = 'fixed';
        btn.style.flexShrink = '0';
        btn.style.width = 'max-content';
        width = Math.ceil(btn.getBoundingClientRect().width) + 2;
        btn.style.position = prevPos;
        btn.style.flexShrink = prevShrink;
        btn.style.width = prevWidth;
        if (hasStatus) {
          const st = $('#status');
          const prevStW = st.style.width;
          const prevStPos = st.style.position;
          st.style.position = 'fixed';
          st.style.width = 'max-content';
          width = Math.max(width, Math.ceil(st.getBoundingClientRect().width) + 2);
          st.style.position = prevStPos;
          st.style.width = prevStW;
        }
        height = Math.max(26, Math.ceil(document.body.scrollHeight) + 2);
      }
    } else {
      height = Math.max(28, Math.ceil(document.body.scrollHeight) + 2);
    }
    const sig = `${width}:${height}:${editing}`;
    if (isFirst) {
      lastSize = sig;
      port.postMessage({ ready: true, width, height, expanded: editing });
    } else if (sig !== lastSize) {
      lastSize = sig;
      port.postMessage({ resize: true, width, height, expanded: editing });
    }
  }
  document.fonts?.ready?.then(() => { if (snapshot) reportSize(false); });
  function render(isFirst = false) {
    const { value, mode, state, theme } = snapshot;
    applyScheme(theme);
    document.body.dataset.mode = mode;
    if (isLabel(mode)) {
      $('#name').hidden = false;
      $('#name').textContent = value;
      $('#name').title = value;
      $('#edit').hidden = true;
      $('form').hidden = true;
      $('#status').textContent = '';
      reportSize(isFirst);
      return;
    }
    $('#name').hidden = true;
    const editing = base !== undefined;
    $('#edit').hidden = editing;
    $('#edit').disabled = state === 'loading';
    $('#edit-label').textContent = state === 'error' ? t('读取失败，重试', 'Retry loading')
      : mode === 'profile-editor'
        ? (value ? t('编辑备注', 'Edit alias') : t('添加备注', 'Add alias'))
        : (value ? t('编辑备注名', 'Edit alias') : t('添加备注名', 'Add alias'));
    $('form').hidden = !editing;
    $('input').disabled = $('#cancel').disabled = busy;
    $('#save').disabled = busy || (editing && base !== value);
    $('input').setAttribute('aria-label', t('私人备注名，留空删除', 'Private alias, leave empty to remove'));
    $('input').placeholder = t('留空删除', 'Empty to remove');
    $('#save').textContent = t('保存', 'Save');
    $('#cancel').textContent = t('取消', 'Cancel');
    if (editing && base !== value) {
      $('#status').textContent = t('备注已更改，请取消后重新编辑。', 'Alias changed. Cancel and reopen to edit.');
    }
    reportSize(isFirst);
  }
  window.addEventListener('message', event => {
    if (port || event.source !== parent || !['https://x.com','https://twitter.com'].includes(event.origin)
        || !location.hash || event.data?.nonce !== location.hash.slice(1) || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = ({ data }) => {
      const first = !snapshot;
      snapshot = data;
      if (data.result) busy = false;
      if (data.result === 'saved') {
        base = undefined;
        $('input').value = '';
        $('#status').textContent = t('已保存到此 Chrome。', 'Saved in this Chrome.');
        clearTimeout(statusTimer);
        if (snapshot.mode === 'profile-editor') {
          statusTimer = setTimeout(() => {
            if (base === undefined) {
              $('#status').textContent = '';
              reportSize(false);
            }
          }, 3000);
        }
      }
      if (data.result === 'failed') $('#status').textContent = t('保存失败，请检查同步容量或稍后重试。', 'Save failed. Check sync quota or retry later.');
      render(first);
    };
  });
  $('#edit').onclick = event => {
    if (!event.isTrusted || !port) return;
    if (snapshot.state === 'error') { port.postMessage({ retry: true }); return; }
    clearTimeout(statusTimer);
    base = snapshot.value;
    $('input').value = base;
    $('#status').textContent = '@' + snapshot.handle + ' · ' + t('留空保存可删除', 'Save empty to remove');
    render();
    $('input').focus();
  };
  $('#cancel').onclick = () => {
    clearTimeout(statusTimer);
    base = undefined;
    $('input').value = '';
    $('#status').textContent = '';
    render();
  };
  $('form').onsubmit = event => {
    event.preventDefault();
    if (!event.isTrusted || busy || base !== snapshot.value) return;
    busy = true;
    render();
    port.postMessage({ draft: $('input').value, base });
  };
})();
