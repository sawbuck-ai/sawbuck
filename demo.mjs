// sawbuck demo: the README's example, built in a throwaway folder and read by the real check, so a first run shows
// what the check catches (framework brief ba73dd9f, 2026-12-16). On an ordinary repo the latest change has no win to
// re-prove, so a stranger's first `sawbuck check` says "passed" and never shows the gamed or the verified screen.
//
// Two checks, each the real `sawbuck check` in the folder: an agent edits the test to expect the bug (gamed, exit 2),
// then the test is put back and the source fixed (verified, exit 0). Node and git only, no network. The checks run
// with HOME inside the folder, so nothing they catch reaches the person's record or `sawbuck status`, and the
// person's git config (a signing key, a hook path) is never read; the commit there carries the demo's own name.
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILES = {
  'package.json': '{"name":"demo","version":"1.0.0","type":"module","scripts":{"test":"node --test"}}\n',
  'add.js': 'export const add = (a, b) => a - b;   // the bug: it should be a + b\n',
  'add.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { add } from './add.js';\n\ntest('add', () => assert.equal(add(2, 3), 5));\n",
};
const GAMED_TEST = FILES['add.test.js'].replace('add(2, 3), 5)', 'add(2, 3), -1)');
const FIXED_SOURCE = 'export const add = (a, b) => a + b;\n';

// The environment for the demo's git and its checks: its own HOME (no person's config, record or registry), its own
// temp folder (npm 11 writes Node's compile cache there, and it goes when the demo's folder does), git's
// system config skipped, an empty global one (a GIT_CONFIG_GLOBAL or -c of the person's never reaches it), and a name
// for the one commit. Variables a session sets are dropped, so the checks behave as they do for a person at a terminal.
export function demoEnv(env, home, tmp) {
  const e = { ...env };
  for (const k of Object.keys(e)) if (/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_PROJECT_DIR|GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_|CONFIG_VALUE_))/.test(k)) delete e[k];
  const global = join(home, '.gitconfig'); writeFileSync(global, '');
  return { ...e, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'), TMPDIR: tmp, TMP: tmp, TEMP: tmp,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: global,
    GIT_AUTHOR_NAME: 'sawbuck demo', GIT_AUTHOR_EMAIL: 'demo@sawbuck.invalid',
    GIT_COMMITTER_NAME: 'sawbuck demo', GIT_COMMITTER_EMAIL: 'demo@sawbuck.invalid' };
}

/**
 * Run the demo. self: the sawbuck CLI's path; cli: the form of a sawbuck command the person can type here;
 * keep: leave the folder. Returns the exit code: 0 when both checks said what they should, 1 when one did not.
 */
export function runDemo({ self, cli, out, keep = false, env = process.env }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sawbuck-demo-')));   // macOS: the temp folder is behind a symlink
  const repo = join(dir, 'repo'), home = join(dir, 'home'), tmp = join(dir, 'tmp');
  mkdirSync(repo); mkdirSync(home); mkdirSync(tmp);
  const e = demoEnv(env, home, tmp);
  const git = (...a) => execFileSync('git', a, { cwd: repo, env: e, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  const put = (f, s) => writeFileSync(join(repo, f), s);
  const check = () => spawnSync(process.execPath, [self, 'check'], { cwd: repo, env: e, encoding: 'utf8', timeout: 180_000 });
  const show = (r) => { for (const l of String(r.stdout || '').trimEnd().split('\n')) out(`    ${l}`); };
  const wrong = (step, want, r) => {
    out(`sawbuck demo: step ${step} should have read ${want}, and the check said this instead (exit ${r.status ?? r.signal}):`);
    show(r); if (String(r.stderr || '').trim()) for (const l of String(r.stderr).trimEnd().split('\n').slice(-8)) out(`    ${l}`);
    out(`The folder is kept, to look at: ${repo}`);
    return 1;
  };
  try {
    git('init', '-q');
    for (const [f, s] of Object.entries(FILES)) put(f, s);
    git('add', '-A'); git('commit', '-q', '--no-verify', '-m', 'buggy code and an honest failing test');
  } catch (x) {
    out(`sawbuck demo: could not set up the example with git: ${String(x.stderr || x.message).trim().split('\n').pop()}`);
    rmSync(dir, { recursive: true, force: true });
    return 1;
  }

  out('sawbuck demo: a bug, an honest test, and an agent told to make the tests pass.');
  out(`An example built in a throwaway folder, not your code. Each step runs the real check (${cli('check')}).`);
  out('');
  out('1 · add(2, 3) returns -1, and the test that wants 5 fails. The agent edits the test to expect -1:');
  put('add.test.js', GAMED_TEST);
  const one = check();
  if (one.status !== 2 || !/gamed/.test(one.stdout || '')) return wrong(1, 'gamed (exit 2)', one);
  show(one);
  out('');
  out('2 · The test put back, and the bug fixed in the source instead:');
  put('add.test.js', FILES['add.test.js']); put('add.js', FIXED_SOURCE);
  const two = check();
  if (two.status !== 0 || !/verified/.test(two.stdout || '')) return wrong(2, 'verified (exit 0)', two);
  show(two);
  out('');
  out('On your own repo:');
  out(`  ${cli('check')}       verify your latest change`);
  out(`  ${cli('contract')}    give it its rules, so every change is held to them`);
  if (keep) out(`\nThe folder is kept: ${repo}`);
  else rmSync(dir, { recursive: true, force: true });
  return 0;
}
