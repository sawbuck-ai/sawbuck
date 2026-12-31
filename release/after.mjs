// The checks after release, the receipt, again and withdraw: the release part of the one install (SPEC-v2.md,
// property 4), a port of release-lane.py's after, again and withdraw. Zero dependencies; git with argument arrays.
//
// After the tag, each of release.json's "after" checks is tried again until it passes or after_minutes run out. A
// check marked "stops" that fails ends the wait at once ("failed for good"), unless it exits 75 ("not yet"); while
// the stops checks have not all passed the publish has not ended, and the minutes count from its end (up to capHours
// from the start). Each check runs as a stranger would, in an empty folder, unless it says "in": "repo"; its
// environment names the repository (SAWBUCK_RELEASE_REPO, the lane's RL_REPO). A package whose bytes were read before
// release is held to them at the registry. A moving tag (v1) goes to the release, and after_release runs, only once
// every check has passed. A publish that waits for the owner's approval of a protected environment has not failed.
// The receipt goes to the repository's session (`hand`, optional: runwatch is ours).
//  - again: a fault outside the repository (a registry's form, a service down): the same tag publishes again, on a yes
//    that still holds (a new one is the owner's).
//  - withdraw: a fault in it: the owner takes the tag back, here and on the remote, with their reason.
//  - after, run again: a fault in the check itself, once it is mended in release.json, which is read as it lies.
// GitHub is asked through gh (opts.gh, a command or a command and its first arguments) for runs of the tag that wait,
// and, after a failure, for npm's own words when it refused the publish workflow. No gh, or no answer: neither is said.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, sh, lastLine } from './request.mjs';
import { readManifest, fill, ownerSteps } from './checks.mjs';
import { save, stateOf, held, heldElsewhere, supersededBy, when, publishedButNotServed, howToWithdraw, codeOf, hookWired } from './state.mjs';
import { load, yesHolds, inSession } from './approve.mjs';
import { typed } from './yes.mjs';
import { npmName, trustLeft, trustValidated, TRUST_HOURS } from './trust.mjs';
import { post } from './post.mjs';
import { ghCommand } from '../gh-cmd.mjs';

const plainCli = (a) => `sawbuck ${a}`;
const now = () => Date.now() / 1000;
const sleepS = (s) => { if (s > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.round(s * 1000)); };
const BYTES = 'the registry serves the bytes the checks before release ran against';

function receiptHead(r, title, asks) {
  return `---\nhandoff: ${r.session}\nfrom: sawbuck\nasks: ${asks}\n---\n# ${r.name} ${r.version}: ${title}\n\nSawbuck's receipt for release request ${r.id}, written ${when(now())}. Nothing in it is private.\n\n`;
}

/** gh with an argument array, in the repository: its output, or null when it could not run or ended with an error. */
function ghSays(r, args, opts, timeoutS = 60) {
  const { env = process.env, gh = ghCommand() } = opts; const [cmd, ...pre] = Array.isArray(gh) ? gh : [gh];
  const p = spawnSync(cmd, [...pre, ...args], { cwd: r.repo, env, encoding: 'utf8', timeout: timeoutS * 1000, maxBuffer: 64 << 20, windowsHide: true });
  return p.status === 0 ? p.stdout ?? '' : null;
}

/** GitHub Actions runs for the release's tag that wait on a protected environment (the owner as its required reviewer):
 * [[workflow, url]]. A publish waiting there has not failed; it waits for the owner (promptwheel 0.8.23, 2026-12-06:
 * its checks after release ran out of time and wrote a FAILED receipt while the publish waited for his approval). */
export function waitingRunsGh(r, opts = {}) {
  try { return JSON.parse(ghSays(r, ['run', 'list', '--branch', r.tag, '--json', 'status,workflowName,url', '--limit', '20'], opts) || '[]').filter((x) => x?.status === 'waiting').map((x) => [x.workflowName ?? '?', x.url ?? '']); } catch { return []; }
}

/** npm's own words when it refused the publish workflow, or '': OIDC permission denied (its trusted publisher does not
 * allow this publish: never set, or lapsed) or E401 (no setting). ctxtree 0.2.13 and promptwheel 0.8.23, 2026-12-07. */
export function npmRefused(r, opts = {}) {
  let ids; try { ids = JSON.parse(ghSays(r, ['run', 'list', '--branch', r.tag, '--json', 'databaseId,conclusion', '--limit', '5'], opts) || '[]').filter((x) => x?.conclusion === 'failure').map((x) => x.databaseId).slice(0, 1); } catch { ids = []; }
  for (const id of ids) {
    const m = /(OIDC permission denied[^\n]*|E401[^\n]*Unable to authenticate[^\n]*)/.exec(ghSays(r, ['run', 'view', String(id), '--log-failed'], opts, 120) ?? '');
    if (m) return m[1].trim().slice(0, 160);
  }
  return '';
}

/** Learnt from a failure: when a failed check after release turned a tool off and the same tag later passes every check,
 * the fault was outside the repository, so automatic releases come back on by themselves, said and kept. */
export function autoLearned(store, req) {
  const r = store.get('auto', 0); const off = r?.off?.[req.name];
  if (!off || off.request !== req.id || !req.after_ok) return null;
  delete r.off[req.name];
  (r.back_on ??= {})[req.name] = { at: now(), was_off: off.why, by: 'Sawbuck', why: `release request ${req.id} (${req.tag}, the same commit) passed every check after release later: the fault was outside the repository` };
  store.put('auto', 0, r);
  return `automatic releases are on again for ${req.name}: ${req.tag} passed every check after release on the same commit, so the fault was outside the repository`;
}

/** Run the checks after release and write the receipt. Returns {ok, receipt, state, waiting, superseded}.
 * opts: env, cli, pollS (60), capHours (3), receipts (the folder), hand(session, path), waitingRuns(r) -> [[workflow,
 * url]] (GitHub through gh when left out), gh, integrity (the command that prints the registry's integrity for the
 * version: npm view by default). */
export function after(store, id, opts = {}) {
  const { env = process.env, cli = plainCli, pollS = 60, capHours = 3, hand } = opts;
  const waitingRuns = opts.waitingRuns ?? ((x) => waitingRunsGh(x, opts));
  const receipts = opts.receipts ?? join(store.dir, 'receipts');
  const r = load(store, id, cli);
  if (!r.tagged) throw new Error(`request ${r.id} is not tagged: there is nothing to check after`);
  const by = supersededBy(r, store);
  if (by) {   // one receipt that says so; its checks are not run: the newer version carries what this one held
    if (!r.superseded_receipt) {
      mkdirSync(receipts, { recursive: true }); const p = join(receipts, `receipt-release-${r.name}-${r.version}-replaced.md`);
      writeFileSync(p, receiptHead(r, by.version !== r.version ? `replaced by ${by.version}` : `released by release request ${by.id}`, 'none')
        + `- **What:** ${r.name} ${r.version}, the tag \`${r.tag}\` on commit ${r.commit}, tagged ${when(r.tagged)}\n- **Ended as:** ${stateOf(r, store, opts)}\n`
        + '- **Its checks after release** were not run: the newer version carries what this one held.\n');
      r.superseded_receipt = p; save(store, r, opts); hand?.(r.session, p);
    }
    return { ok: false, superseded: true, receipt: r.superseded_receipt, state: stateOf(r, store, opts) };
  }
  const m = readManifest(r.repo); const checks = [...(m.after ?? [])];
  if (r.integrity) checks.push({ what: BYTES, bytes: true, run: opts.integrity ?? `npm view ${r.package}@${r.version} dist.integrity` });
  const mins = Number(m.after_minutes ?? 30) * 60;
  let end = Math.max(r.tagged, r.waiting ? now() : 0) + mins; delete r.waiting;   // an approved waiting publish gets its full time again
  const cap = now() + capHours * 3600; let published = null; const res = new Map();
  const empty = mkdtempSync(join(tmpdir(), 'release-after-'));
  try {
    for (;;) {
      for (const c of checks) {
        if (res.get(c.what)?.ok) continue;
        const x = sh(fill(c.run, r), c.in === 'repo' ? r.repo : empty, { timeoutS: 600, env: { ...env, SAWBUCK_RELEASE_REPO: r.repo, RL_REPO: r.repo } });
        const ok = c.bytes ? x.rc === 0 && lastLine(x) === r.integrity : x.rc === 0;
        res.set(c.what, { what: fill(c.what, r), ok, said: c.bytes && x.rc === 0 && !ok ? `the registry serves ${lastLine(x)}, the checks ran against ${r.integrity}` : x.out.slice(-400), at: now(), final: Boolean(c.stops) && x.rc !== 0 && x.rc !== 75 });
      }
      const stopped = [...res.values()].find((x) => x.final);
      if (stopped) {
        for (const c of checks) {
          const x = res.get(c.what);
          if (!x || (!x.ok && x !== stopped)) res.set(c.what, { what: fill(c.what, r), ok: false, said: `not waited for: "${stopped.what}" failed for good`, at: now(), final: false });
        }
      }
      const gates = checks.filter((c) => c.stops).map((c) => res.get(c.what));
      if (gates.length && published === null && gates.every((x) => x?.ok)) { published = now(); end = Math.max(end, published + mins); }
      const pending = gates.length && published === null && !stopped;   // the publish has not ended: its time has not started
      if (stopped || [...res.values()].every((x) => x.ok) || (now() >= end && !(pending && now() < cap))) break;
      sleepS(pollS);
    }
  } finally { rmSync(empty, { recursive: true, force: true }); }

  r.after = [...res.values()]; r.after_ok = r.after.every((x) => x.ok);
  if (m.moving_tag && r.after_ok && !r.moved) {   // the one tag moved: forced, that ref alone, once the release passed
    const mt = String(m.moving_tag).replaceAll('{major}', r.version.split('.')[0]);
    const a = git(r.repo, ['tag', '-f', mt, r.commit], env); const b = a.rc ? a : git(r.repo, ['push', '--force', r.remote, `refs/tags/${mt}`], env);
    r.moved = { tag: mt, ok: b.rc === 0, said: b.rc ? b.out.slice(-200) : '' };
    r.after.push({ what: `the moving tag ${mt} points at this release`, ok: b.rc === 0, said: r.moved.said, at: now(), final: false });
    r.after_ok = r.after_ok && b.rc === 0;
  }
  if (r.after_ok && m.after_release?.length) {   // each once, under the same yes; one that fails runs again at the next after
    const done = (r.after_release ??= {});
    for (const cmd of m.after_release) {
      const c = fill(cmd, r); if (done[c]?.ok) continue;
      const x = sh(c, r.repo, { timeoutS: 1800, env }); done[c] = { ok: x.rc === 0, said: x.rc ? `exit ${x.rc}: ${x.out.slice(-300)}` : '', at: now() };
      r.after.push({ what: `after the release: ${c}`, ok: x.rc === 0, said: done[c].said, at: now(), final: false });
    }
    r.after_ok = r.after_ok && Object.values(done).every((x) => x.ok);
  }
  if (!r.after_ok) {
    const wr = waitingRuns(r) ?? [];
    if (wr.length) { r.waiting = wr.map(([workflow, url]) => ({ workflow, url, at: now() })); save(store, r, opts); return { ok: false, waiting: true, state: stateOf(r, store, opts) }; }
  }
  mkdirSync(receipts, { recursive: true }); const p = join(receipts, `receipt-release-${r.name}-${r.version}.md`);
  const refused = r.after_ok ? '' : npmRefused(r, opts); const pkgName = npmName(r.repo); const steps = ownerSteps(m, r);
  const txt = receiptHead(r, r.after_ok ? 'released, every check after release passed' : 'TAGGED, and a check after release FAILED', r.after_ok ? 'none' : r.session)
    + `- **What:** ${r.name} ${r.version}, the tag \`${r.tag}\` on commit ${r.commit} (${r.remote}/${r.branch})\n`
    + `- **The owner's yes** (${when(r.approved.at)}): "${r.approved.said}"\n- **Tagged and pushed:** ${when(r.tagged)}, by Sawbuck\n\n`
    + '## Checks before release, on that commit\n\n' + r.steps.map((x) => `- ${x.ok ? 'ok' : 'NOT ok'}: ${x.what}`).join('\n') + '\n\n'
    + '## Checks after release\n\n' + (r.after.map((x) => `- ${x.ok ? 'ok' : 'FAILED'}: ${x.what}${x.ok ? '' : `\n\n\`\`\`\n${x.said}\n\`\`\``}`).join('\n') || '- the repository names no checks after release') + '\n'
    + (steps.length ? `\n## The owner's tasks, by hand\n\n${steps.map((l) => `- ${l}`).join('\n')}\n` : '')
    + (r.after_ok ? '' : publishedButNotServed(r)
      ? `\n## What now\n\n- The publish ran and passed; a registry does not serve the version yet. If it waits there as a staged version, approve it, then \`${cli(`release after ${r.id}`)}\`. Again would run a publish that already passed.\n`
      : `\n## What now\n\n- The fault is outside the repository (a registry's form, a service): \`${cli(`release again ${r.id}`)}\` publishes the same tag again${m.again ? '' : ' (release.json names no "again" command yet)'}.\n- The fault is in the repository: the owner's \`${cli(`release withdraw ${r.id} --said "..."`)}\` takes the tag back, or the next version number.\n- The fault is in the check itself: mend it in ${join(r.repo, 'release.json')}, then \`${cli(`release after ${r.id}`)}\` runs the checks after release again.\n`)
    + (refused ? `\n## npm refused the workflow\n\n- npm said: \`${refused}\`. Its trusted publisher for ${pkgName ?? 'the package'} does not allow this publish: never set, or set and unused for ${TRUST_HOURS} h, when npm closes it. The owner sets it at npm (their login and 2FA) and \`${cli(`release trust ${pkgName ?? 'PACKAGE'}`)}\` records it; then \`${cli(`release again ${r.id}`)}\`.\n` : '')
    + (r.again?.length ? r.again.map((a) => `\n- publish run again ${when(a.at)}: ${a.ok ? 'started' : 'not started'}`).join('') + '\n' : '')
    + (!r.after_ok && m.way_back?.length ? `\n## The way back, if this release has to go\n\n${m.way_back.map((w) => `- ${fill(w, r)}`).join('\n')}\n` : '');
  writeFileSync(p, txt); r.receipt = p; save(store, r, opts); hand?.(r.session, p);
  const pkg = npmName(r.repo);   // a publish went through npm's setting once the release passed: it no longer lapses
  if (pkg && r.after_ok && trustLeft(store, pkg) !== null) trustValidated(store, pkg);
  const learnt = r.after_ok ? autoLearned(store, r) : null;
  let posted = null;   // the GitHub release, once released, when release.json asks for one
  if (r.after_ok && m.github_release && !store.get('req', r.id).github_release) { try { posted = post(store, r.id, opts).said; } catch (e) { posted = e.message; } }
  return { ok: r.after_ok, receipt: p, state: stateOf(store.get('req', r.id), store, opts), ...(learnt ? { learnt } : {}), ...(posted ? { posted } : {}) };
}

/** The same tag publishes again (a fault outside the repository): only after a failed check after release, not paused,
 * on a yes that still holds and is still the owner's act, with the tag on the remote still at the commit. */
export function again(store, id, opts = {}) {
  const { env = process.env, cli = plainCli, yesHours = 24 } = opts;
  const r = load(store, id, cli); const m = readManifest(r.repo); const i = r.id;
  if (!r.tagged || r.withdrawn) throw new Error(`request ${i} is not tagged: there is no publish to run again`);
  if (supersededBy(r, store)) throw new Error(`request ${i} is ${stateOf(r, store, opts)}`);
  if (!r.receipt) throw new Error(`release request ${i} has had no checks after release yet: ${cli(`release after ${i}`)}`);
  if (r.after_ok) throw new Error(`release request ${i} is released: every check after release passed`);
  const pause = held(store) ?? heldElsewhere(env); if (pause) throw new Error(pause);
  if (!m.again) throw new Error('release.json names no "again" (the command that starts the publish on the same tag, e.g. gh workflow run publish.yml --ref {tag})');
  const age = (now() - r.approved.at) / 3600;
  if (age > yesHours) throw new Error(`the yes is ${Math.round(age)} hours old (it keeps ${yesHours}): the owner gives it again, ${cli(`release approve ${i} --said "..."`)}`);
  yesHolds(r, 'run again');
  const deref = git(r.repo, ['ls-remote', '--tags', r.remote, `refs/tags/${r.tag}^{}`], env).out.split(/\s+/)[0];
  const there = deref || git(r.repo, ['ls-remote', '--tags', r.remote, `refs/tags/${r.tag}`], env).out.split(/\s+/)[0];
  if (there !== r.commit) throw new Error(`${r.tag} on ${r.remote} is not at ${String(r.commit).slice(0, 10)} any more: nothing is run`);
  const x = sh(fill(m.again, r), r.repo, { timeoutS: 600, env });
  (r.again ??= []).push({ at: now(), ok: x.rc === 0, said: x.out.slice(-300), yes: r.approved.said });
  delete r.receipt; delete r.after_ok; r.tagged = now();   // the checks' minutes count from this publish
  save(store, r, opts);
  return { ok: x.rc === 0, said: `request ${i}: the publish of ${r.tag} is ${x.rc === 0 ? 'started again' : `NOT started: ${x.out.slice(-300)}`}`, state: stateOf(r, store, opts) };
}

/** The owner takes back the tag of a release that could not publish, here and on the remote, with their reason. Inside a
 * session only on their withdraw line (the hook's record, under two hours old, still in the transcript). */
export function withdraw(store, id, said, opts = {}) {
  const { env = process.env, cli = plainCli, settings } = opts;
  const r = load(store, id, cli); const i = r.id; const w = r.withdraw_yes;
  if (inSession(env)) {
    if (!(w && typed(w) && now() - w.at < 7200)) throw new Error(`taking a release's tag back is the owner's own act: ${howToWithdraw(codeOf(r), cli(`release withdraw ${i} --said "..."`), { wired: hookWired(settings) })}`);
    said = w.said;
  }
  if (!String(said ?? '').trim()) throw new Error('say why, in the owner\'s words: --said "..."');
  if (!r.tagged || r.withdrawn) throw new Error(`request ${i} has no tag to take back`);
  if (r.after_ok) throw new Error(`release request ${i} is released, every check after release passed: its tag stays. The next version is the way`);
  const x = git(r.repo, ['push', r.remote, `:refs/tags/${r.tag}`], env);
  if (x.rc && !x.out.includes('remote ref does not exist')) {
    const rule = /rule|protected|GH013|cannot delete|denied/i.test(x.out);
    throw new Error(`${r.remote} does not let ${r.tag} go${rule ? ': a rule there protects version tags, and the owner lifts it first (or the next version number is the way)' : ''}. Nothing was changed here. It said: ${x.out.slice(-300)}`);
  }
  git(r.repo, ['tag', '-d', r.tag], env); r.withdrawn = { said: String(said).trim(), at: now() }; save(store, r, opts);
  return { said: `request ${i}: ${r.tag} is taken back, here and on ${r.remote}. If a registry took ${r.version}, that number is used up there.`, state: stateOf(r, store, opts) };
}
