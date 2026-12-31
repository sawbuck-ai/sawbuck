// init.mjs: the drafted release path and the bump (release-lane-test.py's init, bump and drafted-path cases), against
// repositories of its own, in node:test.
//   node --test test/release/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kit } from './testkit.mjs';
import { init, bump, facts } from '../../release/init.mjs';
import { readManifest } from '../../release/checks.mjs';

const K = kit('init');
let n = 0;
/** A repository of the given files, its origin a GitHub address (no bare remote: init reads, it pushes nothing). */
function project(files, { remote = 'git@github.com:someone/{n}.git', branch = 'main' } = {}) {
  const name = `proj${++n}`; const d = join(K.T, name); mkdirSync(d);
  K.git(d, 'init', '-q', '-b', branch); K.write(d, files); K.git(d, 'add', '-A'); K.git(d, 'commit', '-qm', 'one');
  if (remote) K.git(d, 'remote', 'add', 'origin', remote.replace('{n}', name));
  return { d, name, g: (...a) => K.git(d, ...a) };
}
const rj = (d) => JSON.parse(readFileSync(join(d, 'release.json'), 'utf8'));
const wf = (d, f = 'publish.yml') => readFileSync(join(d, '.github', 'workflows', f), 'utf8');

// Reason: a package marked private, or a folder that publishes nothing, has no release path to draft.
test('init refuses a private package, and a folder that publishes nothing', () => {
  assert.throws(() => init(project({ 'package.json': { name: 'internal', private: true } }).d, { env: K.ENV }), /marked private/);
  assert.throws(() => init(project({ 'notes.txt': 'x' }).d, { env: K.ENV }), /nothing in .* says what it publishes/);
});

// Reason: init drafts a release.json the lane reads and a publish workflow with no token, and says what the owner enters
// at the registry; again, it changes nothing that is there.
test('init: a release.json that reads and a workflow with no token; what the owner enters at npm; again changes nothing', () => {
  const P = project({ 'package.json': { name: '@scope/newtool', version: '0.3.0', scripts: { test: 'true' } }, 'package-lock.json': '{}' });
  const o = init(P.d, { env: K.ENV }); const m = rj(P.d); const w = wf(P.d);
  assert.deepEqual(o.wrote, ['release.json', '.github/workflows/publish.yml']);
  assert.equal(readManifest(P.d).name, 'newtool'); assert.equal(m.branch, 'main'); assert.deepEqual(m.preflight, [{ what: 'the tests', run: 'npm test' }]);
  assert.match(w, /id-token: write/); assert.ok(!w.includes('NODE_AUTH_TOKEN')); assert.match(w, /npm ci && npm test/); assert.match(w, /npm publish --provenance/);
  assert.match(w, /npm install -g npm@\d+\.\d+\.\d+ &&/); assert.ok(!w.includes('npm@latest'));
  assert.ok(o.said.some((l) => l.includes(`repository someone/${P.name}, workflow file name publish.yml`)));
  assert.ok(o.said.some((l) => l.includes('names no repository that is this one')));
  writeFileSync(join(P.d, 'release.json'), `${readFileSync(join(P.d, 'release.json'), 'utf8')}\n`); const before = readFileSync(join(P.d, 'release.json'), 'utf8');
  const o2 = init(P.d, { env: K.ENV });
  assert.deepEqual(o2.wrote, []); assert.equal(readFileSync(join(P.d, 'release.json'), 'utf8'), before);
  assert.equal(o2.said.filter((l) => l.includes('was there, left as it is')).length, 2);
});

// Reason: the workflow installs nothing for a package with no dependencies, npm ci with a lock, npm install without one;
// and it starts only on a version tag, so a moving tag (v0, v1) never publishes.
test('the npm workflow: nothing installed with no dependencies, npm ci with a lock, npm install without; only version tags', () => {
  const bare = project({ 'package.json': { name: 'a1', version: '1.0.0' } }); init(bare.d, { env: K.ENV });
  assert.match(wf(bare.d), /name: Test\n\s+run: npm test --if-present/);
  const deps = project({ 'package.json': { name: 'a2', version: '1.0.0', dependencies: { x: '1' } } }); init(deps.d, { env: K.ENV });
  assert.match(wf(deps.d), /run: npm install && npm test/);
  assert.match(wf(deps.d), /tags: \["v\[0-9\]\+\.\[0-9\]\+\.\[0-9\]\+\*"\]/);
});

// Reason: a Drupal module's tag has no v, it goes to drupal.org's remote, the release page is the owner's step, and a
// .info.yml that names a version does not pass (drupal.org writes that line).
test('a Drupal module: no v in its tag, the drupal.org remote, the release page named as the owner\'s step', () => {
  const P = project({ 'drupalmod.info.yml': "name: 'A module'\ntype: module\n", 'composer.json': { name: 'drupal/drupalmod', type: 'drupal-module' } }, { branch: '1.0.x' });
  P.g('remote', 'add', 'drupal', 'git@git.drupal.org:project/drupalmod.git');
  const o = init(P.d, { env: K.ENV }); const m = rj(P.d);
  assert.equal(m.tag, '{version}'); assert.equal(m.remote, 'drupal'); assert.equal(m.version, 'ask');
  assert.match(m.owner_after_tag[0].say, /drupal\.org\/project\/drupalmod/); assert.ok(m.after.some((c) => c.what === m.owner_after_tag[0].until), 'its "until" names a check after release'); assert.ok(m.preflight.some((c) => /no \.info\.yml names a version/.test(c.what)));
  assert.ok(o.said.includes('  no workflow: pushing the tag is the whole release'));
});

// Reason: a Rust crate: its version from Cargo.toml's [package], tests locked, its files listed, crates.io asked with a
// User-Agent, yank as the way back, trusted publishing, and the first version by hand.
test('a Rust crate: Cargo.toml\'s version, cargo test --locked, the file list, crates.io with a User-Agent, yank, the first by hand', () => {
  const P = project({ 'Cargo.toml': '[package]\nname = "rules"\nversion = "0.1.0"\n\n[dependencies]\nserde = "0.1.0"\n', 'Cargo.lock': '' });
  const o = init(P.d, { env: K.ENV }); const m = rj(P.d); const w = wf(P.d);
  assert.match(m.version, /Cargo\.toml/); assert.deepEqual(m.preflight, [{ what: 'the tests', run: 'cargo test --locked' }]); assert.match(m.ships, /cargo package --list/);
  assert.ok(m.after.some((c) => /-A sawbuck https:\/\/crates\.io\/api\/v1\/crates\/rules/.test(c.run))); assert.match(m.way_back[0], /cargo yank/);
  assert.match(w, /crates-io-auth-action/); assert.ok(o.said.some((l) => /first version is yours, by hand/.test(l)));
});

// Reason: bump moves a crate's [package] version and Cargo.lock's own entry, and leaves a dependency of the same number.
test('bump on a crate: [package] and Cargo.lock\'s own entry move; a dependency of the same number stays, in both', () => {
  const P = project({ 'Cargo.toml': '[package]\nname = "rules"\nversion = "0.1.0"\n\n[dependencies]\nserde = "0.1.0"\n',
    'Cargo.lock': '[[package]]\nname = "rules"\nversion = "0.1.0"\n\n[[package]]\nname = "serde"\nversion = "0.1.0"\n',
    'release.json': { name: 'rules', version: 'python3 -c "import tomllib; print(tomllib.load(open(\'Cargo.toml\',\'rb\'))[\'package\'][\'version\'])"', versions: ['Cargo.toml'] } });
  const o = bump(P.d, '0.2.0', { env: K.ENV, old: '0.1.0' });
  assert.equal(o.ok, true, o.said.join('\n'));
  const t = readFileSync(join(P.d, 'Cargo.toml'), 'utf8'); const l = readFileSync(join(P.d, 'Cargo.lock'), 'utf8');
  assert.match(t, /^version = "0\.2\.0"$/m); assert.match(t, /^serde = "0\.1\.0"$/m);
  assert.match(l, /name = "rules"\nversion = "0\.2\.0"/); assert.match(l, /name = "serde"\nversion = "0\.1\.0"/);
});

// Reason: bump sets the version in every file named and the lock's own, and nothing else: not a dependency of the same
// number, not 1.2.30, not another table's version; with no "versions", the one file the version command reads.
test('bump: every file named and the lock\'s own, nothing else; with no "versions", the file the version command reads', () => {
  const P = project({
    'package.json': { name: 't', version: '1.2.3', dependencies: { other: '1.2.3' } },
    'package-lock.json': { name: 't', version: '1.2.3', packages: { '': { version: '1.2.3' }, 'node_modules/other': { version: '1.2.3' } } },
    'pyproject.toml': '[project]\nname = "t"\nversion = "1.2.3"\n\n[tool.other]\nversion = "1.2.3"\n',
    'README.md': 'version 1.2.3, not 1.2.30\n',
    'release.json': { name: 't', version: K.CAT('VERSION'), versions: ['package.json', 'pyproject.toml', 'README.md'] }, VERSION: '1.2.3\n' });
  const o = bump(P.d, '1.2.4', { env: K.ENV }); assert.equal(o.ok, true, o.said.join('\n'));
  const pj = JSON.parse(readFileSync(join(P.d, 'package.json'), 'utf8')); const lk = JSON.parse(readFileSync(join(P.d, 'package-lock.json'), 'utf8'));
  assert.equal(pj.version, '1.2.4'); assert.equal(pj.dependencies.other, '1.2.3');
  assert.deepEqual([lk.version, lk.packages[''].version, lk.packages['node_modules/other'].version], ['1.2.4', '1.2.4', '1.2.3']);
  const py = readFileSync(join(P.d, 'pyproject.toml'), 'utf8'); assert.match(py, /\[project\]\nname = "t"\nversion = "1\.2\.4"/); assert.match(py, /\[tool\.other\]\nversion = "1\.2\.3"/);
  assert.equal(readFileSync(join(P.d, 'README.md'), 'utf8'), 'version 1.2.4, not 1.2.30\n');
  assert.equal(P.g('log', '--oneline').split('\n').length, 1);
  const Q = project({ 'package.json': { name: 'q', version: '2.0.0', dependencies: { x: '2.0.0' } }, 'release.json': { name: 'q', version: 'node -p "require(\'./package.json\').version"' } });
  assert.equal(bump(Q.d, '2.0.1', { env: K.ENV }).ok, true);
  const q = JSON.parse(readFileSync(join(Q.d, 'package.json'), 'utf8')); assert.deepEqual([q.version, q.dependencies.x], ['2.0.1', '2.0.0']);
});

// Reason: a prepare step that fails makes the bump fail, and says so.
test('a prepare step that fails makes the bump fail, and says so', () => {
  const P = project({ VERSION: '1.0.0\n', 'release.json': { name: 'p', version: K.CAT('VERSION'), versions: ['VERSION'], prepare: ['exit 4'] } });
  const o = bump(P.d, '1.0.1', { env: K.ENV }); assert.equal(o.ok, false); assert.ok(o.said.some((l) => /prepare: exit 4: exit 4/.test(l)));
});

// Reason: on a work branch, in a clone with no origin/HEAD, the release branch is the remote's master, not the branch
// checked out.
test('init on a work branch with no origin/HEAD names the remote\'s master as the release branch', () => {
  const bareRemote = join(K.T, `bare${++n}.git`); K.git(K.T, 'init', '-q', '--bare', '-b', 'master', bareRemote);
  const P = project({ 'package.json': { name: 'wb', version: '1.0.0' } }, { remote: bareRemote, branch: 'master' });
  P.g('push', '-q', 'origin', 'master'); P.g('fetch', '-q', 'origin'); P.g('checkout', '-q', '-b', 'release-path');
  assert.equal(facts(P.d, K.ENV).branch, 'master');
});

// Reason: a package in a folder takes its own tag (mcp-v) and its own workflow at the repository's top, started only by
// its tags and run in its folder; the top's never meets it.
test("init in a package's folder: its own tag, its own workflow at the top, started only by its tags, run in its folder", () => {
  const P = project({ 'package.json': { name: 'top', version: '1.0.0' }, 'mcp/package.json': { name: 'mcp-server', version: '0.8.0' } });
  init(join(P.d, 'mcp'), { env: K.ENV }); const m = rj(join(P.d, 'mcp')); const w = wf(P.d, 'publish-mcp.yml');
  assert.equal(m.tag, 'mcp-v{version}'); assert.match(w, /tags: \["mcp-v\[0-9\]/); assert.match(w, /working-directory: mcp/); assert.match(w, /test "mcp-v\$\(/);
  assert.ok(!existsSync(join(P.d, '.github', 'workflows', 'publish.yml')));
  assert.ok(m.after.some((c) => /--workflow publish-mcp\.yml --branch mcp-v\{version\}/.test(c.run)));
});

// Reason: a GitHub Action's moving tag is read from the repository: the bare tag that points where the last version tag
// does (v1 here, while v0 is elsewhere).
test('init reads a GitHub Action\'s moving tag: the bare tag where the last version tag points (v1, while v0 is elsewhere)', () => {
  const P = project({ 'action.yml': 'name: x\n' }); P.g('tag', 'v0');
  K.write(P.d, { 'a.txt': 'x' }); P.g('add', '-A'); P.g('commit', '-qm', 'two'); P.g('tag', '-a', 'v1.4.0', '-m', 'v1.4.0'); P.g('tag', 'v1');
  init(P.d, { env: K.ENV }); assert.equal(rj(P.d).moving_tag, 'v1');
});

// Reason: a Claude Code plugin's version is read from plugin.json, not asked; Claude Code validates it; after the tag
// the default branch is asked for the version; no workflow.
test('a Claude Code plugin: its version from plugin.json, Claude Code validates it, the default branch asked after; no workflow', () => {
  const P = project({ '.claude-plugin/plugin.json': { name: 'copy-blocks', version: '0.2.0' } });
  const o = init(P.d, { env: K.ENV }); const m = rj(P.d);
  assert.match(m.version, /plugin\.json/); assert.equal(m.tag, 'v{version}'); assert.deepEqual(m.versions, ['.claude-plugin/plugin.json']);
  assert.ok(m.preflight.some((c) => c.run === 'claude plugin validate .')); assert.ok(m.after.some((c) => /raw\.githubusercontent\.com\/someone\/.*\/main\/\.claude-plugin\/plugin\.json/.test(c.run)));
  assert.deepEqual(o.wrote, ['release.json']);
});

// Reason: npm and PyPI together: npm first and PyPI last, and both registries are asked after.
test('npm and PyPI together: npm first and PyPI last, both asked after', () => {
  const P = project({ 'package.json': { name: 'both', version: '1.0.0' }, 'pyproject.toml': '[project]\nname = "both-py"\nversion = "1.0.0"\n' });
  init(P.d, { env: K.ENV }); const w = wf(P.d); const m = rj(P.d);
  assert.ok(w.indexOf('npm publish') < w.indexOf('pypi-publish')); assert.match(w, /npm first and PyPI last/);
  assert.ok(m.after.some((c) => /npm serves/.test(c.what)) && m.after.some((c) => /PyPI serves/.test(c.what)));
  assert.deepEqual(m.versions, ['package.json', 'pyproject.toml']);
});

// Reason: in a worktree, the tool is named after its remote's repository and its session after the main checkout's folder.
test("init in a worktree names the tool after its remote's repository and the session after the main checkout's folder", () => {
  const P = project({ 'action.yml': 'name: x\n' }, { remote: 'git@github.com:someone/the-action.git' });
  const wt = join(K.T, `wt${++n}`); P.g('worktree', 'add', '-q', '-b', 'side', wt);
  const f = facts(wt, K.ENV); assert.equal(f.name, 'the-action');
  init(wt, { env: K.ENV }); assert.equal(rj(wt).session, P.name);
});
