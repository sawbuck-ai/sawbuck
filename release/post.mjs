// The GitHub release for a released request, with its notes: a port of release-lane.py's post. Sawbuck's own step,
// since a session typing `gh release create` is stopped by a push guard. The notes: the file named (--notes, or
// release.json's "github_release": {"notes": "<path, {version}>"}), else the section of release.json's "notes" file
// under the heading that names this version. Posted once: a release already there is said, and nothing is posted.
// Zero dependencies; gh with argument arrays (opts.gh names the command).
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { git } from './request.mjs';
import { readManifest } from './checks.mjs';
import { save } from './state.mjs';
import { load } from './approve.mjs';
import { ghCommand } from '../gh-cmd.mjs';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The section of a changelog under the heading (one to four #'s) that names the version, or null. */
export function notesFor(text, version) {
  const lines = String(text).split('\n'); const head = new RegExp(`^(#{1,4}) .*(?<![\\d.])${escape(version)}(?![\\d.])`);
  const start = lines.findIndex((l) => head.test(l)); if (start < 0) return null;
  const level = head.exec(lines[start])[1].length; const next = new RegExp(`^#{1,${level}} `);
  let end = lines.findIndex((l, k) => k > start && next.test(l)); if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n').trim();
}

/** Post the GitHub release for a released request: {said, url}. opts: env, gh, notes (a file), cli. */
export function post(store, id, opts = {}) {
  const { env = process.env, gh = ghCommand() } = opts;
  const r = load(store, id, opts.cli); const m = readManifest(r.repo); const gr = typeof m.github_release === 'object' && m.github_release ? m.github_release : {};
  if (!r.after_ok) throw new Error(`release request ${r.id} is not released (its checks after release have not all passed): no GitHub release is posted for it`);
  const urls = `${git(r.repo, ['remote', 'get-url', r.remote], env).out} ${git(r.repo, ['remote', 'get-url', 'origin'], env).out} `;
  const slug = gr.repo ?? /github\.com[:/]([^/\s]+\/[^/.\s]+?)(?:\.git)?(?:\s|$)/.exec(urls)?.[1];
  if (!slug) throw new Error(`${r.repo} has no GitHub remote: nothing to post a release on`);
  let body;
  const src = opts.notes ?? gr.notes;
  if (src) {
    let p = String(src).replaceAll('{version}', r.version).replace(/^~(?=\/|$)/, env.HOME || homedir()); if (!isAbsolute(p)) p = join(r.repo, p);
    try { body = readFileSync(p, 'utf8').trim(); } catch { throw new Error(`the notes file is not there: ${p}`); }
  } else if (m.notes) {
    body = notesFor(readFileSync(join(r.repo, m.notes), 'utf8'), r.version);
    if (body === null) throw new Error(`${m.notes} has no heading for ${r.version}`);
  } else throw new Error('no notes: give --notes FILE, or name them in release.json ("github_release": {"notes": ...}, or "notes")');
  if (!body) throw new Error('the notes are empty');
  const [cmd, ...pre] = Array.isArray(gh) ? gh : [gh];   // a command, or a command and its first arguments (node and a script)
  const run = (args) => spawnSync(cmd, [...pre, ...args], { env, encoding: 'utf8', timeout: 120_000 });
  if (run(['release', 'view', r.tag, '-R', slug]).status === 0) {
    r.github_release = { at: Date.now() / 1000, url: `https://github.com/${slug}/releases/tag/${r.tag}`, was_there: true }; save(store, r, opts);
    return { said: `${slug} has a release for ${r.tag} already: nothing posted`, url: r.github_release.url };
  }
  const t = mkdtempSync(join(tmpdir(), 'release-notes-')); const f = join(t, 'notes.md');
  try {
    writeFileSync(f, `${body}\n`);
    const p = run(['release', 'create', r.tag, '-R', slug, '--verify-tag', '--title', `${r.name} ${r.version}`, '--notes-file', f]);
    if (p.status !== 0) throw new Error(`the GitHub release was not posted: ${`${p.stderr ?? ''}${p.stdout ?? ''}`.trim().slice(-300)}`);
    r.github_release = { at: Date.now() / 1000, url: (p.stdout ?? '').trim().split('\n').at(-1) }; save(store, r, opts);
    return { said: `request ${r.id}: the GitHub release is posted: ${r.github_release.url}`, url: r.github_release.url };
  } finally { rmSync(t, { recursive: true, force: true }); }
}
