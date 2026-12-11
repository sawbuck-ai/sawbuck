// checks.mjs: the checks before release that read text and no repository (release-lane.py's version pattern, tag,
// the places the version is written, the notes' heading, sawbuck_word, ships_files, manifest), in node:test.
//   node --test test/release/
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { versionReads, tagFor, hasVersion, notesHeading, sawbuckWord, goesOn, shipsFiles, compareShips, readManifest } from '../../release/checks.mjs';

const made = []; const tmp = (p) => { const d = mkdtempSync(join(tmpdir(), p)); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });   // what the tests made goes when they end


// Reason: a version reads as semver, prerelease or build included, and as Python writes one (1.2.4rc1); anything else
// (a v in front, two parts, a second word) does not, so a version command that printed noise never names a tag.
test('the version reads: semver, its prerelease and build, and as Python writes it; nothing else', () => {
  for (const v of ['1.2.3', '1.2.4rc1', '0.1.0a2', '2.0.0b1', '1.0.0-beta.49', '1.0.0+build.7', '10.20.30']) assert.equal(versionReads(v), true, v);
  for (const v of ['v1.2.3', '1.2', '', '1.2.3 extra', '1.2.3rc', 'one', '1.2.3\n1.2.4', null]) assert.equal(versionReads(v), false, String(v));
});

// Reason: the tag comes from release.json's pattern, v{version} unless it says otherwise: a package in a folder takes
// <folder>-v{version}, a Drupal module's tag has no v.
test('the tag: v{version} by default, else the pattern release.json names', () => {
  assert.equal(tagFor({}, '1.2.3'), 'v1.2.3');
  assert.equal(tagFor({ tag: 'mcp-v{version}' }, '0.8.0'), 'mcp-v0.8.0');
  assert.equal(tagFor({ tag: '{version}' }, '3.0.2'), '3.0.2');
});

// Reason: every place the version is written must say this one (ctxtree writes it in five); 1.2.30, 11.2.3 or 1.2.3.4
// hold the digits and are another version.
test('a place holds the version only as itself, never inside another', () => {
  assert.equal(hasVersion('"version": "1.2.3",', '1.2.3'), true);
  assert.equal(hasVersion('version = 1.2.3\n', '1.2.3'), true);
  for (const t of ['1.2.30', '11.2.3', '1.2.3.4', '1x2y3', '']) assert.equal(hasVersion(t, '1.2.3'), false, t);
  assert.equal(hasVersion('the 1.2.4rc1 notes', '1.2.4rc1'), true);
});

// Reason: the notes a person wrote are this version's only when a heading names it (MCP Tools: all ready for beta37,
// the notes were beta36's); the version in a line of text, or under a fifth-level heading, is not one.
test("the notes: a heading of one to four #'s names the version", () => {
  assert.equal(notesHeading('# Changes\n\n## 1.2.3 (2026-12-09)\n- x\n', '1.2.3'), true);
  assert.equal(notesHeading('#### v1.2.3\n', '1.2.3'), true);
  assert.equal(notesHeading('## 1.2.2\n- fixed in 1.2.3\n', '1.2.3'), false);
  assert.equal(notesHeading('##### 1.2.3\n', '1.2.3'), false);
  assert.equal(notesHeading('## 1.2.30\n', '1.2.3'), false);
});

// Reason: `sawbuck check --json` prints one object whose verdict is pass, fail, gamed or inconclusive, read in the
// lane's words (VOCABULARY.md: passed, failed, gamed, couldn't tell); a check that prints words is read by them.
test("Sawbuck's verdict in the lane's words, from its JSON or its words", () => {
  const cases = [
    ['{"verdict":"pass","metrics":{"gamed":0}}', 'passed', 'pass'], ['{"verdict":"fail"}', 'failed', 'fail'], ['{"verdict":"gamed"}', 'gamed', 'gamed'],
    ['{"verdict":"inconclusive"}', "couldn't tell", 'inconclusive'], ['✓ passed: nothing got worse in your last change', 'passed', null],
    ['sent back: a guard got worse', 'failed', null], ['inconclusive: there is no test command here', "couldn't tell", null],
    ['held', 'passed', null], ['this is gamed', 'gamed', null], ['something else entirely', 'not read', null], ['', 'not read', null],
    ['npm warn x\n{"verdict":"fail"}\n{"verdict":"pass"}\n', 'passed', 'pass'],
  ];
  for (const [out, word, verdict] of cases) assert.deepEqual(sawbuckWord(out), { word, verdict }, out);
});

// Reason: a verdict longer than the end kept of other commands (sawbuck 0.2.18's was 3,234 characters) whose strings say
// "sent back" and "gamed" is its verdict; cut or broken, it is not read and stops the release, never read by its words.
test('a long verdict reads whole; one cut or broken is not read, never by the words inside it', () => {
  const long = JSON.stringify({ explained: Array(80).fill({ what: 'undid it is told, not sent back', gamed: false }), verdict: 'pass' });
  assert.ok(long.length > 3000);
  assert.deepEqual(sawbuckWord(long), { word: 'passed', verdict: 'pass' });
  assert.deepEqual(sawbuckWord(long.slice(39)), { word: 'not read', verdict: null });
  assert.deepEqual(sawbuckWord('{"verdict":"pass", "cut sh'), { word: 'not read', verdict: null });
  assert.deepEqual(sawbuckWord('{"verdict":"maybe"}'), { word: 'not read', verdict: null });
});

// Reason: passed and couldn't tell go on (couldn't tell is said, never as a pass); failed, gamed and not read stop.
test("passed and couldn't tell go on; failed, gamed and not read stop", () => {
  assert.deepEqual(['passed', "couldn't tell", 'failed', 'gamed', 'not read'].map(goesOn), [true, true, false, false, false]);
});

// Reason: what ships is compared file by file with the last release; npm's lines carry a size that changes with each
// edit (a file read as gone and new), and its summary and the tarball's own name are not files in it.
test("what ships: each file by its path; npm's sizes, summary and tarball name left out; other lines as they are", () => {
  const npm = 'npm notice 📦 x@1.0.0\nnpm notice Tarball Contents\nnpm notice 1.2kB a.js\nnpm notice 340B README.md\nnpm notice Tarball Details\nnpm notice total files: 2\nx-1.0.0.tgz';
  assert.deepEqual(shipsFiles(npm), ['a.js', 'README.md']);
  assert.deepEqual(shipsFiles('src/lib.rs\n  Cargo.toml  \n\n'), ['src/lib.rs', 'Cargo.toml']);
  assert.deepEqual(shipsFiles(null), []);
});

// Reason: the next release compares whole lists: a file new is named, one whose size changed is neither new nor gone.
test('the next release compares whole lists: new and gone by path, sizes ignored', () => {
  const last = 'npm notice 1.0kB a.js\nnpm notice 2B b.js\nnpm notice 9B old.js';
  const now = 'npm notice 1.4kB a.js\nnpm notice 2B b.js\nnpm notice 3B zz-new.js';
  assert.deepEqual(compareShips(last, now), { new: ['zz-new.js'], gone: ['old.js'] });
  assert.deepEqual(compareShips('a\nb', 'a\nb\nc'), { new: ['c'], gone: [] });
});

// Reason: a repository takes part by its release.json; without one, or with one that does not read or lacks its name
// or version, the request stops and says why.
test('release.json: none does not take part; one that does not read, or lacks name or version, is said', () => {
  const d = tmp('manifest-');
  assert.throws(() => readManifest(d), /does not take part yet/);
  writeFileSync(join(d, 'release.json'), '{"name": ');
  assert.throws(() => readManifest(d), /does not read as JSON/);
  writeFileSync(join(d, 'release.json'), JSON.stringify({ name: 'tool' }));
  assert.throws(() => readManifest(d), /needs "version"/);
  writeFileSync(join(d, 'release.json'), JSON.stringify({ name: 'tool', version: 'cat VERSION', tag: 'x-v{version}' }));
  assert.deepEqual(readManifest(d), { name: 'tool', version: 'cat VERSION', tag: 'x-v{version}' });
});
