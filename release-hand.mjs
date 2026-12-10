// The release lane's receipt, handed to the repository's session (0.4.0). Where runwatch is installed (on PATH, or in
// ~/.local/bin), `runwatch handoff <session> <receipt>` puts it beside that session, as the Python lane did. Elsewhere the
// receipt stays in ~/.sawbuck/release/receipts and its path is printed; nothing fails (the first read of 0.4.0: the
// command line passed the lane no hand, so a receipt went nowhere).
// Where runwatch reached no session (it exits 3, runwatch #100), or did not answer in its time, that is said, so the
// session running the lane passes it on; a runwatch that does not stop when told is killed (the second read of 0.4.0).
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join, delimiter } from 'node:path';

function runwatchOn(env) {
  const runs = (p) => { try { return existsSync(p) && (statSync(p).mode & 0o111) !== 0; } catch { return false; } };
  for (const dir of String(env.PATH || '').split(delimiter).filter(Boolean)) { const p = join(dir, 'runwatch'); if (runs(p)) return p; }
  const local = env.HOME ? join(env.HOME, '.local', 'bin', 'runwatch') : '';
  return local && runs(local) ? local : '';
}

/** true: handed. false: no runwatch here. A string: runwatch's own words where it reached no session or did not answer. */
export function handReceipt(session, receipt, env = process.env, opts = {}) {
  const rw = runwatchOn(env); if (!rw || !session || !receipt) return false;
  const ms = opts.timeoutMs ?? 60000;
  const r = spawnSync(rw, ['handoff', String(session), String(receipt)], { env, encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error && r.error.code === 'ETIMEDOUT') return `runwatch did not answer in ${Math.round(ms / 1000)} s`;
  if (r.error) return false;
  if (r.status === 0) return true;
  if (r.status === 3) return `${r.stdout || ''}${r.stderr || ''}`.trim().slice(0, 300) || 'runwatch found no session by that name';
  return false;
}

/** The lane's hand: hands the receipt, and says where it reached no session. */
export function handAndSay(session, receipt, env = process.env, out = (l) => process.stdout.write(`${l}\n`), opts = {}) {
  const r = handReceipt(session, receipt, env, opts);
  if (typeof r === 'string') out(`  the receipt reached no session: ${r} (${receipt}): pass it on`);
  return r === true;
}
