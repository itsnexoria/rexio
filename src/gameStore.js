// Saved games ("favourite places"): a small, validated list the user can launch
// any account into. Same crash-safety rules as the other stores.
const path = require('path');
const { writeJsonAtomic, readJsonFile, quarantineFile } = require('./atomicFile');
const notices = require('./notices');

const MAX_GAMES = 200;

class GameError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const isId = (n) => Number.isSafeInteger(n) && n > 0;
const cleanName = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) : '');

function salvage(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r) || !isId(r.placeId)) return null;
  return {
    placeId: r.placeId,
    name: cleanName(r.name) || `Place ${r.placeId}`,
    addedAt: Number.isFinite(r.addedAt) && r.addedAt >= 0 ? r.addedAt : 0,
    lastPlayed: Number.isFinite(r.lastPlayed) && r.lastPlayed >= 0 ? r.lastPlayed : null,
    plays: Number.isInteger(r.plays) && r.plays >= 0 ? Math.min(r.plays, 1e9) : 0,
  };
}

function createGameStore({ getDir, log = { error() {} } }) {
  const file = () => path.join(getDir(), 'games.json');
  let cache = null;

  function load() {
    if (cache) return cache;
    const r = readJsonFile(file());
    let list = [];
    if (r.status === 'corrupt' || (r.status === 'ok' && !Array.isArray(r.data))) {
      const moved = quarantineFile(file());
      log.error(`games.json unreadable; moved to ${moved}`);
      notices.push('error', 'Your saved games file was unreadable, so the list was reset (a copy was kept).');
    } else if (r.status === 'ok') {
      const seen = new Set();
      list = r.data.map(salvage).filter((g) => g && !seen.has(g.placeId) && seen.add(g.placeId)).slice(0, MAX_GAMES);
    }
    cache = list;
    return cache;
  }

  const save = (list) => { writeJsonAtomic(file(), list); cache = list; };
  const list = () => structuredClone(load());
  const has = (placeId) => load().some((g) => g.placeId === placeId);

  function add({ placeId, name }) {
    if (!isId(placeId)) throw new GameError('INVALID', 'That place id is invalid.');
    const cur = load();
    if (cur.some((g) => g.placeId === placeId)) throw new GameError('DUPLICATE', 'That game is already in your list.');
    if (cur.length >= MAX_GAMES) throw new GameError('LIMIT', `You can save at most ${MAX_GAMES} games.`);
    const game = { placeId, name: cleanName(name) || `Place ${placeId}`, addedAt: Date.now(), lastPlayed: null, plays: 0 };
    save([...cur, game]);
    return structuredClone(game);
  }

  function remove(placeId) {
    save(load().filter((g) => g.placeId !== placeId));
  }

  function rename(placeId, name) {
    const n = cleanName(name);
    if (!n) throw new GameError('INVALID', 'Give the game a name.');
    let found = false;
    save(load().map((g) => { if (g.placeId === placeId) { found = true; return { ...g, name: n }; } return g; }));
    return found;
  }

  function markPlayed(placeId, at = Date.now()) {
    let found = false;
    const next = load().map((g) => { if (g.placeId === placeId) { found = true; return { ...g, lastPlayed: at, plays: g.plays + 1 }; } return g; });
    if (found) save(next);
    return found;
  }

  return { list, add, remove, rename, markPlayed, has };
}

let shared = null;
function def() {
  if (!shared) {
    const { app } = require('electron');
    shared = createGameStore({ getDir: () => app.getPath('userData'), log: require('./logger') });
  }
  return shared;
}

module.exports = new Proxy({ createGameStore, GameError, MAX_GAMES }, {
  get(target, prop) { return prop in target ? target[prop] : def()[prop]; },
});
