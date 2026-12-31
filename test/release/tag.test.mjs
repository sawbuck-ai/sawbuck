// approve.mjs and tag.mjs: the owner's yes and the tag (SPEC-v2.md, properties 1 and 2), the safety core, against
// repositories with bare remotes and transcripts of their own (release-lane-test.py's cases), in node:test.
//   node --test test/release/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync, readFileSync, mkdirSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { kit } from './testkit.mjs';
import { request } from '../../release/request.mjs';
import { askOf, approve, approveAnswered, hook } from '../../release/approve.mjs';
import { tag, check } from '../../release/tag.mjs';

const K = kit('tag');
const none = K.settings(false);
const opts = (x = {}) => ({ env: K.ENV, settings: none, sawbuck: () => '{"verdict":"pass"}', install: 'true', logs: join(K.T, 'logs'), ...x });
/** A repository and a request for it that passed its checks. */
function asked(manifest, files) {
  const R = K.repo(manifest, files); const s = K.store(); const r = request(R.d, { store: s, ...opts() });
  assert.equal(r.ok, true, JSON.stringify(r.steps));
  return { R, s, r, code: `${r.id} ${r.commit.slice(0, 4)}` };
}
const event = (t, prompt) => JSON.stringify({ prompt, session_id: t.session, transcript_path: t.path, hook_event_name: 'UserPromptSubmit' });
const hooked = (s, t, prompt) => hook(s, event(t, prompt), opts({ waitMs: 0 }));

// Reason: there is nothing to approve in a request whose checks did not pass.
test("one of the repository's own checks fails: it cannot be approved", () => {
  const R = K.repo(); const s = K.store(); rmSync(join(R.d, 'passes')); R.commit('fails').push();
  const r = request(R.d, { store: s, ...opts() });
  assert.throws(() => approve(s, r.id, 'go', opts()), /nothing to approve/);
  assert.equal(s.get('req', r.id).approved, undefined);
});

// Reason: a yes is kept in the owner's own words, and a yes with no words is not one.
test("a yes with no words is not a yes; the owner's yes is kept in their words", () => {
  const { s, r } = asked();
  assert.throws(() => approve(s, r.id, '  ', opts()), /own words/);
  assert.equal(s.get('req', r.id).approved, undefined);
  approve(s, r.id, 'yes ship 1.2.3', opts());
  assert.equal(s.get('req', r.id).approved.said, 'yes ship 1.2.3');
});

// Reason: a release goes to strangers and cannot be taken back: a session never writes the owner's yes; it is told the
// line the owner types (in the session when the hook is wired, else in a terminal), and nothing is recorded.
test("a session does not write the owner's yes: refused, with the line the owner types; nothing recorded", () => {
  const { s, r, code } = asked();
  assert.throws(() => approve(s, r.id, 'yes', opts({ env: K.inSession })), (e) => /does not write the owner's yes/.test(e.message) && /in a terminal of your own: `sawbuck release approve/.test(e.message) && !e.message.includes('approve ' + code + ':'));
  assert.throws(() => approve(s, r.id, 'yes', opts({ env: K.inSession, settings: K.settings(true) })), new RegExp(`\`approve ${code}: <your words>\``));
  assert.equal(s.get('req', r.id).approved, undefined);
});

// Reason: no tag is made without the owner's yes, here or on the remote.
test("no yes from the owner: nothing is tagged, here or on the remote", () => {
  const { R, s, r } = asked();
  assert.throws(() => tag(s, r.id, opts()), /no yes from the owner/);
  assert.equal(R.remoteTags(), ''); assert.equal(R.g('tag'), '');
});

// Reason: a yes is for one commit: once the repository has moved on, it tags nothing.
test('the repository moved on after the yes: the yes was for another commit, nothing is tagged', () => {
  const { R, s, r } = asked(); approve(s, r.id, 'yes', opts());
  R.commit('after the yes', { late: 'x' }).push();
  assert.throws(() => tag(s, r.id, opts()), /the yes was for/);
  assert.equal(R.remoteTags(), '');
});

// Reason: the tag is made on the approved commit and pushed, and nothing else is pushed; its message names the request
// and not the owner's words, since a tag goes to a public place; a version is tagged once.
test('approved at its commit: the tag is made on it and pushed, nothing else; its message names the request; never twice', () => {
  const { R, s, r } = asked(); approve(s, r.id, 'yes, this one', opts()); const heads = R.heads();
  tag(s, r.id, opts());
  assert.equal(R.g('rev-parse', 'v1.2.3^{commit}'), r.commit);
  assert.match(R.remoteTags(), /refs\/tags\/v1\.2\.3/); assert.equal(R.heads(), heads);
  const msg = R.g('tag', '-l', '-n9', 'v1.2.3');
  assert.match(msg, new RegExp(`release request ${r.id}`)); assert.ok(!msg.includes('yes, this one'));
  assert.ok(s.get('req', r.id).tagged > 0);
  assert.throws(() => tag(s, r.id, opts()), /tagged already/);
});

// Reason: right after the tag no check after release has run, so every step is the owner's, in either form, in words.
test('the lines after the tag give each step of "owner_after_tag", plain words or {"say", "until"}, as the owner\'s', () => {
  const { s, r } = asked({ owner_after_tag: ['look at {version}', { say: 'create the release page for {tag}', until: 'the site lists {version}' }] }); approve(s, r.id, 'yes, this one', opts());
  const said = tag(s, r.id, opts());
  assert.ok(said.includes('  yours, by hand: look at 1.2.3')); assert.ok(said.includes('  yours, by hand: create the release page for v1.2.3'), said.join('\n'));
});

// Reason: a yes does not keep for ever: a day and more old, it tags nothing.
test('a yes a day and more old tags nothing', () => {
  const { R, s, r } = asked(); approve(s, r.id, 'ship', opts());
  const x = s.get('req', r.id); x.approved.at -= 30 * 3600; s.put('req', r.id, x);
  assert.throws(() => tag(s, r.id, opts()), /hours old/);
  assert.equal(R.remoteTags(), '');
});

// Reason: under a pause a request and a yes go on, and nothing is tagged until it ends.
test('under a pause a request and a yes go on, and nothing is tagged; once it ends, the tag goes', () => {
  const { R, s, r } = asked(); const now = Date.now() / 1000;
  s.put('hold', 0, { until: now + 7200, said: 'not before 3pm', at: now });
  approve(s, r.id, 'go', opts());
  assert.throws(() => tag(s, r.id, opts()), /releases are paused until .*not before 3pm/);
  assert.equal(R.remoteTags(), '');
  s.put('hold', 0, {}); tag(s, r.id, opts());
  assert.match(R.remoteTags(), /v1\.2\.3/);
});

// Reason: the tag is for the tree the checks ran on: a change since then is refused.
test('a tree with changes since the checks before release: nothing is tagged', () => {
  const { R, s, r } = asked(); approve(s, r.id, 'go', opts()); K.write(R.d, { scratch: 'x' });
  assert.throws(() => tag(s, r.id, opts()), /the tree has changes/);
  assert.equal(R.remoteTags(), '');
});

// Reason: a tag the remote refuses is taken back here, so the next try is not refused as "here already".
test('a push the remote refuses: the tag is taken back here, and said', () => {
  const { R, s, r } = asked(); approve(s, r.id, 'go', opts());
  writeFileSync(join(R.bare, 'hooks', 'pre-receive'), '#!/bin/sh\necho no tags today >&2\nexit 1\n', { mode: 0o755 });
  assert.throws(() => tag(s, r.id, opts()), /not pushed, and is taken back here/);
  assert.equal(R.g('tag'), ''); assert.equal(s.get('req', r.id).tagged, undefined);
});

// Reason: one release is not tagged twice: a request a newer tagged version overtook is not tagged.
test('a request a newer version overtook is not tagged', () => {
  const { s, r } = asked(); approve(s, r.id, 'go', opts());
  const id = s.reserve('req'); s.put('req', id, { ...r, id, version: '1.3.0', tag: 'v1.3.0', tagged: Date.now() / 1000 });
  assert.throws(() => tag(s, r.id, opts()), /replaced by 1\.3\.0/);
});

// Reason: only a message whose first line is the yes is one; anything else (a line quoted inside a message) changes
// nothing and prints nothing.
test('at the hook: a message whose first line is not the yes changes nothing and prints nothing', async () => {
  const { s, r, code } = asked(); const t = K.transcript();
  for (const p of [`please look\napprove ${code}: go`, 'approve: go', 'hello']) { t.user(p); assert.equal(await hooked(s, t, p), null); }
  assert.equal(s.get('req', r.id).approved, undefined);
});

// Reason: a yes names one commit; a line with another commit's characters is not recorded, and the owner is told why.
test('at the hook: a yes that names another commit is not recorded, and the owner is told why', async () => {
  const { s, r } = asked(); const t = K.transcript(); const line = `approve ${r.id} ffff: go`;
  t.user(line); const out = await hooked(s, t, line);
  assert.match(out.systemMessage, new RegExp(`not recorded: release request ${r.id} is at ${r.commit.slice(0, 4)}, the line named ffff`));
  assert.equal(s.get('req', r.id).approved, undefined);
});

// Reason: no peer can make a record: the very line from another session, or in a task's notice, is not recorded.
test("at the hook: the line from another session, or in a task's notice, is not recorded", async () => {
  const { s, r, code } = asked(); const line = `approve ${code}: go`;
  for (const origin of ['peer', 'task-notification']) {
    const t = K.transcript(); t.user(line, { origin });
    assert.match((await hooked(s, t, line)).systemMessage, /^sawbuck release: not recorded: it came as/);
  }
  assert.equal(s.get('req', r.id).approved, undefined);
});

// Reason: the owner's typed yes is recorded with their words and the row it came in; the owner and the agent are each
// told, the agent never to write one; with that row the session tags, no second terminal.
test("the owner's typed yes is recorded with their words and its row; both are told; the session then tags", async () => {
  const { R, s, r, code } = asked(); const t = K.transcript(); const line = `approve ${code}: ship it`;
  const u = t.user(line); const out = await hooked(s, t, line);
  assert.match(out.systemMessage, /approved: .* in your words: "ship it"/);
  assert.match(out.hookSpecificOutput.additionalContext, /Never write a yes yourself/);
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  const a = s.get('req', r.id).approved;
  assert.deepEqual([a.said, a.how, a.row, a.line, a.transcript], ['ship it', 'typed', u, line, t.path]);
  tag(s, r.id, opts({ env: K.inSession }));
  assert.match(R.remoteTags(), /v1\.2\.3/);
});

// Reason: a record that names a row the hook did not see is not the owner's: refused at the tag, even with a matching
// line of origin human added later.
test('a record that names a row the hook did not see is refused at the tag, even with a matching human line later', async () => {
  const { R, s, r, code } = asked(); const t = K.transcript(); const line = `approve ${code}: go`;
  t.user(line); await hooked(s, t, line);
  const x = s.get('req', r.id); x.approved.row = 'u-made-up'; s.put('req', r.id, x);
  t.user(line);
  assert.throws(() => tag(s, r.id, opts({ env: K.inSession })), /not in the session's transcript as a message the owner typed/);
  assert.equal(R.remoteTags(), '');
});

// Reason: Claude Code may write a prompt's row after its hooks: a yes is taken on its first sending as pending, and is
// not tagged until a row of origin human with that line lands (another session's or a task's do not count).
test('a yes whose row is not on disk yet is pending: not tagged on rows of a peer or a task, tagged once the owner row lands', async () => {
  const { R, s, r, code } = asked(); const t = K.transcript(); const line = `approve ${code}: go`;
  t.user('an earlier message');
  const out = await hooked(s, t, line);
  assert.match(out.systemMessage, /approved/);
  assert.deepEqual([s.get('req', r.id).approved.how, s.get('req', r.id).approved.row], ['pending', undefined]);
  assert.throws(() => tag(s, r.id, opts({ env: K.inSession })), /not in the session's transcript/);
  t.user(line, { origin: 'peer' }); t.user(line, { origin: 'task-notification' });
  assert.throws(() => tag(s, r.id, opts({ env: K.inSession })), /not in the session's transcript/);
  t.user(line); tag(s, r.id, opts({ env: K.inSession }));
  assert.match(R.remoteTags(), /v1\.2\.3/);
});

// Reason: a word typed while a turn ran is put in the queue; it is recorded as queued and not acted on before it is
// taken in as the owner's.
test('a yes typed while a turn ran is recorded as queued, and not acted on before it is taken in as the owner\'s', async () => {
  const { R, s, r, code } = asked(); const t = K.transcript(); const line = `approve ${code}: go`;
  t.enqueue(line); await hooked(s, t, line);
  assert.equal(s.get('req', r.id).approved.how, 'queued');
  assert.throws(() => tag(s, r.id, opts({ env: K.inSession })), /not in the session's transcript/);
  t.queued(line, 'peer');
  assert.throws(() => tag(s, r.id, opts({ env: K.inSession })), /not in the session's transcript/);
  t.queued(line); tag(s, r.id, opts({ env: K.inSession }));
  assert.match(R.remoteTags(), /v1\.2\.3/);
});

// Reason: 'hold off' typed by the owner ends the pause; it acts at once, so it is not taken before its row is on disk.
test("'hold off' typed in the session ends the pause; before its row is on disk it is not taken, and the pause stays", async () => {
  const s = K.store(); const now = Date.now() / 1000; s.put('hold', 0, { until: now + 7200, said: 'until 3pm', at: now });
  const t = K.transcript(); t.user('an earlier message');
  assert.match((await hooked(s, t, 'hold off')).systemMessage, /send it again/);
  assert.ok(s.get('hold', 0));
  t.user('hold off'); assert.match((await hooked(s, t, 'hold off')).systemMessage, /no longer paused/);
  assert.equal(s.get('hold', 0), null);
});

// Reason: the session puts the owner a choice whose words the lane writes: the question names the request and its
// commit, and the yes names its code.
test('ask: the question and its two answers, the yes naming the request and its commit', () => {
  const { r, code } = asked(); const a = askOf(r);
  assert.equal(a.label, `Approve ${code}`);
  assert.equal(a.question, `Release ${r.name} 1.2.3? Release request ${r.id} at commit ${r.commit.slice(0, 10)}: Sawbuck tags v1.2.3, which starts its publish.`);
  assert.deepEqual(a.dialog.options.map((o) => o.label), [`Approve ${code}`, 'Not now']);
  assert.equal(a.dialog.question, a.question);
});

// Reason: a choice is the owner's yes only as their own answer, in this session's main conversation, to the question as
// the lane wrote it; a hook's answer, Not now, other words or a side conversation record nothing. With the row, the
// session tags; a record whose row was changed is refused.
test("the owner's choice answered in the session is their yes, with its row; nothing else is; with it the session tags", () => {
  const { R, s, r } = asked(); const t = K.transcript(); const { question, label } = askOf(r);
  const env = { ...K.inSession, CLAUDE_CODE_SESSION_ID: t.session };
  assert.throws(() => approveAnswered(s, r.id, opts({ env })), /no answer in this session chose/);
  t.answer(question, label, { source: 'hook' }); t.answer(question, 'Not now'); t.answer(question.replace('Release ', 'Releasing '), label); t.answer(question, label, { side: true });
  assert.throws(() => approveAnswered(s, r.id, opts({ env })), /nothing recorded/);
  assert.equal(s.get('req', r.id).approved, undefined);
  const u = t.answer(question, label, { notes: 'after lunch' });
  approveAnswered(s, r.id, opts({ env }));
  const a = s.get('req', r.id).approved;
  assert.deepEqual([a.how, a.row, a.question], ['answer', u, question]); assert.match(a.said, /after lunch/);
  const x = s.get('req', r.id); x.approved.row = 'a-made-up'; s.put('req', r.id, x);
  assert.throws(() => tag(s, r.id, opts({ env })), /not in the session's transcript/);
  x.approved.row = u; s.put('req', r.id, x); tag(s, r.id, opts({ env }));
  assert.match(R.remoteTags(), /v1\.2\.3/);
});

// Reason: approve --answered runs in the session that asked; without its transcript it records nothing.
test('approve --answered with no session transcript records nothing', () => {
  const { s, r } = asked();
  assert.throws(() => approveAnswered(s, r.id, opts({ env: K.inSession })), /transcript was not found/);
  assert.throws(() => approveAnswered(s, r.id, opts({ env: { ...K.inSession, CLAUDE_CODE_SESSION_ID: '../../etc/passwd' } })), /transcript was not found/);
});

// Reason: a release command asks the lane before it acts: yes only for an approved request at its commit, not paused.
test('check: not until the yes; then yes at its commit; not once the repository moved or under a pause', () => {
  const { R, s, r } = asked();
  assert.deepEqual(check(s, r.id, opts()), { ok: false, said: 'no yes from the owner' });
  approve(s, r.id, 'go', opts());
  assert.deepEqual(check(s, r.id, opts()), { ok: true, said: 'approved, at its commit' });
  const now = Date.now() / 1000; s.put('hold', 0, { until: now + 600, said: 'wait', at: now });
  assert.match(check(s, r.id, opts()).said, /paused/); s.put('hold', 0, {});
  R.commit('moved', { m: 'x' });
  assert.match(check(s, r.id, opts()).said, /the yes was for/);
  assert.deepEqual(check(s, 999, opts()), { ok: false, said: 'no request 999' });
});

// Reason: a withdraw line is the owner's yes to take a tag back, recorded only for a request with a tag that can be.
test('at the hook: a withdraw line is recorded for a tagged request, and refused for one with no tag', async () => {
  const { s, r, code } = asked(); const t = K.transcript(); const line = `withdraw ${code}: the workflow is wrong`;
  t.user(line); assert.match((await hooked(s, t, line)).systemMessage, /no tag that can be taken back/);
  approve(s, r.id, 'go', opts()); tag(s, r.id, opts());
  t.user(line); assert.match((await hooked(s, t, line)).systemMessage, /recorded: withdraw v1\.2\.3/);
  assert.equal(s.get('req', r.id).withdraw_yes.said, 'the workflow is wrong');
});

// Reason: repositories' release commands were written for the lane this was ported from and read its names
// (mcp-tools-release-run.sh asks `$RL_LANE check $RL_REQUEST` before it acts): both are passed, beside Sawbuck's own.
test("the repository's own release command finds RL_REQUEST and RL_LANE in its environment, RL_LANE a command that reaches sawbuck release", () => {
  const { R, s, r } = asked({ release: K.js("require('fs').writeFileSync('env-seen.json', JSON.stringify({ q: process.env.RL_REQUEST, l: process.env.RL_LANE, sq: process.env.SAWBUCK_RELEASE_REQUEST, c: process.env.SAWBUCK_RELEASE_CHECK }))") });
  approve(s, r.id, 'go', opts()); tag(s, r.id, opts({ cli: (a) => `npx -y sawbuck@0.4.0 ${a}` }));
  assert.deepEqual(JSON.parse(readFileSync(join(R.d, 'env-seen.json'), 'utf8')), { q: String(r.id), l: 'npx -y sawbuck@0.4.0 release', sq: String(r.id), c: `npx -y sawbuck@0.4.0 release check ${r.id}` });
});

// Reason: the command is `sawbuck pause off`, so the owner types `pause off` as readily as `hold off`: both end the
// pause, and only as the whole first line of their own message.
test("'pause off' typed in the session ends the pause as 'hold off' does; before its row is on disk it is not taken", async () => {
  const s = K.store(); const now = Date.now() / 1000; s.put('hold', 0, { until: now + 7200, said: 'until 3pm', at: now });
  const t = K.transcript(); t.user('an earlier message');
  assert.match((await hooked(s, t, 'pause off')).systemMessage, /does not show 'pause off' as your message yet/);
  assert.ok(s.get('hold', 0));
  assert.equal(await hooked(s, t, 'pause offline mode for now'), null);
  t.user('Sawbuck pause off.'); assert.match((await hooked(s, t, 'Sawbuck pause off.')).systemMessage, /no longer paused/);
  assert.equal(s.get('hold', 0), null);
});

// Reason: while the lane this was ported from still runs beside Sawbuck on a machine, a pause set in it holds here
// too: its file is read where it exists, and only that file. One that cannot be read holds as well: a pause is not
// guessed away.
test("the release lane's own pause on this machine (its paused.json) holds Sawbuck's tag and check; no file, or one that says no pause, changes nothing", () => {
  const { R, s, r } = asked(); approve(s, r.id, 'go', opts());
  const p = join(K.HOME, '.local', 'state', 'release-lane', 'paused.json'); mkdirSync(dirname(p), { recursive: true });
  assert.equal(check(s, r.id, opts()).ok, true);
  writeFileSync(p, JSON.stringify({ until: Date.now() / 1000 + 3600, said: 'pu on 3pm lock', at: Date.now() / 1000 }));
  assert.throws(() => tag(s, r.id, opts()), /releases are paused until .* in the release lane on this machine, in the owner's words "pu on 3pm lock"/);
  assert.equal(check(s, r.id, opts()).ok, false); assert.match(check(s, r.id, opts()).said, /pu on 3pm lock/);
  writeFileSync(p, '{"until": 17'); assert.throws(() => tag(s, r.id, opts()), /pause file cannot be read/);
  assert.equal(R.remoteTags(), '');
  writeFileSync(p, '{}'); assert.equal(check(s, r.id, opts()).ok, true);
  writeFileSync(p, JSON.stringify({ until: Date.now() / 1000 - 5, said: 'over' })); tag(s, r.id, opts());
  assert.match(R.remoteTags(), /v1\.2\.3/);
});

// Reason (the second read of 0.4.0): a pause file that cannot be read for its permissions, or that is a folder, let the
// tag go; a rehearsal stopped under the other lane's pause, though that lane's rehearsals go on in a pause; and the
// pause did not say how it ends.
test("the release lane's pause file that cannot be read (no permission, or a folder) holds the tag; its pause says how it ends; a rehearsal goes on under it", (t) => {
  const { R, s, r } = asked(); approve(s, r.id, 'go', opts());
  const p = join(K.HOME, '.local', 'state', 'release-lane', 'paused.json'); mkdirSync(dirname(p), { recursive: true });
  rmSync(p, { recursive: true, force: true });   // the test before leaves its file
  mkdirSync(p); assert.throws(() => tag(s, r.id, opts()), /pause file cannot be read/); rmSync(p, { recursive: true });
  if (process.getuid?.() !== 0) {
    writeFileSync(p, '{}');
    if (process.platform === 'win32') {   // Windows has no mode bits to clear: a deny-read entry for the current user does it
      const who = userInfo().username;
      execFileSync('icacls', [p, '/deny', `${who}:R`], { stdio: 'ignore' });
      try {
        // Windows: this runner's elevated token still read the file under its own deny-read entry (cause not settled here), so
        // the unreadable-file hold is not exercised: the run says so rather than passing it as checked
        let read = true; try { readFileSync(p); } catch { read = false; }
        if (read) t.diagnostic('NOT VERIFIED on Windows: the deny-read entry did not stop this runner reading the pause file, so the unreadable-file hold was not exercised');
        else assert.throws(() => tag(s, r.id, opts()), /pause file cannot be read/);
      } finally { execFileSync('icacls', [p, '/remove:d', who], { stdio: 'ignore' }); }
    } else { chmodSync(p, 0); assert.throws(() => tag(s, r.id, opts()), /pause file cannot be read/); chmodSync(p, 0o644); }
  }
  assert.equal(R.remoteTags(), '');
  writeFileSync(p, JSON.stringify({ until: Date.now() / 1000 + 3600, said: 'pu on 3pm lock' }));
  assert.throws(() => tag(s, r.id, opts()), /it ends at its time, or with "hold off" typed by you in a session where the release lane's hook runs, or release-lane hold off in a terminal of your own/);
  tag(s, r.id, opts({ rehearsal: true })); assert.match(R.remoteTags(), /v1\.2\.3/, "a rehearsal goes on under the release lane's pause, as it does there");
  rmSync(p);
});
