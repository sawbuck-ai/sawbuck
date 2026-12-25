// automerge.mjs: a pause takes auto-merge off in the repositories the owner listed, and puts it back when it ends,
// against a stand-in gh that keeps one repository's setting and pull requests. In node:test.
//   node --test test/release/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { kit } from './testkit.mjs';
import { pauseCommand, release } from '../../release/lane.mjs';
import { listed } from '../../release/automerge.mjs';
import { held, heldElsewhere } from '../../release/state.mjs';

const K = kit('automerge');
const two = (x) => String(x).padStart(2, '0');
const at = (secs) => { const d = new Date(Date.now() + secs * 1000); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };

// A stand-in gh for one GitHub: {repos: {slug: {allow, ignore, refuseOn, prs: [{number, auto, open}]}}} in gh.json.
// `ignore` answers that many setting changes without applying them (C127); every call is kept in gh-said.
const GH = join(K.T, 'gh.mjs'); const STATE = join(K.T, 'gh.json'); const SAID = join(K.T, 'gh-said');
const LANE = join(K.HOME, '.local', 'state', 'release-lane');   // `pauseAt`: the release lane's pause begins during that step
writeFileSync(GH, `import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
const a = process.argv.slice(2); appendFileSync(${JSON.stringify(SAID)}, a.join(' ') + '\\n');
const st = JSON.parse(readFileSync(${JSON.stringify(STATE)}, 'utf8')); const save = () => writeFileSync(${JSON.stringify(STATE)}, JSON.stringify(st));
const begins = (r, step) => { if (r.pauseAt === step) { mkdirSync(${JSON.stringify(LANE)}, { recursive: true }); writeFileSync(${JSON.stringify(join(LANE, 'paused.json'))}, JSON.stringify({ until: Date.now() / 1000 + 3600, said: 'began meanwhile' })); } };
const R = (s) => st.repos[s] ?? (process.stderr.write('HTTP 404: Not Found\\n'), process.exit(1));
if (a[0] === 'api' && a[1] === '--method') {
  const r = R(a[3].replace('repos/', '')); const on = a[5] === 'allow_auto_merge=true';
  if (on && r.refuseOn) { process.stderr.write('HTTP 403: refused\\n'); process.exit(1); }
  // A restore sent earlier arrives after the first cancellation.
  if (!on && r.deferred) {
    const p = r.prs.find((x) => x.number === r.deferred.number);
    p.auto = r.deferred.method; delete r.deferred;
    if (r.readback === 'unavailable') r.failList = true;
    if (r.readback === 'new head') p.head = 'b'.repeat(40);
    if (r.readback === 'different method') p.auto = 'SQUASH';
    if (r.readback === 'closed') p.open = false;
  }
  if (r.ignore > 0) r.ignore--; else r.allow = on; save(); if (on) begins(r, 'setting'); console.log(JSON.stringify({ allow_auto_merge: r.allow }));
} else if (a[0] === 'api') { console.log(JSON.stringify({ allow_auto_merge: R(a[1].replace('repos/', '')).allow })); }
else if (a[0] === 'pr' && a[1] === 'list') {
  const r = R(a[a.indexOf('-R') + 1]);
  if (r.failList) process.exit(1); if (!r.allow) begins(r, 'list');
  console.log(JSON.stringify(r.prs.filter((p) => p.open).map((p) => ({ number: p.number, headRefOid: a.includes('--json') && a[a.indexOf('--json') + 1].includes('headRefOid') ? p.head || 'a'.repeat(40) : undefined, autoMergeRequest: p.auto ? { mergeMethod: p.auto } : null }))));
} else if (a[0] === 'pr' && a[1] === 'merge') {
  const r = R(a[a.indexOf('-R') + 1]); const p = r.prs.find((x) => x.number === Number(a[2]));
  if (a.includes('--disable-auto') && r.refuseUndo === p.number) process.exit(1);
  if (a.includes('--disable-auto')) p.auto = null;
  else if (!r.allow) { process.stderr.write('Auto merge is not allowed for this repository\\n'); process.exit(1); }
  else p.auto = a.includes('--squash') ? 'SQUASH' : a.includes('--rebase') ? 'REBASE' : 'MERGE';
  if (a.includes('--auto') && r.deferReply === p.number) {
    r.deferred = { number: p.number, method: p.auto };
    p.auto = null; save(); begins(r, 'merge'); process.exit(1);
  }
  save(); if (a.includes('--auto') && (!r.pauseNumber || r.pauseNumber === p.number)) begins(r, 'merge');
  if (a.includes('--auto') && r.loseReply === p.number) process.exit(1);
} else process.exit(2);
`);
const github = (repos) => { writeFileSync(STATE, JSON.stringify({ repos })); if (existsSync(SAID)) rmSync(SAID); };
const now = () => JSON.parse(readFileSync(STATE, 'utf8')).repos;
const calls = () => (existsSync(SAID) ? readFileSync(SAID, 'utf8').trim().split('\n') : []);
const A = 'o/tool';
const repoA = (x = {}) => ({ allow: true, ignore: 0, prs: [{ number: 1, auto: 'MERGE', open: true }, { number: 2, auto: 'SQUASH', open: true }, { number: 3, auto: null, open: true }], ...x });

async function run(fn, args, s, env = K.ENV) {
  const lines = []; const code = await fn(args, { env, store: s, gh: [process.execPath, GH], settleMs: 0, out: (l) => lines.push(l), err: (l) => lines.push(l) });
  return { code, said: lines.join('\n') };
}

// Reason: the live test of 2026-12-18 on C127's repository: a pull request queued for auto-merge still merged with the
// setting off. So a pause takes each one out of the queue first, keeping its merge method, then turns the setting off;
// its end turns the setting on first (GitHub refuses to queue while it is off), then queues them again as they were.
test('a pause takes queued pull requests out of auto-merge and turns it off; its end puts both back, in that order', async () => {
  const s = K.store(); github({ [A]: repoA() });
  await run(pauseCommand, ['merges', 'add', A], s);
  const p = await run(pauseCommand, ['until', at(7200), '--said', 'not before 3pm'], s, K.inSession);
  assert.equal(p.code, 0); assert.match(p.said, /o\/tool: auto-merge is off until the pause ends; #1, #2 taken out of auto-merge, to go back in when it ends/);
  let r = now()[A]; assert.equal(r.allow, false); assert.deepEqual(r.prs.map((x) => x.auto), [null, null, null]);
  const c = calls(); assert.ok(c.findIndex((l) => l.includes('--disable-auto')) < c.findIndex((l) => l.includes('--method PATCH')), c.join('\n'));
  github({ [A]: { ...now()[A] } });
  const o = await run(pauseCommand, ['off'], s);
  assert.match(o.said, /o\/tool: auto-merge is back on; #1, #2 put back in auto-merge/);
  r = now()[A]; assert.equal(r.allow, true); assert.deepEqual(r.prs.map((x) => x.auto), ['MERGE', 'SQUASH', null]);
  const d = calls(); assert.ok(d.findIndex((l) => l.includes('allow_auto_merge=true')) < d.findIndex((l) => l.includes('--auto')), d.join('\n'));
  assert.deepEqual(listed(s).off, {});
});

// Reason: C127, and twice in the live test: GitHub answered the setting's change without applying it.
test('a setting change GitHub answers and does not apply is read back and tried again', async () => {
  const s = K.store(); github({ [A]: repoA({ ignore: 1 }) });
  await run(pauseCommand, ['merges', 'add', A], s);
  const p = await run(pauseCommand, ['until', at(7200), '--said', 'until 3pm'], s);
  assert.equal(now()[A].allow, false); assert.doesNotMatch(p.said, /could not/);
  assert.equal(calls().filter((l) => l.includes('--method PATCH')).length, 2);
  github({ [A]: { ...now()[A], ignore: 3 } });
  const o = await run(pauseCommand, ['off'], s);
  assert.match(o.said, /could not be turned back on \(GitHub answered, and kept it as it was\)/);
});

// Reason: nothing runs when a pause runs out on its own; the next release or pause command, the prompt hook included,
// puts auto-merge back. Its lines join the hook's one JSON answer, so the hook still prints only JSON.
test('a pause that ran out is caught up at the next command, the prompt hook included', async () => {
  const s = K.store(); github({ [A]: repoA() });
  await run(pauseCommand, ['merges', 'add', A], s);
  await run(pauseCommand, ['until', at(7200), '--said', 'until 3pm'], s);
  const still = await run(release, ['status'], s); assert.doesNotMatch(still.said, /back on/); assert.equal(now()[A].allow, false);
  s.put('hold', 0, { ...s.get('hold', 0), until: Date.now() / 1000 - 60 }); assert.equal(held(s), null);
  const h = await run(release, ['hook'], s);
  const j = JSON.parse(h.said); assert.match(j.systemMessage, /^sawbuck pause: o\/tool: auto-merge is back on; #1, #2 put back in auto-merge/);
  assert.equal(now()[A].allow, true);
  github({ [A]: { ...now()[A] } }); await run(release, ['status'], s); assert.deepEqual(calls(), [], 'nothing left to put back, so gh is not asked');
});

// Reason: a pause touches only the repositories the owner listed; one that closed meanwhile is not queued again; one
// GitHub will not turn back on stays to be put back, and the next command tries again.
test('unlisted repositories are never touched; a closed pull request stays closed; a refused turn-on is tried again', async () => {
  const s = K.store(); github({ [A]: repoA(), 'o/other': repoA() });
  await run(pauseCommand, ['merges', 'add', A], s);
  await run(pauseCommand, ['until', at(7200), '--said', 'until 3pm'], s);
  assert.ok(!calls().some((l) => l.includes('o/other'))); assert.equal(now()['o/other'].allow, true);
  const r = now()[A]; r.prs[0].open = false; r.refuseOn = true; github({ ...now(), [A]: r });
  const o = await run(pauseCommand, ['off'], s);
  assert.match(o.said, /could not be turned back on \(HTTP 403: refused\): the next sawbuck command tries again/);
  assert.ok(listed(s).off[A]);
  github({ ...now(), [A]: { ...now()[A], refuseOn: false } });
  const n = await run(pauseCommand, [], s);
  assert.match(n.said, /o\/tool: auto-merge is back on; #2 put back in auto-merge/); assert.equal(now()[A].prs[0].auto, null);
});

test('pause merges lists, adds and drops; it takes only OWNER/REPO', async () => {
  const s = K.store(); github({});
  assert.match((await run(pauseCommand, ['merges'], s)).said, /leaves auto-merge alone everywhere/);
  assert.equal((await run(pauseCommand, ['merges', 'add', 'not a repo'], s)).code, 1);
  await run(pauseCommand, ['merges', 'add', A], s);
  assert.match((await run(pauseCommand, ['merges'], s)).said, /until it ends: o\/tool/);
  assert.match((await run(pauseCommand, ['merges', 'drop', A], s)).said, /no longer touches o\/tool/);
  assert.equal((await run(pauseCommand, ['merges', 'drop'], s)).code, 64);
});

test('the framework pause holds back restoration after a local off and after expiry, even from the prompt hook', async () => {
  const dir = join(K.HOME, '.local', 'state', 'release-lane'); mkdirSync(dir, { recursive: true });
  const file = join(dir, 'paused.json');
  for (const manual of [true, false]) {
    const s = K.store(); github({ [A]: repoA() });
    await run(pauseCommand, ['merges', 'add', A], s);
    await run(pauseCommand, ['until', at(7200), '--said', 'local'], s);
    writeFileSync(file, JSON.stringify({ until: Date.now() / 1000 + 3600, said: 'framework' }));
    try {
      if (manual) await run(pauseCommand, ['off'], s);
      else { s.put('hold', 0, {}); await run(release, ['hook'], s); }
      assert.equal(now()[A].allow, false); assert.ok(listed(s).off[A]);
      assert.ok(!calls().some((l) => l.includes('--auto')));
    } finally { rmSync(file, { force: true }); }
    await run(pauseCommand, [], s);
    assert.equal(now()[A].allow, true);
  }
});

test('the standing pause uses Pacific weekdays, including summer, with a lift for one window', () => {
  const dir = join(K.HOME, '.local', 'state', 'release-lane'); mkdirSync(dir, { recursive: true });
  const f = join(dir, 'paused.json');
  const rule = { days: '01234', zone: 'America/Los_Angeles', from: '07:00', to: '15:00' };
  const check = (when, extra = {}) => {
    writeFileSync(f, JSON.stringify({ standing: { ...rule, ...extra } }));
    return heldElsewhere(K.ENV, Date.parse(when) / 1000);
  };
  try {
    assert.equal(check('2026-12-18T14:59:59Z'), null);
    assert.match(check('2026-12-18T15:00Z'), /standing rule/);
    assert.equal(check('2026-12-18T23:00Z'), null);
    assert.equal(check('2026-12-19T18:00Z'), null);
    assert.match(check('2026-07-20T14:00Z'), /standing rule/);
    assert.equal(check('2026-07-20T14:00Z', { off_until: Date.parse('2026-07-20T22:00Z') / 1000 }), null);
    assert.match(check('2026-07-20T14:00Z', { zone: 'invalid' }), /cannot be read/);
  } finally { rmSync(f, { force: true }); }
});

test('renewing a pause never requeues first, and a repository already off stays off', async () => {
  for (const allow of [true, false]) {
    const s = K.store(); github({ [A]: repoA({ allow }) });
    await run(pauseCommand, ['merges', 'add', A], s);
    await run(pauseCommand, ['until', at(7200), '--said', 'local'], s);
    s.put('hold', 0, {});
    await run(pauseCommand, ['until', at(7200), '--said', 'renewed'], s);
    assert.ok(!calls().some((l) => l.includes('--auto') || l.includes('allow_auto_merge=true')));
    await run(pauseCommand, ['off'], s);
    assert.equal(now()[A].allow, allow);
    if (!allow) assert.ok(!calls().some((l) => l.includes('--auto') || l.includes('allow_auto_merge=true')));
  }
});

test('a failed read waits, a changed head needs review, and the unchanged one is queued at its exact commit', async () => {
  const s = K.store(); github({ [A]: repoA() });
  await run(pauseCommand, ['merges', 'add', A], s);
  await run(pauseCommand, ['until', at(7200), '--said', 'local'], s);
  const r = now()[A]; r.prs[0].head = 'b'.repeat(40); github({ [A]: { ...r, failList: true } });
  await run(pauseCommand, ['off'], s);
  assert.equal(now()[A].allow, false); assert.ok(listed(s).off[A]);
  github({ [A]: r });
  const o = await run(pauseCommand, [], s);
  assert.match(o.said, /#1 changed/);
  assert.deepEqual(now()[A].prs.map((p) => p.auto), [null, 'SQUASH', null]);
  assert.ok(calls().some((l) => l.includes('--auto --squash --match-head-commit ' + 'a'.repeat(40))));
  assert.deepEqual(listed(s).off, {});
});

// GitHub can queue a pull request and then lose the reply. The repository
// setting alone does not remove it from the queue.
test('a pause cancels a queued restore even when its reply was lost', async () => {
  const s = K.store(); const file = join(LANE, 'paused.json'); github({ [A]: repoA() });
  await run(pauseCommand, ['merges', 'add', A], s);
  await run(pauseCommand, ['until', at(7200), '--said', 'local'], s);
  const kept = listed(s).off;
  github({ [A]: { ...now()[A], pauseAt: 'merge', loseReply: 1 } });
  try {
    await run(pauseCommand, ['off'], s);
    assert.equal(now()[A].allow, false);
    assert.deepEqual(now()[A].prs.map((p) => p.auto), [null, null, null]);
    assert.equal(calls().filter((l) => l.includes('--auto')).length, 1);
    assert.deepEqual(listed(s).off, kept);
  } finally { rmSync(file, { force: true }); }
  github({ [A]: { ...now()[A], pauseAt: undefined, loseReply: undefined } });
  await run(release, ['hook'], s);
  assert.deepEqual(now()[A].prs.map((p) => p.auto), ['MERGE', 'SQUASH', null]);
  assert.deepEqual(listed(s).off, {});
});

test('a later pause reports any earlier uncertain restore that could not be cancelled', async () => {
  const s = K.store(); const file = join(LANE, 'paused.json'); github({ [A]: repoA() });
  await run(pauseCommand, ['merges', 'add', A], s);
  await run(pauseCommand, ['until', at(7200), '--said', 'local'], s);
  const kept = listed(s).off;
  github({ [A]: { ...now()[A], pauseAt: 'merge', pauseNumber: 2, loseReply: 1, refuseUndo: 1 } });
  try {
    const result = await run(pauseCommand, ['off'], s);
    assert.match(result.said, /could not confirm removal of #1 from auto-merge/);
    assert.deepEqual(now()[A].prs.map((p) => p.auto), ['MERGE', null, null]);
    assert.equal(calls().filter((l) => l.includes('--disable-auto')).length, 2);
    assert.deepEqual(listed(s).off, kept);
  } finally { rmSync(file, { force: true }); }
});

for (const readback of ['same request', 'unavailable', 'new head', 'different method', 'closed']) {
  test('a lost reply can arrive after the first cancellation, readback ' + readback, async () => {
    const s = K.store(); const file = join(LANE, 'paused.json'); github({ [A]: repoA() });
    await run(pauseCommand, ['merges', 'add', A], s);
    await run(pauseCommand, ['until', at(7200), '--said', 'local'], s);
    const kept = listed(s).off;
    github({ [A]: { ...now()[A], pauseAt: 'merge', deferReply: 1, readback } });
    try {
      const result = await run(pauseCommand, ['off'], s);
      assert.equal(now()[A].allow, false);
      assert.equal(calls().filter((l) => l.includes('--auto')).length, 1);
      if (readback !== 'same request') {
        assert.match(result.said, /could not confirm removal of #1 from auto-merge/);
        assert.equal(calls().filter((l) => l.includes('--disable-auto')).length, 1);
      } else {
        assert.deepEqual(now()[A].prs.map((p) => p.auto), [null, null, null]);
        assert.equal(calls().filter((l) => l.includes('--disable-auto')).length, 2);
      }
      assert.deepEqual(listed(s).off, kept);
    } finally { rmSync(file, { force: true }); }
  });
}

test('without a new pause an uncertain restore asks for a check before another attempt', async () => {
  const s = K.store(); github({ [A]: repoA() });
  await run(pauseCommand, ['merges', 'add', A], s);
  await run(pauseCommand, ['until', at(7200), '--said', 'local'], s);
  github({ [A]: { ...now()[A], loseReply: 1 } });
  const result = await run(pauseCommand, ['off'], s);
  assert.match(result.said, /could not confirm auto-merge for #1: check GitHub, and if it isn't queued, put it back yourself \(gh pr merge --auto\)/);
  assert.equal(now()[A].prs[0].auto, 'MERGE');
  assert.equal(calls().filter((l) => l.includes('--disable-auto')).length, 0);
});

// Reason: a review of 0.4.6 (2026-12-21) began a pause inside the setting's change: the pull request was queued again
// all the same, and the record of what to put back was gone.
for (const step of ['list', 'setting', 'merge']) {
  test(`a pause that begins while auto-merge is being put back (${step}) leaves it off, the record kept, and its end puts it back`, async () => {
    const s = K.store(); const file = join(LANE, 'paused.json'); github({ [A]: repoA() });
    await run(pauseCommand, ['merges', 'add', A], s);
    await run(pauseCommand, ['until', at(7200), '--said', 'local'], s);
    const kept = listed(s).off; github({ [A]: { ...now()[A], pauseAt: step } });
    try {
      const o = await run(pauseCommand, ['off'], s);
      assert.match(o.said, step === 'list' ? /auto-merge stays off/ : /a pause began while auto-merge was being put back: it is off again/);
      assert.equal(now()[A].allow, false); assert.deepEqual(now()[A].prs.map((p) => p.auto), [null, null, null]);
      assert.equal(calls().filter((l) => l.includes('--auto')).length, step === 'merge' ? 1 : 0, calls().join('\n'));
      assert.deepEqual(listed(s).off, kept);
    } finally { rmSync(file, { force: true }); }
    github({ [A]: { ...now()[A], pauseAt: undefined } });
    await run(release, ['hook'], s);
    assert.equal(now()[A].allow, true); assert.deepEqual(now()[A].prs.map((p) => p.auto), ['MERGE', 'SQUASH', null]);
    assert.deepEqual(listed(s).off, {});
  });
}
