// Stats page: launches over time, top accounts and games, Robux history.
(function () {
  const { h, toast, confirmDialog, errText, clear, plural } = window.ui;
  const $ = (id) => document.getElementById(id);
  const SVG = 'http://www.w3.org/2000/svg';

  const shortDay = (d) => { const [y, m, day] = d.split('-').map(Number); return new Date(y, m - 1, day).toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  const accountName = (id) => { const a = window.rexio.accounts.list().find((x) => x.userId === id); return a ? a.displayName || a.username : 'Removed account'; };

  function svg(tag, attrs, ...kids) {
    const el = document.createElementNS(SVG, tag);
    Object.entries(attrs || {}).forEach(([k, v]) => el.setAttribute(k, String(v)));
    kids.forEach((k) => el.append(k));
    return el;
  }

  function renderBars(perDay) {
    const box = $('launchChart');
    clear(box);
    const max = Math.max(1, ...perDay.map((p) => p.n));
    perDay.forEach((p) => {
      const bar = h('div', { class: `bar${p.n ? '' : ' zero'}`, title: `${shortDay(p.d)}: ${plural(p.n, 'launch', 'launches')}` });
      bar.style.height = p.n ? `${Math.max(6, (p.n / max) * 100)}%` : '4px';
      box.append(bar);
    });
    $('axisStart').textContent = shortDay(perDay[0].d);
    $('axisMid').textContent = shortDay(perDay[Math.floor(perDay.length / 2)].d);
    $('axisEnd').textContent = 'Today';
  }

  function renderRank(boxId, rows, labelOf, empty) {
    const box = $(boxId);
    clear(box);
    if (!rows.length) { box.append(h('div', { class: 'stats-empty', text: empty })); return; }
    const max = Math.max(...rows.map((r) => r.n));
    rows.forEach((r) => {
      const fill = h('div', { class: 'rank-fill' });
      fill.style.width = `${Math.max(4, (r.n / max) * 100)}%`;
      box.append(h('div', { class: 'rank-row' },
        h('span', { class: 'rank-name', title: labelOf(r), text: labelOf(r) }), h('div', { class: 'rank-track' }, fill), h('span', { class: 'rank-n', text: r.n.toLocaleString() })));
    });
  }

  function renderRobux(robux) {
    const chart = $('robuxChart');
    const list = $('robuxList');
    clear(chart); clear(list);
    const showRobux = window.rexio.prefs.showRobux;
    $('robuxEmpty').hidden = true;
    if (!showRobux || !robux.total.length) {
      $('robuxEmpty').hidden = false;
      $('robuxEmpty').textContent = showRobux
        ? 'No Robux history yet. Rexio records one balance per account per day, so this fills in over the next few days.'
        : 'Robux tracking is off. Turn on “Show Robux balance” in Settings to start recording it.';
      return;
    }
    const pts = robux.total;
    const W = 600; const H = 160; const padL = 8; const padR = 8; const padT = 12; const padB = 22;
    const lo = Math.min(...pts.map((p) => p.v)); const hi = Math.max(...pts.map((p) => p.v));
    const span = Math.max(1, hi - lo);
    const x = (i) => padL + (pts.length === 1 ? (W - padL - padR) / 2 : (i / (pts.length - 1)) * (W - padL - padR));
    const y = (v) => padT + (1 - (v - lo) / span) * (H - padT - padB);
    const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
    const el = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
    [0, 0.5, 1].forEach((t) => el.append(svg('line', { class: 'grid', x1: padL, x2: W - padR, y1: padT + t * (H - padT - padB), y2: padT + t * (H - padT - padB) })));
    if (pts.length > 1) el.append(svg('polygon', { class: 'area', points: `${x(0)},${H - padB} ${line} ${x(pts.length - 1)},${H - padB}` }));
    el.append(svg('polyline', { class: 'line', points: line }));
    pts.forEach((p, i) => { const dot = svg('circle', { class: 'dot', cx: x(i), cy: y(p.v), r: 3.5 }); dot.append(svg('title', {}, document.createTextNode(`${shortDay(p.d)}: ${p.v.toLocaleString()} R$`))); el.append(dot); });
    const t1 = svg('text', { x: padL, y: H - 4 }, document.createTextNode(shortDay(pts[0].d)));
    const t2 = svg('text', { x: W - padR, y: H - 4, 'text-anchor': 'end' }, document.createTextNode(shortDay(pts[pts.length - 1].d)));
    el.append(t1, t2);
    chart.append(el);

    const first = pts[0].v; const last = pts[pts.length - 1].v;
    const diff = last - first;
    $('robuxSub').textContent = `${last.toLocaleString()} R$ total${pts.length > 1 ? ` · ${diff >= 0 ? '+' : ''}${diff.toLocaleString()} since ${shortDay(pts[0].d)}` : ''}`;

    const rows = [...robux.latest].sort((a, b) => b.v - a.v).slice(0, 10);
    const max = Math.max(1, ...rows.map((r) => r.v));
    rows.forEach((r) => {
      const fill = h('div', { class: 'rank-fill' });
      fill.style.width = `${Math.max(3, (r.v / max) * 100)}%`;
      const delta = r.v - r.first;
      list.append(h('div', { class: 'rank-row' },
        h('span', { class: 'rank-name', text: accountName(r.userId) }), h('div', { class: 'rank-track' }, fill),
        h('span', { class: 'rank-n', title: delta ? `${delta > 0 ? '+' : ''}${delta.toLocaleString()} since ${shortDay(r.since)}` : '', text: `${r.v.toLocaleString()} R$` })));
    });
  }

  async function load() {
    let s;
    try { s = await window.api.getStats(); } catch (e) { toast(`Couldn't load stats: ${errText(e)}`, 'error'); return; }
    const l = s.launches;
    $('sLaunches').textContent = l.total.toLocaleString();
    $('sWeek').textContent = l.last7.toLocaleString();
    $('sSuccess').textContent = l.total ? `${Math.round(((l.total - l.failed) / l.total) * 100)}%` : '–';
    $('sGames').textContent = String(window.rexio.games ? window.rexio.games.list().length : 0);
    $('statsSub').textContent = l.total ? `${plural(l.total, 'launch', 'launches')} recorded · kept on this computer only` : 'How you use Rexio, kept on this computer. Stats start filling in as you launch.';
    $('launchChartSub').textContent = `${plural(l.last30, 'launch', 'launches')} in the last 30 days`;
    renderBars(s.perDay);
    renderRank('topAccounts', s.accounts, (r) => accountName(r.userId), 'No launches yet.');
    renderRank('topGames', s.games, (r) => r.name, 'Launch an account into a game to see it here.');
    renderRobux(s.robux);
  }

  $('statsResetBtn').addEventListener('click', async () => {
    if (!(await confirmDialog('Reset all statistics? Launch counts and the Robux history start over. Your accounts, games and activity log are not touched.', { title: 'Reset stats', okLabel: 'Reset' }))) return;
    try { await window.api.resetStats(); await load(); toast('Stats reset.', 'success'); } catch (e) { toast(`Couldn't reset: ${errText(e)}`, 'error'); }
  });

  window.rexio.views.stats = { show: load };
})();
