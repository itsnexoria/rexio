const fs = require('fs');
const path = require('path');

const MAX_BYTES = 512 * 1024;

// Secrets must never reach the log: Roblox session cookies, auth tickets and
// anything that looks like a long opaque token.
function redact(text) {
  return String(text)
    .replace(/\.ROBLOSECURITY=[^;\s]+/gi, '.ROBLOSECURITY=[redacted]')
    .replace(/_\|WARNING:[^\s;'"]+/g, '[redacted-cookie]')
    .replace(/gameinfo:[^+\s]+/gi, 'gameinfo:[redacted]')
    .replace(/(rbx-authentication-ticket["':=\s]+)[^\s"',;]+/gi, '$1[redacted]')
    .replace(/[A-Za-z0-9_\-|%.]{120,}/g, '[redacted-token]');
}

function logPath() {
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'rexio.log');
}

// Keeps the previous log as rexio.log.1 instead of reading the whole file back in.
function rotateIfNeeded(p) {
  try {
    if (fs.statSync(p).size > MAX_BYTES) fs.renameSync(p, `${p}.1`);
  } catch { /* no log yet */ }
}

function write(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] ${redact(message)}\n`;
  try {
    const p = logPath();
    rotateIfNeeded(p);
    fs.appendFileSync(p, line);
  } catch {
    // Outside Electron (tests) or an unwritable profile: logging must never crash the app.
    if (process.env.REXIO_LOG_STDERR) process.stderr.write(line);
  }
}

module.exports = {
  info: (m) => write('INFO', m),
  error: (m) => write('ERROR', m instanceof Error ? m.stack || m.message : String(m)),
  path: logPath,
  redact,
};
