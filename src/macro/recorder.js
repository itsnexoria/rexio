const native = require('./native');
const { uiohookCodeToName, nameToNutKey, MOUSE_BUTTON_NAMES } = require('./keymap');
const { LIMITS } = require('./validate');

// uiohook fires mousemove on every pixel; keep one sample per interval.
const MOUSEMOVE_SAMPLE_MS = 40;
// Gaps shorter than this aren't worth a 'wait' step.
const MIN_WAIT_MS = 15;

let recording = false;
let truncated = false;
let actions = [];
let lastEventAt = 0;
let lastMouseMoveSampleAt = 0;
let hookAcquired = false;

function push(a) {
  if (actions.length >= LIMITS.MAX_ACTIONS) { truncated = true; return; }
  actions.push(a);
}

function pushWaitIfNeeded(now) {
  if (!lastEventAt) { lastEventAt = now; return; }
  const gap = Math.min(now - lastEventAt, LIMITS.MAX_WAIT_MS);
  if (gap >= MIN_WAIT_MS) push({ type: 'wait', ms: gap });
  lastEventAt = now;
}

// Keys with no playback mapping are dropped at record time (playback would skip them anyway).
function recordKey(e, method) {
  const now = Date.now();
  const key = uiohookCodeToName(e.keycode);
  if (!key || nameToNutKey(key) == null) return;
  pushWaitIfNeeded(now);
  push({ type: 'keyboardKey', key, method });
}

const onKeydown = (e) => recordKey(e, 'down');
const onKeyup = (e) => recordKey(e, 'up');

function recordButton(e, method) {
  pushWaitIfNeeded(Date.now());
  push({ type: 'mouseButton', button: MOUSE_BUTTON_NAMES[e.button] || 'left', method, x: Math.round(e.x), y: Math.round(e.y) });
}

const onMousedown = (e) => recordButton(e, 'down');
const onMouseup = (e) => recordButton(e, 'up');

function onMousemove(e) {
  const now = Date.now();
  if (now - lastMouseMoveSampleAt < MOUSEMOVE_SAMPLE_MS) return;
  lastMouseMoveSampleAt = now;
  pushWaitIfNeeded(now);
  push({ type: 'moveMouse', x: Math.round(e.x), y: Math.round(e.y), relative: false });
}

function detach(hook) {
  hook.removeListener('keydown', onKeydown);
  hook.removeListener('keyup', onKeyup);
  hook.removeListener('mousedown', onMousedown);
  hook.removeListener('mouseup', onMouseup);
  hook.removeListener('mousemove', onMousemove);
}

// Throws if the hook can't start (e.g. Wayland / missing libs) — recording
// state is only set once the hook is really running, so it can't get stuck "on".
function start() {
  if (recording) return;
  const { uIOhook } = native.getUiohook();
  actions = [];
  truncated = false;
  lastEventAt = 0;
  lastMouseMoveSampleAt = 0;
  uIOhook.on('keydown', onKeydown);
  uIOhook.on('keyup', onKeyup);
  uIOhook.on('mousedown', onMousedown);
  uIOhook.on('mouseup', onMouseup);
  uIOhook.on('mousemove', onMousemove);
  try {
    native.hookAcquire();
    hookAcquired = true;
  } catch (e) {
    detach(uIOhook);
    throw new Error(`Couldn't start input recording: ${e.message}`);
  }
  recording = true;
}

// The click on Rexio's own "Stop recording" button is captured too. Remove that
// trailing left-click (plus the mouse moves/waits leading up to it) so it
// doesn't end up at the tail of every macro.
function trimStopClick(list) {
  const out = list.slice();
  let i = out.length - 1;
  while (i >= 0 && out[i].type === 'wait') i -= 1;
  if (i < 0 || out[i].type !== 'mouseButton' || out[i].method !== 'up') return { actions: out, trimmed: false };
  const up = out[i];
  let j = i - 1;
  while (j >= 0 && out[j].type === 'wait') j -= 1;
  if (j < 0 || out[j].type !== 'mouseButton' || out[j].method !== 'down' || out[j].button !== up.button || up.button !== 'left') {
    return { actions: out, trimmed: false };
  }
  let cut = j;
  while (cut > 0 && (out[cut - 1].type === 'wait' || out[cut - 1].type === 'moveMouse')) cut -= 1;
  return { actions: out.slice(0, cut), trimmed: true };
}

// Returns { actions, truncated, trimmed }.
function stop() {
  if (!recording) return { actions: [], truncated: false, trimmed: false };
  recording = false;
  try {
    const { uIOhook } = native.getUiohook();
    detach(uIOhook);
    if (hookAcquired) { hookAcquired = false; native.hookRelease(); }
  } catch { /* shutting down anyway */ }
  const { actions: trimmedActions, trimmed } = trimStopClick(actions);
  const out = { actions: trimmedActions, truncated, trimmed };
  actions = [];
  return out;
}

module.exports = { start, stop, isRecording: () => recording, trimStopClick };
