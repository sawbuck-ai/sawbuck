// gemini-extension.json: this repository is Sawbuck's Gemini CLI extension. Gemini installs a github.com source from its
// latest GitHub release (the release's source, since ours carry no files), reads the manifest at that source's root, and
// updates when a newer release comes (gemini-cli 0.74.1's extension code, read 2026-12-22). So the release's own commit
// must name its own version: an extension from v0.4.7 that ran sawbuck@0.4.6 would be one release behind for good.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { bump } from '../release/init.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const ext = JSON.parse(readFileSync(join(ROOT, 'gemini-extension.json'), 'utf8'));

test('the extension runs the version this commit releases, and says so', () => {
  assert.equal(ext.version, pkg.version, 'gemini-extension.json version: move it with package.json in the version bump');
  const servers = Object.values(ext.mcpServers || {});
  assert.equal(servers.length, 1, 'one MCP server, sawbuck mcp');
  const [s] = servers;
  assert.equal(s.command, 'npx');
  assert.deepEqual(s.args, ['-y', `sawbuck@${pkg.version}`, 'mcp'], 'the server runs this release from npm, by its exact version (an unpinned line runs whatever older copy the machine holds)');
});

test('the manifest holds what Gemini CLI requires of one', () => {
  assert.ok(typeof ext.name === 'string' && /^[A-Za-z0-9-]+$/.test(ext.name), 'name: letters, numbers and dashes only (Gemini refuses any other)');
  assert.ok(typeof ext.version === 'string' && ext.version, 'version: Gemini refuses a manifest without one');
});

test('nothing at the root is a folder or file Gemini would load as part of the extension', () => {
  // an extension's folder is the whole release source: Gemini loads these from it, by these names, beside the manifest
  for (const name of ['agents', 'commands', 'hooks', 'policies', 'skills', 'GEMINI.md']) {
    assert.ok(!existsSync(join(ROOT, name)), `${name} at the root would load into every Gemini session that installs Sawbuck`);
  }
  if (ext.contextFileName !== undefined) assert.fail('contextFileName: the extension adds a tool, not words to every prompt');
});

test("the release's source carries the manifest (nothing marks it export-ignore)", () => {
  let out;
  try { out = execFileSync('git', ['-C', ROOT, 'check-attr', 'export-ignore', '--', 'gemini-extension.json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return; }   // not a git checkout
  assert.match(out, /export-ignore: (unspecified|unset)/, 'GitHub builds a release archive with git archive, which leaves out an export-ignore file');
});

function checkout(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sawbuck-gemini-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'debt'));
  for (const f of ['release.json', 'package.json', 'package-lock.json', 'gemini-extension.json', 'scripts/pin-gemini.mjs', 'debt/action.yml'])
    copyFileSync(join(ROOT, f), join(dir, f));
  return dir;
}

test('the debt action runs this release before and after two consecutive bumps', (t) => {
  const dir = checkout(t);
  const [major, minor, patch] = pkg.version.split('.').map(Number);
  const action = () => readFileSync(join(dir, 'debt/action.yml'), 'utf8');
  const original = action();
  const command = (v) => `npx -y sawbuck@${v} debt `;
  assert.equal(original.split(command(pkg.version)).length, 2, 'one debt command pinned to package.json');
  for (const n of [patch + 1, patch + 2]) {
    const next = [major, minor, n].join('.');
    const result = bump(dir, next);
    assert.ok(result.ok, result.said.join('\n'));
    assert.equal(action(), original.replace(command(pkg.version), command(next)));
  }
});

test('a release bump moves the extension and its exact server pin together, including the next bump', (t) => {
  const dir = checkout(t);
  const [major, minor, patch] = pkg.version.split('.').map(Number);
  for (const n of [patch + 1, patch + 2]) {
    const next = [major, minor, n].join('.');
    const result = bump(dir, next);
    assert.ok(result.ok, result.said.join('\n'));
    const expected = structuredClone(ext);
    expected.version = next;
    expected.mcpServers.sawbuck.args[1] = 'sawbuck@' + next;
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'gemini-extension.json'), 'utf8')), expected);
  }
  // only the two strings moved: the file keeps its layout from release to release
  const end = [major, minor, patch + 2].join('.');
  const raw = readFileSync(join(ROOT, 'gemini-extension.json'), 'utf8');
  assert.equal(readFileSync(join(dir, 'gemini-extension.json'), 'utf8'), raw.replace(`"version": "${pkg.version}"`, `"version": "${end}"`).replace(`sawbuck@${pkg.version}`, `sawbuck@${end}`));
});

test('a release bump reports a stale or floating server pin without rewriting it', (t) => {
  const dir = checkout(t);
  const file = join(dir, 'gemini-extension.json');
  const stale = structuredClone(ext);
  stale.mcpServers.sawbuck.args[1] = 'sawbuck@latest';
  const before = JSON.stringify(stale);
  writeFileSync(file, before);
  const result = bump(dir, pkg.version + '-test.1');
  assert.equal(result.ok, false);
  assert.match(result.said.join('\n'), /prepare.*exit/);
  assert.equal(readFileSync(file, 'utf8'), before);
});
