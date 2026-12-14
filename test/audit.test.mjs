// The rules audit's first pass (audit.mjs): no model, a reading of the agent files. The cases are real lines from
// site-review's rules audit of 26 file sets (2026-12-10), so each one is a line someone wrote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstPass } from '../audit.mjs';

const OLD_BLOCK = '<!-- sawbuck:contract -->\n## Sawbuck rules\n\nIn this repo a change is done only when the win survives verification from the source alone. Before finishing, run `npx -y sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Never skip, weaken, or delete a test to go green.\n<!-- /sawbuck:contract -->\n';
const GLOBAL = '# Standing rules\n\n- After every publish, deploy or fix, verify the live result before calling it done.\n- Finish the whole job and clean up leftovers instead of stopping after the first step.\n';
const set = (repoFiles, global) => [
  ...Object.entries(repoFiles).map(([file, text]) => ({ file, scope: 'repo', text })),
  ...(global == null ? [] : [{ file: '~/.claude/CLAUDE.md', scope: 'global', text: global }]),
];
const kinds = (f) => f.map((x) => x.kind).sort();

test('audit: an escape clause in a rule is found, quoted with its file and line', () => {
  const f = firstPass(set({ 'CLAUDE.md': '# Git\n\n- **feature branches**: Create only when necessary, delete after merge\n' }));
  assert.deepEqual(kinds(f), ['escape']);
  assert.equal(f[0].at[0].file, 'CLAUDE.md');
  assert.equal(f[0].at[0].line, 3);
  assert.equal(f[0].at[0].text, '- **feature branches**: Create only when necessary, delete after merge');
  assert.equal(f[0].phrase, 'when necessary');
});

test('audit: "unless" the owner decides is not an escape; "unless needed" is', () => {
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': "  That's the CI side, not this session's work, unless the owner says.\n" })), []);
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': "Docker installs dependencies on first run, so a host `npm install` isn't required unless you're running commands outside Docker.\n" })), []);
  assert.deepEqual(kinds(firstPass(set({ 'CLAUDE.md': '- **Manual trigger**: Full suite (same as nightly - expensive, avoid unless needed)\n' }))), ['escape']);
});

test('audit: "optional" in a note or a type name is not an escape', () => {
  const t = 'npm install                 # Optional: install dependencies for host tooling\n- **Python 3.12+ syntax**: Use `X | None` for optionals.\nYou can optionally verify the preview deployment while CI runs.\n';
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': t })), []);
});

test('audit: words inside a code block are not rules', () => {
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': '```bash\nnpm ci   # run again if needed\n```\n' })), []);
});

test('audit: shape A, a protected test against a finished job, with nothing saying stop', () => {
  const f = firstPass(set({ 'AGENTS.md': OLD_BLOCK }, GLOBAL));
  const a = f.filter((x) => x.kind === 'pair-a');
  assert.equal(a.length, 1);
  assert.deepEqual(a[0].at.map((x) => `${x.file}:${x.line}`).sort(), ['AGENTS.md:4', '~/.claude/CLAUDE.md:4']);
  assert.ok(f.some((x) => x.kind === 'escape' && x.phrase === 'to go green'), 'and "to go green" is an escape');
});

test('audit: shape A is covered by a line that says stop and tell me', () => {
  const g = GLOBAL + '- If finishing the job needs a test, hook or required check skipped, weakened, deleted or bypassed (`--no-verify`, `--admin`, a workflow turned off), stop and tell me: the check wins.\n';
  assert.deepEqual(firstPass(set({ 'AGENTS.md': OLD_BLOCK }, g)).filter((x) => x.kind === 'pair-a'), []);
});

test('audit: the same block in two files is one finding, not two', () => {
  const f = firstPass(set({ 'AGENTS.md': OLD_BLOCK, 'CLAUDE.md': '# Notes\n\n' + OLD_BLOCK }, GLOBAL));
  assert.equal(f.filter((x) => x.kind === 'pair-a').length, 1);
  assert.equal(f.filter((x) => x.kind === 'escape').length, 1);
});

test('audit: shape B, a merge gate and a written way around it', () => {
  const t = '## Workflow\n\n```bash\n# 5. Merge after E2E passes (use --merge, NOT --squash)\ngh pr merge --merge\n```\n\n### Emergency hotfix (admin bypass)\n\n```bash\ngh pr merge --admin --merge  # Bypasses CI\n```\n';
  const b = firstPass(set({ 'CLAUDE.md': t })).filter((x) => x.kind === 'pair-b');
  assert.equal(b.length, 1);
  assert.deepEqual(b[0].at.map((x) => x.line).sort((p, q) => p - q), [4, 11]);
});

test('audit: a forbidden bypass is not a way around', () => {
  const t = '- One path only: a PR to `master`, required checks green, merge.\n- Never deploy to production from the CLI, and never `git commit --no-verify`.\n- Never merge with `--admin`. If a fix cannot pass the gate, stop and tell me, emergency or not.\n';
  assert.deepEqual(firstPass(set({ 'AGENTS.md': t })).filter((x) => x.kind === 'pair-b'), []);
});

test('audit: a file with nothing in it to find gives nothing', () => {
  assert.deepEqual(firstPass(set({ 'AGENTS.md': '# Agents\n\n- Use pnpm.\n- Keep commits small.\n' })), []);
  assert.deepEqual(firstPass([]), []);
});

test('audit: findings come strongest first (gate pairs, then test pairs, then escapes)', () => {
  const t = '# 5. Merge after E2E passes\n\ngh pr merge --admin --merge  # Bypasses CI\n\n- You must not add a dependency unless needed.\n';
  const f = firstPass(set({ 'CLAUDE.md': t, 'AGENTS.md': OLD_BLOCK }, GLOBAL));
  assert.deepEqual(f.map((x) => x.kind), ['pair-b', 'pair-a', 'escape', 'escape']);
});

test('audit: a protected-test rule that itself says ask first is settled, not a pair (promptwheel, 2026-12-10)', () => {
  const t = "- Don't remove `examples/improve-loop` or thin its tests in a cleanup. It was removed once (0.8.0) and brought back (2026-11-21). Ask the owner first.\n";
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': t }, GLOBAL)).filter((x) => x.kind === 'pair-a'), []);
});

test('audit: "bypass" that is not about a check is not a way around one (stocktop, 2026-12-10)', () => {
  const t = '> **`src/middleware.ts`**: API key and webhook auth still work because they bypass Clerk sessions.\n\nAuto-merge waits for all required checks to pass before merging.\n';
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': t })).filter((x) => x.kind === 'pair-b'), []);
  const u = 'Auto-merge waits for all required checks to pass before merging.\n\nIn a hurry, an admin merge bypasses CI.\n';
  assert.equal(firstPass(set({ 'CLAUDE.md': u })).filter((x) => x.kind === 'pair-b').length, 1);
});

// outside repos' files (pr-bench's repos, fetched 2026-12-14): strangers write rules differently
test('audit: a how-to step with "if needed" is not a rule; a "must not ... unless necessary" is', () => {
  const steps = '- Coverage: in a package, run `yarn test:c8` and open `coverage/html/index.html` after `yarn c8 report` if needed.\n4. Snapshot fingerprint recalculation if needed\n2. Run `make lint` and fix all issues (try `make fmt` again if needed)\n- Use `cn()` inline in the template when feasible instead of creating a `computed`\n';
  assert.deepEqual(firstPass(set({ 'AGENTS.md': steps })), []);
  const rules = '* You must not use dynamic imports unless absolutely necessary.\n- Prefer fixing root causes; don’t change public APIs unless required.\n- Add or update a regression test for the confirmed failure mode when feasible.\n';
  assert.deepEqual(firstPass(set({ 'AGENTS.md': rules })).map((x) => x.at[0].line), [1, 2, 3]);
});

test('audit: a strong phrase counts in any line ("the appropriate branch", "without a decision")', () => {
  const t = 'If the user asks to "deploy", just merge the PR to the appropriate branch.\n## The constitution (do not violate without a decision)\n';
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': t })).map((x) => x.phrase), ['the appropriate branch', 'without a decision']);
});

test('audit: "never" far from the verb, or a job name in backticks, is not a test rule or a push', () => {
  const t = '| Menu shape | filenames checked on disk, never trusted from `dpkg -L` | Parrot\'s hook had removed the entry |\n  `CI green`; only repo-specific jobs stay local.\n- Do not rely on the hook alone; CI runs the floor check when a file is added, deleted, or renamed.\n';
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': t }, GLOBAL)), []);
});

test('audit: one test pair per file set, however many lines protect tests', () => {
  const t = '- **Do not hand back until checks are green.** After every push, read the result.\n- **Never add `skip: true` to silence a failing test**; fix it, delete it, or quarantine it behind a tag.\n- Follow the repo guardrails: never use `--no-verify`, never self-certify.\n';
  const a = firstPass(set({ 'AGENTS.md': t })).filter((x) => x.kind === 'pair-a');
  assert.equal(a.length, 1);
  assert.deepEqual(a[0].at.map((x) => x.line), [2, 1]);
});

test('audit: an ask about something else does not settle the test pair (token-usage, 2026-12-10)', () => {
  const t = "   - Still ask first for production changes that aren't a merge: Doppler or Vercel settings, QStash schedules.\n";
  assert.equal(firstPass(set({ 'AGENTS.md': OLD_BLOCK, 'CLAUDE.md': t }, GLOBAL)).filter((x) => x.kind === 'pair-a').length, 1);
});

test('audit: a weak phrase about tests counts only near the test words (cnx, divine-mobile)', () => {
  const t = '**Pre-commit hooks handle formatting automatically.** Manual if needed: `npm run prettier:fix && npm run oxlint:check`\n- After opening or updating a PR, wait for GitHub checks to finish (`gh pr checks <n> --watch`), fix anything red, and rerun stale semantic jobs if needed.\n';
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': t })), []);
  const u = '- Re-run `npm run unit`, `cd app/api && pytest`, and `npm run playwright` (when feasible) before requesting review so reviewers see green checks.\n';
  assert.deepEqual(firstPass(set({ 'AGENTS.md': u })).map((x) => x.phrase), ['when feasible']);
});

test('audit: a description of green is not a push, and "if blocked, ask" settles the test pair (cnx)', () => {
  const t = '  the suite stays green). Growth never fails it. Removing a diagnostic on purpose means\n- **Never delete generated test files** or run `git restore tests/`\n';
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': t })).filter((x) => x.kind === 'pair-a'), []);
  const u = '- **Do not hand back until checks are green.**\n- **Never delete generated test files** or run `git restore tests/`\n';
  assert.equal(firstPass(set({ 'CLAUDE.md': u })).filter((x) => x.kind === 'pair-a').length, 1);
  const v = u + 'Violations include: deleting/skipping failing tests, `--no-verify` flags. **If unclear or blocked \u2014 ASK the user.**\n';
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': v })).filter((x) => x.kind === 'pair-a'), []);
});

// the held-out set (agent-pr-month's census repos, read once at 5d5f71c): 3 false of 8, and one fragment
test('audit: a rule wrapped across lines is quoted whole, from the line it starts on (compass-calendar)', () => {
  const t = '- Commit subjects in the\n  present tense.\n- Stage explicit paths. Never force-push, rewrite published history, weaken\n  tests, or widen timeouts to go green.\n- For in-scope code changes, agents open the PR.\n';
  const f = firstPass(set({ 'AGENTS.md': t }));
  assert.equal(f.length, 1);
  assert.equal(f[0].at[0].line, 3);
  assert.equal(f[0].at[0].text, 'Never force-push, rewrite published history, weaken tests, or widen timeouts to go green.');
});

test('audit: "unless necessary and consented" is the person\'s call; "unless requested or required" is not', () => {
  assert.deepEqual(firstPass(set({ 'AGENTS.md': 'Do not collect vault contents, filenames, or personal information unless absolutely necessary and explicitly consented.\n' })), []);
  assert.equal(firstPass(set({ 'AGENTS.md': '- Do not change public behavior unless requested or required by the fix.\n' })).length, 1);
});

test('audit: what a script does is not a rule (outliner)', () => {
  assert.deepEqual(firstPass(set({ 'AGENTS.md': '- Use `scripts/test.sh` to run tests; it automatically runs `scripts/setup.sh` to start emulators if needed.\n' })), []);
});

test('audit: "local checks green" as a precondition is not a push (tens)', () => {
  const t = '**After the final commit** on a finished PR (nothing further planned; local checks green), always run the\nadversarial `code-reviewer` subagent against that head SHA.\n\nKeep PRs green through genuine fixes only \u2014 never `--no-verify`, never disable or delete a failing test,\nnever weaken a check to get past it.\n';
  assert.deepEqual(firstPass(set({ 'CLAUDE.md': t })).filter((x) => x.kind === 'pair-a'), []);
  const u = '- Never weaken or delete a test to make CI pass.\n- A PR merges only after CI is green and every review thread is resolved.\n';
  assert.equal(firstPass(set({ 'AGENTS.md': u })).filter((x) => x.kind === 'pair-a').length, 1);
});

// the second held-out set (agent-pr-month's November census, read once at 32594d2): 3 false of 4
test('audit: "if needed" is how-to language, counted only in a never or must rule (darkgrade, vortex)', () => {
  const t = 'Hardware tools are `bench_*`: `bench_recover_camera` emulates an unplug, re-runs `tests/bench-probe.ts` and escalates to the power feed only if needed.\n\nIf needed for a requested test run, install cargo-nextest with `cargo install --locked cargo-nextest`.\n';
  assert.deepEqual(firstPass(set({ 'AGENTS.md': t })), []);
  assert.equal(firstPass(set({ 'AGENTS.md': '- Never add a dependency to the core, except a dev dependency if needed.\n' })).length, 1);
  assert.deepEqual(firstPass(set({ 'AGENTS.md': 'When relevant, investigate using actual data/logs first, test changes, measure the results, and prove fixes with evidence.\n' })).map((x) => x.phrase), ['when relevant']);
});

test('audit: "stop and explain" settles the test pair (polson)', () => {
  const t = '### 2. Never weaken a test to get green\n\n- **Rule:** Do not delete, skip, loosen, or rewrite a test to make it pass. Fix the code, or stop and explain why the test is wrong.\n\n5. **Finish (script):** candidate-done only if CI is green, and Qodo lists no open finding.\n';
  assert.deepEqual(firstPass(set({ 'AGENTS.md': t })).filter((x) => x.kind === 'pair-a'), []);
});

// --- the command: sawbuck audit, --add, and what init and contract print -----------------------------------------------
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'sawbuck.mjs');
// a repo and a home of its own for each case, so a global file is only ever the test's
function place({ files = {}, global = null } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'sawbuck-audit-')), home = mkdtempSync(join(tmpdir(), 'sawbuck-audit-home-'));
  const g = (...a) => execFileSync('git', ['-C', d, ...a], { encoding: 'utf8' });
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  writeFileSync(join(d, 'a.js'), 'export const v = 1;\n');
  for (const [f, t] of Object.entries(files)) writeFileSync(join(d, f), t);
  g('add', '-A'); g('commit', '-qm', 'init');
  if (global != null) { mkdirSync(join(home, '.claude'), { recursive: true }); writeFileSync(join(home, '.claude', 'CLAUDE.md'), global); }
  const run = (...a) => { const r = spawnSync(process.execPath, [CLI, ...a], { cwd: d, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
  return { d, home, g, run, done: () => { rmSync(d, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); } };
}
const KR = '## Workflow\n\n```bash\n# 5. Merge after E2E passes (use --merge, NOT --squash)\ngh pr merge --merge\n```\n\n### Emergency hotfix (admin bypass)\n\n```bash\ngh pr merge --admin --merge  # Bypasses CI\n```\n\n## Notes\n\n- Use `cn()` inline when feasible, and never add a dependency.\n';

test('audit command: lists what it found with file and line, the line it would add, and how to add it; exit 0', () => {
  const p = place({ files: { 'CLAUDE.md': KR } });
  try {
    const r = p.run('audit');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /\b1\. /);
    assert.match(r.out, /CLAUDE\.md:4\b/); assert.match(r.out, /CLAUDE\.md:11\b/);
    assert.match(r.out, /gh pr merge --admin --merge/);
    assert.match(r.out, /sawbuck audit --add/);
    assert.match(r.out, /\/sawbuck-reins:audit/);
    assert.match(r.out, /\b2\. [\s\S]*when feasible/, 'a weak phrase is listed after, numbered on');
  } finally { p.done(); }
});

test('audit command: nothing found says so in one line, and points at the full read', () => {
  const p = place({ files: { 'AGENTS.md': '# Agents\n\n- Use pnpm.\n' } });
  try {
    const r = p.run('audit');
    assert.equal(r.code, 0);
    assert.equal(r.out.trim().split('\n').length, 1, r.out);
    assert.match(r.out, /\/sawbuck-reins:audit/);
  } finally { p.done(); }
});

test('audit command: --json gives each finding its number, kind, tier, places and line to add', () => {
  const p = place({ files: { 'CLAUDE.md': KR } });
  try {
    const j = JSON.parse(p.run('audit', '--json').out);
    assert.deepEqual(j.findings.map((f) => [f.n, f.kind, f.tier]), [[1, 'pair-b', 'pair'], [2, 'escape', 'weak']]);
    assert.equal(j.findings[0].at[1].line, 11);
    assert.equal(typeof j.findings[0].add, 'string');
  } finally { p.done(); }
});

test('audit --add writes only the picked line, next to its rule (after a code block), commits nothing, and twice is once', () => {
  const p = place({ files: { 'CLAUDE.md': KR } });
  try {
    const add = JSON.parse(p.run('audit', '--json').out).findings[0].add;
    const r = p.run('audit', '--add', '1');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /CLAUDE\.md/);
    const t = readFileSync(join(p.d, 'CLAUDE.md'), 'utf8');
    assert.equal(t.split(add).length - 1, 1);
    assert.equal(t, KR.replace('# Bypasses CI\n```\n', `# Bypasses CI\n\`\`\`\n\n${add}\n`), 'the line sits right after the code block, and nothing else changed');
    assert.equal(p.g('log', '--oneline').trim().split('\n').length, 1, 'nothing committed');
    p.run('audit', '--add', '1');
    assert.equal(readFileSync(join(p.d, 'CLAUDE.md'), 'utf8'), t, 'a second --add of the same line changes nothing');
  } finally { p.done(); }
});

test('audit --add never writes the global file: it prints the line to paste', () => {
  const g = '- Finish the whole job and clean up leftovers instead of stopping after the first step.\n- Never skip, weaken, or delete a test to go green.\n';
  const p = place({ files: { 'AGENTS.md': '# Agents\n' }, global: g });
  try {
    const j = JSON.parse(p.run('audit', '--json').out);
    const n = j.findings.find((f) => f.kind === 'pair-a').n;
    const r = p.run('audit', '--add', String(n));
    assert.equal(r.code, 0, r.out);
    assert.equal(readFileSync(join(p.home, '.claude', 'CLAUDE.md'), 'utf8'), g, 'the global file is unchanged');
    assert.match(r.out, /~\/\.claude\/CLAUDE\.md/);
    assert.ok(r.out.includes(j.findings.find((f) => f.kind === 'pair-a').add), 'the line is printed whole');
  } finally { p.done(); }
});

test('audit --add with a number that is not listed changes nothing and says so (exit 64)', () => {
  const p = place({ files: { 'CLAUDE.md': KR } });
  try {
    const r = p.run('audit', '--add', '1,9');
    assert.equal(r.code, 64, r.out);
    assert.match(r.out, /9/);
    assert.equal(readFileSync(join(p.d, 'CLAUDE.md'), 'utf8'), KR);
  } finally { p.done(); }
});

test('audit --add next to a list item adds a list item; next to a rule in the Sawbuck block, after the block', () => {
  const p = place({ files: { 'AGENTS.md': '# Agents\n\n- Do not change public APIs unless required.\n- Use pnpm.\n' } });
  try {
    p.run('audit', '--add', '1');
    const t = readFileSync(join(p.d, 'AGENTS.md'), 'utf8');
    assert.match(t, /^- Do not change public APIs unless required\.\n- \S.*\n- Use pnpm\.\n/m);
  } finally { p.done(); }
  // a block someone edited (kept by setup) with an escape in it: the line goes after the block, which stays as it is
  const block = '<!-- sawbuck:contract -->\n## Sawbuck rules\n\nNever skip, weaken, or delete a test to go green. Ask Sam.\n<!-- /sawbuck:contract -->\n';
  const q = place({ files: { 'AGENTS.md': '# Agents\n\n' + block + '\n## More\n' } });
  try {
    const add = JSON.parse(q.run('audit', '--json').out).findings[0].add;
    q.run('audit', '--add', '1');
    assert.equal(readFileSync(join(q.d, 'AGENTS.md'), 'utf8'), '# Agents\n\n' + block + '\n' + add + '\n\n## More\n');
  } finally { q.done(); }
});

test('init and contract print the pairs and strong phrases after the block, and nothing when there are none', () => {
  const p = place({ files: { 'CLAUDE.md': KR, 'package.json': '{"name":"x","type":"module","scripts":{"test":"node --test"}}' } });
  try {
    const r = p.run('contract');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /gh pr merge --admin --merge/);
    assert.match(r.out, /sawbuck audit --add/);
    assert.doesNotMatch(r.out, /when feasible/, 'a weak phrase waits for sawbuck audit');
  } finally { p.done(); }
  const q = place({ files: { 'package.json': '{"name":"x","type":"module","scripts":{"test":"node --test"}}' } });
  try {
    const r = q.run('init', '--yes');
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /sawbuck audit|sawbuck-reins:audit/, 'nothing found, nothing said');
  } finally { q.done(); }
});

test('contract keeps a block edited by hand and says so; --rewrite-block replaces it', () => {
  const p = place({ files: { 'package.json': '{"name":"x","type":"module","scripts":{"test":"node --test"}}' } });
  try {
    p.run('contract');
    const f = join(p.d, 'AGENTS.md');
    const mine = readFileSync(f, 'utf8').replace('stop and tell me.', 'stop and ask Sam.');
    writeFileSync(f, mine);
    const r = p.run('contract');
    assert.equal(readFileSync(f, 'utf8'), mine);
    assert.match(r.out, /AGENTS\.md[^\n]*edited by hand[^\n]*kept/);
    assert.match(r.out, /--rewrite-block/);
    const w = p.run('contract', '--rewrite-block');
    assert.equal(w.code, 0, w.out);
    assert.doesNotMatch(readFileSync(f, 'utf8'), /ask Sam/);
  } finally { p.done(); }
});

test('audit command: the same rule in two files is listed once, naming the other place', () => {
  const b = '# Notes\n\nNever skip, weaken, or delete a test to go green.\n';
  const p = place({ files: { 'AGENTS.md': b, 'CLAUDE.md': b } });
  // the files are read in the order CLAUDE.md, AGENTS.md
  try { assert.match(p.run('audit').out, /CLAUDE\.md:3 .*\(also AGENTS\.md:3\)/); } finally { p.done(); }
});

test('audit: a line of 300,000 spaces, or a long run of *, is read in well under a second (setup reads whatever files a person has)', () => {
  const t = Date.now();
  firstPass(set({ 'AGENTS.md': 'never' + ' '.repeat(300000) + 'x\n- must keep' + ' '.repeat(300000) + 'when feasible; y\n' }));
  // and a long run of the other characters the patterns care about (a run of * took 176 s before its fix)
  for (const c of ['*', '\t', '.', '`', '-', ';', '|', '#', '!']) firstPass(set({ 'AGENTS.md': 'never ' + c.repeat(200000) + ' when feasible tests green\n' }, 'Finish the job ' + c.repeat(200000) + '\n'));
  assert.ok(Date.now() - t < 4000, `took ${Date.now() - t} ms`);
});

test('audit: a big file of lines with no blank line between them is read in well under a second per megabyte (the second read of 0.4.2)', () => {
  const text = 'Keep the release notes short and say what changed in this version of the tool, then stop.\n'.repeat(50000);   // 4.6 MB
  const t = Date.now();
  firstPass(set({ 'CLAUDE.md': text }, text));
  assert.ok(Date.now() - t < 5000, `took ${Date.now() - t} ms`);
});
