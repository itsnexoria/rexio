// Accounts page: list/grid, groups, favourites, sorting, bulk actions, launching.
(function () {
  const { h, icon, toast, confirmDialog, promptDialog, timeAgo, errText, withBusy, clear, menu, copy, plural } = window.ui;
  const $ = (id) => document.getElementById(id);

  const list = $('list');
  const addBtn = $('addBtn');
  const refreshBtn = $('refreshBtn');
  const searchInput = $('accountSearch');
  const sortSelect = $('sortSelect');
  const viewListBtn = $('viewListBtn');
  const viewGridBtn = $('viewGridBtn');
  const selectModeBtn = $('selectModeBtn');
  const bulkBar = $('bulkBar');

  let allAccounts = [];
  let refreshing = false;
  let loaded = false;
  let selectMode = false;
  let platformIsLinux = true;
  let dragState = null;
  let pendingUpdate = null;
  let filter = 'all';              // 'all' | 'favorites' | 'g:<group name>'
  let sortMode = 'manual';
  const selectedIds = new Set();
  const cards = new Map();          // userId -> card controller (keyed, so updates never rebuild the list)

  const PRESENCE = {
    0: { cls: 'offline', label: 'Offline' },
    1: { cls: 'online', label: 'Online' },
    2: { cls: 'ingame', label: 'In game' },
    3: { cls: 'ingame', label: 'In Studio' },
  };
  function presenceInfo(p) {
    if (!p) return null;
    const info = PRESENCE[p.userPresenceType] || PRESENCE[0];
    return { cls: info.cls, label: p.userPresenceType === 2 && p.lastLocation ? p.lastLocation : info.label };
  }
  const initial = (name) => (name || '?').trim().charAt(0).toUpperCase() || '?';
  const displayOf = (a) => a.displayName || a.username;
  const nameOf = (id) => { const a = allAccounts.find((x) => String(x.userId) === String(id)); return a ? displayOf(a) : String(id); };
  const savedGames = () => (window.rexio.games ? window.rexio.games.list() : []);
  const groupNames = () => [...new Set(allAccounts.map((a) => a.group).filter(Boolean))].sort((a, b) => a.localeCompare(b));

  // ---------------------------------------------------------------------
  // Launching
  // ---------------------------------------------------------------------
  async function launchAccount(id, options) {
    const name = nameOf(id);
    const card = cards.get(Number(id));
    if (card) { card.busy = true; card.update(card.acc); }
    try {
      const r = await window.api.launch(Number(id), options);
      if (!r.ok) {
        toast(`Couldn't launch ${name}: ${r.error}`, 'error');
        if (r.kind === 'auth') window.api.refreshAccounts();
        return false;
      }
      toast(`Launching ${name}…`, 'success', 2200);
      return true;
    } catch (e) {
      toast(`Couldn't launch ${name}: ${errText(e)}`, 'error');
      return false;
    } finally {
      if (card) { card.busy = false; }
      await reloadAccounts();
    }
  }

  // Re-login for one expired account: opens Roblox's login in a window titled for that account and
  // swaps the fresh session in place, keeping its group, favourite, note and history.
  let reloginBusy = false;
  async function relogin(id) {
    if (reloginBusy) return;
    reloginBusy = true;
    const name = nameOf(id);
    const card = cards.get(Number(id));
    if (card) { card.busy = true; card.update(card.acc); }
    toast(`A Roblox login window opened for ${name}.`, 'info', 3500);
    try {
      const r = await window.api.relogin(Number(id));
      if (r.ok) {
        allAccounts = r.accounts;
        if (r.matched) toast(`${name} is logged in again.`, 'success');
        else toast(`You signed in as ${r.username} instead, so it was saved as its own account. ${name} still needs a login.`, 'info', 10000);
      } else if (!r.canceled) toast(r.error || "Couldn't log in again.", 'error');
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      reloginBusy = false;
      if (card) card.busy = false;
      await reloadAccounts();
    }
  }

  // ---------------------------------------------------------------------
  // Account card
  // ---------------------------------------------------------------------
  function makeCard(acc0) {
    const card = { acc: acc0, busy: false };
    const id = acc0.userId;

    const li = h('li', { class: 'account-card', dataset: { userId: id } });
    const lead = h('span', { class: 'lead' });
    const avatarInitial = h('span', { class: 'avatar-initial' });
    const avatar = h('div', { class: 'avatar' }, avatarInitial);
    const dot = h('span', { class: 'presence-dot', hidden: true });
    const avatarWrap = h('div', { class: 'avatar-wrap' }, avatar, dot);
    const name = h('span', { class: 'account-name-text' });
    const badge = h('span', { class: 'expired-badge', text: 'Session expired', hidden: true });
    const groupBadge = h('span', { class: 'group-badge', hidden: true });
    const nameRow = h('div', { class: 'account-name' }, name, badge, groupBadge);
    const handle = h('div', { class: 'account-handle' });
    const lastLaunched = h('div', { class: 'last-launched' });
    const noteBtn = h('button', { class: 'account-note', type: 'button' });
    const info = h('div', { class: 'account-info' }, nameRow, handle, lastLaunched, noteBtn);
    const favCorner = h('span', { class: 'fav-corner', hidden: true }, icon('star'));

    const joinBtn = h('button', { class: 'btn btn-soft btn-join', type: 'button', hidden: true });
    const reloginBtn = h('button', { class: 'btn btn-soft', type: 'button', hidden: true }, icon('login'), h('span', { text: 'Log in again' }));
    const launchBtn = h('button', { class: 'btn btn-primary btn-launch', type: 'button' }, icon('zap'), h('span', { text: 'Launch' }));
    const intoBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Launch into a saved game…' }, icon('chevron'));
    const favBtn = h('button', { class: 'icon-btn fav', type: 'button' }, icon('star'));
    const moreBtn = h('button', { class: 'icon-btn', type: 'button', title: 'More actions' }, icon('more'));
    const actions = h('div', { class: 'account-actions' }, joinBtn, reloginBtn, launchBtn, intoBtn, favBtn, moreBtn);
    li.append(favCorner, lead, avatarWrap, info, actions);

    // ---- behaviour (bound once; handlers always read card.acc) ----
    const toggleSelected = () => {
      const key = String(id);
      if (selectedIds.has(key)) selectedIds.delete(key); else selectedIds.add(key);
      card.update(card.acc);
      updateBulkBar();
    };
    li.addEventListener('click', (e) => {
      if (!selectMode) return;
      if (e.target.closest('button:not(.select-checkbox), select, input')) return;
      toggleSelected();
    });

    const editNote = () => {
      const input = h('input', { type: 'text', class: 'note-input', value: card.acc.note || '', placeholder: 'Add a note…', maxLength: 500, 'aria-label': `Note for ${displayOf(card.acc)}` });
      noteBtn.replaceWith(input);
      input.focus();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const value = input.value.trim();
        input.replaceWith(noteBtn);
        if (!save || value === (card.acc.note || '')) return;
        try {
          await window.api.setNote(id, value);
          card.acc.note = value;
          card.update(card.acc);
        } catch (e) {
          toast(`Couldn't save note: ${errText(e)}`, 'error');
        }
      };
      input.addEventListener('blur', () => finish(true));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
      });
    };
    noteBtn.addEventListener('click', editNote);

    const editGroup = () => setGroupFor([id]);

    const toggleFavorite = async () => {
      try {
        await window.api.setFavorite(id, !card.acc.favorite);
        await reloadAccounts();
      } catch (e) { toast(`Couldn't update favourite: ${errText(e)}`, 'error'); }
    };
    favBtn.addEventListener('click', toggleFavorite);

    launchBtn.addEventListener('click', () => launchAccount(id));
    joinBtn.addEventListener('click', () => launchAccount(id, { joinLastGame: true }));
    reloginBtn.addEventListener('click', () => relogin(id));

    intoBtn.addEventListener('click', () => {
      const games = savedGames();
      const items = [{ header: `Launch ${displayOf(card.acc)} into…` }];
      if (card.acc.lastPlaceName) items.push({ label: `Last game: ${card.acc.lastPlaceName}`, icon: 'play', onSelect: () => launchAccount(id, { joinLastGame: true }) });
      if (games.length) games.forEach((g) => items.push({ label: g.name, icon: 'gamepad', onSelect: () => launchAccount(id, { placeId: g.placeId }) }));
      else items.push({ label: 'No saved games yet', icon: 'gamepad', disabled: true }, { label: 'Add some in the Games tab', icon: 'plus', onSelect: () => window.rexio.goto('games') });
      menu(intoBtn, items);
    });

    moreBtn.addEventListener('click', () => {
      const a = card.acc;
      menu(moreBtn, [
        { label: 'Edit note', icon: 'edit', onSelect: editNote },
        { label: a.group ? `Change group (${a.group})` : 'Set group…', icon: 'tag', onSelect: editGroup },
        { label: a.favorite ? 'Remove from favourites' : 'Add to favourites', icon: 'star', onSelect: toggleFavorite },
        { separator: true },
        { label: 'Open profile on roblox.com', icon: 'external', onSelect: () => window.api.openExternal(`https://www.roblox.com/users/${a.userId}/profile`) },
        { label: 'Copy username', icon: 'copy', onSelect: () => copy(a.username, 'Username copied') },
        { label: 'Copy user ID', icon: 'copy', onSelect: () => copy(a.userId, 'User ID copied') },
        { separator: true },
        { label: 'Remove account', icon: 'trash', danger: true, onSelect: removeOne },
      ]);
    });

    async function removeOne() {
      const a = card.acc;
      const last = allAccounts.length === 1;
      const ok = await confirmDialog(
        `Remove ${displayOf(a)} (@${a.username})? ${last ? 'This is your last account. ' : ''}You'll need to log in again to re-add it.`,
        { title: 'Remove account', okLabel: 'Remove' },
      );
      if (!ok) return;
      try {
        allAccounts = await window.api.delete(id);
        selectedIds.delete(String(id));
        renderList();
      } catch (e) {
        toast(`Couldn't remove account: ${errText(e)}`, 'error');
      }
    }

    // ---- reconcile ----
    card.update = (acc) => {
      card.acc = acc;
      const display = displayOf(acc);
      const p = presenceInfo(acc.presence);
      const expired = acc.cookieValid === false;
      const isSelected = selectedIds.has(String(acc.userId));
      const canReorder = sortMode === 'manual' && filter === 'all' && !searchInput.value.trim();

      li.classList.toggle('selected', selectMode && isSelected);
      li.classList.toggle('expired', expired);
      li.classList.toggle('busy', card.busy);
      li.classList.toggle('favorite', Boolean(acc.favorite));
      favCorner.hidden = !acc.favorite;

      // leading control: reorder handle, or selection checkbox
      clear(lead);
      if (selectMode) {
        lead.append(h('button', {
          class: `select-checkbox ${isSelected ? 'checked' : ''}`, type: 'button', role: 'checkbox',
          aria: { checked: isSelected, label: `Select ${display}` }, text: '✓', onclick: (e) => { e.stopPropagation(); toggleSelected(); },
        }));
      } else {
        lead.append(h('button', {
          class: 'drag-handle', type: 'button', text: '⠿', disabled: !canReorder,
          title: canReorder ? 'Drag to reorder (or use Alt+↑ / Alt+↓)' : 'Switch to manual order and clear filters to reorder',
          aria: { label: `Reorder ${display}` },
          onkeydown: (e) => onHandleKey(e, li),
        }));
      }

      name.textContent = display;
      name.title = display;
      badge.hidden = !expired;
      groupBadge.hidden = !acc.group;
      groupBadge.textContent = acc.group || '';
      avatar.classList.toggle('loading', !acc.avatarUrl && refreshing);
      avatarInitial.textContent = initial(display);
      const existingImg = avatar.querySelector('img');
      if (acc.avatarUrl && (!existingImg || existingImg.getAttribute('src') !== acc.avatarUrl)) {
        existingImg?.remove();
        const img = h('img', { class: 'avatar-img', alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
        img.addEventListener('error', () => img.remove()); // falls back to the initial
        img.src = acc.avatarUrl;
        avatar.append(img);
      } else if (!acc.avatarUrl && existingImg) {
        existingImg.remove();
      }
      dot.hidden = !p;
      avatarWrap.classList.toggle('online', Boolean(p && p.cls === 'online'));
      avatarWrap.classList.toggle('ingame', Boolean(p && p.cls === 'ingame'));
      if (p) { dot.className = `presence-dot ${p.cls}`; dot.title = p.label; dot.setAttribute('role', 'img'); dot.setAttribute('aria-label', p.label); }

      clear(handle);
      handle.append(h('span', { class: 'handle-user', text: `@${acc.username}`, title: `@${acc.username}` }));
      if (p) handle.append(h('span', { class: 'sep', text: '·' }), h('span', { class: `status-text ${p.cls}`, text: p.label, title: p.label }));
      else handle.append(h('span', { class: 'sep', text: '·' }), h('span', { text: refreshing ? 'Loading…' : 'Status unavailable' }));
      if (typeof acc.robux === 'number') handle.append(h('span', { class: 'sep', text: '·' }), h('span', { class: 'robux', text: `${acc.robux.toLocaleString()} R$` }));

      const ago = timeAgo(acc.lastLaunched);
      lastLaunched.textContent = ago ? `Last launched ${ago}` : '';
      lastLaunched.hidden = !ago;

      noteBtn.textContent = acc.note || 'Add a note…';
      noteBtn.classList.toggle('placeholder', !acc.note);
      noteBtn.title = acc.note ? `${acc.note} (click to edit)` : 'Add a note';
      noteBtn.setAttribute('aria-label', acc.note ? `Note: ${acc.note}. Edit note` : `Add a note for ${display}`);

      const showJoin = Boolean(acc.lastPlaceName) && !expired;
      joinBtn.hidden = !showJoin;
      if (showJoin) {
        clear(joinBtn);
        joinBtn.append(icon('play'), h('span', { text: acc.lastPlaceName }));
        joinBtn.title = `Rejoin ${acc.lastPlaceName}`;
        joinBtn.setAttribute('aria-label', `Rejoin ${acc.lastPlaceName} as ${display}`);
      }
      reloginBtn.hidden = !expired;
      launchBtn.hidden = expired;
      intoBtn.hidden = expired;
      launchBtn.lastElementChild.textContent = card.busy ? 'Launching…' : 'Launch';
      launchBtn.setAttribute('aria-label', `Launch Roblox as ${display}`);
      intoBtn.setAttribute('aria-label', `Launch ${display} into a saved game`);
      [launchBtn, joinBtn, intoBtn, reloginBtn].forEach((b) => { b.disabled = card.busy; });
      favBtn.classList.toggle('on', Boolean(acc.favorite));
      favBtn.title = acc.favorite ? 'Remove from favourites' : 'Add to favourites';
      favBtn.setAttribute('aria-label', `${acc.favorite ? 'Unfavourite' : 'Favourite'} ${display}`);
      favBtn.setAttribute('aria-pressed', Boolean(acc.favorite));
      moreBtn.setAttribute('aria-label', `More actions for ${display}`);
      actions.hidden = selectMode;
    };

    card.li = li;
    card.update(acc0);
    return card;
  }

  // ---------------------------------------------------------------------
  // Filtering, sorting, stats
  // ---------------------------------------------------------------------
  const statusRank = (a) => {
    if (a.cookieValid === false) return 3;
    const t = a.presence?.userPresenceType;
    if (t === 2 || t === 3) return 0;
    if (t === 1) return 1;
    return 2;
  };

  function visibleAccounts() {
    const q = searchInput.value.trim().toLowerCase();
    let shown = allAccounts.filter((a) => {
      if (filter === 'favorites' && !a.favorite) return false;
      if (filter.startsWith('g:') && a.group !== filter.slice(2)) return false;
      if (!q) return true;
      return [a.username, a.displayName, a.note, a.group].some((v) => (v || '').toLowerCase().includes(q));
    });
    if (sortMode === 'name') shown = [...shown].sort((a, b) => displayOf(a).localeCompare(displayOf(b), undefined, { sensitivity: 'base' }));
    else if (sortMode === 'recent') shown = [...shown].sort((a, b) => (b.lastLaunched || 0) - (a.lastLaunched || 0));
    else if (sortMode === 'status') shown = [...shown].sort((a, b) => statusRank(a) - statusRank(b));
    return shown;
  }

  function renderStats() {
    const total = allAccounts.length;
    const online = allAccounts.filter((a) => a.presence?.userPresenceType === 1).length;
    const inGame = allAccounts.filter((a) => [2, 3].includes(a.presence?.userPresenceType)).length;
    const expired = allAccounts.filter((a) => a.cookieValid === false).length;
    const robux = allAccounts.reduce((sum, a) => sum + (typeof a.robux === 'number' ? a.robux : 0), 0);
    $('statTotal').textContent = total.toLocaleString();
    $('statOnline').textContent = online.toLocaleString();
    $('statInGame').textContent = inGame.toLocaleString();
    $('statExpired').textContent = expired.toLocaleString();
    $('statRobux').textContent = robux.toLocaleString();
    $('statRobuxCard').hidden = !window.rexio.prefs.showRobux;
    $('statsStrip').hidden = total === 0;
    $('accountsSub').textContent = total
      ? `${plural(total, 'account')} · ${online + inGame} active right now`
      : 'Launch straight into Roblox as any saved account.';
    const expiredList = allAccounts.filter((a) => a.cookieValid === false);
    $('expiredBanner').hidden = expiredList.length === 0;
    if (expiredList.length) {
      const names = expiredList.slice(0, 3).map(displayOf).join(', ') + (expiredList.length > 3 ? `, +${expiredList.length - 3} more` : '');
      $('expiredBannerText').textContent = `${plural(expiredList.length, 'session')} expired: ${names}.`;
      $('expiredBannerBtn').dataset.userId = String(expiredList[0].userId);
    }
    const badge = $('navAccountCount');
    badge.hidden = total === 0;
    badge.textContent = String(total);
  }

  function renderChips() {
    const box = $('groupChips');
    const groups = groupNames();
    const favs = allAccounts.filter((a) => a.favorite).length;
    box.hidden = groups.length === 0 && favs === 0;
    clear(box);
    if (box.hidden) { filter = 'all'; return; }
    if (filter === 'favorites' && !favs) filter = 'all';
    if (filter.startsWith('g:') && !groups.includes(filter.slice(2))) filter = 'all';
    const chip = (key, label, count, iconName) => {
      const b = h('button', { class: `chip${filter === key ? ' active' : ''}`, type: 'button', aria: { pressed: filter === key } },
        iconName ? icon(iconName) : null, label, h('span', { class: 'chip-n', text: String(count) }));
      b.addEventListener('click', () => { filter = key; renderList(); });
      box.append(b);
    };
    chip('all', 'All', allAccounts.length);
    if (favs) chip('favorites', 'Favourites', favs, 'star');
    groups.forEach((g) => chip(`g:${g}`, g, allAccounts.filter((a) => a.group === g).length));
  }

  function renderList() {
    const shown = visibleAccounts();
    const q = searchInput.value.trim();

    document.querySelector('#view-accounts .toolbar').hidden = allAccounts.length === 0;
    $('loadingState').hidden = loaded;
    $('emptyState').hidden = !loaded || allAccounts.length > 0;
    list.classList.toggle('select-mode', selectMode);
    list.querySelectorAll('.no-results').forEach((n) => n.remove());
    renderStats();
    renderChips();

    const wanted = new Set(allAccounts.map((a) => a.userId));
    for (const [id, c] of cards) if (!wanted.has(id)) { c.li.remove(); cards.delete(id); }

    let prev = null;
    shown.forEach((acc) => {
      let c = cards.get(acc.userId);
      if (!c) { c = makeCard(acc); cards.set(acc.userId, c); } else c.update(acc);
      const expectedNext = prev ? prev.nextSibling : list.firstChild;
      if (c.li !== expectedNext) list.insertBefore(c.li, expectedNext);
      prev = c.li;
    });
    const shownIds = new Set(shown.map((a) => a.userId));
    for (const [, c] of cards) if (!shownIds.has(c.acc.userId)) c.li.remove(); // filtered out (kept for reuse)

    if (loaded && allAccounts.length > 0 && shown.length === 0) {
      list.append(h('li', { class: 'no-results' },
        h('span', { text: q ? 'No accounts match your search.' : 'No accounts in this view.' }),
        h('button', { class: 'btn btn-soft btn-sm', type: 'button', text: 'Clear filters', onclick: () => { searchInput.value = ''; filter = 'all'; renderList(); } })));
    }
    updateBulkBar();
    document.dispatchEvent(new CustomEvent('rexio:accounts'));
  }

  async function reloadAccounts() {
    try {
      const res = await window.api.list();
      allAccounts = res.accounts;
      refreshing = res.refreshing;
      loaded = true;
      renderList();
      refreshBtn.classList.toggle('spinning', refreshing);
    } catch (e) {
      loaded = true;
      renderList();
      toast(`Couldn't load accounts: ${errText(e)}`, 'error');
    }
  }

  searchInput.addEventListener('input', renderList);
  sortSelect.addEventListener('change', () => {
    sortMode = sortSelect.value;
    try { localStorage.setItem('rexio-sort', sortMode); } catch { /* storage unavailable */ }
    renderList();
  });

  refreshBtn.addEventListener('click', () => {
    refreshing = true;
    refreshBtn.classList.add('spinning');
    renderList();
    window.api.refreshAccounts().catch((e) => toast(errText(e), 'error'));
    setTimeout(() => { if (refreshing) { refreshing = false; refreshBtn.classList.remove('spinning'); renderList(); } }, 20000);
  });
  $('refreshErrorRetry').addEventListener('click', () => refreshBtn.click());

  window.api.onAccountsUpdate((payload) => {
    if (dragState) { pendingUpdate = payload; return; }
    applyUpdate(payload);
  });

  function applyUpdate({ accounts, refreshing: r, error }) {
    allAccounts = accounts;
    refreshing = r;
    loaded = true;
    refreshBtn.classList.toggle('spinning', r);
    // Rate limits have their own live countdown banner and retry by themselves, so don't double up.
    const showError = error && !/rate-limit/i.test(error);
    $('refreshErrorText').textContent = showError ? `Some account info couldn't be refreshed: ${error}` : '';
    $('refreshError').hidden = !showError;
    renderList();
  }

  // ---- view mode ----
  function setViewMode(mode) {
    list.classList.toggle('grid-view', mode === 'grid');
    viewListBtn.classList.toggle('active', mode !== 'grid');
    viewGridBtn.classList.toggle('active', mode === 'grid');
    viewListBtn.setAttribute('aria-pressed', mode !== 'grid');
    viewGridBtn.setAttribute('aria-pressed', mode === 'grid');
    try { localStorage.setItem('rexio-view-mode', mode); } catch { /* storage unavailable */ }
  }
  viewListBtn.addEventListener('click', () => setViewMode('list'));
  viewGridBtn.addEventListener('click', () => setViewMode('grid'));
  let savedMode = 'list';
  try { savedMode = localStorage.getItem('rexio-view-mode') || 'list'; } catch { /* ignore */ }
  setViewMode(savedMode);
  try { const s = localStorage.getItem('rexio-sort'); if (['manual', 'name', 'recent', 'status'].includes(s)) sortMode = s; } catch { /* ignore */ }
  sortSelect.value = sortMode;

  // ---- groups ----
  async function setGroupFor(ids) {
    const first = allAccounts.find((a) => String(a.userId) === String(ids[0]));
    const value = await promptDialog(
      ids.length > 1 ? `Put ${ids.length} accounts in a group. Leave it empty to remove them from their group.` : `Group for ${displayOf(first || {})}. Leave it empty to remove the group.`,
      { title: 'Set group', okLabel: 'Save', type: 'text', label: 'Group name', placeholder: 'e.g. Main, Alts, Farming', value: ids.length === 1 ? first?.group || '' : '', suggestions: groupNames(), allowEmpty: true, maxLength: 32 },
    );
    if (value === null) return;
    try {
      for (const id of ids) await window.api.setGroup(Number(id), value.trim());
      await reloadAccounts();
    } catch (e) { toast(`Couldn't set the group: ${errText(e)}`, 'error'); }
  }

  // ---- bulk selection ----
  function updateBulkBar() {
    const valid = new Set(allAccounts.map((a) => String(a.userId)));
    [...selectedIds].forEach((id) => { if (!valid.has(id)) selectedIds.delete(id); });
    const n = selectedIds.size;
    bulkBar.hidden = !selectMode || n === 0;
    $('bulkCount').textContent = `${n} selected`;
    const allFav = n > 0 && [...selectedIds].every((id) => allAccounts.find((a) => String(a.userId) === id)?.favorite);
    $('bulkFavoriteBtn').lastElementChild.textContent = allFav ? 'Unfavourite' : 'Favourite';
  }

  function setSelectMode(on) {
    selectMode = on;
    selectModeBtn.classList.toggle('active', on);
    selectModeBtn.setAttribute('aria-pressed', on);
    if (!on) selectedIds.clear();
    renderList();
  }
  selectModeBtn.addEventListener('click', () => setSelectMode(!selectMode));
  $('bulkCancelBtn').addEventListener('click', () => setSelectMode(false));

  $('bulkLaunchBtn').addEventListener('click', async () => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    await launchMany(ids);
  });

  async function launchMany(ids) {
    if (ids.length > 1 && window.rexio.prefs.confirmLaunchAll) {
      const note = platformIsLinux ? '\n\nSober only runs one account at a time on Linux, so each launch happens in turn.' : '';
      const ok = await confirmDialog(`Launch ${ids.length} accounts one after another?${note}`, { title: 'Launch accounts', okLabel: 'Launch all', danger: false });
      if (!ok) return;
    }
    const delay = Math.max(1, Number(window.rexio.prefs.bulkLaunchDelaySec) || 2) * 1000;
    const failures = [];
    const btn = $('bulkLaunchBtn');
    await withBusy(btn, 'Launching…', async () => {
      for (let i = 0; i < ids.length; i++) {
        btn.lastElementChild.textContent = `Launching ${i + 1}/${ids.length}…`;
        try {
          const r = await window.api.launch(Number(ids[i]));
          if (!r.ok) failures.push(`${nameOf(ids[i])}: ${r.error}`);
        } catch (e) { failures.push(`${nameOf(ids[i])}: ${errText(e)}`); }
        if (i < ids.length - 1) await new Promise((r) => setTimeout(r, delay));
      }
    });
    if (failures.length) toast(`Launched ${ids.length - failures.length}/${ids.length}. ${failures.slice(0, 3).join(' · ')}`, 'error');
    else toast(`Launched ${plural(ids.length, 'account')}.`, 'success');
    reloadAccounts();
  }

  $('bulkFavoriteBtn').addEventListener('click', async () => {
    const ids = [...selectedIds];
    const allFav = ids.every((id) => allAccounts.find((a) => String(a.userId) === id)?.favorite);
    try {
      for (const id of ids) await window.api.setFavorite(Number(id), !allFav);
      await reloadAccounts();
    } catch (e) { toast(`Couldn't update favourites: ${errText(e)}`, 'error'); }
  });
  $('bulkGroupBtn').addEventListener('click', () => { const ids = [...selectedIds]; if (ids.length) setGroupFor(ids); });

  $('bulkDeleteBtn').addEventListener('click', async () => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    const names = ids.slice(0, 5).map(nameOf).join(', ') + (ids.length > 5 ? `, +${ids.length - 5} more` : '');
    const wipesAll = ids.length === allAccounts.length;
    const ok = await confirmDialog(`Remove ${ids.length} account(s): ${names}?${wipesAll ? ' This removes every account you have.' : ''} You'll need to log in again to re-add them.`, { title: 'Remove accounts' });
    if (!ok) return;
    let failed = 0;
    for (const id of ids) {
      try { allAccounts = await window.api.delete(Number(id)); } catch { failed += 1; }
    }
    setSelectMode(false);
    toast(failed ? `Removed ${ids.length - failed}, ${failed} failed.` : `Removed ${ids.length} account(s).`, failed ? 'error' : 'success');
    reloadAccounts();
  });

  // ---- add account ----
  async function addAccount() {
    await withBusy(addBtn, 'Waiting for login…', async () => {
      try {
        const r = await window.api.add();
        if (r.ok) { toast(`Added ${r.username}.`, 'success'); allAccounts = r.accounts; renderList(); }
        else if (!r.canceled) toast(r.error || "Couldn't add the account.", 'error');
      } catch (e) {
        toast(errText(e), 'error');
      }
    });
    reloadAccounts();
  }
  addBtn.addEventListener('click', addAccount);
  $('emptyAddBtn').addEventListener('click', () => addBtn.click());
  $('expiredBannerBtn').addEventListener('click', () => { const id = $('expiredBannerBtn').dataset.userId; if (id) relogin(id); });

  // ---- first-run client check ----
  async function checkInstall() {
    try {
      platformIsLinux = (await window.api.getPlatform()) !== 'win32';
      const result = await window.api.checkClientInstalled();
      if (result.installed) { $('installBanner').hidden = true; return; }
      $('installBannerText').textContent = result.message;
      $('installBannerBtn').textContent = result.actionLabel;
      $('installBannerBtn').onclick = () => window.api.openExternal(result.actionUrl);
      $('installBanner').hidden = false;
    } catch { $('installBanner').hidden = true; }
  }

  // ---- drag to reorder (pointer events; native HTML5 DnD is unreliable in Electron on Linux) ----
  let commitTimer = null;
  function commitOrder() {
    clearTimeout(commitTimer);
    commitTimer = setTimeout(async () => {
      const ids = [...list.querySelectorAll('.account-card')].map((el) => Number(el.dataset.userId));
      try { allAccounts = await window.api.reorder(ids); } catch (e) { toast(`Couldn't save the new order: ${errText(e)}`, 'error'); }
      renderList();
    }, 250);
  }

  function onHandleKey(e, li) {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const sib = e.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling;
    if (!sib || !sib.classList.contains('account-card')) return;
    if (e.key === 'ArrowUp') list.insertBefore(li, sib); else list.insertBefore(sib, li);
    li.querySelector('.drag-handle')?.focus();
    commitOrder();
  }

  list.addEventListener('pointerdown', (e) => {
    const handleEl = e.target.closest('.drag-handle');
    if (!handleEl || handleEl.disabled || e.button !== 0) return;
    const card = handleEl.closest('.account-card');
    dragState = { card, moved: false };
    card.classList.add('dragging-active');
    handleEl.setPointerCapture(e.pointerId);
  });

  list.addEventListener('pointermove', (e) => {
    if (!dragState) return;
    const under = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.classList?.contains('account-card') && el !== dragState.card);
    if (!under) return;
    const kids = [...list.querySelectorAll('.account-card')];
    const from = kids.indexOf(dragState.card);
    const to = kids.indexOf(under);
    if (from < 0 || to < 0) return;
    list.insertBefore(dragState.card, from < to ? under.nextSibling : under);
    dragState.moved = true;
  });

  function endDrag() {
    if (!dragState) return;
    dragState.card.classList.remove('dragging-active');
    const moved = dragState.moved;
    dragState = null;
    if (moved) commitOrder();
    if (pendingUpdate && !moved) { const u = pendingUpdate; pendingUpdate = null; applyUpdate(u); }
    else if (pendingUpdate) { setTimeout(() => { if (pendingUpdate) { const u = pendingUpdate; pendingUpdate = null; applyUpdate(u); } }, 600); }
  }
  list.addEventListener('pointerup', endDrag);
  list.addEventListener('pointercancel', endDrag);

  // ---- native-menu events ----
  window.api.onMenuAddAccount(() => { window.rexio.goto('accounts'); addBtn.click(); });
  window.api.onMenuRefresh(() => refreshBtn.click());
  window.api.onMenuViewMode((mode) => setViewMode(mode));

  // refresh "x ago" labels and robux visibility without a network round-trip
  setInterval(() => { if (!window.ui.hasOpenModal() && !dragState) renderList(); }, 60000);
  document.addEventListener('rexio:prefs', (e) => { if (e.detail.key === 'showRobux') renderStats(); });

  // ---- public surface for the palette / games page ----
  window.rexio.accounts = {
    list: () => allAccounts,
    reload: reloadAccounts,
    launch: launchAccount,
    relogin,
    add: () => addBtn.click(),
    refresh: () => refreshBtn.click(),
    setViewMode,
    nameOf,
  };
  window.rexio.views.accounts = { show: reloadAccounts };

  document.addEventListener('rexio:ready', () => { checkInstall(); reloadAccounts(); });
})();
