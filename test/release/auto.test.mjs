// rehearse.mjs, trust.mjs and auto.mjs: the rehearsal, npm's trusted-publisher clock, and automatic releases (SPEC-v2.md,
// property 5), against repositories with bare remotes and transcripts of their own (release-lane-test.py's cases).
//   node --test test/release/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync, realpathSync } from 'node:fs';
import { join, dirname, sep } from 'node:path';
import { openStore } from '../../release/store.mjs';
import { kit } from './testkit.mjs';
import { request } from '../../release/request.mjs';
import { after } from '../../release/after.mjs';
import { rehearse } from '../../release/rehearse.mjs';
import { trustSet, trustLeft, trustWarn, trustValidated } from '../../release/trust.mjs';
import { AUTO_Q, AUTO_YES, autoAsk, autoAllow, autoOff, autoOn, autoOne, autoRun, autoChecks } from '../../release/auto.mjs';
import { readManifest } from '../../release/checks.mjs';

const K = kit('auto');
const none = K.settings(false);
const opts = (x = {}) => ({ env: K.ENV, settings: none, sawbuck: () => '{"verdict":"pass"}', install: 'true', logs: join(K.T, 'logs'), pollS: 0, receipts: join(K.T, 'receipts'), settleHours: 0, ...x });
/** A tool released once as v1.2.3 (a tag on its remote), with a CI step and Sawbuck, now at `version`. */
function tool({ manifest = {}, files = {}, version = '1.2.4', more = {}, before = {} } = {}) {
  const R = K.repo({ preflight: [{ what: 'its tests', run: K.EXISTS('passes') }, { what: 'CI passed for this commit', run: K.EXISTS('passes'), real_only: true }], sawbuck: '0.2.11', after_minutes: 0, after: [], ...manifest }, { ...files, ...before });
  R.g('tag', '-a', 'v1.2.3', '-m', 'v1.2.3'); R.g('push', '-q', 'origin', 'v1.2.3');
  R.commit(`to ${version}`, { VERSION: `${version}\n`, ...more }).push();
  return R;
}
/** A store whose standing rule the owner chose in the session. */
function allowed() {
  const s = K.store(); const t = K.transcript(); t.answer(AUTO_Q, AUTO_YES);
  autoAllow(s, opts({ env: { ...K.inSession, CLAUDE_CODE_SESSION_ID: t.session } }));
  return s;
}
const notOk = (o) => o.checks?.filter((c) => !c.ok).map((c) => c.what) ?? [];

// Reason: a rehearsal goes through the whole lane on a copy and says what would be tagged; nothing real is touched.
test('a rehearsal goes through the whole lane on a copy: it says what would be tagged, and nothing real is touched', () => {
  const R = tool(); const s = K.store();
  const o = rehearse(R.d, opts({ store: s }));
  assert.equal(o.ok, true, o.said.join('\n'));
  assert.match(o.said.at(-1), new RegExp(`would be tagged v1\\.2\\.4 on ${R.g('rev-parse', 'HEAD').slice(0, 10)}`));
  assert.ok(!R.remoteTags().includes('v1.2.4')); assert.equal(R.g('tag', '-l', 'v1.2.4'), ''); assert.deepEqual(s.every('req'), []);
  K.write(R.d, { scratch: 'x' });
  const o2 = rehearse(R.d, opts({ store: s }));
  assert.equal(o2.ok, true); assert.ok(o2.said.some((l) => /changes not committed/.test(l)));
});

// Reason: a release command is a real chain, whatever folder it is given: a rehearsal never runs it, and says so.
test('rehearse: a release command is never run; the request, its checks and the yes are rehearsed, and that is said', () => {
  const R = K.repo({ release: K.js("require('fs').writeFileSync(require('path').join(require('os').tmpdir(), 'release-command-ran-' + process.pid), '')") });
  const o = rehearse(R.d, opts());
  assert.equal(o.ok, true, o.said.join('\n')); assert.match(o.said.at(-1), /never run in a rehearsal/);
});

// Reason: npm closes a trusted-publisher setting no publish has gone through 48 hours after it is made; the owner is
// told once 12 hours before, and once when it lapsed; one a publish went through never lapses.
test("npm's trusted publisher: lapsed at 48 h unused, warned once at 12 h left and once when lapsed; validated never lapses", () => {
  const s = K.store(); const h = Date.now() / 1000;
  trustSet(s, 'tool', h - 50 * 3600, 'o/tool');
  assert.ok(trustLeft(s, 'tool') <= 0);
  const told = []; assert.equal(trustWarn(s, { tell: (w) => told.push(w) })[0].stage, 'lapsed');
  assert.equal(trustWarn(s, { tell: (w) => told.push(w) }).length, 0); assert.equal(told.length, 1);
  trustSet(s, 'tool', h - 40 * 3600); assert.equal(trustWarn(s, { tell: () => true })[0].stage, 'soon');
  trustValidated(s, 'tool'); assert.equal(trustLeft(s, 'tool'), null);
});

// Reason: with no standing rule nothing is released, and it says why.
test('auto: with no standing rule nothing is released, and it says why', () => {
  const R = tool(); const s = K.store(); const o = autoOne(s, R.d, opts());
  assert.equal(o.released, false); assert.ok(notOk(o).includes('automatic releases are on')); assert.ok(!R.remoteTags().includes('v1.2.4'));
});

// Reason: the rule is the owner's own choice, the question word for word; a hook's answer is not his.
test('auto ask and allow: the rule put as a choice; a hook\'s answer records nothing; the owner\'s own choice records it', () => {
  const q = autoAsk().questions[0]; assert.equal(q.question, AUTO_Q); assert.deepEqual(q.options.map((o) => o.label), [AUTO_YES, 'Not now']);
  assert.match(AUTO_Q, /patch and minor/); assert.match(AUTO_Q, /major version/);
  const s = K.store(); const t = K.transcript(); t.answer(AUTO_Q, AUTO_YES, { source: 'hook' });
  const env = { ...K.inSession, CLAUDE_CODE_SESSION_ID: t.session };
  assert.throws(() => autoAllow(s, opts({ env })), /nothing recorded/); assert.equal(s.get('auto', 0), null);
  const u = t.answer(AUTO_Q, AUTO_YES); autoAllow(s, opts({ env }));
  assert.equal(s.get('auto', 0).via.row, u); assert.equal(s.get('auto', 0).bump, 'minor');
});

// Reason: the rule in the store is not proof of the owner's answer. A run reads that answer back first, so a record
// nobody answered, or one that names a real answer to something else, releases nothing and makes no request.
test("auto: the owner's answer must read back: gone, a hook's, runwatch's, to another question or outside the sessions' folder releases nothing", () => {
  const READS = "the owner's answer behind automatic releases reads back";
  const R = tool(); const s = allowed(); const rec = s.get('auto', 0); const path = rec.via.transcript; const talk = readFileSync(path, 'utf8');
  const stops = (what, why) => {
    const o = autoOne(s, R.d, opts());
    assert.equal(o.released, false, what); assert.deepEqual(notOk(o), [READS], what);
    assert.match(o.said.join('\n'), why, what); assert.match(o.said.join('\n'), /ask them again \(sawbuck release auto ask, then sawbuck release auto allow --answered\)/, what);
    assert.deepEqual(s.every('req'), [], what); assert.ok(!R.remoteTags().includes('v1.2.4'), what);
  };
  const via = (x) => s.put('auto', 0, { ...rec, via: { ...rec.via, ...x } });
  writeFileSync(path, ''); stops('the answer is gone', /answer is not in the transcript/);
  rmSync(path); stops('the transcript is gone', /transcript the record names is gone/);
  writeFileSync(path, talk.replace('"user_temporary"', '"hook"')); stops("a hook's answer", /answer is not in the transcript/);
  writeFileSync(path, talk.replace('"type":"tool_result"', '"type":"tool_result","tool_use_id":"toolu_auto"'));
  const guesses = join(K.HOME, '.local', 'state', 'runwatch', 'guess-log.jsonl'); K.write(dirname(guesses), { 'guess-log.jsonl': '{"kind":"auto","tool_use_id":"toolu_auto"}\n' });
  stops("runwatch's answer", /answer is not in the transcript/); rmSync(guesses);
  writeFileSync(path, talk);
  const t = K.transcript(); const row = t.answer('Lunch?', AUTO_YES);
  via({ transcript: t.path, row, question: 'Lunch?' }); stops('a real answer to another question', /no answer of the owner's to Sawbuck's question/);
  via({ transcript: t.path, row }); stops("another question's row under the rule's own question", /answer is not in the transcript/);
  const out = join(K.T, 'outside.jsonl'); writeFileSync(out, talk); via({ transcript: out }); stops("a file outside the sessions' folder", /not a session's transcript/);
  s.put('auto', 0, { ...rec, via: undefined }); stops('a record that names no answer', /no answer of the owner's/);
  s.put('auto', 0, rec); const o = autoOne(s, R.d, opts()); assert.equal(o.released, true, o.said.join('\n'));
  assert.ok(o.checks.some((c) => c.what === READS && c.ok));
});

// Reason: with the rule and every check passing, the patch goes out on its own: tagged, its yes the standing rule.
test('with the rule and every check passing, the patch goes out on its own: tagged, its yes the standing rule', () => {
  const R = tool(); const s = allowed(); const o = autoOne(s, R.d, opts());
  assert.equal(o.released, true, o.said.join('\n'));
  assert.match(R.remoteTags(), /refs\/tags\/v1\.2\.4/);
  assert.match(o.request.approved.said, /the owner's choice of automatic releases/); assert.equal(o.request.approved.how, 'answer');
  assert.ok(s.get('auto', 0).done[R.name] > 0);
});

// Reason: a major version, and at most one a day per tool, come to the owner.
test('a major version comes to the owner; a second automatic release of a tool within a day does not go out', () => {
  const R = tool({ version: '2.0.0' }); const s = allowed();
  const o = autoOne(s, R.d, opts()); assert.equal(o.released, false); assert.ok(notOk(o).some((w) => /is major/.test(w)));
  const P = tool(); assert.equal(autoOne(s, P.d, opts()).released, true);
  P.commit('more', { VERSION: '1.2.5\n' }).push();
  const o2 = autoOne(s, P.d, opts()); assert.equal(o2.released, false); assert.ok(notOk(o2).includes('no automatic release of it in the last day'));
});

// Reason: a minor that adds an install script and a runtime dependency is not released automatically, both named.
test('a minor that adds an install script and a runtime dependency is not released automatically, and both are named', () => {
  const R = tool({ version: '1.3.0', before: { 'package.json': { name: 'tool-x', version: '1.2.3' } }, more: { 'package.json': { name: 'tool-x', version: '1.3.0', scripts: { postinstall: 'node x.js' }, dependencies: { leftpad: '1.0.0' } } } });
  const o = autoOne(allowed(), R.d, opts());
  assert.equal(o.released, false);
  const bad = o.checks.filter((c) => !c.ok);
  assert.ok(bad.some((c) => c.what === 'no install script added or changed' && c.said === 'postinstall'));
  assert.ok(bad.some((c) => c.what === 'no new runtime dependency' && c.said === 'leftpad'));
});

// Reason: a secret in what changed and ships stops it, naming the file; AWS's documented example key, or a key in a file
// the package does not ship, does not.
test('a secret in what ships stops it, the file named; the documented example key, or one in a file not shipped, does not', () => {
  const key = ['AKIA', 'Q3XZ7R2K9M4P8B6N'].join('');
  const R = tool({ more: { 'src/config.js': `const k = "${key}";\n` } });
  const o = autoOne(allowed(), R.d, opts()); assert.equal(o.released, false);
  assert.ok(o.checks.some((c) => c.what === 'no secret in what changed since the last release' && c.said === 'src/config.js'));
  const P = tool({ more: { 'src/config.js': 'const k = "AKIAIOSFODNN7EXAMPLE";\n' } });
  assert.ok(autoChecks(allowed(), P.d, readManifest(P.d), '1.2.4', opts()).find((c) => /no secret/.test(c.what)).ok);
  const Q = tool({ manifest: { ships: K.js("console.log('VERSION')") }, more: { 'tests/fixture.js': `const k = "${key}";\n` } });
  assert.ok(autoChecks(allowed(), Q.d, readManifest(Q.d), '1.2.4', opts()).find((c) => /no secret/.test(c.what)).ok);
});

// Reason: checks before release with no CI step are not enough for an automatic release.
test('checks before release with no CI step are not enough for an automatic release', () => {
  const R = tool({ manifest: { preflight: [{ what: 'its tests', run: K.EXISTS('passes') }] } });
  const o = autoOne(allowed(), R.d, opts()); assert.equal(o.released, false); assert.match(o.said.at(-1), /need a CI step/);
  assert.ok(!R.remoteTags().includes('v1.2.4'));
});

// Reason: a failed check after release turns automatic releases off for that tool; the same tag passing later on the same
// commit turns them back on by itself, said and kept; the owner's typed words turn it on too, another session's do not.
test('a failed after-check turns them off for the tool; the same tag passing later turns them back on; auto on needs his typed words', () => {
  const R = tool({ manifest: { after: [{ what: 'served', run: K.js("process.exit(require('fs').existsSync(require('path').join(process.env.SAWBUCK_RELEASE_REPO, 'served')) ? 0 : 1)") }] } });
  const s = allowed(); const o = autoOne(s, R.d, opts());
  assert.equal(o.released, true); assert.equal(o.after.ok, false);
  assert.equal(s.get('auto', 0).off[R.name].request, o.request.id);
  K.write(R.d, { served: '' }); const a = after(s, o.request.id, opts());
  assert.match(a.learnt, /on again/); assert.equal(s.get('auto', 0).off[R.name], undefined); assert.match(s.get('auto', 0).back_on[R.name].why, /outside the repository/);
  autoOff(s, R.name, 'by hand');
  const t = K.transcript(); t.user('turn it back on', { origin: 'peer' }); const env = { ...K.inSession, CLAUDE_CODE_SESSION_ID: t.session };
  assert.throws(() => autoOn(s, R.name, 'turn it back on', opts({ env })), /did not type that line/);
  t.user('turn it back on'); assert.match(autoOn(s, R.name, 'turn it back on', opts({ env })), /on again/);
  assert.equal(s.get('auto', 0).off[R.name], undefined);
});

// Reason: an automatic release never tags into a lapsed npm setting: that publishes nothing and turns the tool off.
test('auto: no tag into a lapsed npm setting: refused, with the owner\'s step named', () => {
  const R = tool({ before: { 'package.json': { name: 'tool-y', version: '1.2.3' } }, more: { 'package.json': { name: 'tool-y', version: '1.2.4' } } });
  const s = allowed(); trustSet(s, 'tool-y', Date.now() / 1000 - 50 * 3600);
  const o = autoOne(s, R.d, opts()); assert.equal(o.released, false);
  assert.ok(o.checks.some((c) => /trusted publisher for tool-y/.test(c.what) && !c.ok && /sets it again/.test(c.said)));
});

// Reason: the rule chosen again turns every tool back on, said in back_on, and keeps the day's releases.
test('the rule chosen again: every tool back on, said in back_on, and the day\'s releases kept', () => {
  const s = allowed(); const r = s.get('auto', 0); r.off = { a: { why: 'x' } }; r.done = { b: 123 }; s.put('auto', 0, r);
  const t = K.transcript(); t.answer(AUTO_Q, AUTO_YES); autoAllow(s, opts({ env: { ...K.inSession, CLAUDE_CODE_SESSION_ID: t.session } }));
  const n = s.get('auto', 0); assert.deepEqual(n.off, {}); assert.equal(n.back_on.a.was_off, 'x'); assert.equal(n.done.b, 123);
});

// Reason: a tool runs from a worktree of its own at its branch's tip, never the checkout, which may stand on a feature branch.
test("auto run on a checkout that stands on a feature branch: the branch's tip is released, from a worktree of its own", () => {
  const R = tool(); R.g('checkout', '-q', '-b', 'feature'); R.commit('on the feature', { VERSION: '9.9.9\n', wip: 'x' });
  const s = allowed(); const o = autoRun(s, R.d, opts());
  assert.equal(o.released, true, o.said.join('\n')); assert.match(o.said[0], /in a worktree of its own/);
  assert.match(R.remoteTags(), /v1\.2\.4/); assert.ok(!R.remoteTags().includes('9.9.9'));
  assert.equal(R.g('rev-parse', '--abbrev-ref', 'HEAD'), 'feature'); assert.ok(existsSync(join(R.d, 'wip')));
  assert.ok(realpathSync.native(o.request.repo).startsWith(realpathSync.native(join(s.dir, 'auto')) + sep), o.request.repo);   // resolved on both sides: a Mac's temp folder is behind a symlink
});

// Reason: the rehearsal is one of the automatic checks: when it does not go through, nothing is tagged. (A file the
// repository ignores is in the real checkout and not in the rehearsal's copy, so the copy's checks fail.)
test('a rehearsal that does not go through stops the automatic release, and nothing is tagged', () => {
  const R = tool({ manifest: { preflight: [{ what: 'its tests', run: K.EXISTS('local-only') }, { what: 'CI passed for this commit', run: K.EXISTS('passes'), real_only: true }] }, files: { '.gitignore': 'local-only\n' } });
  K.write(R.d, { 'local-only': '' });
  const o = autoOne(allowed(), R.d, opts());
  assert.equal(o.released, false); assert.match(o.said.at(-1), /the rehearsal did not go through/); assert.ok(!R.remoteTags().includes('v1.2.4'));
});

// Reason: a publish that waits for the owner's approval of a protected environment has not failed, so it does not turn
// automatic releases off for the tool (the path Sawbuck's first read found: after asked nobody, and said FAILED).
test('an automatic release whose publish waits on a protected environment is waiting: automatic releases stay on', () => {
  const R = tool({ manifest: { after: [{ what: 'served', run: K.js("process.exit(require('fs').existsSync(require('path').join(process.env.SAWBUCK_RELEASE_REPO, 'served')) ? 0 : 1)") }] } });
  const GHW = join(K.T, 'gh-waiting.mjs'); writeFileSync(GHW, "process.stdout.write(process.argv.includes('list') ? JSON.stringify([{ status: 'waiting', workflowName: 'publish', url: 'https://example.invalid/runs/2' }]) : '');\n");
  const s = allowed(); const o = autoOne(s, R.d, opts({ gh: [process.execPath, GHW] }));
  assert.equal(o.released, true); assert.equal(o.after.waiting, true);
  assert.equal(s.get('auto', 0).off?.[R.name], undefined);
});

// Reason: an automatic release is the one nobody watches: a pause set in the lane this was ported from, where its file
// is on this machine, stops it as Sawbuck's own pause does.
test("the release lane's own pause on this machine fails the automatic check 'releases are not paused', in its words", () => {
  const R = tool(); const s = allowed(); const paused = (o) => autoChecks(s, R.d, readManifest(R.d), '1.2.4', opts()).find((c) => c.what === 'releases are not paused');
  assert.equal(paused().ok, true);
  const p = join(K.HOME, '.local', 'state', 'release-lane', 'paused.json'); mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ until: Date.now() / 1000 + 3600, said: 'pu on 3pm lock' }));
  try { assert.equal(paused().ok, false); assert.match(paused().said, /in the release lane on this machine, in the owner's words "pu on 3pm lock"/); }
  finally { rmSync(p, { force: true }); }
  assert.equal(paused().ok, true);
});

// Reason (sawbuck#9's macOS run, 2026-12-12): a Mac's temp folder is behind a symlink (/var to /private/var). The
// worktree's path is read resolved, the store's was not, so the lane did not know its own worktree there and the test
// compared the two. Here the store is reached through a link, as on a Mac.
test("auto run with the lane's record behind a symlink: the release is made from its own worktree, and a path inside that worktree is known as its own", () => {
  const R = tool(); R.g('checkout', '-q', '-b', 'feature'); R.commit('on the feature', { VERSION: '9.9.9\n', wip: 'x' });
  const real = allowed(); const link = join(K.T, `store-link-${Date.now()}`); symlinkSync(real.dir, link); const s = openStore(link);
  const o = autoRun(s, R.d, opts());
  assert.equal(o.released, true, o.said.join('\n'));
  assert.ok(realpathSync.native(o.request.repo).startsWith(realpathSync.native(join(s.dir, 'auto')) + sep), `${o.request.repo} is in the lane's own worktrees`);
  const again = autoRun(s, o.request.repo, opts());
  assert.doesNotMatch(again.said.join('\n'), /in a worktree of its own/, 'a path inside the lane\'s worktree is its own: no worktree of a worktree');
});
