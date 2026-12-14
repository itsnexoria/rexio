// Pure macro validation + normalisation. Imported macro JSON is untrusted, so
// everything that gets stored or played goes through here first.
const { KEY_NAME_SET } = require('./keyNames');

const LIMITS = {
  MAX_ACTIONS: 5000,
  MAX_WAIT_MS: 60 * 60 * 1000,        // 1 hour per wait step
  MAX_PIXEL_TIMEOUT_MS: 5 * 60 * 1000,
  MAX_TEXT_LEN: 2000,
  MAX_COORD: 100000,
  MAX_LOOPS: 1000000,
  MIN_SPEED: 0.1,
  MAX_SPEED: 10,
  MAX_NAME_LEN: 100,
  MAX_TAGS: 20,
  MAX_TAG_LEN: 32,
  MAX_COMBO_KEYS: 8,
  MAX_NEST_DEPTH: 5,
  MAX_JITTER_MS: 5000,
  MAX_JITTER_PX: 200,
  MIN_PIXEL_POLL_MS: 100,
  MAX_PIXEL_POLL_MS: 60000,
  MIN_WAIT_POLL_MS: 50,
  MAX_WAIT_POLL_MS: 10000,
  MAX_SCHEDULE_MINUTES: 7 * 24 * 60,
  MAX_FILE_BYTES: 5 * 1024 * 1024,
};

const ACTION_TYPES = ['moveMouse', 'mouseButton', 'keyboardKey', 'keyCombo', 'text', 'wait', 'waitForPixel', 'runMacro'];
const BUTTONS = ['left', 'right', 'middle'];
const METHODS = ['press', 'down', 'up'];
const HEX = /^#[0-9a-fA-F]{6}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID = /^[\w.-]{1,100}$/;
const ACCEL = /^[A-Za-z0-9]+(\+[A-Za-z0-9]+)*$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const hasControl = (s) => /[\u0000-\u001f\u007f]/.test(s);

function issue(level, step, message) {
  return { level, step, message };
}

function formatIssue(i) {
  return i.step ? `Step ${i.step}: ${i.message}` : i.message;
}

function numberInRange(v, min, max) {
  return isNum(v) && v >= min && v <= max;
}

function validateAction(a, step, out) {
  const err = (m) => out.push(issue('error', step, m));
  if (!isObj(a)) return err('This step is not a valid object.');
  if (!ACTION_TYPES.includes(a.type)) return err(`Unknown step type "${String(a.type).slice(0, 40)}".`);

  const coord = (label, v) => {
    if (!numberInRange(v, -LIMITS.MAX_COORD, LIMITS.MAX_COORD)) {
      err(`${label} must be a number between -${LIMITS.MAX_COORD} and ${LIMITS.MAX_COORD}.`);
    }
  };

  switch (a.type) {
    case 'moveMouse':
      coord('X', a.x); coord('Y', a.y);
      break;
    case 'mouseButton':
      if (!BUTTONS.includes(a.button)) err(`Mouse button must be one of ${BUTTONS.join(', ')}.`);
      if (!METHODS.includes(a.method)) err(`Mouse action must be one of ${METHODS.join(', ')}.`);
      coord('X', a.x); coord('Y', a.y);
      break;
    case 'keyboardKey':
      if (typeof a.key !== 'string' || !KEY_NAME_SET.has(a.key)) err(`Key "${String(a.key).slice(0, 20)}" is not a supported key name.`);
      if (!METHODS.includes(a.method)) err(`Key action must be one of ${METHODS.join(', ')}.`);
      break;
    case 'keyCombo':
      if (!Array.isArray(a.keys) || a.keys.length === 0) err('Key combo needs at least one key.');
      else if (a.keys.length > LIMITS.MAX_COMBO_KEYS) err(`Key combo can have at most ${LIMITS.MAX_COMBO_KEYS} keys.`);
      else {
        const bad = a.keys.filter((k) => typeof k !== 'string' || !KEY_NAME_SET.has(k));
        if (bad.length) err(`Key combo contains unsupported key(s): ${bad.map((k) => String(k).slice(0, 20)).join(', ')}.`);
      }
      break;
    case 'text':
      if (typeof a.text !== 'string') err('Text must be a string.');
      else if (a.text.length > LIMITS.MAX_TEXT_LEN) err(`Text can be at most ${LIMITS.MAX_TEXT_LEN} characters.`);
      break;
    case 'wait':
      if (!numberInRange(a.ms, 0, LIMITS.MAX_WAIT_MS)) err(`Wait duration must be between 0 and ${LIMITS.MAX_WAIT_MS} milliseconds.`);
      break;
    case 'waitForPixel':
      coord('X', a.x); coord('Y', a.y);
      if (typeof a.color !== 'string' || !HEX.test(a.color)) err('Color must look like #rrggbb.');
      if (!numberInRange(a.tolerance, 0, 255)) err('Tolerance must be between 0 and 255.');
      if (!numberInRange(a.timeoutMs, 0, LIMITS.MAX_PIXEL_TIMEOUT_MS)) err(`Timeout must be between 0 and ${LIMITS.MAX_PIXEL_TIMEOUT_MS} milliseconds.`);
      if (a.pollMs !== undefined && !numberInRange(a.pollMs, LIMITS.MIN_WAIT_POLL_MS, LIMITS.MAX_WAIT_POLL_MS)) {
        err(`Poll interval must be between ${LIMITS.MIN_WAIT_POLL_MS} and ${LIMITS.MAX_WAIT_POLL_MS} milliseconds.`);
      }
      break;
    case 'runMacro':
      if (typeof a.macroId !== 'string' || !ID.test(a.macroId)) err('Run Macro needs a valid macro selected.');
      break;
    default:
      break;
  }
  return undefined;
}

// Build { id -> macro } with the macro being validated standing in for its stored version.
function graphFor(macro, allMacros) {
  const rootId = macro.id || '__draft__';
  const byId = new Map();
  for (const m of allMacros || []) if (m && typeof m.id === 'string') byId.set(m.id, m);
  byId.set(rootId, macro);
  return { rootId, byId };
}

function childrenOf(m) {
  const ids = [];
  for (const a of Array.isArray(m?.actions) ? m.actions : []) {
    if (isObj(a) && a.type === 'runMacro' && typeof a.macroId === 'string') ids.push(a.macroId);
  }
  return ids;
}

// Finds a cycle reachable from `start`. Returns the id path (start ... repeated id) or null.
function findCycle(start, byId) {
  const stack = [];
  const onStack = new Set();
  const done = new Set();
  let found = null;
  const visit = (id) => {
    if (found) return;
    if (onStack.has(id)) {
      found = [...stack.slice(stack.indexOf(id)), id];
      return;
    }
    if (done.has(id) || !byId.has(id)) return;
    stack.push(id);
    onStack.add(id);
    for (const c of childrenOf(byId.get(id))) visit(c);
    stack.pop();
    onStack.delete(id);
    done.add(id);
  };
  visit(start);
  return found;
}

function nestDepth(id, byId, seen = new Set()) {
  if (seen.has(id) || !byId.has(id)) return 0;
  seen.add(id);
  let max = 0;
  for (const c of childrenOf(byId.get(id))) {
    if (byId.has(c)) max = Math.max(max, 1 + nestDepth(c, byId, new Set(seen)));
  }
  return max;
}

function validateSettings(m, out) {
  const err = (msg) => out.push(issue('error', null, msg));
  if (typeof m.name !== 'string' || !m.name.trim()) err('Macro needs a name.');
  else if (m.name.length > LIMITS.MAX_NAME_LEN) err(`Macro name can be at most ${LIMITS.MAX_NAME_LEN} characters.`);
  else if (hasControl(m.name)) err('Macro name contains control characters.');

  if (!Array.isArray(m.actions)) err('Macro has no step list.');
  else if (m.actions.length > LIMITS.MAX_ACTIONS) err(`Macro has ${m.actions.length} steps; the limit is ${LIMITS.MAX_ACTIONS}.`);

  if (!m.loopForever && !(Number.isInteger(m.loops) && m.loops >= 1 && m.loops <= LIMITS.MAX_LOOPS)) {
    err(`Repeat count must be a whole number between 1 and ${LIMITS.MAX_LOOPS}.`);
  }
  if (!numberInRange(m.speed, LIMITS.MIN_SPEED, LIMITS.MAX_SPEED)) err(`Speed must be between ${LIMITS.MIN_SPEED}x and ${LIMITS.MAX_SPEED}x.`);

  if (m.hotkey !== null && m.hotkey !== undefined) {
    if (typeof m.hotkey !== 'string' || m.hotkey.length > 60 || !ACCEL.test(m.hotkey)) err('Hotkey is not a valid shortcut.');
  }

  if (!Array.isArray(m.tags)) err('Tags must be a list.');
  else {
    if (m.tags.length > LIMITS.MAX_TAGS) err(`A macro can have at most ${LIMITS.MAX_TAGS} tags.`);
    if (m.tags.some((t) => typeof t !== 'string' || !t.trim() || t.length > LIMITS.MAX_TAG_LEN || hasControl(t))) {
      err(`Each tag must be 1–${LIMITS.MAX_TAG_LEN} characters.`);
    }
  }

  if (m.screenSize !== null && m.screenSize !== undefined) {
    const s = m.screenSize;
    const okDim = (v) => Number.isInteger(v) && v > 0 && v <= 100000;
    if (!isObj(s) || !okDim(s.width) || !okDim(s.height)) err('Recorded screen size is invalid.');
    else if (s.bounds !== undefined && s.bounds !== null) {
      const b = s.bounds;
      if (!isObj(b) || !okDim(b.width) || !okDim(b.height) || !Number.isInteger(b.x) || !Number.isInteger(b.y)
        || Math.abs(b.x) > 1e6 || Math.abs(b.y) > 1e6) err('Recorded display bounds are invalid.');
    }
  }
  if (m.targetDisplayId !== null && m.targetDisplayId !== undefined && !Number.isSafeInteger(m.targetDisplayId)) {
    err('Target display is invalid.');
  }

  if (m.jitter !== null && m.jitter !== undefined) {
    const j = m.jitter;
    if (!isObj(j) || !numberInRange(j.ms, 0, LIMITS.MAX_JITTER_MS) || !numberInRange(j.px, 0, LIMITS.MAX_JITTER_PX)) {
      err(`Humanize values must be ±0–${LIMITS.MAX_JITTER_MS} ms and ±0–${LIMITS.MAX_JITTER_PX} px.`);
    }
  }

  if (m.pixelTrigger !== null && m.pixelTrigger !== undefined) {
    const t = m.pixelTrigger;
    if (!isObj(t)) err('Pixel trigger is invalid.');
    else if (t.enabled) {
      if (!numberInRange(t.x, -LIMITS.MAX_COORD, LIMITS.MAX_COORD) || !numberInRange(t.y, -LIMITS.MAX_COORD, LIMITS.MAX_COORD)) err('Pixel trigger position is invalid.');
      if (typeof t.color !== 'string' || !HEX.test(t.color)) err('Pixel trigger color must look like #rrggbb.');
      if (!numberInRange(t.tolerance, 0, 255)) err('Pixel trigger tolerance must be between 0 and 255.');
      if (!numberInRange(t.pollMs, LIMITS.MIN_PIXEL_POLL_MS, LIMITS.MAX_PIXEL_POLL_MS)) {
        err(`Pixel trigger poll interval must be between ${LIMITS.MIN_PIXEL_POLL_MS} and ${LIMITS.MAX_PIXEL_POLL_MS} ms.`);
      }
    }
  }

  if (m.schedule !== null && m.schedule !== undefined) {
    const s = m.schedule;
    if (!isObj(s)) err('Schedule is invalid.');
    else if (s.enabled) {
      if (s.kind === 'interval') {
        if (!(Number.isInteger(s.intervalMinutes) && s.intervalMinutes >= 1 && s.intervalMinutes <= LIMITS.MAX_SCHEDULE_MINUTES)) {
          err(`Schedule interval must be a whole number of minutes between 1 and ${LIMITS.MAX_SCHEDULE_MINUTES}.`);
        }
      } else if (s.kind === 'time') {
        if (typeof s.atTime !== 'string' || !TIME.test(s.atTime)) err('Schedule time must look like HH:MM (24-hour).');
      } else {
        err('Schedule type must be "interval" or "time".');
      }
    }
  }
}

// Returns an array of { level: 'error'|'warning', step: number|null, message }.
function validateMacro(macro, allMacros = []) {
  const out = [];
  if (!isObj(macro)) return [issue('error', null, 'Not a valid macro.')];
  validateSettings(macro, out);

  const actions = Array.isArray(macro.actions) ? macro.actions.slice(0, LIMITS.MAX_ACTIONS) : [];
  actions.forEach((a, i) => validateAction(a, i + 1, out));

  const { rootId, byId } = graphFor(macro, allMacros);
  actions.forEach((a, i) => {
    if (!isObj(a) || a.type !== 'runMacro' || typeof a.macroId !== 'string') return;
    const label = a.macroName ? `"${String(a.macroName).slice(0, 60)}"` : 'a macro';
    if (a.macroId === rootId) {
      out.push(issue('error', i + 1, 'Run Macro points at the macro it is part of, which would loop forever.'));
    } else if (!byId.has(a.macroId)) {
      out.push(issue('error', i + 1, `Run Macro references ${label}, but that macro no longer exists.`));
    }
  });

  const cycle = findCycle(rootId, byId);
  if (cycle && !(cycle.length === 2 && cycle[0] === rootId && cycle[1] === rootId)) {
    const names = cycle.map((id) => (id === rootId ? macro.name || 'this macro' : byId.get(id)?.name || id));
    out.push(issue('error', null, `Run Macro steps form a cycle: ${names.join(' → ')}.`));
  } else if (!cycle) {
    const depth = nestDepth(rootId, byId);
    if (depth > LIMITS.MAX_NEST_DEPTH) {
      out.push(issue('error', null, `Macros are nested ${depth} levels deep; the limit is ${LIMITS.MAX_NEST_DEPTH}.`));
    }
  }

  if (macro.loopForever && !macro.hotkey && !macro.pixelTrigger?.enabled && !macro.schedule?.enabled) {
    out.push(issue('warning', null, 'This macro loops until stopped; press Stop or Ctrl+Shift+Esc to end it.'));
  }
  return out;
}

function hasErrors(issues) {
  return issues.some((i) => i.level === 'error');
}

// ---- normalisation: copy only whitelisted fields into fresh objects ----

function pick(src, keys) {
  const o = {};
  for (const k of keys) if (Object.prototype.hasOwnProperty.call(src, k)) o[k] = src[k];
  return o;
}

const ACTION_FIELDS = {
  moveMouse: ['x', 'y', 'relative'],
  mouseButton: ['button', 'method', 'x', 'y', 'relative'],
  keyboardKey: ['key', 'method'],
  keyCombo: ['keys'],
  text: ['text'],
  wait: ['ms'],
  waitForPixel: ['x', 'y', 'color', 'tolerance', 'timeoutMs', 'pollMs'],
  runMacro: ['macroId', 'macroName'],
};

function normalizeAction(a) {
  if (!isObj(a)) return a;
  const fields = ACTION_FIELDS[a.type];
  if (!fields) return { type: a.type };
  const o = { type: a.type, ...pick(a, fields) };
  if ('relative' in o) o.relative = Boolean(o.relative);
  if (Array.isArray(o.keys)) o.keys = o.keys.slice(0, LIMITS.MAX_COMBO_KEYS + 1);
  if (typeof o.macroName === 'string') o.macroName = o.macroName.slice(0, 100);
  return o;
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (const t of tags) {
    if (typeof t !== 'string') { out.push(t); continue; }
    const s = t.trim();
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
  }
  return out;
}

// Applies defaults to missing fields and copies only known fields. Invalid
// values are kept as-is so validateMacro can report them (nothing is silently
// "fixed" into something the user didn't write).
function normalizeMacro(input) {
  const src = isObj(input) ? input : {};
  const has = (k) => src[k] !== undefined && src[k] !== null;
  const rec = {
    id: typeof src.id === 'string' ? src.id : undefined,
    name: typeof src.name === 'string' ? src.name.trim() : (has('name') ? src.name : 'Untitled macro'),
    actions: Array.isArray(src.actions) ? src.actions.slice(0, LIMITS.MAX_ACTIONS + 1).map(normalizeAction) : src.actions,
    hotkey: typeof src.hotkey === 'string' && src.hotkey ? src.hotkey : (has('hotkey') ? src.hotkey : null),
    loops: has('loops') ? src.loops : 1,
    loopForever: Boolean(src.loopForever),
    speed: has('speed') ? src.speed : 1,
    scaleToScreen: src.scaleToScreen !== false,
    screenSize: isObj(src.screenSize)
      ? { ...pick(src.screenSize, ['displayId', 'width', 'height']), ...(isObj(src.screenSize.bounds) ? { bounds: pick(src.screenSize.bounds, ['x', 'y', 'width', 'height']) } : {}) }
      : (has('screenSize') ? src.screenSize : null),
    targetDisplayId: has('targetDisplayId') ? src.targetDisplayId : null,
    jitter: isObj(src.jitter) ? { enabled: Boolean(src.jitter.enabled), ms: src.jitter.ms, px: src.jitter.px } : (has('jitter') ? src.jitter : null),
    pixelTrigger: isObj(src.pixelTrigger) ? pick({ ...src.pixelTrigger, enabled: Boolean(src.pixelTrigger.enabled) }, ['enabled', 'x', 'y', 'color', 'tolerance', 'pollMs']) : (has('pixelTrigger') ? src.pixelTrigger : null),
    schedule: isObj(src.schedule) ? pick({ ...src.schedule, enabled: Boolean(src.schedule.enabled) }, ['enabled', 'kind', 'intervalMinutes', 'atTime']) : (has('schedule') ? src.schedule : null),
    confirmBeforeRun: Boolean(src.confirmBeforeRun),
    tags: normalizeTags(src.tags),
  };
  if (rec.screenSize && isObj(rec.screenSize) && Number.isInteger(rec.screenSize.displayId) === false) delete rec.screenSize.displayId;
  return rec;
}

// Ensures a persisted record from disk (possibly older/hand-edited) is at least
// structurally safe to list. Returns null if it can't be salvaged.
function salvageStoredMacro(m) {
  if (!isObj(m) || typeof m.id !== 'string' || !ID.test(m.id) || !Array.isArray(m.actions)) return null;
  const rec = normalizeMacro(m);
  rec.id = m.id;
  if (typeof rec.name !== 'string' || !rec.name) rec.name = 'Untitled macro';
  if (isObj(m.lastRun)) {
    rec.lastRun = {
      at: isNum(m.lastRun.at) ? m.lastRun.at : 0,
      ok: Boolean(m.lastRun.ok),
      error: typeof m.lastRun.error === 'string' ? m.lastRun.error.slice(0, 300) : null,
      durationMs: isNum(m.lastRun.durationMs) ? m.lastRun.durationMs : 0,
    };
  }
  if (isObj(m.stats)) {
    const n = (v) => (isNum(v) && v >= 0 ? v : 0);
    rec.stats = { runCount: n(m.stats.runCount), successCount: n(m.stats.successCount), failCount: n(m.stats.failCount), totalMs: n(m.stats.totalMs) };
  }
  if (isNum(m.updatedAt)) rec.updatedAt = m.updatedAt;
  return rec;
}

module.exports = {
  LIMITS, validateMacro, validateAction, hasErrors, formatIssue,
  normalizeMacro, normalizeAction, salvageStoredMacro, findCycle, isObj, ACCEL,
};
