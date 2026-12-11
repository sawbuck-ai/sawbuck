// Release groups: several tools released in an order on ONE yes (SPEC-v2.md, property 7), a port of release-lane.py's
// request_set, steps_of, run_step, set_show, approve_set, record_set_yes, tag_set, ask_set_of and rehearse_set. The
// Sawbuck session, 2026-12-02: its release is the engine, then Sawbuck, which pins the engine, then the plugin, which
// pins Sawbuck; with a yes for each, "the middle of the release is a state nobody tested". Zero dependencies.
//
// The group file names the members in order, and steps between them:
//   {"name": "the wave", "members": ["../promptwheel", "../sawbuck"],
//    "steps": [{"after": "promptwheel", "member": "sawbuck", "run": "npm install --package-lock-only",
//               "may_touch": ["package-lock.json"], "pins": [{"file": "package.json", "has": "\"promptwheel\": \"{version}\""}]}]}
// Each member is an ordinary request on its own commit, all made at once, so the pins are checked for the whole group
// before anything is tagged. The one yes is every member's. Tagging goes in order: a member is tagged, then its checks
// after release must pass before the next. A step runs once the member before it is released: its pins checked, its
// command run in the member, and its commit pushed straight to the member's branch only if it changes nothing outside
// may_touch; that commit's checks before release run again as a request of its own, which carries the yes. Anything
// else stops the group there, and the same command goes on from that member once it is right.
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve as absolute } from 'node:path';
import { realpathSync } from 'node:fs';
import { git, sh, request } from './request.mjs';
import { readManifest } from './checks.mjs';
import { save, stateOf, held, heldElsewhere, howToSayYes, hookWired } from './state.mjs';
import { load, recordYes, inSession, sessionTranscript } from './approve.mjs';
import { answerRows, chose } from './yes.mjs';
import { tag } from './tag.mjs';
import { after } from './after.mjs';
import { openStore } from './store.mjs';

const plainCli = (a) => `sawbuck ${a}`;
const now = () => Date.now() / 1000;
const num = (i) => String(i).replace(/^S/i, '');

export function groupLoad(store, i, cli = plainCli) {
  const x = /^\d+$/.test(num(i)) ? store.get('set', num(i)) : null;
  if (!x) throw new Error(`no release group ${i} (${cli('release status')} lists them)`);
  return x;
}
export const groupSave = (store, x) => store.put('set', x.id, x, x.stopped ? `stopped at ${x.stopped}` : x.approved ? 'approved' : 'asked');

/** A group's code, the second half of its yes: S<id> and four characters of a hash of its members' commits. */
export function groupCode(store, x) {
  return `S${x.id} ${createHash('sha256').update(x.members.map((m) => load(store, m.req).commit).join('')).digest('hex').slice(0, 4)}`;
}

/** The steps between members as the file names them, checked; kept with the group, so the yes is for each as it was. */
export function stepsOf(gf, names) {
  return (gf.steps ?? []).map((st, k) => {
    const bad = (why) => new Error(`the group's step ${k + 1} ${why}: nothing is requested`);
    if (!st || typeof st !== 'object') throw bad('is not an object');
    if (!names.includes(st.after) || !names.includes(st.member)) throw bad(`names ${JSON.stringify(st.after)} and ${JSON.stringify(st.member)}; the members are ${names.join(', ')}`);
    if (names.indexOf(st.after) >= names.indexOf(st.member)) throw bad(`runs in ${st.member} after ${st.after}, which does not come before it`);
    if (!String(st.run ?? '').trim()) throw bad('has no command (run)');
    const mt = st.may_touch;
    if (!Array.isArray(mt) || !mt.length || !mt.every((f) => typeof f === 'string' && f && !f.startsWith('/') && !f.startsWith('../'))) throw bad('needs may_touch: the files its commit may change, inside the member');
    const pins = st.pins ?? [];
    if (!pins.every((q) => q && q.file && q.has)) throw bad('has a pin without a file and what it has');
    return { after: st.after, member: st.member, run: String(st.run).trim(), may_touch: mt, pins, message: st.message ?? `chore(lock): refresh for ${st.after} {version} (Sawbuck)`, ...(st.rehearse ? { rehearse: st.rehearse } : {}) };
  });
}

/** Request every member, in order, and keep the group: {group, requests}. versions: {member name: version} for "ask". */
export function requestGroup(store, file, opts = {}) {
  const gfPath = realpathSync(absolute(file)); let gf;
  try { gf = JSON.parse(readFileSync(gfPath, 'utf8')); } catch (e) { throw new Error(`the group file does not read: ${e.message}`); }
  const repos = (gf.members ?? []).map((m) => realpathSync(join(dirname(gfPath), m)));
  if (!repos.length) throw new Error('the group names no members');
  const steps = stepsOf(gf, repos.map((r) => readManifest(r).name));   // checked before any request is made
  const requests = repos.map((repo) => request(repo, { ...opts, store, given: opts.versions?.[readManifest(repo).name] }));
  const id = store.reserve('set');
  const x = { id, name: gf.name ?? basename(gfPath), file: gfPath, members: requests.map((r) => ({ repo: r.repo, name: r.name, req: r.id, ok: r.ok })), steps, ok: requests.every((r) => r.ok), at: now() };
  groupSave(store, x);
  return { group: x, requests };
}

/** The lines that show a group, in order, with its steps and where it stands. */
export function groupShow(store, x, opts = {}) {
  const cli = opts.cli ?? plainCli; const out = [`release group S${x.id}: ${x.name}, ${x.members.length} in order`];
  x.members.forEach((m, k) => {
    for (const st of x.steps ?? []) if (st.member === m.name) out.push(`     before it, after ${st.after}: \`${st.run}\` there; a commit changing only ${st.may_touch.join(', ')} is pushed${st.done ? ` (done: ${st.done.commit ? st.done.commit.slice(0, 10) : 'nothing to change'})` : ''}`);
    const r = load(store, m.req, cli); out.push(`  ${k + 1}. ${r.name} ${r.version || '?'} at ${String(r.commit).slice(0, 10)} (request ${r.id}): ${stateOf(r, store, opts)}`);
  });
  if (!x.ok) out.push('  a release\'s checks before release did not pass: nothing of the group can be approved');
  else if (x.stopped) out.push(`  STOPPED at ${x.stopped}: what comes after it is not tagged. When it is right: ${cli(`release tag S${x.id}`)} goes on from there`);
  else if (x.members.every((m) => { const r = load(store, m.req); return r.receipt && r.after_ok; })) out.push('  the whole release group is released');
  else if (x.approved) out.push(`  approved ("${x.approved.said}"); next: ${cli(`release tag S${x.id}`)}`);
  else out.push(`  waits for the owner's one yes for all of it: ${howToSayYes(groupCode(store, x), cli(`release approve S${x.id} --said "<their words>"`), { wired: hookWired(opts.settings), cli })}`);
  return out;
}

/** The group's question, word for word: its members in order, and each step between them, the push included. */
export function askGroupOf(store, x) {
  const code = groupCode(store, x); const ms = x.members.map((m) => load(store, m.req));
  const steps = (x.steps ?? []).map((st) => ` Before ${st.member}, once ${st.after} is served: \`${st.run}\` in ${st.member}, its commit pushed straight to its branch if it changes only ${st.may_touch.join(', ')}.`).join('');
  const question = `Release the group ${x.name}? Release group S${x.id}: ${ms.map((r) => `${r.name} ${r.version} at ${String(r.commit).slice(0, 10)}`).join(', then ')}, each tagged once the one before is served.${steps}`;
  const label = `Approve ${code}`;
  return { question, label, dialog: { question, header: `Group S${x.id}`, multiSelect: false, options: [
    { label, description: `${ms.map((r) => `${r.name}: tag ${r.tag}`).join('; ')}, in that order` }, { label: 'Not now', description: 'nothing is tagged; ask again when you like' }] } };
}

/** The one yes, kept for every member in the same words (each refusal is the member's own). */
export function recordGroupYes(store, x, said, via, opts = {}) {
  for (const m of x.members) recordYes(store, load(store, m.req), said, via, opts);
  x.approved = { said: String(said).trim(), at: now(), ...(via ?? {}) }; groupSave(store, x);
  return groupShow(store, x, opts);
}

/** The group's yes from a terminal of the owner's own; refused inside a session, which is told his line. */
export function approveGroup(store, i, said, opts = {}) {
  const { env = process.env, cli = plainCli } = opts; const x = groupLoad(store, i, cli);
  if (!x.ok) throw new Error(`release group S${x.id} has a release whose checks before release did not pass: there is nothing to approve`);
  if (inSession(env) && !opts.rehearsal) throw new Error(`a session does not write the owner's yes for a release. The owner gives it: ${howToSayYes(groupCode(store, x), cli(`release approve S${x.id} --said "..."`), { wired: hookWired(opts.settings), cli })}`);
  return recordGroupYes(store, x, said, null, opts);
}

/** The group's yes, chosen in the session's dialog: the same proof as a request's, kept for every member. */
export function approveGroupAnswered(store, i, opts = {}) {
  const { env = process.env, cli = plainCli } = opts; const x = groupLoad(store, i, cli);
  if (!x.ok) throw new Error(`release group S${x.id} has a release whose checks before release did not pass: there is nothing to approve`);
  const { question, label } = askGroupOf(store, x); const t = sessionTranscript(env, opts.projects);
  if (!t) throw new Error('this session\'s transcript was not found (CLAUDE_CODE_SESSION_ID): approve --answered runs in the session that asked');
  const row = answerRows(t.path, env).reverse().find((r) => chose(r, question, label));
  if (!row) throw new Error(`no answer in this session chose "${label}" for release group S${x.id}'s question as Sawbuck asks it: nothing recorded`);
  return recordGroupYes(store, x, `chose "${label}" in the session${row.notes ? ` (${row.notes})` : ''}`,
    { by: 'a choice the owner answered in the session', how: 'answer', session: t.session, transcript: t.path, row: row.uuid, line: label, question }, opts);
}

function runStep(store, x, st, mb, opts) {
  const { env = process.env, rehearsal = false } = opts; const said = [];
  const r = load(store, mb.req); const repo = r.repo; const b = load(store, x.members.find((y) => y.name === st.after).req); const m = readManifest(repo);
  const fill = (t) => String(t).replaceAll('{version}', b.version).replaceAll('{commit}', b.commit).replaceAll('{tag}', b.tag);
  const head = git(repo, ['rev-parse', 'HEAD'], env).out;
  if (head !== r.commit) throw new Error(`${mb.name} is at ${head.slice(0, 10)}, the yes was for ${String(r.commit).slice(0, 10)}: the step is not run`);
  if (git(repo, ['status', '--porcelain'], env).out) throw new Error(`${mb.name}'s tree has changes since the checks before release: the step is not run`);
  for (const q of st.pins) {
    let text = ''; try { text = readFileSync(join(repo, q.file), 'utf8'); } catch { /* none */ }
    if (!text.includes(fill(q.has))) throw new Error(`${mb.name}'s ${q.file} does not say ${fill(q.has)}, the release before it: the step's command is not run`);
  }
  const cmd = rehearsal ? st.rehearse : st.run;
  if (!cmd) { said.push(`release group S${x.id}: the step in ${mb.name}: its pins say ${b.name} ${b.version}; a rehearsal does not run its command (no registry has the version)`); return said; }
  said.push(`release group S${x.id}: the step in ${mb.name}, after ${b.name} ${b.version}: ${fill(cmd)}`);
  const undo = (why) => { git(repo, ['reset', '-q', '--hard', r.commit], env); return new Error(`the step in ${mb.name} ${why}: put back at ${String(r.commit).slice(0, 10)}, nothing pushed`); };
  const run = sh(fill(cmd), repo, { timeoutS: 1800, env });
  if (run.rc) throw undo(`ended with ${run.rc}: ${run.out.slice(-300)}`);
  if (git(repo, ['status', '--porcelain'], env).out) {
    git(repo, ['add', '-A'], env); const c = git(repo, ['commit', '-q', '-m', fill(st.message)], env);
    if (c.rc) throw undo(`made changes that could not be committed: ${c.out.slice(0, 200)}`);
  }
  const neu = git(repo, ['rev-parse', 'HEAD'], env).out;
  if (neu === r.commit) { said.push(`  nothing to change: ${mb.name} is tagged at the commit the yes was for`); st.done = { at: now(), commit: null }; return said; }
  const changed = git(repo, ['diff', '--name-only', r.commit, neu], env).out.split('\n').filter(Boolean);
  const outside = changed.filter((f) => !st.may_touch.includes(f));
  if (outside.length) throw undo(`changed ${outside.join(', ')}: it may change only ${st.may_touch.join(', ')}`);
  if (git(repo, ['merge-base', '--is-ancestor', r.commit, neu], env).rc) throw undo('left the line of the commit the yes was for');
  const p = git(repo, ['push', '-q', r.remote, `HEAD:refs/heads/${m.branch ?? 'main'}`], env);
  if (p.rc) throw undo(`could not push its commit (${p.out.slice(0, 200)}): its branch may have moved since the request`);
  said.push(`  ${neu.slice(0, 10)} pushed to ${r.remote}/${m.branch ?? 'main'}: ${changed.join(', ')}; its checks before release again on it`);
  const r2 = request(repo, { ...opts, store, given: m.version === 'ask' ? r.version : undefined });
  if (!r2.ok || r2.version !== r.version) throw new Error(`${mb.name} at ${neu.slice(0, 10)} (its step's commit, pushed) did not pass its checks before release again (release request ${r2.id}): it is not tagged; once right, a new request and a new yes`);
  r2.approved = { ...r.approved, carried: { from: r.id, commit: r.commit, step: `after ${b.name} ${b.version}`, touched: st.may_touch } }; save(store, r2, opts);
  r.replaced = { by: r2.id, at: now() }; save(store, r, opts);
  (mb.was ??= []).push(mb.req); mb.req = r2.id; st.done = { at: now(), commit: neu, req: r2.id };
  return said;
}

/** Tag the group in order; a member's checks after release pass before the next is tagged. {ok, said}. */
export function tagGroup(store, i, opts = {}) {
  const { cli = plainCli, rehearsal = false } = opts; const x = groupLoad(store, i, cli); const said = [];
  if (!x.approved) throw new Error(`release group S${x.id} has no yes from the owner: nothing is tagged`);
  const pause = held(store) ?? (rehearsal ? null : heldElsewhere(opts.env)); if (pause) throw new Error(pause);
  delete x.stopped;
  for (const [k, m] of x.members.entries()) {
    let ok;
    try {
      let r = load(store, m.req);
      for (const st of x.steps ?? []) if (st.member === m.name && !st.done && !r.tagged) { said.push(...runStep(store, x, st, m, opts)); groupSave(store, x); r = load(store, m.req); }
      if (!r.tagged) said.push(...tag(store, m.req, opts));
      // in a rehearsal no registry has the version: the order of the tags is what is rehearsed
      ok = rehearsal || load(store, m.req).after_ok || after(store, m.req, opts).ok;
    } catch (e) { ok = false; said.push(`sawbuck release: ${e.message}`); }
    if (!ok) {
      x.stopped = m.name; groupSave(store, x); const left = x.members.slice(k + 1).map((y) => y.name);
      said.push(`release group S${x.id}: stopped at ${m.name}${left.length ? `; not tagged: ${left.join(', ')}` : ''}`);
      return { ok: false, said };
    }
  }
  groupSave(store, x); said.push(...groupShow(store, x, opts));
  return { ok: true, said };
}

/** A whole group on copies: each member cloned beside the others, every remote a folder; then the requests, one yes,
 * and the tags in order. The checks after release are not run: no registry has these versions. Nothing real is touched. */
export function rehearseGroup(file, opts = {}) {
  const { env = process.env } = opts; const gfPath = realpathSync(absolute(file)); const gf = JSON.parse(readFileSync(gfPath, 'utf8'));
  const t = mkdtempSync(join(tmpdir(), 'release-rehearsal-group-'));
  try {
    const copies = [];
    for (const mbPath of gf.members ?? []) {
      const repo = realpathSync(join(dirname(gfPath), mbPath)); const m = readManifest(repo); const branch = m.branch ?? 'main'; const remote = m.remote ?? 'origin';
      const copy = join(t, basename(repo)); const bare = join(t, `${basename(repo)}.git`);
      if (git(t, ['clone', '-q', '--no-hardlinks', repo, copy], env).rc) throw new Error(`${repo} could not be copied`);
      git(t, ['init', '-q', '--bare', '-b', branch, bare], env); git(copy, ['remote', 'remove', 'origin'], env); if (remote !== 'origin') git(copy, ['remote', 'remove', remote], env);
      git(copy, ['remote', 'add', remote, bare], env);
      for (const k of ['user.name', 'user.email']) git(copy, ['config', k, git(repo, ['config', k], env).out || 'rehearsal'], env);
      git(copy, ['push', '-q', remote, `HEAD:refs/heads/${branch}`, '--tags'], env); copies.push({ copy, bare });
    }
    writeFileSync(join(t, 'group.json'), JSON.stringify({ name: gf.name ?? 'a group', members: copies.map((c) => basename(c.copy)), ...(gf.steps ? { steps: gf.steps } : {}) }));
    const own = openStore(join(t, 'state')); const o = { ...opts, store: own, rehearsal: true, receipts: join(t, 'receipts') };
    const { group, requests } = requestGroup(own, join(t, 'group.json'), o);
    if (!group.ok) return { ok: false, said: ['rehearsal: a release\'s checks before release did not pass: a real release of the group would stop before any tag', ...requests.filter((r) => !r.ok).map((r) => `  ${r.name}: ${r.steps.filter((s) => !s.ok).map((s) => s.what).join('; ')}`)] };
    recordGroupYes(own, group, 'rehearsal', null, o); const g = tagGroup(own, group.id, o);
    const order = own.get('set', group.id).members.map((mb, k) => { const rq = own.get('req', mb.req); return `${rq.name} ${rq.tag}${git(copies[k].copy, ['ls-remote', '--tags', copies[k].bare, `refs/tags/${rq.tag}`], env).out ? '' : ' (NOT tagged)'}`; });
    const ok = g.ok && !order.some((x) => x.includes('NOT tagged'));
    return { ok, said: [`rehearsal: ${ok ? 'the release group goes through, tagged in this order: ' : 'the release group does NOT go through: '}${order.join('; ')}.${ok ? ' Nothing left this machine.' : ` ${g.said.at(-1) ?? ''}`}`] };
  } finally { rmSync(t, { recursive: true, force: true }); }
}
