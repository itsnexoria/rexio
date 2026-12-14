const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir, fakeSafeStorage, COOKIE, account, quietLog } = require('./helpers');
const { createAccountStore, validateAccountRecord, validateImportRecords } = require('../src/accountStore');
const autoBackup = require('../src/autoBackup');
const notices = require('../src/notices');

function makeStore(opts = {}) {
  const dir = tmpDir();
  const safe = opts.safe || fakeSafeStorage();
  const store = createAccountStore({
    getDir: () => dir, safeStorage: safe, log: quietLog,
    getBackupsDir: () => path.join(dir, 'backups'), listBackupFiles: autoBackup.listBackups,
  });
  return { dir, store, safe };
}

// ---------------- account validation ----------------

test('account records: valid, and each kind of malformed input is refused', () => {
  assert.ok(validateAccountRecord(account()).ok);
  assert.ok(validateAccountRecord(account({ userId: '1001' })).ok, 'numeric string ids are normalised');
  for (const bad of [
    account({ userId: 0 }), account({ userId: -5 }), account({ userId: 1.5 }), account({ userId: 'abc' }), account({ userId: 2 ** 60 }),
    account({ username: '' }), account({ username: 'x'.repeat(200) }), account({ username: 42 }),
    account({ cookie: '' }), account({ cookie: 'short' }), account({ cookie: `${COOKIE}\r\nSet-Cookie: a=b` }),
    account({ cookie: `${COOKIE};other=1` }), account({ cookie: 12345 }), null, [], 'str',
  ]) assert.strictEqual(validateAccountRecord(bad).ok, false, JSON.stringify(bad));
});

test('control characters are stripped from names and notes', () => {
  const r = validateAccountRecord(account({ username: 'al\u0000ice', displayName: 'A\nlice', note: 'hi\u0007there' }));
  assert.strictEqual(r.record.username, 'alice');
  assert.strictEqual(r.record.displayName, 'Alice');
  assert.strictEqual(r.record.note, 'hi there');
});

test('validateImportRecords collects errors and dedups by user id', () => {
  const r = validateImportRecords([account(), account({ displayName: 'Second' }), account({ userId: 7, cookie: 'bad' })]);
  assert.strictEqual(r.ok, false);
  assert.match(r.errors[0], /Entry 3/);
  const ok = validateImportRecords([account(), account({ displayName: 'Second' })]);
  assert.strictEqual(ok.records.length, 1);
  assert.strictEqual(ok.records[0].displayName, 'Second');
  assert.strictEqual(validateImportRecords('nope').ok, false);
});

// ---------------- account store ----------------

test('add/list/getCookie round trip; cookie is encrypted at rest', () => {
  const { store, dir } = makeStore();
  store.addAccount(account());
  assert.strictEqual(store.getCookie(1001), COOKIE);
  assert.strictEqual(store.listAccounts()[0].cookie, undefined, 'listAccounts never exposes cookies');
  assert.ok(!fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8').includes(COOKIE));
});

test('re-adding an account keeps its note/last launched but refreshes the cookie', () => {
  const { store } = makeStore();
  store.addAccount(account());
  store.setNote(1001, 'main');
  store.setLastLaunched(1001, 123);
  store.addAccount(account({ cookie: `${COOKIE}-new` }));
  const a = store.listAccounts()[0];
  assert.strictEqual(a.note, 'main');
  assert.strictEqual(a.lastLaunched, 123);
  assert.strictEqual(store.getCookie(1001), `${COOKIE}-new`);
});

test('malformed accounts are refused before touching disk', () => {
  const { store, dir } = makeStore();
  assert.throws(() => store.addAccount(account({ cookie: 'x' })), (e) => e.code === 'INVALID_ACCOUNT');
  assert.ok(!fs.existsSync(path.join(dir, 'accounts.json')));
});

test('unavailable secure storage gives an actionable error and writes nothing', () => {
  const { store, dir } = makeStore({ safe: fakeSafeStorage({ available: false }) });
  assert.throws(() => store.addAccount(account()), (e) => e.code === 'ENCRYPTION_UNAVAILABLE' && /keyring/.test(e.message));
  assert.ok(!fs.existsSync(path.join(dir, 'accounts.json')));
});

test('an undecryptable cookie yields COOKIE_UNREADABLE instead of crashing the list', () => {
  const { store, dir } = makeStore();
  store.addAccount(account());
  store.addAccount(account({ userId: 2, username: 'bob' }));
  const file = path.join(dir, 'accounts.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data[0].cookie = Buffer.from('garbage').toString('base64');
  fs.writeFileSync(file, JSON.stringify(data));
  assert.strictEqual(store.listAccounts().length, 2);
  assert.throws(() => store.getCookie(1001), (e) => e.code === 'COOKIE_UNREADABLE');
  assert.strictEqual(store.getCookie(2), COOKIE);
  const { records, skipped } = store.exportAll();
  assert.deepStrictEqual(skipped, ['alice']);
  assert.strictEqual(records.length, 1);
});

test('a corrupted accounts.json is quarantined and restored from the newest valid backup', () => {
  const { store, dir } = makeStore();
  store.addAccount(account());
  const file = path.join(dir, 'accounts.json');
  const bdir = path.join(dir, 'backups');
  assert.strictEqual(autoBackup.runBackup(file, bdir).status, 'written');
  fs.writeFileSync(file, '{"this is": not json');
  notices.drain();
  const fresh = createAccountStore({ getDir: () => dir, safeStorage: fakeSafeStorage(), log: quietLog, getBackupsDir: () => bdir, listBackupFiles: autoBackup.listBackups });
  assert.strictEqual(fresh.listAccounts().length, 1, 'restored from backup');
  assert.strictEqual(fresh.getCookie(1001), COOKIE);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('accounts.json.corrupt-')), 'corrupt file preserved');
  assert.ok(notices.drain().some((n) => /Restored 1 account/.test(n.message)), 'user is told');
});

test('corruption with no backup is not silently treated as empty: file kept and user told', () => {
  const { store, dir } = makeStore();
  store.addAccount(account());
  const file = path.join(dir, 'accounts.json');
  fs.writeFileSync(file, 'garbage');
  notices.drain();
  const fresh = createAccountStore({ getDir: () => dir, safeStorage: fakeSafeStorage(), log: quietLog });
  assert.strictEqual(fresh.listAccounts().length, 0);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('accounts.json.corrupt-')));
  assert.ok(notices.drain().some((n) => /damaged/.test(n.message)));
});

test('a leftover temp file from an interrupted write never replaces accounts.json', () => {
  const { store, dir } = makeStore();
  store.addAccount(account());
  fs.writeFileSync(path.join(dir, '.accounts.json.123.tmp'), '{"half":');
  assert.strictEqual(store.listAccounts().length, 1);
});

test('export → import is transactional: one bad record leaves existing accounts untouched', () => {
  const { store, dir } = makeStore();
  store.addAccount(account());
  const before = fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8');
  assert.throws(() => store.importAll([account({ userId: 5, username: 'new' }), account({ userId: 6, cookie: 'bad' })]), (e) => e.code === 'INVALID_IMPORT');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8'), before);
  assert.strictEqual(store.listAccounts().length, 1);
});

test('import merges: adds new, updates existing, keeps local notes', () => {
  const a = makeStore();
  a.store.addAccount(account());
  a.store.setNote(1001, 'keep me');
  const r = a.store.importAll([account({ displayName: 'Renamed', note: '' }), account({ userId: 9, username: 'zed' })]);
  assert.deepStrictEqual([r.added, r.updated], [1, 1]);
  const list = a.store.listAccounts();
  assert.deepStrictEqual(list.map((x) => x.userId), [1001, 9]);
  assert.strictEqual(list[0].displayName, 'Renamed');
  assert.strictEqual(list[0].note, 'keep me');
});

test('an encryption failure during import leaves storage unchanged', () => {
  const safe = fakeSafeStorage();
  const { store, dir } = makeStore({ safe });
  store.addAccount(account());
  const before = fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8');
  let calls = 0;
  const orig = safe.encryptString;
  safe.encryptString = (s) => { if (++calls === 2) throw new Error('keyring locked'); return orig(s); };
  assert.throws(() => store.importAll([account({ userId: 5, username: 'a5' }), account({ userId: 6, username: 'a6' })]));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8'), before);
});

test('reorder never drops accounts missing from the id list', () => {
  const { store } = makeStore();
  [1, 2, 3].forEach((id) => store.addAccount(account({ userId: id, username: `u${id}` })));
  store.reorderAccounts([3, 999, 3, 1]);
  assert.deepStrictEqual(store.listAccounts().map((a) => a.userId), [3, 1, 2]);
});

test('restoreFromFile validates before replacing and keeps a pre-restore copy', () => {
  const { store, dir } = makeStore();
  store.addAccount(account());
  const bdir = path.join(dir, 'backups');
  autoBackup.runBackup(path.join(dir, 'accounts.json'), bdir);
  store.addAccount(account({ userId: 2, username: 'bob' }));
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, JSON.stringify([{ userId: 1, username: 'x' }]));
  assert.throws(() => store.restoreFromFile(bad), (e) => e.code === 'INVALID_BACKUP');
  assert.strictEqual(store.listAccounts().length, 2, 'unchanged after a failed restore');
  const latest = autoBackup.listBackups(bdir)[0];
  assert.strictEqual(store.restoreFromFile(latest.path, { keepCopyIn: bdir }).count, 1);
  assert.strictEqual(store.listAccounts().length, 1);
  assert.ok(fs.readdirSync(bdir).some((f) => f.startsWith('pre-restore-')));
});

// ---------------- automatic backups ----------------

test('backup file names are parsed strictly and rotated newest-first', () => {
  const dir = tmpDir();
  const src = path.join(dir, 'accounts.json');
  const bdir = path.join(dir, 'b');
  fs.mkdirSync(bdir);
  ['notes.txt', 'accounts-abc.json', 'accounts-1.json', 'accounts-1700000000000.json.bak', '.accounts.json.1.tmp'].forEach((n) => fs.writeFileSync(path.join(bdir, n), 'x'));
  assert.deepStrictEqual(autoBackup.listBackups(bdir), []);
  for (let i = 0; i < 5; i++) {
    fs.writeFileSync(src, JSON.stringify([{ n: i }]));
    autoBackup.runBackup(src, bdir, { now: 1700000000000 + i * 7200000, max: 3 });
  }
  const kept = autoBackup.listBackups(bdir);
  assert.strictEqual(kept.length, 3);
  assert.ok(kept[0].ts > kept[1].ts && kept[1].ts > kept[2].ts);
  assert.ok(fs.existsSync(path.join(bdir, 'notes.txt')), 'unrelated files are never deleted');
});

test('backups skip unchanged, damaged, missing and empty-over-good data', () => {
  const dir = tmpDir();
  const src = path.join(dir, 'accounts.json');
  const bdir = path.join(dir, 'b');
  assert.match(autoBackup.runBackup(src, bdir).reason, /no accounts file/);
  fs.writeFileSync(src, '{{{');
  assert.match(autoBackup.runBackup(src, bdir).reason, /unreadable/);
  fs.writeFileSync(src, JSON.stringify([{ a: 1 }]));
  assert.strictEqual(autoBackup.runBackup(src, bdir, { now: 1700000000000 }).status, 'written');
  assert.match(autoBackup.runBackup(src, bdir, { now: 1700000000000 + 9e6 }).reason, /unchanged/);
  fs.writeFileSync(src, '[]');
  assert.match(autoBackup.runBackup(src, bdir, { now: 1700000000000 + 9e6 }).reason, /empty/);
  fs.writeFileSync(src, JSON.stringify([{ a: 2 }]));
  assert.match(autoBackup.runBackup(src, bdir, { now: 1700000000000 + 1000 }).reason, /recently/);
  assert.strictEqual(autoBackup.runBackup(src, bdir, { now: 1700000000000 + 9e6 }).status, 'written');
});

test('backup written into an unwritable location throws instead of pretending to succeed', () => {
  const dir = tmpDir();
  const src = path.join(dir, 'accounts.json');
  fs.writeFileSync(src, '[{"a":1}]');
  const blocker = path.join(dir, 'file-not-dir');
  fs.writeFileSync(blocker, 'x');
  assert.throws(() => autoBackup.runBackup(src, path.join(blocker, 'sub')));
});
