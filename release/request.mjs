// The release request and its checks before release: the release part of the one install (SPEC-v2.md, property 3),
// a port of release-lane.py's request, tag_taken, resolve, sh and the packed build. Zero dependencies, Node >=18.
//
// A request is for one commit. Its checks: a clean tree; one tag pattern for each package of the repository; the
// commit on the remote's release branch (or, for a release the repository's own command cuts, the branch checked out);
// the version reads and its tag is free here and on the remote; each place the version is written says it, and the
// notes have its heading; dependencies installed first; each of the repository's own checks ends with 0 (a packed
// one against the packed build, in an empty folder); Sawbuck's check, by its verdict; what ships, against the last
// release; the notes name each change to what ships since the last release's tag (notes.mjs). The request is kept
// in the store under its number, passed or not.
//
// Left out (tied to our machines, SPEC-v2.md): another release system owning the tool (wave scripts), RunSpool's run
// files. The heat gate is an optional hook (`gate`). Git runs with argument arrays and no shell; the repository's own
// commands (release.json's version, preflight, ships) are shell lines by design, as release.json writes them.
// Differs from the lane: a packed check finds the package's folder in SAWBUCK_PACKED (the lane's RL_PACKED).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, writeFileSync, readdirSync, statSync, unlinkSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve as absolute, dirname } from 'node:path';
import { tmpdir, hostname } from 'node:os';
import { openStore } from './store.mjs';
import { versionReads, tagFor, hasVersion, notesHeading, sawbuckWord, goesOn, compareShips, readManifest } from './checks.mjs';
import { save } from './state.mjs';
import { notesNameEachChange } from './notes.mjs';

const WIN = process.platform === 'win32';

/** git with an argument array, no shell: {rc, out} (stdout then stderr, trimmed). */
export function git(repo, args, env = process.env) {
  const p = spawnSync('git', ['-C', repo, ...args], { env, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 << 20 });
  return { rc: p.status ?? 1, out: `${p.stdout ?? ''}${p.stderr ?? ''}`.trim() };
}

/** One of the repository's own command lines, run in a shell in `cwd`: {rc, out, secs}. out is its last 1,500
 * characters, or all of it with `whole` (a reader of its JSON). `keep`: a file the whole output goes to if it fails. */
export function sh(cmd, cwd, { timeoutS = 1800, env = process.env, keep, whole = false } = {}) {
  const at = Date.now();
  const p = spawnSync(cmd, { shell: true, cwd, env, encoding: 'utf8', timeout: timeoutS * 1000, maxBuffer: 256 << 20, windowsHide: true });
  let rc = p.status; let out = `${p.stdout ?? ''}${p.stderr ?? ''}`;
  if (p.error?.code === 'ETIMEDOUT') { rc = 124; out += `\nstill running after ${timeoutS} s: stopped`; }
  else if (p.error) { rc = 127; out += `\n${p.error.message}`; }
  else if (rc === null) { rc = 128; out += `\nstopped by ${p.signal}`; }
  if (keep && rc !== 0) {
    try {
      mkdirSync(dirname(keep), { recursive: true }); writeFileSync(keep, `$ ${cmd}\n(in ${cwd}, exit ${rc})\n\n${out}`);
      for (const f of readdirSync(dirname(keep))) {   // a month of them is kept
        const pf = join(dirname(keep), f);
        if (f.endsWith('.log') && Date.now() - statSync(pf).mtimeMs > 30 * 86400_000) unlinkSync(pf);
      }
    } catch { /* the log is a help, never a reason to stop */ }
  }
  out = out.trim();
  // stdout alone too, for a command whose output is read as data: npm 11 warns on stderr about an old setting in the
  // user's .npmrc, and that warning, joined after npm pack's JSON, made it unreadable (sawbuck 0.4.0's publish run)
  return { rc, out: whole ? out : out.slice(-1500), stdout: p.stdout ?? '', secs: Math.round((Date.now() - at) / 1000) };
}

/** The last line a command printed on stdout: a version, a size, the bytes a registry serves. A warning on stderr is
 * not it (npm 11's "Unknown user config", sawbuck 0.4.0's publish run). */
export const lastLine = (r) => String(r?.stdout ?? '').trim().split('\n').at(-1).trim();

/** A repository's folder, or a tool's name the lane knows: its newest request's repository. */
export function resolveRepo(arg, store) {
  if (existsSync(join(arg, 'release.json'))) return arg;
  if (!/[\\/]/.test(arg)) {
    const known = store.every('req').filter((x) => x.name === arg && x.repo && existsSync(join(x.repo, 'release.json'))).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    if (known.length) return known.at(-1).repo;
  }
  return arg;
}

/** Why the tag cannot be made, or null. The remote itself is asked, not what was fetched last. */
export function tagTaken(repo, remote, tag, env) {
  if (git(repo, ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], env).rc === 0) return `the tag ${tag} is here already`;
  const { rc, out } = git(repo, ['ls-remote', '--tags', remote, `refs/tags/${tag}`], env);
  if (rc) return `the remote ${remote} could not be asked for its tags: ${out.slice(0, 200)}`;
  return out ? `the tag ${tag} is on ${remote} already` : null;
}

const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const slug = (s, re = /[^A-Za-z0-9.]+/g) => String(s).replace(re, '-');
const stamp = (d = new Date()) => `${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${[d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join('')}`;

/** Sawbuck's check, run as a command: the default where the request is not inside Sawbuck itself (there, its own code
 * gives the verdict). Its JSON verdict on stdout, read by sawbuckWord. */
export function runSawbuck({ repo, pinned, own, allow, timeoutMs, env }) {
  const args = own ? [join(repo, own), 'check', '--json'] : ['-y', `sawbuck${pinned ? `@${pinned}` : ''}`, 'check', '--json'];
  if (allow) args.push('--allow', allow);
  const cmd = own ? process.execPath : WIN ? 'npx.cmd' : 'npx';
  const p = spawnSync(cmd, WIN && !own ? args.map((a) => JSON.stringify(a)) : args, {
    cwd: repo, encoding: 'utf8', shell: WIN && !own, timeout: timeoutMs + 60_000, maxBuffer: 256 << 20, windowsHide: true,
    env: { ...env, SAWBUCK_CHECK_TIMEOUT_MS: String(timeoutMs) },
  });
  return `${p.stdout ?? ''}${p.stderr ?? ''}${p.error?.code === 'ETIMEDOUT' ? `\nstill running after ${Math.round(timeoutMs / 1000) + 60} s: stopped` : ''}`.trim();
}

/**
 * Make a release request: run its checks before release, keep it in the store, and return it.
 * opts: store; env; rehearsal (checks that ask the real remote, and heavy ones, are not run, and said); given (the
 * version, when release.json's is "ask"); fromBranch; allow (the owner's reason, handed to Sawbuck's --allow);
 * sawbuck (a function given {repo, pinned, own, allow, timeoutMs, env}, returning its output); gate (the heat gate:
 * a function returning [may it run here, why], asked once, at the first heavy step); install (the command that
 * installs dependencies); logs (where a failed step's whole output goes); cli (how a command is shown); settings (Claude
 * Code's settings file, read for the prompt hook).
 */
function notesStep(repo, m, version, shipsText, env) {
  let notesText = ''; try { notesText = readFileSync(join(repo, m.notes), 'utf8'); } catch { /* no notes: the heading step says so */ }
  try {
    return notesNameEachChange({ g: (...a) => git(repo, a, env), notesText, notesFile: m.notes, version, pattern: m.tag ?? 'v{version}', shipsText });
  } catch (e) { return { ok: false, since: null, said: e.message }; }
}

/** `sawbuck release notes REPO [--version X.Y.Z]`: the notes check alone, before a request: {ok, said: [lines]}. The
 * version is release.json's (its command), or the one given; what ships is its ships command's. */
export function notesCheck(arg, { store = openStore(), env = process.env, given } = {}) {
  const where = absolute(resolveRepo(arg, store));
  const repo = existsSync(where) ? realpathSync.native(where) : where;
  const m = readManifest(repo);
  if (!m.notes) return { ok: false, said: [`${repo}: release.json names no notes ("notes": "CHANGELOG.md"), so there is nothing to read`] };
  let version = given ? String(given) : '';
  if (!version) {
    if (m.version === 'ask') return { ok: false, said: ["this tool's version is in no file: give it (--version X.Y.Z)"] };
    const v = sh(m.version, repo, { timeoutS: 120, env }); version = v.rc === 0 ? lastLine(v) : '';
    if (!versionReads(version)) return { ok: false, said: [`the version command gave: ${JSON.stringify(v.out.slice(0, 200))} (exit ${v.rc})`] };
  }
  let shipsText = null;
  if (m.ships) {
    const r = sh(String(m.ships).replaceAll('{version}', version), repo, { timeoutS: 600, env, whole: true });
    if (r.rc) return { ok: false, said: [`what the package would ship could not be read: exit ${r.rc}: ${r.out.slice(-300)}`] };
    shipsText = r.out;
  }
  const c = notesStep(repo, m, version, shipsText, env);
  return { ok: c.ok, said: [`${m.notes} names each change to what ships since ${c.since ?? 'the last release'}: ${c.ok ? '' : 'NOT YET: '}${c.said}`] };
}

export function request(arg, opts = {}) {
  const { store = openStore(), env = process.env, rehearsal = false, given, allow, sawbuck = runSawbuck, gate, install, cli = (a) => `sawbuck ${a}` } = opts;
  let { fromBranch } = opts;
  const logs = opts.logs ?? join(store.dir, 'logs');
  const where = absolute(resolveRepo(arg, store));
  const repo = existsSync(where) ? realpathSync.native(where) : where;   // .native: Windows' long form, the one git prints (a temp folder's 8.3 name differs)
  const m = readManifest(repo);
  const remote = m.remote ?? 'origin'; const branch = m.branch ?? 'main';
  const steps = [];
  const step = (what, ok, said = '', extra = {}) => { steps.push({ what, ok: Boolean(ok), said, ...extra }); return ok; };
  const g = (...a) => git(repo, a, env);

  const dirty = g('status', '--porcelain');
  step('the tree is clean', dirty.rc === 0 && !dirty.out, dirty.out.slice(0, 300));

  const top = g('rev-parse', '--show-toplevel');
  if (top.rc === 0) {   // every release.json of the repository, the top's and its folders': one tag pattern each
    const pattern = m.tag ?? 'v{version}'; const same = [];
    for (const rel of git(top.out, ['ls-files', '-z', '--', 'release.json', '*/release.json'], env).out.split('\0').filter(Boolean)) {
      const other = join(top.out, rel);
      if (realpathSync.native(dirname(other)) === repo) continue;
      const x = readJson(other);
      if (x && (x.tag ?? 'v{version}') === pattern) same.push(rel);
    }
    if (same.length) step(`the tag ${pattern} is this package's alone in the repository`, false, `${same.join(', ')} uses it too: a package in a folder takes <folder>-v{version}`);
  }

  const commit = g('rev-parse', 'HEAD').out;
  if (m.release) {   // the repository's own command cuts the release, from a branch as it stands, on no remote yet
    const here = g('rev-parse', '--abbrev-ref', 'HEAD').out; fromBranch = fromBranch || here;
    step(`the release is cut from ${fromBranch}, checked out at ${commit.slice(0, 10)}`, here === fromBranch,
      here === fromBranch ? '' : `${here} is checked out, not ${fromBranch}: check out the branch the release is cut from`);
  } else {
    const f = g('fetch', '-q', remote);
    const on = f.rc === 0 && g('merge-base', '--is-ancestor', commit, `${remote}/${branch}`).rc === 0;
    step(`the commit is on ${remote}/${branch}`, on, f.rc ? f.out.slice(0, 200) : on ? '' : `${commit.slice(0, 10)} is not in ${remote}/${branch}: push or merge it first`);
  }

  let rc; let out; let stdout;
  if (m.version === 'ask') ({ rc, out, stdout } = given ? { rc: 0, out: String(given), stdout: String(given) } : { rc: 64, out: `this tool's version is in no file: ${cli(`release request ${repo} --version X.Y.Z`)}`, stdout: '' });
  else ({ rc, out, stdout } = sh(m.version, repo, { timeoutS: 120, env }));
  const version = rc === 0 && stdout.trim() ? lastLine({ stdout }) : '';
  const good = versionReads(version);
  step('the version reads', good, good ? version : `the version command gave: ${JSON.stringify(out.slice(0, 200))} (exit ${rc})`);
  const tag = good ? tagFor(m, version) : '';
  if (good) { const why = tagTaken(repo, remote, tag, env); step(`the tag ${tag} is free`, why === null, why ?? ''); }
  if (good && m.versions?.length) {   // every place the version is written says this one
    const off = m.versions.filter((f) => !hasVersion(existsSync(join(repo, f)) ? readFileSync(join(repo, f), 'utf8') : '', version));
    step(`the version is ${version} in each of ${m.versions.length} places`, !off.length, off.length ? `not in: ${off.join(', ')}` : '');
  }
  if (good && m.notes) {   // the notes a person wrote are this version's
    let has = false; try { has = notesHeading(readFileSync(join(repo, m.notes), 'utf8'), version); } catch { /* none: no heading */ }
    step(`${m.notes} has a heading for ${version}`, has, has ? '' : `no heading in ${m.notes} names ${version}`);
  }

  const kept = (what) => join(logs, `${slug(m.name)}-${version}-${stamp()}-${slug(what.toLowerCase(), /[^a-z0-9]+/g).replace(/^-|-$/g, '').slice(0, 40)}.log`);
  const failed = (r, log) => (r.rc === 0 ? '' : `exit ${r.rc}: ${r.out.slice(-600)}${existsSync(log) ? `\n  the whole output: ${log}` : ''}`);
  let gated = null;   // the heat gate's answer, asked once, at the first heavy step
  const gateOk = () => { if (!gated) gated = gate ? gate() : [true, '']; return gated[0]; };

  let pack = null;   // the packed build, made once when a check asks for it: what a person would install, not the checkout
  const packed = () => {
    if (pack) return pack;
    const t = mkdtempSync(join(tmpdir(), 'release-packed-'));
    const p = sh(`npm pack --json --pack-destination "${t}"`, repo, { timeoutS: 600, env, whole: true });
    let info;
    try { info = JSON.parse(p.stdout.slice(p.stdout.indexOf('[')))[0]; } catch { return (pack = { tmp: t, error: `npm pack did not say what it made (exit ${p.rc}): ${p.out.slice(-200)}` }); }
    let tgz = join(t, info.filename.replace(/\//g, '-').replace(/^@/, ''));
    if (!existsSync(tgz)) tgz = readdirSync(t).filter((x) => x.endsWith('.tgz')).map((x) => join(t, x))[0] ?? tgz;
    const home = join(t, 'installed'); mkdirSync(home);
    writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'release-packed-check', private: true }));
    const i = sh(`npm install --no-audit --no-fund --loglevel=error "${tgz}"`, home, { timeoutS: 900, env });
    pack = { tmp: t, dir: home, pkg: join(home, 'node_modules', info.name), integrity: info.integrity, name: info.name };
    if (i.rc) pack.error = `the packed build does not install in an empty folder (exit ${i.rc}): ${i.out.slice(-300)}`;
    return pack;
  };

  try {
    const pj = readJson(join(repo, 'package.json')) ?? {};
    if ((pj.dependencies && Object.keys(pj.dependencies).length) || (pj.devDependencies && Object.keys(pj.devDependencies).length)) {
      if (!existsSync(join(repo, 'node_modules'))) {   // a fresh worktree holds none: its checks would fail on a missing module, not on the code
        const cmd = install ?? (existsSync(join(repo, 'package-lock.json')) ? 'npm ci' : 'npm install --no-package-lock');
        const r = sh(cmd, repo, { timeoutS: 900, env });
        step(`its dependencies are installed (${cmd}, ${r.secs} s)`, r.rc === 0, r.rc === 0 ? '' : `exit ${r.rc}: ${r.out.slice(-300)}`);
      }
    }

    for (const c of m.preflight ?? []) {
      const name = String(c.what ?? c.run).replaceAll('{version}', version); const run = String(c.run).replaceAll('{version}', version);
      if (c.packed) {   // in an empty folder that holds only the packed build, installed from its tarball
        const pk = packed();
        if (pk.error) { step(`${name} (against the packed build)`, false, pk.error); continue; }
        const log = kept(name); const r = sh(run, pk.dir, { env: { ...env, SAWBUCK_PACKED: pk.pkg }, keep: log });
        step(`${name} (against the packed build, ${r.secs} s)`, r.rc === 0, failed(r, log)); continue;
      }
      if (rehearsal && (c.real_only || c.heavy)) {
        step(name, true, `not run in a rehearsal: ${c.real_only ? 'it asks the real remote' : 'marked heavy, it runs only in a real request'}`, { skipped: true }); continue;
      }
      if (c.heavy && !gateOk()) { step(`${name}: not run, held by the heat gate`, false, `${gated[1]}; request again when it says go`); continue; }
      const log = kept(name); const r = sh(run, repo, { env, keep: log });
      step(`${name} (${r.secs} s)`, r.rc === 0, failed(r, log));
    }

    const usesSawbuck = m.sawbuck || ['.sawbuck', 'sawbuck.config.json', 'promptwheel.config.json'].some((x) => existsSync(join(repo, x)));
    if (usesSawbuck && m.sawbuck_heavy && rehearsal) {
      step("Sawbuck's check of the last commit", true, 'not run in a rehearsal: marked heavy (sawbuck_heavy), it runs only in a real request', { skipped: true });
    } else if (usesSawbuck && m.sawbuck_heavy && !gateOk()) {
      step("Sawbuck's check of the last commit: not run, held by the heat gate", false, `${gated[1]}; request again when it says go`);
    } else if (usesSawbuck) {
      let pinned = typeof m.sawbuck === 'string' ? m.sawbuck : ''; let own = ''; let named = pinned;
      if (pinned.includes('{version}')) {   // Sawbuck releasing itself: that version is not on the registry yet, so its own bin runs
        const b = pj.bin; own = (b && typeof b === 'object' ? b.sawbuck : b) || '';
        if (own) { named = `${version}, from this checkout`; pinned = ''; }
      }
      // its time: release.json's sawbuck_timeout (seconds), else SAWBUCK_CHECK_TIMEOUT_MS, else 900; Sawbuck is handed the
      // same allowance less a minute, so its own cap does not stop it first
      const t = Number(m.sawbuck_timeout) || (env.SAWBUCK_CHECK_TIMEOUT_MS ? Number(env.SAWBUCK_CHECK_TIMEOUT_MS) / 1000 : 900);
      const at = Date.now();
      const said = String(sawbuck({ repo, pinned, own, allow, timeoutMs: Math.max(60, t - 60) * 1000, env }) ?? '');
      const secs = Math.round((Date.now() - at) / 1000); const { word, verdict } = sawbuckWord(said);
      let log = '';
      if (!goesOn(word)) { log = kept('sawbuck'); try { mkdirSync(logs, { recursive: true }); writeFileSync(log, said); } catch { log = ''; } }
      step(`Sawbuck's check of the last commit${named ? ` (sawbuck ${named})` : ' (no version named: release.json may say "sawbuck": "x.y.z")'}${allow ? ` (allowed: ${allow})` : ''}: ${word} (${secs} s)`,
        goesOn(word),
        `${verdict ? `Sawbuck's verdict: ${verdict}; its reason in words: ${cli('check')}, in ${repo}` : said.slice(-300)}${log ? `\n  the whole output: ${log}` : ''}`,
        { note: word === "couldn't tell" });
    }

    let ships = '';
    if (m.ships) {
      const r = sh(String(m.ships).replaceAll('{version}', version), repo, { timeoutS: 600, env, whole: true }); ships = r.out;
      step('what the package would ship is read', r.rc === 0, r.rc === 0 ? '' : `exit ${r.rc}: ${ships.slice(-300)}`);
    }
    if (good && m.notes) {   // the notes name each change to what ships since the last release (notes.mjs)
      const c = notesStep(repo, m, version, m.ships ? ships : null, env);
      step(`${m.notes} names each change to what ships since ${c.since ?? 'the last release'}`, c.ok, c.said);
    }
    const last = store.every('req').filter((x) => x.tagged && x.name === m.name && x.ships).sort((a, b) => a.tagged - b.tagged).at(-1);
    const since = last && ships ? { since: last.version, ...Object.fromEntries(Object.entries(compareShips(last.ships, ships)).map(([k, v]) => [`ships_${k}`, v])) } : {};

    const id = store.reserve('req');
    const r = {
      id, repo, name: m.name, session: m.session ?? m.name, remote, branch, version, tag, ...(m.release ? { from_branch: fromBranch } : {}),
      commit, at: Date.now() / 1000, steps, ok: steps.every((s) => s.ok), ships, machine: hostname(),
      ...(pack?.integrity ? { integrity: pack.integrity, package: pack.name } : {}), ...since, ...(rehearsal ? { rehearsal: true } : {}),
    };
    return save(store, r, { cli, settings: opts.settings });
  } finally {
    if (pack?.tmp) rmSync(pack.tmp, { recursive: true, force: true });
  }
}
