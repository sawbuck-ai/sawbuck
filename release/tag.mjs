// The tag: the release part of the one install (SPEC-v2.md, property 2), a port of release-lane.py's tag and check.
// Zero dependencies; git with argument arrays, no shell.
//
// Only for an approved request whose commit is still the one checked out, on a clean tree: the yes under a day old and
// still in the transcript as the owner's own act, releases not paused, the request not overtaken, the tag free here
// and on the remote, and never twice. A tag the remote refuses is taken back here. A repository whose release.json
// names its own release command has that command run once instead, with SAWBUCK_RELEASE_REQUEST, _VERSION, _BRANCH
// and _CHECK (the line that asks whether the request may go) in its environment, and the names commands written for
// the lane this was ported from read: RL_REQUEST, and RL_LANE (a command that reaches `sawbuck release`, so
// `$RL_LANE check $RL_REQUEST` asks the same). It is never run in a rehearsal. A pause set in that lane, where its
// file is on this machine, holds the tag too (state.mjs heldElsewhere).
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, tagTaken } from './request.mjs';
import { readManifest } from './checks.mjs';
import { save, stateOf, held, heldElsewhere, supersededBy } from './state.mjs';
import { load, yesHolds } from './approve.mjs';

const plainCli = (a) => `sawbuck ${a}`;
const stamp = (d = new Date()) => [d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('') + '-' + [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join('');

/** Tag an approved request and push its tag (or run the repository's own release command). Returns the lines said;
 * throws, with why, when nothing is tagged. opts: env, rehearsal, yesHours (24), logs, cli, settings. */
export function tag(store, id, opts = {}) {
  const { env = process.env, rehearsal = false, yesHours = 24, cli = plainCli } = opts;
  const logs = opts.logs ?? join(store.dir, 'logs');
  const r = load(store, id, cli); const repo = r.repo; const i = r.id; const again = cli(`release request ${repo}`);
  if (r.withdrawn) throw new Error(`request ${i} was withdrawn: ask again (${again})`);
  if (supersededBy(r, store)) throw new Error(`request ${i} is ${stateOf(r, store, opts)}`);
  const pause = held(store) ?? (rehearsal ? null : heldElsewhere(env)); if (pause) throw new Error(pause);   // a rehearsal goes on under the other lane's pause, as there
  if (r.tagged) throw new Error(`request ${i} was tagged already (${r.tag}): a version is released once`);
  if (r.replaced) throw new Error(`request ${i} was replaced by request ${r.replaced.by} (its group's step): that one is tagged`);
  if (!r.ok || !r.approved) throw new Error(`request ${i} has no yes from the owner: nothing is tagged`);
  const age = (Date.now() / 1000 - r.approved.at) / 3600;
  if (age > yesHours) throw new Error(`the yes is ${Math.round(age)} hours old (it keeps ${yesHours}): ask again (${again})`);
  yesHolds(r, 'tagged');
  const head = git(repo, ['rev-parse', 'HEAD'], env).out;
  if (head !== r.commit) throw new Error(`the repository is at ${head.slice(0, 10)}, the yes was for ${String(r.commit).slice(0, 10)}: ask again (${again})`);
  if (git(repo, ['status', '--porcelain'], env).out) throw new Error('the tree has changes since the checks before release: ask again');
  const why = tagTaken(repo, r.remote, r.tag, env); if (why) throw new Error(`${why}: nothing is pushed`);
  const m = readManifest(repo); const said = [];
  const byHand = () => { for (const w of m.owner_after_tag ?? []) said.push(`  yours, by hand: ${String(w).replaceAll('{version}', r.version).replaceAll('{tag}', r.tag)}`); };

  if (m.release) {   // the repository's own release command does the chain and the tag: run once, no keyboard, its output kept
    const cmd = String(m.release).replaceAll('{branch}', r.from_branch ?? '').replaceAll('{id}', String(i)).replaceAll('{version}', r.version);
    if (rehearsal) {   // never in a rehearsal: a release command is a real chain, whatever folder it is given
      r.tagged = Date.now() / 1000; r.rehearsal_only = true; save(store, r, opts);
      return [`request ${i}: a rehearsal does not run the release command (${cmd}): it is a real chain; the request, its checks before release and the yes are what is rehearsed`];
    }
    mkdirSync(logs, { recursive: true });
    const log = join(logs, `${String(r.name).replace(/[^A-Za-z0-9.]+/g, '-')}-${r.version}-release-${stamp()}.log`);
    const p = spawnSync(cmd, { shell: true, cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 4 * 3600_000, maxBuffer: 256 << 20, windowsHide: true,
      env: { ...env, RL_REQUEST: String(i), RL_LANE: cli('release'), SAWBUCK_RELEASE_REQUEST: String(i), SAWBUCK_RELEASE_VERSION: r.version, SAWBUCK_RELEASE_BRANCH: r.from_branch ?? '', SAWBUCK_RELEASE_CHECK: cli(`release check ${i}`) } });
    const rc = p.error?.code === 'ETIMEDOUT' ? 124 : p.status ?? 1;
    writeFileSync(log, `$ ${cmd}\n(in ${repo}, exit ${rc})\n\n${p.stdout ?? ''}${p.stderr ?? ''}${rc === 124 ? '\nstill running after 4 hours: stopped' : ''}`);
    (r.release_runs ??= []).push({ rc, log, at: Date.now() / 1000 }); save(store, r, opts);
    if (rc) throw new Error(`the release command ended with ${rc}: not marked released. Its whole output: ${log}. Once fixed, \`${cli(`release tag ${i}`)}\` runs it again while the yes holds`);
    r.tagged = Date.now() / 1000; save(store, r, opts);
    said.push(`request ${i}: the release command ran to its end (its output: ${log})`); byHand(); said.push(`  ${stateOf(r, store, opts)}`);
    return said;
  }

  const made = git(repo, ['tag', '-a', r.tag, '-m', `${r.name} ${r.version} (release request ${i})`], env);
  if (made.rc) throw new Error(`the tag was not made: ${made.out.slice(0, 300)}`);
  const pushed = git(repo, ['push', r.remote, `refs/tags/${r.tag}`], env);
  if (pushed.rc) { git(repo, ['tag', '-d', r.tag], env); throw new Error(`the tag was not pushed, and is taken back here: ${pushed.out.slice(0, 300)}`); }
  r.tagged = Date.now() / 1000; save(store, r, opts);
  said.push(`request ${i}: ${r.tag} is pushed to ${r.remote}`); byHand(); said.push(`  ${stateOf(r, store, opts)}`);
  return said;
}

/** For a repository's own release command to ask before it acts: ok only when the request holds the owner's yes now,
 * releases are not paused, and its commit is still checked out. {ok, said}. */
export function check(store, id, opts = {}) {
  const { env = process.env, yesHours = 24 } = opts;
  const r = store.get('req', id);
  if (!r) return { ok: false, said: `no request ${id}` };
  let bad = r.withdrawn ? 'withdrawn' : r.tagged ? 'released already' : !r.ok ? 'its checks before release did not pass' : !r.approved ? 'no yes from the owner'
    : (Date.now() / 1000 - r.approved.at) / 3600 > yesHours ? 'the yes is too old' : held(store) ?? heldElsewhere(env);
  if (!bad) { try { yesHolds(r, 'released'); } catch (e) { bad = e.message; } }
  if (!bad) {
    const head = git(r.repo, ['rev-parse', 'HEAD'], env).out;
    if (head !== r.commit) bad = `the repository is at ${head.slice(0, 10)}, the yes was for ${String(r.commit).slice(0, 10)}`;
  }
  return bad ? { ok: false, said: bad } : { ok: true, said: 'approved, at its commit' };
}
