const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFileAtomic } = require('./atomicFile');
const { applySoberEdits } = require('./flags');

const DEFAULT_PATH = path.join(os.homedir(), '.var/app/org.vinegarhq.Sober/config/sober/config.json');

class ConfigError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function friendlyIo(e, file) {
  if (e.code === 'ENOENT') return new ConfigError('MISSING', `Sober's config doesn't exist yet (${file}). Launch Sober once so it creates it.`);
  if (e.code === 'EACCES' || e.code === 'EPERM') return new ConfigError('PERMISSION', `Rexio isn't allowed to access ${file} (${e.code}). Check the file's permissions.`);
  if (e.code === 'EROFS') return new ConfigError('PERMISSION', `${file} is on a read-only file system.`);
  return new ConfigError('IO', `Couldn't access ${file}: ${e.message}`);
}

// Sober may put comment lines before the JSON object; they're preserved on save.
function splitHeader(raw) {
  const lines = raw.split('\n');
  const startIdx = lines.findIndex((l) => l.trim().startsWith('{'));
  return {
    header: startIdx === -1 ? '' : lines.slice(0, startIdx).join('\n'),
    jsonText: startIdx === -1 ? raw : lines.slice(startIdx).join('\n'),
  };
}

function createSoberConfig({ configPath = DEFAULT_PATH } = {}) {
  function load() {
    let raw;
    try { raw = fs.readFileSync(configPath, 'utf8'); } catch (e) { throw friendlyIo(e, configPath); }
    const { header, jsonText } = splitHeader(raw);
    let config;
    try { config = JSON.parse(jsonText); } catch (e) {
      throw new ConfigError('INVALID_JSON', `Sober's config.json isn't valid JSON (${e.message}). Rexio won't touch it — fix the file, or delete it and let Sober regenerate it.`);
    }
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new ConfigError('INVALID_JSON', "Sober's config.json isn't a JSON object.");
    return { header, config, file: configPath };
  }

  // Re-reads the current file, applies validated edits onto it, and swaps it in atomically.
  function save(edits) {
    const current = load(); // also refuses to overwrite a file that is currently unparseable
    const applied = applySoberEdits(current.config, edits);
    if (!applied.ok) throw new ConfigError('INVALID', `Not saved. ${applied.errors.slice(0, 3).join(' ')}${applied.errors.length > 3 ? ` (+${applied.errors.length - 3} more)` : ''}`);
    try {
      fs.copyFileSync(configPath, `${configPath}.rexio-bak`);
      const head = current.header ? `${current.header}\n` : '';
      writeFileAtomic(configPath, head + JSON.stringify(applied.config, null, 4) + '\n');
    } catch (e) {
      throw friendlyIo(e, configPath);
    }
  }

  return { load, save, configPath };
}

module.exports = { ...createSoberConfig(), createSoberConfig, ConfigError, splitHeader };
