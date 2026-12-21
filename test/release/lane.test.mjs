// lane.mjs: the commands as Sawbuck's switch calls them (`sawbuck release ...`, `sawbuck pause ...`), their words and
// exit codes, against repositories with bare remotes of their own, in node:test.
//   node --test test/release/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { kit } from './testkit.mjs';
import { release, pauseCommand } from '../../release/lane.mjs';

const K = kit('lane');
const none = K.settings(false);
/** Run a command, catching what it says: {rc, out, err}. */
async function run(args, x = {}, pauseIt = false) {
  const out = []; const err = [];
  const rc = await (pauseIt ? pauseCommand : release)(args, { env: K.ENV, settings: none, sawbuck: () => '{"verdict":"pass"}', install: 'true', logs: join(K.T, 'logs'), pollS: 0, receipts: join(K.T, 'receipts'), out: (l) => out.push(l), err: (l) => err.push(l), ...x });
  return { rc, out: out.join('\n'), err: err.join('\n') };
}
const two = (x) => String(x).padStart(2, '0');
const at = (secs) => { const d = new Date(Date.now() + secs * 1000); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };

// Reason: a release request shows its steps and what it would ship, says how the owner gives the yes, and exits 0
// only when every check passed; status lists the requests with where each stands, and history each one's states.
test('request: its steps, what ships, how to say yes, exit 0 or 1; status and history list them', async () => {
  const R = K.repo({ ships: K.js("console.log('VERSION')") }); const s = K.store();
  const a = await run(['request', R.d], { store: s });
  assert.equal(a.rc, 0, a.out + a.err); assert.match(a.out, /^request 1: tool\d+ 1\.2\.3 at /); assert.match(a.out, /ok     its tests \(\d+ s\)/);
  assert.match(a.out, /it would ship \(1 files\):\n    VERSION/); assert.match(a.out, /waits for the owner's yes: in a terminal of your own: `sawbuck release approve 1 --said/);
  K.write(R.d, { scratch: 'x' }); const b = await run(['request', R.d], { store: s });
  assert.equal(b.rc, 1); assert.match(b.out, /NOT ok the tree is clean/);
  const st = await run(['status'], { store: s });
  assert.match(st.out, /^\s+2 tool\d+ 1\.2\.3\s+\S+\s+the checks before release did not pass/m); assert.match(st.out, /^\s+1 tool\d+ 1\.2\.3\s+\S+\s+waits for the owner's yes/m);
  assert.match((await run(['history', '1'], { store: s })).out, /waits for the owner's yes$/);
});

// Reason: the notes check alone, before a request: exit 1 naming what is not named, 0 once it is.
test('notes: exit 1 naming the change the notes leave out, 0 once they name it', async () => {
  const R = K.repo({ notes: 'CHANGELOG.md' }, { VERSION: '1.2.2\n', 'CHANGELOG.md': '## 1.2.2\n' });
  R.g('tag', 'v1.2.2'); R.commit('fix: x (#4)', { x: 'x\n' }).commit('1.2.3', { VERSION: '1.2.3\n', 'CHANGELOG.md': '## 1.2.3\n- a fix\n' });
  const a = await run(['notes', R.d]);
  assert.equal(a.rc, 1, a.out + a.err); assert.match(a.out, /^CHANGELOG\.md names each change to what ships since v1\.2\.2: NOT YET: not named in CHANGELOG\.md's 1\.2\.3 section: #4 \(x\)\./);
  R.commit('notes', { 'CHANGELOG.md': '## 1.2.3\n- a fix (#4)\n' });
  const b = await run(['notes', R.d]);
  assert.equal(b.rc, 0, b.out + b.err); assert.equal(b.out, 'CHANGELOG.md names each change to what ships since v1.2.2: each named: #4');
});

// Reason: master after a release, before the next bump: the released section is not read, and what merged since its
// tag is said for the next version, exit 0 (sawbuck 0.4.5: the check asked 0.4.5's section to name #40, #41 and #42).
test('notes: after its tag, the released version is said as released, and what came since is listed for the next one', async () => {
  const R = K.repo({ notes: 'CHANGELOG.md' }, { VERSION: '1.2.2\n', 'CHANGELOG.md': '## 1.2.2\n' });
  R.g('tag', 'v1.2.2'); R.commit('fix: x (#4)', { x: 'x\n' }).commit('1.2.3', { VERSION: '1.2.3\n', 'CHANGELOG.md': '## 1.2.3\n- a fix (#4)\n' });
  R.g('tag', 'v1.2.3'); R.commit('fix: y (#5)', { y: 'y\n' });
  const a = await run(['notes', R.d]);
  assert.equal(a.rc, 0, a.out + a.err); assert.equal(a.out, "CHANGELOG.md names each change to what ships since v1.2.3: 1.2.3 is released, so its section is not read; the next version's section names these: #5 (y)");
  R.commit('2.0.0', { VERSION: '2.0.0\n' });
  const b = await run(['notes', R.d]);
  assert.equal(b.rc, 1, b.out + b.err); assert.match(b.out, /since v1\.2\.3: NOT YET: not named in CHANGELOG\.md's 2\.0\.0 section: #5 \(y\)\./);
});

// Reason: the whole path by command: the owner's yes in a terminal, the tag, the checks after release; a session's
// approve is refused with the owner's line and exit 1; a command that does not read is 64.
test('approve, tag, after by command; a session\'s approve is refused (exit 1); a command that does not read is 64', async () => {
  const R = K.repo({ after_minutes: 0, after: [] }); const s = K.store(); await run(['request', R.d], { store: s });
  const no = await run(['approve', '1', '--said', 'go'], { store: s, env: K.inSession });
  assert.equal(no.rc, 1); assert.match(no.err, /does not write the owner's yes/);
  assert.equal((await run(['approve', '1', '--said', 'ship it'], { store: s })).rc, 0);
  const t = await run(['tag', '1'], { store: s }); assert.equal(t.rc, 0); assert.match(t.out, /v1\.2\.3 is pushed to origin/);
  const af = await run(['after', '1'], { store: s }); assert.equal(af.rc, 0); assert.match(af.out, /released: the receipt is /);
  assert.equal((await run(['tag', '1'], { store: s })).rc, 1);
  assert.equal((await run(['approve', '1'], { store: s })).rc, 64); assert.equal((await run(['frobnicate'], { store: s })).rc, 64);
  assert.equal((await run(['request', R.d, '--colour', 'blue'], { store: s })).rc, 64);
});

// Reason: the hook reads Claude Code's event on stdin and prints its JSON only for a yes line; a message that is none
// prints nothing.
test('hook: the event on stdin; JSON printed for a yes line, nothing for another message', async () => {
  const R = K.repo(); const s = K.store(); await run(['request', R.d], { store: s });
  const code = `1 ${s.get('req', 1).commit.slice(0, 4)}`; const tr = K.transcript(); tr.user(`approve ${code}: go`);
  const ev = (p) => JSON.stringify({ prompt: p, session_id: tr.session, transcript_path: tr.path });
  const h = await run(['hook'], { store: s, stdin: ev(`approve ${code}: go`), waitMs: 0 });
  assert.equal(h.rc, 0); assert.match(JSON.parse(h.out).systemMessage, /approved/);
  const quiet = await run(['hook'], { store: s, stdin: ev('hello'), waitMs: 0 }); assert.equal(quiet.out, '');
});

// Reason: check answers a release command with its exit: 0 only for an approved request at its commit.
test('check: exit 1 until the yes, then 0 at its commit', async () => {
  const R = K.repo(); const s = K.store(); await run(['request', R.d], { store: s });
  assert.equal((await run(['check', '1'], { store: s })).rc, 1);
  await run(['approve', '1', '--said', 'go'], { store: s });
  const c = await run(['check', '1'], { store: s }); assert.equal(c.rc, 0); assert.match(c.out, /approved, at its commit/);
});

// Reason: pause by command: a session may pause, never end it; status says the pause first; the owner ends it.
test('pause until and pause off by command; a session cannot end it; status says the pause first', async () => {
  const s = K.store();
  assert.equal((await run(['until', at(3600), '--said', 'not before 3pm'], { store: s, env: K.inSession }, true)).rc, 0);
  assert.equal((await run(['off'], { store: s, env: K.inSession }, true)).rc, 1);
  assert.match((await run(['status'], { store: s })).out, /^releases are paused until .*"not before 3pm"/);
  assert.equal((await run(['off'], { store: s }, true)).rc, 0);
  assert.match((await run([], { store: s }, true)).out, /releases are not paused/);
  assert.equal((await run(['until', 'soonish', '--said', 'x'], { store: s }, true)).rc, 1);
});

// Reason: ask prints the dialog for the session to put to the owner, and refuses a request with nothing to approve.
test('ask: the dialog as JSON; a request that did not pass is refused', async () => {
  const R = K.repo(); const s = K.store(); await run(['request', R.d], { store: s });
  const a = await run(['ask', '1'], { store: s }); const q = JSON.parse(a.out).questions[0];
  assert.equal(q.header, 'Release 1'); assert.deepEqual(q.options.map((o) => o.label), [`Approve 1 ${s.get('req', 1).commit.slice(0, 4)}`, 'Not now']);
  K.write(R.d, { scratch: 'x' }); await run(['request', R.d], { store: s });
  assert.equal((await run(['ask', '2'], { store: s })).rc, 1);
});

// Reason: one release is not asked twice: a request a newer one overtook is refused at the question, as it is at the
// tag (runwatch 1.4.0 was put to the owner twice, 2026-12-08).
test('ask: a request a newer one overtook is refused, with what replaced it', async () => {
  const R = K.repo(); const s = K.store(); await run(['request', R.d], { store: s });
  const r = s.get('req', 1); const id = s.reserve('req'); s.put('req', id, { ...r, id, version: '1.3.0', tag: 'v1.3.0', tagged: Date.now() / 1000 });
  const a = await run(['ask', '1'], { store: s });
  assert.equal(a.rc, 1); assert.match(a.err, /replaced by 1\.3\.0/);
});

// Reason (the second read of 0.4.0): while the release lane's own pause held Sawbuck's tag, `sawbuck pause` and
// `sawbuck pause off` said releases were not paused.
test("sawbuck pause and pause off name the release lane's own pause where it holds the tag", async () => {
  const s = K.store(); const p = join(K.HOME, '.local', 'state', 'release-lane', 'paused.json'); mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ until: Date.now() / 1000 + 3600, said: 'pu on 3pm lock' }));
  try {
    assert.match((await run([], { store: s }, true)).out, /releases are paused until .* in the release lane on this machine, in the owner's words "pu on 3pm lock"/);
    const off = await run(['off'], { store: s }, true);
    assert.equal(off.rc, 0); assert.match(off.out, /Sawbuck's releases were not paused; releases are paused until .* in the release lane on this machine/);
  } finally { rmSync(p); }
  assert.match((await run([], { store: s }, true)).out, /releases are not paused/);
});
