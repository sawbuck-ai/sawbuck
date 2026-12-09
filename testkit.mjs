// testkit.mjs: every test file imports this first. It sits beside the code, not in test/, because node --test runs
// every file in test/ as a test. Each file gets one private folder that holds its temp repos and a
// throwaway HOME, removed when the file is done. Before it, a test that started sawbuck without its own HOME wrote the
// real ~/.sawbuck/registry.json, and one run of the suite left about 330 folders in /tmp.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

// the homes a stray run could reach: the HOME the suite was started with, and the account's own (what sawbuck falls
// back to when a child is started with no HOME at all)
const account = (() => { try { return userInfo().homedir; } catch { return ''; } })();
const wasClean = [...new Set([process.env.HOME, account])].filter((h) => h && !existsSync(join(h, '.sawbuck')));

// By its real path: git names a repo that way, Claude Code feeds a hook that way (proof-bench/live/probe-linked-cwd), and
// a Mac's temp folder is reached through a symlink. Named the linked way, 15 tests failed on the suite's first run on a
// Mac (2026-11-16). The two claims about a symlink make their own.
export const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'sawbuck-test-')));
export const TMP_HOME = join(ROOT, 'home');
mkdirSync(TMP_HOME);
process.env.TMPDIR = ROOT;     // tmpdir() here and in every child this file starts
process.env.HOME = TMP_HOME;   // every child inherits it, unless a test passes a HOME of its own
// Windows: Node's homedir() reads USERPROFILE, not HOME, so a child on Windows would run in the runner's real home (343 of
// 622 tests failed there on 0.2.16). HOMEDRIVE and HOMEPATH go too, for programs that build the home from them.
process.env.USERPROFILE = TMP_HOME;
if (process.platform === 'win32') { process.env.HOMEDRIVE = TMP_HOME.slice(0, 2); process.env.HOMEPATH = TMP_HOME.slice(2); }
// a sawbuck installed on the machine that runs the suite is not part of any test: the look for "another copy first on
// PATH" (copies.mjs) reads this list in place of PATH, and it is empty unless a test names a stand-in. On the
// maintainer's machine a global copy of the last release is always there, and on a CI runner none is.
process.env.SAWBUCK_PATH_LOOK = '';
process.on('exit', () => rmSync(ROOT, { recursive: true, force: true }));

// Windows: a child that never ends held the whole run for nearly two hours with no name (run 5, 2026-12-08), since the
// claims file prints only when it ends and a blocking spawnSync stops any timer in the test itself. There every
// synchronous child gets a limit of ten minutes unless its call sets one: a child that hangs fails its own test with
// ETIMEDOUT, and the run names it. Off Windows nothing changes.
if (process.platform === 'win32') {
  const { createRequire, syncBuiltinESMExports } = await import('node:module');
  const cp = createRequire(import.meta.url)('node:child_process');
  for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
    const real = cp[name];
    cp[name] = function (...a) {
      const i = a.findIndex((x, k) => k > 0 && x && typeof x === 'object' && !Array.isArray(x));
      if (i < 0) a.push({ timeout: 600000 }); else if (a[i].timeout == null) a[i] = { ...a[i], timeout: 600000 };
      return real.apply(this, a);
    };
  }
  syncBuiltinESMExports();
}

// On a clean account (CI, the bare run before a release) a home that had no ~/.sawbuck must still have none.
after(() => { for (const h of wasClean) assert.ok(!existsSync(join(h, '.sawbuck')), `a test wrote ${join(h, '.sawbuck')}: it ran sawbuck without a throwaway HOME`); });
