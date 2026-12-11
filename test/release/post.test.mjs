// post.mjs: the GitHub release for a released request (release-lane-test.py's cases), with a stand-in gh, in node:test.
//   node --test test/release/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { kit } from './testkit.mjs';
import { request } from '../../release/request.mjs';
import { approve } from '../../release/approve.mjs';
import { tag } from '../../release/tag.mjs';
import { after } from '../../release/after.mjs';
import { post, notesFor } from '../../release/post.mjs';

const K = kit('post');
const GH = join(K.T, 'gh.mjs'); const SAID = join(K.T, 'gh-said'); const THERE = join(K.T, 'gh-there');
writeFileSync(GH, `import { appendFileSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
const a = process.argv.slice(2); appendFileSync(${JSON.stringify(SAID)}, a.join(' ') + '\\n');
if (a[0] === 'release' && a[1] === 'view') process.exit(existsSync(${JSON.stringify(THERE)}) ? 0 : 1);
if (a[0] === 'release' && a[1] === 'create') { appendFileSync(${JSON.stringify(SAID)}, 'NOTES ' + readFileSync(a[a.indexOf('--notes-file') + 1], 'utf8')); writeFileSync(${JSON.stringify(THERE)}, ''); console.log('https://github.com/someone/ntool/releases/tag/' + a[2]); }
`);
const opts = (x = {}) => ({ env: K.ENV, settings: K.settings(false), sawbuck: () => '{"verdict":"pass"}', install: 'true', logs: join(K.T, 'logs'), pollS: 0, receipts: join(K.T, 'receipts'), gh: [process.execPath, GH], ...x });
function released(manifest, files) {
  // the release goes to a bare folder (remote pub), and origin is the repository on GitHub, as a clone of it would have
  const R = K.repo({ after_minutes: 0, after: [], remote: 'pub', ...manifest }, files); R.g('remote', 'rename', 'origin', 'pub'); R.g('remote', 'add', 'origin', 'git@github.com:someone/ntool.git');
  const s = K.store(); const r = request(R.d, { store: s, ...opts() }); approve(s, r.id, 'go', opts()); tag(s, r.id, opts());
  return { R, s, id: r.id };
}

// Reason: a changelog's section for this version is the release's notes: from its heading to the next of its level.
test("the notes: the changelog's section under this version's heading, to the next heading of its level", () => {
  assert.equal(notesFor('# Changes\n\n## 1.2.4\n- later\n\n## 1.2.3 (2026-12-09)\n- fixed a thing\n### detail\n- kept\n## 1.2.2\n- old\n', '1.2.3'), '- fixed a thing\n### detail\n- kept');
  assert.equal(notesFor('## 1.2.30\n', '1.2.3'), null);
});

// Reason: once released, the GitHub release is posted with this version's notes, on the tag that is there; posted
// again, the release is said to be there and nothing is posted; a request that is not released gets none.
test('once released the GitHub release is posted with its notes on the tag; again, nothing posted; not released, none', () => {
  const { s, id } = released({ github_release: true, notes: 'CHANGELOG.md' }, { 'CHANGELOG.md': '## 1.2.3\n- the first\n' });
  const a = after(s, id, opts());
  assert.equal(a.ok, true); assert.match(a.posted, /the GitHub release is posted/);
  const said = readFileSync(SAID, 'utf8');
  assert.match(said, /release create v1\.2\.3 -R someone\/ntool --verify-tag --title tool\d+ 1\.2\.3 --notes-file /); assert.match(said, /NOTES - the first/);
  assert.match(post(s, id, opts()).said, /already: nothing posted/);
  assert.equal(readFileSync(SAID, 'utf8').split('release create').length - 1, 1);
  const { s: s2, id: id2 } = released({ notes: 'CHANGELOG.md', after: [{ what: 'served', run: 'exit 1' }] }, { 'CHANGELOG.md': '## 1.2.3\n- x\n' });
  after(s2, id2, opts());
  assert.throws(() => post(s2, id2, opts()), /is not released/);
});

// Reason: notes named in release.json (with the version filled in) are taken whole; a repository with no GitHub remote
// has nowhere to post.
test('notes named in release.json are taken whole; no GitHub remote, nothing to post on', () => {
  const { s, id } = released({ github_release: { notes: 'notes/{version}.md' } }, { 'notes/1.2.3.md': 'The whole note.\n' });
  rmSync(THERE, { force: true }); const a = after(s, id, opts());
  assert.match(a.posted, /the GitHub release is posted/); assert.match(readFileSync(SAID, 'utf8'), /NOTES The whole note\.\n$/);
  const R = K.repo({ after_minutes: 0, after: [], notes: 'C.md' }, { 'C.md': '## 1.2.3\n- x\n' }); const s2 = K.store();
  const r = request(R.d, { store: s2, ...opts() }); approve(s2, r.id, 'go', opts()); tag(s2, r.id, opts()); after(s2, r.id, opts());
  assert.throws(() => post(s2, r.id, opts()), /no GitHub remote/);
});
