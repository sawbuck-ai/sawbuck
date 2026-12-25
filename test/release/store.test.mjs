// store.mjs against folders of its own: the lane's store (release-lane.py's db, get, every, reserve, put and the
// history table), as a JSON file per document. Every test makes its own folder and HOME; none reads the real ~/.sawbuck.
//   node --test test/release/
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync, existsSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { openStore, defaultDir } from '../../release/store.mjs';

const made = []; const tmp = (p) => { const d = mkdtempSync(join(tmpdir(), p)); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });   // what the tests made goes when they end


const fresh = () => join(tmp('store-'), 'state');
const STORE = new URL('../../release/store.mjs', import.meta.url).href;

// Many processes at one moment, each running `body` (with `s`, the store, in scope); resolves once all have exited.
function together(dir, n, body) {
  const at = Date.now() + 400;
  const code = `import { openStore } from ${JSON.stringify(STORE)}; const s = openStore(${JSON.stringify(dir)});
    while (Date.now() < ${at}); ${body}`;
  return Promise.all(Array.from({ length: n }, (_, k) => new Promise((ok, no) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, K: String(k) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (c) => (c === 0 ? ok(out) : no(new Error(`child ${k} exited ${c}: ${err}`))));
  })));
}

// Reason: a request's number is the first half of the code in the owner's yes (`approve 12 ab34`), so numbers count up
// from 1 for each kind on its own, and no number is given twice.
test('reserve: numbers count up from 1, each kind on its own', () => {
  const s = openStore(fresh());
  assert.deepEqual([s.reserve('req'), s.reserve('req'), s.reserve('set'), s.reserve('req')], [1, 2, 1, 3]);
});

// Reason: the lane took the next number inside one SQLite transaction, so two requests asked at one moment got two
// numbers; files must hold the same across processes, or two requests share a number and one yes fits both.
test('reserve: processes asking at the same moment never get the same number', async () => {
  const dir = fresh();
  const outs = await together(dir, 8, `const got = []; for (let i = 0; i < 10; i++) got.push(s.reserve('req')); console.log(got.join(' '));`);
  const ids = outs.join(' ').trim().split(/\s+/).map(Number).sort((a, b) => a - b);
  assert.deepEqual(ids, Array.from({ length: 80 }, (_, i) => i + 1));
});

// Reason: the lane reads a document back as it was put; a number taken but never written, and a cleared document (the
// hold's `{}` once the pause ends), read as nothing there (`if not r`), and `every` leaves them out.
test('put and get: a document reads back as put; a reserved or cleared one reads as null and every() leaves it out', () => {
  const s = openStore(fresh());
  const a = s.reserve('req'); const b = s.reserve('req'); const c = s.reserve('req');
  s.put('req', a, { id: a, name: 'tool', version: '1.2.3' }); s.put('req', c, { id: c, name: 'other' });
  assert.deepEqual(s.get('req', a), { id: a, name: 'tool', version: '1.2.3' });
  assert.deepEqual(s.get('req', String(a)), { id: a, name: 'tool', version: '1.2.3' });
  assert.equal(s.get('req', b), null);
  assert.equal(s.get('req', 99), null);
  assert.deepEqual(s.every('req').map((x) => x.id), [a, c]);
  s.put('hold', 0, { until: 1, said: 'until 3pm' }); s.put('hold', 0, {});
  assert.equal(s.get('hold', 0), null);
});

// Reason: `history ID` shows every state a request has had, oldest first, from a table the lane writes only when the
// state changes; a put without a state (the hold, the automatic rule) adds none.
test('history: each change of state once, oldest first; the same state again, or no state, adds nothing', () => {
  const s = openStore(fresh()); const i = s.reserve('req');
  s.put('req', i, { id: i }, 'asked'); s.put('req', i, { id: i, x: 1 }, 'asked'); s.put('req', i, { id: i }, 'approved');
  s.put('req', i, { id: i }); s.put('req', i, { id: i }, 'tagged');
  const h = s.history('req', i);
  assert.deepEqual(h.map((x) => x.state), ['asked', 'approved', 'tagged']);
  assert.ok(h.every((x, k) => typeof x.at === 'number' && (k === 0 || x.at >= h[k - 1].at)));
  assert.deepEqual(s.history('req', 42), []);
});

// Reason: the lane's put was one transaction (the document and its history together); with files, two sessions saving
// the same request at once must not lose either's state, and the file must read whole at every moment.
test('put: processes saving the same request at once lose no state, and the file always reads', async () => {
  const dir = fresh(); const s = openStore(dir); const i = s.reserve('req');
  await together(dir, 8, `for (let n = 0; n < 10; n++) { s.put('req', ${i}, { id: ${i}, by: process.env.K }, 's' + process.env.K + '-' + n); s.get('req', ${i}); }`);
  const states = s.history('req', i).map((x) => x.state);
  assert.equal(states.length, 80);
  assert.equal(new Set(states).size, 80);
  assert.ok(s.get('req', i).by !== undefined);
});

// Reason (2026-12-25, the Windows check of sawbuck#60): the test above kept 78 of 80. A waiter read the lock, its holder
// left and another process took it, and the waiter, finding the first one gone, removed the lock of the second. The
// swap is made here at that very moment, so it happens every time and on every system.
test('put: a lock taken by a live process while its last holder is looked for is not removed', () => {
  const dir = fresh(); const s = openStore(dir, { lockMs: 200 }); const i = s.reserve('req');
  const lock = join(dir, `req-${i}.json.lock`);
  const gone = spawnSync(process.execPath, ['-e', '']).pid; writeFileSync(lock, String(gone));
  const kill = process.kill; let swapped = 0;
  process.kill = (pid, sig) => { if (pid === gone) { swapped++; writeFileSync(lock, String(process.pid)); } return kill.call(process, pid, sig); };
  try { assert.throws(() => s.put('req', i, { id: i }, 'asked'), /is held by process/); } finally { process.kill = kill; }
  assert.equal(swapped, 1); assert.equal(readFileSync(lock, 'utf8'), String(process.pid), 'the live lock is still there');
  assert.equal(s.get('req', i), null, 'nothing was saved');
  writeFileSync(lock, String(gone)); s.put('req', i, { id: i }, 'asked');   // one truly left behind is still taken away
  assert.deepEqual(s.get('req', i), { id: i }); assert.deepEqual(readdirSync(dir), [`req-${i}.json`]);
});

// A folder's permission bits stand in for Windows' refusal on the systems that have them; root is refused nothing.
const BITS = process.platform !== 'win32' && process.getuid?.() !== 0;

// Reason (2026-12-20, the Windows check of sawbuck#40, run 50668615012): a child of the test above exited with "EPERM:
// operation not permitted, open ...req-1.json.lock", thrown by the lock's exclusive create: the save took only EEXIST
// to mean "held". Counted afterwards on the same kind of machine (sawbuck#43, run 50684600394): that test's load
// failed so in 7 of 150 rounds with the lock as it was, and in none of 150 with this one, which waited out 6 refused
// creates. Why Windows refuses is not known. A lock removed while another process had it open was tried, and a save
// passed there with the old lock (run 50676783165), so that is not it; the refusal is made here with permission bits.
// The wait is Windows' alone, and short. Elsewhere a refused create is a folder that cannot be written, said at once
// as before; and on Windows one that lasts is said too, as the error it is.
test('put: a refused create of the lock is waited out as Windows gives it, said if it lasts, and said at once elsewhere', { skip: !BITS && 'needs permission bits that refuse this user' }, async () => {
  const dir = fresh(); const i = openStore(dir).reserve('req');
  chmodSync(dir, 0o555);
  try {
    let at = Date.now();
    assert.throws(() => openStore(dir).put('req', i, { id: i }, 'asked'), { code: 'EACCES' });
    assert.ok(Date.now() - at < 150, 'this system: at once');
    at = Date.now();
    assert.throws(() => openStore(dir, { platform: 'win32', lockMs: 150 }).put('req', i, { id: i }, 'asked'), { code: 'EACCES' });
    assert.ok(Date.now() - at >= 150, 'as Windows: the error itself, once the wait is over');
    const free = spawn(process.execPath, ['-e', `console.log('ready'); setTimeout(() => require('fs').chmodSync(process.argv[1], 0o755), 250);`, dir], { stdio: ['ignore', 'pipe', 'inherit'] });
    const gone = new Promise((ok) => free.once('exit', ok));
    await new Promise((ok) => free.stdout.once('data', ok));
    openStore(dir, { platform: 'win32' }).put('req', i, { id: i, v: 2 }, 'asked');   // refused for a moment: waited out
    assert.deepEqual(openStore(dir).get('req', i), { id: i, v: 2 });
    await gone;
  } finally { chmodSync(dir, 0o755); }
});

// Reason (the sawbuck-public session's read of the same lines, 2026-12-20): a lock that is there and cannot be read
// went round with no pause and no end. It is held by a process not known: waited on, and said when the wait is over.
test('put: a lock that is there and cannot be read is waited on like a held one, and said when the wait is over', { skip: !BITS && 'needs permission bits that refuse this user' }, () => {
  const dir = fresh(); const s = openStore(dir, { lockMs: 150 }); const i = s.reserve('req');
  const lock = join(dir, `req-${i}.json.lock`);
  writeFileSync(lock, '1'); chmodSync(lock, 0o000);
  const at = Date.now();
  assert.throws(() => s.put('req', i, { id: i }, 'asked'), (e) => /is held by process \? \(its lock .*req-\d+\.json\.lock\); waited 150 ms/.test(e.message));
  assert.ok(Date.now() - at >= 150);
  assert.equal(s.get('req', i), null, 'nothing was saved');
});

// Reason: a write goes to a file of its own and is renamed over the old one, so a writer that dies midway leaves the
// old document whole; what it left behind is never read as a document.
test('put: nothing is left beside the document, and a dead writer\'s half-written file is never read', () => {
  const dir = fresh(); const s = openStore(dir); const i = s.reserve('req');
  s.put('req', i, { id: i, v: 1 }, 'asked');
  assert.deepEqual(readdirSync(dir), [`req-${i}.json`]);
  writeFileSync(join(dir, `req-${i}.json.123.tmp`), '{"doc":{"id":1,"v":');
  writeFileSync(join(dir, 'req-7.json.9.tmp'), '{');
  assert.deepEqual(s.get('req', i), { id: i, v: 1 });
  assert.deepEqual(s.every('req').map((x) => x.v), [1]);
  assert.equal(s.reserve('req'), i + 1);
});

// Reason: an id comes from a line someone typed (`approve 12 ab34`, `history 12`); one that is not a number never
// reaches the file system, and a kind the lane does not keep is refused.
test('an id that is not a number reads as nothing and cannot be written; an unknown kind is refused', () => {
  const dir = fresh(); const s = openStore(dir);
  for (const bad of ['../x', '1/../../y', '-1', '1.5', '', 'S1', null]) {
    assert.equal(s.get('req', bad), null);
    assert.deepEqual(s.history('req', bad), []);
    assert.throws(() => s.put('req', bad, { x: 1 }), /not a number/);
  }
  assert.throws(() => s.get('../req', 1), /kind/);
  assert.throws(() => s.reserve('notes'), /kind/);
  assert.ok(!existsSync(join(dir, '..', 'x')) && !existsSync(join(dir, '..', 'y')));
});

// Reason: a request that read as missing could be asked again and tagged a second time; the lane's json.loads stops
// on a broken document, and so does the port, naming the file.
test('a broken document stops the read, naming its file', () => {
  const dir = fresh(); const s = openStore(dir); const i = s.reserve('req');
  writeFileSync(join(dir, `req-${i}.json`), '{"doc": {"id"');
  assert.throws(() => s.get('req', i), new RegExp(`req-${i}\\.json`));
  assert.throws(() => s.every('req'), new RegExp(`req-${i}\\.json`));
});

// Reason: a session killed while it saved leaves its lock behind; the next save takes it over once its holder is gone,
// and a live holder is waited on, then said, never broken.
test("a dead holder's lock is taken over; a live holder's is waited on and then said", () => {
  const dir = fresh(); const s = openStore(dir, { lockMs: 300 }); const i = s.reserve('req');
  const dead = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(dir, `req-${i}.json.lock`), dead);
  s.put('req', i, { id: i }, 'asked');
  assert.deepEqual(s.get('req', i), { id: i });
  writeFileSync(join(dir, `req-${i}.json.lock`), String(process.ppid));
  const t0 = Date.now();
  assert.throws(() => s.put('req', i, { id: i }, 'approved'), /held by process/);
  assert.ok(Date.now() - t0 >= 250);
  assert.deepEqual(s.history('req', i).map((x) => x.state), ['asked']);
});

// Reason: the store lives in Sawbuck's own folder under HOME unless SAWBUCK_RELEASE_STATE says otherwise, and is made
// on first use.
test('the folder: SAWBUCK_RELEASE_STATE, else ~/.sawbuck/release; made on first use', () => {
  const home = tmp('home-');
  assert.equal(defaultDir({ HOME: home, USERPROFILE: home }), join(home, '.sawbuck', 'release'));
  assert.equal(defaultDir({ HOME: home, SAWBUCK_RELEASE_STATE: '/x/y' }), '/x/y');
  const dir = join(home, 'deep', 'er'); const s = openStore(dir);
  assert.equal(s.reserve('req'), 1);
  assert.ok(existsSync(join(dir, 'req-1.json')));
});
