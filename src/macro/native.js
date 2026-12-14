// Lazy, failure-tolerant loading of the native input modules. If uiohook-napi
// or nut-js can't load (missing libs, unsupported session), the rest of Rexio
// must still start — macro features just report why they're unavailable.
let nut = null;
let uiohook = null;
let nutError = null;
let uiohookError = null;

function getNut() {
  if (nut) return nut;
  if (nutError) throw nutError;
  try {
    nut = require('@nut-tree-fork/nut-js');
    nut.keyboard.config.autoDelayMs = 0;
    nut.mouse.config.autoDelayMs = 0;
    return nut;
  } catch (e) {
    nutError = new Error(`Input playback is unavailable: ${e.message}`);
    throw nutError;
  }
}

function getUiohook() {
  if (uiohook) return uiohook;
  if (uiohookError) throw uiohookError;
  try {
    uiohook = require('uiohook-napi');
    return uiohook;
  } catch (e) {
    uiohookError = new Error(`Input recording is unavailable: ${e.message}`);
    throw uiohookError;
  }
}

// The global input hook is shared by the recorder and by bare-key triggers, so it is
// reference-counted: it starts with the first user and stops with the last.
let hookUsers = 0;
let hookRunning = false;

function hookAcquire() {
  const { uIOhook } = getUiohook();
  if (!hookRunning) {
    uIOhook.start();
    hookRunning = true;
  }
  hookUsers += 1;
}

function hookRelease() {
  if (hookUsers === 0) return;
  hookUsers -= 1;
  if (hookUsers === 0 && hookRunning) {
    try { getUiohook().uIOhook.stop(); } catch { /* shutting down */ }
    hookRunning = false;
  }
}

function status() {
  const out = { playback: true, recording: true, playbackError: null, recordingError: null };
  try { getNut(); } catch (e) { out.playback = false; out.playbackError = e.message; }
  try { getUiohook(); } catch (e) { out.recording = false; out.recordingError = e.message; }
  return out;
}

module.exports = { getNut, getUiohook, hookAcquire, hookRelease, status };
