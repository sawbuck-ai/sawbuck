// Scratch, never for merge: how often a save fails under the store test's own load (8 processes, 10 saves each, one
// request), with master's store (scratch/store.before.mjs) and with the fix (release/store.mjs, sawbuck#42).
// The two take turns, round by round, so both see the same machine at the same time.
//   node scratch/lock-stress.mjs        ROUNDS (150 each), MINUTES (14 in all)
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir, release } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROUNDS = Number(process.env.ROUNDS || 150);
const until = Date.now() + Number(process.env.MINUTES || 14) * 60_000;

// The fix, with two counters and nothing else changed: each refused create it waits on, by code, and each lock that
// was there and not read. A child prints them when it ends.
const fixed = readFileSync('release/store.mjs', 'utf8');
const once = (text, a, b) => { if (text.split(a).length !== 2) throw new Error(`not once in release/store.mjs: ${a}`); return text.replace(a, b); };
let counted = once(fixed, 'refused = refused || Date.now();',
  "refused = refused || Date.now(); { const c = (globalThis.__seen ??= {}); c['create ' + e.code] = (c['create ' + e.code] || 0) + 1; }");
counted = once(counted, 'holder = NaN; age = 0;\n',
  "holder = NaN; age = 0; { const c = (globalThis.__seen ??= {}); c['read ' + e.code] = (c['read ' + e.code] || 0) + 1; }\n");
writeFileSync('scratch/store.after.mjs', counted);

const STORES = { before: pathToFileURL('scratch/store.before.mjs').href, after: pathToFileURL('scratch/store.after.mjs').href };

async function round(url) {
  const top = mkdtempSync(join(tmpdir(), 'stress-')); const dir = join(top, 'state');
  const { openStore } = await import(url);
  const s = openStore(dir); const i = s.reserve('req');
  const at = Date.now() + 400;
  const code = `import { openStore } from ${JSON.stringify(url)}; const s = openStore(${JSON.stringify(dir)});
    while (Date.now() < ${at});
    for (let n = 0; n < 10; n++) { s.put('req', ${i}, { id: ${i}, by: process.env.K }, 's' + process.env.K + '-' + n); s.get('req', ${i}); }
    console.log(JSON.stringify(globalThis.__seen || {}));`;
  const began = Date.now();
  const kids = Array.from({ length: 8 }, (_, k) => new Promise((done) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, K: String(k) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', hung = false;
    const t = setTimeout(() => { hung = true; p.kill(); }, 75_000);
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (c) => { clearTimeout(t); done({ c, out, err, hung }); });
  }));
  const rs = await Promise.all(kids);
  const failed = []; const seen = {};
  for (const r of rs) {
    if (r.hung) { failed.push('never ended (stopped after 75 s)'); continue; }
    if (r.c !== 0) {
      const m = /Error: (E[A-Z]+): [^,]*, (\w+) '([^']*)'/.exec(r.err);
      failed.push(m ? `${m[1]} ${m[2]} ${m[3].replace(/^.*req-\d+\.json/, 'req.json')}` : (r.err.split('\n').find((l) => /Error/.test(l)) || `exit ${r.c}`).slice(0, 160));
      continue;
    }
    try { for (const [k, v] of Object.entries(JSON.parse(r.out.trim().split('\n').pop() || '{}'))) seen[k] = (seen[k] || 0) + v; } catch { /* no line */ }
  }
  let states = -1;
  try { states = new Set(s.history('req', i).map((x) => x.state)).size; } catch (e) { failed.push(`the file did not read: ${e.message.slice(0, 120)}`); }
  rmSync(top, { recursive: true, force: true, maxRetries: 5 });
  return { failed, seen, states, ms: Date.now() - began };
}

console.log(`machine: ${process.platform} ${release()}, node ${process.version}, libuv ${process.versions.uv}`);
if (process.platform === 'win32') {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', '(Get-MpComputerStatus).RealTimeProtectionEnabled'], { encoding: 'utf8', timeout: 30_000 });
  console.log(`antivirus watching files as they are made: ${(r.stdout || '').trim() || `not read (${(r.stderr || r.error?.message || '').trim().split('\n')[0].slice(0, 120)})`}`);
}

const tally = { before: { rounds: 0, failedRounds: 0, lost: 0, why: {}, seen: {}, ms: 0 }, after: { rounds: 0, failedRounds: 0, lost: 0, why: {}, seen: {}, ms: 0 } };
for (let n = 0; n < ROUNDS && Date.now() < until; n++) {
  for (const which of ['before', 'after']) {
    const r = await round(STORES[which]); const t = tally[which];
    t.rounds += 1; t.ms += r.ms;
    if (r.failed.length) { t.failedRounds += 1; console.log(`round ${n + 1} ${which}: ${r.failed.join(' | ')} (states kept ${r.states} of 80, ${r.ms} ms)`); }
    else if (r.states !== 80) { t.lost += 1; console.log(`round ${n + 1} ${which}: no child failed and ${r.states} of 80 states were kept`); }
    for (const w of r.failed) t.why[w] = (t.why[w] || 0) + 1;
    for (const [k, v] of Object.entries(r.seen)) t.seen[k] = (t.seen[k] || 0) + v;
  }
  if ((n + 1) % 25 === 0) console.log(`after ${n + 1} rounds each: before failed ${tally.before.failedRounds}, after failed ${tally.after.failedRounds}`);
}
for (const which of ['before', 'after']) {
  const t = tally[which];
  console.log(`RESULT ${which}: ${t.failedRounds} of ${t.rounds} rounds had a save that failed; ${t.lost} lost a state with no failure; about ${Math.round(t.ms / Math.max(1, t.rounds))} ms a round`);
  console.log(`RESULT ${which} failures: ${JSON.stringify(t.why)}`);
  if (which === 'after') console.log(`RESULT after waited out: ${JSON.stringify(t.seen)}`);
}
