const test = require('node:test');
const assert = require('node:assert');
const { createPlayer, scalePoint } = require('../src/macro/player');
const { createController } = require('../src/macro/controller');
const { createScheduler, msUntilNextTime } = require('../src/macro/scheduler');
const { createPixelTrigger } = require('../src/macro/pixelTrigger');
const { createHotkeys, RESERVED_ACCELERATOR } = require('../src/macro/hotkeys');
const { trimStopClick } = require('../src/macro/recorder');
const V = require('../src/macro/validate');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Records every call; lets tests make specific calls slow or throw.
function fakeDriver({ failOn = null, slowKeyDown = 0 } = {}) {
  const calls = [];
  const d = {
    calls,
    hasKey: () => true,
    keyDown: async (k) => { calls.push(`down:${k}`); if (slowKeyDown) await sleep(slowKeyDown); if (failOn === `down:${k}`) throw new Error('boom'); },
    keyUp: async (k) => { calls.push(`up:${k}`); },
    typeText: async (t) => { calls.push(`type:${t}`); },
    mouseMove: async (x, y) => { calls.push(`move:${x},${y}`); },
    mouseDown: async (b) => { calls.push(`mdown:${b}`); },
    mouseUp: async (b) => { calls.push(`mup:${b}`); },
    mousePos: async () => ({ x: 10, y: 10 }),
    colorAt: async () => ({ R: 0, G: 0, B: 0 }),
  };
  return d;
}

// ---------------- player ----------------

test('playing a simple macro performs the steps in order and leaves nothing held', async () => {
  const d = fakeDriver();
  const p = createPlayer({ driver: d });
  await p.play([{ type: 'keyboardKey', key: 'A', method: 'press' }, { type: 'mouseButton', button: 'left', method: 'press', x: 5, y: 6 }]);
  assert.deepStrictEqual(d.calls, ['down:A', 'up:A', 'move:5,6', 'mdown:left', 'mup:left']);
  assert.deepStrictEqual(p.heldSnapshot(), { keys: [], buttons: [] });
  assert.strictEqual(p.isPlaying(), false);
});

test('keys and buttons held by the macro are released when playback is stopped mid-wait', async () => {
  const d = fakeDriver();
  const p = createPlayer({ driver: d });
  const run = p.play([
    { type: 'keyboardKey', key: 'W', method: 'down' },
    { type: 'mouseButton', button: 'right', method: 'down', x: 1, y: 1 },
    { type: 'wait', ms: 60000 },
  ]);
  await sleep(30);
  assert.deepStrictEqual(p.heldSnapshot(), { keys: ['W'], buttons: ['right'] });
  const t0 = Date.now();
  p.stop();
  await run;
  assert.ok(Date.now() - t0 < 500, 'a 60s wait must be interruptible');
  assert.ok(d.calls.includes('up:W') && d.calls.includes('mup:right'));
  assert.deepStrictEqual(p.heldSnapshot(), { keys: [], buttons: [] });
  assert.strictEqual(p.isPlaying(), false);
});

test('an error mid-macro still releases everything Rexio was holding', async () => {
  const d = fakeDriver({ failOn: 'down:B' });
  const p = createPlayer({ driver: d });
  await assert.rejects(p.play([{ type: 'keyboardKey', key: 'A', method: 'down' }, { type: 'keyboardKey', key: 'B', method: 'press' }]), /boom/);
  assert.ok(d.calls.includes('up:A'), 'A was released');
  assert.ok(d.calls.includes('up:B'), 'B (half-pressed) was released');
  assert.deepStrictEqual(p.heldSnapshot(), { keys: [], buttons: [] });
  assert.strictEqual(p.isPlaying(), false, 'player is usable again');
});

test('key combos release in reverse order even when cancelled while pressing', async () => {
  const d = fakeDriver({ slowKeyDown: 20 });
  const p = createPlayer({ driver: d });
  const run = p.play([{ type: 'keyCombo', keys: ['Ctrl', 'Shift', 'A'] }]);
  await sleep(30);
  p.stop();
  await run;
  const ups = d.calls.filter((c) => c.startsWith('up:'));
  const downs = d.calls.filter((c) => c.startsWith('down:')).map((c) => c.replace('down', 'up'));
  assert.deepStrictEqual(ups, downs.reverse());
});

test('panic release frees held inputs even when nothing is playing, and never touches keys it did not press', async () => {
  const d = fakeDriver();
  const p = createPlayer({ driver: d });
  await p.panicReleaseAll();
  assert.deepStrictEqual(d.calls, [], 'nothing held → nothing released (the user\'s own keys are left alone)');
  const run = p.play([{ type: 'keyboardKey', key: 'Shift', method: 'down' }, { type: 'wait', ms: 60000 }]);
  await sleep(20);
  await p.panicReleaseAll();
  await run;
  assert.deepStrictEqual(d.calls.filter((c) => c.startsWith('up:')), ['up:Shift']);
});

test('loops run the requested number of passes; empty macros return immediately', async () => {
  const d = fakeDriver();
  const p = createPlayer({ driver: d });
  await p.play([{ type: 'text', text: 'hi' }], { loops: 3 });
  assert.strictEqual(d.calls.filter((c) => c === 'type:hi').length, 3);
  const t0 = Date.now();
  await p.play([], { loops: Infinity });
  assert.ok(Date.now() - t0 < 100, 'empty infinite loop must not spin');
});

test('an infinite loop of zero-length steps yields to the event loop and can be stopped', async () => {
  const d = fakeDriver();
  const p = createPlayer({ driver: d });
  const run = p.play([{ type: 'wait', ms: 0 }], { loops: Infinity });
  await sleep(50); // if the loop were synchronous this timer would never fire
  p.stop();
  await run;
  assert.strictEqual(p.isPlaying(), false);
});

test('starting a second playback while one is running is refused', async () => {
  const p = createPlayer({ driver: fakeDriver() });
  const run = p.play([{ type: 'wait', ms: 200 }]);
  await assert.rejects(p.play([]), /already playing/);
  p.stop();
  await run;
});

test('nested macros run, but cycles/depth are bounded at runtime even if validation was bypassed', async () => {
  const d = fakeDriver();
  const p = createPlayer({ driver: d });
  const macros = { a: { loops: 1, actions: [{ type: 'text', text: 'a' }, { type: 'runMacro', macroId: 'b' }] }, b: { loops: 1, actions: [{ type: 'text', text: 'b' }, { type: 'runMacro', macroId: 'a' }] } };
  await p.play([{ type: 'runMacro', macroId: 'a' }], { resolveMacro: (id) => macros[id] });
  assert.deepStrictEqual(d.calls.filter((c) => c.startsWith('type:')), ['type:a', 'type:b']);
});

test('a nested "loop forever" macro runs once instead of hanging its parent', async () => {
  const d = fakeDriver();
  const p = createPlayer({ driver: d });
  await p.play([{ type: 'runMacro', macroId: 'x' }, { type: 'text', text: 'after' }], { resolveMacro: () => ({ loops: 1, loopForever: true, actions: [{ type: 'text', text: 'inner' }] }) });
  assert.deepStrictEqual(d.calls, ['type:inner', 'type:after']);
});

test('waitForPixel fails loudly when the screen cannot be read at all', async () => {
  const d = fakeDriver();
  d.colorAt = async () => { throw new Error('no display'); };
  const p = createPlayer({ driver: d });
  await assert.rejects(p.play([{ type: 'waitForPixel', x: 0, y: 0, color: '#ffffff', tolerance: 0, timeoutMs: 120, pollMs: 50 }]), /read the screen/);
});

test('waitForPixel returns as soon as the colour matches', async () => {
  const d = fakeDriver();
  let n = 0;
  d.colorAt = async () => (++n < 3 ? { R: 0, G: 0, B: 0 } : { R: 255, G: 0, B: 0 });
  const p = createPlayer({ driver: d });
  const t0 = Date.now();
  await p.play([{ type: 'waitForPixel', x: 0, y: 0, color: '#ff0000', tolerance: 5, timeoutMs: 5000, pollMs: 50 }]);
  assert.ok(Date.now() - t0 < 1000);
});

test('startIndex skips earlier steps only on the first pass', async () => {
  const d = fakeDriver();
  const p = createPlayer({ driver: d });
  await p.play([{ type: 'text', text: '0' }, { type: 'text', text: '1' }], { startIndex: 1, loops: 2 });
  assert.deepStrictEqual(d.calls, ['type:1', 'type:0', 'type:1']);
});

test('onStep errors never break playback', async () => {
  const d = fakeDriver();
  const p = createPlayer({ driver: d });
  await p.play([{ type: 'text', text: 'x' }], { onStep: () => { throw new Error('ui gone'); } });
  assert.deepStrictEqual(d.calls, ['type:x']);
});

test('scalePoint handles other resolutions, offset (negative) displays, and degenerate input', () => {
  const opts = { scaleToScreen: true, screenSize: { width: 1920, height: 1080 } };
  assert.deepStrictEqual(scalePoint(960, 540, opts, { x: 0, y: 0, width: 3840, height: 2160 }), { x: 1920, y: 1080 });
  const left = { scaleToScreen: true, screenSize: { bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, width: 1920, height: 1080 } };
  assert.deepStrictEqual(scalePoint(-960, 540, left, { x: -1280, y: 0, width: 1280, height: 720 }), { x: -640, y: 360 });
  assert.deepStrictEqual(scalePoint(5, 5, { scaleToScreen: false }, { x: 0, y: 0, width: 10, height: 10 }), { x: 5, y: 5 });
  assert.deepStrictEqual(scalePoint(5, 5, opts, { x: 0, y: 0, width: 0, height: 0 }), { x: 5, y: 5 });
});

// ---------------- controller (trigger policy) ----------------

function harness({ macros, disabled = false, recording = false } = {}) {
  const states = [];
  const results = [];
  const notes = [];
  let now = 1000000;
  const store = new Map(macros.map((m) => [m.id, m]));
  const driver = fakeDriver();
  const player = createPlayer({ driver });
  const c = createController({
    player,
    getMacro: (id) => store.get(id) || null,
    listMacros: () => [...store.values()],
    isDisabled: () => disabled,
    isRecording: () => recording,
    validate: V.validateMacro,
    recordResult: (id, r) => results.push([id, r.ok, r.error]),
    onState: (s) => states.push(s.state),
    notify: (m) => notes.push(m),
    now: () => now,
  });
  return { c, states, results, notes, driver, advance: (ms) => { now += ms; } };
}
const M = (id, over = {}) => ({ ...V.normalizeMacro({ name: id, actions: [{ type: 'wait', ms: 150 }], ...over }), id });

test('controller: Play while idle runs and returns to IDLE; states go IDLE → PLAYING → IDLE', async () => {
  const h = harness({ macros: [M('a')] });
  const r = await h.c.request('a', 'ui');
  assert.deepStrictEqual(r, { status: 'finished', ok: true });
  assert.deepStrictEqual(h.states, ['PLAYING', 'IDLE']);
  assert.strictEqual(h.c.getState().state, 'IDLE');
});

test('controller: a macro\'s own hotkey toggles it off; other triggers never stop or restart it', async () => {
  const h = harness({ macros: [M('a', { actions: [{ type: 'wait', ms: 5000 }] }), M('b')] });
  const run = h.c.request('a', 'ui');
  assert.strictEqual(h.c.getState().state, 'PLAYING');
  for (const source of ['pixel', 'schedule', 'launch']) {
    const r = await h.c.request('a', source);
    assert.strictEqual(r.reason, 'busy', source);
  }
  assert.strictEqual((await h.c.request('b', 'hotkey')).reason, 'busy', 'another macro\'s hotkey is ignored');
  assert.strictEqual((await h.c.request('a', 'ui')).reason, 'busy', 'Play while playing is refused');
  assert.strictEqual(h.c.getState().state, 'PLAYING', 'still playing after all those triggers');
  assert.strictEqual((await h.c.request('a', 'hotkey')).status, 'stopping');
  assert.strictEqual(h.c.getState().state, 'STOPPING');
  assert.strictEqual((await h.c.request('a', 'hotkey')).reason, 'stopping', 'extra presses during STOPPING are ignored');
  await run;
  assert.strictEqual(h.c.getState().state, 'IDLE');
});

test('controller: two simultaneous triggers start exactly one macro', async () => {
  const h = harness({ macros: [M('a'), M('b')] });
  const [r1, r2] = await Promise.all([h.c.request('a', 'pixel'), h.c.request('b', 'schedule')]);
  const started = [r1, r2].filter((r) => r.status === 'finished');
  const dropped = [r1, r2].filter((r) => r.status === 'rejected');
  assert.strictEqual(started.length, 1);
  assert.strictEqual(dropped[0].reason, 'busy');
});

test('controller: pixel/schedule triggers respect a cooldown after a run, hotkeys and UI do not', async () => {
  const h = harness({ macros: [M('a', { actions: [{ type: 'wait', ms: 1 }] })] });
  await h.c.request('a', 'pixel');
  assert.strictEqual((await h.c.request('a', 'pixel')).reason, 'cooldown');
  assert.strictEqual((await h.c.request('a', 'schedule')).reason, 'cooldown');
  assert.strictEqual((await h.c.request('a', 'hotkey')).status, 'finished');
  h.advance(2000);
  assert.strictEqual((await h.c.request('a', 'pixel')).status, 'finished');
});

test('controller: kill switch blocks triggers but not the Play button; recording blocks everything', async () => {
  const off = harness({ macros: [M('a')], disabled: true });
  assert.strictEqual((await off.c.request('a', 'hotkey')).reason, 'disabled');
  assert.strictEqual((await off.c.request('a', 'ui')).status, 'finished');
  const rec = harness({ macros: [M('a')], recording: true });
  assert.strictEqual((await rec.c.request('a', 'ui')).reason, 'recording');
  assert.strictEqual((await rec.c.runSingle({ type: 'wait', ms: 1 })).reason, 'recording');
});

test('controller: invalid macros (missing reference, cycle) are refused with a readable message and never played', async () => {
  const h = harness({ macros: [M('a', { actions: [{ type: 'runMacro', macroId: 'nope', macroName: 'Farm Macro' }] })] });
  const r = await h.c.request('a', 'schedule');
  assert.strictEqual(r.reason, 'invalid');
  assert.match(r.message, /Step 1: Run Macro references "Farm Macro"/);
  assert.strictEqual(h.driver.calls.length, 0);
  assert.strictEqual(h.c.getState().state, 'IDLE');
  assert.ok(h.notes.length === 1, 'unattended triggers surface the failure');
  assert.strictEqual(h.results[0][1], false);
});

test('controller: a playback error ends in IDLE, is recorded, and is reported', async () => {
  const h = harness({ macros: [M('a', { actions: [{ type: 'waitForPixel', x: 0, y: 0, color: '#ffffff', tolerance: 0, timeoutMs: 100, pollMs: 50 }] })] });
  h.driver.colorAt = async () => { throw new Error('nope'); };
  const player = createPlayer({ driver: h.driver });
  const c = createController({ player, getMacro: () => M('a', { actions: [{ type: 'waitForPixel', x: 0, y: 0, color: '#ffffff', tolerance: 0, timeoutMs: 100, pollMs: 50 }] }), listMacros: () => [], validate: V.validateMacro, recordResult: (...a) => h.results.push(a), notify: (m) => h.notes.push(m) });
  const r = await c.request('a', 'pixel');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(c.getState().state, 'IDLE');
  assert.ok(h.notes[0].includes('failed'));
});

test('controller: stopping during the STOPPING window cannot leave the state stuck', async () => {
  const h = harness({ macros: [M('a', { actions: [{ type: 'wait', ms: 5000 }] })] });
  const run = h.c.request('a', 'ui');
  h.c.stop();
  h.c.stop();
  await h.c.panic();
  await run;
  assert.strictEqual(h.c.getState().state, 'IDLE');
  assert.strictEqual((await h.c.request('a', 'ui').then((r) => { h.c.stop(); return r; })).status, 'finished');
});

test('controller: Test Step refuses to run while a macro plays', async () => {
  const h = harness({ macros: [M('a', { actions: [{ type: 'wait', ms: 5000 }] })] });
  const run = h.c.request('a', 'ui');
  assert.strictEqual((await h.c.runSingle({ type: 'wait', ms: 1 })).reason, 'busy');
  h.c.stop();
  await run;
  assert.strictEqual((await h.c.runSingle({ type: 'wait', ms: 1 })).status, 'finished');
});

// ---------------- scheduler ----------------

test('msUntilNextTime computes the next occurrence, rolling to tomorrow when needed', () => {
  const now = new Date(2026, 0, 10, 12, 0, 0);
  assert.strictEqual(msUntilNextTime('13:30', now), 90 * 60000);
  assert.strictEqual(msUntilNextTime('12:00', now), 24 * 3600000, 'exactly now → tomorrow');
  assert.strictEqual(msUntilNextTime('11:59', now), (24 * 60 - 1) * 60000);
  assert.strictEqual(msUntilNextTime('00:00', new Date(2026, 0, 10, 23, 59, 59)), 1000);
  for (const bad of ['24:00', '9:00', 'ab', '', null, '12:60']) assert.throws(() => msUntilNextTime(bad), /Invalid time/);
});

test('scheduler: interval timers fire repeatedly, re-sync clears old timers, unregisterAll leaves none', () => {
  const timers = new Map();
  let id = 0;
  const setT = (fn, ms) => { timers.set(++id, { fn, ms }); return id; };
  const clearT = (i) => timers.delete(i);
  const fired = [];
  const s = createScheduler({ setT, clearT });
  const macros = [{ id: 'a', schedule: { enabled: true, kind: 'interval', intervalMinutes: 5 } }, { id: 'off', schedule: { enabled: false } }, { id: 'bad', schedule: { enabled: true, kind: 'time', atTime: 'zz' } }];
  s.syncAll(macros, (m) => fired.push(m));
  assert.strictEqual(timers.size, 1);
  assert.strictEqual([...timers.values()][0].ms, 5 * 60000);
  const [k, t] = [...timers.entries()][0];
  timers.delete(k);
  t.fn();
  assert.deepStrictEqual(fired, []); // trigger is dispatched on a microtask
  return Promise.resolve().then(() => {
    assert.deepStrictEqual(fired, ['a']);
    assert.strictEqual(timers.size, 1, 're-armed for the next interval');
    s.syncAll(macros, () => {});
    assert.strictEqual(timers.size, 1, 're-sync replaced, not duplicated');
    s.unregisterAll();
    assert.strictEqual(timers.size, 0);
    assert.strictEqual(s.activeCount(), 0);
  });
});

test('scheduler: a throwing trigger is contained and the schedule keeps running', async () => {
  const timers = new Map();
  let id = 0;
  const s = createScheduler({ setT: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearT: (i) => timers.delete(i), log: { error() {} } });
  s.syncAll([{ id: 'a', schedule: { enabled: true, kind: 'interval', intervalMinutes: 1 } }], () => { throw new Error('bad'); });
  const [k, t] = [...timers.entries()][0];
  timers.delete(k);
  t.fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.strictEqual(timers.size, 1);
});

// ---------------- pixel trigger ----------------

test('pixel trigger: fires once per transition into a match, never overlaps polls, stops cleanly', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let matching = false;
  const colorAt = async () => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await sleep(30); // slower than the poll interval
    inFlight--;
    return matching ? { R: 255, G: 0, B: 0 } : { R: 0, G: 0, B: 0 };
  };
  const fired = [];
  const pt = createPixelTrigger({ colorAt });
  pt.syncAll([{ id: 'a', pixelTrigger: { enabled: true, x: 1, y: 1, color: '#ff0000', tolerance: 5, pollMs: 100 } }], (id) => fired.push(id));
  await sleep(250);
  assert.deepStrictEqual(fired, []);
  matching = true;
  await sleep(450);
  assert.deepStrictEqual(fired, ['a'], 'one trigger while the colour stays matched');
  matching = false;
  await sleep(250);
  matching = true;
  await sleep(300);
  assert.deepStrictEqual(fired, ['a', 'a'], 're-arms after the colour goes away');
  assert.strictEqual(maxInFlight, 1, 'polls never overlap');
  pt.unregisterAll();
  assert.strictEqual(pt.activeCount(), 0);
  const before = fired.length;
  matching = false; await sleep(150); matching = true; await sleep(300);
  assert.strictEqual(fired.length, before, 'no timers survive unregisterAll');
});

test('pixel trigger: screen read failures are contained', async () => {
  const pt = createPixelTrigger({ colorAt: async () => { throw new Error('wayland'); }, log: { error() {} } });
  pt.syncAll([{ id: 'a', pixelTrigger: { enabled: true, x: 0, y: 0, color: '#000000', tolerance: 0, pollMs: 100 } }], () => assert.fail('must not fire'));
  await sleep(350);
  pt.unregisterAll();
});

// ---------------- hotkeys ----------------

function fakeShortcuts({ taken = [] } = {}) {
  const reg = new Map();
  return {
    reg,
    register: (acc, fn) => { if (taken.includes(acc)) return false; if (acc === 'Bad+Key') throw new Error('invalid'); reg.set(acc, fn); return true; },
    unregister: (acc) => reg.delete(acc),
    isRegistered: (acc) => reg.has(acc),
  };
}

test('hotkeys: failures are reported (taken, invalid, duplicate, reserved) and the rest still register', () => {
  const gs = fakeShortcuts({ taken: ['F5'] });
  const hk = createHotkeys({ getShortcut: () => gs, log: { error() {} } });
  const { failures } = hk.syncAll([
    { id: '1', name: 'one', hotkey: 'CommandOrControl+K' },
    { id: '2', name: 'two', hotkey: 'F5' },
    { id: '3', name: 'three', hotkey: 'Bad+Key' },
    { id: '4', name: 'four', hotkey: 'Ctrl+K' },
    { id: '5', name: 'five', hotkey: RESERVED_ACCELERATOR },
    { id: '6', name: 'six', hotkey: null },
  ], () => {});
  assert.deepStrictEqual(failures.map((f) => f.macroId), ['2', '3', '4', '5']);
  assert.match(failures.find((f) => f.macroId === '4').reason, /already used by "one"/);
  assert.deepStrictEqual([...gs.reg.keys()], ['CommandOrControl+K']);
});

test('hotkeys: auto-repeat is debounced and re-sync/unregister leaves nothing registered', async () => {
  const gs = fakeShortcuts();
  let t = 0;
  const hk = createHotkeys({ getShortcut: () => gs, now: () => t });
  const fired = [];
  hk.syncAll([{ id: 'a', name: 'a', hotkey: 'Alt+1' }], (id) => fired.push(id));
  const cb = gs.reg.get('Alt+1');
  cb(); t += 50; cb(); t += 50; cb();
  await sleep(5);
  assert.strictEqual(fired.length, 1, 'held key repeats are ignored');
  t += 1000; cb();
  await sleep(5);
  assert.strictEqual(fired.length, 2);
  hk.syncAll([{ id: 'a', name: 'a', hotkey: 'Alt+2' }], () => {});
  assert.deepStrictEqual([...gs.reg.keys()], ['Alt+2'], 'old accelerator was released');
  hk.unregisterAll();
  assert.strictEqual(gs.reg.size, 0);
});

// ---------------- recorder ----------------

test('trimStopClick removes the trailing click on the Stop button (and the moves leading to it)', () => {
  const rec = [
    { type: 'keyboardKey', key: 'A', method: 'press' },
    { type: 'wait', ms: 500 },
    { type: 'moveMouse', x: 1, y: 1 }, { type: 'wait', ms: 40 }, { type: 'moveMouse', x: 9, y: 9 }, { type: 'wait', ms: 80 },
    { type: 'mouseButton', button: 'left', method: 'down', x: 9, y: 9 }, { type: 'wait', ms: 90 },
    { type: 'mouseButton', button: 'left', method: 'up', x: 9, y: 9 },
  ];
  const r = trimStopClick(rec);
  assert.strictEqual(r.trimmed, true);
  assert.deepStrictEqual(r.actions, [{ type: 'keyboardKey', key: 'A', method: 'press' }], 'trailing waits before the stop click are dropped too');
  assert.strictEqual(trimStopClick([{ type: 'keyboardKey', key: 'A', method: 'down' }]).trimmed, false);
  assert.strictEqual(trimStopClick([]).trimmed, false);
});

// ---------------- bare-key (pass-through) triggers ----------------

function fakeHook() {
  const h = { handlers: new Set(), acquired: 0, released: 0, failAcquire: false };
  h.acquire = () => { if (h.failAcquire) throw new Error('no display'); h.acquired++; };
  h.release = () => { h.released++; };
  h.on = (cb) => h.handlers.add(cb);
  h.off = (cb) => h.handlers.delete(cb);
  h.nameOf = (e) => e.name;
  h.press = (name, flags = {}) => h.handlers.forEach((cb) => cb({ name, ...flags }));
  return h;
}

test('bareKeyName recognises single keys only', () => {
  const { bareKeyName } = require('../src/macro/hotkeys');
  assert.strictEqual(bareKeyName('R'), 'R');
  assert.strictEqual(bareKeyName('r'), 'R');
  assert.strictEqual(bareKeyName('F6'), 'F6');
  assert.strictEqual(bareKeyName('Up'), 'ArrowUp');
  assert.strictEqual(bareKeyName('Space'), 'Space');
  for (const no of ['Ctrl+R', 'Alt+F4', 'Shift', 'CapsLock', 'Bogus', '', null]) assert.strictEqual(bareKeyName(no), null, String(no));
});

test('a bare-key hotkey is observed, never grabbed from the OS, so the key keeps working everywhere', async () => {
  const gs = fakeShortcuts();
  const hook = fakeHook();
  const hk = createHotkeys({ getShortcut: () => gs, hook, log: { error() {} } });
  const fired = [];
  const { failures } = hk.syncAll([{ id: 'rrrr', name: 'rrrr', hotkey: 'R' }, { id: 'combo', name: 'combo', hotkey: 'Alt+1' }], (id) => fired.push(id));
  assert.deepStrictEqual(failures, []);
  assert.deepStrictEqual([...gs.reg.keys()], ['Alt+1'], 'only the combo is registered with the OS; "R" is not grabbed');
  hook.press('R');
  await sleep(5);
  assert.deepStrictEqual(fired, ['rrrr']);
  hook.press('Q');
  hook.press('R', { ctrlKey: true });
  hook.press('R', { altKey: true });
  await sleep(5);
  assert.deepStrictEqual(fired, ['rrrr'], 'other keys and Ctrl/Alt+R do not trigger it');
});

test('bare-key triggers are ignored while suppressed (macro playing / typing in Rexio) and on auto-repeat', async () => {
  const hook = fakeHook();
  let suppressed = false;
  let t = 0;
  const hk = createHotkeys({ getShortcut: () => fakeShortcuts(), hook, isSuppressed: () => suppressed, now: () => t, log: { error() {} } });
  const fired = [];
  hk.syncAll([{ id: 'm', name: 'm', hotkey: 'R' }], (id) => fired.push(id));
  suppressed = true;
  hook.press('R');
  await sleep(5);
  assert.strictEqual(fired.length, 0, "the macro's own simulated R presses can't re-trigger it");
  suppressed = false;
  hook.press('R'); t += 50; hook.press('R'); t += 50; hook.press('R');
  await sleep(5);
  assert.strictEqual(fired.length, 1, 'held-key repeat fires once');
});

test('the input hook is acquired once, released on re-sync/unregister, and a failure is reported per macro', () => {
  const hook = fakeHook();
  const hk = createHotkeys({ getShortcut: () => fakeShortcuts(), hook, log: { error() {} } });
  hk.syncAll([{ id: 'a', name: 'a', hotkey: 'R' }, { id: 'b', name: 'b', hotkey: 'F6' }], () => {});
  assert.strictEqual(hook.acquired, 1);
  assert.strictEqual(hook.handlers.size, 1);
  hk.syncAll([{ id: 'a', name: 'a', hotkey: 'Alt+2' }], () => {});
  assert.strictEqual(hook.released, 1, 'no listener or hook reference left once no bare keys remain');
  assert.strictEqual(hook.handlers.size, 0);
  hk.syncAll([{ id: 'a', name: 'a', hotkey: 'R' }], () => {});
  hk.unregisterAll();
  assert.strictEqual(hook.handlers.size, 0);
  assert.strictEqual(hook.released, hook.acquired);

  const broken = fakeHook();
  broken.failAcquire = true;
  const hk2 = createHotkeys({ getShortcut: () => fakeShortcuts(), hook: broken, log: { error() {} } });
  const { failures } = hk2.syncAll([{ id: 'a', name: 'a', hotkey: 'R' }], () => {});
  assert.strictEqual(failures.length, 1);
  assert.match(failures[0].reason, /global key listening is unavailable/);
});

test('two macros cannot share the same bare key', () => {
  const hk = createHotkeys({ getShortcut: () => fakeShortcuts(), hook: fakeHook(), log: { error() {} } });
  const { failures } = hk.syncAll([{ id: 'a', name: 'first', hotkey: 'R' }, { id: 'b', name: 'second', hotkey: 'r' }], () => {});
  assert.strictEqual(failures.length, 1);
  assert.match(failures[0].reason, /already used by "first"/);
});
