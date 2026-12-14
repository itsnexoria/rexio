// Long-lived usage statistics: launch counts per day / account / game and a daily Robux
// snapshot per account. Small, validated on load and independent of the 200-entry history log.
const path = require('path');
const { writeJsonAtomic, readJsonFile, quarantineFile } = require('./atomicFile');
const notices = require('./notices');

const MAX_DAYS = 400;
const MAX_ROBUX_POINTS = 180;
const MAX_GAMES = 100;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const count = (n) => (Number.isInteger(n) && n >= 0 ? Math.min(n, 1e9) : 0);
const isId = (n) => Number.isSafeInteger(n) && n > 0;
const idKey = (k) => { const n = Number(k); return /^\d{1,15}$/.test(String(k)) && isId(n) ? String(n) : null; };

function empty() { return { launches: { total: 0, failed: 0 }, byDay: {}, byAccount: {}, byGame: {}, robux: {} }; }

function salvage(raw) {
  const out = empty();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  out.launches.total = count(raw.launches?.total);
  out.launches.failed = count(raw.launches?.failed);
  Object.entries(raw.byDay && typeof raw.byDay === 'object' ? raw.byDay : {}).forEach(([d, n]) => { if (DAY_RE.test(d) && count(n)) out.byDay[d] = count(n); });
  Object.entries(raw.byAccount && typeof raw.byAccount === 'object' ? raw.byAccount : {}).forEach(([k, v]) => {
    const id = idKey(k);
    if (id && v && count(v.n)) out.byAccount[id] = { n: count(v.n), lastAt: Number.isFinite(v.lastAt) ? v.lastAt : 0 };
  });
  Object.entries(raw.byGame && typeof raw.byGame === 'object' ? raw.byGame : {}).forEach(([k, v]) => {
    const id = idKey(k);
    if (id && v && count(v.n)) out.byGame[id] = { n: count(v.n), name: typeof v.name === 'string' ? v.name.slice(0, 100) : '' };
  });
  Object.entries(raw.robux && typeof raw.robux === 'object' ? raw.robux : {}).forEach(([k, series]) => {
    const id = idKey(k);
    if (!id || !Array.isArray(series)) return;
    const pts = series.filter((p) => p && DAY_RE.test(p.d) && Number.isInteger(p.v) && p.v >= 0).map((p) => ({ d: p.d, v: p.v }));
    pts.sort((a, b) => a.d.localeCompare(b.d));
    if (pts.length) out.robux[id] = pts.slice(-MAX_ROBUX_POINTS);
  });
  return out;
}

function trim(data) {
  const days = Object.keys(data.byDay).sort();
  days.slice(0, Math.max(0, days.length - MAX_DAYS)).forEach((d) => { delete data.byDay[d]; });
  const games = Object.entries(data.byGame);
  if (games.length > MAX_GAMES) games.sort((a, b) => b[1].n - a[1].n).slice(MAX_GAMES).forEach(([k]) => { delete data.byGame[k]; });
}

function createStatsStore({ getDir, log = { error() {} } }) {
  const file = () => path.join(getDir(), 'stats.json');
  let cache = null;

  function load() {
    if (cache) return cache;
    const r = readJsonFile(file());
    if (r.status === 'corrupt') {
      const moved = quarantineFile(file());
      log.error(`stats.json unreadable; moved to ${moved}`);
      notices.push('error', 'Your statistics file was unreadable, so the stats were reset (a copy was kept).');
      cache = empty();
    } else cache = r.status === 'ok' ? salvage(r.data) : empty();
    return cache;
  }
  const save = () => writeJsonAtomic(file(), load());

  function recordLaunch({ userId, placeId, placeName, ok = true, at = Date.now() }) {
    const d = load();
    d.launches.total += 1;
    if (!ok) { d.launches.failed += 1; save(); return; }
    const day = dayKey(at);
    d.byDay[day] = (d.byDay[day] || 0) + 1;
    if (isId(userId)) { const a = d.byAccount[userId] || { n: 0, lastAt: 0 }; d.byAccount[userId] = { n: a.n + 1, lastAt: at }; }
    if (isId(placeId)) { const g = d.byGame[placeId] || { n: 0, name: '' }; d.byGame[placeId] = { n: g.n + 1, name: (typeof placeName === 'string' && placeName) || g.name }; }
    trim(d);
    save();
  }

  // One point per account per day (the latest value that day); writes only when something changed.
  function recordRobux(userId, robux, at = Date.now()) {
    if (!isId(userId) || !Number.isInteger(robux) || robux < 0) return false;
    const d = load();
    const day = dayKey(at);
    const series = d.robux[userId] || (d.robux[userId] = []);
    const last = series[series.length - 1];
    if (last && last.d === day) { if (last.v === robux) return false; last.v = robux; }
    else series.push({ d: day, v: robux });
    if (series.length > MAX_ROBUX_POINTS) series.splice(0, series.length - MAX_ROBUX_POINTS);
    save();
    return true;
  }

  function removeAccount(userId) {
    const d = load();
    const had = d.byAccount[userId] || d.robux[userId];
    delete d.byAccount[userId];
    delete d.robux[userId];
    if (had) save();
  }

  function reset() { cache = empty(); save(); }

  // Everything the Stats page draws, computed here so the renderer stays dumb.
  function summary(now = Date.now(), days = 30) {
    const d = load();
    const perDay = [];
    for (let i = days - 1; i >= 0; i--) { const k = dayKey(now - i * 86400000); perDay.push({ d: k, n: d.byDay[k] || 0 }); }
    const last7 = perDay.slice(-7).reduce((s, x) => s + x.n, 0);

    // Total Robux across accounts per day, carrying each account's last known value forward.
    const since = dayKey(now - 59 * 86400000);
    const allDays = [...new Set(Object.values(d.robux).flatMap((s) => s.map((p) => p.d)))].filter((x) => x >= since).sort();
    const total = allDays.map((day) => {
      let sum = 0;
      Object.values(d.robux).forEach((s) => { const prior = s.filter((p) => p.d <= day); if (prior.length) sum += prior[prior.length - 1].v; });
      return { d: day, v: sum };
    });
    const latest = Object.entries(d.robux).map(([id, s]) => ({ userId: Number(id), v: s[s.length - 1].v, first: s[0].v, since: s[0].d }));

    return {
      launches: { ...d.launches, last7, last30: perDay.reduce((s, x) => s + x.n, 0) },
      perDay,
      accounts: Object.entries(d.byAccount).map(([id, v]) => ({ userId: Number(id), n: v.n, lastAt: v.lastAt })).sort((a, b) => b.n - a.n).slice(0, 10),
      games: Object.entries(d.byGame).map(([id, v]) => ({ placeId: Number(id), name: v.name || `Place ${id}`, n: v.n })).sort((a, b) => b.n - a.n).slice(0, 10),
      robux: { total, latest },
    };
  }

  return { recordLaunch, recordRobux, removeAccount, reset, summary };
}

let shared = null;
function def() {
  if (!shared) {
    const { app } = require('electron');
    shared = createStatsStore({ getDir: () => app.getPath('userData'), log: require('./logger') });
  }
  return shared;
}

module.exports = new Proxy({ createStatsStore, dayKey }, { get(t, p) { return p in t ? t[p] : def()[p]; } });
