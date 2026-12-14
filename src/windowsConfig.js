const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFileAtomic } = require('./atomicFile');
const { validateFlags } = require('./flags');

class ConfigError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const defaultVersionsDir = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Roblox', 'Versions');

function friendlyIo(e, file) {
  if (e.code === 'EACCES' || e.code === 'EPERM') return new ConfigError('PERMISSION', `Rexio isn't allowed to write ${file} (${e.code}). Close Roblox and try again.`);
  return new ConfigError('IO', `Couldn't access ${file}: ${e.message}`);
}

function createWindowsConfig({ versionsDir = defaultVersionsDir } = {}) {
  // Roblox keeps old version folders around after updating; the live one is the
  // folder whose RobloxPlayerBeta.exe was written most recently.
  function findVersionFolder() {
    const dir = versionsDir();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      throw new ConfigError('NOT_INSTALLED', "Roblox installation not found. Install Roblox and launch it at least once.");
    }
    const candidates = [];
    for (const d of entries) {
      try {
        const exe = path.join(dir, d.name, 'RobloxPlayerBeta.exe');
        candidates.push({ folder: path.join(dir, d.name), mtime: fs.statSync(exe).mtimeMs });
      } catch { /* not a client folder */ }
    }
    if (!candidates.length) throw new ConfigError('NOT_INSTALLED', 'Roblox installation not found. Install Roblox and launch it at least once.');
    return candidates.sort((a, b) => b.mtime - a.mtime)[0].folder;
  }

  const configPath = () => path.join(findVersionFolder(), 'ClientSettings', 'ClientAppSettings.json');

  // Windows stores flags flat ({"Flag":"Value"}). Wrapped as { fflags } so the
  // renderer's editor works unchanged.
  function load() {
    const p = configPath();
    let flags = {};
    if (fs.existsSync(p)) {
      let raw;
      try { raw = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '').trim(); } catch (e) { throw friendlyIo(e, p); }
      if (raw) {
        try { flags = JSON.parse(raw); } catch (e) {
          throw new ConfigError('INVALID_JSON', `ClientAppSettings.json isn't valid JSON (${e.message}). Rexio won't overwrite it — fix or delete the file.`);
        }
        if (flags === null || typeof flags !== 'object' || Array.isArray(flags)) throw new ConfigError('INVALID_JSON', 'ClientAppSettings.json must be a JSON object.');
      }
    }
    return { header: '', config: { fflags: flags }, file: p };
  }

  function save(edits) {
    const v = validateFlags(edits && edits.fflags);
    if (!v.ok) throw new ConfigError('INVALID', `Not saved. ${v.errors.slice(0, 3).join(' ')}${v.errors.length > 3 ? ` (+${v.errors.length - 3} more)` : ''}`);
    const p = configPath();
    load(); // refuse to overwrite a file that is currently unparseable
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      writeFileAtomic(p, JSON.stringify(v.fflags, null, 4));
    } catch (e) {
      throw friendlyIo(e, p);
    }
  }

  return { load, save, configPath, findVersionFolder };
}

module.exports = { ...createWindowsConfig(), createWindowsConfig, ConfigError };
