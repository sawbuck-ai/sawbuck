// Automatic releases: the release part of the one install (SPEC-v2.md, property 5), a port of release-lane.py's auto
// ask, allow, off, on, learned, last_released, auto_checks, auto_one, auto_worktree, auto_run and auto_all.
//
// They start only after the owner chose them in the session's dialog (the question word for word, his own answer in the
// main conversation, never runwatch's), and only for patch and minor versions. Every automatic check must pass: on,
// their answer still in the transcript it was recorded from, and on for this tool; not paused; a release before this one, and a step that is not major; the commit unchanged for
// settleHours (2) on its branch; at most one a day for the tool; npm's trusted publisher not lapsed; no install script
// added or changed, no new runtime dependency, the same commands; nothing new at the repository's top; no secret in
// what changed and ships; size under half again. Then the checks before release, which must hold a CI step and
// Sawbuck's passed; then a rehearsal; then the yes is the owner's standing rule, the tag, and the checks after release.
// A failed check after release turns them off for that tool, and the same tag passing later turns them back on.
// A tool runs from a worktree of its own at its branch's tip, never the checkout a person or a wave may stand on.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname, relative, sep, resolve as absolute } from 'node:path';
import { realpathSync } from 'node:fs';
import { git, sh, request, resolveRepo, tagTaken, lastLine } from './request.mjs';
import { readManifest, tagFor, versionReads, shipsFiles } from './checks.mjs';
import { held, heldElsewhere } from './state.mjs';
import { recordYes, sessionTranscript, sessionsFolder } from './approve.mjs';
import { answerRows, chose, promptRows, typed } from './yes.mjs';
import { tag } from './tag.mjs';
import { after, autoLearned } from './after.mjs';
export { autoLearned };
import { rehearse } from './rehearse.mjs';
import { npmName, trustLeft, TRUST_HOURS } from './trust.mjs';

const plainCli = (a) => `sawbuck ${a}`;
const now = () => Date.now() / 1000;
const two = (x) => String(x).padStart(2, '0');
const stamp = (t) => { const d = new Date(t * 1000); return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };

export const AUTO_Q = 'Let Sawbuck release every tool in it without asking you, for patch and minor versions, once every automatic check passes: '
  + 'the checks before release (tests, CI on every system, Sawbuck passed), a rehearsal, no new install scripts or runtime dependencies, '
  + 'size under half again, no secrets in what ships, unchanged for two hours on its branch, at most one a day per tool? '
  + 'A major version, a failed check, a failed check after release or paused releases still stop it and come to you.';
export const AUTO_YES = 'Allow automatic releases';
export const SECRETS = /github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----|xox[baprs]-[A-Za-z0-9-]{10,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{40,}|AIza[0-9A-Za-z_-]{35}/;
const EXAMPLE_KEYS = /AKIA[0-9A-Z]{9}EXAMPLE/g;   // keys published as examples in their makers' documentation, never live

const rule = (store) => store.get('auto', 0);

/** Why the owner's answer behind the standing rule can't be read back, or ''. The store alone is no proof: whoever can
 * write it could turn automatic releases on. So the record must name an answer in a session's transcript, and that very
 * row must still be a person's AUTO_YES to AUTO_Q: their yes to another question is not this one. Read at each check,
 * never kept. If AUTO_Q's words ever change, accept the older ones here too, or every rule given to them stops. */
export function autoUnread(r, opts = {}) {
  const { env = process.env, projects = sessionsFolder(env) } = opts; const via = r?.via ?? {};
  if (via.how !== 'answer' || via.line !== AUTO_YES || via.question !== AUTO_Q) return "the record names no answer of the owner's to Sawbuck's question";
  let at; try { at = realpathSync.native(String(via.transcript)); } catch { return 'the transcript the record names is gone (Claude Code deletes old ones)'; }
  let folder; try { folder = realpathSync.native(projects); } catch { folder = null; }
  if (!folder || !at.startsWith(folder + sep)) return "the record names a file that is not a session's transcript";
  return typed({ ...via, transcript: at }, env) ? '' : "the owner's answer is not in the transcript the record names";
}

/** The standing rule, put to the owner as a choice, word for word. */
export const autoAsk = () => ({ questions: [{ question: AUTO_Q, header: 'Automatic', multiSelect: false, options: [
  { label: AUTO_YES, description: 'every tool, patch and minor, every check passing; you can still pause releases or turn it off' },
  { label: 'Not now', description: 'releases keep asking you' }] }] });

/** Record the rule from the owner's own answer in this session's transcript; chosen again, every tool comes back on
 * (said in back_on) and the day's releases are kept, so one a day still holds. */
export function autoAllow(store, opts = {}) {
  const { env = process.env } = opts;
  const t = sessionTranscript(env, opts.projects);
  if (!t) throw new Error('this session\'s transcript was not found (CLAUDE_CODE_SESSION_ID): auto allow runs in the session that asked');
  const row = answerRows(t.path, env).reverse().find((x) => chose(x, AUTO_Q, AUTO_YES));
  if (!row) throw new Error(`no answer in this session chose "${AUTO_YES}" for Sawbuck's question (${(opts.cli ?? plainCli)('release auto ask')}): nothing recorded`);
  const old = rule(store) ?? {}; const back = { ...(old.back_on ?? {}) };
  for (const [tool, o] of Object.entries(old.off ?? {})) back[tool] = { at: now(), was_off: o?.why, by: "the owner's choice of automatic releases, again" };
  store.put('auto', 0, { bump: 'minor', tools: '*', said: `chose "${AUTO_YES}" in the session`, at: now(), off: {}, done: { ...(old.done ?? {}) }, back_on: back,
    via: { by: 'a choice the owner answered in the session', how: 'answer', session: t.session, transcript: t.path, row: row.uuid, line: AUTO_YES, question: AUTO_Q } });
  return 'automatic releases are on, on the owner\'s choice: every tool, patch and minor, every check passing';
}

/** Off for one tool, or for all: any session may, since it only stops. request: the release whose failure turned it off. */
export function autoOff(store, tool = null, why = 'turned off', request = null) {
  const r = rule(store); if (!r) return 'automatic releases were not on';
  if (tool) (r.off ??= {})[tool] = { why, at: now(), ...(request ? { request } : {}) }; else r.all_off = { why, at: now() };
  store.put('auto', 0, r); return `automatic releases off${tool ? ` for ${tool}` : ''}: ${why}`;
}

/** Back on for one tool a failure turned off: the owner's own words, typed in this session, found in its transcript. */
export function autoOn(store, tool, said, opts = {}) {
  const { env = process.env } = opts;
  const t = sessionTranscript(env, opts.projects);
  if (!t) throw new Error('this session\'s transcript was not found (CLAUDE_CODE_SESSION_ID): auto on runs in the session the owner typed in');
  const row = promptRows(t.path).reverse().find((x) => x.kind === 'user' && x.origin === 'human' && !x.meta && x.line === String(said ?? '').trim());
  if (!row) throw new Error('the owner did not type that line in this session: nothing changed (--said takes their message\'s first line, word for word)');
  const r = rule(store); if (!r) throw new Error('automatic releases are not on');
  const off = (r.off ?? {})[tool]; if (!off) return `automatic releases were not off for ${tool}`;
  delete r.off[tool];
  (r.back_on ??= {})[tool] = { at: now(), was_off: off.why, by: "the owner's words", said, via: { how: 'typed', session: t.session, transcript: t.path, row: row.uuid, line: said } };
  store.put('auto', 0, r); return `automatic releases are on again for ${tool}, on the owner's words: "${said}"`;
}

const vparts = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(v ?? ''); return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4]] : null; };
const lt3 = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The highest version already tagged with the tool's pattern, lower than this one (tags fetched first), or null. */
export function lastReleased(repo, m, version, env = process.env) {
  git(repo, ['fetch', '-q', '--tags', m.remote ?? 'origin'], env);
  const pat = String(m.tag ?? 'v{version}'); const rx = new RegExp(`^${pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{version\\}', '(\\d+\\.\\d+\\.\\d+\\S*)')}$`);
  const nv = vparts(version); const vs = [];
  for (const t of git(repo, ['tag', '--list'], env).out.split('\n')) { const mm = rx.exec(t.trim()); if (mm && vparts(mm[1])) vs.push(mm[1]); }
  const lower = vs.filter((v) => { const p = vparts(v); return lt3(p, nv) < 0 || (lt3(p, nv) === 0 && v !== version); });
  return lower.sort((a, b) => { const pa = vparts(a); const pb = vparts(b); return lt3(pa, pb) || ((pa[3] === '') - (pb[3] === '')) || (pa[3] < pb[3] ? -1 : pa[3] > pb[3] ? 1 : 0); }).at(-1) ?? null;
}

/** [{what, ok, said}] for everything decided before the checks before release run. opts: env, settleHours (2),
 * sizeLast / sizeNow (the commands that print the last release's and this one's unpacked size). */
export function autoChecks(store, repo, m, version, opts = {}) {
  const { env = process.env, settleHours = 2 } = opts; const out = []; const add = (what, ok, said = '') => out.push({ what, ok: Boolean(ok), said });
  const r = rule(store); const name = m.name;
  add('automatic releases are on', r && !r.all_off, r ? (r.all_off?.why ?? '') : `never allowed: ${(opts.cli ?? plainCli)('release auto ask')}, then the owner's choice`);
  if (r) {
    const why = autoUnread(r, opts); const cli = opts.cli ?? plainCli;
    add("the owner's answer behind automatic releases reads back", !why, `${why}: ask them again (${cli('release auto ask')}, then ${cli('release auto allow --answered')})`);
  }
  if (r?.off?.[name]) add(`automatic releases are on for ${name}`, false, r.off[name].why);
  const pause = held(store) ?? heldElsewhere(opts.env); add('releases are not paused', !pause, pause ?? '');
  const last = lastReleased(repo, m, version, env); const nv = vparts(version); const lv = last ? vparts(last) : null;
  if (!lv) add('a release before this one', false, 'a first release comes to the owner');
  else {
    const step = nv[0] !== lv[0] ? 'major' : nv[1] !== lv[1] ? 'minor' : 'patch';
    add(`the step from ${last} to ${version} is ${step}`, step === 'patch' || (step === 'minor' && r?.bump === 'minor'), step === 'major' ? 'a major version comes to the owner' : '');
  }
  const age = (now() - Number(git(repo, ['log', '-1', '--format=%ct'], env).out || 0)) / 3600;
  add(`unchanged for ${settleHours} hours: the commit is ${age.toFixed(1)} h old`, age >= settleHours, 'time for the owner to pause releases');
  const done = r?.done?.[name] ?? 0;
  add('no automatic release of it in the last day', now() - done >= 86400, done ? `the last at ${stamp(done)}` : '');
  const lastTag = last ? tagFor(m, last) : null;
  const pkg = npmName(repo); const left = pkg ? trustLeft(store, pkg) : null;
  if (left !== null) add(left > 0 ? `npm's trusted publisher for ${pkg} is open: this release validates it (${Math.round(left)} h left)` : `npm's trusted publisher for ${pkg} is open`,
    left > 0, `it lapsed, unused for ${TRUST_HOURS} h after it was set: the owner sets it again at npm`);
  if (lastTag && existsSync(join(repo, 'package.json'))) {
    let old = {}; let neu = {};
    try { old = JSON.parse(git(repo, ['show', `${lastTag}:package.json`], env).out || '{}'); neu = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')); } catch { /* unread: compared as empty */ }
    const hooks = ['preinstall', 'install', 'postinstall', 'prepare'].filter((k) => neu.scripts?.[k] !== undefined && neu.scripts?.[k] !== old.scripts?.[k]);
    add('no install script added or changed', !hooks.length, hooks.join(', '));
    const deps = [...new Set(['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap((k) => Object.keys(neu[k] ?? {}).filter((d) => !(d in (old[k] ?? {})))))].sort();
    add('no new runtime dependency', !deps.length, deps.join(', '));
    add('its commands (bin) are the same', JSON.stringify(neu.bin) === JSON.stringify(old.bin), 'bin changed');
  }
  if (lastTag) {
    const top = (ref) => new Set(git(repo, ['ls-tree', '-r', '--name-only', ref], env).out.split('\n').filter(Boolean).map((x) => x.split('/')[0]));
    const was = top(lastTag); const newTop = [...top('HEAD')].filter((x) => !was.has(x)).sort();
    add('nothing new at the top of the repository', !newTop.length, newTop.slice(0, 8).join(', '));
    let changed = git(repo, ['diff', '--name-only', '--diff-filter=AM', `${lastTag}..HEAD`], env).out.split('\n').filter(Boolean);
    if (m.ships) {   // only what ships: a test fixture the package leaves out is not published
      const listed = sh(String(m.ships), repo, { timeoutS: 300, env, whole: true });
      if (listed.rc === 0 && listed.out) { const shipped = new Set(shipsFiles(listed.out)); changed = changed.filter((f) => shipped.has(f)); }
    }
    const hits = changed.filter((f) => { try { return SECRETS.test(readFileSync(join(repo, f), 'utf8').slice(0, 2_000_000).replace(EXAMPLE_KEYS, '')); } catch { return false; } });
    add('no secret in what changed since the last release', !hits.length, hits.slice(0, 8).join(', '));
  }
  if (String(m.ships ?? '').startsWith('npm pack') && last) {
    const a = sh(opts.sizeLast ?? `npm view ${pkg}@${last} dist.unpackedSize`, repo, { timeoutS: 60, env });
    const b = sh(opts.sizeNow ?? 'npm pack --dry-run --json --ignore-scripts', repo, { timeoutS: 300, env, whole: true });
    const wasN = Number(lastLine(a)); let nowN = Number(lastLine(b));
    if (!Number.isFinite(nowN)) { try { nowN = JSON.parse(b.stdout.slice(b.stdout.indexOf('[')))[0].unpackedSize; } catch { nowN = NaN; } }
    if (a.rc === 0 && b.rc === 0 && Number.isFinite(wasN) && Number.isFinite(nowN)) add(`size ${nowN} bytes, the last release ${wasN}`, nowN <= wasN * 1.5, 'more than half again');
    else add('its size could be compared', false, 'npm did not say the last release\'s size, or the pack\'s');
  }
  return out;
}

/** One tool, released without the owner's yes when every check passes: {released, said: [lines], checks, request}. */
export function autoOne(store, repoArg, opts = {}) {
  const { env = process.env } = opts; const said = [];
  const repo = realpathSync.native(absolute(resolveRepo(repoArg, store))); const m = readManifest(repo);
  if (m.release) return { released: false, said: [`auto: ${m.name}: its release is its own command, cut from a branch: not automatic yet`] };
  const v = m.version === 'ask' ? { rc: 1, out: '' } : sh(m.version, repo, { timeoutS: 120, env });
  const version = v.rc === 0 ? lastLine(v) : '';
  if (!versionReads(version)) return { released: false, said: [`auto: ${m.name}: its version does not read (a version in no file is said at a request, by hand)`] };
  const checks = autoChecks(store, repo, m, version, opts);
  for (const c of checks) said.push(`  ${c.ok ? 'ok    ' : 'NOT ok'} ${c.what}${c.said && !c.ok ? `: ${c.said}` : ''}`);
  if (!checks.every((c) => c.ok)) return { released: false, checks, said: [...said, `auto: ${m.name} ${version}: not released automatically`] };
  const r = request(repo, { ...opts, store });
  if (!r.ok) return { released: false, checks, request: r, said: [...said, `auto: ${m.name} ${version}: the checks before release did not pass`] };
  const ci = r.steps.some((s) => s.what.includes('CI passed')); const sb = r.steps.find((s) => s.what.startsWith("Sawbuck's check"))?.what ?? '';
  if (!ci || !/: passed \(/.test(sb)) return { released: false, checks, request: r, said: [...said, `auto: ${m.name}: its checks before release need a CI step that passed and Sawbuck's passed (CI ${ci ? 'yes' : 'none'}; Sawbuck: ${sb || 'none'})`] };
  const reh = rehearse(repo, { ...opts, store: undefined });
  if (!reh.ok) return { released: false, checks, request: r, said: [...said, `auto: ${m.name}: the rehearsal did not go through: ${reh.said.at(-1)}`] };
  said.push('  ok     the rehearsal goes through');
  const ru = rule(store); const day = new Date(ru.at * 1000).toISOString().slice(0, 10);
  recordYes(store, r, `the owner's choice of automatic releases (${ru.said}, ${day}), every automatic check passing`,
    { ...ru.via, auto: { checks: [...checks.map((c) => c.what), 'the checks before release, with CI and Sawbuck', 'a rehearsal'] } }, opts);
  said.push(...tag(store, r.id, opts));
  const ru2 = rule(store); (ru2.done ??= {})[m.name] = now(); store.put('auto', 0, ru2);
  const a = after(store, r.id, opts);
  if (!a.ok && !a.waiting) said.push(autoOff(store, m.name, `a check after release of ${version} failed: it waits for the owner again, or for ${version} to pass on the same commit`, r.id));
  return { released: true, checks, request: store.get('req', r.id), after: a, said };
}

/** The folder of release.json in a worktree of the tool's own at its branch's tip, under the store's auto/: {here, why}. */
export function autoWorktree(store, d, m, env = process.env) {
  const top = git(d, ['rev-parse', '--show-toplevel'], env).out; const remote = m.remote ?? 'origin'; const branch = m.branch ?? 'main';
  const wt = join(store.dir, 'auto', m.name.replace(/[^A-Za-z0-9.-]+/g, '-'));
  git(top, ['fetch', '-q', remote], env);
  if (git(top, ['rev-parse', '--verify', '-q', `${remote}/${branch}`], env).rc) return { here: null, why: `${remote}/${branch} is not there` };
  if (!existsSync(wt)) git(top, ['worktree', 'add', '-q', '--detach', wt, `${remote}/${branch}`], env);
  else { git(wt, ['checkout', '-q', '-f', '--detach', `${remote}/${branch}`], env); git(wt, ['clean', '-fdq'], env); }   // its own leftovers gone
  // both sides long: git's top is the long form, and a JS realpath keeps a temp folder's 8.3 name (RUNNER~1) on Windows
  const sub = relative(realpathSync.native(top), realpathSync.native(d)); const here = sub ? join(wt, sub) : wt;
  return existsSync(here) ? { here, why: '' } : { here: null, why: `its worktree could not be made at ${wt}` };
}

/** `auto run` for one tool, from a worktree of its own at its branch's tip, never the checkout as it lies. */
export function autoRun(store, path, opts = {}) {
  const { env = process.env } = opts;
  const d = realpathSync.native(absolute(resolveRepo(path, store)));
  // the record's folder read resolved as the path is (sawbuck#9's macOS run: a Mac's temp folder is behind a symlink,
  // and the lane did not know its own worktree there)
  const own = (() => { try { return realpathSync.native(join(store.dir, 'auto')); } catch { return join(store.dir, 'auto'); } })();
  if (d.startsWith(own + sep)) return autoOne(store, d, opts);
  const m = readManifest(d); const { here, why } = autoWorktree(store, d, m, env);
  if (!here) return { released: false, said: [`auto: ${m.name}: ${why}: not released automatically`] };
  const o = autoOne(store, here, opts);
  return { ...o, said: [`auto: ${m.name}: from ${m.remote ?? 'origin'}/${m.branch ?? 'main'} at ${git(here, ['rev-parse', 'HEAD'], env).out.slice(0, 10)}, in a worktree of its own (not the checkout)`, ...o.said] };
}

/** Every tool with a release.json directly under root (or one folder down) whose version is ahead of its last tag, each
 * from its own worktree; dry: only the checks that come first. One tool's fault does not stop the others. */
export function autoAll(store, root, opts = {}) {
  const { env = process.env, dry = false } = opts; const said = []; const names = new Set(); let seen = 0;
  const found = [];
  for (const a of readdirSync(root, { withFileTypes: true })) {
    if (!a.isDirectory()) continue;
    if (existsSync(join(root, a.name, 'release.json'))) found.push(join(root, a.name));
    try { for (const b of readdirSync(join(root, a.name), { withFileTypes: true })) if (b.isDirectory() && existsSync(join(root, a.name, b.name, 'release.json'))) found.push(join(root, a.name, b.name)); } catch { /* unreadable */ }
  }
  for (const d of found.sort()) {
    const top = git(d, ['rev-parse', '--show-toplevel'], env); if (top.rc) continue;
    const common = git(d, ['rev-parse', '--path-format=absolute', '--git-common-dir'], env).out;
    if (realpathSync.native(dirname(common)) !== realpathSync.native(top.out) || realpathSync.native(dirname(top.out)) !== realpathSync.native(root)) continue;   // a worktree, or a clone nested in a folder: not the tool's home
    let m; try { m = readManifest(d); } catch { continue; }
    if (m.release || m.version === 'ask' || names.has(m.name)) continue;
    names.add(m.name);
    const { here, why } = autoWorktree(store, d, m, env);
    if (!here) { said.push(`auto: ${m.name}: ${why}: skipped`); continue; }
    const v = sh(m.version, here, { timeoutS: 120, env }); const version = v.rc === 0 ? lastLine(v) : '';
    if (!versionReads(version) || tagTaken(here, m.remote ?? 'origin', tagFor(m, version), env)) continue;
    seen += 1; said.push(`auto: ${m.name} ${version} is ahead of its last tag${dry ? ' (dry: only the checks that come first)' : ''}`);
    try {
      if (dry) for (const c of autoChecks(store, here, readManifest(here), version, opts)) said.push(`  ${c.ok ? 'ok    ' : 'NOT ok'} ${c.what}${c.said && !c.ok ? `: ${c.said}` : ''}`);
      else said.push(...autoOne(store, here, opts).said);
    } catch (e) { said.push(`auto: ${m.name}: stopped: ${e.message}`); }
  }
  if (!seen) said.push('auto: no tool is ahead of its last tag');
  return said;
}
