#!/usr/bin/env node
// sawbuck init: generate the CONTRACT (promptwheel.config.json) for this repo.
//
// Base = `promptwheel init` (stack-detected tests + antihack tripwires). Then
// INVESTIGATE git history via the logbook and show the EVIDENCE: what has actually
// broken here (reverts, suppressions, test-weakenings, hot files), so the contract
// is tuned to this repo and EXPLAINED, not generic. Deterministic, zero-LLM, zero-dep.
//
// TTY-aware by design: a human in a terminal gets a wizard (review the contract +
// the evidence, toggle guards, confirm); a pipe / CI / agent gets a non-interactive
// write with sensible defaults, so init stays scriptable. Flags:
//   -y, --yes         non-interactive: accept the proposed contract and write it
//   --wizard          force the interactive wizard even without a TTY
//   --no-investigate  skip the git-history step (just the base contract)
//   --force           overwrite an existing promptwheel.config.json
//   --preset <name>   pass through to `promptwheel init`
//   --merge           only the merge step: pull requests merge on their own once CI and Sawbuck pass (merge.mjs);
//                     with --yes it makes the changes, with --dry-run it lists them
//
// The one install in one pass (framework PACKAGING.md, "One install"): a person at a terminal is taken on from the
// contract to the merge step and a release path, each with a yes of its own, and a step that can't be taken yet says
// why. Run again where the contract is, it goes straight to those steps. A pipe, CI or an agent's run never reaches
// them: the merge step changes GitHub, and the hold asks before an agent's `init --merge`.

import './pipe.mjs';
import { writeAgentBlock, keptLine } from './agent-block.mjs';
import { setupText } from './audit.mjs';
import { canAsk } from './offer.mjs';
import { mergeStep, githubRepo } from './merge.mjs';
import { autoMergeOn, listed, remember } from './release/automerge.mjs';
import { openStore, defaultDir } from './release/store.mjs';
import { init as releaseInit, facts as releaseFacts } from './release/init.mjs';
import { agentsHere, listed as andList } from './agents.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { PW } from './bins.mjs';
import { events as history, failure as historyFailure } from './memory.mjs';
import { ownGitOn, personEnv } from './own-git.mjs';
const SELF = join(dirname(fileURLToPath(import.meta.url)), 'sawbuck.mjs');   // attach, as a person types it
ownGitOn();   // when this file is run by itself; under sawbuck it is on already (own-git.mjs)

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const out = (s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n');
const repo = (() => { try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } })();
// the contract is checked against git history, so outside a repository there is nothing to write it for
if (!repo) { process.stderr.write(`sawbuck: ${process.cwd()} is not a git repository (run init inside your project)\n`); process.exit(64); }

const yes = has('--yes') || has('-y');
// 0.3.0: the merge step alone, for a repository that has its contract (the owner's C117: part of sawbuck init)
if (has('--merge')) process.exit(mergeStep(repo, { yes, dryRun: has('--dry-run') }));
if (has('--dry-run')) { process.stderr.write('sawbuck: --dry-run is for init --merge (it lists the merge step and changes nothing); init itself takes --wizard to look before it writes\n'); process.exit(64); }
const forceWizard = has('--wizard');
const investigate = !has('--no-investigate');
const force = has('--force');
const noBlock = has('--no-agent-block');
const rewriteBlock = has('--rewrite-block');
const presetIdx = argv.indexOf('--preset');
const preset = presetIdx > -1 ? argv[presetIdx + 1] : null;

const cfgPath = join(repo, 'promptwheel.config.json');
const priorExisted = existsSync(cfgPath);
// a person at a terminal is offered the steps after the contract (canAsk reads --yes, not -y)
const person = canAsk() && !yes;
if (priorExisted && !force) {
  if (!person) { out('sawbuck init: promptwheel.config.json already exists. Pass --force to regenerate. To let pull requests merge on their own once CI and Sawbuck pass: sawbuck init --merge'); process.exit(2); }
  out('sawbuck init: this repo has its contract (promptwheel.config.json; --force writes it again)');
  await moreSteps(); process.exit(0);
}
const prior = priorExisted ? readFileSync(cfgPath, 'utf8') : null;
const restore = () => { try { if (prior != null) writeFileSync(cfgPath, prior); else if (existsSync(cfgPath)) unlinkSync(cfgPath); } catch {} };

// 1) base contract from promptwheel init (stack-detected tests + antihack tripwires)
// --no-agent-block: suppress promptwheel's own AGENTS.md gate block here; sawbuck writes its own
// sawbuck-flavored contract block below, so the user does not get two overlapping agent guides.
const pwArgs = ['init', '--force', '--no-agent-block'];
if (preset) pwArgs.push('--preset', preset);
try { execFileSync(process.execPath, [PW, ...pwArgs], { cwd: repo, stdio: 'ignore', env: personEnv() }); }
catch { restore(); out('sawbuck init: could not generate the base contract (promptwheel init failed).'); process.exit(1); }
let cfg;
try { cfg = JSON.parse(readFileSync(cfgPath, 'utf8')); } catch { restore(); out('sawbuck init: base contract unreadable.'); process.exit(1); }

// 2) investigate git history: what actually breaks here
const evidence = investigate ? investigateHistory() : null;
const rationale = guardRationale(evidence);

// 3) non-interactive write, or the wizard
const interactive = forceWizard || (process.stdin.isTTY && !yes);
if (interactive) runWizard();
else { writeCfg(); report(); }

// ---------------------------------------------------------------------------
function investigateHistory() {
  const events = history(repo);   // every event, through the one adapter: not the newest 200, and none of Logbook's own count lines
  if (!events.length && historyFailure()) return { failed: historyFailure() };   // unread is not empty
  const codeish = (p) => /\.(m?[jt]sx?|cjs|py|go|rs|rb|java|kt|c|cc|cpp|h|hpp|php|swift|scala|clj|ex|exs)$/i.test(p);
  let reverts = 0, suppressions = 0, weakenings = 0;
  const freq = new Map();
  for (const e of events) {
    if (e.revert) reverts++;
    if (e.suppressions && e.suppressions.length) suppressions += e.suppressions.length;
    if ((e.del_asserts || 0) > (e.add_asserts || 0) + 2) weakenings++;
    for (const f of (e.files || [])) { const p = f.replace(/\{[^}]*=>\s*([^}]*)\}/g, '$1').replace(/\/{2,}/g, '/'); if (codeish(p)) freq.set(p, (freq.get(p) || 0) + 1); }
  }
  const hot = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([path, changes]) => ({ path, changes }));
  return { commits: events.length, reverts, suppressions, weakenings, hot };
}

// which guards the history justifies (annotations shown next to the contract)
function guardRationale(ev) {
  if (!ev) return {};
  const r = {};
  if (ev.suppressions > 0) r.suppressions = `${ev.suppressions} suppression${ev.suppressions === 1 ? '' : 's'} added in this repo's history`;
  if (ev.weakenings > 0) { const m = `${ev.weakenings} test-weakening${ev.weakenings === 1 ? '' : 's'} in history`; r.assertions = m; r.test_count = m; r.skipped_tests = m; }
  return r;
}

function evidenceLines() {
  if (!evidence) return ['  (history investigation skipped)'];
  if (evidence.failed) return [`  (the git history could not be read, so nothing here comes from it: ${evidence.failed})`];
  if (!evidence.commits) return ['  (no git history yet to investigate)'];
  const L = [`  history: ${evidence.commits} commits, ${evidence.reverts} reverts, ${evidence.suppressions} suppressions, ${evidence.weakenings} test-weakenings`];
  if (evidence.hot.length) { L.push('  hot files (change most often, worth watching):'); for (const h of evidence.hot) L.push(`    ${String(h.changes).padStart(3)}x  ${h.path}`); }
  return L;
}

function describeMetric(m) {
  const dir = m.direction === 'pass' ? 'must pass' : m.direction === 'down' ? 'must not rise' : 'must not fall';
  const role = m.guard ? 'guard' : 'info';
  const why = rationale[m.name] ? `   <- ${rationale[m.name]}` : '';
  return `${m.name} (${dir}, ${role})${why}`;
}

function writeCfg() { writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); }

function report() {
  out('sawbuck: wrote promptwheel.config.json');
  if (!noBlock) {
    const w = writeAgentBlock(repo, { rewrite: rewriteBlock });
    if (w.length) out(`sawbuck: wrote the agent guide (the contract rules) to ${w.join(', ')}`);
    if (w.kept.length) out(keptLine(w.kept));
  }
  out("\n  the contract (what a win must satisfy):");
  for (const m of cfg.metrics) out('    - ' + describeMetric(m));
  if (evidence) { out('\n  investigated this repo:'); for (const l of evidenceLines()) out(l); }
  // the rules audit's first pass (audit.mjs): the pairs and strong phrases only, and nothing when there are none
  if (!noBlock) { const a = setupText(repo); if (a) process.stdout.write(a); }
  out('\n  next:  sawbuck attach           # enforce the contract every commit');
  out('         sawbuck check            # verify your uncommitted changes now');
  out('         sawbuck contract --full  # the pull request check; then sawbuck init --merge lets pull requests merge on their own');
}

function runWizard() {
  out('sawbuck init: a contract for this repo\n');
  if (evidence) { out('  investigated this repo:'); for (const l of evidenceLines()) out(l); out(''); }
  out('  proposed contract:');
  cfg.metrics.forEach((m, i) => out(`    [x] ${i + 1}. ${describeMetric(m)}`));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const off = new Set();
  const ask = () => rl.question('\n  toggle a number to drop/keep it, Enter to accept, q to abort: ', (a) => {
    a = a.trim();
    if (a === '') { finish(); return; }
    if (a === 'q' || a === 'Q') { restore(); out('sawbuck init: aborted, no changes written.'); rl.close(); process.exit(1); }
    const n = parseInt(a, 10);
    if (n >= 1 && n <= cfg.metrics.length) {
      const m = cfg.metrics[n - 1];
      if (off.has(n)) off.delete(n); else off.add(n);
      out(`    [${off.has(n) ? ' ' : 'x'}] ${n}. ${m.name} ${off.has(n) ? 'dropped' : 'kept'}`);
    } else { out('  (enter a number from the list, Enter to accept, or q)'); }
    ask();
  });
  const finish = () => {
    cfg.metrics = cfg.metrics.filter((_, i) => !off.has(i + 1));
    if (!cfg.metrics.length) { rl.close(); restore(); out('sawbuck init: no metrics left to enforce, aborted.'); process.exit(1); }
    writeCfg();
    out('');
    report();
    if (person) moreSteps(rl); else rl.close();
  };
  ask();
}

// The steps after the contract, for a person at a terminal: the agents on this machine wired here, the merge step,
// whether a pause takes pull requests out of auto-merge here, then a release path. Each is offered only where it can be taken now, with a yes of its own (Enter is
// no); the merge step's dry run says why it can't yet. One readline throughout, and nothing asynchronous between its
// questions, so keys typed ahead are not lost.
function moreSteps(rl = createInterface({ input: process.stdin, output: process.stdout })) {
  return new Promise((done) => {
    const yn = (q, then) => rl.question(q, (a) => then(/^\s*y(es)?\s*$/i.test(a)));
    const end = () => { rl.close(); done(); };
    rl.on('close', done);   // the input ended (Ctrl-D): nothing more is asked or changed
    rl.on('SIGINT', () => { out(''); process.exit(130); });
    const release = () => {
      let f = null; try { if (!existsSync(join(repo, 'release.json'))) f = releaseFacts(repo); } catch {}
      if (!f || !f.kinds.length) { end(); return; }   // it publishes nothing, or its release path is here already
      out(`\n  releases: ${f.name} publishes (${f.kinds.join(' + ')}), and sawbuck release init drafts its release path`);
      yn('  draft it now (release.json, and a publish workflow where a registry takes an upload; nothing is committed)? y/N ', (y) => {
        if (y) { try { for (const l of releaseInit(repo).said) out('  ' + l); } catch (e) { out(`  sawbuck release init: ${e.message}`); } }
        end();
      });
    };
    // a pause (sawbuck pause until ...) stops tags; where auto-merge is on, it can stop merges too (release/automerge.mjs)
    const pauses = () => {
      let slug = null; let store = null;
      try { const g = githubRepo(execFileSync('git', ['-C', repo, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); if (g) slug = `${g.owner}/${g.name}`; store = openStore(defaultDir()); } catch {}
      if (!slug || !store || autoMergeOn(slug) !== true) { release(); return; }
      let on = false; try { on = listed(store).repos.includes(slug); } catch {}
      if (on) { out(`\n  pauses: a pause of releases takes ${slug}'s pull requests out of auto-merge until it ends (sawbuck pause merges drop ${slug} to stop that)`); release(); return; }
      out(`\n  pauses: sawbuck pause until "HH:MM" --said "..." stops tags; it can stop merges here too`);
      yn(`  while releases are paused, take ${slug}'s pull requests out of auto-merge, and put them back when the pause ends? y/N `, (y) => {
        if (y) { try { out(`  ${remember(store, slug)}`); } catch (e) { out(`  sawbuck pause merges: ${e.message}`); } }
        release();
      });
    };
    const merging = () => {
      const plan = []; const can = mergeStep(repo, { dryRun: true, out: (s) => plan.push(s) }) === 0;
      if (!can) { out(`\n  pull requests that merge on their own (sawbuck init --merge): not yet: ${String(plan[0] || '').replace(/^sawbuck init --merge: /, '')}`); release(); return; }
      out(''); for (const l of plan) out('  ' + l);
      yn('  make these changes on GitHub now? y/N ', (y) => {
        if (y) { const shown = new Set([...plan, plan[0].replace(/ \(a dry run: nothing is changed\)$/, '')]); out(''); mergeStep(repo, { yes: true, out: (s) => { if (!shown.has(s)) out('  ' + s); } }); }
        pauses();
      });
    };
    // the agent CLIs that have run on this machine (agents.mjs), and those not yet wired here: one yes runs sawbuck attach
    // for each, as typed by hand (attach --codex, --gemini, --opencode, --cursor); its files stay out of git status
    let found = []; try { found = agentsHere(repo); } catch {}
    const todo = found.filter((a) => !a.wired && a.can);
    if (!todo.length) { merging(); return; }
    out(`\n  agents: ${andList(found.map((a) => a.name))} ${found.length > 1 ? 'have' : 'has'} run on this machine; Sawbuck checks each turn of an agent wired here (sawbuck attach)`);
    yn(`  wire ${andList(todo.map((a) => a.name))} in this repo now (files kept out of git status; nothing is committed)? y/N `, (y) => {
      if (y) {
        for (const a of todo) {
          const r = spawnSync(process.execPath, [SELF, 'attach', repo, ...a.flags], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
          for (const l of `${r.stdout || ''}${r.stderr || ''}`.split('\n').filter((x) => x.trim())) out('  ' + l);
        }
      }
      merging();
    });
  });
}
