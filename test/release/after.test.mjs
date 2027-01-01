// after.mjs: the checks after release, the receipt, again and withdraw (SPEC-v2.md, property 4), against repositories
// with bare remotes of their own (release-lane-test.py's cases), in node:test.
//   node --test test/release/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { kit } from './testkit.mjs';
import { request } from '../../release/request.mjs';
import { approve, hook } from '../../release/approve.mjs';
import { tag } from '../../release/tag.mjs';
import { after, again, withdraw } from '../../release/after.mjs';

const K = kit('after');
const none = K.settings(false);
const opts = (x = {}) => ({ env: K.ENV, settings: none, sawbuck: () => '{"verdict":"pass"}', install: 'true', logs: join(K.T, 'logs'), pollS: 0, receipts: join(K.T, 'receipts'), ...x });
const FLAG = (f) => K.js(`process.exit(require('fs').existsSync(require('path').join(process.env.SAWBUCK_RELEASE_REPO, '${f}')) ? 0 : 1)`);
/** A repository released through the lane: asked, approved in the owner's words, tagged. */
function released(manifest = {}, files = {}) {
  const R = K.repo({ after_minutes: 0, ...manifest }, files); const s = K.store();
  const r = request(R.d, { store: s, ...opts() }); assert.equal(r.ok, true, JSON.stringify(r.steps));
  approve(s, r.id, 'yes, this one', opts()); tag(s, r.id, opts());
  return { R, s, id: r.id };
}
const receipt = (o) => readFileSync(o.receipt, 'utf8');

// Reason: there is nothing to check after a release that was never tagged.
test('a request that is not tagged has nothing to check after', () => {
  const R = K.repo(); const s = K.store(); const r = request(R.d, { store: s, ...opts() });
  assert.throws(() => after(s, r.id, opts()), /not tagged/);
});

// Reason: a check after release that fails is said in a receipt that asks the repository's session, and names the two
// ways on: again for a fault outside the repository, the owner's withdraw for one in it.
test('an after-check that fails: the receipt says TAGGED and FAILED, asks its session, and names again and withdraw', () => {
  const { s, id } = released({ session: 'toolsession', after: [{ what: 'the registry serves {version}', run: FLAG('served-{version}') }] });
  let handed; const o = after(s, id, opts({ hand: (session, p) => { handed = [session, p]; } }));
  assert.equal(o.ok, false);
  const t = receipt(o);
  assert.match(t, /TAGGED, and a check after release FAILED/); assert.match(t, /^handoff: toolsession$/m); assert.match(t, /^asks: toolsession$/m);
  assert.match(t, /FAILED: the registry serves 1\.2\.3/); assert.match(t, new RegExp(`sawbuck release again ${id}`)); assert.match(t, new RegExp(`sawbuck release withdraw ${id}`));
  assert.deepEqual(handed, ['toolsession', o.receipt]);
  assert.match(s.get('req', id).receipt, /receipt-release-tool\d+-1\.2\.3\.md$/);
});

// Reason: once every check after release passes, the receipt holds the commit, the owner's words and each check, and the
// request reads as released.
test("the after-checks pass: the receipt holds the commit, the owner's words and each check; released", () => {
  const { R, s, id } = released({ after: [{ what: 'the registry serves {version}', run: FLAG('served-{version}') }] });
  K.write(R.d, { 'served-1.2.3': '' });
  const o = after(s, id, opts()); const t = receipt(o); const r = s.get('req', id);
  assert.equal(o.ok, true); assert.equal(r.after_ok, true);
  assert.match(t, /released, every check after release passed/); assert.ok(t.includes(r.commit)); assert.match(t, /yes, this one/);
  assert.match(t, /ok: its tests/); assert.match(t, /ok: the registry serves 1\.2\.3/); assert.match(t, /^asks: none$/m);
  assert.match(o.state, /^released: the receipt is /);
});

// Reason: a check marked "stops" that fails says the publish failed for good: the wait ends at once, the rest is not
// waited for, and the receipt names the way back; exit 75 from it means "not yet", and the wait goes on.
test('a "stops" check that fails ends the wait at once and names the way back; exit 75 is "not yet"', () => {
  const { s, id } = released({ after_minutes: 5, way_back: ['yank {version} at the registry'],
    after: [{ what: 'the publish ended well', run: 'exit 1', stops: true }, { what: 'the registry serves {version}', run: 'exit 1' }] });
  const t0 = Date.now(); const o = after(s, id, opts());
  assert.ok(Date.now() - t0 < 20_000); const t = receipt(o);
  assert.match(t, /FAILED: the publish ended well/); assert.match(t, /not waited for/); assert.match(t, /## The way back/); assert.match(t, /- yank 1\.2\.3 at the registry/);
  const R2 = released({ after_minutes: 0.02, after: [{ what: 'the publish ended well', run: K.js("const f=require('path').join(process.env.SAWBUCK_RELEASE_REPO,'n');const fs=require('fs');const k=fs.existsSync(f)?+fs.readFileSync(f,'utf8'):0;fs.writeFileSync(f,String(k+1));process.exit(k<2?75:0)"), stops: true }] });
  const o2 = after(R2.s, R2.id, opts({ pollS: 0.05 }));
  assert.equal(o2.ok, true); assert.equal(readFileSync(join(R2.R.d, 'n'), 'utf8'), '3');
});

// Reason: a check after release runs as a stranger would, in an empty folder, unless it says it runs in the repository.
test('after-checks run in an empty folder, as a stranger would, unless one says it runs in the repository', () => {
  const { s, id } = released({ after: [
    { what: 'a stranger\'s folder is empty', run: K.js("process.exit(require('fs').readdirSync('.').length ? 1 : 0)") },
    { what: 'run where it stands', run: K.EXISTS('release.json'), in: 'repo' }] });
  const o = after(s, id, opts()); assert.equal(o.ok, true, receipt(o));
});

// Reason: after the publish the registry is held to the very bytes the checks before release ran against, in a check
// no repository has to write.
test('the registry is held to the bytes that passed: other bytes fail it, the same pass', () => {
  const { s, id } = released();
  const r = s.get('req', id); r.integrity = 'sha512-abc'; r.package = 'tool'; s.put('req', id, r);
  const o = after(s, id, opts({ integrity: K.js("console.log('sha512-other')") }));
  assert.equal(o.ok, false); assert.match(receipt(o), /FAILED: the registry serves the bytes the checks before release ran against/);
  const o2 = after(s, id, opts({ integrity: K.js("console.log('sha512-abc')") }));
  assert.equal(o2.ok, true);
});

// Reason: a moving tag (v1, what `uses: owner/action@v1` follows) goes to the release only once every check after
// release passed, and the receipt says so.
test('the moving tag is not moved while an after-check fails; once they pass it points at the release', () => {
  const { R, s, id } = released({ moving_tag: 'v{major}', after: [{ what: 'served', run: FLAG('served') }] });
  after(s, id, opts());
  assert.equal(R.g('tag', '-l', 'v1'), '');
  K.write(R.d, { served: '' }); const o = after(s, id, opts());
  assert.equal(R.g('rev-parse', 'v1^{commit}'), s.get('req', id).commit);
  assert.match(R.remoteTags(), /refs\/tags\/v1$/m); assert.match(receipt(o), /ok: the moving tag v1 points at this release/);
});

// Reason: a step of the owner's that names the check that shows it done is theirs until that check passes, and then no
// more, though another check failed: followed again, "Add new release" makes a second release page.
test('a step in "owner_after_tag" may be {"say", "until"}: in the receipt until its check passes, then left out', () => {
  const page = { say: 'create the release page for {tag}', until: 'the site lists {version}' };
  const { R, s, id } = released({ owner_after_tag: [page], after: [{ what: 'the site lists {version}', run: FLAG('listed-{version}') }, { what: 'it installs', run: 'exit 1' }] });
  const t = receipt(after(s, id, opts()));
  assert.match(t, /## The owner's tasks, by hand\n\n- yours still, its check has not passed: create the release page for v1\.2\.3\n/);
  K.write(R.d, { 'listed-1.2.3': '' }); const o2 = after(s, id, opts()); const t2 = receipt(o2);
  assert.equal(o2.ok, false); assert.match(t2, /ok: the site lists 1\.2\.3/);
  assert.ok(!t2.includes('create the release page')); assert.ok(!t2.includes("The owner's tasks"));
});

// Reason: a step in plain words, or whose "until" names no check there, may be done already once the checks after
// release have run: the receipt says nothing checked it, never that it is the owner's to do.
test('a step no check answers for is said as not checked, and an "until" that names no check says so', () => {
  const { s, id } = released({ owner_after_tag: ['look at the page of {version}', { say: 'tell the list', until: 'the site lsts {version}' }], after: [{ what: 'the site lists {version}', run: 'exit 0' }] });
  const t = receipt(after(s, id, opts()));
  assert.match(t, /- not checked by Sawbuck, it may be done already, so look first: look at the page of 1\.2\.3\n/);
  assert.match(t, /look first \(its "until" names no check after release: the site lsts 1\.2\.3\): tell the list\n/);
  assert.ok(!t.includes('- yours'));
});

// Reason: a check after release can itself be wrong: the receipt names that way on too, and it works as it says, the
// check read from release.json as it was mended.
test('a check that was itself wrong: the receipt says to mend it and run after again, and that passes', () => {
  const { R, s, id } = released({ after: [{ what: 'served', run: 'exit 1' }] });
  const o = after(s, id, opts()); const t = receipt(o);
  assert.ok(t.includes(`The fault is in the check itself: mend it in ${join(realpathSync.native(R.d), 'release.json')}, then \`sawbuck release after ${id}\``), t);
  assert.match(o.state, new RegExp(`In the check itself: mend it in release\\.json, then sawbuck release after ${id}$`));
  const m = JSON.parse(readFileSync(join(R.d, 'release.json'), 'utf8')); m.after[0].run = 'exit 0'; writeFileSync(join(R.d, 'release.json'), JSON.stringify(m));
  const o2 = after(s, id, opts()); assert.equal(o2.ok, true); assert.ok(!receipt(o2).includes('What now'));
});

// Reason: after_release runs once every check after release passes, each command once; one that fails is said, the
// release does not read as done, and the next after runs only that one.
test('after_release: not while a check fails; once they pass each runs once; a failed one runs again alone', () => {
  const cnt = (f) => K.js(`const p=require('path').join(process.cwd(),'${f}');const fs=require('fs');fs.writeFileSync(p,String((fs.existsSync(p)?+fs.readFileSync(p,'utf8'):0)+1))`);
  const { R, s, id } = released({ after: [{ what: 'served', run: FLAG('served') }], after_release: [cnt('a.count'), `${cnt('b.count')} && ${K.EXISTS('b-ok')}`] });
  after(s, id, opts()); assert.ok(!existsSync(join(R.d, 'a.count')));
  K.write(R.d, { served: '' }); const o = after(s, id, opts());
  assert.equal(o.ok, false); assert.match(receipt(o), /FAILED: after the release: /);
  K.write(R.d, { 'b-ok': '' }); const o2 = after(s, id, opts());
  assert.equal(o2.ok, true);
  assert.equal(readFileSync(join(R.d, 'a.count'), 'utf8'), '1'); assert.equal(readFileSync(join(R.d, 'b.count'), 'utf8'), '2');
});

// Reason: a publish that waits on the owner's approval of a protected environment has not failed: its checks say so,
// with its link, and no FAILED receipt is written; with no run waiting, a failed check is a failure.
test("checks that fail while the publish waits for the owner's approval say so, with its link, and write no FAILED receipt", () => {
  const { s, id } = released({ after: [{ what: 'served', run: 'exit 1' }] });
  const o = after(s, id, opts({ waitingRuns: () => [['publish', 'https://github.com/o/r/actions/runs/1']] }));
  assert.equal(o.waiting, true); assert.equal(o.receipt, undefined); assert.equal(s.get('req', id).receipt, undefined);
  assert.match(o.state, /waits for the owner's approval of a protected environment: https:\/\/github\.com\/o\/r\/actions\/runs\/1/);
  const o2 = after(s, id, opts({ waitingRuns: () => [] }));
  assert.equal(o2.ok, false); assert.match(receipt(o2), /TAGGED, and a check after release FAILED/);
});

// Reason: a tagged request a newer tagged version overtook gets one receipt that says so, and its checks are not run.
test('a tagged request a newer version overtook gets one receipt that says so; its checks after release are not run', () => {
  const { s, id } = released({ after: [{ what: 'never', run: 'exit 1' }] });
  const r = s.get('req', id); const n = s.reserve('req'); s.put('req', n, { ...r, id: n, version: '1.3.0', tag: 'v1.3.0', tagged: Date.now() / 1000 });
  const o = after(s, id, opts()); const t = readFileSync(o.receipt, 'utf8');
  assert.match(o.receipt, /-replaced\.md$/); assert.match(t, new RegExp(`replaced by 1\\.3\\.0 \\(release request ${n}\\)`)); assert.match(t, /were not run/);
  assert.equal(after(s, id, opts()).receipt, o.receipt);
});

// Reason: again publishes the same tag for a fault outside the repository: only after the checks after release have
// run and failed, on a yes that still holds (a new one is the owner's); the repository's command runs once, written
// down with the yes it ran on; then the checks pass and the receipt names the second publish.
test('again: not before an after-check, not on an aged yes; with the owner\'s new yes the command runs once and is kept', () => {
  const { R, s, id } = released({ again: K.js("require('fs').appendFileSync('again-ran', 'x')"), after: [{ what: 'served', run: FLAG('served') }] });
  assert.throws(() => again(s, id, opts()), /no checks after release yet/);
  after(s, id, opts());
  const x = s.get('req', id); x.approved.at -= 30 * 3600; s.put('req', id, x);
  assert.throws(() => again(s, id, opts()), /the owner gives it again/); assert.ok(!existsSync(join(R.d, 'again-ran')));
  assert.throws(() => approve(s, id, 'again', opts({ env: K.inSession })), /does not write the owner's yes/);
  approve(s, id, 'the form is fixed, run it again', opts());
  const o = again(s, id, opts()); const r = s.get('req', id);
  assert.equal(o.ok, true); assert.equal(readFileSync(join(R.d, 'again-ran'), 'utf8'), 'x');
  assert.equal(r.again[0].yes, 'the form is fixed, run it again'); assert.equal(r.yeses[0].said, 'yes, this one');
  K.write(R.d, { served: '' }); const o2 = after(s, id, opts());
  assert.equal(o2.ok, true); assert.match(receipt(o2), /publish run again/);
});

// Reason: withdraw takes back the tag of a release that could not publish (a fault in the repository): the owner's own
// act, gone here and on the remote, with their reason kept, and the version may be asked for again; a released
// version's tag stays.
test('withdraw: a session cannot without the owner\'s word; the owner\'s takes the tag back here and there; a released one stays', async () => {
  const { R, s, id } = released({ after: [{ what: 'served', run: 'exit 1' }] });
  after(s, id, opts());
  assert.throws(() => withdraw(s, id, '', opts({ env: K.inSession })), /owner's own act/);
  // the refusal offers the two ways to withdraw, and never `release ask`, whose choice is a yes to the release
  const how = (wired) => { try { withdraw(s, id, '', opts({ env: K.inSession, settings: K.settings(wired) })); } catch (e) { return e.message.split("owner's own act: ")[1]; } return 'not refused'; };
  const inTerminal = `in a terminal of your own: \`sawbuck release withdraw ${id} --said "..."\``;
  assert.equal(how(true), `in the chat with Claude, not in a terminal, as a message of its own: \`withdraw ${id} ${s.get('req', id).commit.slice(0, 4)}: <why>\`; or ${inTerminal}`);
  assert.equal(how(false), inTerminal);
  const tr = K.transcript(); const r0 = s.get('req', id); const line = `withdraw ${id} ${r0.commit.slice(0, 4)}: the workflow is wrong`;
  tr.user(line); await hook(s, JSON.stringify({ prompt: line, session_id: tr.session, transcript_path: tr.path }), opts({ waitMs: 0 }));
  withdraw(s, id, '', opts({ env: K.inSession }));
  assert.ok(!R.remoteTags().includes('v1.2.3')); assert.equal(R.g('tag', '-l', 'v1.2.3'), '');
  assert.equal(s.get('req', id).withdrawn.said, 'the workflow is wrong');
  const again2 = request(R.d, { store: s, ...opts() });
  assert.equal(again2.ok, true, JSON.stringify(again2.steps));
  const { R: R3, s: s3, id: id3 } = released({ after: [] });
  after(s3, id3, opts());
  assert.throws(() => withdraw(s3, id3, 'oops', opts()), /its tag stays/);
  assert.match(R3.remoteTags(), /v1\.2\.3/);
});

// A stand-in gh: `run list` prints what gh-list.json holds and `run view` what gh-log.txt holds (exit 1 when the file is
// not there); every call is kept.
const GH = join(K.T, 'gh.mjs'); const GHLIST = join(K.T, 'gh-list.json'); const GHLOG = join(K.T, 'gh-log.txt'); const GHSAID = join(K.T, 'gh-said');
writeFileSync(GH, `import { readFileSync, appendFileSync, existsSync } from 'node:fs';
const a = process.argv.slice(2); appendFileSync(${JSON.stringify(GHSAID)}, a.join(' ') + '\\n');
const f = a.includes('list') ? ${JSON.stringify(GHLIST)} : ${JSON.stringify(GHLOG)};
if (!existsSync(f)) process.exit(1);
process.stdout.write(readFileSync(f, 'utf8'));
`);
const gh = [process.execPath, GH];
const unserved = () => released({ after: [{ what: 'the registry serves {version}', run: FLAG('served-{version}') }] });

// Reason: a publish that waits for the owner's approval of a protected environment has not failed, whoever calls after:
// with no hook passed, GitHub is asked through gh (promptwheel 0.8.23, 2026-12-06: a FAILED receipt while it waited).
test('with no hook passed, gh is asked for runs that wait on a protected environment: waiting, no FAILED receipt', () => {
  const { s, id } = unserved();
  writeFileSync(GHLIST, JSON.stringify([{ status: 'completed', workflowName: 'ci', url: 'u0' }, { status: 'waiting', workflowName: 'publish', url: 'https://example.invalid/runs/1' }]));
  const o = after(s, id, opts({ gh }));
  assert.equal(o.waiting, true); assert.equal(o.ok, false); assert.equal(o.receipt, undefined); assert.equal(s.get('req', id).receipt, undefined);
  assert.deepEqual(s.get('req', id).waiting.map((w) => [w.workflow, w.url]), [['publish', 'https://example.invalid/runs/1']]);
  assert.match(o.state, /waits for the owner's approval of a protected environment/);
  assert.match(readFileSync(GHSAID, 'utf8'), /^run list --branch v1\.2\.3 --json status,workflowName,url --limit 20$/m);
  writeFileSync(GHLIST, '[]');   // no run waits any more: the failed check is a failure, said in a receipt
  const o2 = after(s, id, opts({ gh })); assert.equal(o2.waiting, undefined); assert.match(receipt(o2), /TAGGED, and a check after release FAILED/);
});

// Reason: no gh, a gh that fails, or an answer that is not JSON is no waiting run: the failure is said as before.
test('a gh that cannot answer is no waiting run: the failed check is a failure', () => {
  for (const list of [null, 'not json']) {
    const { s, id } = unserved(); rmSync(GHLIST, { force: true }); if (list) writeFileSync(GHLIST, list);
    const o = after(s, id, opts({ gh })); assert.equal(o.waiting, undefined); assert.match(receipt(o), /FAILED/);
  }
  const { s, id } = unserved(); assert.match(receipt(after(s, id, opts({ gh: join(K.T, 'no-such-gh') }))), /FAILED/);
});

// Reason: when npm itself refused the publish workflow, the receipt says so in npm's words and names the owner's step
// (ctxtree 0.2.13 and promptwheel 0.8.23, 2026-12-07: the trusted publisher was never set, or had lapsed unused).
test("npm refused the publish workflow: its words are in the receipt, with the owner's step and again; another failure adds nothing", () => {
  const { s, id } = unserved();
  writeFileSync(GHLIST, JSON.stringify([{ databaseId: 7, conclusion: 'success', status: 'completed' }, { databaseId: 9, conclusion: 'failure', status: 'completed' }, { databaseId: 11, conclusion: 'failure', status: 'completed' }]));
  writeFileSync(GHLOG, 'publish\tnpm publish\tnpm error code E403\npublish\tnpm publish\tnpm error OIDC permission denied: the trusted publisher does not allow this workflow\nmore\n');
  const t = receipt(after(s, id, opts({ gh })));
  assert.match(t, /## npm refused the workflow/); assert.match(t, /npm said: `OIDC permission denied: the trusted publisher does not allow this workflow`/);
  assert.match(t, /sawbuck release trust /); assert.match(t, new RegExp(`sawbuck release again ${id}`));
  assert.match(readFileSync(GHSAID, 'utf8'), /^run view 9 --log-failed$/m); assert.doesNotMatch(readFileSync(GHSAID, 'utf8'), /^run view 11 /m);
  const b = unserved(); writeFileSync(GHLOG, 'build\tnpm test\t3 tests failed\n');
  assert.doesNotMatch(receipt(after(b.s, b.id, opts({ gh }))), /npm refused/);
  const c = unserved(); writeFileSync(GHLOG, 'publish\tnpm publish\tnpm error code E401\nnpm error E401 Unable to authenticate, your authentication token seems to be invalid.\n');
  assert.match(receipt(after(c.s, c.id, opts({ gh }))), /npm said: `E401 Unable to authenticate, your authentication token seems to be invalid\.`/);
});

// Reason (the second read of 0.4.0): an after-check got only SAWBUCK_RELEASE_REPO, though the lane's own name for the
// repository is RL_REPO, as the release command gets both.
test('an after-check gets the repository as RL_REPO too, as the Python lane gives it', () => {
  const flag = K.js("process.exit(require('fs').existsSync(require('path').join(process.env.RL_REPO || '/nowhere', 'release.json')) ? 0 : 1)");
  const { s, id } = released({ after: [{ what: 'RL_REPO is the repository', run: flag }] });
  const o = after(s, id, opts()); assert.equal(o.ok, true, receipt(o));
});
