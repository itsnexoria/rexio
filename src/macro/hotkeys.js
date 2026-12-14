const { KEY_NAME_SET } = require('./keyNames');

// Reserved for the emergency release-all shortcut (see main.js) — a macro can
// never claim it, so there's always a way out of a stuck loop.
const RESERVED_ACCELERATOR = 'CommandOrControl+Shift+Escape';
const DEBOUNCE_MS = 300; // key auto-repeat re-fires triggers; ignore rapid repeats

const norm = (a) => a.toLowerCase().replace(/commandorcontrol|cmdorctrl|control/g, 'ctrl');

const ACCEL_TO_KEY = { Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight' };
const MODIFIER_KEYS = new Set(['Shift', 'ShiftRight', 'Ctrl', 'CtrlRight', 'Alt', 'AltRight', 'Meta', 'MetaRight', 'CapsLock']);

// A trigger with no modifier ("R", "F6", "Space") is a *bare key*. Returns its macro key name, or null.
function bareKeyName(accel) {
  if (typeof accel !== 'string' || accel.includes('+')) return null;
  const k = ACCEL_TO_KEY[accel] || (accel.length === 1 ? accel.toUpperCase() : accel);
  return KEY_NAME_SET.has(k) && !MODIFIER_KEYS.has(k) ? k : null;
}

// Two ways to fire a macro from the keyboard:
//  * Combos with Ctrl/Alt/Shift/Super use the OS global-shortcut API. That API *grabs* the
//    combination system-wide (other apps never see it).
//  * Bare keys must NOT be grabbed, or the key would stop working everywhere (and Rexio's own
//    simulated presses of it would be swallowed). They are observed through the global input
//    hook instead, so the key still reaches whatever app has focus.
// `isSuppressed()` lets the app ignore key events it generated itself or typed into its own window.
function createHotkeys({ getShortcut, hook = null, isSuppressed = () => false, log = { error() {} }, now = Date.now } = {}) {
  const registered = new Map(); // macroId -> accelerator currently registered with the OS
  const lastFired = new Map();
  const bare = new Map();       // macro key name -> macroId
  let listening = false;
  let dispatch = () => {};

  function fire(macroId) {
    const t = now();
    const last = lastFired.get(macroId);
    if (last !== undefined && t - last < DEBOUNCE_MS) return;
    lastFired.set(macroId, t);
    Promise.resolve()
      .then(() => dispatch(macroId))
      .catch((e) => log.error(`hotkey trigger ${macroId}: ${e.message}`));
  }

  const onKeydown = (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return; // Ctrl+R etc. is a different shortcut
    const name = hook.nameOf(e);
    if (!name) return;
    const macroId = bare.get(name);
    if (!macroId || isSuppressed()) return;
    fire(macroId);
  };

  function stopListening() {
    if (!listening) return;
    listening = false;
    try { hook.off(onKeydown); } catch { /* ignore */ }
    try { hook.release(); } catch { /* ignore */ }
  }

  function unregisterOurs() {
    const gs = getShortcut();
    for (const accel of registered.values()) {
      try { gs.unregister(accel); } catch { /* already gone */ }
    }
    registered.clear();
    stopListening();
    bare.clear();
  }

  // Returns { failures: [{ macroId, hotkey, reason }] } so failures are never silent.
  function syncAll(macros, onTrigger) {
    unregisterOurs();
    dispatch = onTrigger;
    const gs = getShortcut();
    const failures = [];
    const claimed = new Map(); // normalised accelerator -> macro name
    const pendingBare = [];

    for (const macro of macros) {
      const hk = macro.hotkey;
      if (!hk) continue;
      if (hk === RESERVED_ACCELERATOR) {
        failures.push({ macroId: macro.id, hotkey: hk, reason: 'reserved for the emergency release shortcut' });
        continue;
      }
      const key = norm(hk);
      if (claimed.has(key)) {
        failures.push({ macroId: macro.id, hotkey: hk, reason: `already used by "${claimed.get(key)}"` });
        continue;
      }

      const bareName = hook ? bareKeyName(hk) : null;
      if (bareName) {
        claimed.set(key, macro.name);
        bare.set(bareName, macro.id);
        pendingBare.push(macro);
        continue;
      }

      try {
        const ok = gs.register(hk, () => fire(macro.id));
        if (ok && gs.isRegistered(hk)) {
          registered.set(macro.id, hk);
          claimed.set(key, macro.name);
        } else {
          failures.push({ macroId: macro.id, hotkey: hk, reason: 'the OS or another app already uses this shortcut (or global shortcuts are unavailable, e.g. on Wayland)' });
        }
      } catch (e) {
        failures.push({ macroId: macro.id, hotkey: hk, reason: `not a valid shortcut (${e.message})` });
      }
    }

    if (pendingBare.length) {
      try {
        hook.acquire();
        hook.on(onKeydown);
        listening = true;
      } catch (e) {
        bare.clear();
        pendingBare.forEach((m) => failures.push({ macroId: m.id, hotkey: m.hotkey, reason: `global key listening is unavailable (${e.message})` }));
      }
    }

    for (const f of failures) log.error(`hotkey ${f.hotkey} for ${f.macroId} not registered: ${f.reason}`);
    return { failures };
  }

  return { syncAll, unregisterAll: unregisterOurs };
}

let suppressor = () => false;

// Lazily wired to the real input hook so requiring this module never loads native code.
const realHook = {
  acquire: () => require('./native').hookAcquire(),
  release: () => require('./native').hookRelease(),
  on: (cb) => require('./native').getUiohook().uIOhook.on('keydown', cb),
  off: (cb) => require('./native').getUiohook().uIOhook.removeListener('keydown', cb),
  nameOf: (e) => require('./keymap').uiohookCodeToName(e.keycode),
};

const shared = createHotkeys({
  getShortcut: () => require('electron').globalShortcut,
  hook: realHook,
  isSuppressed: () => suppressor(),
  log: require('../logger'),
});

module.exports = {
  createHotkeys, bareKeyName, RESERVED_ACCELERATOR,
  syncAll: shared.syncAll, unregisterAll: shared.unregisterAll,
  setSuppressor: (fn) => { suppressor = fn; },
};
