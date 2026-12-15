// The repo's own contract (promptwheel.config.json) counts literal em dashes in its measure em_dashes, with no
// reason taken for a rise. That count runs only in the release lane's request, after a merge: three literal ones
// merged in 0.4.2 failed a request an hour in. This test holds the count at nothing on every pull request's CI.
// It reads the contract's own exclusions and counts what a commit would hold: the files git tracks or would add,
// or, outside a git checkout (an export of a commit), every file there. In code or a fixture, write \u2014.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EM = '\u2014';

const measure = () => {
  const m = JSON.parse(readFileSync(join(ROOT, 'promptwheel.config.json'), 'utf8')).metrics.find(x => x.name === 'em_dashes');
  assert.ok(m, 'the contract has a measure named em_dashes');
  return m;
};

const files = (dirs, names) => {
  const kept = rel => !rel.split(/[\\/]/).slice(0, -1).some(d => dirs.has(d)) && !names.has(rel.split(/[\\/]/).pop());
  const git = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' });
  if (git.status === 0 && git.stdout) return git.stdout.split('\0').filter(Boolean).filter(kept).filter(rel => existsSync(join(ROOT, rel)) && statSync(join(ROOT, rel)).isFile());
  const out = [];
  const walk = rel => {
    for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}${sep}${e.name}` : e.name;
      if (e.isDirectory()) { if (!dirs.has(e.name) && e.name !== '.git') walk(r); } else if (e.isFile() && kept(r)) out.push(r);
    }
  };
  walk('');
  return out;
};

test('the contract\'s em_dashes measure counts the literal character, so the files it reads can be counted here', () => {
  const { cmd, direction, guard } = measure();
  assert.ok(cmd.includes(EM), 'the measure greps for the em dash itself');
  assert.equal(direction, 'down');
  assert.equal(guard, true);
});

test('no file a commit would hold has a literal em dash: the contract\'s em_dashes reads 0', () => {
  const { cmd } = measure();
  const dirs = new Set([...cmd.matchAll(/--exclude-dir=(\S+)/g)].map(m => m[1]));
  const names = new Set([...cmd.matchAll(/--exclude=(\S+)/g)].map(m => m[1]));
  assert.ok(dirs.has('node_modules') && names.has('promptwheel.config.json'), 'the exclusions are read from the measure');
  const found = [];
  for (const rel of files(dirs, names)) {
    const buf = readFileSync(join(ROOT, rel));
    if (buf.subarray(0, 8000).includes(0)) continue; // grep -I: a file with a NUL byte is binary and not read
    buf.toString('utf8').split('\n').forEach((line, i) => { if (line.includes(EM)) found.push(`${rel}:${i + 1}`); });
  }
  assert.deepEqual(found, [], `literal em dashes (write \\u2014 in code and fixtures; reword prose): ${found.join(', ')}`);
});
