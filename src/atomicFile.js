// Crash-safe JSON persistence helpers (no Electron dependency, so they can be unit-tested).
const fs = require('fs');
const path = require('path');

// Write to a temp file in the same directory, fsync, then rename over the
// target. A crash mid-write leaves either the old file or the new one, never
// a half-written mix.
function writeFileAtomic(target, data, { mode } = {}) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'w', mode === undefined ? 0o666 : mode);
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, target);
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

function writeJsonAtomic(target, value, opts = {}) {
  const { indent = 2, mode } = opts;
  writeFileAtomic(target, JSON.stringify(value, null, indent) + '\n', { mode });
}

// Distinguishes "no file yet" from "file exists but is unreadable/corrupt" so
// callers never mistake corruption for an empty state.
// Returns { status: 'missing' | 'ok' | 'corrupt', data, error }
function readJsonFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { status: 'missing', data: undefined };
    return { status: 'corrupt', data: undefined, error: e };
  }
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1); // BOM
  if (!raw.trim()) return { status: 'corrupt', data: undefined, error: new Error('file is empty') };
  try {
    return { status: 'ok', data: JSON.parse(raw) };
  } catch (e) {
    return { status: 'corrupt', data: undefined, error: e };
  }
}

// Move an unreadable file aside (never delete it) so the user can recover it.
function quarantineFile(file) {
  const dest = `${file}.corrupt-${Date.now()}`;
  try {
    fs.renameSync(file, dest);
    return dest;
  } catch {
    try {
      fs.copyFileSync(file, dest);
      return dest;
    } catch {
      return null;
    }
  }
}

module.exports = { writeFileAtomic, writeJsonAtomic, readJsonFile, quarantineFile };
