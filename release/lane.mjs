// The release part's commands: the entry Sawbuck's switch calls (`sawbuck release ...`, `sawbuck pause ...`), a port
// of release-lane.py's main, status, show and history. Zero dependencies. Each command returns its exit code; what it
// says goes to io.out (and errors to io.err), so the switch and the tests read it alike.
//   sawbuck release request REPO [--version X.Y.Z] [--branch B] [--allow "the owner's reason"]
//   sawbuck release rehearse REPO [--version X.Y.Z]
//   sawbuck release notes REPO [--version X.Y.Z]   the notes name each change to what ships since the last release
//   sawbuck release init REPO                 a drafted release.json and publish workflow (the release step of `sawbuck init`)
//   sawbuck release bump REPO X.Y.Z [--from OLD]
//   sawbuck release ask ID                     the question for the session to put to the owner, as JSON
//   sawbuck release approve ID --said "..."   (a terminal of the owner's own)  |  approve ID --answered (the session)
//   sawbuck release tag ID | check ID | after ID | again ID | withdraw ID [--said "..."]
//   sawbuck release status [ID] | history ID | post ID [--notes FILE]
//   sawbuck release request-group FILE [--version NAME=X.Y.Z ...] | rehearse-group FILE  (then approve, ask, tag, status S<n>)
//   sawbuck release hook                       Claude Code's UserPromptSubmit hook: the event on stdin
//   sawbuck release auto ask | allow --answered | off [TOOL] | on TOOL --said "..." | run REPO | all ROOT [--dry] | status
//   sawbuck release trust [PACKAGE [--at "YYYY-MM-DD HH:MM"] [--repo OWNER/REPO]]
//   sawbuck pause until "YYYY-MM-DD HH:MM" --said "..."  |  pause off  |  pause merges [add|drop OWNER/REPO]
// Exit codes: 0 done; 1 not done (a check failed, a refusal said); 3 waiting (a publish waits for the owner's approval);
// 64 a command that does not read.
import { openStore, defaultDir } from './store.mjs';
import { request, notesCheck } from './request.mjs';
import { rehearse } from './rehearse.mjs';
import { askOf, approve, approveAnswered, hook, load } from './approve.mjs';
import { tag, check } from './tag.mjs';
import { after, again, withdraw } from './after.mjs';
import { pause, pauseOff } from './pause.mjs';
import { switchFor, catchUp, listed, remember, forget } from './automerge.mjs';
import { stateOf, held, heldElsewhere, supersededBy, when } from './state.mjs';
import { shipsFiles } from './checks.mjs';
import { autoAsk, autoAllow, autoOff, autoOn, autoRun, autoAll } from './auto.mjs';
import { trustSet, trustLeft, TRUST_HOURS } from './trust.mjs';
import { parseUntil } from './pause.mjs';
import { post } from './post.mjs';
import { init, bump } from './init.mjs';
import { requestGroup, rehearseGroup, groupShow, groupLoad, approveGroup, approveGroupAnswered, askGroupOf, tagGroup } from './groups.mjs';

const plainCli = (a) => `sawbuck ${a}`;

/** The lines that show a request: its steps, what ships against the last release, and where it stands. */
export function show(r, store, opts = {}) {
  const more = (xs, n) => (xs.length > n ? [`    and ${xs.length - n} more`] : []);
  const out = [`request ${r.id}: ${r.name} ${r.version || '?'} at ${String(r.commit).slice(0, 10)} (${r.repo})`];
  for (const s of r.steps) out.push(`  ${s.skipped ? '--    ' : s.ok ? 'ok    ' : 'NOT ok'} ${s.what}${s.said && (!s.ok || s.skipped || s.note) ? `: ${s.said}` : ''}`);
  if ('since' in r) {
    out.push(`  against ${r.since}, the last release: ${r.ships_new.length} files new in what ships, ${r.ships_gone.length} gone`);
    out.push(...r.ships_new.slice(0, 15).map((l) => `    + ${l}`), ...more(r.ships_new, 15), ...r.ships_gone.slice(0, 15).map((l) => `    - ${l}`), ...more(r.ships_gone, 15));
  }
  if (r.ships) { const fs = shipsFiles(r.ships); out.push(`  it would ship (${fs.length} files):`, ...fs.slice(0, 25).map((l) => `    ${l}`), ...more(fs, 25)); }
  if (store) out.push(`  ${stateOf(r, store, opts)}`);   // a rehearsal's request has no store left to stand in
  return out;
}

function flags(args, allowed) {
  const o = {}; const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      if (!allowed.includes(args[i])) throw Object.assign(new Error(`what is ${args[i]}?`), { code: 64 });
      const k = args[i].slice(2); const boolean = ['dry', 'answered'].includes(k);
      if (!boolean && i + 1 >= args.length) throw Object.assign(new Error(`${args[i]} needs a value`), { code: 64 });
      o[k] = boolean ? true : args[++i];
    } else rest.push(args[i]);
  }
  return [rest, o];
}

/** `sawbuck release ...`. io: {env, out(line), err(line), stdin (text), store, cli, settings, sawbuck, hand, ...}:
 * the rest is handed to the modules as their options. */
export async function release(args, io = {}) {
  const env = io.env ?? process.env; const out = io.out ?? ((l) => process.stdout.write(`${l}\n`)); const err = io.err ?? ((l) => process.stderr.write(`${l}\n`));
  const cli = io.cli ?? plainCli; const store = io.store ?? openStore(defaultDir(env));
  const [cmd, ...a] = args;
  // a pause switches auto-merge where the owner listed it (automerge.mjs); the hook's lines join its one JSON answer
  const told = []; const tell = (ls) => { if (cmd === 'hook') told.push(...ls); else for (const l of ls) out(`sawbuck pause: ${l}`); };
  const opts = { ...io, env, cli, store, onPause: (doc) => tell(switchFor(store, doc, { ...io, env })) };
  try {
    if (cmd !== 'notes') tell(catchUp(store, { ...io, env }));   // notes only reads: it changes nothing, not even what a pause left
    switch (cmd) {
      case 'request': {
        const [[repo, extra], f] = flags(a, ['--version', '--branch', '--allow']);
        if (!repo || extra) break;
        const r = request(repo, { ...opts, given: f.version, fromBranch: f.branch, allow: f.allow });
        show(r, store, opts).forEach((l) => out(l)); return r.ok ? 0 : 1;
      }
      case 'rehearse': {
        const [[repo, extra], f] = flags(a, ['--version']); if (!repo || extra) break;
        const o = rehearse(repo, { ...opts, given: f.version });
        if (o.request) show(o.request, null, opts).forEach((l) => out(l));
        o.said.forEach((l) => out(l)); return o.ok ? 0 : 1;
      }
      case 'ask': {
        if (!a.length || a.length > 4) break;
        const qs = a.map((i) => {
          if (/^S\d+$/i.test(i)) { const x = groupLoad(store, i, cli); if (!x.ok) throw new Error(`release group ${i} has a release whose checks before release did not pass: there is nothing to approve`); if (x.approved) throw new Error(`release group ${i} is approved already`); return askGroupOf(store, x).dialog; } const r = load(store, i, cli); if (supersededBy(r, store)) throw new Error(`request ${i} is ${stateOf(r, store, opts)}`); if (!r.ok) throw new Error(`release request ${i} did not pass its checks before release: there is nothing to approve`); if (r.tagged || r.withdrawn) throw new Error(`request ${i} is ${r.tagged ? 'tagged' : 'withdrawn'} already`); return askOf(r).dialog; });
        out(JSON.stringify({ questions: qs }, null, 1)); return 0;
      }
      case 'approve': {
        const [[id, extra], f] = flags(a, ['--said', '--answered']); if (!id || extra || (!f.answered && f.said === undefined)) break;
        if (/^S\d+$/i.test(id)) { (f.answered ? approveGroupAnswered(store, id, opts) : approveGroup(store, id, f.said, opts)).forEach((l) => out(l)); return 0; }
        out(`  ${f.answered ? approveAnswered(store, id, opts) : approve(store, id, f.said, opts)}`); return 0;
      }
      case 'notes': {
        const [[repo, extra], f] = flags(a, ['--version']);
        if (!repo || extra) break;
        const c = notesCheck(repo, { ...opts, given: f.version });
        c.said.forEach((l) => out(l)); return c.ok ? 0 : 1;
      }
      case 'tag': {
        if (a.length !== 1) break;
        if (/^S\d+$/i.test(a[0])) { const o = tagGroup(store, a[0], opts); o.said.forEach((l) => out(l)); return o.ok ? 0 : 1; }
        tag(store, a[0], opts).forEach((l) => out(l)); return 0;
      }
      case 'request-group': case 'rehearse-group': {
        const [file, ...rest] = a; if (!file || rest.length % 2) break; const versions = {};
        for (let k = 0; k < rest.length; k += 2) { if (rest[k] !== '--version' || !rest[k + 1].includes('=')) throw Object.assign(new Error('--version NAME=X.Y.Z'), { code: 64 }); const [nm, v] = rest[k + 1].split('='); versions[nm] = v; }
        if (cmd === 'rehearse-group') { const o = rehearseGroup(file, { ...opts, versions }); o.said.forEach((l) => out(l)); return o.ok ? 0 : 1; }
        const { group } = requestGroup(store, file, { ...opts, versions }); groupShow(store, group, opts).forEach((l) => out(l)); return group.ok ? 0 : 1;
      }
      case 'check': { if (a.length !== 1) break; const c = check(store, a[0], opts); out(`sawbuck release check ${a[0]}: ${c.said}`); return c.ok ? 0 : 1; }
      case 'after': {
        if (a.length !== 1) break; const o = after(store, a[0], opts);
        const r = store.get('req', a[0]); for (const x of r?.after ?? []) out(`  ${x.ok ? 'ok    ' : o.waiting ? 'not yet' : 'FAILED'} ${x.what}`);
        if (o.learnt) out(`  ${o.learnt}`); if (o.posted) out(`  ${o.posted}`); out(`  ${o.state}`); return o.waiting ? 3 : o.ok ? 0 : 1;
      }
      case 'again': { if (a.length !== 1) break; const o = again(store, a[0], opts); out(o.said); out(`  ${o.state}`); return o.ok ? 0 : 1; }
      case 'withdraw': { const [[id, extra], f] = flags(a, ['--said']); if (!id || extra) break; const o = withdraw(store, id, f.said ?? '', opts); out(o.said); out(`  ${o.state}`); return 0; }
      case 'status': {
        if (a.length > 1) break;
        const h = held(store) ?? heldElsewhere(env); if (h) out(`${h}\n`);
        if (a.length === 1) { (/^S\d+$/i.test(a[0]) ? groupShow(store, groupLoad(store, a[0], cli), opts) : show(load(store, a[0], cli), store, opts)).forEach((l) => out(l)); return 0; }
        for (const x of store.every('set').reverse().slice(0, 5)) { groupShow(store, x, opts).forEach((l) => out(l)); out(''); }
        const rs = store.every('req').reverse().slice(0, 20);
        if (!rs.length) out('sawbuck release: no release requests yet');
        for (const r of rs) out(`${String(r.id).padStart(3)} ${r.name} ${String(r.version || '?').padEnd(10)} ${String(r.commit).slice(0, 10)}  ${stateOf(r, store, opts)}`);
        return 0;
      }
      case 'init': { if (a.length !== 1) break; init(a[0], opts).said.forEach((l) => out(l)); return 0; }
      case 'bump': { const [[repo, neu, extra], f] = flags(a, ['--from']); if (!repo || !neu || extra) break; const o = bump(repo, neu, { ...opts, old: f.from }); o.said.forEach((l) => out(l)); return o.ok ? 0 : 1; }
      case 'post': { const [[id, extra], f] = flags(a, ['--notes']); if (!id || extra) break; out(post(store, id, { ...opts, notes: f.notes }).said); return 0; }
      case 'history': { if (a.length !== 1) break; load(store, a[0], cli); for (const h of store.history('req', a[0])) out(`${when(h.at, true)} ${h.state}`); return 0; }
      case 'hook': {
        if (a.length) break; let o = await hook(store, io.stdin ?? '', opts);
        if (told.length) { const m = `sawbuck pause: ${told.join('; ')}`; o = o ? { ...o, systemMessage: `${o.systemMessage}\n${m}` } : { systemMessage: m }; }
        if (o) out(JSON.stringify(o)); return 0;
      }
      case 'auto': {
        const [sub, ...b] = a;
        if (sub === 'ask' && !b.length) { out(JSON.stringify(autoAsk(), null, 1)); return 0; }
        if (sub === 'allow' && b.length === 1 && b[0] === '--answered') { out(autoAllow(store, opts)); return 0; }
        if (sub === 'off' && b.length <= 1) { out(autoOff(store, b[0] ?? null)); return 0; }
        if (sub === 'on' && b.length === 3 && b[1] === '--said') { out(autoOn(store, b[0], b[2], opts)); return 0; }
        if (sub === 'run' && b.length === 1) { const o = autoRun(store, b[0], opts); o.said.forEach((l) => out(l)); return o.released ? (o.after?.ok === false && !o.after?.waiting ? 1 : 0) : 1; }
        if (sub === 'all' && (b.length === 1 || (b.length === 2 && b[1] === '--dry'))) { autoAll(store, b[0], { ...opts, dry: b[1] === '--dry' }).forEach((l) => out(l)); return 0; }
        if (sub === 'status' && !b.length) { out(JSON.stringify(store.get('auto', 0) ?? { on: false }, null, 1)); return 0; }
        break;
      }
      case 'trust': {
        if (!a.length) {
          for (const [pkg, x] of Object.entries(store.get('trust', 0) ?? {}).sort()) {
            const left = trustLeft(store, pkg);
            out(`${pkg}: set ${when(x.set, true)}, ${left === null ? 'validated by a publish' : left > 0 ? `${Math.round(left)} h left to publish through it` : 'LAPSED: set it again before a release'}`);
          }
          return 0;
        }
        const [[pkg, extra], f] = flags(a, ['--at', '--repo']); if (!pkg || extra) break;
        const at = f.at ? parseUntil(f.at) : Date.now() / 1000; trustSet(store, pkg, at, f.repo ?? '');
        out(`${pkg}: npm's trusted publisher set ${when(at, true)}: a publish through it within ${TRUST_HOURS} h validates it`); return 0;
      }
      default: break;
    }
    err(`sawbuck release: that does not read. ${cli('release request REPO')}, approve ID --said "...", tag ID, after ID, status, ... (the header of lane.mjs lists them)`);
    return 64;
  } catch (e) {
    err(`sawbuck release: ${e.message}`); return e.code === 64 ? 64 : 1;
  }
}

/** `sawbuck pause until "YYYY-MM-DD HH:MM" --said "..."`, `sawbuck pause off`, and `sawbuck pause merges [add|drop
 * OWNER/REPO]`: the repositories a pause takes out of auto-merge (automerge.mjs). */
export async function pauseCommand(args, io = {}) {
  const env = io.env ?? process.env; const out = io.out ?? ((l) => process.stdout.write(`${l}\n`)); const err = io.err ?? ((l) => process.stderr.write(`${l}\n`));
  const store = io.store ?? openStore(defaultDir(env)); const tell = (ls) => { for (const l of ls) out(`sawbuck pause: ${l}`); };
  const opts = { ...io, env, store, onPause: (doc) => tell(switchFor(store, doc, { ...io, env })) };
  try {
    // `until` and `off` settle auto-merge themselves: putting it back first, even briefly, could merge a ready pull request
    if (args[0] !== 'until' && args[0] !== 'off') tell(catchUp(store, { ...io, env }));
    if (args[0] === 'merges') {
      if (args.length === 3 && args[1] === 'add') { out(`sawbuck pause: ${remember(store, args[2])}`); return 0; }
      if (args.length === 3 && args[1] === 'drop') { out(`sawbuck pause: ${forget(store, args[2])}`); return 0; }
      if (args.length === 1) {
        const { repos, off } = listed(store);
        out(repos.length ? `sawbuck pause: a pause takes these repositories' pull requests out of auto-merge until it ends: ${repos.join(', ')}` : 'sawbuck pause: a pause leaves auto-merge alone everywhere (sawbuck pause merges add OWNER/REPO, or the question after sawbuck init\'s merge step)');
        for (const [slug, x] of Object.entries(off)) out(`  ${slug}: off now${x.prs?.length ? `, holding ${x.prs.map((p) => `#${p.number}`).join(', ')}` : ''}`);
        return 0;
      }
      err('sawbuck pause: pause merges, pause merges add OWNER/REPO, or pause merges drop OWNER/REPO'); return 64;
    }
    if (args.length === 1 && args[0] === 'off') { const wasOn = Boolean(held(store)); const said = pauseOff(store, opts); const other = heldElsewhere(env);
      out(`sawbuck pause: ${other ? `${wasOn ? 'your pause of Sawbuck\'s releases is ended' : 'Sawbuck\'s releases were not paused'}; ${other}` : said}`); return 0; }
    if (args.length === 4 && args[0] === 'until' && args[2] === '--said') { out(`sawbuck pause: ${pause(store, args[1], args[3], opts)}`); return 0; }
    if (!args.length) { out(`sawbuck pause: ${held(store) ?? heldElsewhere(env) ?? 'releases are not paused'}`); return 0; }
    err('sawbuck pause: pause until "YYYY-MM-DD HH:MM" --said "the owner\'s words", or pause off'); return 64;
  } catch (e) { err(`sawbuck pause: ${e.message}`); return 1; }
}
