// Static checks that don't need Electron: syntax, IPC parity, renderer API parity,
// HTML id integrity, and "no unsafe HTML sinks in the renderer".
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const problems = [];
const fail = (msg) => problems.push(msg);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) walk(rel, out);
    else if (e.name.endsWith('.js')) out.push(rel);
  }
  return out;
}

// 1. syntax
const jsFiles = ['src', 'renderer', 'scripts', 'test'].flatMap((d) => walk(d));
for (const f of jsFiles) {
  const r = spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8' });
  if (r.status !== 0) fail(`syntax error in ${f}:\n${r.stderr}`);
}

// 2. preload <-> main IPC parity
const preload = read('src/preload.js');
const main = read('src/main.js');
const invokes = [...preload.matchAll(/invoke\('([^']+)'\)/g)].map((m) => m[1]);
const handlers = [...main.matchAll(/\bhandle(?:Result)?\('([^']+)'/g)].map((m) => m[1]);
invokes.filter((c) => !handlers.includes(c)).forEach((c) => fail(`preload invokes "${c}" but main has no handler`));
handlers.filter((c) => !invokes.includes(c)).forEach((c) => fail(`main handles "${c}" but preload never exposes it`));
const dup = handlers.filter((c, i) => handlers.indexOf(c) !== i);
dup.forEach((c) => fail(`duplicate IPC handler "${c}"`));
[...preload.matchAll(/\bon\('([^']+)'\)/g)].map((m) => m[1]).forEach((ch) => {
  if (!main.includes(`'${ch}'`)) fail(`preload listens to "${ch}" but main never sends it`);
});
if (/require\((?!'electron')/.test(preload)) fail('preload must only require electron (it runs sandboxed)');

// 3. renderer API parity
const exposed = [...preload.matchAll(/^\s{2}(\w+): (?:invoke|on)\(/gm)].map((m) => m[1]);
const rendererJs = walk('renderer').map((f) => ({ f, src: read(f) }));
const used = new Set();
for (const { f, src } of rendererJs) {
  for (const m of src.matchAll(/window\.api\.(\w+)/g)) {
    used.add(m[1]);
    if (!exposed.includes(m[1])) fail(`${f} uses window.api.${m[1]} which preload does not expose`);
  }
}
exposed.filter((n) => !used.has(n)).forEach((n) => fail(`preload exposes api.${n} but no renderer code uses it`));

// 4. HTML integrity
const html = read('renderer/index.html');
const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
ids.filter((id, i) => ids.indexOf(id) !== i).forEach((id) => fail(`duplicate HTML id "${id}"`));
const idSet = new Set(ids);
for (const { f, src } of rendererJs) {
  for (const m of src.matchAll(/(?:getElementById|\$)\('([^']+)'\)/g)) {
    if (!idSet.has(m[1])) fail(`${f} references #${m[1]} which is not in index.html`);
  }
}
for (const m of html.matchAll(/(?:src|href)="(?!https?:|#)([^"]+)"/g)) {
  if (!fs.existsSync(path.join(root, 'renderer', m[1]))) fail(`index.html references missing file ${m[1]}`);
}
for (const m of html.matchAll(/aria-(?:labelledby|controls)="([^"]+)"/g)) {
  if (!idSet.has(m[1])) fail(`aria reference to missing id "${m[1]}"`);
}
for (const m of html.matchAll(/<label[^>]*\sfor="([^"]+)"/g)) {
  if (!idSet.has(m[1])) fail(`<label for="${m[1]}"> points at a missing id`);
}
if (/\sstyle="/.test(html)) fail('inline style attributes are blocked by the CSP; use a class');
if (/\son\w+="/.test(html)) fail('inline event handlers are blocked by the CSP');

// 5. unsafe sinks
const sinks = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\s*\(|new Function)\b/;
for (const { f, src } of rendererJs) {
  src.split('\n').forEach((line, i) => {
    if (sinks.test(line.replace(/\/\/.*$/, ''))) fail(`${f}:${i + 1} uses an unsafe HTML/eval sink`);
  });
}

// 6. packaging
const pkg = JSON.parse(read('package.json'));
for (const key of ['icon']) {
  for (const target of ['linux', 'win']) {
    const p = pkg.build?.[target]?.[key];
    if (!p || !fs.existsSync(path.join(root, p))) fail(`build.${target}.${key} missing on disk: ${p}`);
  }
}
if (!/^\d+\.\d+\.\d+/.test(pkg.version)) fail('package.json version is not semver');
if (pkg.main && !fs.existsSync(path.join(root, pkg.main))) fail('package.json main is missing');

if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n - ${problems.join('\n - ')}\n`);
  process.exit(1);
}
console.log(`check ok: ${jsFiles.length} files, ${handlers.length} IPC channels, ${exposed.length} renderer APIs, ${ids.length} HTML ids`);
