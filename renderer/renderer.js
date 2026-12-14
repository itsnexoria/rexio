(function () {
  const { h, toast, confirmDialog, timeAgo, errText, withBusy, clear } = window.ui;

  const list = document.getElementById('list');
  const emptyState = document.getElementById('emptyState');
  const loadingState = document.getElementById('loadingState');
  const addBtn = document.getElementById('addBtn');
  const refreshBtn = document.getElementById('refreshBtn');
  const viewListBtn = document.getElementById('viewListBtn');
  const viewGridBtn = document.getElementById('viewGridBtn');
  const selectModeBtn = document.getElementById('selectModeBtn');
  const searchInput = document.getElementById('accountSearch');
  const installBanner = document.getElementById('installBanner');
  const installBannerText = document.getElementById('installBannerText');
  const installBannerBtn = document.getElementById('installBannerBtn');
  const refreshError = document.getElementById('refreshError');
  const refreshErrorText = document.getElementById('refreshErrorText');
  const bulkBar = document.getElementById('bulkBar');
  const bulkCount = document.getElementById('bulkCount');
  const bulkLaunchBtn = document.getElementById('bulkLaunchBtn');
  const bulkDeleteBtn = document.getElementById('bulkDeleteBtn');
  const bulkCancelBtn = document.getElementById('bulkCancelBtn');

  let allAccounts = [];
  let cachedMacros = [];
  let refreshing = false;
  let loaded = false;
  let selectMode = false;
  let platformIsLinux = true;
  let dragState = null;
  let pendingUpdate = null;
  const selectedIds = new Set();
  const cards = new Map(); // userId -> card controller (keyed, so updates never rebuild the list)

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

  // ---------------------------------------------------------------------
  // Account card
  // ---------------------------------------------------------------------

  function makeCard(acc0) {
    const card = { acc: acc0, busy: false, macroSig: null };
    const id = acc0.userId;

    const li = h('li', { class: 'account-card', dataset: { userId: id } });
    const lead = h('span', { class: 'lead' });
    const avatarInitial = h('span', { class: 'avatar-initial' });
    const avatar = h('div', { class: 'avatar' }, avatarInitial);
    const dot = h('span', { class: 'presence-dot', hidden: true });
    const name = h('span', { class: 'account-name-text' });
    const badge = h('span', { class: 'expired-badge', text: 'Session expired', hidden: true });
    const nameRow = h('div', { class: 'account-name' }, name, badge);
    const handle = h('div', { class: 'account-handle' });
    const lastLaunched = h('div', { class: 'last-launched' });
    const noteBtn = h('button', { class: 'account-note', type: 'button' });
    const autorun = h('select', { class: 'macro-autorun-select', title: 'Play this macro ~15s after launching' });
    const info = h('div', { class: 'account-info' }, nameRow, handle, lastLaunched, noteBtn, autorun);
    const joinBtn = h('button', { class: 'btn-join', type: 'button', hidden: true });
    const launchBtn = h('button', { class: 'btn-launch', type: 'button', text: 'Launch' });
    const reloginBtn = h('button', { class: 'btn-cancel', type: 'button', text: 'Log in again', hidden: true });
    const delBtn = h('button', { class: 'btn-delete', type: 'button', text: '✕' });
    const actions = h('div', { class: 'account-actions' }, joinBtn, reloginBtn, launchBtn, delBtn);
    li.append(lead, h('div', { class: 'avatar-wrap' }, avatar, dot), info, actions);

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

    autorun.addEventListener('change', async () => {
      try {
        await window.api.setLaunchMacro(id, autorun.value || null);
        card.acc.launchMacroId = autorun.value || null;
      } catch (e) {
        toast(`Couldn't save auto-run macro: ${errText(e)}`, 'error');
        autorun.value = card.acc.launchMacroId || '';
      }
    });

    noteBtn.addEventListener('click', () => {
      const input = h('input', { type: 'text', class: 'note-input', value: card.acc.note || '', placeholder: 'Add a note…', maxLength: 500, 'aria-label': `Note for ${card.acc.displayName}` });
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
    });

    async function runLaunch(options) {
      card.busy = true;
      card.update(card.acc);
      try {
        const r = await window.api.launch(id, options);
        if (!r.ok) {
          toast(`Couldn't launch ${card.acc.displayName}: ${r.error}`, 'error');
          if (r.kind === 'auth') window.api.refreshAccounts();
        }
      } catch (e) {
        toast(`Couldn't launch ${card.acc.displayName}: ${errText(e)}`, 'error');
      } finally {
        card.busy = false;
        await reloadAccounts();
      }
    }
    launchBtn.addEventListener('click', () => runLaunch());
    joinBtn.addEventListener('click', () => runLaunch({ joinLastGame: true }));
    reloginBtn.addEventListener('click', () => addBtn.click());

    delBtn.addEventListener('click', async () => {
      const a = card.acc;
      const last = allAccounts.length === 1;
      const ok = await confirmDialog(
        `Remove ${a.displayName} (@${a.username})? ${last ? "This is your last account. " : ''}You'll need to log in again to re-add it.`,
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
    });

    // ---- reconcile ----
    card.update = (acc) => {
      card.acc = acc;
      const display = acc.displayName || acc.username;
      const p = presenceInfo(acc.presence);
      const expired = acc.cookieValid === false;
      const isSelected = selectedIds.has(String(acc.userId));
      const filtering = Boolean(searchInput.value.trim());

      li.classList.toggle('selected', selectMode && isSelected);
      li.classList.toggle('expired', expired);
      li.classList.toggle('busy', card.busy);

      // leading control: reorder handle, or selection checkbox
      clear(lead);
      if (selectMode) {
        lead.append(h('button', {
          class: `select-checkbox ${isSelected ? 'checked' : ''}`, type: 'button', role: 'checkbox',
          aria: { checked: isSelected, label: `Select ${display}` }, text: '✓', onclick: (e) => { e.stopPropagation(); toggleSelected(); },
        }));
      } else {
        lead.append(h('button', {
          class: 'drag-handle', type: 'button', text: '⠿', disabled: filtering,
          title: filtering ? 'Clear the search to reorder' : 'Drag to reorder (or use Alt+↑ / Alt+↓)',
          aria: { label: `Reorder ${display}` },
          onkeydown: (e) => onHandleKey(e, li),
        }));
      }

      name.textContent = display;
      name.title = display;
      badge.hidden = !expired;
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
      if (p) { dot.className = `presence-dot ${p.cls}`; dot.title = p.label; dot.setAttribute('role', 'img'); dot.setAttribute('aria-label', p.label); }

      clear(handle);
      handle.append(h('span', { class: 'handle-user', text: `@${acc.username}`, title: `@${acc.username}` }));
      if (p) handle.append(' · ', h('span', { class: 'handle-presence', text: p.label, title: p.label }));
      else handle.append(' · ', h('span', { class: 'muted', text: refreshing ? 'Loading…' : 'Status unavailable' }));
      if (typeof acc.robux === 'number') handle.append(' · ', h('span', { text: `${acc.robux.toLocaleString()} R$` }));

      const ago = timeAgo(acc.lastLaunched);
      lastLaunched.textContent = ago ? `Last launched ${ago}` : '';
      lastLaunched.hidden = !ago;

      noteBtn.textContent = acc.note || 'Add a note…';
      noteBtn.classList.toggle('placeholder', !acc.note);
      noteBtn.title = acc.note ? `${acc.note} (click to edit)` : 'Add a note';
      noteBtn.setAttribute('aria-label', acc.note ? `Note: ${acc.note}. Edit note` : `Add a note for ${display}`);

      // auto-run macro select (rebuilt only when the macro list changed)
      const sig = cachedMacros.map((m) => `${m.id}:${m.name}`).join('|');
      if (card.macroSig !== sig) {
        card.macroSig = sig;
        clear(autorun);
        autorun.append(h('option', { value: '', text: 'No auto-run macro' }));
        cachedMacros.forEach((m) => autorun.append(h('option', { value: m.id, text: `▶ ${m.name}` })));
      }
      autorun.value = acc.launchMacroId && cachedMacros.some((m) => m.id === acc.launchMacroId) ? acc.launchMacroId : '';
      autorun.setAttribute('aria-label', `Auto-run macro for ${display}`);
      autorun.hidden = selectMode;

      const showJoin = Boolean(acc.lastPlaceName) && !expired;
      joinBtn.hidden = !showJoin;
      if (showJoin) { joinBtn.textContent = `▶ ${acc.lastPlaceName}`; joinBtn.title = `Join ${acc.lastPlaceName}`; joinBtn.setAttribute('aria-label', `Join ${acc.lastPlaceName} as ${display}`); }
      reloginBtn.hidden = !expired;
      launchBtn.hidden = expired;
      launchBtn.textContent = card.busy ? 'Launching…' : 'Launch';
      launchBtn.setAttribute('aria-label', `Launch Roblox as ${display}`);
      [launchBtn, joinBtn, delBtn].forEach((b) => { b.disabled = card.busy; });
      delBtn.title = 'Remove account';
      delBtn.setAttribute('aria-label', `Remove ${display}`);
      actions.hidden = selectMode;
    };

    card.li = li;
    card.update(acc0);
    return card;
  }

  function renderList() {
    const q = searchInput.value.trim().toLowerCase();
    const shown = q
      ? allAccounts.filter((a) => a.username.toLowerCase().includes(q) || (a.displayName || '').toLowerCase().includes(q))
      : allAccounts;

    searchInput.hidden = allAccounts.length <= 5 && !q;
    loadingState.hidden = loaded;
    emptyState.hidden = !loaded || allAccounts.length > 0;
    list.classList.toggle('select-mode', selectMode);
    list.querySelectorAll('.no-results').forEach((n) => n.remove());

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
    for (const [id, c] of cards) if (!shownIds.has(id)) c.li.remove(); // filtered out (kept for reuse)

    if (loaded && allAccounts.length > 0 && shown.length === 0) {
      list.append(h('li', { class: 'no-results' },
        h('span', { text: 'No accounts match your search. ' }),
        h('button', { class: 'btn-cancel small', type: 'button', text: 'Clear search', onclick: () => { searchInput.value = ''; renderList(); searchInput.focus(); } })));
    }
    updateBulkBar();
  }

  async function reloadAccounts() {
    try {
      const [res, macros] = await Promise.all([window.api.list(), window.api.listMacros()]);
      allAccounts = res.accounts;
      refreshing = res.refreshing;
      cachedMacros = macros;
      loaded = true;
      renderList();
      refreshBtn.classList.toggle('spinning', refreshing);
    } catch (e) {
      loaded = true;
      renderList();
      toast(`Couldn't load accounts: ${errText(e)}`, 'error');
    }
  }
  window.rexioReloadAccounts = reloadAccounts;

  searchInput.addEventListener('input', renderList);

  refreshBtn.addEventListener('click', () => {
    refreshing = true;
    refreshBtn.classList.add('spinning');
    renderList();
    window.api.refreshAccounts().catch((e) => toast(errText(e), 'error'));
    setTimeout(() => { if (refreshing) { refreshing = false; refreshBtn.classList.remove('spinning'); renderList(); } }, 20000);
  });
  document.getElementById('refreshErrorRetry').addEventListener('click', () => refreshBtn.click());

  window.api.onAccountsUpdate(({ accounts, refreshing: r, error }) => {
    if (dragState) { pendingUpdate = { accounts, refreshing: r, error }; return; }
    applyUpdate({ accounts, refreshing: r, error });
  });

  function applyUpdate({ accounts, refreshing: r, error }) {
    allAccounts = accounts;
    refreshing = r;
    loaded = true;
    refreshBtn.classList.toggle('spinning', r);
    refreshErrorText.textContent = error ? `Some account info couldn't be refreshed: ${error}` : '';
    refreshError.hidden = !error;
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

  // ---- bulk selection ----
  function updateBulkBar() {
    const valid = new Set(allAccounts.map((a) => String(a.userId)));
    [...selectedIds].forEach((id) => { if (!valid.has(id)) selectedIds.delete(id); });
    const n = selectedIds.size;
    bulkBar.hidden = !selectMode || n === 0;
    bulkCount.textContent = `${n} selected`;
  }

  function setSelectMode(on) {
    selectMode = on;
    selectModeBtn.classList.toggle('active', on);
    selectModeBtn.setAttribute('aria-pressed', on);
    if (!on) selectedIds.clear();
    renderList();
  }
  selectModeBtn.addEventListener('click', () => setSelectMode(!selectMode));
  bulkCancelBtn.addEventListener('click', () => setSelectMode(false));

  const nameOf = (id) => { const a = allAccounts.find((x) => String(x.userId) === String(id)); return a ? a.displayName || a.username : String(id); };

  bulkLaunchBtn.addEventListener('click', async () => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    if (platformIsLinux && ids.length > 1) toast('Sober only runs one account at a time — launching each in turn.');
    await withBusy(bulkLaunchBtn, 'Launching…', async () => {
      const failures = [];
      for (const id of ids) {
        try {
          const r = await window.api.launch(Number(id));
          if (!r.ok) failures.push(`${nameOf(id)}: ${r.error}`);
        } catch (e) { failures.push(`${nameOf(id)}: ${errText(e)}`); }
        await new Promise((r) => setTimeout(r, 1200));
      }
      if (failures.length) toast(`Launched ${ids.length - failures.length}/${ids.length}. ${failures.slice(0, 3).join(' · ')}`, 'error');
      else toast(`Launched ${ids.length} account(s).`, 'success');
    });
    reloadAccounts();
  });

  bulkDeleteBtn.addEventListener('click', async () => {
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
  addBtn.addEventListener('click', async () => {
    await withBusy(addBtn, 'Log in…', async () => {
      try {
        const r = await window.api.add();
        if (r.ok) { toast(`Added ${r.username}.`, 'success'); allAccounts = r.accounts; renderList(); }
        else if (!r.canceled) toast(r.error || "Couldn't add the account.", 'error');
      } catch (e) {
        toast(errText(e), 'error');
      }
    });
    reloadAccounts();
  });

  // ---- first-run client check ----
  async function checkInstall() {
    try {
      platformIsLinux = (await window.api.getPlatform()) !== 'win32';
      const result = await window.api.checkClientInstalled();
      if (result.installed) { installBanner.hidden = true; return; }
      installBannerText.textContent = result.message;
      installBannerBtn.textContent = result.actionLabel;
      installBannerBtn.onclick = () => window.api.openExternal(result.actionUrl);
      installBanner.hidden = false;
    } catch { installBanner.hidden = true; }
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

  // ---------------------------------------------------------------------
  // Menu bar (keyboard accessible)
  // ---------------------------------------------------------------------
  const menuItems = [...document.querySelectorAll('.menu-item')];
  const closeAllMenus = () => menuItems.forEach((m) => { m.classList.remove('open'); m.setAttribute('aria-expanded', 'false'); });

  menuItems.forEach((item) => {
    item.tabIndex = 0;
    item.setAttribute('role', 'menuitem');
    item.setAttribute('aria-haspopup', 'true');
    item.setAttribute('aria-expanded', 'false');
    const open = (focusFirst) => {
      closeAllMenus();
      item.classList.add('open');
      item.setAttribute('aria-expanded', 'true');
      if (focusFirst) item.querySelector('.menu-dropdown button')?.focus();
    };
    item.addEventListener('click', (e) => {
      if (e.target.closest('.menu-dropdown')) return;
      const was = item.classList.contains('open');
      closeAllMenus();
      if (!was) open(false);
    });
    item.addEventListener('keydown', (e) => {
      if (e.target !== item) return;
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); open(true); }
      if (e.key === 'ArrowRight') menuItems[(menuItems.indexOf(item) + 1) % menuItems.length].focus();
      if (e.key === 'ArrowLeft') menuItems[(menuItems.indexOf(item) - 1 + menuItems.length) % menuItems.length].focus();
    });
    item.querySelector('.menu-dropdown').addEventListener('keydown', (e) => {
      const btns = [...item.querySelectorAll('.menu-dropdown button')];
      const i = btns.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
      if (e.key === 'Escape') { e.preventDefault(); closeAllMenus(); item.focus(); }
    });
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.menu-item')) closeAllMenus(); });

  const menuActions = {
    about: async () => { const { version } = await window.api.showAbout(); toast(`Rexio v${version} — a Roblox account manager.`); },
    'check-updates': async () => {
      const r = await window.api.checkForUpdates();
      if (!r.ok) toast(r.error, 'error'); else toast(r.version ? `Update available: v${r.version}` : "You're up to date.", 'success');
    },
    'goto-settings': () => document.querySelector('.tab[data-view="app"]').click(),
    quit: () => window.api.quitApp(),
    'add-account': () => addBtn.click(),
    refresh: () => refreshBtn.click(),
    'view-list': () => setViewMode('list'),
    'view-grid': () => setViewMode('grid'),
    'zoom-in': () => window.api.zoomIn(),
    'zoom-out': () => window.api.zoomOut(),
    'zoom-reset': () => window.api.resetZoom(),
    fullscreen: () => window.api.toggleFullscreen(),
    minimize: () => window.api.minimizeWindow(),
    close: () => window.api.closeWindow(),
    'open-log': () => window.api.openLogFile(),
    github: () => window.api.openExternal('https://github.com/itsnexoria/rexio'),
    issue: () => window.api.openExternal('https://github.com/itsnexoria/rexio/issues'),
  };
  document.querySelectorAll('.menu-dropdown button').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeAllMenus();
      Promise.resolve(menuActions[btn.dataset.action]?.()).catch((e) => toast(errText(e), 'error'));
    });
  });

  window.api.onMenuAddAccount(() => addBtn.click());
  window.api.onMenuRefresh(() => refreshBtn.click());
  window.api.onMenuViewMode((mode) => setViewMode(mode));
  window.api.onMenuGotoSettings(() => document.querySelector('.tab[data-view="app"]').click());

  // ---------------------------------------------------------------------
  // Tabs
  // ---------------------------------------------------------------------
  const tabs = [...document.querySelectorAll('.tab')];
  const tabIndicator = document.querySelector('.tab-indicator');
  const moveIndicatorTo = (tab) => { tabIndicator.style.width = `${tab.offsetWidth}px`; tabIndicator.style.left = `${tab.offsetLeft}px`; };
  window.moveIndicatorTo = moveIndicatorTo;

  function selectTab(tab, { focus = false } = {}) {
    tabs.forEach((t) => { const on = t === tab; t.classList.toggle('active', on); t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; });
    document.querySelectorAll('.view').forEach((v) => { v.hidden = true; });
    moveIndicatorTo(tab);
    document.getElementById(`view-${tab.dataset.view}`).hidden = false;
    if (focus) tab.focus();
    const v = tab.dataset.view;
    if (v === 'accounts') reloadAccounts();
    if (v === 'macros' && window.initMacros) window.initMacros();
    if (v === 'platform' && window.initPlatformSettings) window.initPlatformSettings();
    if (v === 'app' && window.initAppSettings) window.initAppSettings();
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (e) => {
      let next = null;
      if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
      if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
      if (e.key === 'Home') next = tabs[0];
      if (e.key === 'End') next = tabs[tabs.length - 1];
      if (next) { e.preventDefault(); selectTab(next, { focus: true }); }
    });
  });
  window.addEventListener('resize', () => moveIndicatorTo(document.querySelector('.tab.active')));

  // ---------------------------------------------------------------------
  // Startup
  // ---------------------------------------------------------------------
  async function pollNotices() {
    try {
      const items = await window.api.drainNotices();
      items.forEach((n) => toast(n.message, n.level === 'error' ? 'error' : 'info', 12000));
    } catch { /* non-critical */ }
  }
  window.rexioPollNotices = pollNotices;

  async function init() {
    // Name the platform tab immediately so Windows never briefly shows "Sober Settings".
    try {
      const platform = await window.api.getPlatform();
      document.getElementById('tab-platform').textContent = platform === 'win32' ? 'Roblox Settings' : 'Sober Settings';
    } catch { /* keeps the neutral label */ }
    moveIndicatorTo(document.querySelector('.tab.active'));
    checkInstall();
    await reloadAccounts();
    pollNotices();
  }

  requestAnimationFrame(() => {
    const active = document.querySelector('.tab.active');
    tabIndicator.style.transition = 'none';
    moveIndicatorTo(active);
    requestAnimationFrame(() => { tabIndicator.style.transition = ''; });
  });
  init();
})();
