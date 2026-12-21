// `sawbuck unflag`: a person ends a flag the wall stands on, for protected files that are exactly as the remote's shared
// branch has them (his yes of 2026-12-21 to sawbuck-notes/proposed/PLAN-end-a-standing-flag.md).
//
// Why: a flag stands until its files are back as they were before it, and nobody reverts a change that was merged on
// purpose. ctxtree's flag of 2026-12-06 (five files, all as origin/main has them) sent every new session back once, 20
// and more of them; kvmdeck's of 2026-12-17, 12. The wall can't end such a flag by itself: nothing on the remote says
// whether a person or an agent made a commit (next-0.2.18/PLAN-allowed-by-pull.md, held after two reads; C71 "The note
// only" stands). So a person ends it, having seen what brought the files there.
//
// What holds it to a person: it runs only with a terminal on stdin, stdout and stderr and without CLAUDECODE (Claude
// Code sets it in an agent's shell), and the hold asks the person before an agent's command that names it (hold.mjs).
// A command that reaches it without naming it, from a faked terminal with CLAUDECODE unset, is not seen: the same route
// already reaches `detach --purge`, which ends every flag and deletes the record too.
//
// What it checks: no turn is open (that turn's end would read the start pinned before the flag, and flag it again);
// the shared branch is C71's (the remote's default, else the upstream), fetched fresh and never read from this clone's
// copy, which an agent can move with `git update-ref`; every flagged file is committed at HEAD, unchanged in the working
// tree, and in mode and content as the fetched branch has it. Any one not: nothing ends. Then it shows each file's rule,
// when it was flagged, how often it was sent back, the remote's address and the commit that brought it, and asks the
// person to type `end`.
//
// What it changes: what an end of turn with nothing protected changed would leave. The wall's told record goes from the
// second copy and the record, the pin (`lastViolation`) goes, and a turn start pinned before the flag moves to HEAD, so
// an end of turn with no prompt before it (a `!` line) reads from there. A `flag-ended` line is kept; it ends nothing by
// itself. The next change to any of the files is a new change, sent back as before.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { devNull } from 'node:os';
import { createInterface } from 'node:readline';
import { readGuard, writeGuard, turnOpen } from './guard.mjs';
import { stateOf, stateAt, sameState } from './contract.mjs';

// what a commit, a path or an address says is shown, never let move the cursor or recolour the screen
const shown = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
// an address is shown without a name and password it may carry
const noLogin = (u) => String(u || '').replace(/(\/\/)[^/@\s]*@/g, '$1');

export async function unflag(repo, { out, cli, env = process.env }) {
  const command = cli('unflag');
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY || env.CLAUDECODE) {
    out(`sawbuck: unflag runs only in your own terminal, not in an agent's shell: ${command}. Nothing was ended.`);
    return 64;
  }
  const git = (...a) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  const stPath = join(repo, '.sawbuck', 'state.json');
  const readSt = () => { try { const s = JSON.parse(readFileSync(stPath, 'utf8')); return (s && typeof s === 'object' && !Array.isArray(s)) ? s : {}; } catch { return {}; } };
  const flagged = () => {
    const G = readGuard(repo), st = readSt();
    const told = (G.own && G.own.wallTold && typeof G.own.wallTold === 'object' && !Array.isArray(G.own.wallTold)) ? G.own.wallTold : {};
    const pinned = (st.lastViolation && st.lastViolation.files && typeof st.lastViolation.files === 'object') ? Object.keys(st.lastViolation.files) : [];
    return { G, st, told, files: [...new Set([...Object.keys(told), ...pinned])].sort() };
  };
  let F = flagged();
  if (!F.files.length) { out('sawbuck: no flag stands here. Nothing to end.'); return 0; }
  if (turnOpen(F.G)) { out('sawbuck: a turn is open here, so nothing was ended. Run this again once the agent\'s turn has ended (a turn stopped with Esc stays open until the next one ends).'); return 64; }

  // the shared branch, as C71 names it: the remote's own default as this clone last saw it, else the branch's upstream
  const shared = (() => {
    const head = git('symbolic-ref', '-q', 'refs/remotes/origin/HEAD');
    if (head.startsWith('refs/remotes/origin/') && git('rev-parse', '--verify', '-q', `${head}^{commit}`)) return { remote: 'origin', branch: head.slice('refs/remotes/origin/'.length) };
    const cur = git('symbolic-ref', '-q', '--short', 'HEAD'); if (!cur) return null;
    const remote = git('config', `branch.${cur}.remote`), merge = git('config', `branch.${cur}.merge`);
    return (remote && remote !== '.' && merge.startsWith('refs/heads/')) ? { remote, branch: merge.slice('refs/heads/'.length) } : null;
  })();
  if (!shared) { out('sawbuck: this branch has no shared branch to compare with (no origin/HEAD, no upstream), so nothing was ended.'); return 64; }
  const ref = `${shared.remote}/${shared.branch}`;
  const url = noLogin(git('remote', 'get-url', shared.remote)) || shared.remote;
  // fetched fresh, with no hook of the repository's own run by the fetch: this clone's copy of the branch is not read
  let tip = '';
  try {
    execFileSync('git', ['-C', repo, '-c', `core.hooksPath=${devNull}`, 'fetch', '--quiet', '--no-tags', shared.remote, `+refs/heads/${shared.branch}:refs/remotes/${ref}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeout: 120000 });
    tip = git('rev-parse', '--verify', '-q', 'FETCH_HEAD^{commit}');
  } catch (e) {
    const why = shown(noLogin(String((e && e.stderr) || (e && e.message) || '').trim().split('\n').pop())).slice(0, 200);
    out(`sawbuck: could not fetch ${shown(ref)} from ${shown(url)}${why ? ` (${why})` : ''}, so nothing was ended.`); return 64;
  }
  if (!tip) { out(`sawbuck: could not read ${shown(ref)} from ${shown(url)}, so nothing was ended.`); return 64; }

  // every flagged file: committed at HEAD, unchanged since, and as the fetched branch has it
  const differs = (files) => files.map((f) => {
    const atHead = stateAt(repo, 'HEAD', f);
    if (!sameState(stateOf(repo, f), atHead)) return `${shown(f)} is changed in the working tree`;
    if (atHead !== stateAt(repo, tip, f)) return `${shown(f)} is not as ${shown(ref)} has it`;
    return '';
  }).filter(Boolean);
  const off = differs(F.files);
  if (off.length) { out(`sawbuck: nothing was ended. A flag ends here only when every file it stands on is exactly as ${shown(ref)} has it, committed: ${off.join('; ')}.`); return 64; }

  const one = F.files.length === 1;
  const lines = [`sawbuck: a flag stands on ${one ? '1 protected file' : `${F.files.length} protected files`}, and ${one ? 'it is' : 'they are'} exactly as ${shown(ref)} has ${one ? 'it' : 'them'} at ${shown(url)} (${tip.slice(0, 8)}):`];
  for (const f of F.files) {
    const e = (F.told[f] && typeof F.told[f] === 'object') ? F.told[f] : {};
    const n = (e.by && typeof e.by === 'object' && !Array.isArray(e.by)) ? Object.keys(e.by).length : 0;
    const brought = git('log', '-1', '--first-parent', '--format=%h %ad %an: %s', '--date=short', tip, '--', f);
    lines.push(`  ${shown(f)}`);
    if (e.rule) lines.push(`      rule ${shown(e.rule).slice(0, 200)}`);
    if (typeof e.at === 'string' && e.at) lines.push(`      flagged ${shown(e.at.slice(0, 10))}${n ? `, and ${n >= 20 ? '20 or more sessions were' : n === 1 ? '1 session was' : `${n} sessions were`} sent back for it` : ''}`);
    if (brought) lines.push(`      brought by ${shown(brought).slice(0, 160)}`);
  }
  lines.push('Sawbuck can\'t tell whether a person or an agent made these commits. End the flag only if you know the change is wanted. The files stay as they are, and the next change to any of them is checked as a new one.');
  out(lines.join('\n'));
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const said = await new Promise((done) => { let answered = false; rl.on('close', () => { if (!answered) done(null); }); rl.on('SIGINT', () => rl.close()); rl.question('type end to end it (anything else ends nothing): ', (a) => { answered = true; rl.close(); done(a); }); });
  if (String(said || '').trim().toLowerCase() !== 'end') { out('sawbuck: nothing was ended.'); return 64; }

  // read again: a turn that began, or a file changed, while the person read
  F = flagged();
  if (turnOpen(F.G)) { out('sawbuck: a turn began while you read, so nothing was ended. Run this again once it has ended.'); return 64; }
  const after = differs(F.files);
  if (after.length) { out(`sawbuck: something changed while you read, so nothing was ended: ${after.join('; ')}.`); return 64; }

  const head = git('rev-parse', '--verify', '-q', 'HEAD');
  // the guard as it is now, not as it was at the read above: every writer of it reads and writes without a lock, so
  // the write below starts from the newest copy, and a turn that began in between still stops it
  const G = readGuard(repo);
  if (turnOpen(G)) { out('sawbuck: a turn began while you read, so nothing was ended. Run this again once it has ended.'); return 64; }
  // the pin is state's; with state.json gone the guard's copy of the turn start is the only record of it, and it is one
  // while some flagged file is not there as HEAD has it (the prompt hook's own test, stillInHead)
  const blob = (sha, f) => git('rev-parse', '--verify', '-q', `${sha}:${f}`);
  const gSha = (G.baseline && typeof G.baseline === 'object' && typeof G.baseline.sha === 'string') ? G.baseline.sha : '';
  const pin = (F.st.lastViolation && typeof F.st.lastViolation.sha === 'string' && F.st.lastViolation.sha)
    || ((gSha && head && gSha !== head && F.files.some((f) => blob(gSha, f) !== blob(head, f))) ? gSha : '');
  const own = { ...((G.own && typeof G.own === 'object' && !Array.isArray(G.own)) ? G.own : {}) }; delete own.wallTold;
  const moved = (b) => (b && typeof b === 'object' && !Array.isArray(b) && pin && head && b.sha === pin) ? { ...b, sha: head } : null;
  writeGuard(repo, { own, ...(moved(G.baseline) ? { baseline: moved(G.baseline) } : {}) });
  const st = F.st;
  for (const k of ['lastViolation', 'wallTold', 'wallShown', 'wallSaid', 'wallShownElse']) delete st[k];
  if (moved(st.turnBaseline)) st.turnBaseline = moved(st.turnBaseline);
  try {
    mkdirSync(join(repo, '.sawbuck'), { recursive: true });
    if (existsSync(stPath)) writeFileSync(stPath, JSON.stringify(st, null, 2) + '\n');
    appendFileSync(join(repo, '.sawbuck', 'activity.jsonl'), JSON.stringify({ schema: 1, at: new Date().toISOString(), caller: 'person', ...(head ? { head } : {}), kind: 'flag-ended', files: F.files, shared: ref, tip }) + '\n');
  } catch { /* the guard decides; the record is for status */ }
  out(`sawbuck: the flag is ended on ${F.files.map(shown).join(', ')}. The next turn starts from here.`);
  return 0;
}
