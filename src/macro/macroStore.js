const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeJsonAtomic, readJsonFile, quarantineFile } = require('../atomicFile');
const notices = require('../notices');
const V = require('./validate');

const MAX_VERSIONS_PER_MACRO = 10;
const MAX_MACROS = 1000;

// Factory so tests can point the store at a temp directory. Macro fields are
// documented in validate.js; see normalizeMacro for the accepted shape.
function createMacroStore({ getDir, log = { error() {}, info() {} } }) {
  const filePath = () => path.join(getDir(), 'macros.json');
  const versionsPath = () => path.join(getDir(), 'macro-versions.json');
  let cache = null; // { sig, list }
  const clone = (v) => structuredClone(v);

  function sigOf(file) {
    try {
      const s = fs.statSync(file);
      return `${s.mtimeMs}:${s.size}`;
    } catch {
      return 'missing';
    }
  }

  function readAll() {
    const file = filePath();
    const sig = sigOf(file);
    if (cache && cache.sig === sig) return clone(cache.list);

    const r = readJsonFile(file);
    let list = [];
    if (r.status === 'corrupt' || (r.status === 'ok' && !Array.isArray(r.data))) {
      const moved = quarantineFile(file);
      log.error(`macros.json unreadable (${r.error ? r.error.message : 'not a list'}); moved to ${moved}`);
      notices.push('error', `Your macros file was unreadable and was set aside${moved ? ` as ${path.basename(moved)}` : ''}. Macros were reset to empty.`);
    } else if (r.status === 'ok') {
      const salvaged = r.data.map((m) => V.salvageStoredMacro(m));
      const dropped = salvaged.filter((m) => !m).length;
      list = salvaged.filter(Boolean);
      if (dropped) {
        fs.copyFile(file, `${file}.dropped-${Date.now()}`, () => {});
        log.error(`macros.json: ignored ${dropped} malformed macro record(s)`);
        notices.push('error', `${dropped} malformed macro(s) in your macro file were ignored (a copy of the file was kept).`);
      }
    }
    cache = { sig: sigOf(file), list };
    return clone(list);
  }

  function writeAll(list) {
    writeJsonAtomic(filePath(), list);
    cache = { sig: sigOf(filePath()), list: clone(list) };
  }

  function readVersions() {
    const r = readJsonFile(versionsPath());
    if (r.status === 'ok' && V.isObj(r.data)) {
      const out = {};
      for (const [id, arr] of Object.entries(r.data)) {
        if (!Array.isArray(arr)) continue;
        out[id] = arr.filter((v) => V.isObj(v) && Number.isFinite(v.at) && typeof v.name === 'string' && Array.isArray(v.actions));
      }
      return out;
    }
    if (r.status === 'corrupt') {
      const moved = quarantineFile(versionsPath());
      log.error(`macro-versions.json unreadable; moved to ${moved}`);
      notices.push('error', 'Macro version history was unreadable and was reset (a copy was kept).');
    }
    return {};
  }

  const writeVersions = (all) => writeJsonAtomic(versionsPath(), all);

  function snapshotVersion(macro) {
    const all = readVersions();
    const list = all[macro.id] || [];
    const last = list[list.length - 1];
    if (last && last.name === macro.name && JSON.stringify(last.actions) === JSON.stringify(macro.actions)) return;
    list.push({ at: Date.now(), name: macro.name, actions: macro.actions });
    while (list.length > MAX_VERSIONS_PER_MACRO) list.shift();
    all[macro.id] = list;
    writeVersions(all);
  }

  const newId = () => `macro_${crypto.randomUUID()}`;
  const listMacros = () => readAll();
  const getMacro = (id) => readAll().find((m) => m.id === id) || null;
  const getVersions = (id) => (readVersions()[id] || []).slice().reverse();

  // Validates against the *other* macros so cycles/missing references are caught before storing.
  function validate(macro, macros = readAll()) {
    return V.validateMacro(macro, macros);
  }

  // Returns { ok, macro, issues }. Nothing is written unless there are no errors.
  function saveMacro(input) {
    const macros = readAll();
    const rec = V.normalizeMacro(input);
    const idx = rec.id ? macros.findIndex((m) => m.id === rec.id) : -1;
    if (idx < 0 && macros.length >= MAX_MACROS) {
      return { ok: false, macro: null, issues: [{ level: 'error', step: null, message: `You can store at most ${MAX_MACROS} macros.` }] };
    }
    if (!rec.id) rec.id = newId();
    const issues = V.validateMacro(rec, macros);
    if (V.hasErrors(issues)) return { ok: false, macro: null, issues };

    // Only keep history when the steps or name actually change (settings-only saves aren't versions).
    if (idx >= 0 && (macros[idx].name !== rec.name || JSON.stringify(macros[idx].actions) !== JSON.stringify(rec.actions))) {
      snapshotVersion(macros[idx]);
    }
    rec.updatedAt = Date.now();
    const next = idx >= 0 ? { ...macros[idx], ...rec } : rec;
    if (idx >= 0) macros[idx] = next;
    else macros.push(next);
    writeAll(macros);
    return { ok: true, macro: next, issues };
  }

  // Imported macros always get a fresh id so importing never overwrites an existing macro.
  // Hotkeys/triggers are dropped on import: an imported file must not start firing on its own.
  function importMacro(data) {
    const rec = V.normalizeMacro(data);
    rec.id = undefined;
    rec.hotkey = null;
    if (rec.pixelTrigger) rec.pixelTrigger = { ...rec.pixelTrigger, enabled: false };
    if (rec.schedule) rec.schedule = { ...rec.schedule, enabled: false };
    // Nested references only mean something for macros that exist on this machine.
    const macros = readAll();
    const known = new Set(macros.map((m) => m.id));
    const orphaned = Array.isArray(rec.actions)
      ? rec.actions.filter((a) => a && a.type === 'runMacro' && !known.has(a.macroId)).length
      : 0;
    const result = saveMacro(rec);
    if (result.ok && orphaned) {
      result.issues.push({ level: 'warning', step: null, message: `${orphaned} "Run Macro" step(s) point at macros that don't exist here and won't run anything.` });
    }
    return result;
  }

  function restoreVersion(id, versionAt) {
    const version = (readVersions()[id] || []).find((v) => v.at === versionAt);
    const current = getMacro(id);
    if (!version || !current) return { ok: false, macro: null, issues: [{ level: 'error', step: null, message: 'That version no longer exists.' }] };
    return saveMacro({ ...current, name: version.name, actions: version.actions });
  }

  function setLastRun(id, result) {
    const macros = readAll();
    const idx = macros.findIndex((m) => m.id === id);
    if (idx < 0) return null;
    const dur = Number.isFinite(result.durationMs) ? result.durationMs : 0;
    macros[idx].lastRun = { at: Date.now(), ok: Boolean(result.ok), error: result.error ? String(result.error).slice(0, 300) : null, durationMs: dur };
    const stats = macros[idx].stats || { runCount: 0, successCount: 0, failCount: 0, totalMs: 0 };
    stats.runCount += 1;
    if (result.ok) stats.successCount += 1;
    else stats.failCount += 1;
    stats.totalMs += dur;
    macros[idx].stats = stats;
    writeAll(macros);
    return macros[idx];
  }

  function deleteMacros(ids) {
    const set = new Set(ids);
    let macros = readAll().filter((m) => !set.has(m.id));
    // Steps that referenced a deleted macro keep their id (validation flags them); nothing else to clean.
    writeAll(macros);
    const all = readVersions();
    ids.forEach((id) => delete all[id]);
    writeVersions(all);
    return macros;
  }

  function bulkAddTag(ids, tag) {
    const t = typeof tag === 'string' ? tag.trim() : '';
    if (!t || t.length > V.LIMITS.MAX_TAG_LEN || /[\u0000-\u001f]/.test(t)) throw new Error(`Tag must be 1–${V.LIMITS.MAX_TAG_LEN} characters.`);
    const set = new Set(ids);
    const macros = readAll();
    macros.forEach((m) => {
      if (!set.has(m.id)) return;
      const tags = m.tags || [];
      if (tags.some((x) => x.toLowerCase() === t.toLowerCase())) return;
      if (tags.length >= V.LIMITS.MAX_TAGS) return;
      m.tags = [...tags, t];
    });
    writeAll(macros);
    return macros;
  }

  function setHotkey(id, hotkey) {
    const macros = readAll();
    const idx = macros.findIndex((m) => m.id === id);
    if (idx < 0) return null;
    macros[idx].hotkey = hotkey || null;
    writeAll(macros);
    return macros[idx];
  }

  return {
    listMacros, getMacro, saveMacro, importMacro, setLastRun, setHotkey, validate,
    deleteMacro: (id) => deleteMacros([id]), bulkDelete: (ids) => deleteMacros(ids),
    bulkAddTag, getVersions, restoreVersion, rawFilePath: filePath,
  };
}

let defaultStore = null;
function def() {
  if (!defaultStore) {
    const { app } = require('electron');
    defaultStore = createMacroStore({ getDir: () => app.getPath('userData'), log: require('../logger') });
  }
  return defaultStore;
}

module.exports = new Proxy({ createMacroStore }, {
  get(target, prop) {
    if (prop in target) return target[prop];
    return def()[prop];
  },
});
