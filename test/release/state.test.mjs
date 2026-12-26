// state.mjs: where a request stands (release-lane.py's state_of, superseded_by, vkey, held, how_to_say_yes,
// hook_wired), against stores and settings files of its own, in node:test.
//   node --test test/release/
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../../release/store.mjs';
import { vcmp, supersededBy, held, stateOf, savedState, save, codeOf, hookWired, howToSayYes } from '../../release/state.mjs';

const made = []; const tmp = (p) => { const d = mkdtempSync(join(tmpdir(), p)); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });   // what the tests made goes when they end


const T = tmp('state-');
let n = 0;
const store = () => openStore(join(T, `s${++n}`));
const C = 'abcdef0123456789abcdef0123456789abcdef01';
const req = (s, x) => { const id = s.reserve('req'); const r = { id, name: 'tool', version: '1.0.0', tag: 'v1.0.0', commit: C, ok: true, repo: '/r', ...x }; s.put('req', id, r); return r; };

// Reason: a newer version overtakes an older one only when it is newer as a version: beta10 after beta9, read as
// numbers, a release above its prereleases, 1.10.0 above 1.9.0.
test('versions in order: numbers as numbers, a release above its prereleases, beta9 before beta10', () => {
  const order = ['0.9.9', '1.0.0-beta2', '1.0.0-beta9', '1.0.0-beta10', '1.0.0rc1', '1.0.0', '1.9.0', '1.10.0'];
  for (let i = 1; i < order.length; i++) assert.ok(vcmp(order[i - 1], order[i]) < 0, `${order[i - 1]} < ${order[i]}`);
  assert.equal(vcmp('1.2.3', '1.2.3'), 0);
});

// Reason: one release is not asked twice: a request is overtaken by another of its version that was released (when it
// was never tagged), or by a newer version of its tool that is tagged; a withdrawn one, another tool's, or a request
// that is released itself, is never overtaken.
test('superseded: by its version released elsewhere, or by a newer version tagged; never by a withdrawn one or another tool', () => {
  const s = store();
  const a = req(s, { version: '1.0.0-beta9', tagged: 10 });
  assert.equal(supersededBy(a, s), null);
  req(s, { version: '1.0.0-beta10', tagged: 20, withdrawn: { said: 'x' } }); req(s, { name: 'other', version: '9.0.0', tagged: 30 });
  assert.equal(supersededBy(a, s), null);
  const b = req(s, { version: '1.0.0-beta10', tagged: 40 });
  assert.equal(supersededBy(a, s).id, b.id);
  const c = req(s, { version: '2.0.0' }); const d = req(s, { version: '2.0.0', tagged: 50, after_ok: true });
  assert.equal(supersededBy(c, s).id, d.id);
  assert.equal(supersededBy(d, s), null);
});

// Reason: a pause holds until its time, in the owner's words; once its time has passed, or it is cleared, nothing is held.
test('held: the pause until its time, in the owner words; none once past or cleared', () => {
  const s = store(); const now = Date.now() / 1000;
  assert.equal(held(s, now), null);
  s.put('hold', 0, { until: now + 3600, said: 'not before 3pm', at: now });
  assert.match(held(s, now), /^releases are paused until \d{4}-\d\d-\d\d \d\d:\d\d, in the owner's words "not before 3pm": nothing is tagged or published before then$/);
  assert.equal(held(s, now + 3601), null);
  s.put('hold', 0, {}); assert.equal(held(s, now), null);
});

// Reason: the settings say whether the prompt hook is wired; only then is the line to type in the session offered.
test("with the hook in the owner's settings, a waiting request says the line to type in the session; without it, only the terminal's", () => {
  const settings = join(T, 'settings.json');
  assert.equal(hookWired(join(T, 'none.json')), false);
  writeFileSync(settings, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'npx -y sawbuck release hook' }] }] } }));
  assert.equal(hookWired(settings), true);
  const wired = howToSayYes('4 abcd', 'sawbuck release approve 4 --said "..."', { wired: true });
  // an owner pasted the line into a terminal, where it is no command (2026-12-25): it says where it goes
  assert.match(wired, /^in the chat with Claude, not in a terminal, as a message of its own: `approve 4 abcd: <your words>`;/); assert.match(wired, /sawbuck release ask 4/); assert.match(wired, /in a terminal of your own: `sawbuck release approve 4/);
  assert.equal(howToSayYes('4 abcd', 'T', { wired: false }), 'in a terminal of your own: `T`');
  writeFileSync(settings, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ command: 'sawbuck hook' }] }] } }));
  assert.equal(hookWired(settings), false);
});

// Reason: where a request stands is said in order (withdrawn, replaced, not passed, overtaken, released, tagged,
// approved, waiting), and the history keeps the part before its first colon.
test('where a request stands, in order; the history keeps the part before its first colon', () => {
  const s = store(); const o = { settings: join(T, 'none.json') };
  const r = req(s, {});
  assert.match(stateOf(r, s, o), /^waits for the owner's yes: in a terminal of your own: `sawbuck release approve \d+ --said/);
  assert.equal(savedState(r, s, o), "waits for the owner's yes");
  assert.equal(codeOf(r), `${r.id} abcd`);
  assert.match(stateOf({ ...r, approved: { said: 'ship it' } }, s, o), /^approved \("ship it"\); next: sawbuck release tag \d+$/);
  assert.match(stateOf({ ...r, approved: { said: 'x' }, tagged: 1 }, s, o), /^tagged .*: the publish runs; next: sawbuck release after \d+$/);
  assert.match(stateOf({ ...r, tagged: 1, receipt: '/x.md', after_ok: true }, s, o), /^released: the receipt is \/x\.md$/);
  assert.match(stateOf({ ...r, tagged: 1, receipt: '/x.md' }, s, o), /^TAGGED, and a check after release failed: \/x\.md\. Outside the repository: sawbuck release again \d+\. In it: the owner's sawbuck release withdraw/);
  assert.match(stateOf({ ...r, ok: false }, s, o), /^the checks before release did not pass/);
  assert.match(stateOf({ ...r, withdrawn: { said: 'wrong file' } }, s, o), /^withdrawn \("wrong file"\)/);
  assert.match(stateOf({ ...r, replaced: { by: 9 } }, s, o), /^replaced by request 9/);
  const newer = req(s, { version: '1.1.0', tagged: 5 });
  assert.equal(stateOf({ ...r, tagged: 1 }, s, o), `replaced by 1.1.0 (release request ${newer.id}): a newer version is tagged; v1.0.0 stays where it is; its checks after release are not run, nor is it asked again`);
});

// Reason: save keeps the request and adds its state to the history only when it changes.
test('save: the request kept, its state in the history once per change', () => {
  const s = store(); const o = { settings: join(T, 'none.json') };
  const r = req(s, {}); save(s, r, o); save(s, r, o); save(s, { ...r, approved: { said: 'go' } }, o);
  assert.deepEqual(s.history('req', r.id).map((h) => h.state), ["waits for the owner's yes", 'approved ("go"); next']);
  assert.equal(s.get('req', r.id).approved.said, 'go');
});
