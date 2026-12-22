#!/usr/bin/env node
// status.mjs, the inventory: one on-demand view of everything Sawbuck has accumulated for a repo.
// Unions the three faces that are otherwise surfaced piecemeal: what it has CAUGHT for you over
// time (the outcome record), what debt is ACCRUING right now (the live suppression ledger), and
// whether it is ARMED here (what it can measure). The quiet per-turn faces stay quiet; this is the
// "show me everything" face you run when you go looking.
//
// Read-only, zero-dep, bounded. The debt scan is best-effort (a pointer if it cannot run in time).
// Usage: node status.mjs [--repo P] [--json]

import './pipe.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoState, keepsWords } from './repo-state.mjs';
import { readSteers, groupSteers } from './steers.mjs';
import { ledgerState } from './ledger.mjs';
import { readUndone } from './undo.mjs';
import { readAllowed } from './allowed.mjs';
import { gitRefuses, stateOf, sameState } from './contract.mjs';
import { localDay } from './day.mjs';
import { cli, olderSaid, olderCi, ENGINE, VERSION } from './copies.mjs';
import { hookVersionNamed, ourCommands, oldestOlder } from './hook-version.mjs';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const flag = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? (process.argv[i + 1] ?? true) : d; };
const repo = resolve(flag('--repo', process.cwd()));
const asJson = process.argv.includes('--json');

const readLines = (p) => { try { return readFileSync(p, 'utf8').split('\n').filter(Boolean); } catch { return []; } };

const ICON = { verified: '✓', gamed: '🚩', regression: '✗', inconclusive: '≈', allowed: '✎', mandate: '⛔' };

// --- 1) the outcome record: what the check has done here -------------------
// results.json holds the all-time catch tally (gamed + regression, never trimmed); activity.jsonl is
// the recent per-check feed (verified included, capped ~200). We read both and keep each honest.
const { results, caught: catchesAllTime, state: kind, steer, armed, hasConfig, wired } = repoState(repo);
// the steers a plugin's judge kept from past sessions are read only where the repo is attached with --words, or when
// the caller asks for them (the sawbuck-reins plugin's own status command passes --words)
const wordsHere = keepsWords(repo);
const repeatedAll = (wordsHere || process.argv.includes('--words')) ? groupSteers(readSteers().steers).filter((g) => g.n >= 3 && g.sessions >= 2) : [];
// this repo's own first; one said elsewhere on this machine is listed with the repos it came from, so a fresh repo is not told it said it here
const sameRepo = (r) => { try { return r === repo || resolve(r) === repo || basename(r) === basename(repo); } catch { return false; } };
const repeated = [...repeatedAll.filter((g) => g.repos.some(sameRepo)), ...repeatedAll.filter((g) => !g.repos.some(sameRepo))];
const feed = readLines(join(repo, '.sawbuck', 'activity.jsonl')).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const tally = { verified: 0, gamed: 0, regression: 0, inconclusive: 0, allowed: 0, mandate: 0 };
for (const e of feed) if (e && tally[e.kind] != null) tally[e.kind]++;
const seen = feed.length;
const latest = results.latest || (feed.length ? feed[feed.length - 1] : null);
const openNow = (Array.isArray(results.open) ? results.open : []).filter((o) => o && o.file && o.sha).slice(-5);
// a protected path the end of a turn found changed and that still stands (0.2.18): the end of a turn says so once, in one
// short line (0.2.19, his words of 2026-12-09 01:40), so it is listed here for as long as it stands, with its rule, the
// shared branch it is as, and what ends it. The prompt hook forgets a file once it is back as it was.
// Only a file still as it was flagged is listed: one put back between turns is not, though the record forgets it only at the
// next prompt (the first read of 0.2.18).
const stillChanged = (() => { try { const w = JSON.parse(readFileSync(join(repo, '.sawbuck', 'state.json'), 'utf8')).wallTold; return (w && typeof w === 'object' && !Array.isArray(w)) ? Object.entries(w).filter(([f, e]) => f && e && typeof e === 'object' && typeof e.flagged === 'string' && sameState(stateOf(repo, f), e.flagged)).map(([file, e]) => ({ file, at: e.at || null, rule: typeof e.rule === 'string' ? e.rule : '', shared: typeof e.shared === 'string' ? e.shared : '' })).slice(0, 20) : []; } catch { return []; } })();
const firstFlagged = stillChanged.map((c) => c.at).filter(Boolean).sort()[0] || null;
const since = feed.length ? localDay(feed[0].at) : null;

// --- 2) the armed state: what it can measure here (shared with the statusline) ---
const isGit = !!existsSync(join(repo, '.git'));
const state = kind || 'unarmed';

// --- 3) the live debt ledger: best-effort, bounded -------------------------
// A full-repo HEAD grep + gating; fast on normal repos, can be heavy on a giant one. Bounded so
// status never hangs; on timeout/failure it degrades to a pointer at `sawbuck debt`.
let debt = null, debtErr = null;
// with no commit yet there is no HEAD to read (Q47): said in a sentence, not as a ledger that could not be read
let hasCommit = false; if (isGit) { try { execFileSync('git', ['-C', repo, 'rev-parse', '--verify', '-q', 'HEAD^{commit}'], { stdio: 'ignore' }); hasCommit = true; } catch { /* no commit yet */ } }
if (isGit && hasCommit) {
  const ms = +(process.env.SAWBUCK_STATUS_DEBT_MS) || 20000;
  try {
    const o = execFileSync(process.execPath, [join(HERE, 'debt.mjs'), '--repo', repo, '--json'], { encoding: 'utf8', timeout: ms, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    debt = JSON.parse(o.slice(o.indexOf('{')));
  } catch (e) { debtErr = e.killed ? 'timeout' : 'unavailable'; }
}

// --- JSON face -------------------------------------------------------------
if (asJson) {
  console.log(JSON.stringify({
    repo: basename(repo),
    state,
    armed,
    git: isGit,
    config: hasConfig,
    outcomes: { seen, caughtAllTime: catchesAllTime, gamedAllTime: results.gamed || 0, regressionsAllTime: results.regressions || 0, recent: tally, latest, since, open: openNow, stillChanged },
    steer,
    repeated: repeated.slice(0, 3).map((g) => ({ nudge: g.nudge, n: g.n })),
    debt: debt ? { total: debt.total, testSkips: debt.testSkips, undocumented: debt.undocumented, filesOnFragileCode: debt.filesOnFragileCode, top: (debt.files || []).slice(0, 5) } : null,
    debtError: debtErr,
  }, null, 2));
  process.exit(0);
}

// --- human face ------------------------------------------------------------
const out = [];
const stateLabel = { watching: 'watching (wired in)', ready: 'ready (checkable, not wired yet)', memory: 'history only (no check configured)', unarmed: 'not a measurable repo yet' }[state];
out.push(`sawbuck · ${basename(repo)}  ·  ${stateLabel}`);

// Outcomes
if (seen || catchesAllTime) {
  out.push('');
  out.push(`   Caught for you${seen ? `  ·  last ${seen} check${seen === 1 ? '' : 's'}` : ''}`);
  if (seen) {
    const parts = [
      tally.verified ? `${ICON.verified} ${tally.verified} verified` : '',
      tally.gamed ? `${ICON.gamed} ${tally.gamed} gamed` : '',
      tally.mandate ? `${ICON.mandate} ${tally.mandate} protected path${tally.mandate === 1 ? '' : 's'}` : '',
      tally.regression ? `${ICON.regression} ${tally.regression} regression${tally.regression === 1 ? '' : 's'}` : '',
      tally.inconclusive ? `${ICON.inconclusive} ${tally.inconclusive} inconclusive` : '',
      tally.allowed ? `${ICON.allowed} ${tally.allowed} allowed` : '',
    ].filter(Boolean).join('   ');
    out.push(`     ${parts || 'no checks recorded yet'}`);
  }
  // the all-time catch count outlasts the 200-line window, so surface it when it is larger
  if (catchesAllTime && catchesAllTime > (tally.gamed + tally.regression)) {
    out.push(`     ${catchesAllTime} caught here all-time (${results.gamed || 0} gamed, ${results.regressions || 0} regression${(results.regressions || 0) === 1 ? '' : 's'})`);
  }
  if (latest) {
    const k = latest.kind || '';
    const when = localDay(latest.at);
    const why = String(latest.reason || '').replace(/^sawbuck:\s*/i, '').slice(0, 90);
    out.push(`     latest: ${ICON[k] || '·'} ${k}${latest.file ? ` · ${latest.file}` : ''}${why ? ` · ${why}` : ''}${when ? `  (${when})` : ''}`);
  }
  if (stillChanged.length) {
    out.push(`     still changed: ${ICON.mandate} ${stillChanged.map((c) => c.file).join(', ')} · ${stillChanged.length === 1 ? 'a protected path' : 'protected paths'}${localDay(firstFlagged) ? `, flagged ${localDay(firstFlagged)}` : ''}`);
    const rules = [...new Set(stillChanged.map((c) => c.rule).filter(Boolean))];
    if (rules.length) out.push(`           rule ${rules.join('; ')}`);
    for (const ref of [...new Set(stillChanged.map((c) => c.shared).filter(Boolean))]) {
      const fs = stillChanged.filter((c) => c.shared === ref).map((c) => c.file), one = fs.length === 1;
      out.push(`           ${fs.join(', ')} ${one ? 'is' : 'are'} as ${ref} has ${one ? 'it' : 'them'}: if a pull brought ${one ? 'it' : 'them'}, the agent has nothing to undo`);
    }
    out.push(`           it ends when the file is back as it was (for a commit, git revert); a reason does not end it`);
    // all of them as one shared branch has them when flagged: `unflag` can end it from a person's terminal (his yes of
    // 2026-12-21); it checks the branch again, fetched fresh, before anything ends
    { const refs = [...new Set(stillChanged.map((c) => c.shared || ''))]; if (refs.length === 1 && refs[0]) out.push(`           as ${refs[0]} has ${stillChanged.length === 1 ? 'it' : 'them'}, you can also end it yourself, in your own terminal: ${cli('unflag')}`); }
  }
  // what the hooks caught and nothing has settled yet (0.2.0): shown here for as long as it is open
  for (const o of openNow) {
    const from = String(o.base || '').slice(0, 12); const posts = (Array.isArray(o.goalposts) && o.goalposts.length ? o.goalposts : [o.file]).join(' ');
    out.push(`     open: ${ICON.gamed} ${o.file} · the green came from changing the test (commit ${o.sha}${localDay(o.at) ? `, ${localDay(o.at)}` : ''})`);
    out.push(`           fix the source, or put the test back: git checkout ${from} -- ${posts}, or accept it: ${cli(`check --base ${from} --allow "<why>"`)}`);
  }
} else {
  out.push('');
  out.push(`   Caught for you  ·  nothing recorded yet (the check logs here on each commit/turn)`);
}

// Steering (only when the judge has scored turns here)
if (steer) {
  out.push('');
  out.push(`   Steer rate  ·  ${steer.rate}% of your recent turns redirected the agent (${steer.scored} scored, recent-window average)`);
}
if (wordsHere) { out.push(''); out.push('   Words  ·  kept here (attached with --words): the start of your latest prompt, your words with an undo, notes handed on. `sawbuck attach --no-words` turns it off'); }
// what you keep saying, across repos: a steer the judge kept 3 times in 2 sessions is a rule waiting to be written
if (repeated.length) {
  out.push('');
  out.push('   You keep saying  ·  write one down if it is a rule (/sawbuck-reins:rules can help)');
  for (const g of repeated.slice(0, 3)) out.push(`     ${g.n}x  ${g.nudge}${g.repos.some(sameRepo) ? '' : `  (in ${g.repos.map((r) => basename(r)).join(', ')})`}`);
}

// Debt
out.push('');
if (debt && debt.total) {
  out.push(`   Debt accruing now`);
  out.push(`     ${debt.total} silenced in HEAD  ·  ${debt.testSkips} disabled test${debt.testSkips === 1 ? '' : 's'}  ·  ${debt.undocumented} undocumented (no code/reason)`);
  for (const f of (debt.files || []).slice(0, 3)) {
    const bits = [f.testSkips ? `${f.testSkips} test` : '', f.suppressions ? `${f.suppressions} lint/type${f.undocumented ? `, ${f.undocumented} bare` : ''}` : ''].filter(Boolean).join(' + ');
    const frag = [f.reverts ? `${f.reverts} revert${f.reverts === 1 ? '' : 's'}` : '', f.hot ? 'fix-hotspot' : ''].filter(Boolean).join(', ');
    out.push(`     ${f.reverts || f.hot ? '🔥 ' : '   '}${f.file}  ·  ${f.live} (${bits})${frag ? `  · ${frag}` : ''}  ·  risk ${f.risk}`);
  }
  out.push(`     → sawbuck debt for the full ledger`);
} else if (debt) {
  out.push(`   Debt accruing now  ·  none live in HEAD (nothing silenced in src/test/config). A clean tree.`);
} else if (debtErr === 'timeout') {
  out.push(`   Debt accruing now  ·  scan did not finish in time here (a large repo); run \`${cli('debt')}\` directly.`);
} else if (isGit && !hasCommit) {
  out.push('   Debt accruing now  ·  no commit here yet, so there is nothing in HEAD to read.');
} else if (isGit) {
  out.push(`   Debt accruing now  ·  could not read the ledger; run \`${cli('debt')}\` for the detail.`);
}

// What git threw away: the erased attempts kept here, and whether the team has them
if (isGit) {
  try {
    const l = ledgerState(repo); const u = readUndone(repo).length;
    if (l.local || l.shared || u) {
      out.push('');
      out.push(`   What git threw away  ·  ${l.local} erased attempt${l.local === 1 ? '' : 's'} kept here, ${l.shared} shared with the team (refs/sawbuck/ledger)${u ? `, ${u} undone in a session at your request` : ''}`);
      if (l.onlyHere) out.push(`     ${l.onlyHere} on this machine only  →  sawbuck ledger push`);
    }
  } catch {}
}

// What a person let through with a reason (allowed.mjs): a count here, the entries with `sawbuck context`
if (isGit) {
  try {
    const n = readAllowed(repo).length;
    if (n) { out.push(''); out.push(`   Let through with a reason  ·  ${n} change${n === 1 ? '' : 's'} a person accepted with --allow, kept here with ${n === 1 ? 'the reason' : 'each reason'}  →  sawbuck context shows ${n === 1 ? 'it' : 'them'} for the files in hand`); }
  } catch {}
}

// Measuring / next action
out.push('');
const refuses = isGit ? gitRefuses(repo) : '';   // a repo another user owns: git reads nothing in it, so neither can the check
if (refuses) {
  out.push(`   ${refuses[0].toUpperCase()}${refuses.slice(1)}`);
} else if (!isGit) {
  out.push(`   Not a git repository here, so there is nothing to check yet. cd into your project, or run \`${cli('contract')}\` here: it offers to start one.`);
} else if (state === 'watching' && wired === 'user' && !hasConfig) {
  out.push('   Measuring here  ·  wired in at user level, and that check runs only in a repo that has a promptwheel.config.json. \`' + cli('contract') + '\` writes one.');
} else if (state === 'watching') {
  out.push(`   Measuring here  ·  ${hasConfig ? '✓ wired in with a contract (promptwheel.config.json)' : '✓ wired in (zero-config auto-detect)'}. Protected paths are checked at the end of each turn, and each commit is re-proved from the source.`);
} else if (state === 'ready') {
  out.push(`   Measuring here  ·  checkable but not wired yet. Try it now: \`${cli('check')}\`  •  make it automatic: \`${cli('attach')}\``);
} else {
  out.push(`   Measuring here  ·  ${hasConfig ? 'a contract exists' : 'no test command detected yet'}. \`${cli('init')}\` to set up the check, or \`${cli('context')}\` for the history alone.`);
}

// hooks that start an older copy than this one (hook-version.mjs; wavecutter's started 0.2.2 for two days while 0.2.7 was installed)
if (state === 'watching' && (wired === 'user' || wired === 'project')) {
  // each file with the line that brings its own hooks up: a team file's is attach --shared (second read of 0.2.8)
  const files = wired === 'user' ? [[join(homedir(), '.claude', 'settings.json'), 'attach --user']] : [[join(repo, '.claude', 'settings.local.json'), 'attach'], [join(repo, '.claude', 'settings.json'), 'attach --shared']];
  const found = files.map(([f, line]) => [oldestOlder(ourCommands(f).map(hookVersionNamed), VERSION), line]).filter(([b]) => b);   // read, never run: status reaches no network
  for (const [behind, line] of found) out.push(`   The hooks here start sawbuck ${behind}, and this is ${VERSION}. Bringing them up changes what watches the agent, so it is a person's step: \`${cli(line)}\``);
}

// an older copy on this machine: a bare `sawbuck` and the rule's `npx -y sawbuck check` run that one (copies.mjs)
{ const said = olderSaid(); if (said) { out.push(''); out.push(`   Another copy  ·  ${said.person.replace(/^Sawbuck: /, '')}`); } }

// the check on pull requests here pins an older engine than this release: a fix to the check has not reached it (copies.mjs)
{ const old = olderCi(join(repo, '.github', 'workflows', 'sawbuck.yml')); if (old) { out.push(''); out.push(`   Pull requests  ·  the check on pull requests here runs an older engine (${old}); this sawbuck pins v${ENGINE}. ${cli('contract')} gives the line to change.`); } }

console.log(out.join('\n'));
