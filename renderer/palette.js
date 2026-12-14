// Command palette (Ctrl+K): jump anywhere, launch an account, change appearance.
(function () {
  const { h, icon, toast, errText, clear, openModal, closeModal } = window.ui;
  const $ = (id) => document.getElementById(id);
  const overlay = $('paletteOverlay');
  const input = $('paletteInput');
  const listEl = $('paletteList');

  let results = [];
  let active = 0;

  const run = (fn) => () => Promise.resolve(fn()).catch((e) => toast(errText(e), 'error'));

  function commands() {
    const theme = (value, label) => ({ group: 'Appearance', label: `Theme: ${label}`, icon: 'settings', keywords: 'dark light system appearance', run: run(() => window.rexio.setPref('theme', value)) });
    return [
      { group: 'Go to', label: 'Accounts', icon: 'users', hint: 'Ctrl 1', run: () => window.rexio.goto('accounts') },
      { group: 'Go to', label: 'Games', icon: 'gamepad', hint: 'Ctrl 2', run: () => window.rexio.goto('games') },
      { group: 'Go to', label: 'Friends', icon: 'friends', hint: 'Ctrl 3', keywords: 'online presence who', run: () => window.rexio.goto('friends') },
      { group: 'Go to', label: 'Activity', icon: 'clock', hint: 'Ctrl 4', keywords: 'history launches log', run: () => window.rexio.goto('activity') },
      { group: 'Go to', label: 'Stats', icon: 'chart', hint: 'Ctrl 5', keywords: 'charts launches robux usage', run: () => window.rexio.goto('stats') },
      { group: 'Go to', label: 'Client settings & FastFlags', icon: 'sliders', hint: 'Ctrl 6', keywords: 'sober roblox fastflags flags', run: () => window.rexio.goto('platform') },
      { group: 'Go to', label: 'App settings', icon: 'settings', hint: 'Ctrl 7', keywords: 'preferences backup theme', run: () => window.rexio.goto('app') },
      { group: 'Actions', label: 'Add account…', icon: 'plus', hint: 'Ctrl N', run: () => { window.rexio.goto('accounts'); window.rexio.accounts.add(); } },
      { group: 'Actions', label: 'Bulk add accounts…', icon: 'upload', keywords: 'import cookies many', run: () => { window.rexio.goto('accounts'); window.rexio.bulkAdd(); } },
      { group: 'Actions', label: 'Refresh accounts', icon: 'refresh', hint: 'Ctrl R', keywords: 'presence avatars status', run: () => window.rexio.accounts.refresh() },
      { group: 'Actions', label: 'Show accounts as a list', icon: 'list', keywords: 'view layout', run: () => window.rexio.accounts.setViewMode('list') },
      { group: 'Actions', label: 'Show accounts as a grid', icon: 'grid', keywords: 'view layout', run: () => window.rexio.accounts.setViewMode('grid') },
      theme('dark', 'Dark'), theme('light', 'Light'), theme('system', 'Follow system'),
      { group: 'App', label: 'Check for updates', icon: 'download', run: run(async () => { const r = await window.api.checkForUpdates(); if (!r.ok) toast(r.error, 'error'); else toast(r.version ? `Update available: v${r.version}` : "You're up to date.", 'success'); }) },
      { group: 'App', label: 'Open log file', icon: 'folder', run: run(() => window.api.openLogFile()) },
      { group: 'App', label: 'Zoom in', icon: 'plus', run: run(() => window.api.zoomIn()) },
      { group: 'App', label: 'Zoom out', icon: 'x', run: run(() => window.api.zoomOut()) },
      { group: 'App', label: 'Reset zoom', icon: 'reset', run: run(() => window.api.resetZoom()) },
      { group: 'App', label: 'Toggle fullscreen', icon: 'grid', run: run(() => window.api.toggleFullscreen()) },
      { group: 'App', label: 'Quit Rexio', icon: 'login', run: run(() => window.api.quitApp()) },
    ];
  }

  function accountItems() {
    return [...window.rexio.accounts.list()]
      .sort((a, b) => Number(b.favorite) - Number(a.favorite))
      .filter((a) => a.cookieValid !== false)
      .map((a) => ({
        group: 'Launch', label: `Launch ${a.displayName || a.username}`, icon: 'zap', hint: `@${a.username}${a.group ? ` · ${a.group}` : ''}`,
        keywords: `${a.username} ${a.displayName} ${a.group || ''} ${a.note || ''}`,
        run: () => window.rexio.accounts.launch(a.userId),
      }));
  }

  function reloginItems() {
    return window.rexio.accounts.list().filter((a) => a.cookieValid === false).map((a) => ({
      group: 'Fix', label: `Log in again as ${a.displayName || a.username}`, icon: 'login', hint: 'session expired',
      keywords: `${a.username} expired relogin sign in`, run: () => window.rexio.accounts.relogin(a.userId),
    }));
  }

  function search(q) {
    const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
    const pool = [...reloginItems(), ...accountItems(), ...commands()];
    if (!tokens.length) return [...pool.filter((i) => i.group === 'Fix'), ...pool.filter((i) => i.group === 'Launch').slice(0, 5), ...pool.filter((i) => i.group !== 'Launch' && i.group !== 'Fix').slice(0, 9)];
    return pool
      .map((i) => {
        const text = `${i.label} ${i.keywords || ''} ${i.group}`.toLowerCase();
        if (!tokens.every((t) => text.includes(t))) return null;
        const label = i.label.toLowerCase();
        return { i, score: (label.startsWith(tokens[0]) ? 0 : label.includes(tokens[0]) ? 1 : 2) };
      })
      .filter(Boolean)
      .sort((a, b) => a.score - b.score)
      .slice(0, 40)
      .map((x) => x.i);
  }

  function render() {
    clear(listEl);
    if (!results.length) { listEl.append(h('li', { class: 'palette-empty', text: 'Nothing matches that.' })); return; }
    let lastGroup = null;
    results.forEach((item, idx) => {
      if (item.group !== lastGroup) { listEl.append(h('li', { class: 'palette-group', role: 'presentation', text: item.group })); lastGroup = item.group; }
      const li = h('li', { class: 'palette-item', role: 'option', id: `palette-opt-${idx}`, aria: { selected: idx === active } },
        icon(item.icon), h('span', { class: 'p-label', text: item.label }), item.hint ? h('span', { class: 'p-hint', text: item.hint }) : null);
      li.addEventListener('mousemove', () => { if (active !== idx) { active = idx; markActive(false); } });
      li.addEventListener('click', () => choose(idx));
      listEl.append(li);
    });
  }

  function markActive(scroll = true) {
    listEl.querySelectorAll('.palette-item').forEach((el, idx) => el.setAttribute('aria-selected', idx === active));
    const cur = $(`palette-opt-${active}`);
    if (cur) { input.setAttribute('aria-activedescendant', cur.id); if (scroll) cur.scrollIntoView({ block: 'nearest' }); }
  }

  function close() { closeModal(overlay); }

  function choose(idx) {
    const item = results[idx];
    if (!item) return;
    close();
    item.run();
  }

  function open() {
    if (!overlay.hidden) return;
    input.value = '';
    active = 0;
    results = search('');
    render();
    openModal(overlay, { onEscape: close, initialFocus: '#paletteInput' });
    markActive();
  }

  input.addEventListener('input', () => { results = search(input.value); active = 0; render(); markActive(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (results.length) { active = (active + 1) % results.length; markActive(); } }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (results.length) { active = (active - 1 + results.length) % results.length; markActive(); } }
    else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
  });
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });

  window.rexio.openPalette = open;
})();
