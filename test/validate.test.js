const test = require('node:test');
const assert = require('node:assert');
const V = require('../src/macro/validate');

const base = (over = {}) => V.normalizeMacro({ name: 'M', actions: [{ type: 'wait', ms: 100 }], ...over });
const errors = (issues) => issues.filter((i) => i.level === 'error');

test('a plain valid macro has no errors', () => {
  assert.deepStrictEqual(errors(V.validateMacro(base())), []);
});

test('missing name, bad loops and speed are reported', () => {
  const e = errors(V.validateMacro(base({ name: '   ', loops: 0, speed: 99 })));
  const text = e.map((i) => i.message).join('\n');
  assert.match(text, /needs a name/);
  assert.match(text, /Repeat count/);
  assert.match(text, /Speed/);
});

test('NaN / Infinity / negative and absurd waits are rejected with the step number', () => {
  const m = base({ actions: [{ type: 'wait', ms: 5 }, { type: 'wait', ms: NaN }, { type: 'wait', ms: Infinity }, { type: 'wait', ms: -1 }, { type: 'wait', ms: 99999999999 }] });
  const e = errors(V.validateMacro(m));
  assert.deepStrictEqual(e.map((i) => i.step), [2, 3, 4, 5]);
  assert.match(V.formatIssue(e[0]), /^Step 2: Wait duration must be between 0 and/);
});

test('JSON-roundtripped NaN (null) is rejected, not treated as zero', () => {
  const m = base({ actions: JSON.parse(JSON.stringify([{ type: 'wait', ms: NaN }])) });
  assert.strictEqual(errors(V.validateMacro(m)).length, 1);
});

test('coordinates, buttons, methods and keys are validated', () => {
  const m = base({ actions: [
    { type: 'moveMouse', x: 1e9, y: 0 },
    { type: 'mouseButton', button: 'thumb', method: 'press', x: 0, y: 0 },
    { type: 'keyboardKey', key: 'NotAKey', method: 'press' },
    { type: 'keyboardKey', key: 'A', method: 'hover' },
    { type: 'keyCombo', keys: [] },
    { type: 'keyCombo', keys: ['Ctrl', 'Bogus'] },
    { type: 'explode' },
  ] });
  const steps = errors(V.validateMacro(m)).map((i) => i.step);
  for (const s of [1, 2, 3, 4, 5, 6, 7]) assert.ok(steps.includes(s), `step ${s} should be flagged`);
});

test('negative coordinates (multi-monitor) are allowed', () => {
  const m = base({ actions: [{ type: 'moveMouse', x: -1920, y: -200 }] });
  assert.deepStrictEqual(errors(V.validateMacro(m)), []);
});

test('too many actions is rejected', () => {
  const m = base({ actions: Array.from({ length: V.LIMITS.MAX_ACTIONS + 5 }, () => ({ type: 'wait', ms: 1 })) });
  assert.match(errors(V.validateMacro(m))[0].message, /limit is/);
});

test('missing Run Macro reference names the missing macro and step', () => {
  const m = { ...base({ actions: [{ type: 'wait', ms: 1 }, { type: 'runMacro', macroId: 'gone', macroName: 'Farm Macro' }] }), id: 'a' };
  const e = errors(V.validateMacro(m, []));
  assert.strictEqual(e[0].step, 2);
  assert.match(e[0].message, /"Farm Macro", but that macro no longer exists/);
});

test('direct self reference is an error', () => {
  const m = { ...base({ actions: [{ type: 'runMacro', macroId: 'a' }] }), id: 'a' };
  assert.match(errors(V.validateMacro(m, [m]))[0].message, /itself|part of/);
});

test('indirect cycle A → B → C → A is detected before execution', () => {
  const mk = (id, name, target) => ({ ...base({ name, actions: [{ type: 'runMacro', macroId: target }] }), id });
  const a = mk('a', 'A', 'b');
  const b = mk('b', 'B', 'c');
  const c = mk('c', 'C', 'a');
  const e = errors(V.validateMacro(a, [a, b, c]));
  assert.ok(e.some((i) => /cycle: A → B → C → A/.test(i.message)), JSON.stringify(e));
});

test('a cycle created by editing one macro is detected using its draft, not the stored version', () => {
  const stored = { ...base({ name: 'A', actions: [] }), id: 'a' };
  const b = { ...base({ name: 'B', actions: [{ type: 'runMacro', macroId: 'a' }] }), id: 'b' };
  const draftA = { ...base({ name: 'A', actions: [{ type: 'runMacro', macroId: 'b' }] }), id: 'a' };
  assert.ok(errors(V.validateMacro(draftA, [stored, b])).some((i) => /cycle/.test(i.message)));
});

test('excessive nesting depth is rejected', () => {
  const macros = [];
  for (let i = 0; i < 8; i++) macros.push({ ...base({ name: `M${i}`, actions: i < 7 ? [{ type: 'runMacro', macroId: `m${i + 1}` }] : [] }), id: `m${i}` });
  assert.ok(errors(V.validateMacro(macros[0], macros)).some((i) => /nested/.test(i.message)));
});

test('diamond shaped (non-cyclic) nesting is fine', () => {
  const leaf = { ...base({ name: 'leaf' }), id: 'leaf' };
  const l = { ...base({ name: 'l', actions: [{ type: 'runMacro', macroId: 'leaf' }] }), id: 'l' };
  const r = { ...base({ name: 'r', actions: [{ type: 'runMacro', macroId: 'leaf' }] }), id: 'r' };
  const top = { ...base({ name: 'top', actions: [{ type: 'runMacro', macroId: 'l' }, { type: 'runMacro', macroId: 'r' }] }), id: 'top' };
  assert.deepStrictEqual(errors(V.validateMacro(top, [leaf, l, r, top])), []);
});

test('pixel trigger and schedule settings are validated only when enabled', () => {
  assert.deepStrictEqual(errors(V.validateMacro(base({ pixelTrigger: { enabled: false, x: 'x' }, schedule: { enabled: false, kind: 'nope' } }))), []);
  const bad = V.validateMacro(base({
    pixelTrigger: { enabled: true, x: 1, y: 1, color: 'red', tolerance: 999, pollMs: 1 },
    schedule: { enabled: true, kind: 'time', atTime: '25:99' },
  }));
  const text = errors(bad).map((i) => i.message).join('\n');
  assert.match(text, /Pixel trigger color/);
  assert.match(text, /tolerance/);
  assert.match(text, /poll interval/);
  assert.match(text, /HH:MM/);
});

test('hotkey, tags and screen data are validated', () => {
  const e = errors(V.validateMacro(base({ hotkey: 'Ctrl+;;', tags: ['ok', 'x'.repeat(40)], screenSize: { width: -1, height: 5 } })));
  const text = e.map((i) => i.message).join('\n');
  assert.match(text, /Hotkey/);
  assert.match(text, /tag/i);
  assert.match(text, /screen size/i);
});

test('normalizeMacro copies only whitelisted fields (no prototype pollution)', () => {
  const hostile = JSON.parse('{"name":"x","actions":[{"type":"wait","ms":5,"__proto__":{"polluted":true},"extra":"nope"}],"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"evil":1}');
  const m = V.normalizeMacro(hostile);
  assert.strictEqual(({}).polluted, undefined);
  assert.strictEqual(m.evil, undefined);
  assert.strictEqual(m.actions[0].extra, undefined);
  assert.deepStrictEqual(Object.keys(m.actions[0]).sort(), ['ms', 'type']);
});

test('normalizeMacro does not silently repair invalid values', () => {
  const m = V.normalizeMacro({ name: 'x', actions: [{ type: 'wait', ms: 'abc' }], loops: 2.5 });
  assert.ok(errors(V.validateMacro(m)).length >= 2);
});

test('salvageStoredMacro drops unusable records and sanitises stats', () => {
  assert.strictEqual(V.salvageStoredMacro(null), null);
  assert.strictEqual(V.salvageStoredMacro({ id: 'bad id!', actions: [] }), null);
  assert.strictEqual(V.salvageStoredMacro({ id: 'ok' }), null);
  const s = V.salvageStoredMacro({ id: 'ok', name: 'n', actions: [], stats: { runCount: 'x', successCount: 3 }, lastRun: { at: 5, ok: 1, error: 'e'.repeat(999) } });
  assert.strictEqual(s.stats.runCount, 0);
  assert.strictEqual(s.lastRun.error.length, 300);
});
