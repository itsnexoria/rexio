// Automatic local backups of accounts.json (still encrypted with this machine's
// keyring, so restorable only here — the passphrase export is the portable one).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeFileAtomic, readJsonFile } = require('./atomicFile');

const FILE_RE = /^accounts-(\d{10,16})\.json$/;
const MAX_BACKUPS = 10;
const MIN_GAP_MS = 60 * 60 * 1000; // at most one changed-content backup per hour

// Newest first. Only strictly-named files count, so temp/stray files are never
// mistaken for backups (or rotated away).
function listBackups(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names
    .map((file) => {
      const m = FILE_RE.exec(file);
      return m ? { file, ts: Number(m[1]), path: path.join(dir, file) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.ts - a.ts);
}

const hashOf = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// Returns { status: 'written'|'skipped', reason?, file? }; throws on real I/O failure.
function runBackup(srcFile, dir, { now = Date.now(), max = MAX_BACKUPS, minGapMs = MIN_GAP_MS } = {}) {
  const src = readJsonFile(srcFile);
  if (src.status === 'missing') return { status: 'skipped', reason: 'no accounts file yet' };
  if (src.status !== 'ok' || !Array.isArray(src.data)) return { status: 'skipped', reason: 'accounts file is unreadable; not backing up damaged data' };
  const existing = listBackups(dir);
  if (src.data.length === 0 && existing.length > 0) return { status: 'skipped', reason: 'accounts list is empty; keeping older backups' };

  const bytes = fs.readFileSync(srcFile);
  if (existing.length) {
    const latest = existing[0];
    try {
      if (hashOf(fs.readFileSync(latest.path)) === hashOf(bytes)) return { status: 'skipped', reason: 'unchanged since the last backup' };
    } catch { /* unreadable latest backup: fall through and write a fresh one */ }
    if (now - latest.ts < minGapMs) return { status: 'skipped', reason: 'a backup was written recently' };
  }

  fs.mkdirSync(dir, { recursive: true });
  let ts = now;
  while (existing.some((b) => b.ts === ts)) ts += 1;
  const file = `accounts-${ts}.json`;
  writeFileAtomic(path.join(dir, file), bytes, { mode: 0o600 });

  // Rotate: keep the newest `max`, delete the rest, and clear stale temp files.
  listBackups(dir).slice(max).forEach((b) => { try { fs.unlinkSync(b.path); } catch { /* ignore */ } });
  try {
    for (const n of fs.readdirSync(dir)) {
      if (/^\..*\.tmp$/.test(n)) {
        const p = path.join(dir, n);
        if (now - fs.statSync(p).mtimeMs > 60 * 60 * 1000) fs.unlinkSync(p);
      }
    }
  } catch { /* ignore */ }
  return { status: 'written', file };
}

function getInfo(dir) {
  const list = listBackups(dir);
  return { count: list.length, latest: list.length ? list[0].ts : null, dir };
}

module.exports = { listBackups, runBackup, getInfo, FILE_RE, MAX_BACKUPS };
