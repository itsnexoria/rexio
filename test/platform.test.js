const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { EventEmitter } = require('events');
const { tmpDir } = require('./helpers');
const roblox = require('../src/roblox');
const flags = require('../src/flags');
const { createSoberConfig, splitHeader } = require('../src/soberConfig');
const { createWindowsConfig } = require('../src/windowsConfig');
const { isSafeExternalUrl, isRobloxUrl } = require('../src/urlPolicy');
const logger = require('../src/logger');
const args = require('../src/ipcArgs');
const { writeFileAtomic, readJsonFile, quarantineFile } = require('../src/atomicFile');

// ---------------- Roblox URIs ----------------

test('launch URIs encode the ticket and never leak raw separators', () => {
  const uri = roblox.buildLaunchUri('a+b c/d=');
  assert.ok(uri.startsWith('roblox-player:1+launchmode:app+gameinfo:a%2Bb%20c%2Fd%3D+launchtime:'));
  assert.ok(!uri.includes('a+b c'));
});

test('join URIs carry the place id inside an encoded launcher URL and reject bad ids', () => {
  const uri = roblox.buildJoinPlaceUri('tick', 920587237);
  assert.match(uri, /launchmode:play/);
  assert.match(decodeURIComponent(uri.match(/placelauncherurl:([^+]+)/)[1]), /placeId=920587237&/);
  for (const bad of [0, -1, 1.5, '12', NaN, null, 'x&placeId=1']) assert.throws(() => roblox.buildJoinPlaceUri('t', bad), (e) => e.kind === 'client');
});

// ---------------- Roblox error classification ----------------

const res = (status, headers = {}, body = '') => ({ status, headers, body });

roblox._internals.setPaceGap(0);

test('HTTP statuses map to the right error kinds without leaking data', () => {
  const c = roblox._internals.classify;
  assert.strictEqual(c(res(200), 'x'), null);
  assert.strictEqual(c(res(401), 'x').kind, 'auth');
  assert.strictEqual(c(res(403), 'x').code, 'COOKIE_EXPIRED');
  assert.strictEqual(c(res(503), 'x').kind, 'server');
  assert.strictEqual(c(res(418), 'x').kind, 'client');
  const rl = c(res(429, { 'retry-after': '12' }), 'presence');
  assert.strictEqual(rl.kind, 'ratelimit');
  assert.strictEqual(rl.retryAfterMs, 12000);
  assert.match(rl.message, /12s/);
  assert.strictEqual(c(res(429, { 'retry-after': '99999' }), 'x').retryAfterMs, 60000, 'capped');
  roblox._internals.resetRateLimit();
  assert.strictEqual(c(res(429), 'x').retryAfterMs, 5000, 'default when header is missing');
  roblox._internals.resetRateLimit();
});

test('repeated 429s without a header back off 5s, 10s, 20s ... capped at 60s, and success resets it', () => {
  const c = roblox._internals.classify;
  roblox._internals.resetRateLimit();
  assert.deepStrictEqual([1, 2, 3, 4, 5, 6].map(() => c(res(429), 'x').retryAfterMs), [5000, 10000, 20000, 40000, 60000, 60000]);
  roblox._internals.resetRateLimit();
});

test('the rate-limit listener hears about each 429 and getRateLimit reports the active window', () => {
  roblox._internals.resetRateLimit();
  const seen = [];
  roblox.onRateLimit((until) => seen.push(until));
  assert.strictEqual(roblox.getRateLimit().until, null);
  roblox._internals.classify(res(429, { 'retry-after': '30' }), 'x');
  assert.strictEqual(seen.length, 1);
  const until = roblox.getRateLimit().until;
  assert.ok(until > Date.now() + 25000 && until <= Date.now() + 30000);
  roblox.onRateLimit(() => { throw new Error('listener bugs must not break requests'); });
  assert.doesNotThrow(() => roblox._internals.classify(res(429, { 'retry-after': '1' }), 'x'));
  roblox.onRateLimit(null);
  roblox._internals.resetRateLimit();
});

test('after a 429, background refreshes back off without touching the network', async () => {
  roblox._internals.classify(res(429, { 'retry-after': '30' }), 'x');
  await assert.rejects(roblox.getUserInfo('cookie', { background: true }), (e) => e.kind === 'ratelimit');
  await assert.rejects(roblox.getPresence('cookie', [1], { background: true }), (e) => e.kind === 'ratelimit');
  roblox._internals.resetRateLimit();
});

// ---------------- Roblox request(): timeouts, size cap, network failure ----------------

function withFakeHttps(impl, fn) {
  const orig = https.request;
  https.request = impl;
  return Promise.resolve().then(fn).finally(() => { https.request = orig; });
}

test('a server that never answers is abandoned after the timeout', async () => {
  let destroyed = false;
  await withFakeHttps(() => Object.assign(new EventEmitter(), { write() {}, end() {}, destroy() { destroyed = true; } }), async () => {
    const t0 = Date.now();
    await assert.rejects(roblox._internals.request({ hostname: 'x' }, null, { timeoutMs: 80 }), (e) => e.kind === 'network' && /respond/.test(e.message));
    assert.ok(Date.now() - t0 < 1000);
    assert.ok(destroyed, 'socket destroyed');
  });
});

test('a server that trickles bytes forever is still cut off by the overall deadline', async () => {
  await withFakeHttps((opts, cb) => {
    const req = Object.assign(new EventEmitter(), { write() {}, end() { const r = new EventEmitter(); cb(r); const iv = setInterval(() => r.emit('data', Buffer.from('x')), 10); req.destroy = () => clearInterval(iv); }, destroy() {} });
    return req;
  }, async () => {
    await assert.rejects(roblox._internals.request({}, null, { timeoutMs: 100 }), (e) => e.kind === 'network');
  });
});

test('oversized responses are rejected as malformed', async () => {
  await withFakeHttps((opts, cb) => {
    const req = Object.assign(new EventEmitter(), { write() {}, destroy() {}, end() { const r = new EventEmitter(); r.statusCode = 200; r.headers = {}; cb(r); r.emit('data', Buffer.alloc(2048)); } });
    return req;
  }, async () => {
    await assert.rejects(roblox._internals.request({}, null, { maxBytes: 1024 }), (e) => e.kind === 'malformed');
  });
});

test('connection errors become friendly network errors that carry no request data', async () => {
  await withFakeHttps(() => { const req = Object.assign(new EventEmitter(), { write() {}, destroy() {}, end() { setImmediate(() => req.emit('error', Object.assign(new Error('getaddrinfo ENOTFOUND secret-host'), { code: 'ENOTFOUND' }))); } }); return req; }, async () => {
    await assert.rejects(roblox._internals.request({ headers: { Cookie: 'SECRET' } }), (e) => e.kind === 'network' && !/SECRET|secret-host/.test(e.message) && /ENOTFOUND/.test(e.message));
  });
});

test('getUserInfo validates the shape of the response', async () => {
  const reply = (status, body, headers = {}) => (opts, cb) => Object.assign(new EventEmitter(), { write() {}, destroy() {}, end() { const r = new EventEmitter(); r.statusCode = status; r.headers = headers; cb(r); r.emit('data', Buffer.from(body)); r.emit('end'); } });
  await withFakeHttps(reply(200, '{"id":5,"name":"bob"}'), async () => {
    assert.deepStrictEqual(await roblox.getUserInfo('c'), { id: 5, name: 'bob', displayName: 'bob' });
  });
  for (const body of ['not json', '{}', '{"id":"5","name":"x"}', '{"id":-1,"name":"x"}', 'null']) {
    await withFakeHttps(reply(200, body), async () => { await assert.rejects(roblox.getUserInfo('c'), (e) => e.kind === 'malformed', body); });
  }
  await withFakeHttps(reply(401, ''), async () => { await assert.rejects(roblox.getUserInfo('c'), (e) => e.kind === 'auth'); });
});

test('avatar image URLs are limited to https Roblox CDN hosts', () => {
  assert.ok(roblox.isRobloxCdnImage('https://tr.rbxcdn.com/abc/150/150/Image/Png'));
  for (const bad of ['http://tr.rbxcdn.com/a', 'https://evil.com/a', 'https://rbxcdn.com.evil.com/a', 'javascript:alert(1)', 'data:image/png;base64,AAA', '']) assert.strictEqual(roblox.isRobloxCdnImage(bad), false, bad);
});

test('id lists are chunked to the API limit', () => {
  const chunks = roblox._internals.chunk(Array.from({ length: 250 }, (_, i) => i), 100);
  assert.deepStrictEqual(chunks.map((c) => c.length), [100, 100, 50]);
});

// ---------------- FastFlags ----------------

test('flag values parse to booleans/numbers/strings', () => {
  assert.strictEqual(flags.parseFlagValue('true'), true);
  assert.strictEqual(flags.parseFlagValue('123'), 123);
  assert.strictEqual(flags.parseFlagValue('1.5'), 1.5);
  assert.strictEqual(flags.parseFlagValue('True'), 'True');
  assert.strictEqual(flags.parseFlagValue('hello world'), 'hello world');
});

test('flag names: empty, duplicates-of-prototype, and junk are refused', () => {
  assert.ok(flags.checkFlagName('DFIntTaskSchedulerTargetFps') === null);
  for (const bad of ['', '  ', '__proto__', 'constructor', 'prototype', '1abc', 'has space', 'a-b', 'x'.repeat(200), null]) assert.ok(flags.checkFlagName(bad), String(bad));
});

test('validateFlags returns a clean copy and lists every problem', () => {
  assert.strictEqual(flags.validateFlags([]).ok, false);
  const r = flags.validateFlags({ Good: 1, 'bad name': 2, AlsoGood: 'x', Obj: { a: 1 }, Inf: Infinity });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(Object.keys(r.fflags), ['Good', 'AlsoGood']);
  assert.strictEqual(r.errors.length, 3);
  assert.ok(flags.validateFlags({ A: true, B: 2, C: 'x' }).ok);
});

test('applySoberEdits keeps unknown fields, rejects bad values, and never half-applies', () => {
  const current = { discord_rpc_enabled: false, secret_future_field: { keep: 1 }, fflags: { Old: 1 } };
  const ok = flags.applySoberEdits(current, { discord_rpc_enabled: true, touch_mode: 'on', fflags: { New: 2 } });
  assert.ok(ok.ok);
  assert.deepStrictEqual(ok.config, { discord_rpc_enabled: true, secret_future_field: { keep: 1 }, touch_mode: 'on', fflags: { New: 2 } });
  const bad = flags.applySoberEdits(current, { discord_rpc_enabled: 'yes', touch_mode: 'sideways', fflags: { 'x y': 1 }, evil_key: 1 });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.errors.length, 3);
  assert.strictEqual(bad.config.evil_key, undefined, 'unknown keys from the renderer are ignored');
  assert.strictEqual(flags.applySoberEdits(current, null).ok, false);
});

// ---------------- Sober config ----------------

const soberIn = () => { const dir = tmpDir(); const file = path.join(dir, 'config.json'); return { file, cfg: createSoberConfig({ configPath: file }) }; };

test('sober: header lines survive a load/save round trip; a backup copy is written', () => {
  const { file, cfg } = soberIn();
  fs.writeFileSync(file, '// generated by sober\n// do not edit\n{\n  "enable_gamemode": false,\n  "extra": 1\n}\n');
  const loaded = cfg.load();
  assert.strictEqual(loaded.header, '// generated by sober\n// do not edit');
  cfg.save({ enable_gamemode: true, fflags: { DFFlagX: true } });
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(raw.startsWith('// generated by sober\n// do not edit\n{'));
  assert.deepStrictEqual(JSON.parse(raw.slice(raw.indexOf('{'))), { enable_gamemode: true, extra: 1, fflags: { DFFlagX: true } });
  assert.ok(fs.existsSync(`${file}.rexio-bak`));
});

test('sober: missing, malformed and non-object configs give specific errors and are never overwritten', () => {
  const { file, cfg } = soberIn();
  assert.throws(() => cfg.load(), (e) => e.code === 'MISSING' && /Launch Sober once/.test(e.message));
  assert.throws(() => cfg.save({ fflags: {} }), (e) => e.code === 'MISSING');
  assert.ok(!fs.existsSync(file), 'save must not create a config out of nothing');
  fs.writeFileSync(file, '{ "broken": ');
  assert.throws(() => cfg.load(), (e) => e.code === 'INVALID_JSON');
  assert.throws(() => cfg.save({ fflags: { A: 1 } }), (e) => e.code === 'INVALID_JSON');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{ "broken": ');
  fs.writeFileSync(file, '[1,2]');
  assert.throws(() => cfg.load(), (e) => e.code === 'INVALID_JSON');
});

test('sober: invalid edits are rejected before any write', () => {
  const { file, cfg } = soberIn();
  fs.writeFileSync(file, '{"a":1}');
  assert.throws(() => cfg.save({ fflags: { 'bad name': 1 } }), (e) => e.code === 'INVALID');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"a":1}');
});

test('splitHeader handles files with no header or no object', () => {
  assert.deepStrictEqual(splitHeader('{"a":1}'), { header: '', jsonText: '{"a":1}' });
  assert.strictEqual(splitHeader('// only comments').header, '');
});

// ---------------- Windows config ----------------

function winIn() {
  const root = tmpDir();
  const make = (name, mtime, settings) => {
    const d = path.join(root, name);
    fs.mkdirSync(d, { recursive: true });
    const exe = path.join(d, 'RobloxPlayerBeta.exe');
    fs.writeFileSync(exe, '');
    fs.utimesSync(exe, mtime, mtime);
    if (settings !== undefined) { fs.mkdirSync(path.join(d, 'ClientSettings')); fs.writeFileSync(path.join(d, 'ClientSettings', 'ClientAppSettings.json'), settings); }
    return d;
  };
  return { root, make, cfg: createWindowsConfig({ versionsDir: () => root }) };
}

test('windows: the newest Roblox version folder is used, stale and non-client folders ignored', () => {
  const w = winIn();
  w.make('version-old', new Date(2024, 1, 1), '{"Old":1}');
  const newest = w.make('version-new', new Date(2026, 1, 1));
  fs.mkdirSync(path.join(w.root, 'not-a-client'));
  assert.strictEqual(w.cfg.findVersionFolder(), newest);
  assert.deepStrictEqual(w.cfg.load().config.fflags, {}, 'missing ClientAppSettings.json is an empty config, not an error');
});

test('windows: save creates ClientSettings and writes flat flags; load reads them back', () => {
  const w = winIn();
  w.make('version-1', new Date());
  w.cfg.save({ fflags: { DFIntX: 5, FFlagY: true } });
  const file = path.join(w.cfg.findVersionFolder(), 'ClientSettings', 'ClientAppSettings.json');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { DFIntX: 5, FFlagY: true });
  assert.deepStrictEqual(w.cfg.load().config.fflags, { DFIntX: 5, FFlagY: true });
});

test('windows: not installed, invalid JSON and invalid flags give clear errors and protect the file', () => {
  const none = createWindowsConfig({ versionsDir: () => path.join(tmpDir(), 'nope') });
  assert.throws(() => none.load(), (e) => e.code === 'NOT_INSTALLED');
  const w = winIn();
  w.make('version-1', new Date(), '{ nope');
  assert.throws(() => w.cfg.load(), (e) => e.code === 'INVALID_JSON');
  assert.throws(() => w.cfg.save({ fflags: { A: 1 } }), (e) => e.code === 'INVALID_JSON');
  const w2 = winIn();
  w2.make('version-1', new Date(), '{"Keep":1}');
  assert.throws(() => w2.cfg.save({ fflags: { 'bad name': 1 } }), (e) => e.code === 'INVALID');
  assert.strictEqual(fs.readFileSync(path.join(w2.cfg.findVersionFolder(), 'ClientSettings', 'ClientAppSettings.json'), 'utf8'), '{"Keep":1}');
});

test('windows: a BOM and empty file are tolerated', () => {
  const w = winIn();
  w.make('version-1', new Date(), '\uFEFF{"A":1}');
  assert.deepStrictEqual(w.cfg.load().config.fflags, { A: 1 });
  const w2 = winIn();
  w2.make('version-1', new Date(), '   ');
  assert.deepStrictEqual(w2.cfg.load().config.fflags, {});
});

// ---------------- URL policy ----------------

test('only https links to allowlisted hosts may be opened externally', () => {
  for (const ok of ['https://github.com/itsnexoria/rexio', 'https://www.roblox.com/download', 'https://sober.vinegarhq.org', 'https://docs.github.com/x']) assert.ok(isSafeExternalUrl(ok), ok);
  for (const bad of [
    'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<script>', 'vbscript:x', 'http://github.com', 'ftp://github.com',
    'https://evil.com', 'https://github.com.evil.com', 'https://evilgithub.com', 'https://user:pw@github.com', 'roblox-player:1+x', 'steam://run/1',
    '', null, undefined, 42, {}, 'https://' + 'a'.repeat(3000) + '.github.com', '//github.com', 'github.com',
  ]) assert.strictEqual(isSafeExternalUrl(bad), false, String(bad));
});

test('the login window may only stay on Roblox', () => {
  assert.ok(isRobloxUrl('https://www.roblox.com/login'));
  for (const bad of ['http://www.roblox.com', 'https://roblox.com.evil.com', 'https://evilroblox.com', 'file:///x', 'garbage']) assert.strictEqual(isRobloxUrl(bad), false, bad);
});

// ---------------- logger redaction ----------------

test('secrets never reach logs or user-visible messages', () => {
  const cookie = `_|WARNING:-DO-NOT-SHARE-THIS.--${'Ab1'.repeat(60)}`;
  const samples = [`failed with cookie ${cookie} oops`, `Cookie: .ROBLOSECURITY=${cookie}; other=1`, `rbx-authentication-ticket: ${'T'.repeat(50)}`, `roblox-player:1+launchmode:app+gameinfo:${'Z'.repeat(80)}+launchtime:1`, `token ${'q'.repeat(200)}`];
  for (const s of samples) {
    const out = logger.redact(s);
    assert.ok(!out.includes(cookie) && !/Ab1Ab1Ab1Ab1/.test(out) && !/T{30}/.test(out) && !/Z{30}/.test(out) && !/q{50}/.test(out), out);
  }
  assert.strictEqual(logger.redact('plain message'), 'plain message');
});

// ---------------- IPC argument validation ----------------

test('ipc argument coercion rejects anything unexpected', () => {
  assert.strictEqual(args.userId('123'), 123);
  assert.strictEqual(args.userId(5), 5);
  for (const bad of [0, -1, 1.5, 'abc', '1e9', null, undefined, {}, [], '12345678901234567890', NaN]) assert.throws(() => args.userId(bad), args.ArgError, String(bad));
  assert.throws(() => args.userIdList([1, 'x']), args.ArgError);
  assert.throws(() => args.string(5), args.ArgError);
  assert.throws(() => args.string('x'.repeat(2000)), args.ArgError);
  assert.throws(() => args.bool('true'), args.ArgError);
  assert.throws(() => args.int(1.2), args.ArgError);
  assert.throws(() => args.int(-1, { min: 0 }), args.ArgError);
});

// ---------------- atomic file helpers ----------------

test('atomic writes replace the file whole and leave no temp files behind', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'x.json');
  writeFileAtomic(f, '{"v":1}');
  writeFileAtomic(f, '{"v":2}');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '{"v":2}');
  assert.deepStrictEqual(fs.readdirSync(dir), ['x.json']);
});

test('a failed atomic write leaves the original intact and cleans its temp file', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'x.json');
  fs.writeFileSync(f, 'original');
  fs.mkdirSync(path.join(dir, 'target-is-dir'));
  assert.throws(() => writeFileAtomic(path.join(dir, 'target-is-dir'), 'data'));
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'original');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['target-is-dir', 'x.json']);
});

test('readJsonFile distinguishes missing, ok, empty and corrupt; quarantine keeps the bytes', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'a.json');
  assert.strictEqual(readJsonFile(f).status, 'missing');
  fs.writeFileSync(f, '\uFEFF{"a":1}');
  assert.deepStrictEqual(readJsonFile(f), { status: 'ok', data: { a: 1 } });
  fs.writeFileSync(f, '');
  assert.strictEqual(readJsonFile(f).status, 'corrupt');
  fs.writeFileSync(f, '{oops');
  assert.strictEqual(readJsonFile(f).status, 'corrupt');
  const moved = quarantineFile(f);
  assert.ok(!fs.existsSync(f));
  assert.strictEqual(fs.readFileSync(moved, 'utf8'), '{oops');
});
