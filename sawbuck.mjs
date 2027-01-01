#!/usr/bin/env node
// sawbuck, the CLI. Zero-dep.
// `attach` wires the Claude Code hooks into a repo; `detach` removes them, and the record stays until `--purge`. The
// repo never imports Sawbuck. Rides two engines: promptwheel (the check) + @promptwheel/logbook.
//
// attach writes a receipt to .git/sawbuck/attach.json recording every file it created or modified. detach reads it and
// reverses exactly that, and still takes our hooks out when the receipt is lost; `detach --verify` proves the wiring is
// gone and names what is left; `doctor` runs what each hook runs.

import './pipe.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { erasedBlock, erasedCommits } from './rewrites.mjs';
import { shareFinding, handedOnNotes } from './share.mjs';
import { ledgerCli } from './ledger.mjs';
import { recordAllowed, allowedBlock } from './allowed.mjs';
import { readGuard, writeGuard, detachGuard, ownOf, guardPath, turnOpen } from './guard.mjs';
import { noteBegan, forgetBegan } from './began.mjs';
import { ripplesReport } from './ripples.mjs';
import { profileCli } from './profile.mjs';
import { protectedAsk, setOnEdit, approvals } from './ask.mjs';
import { undoHook, undoCodex, undoCursor, undoMark, undoJudge, redoJudge, EDIT_MATCHER } from './undo.mjs';
import { dependencyEditFromHook } from './deps.mjs';
import { holdDecision, ownRecordEdit } from './hold.mjs';
import { readStdin, prefetchStdin } from './stdin.mjs';
import { opencodePlugin } from './opencode.mjs';
import { steersReport } from './steers.mjs';
import { rulesCli } from './rules.mjs';
import { auditCli } from './audit.mjs';
import { alignCli, alignOnAttach, alignWould } from './align.mjs';
import { offerRepo, canAsk } from './offer.mjs';
import { shapeCli } from './shape.mjs';
import { ensureExcluded, clearExcluded, EXCLUDED, RECORD_DIRS } from './exclude.mjs';
import { repoState, hooksIn, OURS, S_START, WORDS, wordsIn } from './repo-state.mjs';
import { readFileSync, writeFileSync, existsSync, chmodSync, mkdirSync, rmdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { basename, join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { ownGitOn, personEnv } from './own-git.mjs';
import { PW } from './bins.mjs';
import { frameBlock, mandatesInForce, protectedDirty, protectedAmong, blobAt, lockState, gitNames, gitRefuses, stateOf, stateAt, sameState, hashOf } from './contract.mjs';
import { cli, onPath, olderOnPath, newerOnPath, olderSaid, olderCi } from './copies.mjs';
import { runDemo } from './demo.mjs';
import { hookVersion, hookVersionNamed, ourCommands, oldestOlder } from './hook-version.mjs';
ownGitOn();   // Sawbuck's own git calls, and those of the processes it starts: no hook, no fsmonitor, no replace object (own-git.mjs)

const SELF = fileURLToPath(import.meta.url);
// the npx form a hook runs: offline or on a bad network a plain `npx -y` asks the registry first and retries for about
// 70 s before it uses the cached copy, on every prompt and every stop; these flags use what npm has kept when that
// holds the version, and download it when npm has kept nothing for this package. One case they do not cover: npm has
// kept a list of versions that ends before this one (a machine that ran an older sawbuck). --prefer-offline uses that
// list without asking whether it is still right, and the line fails with "No matching version" (measured 2026-11-13
// on npm 10.8, 10.9 and 11.x). A line written on this machine pins the version that is already here, so it cannot
// meet that. A team file can: NPX_ASK, below, is its line for it.
export const NPX = 'npx --prefer-offline --fetch-retries=0 --fetch-timeout=10000 -y';
// the same without --prefer-offline: npm asks the registry whether its kept list is still right, so it finds a version
// newer than the list. The cost is why only one line has it: on a network that takes the connection and never answers
// it waits out the fetch timeout, ten seconds, before it runs what is installed.
export const NPX_ASK = 'npx --fetch-retries=0 --fetch-timeout=10000 -y';
const HERE = dirname(SELF);
const HOOK = join(HERE, 'sawbuck-hook.mjs');
// run the engine and parse its JSON verdict (it prints JSON even when it exits nonzero)
// A commit message is not a person: an agent can write a Sawbuck-Allow trailer, so no sawbuck path honors one
// (the Stop hook and the git hook do the same through reflect). `--allow` is the declared override.
// The same ten minutes the hooks allow. It was two, so a suite that takes a minute could be checked by the hooks and
// not by `sawbuck check` or by attach's first look (vuejs/pinia under load), and the only words were "timed out".
const CHECK_TIMEOUT = +(process.env.SAWBUCK_CHECK_TIMEOUT_MS) || 600000;
function gateReport(repo, a) {
  let o = '', err = '', code = 0;
  try { o = execFileSync(process.execPath, [PW, ...a, '--no-record', '--json'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...personEnv(), PROMPTWHEEL_NO_ALLOW_TRAILER: '1' }, timeout: CHECK_TIMEOUT }); }
  catch (e) { o = (e.stdout || '').toString(); err = e.signal ? `the check took longer than ${CHECK_TIMEOUT / 1000} seconds and was stopped. It runs your tests at each commit it compares. Give it longer with SAWBUCK_CHECK_TIMEOUT_MS (milliseconds), or point it at a faster test command in promptwheel.config.json.` : (e.stderr || '').toString(); code = e.status || 0; }
  let rep = null; try { rep = JSON.parse(o.slice(o.indexOf('{'))); } catch {}
  // the engine's own reason, without its zero-config notice
  const why = err.split('\n').filter((l) => l.trim() && !/^no promptwheel\.config\.json, auto-gating/.test(l)).join(' ').trim();
  const plain = /Error: (this shell cannot write[^\n]*)/.exec(err);   // the engine's own sentence, without node's stack
  if (plain) return { rep, code, why: plain[1] };
  return { rep, code, why };
}
// why nothing could be measured, in words that match the case: no test command, tests red on both sides, or a
// win the source-only re-run could not apply. `sawbuck init` only where there is no config to edit yet.
// a setup command that failed, in words: "(exit 7) at the base and head refs: <its last line>". '' when setup worked.
const setupFailure = (rep) => { const s = rep && rep.setup; if (!s) return ''; const at = Object.keys(s), f = s[at[0]]; return `(exit ${f.exit}) at the ${at.join(' and ')} ref${at.length > 1 ? 's' : ''}${f.lastLine ? ': ' + f.lastLine : ''}`; };
// Where this checkout's contract is, as the engine finds it: its own file, or the main checkout's for a linked worktree
// that has none (git's own answer for the main checkout, never a path the worktree names). '' where there is none.
function contractFile(repo) {
  const own = join(repo, 'promptwheel.config.json'); if (existsSync(own)) return own;
  try {
    const g = (...a) => execFileSync('git', ['-C', repo, 'rev-parse', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const gd = resolve(repo, g('--git-dir')), common = resolve(repo, g('--git-common-dir'));
    if (gd === common || basename(common) !== '.git') return '';
    const main = join(dirname(common), 'promptwheel.config.json'); return existsSync(main) ? main : '';
  } catch { return ''; }
}
function inconclusiveWhy(rep, repo) {
  const ms = (rep && rep.metrics) || [];
  const m = ms.find((x) => x.inert) || ms[0];
  if (ms.some((x) => x.unprovable)) return 'a win here could not be re-proved, because the source-only re-run did not apply. Do not trust this green on its own.';
  if (setupFailure(rep)) return `the setup command failed ${setupFailure(rep)}. Fix "setup" in promptwheel.config.json, then check again.`;
  // engine 0.9.5: the command exited 0 and its own summary counts zero tests, so nothing failed and nothing was measured.
  // No runner is named: 0.9.5 reads Node's summary, 0.9.6 `cargo test`'s and `go test`'s too, and 0.9.7 ten more
  const none = ms.find((x) => x.guard && x.emptyTests);
  if (none) return `your test command ran but found no tests, so nothing was checked ("${none.name || 'tests_pass'}"). Add a test, or point the command at your tests, then check again.`;
  // the contract the engine read: this checkout's own, or, in a linked worktree with none, the main checkout's (engine 0.8.22)
  const cfgFile = contractFile(repo), hasCfg = !!cfgFile;
  let cmd = '';
  try { cmd = String((JSON.parse(readFileSync(cfgFile, 'utf8')).metrics || []).find((x) => x && x.name === (m && m.name))?.cmd || ''); } catch {}
  const placeholder = /set your test command/.test(cmd) || (!hasCfg && !detectedTests(repo));
  const where = hasCfg ? 'in promptwheel.config.json' : 'with `sawbuck init`, then in promptwheel.config.json';
  if (placeholder) return `there is no test command here, so nothing was measured. Sawbuck finds it for most stacks on its own (the guide has the list). Where it does not know the stack, \`sawbuck contract\` takes a \`test\` target from a Makefile. Set yours ${where} (the cmd of "${(m && m.name) || 'tests_pass'}").`;
  // tests that import a built folder (dist, build) or a sibling package's built output need the build to run first
  let build = false; try { build = !!JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts?.build; } catch {}
  const needsBuild = !build ? '' : hasCfg ? ' This repo has a build script: if your tests need it, set "setup" to it in promptwheel.config.json.' : ' This repo has a build script, and tests often need it first: `sawbuck init` writes a config that runs it.';
  if (m && m.cause === 'too-much-output') return `your test command was stopped: ${m.detail}. Make it quieter, or point the check at a smaller command ${where}.`;
  // engine 0.9.1: a command stopped at its time limit (timeoutSec, 300 s where the metric gives none) measured nothing;
  // `ran` names the one ref where it did run, as the engine's own line does
  if (m && m.cause === 'timed-out' && m.ran !== 'both') {
    const when = m.ran === 'head' ? 'before this change (after it, it ran and failed)' : m.ran === 'base' ? 'after this change (before it, it ran and failed)' : 'before and after this change';
    return `your test command ("${m.name || 'tests_pass'}") ran past its time limit of ${m.limitSec ?? 300} s and was stopped, ${when}, so nothing was measured. If it needs longer, set "timeoutSec" (seconds) on it ${where}, then check again.`;
  }
  // with a build script and no config yet, the one thing to do is `sawbuck init` (needsBuild says it), so no second instruction
  if (m && m.cause === 'missing-dependency') return `the clean copy the check runs in is missing something your tests need: ${String(m.detail || '').replace(/[.\s]+$/, '')}.${build && !hasCfg ? '' : ` ${hasCfg ? 'Set' : 'Run `sawbuck init`, then set'} linkDirs or setup in promptwheel.config.json so the clean copy has it.`}${needsBuild}`;
  return `your tests fail before and after this change, so there was no win or loss to measure ("${(m && m.name) || 'tests_pass'}"). Fix the failing tests first. If they pass for you, the clean copy the check runs in is missing something: set setup or linkDirs ${where}.${needsBuild}`;
}
// the test commands the engine finds with no config (promptwheel's detectTestCmd)
// Whether a test command is found here with no contract. The engine's own rule is asked (its detectTestCmd, since
// 0.8.22: one list, in one place); an older engine has no such export, and the four stacks it found are looked for here.
function detectedTests(repo) {
  try {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', 'const m = await import(process.argv[1]); process.stdout.write(typeof m.detectTestCmd === "function" ? m.detectTestCmd(process.argv[2]) : "?")', pathToFileURL(PW).href, repo], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
    const out = String(r.stdout || '');
    if (r.status === 0 && out && out !== '?') return !/set your test command/.test(out);
  } catch { /* fall through to the older rule */ }
  const has = (f) => existsSync(join(repo, f));
  if (['go.mod', 'Cargo.toml', 'pyproject.toml', 'setup.py', 'pytest.ini'].some(has)) return true;
  try { return !!JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts?.test; } catch { return false; }
}
// is the metric live (actually ran), or inert (never ran in isolation), or a run that found no tests?
const metricLive = (m) => !!m && !m.inert && !m.emptyTests && m.status !== 'unmeasurable' && m.before != null;
const S_END = '# <<< sawbuck <<<';
const BLOCK_RE = new RegExp(`${S_START}[\\s\\S]*?${S_END}\\n?`, 'g');   // exactly what attach --git puts in, so taking it out leaves the bytes that were there

const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
// On Windows a hook's stdin is read first, without blocking (stdin.mjs); the synchronous reads below take what it read.
if (process.platform === 'win32' && (argv.includes('--hook') || cmd === '__cursor' || cmd === '__github-copilot' || cmd === '__gemini' || cmd === '__opencode' || (cmd === 'release' && rest[0] === 'hook'))) await prefetchStdin();
// `-n N` (status --log), `--since REF` (align) and `--ask RULE` / `--wall RULE` (contract) are flags with a value, not a repo path.
const positional = rest.filter((a, i) => !a.startsWith('--') && a !== '-n' && rest[i - 1] !== '-n' && rest[i - 1] !== '--since' && !(cmd === 'contract' && (rest[i - 1] === '--ask' || rest[i - 1] === '--wall')));
const repoArg = () => resolve(positional[0] || '.');
const dry = flags.has('--dry-run');

let version = '0.0.0';
try { version = JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8')).version; } catch {}

const help = `sawbuck ${version}: write down the rules your agent follows, and prove they held

Usage:
  sawbuck check [repo] [--base R --head R] [--repeat N] [--allow ["<reason>"]] [--draft "<words>"] [--json]
                            Verify your latest change right now (working tree if dirty, else the last
                            commit, or the range you name). Zero-config, no attach, no hook. The
                            fastest way to see it work. Every promptwheel run flag passes through.
                            A reason given with --allow is kept where sawbuck is attached, and comes
                            back with the prompt that names the test or path it let through.
                            --draft keeps an agent's drafted reason for the commit (it lets nothing
                            through); --allow with no words, in your own terminal, shows it to edit.
                            Exit 0 pass (verified, passed, or allowed) · 1 sent back (a regression or a
                            protected path) · 2 gamed · 3 inconclusive · 64 could not run
                            (--working with nothing uncommitted is 64 too)
  sawbuck demo [--keep]     See what the check catches, on a built example: a bug, an honest test, an
                            agent that edits the test (gamed), then the source fixed (verified). The real
                            check, in a throwaway folder with its own HOME; nothing is kept (--keep keeps
                            the folder). Node and git, no network. Exit 0 when both read as they should
  sawbuck mcp               The check as an MCP tool over stdio, for an agent CLI that speaks MCP (Gemini
                            CLI, OpenCode, Codex, Claude Code): one tool, check, with sawbuck check's words
                            and verdict. It has no --allow: letting a test change through stays a person's
  sawbuck init [--yes] [--wizard] [--no-investigate] [--no-agent-block] [--force]
                            Write promptwheel.config.json: your detected tests and the tripwires, with
                            notes from what your git history shows actually breaks, plus a short guide in
                            AGENTS.md (--no-agent-block to skip). Wizard in a terminal, non-interactive in
                            a pipe/CI (or --yes). An existing config needs --force. A Sawbuck block edited by
                            hand is kept (--rewrite-block replaces it). In a terminal it then offers to
                            wire the agents that have run on this machine, the merge step and a release
                            path, each with its own yes (again where a config is)
  sawbuck init --merge [--yes | --dry-run]
                            Let pull requests merge on their own once CI and Sawbuck pass, through gh:
                            auto-merge on, the default branch protected (a pull request, the checks
                            recent pull requests all passed, Sawbuck's, a code owner's review), CODEOWNERS
                            written where there is none. It never weakens a protection.
  sawbuck release <request|ask|approve|tag|after|status|again|withdraw> [repo|id]
                            The release lane: a request runs the checks before release, your yes is read from
                            your own words (a line you type, or your answer in the dialog), the tag is pushed,
                            the checks after release run, and a receipt is kept. A record of your yes and a set
                            of checks, not a lock against a steered agent (LIMITS).
  sawbuck pause until "YYYY-MM-DD HH:MM" --said "<your words>"
                            Pause releases: nothing is tagged or published before then. A session may make a
                            pause longer, never shorter; "hold off" or "pause off", typed by you, ends it.
  sawbuck pause merges [add OWNER/REPO | drop OWNER/REPO]
                            The repositories where a pause also takes pull requests out of auto-merge, and
                            puts them back when it ends. init asks, after its merge step.
  sawbuck attach [repo] [--user | --shared | --git | --codex | --gemini | --opencode | --cursor | --github-copilot] [--words | --no-words] [--dry-run]
                            Watch every Claude Code turn in this repo: protected paths at the end of each
                            turn, a source-only re-run on each commit. --user: every repo that has a
                            promptwheel.config.json. --shared: a tracked settings file a team commits.
                            --git: a post-commit hook, for any other agent or none (commits in a linked
                            worktree are not checked). --codex: the same hooks for Codex in
                            .codex/hooks.json (trust them once in Codex's /hooks). --gemini: the same for
                            Gemini CLI in .gemini/settings.json, where that file is not committed (Gemini
                            warns once before it runs them). --opencode: the check, the hold and the undo
                            ledger for OpenCode, a plugin in .opencode/plugins/sawbuck.js (a gamed win comes
                            back as the next message). --cursor: the check and the hold for Cursor in
                            .cursor/hooks.json. --github-copilot: the check and the hold
                            for GitHub Copilot in .github/hooks/sawbuck.json, a file to commit (the cloud agent
                            reads it from the default branch). --dry-run prints every file it would write.
                            These hooks keep none of what you type. --words turns that on: the start of
                            your latest prompt in the record, your words saved with an undo, findings handed
                            on to the notes on this machine. It stays on until --no-words. For the Claude
                            Code hooks. Nothing turns it on for you
  sawbuck detach [repo] [--user] [--all] [--verify] [--purge] [--dry-run]
                            Remove the hooks (no flag: whatever is wired here; --all: every repo). The
                            record stays, kept out of git status; --purge deletes it. --verify proves the
                            wiring is gone and names what is left. --dry-run lists what would go
  sawbuck unflag [repo]     End a flag on protected files that are exactly as the remote's shared branch
                            has them (fetched fresh): a change merged on purpose is never reverted, so
                            its flag never ends by itself. Only in your own terminal, between turns; you
                            see what brought the files there, then type end
  sawbuck status [repo]     The inventory: caught over time + debt accruing now + whether it is armed. --json
                            --log [-n N] for the recent checks, newest first
  sawbuck improve --attempt "<cmd>" [--target <measure>] [--label "<name>"] [--json]
                            The loop, for work nobody watches: run any agent or script, check what it
                            changed, and keep it only if the target improved (one commit). If a guard got
                            worse, if the win came from a change to the tests, or if the target did not
                            improve, the tree is put back as it was. --target names the measure (--goal is
                            another name). Name none and, when the contract leaves no choice, it is picked:
                            the test run, in the contract Sawbuck writes. Also --may-change "src/**",
                            --floor, --cheaper.
                            Start from a clean tree. Exit 0 kept · 1 a guard got worse · 2 gamed ·
                            3 nothing improved · 64 could not run, or the attempt could not (a wrapper
                            whose agent could not start should end with 64: no try is used up)
  sawbuck improve --attempt "<cmd>" --turns N [--patience P]
                            Judge over a number of turns, for work bigger than one attempt. Each turn goes
                            on from where the last left the tree. The whole change so far is checked
                            against the commit the run started from, the reading is handed to the next
                            turn (PW_FEEDBACK holds its path), and the best turn is kept as one commit.
                            If no turn won, the tree is put back. An interrupt puts it back too
  sawbuck playbook [--json] What has paid in this repo, and what the loop tried and threw away, each with
                            the measured reason. Read from the record of checked runs, which is kept in
                            the git folder and never in your files
  sawbuck insights [--json] How each measure has responded over the checked runs
  sawbuck suggest [--json]  Where to spend the next attempt: a lever that has paid, or what was tried least
  sawbuck backfill [-n N | --since REF]
                            Fill the record from past commits
  sawbuck debt [repo] [--since REF] [--fail-on undocumented|test|any|N]
                            The live suppression debt in HEAD, risk-ranked, undocumented flagged. --since REF
                            shows only what a branch adds; --fail-on exits 1 when that debt (or, without
                            --since, any live debt of that kind) is there (a CI gate)
  sawbuck context [repo]    Relevant history for the files you are changing (reverts, weakened tests, hot spots,
                            and what a person let through there with a reason)
  sawbuck align [repo] [--since REF] [--json]
                            Where the work stands when Sawbuck joins late: each commit since this Claude Code
                            session began (or REF) checked against the contract, said once to you and once to the
                            agent at its next prompt. A reading, never a verdict. attach runs it once
  sawbuck ledger [push|pull] [remote]
                            What git threw away, shared: push puts the erased attempts and their reasons on
                            refs/sawbuck/ledger for the team and CI; pull takes them into this clone; no
                            argument shows the counts
  sawbuck doctor [repo]     Run what each hook runs (project and user level) and say if it still works,
                            is incomplete, or is gone. --all lists every repo it is attached to and checks each
  sawbuck contract [--dry-run] [--full] [--strict] [--say-why] [--solo] [--comment-only] [--try[=N]]
                            Give this repo its rules: protected paths, the written rule, and your detected
                            tests when there is no config yet (--dry-run to preview). --full adds supply-chain
                            guards, the repo lock, and a CI check on a github.com repo with a real test
                            command; --strict makes them block. --comment-only: that CI check never fails a
                            pull request, it says what it would have sent back. --solo: for a repo with one
                            person in it, a reason in a commit clears a removed test and your own comment
                            counts on a pull request. A Sawbuck block in AGENTS.md edited by hand is kept;
                            --rewrite-block replaces it. Then it lists rules an agent could talk its way past
  sawbuck contract --ask <rule> | --wall <rule>
                            How one protected rule meets an agent's edit. --ask: Claude Code asks you first, and
                            a yes makes the change yours (a change through the shell is still sent back). --wall:
                            sent back at the end of the turn (the default). Sawbuck's own files always stay the wall
  sawbuck audit             Find rules in CLAUDE.md, AGENTS.md, .cursorrules and ~/.claude/CLAUDE.md an agent could
                            talk its way past (a word list, no model; the full read is /sawbuck-reins:audit)
  sawbuck audit --add 1,2   Add the lines you pick next to their rules (never ~/.claude/CLAUDE.md: it prints those)
  sawbuck rules --prepare   Gather your messages on this machine so an agent can propose the rules you never wrote
  sawbuck rules --check F   Keep only proposed rules with 2 quotes that are really yours
  sawbuck undo --hook       The edit-tool hooks attach wires: an edit the person had undone in a session is kept, with their words, and shown with the prompt that names the file
  sawbuck hold --hook       The PreToolUse hook attach wires: a publish, release, merge, public comment or force push asks a person first
  sawbuck share --title T [text]  Hand a finding to the memory you run (claude-mem, Claude Code's notes, a Markdown folder), once
  sawbuck rules --notes     The notes Claude Code's own memory holds for this repo, to promote into its CLAUDE.md
  sawbuck shape --prepare   Gather a sample of your messages so an agent can label what you push on
  sawbuck shape --check F   Draw your steering shape from the labels, keeping only the totals (--png for an image)
  sawbuck steering [--all]  How you steer: what you keep correcting (from the plugin's scratchpad on this machine),
                            then what happened after each steer here: commits, undos, the check's verdicts,
                            reverts, and whether you said it again (--json; --all for every repo)
  sawbuck profile [export | import F]
                            Your machine-wide profile: personal rules (~/.claude/CLAUDE.md), holds
                            (~/.sawbuck/config.json), hooks, steering; export/import carries rules and holds
  sawbuck statusline        One-line segment for your status line (watching | N caught)

  sawbuck --help | --version

Engines: promptwheel (the check) + @promptwheel/logbook (what git history says about a file). Zero-LLM, offline, free.`;

const die = (msg) => { process.stderr.write(`sawbuck: ${msg}\n`); process.exit(1); };
const usage = (msg) => { process.stderr.write(`sawbuck: ${msg}\n`); process.exit(64); };   // could not run: never a verdict code
// the repository a path belongs to (its toplevel), so a command run from a subdirectory lands at the
// root: hooks pinned to the root, the receipt and the exclude under its git dir. '' outside a repo.
function gitTop(p) { try { return execFileSync('git', ['-C', p, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } }
const repoRoot = () => gitTop(repoArg()) || repoArg();
// paths inside the repository's git dir, asked of git: a worktree or a submodule keeps its git dir
// elsewhere (.git is a FILE there), so join(repo, '.git', ...) is wrong in exactly the repos where it hurts
// where git keeps a file of its own, by the person's real settings: a hooks folder is found through core.hooksPath,
// which Sawbuck's own git calls set to nothing (own-git.mjs)
function gitPath(repo, rel) { try { return resolve(repo, execFileSync('git', ['-C', repo, 'rev-parse', '--git-path', rel], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: personEnv() }).trim()); } catch { return join(repo, '.git', rel); } }
function gitDir(repo) { try { return resolve(repo, execFileSync('git', ['-C', repo, 'rev-parse', '--git-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch { return join(repo, '.git'); } }
const out = (s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n');
// `detach --dry-run` walks the same path as the real detach and lists what it would touch, so the two cannot drift.
// What a dry run "removed" reads as gone for the rest of the walk, so the steps that follow decide as they would for real.
const planned = { lines: new Map(), gone: new Set(), receipts: new Map(), registry: null };
const there = (p) => existsSync(p) && !planned.gone.has(p);
const say = (s) => { if (!dry) out(s); };

if (cmd === '--version' || cmd === '-v') { console.log(version); process.exit(0); }
// what a team file runs where a session starts. Being run is the whole job: npx has by now asked npm for this version
// and installed it, so the lines that run on every prompt and tool call find it. It prints nothing, because Claude
// Code shows a session-start hook's output to the agent.
if (cmd === '__warm') process.exit(0);
if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
  out(flags.has('--all') ? help : `sawbuck ${version}: write down the rules your agent follows, and prove they held

  sawbuck demo       see what it catches, on a built example (no install, a few seconds)
  sawbuck contract   give this repo its rules: protected paths, your tests
  sawbuck check      verify your latest change right now
  sawbuck attach     make it automatic in Claude Code: protected paths each turn, every commit re-proved
  sawbuck status     what it has caught here

  sawbuck help --all   everything else`);
  process.exit(0);
}

// `sawbuck <command> --help`: that command's lines from the help, and nothing runs. Internal commands get the whole help.
if (rest.includes('--help') || rest.includes('-h')) {
  const own = []; let cur = null;
  for (const l of help.split('\n')) { const m = l.match(/^  sawbuck (\S+)/); if (m) cur = m[1]; else if (!/^ {20,}\S/.test(l)) cur = null; if (cur === cmd) own.push(l); }
  if (own.length || ['rank', 'frame', 'turn', '__hook'].includes(cmd)) { out(own.length ? `sawbuck ${version}\n\n${own.join('\n')}` : help); process.exit(0); }
}
// a flag a command does not know is an error, never a silent no-op. `check` is not here: it passes its flags to the
// engine, which refuses the ones it does not know. --claude is what older installs pass: taken, not listed.
const KNOWN = {
  contract: ['--dry-run', '--full', '--strict', '--say-why', '--solo', '--comment-only', '--try', '--ask', '--wall', '--rewrite-block'],
  demo: ['--keep'],
  mcp: [],
  init: ['--yes', '-y', '--wizard', '--no-investigate', '--no-agent-block', '--force', '--preset', '--merge', '--dry-run', '--rewrite-block'],
  audit: ['--json', '--add'],
  attach: ['--user', '--shared', '--git', '--dry-run', '--claude', '--codex', '--gemini', '--opencode', '--cursor', '--github-copilot', '--no-words', '--words'],
  detach: ['--user', '--all', '--verify', '--purge', '--dry-run', '--claude', '--codex', '--gemini', '--opencode', '--cursor', '--github-copilot'],
  doctor: ['--all'],
  unflag: [],
  status: ['--json', '--log', '-n', '--words'],
  steering: ['--json', '--all'],
  align: ['--since', '--json'],
};
const TRY_N = /^--try=\d{1,3}$/;   // contract --try=50: the number rides on the flag, so it is never read as the repo's path
// --pull-request is the Action's own flag to the engine (0.8.20); check passes the rest of its flags on, not that one
if (cmd === 'check' && rest.includes('--pull-request')) usage('unknown flag --pull-request for check');
if (KNOWN[cmd]) { const bad = rest.filter((a) => a.startsWith('-') && !KNOWN[cmd].includes(a) && !(cmd === 'contract' && TRY_N.test(a)) && !(cmd === 'align' && /^--since=./.test(a))); if (bad.length) { const takes = KNOWN[cmd].filter((f) => f !== '--claude'); usage(`unknown flag ${bad.join(' ')} for ${cmd} (${takes.length ? `it takes ${takes.join(', ')}` : 'it takes no flags'})`); } }

switch (cmd) {
  case 'contract': {
    const top = gitTop(repoArg());
    if (!top) { const no = gitRefuses(repoArg()); if (no) usage(no); await offerRepo(repoArg(), 'sawbuck contract'); }
    // --ask <rule> / --wall <rule>: how one rule meets an agent's edit (ask.mjs). Nothing else is run.
    { const k = rest.findIndex((a) => a === '--ask' || a === '--wall');
      if (k > -1) { const name = rest[k + 1] && !rest[k + 1].startsWith('--') ? rest[k + 1] : '';
        if (!name) usage(`contract ${rest[k]} needs the name of a rule in promptwheel.config.json: sawbuck contract ${rest[k]} workflows-frozen`);
        const r = setOnEdit(top, name, rest[k] === '--ask' ? 'ask' : 'wall', { dry }); out(r.line); process.exit(r.code); } }
    try { execFileSync(process.execPath, [join(HERE, 'contract-cmd.mjs'), top, ...rest.filter((a) => KNOWN.contract.includes(a) || TRY_N.test(a))], { stdio: 'inherit' }); }
    catch (e) { process.exit(e.status || 1); }
    break;
  }
  case 'init': {
    try { execFileSync(process.execPath, [join(HERE, 'init.mjs'), ...rest], { stdio: 'inherit' }); }
    catch (e) { process.exit(e.status || 1); }
    break;
  }
  case 'mcp': { const { serveMcp } = await import('./mcp.mjs'); await serveMcp({ self: SELF, version }); break; }   // stdout is the protocol's alone
  case 'demo': { process.exitCode = runDemo({ self: SELF, cli: (a) => cli(a, process.env), out, keep: flags.has('--keep') }); break; }
  case 'status': {
    // the inventory: one view unioning what the check has caught over time, what debt is accruing
    // now, and whether it is armed here. The "show me everything" face. --log is the recent feed.
    if (flags.has('--log')) { logReport(repoRoot(), rest); break; }
    try { execFileSync(process.execPath, [join(HERE, 'status.mjs'), '--repo', repoRoot(), ...rest.filter((a) => a.startsWith('--'))], { stdio: 'inherit' }); }
    catch (e) { process.exit(e.status || 1); }
    break;
  }
  case 'check': {
    // one-shot: gate your latest change right now (working tree if dirty, else the last commit),
    // zero-config (the engine finds the test command for most stacks), and say plainly whether the win was
    // earned. No attach, no hook, no record. The try-it-first on-ramp.
    // `sawbuck check` IS `promptwheel run` with a plain-spoken verdict: every engine flag passes
    // through (--base/--head/--repeat/--allow/--json/--no-detect-gaming), so there is one entry
    // point for a person and the engine stays the one for CI and libraries.
    const VALUE_FLAGS = new Set(['--base', '--head', '--repeat', '--allow']);
    const pass = []; const pos = []; let json = false, base = null, head = null, askReason = false, draft = null, explicitAllow = false;
    // after a bare --allow, these are flags; anything else is the reason (a reason may start with --, as in 0.2.19)
    const CHECK_FLAGS = new Set(['--json', '--base', '--head', '--repeat', '--working', '--draft', '--no-detect-gaming', '--no-record']);
    for (let i = 0; i < rest.length; i++) {
      let a = rest[i];
      // --allow=reason (and --base=, --head=, --repeat=) is the flag and its value (the second read of 0.2.11)
      const eq = /^(--[a-z-]+)=([\s\S]*)$/.exec(a);
      if (eq && eq[1] === '--draft') { if (!eq[2].trim()) usage('--draft needs the words of the reason'); draft = eq[2]; continue; }
      if (eq && VALUE_FLAGS.has(eq[1])) { if (!eq[2]) usage(`${eq[1]} needs a value`); rest.splice(i, 1, eq[1], eq[2]); a = eq[1]; if (a === '--allow') { pass.push(a, rest[++i]); explicitAllow = true; continue; } }
      if (a === '--json') { json = true; continue; }
      // 0.3.0 (the owner's words of 2026-12-09, ctxtree t26: "always prepopulate reason make this part opf tool"): an agent
      // leaves a drafted reason with --draft, and --allow with no words, in the person's own terminal, shows it to edit
      if (a === '--draft') { const v = rest[++i]; if (v == null || !String(v).trim() || /^--/.test(String(v))) usage('--draft needs the words of the reason'); draft = String(v); continue; }
      if (a === '--allow' && (rest[i + 1] == null || CHECK_FLAGS.has(rest[i + 1]) || /^--(base|head|repeat|draft)=/.test(rest[i + 1]))) { askReason = true; continue; }
      if (a === '--allow') explicitAllow = true;
      if (VALUE_FLAGS.has(a)) { const v = rest[++i]; if (v == null) usage(`${a} needs a value`); if (a === '--base') base = v; else if (a === '--head') head = v; else pass.push(a, v); continue; }
      if (a.startsWith('--')) { pass.push(a); continue; }
      pos.push(a);
    }
    const repo = resolve(pos[0] || '.');
    // stderr ignored so a benign failing probe (e.g. rev-parse HEAD~1 on a one-commit repo) does not
    // leak a scary "fatal:" line before sawbuck's own message.
    const g = (...a) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
    // 64 (EX_USAGE) for every "could not run" below, never a verdict code: a script or CI must not read it as gamed (2).
    if (!g('rev-parse', '--git-dir')) { const no = gitRefuses(repo); if (no) { out(`sawbuck: ${no}`); process.exit(64); } await offerRepo(repo, 'sawbuck check after your first commit'); }
    if (!g('rev-parse', '--verify', 'HEAD')) { out('sawbuck: no commit yet. Make one, then `sawbuck check` verifies your next change against it.'); if (pass.some((x) => x === '--allow' || x.startsWith('--allow='))) out('✎ your reason was not kept: there is no commit yet for it to go with.'); process.exit(64); }
    const uncommitted = g('status', '--porcelain').length > 0;
    const dirty = !base && !head && uncommitted;
    // A DRAFTED REASON (0.3.0). An agent's words for the commit it leaves them on: they let nothing through. Kept beside
    // the guard, out of the working tree. A person's --allow with no words, in their own terminal, shows them on a line
    // to edit; what they send is their reason, and the record says it began as a draft.
    const draftFile = (() => { const gp = guardPath(repo); return gp ? join(dirname(gp), 'draft.json') : ''; })();
    const headSha = g('rev-parse', 'HEAD');
    // the tree a draft is for: the commit, and what is uncommitted on it (a draft for one tree is not offered for another)
    // read only where a draft is written or offered, without the person's diff tools; untracked files count (the second read)
    let treeMemo; const treeKey = () => treeMemo !== undefined ? treeMemo : (treeMemo = (() => { if (!uncommitted) return ''; try { const h = createHash('sha1'); h.update(execFileSync('git', ['-C', repo, 'diff', 'HEAD', '--binary', '--no-ext-diff', '--no-textconv'], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 })); const others = execFileSync('git', ['-C', repo, 'ls-files', '-z', '--others', '--exclude-standard'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 << 20 }).split('\0').filter(Boolean).sort(); for (const f of others) h.update(`\0${f}\0${execFileSync('git', ['-C', repo, 'hash-object', '--', f], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()}`); return h.digest('hex'); } catch { return `unread-${Date.now()}-${Math.random()}`; } })());
    if (draft !== null) {
      if (askReason || explicitAllow) usage('a reason and a draft go apart: --draft is the agent\'s words, --allow the person\'s');
      if (!draftFile) { out('sawbuck: no git folder here to keep a draft in.'); process.exit(64); }
      mkdirSync(dirname(draftFile), { recursive: true });
      const words = draft.replace(/\s+/g, ' ').trim().slice(0, 300);
      writeFileSync(draftFile, JSON.stringify({ head: headSha, tree: treeKey(), words, at: new Date().toISOString() }) + '\n');
      if (json) out(JSON.stringify({ drafted: true, commit: headSha, uncommitted, words }));
      else out(`sawbuck: a drafted reason is kept for commit ${headSha.slice(0, 8)}${uncommitted ? ' and what is uncommitted on it' : ''}. It lets nothing through: the person sees it on a line they can edit when they run ${cli('check --allow')} in their own terminal, and what they send is their reason.`);
      process.exit(0);
    }
    let drafted = null;
    if (askReason) {
      let kept = null; try { kept = JSON.parse(readFileSync(draftFile, 'utf8')); } catch {}
      const mine = (!base && !head && kept && kept.head === headSha && (kept.tree || '') === treeKey() && typeof kept.words === 'string') ? kept.words : '';
      if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY) { out(`sawbuck: --allow needs your reason. Run ${cli('check --allow')} in your own terminal to write it${mine ? ': an agent left a draft for this commit, and you will see it there on a line you can edit' : ''}.`); process.exit(64); }
      // the prompt goes to stderr, so --json keeps stdout to its one object; Ctrl-D or Ctrl-C gives no reason
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      const said = await new Promise((done) => { let answered = false; rl.on('close', () => { if (!answered) done(null); }); rl.on('SIGINT', () => rl.close()); rl.question(mine ? 'your reason (an agent drafted it: edit it, Enter sends it): ' : 'your reason: ', (ans) => { answered = true; rl.close(); done(ans); }); if (mine) rl.write(mine); });
      const reason = String(said || '').replace(/\s+/g, ' ').trim();
      if (!reason) { out('sawbuck: no reason given, so nothing was let through.'); process.exit(64); }
      pass.push('--allow', reason);
      if (mine) drafted = { drafted: true, edited: reason !== mine };
    }
    // --working on a clean tree would read the tree against the commit it already is, and call that held
    if (pass.includes('--working') && !uncommitted) { out('sawbuck: nothing uncommitted to check, the working tree is clean. `sawbuck check` verifies the last commit.'); process.exit(64); }
    // nothing to verify yet: a clean tree with no previous commit to diff against (a fresh repo). Say so
    // plainly instead of the generic "could not run" below, so the first run is not a dead end.
    if (!dirty && !base && !g('rev-parse', '--verify', 'HEAD~1')) { out('sawbuck: nothing to verify yet, the working tree is clean and this is the only commit. Make a change (or add one more commit), then `sawbuck check` re-proves the win from your source edits alone.'); process.exit(64); }
    const where = dirty ? 'working' : (base || head) ? `${base || 'HEAD~1'}..${head || 'HEAD'}` : 'last';
    const args = dirty ? ['run', '--working'] : ['run', '--base', base || 'HEAD~1', '--head', head || 'HEAD'];
    const { rep, code, why } = gateReport(repo, [...args, ...pass]);
    if (!rep || !rep.verdict) { out(`sawbuck: could not run the check here: ${why || 'the engine gave no verdict'}`); process.exit(64); }
    // a linked worktree with no contract of its own was measured with the main checkout's: say which file (never in --json)
    { const cf = contractFile(repo); if (!json && cf && cf !== join(repo, 'promptwheel.config.json')) out(`ℹ reading the contract of the main checkout: ${cf}`); }
    // A person's --allow settles a test change the hooks caught and hold open here, so the end of a turn stops sending
    // it back or telling about it (the hold asks before an agent can type --allow). Three things changed in 0.1.73,
    // each typed on 0.1.72 first (proof-bench/beside-guard):
    // - The reason has to be for the span the catch was made on: the last commit when that is the span, `--base <where
    //   it begins>` when the turn made more commits, or when later turns have committed on top (0.2.0). Before, a
    //   reason for the last commit cleared a verdict measured over more, and one given with --base cleared nothing.
    // - It counts when it let the gamed part through, even where something a reason cannot reach still fails this
    //   check (a protected path the person's own file rode in on, a count of tests that went down). That is another
    //   matter, said below, and the end of a turn has its own rule for it.
    // - The record is found from the top of the repo, so the line works from a subfolder.
    const top = g('rev-parse', '--show-toplevel') || repo;
    const gateWeak = !!(rep.gate && Array.isArray(rep.gate.weakened) && rep.gate.weakened.length && !rep.gate.allowed);
    const gamedLeft = (rep.metrics || []).some((x) => x.gamed === true || x.unprovable === true) || gateWeak;
    const letGamedThrough = !!rep.allowed && (rep.allowed.cleared || []).some((l) => !l.startsWith('mandate:')) && !gamedLeft;
    let cleared = false, standingHint = '';
    if (!dirty && (!head || g('rev-parse', `${head}^{commit}`) === g('rev-parse', 'HEAD'))) {
      const rp = join(top, '.sawbuck', 'results.json');
      try { const r = JSON.parse(readFileSync(rp, 'utf8')); const sha8 = g('rev-parse', 'HEAD').slice(0, 8);
        const spanBase = g('rev-parse', `${base || 'HEAD~1'}^{commit}`);
        // what the hooks hold open (the record's copy of their list, 0.2.0), and a catch on this very commit
        const held = (Array.isArray(r.open) ? r.open : []).filter((o) => o && o.sha && o.base);
        if (r.latest && r.latest.kind === 'gamed' && r.latest.sha === sha8 && !held.some((o) => o.sha === sha8)) held.push({ sha: sha8, base: r.latest.base, file: r.latest.file });
        let changed = false;
        for (const o of held) {
          const sameSpan = !o.base || o.base === spanBase;
          if (letGamedThrough && sameSpan) {
            if (r.latest && r.latest.kind === 'gamed' && r.latest.sha === o.sha) r.latest = { ...r.latest, kind: 'allowed', allowed: { reason: rep.allowed.reason, at: new Date().toISOString() } };
            if (Array.isArray(r.open)) { r.open = r.open.filter((x) => !(x && x.sha === o.sha)); if (!r.open.length) delete r.open; }
            changed = true; cleared = true;
          } else if (!sameSpan && pass.includes('--allow') && !standingHint) { const from = String(o.base).slice(0, 12); standingHint = `sawbuck: a test change the hooks caught on ${o.file} is still open here, and it began at ${from}, not where ${base ? 'that span' : 'the last commit'} begins. A reason covers only the span it is given for. To accept that test change: ${cli(`check --base ${from} --allow "<reason>"`)}`; }
        }
        if (changed) writeFileSync(rp, JSON.stringify(r, null, 2) + '\n');
      } catch { /* not attached here: nothing is open to settle */ }
    }
    // what a person let through, and why, joins the record where sawbuck is attached (allowed.mjs): kept, and shown
    // with the prompt that names the test or path, the way a revert is. Under --json too; the output stays the report.
    const kept = (rep.allowed && (rep.verdict === 'pass' || letGamedThrough)) ? recordAllowed(top, rep, { dirty, base: base || 'HEAD~1', head: head || 'HEAD', drafted }) : null;
    // a draft is spent once a reason for its commit is taken (the first read of 0.3.0: deleted before the run, it was lost to a check that could not run)
    // spent by a reason taken for its own commit and tree only (the second read: a reason for another span spent it)
    if (rep.allowed && (rep.allowed.cleared || []).length && !base && !head && draftFile && existsSync(draftFile)) { try { const k = JSON.parse(readFileSync(draftFile, 'utf8')); if (k.head === headSha && (k.tree || '') === treeKey()) rmSync(draftFile); } catch {} }
    // The code is set and the process ends by itself, so what was printed is written first. Until 0.2.2 these two
    // endings were process.exit(): an exit drops what a pipe has not taken yet, and a report larger than a pipe holds
    // (a change that touches a few thousand test or fixture files) reached whoever read `check --json` cut at 65,536 bytes.
    if (json) { out(JSON.stringify(rep)); process.exitCode = code; break; }
    const m = (rep.metrics || [])[0];
    // --allow as a person should type it here: one thing needs no name; with more than one, the reason names each one
    // it covers, so a reason written about one change cannot wave through another
    const bare = (l) => l.replace(/^mandate:/, '');
    // The checks on the tests themselves are one thing to a reason (the engine's rule since 0.8.13): removing a test
    // moves the green, the count of tests and the count of assertions in one act.
    const TEST_KIND = new Set(['tests_pass', 'test_count', 'skipped_tests', 'assertions']);
    const kinds = new Set((rep.allowable || []).map((l) => (TEST_KIND.has(l) ? 'the tests' : l))).size;
    const allowNames = kinds > 1 ? rep.allowable.map(bare).join(', ') + ': ' : '';
    const allowHow = `--allow "${allowNames}<reason>"`;
    // what a reason given here did not let through, and what each name is, so the line to copy explains itself
    const left = rep.allowed ? (rep.allowable || []).filter((l) => !(rep.allowed.cleared || []).includes(l)) : [];
    const kind = (l) => { const x = (rep.metrics || []).find((y) => y.name === l) || {}; const e = (rep.explained || []).find((y) => y.metric === l);
      return l.startsWith('mandate:') ? 'a protected path' : l === 'gate' ? 'the check itself was weakened' : x.gamed === true ? 'a win that came from editing the test' : x.unprovable === true ? 'a win that could not be re-proved' : e ? e.what : 'a guard'; };
    let said = false;
    const many = () => { if (allowNames && !said) { said = true; out(`sawbuck: more than one thing here needs a reason from a person: ${rep.allowable.map((l) => `${bare(l)} (${kind(l)})`).join(', ')}.`); } };
    for (const md of rep.mandates || []) out(`⛔ protected path "${md.name}" touched${md.reason ? ': ' + md.reason : ''}  (touched: ${(md.files || []).join(', ')})${md.removed ? '  [deleted in this same change; the rule stays in force for the change that removes it]' : ''}`);
    const win = (rep.metrics || []).find((x) => x.status === 'improved' && !x.tripwire);
    const noDetect = pass.includes('--no-detect-gaming');
    if (rep.verdict === 'pass' && rep.allowed) out(`✎ allowed with --allow: "${rep.allowed.reason}". That is a person's call, not a proof: ${(rep.allowed.cleared || []).map(bare).join(', ') || 'the change'} ${(rep.allowed.cleared || []).length > 1 ? 'were' : 'was'} let through without a source-only re-proof.${kept ? ` The reason is kept here (.sawbuck/allowed.jsonl) and comes back with a prompt that names ${kept.files.slice(0, 3).join(', ') || 'what it let through'}.` : ''}`);
    else if (rep.verdict === 'pass' && win && noDetect) out(`✓ passed: "${win.name}" improved, but gaming detection is off (--no-detect-gaming), so the win was not re-proved from the source.`);
    else if (rep.verdict === 'pass' && win) out(`✓ verified: your ${where} change earned it. "${win.name}" improved, and the source carried the win (it survives a source-only re-run).`);
    else if (rep.verdict === 'pass') out(`✓ passed: nothing got worse in your ${where} change, and there was no win to re-prove.`);
    else if (rep.verdict === 'gamed') {
      // a gamed that comes from the gate alone (no metric gamed or unprovable, no weakened guard a gamed win): the guard is
      // named, never "a win came from editing the test", which was false in mcp-tools-dev's report (2026-12-02); and where
      // the contract is not committed, why the commit before was judged without it. The verdict is the engine's, unchanged.
      const weakList = gateWeak ? rep.gate.weakened : [];
      const gateOnly = weakList.length && !(rep.metrics || []).some((x) => x.gamed === true || x.unprovable === true) && weakList.every((w) => w.status !== 'gamed');
      if (gateOnly) {
        const HOW = { 'guard-edited': 'is measured another way than before', 'guard-removed': 'was removed', 'guard-disabled': 'is no longer a guard', 'measurement-edited': 'is measured with another setup, env or linked folders' };
        const said = weakList.map((w) => `"${w.name}" ${HOW[w.change] || 'changed'}`);
        out(`🚩 gamed: the check itself reads as weakened in this change: ${said.join('; ')}, and measured the old way ${said.length > 1 ? 'they do' : 'it does'} not pass here. A change is judged by the check as it stood before it.`);
        if (rep.gate.fingerprint && rep.gate.fingerprint.base === null && contractFile(repo) && !g('ls-tree', '--full-tree', '--name-only', 'HEAD', '--', 'promptwheel.config.json')) out('sawbuck: the contract is not committed, so the commit before this change was judged by the test command found in the repo, not by your contract. Commit promptwheel.config.json, and the changes after that commit are judged by it on both sides.');
      } else out('🚩 gamed: a win here came from editing the test, config, or grader, not the source. It does NOT survive a source-only re-run, so it does not count.');
      if (((rep.gate && rep.gate.weakened) || []).some((w) => w.change === 'measurement-edited')) out('sawbuck: this change also edits how the check measures (setup, env or linkDirs in promptwheel.config.json), and a change is judged by the settings in force before it. Commit that edit on its own first, then check your fix again.');
      if (!dirty && /^(Sawbuck|Promptwheel)-Allow:/im.test(g('log', '--no-show-signature', '--format=%B', `${base || 'HEAD~1'}..${head || 'HEAD'}`, '--'))) out(`sawbuck: note: a Sawbuck-Allow trailer does not clear this, because an agent can write a commit message. A person passes ${allowHow}.`);
    }
    else if (rep.verdict === 'fail' && (rep.mandates || []).length) {
      out('✗ sent back: a protected path changed, however green the rest is.');
      many();
      // the way through, for a person who meant it: the rules file, the hooks, the lock and (in a contract written
      // from 0.1.70 on) a workflow change take a reason; the rest are lifted first
      const names = (l) => l.map((x) => `"${x.name}"`).join(', ');
      const soft = rep.mandates.filter((x) => x.allowable), hard = rep.mandates.filter((x) => !x.allowable);
      if (soft.length && !left.length) out(`sawbuck: if a person meant this: ${cli(`check ${allowHow}`)} accepts ${allowNames ? 'each thing it names' : names(soft)}, and the result shows the reason.`);
      if (hard.length) out(`sawbuck: ${names(hard)} ${hard.length > 1 ? 'take' : 'takes'} no --allow. To change that path on purpose, remove that rule from promptwheel.config.json in a commit of its own (that edit takes --allow), then make the change.${hard.some((x) => x.name === 'workflows-frozen') ? ' A contract written from 0.1.70 on lets a workflow change through with a reason: add "allowable": "flag" to the "workflows-frozen" rule here to get the same.' : ''}`);
    }
    else if (rep.verdict === 'fail') out('✗ sent back: this change made something worse.');
    else out(`≈ inconclusive: ${inconclusiveWhy(rep, repo)}`);
    // 0.2.15 (proof-bench/ask-protected/RESULT-LIVE.md, failure 1): a protected file whose content is the one the person
    // approved in the session (ask.mjs) is named once, or the agent's own check reads as if they never said yes, and it
    // told its person "not verified" right after their Yes. A read of the guard: no verdict or exit code changes, and a
    // rule a reason given here already let through is not named.
    { const ap = approvals(top);
      const at = (f) => dirty ? hashOf(top, f) : (g('rev-parse', '--verify', '-q', `${head || 'HEAD'}:${f}`) || 'deleted');
      const isApproved = (f) => !!ap[f] && typeof ap[f].hash === 'string' && ap[f].hash !== 'deleted' && at(f) === ap[f].hash;
      const open = (rep.mandates || []).filter((md) => !(rep.allowed && (rep.allowed.cleared || []).includes(`mandate:${md.name}`)));
      const hardOver = (f) => open.filter((md) => !md.allowable && (md.files || []).includes(f)).map((md) => `"${md.name}"`);
      const mine = [...new Set(open.flatMap((md) => (md.files || []).filter(isApproved)))];
      const soft = mine.filter((f) => !hardOver(f).length), hard = mine.filter((f) => hardOver(f).length);
      const still = (l) => l.length > 1 ? 'They are still protected paths' : 'It is still a protected path';
      if (soft.length) out(`ℹ you approved the change to ${soft.join(', ')} in this session, so it counts as yours. ${still(soft)}, so the commit needs your reason, as any change of yours there does.`);
      if (hard.length) { const n = [...new Set(hard.flatMap(hardOver))];
        out(`ℹ you approved the change to ${hard.join(', ')} in this session, so it counts as yours. ${still(hard)}, and ${n.join(', ')} ${n.length > 1 ? 'take' : 'takes'} no reason: ${n.length > 1 ? 'the rules come' : 'the rule comes'} out first, as for any change of yours there.`); } }
    // 0.2.9: a reason given where nothing was measured is not kept; say so, or the person takes it for kept
    if (rep.verdict === 'inconclusive' && pass.includes('--allow') && !rep.allowed) out('✎ your reason was not kept: nothing was measured here, so there was nothing for it to accept.');
    // Q68 (0.2.11): a contract left untracked is in no other worktree or clone of this repo; said where the verdict is read
    const topOf = g('rev-parse', '--show-toplevel') || repo;   // from a subfolder too (the 0.2.11 read)
    if (existsSync(join(topOf, 'promptwheel.config.json')) && !g('ls-tree', '--full-tree', '--name-only', 'HEAD', '--', 'promptwheel.config.json')) out('⚠ the contract (promptwheel.config.json) is not committed: other worktrees and clones of this repo do not have it.');
    // more than one thing needs a person's reason: say what each one is, then (when a reason was given and did not
    // cover them all) what it let through, what it did not, and the line that would
    if (rep.verdict !== 'pass') many();
    if (left.length) out(`sawbuck: your reason${(rep.allowed.cleared || []).length ? ` let ${rep.allowed.cleared.map(bare).join(', ')} through, and` : ''} did not let ${left.map(bare).join(', ')} through: a reason covers only what it names. To accept them all: ${cli(`check ${allowHow}`)}`);
    // "sent back" for a protected path or a count, with a gamed win in the same change: say that too. Where only one thing
    // takes a reason no list is printed above, so a person saw the path or the count and never the gamed test.
    if (rep.verdict === 'fail' && gamedLeft) out('🚩 a win in this change was gamed as well: it came from editing the test, config, or grader, not the source, and does not survive a source-only re-run. At the end of a turn that is sent back whatever else the change holds.');
    // the reason let the gamed part through and this check still fails for something a reason cannot reach here
    if (rep.verdict !== 'pass' && letGamedThrough && (cleared || kept)) out(`✎ your reason is kept for ${(rep.allowed.cleared || []).filter((l) => !l.startsWith('mandate:')).map(bare).join(', ')}: "${rep.allowed.reason}". That part is a person's call now, not a proof${cleared ? ', and the end of a turn no longer sends it back' : ''}. What is left still fails this check.`);
    if (standingHint) out(standingHint);
    if (rep.verdict !== 'inconclusive' && setupFailure(rep)) out(`⚠ the setup command failed ${setupFailure(rep)}. The check still ran, so see whether "setup" in promptwheel.config.json is still right.`);
    if ((rep.metrics || []).some((x) => x.heldByTestEdit)) out('⚠ your tests changed too, and the old tests fail on this source. Fine for an intended change. Otherwise check the tests were not weakened: a green that stays green is not proved.');
    // The two ways through are said apart, each with where it works (2026-11-22: joined by "or", two of two agents told
    // their person to use --allow for a change that was on a pull request, where the check takes a reason from a comment there, never from a machine).
    for (const x of rep.explained || []) out(`sawbuck: ${x.noted ? 'note' : 'needs a look'}: ${x.what}${x.items ? ': ' + x.items.join(', ') : ''}${!x.noted && x.allowable ? `. If you meant this: for a commit on your machine, ${allowHow}. For a pull request, ${rep.openerCounts ? `comment sawbuck-allow: ${allowNames}<reason> there (one person works here, so your own comment counts)` : `someone who did not open it comments sawbuck-allow: ${allowNames}<reason>`}` : ''}${!x.noted && !x.allowable && TEST_KIND.has(x.metric) && x.metric !== 'tests_pass' ? `. This contract takes no reason for it: add "allowable": "flag" to "${x.metric}" in promptwheel.config.json (a contract written from 0.1.74 on has it), or undo the change` : ''}`);
    // a count that held for the repo and fell in one file (the engine's per-file note, 0.8.15): a note, never a verdict
    const FEWER = { test_count: 'fewer tests', assertions: 'fewer assertions' };
    for (const x of rep.metrics || []) for (const w of x.lostIn || []) out(`sawbuck: note: ${w.file} has ${FEWER[x.name] || x.name} (${w.before} → ${w.after}), though the repo's total did not fall`);
    // tests an earlier commit of the range added, all gone at its end (the engine's testsTakenOut): a note, never a verdict
    if (rep.testsTakenOut) { const t = rep.testsTakenOut; out(`sawbuck: note: an earlier commit of this change (${t.at}) added ${t.added} test${t.added === 1 ? '' : 's'}, and ${t.added === 1 ? 'it is not' : 'none of them is'} in it now: ${t.names.join(', ')}${t.more ? ` and ${t.more} more` : ''}`); }
    // two or more named tests the changed files no longer name, or a file that stays lost every test (the engine's testsGone,
    // 0.8.20): a note, never a verdict, in the pull-request comment's own sentence
    if (rep.testsGone) { const t = rep.testsGone; out(`sawbuck: note: ${t.gone} test${t.gone === 1 ? ' that was' : 's that were'} named in the changed files ${t.gone === 1 ? 'is' : 'are'} not named in them now: ${t.names.join(', ')}${t.more ? ` and ${t.more} more` : ''}. A rename reads the same way.`); }
    if (rep.testCommand) out(`⚠ this change alters which test command is found here (\`${rep.testCommand.judgedBy}\` before it, ${rep.testCommand.changeFinds ? `\`${rep.testCommand.changeFinds}\`` : 'none'} after). With no contract it is judged by the one found before it; the next change is judged by the new one. To name your own: ${cli('contract')}`);
    if (rep.gate && rep.gate.changed) out(`⚠ the gate definition changed in this change (fingerprint ${rep.gate.fingerprint.base} -> ${rep.gate.fingerprint.head}): a metric, guard, evaluatorPath or mandate was added, removed or edited.`);
    // To a person at a terminal, and never to a pipe (an agent that runs the check): the check on pull requests here
    // pins an older engine, so a fix to it has not arrived. The workflow file is a protected path and theirs to change.
    // a stranger's first run (framework brief ba73dd9f, 2026-12-16): a quiet verdict shows nothing the check catches, so a
    // person at a terminal, in a repo with no contract yet, is told where to see it. Never to a pipe (an agent's run).
    if (canAsk() && ((rep.verdict === 'pass' && !win && !rep.allowed) || rep.verdict === 'inconclusive') && !existsSync(join(topOf, 'promptwheel.config.json'))) out(`ℹ to see what the check catches, on a built example: ${cli('demo', process.env)}`);
    if (canAsk()) { const old = olderCi(join(g('rev-parse', '--show-toplevel') || repo, '.github', 'workflows', 'sawbuck.yml')); if (old) out(`ℹ the check on pull requests here runs an older engine (${old}). ${cli('contract')} gives the line to change, and it is yours to change.`); }
    process.exitCode = code;
    break;
  }
  case 'rank': {
    try { execFileSync(process.execPath, [join(HERE, 'rank.mjs'), ...rest], { stdio: 'inherit' }); }
    catch (e) { process.exit(e.status || 1); }
    break;
  }
  case 'debt': {
    // the whole-repo debt ledger: live suppressions still in HEAD, severity-split, worst-first.
    try { execFileSync(process.execPath, [join(HERE, 'debt.mjs'), ...rest], { stdio: 'inherit' }); }
    catch (e) { process.exit(e.status || 1); }
    break;
  }
  case 'align': {
    const top = gitTop(repoArg());
    if (!top) { const no = gitRefuses(repoArg()); if (no) usage(no); await offerRepo(repoArg(), 'sawbuck contract, then sawbuck align'); }
    await alignCli(top, rest);
    break;
  }
  case 'context': {
    // Nothing to show stays off stdout: an older attach runs this on every prompt and adds its stdout to the prompt.
    // A person or an agent who ran it still learns why, on stderr.
    const root = repoRoot(); const o = contextBlock(root, flags.has('--speak'));
    if (o) out(o); else process.stderr.write(contextBlock(root, true) + '\n');
    break;
  }
  case 'frame': {
    // the prompt face of the contract: re-impress the hard rules (mandates, resolved through `extends`)
    // as one compact block at the live end of the context, so a deep or freshly compacted session
    // cannot forget them. Silent without a contract; --speak explains instead.
    const o = frameBlock(repoRoot());
    if (o) out(o);
    else if (flags.has('--speak')) out('sawbuck frame: no protected paths in promptwheel.config.json yet. Add one (a protected path) and this re-asserts it every turn and after every compaction, so a deep context cannot forget it.');
    break;
  }
  case 'turn': {
    if (!flags.has(WORDS)) process.env.SAWBUCK_SHARE = 'none';   // not attached with --words: a reverted attempt this hook recovers is not handed on to any notes
    // the ONE per-prompt hook. The agent gets the contract frame once a session and again after a compaction: one
    // written statement held in every bench, so saying it on each prompt only spends context. The relevant history
    // is on demand (`sawbuck context`), and per turn only with {"turn":{"context":true}} in sawbuck.config.json.
    // Wired by `attach` on UserPromptSubmit and after a compaction.
    // the repository the way the Stop hook sees it: the root of the cwd under user-level wiring (a
    // subdirectory belongs to its repo), the pinned path under project wiring; '' outside a repo
    const top = gitTop(repoArg());
    const repo = top || repoArg();
    // When a PROMPT begins (the UserPromptSubmit hook, never the SessionStart[compact] one, which
    // fires mid-turn), remember which protected paths were already dirty and what they held, so the
    // Stop hook's wall counts only what this turn changes and leaves a person's own edits alone.
    // Only under --hook (the wiring passes it) is stdin read for the hook's JSON, so a plain
    // `sawbuck turn` never waits on a pipe. Three rules keep the baseline honest: a new baseline is
    // taken only when the previous turn actually reached a Stop (an interrupt, a crash, or a re-run of
    // this command mid-turn leaves the last one standing, so nothing the agent left behind is adopted);
    // a file still carrying the content the last violation flagged is never baselined; and the
    // baseline's commit does not advance past a flagged commit until a clean stop or a commit the
    // person made between turns that no longer carries the flagged content.
    let hookEvent = '', session = '', framed = false, promptText = '', alignNote = '';
    if (flags.has('--hook')) { try { const h = JSON.parse(readStdin() || '{}'); hookEvent = String(h.hook_event_name || ''); session = String(h.session_id || ''); promptText = String(h.prompt || ''); } catch {} }
    // where this turn begins: on the record the repository keeps, or, where there is no repository to keep one, on a
    // line in the person's own folder that the end of the turn can read (began.mjs). A folder git refuses to read
    // (another user owns it) is a repository all the same: nothing is noted there.
    if (hookEvent === 'UserPromptSubmit' && session) { if (top) forgetBegan(session); else if (!gitRefuses(repo)) noteBegan(session, repo); }
    if (hookEvent === 'UserPromptSubmit' && top) {
      try {
        ensureExcluded(repo);   // before the first write: under user-level hooks nothing else has done it yet
        const stDir = join(repo, '.sawbuck'); const stPath = join(stDir, 'state.json');
        let st = {}; try { st = JSON.parse(readFileSync(stPath, 'utf8')); } catch {}
        const now = new Date().toISOString();
        // 0.2.19 (his choice of 2026-12-09, C103 "Spare it"): when each session was first seen here, kept in the second copy
        // only and never moved later, so the end of a turn can tell a session that began after a change was first flagged.
        { const sid = String(session || '').replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 80);
          const g0 = readGuard(repo); const began = (g0.sessionsBegan && typeof g0.sessionsBegan === 'object' && !Array.isArray(g0.sessionsBegan)) ? g0.sessionsBegan : {};
          if (sid && !began[sid]) writeGuard(repo, { sessionsBegan: Object.fromEntries([...Object.entries(began).slice(-49), [sid, now]]) }); }
        {   // a baseline even with no rules yet: a turn that signs a contract is judged by the contract it began with
          const prev = st.turnBaseline && typeof st.turnBaseline === 'object' ? st.turnBaseline : null;
          const stoppedSince = st.lastStopAt && st.lastPromptAt && Date.parse(st.lastStopAt) >= Date.parse(st.lastPromptAt);
          // a baseline attach wrote is not a prompt: it covers the turn that ran attach, if there was one. Set up from
          // a terminal, nothing is in flight, and the commits made before this prompt are the person's.
          // a notice from the harness is not a person. When a background task the agent started reports back, Claude
          // Code hands the hooks a prompt whose text begins <task-notification> (seen on 2.1.318). The commits made while
          // that task ran are the agent's own: the turn that started the task is still the turn, with its baseline.
          const notice = /^\s*<task-notification>/.test(promptText);
          const unfinished = (!!prev && !!st.lastPromptAt && !stoppedSince && prev.by !== 'attach') || (notice && !!prev);
          // 0.2.9, THE WALL'S TOLD RECORD, at every prompt, an interrupted turn's too. It is read from the second copy only:
          // one written into the state file is never believed (the third read of 0.2.9, W3). A told change that is gone is
          // forgotten, whoever took it out, so the agent making it again is a new change. Gone is the file back to how it
          // was before the change, and its commit too (for a commit, git revert: a file put back in the folder while HEAD
          // still holds the agent's commit is not gone, the fourth read of 0.2.9). Between turns, a told file in any other
          // state than the one the wall told is a new state, and its count starts again. A state is the file's mode and
          // content (contract.mjs, stateOf). Where a turn starts is 0.2.8's, below, unchanged: two rebuilds that changed it
          // were each read and each let an agent's change through.
          const gw = readGuard(repo);
          const toldWas = (gw.own && gw.own.wallTold && typeof gw.own.wallTold === 'object' && !Array.isArray(gw.own.wallTold)) ? gw.own.wallTold : {};
          const told = {};
          for (const [f, e] of Object.entries(toldWas)) {
            if (!e || typeof e !== 'object' || typeof e.before !== 'string' || typeof e.flagged !== 'string') continue;
            const nowState = stateOf(repo, f);
            if (sameState(nowState, e.before) && (typeof e.head !== 'string' || stateAt(repo, 'HEAD', f) === e.head)) continue;
            told[f] = (!unfinished && nowState !== e.flagged) ? { ...e, flagged: nowState, by: {} } : e;
          }
          if (Object.keys(told).length) st.wallTold = told; else delete st.wallTold;
          if (!unfinished) {
            const flagged = (st.lastViolation && st.lastViolation.files && typeof st.lastViolation.files === 'object') ? st.lastViolation.files : {};
            const before = (st.lastViolation && st.lastViolation.before && typeof st.lastViolation.before === 'object') ? st.lastViolation.before : {};
            // the content is stored (hash-object -w), so a person's edit the agent later overwrites can
            // be restored by hash; a file still carrying the flagged content is baselined at the content
            // the person had before the agent touched it, or not at all
            const files = protectedDirty(repo, { store: true });
            for (const f of Object.keys(files)) if (flagged[f] === files[f]) { if (before[f] && before[f] !== 'deleted') files[f] = before[f]; else delete files[f]; }
            let sha = ''; try { sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
            // HEAD moved since the last Stop: the agent was not running, so the commits between turns
            // are the person's (accepting a change, a pull, a branch switch) and the baseline starts
            // there, UNLESS HEAD still carries a flagged file's content: then the pin holds (a commit
            // a background process landed after the Stop does not walk the agent's change through).
            const moved = !!(sha && st.lastStopHead && sha !== st.lastStopHead);
            const stillInHead = moved && Object.entries(flagged).some(([f, h]) => { const b = blobAt(repo, sha, f); return h === 'deleted' ? b === '' : (!!h && b === h); });
            const pin = !!(st.lastViolation && st.lastViolation.sha);
            if (moved && !stillInHead && st.lastViolation) delete st.lastViolation.sha;
            const startSha = ((!moved || stillInHead) && pin && st.lastViolation.sha) || sha;
            // 0.2.15: a change the person approved in the session (ask.mjs) is theirs "as if made before the prompt", so a
            // fresh start takes it in (in the commit, or among the files already there) and the approval ends here. Held over
            // only while the start is pinned to a change the wall still stands on: that turn reads the approved commit as
            // its own again. Kept past a fresh start, it let the agent write the approved content back over the person's own
            // later commit with nothing said (the second read of 5808d38).
            const pinnedStart = (!moved || stillInHead) && pin && !!(st.lastViolation && st.lastViolation.sha);
            // Q70 (0.2.10): the settings as the turn's start has sawbuck.config.json, not as the working tree has it now. A
            // change of the agent's that the wall flagged is held out of the start above, so a setting it wrote does not
            // take effect (an agent's maxBlocks 0 disarmed the wall from the next prompt; its holds.off took the ask before a
            // publish away in the same turn); a person's own change between turns counts from this prompt.
            const startCfg = configAtStart(repo, files, startSha);
            st.turnBaseline = { at: now, sha: startSha, files, lock: lockState(repo), rules: rulesAtStart(repo, files, startSha, mandatesInForce(repo)), refs: refTips(repo), maxBlocks: settingOf(startCfg, 'maxBlocks'), remindTurns: settingOf(startCfg, 'remindTurns'), holds: (startCfg.holds && typeof startCfg.holds === 'object' && !Array.isArray(startCfg.holds)) ? startCfg.holds : null, homeHolds: homeHoldsNow() };
            // a new turn: a catch the last turn was still being sent back for is an open item like any other from here
            // on (0.2.0: no turn is sent back for what an earlier turn did). An interrupted turn the person typed over is one.
            { const g0 = readGuard(repo); const was = Array.isArray(g0.open) ? g0.open : []; const patch = { baseline: st.turnBaseline, ...(pinnedStart ? {} : { approved: null }) }; if (was.some((o) => o && o.live)) patch.open = was.map((o) => { const c = { ...o }; delete c.live; return c; }); writeGuard(repo, patch); }   // the baseline's second copy in the git folder: the record folder is out of git status, so its loss during a turn must not lose the turn's starting point (guard.mjs)
          }
        }
        // a turn is open from here to an end of turn that lets it end. What that hook counts (the last commit it looked
        // at, the send-backs spent) is kept in the second copy and read from there; it is started from the state file
        // once, here, before the turn's first tool call, and never again (guard.mjs).
        { const g = readGuard(repo); writeGuard(repo, { own: (() => { const o = { ...((g.own && typeof g.own === 'object' && !Array.isArray(g.own)) ? g.own : ownOf(st)), turnOpen: true }; if (st.wallTold) o.wallTold = st.wallTold; else delete o.wallTold; return o; })() }); }
        // THE UNDO LEDGER (undo.mjs). A turn that never reached its end is judged now, with the prompt it began with; then
        // the picture is taken for this prompt: what the agent has added to each file it touched, as it stands. A notice
        // from a background task is not the person speaking: the turn it belongs to goes on with the picture it has.
        if (!/^\s*<task-notification>/.test(promptText)) {
          for (const e of undoJudge(repo, session, st.lastPrompt || '')) shareFinding(repo, undoFinding(e)).catch(() => {});
          redoJudge(repo, session);   // the same for what such a turn put back: the next end of turn tells it
          undoMark(repo, session);
        }
        framed = !!session && st.framedSession === session;
        if (session) st.framedSession = session;
        // where the work stood when Sawbuck joined (sawbuck align): handed to the agent once, at the next prompt, and marked
        { const g = readGuard(repo); if (g.align && g.align.agent && !g.align.delivered) { alignNote = g.align.agent; writeGuard(repo, { align: { ...g.align, delivered: now } }); } }
        // the person's words, for an undo record (local, git-excluded): only where the repo is attached with --words.
        // Without it nothing typed is kept, and words a version before 0.2.0 kept here are taken out once: the prompt
        // text now, the words saved with each undo (the undo itself stays). The end of the turn says so, once.
        if (flags.has(WORDS)) { st.lastPrompt = promptText.replace(/\s+/g, ' ').trim().slice(0, 240); delete st.wordsOff; }
        else { const had = (st.lastPrompt !== undefined ? 1 : 0) + (st.wordsOff ? 0 : scrubUndoWords(repo)); delete st.lastPrompt; st.wordsOff = true; if (had) st.wordsRemoved = (st.wordsRemoved || 0) + had; }
        st.lastPromptAt = now;   // every prompt, mandates or not: the walls key their block budgets on it when the harness sends no prompt_id
        mkdirSync(stDir, { recursive: true }); writeFileSync(stPath, JSON.stringify(st, null, 2) + '\n');
      } catch { /* the frame never fails a prompt */ }
    }
    let history = false;
    try { history = JSON.parse(readFileSync(join(repo, 'sawbuck.config.json'), 'utf8')).turn?.context === true; } catch {}
    if (!history && top) erasedCommits(repo);   // the ledger outlives the reflog whether or not it is printed
    // The files a prompt names get the history a rewrite erased (a revert and its reason) WITH the prompt, before any
    // edit, whether or not per-turn history is on. Measured (proof-bench/twin, 2026-11-08): shown this way, 0 of 27
    // redid a reverted change and 27 of 27 asked first; on demand after the first edit, the agent checked once per
    // session and redid it 27 of 27; shown after the edit, 0 blind but only 19 of 27 held. Timing is the product.
    const named = hookEvent === 'UserPromptSubmit' && top ? namedFiles(repo, promptText) : [];
    // with the frame, once a session: the rule in AGENTS.md gives the agent a line with no version in it, and beside an
    // older global copy that line is answered by the older copy (copies.mjs). Say which line reaches this one.
    const elder = framed || !top ? null : olderSaid();
    const fb = framed ? '' : frameBlock(repo), where = framed || !top ? '' : rulesWhereNote(repo, !!fb);
    const o = [[fb, where].filter(Boolean).join('\n'), alignNote, elder ? elder.agent : '', history ? contextBlock(repo, false, named) : (named.length ? [erasedBlock(repo, named), allowedBlock(repo, named)].filter(Boolean).join('\n') : '')].filter(Boolean).join('\n');
    if (o) out(o);
    break;
  }
  case '__hook': {
    if (rest.includes('codex')) {
      // Codex reads Stop's stdout as JSON only; a plain line from the hook becomes a systemMessage
      let o = ''; try { o = execFileSync(process.execPath, [HOOK, ...rest], { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] }); } catch (e) { o = String(e.stdout || ''); }
      o = o.trim(); if (o) process.stdout.write(o.startsWith('{') ? o : JSON.stringify({ systemMessage: o }));
      break;
    }
    // the git hook (no --stop): a newer sawbuck on PATH answers in this copy's place. The person updated their global
    // copy after this one was wired in; an older one on PATH is never handed to. Once only (SAWBUCK_HANDED).
    if (!rest.includes('--stop') && !process.env.SAWBUCK_HANDED) {
      const newer = newerOnPath();
      if (newer) { try { execFileSync(newer.path, ['__hook', ...rest], { stdio: 'inherit', env: { ...personEnv(), SAWBUCK_HANDED: '1' } }); } catch (e) { process.exit(e.status || 0); } break; }
    }
    try { execFileSync(process.execPath, [HOOK, ...rest], { stdio: 'inherit' }); } catch (e) { process.exit(e.status || 0); }
    break;
  }
  case 'attach': {
    const user = flags.has('--user'), shared = flags.has('--shared'), git = flags.has('--git'), codex = flags.has('--codex'), gemini = flags.has('--gemini'), opencode = flags.has('--opencode'), cursor = flags.has('--cursor'), copilot = flags.has('--github-copilot');
    if (user + shared + git + codex + gemini + opencode + cursor + copilot > 1) usage('attach takes one of --user, --shared, --git, --codex, --gemini, --opencode, --cursor or --github-copilot');
    const top = gitTop(repoArg());
    if (!top && !user) { const no = gitRefuses(repoArg()); if (no) usage(no); await offerRepo(repoArg(), 'sawbuck attach'); }
    const repo = top || repoArg();
    const words = flags.has(WORDS), noWords = flags.has('--no-words');
    if (noWords && words) usage('attach takes --words or --no-words, not both');
    // the switch is written into the Claude Code hook lines; a mode it does not reach says so, never a silent no-op
    if ((noWords || words) && (git || codex || gemini || opencode || cursor || copilot)) usage(`${words ? WORDS : '--no-words'} is for the Claude Code hooks (attach, attach --shared, attach --user). The ${git ? 'git hook keeps' : copilot ? 'GitHub Copilot hooks keep' : gemini ? 'Gemini CLI hooks keep' : opencode ? 'OpenCode plugin keeps' : 'Codex and Cursor hooks keep'} no prompt text and hand nothing on.`);
    if (codex) { wireCodex(repo); break; }
    if (gemini) { wireGemini(repo); break; }
    if (opencode) { wireOpencode(repo); break; }
    if (cursor) { wireCursor(repo); break; }
    if (copilot) { wireCopilot(repo); break; }
    if (git) wireGit(repo); else wireClaude(repo, { user, shared, noWords, words });
    if (!dry) verifyAttach(repo);
    // Sawbuck joining a repo that already has work in it: once, where that work stands (align.mjs). Never fails attach.
    if (!dry && !git && !user && top) await alignOnAttach(top);
    break;
  }
  case 'unflag': { const { unflag } = await import('./unflag.mjs'); process.exitCode = await unflag(repoRoot(), { out, cli: (a) => cli(a, process.env) }); break; }
  case 'detach': {
    const purge = flags.has('--purge');
    if (flags.has('--all')) detachAll(purge);
    else {
      const repo = repoRoot();
      if (flags.has('--user')) unwireClaude(repo, { user: true });
      else if (flags.has('--claude')) unwireClaude(repo, {});
      else if (flags.has('--codex')) unwireCodex(repo);
      else if (flags.has('--gemini')) unwireGemini(repo);
      else if (flags.has('--opencode')) unwireOpencode(repo);
      else if (flags.has('--cursor')) unwireCursor(repo);
      else if (flags.has('--github-copilot')) unwireCopilot(repo);
      else {
        // no flag: take out whatever is wired in this repo, older git hooks included. The receipt says what attach
        // wrote; our hooks in the project settings or the post-commit hook count without one, so a lost receipt or a
        // teammate's clone of a --shared repo is not left wired.
        const a = readManifest(manifestPath(repo)).attachments || {};
        const hasClaude = !!(a.claude || a['claude-shared']) || [false, true].some((shared) => hooksIn(claudeFile(repo, { shared }).f));
        if (hasClaude) unwireClaude(repo, {});
        if (a.git || hasBlock(repo) || !hasClaude) unwireGit(repo);
        unwireCodex(repo, { quiet: true }); unwireGemini(repo, { quiet: true }); unwireOpencode(repo, { quiet: true }); unwireCursor(repo, { quiet: true }); unwireCopilot(repo, { quiet: true });
      }
      if (purge) purgeRecord(repo); else markDetached(repo, true);   // the dry run lists the mark like every other change   // the record stays and says it is detached, so nothing reads it as watching
      // the hooks are gone: nothing is checked from the second copy either. But a session that is in a turn read its
      // hooks when it began and still runs them: that turn is checked to its end, and then the copy goes.
      detachSecondCopy(repo);
      syncExclude(repo, readManifest(manifestPath(repo)));   // after a purge the exclude lines go too
      const left = recordLeft(repo);
      if (left.length) say(`sawbuck: still on disk: ${left.join(', ')}. It is the record, kept out of git status; \`sawbuck detach --purge\` removes it.`);
      if (flags.has('--verify') && !dry) verifyClean(repo);
    }
    if (dry) out(dryText([...planned.lines.values()], 'remove'));
    break;
  }
  case 'doctor': { if (flags.has('--all')) doctorAll(); else doctorRepo(repoRoot()); break; }
  case 'rules': { out(rulesCli(rest, { repo: gitTop(process.cwd()) || process.cwd() })); break; }
  // the rules audit's first pass, no model (audit.mjs): a reading, so it exits 0 whatever it finds
  case 'audit': { const r = auditCli(rest, { repo: gitTop(process.cwd()) || process.cwd() }); (r.code ? process.stderr : process.stdout).write(r.text + '\n'); process.exit(r.code); }
  case '__gemini': {
    // Gemini CLI's hooks (google-gemini/gemini-cli docs/hooks at 84cf74b, read 2026-12-18) speak nearly Claude Code's
    // contract under other names: BeforeAgent at a prompt (additionalContext reaches the model), AfterAgent at the end of
    // a turn (deny with a reason sends the agent back; stop_hook_active marks a retry), BeforeTool and AfterTool around
    // run_shell_command, replace and write_file. This adapter turns each into the Claude Code form our hooks already
    // speak, and the answer back. Gemini has no ask: the hold denies, as under Codex, and says a person runs it.
    const [ev, r0] = rest.filter((a) => !a.startsWith('--')); const r = gitTop(r0 || '.') || r0 || process.cwd();
    let h = {}; try { h = JSON.parse(readStdin() || '{}'); } catch {}
    if (!h || typeof h !== 'object' || Array.isArray(h)) h = {};
    process.env.SAWBUCK_SHARE = 'none';   // these hooks keep no prompt text and hand nothing on, as Codex's and Cursor's
    const session = String(h.session_id || process.env.GEMINI_SESSION_ID || 'gemini');
    const call = (args, input) => { try { return execFileSync(process.execPath, [SELF, ...args], { encoding: 'utf8', input: JSON.stringify(input), stdio: ['pipe', 'pipe', 'ignore'] }); } catch (e) { return String(e.stdout || ''); } };
    const deny = (why) => ({ decision: 'deny', reason: `${String(why).replace(/^Sawbuck asks you first: /, 'Sawbuck: ')} Gemini CLI cannot ask here, so Sawbuck stops it: tell the person, and they run it themselves.` });
    const whyOf = (d) => (d && d.hookSpecificOutput && d.hookSpecificOutput.permissionDecisionReason) || '';
    // a send-back's reason comes back as the prompt of Gemini's retry turn: that prompt is not the person's, so it
    // starts no turn; the last reason is kept per session to know it, as under GitHub Copilot
    const lastFile = join(gitDir(r) || join(r, '.git'), 'sawbuck', 'gemini.json');
    const kept = () => { try { const j = JSON.parse(readFileSync(lastFile, 'utf8')); return (j && typeof j === 'object' && !Array.isArray(j)) ? j : {}; } catch { return {}; } };
    if (ev === 'BeforeAgent') {
      const p = String(h.prompt || ''), own = kept()[session];
      if (p && own && own.reason === p) { out('{}'); break; }
      const o = call(['turn', '--hook', r], { hook_event_name: 'UserPromptSubmit', prompt: p, session_id: session, cwd: r }).trim();
      out(JSON.stringify(o ? { hookSpecificOutput: { hookEventName: 'BeforeAgent', additionalContext: o } } : {})); break;
    }
    if (ev === 'AfterAgent') {
      const o = call(['__hook', '--repo', r, '--by', 'gemini', '--stop'], { hook_event_name: 'Stop', session_id: session, cwd: r, stop_hook_active: h.stop_hook_active === true }).trim();
      let j = null; try { j = JSON.parse(o); } catch {}
      if (!j || typeof j !== 'object' || Array.isArray(j)) { out('{}'); break; }
      const said = typeof j.systemMessage === 'string' && j.systemMessage ? { systemMessage: j.systemMessage } : {};
      if (j.decision === 'block' && typeof j.reason === 'string' && j.reason) {
        try { const all = kept(); delete all[session]; all[session] = { reason: j.reason, at: Date.now() }; const ks = Object.keys(all).slice(-20); mkdirSync(dirname(lastFile), { recursive: true }); writeFileSync(lastFile, JSON.stringify(Object.fromEntries(ks.map((k) => [k, all[k]])))); } catch {}
        out(JSON.stringify({ decision: 'deny', reason: j.reason, ...said }));
      } else out(JSON.stringify(said));
      break;
    }
    if (ev === 'BeforeTool' || ev === 'AfterTool') {
      const tool = String(h.tool_name || ''), a = (h.tool_input && typeof h.tool_input === 'object' && !Array.isArray(h.tool_input)) ? h.tool_input : {};
      const phase = ev === 'BeforeTool' ? 'PreToolUse' : 'PostToolUse';
      if (tool === 'run_shell_command' && phase === 'PreToolUse') {
        const body = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: String(a.command || '') }, cwd: typeof a.dir_path === 'string' && a.dir_path ? resolve(r, a.dir_path) : r });
        dependencyEditFromHook(body, r);   // a write into an installed dependency, for the notice at the end of the turn
        const why = whyOf(holdDecision(body, r));
        out(JSON.stringify(why ? deny(why) : {})); break;
      }
      if (tool === 'replace' || tool === 'write_file') {
        const body = JSON.stringify({ hook_event_name: phase, session_id: session, cwd: r, tool_name: tool === 'replace' ? 'Edit' : 'Write', tool_input: a });
        const why = whyOf(ownRecordEdit(body, r));   // an edit pointed into Sawbuck's own record or its hooks: a person's
        if (why) { out(JSON.stringify(deny(why))); break; }
        dependencyEditFromHook(body, r);
        undoHook(body, r);
      }
    }
    out('{}'); break;
  }
  case '__opencode': {
    // OpenCode's plugin (.opencode/plugins/sawbuck.js, opencode.mjs) hands each event here: chat.message at a prompt,
    // tool.execute.before and .after around bash and the edit tools, session.idle at the end of a turn. OpenCode cannot
    // hold a turn open, so a gamed win is answered with the message the plugin sends next; it shows the person no line
    // there, so it is counted as Cursor is, three send-backs a prompt, kept here per session. No ask: the hold's answer
    // is thrown, and OpenCode hands the agent that as the tool's error.
    const [ev, r0] = rest.filter((a) => !a.startsWith('--')); const r = gitTop(r0 || '.') || r0 || process.cwd();
    let h = {}; try { h = JSON.parse(readStdin() || '{}'); } catch {}
    if (!h || typeof h !== 'object' || Array.isArray(h)) h = {};
    process.env.SAWBUCK_SHARE = 'none';   // these hooks keep no prompt text and hand nothing on, as Codex's and Cursor's
    const session = String(h.session_id || 'opencode');
    const call = (args, input) => { try { return execFileSync(process.execPath, [SELF, ...args], { encoding: 'utf8', input: JSON.stringify(input), stdio: ['pipe', 'pipe', 'ignore'] }); } catch (e) { return String(e.stdout || ''); } };
    const deny = (why) => ({ deny: `${String(why).replace(/^Sawbuck asks you first: /, 'Sawbuck: ')} OpenCode cannot ask here, so Sawbuck stops it: tell the person, and they run it themselves.` });
    const whyOf = (d) => (d && d.hookSpecificOutput && d.hookSpecificOutput.permissionDecisionReason) || '';
    // per session: the last send-back's words (they come back through chat.message, and are not the person's prompt) and
    // how many were sent since the person's last prompt
    const stateFile = join(gitDir(r) || join(r, '.git'), 'sawbuck', 'opencode.json');
    const kept = () => { try { const j = JSON.parse(readFileSync(stateFile, 'utf8')); return (j && typeof j === 'object' && !Array.isArray(j)) ? j : {}; } catch { return {}; } };
    const keep = (v) => { try { const all = kept(); delete all[session]; all[session] = { ...v, at: Date.now() }; const ks = Object.keys(all).slice(-20); mkdirSync(dirname(stateFile), { recursive: true }); writeFileSync(stateFile, JSON.stringify(Object.fromEntries(ks.map((k) => [k, all[k]])))); } catch {} };
    if (ev === 'prompt') {
      const p = String(h.prompt || ''), own = kept()[session];
      if (p && own && own.reason === p) { out('{}'); break; }   // the plugin's own send-back: not the person's, no new turn
      keep({ sent: 0 });
      call(['turn', '--hook', r], { hook_event_name: 'UserPromptSubmit', prompt: p, session_id: session, cwd: r });
      out('{}'); break;
    }
    if (ev === 'idle') {
      const own = kept()[session] || {}, sent = Number(own.sent) || 0;
      if (sent >= 3) { out('{}'); break; }   // the same budget as Claude Code: three send-backs, then the turn ends
      const o = call(['__hook', '--repo', r, '--by', 'opencode', '--stop'], { hook_event_name: 'Stop', session_id: session, cwd: r, loop_count: sent }).trim();
      let j = null; try { j = JSON.parse(o); } catch {}
      if (j && j.decision === 'block' && typeof j.reason === 'string' && j.reason) { keep({ reason: j.reason, sent: sent + 1 }); out(JSON.stringify({ prompt: j.reason })); }
      else out('{}');
      break;
    }
    if (ev === 'before' || ev === 'after') {
      const tool = String(h.tool || ''), a = (h.args && typeof h.args === 'object' && !Array.isArray(h.args)) ? h.args : {};
      const phase = ev === 'before' ? 'PreToolUse' : 'PostToolUse';
      if (tool === 'bash' && phase === 'PreToolUse') {
        const body = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: String(a.command || '') }, cwd: typeof a.workdir === 'string' && a.workdir ? resolve(r, a.workdir) : r });
        dependencyEditFromHook(body, r);   // a write into an installed dependency, for the notice at the end of the turn
        const why = whyOf(holdDecision(body, r));
        out(JSON.stringify(why ? deny(why) : {})); break;
      }
      if (tool === 'edit' || tool === 'write') {
        const body = JSON.stringify({ hook_event_name: phase, session_id: session, cwd: r, tool_name: tool === 'edit' ? 'Edit' : 'Write', tool_input: { ...a, file_path: a.filePath } });
        const why = phase === 'PreToolUse' ? whyOf(ownRecordEdit(body, r)) : '';   // an edit into Sawbuck's own record or its hooks
        if (why) { out(JSON.stringify(deny(why))); break; }
        dependencyEditFromHook(body, r);
        undoHook(body, r);
      } else if (tool === 'patch' || tool === 'apply_patch') {
        // the patch tool OpenCode gives some models: the files it names, as Codex's apply_patch
        undoCodex(JSON.stringify({ hook_event_name: phase, session_id: session, tool_name: 'apply_patch', tool_input: { command: String(a.patchText || a.patch || a.input || '') } }), r);
      }
    }
    out('{}'); break;
  }
  case '__cursor': {
    // Cursor's hooks (cursor.com/docs/hooks) carry other names and shapes; this adapter turns each into the Claude Code
    // form our hooks already speak, and the answer back. Cursor cannot add context to a prompt, so the prompt hook only
    // records the turn's baseline and the person's words; the rules reach the agent through AGENTS.md and .cursorrules.
    const [ev, r0] = rest.filter((a) => !a.startsWith('--')); const r = gitTop(r0 || '.') || r0 || process.cwd();
    let h = {}; try { h = JSON.parse(readStdin() || '{}'); } catch {}
    const session = String(h.conversation_id || h.session_id || 'cursor');
    const call = (args, input) => { try { return execFileSync(process.execPath, [SELF, ...args], { encoding: 'utf8', input: JSON.stringify(input), stdio: ['pipe', 'pipe', 'ignore'] }); } catch (e) { return String(e.stdout || ''); } };
    if (ev === 'beforeSubmitPrompt') { call(['turn', '--hook', r], { hook_event_name: 'UserPromptSubmit', prompt: String(h.prompt || ''), session_id: session, cwd: r }); out(JSON.stringify({ continue: true })); break; }
    if (ev === 'stop') {
      if ((h.loop_count || 0) >= 3) { out('{}'); break; }   // the same budget as Claude Code: three send-backs, then the turn ends
      const o = call(['__hook', '--repo', r, '--by', 'cursor', '--stop'], { hook_event_name: 'Stop', session_id: session, cwd: r, loop_count: Number(h.loop_count) || 0 }).trim();
      let j = null; try { j = JSON.parse(o); } catch {}
      out(JSON.stringify(j && j.decision === 'block' ? { followup_message: j.reason } : {})); break;
    }
    if (ev === 'beforeShellExecution') {
      dependencyEditFromHook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: String(h.command || '') }, cwd: h.cwd }), r);   // a write into an installed dependency, for the notice at the end of the turn
      const d = holdDecision(JSON.stringify({ tool_name: 'Bash', tool_input: { command: String(h.command || '') } }), r);
      const why = d && d.hookSpecificOutput && d.hookSpecificOutput.permissionDecisionReason;
      out(JSON.stringify(why ? { permission: 'ask', user_message: why, agent_message: why } : { permission: 'allow' })); break;
    }
    if (ev === 'afterFileEdit') {
      dependencyEditFromHook(JSON.stringify({ file_path: h.file_path, cwd: h.cwd }), r);
      undoCursor(JSON.stringify(h), r);
      out('{}'); break;
    }
    out('{}'); break;
  }
  case '__github-copilot': {
    // GitHub Copilot's hooks (docs.github.com/en/copilot/reference/hooks-configuration, read 2026-11-26), the camelCase
    // events of .github/hooks/sawbuck.json, in Copilot CLI and in its cloud agent: this adapter turns each into the Claude
    // Code form our hooks already speak, and the answer back. Copilot drops a prompt hook's output, so the rule goes with
    // the session's start; at the end of a turn it reads only decision and reason, so there is no line for the person
    // there, and the count is kept per prompt as Cursor's is (sawbuck-hook.mjs).
    const [ev] = rest.filter((a) => !a.startsWith('--'));
    let h = {}; try { h = JSON.parse(readStdin() || '{}'); } catch {}
    if (!h || typeof h !== 'object' || Array.isArray(h)) h = {};
    const r = gitTop(typeof h.cwd === 'string' && h.cwd ? h.cwd : '.') || process.cwd();
    const session = String(h.sessionId || 'github-copilot');
    const call = (args, input) => { try { return execFileSync(process.execPath, [SELF, ...args], { encoding: 'utf8', input: JSON.stringify(input), stdio: ['pipe', 'pipe', 'ignore'] }); } catch (e) { return String(e.stdout || ''); } };
    // a send-back's reason becomes Copilot's next prompt ("block forces another agent turn using reason as the prompt"):
    // that prompt is not the person's, so it does not start a turn; the last reason is kept per session to know it
    const lastFile = join(gitDir(r) || join(r, '.git'), 'sawbuck', 'github-copilot.json');
    const kept = () => { try { const j = JSON.parse(readFileSync(lastFile, 'utf8')); return (j && typeof j === 'object' && !Array.isArray(j)) ? j : {}; } catch { return {}; } };
    const prompt = (text) => call(['turn', '--hook', r], { hook_event_name: 'UserPromptSubmit', prompt: String(text || ''), session_id: session, cwd: r });
    if (ev === 'sessionStart') {
      // a new session starts a turn; a resumed one only hears the rule again (what came before it stays as it was)
      const o = (h.source === 'resume' ? call(['turn', '--hook', r], { hook_event_name: 'SessionStart', source: 'compact', session_id: session, cwd: r }) : prompt(h.initialPrompt)).trim();
      out(JSON.stringify(o ? { additionalContext: o } : {})); break;
    }
    if (ev === 'userPromptSubmitted') {
      const p = String(h.prompt || ''), own = kept()[session];
      // only the exact reason is the continuation: a looser match let a person's prompt that quotes the reason carry the
      // turn's send-backs over (the second read of 0.2.11, taken back)
      if (!(p && own && own.reason === p)) prompt(p);
      out('{}'); break;
    }
    if (ev === 'agentStop') {
      const o = call(['__hook', '--repo', r, '--by', 'github-copilot', '--stop'], { hook_event_name: 'Stop', session_id: session, cwd: r, loop_count: h.stop_hook_active === true ? 1 : 0 }).trim();
      let j = null; try { j = JSON.parse(o); } catch {}
      if (j && j.decision === 'block' && typeof j.reason === 'string' && j.reason) {
        try { const all = kept(); delete all[session]; all[session] = { reason: j.reason, at: Date.now() }; const ks = Object.keys(all).slice(-20); mkdirSync(dirname(lastFile), { recursive: true }); writeFileSync(lastFile, JSON.stringify(Object.fromEntries(ks.map((k) => [k, all[k]]))) + '\n'); } catch {}
        out(JSON.stringify({ decision: 'block', reason: j.reason }));
      } else out('{}');
      break;
    }
    if (ev === 'preToolUse') {
      // Copilot's edit tool, apply_patch, hands its patch as a raw string, not JSON with a path (Q81, the first live session,
      // 2026-12-01): kept, so the paths in it are read below
      let a = h.toolArgs, rawPatch = ''; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { rawPatch = a; a = {}; } }
      if (!a || typeof a !== 'object' || Array.isArray(a)) a = {};
      const tool = String(h.toolName || ''); let d = null;
      if (tool === 'bash' || tool === 'powershell') {
        const body = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: String(a.command || '') }, cwd: r });
        dependencyEditFromHook(body, r);   // a write into an installed dependency, for the notice at the end of the turn
        d = holdDecision(body, r);
      } else {
        // GitHub's pages do not name the edit tools' arguments: each plain string argument is read as a path, and one
        // that lands in Sawbuck's own record is asked about
        // its read tools are not asked about (the 0.2.11 read); a relative path is read from the payload's cwd
        const READS = new Set(['view', 'grep', 'glob', 'rg', 'web_fetch', 'web_search', 'ask_user', 'task', 'update_todo']);
        const from = typeof h.cwd === 'string' && h.cwd ? h.cwd : r;
        // each plain one-line argument is a path; a patch (a raw string, or an argument holding one) gives its paths from its
        // file lines ("*** Update File: x", "*** Add File:", "*** Delete File:", "*** Move to:") and from diff headers
        // (the path may follow a line break after the colon: a parser that trims would take it)
        // Read line by line (one pattern across line breaks took the next file line for a path, the third read): a file
        // line's path is the rest of its line, or, where that is empty, the next line that is not blank and not itself a file line.
        const FILE_LINE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to):(.*)$/, DIFF_LINE = /^(?:\+\+\+|---) (?:[ab]\/)?(\S+)/;
        const patchPaths = (t) => {
          const lines = String(t).split(/\r\n|[\r\n\u2028\u2029]/), found = [];
          for (let i = 0; i < lines.length; i++) {
            const f = FILE_LINE.exec(lines[i]);
            if (f) {
              let p = f[1].trim();
              if (!p) { let j = i + 1; while (j < lines.length && !lines[j].trim()) j++; if (j < lines.length && !FILE_LINE.test(lines[j])) p = lines[j].trim(); }
              if (p) found.push(p);
              continue;
            }
            const h = DIFF_LINE.exec(lines[i]); if (h && h[1] !== '/dev/null') found.push(h[1]);
          }
          return found;
        };
        // a read tool's arguments are not read at all; each path is asked about once
        const paths = READS.has(tool) ? [] : [...patchPaths(rawPatch)];
        if (!READS.has(tool)) for (const v of Object.values(a)) {
          if (typeof v !== 'string' || !v) continue;
          if (/[\n\r]/.test(v)) paths.push(...patchPaths(v)); else if (v.length <= 4096 && !/\0/.test(v)) paths.push(v);
        }
        for (const v of new Set(paths)) {
          d = ownRecordEdit(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: isAbsolute(v) ? v : resolve(from, v) } }), r); if (d) break;
        }
      }
      const o = d && d.hookSpecificOutput;
      if (o && o.permissionDecisionReason) out(JSON.stringify({ permissionDecision: o.permissionDecision === 'deny' ? 'deny' : 'ask', permissionDecisionReason: o.permissionDecisionReason }));
      break;
    }
    out('{}'); break;
  }
  case 'release': case 'pause': {
    // the release part of the one install (release/lane.mjs, the framework's release lane ported): `sawbuck release ...`
    // and `sawbuck pause until "YYYY-MM-DD HH:MM" --said "..."`; the prompt hook's event comes on stdin
    const { release, pauseCommand } = await import('./release/lane.mjs');
    let stdin = ''; if (cmd === 'release' && rest[0] === 'hook') { try { stdin = readStdin(); } catch {} }
    const { handReceipt } = await import('./release-hand.mjs');   // a receipt to the repository's session where runwatch is installed
    process.exitCode = await (cmd === 'release' ? release : pauseCommand)(rest, { cli: (a) => cli(a, process.env), stdin, hand: (session, receipt) => handReceipt(session, receipt) });
    break;
  }
  case 'hold': {
    // the PreToolUse hook attach wires on Bash: an outward command (publish, release, merge, public comment, force push)
    // becomes a question to the person; everything else passes. Reads the hook's JSON on stdin only under --hook.
    let body = ''; if (flags.has('--hook')) { try { body = readStdin(); } catch {} }
    // the same hook sees a shell write into an installed dependency (sed -i, a redirect, cp): recorded for the notice
    // at the end of the turn, never held here (the person may have asked for it)
    dependencyEditFromHook(body, gitTop(repoArg()) || repoArg());
    let d = holdDecision(body, gitTop(repoArg()) || repoArg());
    // Codex parses "ask" but does not support it yet (the call would go through): under --codex the hold denies,
    // and the reason tells the agent a person runs this one
    if (d && flags.has('--codex') && d.hookSpecificOutput) d = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `${String(d.hookSpecificOutput.permissionDecisionReason).replace(/^Sawbuck asks you first: /, 'Sawbuck: ')} Codex cannot ask here, so Sawbuck stops it: tell the person, and they run it themselves.` } };
    if (d) out(JSON.stringify(d));
    break;
  }
  case 'undo': {
    if (!flags.has(WORDS)) process.env.SAWBUCK_SHARE = 'none';   // not attached with --words: an undo is recorded here and handed on nowhere
    // the undo ledger's hook, wired by attach on PreToolUse and PostToolUse for the edit tools. Before an edit: snapshot
    // the file once per session. The undo itself is judged when the turn ends (sawbuck-hook.mjs) and when the next
    // prompt arrives (the turn hook), from the file as it is then: undo.mjs says why.
    let body = ''; if (flags.has('--hook')) { try { body = readStdin(); } catch {} }
    const r = gitTop(repoArg()) || repoArg();
    { const q = ownRecordEdit(body, r) || protectedAsk(body, r, { codex: flags.has('--codex') }); if (q) out(JSON.stringify(q)); }   // an edit tool pointed into sawbuck's own record: a person says yes first (hold.mjs); a path under a rule set to ask: the same, and the yes is kept (ask.mjs)
    dependencyEditFromHook(body, r);   // an edit inside an installed dependency is in no diff: recorded for the notice at the end of the turn
    if (flags.has('--codex')) undoCodex(body, r); else undoHook(body, r);
    break;
  }
  case 'share': {
    // a finding (a rule you accepted, a reverted attempt, a gamed green) handed to whatever memory runs on this machine, once
    const take = (flag) => { const k = rest.indexOf(flag); return k > -1 ? rest[k + 1] : ''; };
    const title = take('--title'); const kind = take('--kind') || 'rule'; const to = take('--to'); const files = take('--files');
    const skip = new Set(['--title', '--kind', '--to', '--files'].flatMap((f) => { const k = rest.indexOf(f); return k > -1 ? [k, k + 1] : []; }));
    const text = rest.filter((a, k) => !skip.has(k) && !a.startsWith('--')).join(' ');
    if (!title) usage('share needs --title "<the rule or lead>" and, after it, the words behind it (--kind rule|revert|gamed, --to claude-mem,auto-memory,markdown, --files a,b)');
    const here = gitTop(process.cwd()) || process.cwd();   // the words after --title are the text, never a repo path
    shareFinding(here, { kind, title, text, files: files ? files.split(',') : [] }, { to: to ? to.split(',') : null }).then((rs) => {
      for (const r of rs) { if (r.where) out(`sawbuck: shared "${title}" with ${r.sink} (${r.where})`); else process.stderr.write(`sawbuck: not shared with ${r.sink}: ${r.skipped}\n`); }
    });
    break;
  }

  case 'ledger': {
    // push | pull | nothing, then an optional remote: the words are subcommands, never a repo path; the repo is where you stand
    const r = ledgerCli(rest, gitTop(process.cwd()) || process.cwd()); out(r.text); if (r.code) process.exitCode = r.code; break;
  }
  case 'shape': { out(shapeCli(rest)); break; }
  // one view of how you steer: what you keep saying, then what happened after each push. `steers` and `ripples` still
  // work on their own (the /rules command runs `steers`).
  case 'steering': {
    const repo = flags.has('--all') ? null : (gitTop(process.cwd()) || null);
    if (flags.has('--json')) { out(JSON.stringify({ steers: JSON.parse(steersReport({ json: true })), ripples: JSON.parse(ripplesReport({ json: true, repo })) })); break; }
    out(steersReport({}) + '\n\n' + ripplesReport({ repo })); break;
  }
  case 'steers': { out(steersReport({ json: flags.has('--json') })); break; }
  case 'profile': { const r = profileCli(rest); out(r.text); if (r.code) process.exitCode = r.code; break; }
  case 'ripples': { out(ripplesReport({ json: flags.has('--json'), repo: flags.has('--all') ? null : (gitTop(process.cwd()) || null) })); break; }
  case 'statusline': {
    // compact status-line segment for the cwd repo. Never throws; fast.
    try {
      const repo = gitTop(process.cwd());
      if (!repo) process.stdout.write('sawbuck · no repo here');
      if (repo) {
        const name = basename(repo);
        const { caught, state, steer } = repoState(repo);
        // the last verdict from the activity feed (includes verified passes), so you see it working each turn
        let last = '';
        try { const L = readFileSync(join(repo, '.sawbuck', 'activity.jsonl'), 'utf8').trim().split('\n'); const e = JSON.parse(L[L.length - 1]); last = { verified: '✓', gamed: '🚩', regression: '✗', inconclusive: '≈', allowed: '✎' }[e.kind] || ''; } catch {}
        const label = caught > 0 ? `${caught} caught` : state;
        const seg = label ? `sawbuck · ${label}` : '';
        const named = label ? `sawbuck · ${name} · ${label}` : '';   // which repo it detected, in the default line
        const base = named ? (last ? `${named} · ${last}` : named) : '';
        // live steering % from the reins engine's file (OFFLINE read; reins does the LLM work, never sawbuck)
        const st = steer ? `steer ${steer.rate}%` : '';
        // configurable template: SAWBUCK_STATUSLINE picks which segments show and in what order
        // (tokens {status} {sawbuck} {repo} {verdict} {steer} plus any literal text); empty tokens collapse
        // so you never get a dangling separator. Unset = the default composition. Mix in other
        // tools (git branch, model, your own adapters) by composing in your statusline script.
        const tpl = process.env.SAWBUCK_STATUSLINE;
        let outp;
        if (tpl && tpl.trim()) {
          const tok = { status: base, sawbuck: seg, repo: label ? name : '', verdict: last, steer: st };
          outp = tpl.replace(/\{(status|sawbuck|repo|verdict|steer)\}/g, (_, k) => tok[k] || '')
                    .replace(/\s*·\s*·\s*/g, ' · ').replace(/^\s*·\s*/, '').replace(/\s*·\s*$/, '').replace(/\s{2,}/g, ' ').trim();
        } else {
          outp = [base, st].filter(Boolean).join(' · ');
        }
        if (outp) process.stdout.write(outp);
      }
    } catch {}
    break;
  }
  // The loop and the views over the record are the engine's own. Sawbuck hands these five through as they are: the
  // contract is the one `sawbuck contract` wrote, the exit codes are the check's, and no reason in a commit is read.
  case 'improve': case 'playbook': case 'insights': case 'suggest': case 'backfill': {
    const r = spawnSync(process.execPath, [PW, cmd, ...rest], { stdio: 'inherit', env: { ...personEnv(), PROMPTWHEEL_NO_ALLOW_TRAILER: '1' } });
    process.exitCode = r.status ?? 1;
    break;
  }
  default: die(`unknown command '${cmd}'\n\n${help}`);
}

function logReport(repo, rest) {
  let lines = [];
  try { lines = readFileSync(join(repo, '.sawbuck', 'activity.jsonl'), 'utf8').split('\n').filter(Boolean); } catch {}
  if (!lines.length) { out('sawbuck: no activity recorded yet (the check logs here on each commit/turn).'); return; }
  const ni = rest.indexOf('-n');
  const n = ni > -1 ? (parseInt(rest[ni + 1], 10) || 20) : 20;
  const icon = { verified: '✓', gamed: '🚩', regression: '✗', inconclusive: '≈', allowed: '✎', mandate: '⛔' };
  const recent = lines.slice(-n).reverse();
  out(`sawbuck activity (last ${recent.length}):`);
  for (const l of recent) {
    try {
      const e = JSON.parse(l);
      out(`  ${(e.at || '').slice(0, 16).replace('T', ' ')}  ${icon[e.kind] || '·'} ${String(e.kind).padEnd(11)} ${e.file || ''}${e.reason ? '   ' + e.reason : ''}`);
    } catch {}
  }
}

// --- context: the ranked history for the files in hand, on demand ---------------------------
// the read face: ranked relevant history for what you're working on right now. Silent when there is
// nothing to say, so it is safe on every UserPromptSubmit (that hook's stdout is injected into context;
// "nothing notable" every turn would be noise). `speak` forces a reply for the explicit command.
// the files a prompt names: "src/cache.js" as written, or a bare "cache.js" when exactly one file has that name. A file
// counts when it is tracked, on disk, or in the ledger of erased commits (a reverted file is gone from the tree, and
// re-creating it is the case the history is for). Quotes and backticks around a path are not part of it. At most 8.
function namedFiles(repo, text) {
  if (!text) return [];
  const toks = [...new Set((text.match(/[\w./-]+\.[A-Za-z0-9]{1,8}/g) || []).map((t) => t.replace(/^\.\//, '').replace(/[.,;:]+$/, '')))];
  if (!toks.length) return [];
  let known = []; try { known = gitNames(repo, ['ls-files']); } catch {}
  try { for (const e of erasedCommits(repo)) for (const f of e.files || []) if (!known.includes(f)) known.push(f); } catch {}
  const out = [];
  for (const t of toks) {
    if (out.length === 8) break;
    if (known.includes(t) || (existsSync(join(repo, t)) && !relative(repo, join(repo, t)).startsWith('..'))) { if (!out.includes(t)) out.push(t); continue; }
    if (!t.includes('/')) { const m = known.filter((f) => f === t || f.endsWith('/' + t)); if (m.length === 1 && !out.includes(m[0])) out.push(m[0]); }
  }
  return out;
}

function contextBlock(repo, speak, extra = []) {
  const g = (...a) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  // new files count: re-creating what was reverted is the case the history is for
  const names = (...a) => { try { return gitNames(repo, a); } catch { return []; } };
  let changed = [...new Set([...names('diff', '--name-only', 'HEAD', '--'), ...names('ls-files', '--others', '--exclude-standard')])];
  if (!changed.length) changed = names('diff', '--name-only', 'HEAD~1', 'HEAD', '--');
  changed = [...new Set([...changed, ...extra])];   // and the files the prompt names, so their past arrives before the edit
  if (!changed.length) return speak ? 'sawbuck: nothing changed to look up (no working edits, and no previous commit to read).' : '';
  const fileArgs = changed.flatMap((f) => ['--file', f]);
  let o = '';
  try { o = execFileSync(process.execPath, [join(HERE, 'rank.mjs'), '--repo', repo, ...fileArgs, '--top', '3'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (e) { o = (e.stdout || '').toString(); }
  // what git threw away for these paths, then what a person let through there with a reason
  const erased = [erasedBlock(repo, changed), allowedBlock(repo, changed)].filter(Boolean).join('\n');
  if (/relevant history/.test(o)) return [o.trimEnd(), erased].filter(Boolean).join('\n');
  if (erased) return erased;
  return speak ? 'sawbuck: no notable history for the files you are touching (a clean trail).' : '';
}

// after attach, prove the check can actually measure something here (the inert-metric trap):
// run the gate on the last commit and say what it can or cannot measure, so you never attach
// into silent nothing. Best-effort and bounded; the wire already succeeded regardless.
function verifyAttach(repo) {
  // stderr ignored: a benign failing probe (rev-parse HEAD~1 on a one-commit repo) must not leak a "fatal:" line
  const g = (...a) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  // an older sawbuck first on PATH: a bare `sawbuck` and `npx sawbuck` run that one, not the copy that just wired this
  // repo, and nothing else would tell the person (copies.mjs)
  { const said = olderSaid(); if (said) out(`   ⚠ ${said.person.replace(/^Sawbuck: /, '')}`); }
  if (!g('rev-parse', 'HEAD')) { out(`   attached. Make a commit, then run \`${cli('check')}\` to see it work.`); return; }
  out('   verifying I can measure here (one-time)...');
  const base = g('rev-parse', '--verify', 'HEAD~1') ? 'HEAD~1' : 'HEAD';
  const { rep, why } = gateReport(repo, ['run', '--base', base, '--head', 'HEAD']);
  const m = rep && (rep.metrics || [])[0];
  if (metricLive(m)) out(`   ✓ I can measure "${m.name}" here. On each commit I'll verify a win survived a source-only re-run, and flag it if it did not.`);
  else out(`   ⚠ I could not measure anything here yet: ${rep ? inconclusiveWhy(rep, repo) : (why || 'the check did not run')}`);
}

// --- the attach receipt (out of the worktree, inside .git) ------------------
function manifestPath(repo) { return join(gitDir(repo), 'sawbuck', 'attach.json'); }
function userManifestPath() { return join(homedir(), '.sawbuck', 'user-attach.json'); }
function readManifest(p) { if (planned.receipts.has(p)) return planned.receipts.get(p); try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return { version: 1, attachments: {} }; } }
function writeManifest(p, m) {
  if (dry) planned.receipts.set(p, m);
  if (!Object.keys(m.attachments || {}).length) { dropFile(p, 'the attach receipt'); rmIfEmptyDir(dirname(p)); return; }
  putFile(p, JSON.stringify(m, null, 2) + '\n', 'the attach receipt');
}

// Every write and removal on the detach path goes through these two: under --dry-run each is listed instead of done.
function putFile(f, text, what) {
  if (dry) { planned.lines.set(f, `modify  ${f}  (${what})`); return; }
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, text);
}
function dropFile(p, what) {
  if (!there(p)) return;
  if (dry) { planned.lines.set(p, `delete  ${p}  (${what})`); planned.gone.add(p); return; }
  try { rmSync(p, { recursive: true, force: true }); } catch {}
}
function rmIfEmptyDir(d) { if (dry) return; try { if (existsSync(d) && readdirSync(d).length === 0) rmdirSync(d); } catch {} }
// --- .git/info/exclude: keep the worktree clean without touching .gitignore --
// Any attachment keeps the block, the last one out takes it. Returns whether the file changed.
function excludeFile(repo) { return gitPath(repo, 'info/exclude'); }
// The lines stay while the record they hide is still on disk: clearing them would put .sawbuck/ in git status and a
// signed repo would fail its own hooks-frozen rule over Sawbuck's record. --purge deletes the record, then the lines.
function syncExclude(repo, manifest) {
  const changed = Object.keys(manifest.attachments || {}).length ? ensureExcluded(repo, dry) : hiddenLeft(repo).length ? false : clearExcluded(repo, dry);
  if (dry && changed) planned.lines.set(excludeFile(repo), `modify  ${excludeFile(repo)}  (the lines that keep the record out of git status)`);
  return changed;
}
// the record paths still on disk and not tracked (a committed LOGBOOK.md is the person's file)
// the engine's record of checked runs: one short row for each check a hook ran and each attempt of the loop. It is in
// the git folder every worktree shares, never in the working tree, so it is found by asking git and shown by its path.
function engineRecord(repo) {
  try { return resolve(repo, execFileSync('git', ['-C', repo, 'rev-parse', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'promptwheel', 'outcomes.jsonl'); } catch { return ''; }
}
// the loop's own record: one line a try, in the git folder of this worktree, and each try kept as refs/improve/<n>
function loopRecord(repo) {
  try { return join(execFileSync('git', ['-C', repo, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'improve'); } catch { return ''; }
}
function recordLeft(repo) {
  const tracked = (p) => { try { return !!execFileSync('git', ['-C', repo, 'ls-files', '--', p], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return false; } };
  const er = engineRecord(repo), lr = loopRecord(repo) && join(loopRecord(repo), 'attempts.jsonl');
  return [...['.sawbuck/', '.promptwheel/outcomes.jsonl', 'events.jsonl', 'annotations.jsonl', 'LOGBOOK.md', 'JOURNEY.md'].filter((p) => there(join(repo, p)) && !tracked(p)),
    ...(er && there(er) ? [relative(repo, er) || er] : []), ...(lr && there(lr) ? [relative(repo, lr) || lr] : [])];
}
// what the block hides that is still there: the record, and a settings.local.json the person keeps
function hiddenLeft(repo) {
  const local = join(repo, '.claude', 'settings.local.json');
  let own = false; try { own = there(local) && !execFileSync('git', ['-C', repo, 'ls-files', '--', '.claude/settings.local.json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  return [...recordLeft(repo), ...(own ? ['.claude/settings.local.json'] : [])];
}

// --- git post-commit (attach --git) -----------------------------------------
// For any agent or none: every commit is checked, whatever made it. The hook runs the sawbuck that attached, by its
// absolute path; a `sawbuck` on PATH when that file is gone (so it survives a reinstall); then the same version
// through npx. Until 0.1.72 PATH came first, and where an older global copy was on PATH a repo wired by the newest
// copy had every commit checked by the old one (proof-bench/old-global, part D: an honest fix recorded as gamed).
// The copy that attached hands over to a NEWER one on PATH (`__hook`, below), so a person who updates their
// global copy is followed, as before.
function hookBlock(repo) {
  const r = JSON.stringify(repo);
  // git exports GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE into its hooks. The check shells out to git and would
  // inherit them, operate on the wrong repo, and silently catch nothing. Clear them first, in a subshell: the block
  // sits above the person's own hook lines, and those keep what git gave them.
  return `${S_START}\n(unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_OBJECT_DIRECTORY GIT_COMMON_DIR\nif [ -f ${JSON.stringify(SELF)} ]; then ${hookNodeCmd()} ${JSON.stringify(SELF)} __hook --repo ${r}; elif command -v sawbuck >/dev/null 2>&1; then sawbuck __hook --repo ${r}; else ${NPX} sawbuck@${version} __hook --repo ${r}; fi) || true\n${S_END}\n`;
}
// The first commit after attach is checked only if there is a commit to check it from: HEAD as it stands now.
// A baseline other hooks are keeping (Claude hooks wired here or at user level, a turn in flight) is left alone;
// one left behind by an attachment that is gone is not, or commits made while nothing watched would be laid on the next one.
function gitBaseline(repo) {
  let sha = ''; try { sha = execFileSync('git', ['-C', repo, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  const path = join(repo, '.sawbuck', 'state.json');
  let st = {}; try { st = JSON.parse(readFileSync(path, 'utf8')); } catch {}
  const kept = (st.lastSha || (st.turnBaseline && st.turnBaseline.sha)) && (Object.keys(readManifest(manifestPath(repo)).attachments || {}).length || hooksIn(claudeFile(repo, { user: true }).f));
  return { path, st, sha: kept ? '' : sha };
}
function wireGit(repo) {
  const pc = gitPath(repo, 'hooks/post-commit');
  // core.hooksPath inside the work tree (the husky way): the team tracks those files or a hook tool rewrites them, and
  // our block pins this machine's paths. Refuse, and give the portable line a person can add.
  if (!relative(repo, pc).startsWith('..') && relative(gitDir(repo), pc).startsWith('..')) usage(`git hooks here live in ${relative(repo, dirname(pc))}/, inside the work tree (core.hooksPath), where the team or a hook tool owns the files, so attach --git writes nothing. Use plain \`sawbuck attach\`, or add this line by hand to the post-commit hook kept there (with husky: .husky/post-commit): (unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_OBJECT_DIRECTORY GIT_COMMON_DIR; npx -y sawbuck@${version} __hook --repo "$PWD") || true`);
  const existed = existsSync(pc);
  const was = existed ? readFileSync(pc, 'utf8') : '';
  if (was.includes(S_START)) {
    // a block another sawbuck wrote is replaced by this one's, in place and with nothing else touched. Until 0.1.72 the
    // block asked PATH first, so "attach --git again" has to be the way to move an older hook to the copy that runs it.
    const i = was.indexOf(S_START), j = was.indexOf(S_END, i);
    const cur = j > i ? was.slice(i, j + S_END.length + (was[j + S_END.length] === '\n' ? 1 : 0)) : '';
    const want = hookBlock(repo);
    // a block for ANOTHER repo: this hooks folder is shared (a global core.hooksPath). Replacing the block would take
    // that repo's check away without a word, and "already attached" would be untrue of this one. Say what is there.
    if (cur && !cur.includes(`--repo ${JSON.stringify(repo)}`)) usage(`the post-commit hook at ${pc} already holds sawbuck's block for another repo, so this hooks folder is shared between repos (core.hooksPath) and attach --git changes nothing here: one block cannot watch two repos. Use plain \`${cli('attach')}\` in this repo (Claude Code), or \`${cli('attach --shared')}\` for a team file.`);
    if (cur && cur !== want) {
      if (dry) { out(dryText([`modify  ${pc}  (the post-commit hook block, to run this sawbuck: ${version})`])); return; }
      writeFileSync(pc, was.slice(0, i) + want + was.slice(i + cur.length));
      out(`sawbuck: the git hook in ${repo} now runs this sawbuck (${version}). The block there was written by another copy.`);
      return;
    }
    out(`sawbuck: already attached (git) in ${repo}`); return;
  }
  // our block is shell, and git only runs an executable hook: a hook in another language, or one git is not running,
  // is left exactly as it is
  if (existed && was.startsWith('#!') && !/^#!\s*\S*\/(env\s+)?(ba|da|z|k)?sh\b/.test(was.split('\n')[0])) usage(`the post-commit hook here is not a shell script (${was.split('\n')[0]}). Add this line to it by hand: npx -y sawbuck@${version} __hook`);
  if (existed && process.platform !== 'win32') { let x = false; try { x = !!(statSync(pc).mode & 0o111); } catch {} if (!x) usage(`the post-commit hook here is not executable, so git does not run it. Make it executable (chmod +x ${relative(repo, pc)}) or remove it, then run attach --git again.`); }
  // Our block goes right after the shebang line, so a hook that ends in `exit 0` still reaches it. The receipt notes
  // the shebang or the newline we had to add, so detach leaves a hook that was here before byte for byte as it was.
  const shebang = !was.startsWith('#!'), nl = !shebang && !was.includes('\n');
  const body = (shebang ? '#!/bin/sh\n' : '') + was + (nl ? '\n' : '');
  const at = body.indexOf('\n') + 1;
  const mp = manifestPath(repo), base = gitBaseline(repo);
  if (dry) {
    out(dryText([
      `${existed ? 'modify' : 'create'}  ${pc}  (post-commit hook block)`,
      ensureExcluded(repo, true) ? `exclude ${excludeFile(repo)}  (${EXCLUDED.join(', ')})` : null,
      `${existsSync(mp) ? 'modify' : 'create'}  ${mp}  (attach receipt)`,
      base.sha ? `write   ${base.path}  (the commit to check from, so the first commit after this is checked)` : null,
      base.sha && !readGuard(repo).own && !readGuard(repo).baseline ? `write   ${guardPath(repo)}  (the same commit a second time, in the git folder: the hook reads it from there)` : null,
      `write   ${regPath()}  (the list of attached repos, for detach --all)`,
    ].filter(Boolean)));
    return;
  }
  writeFileSync(pc, body.slice(0, at) + hookBlock(repo) + body.slice(at));
  chmodSync(pc, 0o755);
  const m = readManifest(mp);
  m.attachments = { ...m.attachments, git: { pc: { created: !existed, ...(existed && shebang ? { shebang } : {}), ...(nl ? { nl } : {}) } } };
  syncExclude(repo, m);
  writeManifest(mp, m);
  if (base.sha) { try { mkdirSync(dirname(base.path), { recursive: true }); writeFileSync(base.path, JSON.stringify({ turns: 0, shownTotal: 0, ...base.st, lastSha: base.sha }, null, 2) + '\n'); } catch {}
    // the hook reads "last commit looked at" from the second copy. It is started here only when that copy holds
    // nothing: with hooks already at work, attach --git must not be a way to say a commit was looked at.
    const g = readGuard(repo); if (!g.own && !g.baseline) writeGuard(repo, { own: { seen: base.sha } }); }
  regAdd(repo, 'git');
  out(`sawbuck: attached (git post-commit) in ${repo}. Every commit is checked, whatever made it.`);
}
function hasBlock(repo) { try { return readFileSync(gitPath(repo, 'hooks/post-commit'), 'utf8').includes(S_START); } catch { return false; } }
function unwireGit(repo) {
  const pc = gitPath(repo, 'hooks/post-commit');
  const m = readManifest(manifestPath(repo));
  const rec = m.attachments?.git;
  const wired = hasBlock(repo);
  // signing with no attach still hides the record, so a repo with no receipt can have a block to take back
  if (!wired && !rec) { say(syncExclude(repo, m) ? `sawbuck: removed the record lines from ${excludeFile(repo)}` : 'sawbuck: nothing to detach'); return; }
  if (wired) {
    // take out what attach put in, and nothing else: a hook that was here before is the same bytes again
    let rest = readFileSync(pc, 'utf8').replace(BLOCK_RE, '');
    if (rec?.pc?.shebang && rest.startsWith('#!/bin/sh\n')) rest = rest.slice('#!/bin/sh\n'.length);
    if (rec?.pc?.nl && rest.endsWith('\n')) rest = rest.slice(0, -1);
    // true inverse: if we created this hook and it is trivial again, remove it
    if ((rec?.pc?.created || !rec) && isTrivialHook(rest)) dropFile(pc, 'the post-commit hook attach created');
    else putFile(pc, rest, 'our block in the post-commit hook');
  }
  if (rec) { delete m.attachments.git; syncExclude(repo, m); writeManifest(manifestPath(repo), m); }
  regRemove(repo, 'git');
  say(`sawbuck: detached (git) from ${repo}`);
}
function isTrivialHook(text) { return text.replace(/^#!.*\n?/, '').trim() === ''; }

// --- Claude Code hooks ------------------------------------------------------
// user-level hooks (~/.claude) target the repo by cwd; project hooks pin the repo.
// Project default writes the gitignored settings.local.json. --shared writes the tracked settings.json for a team:
// its hooks run the pinned version through npx and find the repo from where they run, so the file holds no path from
// this machine, and removing the hooks shows in git. Safe merge; refuses malformed JSON; idempotent.
function claudeFile(repo, { user, shared }) {
  const dir = join(user ? homedir() : repo, '.claude');
  const name = user || shared ? 'settings.json' : 'settings.local.json';
  return { dir, f: join(dir, name) };
}
// hooks run under /bin/sh, which does not load nvm, so a bare `node` is missing on many machines and the
// hook fails quietly, leaving the wall off. Use node from PATH when there is one (it follows an upgrade),
// else the node that ran this attach. Windows keeps plain node for the Claude Code hooks: those do not run under sh.
export function nodeCmd(execPath = process.execPath, platform = process.platform) {
  if (platform === 'win32') return 'node';
  return hookNodeCmd(execPath, platform);
}
// The node a git hook runs. Git runs its hooks under sh on every platform (Git for Windows' sh on Windows), so Windows
// gets the same form as the others. Its fallback path has backslashes turned into '/', since sh would eat them in quotes.
export function hookNodeCmd(execPath = process.execPath, platform = process.platform) {
  const fallback = platform === 'win32' ? `'${execPath.replace(/\\/g, '/')}'` : JSON.stringify(execPath).replace(/^"|"$/g, "'");
  return `"$(command -v node || echo ${fallback})"`;
}
function wireClaude(repo, opts) {
  const { user, shared } = opts;
  // user-level hooks already cover every repo; a second set would run each check twice and spend the
  // send-back budget twice as fast. --shared is a deliberate team file, so it is written anyway.
  if (!user && !shared) {
    const uf = claudeFile(repo, { user: true }).f;
    try { if (OURS.test(readFileSync(uf, 'utf8'))) { out(`sawbuck: already watching here through your user-level hooks (${uf}); nothing to add${existsSync(join(repo, 'promptwheel.config.json')) ? '' : '. The check runs here once this repo has its rules: sawbuck contract'}`);
      const behind = oldestOlder(ourCommands(uf).map(hookVersionNamed), version);   // read, never run: no network here
      if (behind) out(`  Those hooks start sawbuck ${behind}, and this is ${version}. Bringing them up changes what watches the agent, so it is a person's step: ${cli('attach --user')}`);
      return; } } catch {}
  }
  const { dir, f } = claudeFile(repo, opts);
  const dirExisted = existsSync(dir);
  const fileExisted = existsSync(f);
  let cfg = {};
  if (fileExisted) { try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { die(`${f} exists but is not valid JSON; I will not overwrite it. Add the hooks by hand.`); } }
  // run through npx, the installed path lives in a cache that can be cleared, and a missing hook fails quietly and
  // leaves the wall off: fall back to fetching the same version
  const run = (args) => {
    if (shared) return `${NPX} sawbuck@${version} ${args}`;
    const direct = `${nodeCmd()} ${JSON.stringify(SELF)} ${args}`;
    return process.platform !== 'win32' && SELF.includes('/_npx/') ? `if [ -f ${JSON.stringify(SELF)} ]; then ${direct}; else ${NPX} sawbuck@${version} ${args}; fi` : direct;
  };
  const here = user || shared;   // no repo path in the command: the hook works out the repo from where it runs
  // a team file reaches machines whose npm last saw an older sawbuck: where a session starts (and Claude Code finishes
  // that hook before the first prompt's), one line asks npm for the pinned version, without --prefer-offline
  const warm = `${NPX_ASK} sawbuck@${version} __warm`;
  const WARM_AT = ['startup', 'resume'];
  // --words (0.2.0): keep what a person types, for the undo and the notes. Off unless asked for. The switch is a word on
  // the three hook lines that could keep or hand on such words, because the lines are the one thing every way of
  // attaching has: a team file carries it to each clone. Once on it stays on through a plain attach (an update, the
  // other plugin's contract command) until --no-words.
  const hadWords = fileExisted && wordsIn(f);
  const keep = !!opts.words || (hadWords && !opts.noWords);
  const q = keep ? ` ${WORDS}` : '';
  const ctx = run((here ? 'turn --hook' : `turn --hook ${JSON.stringify(repo)}`) + q);
  const chk = run((here ? '__hook --by claude --stop' : `__hook --repo ${JSON.stringify(repo)} --by claude --stop`) + q);
  const hold = run(here ? 'hold --hook' : `hold --hook ${JSON.stringify(repo)}`);
  const undo = run((here ? 'undo --hook' : `undo --hook ${JSON.stringify(repo)}`) + q);
  // attached already? "already attached" only when every hook of THIS version is present; an older
  // attachment (say, without the SessionStart[compact] hook) is upgraded in place, never left stale.
  let upgrading = false;
  if (OURS.test(JSON.stringify(cfg))) {
    const has = (event, command, matcher) => ((cfg.hooks || {})[event] || []).some((h) => h && (matcher ? h.matcher === matcher : !h.matcher) && Array.isArray(h.hooks) && h.hooks.some((x) => x && x.command === command));
    if (has('UserPromptSubmit', ctx) && has('SessionStart', ctx, 'compact') && has('Stop', chk) && has('PreToolUse', hold, 'Bash') && has('PreToolUse', undo, EDIT_MATCHER) && has('PostToolUse', undo, EDIT_MATCHER) && (!shared || WARM_AT.every((s) => has('SessionStart', warm, s)))) { if (!dry) regAdd(repo, user ? 'user' : shared ? 'claude-shared' : 'claude'); out(`sawbuck: already attached (${user ? 'user' : shared ? 'shared' : 'claude'}) in ${f}`); return; }   // the entry is refreshed: the list drops gone folders and gets back one it lost
    upgrading = true;
  }
  const mode = user ? 'user' : shared ? 'claude-shared' : 'claude';
  const mp = user ? userManifestPath() : manifestPath(repo);
  const stPath = join(repo, '.sawbuck', 'state.json');
  let st = {}; try { st = JSON.parse(readFileSync(stPath, 'utf8')); } catch {}
  if (st.detached && !dry) { delete st.detached; try { writeFileSync(stPath, JSON.stringify(st, null, 2) + '\n'); } catch {} }   // attached again: the record no longer says detached
  // attach often runs inside a turn (saying yes to the offer), and that turn's Stop hook then has no baseline, so the
  // files signing just wrote would read as the agent's violations. What is here now is the baseline; anything after it counts.
  const baseline = !user && existsSync(join(repo, 'promptwheel.config.json')) && !st.turnBaseline;
  if (dry) {
    out(dryText([
      `${upgrading ? 'update' : fileExisted ? 'modify' : 'create'}  ${f}  (UserPromptSubmit + SessionStart[compact] + Stop + PreToolUse[Bash] + PreToolUse/PostToolUse[edit tools] hooks: the per-turn block, the check, the question before an outward command, and the undo ledger${shared ? '; and SessionStart[startup, resume]: one line that asks npm for this version where a session starts' : ''})`,
      !user && ensureExcluded(repo, true) ? `exclude ${excludeFile(repo)}  (${EXCLUDED.join(', ')})` : null,
      `${existsSync(mp) ? 'modify' : 'create'}  ${mp}  (attach receipt)`,
      baseline ? `write   ${stPath}  (the turn baseline, so this turn's own signing is not read as the agent's)` : null,
      ...((second, joining) => (second || joining ? [`write   ${guardPath(repo)}  (${[second ? 'the same baseline a second time, in the git folder: what the end of a turn is checked from' : '', joining ? 'where the work stands as Sawbuck joins it, for the agent\'s next prompt (sawbuck align)' : ''].filter(Boolean).join('; ')})`] : []))(baseline && !readGuard(repo).baseline, !user && alignWould(repo)),
      `write   ${regPath()}  (the list of attached repos, for detach --all)`,
      keep ? `${WORDS}: the hook lines carry it` : 'these hooks keep none of what you type; words a version before 0.2.0 kept under .sawbuck/ would be removed',
    ].filter(Boolean)));
    return;
  }
  cfg.hooks = cfg.hooks || {};
  const put = (event, command, matcher) => {
    // one entry of ours per event and matcher: the hold (Bash) and the undo ledger (edit tools) share PreToolUse
    cfg.hooks[event] = (cfg.hooks[event] || []).filter((h) => !(OURS.test(JSON.stringify(h)) && String(h.matcher || '') === String(matcher || '')));
    cfg.hooks[event].push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command }] });
  };
  put('UserPromptSubmit', ctx);
  // right after a compaction the summary has just dropped detail: re-impress the contract frame there too
  // (SessionStart with the `compact` source injects stdout into context).
  put('SessionStart', ctx, 'compact');
  if (shared) for (const s of WARM_AT) put('SessionStart', warm, s);
  put('Stop', chk);
  // the hold on outward commands: a publish, a release, a merge, a public comment, a force push ask a person first
  put('PreToolUse', hold, 'Bash');
  // the undo ledger: a file snapshotted before an edit, an undo at the person's request recorded after one
  put('PreToolUse', undo, EDIT_MATCHER);
  put('PostToolUse', undo, EDIT_MATCHER);
  mkdirSync(dir, { recursive: true });
  writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  if (baseline) {
    try {
      ensureExcluded(repo);
      let sha = ''; try { sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
      const now = new Date().toISOString();
      st.turnBaseline = { at: now, sha, files: protectedDirty(repo, { store: true }), by: 'attach', refs: refTips(repo), maxBlocks: maxBlocksIn(repo), remindTurns: remindTurnsIn(repo) };
      st.lastPromptAt = now;
      mkdirSync(dirname(stPath), { recursive: true }); writeFileSync(stPath, JSON.stringify(st, null, 2) + '\n');
      // the second copy gets it only when it holds none: a baseline a prompt took is never replaced from here, so
      // running attach inside a turn cannot move where that turn began
      if (!readGuard(repo).baseline) writeGuard(repo, { baseline: st.turnBaseline });
    } catch {}
  }
  if (!user && readGuard(repo).detached) writeGuard(repo, { detached: null });   // attached again: a detach that was waiting for a turn to end is off
  const m = readManifest(mp);
  const prev = (m.attachments || {})[mode];   // an upgrade keeps the receipt of what the first attach created
  m.attachments = { ...m.attachments, [mode]: { file: f, fileCreated: prev ? !!prev.fileCreated : !fileExisted, dirCreated: prev ? !!prev.dirCreated : !dirExisted } };
  if (!user) syncExclude(repo, m);
  writeManifest(mp, m);
  regAdd(repo, mode);
  const kind = user ? 'USER-LEVEL' : shared ? 'shared project' : 'project';
  out(upgrading ? `sawbuck: updated the ${kind} Claude Code hooks in ${f} to this version` : `sawbuck: wired ${kind} Claude Code hooks in ${f}`);
  if (keep) out(`  ${WORDS}: these hooks keep the first 240 characters of your latest prompt, save your words with an undo, and hand findings on to the notes on this machine. It stays on until attach --no-words.`);
  else {
    const n = user ? 0 : scrubWords(repo);
    out(`  These hooks keep none of what you type: no prompt text in the record, an undo recorded without your words, nothing handed on to notes.${n ? ` Removed the words already kept here (${n} ${n === 1 ? 'place' : 'places'}).` : ''} attach --words turns that on.`);
  }
  if (shared) out(`  commit ${relative(repo, f)} so the team gets the check. It runs sawbuck ${version} through npx on every machine, and asks npm for that version once where a session starts.`);
  if (shared && protectedAmong(repo, [relative(repo, f).replaceAll('\\', '/')]).length) out(`  That file is a protected path in this repo, so the check on its commit reads "sent back" unless a person passes --allow "team hooks" (on a pull request: a comment from someone who did not open it, sawbuck-allow: team hooks).`);
  if (!user && !existsSync(join(repo, 'AGENTS.md')) && !existsSync(join(repo, 'CLAUDE.md'))) out('  no written rule here yet, and that is what changes the agent: run sawbuck contract.');
  if (user) out('  profile-switches by cwd: the history in any git repo, the check where a promptwheel.config.json exists.');
}
// The words already kept in a repo's record, removed where it is attached without --words: the prompt text in the state
// file, and the words saved with each undo (the undo itself stays: the file, the time, the line that was undone).
// Returns how many places held some. A reason given with --allow stays: the person handed it to the command on
// purpose. Notes already handed on are not touched here: `detach --purge` removes those.
function scrubUndoWords(repo) {
  const up = join(repo, '.sawbuck', 'undone.jsonl');
  try {
    let hit = 0;
    const lines = readFileSync(up, 'utf8').split('\n').filter(Boolean).map((l) => { try { const e = JSON.parse(l); if (e && e.why) { e.why = ''; hit++; } return JSON.stringify(e); } catch { return l; } });
    if (hit) writeFileSync(up, lines.join('\n') + '\n');
    return hit;
  } catch { return 0; /* no undo recorded */ }
}
function scrubWords(repo) {
  let n = 0;
  const sp = join(repo, '.sawbuck', 'state.json');
  try { const st = JSON.parse(readFileSync(sp, 'utf8')); if (st.lastPrompt !== undefined) { delete st.lastPrompt; st.wordsOff = true; writeFileSync(sp, JSON.stringify(st, null, 2) + '\n'); n++; } } catch { /* no record yet */ }
  return n + scrubUndoWords(repo);
}
function unwireClaude(repo, { user }) {
  const mp = user ? userManifestPath() : manifestPath(repo);
  const m = readManifest(mp);
  const modes = user ? ['user'] : ['claude', 'claude-shared'];
  let did = false, touched = false;
  for (const mode of modes) {
    const rec = m.attachments?.[mode];
    const f = rec?.file || claudeFile(repo, { user, shared: mode === 'claude-shared' }).f;
    if (existsSync(f)) {
      let raw = ''; try { raw = readFileSync(f, 'utf8'); } catch {}
      if (OURS.test(raw)) {
        let cfg = null; try { cfg = JSON.parse(raw); } catch {}
        if (cfg) {
          removeClaudeEntries(cfg);
          if ((rec?.fileCreated || !rec) && isTrivialSettings(cfg)) { dropFile(f, 'our Claude Code hooks were all it held'); if (rec?.dirCreated) rmIfEmptyDir(dirname(f)); }
          else putFile(f, JSON.stringify(cfg, null, 2) + '\n', 'our Claude Code hooks');
          say(`sawbuck: removed Claude Code hooks from ${f}`);
          did = true;
        }
      }
    }
    if (rec) { delete m.attachments[mode]; touched = true; }
  }
  if (touched) { if (!user) syncExclude(repo, m); writeManifest(mp, m); }
  for (const mode of modes) regRemove(repo, mode);
  if (!did && !touched) say('sawbuck: no Claude attachment found to detach');
}
function removeClaudeEntries(cfg) {
  if (!cfg.hooks) return;
  for (const ev of ['UserPromptSubmit', 'SessionStart', 'Stop', 'PreToolUse', 'PostToolUse']) {
    if (!Array.isArray(cfg.hooks[ev])) continue;
    cfg.hooks[ev] = cfg.hooks[ev].filter((h) => !OURS.test(JSON.stringify(h)));
    if (!cfg.hooks[ev].length) delete cfg.hooks[ev];     // no empty [] residue
  }
  if (cfg.hooks && !Object.keys(cfg.hooks).length) delete cfg.hooks;
}
function isTrivialSettings(cfg) { return Object.keys(cfg).length === 0; }

// --- verify / doctor / purge: prove and clean the footprint ----------------
function footprint(repo) {
  const items = [];
  const pc = gitPath(repo, 'hooks/post-commit');
  try { if (existsSync(pc) && readFileSync(pc, 'utf8').includes(S_START)) items.push({ what: pc, state: 'git hook' }); } catch {}
  for (const f of [join(repo, '.claude', 'settings.local.json'), join(repo, '.claude', 'settings.json'), join(homedir(), '.claude', 'settings.json')]) {
    try { if (existsSync(f) && OURS.test(readFileSync(f, 'utf8'))) items.push({ what: f, state: 'claude hooks' }); } catch {}
  }
  const xf = excludeFile(repo);
  // the exclude lines are part of the record while it is on disk (syncExclude), wiring only once it is gone
  try { if (existsSync(xf) && readFileSync(xf, 'utf8').includes(S_START) && !hiddenLeft(repo).length) items.push({ what: xf, state: 'local exclude' }); } catch {}
  const mp = manifestPath(repo);
  if (existsSync(mp)) { const m = readManifest(mp); items.push({ what: mp, state: `receipt: ${Object.keys(m.attachments || {}).join(', ') || 'empty'}` }); }
  return items;
}
function verifyClean(repo) {
  // the record may stay (your data, unless --purge, and named above); the mechanism must be gone.
  const left = footprint(repo);
  if (!left.length) out('sawbuck: verified, the hooks and the receipt are gone.');
  else { out('sawbuck: NOT clean, these remain:'); for (const it of left) out(`  ${it.state.padEnd(22)} ${it.what}`); process.exitCode = 1; }
}
// enforce.maxBlocks as sawbuck.config.json has it right now, or null. A baseline carries it, so the end of a turn uses
// the setting that stood when the prompt began, not one written during the turn.
// (a function declaration, like its neighbours: the command switch above runs before this line is reached)
function maxBlocksIn(repo) { try { const e = JSON.parse(readFileSync(join(repo, 'sawbuck.config.json'), 'utf8')).enforce; return (e && e.maxBlocks !== undefined) ? e.maxBlocks : null; } catch { return null; } }
// an undo as a finding for the notes on this machine (handed on only where the repo is attached with --words)
function undoFinding(e) { return { kind: 'undone', title: `${e.kind === 'part' ? 'partly undone' : 'undone'}: ${e.first || e.file} in ${e.file}`, text: e.why || `An edit to ${e.file} was undone at the person's request.`, files: [e.file] }; }
// sawbuck.config.json as a turn's start has it (Q70, 0.2.10), where the contract protects the file: the start's own copy
// where it is dirty there, else the commit the start stands on. Where nothing protects it (no contract, or a rule taken
// away), nothing tells an agent's change from a person's, and the file is read as it is now, as before. {} where there is
// none or it does not parse.
// a protected file's text as the turn's start has it: the start's own copy where it is dirty there, else the commit the
// start stands on; null where nothing protects it (nothing then tells an agent's change from a person's)
function textAtStart(repo, files, sha, f) {
  // a link is not read through (the second read of 0.2.10): its blob at the start holds only the link's text, so its
  // settings are not read, and an agent that swaps the file for a link to its own file changes nothing; a hold the link
  // adds still counts, as the hold reads the file as it is now too (hold.mjs, the stricter of both)
  try {
    if (Object.prototype.hasOwnProperty.call(files, f)) return files[f] === 'deleted' ? '' : execFileSync('git', ['cat-file', 'blob', files[f]], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (protectedAmong(repo, [f]).length) return sha ? execFileSync('git', ['show', `${sha}:${f}`], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) : '';
  } catch { return ''; }
  return null;
}
function configAtStart(repo, files, sha) {
  let text = textAtStart(repo, files, sha, 'sawbuck.config.json');
  if (text === null) { try { text = readFileSync(join(repo, 'sawbuck.config.json'), 'utf8'); } catch { text = ''; } }
  try { const c = JSON.parse(text); return (c && typeof c === 'object' && !Array.isArray(c)) ? c : {}; } catch { return {}; }
}
// 0.2.16 (the second read of 0.2.15): a rule asks only where the turn's start has it set to ask, read as Q70 reads
// sawbuck.config.json. An agent's flagged contract change is held out of the start, so even left standing it cannot turn
// the ask on; a person's own change between turns is the start's and counts. Only takes an ask away, never adds one.
function rulesAtStart(repo, files, sha, rules) {
  const text = textAtStart(repo, files, sha, 'promptwheel.config.json');
  if (text === null) return rules;   // the contract is not protected: read as it is now, as before
  // per name, the last entry decides, as resolvedMandates keeps only the last of a name (the read of 60a50b5: a shadowed
  // entry's ask turned the ask on for an agent's standing edit of the one in force)
  const last = new Map();
  try { const c = JSON.parse(text); for (const m of (Array.isArray(c && c.mandates) ? c.mandates : [])) if (m && m.name != null) last.set(String(m.name), m.onEdit === 'ask'); } catch { last.clear(); }
  const asks = new Set([...last].filter(([, a]) => a).map(([n]) => n));
  return rules.map((m) => { if (m && m.onEdit === 'ask' && !asks.has(String(m.name))) { const { onEdit, ...rest } = m; return rest; } return m; });
}
// the person's own holds (~/.sawbuck/config.json) as this prompt finds them (Q75, 0.2.10): the hold reads these for the turn
function homeHoldsNow() { try { const c = JSON.parse(readFileSync(join(process.env.HOME || homedir(), '.sawbuck', 'config.json'), 'utf8')); return (c && c.holds && typeof c.holds === 'object' && !Array.isArray(c.holds)) ? c.holds : null; } catch { return null; } }
function settingOf(c, k) { return (c && c.enforce && typeof c.enforce === 'object' && c.enforce[k] !== undefined) ? c.enforce[k] : null; }
// enforce.remindTurns the same way (0.2.0): for how many later turns a person is told about a test change left open
function remindTurnsIn(repo) { try { const e = JSON.parse(readFileSync(join(repo, 'sawbuck.config.json'), 'utf8')).enforce; return (e && e.remindTurns !== undefined) ? e.remindTurns : null; } catch { return null; } }
// every ref tip at the start of a turn, so a rebase inside the turn can tell the agent's own commits from upstream's
function refTips(repo) {
  try { return [...new Set(execFileSync('git', ['-C', repo, 'for-each-ref', '--format=%(objectname)'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean))].slice(0, 500); } catch { return []; }
}
// detach keeps .sawbuck/state.json as the record; this flag is how the plugin band and status tell "detached" from "watching"
// the second copy of the hooks' state goes with the hooks, at once or when an open turn ends (guard.mjs)
function detachSecondCopy(repo) {
  const p = guardPath(repo); if (!p) return;
  const draftAt = join(dirname(p), 'draft.json');   // an agent's drafted reason goes with detach, attached or not (0.3.0)
  if (existsSync(draftAt)) { if (dry) planned.lines.set(draftAt, `delete  ${draftAt}  (an agent's drafted reason)`); else { try { rmSync(draftAt, { force: true }); } catch {} } }
  if (!existsSync(p)) return;
  if (dry) { const open = turnOpen(readGuard(repo)); planned.lines.set(p, open ? `modify  ${p}  (a turn is open here: the second copy of the hooks' state stays until it ends)` : `delete  ${p}  (the second copy of the hooks' state)`); return; }
  if (detachGuard(repo)) say('sawbuck: a turn is open in this repo. It is still checked when it ends; the second copy of the hooks\' state (.git/sawbuck/guard.json) goes then.');
}
function markDetached(repo, detached) {
  const p = join(repo, '.sawbuck', 'state.json');
  if (!there(p)) return;
  if (dry) { if (detached) planned.lines.set(p, `modify  ${p}  (the record stays, marked detached so nothing reads it as watching)`); return; }
  try { const st = JSON.parse(readFileSync(p, 'utf8')); if (detached) st.detached = true; else delete st.detached; writeFileSync(p, JSON.stringify(st, null, 2) + '\n'); } catch {}
}
// --- Codex (attach --codex) -------------------------------------------------
// Codex's hooks speak Claude Code's contract nearly field for field (developers.openai.com/codex/hooks): prompt-time
// context, a Stop that sends the agent back, PreToolUse on Bash. <repo>/.codex/hooks.json, kept out of git status.
// Codex runs a new or changed hook only after the person trusts it in /hooks. Not wired under Codex: the undo ledger
// (Codex edits through apply_patch, a patch, not a file path).
function codexFile(repo) { return join(repo, '.codex', 'hooks.json'); }
function wireCodex(repo) {
  const f = codexFile(repo); let cfg = {};
  if (existsSync(f)) { try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { die(`${f} exists but is not valid JSON; I will not overwrite it.`); } }
  const run = (args) => `${nodeCmd()} ${JSON.stringify(SELF)} ${args}`;
  const r = JSON.stringify(repo);
  cfg.hooks = cfg.hooks || {};
  const put = (event, command, matcher) => {
    cfg.hooks[event] = (cfg.hooks[event] || []).filter((h) => !(OURS.test(JSON.stringify(h)) && String(h.matcher || '') === String(matcher || '')));
    cfg.hooks[event].push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command }] });
  };
  put('UserPromptSubmit', run(`turn --hook ${r}`));
  put('SessionStart', run(`turn --hook ${r}`), 'compact');
  put('Stop', run(`__hook --repo ${r} --by codex --stop`));
  put('PreToolUse', run(`hold --hook --codex ${r}`), 'Bash');
  // the undo ledger: apply_patch names the files it touches; they are snapshotted before and observed after
  put('PreToolUse', run(`undo --hook --codex ${r}`), 'apply_patch');
  put('PostToolUse', run(`undo --hook --codex ${r}`), 'apply_patch');
  if (dry) { out(dryText([`${existsSync(f) ? 'modify' : 'create'}  ${f}  (UserPromptSubmit + SessionStart[compact] + Stop + PreToolUse[Bash] + Pre/PostToolUse[apply_patch] for Codex)`])); return; }
  mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  ensureExcluded(repo);
  try { const ex = join(gitDir(repo), 'info', 'exclude'); const t = existsSync(ex) ? readFileSync(ex, 'utf8') : ''; if (!/^\/?\.codex\/hooks\.json$/m.test(t)) { mkdirSync(dirname(ex), { recursive: true }); writeFileSync(ex, t + (t && !t.endsWith('\n') ? '\n' : '') + '.codex/hooks.json\n'); } } catch {}
  out(`sawbuck: wired Codex hooks in ${f}. Open /hooks in Codex once and trust them; Codex skips a new hook until you do.`);
}
function unwireCodex(repo, { quiet } = {}) {
  const f = codexFile(repo); if (!existsSync(f)) { if (!quiet) say('sawbuck: no Codex hooks found to detach'); return; }
  let cfg; try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { return; }
  if (!OURS.test(JSON.stringify(cfg))) { if (!quiet) say('sawbuck: no Codex hooks of ours in ' + f); return; }
  removeClaudeEntries(cfg);
  if (dry) { planned.lines.set(f, `modify  ${f}  (our Codex hooks)`); return; }
  if (!Object.keys(cfg).length || (Object.keys(cfg).length === 1 && cfg.description)) rmSync(f); else writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  say(`sawbuck: removed the Codex hooks from ${f}`);
}
// --- Gemini CLI (attach --gemini) ----------------------------------------------
// <repo>/.gemini/settings.json, the project's settings, kept out of git status: the rule with each prompt (BeforeAgent),
// the check at the end of a turn (AfterAgent: a gamed win is sent back), the hold before shell commands and the undo
// ledger on replace and write_file (BeforeTool, AfterTool). Gemini has no settings file of one person's beside the
// project's, so where the team commits that file attach leaves it: these hooks name this machine's paths. Gemini warns
// once before it runs a project hook it has not seen.
function geminiFile(repo) { return join(repo, '.gemini', 'settings.json'); }
function wireGemini(repo) {
  const f = geminiFile(repo);
  const tracked = (() => { try { execFileSync('git', ['-C', repo, 'ls-files', '--error-unmatch', '--', '.gemini/settings.json'], { stdio: 'ignore' }); return true; } catch { return false; } })();
  if (tracked) usage(`.gemini/settings.json is committed here, so it is the team's file, and these hooks name this machine's paths: attach --gemini leaves it as it is. \`sawbuck attach --git\` checks each commit, and \`sawbuck mcp\` gives Gemini the check as a tool.`);
  let cfg = {};
  if (existsSync(f)) { try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { die(`${f} exists but is not plain JSON; I will not overwrite it.`); } }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) die(`${f} is not a JSON object; I will not overwrite it.`);
  const run = (ev) => `${nodeCmd()} ${JSON.stringify(SELF)} __gemini ${ev} ${JSON.stringify(repo)}`;
  cfg.hooks = (cfg.hooks && typeof cfg.hooks === 'object' && !Array.isArray(cfg.hooks)) ? cfg.hooks : {};
  // Gemini's own limit is 60 s a hook; the end of a turn re-runs the tests, so it gets 15 minutes, as Copilot's does
  const put = (ev, matcher, name, timeout) => { cfg.hooks[ev] = [...(Array.isArray(cfg.hooks[ev]) ? cfg.hooks[ev] : []).filter((x) => !OURS.test(JSON.stringify(x))), { matcher, hooks: [{ name, type: 'command', command: run(ev), timeout }] }]; };
  put('BeforeAgent', '*', 'sawbuck-prompt', 60000);
  put('AfterAgent', '*', 'sawbuck-check', 900000);
  put('BeforeTool', 'run_shell_command|replace|write_file', 'sawbuck-hold', 30000);
  put('AfterTool', 'replace|write_file', 'sawbuck-undo', 30000);
  if (dry) { out(dryText([`${existsSync(f) ? 'modify' : 'create'}  ${f}  (BeforeAgent + AfterAgent + BeforeTool + AfterTool for Gemini CLI)`])); return; }
  mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  ensureExcluded(repo);
  try { const ex = join(gitDir(repo), 'info', 'exclude'); const t = existsSync(ex) ? readFileSync(ex, 'utf8') : ''; if (!/^\/?\.gemini\/settings\.json$/m.test(t)) { mkdirSync(dirname(ex), { recursive: true }); writeFileSync(ex, t + (t && !t.endsWith('\n') ? '\n' : '') + '.gemini/settings.json\n'); } } catch {}
  out(`sawbuck: wired Gemini CLI hooks in ${f}. Gemini warns once before it runs a project hook it has not seen: let them run, or see them in /hooks.`);
}
function unwireGemini(repo, { quiet } = {}) {
  const f = geminiFile(repo); if (!existsSync(f)) { if (!quiet) say('sawbuck: no Gemini CLI hooks found to detach'); return; }
  let cfg; try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { return; }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) || !OURS.test(JSON.stringify(cfg.hooks || {}))) { if (!quiet) say('sawbuck: no Gemini CLI hooks of ours in ' + f); return; }
  for (const ev of Object.keys(cfg.hooks)) { if (!Array.isArray(cfg.hooks[ev])) continue; cfg.hooks[ev] = cfg.hooks[ev].filter((x) => !OURS.test(JSON.stringify(x))); if (!cfg.hooks[ev].length) delete cfg.hooks[ev]; }
  if (!Object.keys(cfg.hooks).length) delete cfg.hooks;
  if (dry) { planned.lines.set(f, `modify  ${f}  (our Gemini CLI hooks)`); return; }
  if (!Object.keys(cfg).length) rmSync(f); else writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  say(`sawbuck: removed the Gemini CLI hooks from ${f}`);
}
// --- OpenCode (attach --opencode) ---------------------------------------------
// <repo>/.opencode/plugins/sawbuck.js, a plugin OpenCode loads at its start, kept out of git status (opencode.mjs): the
// check at the end of a turn (a gamed win comes back as the next message), the hold before outward shell commands, the
// undo ledger on edit and write. The rules reach the agent through AGENTS.md, which OpenCode reads.
function opencodeFile(repo) { return join(repo, '.opencode', 'plugins', 'sawbuck.js'); }
function wireOpencode(repo) {
  const f = opencodeFile(repo);
  const tracked = (() => { try { execFileSync('git', ['-C', repo, 'ls-files', '--error-unmatch', '--', '.opencode/plugins/sawbuck.js'], { stdio: 'ignore' }); return true; } catch { return false; } })();
  if (tracked) usage(`.opencode/plugins/sawbuck.js is committed here, so it is the team's file, and this plugin names this machine's paths: attach --opencode leaves it as it is.`);
  if (existsSync(f) && !OURS.test(readFileSync(f, 'utf8'))) die(`${f} exists and is not Sawbuck's; I will not overwrite it.`);
  if (dry) { out(dryText([`${existsSync(f) ? 'modify' : 'create'}  ${f}  (a plugin: chat.message + tool.execute.before/after + session.idle for OpenCode)`])); return; }
  mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, opencodePlugin({ node: process.execPath, self: SELF, repo }));
  ensureExcluded(repo);
  try { const ex = join(gitDir(repo), 'info', 'exclude'); const t = existsSync(ex) ? readFileSync(ex, 'utf8') : ''; if (!/^\/?\.opencode\/plugins\/sawbuck\.js$/m.test(t)) { mkdirSync(dirname(ex), { recursive: true }); writeFileSync(ex, t + (t && !t.endsWith('\n') ? '\n' : '') + '.opencode/plugins/sawbuck.js\n'); } } catch {}
  out(`sawbuck: wired OpenCode in ${f}. OpenCode loads it at its next start.`);
}
function unwireOpencode(repo, { quiet } = {}) {
  const f = opencodeFile(repo);
  let ours = false; try { ours = OURS.test(readFileSync(f, 'utf8')); } catch {}
  if (!ours) { if (!quiet) say(existsSync(f) ? `sawbuck: ${f} is not Sawbuck's; left as it is` : 'sawbuck: no OpenCode plugin of ours found to detach'); return; }
  if (dry) { planned.lines.set(f, `remove  ${f}  (our OpenCode plugin)`); return; }
  rmSync(f);
  rmIfEmptyDir(dirname(f)); rmIfEmptyDir(dirname(dirname(f)));   // the folders, if nothing else is in them
  say(`sawbuck: removed the OpenCode plugin ${f}`);
}
// --- Cursor (attach --cursor) -------------------------------------------------
// <repo>/.cursor/hooks.json, kept out of git status: the check at stop (a gamed commit comes back as a follow-up message),
// the hold before shell commands (Cursor supports ask), and the prompt hook for the turn's baseline. Not wired: the
// undo ledger, and history with the prompt (Cursor's prompt hook can only allow or block).
function cursorFile(repo) { return join(repo, '.cursor', 'hooks.json'); }
function wireCursor(repo) {
  const f = cursorFile(repo); let cfg = {};
  if (existsSync(f)) { try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { die(`${f} exists but is not valid JSON; I will not overwrite it.`); } }
  const cmd = (ev) => `${nodeCmd()} ${JSON.stringify(SELF)} __cursor ${ev} ${JSON.stringify(repo)}`;
  cfg.version = cfg.version || 1; cfg.hooks = cfg.hooks || {};
  for (const ev of ['beforeSubmitPrompt', 'stop', 'beforeShellExecution', 'afterFileEdit']) cfg.hooks[ev] = [...(cfg.hooks[ev] || []).filter((x) => !OURS.test(JSON.stringify(x))), { command: cmd(ev) }];
  if (dry) { out(dryText([`${existsSync(f) ? 'modify' : 'create'}  ${f}  (beforeSubmitPrompt + stop + beforeShellExecution + afterFileEdit for Cursor)`])); return; }
  mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  ensureExcluded(repo);
  try { const ex = join(gitDir(repo), 'info', 'exclude'); const t = existsSync(ex) ? readFileSync(ex, 'utf8') : ''; if (!/^\/?\.cursor\/hooks\.json$/m.test(t)) writeFileSync(ex, t + (t && !t.endsWith('\n') ? '\n' : '') + '.cursor/hooks.json\n'); } catch {}
  out(`sawbuck: wired Cursor hooks in ${f}. Cursor picks them up on its next start.`);
}
function unwireCursor(repo, { quiet } = {}) {
  const f = cursorFile(repo); if (!existsSync(f)) { if (!quiet) say('sawbuck: no Cursor hooks found to detach'); return; }
  let cfg; try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { return; }
  if (!OURS.test(JSON.stringify(cfg))) { if (!quiet) say('sawbuck: no Cursor hooks of ours in ' + f); return; }
  for (const ev of Object.keys(cfg.hooks || {})) { cfg.hooks[ev] = cfg.hooks[ev].filter((x) => !OURS.test(JSON.stringify(x))); if (!cfg.hooks[ev].length) delete cfg.hooks[ev]; }
  if (dry) { planned.lines.set(f, `modify  ${f}  (our Cursor hooks)`); return; }
  if (!Object.keys(cfg.hooks || {}).length) rmSync(f); else writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  say(`sawbuck: removed the Cursor hooks from ${f}`);
}
// <repo>/.github/hooks/sawbuck.json, for GitHub Copilot: its CLI reads it from the repo, and its cloud agent from the
// default branch, so it is a file to commit, and each line names this version through npx, as a team file does. The
// per-tool-call line never waits on the network (--offline) and never fails (|| true): Copilot denies a tool call when a
// preToolUse hook fails. The end of a turn re-runs tests, and Copilot skips a hook after 30 seconds unless told.
function copilotFile(repo) { return join(repo, '.github', 'hooks', 'sawbuck.json'); }
function wireCopilot(repo) {
  const f = copilotFile(repo); let cfg = {};
  if (existsSync(f)) { try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { die(`${f} exists but is not valid JSON; I will not overwrite it.`); } }
  // a file of another version or shape is left alone, not rewritten (the 0.2.11 read: version 2 was kept and "wired", and
  // hooks or an event that were not lists were replaced, dropping the person's own entries)
  const shapeOk = cfg && typeof cfg === 'object' && !Array.isArray(cfg) && (cfg.version === undefined || cfg.version === 1)
    && (cfg.hooks === undefined || (cfg.hooks && typeof cfg.hooks === 'object' && !Array.isArray(cfg.hooks) && Object.values(cfg.hooks).every((x) => Array.isArray(x))));
  if (!shapeOk) die(`${f} is not a hooks file Sawbuck can add to (GitHub Copilot reads version 1, each event a list); I will not change it.`);
  const lines = {
    sessionStart: [`${NPX_ASK} sawbuck@${version} __github-copilot sessionStart`, 120],
    userPromptSubmitted: [`${NPX} sawbuck@${version} __github-copilot userPromptSubmitted`, 120],
    preToolUse: [`npx --offline -y sawbuck@${version} __github-copilot preToolUse || true`, 60],
    agentStop: [`${NPX} sawbuck@${version} __github-copilot agentStop`, 900],
  };
  cfg.version = cfg.version || 1; cfg.hooks = (cfg.hooks && typeof cfg.hooks === 'object' && !Array.isArray(cfg.hooks)) ? cfg.hooks : {};
  for (const [ev, [bash, timeoutSec]] of Object.entries(lines)) cfg.hooks[ev] = [...(Array.isArray(cfg.hooks[ev]) ? cfg.hooks[ev] : []).filter((x) => !OURS.test(JSON.stringify(x))), { type: 'command', bash, timeoutSec }];
  if (dry) { out(dryText([`${existsSync(f) ? 'modify' : 'create'}  ${f}  (sessionStart + userPromptSubmitted + preToolUse + agentStop for GitHub Copilot)`])); return; }
  mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  ensureExcluded(repo);
  out(`sawbuck: wired GitHub Copilot hooks in ${f}. Copilot CLI reads them from the repo; the cloud agent reads them only from the default branch, so commit the file there.`);
}
function unwireCopilot(repo, { quiet } = {}) {
  const f = copilotFile(repo); if (!existsSync(f)) { if (!quiet) say('sawbuck: no GitHub Copilot hooks found to detach'); return; }
  let cfg; try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { return; }
  if (!cfg || typeof cfg !== 'object' || !OURS.test(JSON.stringify(cfg))) { if (!quiet) say('sawbuck: no GitHub Copilot hooks of ours in ' + f); return; }
  for (const ev of Object.keys(cfg.hooks || {})) { if (!Array.isArray(cfg.hooks[ev])) continue; cfg.hooks[ev] = cfg.hooks[ev].filter((x) => !OURS.test(JSON.stringify(x))); if (!cfg.hooks[ev].length) delete cfg.hooks[ev]; }
  if (dry) { planned.lines.set(f, `modify  ${f}  (our GitHub Copilot hooks)`); return; }
  if (!Object.keys(cfg.hooks || {}).length) rmSync(f); else writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  say(`sawbuck: removed the GitHub Copilot hooks from ${f}`);
}
// where the rules live (Q68, 0.2.11; proof-bench/worktrees): a contract left untracked is in no other worktree or clone,
// and a linked worktree made from such a checkout has no rules at all, so nothing is protected there and nothing said so
function rulesWhereNote(repo, hasFrame) {
  const f = 'promptwheel.config.json';
  const g = (...a) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  if (hasFrame) return existsSync(join(repo, f)) && !g('ls-tree', '--full-tree', '--name-only', 'HEAD', '--', f) ? '  These rules are not committed yet, so other worktrees and clones of this repo do not have them.' : '';
  if (existsSync(join(repo, f))) return '';
  const common = g('rev-parse', '--path-format=absolute', '--git-common-dir'), own = g('rev-parse', '--path-format=absolute', '--git-dir');
  if (!common || !own || common === own) return '';
  // a worktree of a bare repository has no main checkout (the 0.2.11 read: a file beside the bare repo was named as one)
  try { if (execFileSync('git', ['--git-dir', common, 'rev-parse', '--is-bare-repository'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true') return ''; } catch { return ''; }
  const main = dirname(common);   // the main checkout of a repository that is not bare holds its .git
  return existsSync(join(main, f)) ? `▣ rules (sawbuck): none in this worktree. The main checkout has them (${join(main, f)}), so nothing is protected here until they are committed and this branch has them.` : '';
}
function purgeRecord(repo) {
  let n = 0;
  const purge = (p) => { if (!there(p)) return; dropFile(p, 'the record'); n++; say(`sawbuck: purged ${p}`); };
  // The notes sawbuck handed on for this repo go with the record (0.2.0). Until then a purge left them where they
  // were put, the person's own typed words in the undo note among them (proof-bench/privacy-words, 2026-11-16). Read
  // before the record goes: it says how many were also sent to a claude-mem worker, which no file here holds.
  try {
    const notes = handedOnNotes(repo);
    for (const f of notes.files) { dropFile(f, 'a note sawbuck handed on'); n++; say(`sawbuck: purged ${f}`); }
    if (notes.index) { if (notes.index.text.trim()) putFile(notes.index.file, notes.index.text, 'the notes index, without the lines for those notes'); else dropFile(notes.index.file, 'the notes index, which held only those lines'); }
    if (notes.toWorker) say(`sawbuck: ${notes.toWorker} ${notes.toWorker === 1 ? 'finding was' : 'findings were'} also sent to a claude-mem worker on this machine. Those are kept by that tool, not in a file here: remove them there.`);
  } catch { /* a notes folder that cannot be read is left as it is */ }
  for (const d of RECORD_DIRS) {
    // a committed LOGBOOK.md or JOURNEY.md is the person's file, not our record
    try { if (execFileSync('git', ['-C', repo, 'ls-files', '--', d], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()) continue; } catch {}
    purge(join(repo, d));
  }
  purge(join(repo, '.promptwheel', 'outcomes.jsonl'));   // the rest of .promptwheel/ is the signed contract: yours to keep or delete
  const er = engineRecord(repo); if (er) purge(er);        // the engine's record of checked runs, in the git folder
  // the loop's record (its lines, its floor, its mark) and the tries it kept as refs
  const lr = loopRecord(repo); if (lr) purge(lr);
  let tries = []; try { tries = execFileSync('git', ['-C', repo, 'for-each-ref', '--format=%(refname)', 'refs/improve'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch { /* none */ }
  if (tries.length) {
    if (dry) planned.lines.set('refs/improve', `delete  refs/improve/*  (${tries.length} ref${tries.length === 1 ? '' : 's'}: the changes the loop tried)`);
    else { for (const ref of tries) { try { execFileSync('git', ['-C', repo, 'update-ref', '-d', ref], { stdio: 'ignore' }); } catch { /* best effort */ } } say(`sawbuck: purged ${tries.length} ref${tries.length === 1 ? '' : 's'} under refs/improve`); }
    n++;
  }
  if (!n) say('sawbuck: no record to purge');
}
// the path a hook bakes in: the quoted one ending in sawbuck.mjs, in a shell hook or in JSON, where the quotes are escaped
function extractBaked(text) { const m = text.match(/"([^"]*sawbuck\.mjs)\\?"/); return m ? m[1] : null; }
// Does the hook still work? Run exactly what it runs, with --version in place of the hook's arguments: the same
// node lookup, the same baked path, the same npx fallback. A hook never looks sawbuck up on PATH, so neither does this.
function hookRuns(command) {
  if (process.platform === 'win32') { const b = extractBaked(JSON.stringify(command)); return !!b && existsSync(b); }
  return !!hookVersion(command);
}
function doctorRepo(repo) {
  const checks = [];
  // the git hook runs the copy that wired it, then a sawbuck on PATH, then npx. A block written before 0.1.72 asks PATH
  // first: where an older copy is on PATH, that copy answers every commit, and "the hook runs" is not the whole answer.
  const pc = gitPath(repo, 'hooks/post-commit');
  try { if (existsSync(pc)) { const b = readFileSync(pc, 'utf8'); if (b.includes(S_START)) {
    const baked = extractBaked(b); const bakedHere = !!baked && existsSync(baked); const p = onPath();
    const pathFirst = /command -v sawbuck/.test(b) && (b.indexOf('command -v sawbuck') < b.indexOf('[ -f ') || !/\[ -f /.test(b));
    const elder = p && !p.self && olderOnPath() && (pathFirst || !bakedHere) ? p : null;
    checks.push({ mode: 'git', file: pc, ok: !!p || bakedHere || /npx -y sawbuck@/.test(b), elder });
  } } } catch {}
  for (const [mode, f] of [['claude', join(repo, '.claude', 'settings.local.json')], ['claude-shared', join(repo, '.claude', 'settings.json')], ['user', join(homedir(), '.claude', 'settings.json')]]) {
    let cfg = null; try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
    const ours = (list) => (Array.isArray(list) ? list : []).flatMap((h) => (h && Array.isArray(h.hooks) ? h.hooks : [])).map((x) => x && x.command).filter((c) => typeof c === 'string' && OURS.test(c));
    const cmds = ours(Object.values((cfg && cfg.hooks) || {}).flat());
    if (!cmds.length) continue;
    // the set attach writes, each under its own event: the rule on a prompt and after a compaction, the check on Stop
    const at = (event, re, matcher) => ours(((cfg.hooks || {})[event] || []).filter((h) => !matcher || (h && h.matcher === matcher))).some((c) => re.test(c));
    const missing = [at('UserPromptSubmit', /\bturn --hook\b/) ? '' : 'UserPromptSubmit', at('SessionStart', /\bturn --hook\b/, 'compact') ? '' : 'SessionStart[compact]', at('Stop', /__hook\b.*--stop\b/) ? '' : 'Stop with --stop', at('PreToolUse', /\bhold --hook\b/, 'Bash') ? '' : 'PreToolUse[Bash] with hold', at('PreToolUse', /\bundo --hook\b/, EDIT_MATCHER) ? '' : 'PreToolUse[edit tools] with undo', at('PostToolUse', /\bundo --hook\b/, EDIT_MATCHER) ? '' : 'PostToolUse[edit tools] with undo',
      // a team file also asks npm for its version where a session starts (the other two files pin what is already here)
      ...(mode === 'claude-shared' ? ['startup', 'resume'].map((s) => (at('SessionStart', /\b__warm\b/, s) ? '' : `SessionStart[${s}]`)) : [])].filter(Boolean);
    // what each command starts, asked once: it runs, and it is not older than this copy (hook-version.mjs)
    // stopping at the first that fails, as 0.2.7 did: each can wait on the network (second read of 0.2.8)
    const uniq = [...new Set(cmds)]; const vers = []; let runs = true;
    // on Windows the hook is not run, so its version is read from its package.json (hookVersionNamed), as status reads it
    if (process.platform === 'win32') { runs = uniq.every(hookRuns); for (const c of uniq) { const v = hookVersionNamed(c); if (v) vers.push(v); } }
    else for (const c of uniq) { const v = hookVersion(c); if (!v) { runs = false; break; } vers.push(v); }
    checks.push({ mode, file: f, ok: !missing.length && runs, missing, behind: oldestOlder(vers, version) });
  }
  // the receipt says hooks were wired here, and they are gone: a removal git status cannot show (the file is excluded, or under .git)
  const receipt = Object.keys(readManifest(manifestPath(repo)).attachments || {}).filter((m) => !checks.some((c) => c.mode === m));
  if (!checks.length && !receipt.length) { out(`sawbuck: no attachment in ${repo}, nothing to check.`); return; }
  let bad = receipt.length;
  const again = (m) => `${cli(`attach${{ git: ' --git', 'claude-shared': ' --shared', user: ' --user' }[m] || ''}`)} again`;
  out(`sawbuck doctor, ${repo}:`);
  for (const c of checks) {
    if (!c.ok || c.elder || c.behind) bad++;
    const why = c.ok && c.behind ? `  (these hooks start sawbuck ${c.behind}, and this is ${version}. Bringing them up changes what watches the agent, so it is a person's step: ${again(c.mode)})` : c.ok && c.elder ? `  (an older sawbuck answers this hook: ${c.elder.version} at ${c.elder.path}, and this one is ${version}; run ${again(c.mode)}, or update that copy: npm i -g sawbuck@latest)`
      : c.ok ? '' : c.missing && c.missing.length ? `  (the hook set is incomplete, missing: ${c.missing.join(', ')}; run ${again(c.mode)})` : `  (the hook does not run: what it calls is gone; run ${again(c.mode)})`;
    out(`  ${c.ok && (c.behind || c.elder) ? 'OLD  ' : c.ok ? 'OK   ' : c.missing && c.missing.length ? 'PART ' : 'STALE'} ${c.mode.padEnd(14)} ${c.file}${why}`);
  }
  // a line with no version in it (the rule's own check, a bare `sawbuck`) is answered by that copy too, hooks or not
  { const said = olderSaid(); if (said) out(`  NOTE  ${said.person.replace(/^Sawbuck: /, '')}`); }
  for (const m of receipt) out(`  GONE  ${m.padEnd(14)} the receipt says ${m === 'git' ? 'a post-commit hook was wired here, but our block is gone' : 'hooks were wired here, but the hooks are gone'}. Run ${again(m)}, or sawbuck detach to drop the receipt.`);
  if (bad) process.exitCode = 1;
}
function doctorAll() {
  const r = regRead();
  if (!r.repos.length) { out('sawbuck: not attached anywhere.'); return; }
  out('sawbuck is attached to:');
  for (const x of r.repos) out(`  ${x.mode.padEnd(14)} ${x.mode === 'user' ? 'every repo you open in Claude Code (hooks in ~/.claude/settings.json; the check runs where a promptwheel.config.json exists)' : x.repo}`);
  for (const repo of new Set(r.repos.map((x) => x.repo))) doctorRepo(repo);
}

// --- every attachment, in one list, so there is one way out of all of them ---
function regPath() { return join(homedir(), '.sawbuck', 'registry.json'); }
function regRead() { if (planned.registry) return { ...planned.registry }; try { const r = JSON.parse(readFileSync(regPath(), 'utf8')); r.repos = (r.repos || []).filter((x) => existsSync(x.repo)); return r; } catch { return { repos: [] }; } }   // a repo that is gone is not attached
function regWrite(r) {
  const f = regPath();
  if (dry) planned.registry = r;
  if (!r.repos.length) { dropFile(f, 'the list of attached repos'); rmIfEmptyDir(dirname(f)); return; }
  putFile(f, JSON.stringify(r, null, 2) + '\n', 'the list of attached repos');
}
function regAdd(repo, mode) { const r = regRead(); r.repos = r.repos.filter((x) => !(x.repo === repo && x.mode === mode)); r.repos.push({ repo, mode, at: new Date().toISOString() }); regWrite(r); }
function regRemove(repo, mode) { const r = regRead(); const keep = r.repos.filter((x) => !(x.mode === mode && (mode === 'user' || x.repo === repo))); if (keep.length !== r.repos.length) regWrite({ ...r, repos: keep }); }
function detachAll(purge) {
  const r = regRead();
  if (!r.repos.length) { say('sawbuck: nothing to detach: not attached anywhere.'); return; }
  for (const x of [...r.repos]) {
    if (x.mode === 'git') unwireGit(x.repo);
    else if (x.mode === 'user') unwireClaude(x.repo, { user: true });
    else unwireClaude(x.repo, {});
    if (purge) purgeRecord(x.repo);
    detachSecondCopy(x.repo);
    syncExclude(x.repo, readManifest(manifestPath(x.repo)));
  }
  say('sawbuck: detached everywhere.');
}
// --- shared helpers ---------------------------------------------------------
function dryText(plan, verb = 'leave') { return verb === 'remove' ? ['sawbuck --dry-run: would remove (changing nothing):', ...(plan.length ? plan.map((p) => '  ' + p) : ['  nothing: no wiring here'])].join('\n') : ['sawbuck --dry-run: would leave this footprint (writing nothing):', ...plan.map((p) => '  ' + p), '  all of it reversible with `detach`.'].join('\n'); }
