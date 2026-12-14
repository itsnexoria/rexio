const path = require('path');
const { writeJsonAtomic, readJsonFile, quarantineFile } = require('./atomicFile');
const notices = require('./notices');

const defaults = {
  minimizeToTray: true,
  showTrayIcon: true,
  showRobux: true,
  theme: 'dark',
  accent: 'crimson',
  density: 'cozy',
  confirmLaunchAll: true,
  notifyExpiry: true,
  bulkLaunchDelaySec: 2,
};
// String/number settings that only accept a fixed set of values.
const ALLOWED = {
  theme: ['dark', 'light', 'system'],
  accent: ['crimson', 'violet', 'azure', 'emerald', 'amber', 'rose'],
  density: ['cozy', 'compact'],
  bulkLaunchDelaySec: [1, 2, 3, 5, 10],
};
const KEYS = new Set(Object.keys(defaults));
const valid = (key, v) => typeof v === typeof defaults[key] && (!ALLOWED[key] || ALLOWED[key].includes(v));

function createAppSettings({ getDir, log = { error() {} } }) {
  const file = () => path.join(getDir(), 'app-settings.json');
  let cache = null;

  function load() {
    if (cache) return cache;
    const r = readJsonFile(file());
    let data = {};
    if (r.status === 'ok' && r.data && typeof r.data === 'object' && !Array.isArray(r.data)) data = r.data;
    else if (r.status === 'corrupt' || r.status === 'ok') {
      const moved = quarantineFile(file());
      log.error(`app-settings.json unreadable; moved to ${moved}`);
      notices.push('error', 'Your app settings file was unreadable, so defaults were restored (a copy was kept).');
    }
    cache = { ...defaults };
    for (const k of KEYS) if (valid(k, data[k])) cache[k] = data[k];
    return cache;
  }

  return {
    get(key) {
      if (!KEYS.has(key)) throw new Error(`Unknown setting "${key}"`);
      return load()[key];
    },
    set(key, value) {
      if (!KEYS.has(key)) throw new Error(`Unknown setting "${key}"`);
      if (typeof value !== typeof defaults[key]) throw new Error(`Setting "${key}" must be ${typeof defaults[key]}`);
      if (!valid(key, value)) throw new Error(`Setting "${key}" must be one of: ${ALLOWED[key].join(', ')}`);
      const next = { ...load(), [key]: value };
      writeJsonAtomic(file(), next);
      cache = next;
    },
    KEYS,
  };
}

let shared = null;
function def() {
  if (!shared) {
    const { app } = require('electron');
    shared = createAppSettings({ getDir: () => app.getPath('userData'), log: require('./logger') });
  }
  return shared;
}

module.exports = { createAppSettings, KEYS, ALLOWED, defaults, get: (k) => def().get(k), set: (k, v) => def().set(k, v) };
