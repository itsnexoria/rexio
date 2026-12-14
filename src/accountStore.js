const fs = require('fs');
const path = require('path');
const { writeJsonAtomic, readJsonFile, quarantineFile } = require('./atomicFile');
const notices = require('./notices');

const MAX_ACCOUNTS = 500;
const COOKIE_RE = /^[\x21-\x7e]+$/;            // printable, no whitespace/control chars

class StoreError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// ---- pure validation (also used to vet imported backups) ----

function normalizeUserId(v) {
  const n = typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : v;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function cleanText(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return s && s.length <= max ? s : null;
}

const MAX_GROUP = 32;
function cleanGroup(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_GROUP);
}

function validCookie(c) {
  return typeof c === 'string' && c.length >= 20 && c.length <= 8192 && COOKIE_RE.test(c) && !/[;,]/.test(c);
}

// Returns { ok, record?, error? }. `record` is a fresh object holding only known fields.
function validateAccountRecord(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, error: 'not an object' };
  const userId = normalizeUserId(r.userId);
  if (userId == null) return { ok: false, error: 'invalid user id' };
  const username = cleanText(r.username, 64);
  if (!username) return { ok: false, error: `account ${userId}: invalid username` };
  const displayName = cleanText(r.displayName, 64) || username;
  if (!validCookie(r.cookie)) return { ok: false, error: `account ${username}: invalid or missing cookie` };

  const note = typeof r.note === 'string' ? r.note.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 500) : '';
  const lastLaunched = Number.isFinite(r.lastLaunched) && r.lastLaunched >= 0 ? r.lastLaunched : null;
  let lastPlace = null;
  if (r.lastPlace && typeof r.lastPlace === 'object') {
    const placeId = normalizeUserId(r.lastPlace.placeId);
    if (placeId != null) lastPlace = { placeId, at: Number.isFinite(r.lastPlace.at) ? r.lastPlace.at : 0 };
  }
  const group = cleanGroup(r.group);
  const favorite = r.favorite === true;
  return { ok: true, record: { userId, username, displayName, note, lastLaunched, lastPlace, group, favorite, cookie: r.cookie } };
}

// All-or-nothing check for a list of plaintext-cookie records (imports/backups).
function validateImportRecords(records) {
  if (!Array.isArray(records)) return { ok: false, errors: ['The backup does not contain an account list.'], records: [] };
  if (records.length > MAX_ACCOUNTS) return { ok: false, errors: [`The backup has ${records.length} accounts; the limit is ${MAX_ACCOUNTS}.`], records: [] };
  const errors = [];
  const byId = new Map();
  records.forEach((r, i) => {
    const v = validateAccountRecord(r);
    if (!v.ok) errors.push(`Entry ${i + 1}: ${v.error}`);
    else byId.set(v.record.userId, v.record); // duplicate ids inside the file: last one wins
  });
  return { ok: errors.length === 0, errors, records: [...byId.values()] };
}

// Factory so tests can inject a temp dir and a fake safeStorage.
function createAccountStore({ getDir, safeStorage, log = { error() {}, info() {} }, getBackupsDir = null, listBackupFiles = null }) {
  const filePath = () => path.join(getDir(), 'accounts.json');
  let cache = null; // { sig, list } — stored records, cookies still encrypted
  let weakWarned = false;

  const clone = (v) => structuredClone(v);
  const sigOf = () => {
    try { const s = fs.statSync(filePath()); return `${s.mtimeMs}:${s.size}`; } catch { return 'missing'; }
  };

  function ensureEncryption() {
    let available = false;
    try { available = safeStorage.isEncryptionAvailable(); } catch { /* treated as unavailable */ }
    if (!available) {
      throw new StoreError('ENCRYPTION_UNAVAILABLE',
        "Your system's secure storage isn't available, so Rexio can't safely store cookies. "
        + 'On Linux, install and unlock a keyring (gnome-keyring / KWallet) and restart Rexio.');
    }
    try {
      if (!weakWarned && typeof safeStorage.getSelectedStorageBackend === 'function'
        && safeStorage.getSelectedStorageBackend() === 'basic_text') {
        weakWarned = true;
        log.error('safeStorage is using the basic_text backend: cookies are only obfuscated, not protected by a keyring.');
        notices.push('error', 'No system keyring was found, so saved cookies are only weakly protected on this machine.');
      }
    } catch { /* optional API */ }
  }

  const encryptCookie = (cookie) => { ensureEncryption(); return safeStorage.encryptString(cookie).toString('base64'); };

  function decryptCookie(b64) {
    ensureEncryption();
    try {
      return safeStorage.decryptString(Buffer.from(b64, 'base64'));
    } catch {
      throw new StoreError('COOKIE_UNREADABLE',
        "This account's saved session can't be decrypted on this machine (the keyring changed or the data is damaged). Remove it and log in again.");
    }
  }

  // Stored records keep an *encrypted* cookie; structural validation only.
  function salvageStored(r) {
    const v = validateAccountRecord({ ...r, cookie: 'x'.repeat(24) });
    if (!v.ok || typeof r.cookie !== 'string' || !r.cookie) return null;
    return { ...v.record, cookie: r.cookie };
  }

  function tryRestoreFromBackup() {
    if (!getBackupsDir || !listBackupFiles) return null;
    for (const b of listBackupFiles(getBackupsDir())) {
      const r = readJsonFile(b.path);
      if (r.status !== 'ok' || !Array.isArray(r.data)) continue;
      const recs = r.data.map(salvageStored);
      if (recs.some((x) => !x)) continue;
      return { list: recs, from: b.file };
    }
    return null;
  }

  function readAll() {
    const sig = sigOf();
    if (cache && cache.sig === sig) return clone(cache.list);

    const r = readJsonFile(filePath());
    let list = [];
    if (r.status === 'corrupt' || (r.status === 'ok' && !Array.isArray(r.data))) {
      // Never treat corruption as "no accounts": set the bad file aside, then
      // recover from the newest valid automatic backup if there is one.
      const moved = quarantineFile(filePath());
      log.error(`accounts.json unreadable (${r.error ? r.error.message : 'not a list'}); moved to ${moved}`);
      const restored = tryRestoreFromBackup();
      if (restored) {
        list = restored.list;
        writeJsonAtomic(filePath(), list, { mode: 0o600 });
        notices.push('error', `Your accounts file was damaged. Restored ${list.length} account(s) from automatic backup ${restored.from}. The damaged file was kept${moved ? ` as ${path.basename(moved)}` : ''}.`);
      } else {
        notices.push('error', `Your accounts file was damaged and no valid backup was found. It was kept${moved ? ` as ${path.basename(moved)}` : ''}; you'll need to add accounts again (or import an export).`);
      }
    } else if (r.status === 'ok') {
      const salvaged = r.data.map(salvageStored);
      const dropped = salvaged.filter((x) => !x).length;
      list = salvaged.filter(Boolean);
      if (dropped) {
        try { fs.copyFileSync(filePath(), `${filePath()}.dropped-${Date.now()}`); } catch { /* best effort */ }
        log.error(`accounts.json: ignored ${dropped} malformed record(s)`);
        notices.push('error', `${dropped} malformed account record(s) were ignored (a copy of the file was kept).`);
      }
    }
    cache = { sig: sigOf(), list };
    return clone(list);
  }

  function writeAll(list) {
    writeJsonAtomic(filePath(), list, { mode: 0o600 });
    cache = { sig: sigOf(), list: clone(list) };
  }

  function addAccount({ userId, username, displayName, cookie }) {
    const v = validateAccountRecord({ userId, username, displayName, cookie });
    if (!v.ok) throw new StoreError('INVALID_ACCOUNT', `Can't save this account: ${v.error}.`);
    const encrypted = encryptCookie(v.record.cookie);
    const accounts = readAll();
    const idx = accounts.findIndex((a) => a.userId === v.record.userId);
    if (idx < 0 && accounts.length >= MAX_ACCOUNTS) throw new StoreError('LIMIT', `You can store at most ${MAX_ACCOUNTS} accounts.`);
    // Merge so a re-login doesn't wipe note/lastLaunched/lastPlace.
    const merged = { ...(idx >= 0 ? accounts[idx] : {}), userId: v.record.userId, username: v.record.username, displayName: v.record.displayName, cookie: encrypted };
    if (idx >= 0) accounts[idx] = merged;
    else accounts.push({ note: '', lastLaunched: null, lastPlace: null, group: '', favorite: false, ...merged });
    writeAll(accounts);
  }

  const listAccounts = () => readAll().map(({ userId, username, displayName, lastLaunched, note, lastPlace, group, favorite }) => ({
    userId, username, displayName,
    lastLaunched: lastLaunched || null,
    note: note || '',
    lastPlace: lastPlace || null,
    group: cleanGroup(group),
    favorite: favorite === true,
  }));

  function getCookie(userId) {
    const id = normalizeUserId(userId);
    const acc = readAll().find((a) => a.userId === id);
    if (!acc) throw new StoreError('NOT_FOUND', 'Account not found.');
    return decryptCookie(acc.cookie);
  }

  const hasAccount = (userId) => readAll().some((a) => a.userId === normalizeUserId(userId));

  function deleteAccount(userId) {
    const id = normalizeUserId(userId);
    writeAll(readAll().filter((a) => a.userId !== id));
  }

  function reorderAccounts(orderedUserIds) {
    if (!Array.isArray(orderedUserIds) || orderedUserIds.length > MAX_ACCOUNTS) throw new StoreError('INVALID', 'Invalid order.');
    const all = readAll();
    const map = new Map(all.map((a) => [a.userId, a]));
    const seen = new Set();
    const reordered = [];
    for (const raw of orderedUserIds) {
      const id = normalizeUserId(raw);
      if (id != null && map.has(id) && !seen.has(id)) { seen.add(id); reordered.push(map.get(id)); }
    }
    all.forEach((a) => { if (!seen.has(a.userId)) reordered.push(a); }); // never drop an account not in the list
    writeAll(reordered);
  }

  function updateField(userId, field, value) {
    const id = normalizeUserId(userId);
    const accounts = readAll();
    const idx = accounts.findIndex((a) => a.userId === id);
    if (idx < 0) return false;
    accounts[idx][field] = value;
    writeAll(accounts);
    return true;
  }

  const setLastLaunched = (id, ts) => updateField(id, 'lastLaunched', Number.isFinite(ts) ? ts : null);
  const setNote = (id, note) => {
    if (typeof note !== 'string') throw new StoreError('INVALID', 'Note must be text.');
    return updateField(id, 'note', note.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500));
  };
  const setLastPlace = (id, place) => {
    const placeId = normalizeUserId(place?.placeId);
    return updateField(id, 'lastPlace', placeId ? { placeId, at: Number.isFinite(place.at) ? place.at : Date.now() } : null);
  };
  const setGroup = (id, group) => {
    if (typeof group !== 'string') throw new StoreError('INVALID', 'Group must be text.');
    return updateField(id, 'group', cleanGroup(group));
  };
  const setFavorite = (id, favorite) => updateField(id, 'favorite', favorite === true);

  // ---- portable export/import ----
  // Cookies are decrypted here (safeStorage keys are tied to this machine's keyring) and
  // re-encrypted by backup.js with the user's passphrase. Returns { records, skipped }.
  function exportAll() {
    const records = [];
    const skipped = [];
    for (const a of readAll()) {
      try {
        records.push({ ...a, cookie: decryptCookie(a.cookie) });
      } catch {
        skipped.push(a.username);
      }
    }
    return { records, skipped };
  }

  // Transactional: validate every record and encrypt every cookie in memory
  // first; storage is only touched by one atomic write at the very end.
  function importAll(rawRecords) {
    const v = validateImportRecords(rawRecords);
    if (!v.ok) throw new StoreError('INVALID_IMPORT', `Nothing was imported. ${v.errors.slice(0, 3).join(' ')}${v.errors.length > 3 ? ` (+${v.errors.length - 3} more)` : ''}`);
    const existing = readAll();
    const byId = new Map(existing.map((a) => [a.userId, a]));
    let added = 0;
    let updated = 0;
    for (const r of v.records) {
      const encrypted = encryptCookie(r.cookie);
      const prev = byId.get(r.userId);
      if (prev) updated += 1; else added += 1;
      byId.set(r.userId, {
        ...(prev || {}), ...r, cookie: encrypted,
        note: r.note || prev?.note || '',
        lastLaunched: r.lastLaunched ?? prev?.lastLaunched ?? null,
        lastPlace: r.lastPlace ?? prev?.lastPlace ?? null,
        group: r.group || prev?.group || '',
        favorite: r.favorite === true || prev?.favorite === true,
      });
    }
    // Keep existing order, append new accounts.
    const merged = [...existing.map((a) => byId.get(a.userId)), ...[...byId.values()].filter((a) => !existing.some((e) => e.userId === a.userId))];
    if (merged.length > MAX_ACCOUNTS) throw new StoreError('LIMIT', `That would exceed the ${MAX_ACCOUNTS}-account limit. Nothing was imported.`);
    writeAll(merged);
    return { added, updated, total: v.records.length };
  }

  // Restore accounts.json from an automatic backup file. Everything is checked
  // (structure and that each cookie decrypts here) before the live file is replaced.
  function restoreFromFile(file, { keepCopyIn } = {}) {
    const r = readJsonFile(file);
    if (r.status !== 'ok' || !Array.isArray(r.data)) throw new StoreError('INVALID_BACKUP', 'That backup file is damaged or not an accounts file.');
    const recs = r.data.map(salvageStored);
    if (!recs.length) throw new StoreError('INVALID_BACKUP', 'That backup contains no accounts.');
    if (recs.some((x) => !x)) throw new StoreError('INVALID_BACKUP', 'That backup contains malformed account records; nothing was changed.');
    recs.forEach((x) => decryptCookie(x.cookie)); // throws COOKIE_UNREADABLE if it can't be used on this machine
    if (keepCopyIn && fs.existsSync(filePath())) {
      fs.mkdirSync(keepCopyIn, { recursive: true });
      fs.copyFileSync(filePath(), path.join(keepCopyIn, `pre-restore-${Date.now()}.json`));
    }
    writeAll(recs);
    return { count: recs.length };
  }

  return {
    addAccount, listAccounts, getCookie, hasAccount, deleteAccount, reorderAccounts,
    setLastLaunched, setNote, setLastPlace, setGroup, setFavorite, exportAll, importAll, restoreFromFile,
    rawFilePath: filePath,
  };
}

let defaultStore = null;
function def() {
  if (!defaultStore) {
    const { app, safeStorage } = require('electron');
    const autoBackup = require('./autoBackup');
    defaultStore = createAccountStore({
      getDir: () => app.getPath('userData'),
      safeStorage,
      log: require('./logger'),
      getBackupsDir: () => path.join(app.getPath('userData'), 'backups'),
      listBackupFiles: autoBackup.listBackups,
    });
  }
  return defaultStore;
}

module.exports = new Proxy({ createAccountStore, validateAccountRecord, validateImportRecords, normalizeUserId, cleanGroup, StoreError, MAX_ACCOUNTS }, {
  get(target, prop) {
    if (prop in target) return target[prop];
    return def()[prop];
  },
});
