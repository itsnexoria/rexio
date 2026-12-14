// Games page: saved places you can launch any account into.
(function () {
  const { h, icon, toast, confirmDialog, promptDialog, timeAgo, errText, withBusy, clear, menu, plural } = window.ui;
  const $ = (id) => document.getElementById(id);

  let games = [];
  let loaded = false;

  function showError(message) {
    const el = $('gameError');
    el.hidden = !message;
    el.textContent = message || '';
  }

  // Launch picker: choose which account joins this game.
  function pickAccount(anchor, game) {
    const accounts = window.rexio.accounts.list();
    if (!accounts.length) { toast('Add an account first.', 'error'); window.rexio.goto('accounts'); return; }
    const usable = accounts.filter((a) => a.cookieValid !== false);
    const items = [{ header: `Launch ${game.name} as…` }];
    const sorted = [...usable].sort((a, b) => Number(b.favorite) - Number(a.favorite));
    sorted.forEach((a) => items.push({
      label: `${a.favorite ? '★ ' : ''}${a.displayName || a.username}${a.group ? `  ·  ${a.group}` : ''}`,
      icon: 'user',
      onSelect: () => window.rexio.accounts.launch(a.userId, { placeId: game.placeId }),
    }));
    if (!usable.length) items.push({ label: 'All sessions expired — log in again', icon: 'alert', disabled: true });
    menu(anchor, items, { align: 'left' });
  }

  function makeCard(g) {
    const iconBox = h('div', { class: 'game-icon' }, icon('gamepad'));
    if (g.iconUrl) {
      const img = h('img', { alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
      img.addEventListener('error', () => img.remove());
      img.src = g.iconUrl;
      iconBox.append(img);
    }
    const meta = [];
    if (g.plays) meta.push(`Launched ${plural(g.plays, 'time')}`);
    if (g.lastPlayed) meta.push(timeAgo(g.lastPlayed));
    const launch = h('button', { class: 'btn btn-primary btn-sm', type: 'button', 'aria-label': `Launch ${g.name}` }, icon('zap'), h('span', { text: 'Launch as…' }));
    launch.addEventListener('click', () => pickAccount(launch, g));
    const more = h('button', { class: 'icon-btn', type: 'button', title: 'More actions', 'aria-label': `More actions for ${g.name}` }, icon('more'));
    more.addEventListener('click', () => menu(more, [
      { label: 'Open on roblox.com', icon: 'external', onSelect: () => window.api.openExternal(`https://www.roblox.com/games/${g.placeId}`) },
      { label: 'Rename', icon: 'edit', onSelect: () => rename(g) },
      { label: 'Copy place ID', icon: 'copy', onSelect: () => window.ui.copy(g.placeId, 'Place ID copied') },
      { separator: true },
      { label: 'Remove from list', icon: 'trash', danger: true, onSelect: () => remove(g) },
    ]));
    return h('article', { class: 'game-card' },
      iconBox,
      h('div', { class: 'game-body' }, h('div', { class: 'game-name', title: g.name, text: g.name }), h('div', { class: 'game-meta', text: meta.length ? meta.join(' · ') : `Place ${g.placeId}` })),
      h('div', { class: 'game-actions' }, launch, more));
  }

  function render() {
    const grid = $('gameGrid');
    clear(grid);
    games.forEach((g) => grid.append(makeCard(g)));
    $('gamesEmpty').hidden = !loaded || games.length > 0;
    $('gamesSub').textContent = games.length
      ? `${plural(games.length, 'saved game')} · launch any account straight into them.`
      : 'Save the games you play and launch any account straight into them.';
    document.dispatchEvent(new CustomEvent('rexio:games'));
  }

  async function reload() {
    try { games = await window.api.listGames(); loaded = true; render(); } catch (e) { loaded = true; render(); toast(`Couldn't load games: ${errText(e)}`, 'error'); }
  }

  async function add() {
    const input = $('gameInput');
    const value = input.value.trim();
    if (!value) { showError('Paste a roblox.com game link or a numeric place id.'); input.focus(); return; }
    showError('');
    await withBusy($('addGameBtn'), 'Looking up…', async () => {
      try {
        const r = await window.api.addGame(value);
        if (!r.ok) { showError(r.error); return; }
        games = r.games;
        input.value = '';
        render();
        toast(`Saved ${r.name}.`, 'success');
      } catch (e) { showError(errText(e)); }
    });
  }

  async function rename(g) {
    const name = await promptDialog('Choose how this game appears in Rexio.', { title: 'Rename game', okLabel: 'Save', type: 'text', label: 'Game name', value: g.name, maxLength: 100 });
    if (name === null) return;
    try {
      const r = await window.api.renameGame(g.placeId, name.trim());
      if (!r.ok) { toast(r.error, 'error'); return; }
      games = r.games; render();
    } catch (e) { toast(`Couldn't rename: ${errText(e)}`, 'error'); }
  }

  async function remove(g) {
    if (!(await confirmDialog(`Remove “${g.name}” from your saved games?`, { title: 'Remove game', okLabel: 'Remove' }))) return;
    try { games = await window.api.removeGame(g.placeId); render(); } catch (e) { toast(`Couldn't remove: ${errText(e)}`, 'error'); }
  }

  $('addGameBtn').addEventListener('click', add);
  $('gameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  $('gameInput').addEventListener('input', () => showError(''));
  window.api.onGamesUpdate((payload) => { if (payload && Array.isArray(payload.games)) { games = payload.games; loaded = true; render(); } else reload(); });

  window.rexio.games = { list: () => games, reload };
  window.rexio.views.games = { show: reload };
  document.addEventListener('rexio:ready', reload);
})();
