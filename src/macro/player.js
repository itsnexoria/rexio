const native = require('./native');
const { nameToNutKey } = require('./keymap');

const MAX_NEST_DEPTH = 5;
const MIN_LOOP_GAP_MS = 5;     // yields between loop passes so a tiny loop can't spin the CPU
const TYPE_CHUNK = 32;         // text is typed in slices so Stop can interrupt long strings

// Real input driver backed by nut-js. Tests substitute a fake with the same shape.
function nutDriver() {
  const { keyboard, mouse, screen, Point, Button } = native.getNut();
  const buttons = { left: Button.LEFT, right: Button.RIGHT, middle: Button.MIDDLE };
  const key = (name) => {
    const k = nameToNutKey(name);
    if (k == null) throw new Error(`Unsupported key "${name}"`);
    return k;
  };
  return {
    keyDown: (name) => keyboard.pressKey(key(name)),
    keyUp: (name) => keyboard.releaseKey(key(name)),
    hasKey: (name) => nameToNutKey(name) != null,
    typeText: (text) => keyboard.type(text),
    mouseMove: (x, y) => mouse.setPosition(new Point(x, y)),
    mouseDown: (b) => mouse.pressButton(buttons[b] ?? Button.LEFT),
    mouseUp: (b) => mouse.releaseButton(buttons[b] ?? Button.LEFT),
    mousePos: () => mouse.getPosition(),
    colorAt: (x, y) => screen.colorAt(new Point(x, y)),
  };
}

function hexToRgb(hex) {
  const n = parseInt(String(hex || '').replace('#', ''), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function colorMatches(sample, target, tolerance) {
  return Math.abs(sample.R - target.r) <= tolerance
    && Math.abs(sample.G - target.g) <= tolerance
    && Math.abs(sample.B - target.b) <= tolerance;
}

// A macro recorded on one display produces garbage absolute coordinates on a
// different resolution or monitor. Coordinates are mapped display-relative,
// rescaled, then re-offset into the current display.
function scalePoint(x, y, macroOpts, currentBounds) {
  if (!macroOpts?.scaleToScreen || !currentBounds) return { x, y };
  const rec = macroOpts.screenSize?.bounds
    || (macroOpts.screenSize?.width ? { x: 0, y: 0, width: macroOpts.screenSize.width, height: macroOpts.screenSize.height } : null);
  if (!rec || !rec.width || !rec.height || !currentBounds.width || !currentBounds.height) return { x, y };
  const sx = currentBounds.width / rec.width;
  const sy = currentBounds.height / rec.height;
  return {
    x: Math.round(currentBounds.x + (x - rec.x) * sx),
    y: Math.round(currentBounds.y + (y - rec.y) * sy),
  };
}

function createPlayer({ driver: injected = null, random = Math.random } = {}) {
  let driver = injected;
  let playing = false;
  let cancelRequested = false;

  // Only what *Rexio* put down is tracked, so releasing never touches keys the user holds themselves.
  const heldKeys = new Set();
  const heldButtons = new Set();
  const wakers = new Set();

  const getDriver = () => (driver || (driver = nutDriver()));

  function sleep(ms) {
    return new Promise((resolve) => {
      if (cancelRequested || ms <= 0) { resolve(); return; }
      let t;
      const done = () => { clearTimeout(t); wakers.delete(done); resolve(); };
      t = setTimeout(done, ms);
      wakers.add(done);
    });
  }

  const jitter = (amount) => (amount ? (random() * 2 - 1) * amount : 0);

  async function resolveTarget(action, macroOpts, currentBounds) {
    let target;
    if (action.relative) {
      const cur = await getDriver().mousePos();
      target = { x: cur.x + action.x, y: cur.y + action.y };
    } else {
      target = scalePoint(action.x, action.y, macroOpts, currentBounds);
    }
    const px = macroOpts?.jitter?.enabled ? macroOpts.jitter.px || 0 : 0;
    if (px) target = { x: Math.round(target.x + jitter(px)), y: Math.round(target.y + jitter(px)) };
    return target;
  }

  async function keyPress(name) {
    const d = getDriver();
    heldKeys.add(name);
    try {
      await d.keyDown(name);
      await d.keyUp(name);
    } catch (e) {
      try { await d.keyUp(name); } catch { /* best effort: the press may have half-happened */ }
      throw e;
    } finally {
      heldKeys.delete(name);
    }
  }

  async function runAction(action, ctx) {
    const { speed = 1, macroOpts = {}, currentBounds = null, visited = new Set(), depth = 0, resolveMacro = null } = ctx;
    const d = getDriver();
    if (cancelRequested) return;

    switch (action.type) {
      case 'text': {
        const text = String(action.text || '');
        for (let i = 0; i < text.length && !cancelRequested; i += TYPE_CHUNK) {
          await d.typeText(text.slice(i, i + TYPE_CHUNK));
        }
        return;
      }
      case 'wait': {
        let ms = Math.max(0, action.ms / speed);
        if (macroOpts.jitter?.enabled) ms = Math.max(0, ms + jitter(macroOpts.jitter.ms || 0));
        await sleep(ms);
        return;
      }
      case 'moveMouse': {
        const t = await resolveTarget(action, macroOpts, currentBounds);
        await d.mouseMove(t.x, t.y);
        return;
      }
      case 'mouseButton': {
        const t = await resolveTarget(action, macroOpts, currentBounds);
        await d.mouseMove(t.x, t.y);
        if (action.method === 'press') {
          heldButtons.add(action.button);
          try {
            await d.mouseDown(action.button);
            await d.mouseUp(action.button);
          } catch (e) {
            try { await d.mouseUp(action.button); } catch { /* best effort */ }
            throw e;
          } finally {
            heldButtons.delete(action.button);
          }
        } else if (action.method === 'down') {
          heldButtons.add(action.button);
          await d.mouseDown(action.button);
        } else {
          await d.mouseUp(action.button);
          heldButtons.delete(action.button);
        }
        return;
      }
      case 'keyboardKey': {
        if (d.hasKey && !d.hasKey(action.key)) return; // unmapped key — skip rather than abort mid-macro
        if (action.method === 'press') {
          await keyPress(action.key);
        } else if (action.method === 'down') {
          heldKeys.add(action.key);
          await d.keyDown(action.key);
        } else {
          await d.keyUp(action.key);
          heldKeys.delete(action.key);
        }
        return;
      }
      case 'keyCombo': {
        const keys = (action.keys || []).filter((k) => !d.hasKey || d.hasKey(k));
        const pressed = [];
        try {
          for (const k of keys) {
            heldKeys.add(k);
            pressed.push(k);
            await d.keyDown(k);
          }
        } finally {
          for (const k of pressed.reverse()) {
            try { await d.keyUp(k); } catch { /* released again by releaseHeld */ }
            heldKeys.delete(k);
          }
        }
        return;
      }
      case 'waitForPixel': {
        const target = hexToRgb(action.color);
        const tolerance = Number.isFinite(action.tolerance) ? action.tolerance : 10;
        const pollMs = Math.max(50, action.pollMs || 200);
        const deadline = Date.now() + Math.max(0, action.timeoutMs ?? 10000);
        let anyRead = false;
        let lastErr = null;
        while (Date.now() < deadline && !cancelRequested) {
          try {
            const sample = await d.colorAt(action.x, action.y);
            anyRead = true;
            if (colorMatches(sample, target, tolerance)) return;
          } catch (e) {
            lastErr = e;
          }
          await sleep(pollMs);
        }
        if (!anyRead && lastErr && !cancelRequested) {
          throw new Error(`Couldn't read the screen while waiting for a pixel (${lastErr.message}). On Wayland, screen capture is usually blocked.`);
        }
        return; // timed out — proceed rather than hang the macro forever
      }
      case 'runMacro': {
        if (depth >= MAX_NEST_DEPTH || visited.has(action.macroId) || !resolveMacro) return;
        const sub = resolveMacro(action.macroId);
        if (!sub || !Array.isArray(sub.actions)) return;
        const nextVisited = new Set(visited);
        nextVisited.add(action.macroId);
        // A nested macro's "loop until stopped" would hang its parent forever, so it runs its numeric count once.
        const subLoops = sub.loopForever ? 1 : Math.max(1, sub.loops || 1);
        for (let i = 0; i < subLoops && !cancelRequested; i++) {
          for (const sa of sub.actions) {
            if (cancelRequested) break;
            await runAction(sa, { speed, macroOpts, currentBounds, visited: nextVisited, depth: depth + 1, resolveMacro });
          }
          if (i + 1 < subLoops) await sleep(MIN_LOOP_GAP_MS);
        }
        return;
      }
      default:
        return;
    }
  }

  // Lets go of everything Rexio itself is holding down. Safe to call any time.
  async function releaseHeld() {
    if (!heldKeys.size && !heldButtons.size) return;
    const d = getDriver();
    const keys = [...heldKeys].reverse();
    const buttons = [...heldButtons];
    heldKeys.clear();
    heldButtons.clear();
    for (const k of keys) { try { await d.keyUp(k); } catch { /* best effort */ } }
    for (const b of buttons) { try { await d.mouseUp(b); } catch { /* best effort */ } }
  }

  // loops: number of passes, or Infinity until stop().
  // onStep(index): before each top-level action; -1 on completion. Not called for nested steps.
  async function play(actions, opts = {}) {
    const { loops = 1, speed = 1, macroOpts = {}, currentBounds = null, startIndex = 0, onStep = null, resolveMacro = null } = opts;
    if (playing) throw new Error('A macro is already playing');
    playing = true;
    cancelRequested = false;
    const step = (i) => { if (onStep) { try { onStep(i); } catch { /* UI callback must never break playback */ } } };
    try {
      if (!Array.isArray(actions) || actions.length === 0) return;
      for (let i = 0; i < loops && !cancelRequested; i++) {
        const from = i === 0 ? Math.max(0, Math.min(Math.floor(startIndex) || 0, actions.length)) : 0;
        for (let idx = from; idx < actions.length; idx++) {
          if (cancelRequested) break;
          step(idx);
          await runAction(actions[idx], { speed, macroOpts, currentBounds, visited: new Set(), depth: 0, resolveMacro });
        }
        if (!cancelRequested && i + 1 < loops) await sleep(MIN_LOOP_GAP_MS);
      }
    } finally {
      try { await releaseHeld(); } finally {
        playing = false;
        cancelRequested = false;
        step(-1);
      }
    }
  }

  // Runs one action in isolation for the editor's "Test step".
  async function runSingle(action) {
    if (playing) throw new Error('A macro is already playing');
    playing = true;
    cancelRequested = false;
    try {
      await runAction(action, { speed: 1, macroOpts: {}, currentBounds: null, visited: new Set(), depth: 0, resolveMacro: null });
    } finally {
      try { await releaseHeld(); } finally {
        playing = false;
        cancelRequested = false;
      }
    }
  }

  async function pickPixelUnderCursor() {
    const d = getDriver();
    const pos = await d.mousePos();
    const c = await d.colorAt(pos.x, pos.y);
    const hex = `#${[c.R, c.G, c.B].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    return { x: pos.x, y: pos.y, color: hex };
  }

  const cursorPos = async () => getDriver().mousePos();

  function stop() {
    cancelRequested = true;
    for (const wake of [...wakers]) wake();
  }

  // Emergency: stop playback and release whatever Rexio is holding, even if
  // nothing is playing (e.g. after a crash mid-macro).
  async function panicReleaseAll() {
    stop();
    await releaseHeld();
  }

  return {
    play, runSingle, pickPixelUnderCursor, cursorPos, stop, panicReleaseAll, releaseHeld,
    isPlaying: () => playing,
    heldSnapshot: () => ({ keys: [...heldKeys], buttons: [...heldButtons] }),
  };
}

let defaultPlayer = null;
const shared = () => defaultPlayer || (defaultPlayer = createPlayer());

module.exports = {
  createPlayer, scalePoint, colorMatches, hexToRgb, MAX_NEST_DEPTH,
  play: (...a) => shared().play(...a),
  runSingle: (...a) => shared().runSingle(...a),
  pickPixelUnderCursor: () => shared().pickPixelUnderCursor(),
  cursorPos: () => shared().cursorPos(),
  stop: () => shared().stop(),
  panicReleaseAll: () => shared().panicReleaseAll(),
  releaseHeld: () => shared().releaseHeld(),
  isPlaying: () => shared().isPlaying(),
};
