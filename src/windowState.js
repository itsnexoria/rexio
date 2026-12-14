// Remembers window size/position between runs. Best effort: a bad file is ignored.
const path = require('path');
const { writeJsonAtomic, readJsonFile } = require('./atomicFile');

const DEFAULTS = { width: 1040, height: 720 };
const MIN = { width: 760, height: 520 };

function sanitize(v) {
  if (!v || typeof v !== 'object') return { ...DEFAULTS };
  const num = (n) => (Number.isFinite(n) ? Math.round(n) : null);
  const width = num(v.width); const height = num(v.height);
  const out = {
    width: width && width >= MIN.width && width <= 10000 ? width : DEFAULTS.width,
    height: height && height >= MIN.height && height <= 10000 ? height : DEFAULTS.height,
  };
  const x = num(v.x); const y = num(v.y);
  if (x !== null && y !== null && Math.abs(x) < 20000 && Math.abs(y) < 20000) { out.x = x; out.y = y; }
  if (v.maximized === true) out.maximized = true;
  return out;
}

function createWindowState({ getDir }) {
  const file = () => path.join(getDir(), 'window-state.json');
  const load = () => { const r = readJsonFile(file()); return sanitize(r.status === 'ok' ? r.data : null); };
  const save = (state) => { try { writeJsonAtomic(file(), sanitize(state)); } catch { /* cosmetic */ } };
  return { load, save };
}

module.exports = { createWindowState, sanitize, DEFAULTS, MIN };
