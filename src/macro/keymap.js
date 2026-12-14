// uiohook-napi identifies keys by numeric keycode; nut-js identifies them by a
// `Key` enum. Both are keyed off a common human-readable name so stored macro
// JSON is portable. Tables are built lazily so a missing native module can't
// stop the app from starting.
const { KEY_NAMES } = require('./keyNames');
const native = require('./native');

let uiohookToName = null;
let nameToNut = null;

const UIOHOOK_NAME_ALIASES = {
  Ctrl: 'Ctrl', CtrlRight: 'CtrlRight',
  Alt: 'Alt', AltRight: 'AltRight',
  Shift: 'Shift', ShiftRight: 'ShiftRight',
  Meta: 'Meta', MetaRight: 'MetaRight',
};

function buildNut() {
  if (nameToNut) return nameToNut;
  const { Key } = native.getNut();
  const map = {
    Space: Key.Space, Enter: Key.Return, Escape: Key.Escape, Tab: Key.Tab,
    Backspace: Key.Backspace, Delete: Key.Delete, Insert: Key.Insert,
    Home: Key.Home, End: Key.End, PageUp: Key.PageUp, PageDown: Key.PageDown,
    ArrowUp: Key.Up, ArrowDown: Key.Down, ArrowLeft: Key.Left, ArrowRight: Key.Right,
    Shift: Key.LeftShift, ShiftRight: Key.RightShift,
    Ctrl: Key.LeftControl, CtrlRight: Key.RightControl,
    Alt: Key.LeftAlt, AltRight: Key.RightAlt,
    Meta: Key.LeftSuper, MetaRight: Key.RightSuper,
    CapsLock: Key.CapsLock,
  };
  for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') map[c] = Key[c];
  for (let d = 0; d <= 9; d++) map[String(d)] = Key[`Num${d}`];
  for (let f = 1; f <= 12; f++) map[`F${f}`] = Key[`F${f}`];
  const missing = KEY_NAMES.filter((n) => map[n] === undefined);
  if (missing.length) throw new Error(`keymap is missing nut-js keys for: ${missing.join(', ')}`);
  nameToNut = map;
  return map;
}

function uiohookCodeToName(keycode) {
  if (!uiohookToName) {
    const { UiohookKey } = native.getUiohook();
    uiohookToName = Object.fromEntries(Object.entries(UiohookKey).map(([k, v]) => [v, k]));
  }
  const raw = uiohookToName[keycode];
  return UIOHOOK_NAME_ALIASES[raw] || raw || null;
}

function nameToNutKey(name) {
  const v = buildNut()[name];
  return v === undefined ? null : v;
}

const MOUSE_BUTTON_NAMES = { 1: 'left', 2: 'right', 3: 'middle' };

module.exports = { uiohookCodeToName, nameToNutKey, MOUSE_BUTTON_NAMES, KEY_NAMES };
