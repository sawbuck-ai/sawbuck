// request.mjs against git repositories of its own, each with a bare remote beside it, in a HOME of its own: the
// lane's cases of the release request and its checks before release (release-lane-test.py), in node:test.
//   node --test test/release/
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openStore } from '../../release/store.mjs';
import { request } from '../../release/request.mjs';

const made = []; const tmp = (p) => { const d = mkdtempSync(join(tmpdir(), p)); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });   // what the tests made goes when they end


const T = tmp('request-');
const HOME = join(T, 'home'); mkdirSync(HOME);
writeFileSync(join(HOME, '.gitconfig'), '[user]\n\tname = t\n\temail = t@t\n[init]\n\tdefaultBranch = main\n');
const ENV = { ...process.env, HOME, USERPROFILE: HOME, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(HOME, '.gitconfig') };
const git = (d, ...a) => execFileSync('git', ['-C', d, ...a], { env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let n = 0;
const store = () => openStore(join(T, `state-${++n}`));
// The repositories' own commands, as node lines: a POSIX shell and Windows' cmd both run them (no $, no backslash).
const js = (code) => `node -e ${JSON.stringify(code)}`;
const CAT = (f) => `node -p ${JSON.stringify(`require('fs').readFileSync('${f}', 'utf8').trim()`)}`;
const EXISTS = (f) => js(`process.exit(require('fs').existsSync('${f}') ? 0 : 1)`);
const TOUCH = (f) => js(`require('fs').writeFileSync('${f}', '')`);
const LS = js("console.log(require('fs').readdirSync('.').filter((f) => !f.startsWith('.')).join(require('os').EOL))");

function write(d, files) {
  for (const [k, v] of Object.entries(files)) { mkdirSync(dirname(join(d, k)), { recursive: true }); writeFileSync(join(d, k), typeof v === 'string' ? v : JSON.stringify(v)); }
}
/** A repository with a bare remote, VERSION 1.2.3, a check that passes while `passes` is there, and its files as what ships. */
function repo(manifest = {}, files = {}) {
  const name = `tool${++n}`; const d = join(T, name); const bare = join(T, `${name}.git`);
  mkdirSync(d); git(T, 'init', '-q', '--bare', '-b', 'main', bare); git(d, 'init', '-q', '-b', 'main');
  write(d, { VERSION: '1.2.3\n', passes: '', ...files, 'release.json': { name, version: CAT('VERSION'), preflight: [{ what: 'its tests', run: EXISTS('passes') }], ships: LS, ...manifest } });
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'one'); git(d, 'remote', 'add', 'origin', bare); git(d, 'push', '-q', 'origin', 'main');
  const r = { d, bare, name, g: (...a) => git(d, ...a) };
  r.commit = (msg, more = {}) => { write(d, more); git(d, 'add', '-A'); git(d, 'commit', '-qm', msg); return r; };
  r.push = () => { git(d, 'push', '-q', 'origin', 'HEAD'); return r; };
  return r;
}
const ask = (where, s, opts = {}) => request(where, { store: s, env: ENV, sawbuck: () => '{"verdict":"pass"}', install: 'true', logs: join(T, 'logs'), ...opts });
const step = (r, re) => r.steps.find((x) => re.test(x.what));

// Reason: a release request is for one commit as it is committed; a change not committed would not be in the tag.
test('a tree with a change not committed: the checks say so and do not pass', () => {
  const R = repo(); const s = store(); write(R.d, { scratch: 'x' });
  const r = ask(R.d, s);
  assert.equal(r.ok, false); assert.equal(step(r, /^the tree is clean$/).ok, false); assert.match(step(r, /tree is clean/).said, /scratch/);
});

// Reason: the tag publishes what the remote's release branch holds; a commit only here is not released.
test("a commit that is not on the remote's branch: not passed, and it says to push or merge it first", () => {
  const R = repo().commit('two', { more: 'x' }); const s = store();
  const r = ask(R.d, s);
  assert.equal(r.ok, false); const st = step(r, /^the commit is on origin\/main$/);
  assert.equal(st.ok, false); assert.match(st.said, /push or merge it first/);
});

// Reason: each of the repository's own checks must end with 0, and its name carries the version filled in.
test("one of the repository's own checks fails: not passed; a step's name has the version filled in", () => {
  const R = repo({ preflight: [{ what: 'its tests for {version}', run: EXISTS('passes') }] }); const s = store();
  rmSync(join(R.d, 'passes')); R.commit('tests fail').push();
  const r = ask(R.d, s);
  assert.equal(r.ok, false); const st = step(r, /^its tests for 1\.2\.3 \(\d+ s\)$/);
  assert.equal(st.ok, false); assert.match(st.said, /^exit 1/);
});

// Reason: a request that passes holds what the yes will be for (the commit, the version, its tag, what ships), is
// kept in the store under its number, and waits for the owner's yes.
test('a clean, pushed commit whose checks pass: the request holds the commit, version, tag and what ships, and is kept', () => {
  const R = repo(); const s = store();
  const r = ask(R.d, s);
  assert.equal(r.ok, true, JSON.stringify(r.steps));
  assert.deepEqual([r.id, r.commit, r.version, r.tag, r.name], [1, R.g('rev-parse', 'HEAD'), '1.2.3', 'v1.2.3', R.name]);
  assert.match(r.ships, /VERSION/);
  assert.deepEqual(s.get('req', 1), r);
  assert.deepEqual(s.history('req', 1).map((h) => h.state), ["waits for the owner's yes"]);
});

// Reason: a version tagged on the remote is released, whatever this clone holds; the remote itself is asked. (The tag
// is pushed from another clone, on a commit this one never held, so the request's fetch does not bring it here.)
test("the version's tag is on the remote (and not here): a new request for it does not pass", () => {
  const R = repo(); const s = store(); const other = join(T, `other-${++n}`);
  git(T, 'clone', '-q', R.bare, other); write(other, { elsewhere: 'x' }); git(other, 'add', '-A'); git(other, 'commit', '-qm', 'elsewhere');
  git(other, 'tag', 'v1.2.3'); git(other, 'push', '-q', 'origin', 'v1.2.3');
  const r = ask(R.d, s);
  assert.equal(r.ok, false); const st = step(r, /^the tag v1\.2\.3 is free$/);
  assert.equal(st.ok, false); assert.match(st.said, /on origin already/);
});

// Reason: a version as Python writes it (1.2.4rc1) reads; a version command that prints noise does not name a tag.
test('a version as Python writes it reads; one that does not read stops the request and names no tag', () => {
  const R = repo(); const s = store(); R.commit('rc', { VERSION: '1.2.4rc1\n' }).push();
  assert.equal(ask(R.d, s).tag, 'v1.2.4rc1');
  R.commit('noise', { VERSION: 'one point two\n' }).push();
  const r = ask(R.d, s);
  assert.equal(r.ok, false); assert.equal(r.tag, ''); assert.match(step(r, /^the version reads$/).said, /one point two/);
});

// Reason: a tool whose files hold no version takes it from the request; without one it does not pass, and says how.
test('version "ask": with no version said it does not pass and says how; with it, the tag is v1.4.1', () => {
  const R = repo({ version: 'ask' }); const s = store();
  const r = ask(R.d, s);
  assert.equal(r.ok, false); assert.match(step(r, /^the version reads$/).said, /--version X\.Y\.Z/);
  const r2 = ask(R.d, s, { given: '1.4.1' });
  assert.equal(r2.ok, true); assert.equal(r2.tag, 'v1.4.1');
});

// Reason: every place the version is written must say this one, and the notes a person wrote must have its heading.
test('a place where the version is written that says another, and notes with no heading for it: both stop it', () => {
  const R = repo({ versions: ['VERSION', 'package.json'], notes: 'CHANGELOG.md' }, { 'package.json': { version: '1.2.2' }, 'CHANGELOG.md': '## 1.2.2\n- fixed in 1.2.3\n' });
  const s = store(); const r = ask(R.d, s);
  assert.equal(r.ok, false);
  assert.match(step(r, /^the version is 1\.2\.3 in each of 2 places$/).said, /not in: package\.json/);
  assert.equal(step(r, /^CHANGELOG\.md has a heading for 1\.2\.3$/).ok, false);
  R.commit('agree', { 'package.json': { version: '1.2.3' }, 'CHANGELOG.md': '## 1.2.3\n' }).push();
  assert.equal(ask(R.d, s).ok, true);
});

// Reason: notes written from the pull requests one session made let a fix another merged ship unnamed (sawbuck 0.4.5,
// #32). Each change to what ships since the last release's tag is named in this version's section, in a line or in a
// comment readers do not see; the version change, the notes, a file that does not ship and an older section count for
// nothing.
test("the notes name each change to what ships since the last tag: a merge, a squash and a commit of the branch's own", () => {
  const R = repo({ notes: 'CHANGELOG.md' }, { VERSION: '1.2.2\n', 'CHANGELOG.md': '## 1.2.2\n- the first (#9)\n' });
  R.g('tag', 'v1.2.2');
  R.g('checkout', '-q', '-b', 'feature'); R.commit('feat: a', { a: 'a\n' }); R.g('checkout', '-q', 'main');
  R.g('merge', '-q', '--no-ff', '-m', 'Merge pull request #7 from o/feature', 'feature');   // as GitHub merges one
  R.commit('fix: b (#9)', { b: 'b\n' });                                                      // a squash
  R.commit('docs: c', { c: 'c\n' });                                                          // the branch's own
  const own = R.g('rev-parse', '--short=7', 'HEAD');
  R.commit('ci: d', { '.ci/d.yml': 'x\n' });                                                  // does not ship (LS lists no dot folder)
  const older = '## 1.2.2\n- the first (#9)\n';
  R.commit('1.2.3', { VERSION: '1.2.3\n', 'CHANGELOG.md': `## 1.2.3\n- a line for #7\n\n${older}` }).push();
  const s = store(); const r = ask(R.d, s);
  const st = step(r, /^CHANGELOG\.md names each change to what ships since v1\.2\.2$/);
  assert.equal(r.ok, false); assert.equal(st.ok, false, JSON.stringify(r.steps));
  assert.equal(st.said.split('. Give')[0], `not named in CHANGELOG.md's 1.2.3 section: #9 (b); ${own} (c)`);
  assert.match(st.said, new RegExp(`<!-- covers: #9 ${own} -->`));
  R.commit('notes', { 'CHANGELOG.md': `## 1.2.3\n- a line for #7\n<!-- covers: #9 ${own} -->\n\n${older}` }).push();
  const ok = ask(R.d, s);
  assert.equal(ok.ok, true, JSON.stringify(ok.steps));
  assert.equal(step(ok, /^CHANGELOG\.md names each change/).said, `each named: #7, #9, ${own}`);
});

// Reason: a first release has no tag to read the changes from; the check says so and does not stop it.
test('notes with no earlier release tag: nothing to compare, and the request goes on', () => {
  const R = repo({ notes: 'CHANGELOG.md' }, { 'CHANGELOG.md': '## 1.2.3\n- the first\n' });
  const r = ask(R.d, store());
  assert.equal(r.ok, true, JSON.stringify(r.steps));
  assert.match(step(r, /^CHANGELOG\.md names each change to what ships since the last release$/).said, /^no earlier release tag \(v\*\) is in this commit's history: nothing to compare$/);
});

// Reason: a tag names one package; two release.json in one repository with the same pattern would tag each other's
// versions, while a package in a folder with a pattern of its own reads its folder's version and takes its own tag.
test("two release.json with one tag pattern: not passed, naming the other; a folder's own pattern is tagged mcp-v0.8.0", () => {
  const R = repo({}, { 'mcp/VERSION': '0.8.0\n', 'mcp/release.json': { name: 'mcp', version: CAT('VERSION'), preflight: [] } }).push();
  const s = store(); const r = ask(join(R.d, 'mcp'), s);
  assert.equal(r.ok, false); assert.match(step(r, /is this package's alone/).said, /^release\.json uses it too/);
  R.commit('own tag', { 'mcp/release.json': { name: 'mcp', version: CAT('VERSION'), tag: 'mcp-v{version}', preflight: [] } }).push();
  const r2 = ask(join(R.d, 'mcp'), s);
  assert.equal(r2.ok, true, JSON.stringify(r2.steps)); assert.equal(r2.tag, 'mcp-v0.8.0');
});

// Reason: a check that asks the real remote (CI for this commit), or one marked heavy, runs in a real request and stops
// it when it fails; a rehearsal does not run it and says so, so a rehearsal can go through.
test('a check that asks the real remote, or one marked heavy: run in a real request; in a rehearsal not run, and said', () => {
  const R = repo({ preflight: [{ what: 'CI passed for this commit', run: EXISTS('ci-green'), real_only: true }, { what: 'the long suite', run: 'exit 1', heavy: true }] });
  const s = store(); const r = ask(R.d, s);
  assert.equal(r.ok, false); assert.equal(step(r, /^CI passed for this commit/).ok, false); assert.equal(step(r, /^the long suite/).ok, false);
  const reh = ask(R.d, s, { rehearsal: true });
  assert.equal(reh.ok, true);
  assert.match(step(reh, /^CI passed for this commit$/).said, /^not run in a rehearsal: it asks the real remote/);
  assert.match(step(reh, /^the long suite$/).said, /^not run in a rehearsal: marked heavy/);
  assert.ok(reh.steps.filter((x) => x.skipped).length === 2);
});

// Reason: a machine too hot for heavy work holds its heavy checks (the gate, asked once for the request); they are not
// run, and the request does not pass until the gate says go.
test('a heavy check held by the gate is not run and does not pass; the gate is asked once', () => {
  const R = repo({ preflight: [{ what: 'suite one', run: TOUCH('ran1'), heavy: true }, { what: 'suite two', run: TOUCH('ran2'), heavy: true }] });
  const s = store(); let asked = 0;
  const r = ask(R.d, s, { gate: () => { asked += 1; return [false, 'this machine is at 93 C']; } });
  assert.equal(r.ok, false); assert.equal(asked, 1);
  assert.match(step(r, /^suite one: not run, held by the heat gate$/).said, /93 C/);
  assert.equal(R.g('status', '--porcelain'), '');
  const r2 = ask(R.d, s, { gate: () => [true, 'go'] });
  assert.equal(r2.ok, true);
});

// Reason: Sawbuck's check stops a release it sends back, not only one it reads as gamed, and names its version; couldn't
// tell goes on and is said as couldn't tell, never as a pass; the owner's --allow reason is handed to Sawbuck and named.
test("Sawbuck's check: sent back stops it, naming its version; couldn't tell goes on, said; --allow is handed over", () => {
  const R = repo({ sawbuck: '0.2.11', sawbuck_timeout: 1200 }); const s = store(); let seen;
  const r = ask(R.d, s, { sawbuck: (a) => { seen = a; return 'sent back: a guard got worse'; } });
  assert.equal(r.ok, false);
  const st = step(r, /^Sawbuck's check of the last commit \(sawbuck 0\.2\.11\): failed \(\d+ s\)$/);
  assert.ok(st, JSON.stringify(r.steps)); assert.match(st.said, /sent back: a guard got worse/);
  assert.equal(seen.pinned, '0.2.11'); assert.equal(seen.timeoutMs, 1_140_000); assert.equal(seen.repo, realpathSync.native(R.d));
  const r2 = ask(R.d, s, { sawbuck: () => 'inconclusive: there is no test command here' });
  assert.equal(r2.ok, true); const st2 = step(r2, /: couldn't tell \(/);
  assert.equal(st2.note, true); assert.match(st2.said, /there is no test command here/);
  const r3 = ask(R.d, s, { allow: 'the owner moved the pin on purpose', sawbuck: (a) => { seen = a; return '{"verdict":"pass"}'; } });
  assert.equal(seen.allow, 'the owner moved the pin on purpose');
  assert.ok(step(r3, /\(allowed: the owner moved the pin on purpose\): passed/));
});

// Reason: a verdict that does not read stops the release; a repository that does not use Sawbuck has no such step.
test("a verdict that does not read stops it; a repository that does not use Sawbuck has no Sawbuck step", () => {
  const R = repo({ sawbuck: '0.2.11' }); const s = store();
  const r = ask(R.d, s, { sawbuck: () => '{"verdict":"pass", "cut sh' });
  assert.equal(r.ok, false); assert.ok(step(r, /: not read \(/));
  const P = repo(); assert.equal(step(ask(P.d, store()), /Sawbuck/), undefined);
});

// Reason: Sawbuck releasing itself ("sawbuck": "{version}") is checked by its own bin from the checkout: that version is
// not on the registry yet.
test('a tool whose release.json says "sawbuck": "{version}" is checked by its own bin from the checkout', () => {
  const R = repo({ sawbuck: '{version}' }, { 'package.json': { name: 'sawbuck', bin: { sawbuck: 'bin/sawbuck.mjs' } } }); const s = store(); let seen;
  const r = ask(R.d, s, { sawbuck: (a) => { seen = a; return '{"verdict":"pass"}'; } });
  assert.equal(seen.own, 'bin/sawbuck.mjs'); assert.equal(seen.pinned, '');
  assert.ok(step(r, /\(sawbuck 1\.2\.3, from this checkout\): passed/), JSON.stringify(r.steps));
});

// Reason: what ships is compared with the last release through the lane, file by file: a new file is named, and a
// file that shipped before is not called new.
test('what would ship is held against the last release: the new file is named, the old ones are not', () => {
  const R = repo(); const s = store();
  const last = s.reserve('req'); s.put('req', last, { id: last, name: R.name, version: '1.2.2', tagged: 1000, ships: 'VERSION\npasses\nrelease.json' });
  R.commit('more', { newfile: 'x' }).push();
  const r = ask(R.d, s);
  assert.equal(r.since, '1.2.2'); assert.deepEqual(r.ships_new, ['newfile']); assert.deepEqual(r.ships_gone, []);
});

// Reason: a release cut by the repository's own command comes from the branch checked out, which may be on no remote
// yet; a request that names another branch does not pass.
test("a release command's request: cut from the branch checked out, on no remote yet; another branch named does not pass", () => {
  const R = repo({ release: './release-run.sh' }); R.g('checkout', '-q', '-b', 'cut-1.2.3'); R.commit('on the cut', { cut: 'x' });
  const s = store(); const r = ask(R.d, s);
  assert.equal(r.ok, true, JSON.stringify(r.steps)); assert.equal(r.from_branch, 'cut-1.2.3');
  assert.ok(step(r, /^the release is cut from cut-1\.2\.3, checked out at /));
  const r2 = ask(R.d, s, { fromBranch: 'main' });
  assert.equal(r2.ok, false); assert.match(step(r2, /^the release is cut from main/).said, /check out the branch the release is cut from/);
});

// Reason: a fresh worktree holds no node_modules, and its checks would fail on a missing module, not on the code; the
// request installs first, and a failed install stops it.
test('a package with dependencies and no node_modules is installed first; a failed install stops the request', () => {
  const R = repo({}, { 'package.json': { name: 'x', dependencies: { y: '1.0.0' } } }); const s = store();
  const r = ask(R.d, s, { install: 'exit 3' });
  assert.equal(r.ok, false); assert.match(step(r, /^its dependencies are installed/).said, /^exit 3/);
  assert.equal(step(ask(repo().d, store()), /dependencies/), undefined);
});

// Reason: a request by a tool's name finds the repository of its newest request; a name the lane does not know says to
// give the path; a repository with no release.json does not take part.
test("request NAME resolves to the repository the lane knows; an unknown name, and no release.json, are said", () => {
  const R = repo(); const s = store(); ask(R.d, s);
  assert.equal(ask(R.name, s).repo, realpathSync.native(R.d));
  assert.throws(() => ask('no-such-tool', s), /give the repository's path/);
  renameSync(join(R.d, 'release.json'), join(R.d, 'r.json'));
  assert.throws(() => ask(R.d, s), /does not take part yet/);
  renameSync(join(R.d, 'r.json'), join(R.d, 'release.json'));
});

// Reason: a check marked packed runs against what a person would install (the packed build, in an empty folder), so a
// check that passes in the checkout and fails on what ships stops the release; the bytes it ran against are kept.
test('a check marked packed runs on the packed build: one that needs a file that does not ship stops the release', () => {
  const R = repo({
    version: 'node -p "require(\'./package.json\').version"',
    preflight: [
      { what: 'the package loads from what was packed', run: 'node -e "if (require(\'packtool\') !== \'shipped\') process.exit(1)"', packed: true },
      { what: 'a file only in the checkout is not packed', run: js("const p = process.env.SAWBUCK_PACKED, fs = require('fs'); process.exit(!fs.existsSync(p + '/only-in-checkout.js') && fs.existsSync(p + '/lib/index.js') ? 0 : 1)"), packed: true },
    ],
  }, { 'package.json': { name: 'packtool', version: '2.0.0', files: ['lib'], main: 'lib/index.js' }, 'lib/index.js': "module.exports = 'shipped'\n", 'only-in-checkout.js': 'module.exports = 1\n' }).push();
  const s = store(); const r = ask(R.d, s);
  assert.equal(r.ok, true, JSON.stringify(r.steps));
  assert.ok(step(r, /^the package loads from what was packed \(against the packed build, \d+ s\)$/).ok);
  assert.match(r.integrity, /^sha512-/); assert.equal(r.package, 'packtool'); assert.equal(R.g('status', '--porcelain'), '');
  R.commit('needs more', { 'release.json': { name: R.name, version: 'node -p "require(\'./package.json\').version"', preflight: [{ what: 'it needs a file that does not ship', run: 'node -e "require(\'packtool/only-in-checkout.js\')"', packed: true }] } }).push();
  const r2 = ask(R.d, s);
  assert.equal(r2.ok, false); assert.equal(step(r2, /^it needs a file that does not ship \(against the packed build/).ok, false);
});

// Reason (sawbuck 0.4.0's publish run, 2026-12-13): npm 11 warns on stderr about an old setting in the user's .npmrc
// ("Unknown user config always-auth", which setup-node writes), and the lane read npm pack's JSON from stdout and stderr
// together, so the release was refused: "npm pack did not say what it made". A warning from npm changes nothing here.
test('a check marked packed runs on the packed build when npm warns on stderr', () => {
  const bin = mkdtempSync(join(T, 'npm-warns-')); const real = execFileSync('sh', ['-c', 'command -v npm'], { env: ENV, encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho 'npm warn Unknown user config "always-auth". [this will stop working]' >&2\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const R = repo({
    version: 'node -p "require(\'./package.json\').version"',
    preflight: [{ what: 'the package loads from what was packed', run: 'node -e "if (require(\'packtool\') !== \'shipped\') process.exit(1)"', packed: true }],
  }, { 'package.json': { name: 'packtool', version: '2.0.0', files: ['lib'], main: 'lib/index.js' }, 'lib/index.js': "module.exports = 'shipped'\n" }).push();
  const r = ask(R.d, store(), { env: { ...ENV, PATH: [bin, ENV.PATH].join(delimiter) } });
  assert.equal(r.ok, true, JSON.stringify(r.steps));
  assert.match(r.integrity, /^sha512-/);
});
