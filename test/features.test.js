const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { tmpDir, fakeSafeStorage, account, quietLog } = require('./helpers');
const { createAccountStore, validateAccountRecord, cleanGroup } = require('../src/accountStore');
const autoBackup = require('../src/autoBackup');
const { createGameStore } = require('../src/gameStore');
const { createHistoryStore } = require('../src/historyStore');
const { createAppSettings } = require('../src/appSettings');
const { parsePlaceInput } = require('../src/places');
const flags = require('../src/flags');
const { sanitize } = require('../src/windowState');
const args = require('../src/ipcArgs');

const mkStore = () => {
  const dir = tmpDir();
  return createAccountStore({ getDir: () => dir, safeStorage: fakeSafeStorage(), log: quietLog, getBackupsDir: () => path.join(dir, 'backups'), listBackupFiles: autoBackup.listBackups });
};

test('place input: ids, game URLs and share URLs resolve; foreign hosts do not', () => {
  assert.strictEqual(parsePlaceInput('920587237'), 920587237);
  assert.strictEqual(parsePlaceInput(' https://www.roblox.com/games/920587237/Adopt-Me '), 920587237);
  assert.strictEqual(parsePlaceInput('roblox.com/games/123'), 123);
  assert.strictEqual(parsePlaceInput('https://www.roblox.com/games/start?placeId=77'), 77);
  for (const bad of ['', 'abc', '0', '-5', 'https://evil.com/games/5', 'https://roblox.com.evil.com/games/5', 'javascript:alert(1)', null, {}]) assert.strictEqual(parsePlaceInput(bad), null, String(bad));
});

test('accounts keep a clean group and favourite flag through add, import and listing', () => {
  const store = mkStore();
  store.addAccount(account());
  assert.strictEqual(store.setGroup(1001, '  Main\n  team  '), true);
  store.setFavorite(1001, true);
  const [a] = store.listAccounts();
  assert.strictEqual(a.group, 'Main team');
  assert.strictEqual(a.favorite, true);
  store.addAccount(account({ displayName: 'Renamed' })); // re-login must not wipe them
  assert.strictEqual(store.listAccounts()[0].group, 'Main team');
  assert.strictEqual(cleanGroup('x'.repeat(100)).length, 32);
  assert.strictEqual(validateAccountRecord({ ...account(), group: 5, favorite: 'yes' }).record.favorite, false);
  assert.throws(() => store.setGroup(1001, 5));
  const { records } = store.exportAll();
  assert.strictEqual(records[0].group, 'Main team');
  const other = mkStore();
  other.importAll(records);
  assert.strictEqual(other.listAccounts()[0].favorite, true);
});

test('game store: add, dedupe, rename, play counts, persistence and corruption recovery', () => {
  const dir = tmpDir();
  const mk = () => createGameStore({ getDir: () => dir, log: quietLog });
  const g = mk();
  g.add({ placeId: 5, name: ' Blox\nFruits ' });
  assert.throws(() => g.add({ placeId: 5, name: 'dup' }), /already/);
  assert.throws(() => g.add({ placeId: -1, name: 'x' }));
  assert.strictEqual(g.rename(5, 'Fruits'), true);
  assert.throws(() => g.rename(5, '   '));
  g.markPlayed(5);
  const fresh = mk().list();
  assert.deepStrictEqual([fresh[0].name, fresh[0].plays], ['Fruits', 1]);
  require('fs').writeFileSync(path.join(dir, 'games.json'), '{{{');
  assert.deepStrictEqual(mk().list(), []);
  assert.ok(require('fs').readdirSync(dir).some((f) => f.startsWith('games.json.corrupt-')));
});

test('history store keeps newest first, is capped, and can drop one account', () => {
  const dir = tmpDir();
  const h = createHistoryStore({ getDir: () => dir, log: quietLog, max: 3 });
  for (let i = 1; i <= 5; i++) h.add({ userId: i % 2 ? 1 : 2, username: `u${i}`, at: i });
  assert.deepStrictEqual(h.list().map((e) => e.at), [5, 4, 3]);
  assert.strictEqual(h.add({ userId: 'bad' }), null);
  h.add({ userId: 2, username: 'x', ok: false, error: 'boom', at: 9 });
  assert.strictEqual(h.list()[0].ok, false);
  h.removeAccount(2);
  assert.ok(h.list().every((e) => e.userId !== 2));
  h.clear();
  assert.deepStrictEqual(h.list(), []);
});

test('app settings only accept known values for enum settings', () => {
  const dir = tmpDir();
  const s = createAppSettings({ getDir: () => dir, log: quietLog });
  s.set('theme', 'light');
  s.set('accent', 'violet');
  s.set('bulkLaunchDelaySec', 5);
  assert.throws(() => s.set('theme', 'neon'));
  assert.throws(() => s.set('bulkLaunchDelaySec', 7));
  assert.throws(() => s.set('macrosDisabled', true), /Unknown/);
  const again = createAppSettings({ getDir: () => dir, log: quietLog });
  assert.strictEqual(again.get('theme'), 'light');
  require('fs').writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ theme: 'neon', accent: 'rose', macrosDisabled: true }));
  const bad = createAppSettings({ getDir: () => dir, log: quietLog });
  assert.strictEqual(bad.get('theme'), 'dark');
  assert.strictEqual(bad.get('accent'), 'rose');
});

test('flag import accepts flat and wrapped files and rejects hostile ones; presets are valid', () => {
  assert.deepStrictEqual(flags.parseFlagImport('{"A":true,"B":5}').fflags, { A: true, B: 5 });
  assert.deepStrictEqual(flags.parseFlagImport('{"fflags":{"A":"x"}}').fflags, { A: 'x' });
  for (const bad of ['', 'nope', '[1]', '{"__proto__":1}', '{"bad name":1}', '{"A":{"n":1}}']) assert.strictEqual(flags.parseFlagImport(bad).ok, false, bad);
  flags.PRESETS.forEach((p) => assert.ok(flags.validateFlags(p.flags).ok, p.id));
});

test('window state sanitises garbage and keeps sane bounds', () => {
  assert.deepStrictEqual(sanitize(null), { width: 1040, height: 720 });
  assert.strictEqual(sanitize({ width: 10, height: 10 }).width, 1040);
  assert.deepStrictEqual(sanitize({ width: 900, height: 600, x: 10, y: 20, maximized: true }), { width: 900, height: 600, x: 10, y: 20, maximized: true });
  assert.strictEqual(sanitize({ width: 900, height: 600, x: 1e9, y: 0 }).x, undefined);
});

test('ipc helpers: place ids and enums', () => {
  assert.strictEqual(args.placeId('123'), 123);
  assert.throws(() => args.placeId(0), args.ArgError);
  assert.strictEqual(args.oneOf('a', ['a', 'b']), 'a');
  assert.throws(() => args.oneOf('c', ['a', 'b']), args.ArgError);
});

// ---------------- friends overview ----------------

const { buildOverview, sortFriends } = require('../src/friends');
const roblox = require('../src/roblox');
const https = require('https');
const { EventEmitter } = require('events');
roblox._internals.setPaceGap(0);

test('friends overview: links between own accounts, shared friends de-duplicated, own accounts never listed as friends', () => {
  const accts = [{ userId: 1 }, { userId: 2 }, { userId: 3 }];
  const lists = new Map([
    [1, [{ id: 2, name: 'b' }, { id: 9, name: 'zed', displayName: 'Zed' }, { id: 8, name: 'amy' }]],
    [2, [{ id: 1, name: 'a' }, { id: 9, name: 'zed' }]],
  ]); // account 3 has no list (expired / failed)
  const o = buildOverview(accts, lists);
  assert.deepStrictEqual(o.links, [{ a: 1, b: 2 }], 'a friendship is one link, not two');
  assert.deepStrictEqual(o.friends.map((f) => f.userId), [9, 8], 'most-shared first');
  assert.deepStrictEqual(o.friends[0].via, [1, 2]);
  assert.strictEqual(o.friends[0].displayName, 'Zed');
  assert.ok(!o.friends.some((f) => [1, 2, 3].includes(f.userId)));
  assert.deepStrictEqual(o.accounts, [{ userId: 1, friendCount: 3 }, { userId: 2, friendCount: 2 }, { userId: 3, friendCount: null }]);
  assert.strictEqual(buildOverview(accts, lists, { maxFriends: 1 }).total, 2, 'cap keeps the real total');
  assert.strictEqual(buildOverview(accts, lists, { maxFriends: 1 }).friends.length, 1);
});

test('friends are sorted in game, then online, then offline', () => {
  const mk = (id, type, name) => ({ userId: id, displayName: name, via: [1], presence: type === null ? null : { userPresenceType: type } });
  const out = sortFriends([mk(1, 0, 'a'), mk(2, 1, 'b'), mk(3, 2, 'c'), mk(4, null, 'd'), mk(5, 3, 'e')]);
  assert.deepStrictEqual(out.map((f) => f.userId), [3, 5, 2, 1, 4]);
});

// Routes fake HTTPS replies by "METHOD host/path-prefix" so multi-request flows can be tested.
function routed(table) {
  return (opts, cb) => Object.assign(new EventEmitter(), {
    write() {}, destroy() {},
    end() {
      const key = Object.keys(table).find((k) => `${opts.method || 'GET'} ${opts.hostname}${opts.path}`.startsWith(k));
      const [status, body] = key ? table[key] : [404, '{}'];
      const r = new EventEmitter(); r.statusCode = status; r.headers = {}; cb(r); r.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))); r.emit('end');
    },
  });
}
async function withRoutes(table, fn) {
  const orig = https.request;
  https.request = routed(table);
  try { return await fn(); } finally { https.request = orig; }
}

test('getFriends validates, de-duplicates, skips deleted users and looks up missing names', async () => {
  await withRoutes({
    'GET friends.roblox.com/v1/users/1/friends': [200, { data: [{ id: 2, name: 'bob', displayName: 'Bobby' }, { id: 2, name: 'bob' }, { id: 3, name: 'gone', isDeleted: true }, { id: 'x', name: 'bad' }, { id: 4 }, 7, null, { id: 5, name: 'eve' }] }],
    'POST users.roblox.com/v1/users': [200, { data: [{ id: 4, name: 'dan', displayName: 'Dan' }, { id: 7, name: 'gus', displayName: 'Gus' }] }],
  }, async () => {
    assert.deepStrictEqual(await roblox.getFriends('c', 1), [
      { id: 2, name: 'bob', displayName: 'Bobby' }, { id: 4, name: 'dan', displayName: 'Dan' },
      { id: 7, name: 'gus', displayName: 'Gus' }, { id: 5, name: 'eve', displayName: 'eve' },
    ]);
  });
  await withRoutes({ 'GET friends.roblox.com/v1/users/1/friends': [200, { nope: 1 }] }, async () => { await assert.rejects(roblox.getFriends('c', 1), (e) => e.kind === 'malformed'); });
  await withRoutes({ 'GET friends.roblox.com/v1/users/1/friends': [401, ''] }, async () => { await assert.rejects(roblox.getFriends('c', 1), (e) => e.kind === 'auth'); });
  await assert.rejects(roblox.getFriends('c', 'abc'), (e) => e.kind === 'client');
});

test('an empty friends list that contradicts Roblox\'s own count is an error, not "0 friends"', async () => {
  await withRoutes({
    'GET friends.roblox.com/v1/users/1/friends/count': [200, { count: 42 }],
    'GET friends.roblox.com/v1/users/1/friends': [200, { data: [] }],
  }, async () => { await assert.rejects(roblox.getFriends('c', 1), (e) => e.kind === 'malformed' && /42 friends/.test(e.message)); });
  await withRoutes({
    'GET friends.roblox.com/v1/users/1/friends/count': [200, { count: 0 }],
    'GET friends.roblox.com/v1/users/1/friends': [200, { data: [] }],
  }, async () => { assert.deepStrictEqual(await roblox.getFriends('c', 1), []); });
});

test('place names: authed lookup first, public universe lookup when it fails or misses', async () => {
  // multiget refuses (as it does without a valid login) -> public route still resolves the name
  await withRoutes({
    'GET games.roblox.com/v1/games/multiget-place-details': [401, ''],
    'GET apis.roblox.com/universes/v1/places/2753915549/universe': [200, { universeId: 994732206 }],
    'GET games.roblox.com/v1/games?universeIds=994732206': [200, { data: [{ id: 994732206, name: 'Blox Fruits' }] }],
  }, async () => { assert.deepStrictEqual(await roblox.getPlaceNames([2753915549], 'c'), { 2753915549: 'Blox Fruits' }); });
  // multiget works -> no second lookup needed
  await withRoutes({ 'GET games.roblox.com/v1/games/multiget-place-details': [200, [{ placeId: 5, name: 'Five' }]] }, async () => {
    assert.deepStrictEqual(await roblox.getPlaceNames([5], 'c'), { 5: 'Five' });
  });
  // a place that does not exist stays unresolved
  await withRoutes({ 'GET games.roblox.com/v1/games/multiget-place-details': [200, []], 'GET apis.roblox.com/universes/v1/places/9/universe': [404, '{}'] }, async () => {
    assert.deepStrictEqual(await roblox.getPlaceNames([9], 'c'), {});
  });
});

test('re-login keeps group, favourite and note when the same account signs in again', () => {
  const store = mkStore();
  store.addAccount(account());
  store.setGroup(1001, 'Main'); store.setFavorite(1001, true); store.setNote(1001, 'keep me');
  store.addAccount({ ...account(), cookie: `_|WARNING:-DO-NOT-SHARE-THIS.--${'y'.repeat(60)}` });
  const [a] = store.listAccounts();
  assert.deepStrictEqual([a.group, a.favorite, a.note], ['Main', true, 'keep me']);
  assert.ok(store.getCookie(1001).includes('y'.repeat(60)), 'cookie replaced');
});

// ---------------- bulk import, stats, follow-user ----------------

const { parseCookieText } = require('../src/cookieImport');
const { createStatsStore, dayKey } = require('../src/statsStore');

const COOKIE = `_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you-and-to-steal-your-ROBUX-and-items.|_${'A'.repeat(120)}`;

test('cookie import: accepts bare, prefixed, quoted and user:pass:cookie lines; dedupes; counts junk', () => {
  const text = [`user:pass:${COOKIE}`, `.ROBLOSECURITY=${COOKIE}`, `"${'B'.repeat(150)}"`, '', '# comment', 'not a cookie', `${'C'.repeat(50)}`].join('\r\n');
  const r = parseCookieText(text);
  assert.strictEqual(r.cookies.length, 2);
  assert.strictEqual(r.rejected, 2);
  assert.deepStrictEqual(parseCookieText(5), { cookies: [], rejected: 0, truncated: false });
  const many = Array.from({ length: 120 }, (_, i) => `${'D'.repeat(110)}${i}`).join('\n');
  const t = parseCookieText(many);
  assert.strictEqual(t.cookies.length, 100);
  assert.strictEqual(t.truncated, true);
});

test('stats: counts launches per day/account/game, ignores failures in rankings, caps and survives corruption', () => {
  const dir = tmpDir();
  const mk = () => createStatsStore({ getDir: () => dir, log: quietLog });
  const s = mk();
  const t0 = new Date(2026, 9, 18, 12).getTime();
  s.recordLaunch({ userId: 1, placeId: 5, placeName: 'Five', at: t0 });
  s.recordLaunch({ userId: 1, placeId: 5, placeName: 'Five', at: t0 });
  s.recordLaunch({ userId: 2, placeId: null, at: t0 - 86400000 });
  s.recordLaunch({ userId: 2, ok: false, at: t0 });
  const sum = mk().summary(t0);                      // reloaded from disk
  assert.deepStrictEqual([sum.launches.total, sum.launches.failed, sum.launches.last7], [4, 1, 3]);
  assert.strictEqual(sum.perDay.length, 30);
  assert.deepStrictEqual(sum.perDay.slice(-2).map((p) => p.n), [1, 2]);
  assert.deepStrictEqual(sum.accounts.map((a) => [a.userId, a.n]), [[1, 2], [2, 1]]);
  assert.deepStrictEqual(sum.games, [{ placeId: 5, name: 'Five', n: 2 }]);
  s.removeAccount(1);
  assert.deepStrictEqual(s.summary(t0).accounts.map((a) => a.userId), [2]);
  s.reset();
  assert.strictEqual(s.summary(t0).launches.total, 0);
  require('fs').writeFileSync(path.join(dir, 'stats.json'), '{{{');
  assert.strictEqual(mk().summary(t0).launches.total, 0);
  assert.ok(require('fs').readdirSync(dir).some((f) => f.startsWith('stats.json.corrupt-')));
});

test('stats: robux keeps one point per day, only writes on change, carries balances forward in the total', () => {
  const dir = tmpDir();
  const s = createStatsStore({ getDir: () => dir, log: quietLog });
  const day = (n) => new Date(2026, 9, 10 + n, 9).getTime();
  assert.strictEqual(s.recordRobux(1, 100, day(0)), true);
  assert.strictEqual(s.recordRobux(1, 100, day(0)), false, 'unchanged value is not rewritten');
  assert.strictEqual(s.recordRobux(1, 150, day(0)), true, 'same day updates in place');
  s.recordRobux(2, 40, day(1));
  s.recordRobux(1, 200, day(2));
  assert.strictEqual(s.recordRobux(1, -5, day(3)), false);
  assert.strictEqual(s.recordRobux(1, 1.5, day(3)), false);
  const total = s.summary(day(3)).robux.total;
  assert.deepStrictEqual(total.map((p) => p.v), [150, 190, 240]);   // 150 | 150+40 | 200+40
  assert.strictEqual(dayKey(day(0)), '2026-10-10');
});

test('follow-user launch URI targets the right request and rejects bad ids', () => {
  const uri = roblox.buildFollowUserUri('ticket 1', 42);
  assert.ok(uri.startsWith('roblox-player:1+launchmode:play+gameinfo:ticket%201+'));
  assert.ok(decodeURIComponent(uri.split('+placelauncherurl:')[1].split('+')[0]).includes('request=RequestFollowUser&browserTrackerId=0&userId=42'));
  assert.throws(() => roblox.buildFollowUserUri('t', 0), (e) => e.kind === 'client');
  assert.throws(() => roblox.buildFollowUserUri('t', '5; rm'), (e) => e.kind === 'client');
});

// ---------------- tray groups, pacing, expiry setting ----------------

const { buildTrayModel } = require('../src/trayMenu');

test('tray: flat list without groups (favourites first), submenus per group when groups exist', () => {
  const A = (userId, displayName, extra = {}) => ({ userId, username: displayName.toLowerCase(), displayName, group: '', favorite: false, ...extra });
  const flat = buildTrayModel([A(1, 'Zed'), A(2, 'Amy', { favorite: true }), A(3, 'Bob')], { 2: { userPresenceType: 2 } });
  assert.deepStrictEqual(flat.map((m) => m.label), ['★ 🎮 Launch Amy', 'Launch Bob', 'Launch Zed']);
  assert.deepStrictEqual(buildTrayModel([]), [{ kind: 'note', label: 'No accounts yet', enabled: false }]);

  const grouped = buildTrayModel([A(1, 'Zed', { group: 'Alts' }), A(2, 'Amy', { group: 'Main', favorite: true }), A(3, 'Bob', { group: 'Alts' }), A(4, 'Cy')]);
  assert.deepStrictEqual(grouped.map((m) => m.kind), ['account', 'separator', 'submenu', 'submenu', 'submenu']);
  assert.strictEqual(grouped[0].label, '★ Launch Amy', 'favourites stay one click away');
  assert.deepStrictEqual(grouped.filter((m) => m.kind === 'submenu').map((m) => m.label), ['Alts  (2)', 'Main  (1)', 'Ungrouped  (1)']);
  assert.deepStrictEqual(grouped[2].items.map((m) => m.label), ['Bob', 'Zed'], 'inside a group the "Launch" prefix is dropped');
});

test('tray: expired sessions are disabled, long groups are capped with a note', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ userId: i + 1, username: `u${i}`, displayName: `U${String(i).padStart(2, '0')}`, group: 'Farm', favorite: false }));
  const model = buildTrayModel(many, {}, { expired: new Set([1]) });
  const farm = model.find((m) => m.kind === 'submenu');
  assert.strictEqual(farm.items.length, 26);
  assert.deepStrictEqual(farm.items[25], { kind: 'note', label: '…and 5 more (open Rexio)', enabled: false });
  assert.strictEqual(farm.items[0].enabled, false);
  assert.match(farm.items[0].label, /log in again/);
});

test('requests are spaced by the pace gap and the expiry notification setting defaults on', async () => {
  const orig = https.request;
  const stamps = [];
  https.request = (opts, cb) => { stamps.push(Date.now()); return routed({ 'GET friends.roblox.com': [200, { data: [] }] })(opts, cb); };
  roblox._internals.setPaceGap(80);
  try {
    await Promise.all([1, 2, 3].map(() => roblox._internals.request({ hostname: 'friends.roblox.com', path: '/x', method: 'GET' })));
  } finally { roblox._internals.setPaceGap(0); https.request = orig; }
  assert.ok(stamps[1] - stamps[0] >= 70 && stamps[2] - stamps[1] >= 70, `gaps were ${stamps[1] - stamps[0]}ms and ${stamps[2] - stamps[1]}ms`);
  const dir = tmpDir();
  assert.strictEqual(createAppSettings({ getDir: () => dir, log: quietLog }).get('notifyExpiry'), true);
});
