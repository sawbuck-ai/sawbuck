// groups.mjs: release groups, several tools in order on one yes (SPEC-v2.md, property 7; release-lane-test.py's set
// cases), against repositories with bare remotes and transcripts of their own, in node:test.
//   node --test test/release/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { kit } from './testkit.mjs';
import { hook } from '../../release/approve.mjs';
import { stateOf } from '../../release/state.mjs';
import { requestGroup, approveGroup, approveGroupAnswered, askGroupOf, groupCode, tagGroup, rehearseGroup } from '../../release/groups.mjs';

const K = kit('groups');
const none = K.settings(false);
const opts = (x = {}) => ({ env: K.ENV, settings: none, sawbuck: () => '{"verdict":"pass"}', install: 'true', logs: join(K.T, 'logs'), pollS: 0, receipts: join(K.T, 'receipts'), ...x });
let g = 0;
/** An engine and an app that pins it ("engine 1.2.3" in pins.txt), and the group file naming both, with a step that
 * writes the app's lock once the engine is served (run: the command; may_touch: what it may change). */
function pair({ step = {}, appAfter = [], engineFiles = {} } = {}) {
  const E = K.repo({ after_minutes: 0, after: [] }, engineFiles); const A = K.repo({ after_minutes: 0, after: appAfter }, { 'pins.txt': 'engine 1.2.3\n', 'lock.txt': 'old\n' });
  const file = join(K.T, `group-${++g}.json`);
  const st = { after: E.name, member: A.name, run: K.js("require('fs').writeFileSync('lock.txt', 'locked to the new engine\\n')"), may_touch: ['lock.txt'], pins: [{ file: 'pins.txt', has: 'engine {version}' }], ...step };
  writeFileSync(file, JSON.stringify({ name: 'the wave', members: [basename(E.d), basename(A.d)], steps: [st] }));
  return { E, A, file };
}

// Reason: nothing of a group is tagged without the owner's one yes; a session never gives it; given, it is every
// member's in the same words.
test("a group: nothing tagged without the yes; a session cannot give it; the owner's one yes is every member's", () => {
  const { E, A, file } = pair(); const s = K.store(); const { group } = requestGroup(s, file, opts());
  assert.equal(group.ok, true); assert.equal(group.members.length, 2);
  assert.throws(() => tagGroup(s, `S${group.id}`, opts()), /no yes from the owner/); assert.ok(!E.remoteTags().includes('v1.2.3'));
  assert.throws(() => approveGroup(s, `S${group.id}`, 'go', opts({ env: K.inSession })), /does not write the owner's yes/);
  approveGroup(s, `S${group.id}`, 'ship the wave', opts());
  for (const m of s.get('set', group.id).members) assert.equal(s.get('req', m.req).approved.said, 'ship the wave');
  void A;
});

// Reason: a member whose checks before release do not pass holds the whole group: it cannot be approved.
test('a member whose checks before release do not pass holds the whole group: it cannot be approved', () => {
  const { A, file } = pair(); K.write(A.d, { scratch: 'x' }); const s = K.store();
  const { group } = requestGroup(s, file, opts()); assert.equal(group.ok, false);
  assert.throws(() => approveGroup(s, `S${group.id}`, 'go', opts()), /nothing to approve/);
});

// Reason: the group's yes typed in the session with its code is every member's; tagging goes in order, and once the one
// before is released, the step runs in the member: its commit, changing only the lock, is pushed, the member's checks run
// again on it as a request of its own that carries the yes, and it is tagged there; the request it replaced says so.
test('typed with the group\'s code at the hook; tagged in order; the step\'s lock commit pushed, checked again, tagged there', async () => {
  const { E, A, file } = pair(); const s = K.store(); const { group } = requestGroup(s, file, opts());
  const code = groupCode(s, group); const t = K.transcript(); const line = `approve ${code}: ship it`; t.user(line);
  const said = await hook(s, JSON.stringify({ prompt: line, session_id: t.session, transcript_path: t.path }), opts({ waitMs: 0 }));
  assert.match(said.systemMessage, /approved: release group S\d+/);
  const before = A.g('rev-parse', 'HEAD'); const o = tagGroup(s, `S${group.id}`, opts({ env: K.inSession }));
  assert.equal(o.ok, true, o.said.join('\n'));
  const x = s.get('set', group.id); const e = s.get('req', x.members[0].req); const a = s.get('req', x.members[1].req);
  assert.ok(e.tagged <= a.tagged); assert.match(E.remoteTags(), /v1\.2\.3/); assert.match(A.remoteTags(), /v1\.2\.3/);
  const lockCommit = A.g('rev-parse', 'v1.2.3^{commit}'); assert.notEqual(lockCommit, before);
  assert.equal(A.g('diff', '--name-only', before, lockCommit), 'lock.txt'); assert.equal(A.g('ls-remote', '--heads', A.bare).split(/\s+/)[0], lockCommit);
  assert.equal(a.commit, lockCommit); assert.equal(a.approved.carried.from, x.members[1].was[0]);
  assert.match(stateOf(s.get('req', x.members[1].was[0]), s), /^replaced by request /);
});

// Reason: a step whose commit changes a file outside may_touch stops the group: put back at the yes's commit, nothing
// pushed, the member not tagged.
test('a step whose commit changes a file outside may_touch stops the group: put back, nothing pushed, not tagged', () => {
  const { A, file } = pair({ step: { run: K.js("const fs=require('fs');fs.writeFileSync('lock.txt','x\\n');fs.writeFileSync('extra.txt','x\\n')") } });
  const s = K.store(); const { group } = requestGroup(s, file, opts()); approveGroup(s, `S${group.id}`, 'go', opts());
  const before = A.g('rev-parse', 'HEAD'); const o = tagGroup(s, `S${group.id}`, opts());
  assert.equal(o.ok, false); assert.ok(o.said.some((l) => /changed extra\.txt: it may change only lock\.txt/.test(l)));
  assert.equal(A.g('rev-parse', 'HEAD'), before); assert.equal(A.g('status', '--porcelain'), ''); assert.ok(!A.remoteTags().includes('v1.2.3'));
  assert.equal(s.get('set', group.id).stopped, A.name);
});

// Reason: a step that finds the lock in sync makes no commit, and the member is tagged at the commit the yes was for.
test('a step that finds the lock in sync makes no commit; the member is tagged at the commit the yes was for', () => {
  const { A, file } = pair({ step: { run: K.js("require('fs').writeFileSync('lock.txt', 'old' + String.fromCharCode(10))") } });
  const s = K.store(); const { group } = requestGroup(s, file, opts()); approveGroup(s, `S${group.id}`, 'go', opts());
  const before = A.g('rev-parse', 'HEAD'); const o = tagGroup(s, `S${group.id}`, opts());
  assert.equal(o.ok, true, o.said.join('\n')); assert.equal(A.g('rev-parse', 'v1.2.3^{commit}'), before);
  assert.ok(o.said.some((l) => /nothing to change/.test(l)));
});

// Reason: the group's yes chosen in the dialog is every member's, with the row it came in; no answer, no yes.
test("the owner's choice of the group's yes is every member's, with its row; no answer, no yes", () => {
  const { file } = pair(); const s = K.store(); const { group } = requestGroup(s, file, opts());
  const t = K.transcript(); const env = { ...K.inSession, CLAUDE_CODE_SESSION_ID: t.session };
  assert.throws(() => approveGroupAnswered(s, `S${group.id}`, opts({ env })), /nothing recorded/);
  const { question, label } = askGroupOf(s, group); assert.match(question, /each tagged once the one before is served/); assert.match(question, /its commit pushed straight to its branch if it changes only lock\.txt/);
  const u = t.answer(question, label); approveGroupAnswered(s, `S${group.id}`, opts({ env }));
  for (const m of s.get('set', group.id).members) assert.equal(s.get('req', m.req).approved.row, u);
});

// Reason: the group stops where a member's check after release fails; the same command goes on from there, and nothing
// is tagged twice.
test('the group stops where a check after release fails; the same command goes on from there, nothing tagged twice', () => {
  const flag = K.js("process.exit(require('fs').existsSync(require('path').join(process.env.SAWBUCK_RELEASE_REPO, 'served')) ? 0 : 1)");
  const { E, A, file } = pair({ step: { run: K.js("require('fs').writeFileSync('lock.txt', 'old\\n')") } });
  writeFileSync(join(E.d, 'release.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(E.d, 'release.json'), 'utf8')), after: [{ what: 'served', run: flag }] })); E.commit('an after-check').push();
  const s = K.store(); const { group } = requestGroup(s, file, opts()); approveGroup(s, `S${group.id}`, 'go', opts());
  const o = tagGroup(s, `S${group.id}`, opts()); assert.equal(o.ok, false); assert.equal(s.get('set', group.id).stopped, E.name);
  assert.match(E.remoteTags(), /v1\.2\.3/); assert.ok(!A.remoteTags().includes('v1.2.3'));
  K.write(E.d, { served: '' });
  const o2 = tagGroup(s, `S${group.id}`, opts()); assert.equal(o2.ok, true, o2.said.join('\n'));
  assert.match(A.remoteTags(), /v1\.2\.3/); assert.equal(E.remoteTags().split('\n').filter((l) => l.endsWith('refs/tags/v1.2.3')).length, 1);
});

// Reason: a whole group rehearses on copies: requests, one yes, the tags in order; nothing real is touched.
test('rehearse a group: tagged in order on copies, and nothing real is touched', () => {
  const { E, A, file } = pair(); const o = rehearseGroup(file, opts());
  assert.equal(o.ok, true, o.said.join('\n')); assert.match(o.said[0], new RegExp(`tagged in this order: ${E.name} v1\\.2\\.3; ${A.name} v1\\.2\\.3\\. Nothing left this machine`));
  assert.ok(!E.remoteTags().includes('v1.2.3')); assert.ok(!A.remoteTags().includes('v1.2.3'));
});

// Reason: a group's yes names its code (four characters of its members' commits), so a line with another code is not
// recorded; and a step whose pins do not say the release before it does not run its command.
test("a typed yes with another group code is not recorded; a step whose pins do not say the release before it stops", async () => {
  const { file } = pair({ step: { pins: [{ file: 'pins.txt', has: 'engine {version}-not-there' }] } }); const s = K.store(); const { group } = requestGroup(s, file, opts());
  const t = K.transcript(); const line = `approve S${group.id} ffff: go`; t.user(line);
  const said = await hook(s, JSON.stringify({ prompt: line, session_id: t.session, transcript_path: t.path }), opts({ waitMs: 0 }));
  assert.match(said.systemMessage, /not recorded: release group S\d+'s code is/); assert.equal(s.get('set', group.id).approved, undefined);
  approveGroup(s, `S${group.id}`, 'go', opts());
  const o = tagGroup(s, `S${group.id}`, opts()); assert.equal(o.ok, false); assert.ok(o.said.some((l) => /does not say engine 1\.2\.3-not-there, the release before it/.test(l)));
});
