// Key names a macro may reference. Pure data — no native modules — so the
// validator (and its tests) work even where nut-js/uiohook can't load.
// keymap.js checks at load time that every name here has a nut-js mapping.
const KEY_NAMES = [
  'A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','X','Y','Z',
  '0','1','2','3','4','5','6','7','8','9',
  'F1','F2','F3','F4','F5','F6','F7','F8','F9','F10','F11','F12',
  'Space','Enter','Escape','Tab','Backspace','Delete','Insert','Home','End','PageUp','PageDown',
  'ArrowUp','ArrowDown','ArrowLeft','ArrowRight',
  'Shift','ShiftRight','Ctrl','CtrlRight','Alt','AltRight','Meta','MetaRight','CapsLock',
];

module.exports = { KEY_NAMES, KEY_NAME_SET: new Set(KEY_NAMES) };
