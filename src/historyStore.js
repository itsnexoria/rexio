// Recent launches, newest first. Holds only display data: never cookies or tickets.
const path = require('path');
const { writeJsonAtomic, readJsonFile, quarantineFile } = require('./atomicFile');
const notices = require('./notices');

const MAX_ENTRIES = 200;
const isId = (n) => Number.isSafeInteger(n) && n > 0;
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

function salvage(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r) || !isId(r.userId) || !Number.isFinite(r.at)) return null;
  return {
    at: r.at,
    userId: r.userId,
    username: text(r.username, 64),
    displayName: text(r.displayName, 64),
    placeId: isId(r.placeId) ? r.placeId : null,
    placeName: text(r.placeName, 100) || null,
    ok: r.ok !== false,
    error: r.ok === false ? text(r.error, 200) || null : null,
  };
}

function createHistoryStore({ getDir, log = { error() {} }, max = MAX_ENTRIES }) {
  const file = () => path.join(getDir(), 'history.json');
  let cache = null;

  function load() {
    if (cache) return cache;
    const r = readJsonFile(file());
    let list = [];
    if (r.status === 'corrupt' || (r.status === 'ok' && !Array.isArray(r.data))) {
      const moved = quarantineFile(file());
      log.error(`history.json unreadable; moved to ${moved}`);
      notices.push('error', 'Your launch history file was unreadable, so it was reset (a copy was kept).');
    } else if (r.status === 'ok') {
      list = r.data.map(salvage).filter(Boolean).slice(0, max);
    }
    cache = list;
    return cache;
  }

  function add(entry) {
    const clean = salvage({ ...entry, at: entry.at ?? Date.now() });
    if (!clean) return null;
    const next = [clean, ...load()].slice(0, max);
    writeJsonAtomic(file(), next);
    cache = next;
    return clean;
  }

  const list = (limit = max) => structuredClone(load().slice(0, Math.max(0, limit)));
  const clear = () => { writeJsonAtomic(file(), []); cache = []; };
  const removeAccount = (userId) => {
    const next = load().filter((e) => e.userId !== userId);
    if (next.length !== load().length) { writeJsonAtomic(file(), next); cache = next; }
  };

  return { add, list, clear, removeAccount };
}

let shared = null;
function def() {
  if (!shared) {
    const { app } = require('electron');
    shared = createHistoryStore({ getDir: () => app.getPath('userData'), log: require('./logger') });
  }
  return shared;
}

module.exports = new Proxy({ createHistoryStore, MAX_ENTRIES }, {
  get(target, prop) { return prop in target ? target[prop] : def()[prop]; },
});
