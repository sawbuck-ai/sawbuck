// The rehearsal: the whole lane on a copy, a port of release-lane.py's rehearse. The repository is cloned into a folder
// of its own whose remote is a bare folder beside it; the request, a yes and the tag run there, in a store of their own.
// Nothing reaches the real remote, the real repository or the real requests. After a change to a release.json, one
// command shows a release still goes through ("the rehearsal is the test of the lane", the MCP Tools session's).
// Zero dependencies; git with argument arrays.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as absolute } from 'node:path';
import { realpathSync } from 'node:fs';
import { git, request, resolveRepo } from './request.mjs';
import { readManifest } from './checks.mjs';
import { openStore } from './store.mjs';
import { recordYes } from './approve.mjs';
import { tag } from './tag.mjs';

/** Rehearse a release of the repository: {ok, said: [lines], request}. opts as request's (sawbuck, gate, install, env,
 * given); the real store is only read, to find a tool by its name. */
export function rehearse(arg, opts = {}) {
  const { env = process.env, store } = opts;
  const repo = realpathSync(absolute(store ? resolveRepo(arg, store) : arg));
  const m = readManifest(repo); const remote = m.remote ?? 'origin'; const branch = m.branch ?? 'main';
  const t = mkdtempSync(join(tmpdir(), 'release-rehearsal-')); const said = [];
  try {
    const copy = join(t, m.name.replace(/[^A-Za-z0-9._-]+/g, '-')); const bare = join(t, 'remote.git');
    if (git(t, ['clone', '-q', '--no-hardlinks', repo, copy], env).rc) throw new Error('the repository could not be copied');
    git(t, ['init', '-q', '--bare', '-b', branch, bare], env);
    git(copy, ['remote', 'remove', 'origin'], env); git(copy, ['remote', 'add', remote, bare], env);
    for (const k of ['user.name', 'user.email']) git(copy, ['config', k, git(repo, ['config', k], env).out || 'rehearsal'], env);
    git(copy, ['push', '-q', remote, `HEAD:refs/heads/${branch}`, '--tags'], env);
    const own = openStore(join(t, 'state'));
    const o = { ...opts, store: own, rehearsal: true, logs: opts.logs, receipts: join(t, 'receipts') };
    const r = request(copy, o);
    if (git(repo, ['status', '--porcelain'], env).out) said.push('note: the real tree has changes not committed; the rehearsal ran the last commit without them');
    if (m.release) said.push(`note: a real request is cut from the branch checked out (${git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], env).out}), as this one was; its release command is not run in a rehearsal`);
    else if (git(repo, ['merge-base', '--is-ancestor', 'HEAD', `${remote}/${branch}`], env).rc) said.push(`note: this commit is not on the real ${remote}/${branch} (as last fetched): a real request would stop there`);
    if (!r.ok) return { ok: false, request: r, said: [...said, 'rehearsal: the checks before release did not pass: a real release would stop here'] };
    recordYes(own, r, 'rehearsal', null, o);
    try { tag(own, r.id, o); } catch (e) { return { ok: false, request: r, said: [...said, `rehearsal: the tag step failed: ${e.message}`] }; }
    if (m.release) return { ok: true, request: r, said: [...said, `rehearsal: it goes through as far as a rehearsal may: ${r.name} ${r.version}'s release request, checks before release and yes. Its release command (${m.release}) is never run in a rehearsal: a real request runs it once, after the owner's yes.`] };
    if (!git(copy, ['ls-remote', '--tags', bare, `refs/tags/${r.tag}`], env).out) return { ok: false, request: r, said: [...said, 'rehearsal: the tag step failed: the tag is not on the rehearsal\'s remote'] };
    return { ok: true, request: r, said: [...said, `rehearsal: it goes through: ${r.name} ${r.version} would be tagged ${r.tag} on ${String(r.commit).slice(0, 10)} and pushed. Nothing left this machine: the remote was a folder, now removed.`] };
  } finally { rmSync(t, { recursive: true, force: true }); }
}
