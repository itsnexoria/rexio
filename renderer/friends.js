// Friends page: which of your accounts are friends with each other, and who is online.
(function () {
  const { h, icon, toast, errText, clear, menu, plural, timeAgo } = window.ui;
  const $ = (id) => document.getElementById(id);

  const STALE_MS = 5 * 60 * 1000;
  const PAGE = 60;

  let data = null;
  let loadedAt = 0;
  let loading = false;
  let filter = 'all';          // 'all' | 'online' | 'game'
  let shownLimit = PAGE;
  let retryWhenClear = false;   // some lists failed on a rate limit: reload when it lifts

  const accounts = () => window.rexio.accounts.list();
  const accountById = (id) => accounts().find((a) => a.userId === id);
  const nameOf = (id) => { const a = accountById(id); return a ? a.displayName || a.username : `User ${id}`; };
  const type = (f) => f.presence?.userPresenceType;
  const isOnline = (f) => [1, 2, 3].includes(type(f));
  const isInGame = (f) => [2, 3].includes(type(f));

  function setEmpty(title, text) {
    $('friendsEmptyTitle').textContent = title;
    $('friendsEmptyText').textContent = text;
    $('friendsEmpty').hidden = false;
  }

  function renderAccounts() {
    const box = $('friendsAccounts');
    clear(box);
    const list = accounts();
    $('friendsAccountsCard').hidden = list.length === 0 || !data;
    if (!data) return;
    const summary = new Map(data.accounts.map((s) => [s.userId, s]));
    const errs = new Map(data.errors.filter((e) => e.userId).map((e) => [e.userId, e.error]));
    const skipped = new Set(data.skipped);
    const linkCount = data.links.length;
    $('friendsAccountsSub').textContent = linkCount
      ? `${plural(linkCount, 'friendship')} between your own accounts.`
      : list.length > 1 ? 'None of your accounts are friends with each other.' : 'Add more accounts to see how they connect.';

    list.forEach((a) => {
      const s = summary.get(a.userId);
      const partners = data.links
        .filter((l) => l.a === a.userId || l.b === a.userId)
        .map((l) => (l.a === a.userId ? l.b : l.a));
      let meta = s && s.friendCount !== null ? plural(s.friendCount, 'friend') : 'Not loaded';
      let problem = false;
      if (skipped.has(a.userId)) { meta = 'Needs a login'; problem = true; }
      else if (errs.has(a.userId)) { meta = "Couldn't load"; problem = true; }
      const links = h('div', { class: 'acct-links' });
      if (partners.length) {
        links.append(h('span', { text: 'Friends with' }));
        partners.forEach((id) => links.append(h('span', { class: 'tag-chip' }, icon('link'), nameOf(id))));
      } else if (!problem) links.append(h('span', { text: 'No friendships with your other accounts' }));
      else if (errs.has(a.userId)) links.append(h('span', { text: errs.get(a.userId) }));
      box.append(h('div', { class: `acct-row${problem ? ' problem' : ''}` },
        h('span', { class: 'acct-name', text: a.displayName || a.username }), h('span', { class: 'acct-meta', text: meta }), links));
    });
  }

  function pickAccount(anchor, f) {
    const usable = accounts().filter((a) => a.cookieValid !== false);
    const items = [{ header: `Launch into ${f.presence.lastLocation || 'their game'} as…` }];
    usable.forEach((a) => items.push({
      label: `${a.favorite ? '★ ' : ''}${a.displayName || a.username}`, icon: 'user',
      onSelect: () => window.rexio.accounts.launch(a.userId, { placeId: f.presence.placeId }),
    }));
    if (!usable.length) items.push({ label: 'All sessions expired — log in again', icon: 'alert', disabled: true });
    menu(anchor, items);
  }

  function makeRow(f) {
    const display = f.displayName || f.name;
    const avatar = h('div', { class: 'avatar' }, h('span', { class: 'avatar-initial', text: (display || '?').trim().charAt(0).toUpperCase() || '?' }));
    if (f.avatarUrl) {
      const img = h('img', { class: 'avatar-img', alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
      img.addEventListener('error', () => img.remove());
      img.src = f.avatarUrl;
      avatar.append(img);
    }
    const cls = isInGame(f) ? 'ingame' : isOnline(f) ? 'online' : 'offline';
    const wrap = h('div', { class: `avatar-wrap ${cls === 'offline' ? '' : cls}` }, avatar, f.presence ? h('span', { class: `presence-dot ${cls}` }) : null);
    const statusText = !f.presence ? '' : isInGame(f) ? (f.presence.lastLocation || (type(f) === 3 ? 'In Studio' : 'In game')) : isOnline(f) ? 'Online' : 'Offline';

    const total = accounts().filter((a) => a.cookieValid !== false).length;
    const via = f.via.length > 1 && f.via.length === total ? [h('span', { class: 'tag-chip muted', text: 'All your accounts' })]
      : f.via.map((id) => h('span', { class: 'tag-chip muted', text: nameOf(id) }));
    const sub = h('div', { class: 'friend-sub' }, h('span', { text: `@${f.name}` }), ...via);

    const actions = h('div', { class: 'account-actions' });
    // Joining their exact server only works for accounts that are friends with them.
    const joinable = f.via.map((id) => accountById(id)).filter((a) => a && a.cookieValid !== false);
    if (isInGame(f) && joinable.length) {
      const join = h('button', { class: 'btn btn-primary btn-sm', type: 'button', title: `Join ${display}'s server` }, icon('zap'), h('span', { text: 'Join server' }));
      join.addEventListener('click', () => menu(join, [
        { header: `Join ${display}'s server as…` },
        ...joinable.map((a) => ({
          label: `${a.favorite ? '★ ' : ''}${a.displayName || a.username}`, icon: 'user',
          onSelect: () => window.rexio.accounts.launch(a.userId, { followUserId: f.userId, followName: display }),
        })),
      ]));
      actions.append(join);
    }
    if (isInGame(f) && f.presence.placeId) {
      const game = h('button', { class: 'icon-btn', type: 'button', title: 'Launch any account into their game (a different server)', 'aria-label': `Launch an account into ${display}'s game` }, icon('play'));
      game.addEventListener('click', () => pickAccount(game, f));
      actions.append(game);
    }
    const open = h('button', { class: 'icon-btn', type: 'button', title: 'Open profile on roblox.com', 'aria-label': `Open ${display}'s profile` }, icon('external'));
    open.addEventListener('click', () => window.api.openExternal(`https://www.roblox.com/users/${f.userId}/profile`));
    actions.append(open);

    return h('div', { class: 'friend-row' }, wrap,
      h('div', { class: 'friend-main' }, h('div', { class: 'friend-name', title: display, text: display }), sub),
      h('span', { class: `friend-status ${cls}`, title: statusText, text: statusText }), actions);
  }

  function render() {
    const list = $('friendList');
    clear(list);
    $('friendsEmpty').hidden = true;
    $('friendsLoading').hidden = !loading || Boolean(data);
    $('friendMoreBtn').hidden = true;
    $('friendCapNote').hidden = true;
    $('friendsToolbar').hidden = true;
    $('friendsBanner').hidden = true;
    $('friendsAccountsCard').hidden = true;

    if (!accounts().length) { setEmpty('Add an account first', 'Friends are read from your saved accounts. Add one on the Accounts page.'); $('friendsSub').textContent = 'See who your accounts are friends with and who is online.'; return; }
    if (!data) { if (!loading) setEmpty('Nothing loaded yet', 'Press the reload button to fetch your friends.'); return; }

    renderAccounts();
    const problems = data.errors.filter((e) => !e.userId);
    const skipped = data.skipped.length;
    const msgs = [];
    if (skipped) msgs.push(`${plural(skipped, 'account')} skipped because the session expired.`);
    problems.filter((e) => e.kind !== 'ratelimit').forEach((e) => msgs.push(e.error));
    const acctErrs = data.errors.filter((e) => e.userId);
    retryWhenClear = data.errors.some((e) => e.kind === 'ratelimit');
    if (retryWhenClear) {
      msgs.push('Roblox is rate-limiting requests, so some friend lists are missing. Rexio will reload them automatically when the limit lifts.');
    } else if (acctErrs.length) {
      const reasons = [...new Set(acctErrs.map((e) => e.error))].slice(0, 2).join(' · ');
      msgs.push(`Couldn't load friends for ${plural(acctErrs.length, 'account')}: ${reasons}`);
    }
    $('friendsBanner').hidden = msgs.length === 0;
    $('friendsBannerText').textContent = msgs.join(' ');

    const online = data.friends.filter(isOnline).length;
    $('friendsSub').textContent = data.total
      ? `${plural(data.total, 'friend')} across your accounts · ${online} online · updated ${timeAgo(data.at)}`
      : 'See who your accounts are friends with and who is online.';

    if (!data.friends.length) {
      setEmpty(msgs.length ? 'Couldn’t load friends' : 'No friends yet', msgs.length ? 'See the note above. Fix it and reload.' : 'None of your accounts have friends outside your own accounts.');
      return;
    }
    $('friendsToolbar').hidden = false;

    const q = $('friendSearch').value.trim().toLowerCase();
    const matches = data.friends.filter((f) => {
      if (filter === 'online' && !isOnline(f)) return false;
      if (filter === 'game' && !isInGame(f)) return false;
      return !q || `${f.name} ${f.displayName}`.toLowerCase().includes(q);
    });
    matches.slice(0, shownLimit).forEach((f) => list.append(makeRow(f)));
    if (!matches.length) setEmpty(filter === 'all' && !q ? 'No friends to show' : 'No matches', filter === 'game' ? 'Nobody is in a game right now.' : filter === 'online' ? 'Nobody is online right now.' : 'Try a different search.');
    $('friendMoreBtn').hidden = matches.length <= shownLimit;
    $('friendMoreBtn').textContent = `Show ${Math.min(PAGE, matches.length - shownLimit)} more`;
    if (data.total > data.friends.length) {
      $('friendCapNote').hidden = false;
      $('friendCapNote').textContent = `Showing the ${data.friends.length} friends shared by the most accounts (of ${data.total}).`;
    }
  }

  async function load(force) {
    if (loading) return;
    loading = true;
    $('friendsRefreshBtn').classList.add('spinning');
    render();
    try {
      const r = await window.api.getFriends(force === true);
      if (!r.ok) { toast(`Couldn't load friends: ${r.error}`, 'error'); } else { data = r; loadedAt = Date.now(); shownLimit = PAGE; }
    } catch (e) {
      toast(`Couldn't load friends: ${errText(e)}`, 'error');
    } finally {
      loading = false;
      $('friendsRefreshBtn').classList.remove('spinning');
      render();
    }
  }

  function setFilter(next) {
    filter = next;
    [['all', 'friendFilterAll'], ['online', 'friendFilterOnline'], ['game', 'friendFilterGame']].forEach(([k, id]) => {
      $(id).classList.toggle('active', k === next);
      $(id).setAttribute('aria-pressed', k === next);
    });
    shownLimit = PAGE;
    render();
  }
  $('friendFilterAll').addEventListener('click', () => setFilter('all'));
  $('friendFilterOnline').addEventListener('click', () => setFilter('online'));
  $('friendFilterGame').addEventListener('click', () => setFilter('game'));
  $('friendSearch').addEventListener('input', () => { shownLimit = PAGE; render(); });
  $('friendMoreBtn').addEventListener('click', () => { shownLimit += PAGE; render(); });
  $('friendsRefreshBtn').addEventListener('click', () => load(true));

  // The account list can change underneath us (add / remove / re-login): drop stale results.
  document.addEventListener('rexio:accounts', () => {
    if (!data) return;
    const ids = new Set(accounts().map((a) => a.userId));
    const known = new Set(data.accounts.map((s) => s.userId));
    if (ids.size !== known.size || [...ids].some((id) => !known.has(id))) { data = null; if (window.rexio.current === 'friends') load(true); }
  });

  document.addEventListener('rexio:ratelimit-clear', () => {
    if (retryWhenClear && window.rexio.current === 'friends' && !loading) { retryWhenClear = false; load(true); }
  });

  window.rexio.views.friends = { show: () => { if (!data || Date.now() - loadedAt > STALE_MS) load(false); else render(); } };
})();
