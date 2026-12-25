// A pause takes auto-merge off where the owner said it should, and puts it back when the pause ends: the install's
// switch that pause.mjs's onPause was left for (framework PACKAGING.md, "2026-12-16"). Zero dependencies.
//
// The repositories are the ones the owner listed: init's question after the merge step, or `sawbuck pause merges add`.
// What GitHub does decided the order. The live test of 2026-12-18 (C127's throwaway repository): with the repository's
// allow_auto_merge off, a pull request queued before still merged 11 s after its checks passed, and turning the setting
// back on restored nothing. So a pause takes auto-merge off each queued pull request first, keeping its merge method,
// then turns the setting off, so nothing new is queued; its end turns the setting on first, then queues them again.
// GitHub can answer the setting's change and not apply it (C127, and twice in that test): it is read back and tried again.
//
// Nothing runs at the moment a pause runs out on its own, so `catchUp` puts auto-merge back at the next `sawbuck release`
// or `sawbuck pause` command, the release hook at each prompt included. Until then pull requests wait: the safe side.
// The store keeps one document of kind `automerge`: {repos: {slug: {at}}, off: {slug: {at, restore, prs: [{number, method, head}]}}}.
import { spawnSync } from 'node:child_process';
import { ghCommand } from '../gh-cmd.mjs';
import { held, heldElsewhere } from './state.mjs';

const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const METHODS = { MERGE: '--merge', SQUASH: '--squash', REBASE: '--rebase' };
const now = () => Date.now() / 1000;
const sleep = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

const docOf = (store) => { const d = store.get('automerge', 0) ?? {}; return { repos: { ...(d.repos ?? {}) }, off: { ...(d.off ?? {}) } }; };

/** gh with an argument array: {ok, out, err}. */
function gh(args, opts) {
  const { env = process.env, gh: g = ghCommand() } = opts; const [cmd, ...pre] = Array.isArray(g) ? g : [g];
  const p = spawnSync(cmd, [...pre, ...args], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
  const err = String(p.stderr || (p.error && p.error.message) || '').trim().split('\n').pop();
  return { ok: p.status === 0, out: p.stdout ?? '', err: err || `gh ended with ${p.status}` };
}

/** The repositories a pause takes out of auto-merge, and those it has taken out now. */
export function listed(store) { const d = docOf(store); return { repos: Object.keys(d.repos).sort(), off: d.off }; }

/** Add a repository to the list (only stops, so a session may). */
export function remember(store, slug) {
  if (!SLUG.test(String(slug ?? ''))) throw new Error(`"${slug}" is not OWNER/REPO`);
  const d = docOf(store); if (!d.repos[slug]) d.repos[slug] = { at: now() }; store.put('automerge', 0, d);
  return `a pause takes ${slug}'s pull requests out of auto-merge until it ends`;
}

/** Take a repository off the list. A pause that holds it now still puts it back when it ends. */
export function forget(store, slug) {
  const d = docOf(store); if (!d.repos[slug]) return `${slug} was not on the list`;
  delete d.repos[slug]; store.put('automerge', 0, d);
  return `a pause no longer touches ${slug}'s auto-merge${d.off[slug] ? '; the pause now holding it still puts it back when it ends' : ''}`;
}

/** Is the repository's allow_auto_merge on? true, false, or null when gh cannot read it. */
export function autoMergeOn(slug, opts = {}) {
  const r = gh(['api', `repos/${slug}`], opts);
  return r.ok ? allows(r.out) : null;
}
// the repository's JSON, as GitHub answers a read or a change: its allow_auto_merge, or null
const allows = (text) => { try { const v = JSON.parse(text || '{}').allow_auto_merge; return typeof v === 'boolean' ? v : null; } catch { return null; } };

// Set allow_auto_merge and read it back until GitHub holds it: '' when it holds, else what went wrong.
function setting(slug, on, opts) {
  const { settleMs = 3000 } = opts; let why = '';
  for (let i = 0; i < 3; i++) {
    const r = gh(['api', '--method', 'PATCH', `repos/${slug}`, '-F', `allow_auto_merge=${on}`], opts);
    if (!r.ok) return r.err;
    if (allows(r.out) === on) return '';
    sleep(settleMs); if (autoMergeOn(slug, opts) === on) return '';
    why = 'GitHub answered, and kept it as it was';
  }
  return why;
}

const nums = (prs) => prs.map((p) => `#${p.number}`).join(', ');

// Distinguish an empty list from an incomplete read. Never infer that a PR closed from the latter.
const LIMIT = 200;
function openPulls(slug, opts) {
  const r = gh(['pr', 'list', '-R', slug, '--state', 'open', '--json', 'number,autoMergeRequest,headRefOid', '--limit', String(LIMIT)], opts);
  if (!r.ok) return { prs: [], err: r.err };
  try {
    const prs = JSON.parse(r.out);
    if (Array.isArray(prs) && prs.every((p) => Number.isInteger(p?.number) && p.number > 0)) {
      return { prs, err: prs.length >= LIMIT ? `${LIMIT} or more are open, and only those were read` : '' };
    }
  } catch {}
  return { prs: [], err: 'its answer does not read' };
}

/** The pause began, or was made longer: each listed repository's queued pull requests out of auto-merge, then the
 * setting off. Lines to show. */
export function switchOff(store, opts = {}) {
  const d = docOf(store); const said = [];
  for (const slug of Object.keys(d.repos).sort()) {
    // Extending a pause must preserve the setting from before the first pause.
    const restore = d.off[slug] ? d.off[slug].restore === true : autoMergeOn(slug, opts) === true;
    const list = openPulls(slug, opts);
    const queued = list.prs.filter((p) => p.autoMergeRequest).map((p) => ({
      number: p.number, method: p.autoMergeRequest.mergeMethod || 'MERGE', head: p.headRefOid,
    }));
    const taken = []; const stuck = [];
    for (const p of queued) (gh(['pr', 'merge', String(p.number), '-R', slug, '--disable-auto'], opts).ok ? taken : stuck).push(p);
    const was = d.off[slug]?.prs ?? [];
    const prs = [...was, ...taken.filter((p) => !was.some((w) => w.number === p.number))];
    const why = setting(slug, false, opts);
    d.off[slug] = { at: d.off[slug]?.at ?? now(), restore, prs }; store.put('automerge', 0, d);
    if (list.err) said.push(`${slug}: could not list its pull requests (${list.err}): any queued there may still merge during the pause`);
    if (stuck.length) said.push(`${slug}: ${nums(stuck)} could not be taken out of auto-merge: they may still merge during the pause`);
    if (!restore) said.push(`${slug}: auto-merge was off, or could not be read, before this pause: it is left off when the pause ends`);
    if (why) said.push(`${slug}: auto-merge could not be turned off (${why}): turn it off under Settings, General`);
    else if (restore) said.push(`${slug}: auto-merge is off until the pause ends${taken.length ? `; ${nums(taken)} taken out of auto-merge, to go back in when it ends` : ''}`);
  }
  return said;
}

/** The pause ended: the setting on first, then the pull requests taken out queued again, each only at the commit it had.
 * Lines to show. The release lane beside this part only writes its pause down and never touches auto-merge, so this is
 * the one place that puts it back; a pause can still begin while it works (there, or from another session here). So both
 * pauses are read again after every change, and one that began undoes what was done. The record is let go only at the
 * end, so nothing that stops this halfway loses it: the next command tries again. */
export function switchOn(store, opts = {}) {
  const said = []; const paused = () => held(store) ?? heldElsewhere(opts.env);
  // read again for each change: another session may have written it while gh was answering
  const letGo = (slug) => { const d = docOf(store); delete d.off[slug]; store.put('automerge', 0, d); };
  for (const slug of Object.keys(docOf(store).off).sort()) {
    let why = paused(); if (why) { said.push(`auto-merge stays off: ${why}`); break; }
    const { restore, prs = [] } = docOf(store).off[slug] ?? {};
    if (!restore) {
      letGo(slug);
      said.push(`${slug}: auto-merge is left off: it was off, or could not be read, before the pause${prs.length ? `; look at ${nums(prs)} yourself` : ''}`);
      continue;
    }
    // a failed read queues nothing; the commit kept also guards the moment between this list and the merge
    const open = openPulls(slug, opts); const still = new Map(open.prs.map((p) => [p.number, p.headRefOid]));
    if (open.err && prs.some((p) => !still.has(p.number))) {
      said.push(`${slug}: could not list its pull requests (${open.err}): auto-merge stays off, and the next sawbuck command tries again`); continue;
    }
    const back = []; const lost = []; const changed = [];
    why = paused(); if (why) { said.push(`auto-merge stays off: ${why}`); break; }   // one that began while gh was reading
    const refused = setting(slug, true, opts); why = paused();
    if (refused && !why) { said.push(`${slug}: auto-merge could not be turned back on (${refused}): the next sawbuck command tries again, or turn it on under Settings, General`); continue; }
    for (const p of prs) {
      if (why) break;
      if (!still.has(p.number)) continue;   // closed or merged by hand meanwhile
      if (!/^[0-9a-f]{40}$/.test(p.head ?? '') || still.get(p.number) !== p.head) { changed.push(p); continue; }
      (gh(['pr', 'merge', String(p.number), '-R', slug, '--auto', METHODS[p.method] ?? '--merge', '--match-head-commit', p.head], opts).ok ? back : lost).push(p);
      why = paused();
    }
    if (why) {
      // A failed reply does not tell us whether GitHub queued the pull
      // request. Undo every restore we attempted, including uncertain ones.
      const cancel = (p) => gh(['pr', 'merge', String(p.number), '-R', slug, '--disable-auto'], opts).ok;
      const stuck = [...back, ...lost].filter((p) => !cancel(p));
      const off = setting(slug, false, opts);
      // A timed-out restore can land after the first cancellation. Read back
      // once after the setting change. Never repeat an unconfirmed cancel,
      // act on a different head or treat a missing PR as proof of removal.
      const uncertain = lost.filter((p) => !stuck.includes(p));
      if (uncertain.length) {
        const after = openPulls(slug, opts);
        for (const p of uncertain) {
          const current = after.prs.find((q) => q.number === p.number);
          if (after.err || current?.headRefOid !== p.head) { stuck.push(p); continue; }
          if (current.autoMergeRequest === null) continue;
          if (current.autoMergeRequest?.mergeMethod !== p.method || !cancel(p)) stuck.push(p);
        }
      }
      said.push(`${slug}: a pause began while auto-merge was being put back: ${off ? `it could not be turned off again (${off}): turn it off under Settings, General` : 'it is off again until that pause ends'}; ${why}`);
      if (stuck.length) said.push(`${slug}: could not confirm removal of ${nums(stuck)} from auto-merge: they may have merged, or may still merge during the pause`);
      break;
    }
    letGo(slug);
    said.push(`${slug}: auto-merge is back on${back.length ? `; ${nums(back)} put back in auto-merge` : ''}`);
    if (changed.length) said.push(`${slug}: ${nums(changed)} changed during the pause, or its commit was not kept: look at it, then put it back yourself (gh pr merge --auto)`);
    if (lost.length) said.push(`${slug}: could not confirm auto-merge for ${nums(lost)}: check GitHub, and if it isn't queued, put it back yourself (gh pr merge --auto)`);
  }
  return said;
}

/** pause.mjs's onPause: a pause in force switches off, none switches on. */
export function switchFor(store, doc, opts = {}) {
  return doc && doc.until ? switchOff(store, opts) : switchOn(store, opts);
}

/** A pause that ran out on its own: put back what it took. Lines to show, or none. */
export function catchUp(store, opts = {}) {
  if (held(store) || !Object.keys(docOf(store).off).length || heldElsewhere(opts.env)) return [];
  return switchOn(store, opts);
}
