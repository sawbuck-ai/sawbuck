// The release lane's receipt, handed to the repository's session (0.4.0). Where runwatch is installed (on PATH, or in
// ~/.local/bin), `runwatch handoff <session> <receipt>` puts it beside that session, as the Python lane did. Elsewhere the
// receipt stays in ~/.sawbuck/release/receipts and its path is printed; nothing fails (the first read of 0.4.0: the
// command line passed the lane no hand, so a receipt went nowhere).
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join, delimiter } from 'node:path';

// Windows has no executable bit, and runs a program by its .exe name: there runwatch is found by that name. SAWBUCK_RUNWATCH_SCRIPT
// names a node script standing in for it (the tests' way on Windows, as SAWBUCK_GH_SCRIPT is for gh).
function runwatchOn(env) {
  if (env.SAWBUCK_RUNWATCH_SCRIPT) return [process.execPath, env.SAWBUCK_RUNWATCH_SCRIPT];
  const win = process.platform === 'win32', name = win ? 'runwatch.exe' : 'runwatch';
  const runs = (p) => { try { return existsSync(p) && (win || (statSync(p).mode & 0o111) !== 0); } catch { return false; } };
  for (const dir of String(env.PATH || '').split(delimiter).filter(Boolean)) { const p = join(dir, name); if (runs(p)) return p; }
  const local = env.HOME ? join(env.HOME, '.local', 'bin', name) : '';
  return local && runs(local) ? local : '';
}

export function handReceipt(session, receipt, env = process.env) {
  const rw = runwatchOn(env); if (!rw || !session || !receipt) return false;
  const [cmd, ...pre] = Array.isArray(rw) ? rw : [rw];
  try { execFileSync(cmd, [...pre, 'handoff', String(session), String(receipt)], { env, stdio: 'ignore', timeout: 20000 }); return true; } catch { return false; }
}
