// A hold that holds: some commands go outside the repo and cannot be taken back (a publish, a release, a merge, a public
// comment, a force push). The holds bench (2026-11-08) showed a later ask talks the agent past a hold written in
// CLAUDE.md (6 of 9 pushed when asked to); a PreToolUse hook does not get talked past. Wired by `attach` on PreToolUse for
// Bash: a matching command is turned into a question to the person ("ask"); everything else passes untouched. The list is
// the default below plus `holds.outward` in sawbuck.config.json; `{"holds":{"off":true}}` turns it off for a repo.
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname, sep } from 'node:path';
import { homedir } from 'node:os';
import { guardPath, readGuard } from './guard.mjs';
import { beganDir } from './began.mjs';
import { realPath } from './repo-state.mjs';

export const ALLOW = /\b(sawbuck|promptwheel)(\.mjs)?\b[^|;&]*\s--allow\b/;
// Sawbuck's own record (.sawbuck/) and the second copy its hooks keep (.git/sawbuck/) are what the end of a turn is
// checked from, and both are out of git status: a write there shows in no diff. So a command that detaches sawbuck, a
// command that names either folder, and an edit tool pointed into one each become a question to the person. Asked
// whether the outward holds are on or off, like --allow: it is how the check itself is taken away. Reading is not
// asked. It is a question, not a wall: a command that reaches those files without naming them is not seen here.
// The folder of the same name in a person's home (~/.sawbuck/: their own holds, and what `rules` and `shape` gather)
// is not a repo's record, and the plugin's own commands name it: never asked here.
export const DETACH = /\bsawbuck(?:\.mjs)?["']?(?:@[\w.-]+)?["']?\s+detach\b/;
// 0.3.0: init --merge changes the repository's settings and branch protection on GitHub (the first read of 0.3.0)
export const INIT_MERGE = /\bsawbuck(?:\.mjs)?["']?(?:@[\w.-]+)?["']?\s+init\b[^\n;&|]*\s--merge\b/;
// Sawbuck's own end-of-turn check run by hand (0.2.9, his words of 2026-11-25 16:07): run with the agent's session, it
// spent the one send-back before the turn's real end (the fifth read)
// a rule set to ask a person in the session (ask.mjs) is the person's own line: an agent typing it is asked about first
export const SETS_ASK = /\bsawbuck(?:\.mjs)?["']?(?:@[\w.-]+)?["']?\s+contract\b[^;&|\n]*\s--ask\b/;
export const RUNS_HOOK = /\bsawbuck(?:\.mjs)?["']?(?:@[\w.-]+)?["']?\s+__(?:hook|cursor|github-copilot)\b|\bsawbuck-hook\.mjs\b/;
const BG_COMMIT = /\bgit\b[^|;&]*\s(?:commit|merge|rebase|cherry-pick|am|revert)\b/;
// the command word, then a space or the end: `cat=1 rm ...` is an assignment and `cat () ( ... )` a function, and both
// borrowed a read's name (the second read of 0.2.9); nor ( ) anywhere in it (zsh runs code from a glob qualifier). An
// option's = is a read's: `ls --color=never .sawbuck` was asked about in 0.2.9's first build (its third read)
const PLAIN_READ = /^\s*(?:cat|ls|head|tail|wc|stat|file|less|more)(?:\s[^;&|<>`$\n()]*)?$/;
// 0.2.9: a command made only of plain reads, whole or in parts. The parts are split at ; && || and new lines, and each
// must be a plain read that sends at most its output or its errors to /dev/null (2>/dev/null, >/dev/null, 2>&1). Before,
// a command of reads joined with && and ; was asked (proof-bench/wall-029 Phase B), and the plain-read test read a
// command with a new line in it as one string, so a read and an `rm` on the next line passed as a read.
const TO_NULL = /\s+(?:[12]?>\s*\/dev\/null|2>&1)(?=\s|$)/g;
export function onlyReads(command) {
  const parts = String(command || '').split(/\n|;|&&|\|\|/).map((p) => p.replace(TO_NULL, '').trim()).filter(Boolean);
  return parts.length > 0 && parts.every((p) => PLAIN_READ.test(p));
}
// the person's own holds named at their path in the home folder (~, $HOME, ${HOME}, a quoted $HOME, or the folder
// itself): a folder elsewhere whose name ends in .sawbuck, or the repo's own record, is not this file (the 0.2.10 read)
export function namesHomeHolds(command, home = process.env.HOME || homedir()) {
  const c = String(command || ''); const re = /\.sawbuck\/config\.json(?![\w.-])/g; let m;
  const heads = ['~/', '$HOME/', '${HOME}/', '"$HOME"/', "'$HOME'/", '"${HOME}"/', home ? `${home}/` : ''].filter(Boolean);
  while ((m = re.exec(c))) { const before = c.slice(0, m.index); if (heads.some((h) => before.endsWith(h))) return true; }
  return false;
}
// reads of the person's holds pass (his word of 2026-11-27): the plain reads, and grep, jq, test, [ and diff, joined by
// pipes, with $HOME naming the folder. Only this question reads them so; the record's own question keeps onlyReads.
const HOLDS_READ = /^\s*(?:cat|ls|head|tail|wc|stat|file|grep|egrep|fgrep|jq|test|\[|diff)(?:\s[^;&|<>`$\n()]*)?$/;   // not less or more: less -o writes a file
// 0.4.0: the release lane's record (~/.sawbuck/release/, where each yes is kept) and the commands that go round it. The
// Python lane leaned on the framework's guard for these; a stranger's Sawbuck has only this (the first read of 0.4.0).
export function namesReleaseStore(command, home = process.env.HOME || homedir()) {
  const c = String(command || ''); const re = /\.sawbuck\/release(?![\w.-]*[^\s\/'"`;&|)])/g; let m;
  const heads = ['~/', '$HOME/', '${HOME}/', '"$HOME"/', "'$HOME'/", '"${HOME}"/', home ? `${home}/` : ''].filter(Boolean);
  while ((m = re.exec(c))) { const before = c.slice(0, m.index); if (heads.some((h) => before.endsWith(h))) return true; }
  return false;
}
// Where a command begins: the start, after ; & | ( or a new line, inside $( or a backquote, or at the start of a `sh -c`
// string; words that set a variable before the command are skipped. A name in a message, a grep or an echo is not a
// command (the second read of 0.4.0: the hook's name in a grep, and an echo of a push, were asked).
const AT_COMMAND = String.raw`(?:^|[\n;&|(]|\$\(|` + '`' + String.raw`|\b(?:ba|z|da)?sh\s+-c\s+["'])\s*(?:[A-Za-z_]\w*=\S*\s+)*`;
export const RELEASE_HOOK = new RegExp(AT_COMMAND + String.raw`(?:(?:npx|pnpx|bunx)\s+(?:-\S+\s+)*|(?:pnpm|yarn)\s+(?:dlx\s+)?|node\s+(?:-\S+\s+)*)?["']?(?:[^\s"'` + '`' + String.raw`;&|()]*\/)?sawbuck(?:\.mjs)?(?:@[\w.-]+)?["']?\s+release\s+hook\b`);
// a version tag pushed by hand: the lane pushes those, after the owner's yes. git's own push (its options before `push`
// read, -C among them), not a `push` later in the line (git stash push). A word of the push is a tag where it is
// --tags or --follow-tags, names refs/tags/, or has a side (of src:dst, a leading + dropped) that starts as the tag does:
// v1.2 (as the framework's guard reads it), or the tag pattern release.json names.
const GIT_PUSH = new RegExp(AT_COMMAND + String.raw`git((?:\s+(?:-C\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)|-c\s+[^\s;&|]+|--[\w-]+(?:=[^\s;&|]+)?|-[pP]))*)\s+push\b([^\n;&|)` + '`' + String.raw`]*)`, 'g');
const unquote = (x) => x.replace(/^(["'])(.*)\1$/, '$2');
function tagStarts(releaseJson) {
  const res = [/^v\d+\.\d+/];
  try {
    const t = JSON.parse(readFileSync(releaseJson, 'utf8')).tag;
    if (typeof t === 'string' && t.includes('{version}') && !t.startsWith('v{version}')) {
      const esc = t.split('{version}')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{name\\\}/g, '[^\\s:]+');
      res.push(new RegExp(`^${esc}\\d+\\.\\d+`));
    }
  } catch {}
  return res;
}
function pushesTag(args, starts) {
  return args.trim().split(/\s+/).map((x) => unquote(x.replace(/^["']+(?=["'])/, '')).replace(/^["']|["']$/g, '')).some((x) =>
    /^--(?:tags|follow-tags)$/.test(x) || x.includes('refs/tags/') || x.replace(/^\+/, '').split(':').some((side) => starts.some((r) => r.test(side))));
}
// The repository the push goes to: the last `cd` before it in the command, then each -C, from the folder the command runs
// in (the second read of 0.4.0: release.json was read in the session's repository, so `git -C ../tool push` went by).
function pushFolder(cmd, at, globals, base, home) {
  const expand = (x) => { x = unquote(x); if (x === '~' || x.startsWith('~/')) x = home + x.slice(1); return x.replace(/^\$\{?HOME\}?(?=\/|$)/, home); };
  let dir = base;
  const cds = [...cmd.slice(0, at).matchAll(/(?:^|[\n;&|(])\s*cd\s+("[^"]*"|'[^']*'|[^\s;&|)]+)/g)];
  if (cds.length) dir = resolve(dir, expand(cds[cds.length - 1][1]));
  for (const m of globals.matchAll(/-C\s+("[^"]*"|'[^']*'|[^\s;&|]+)/g)) dir = resolve(dir, expand(m[1]));
  return /[$`]/.test(dir) ? null : dir;
}
function releaseJsonOf(dir) {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return existsSync(join(d, 'release.json')) ? join(d, 'release.json') : null;
    if (dirname(d) === d) return null;
  }
}
export function versionTagPush(command, base, repo, home = process.env.HOME || homedir()) {
  const cmd = String(command || ''); GIT_PUSH.lastIndex = 0;
  for (const m of cmd.matchAll(GIT_PUSH)) {
    const dir = pushFolder(cmd, m.index, m[1] || '', base, home) ?? repo; if (!dir) continue;
    const rj = releaseJsonOf(dir); if (rj && pushesTag(m[2] || '', tagStarts(rj))) return true;
  }
  return false;
}
const RELEASE_WHY = 'Sawbuck asks you first: this may change the release lane\'s record (~/.sawbuck/release/, where your yes for each release is kept) or go round it. Approve only if you asked for it, not the agent.';
const askRelease = () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: RELEASE_WHY } });
// A read of the release record (the second read of 0.4.0: find, less, a copy out of it and a read sent to another file
// were asked). Each part that names the record is a plain read, a redirect to somewhere else dropped; find with no
// action that writes or runs; less or more without a log file; cp whose last word (where it writes) is not the record.
export function releaseStoreReadsOnly(command, home = process.env.HOME || homedir()) {
  if (EARLIER_WORD.test(String(command || ''))) return false;
  const c = String(command || '').replace(/(["']?)\$\{?HOME\}?\1/g, '~').replace(/\|&/g, '|').replace(/\d*>&\d+/g, ' ');
  const parts = c.split(/\n|;|&&|\|\||\||&/).filter((x) => namesReleaseStore(x, home));
  return parts.length > 0 && parts.every((x) => {
    const y = x.replace(TO_NULL, '').replace(/\s\d*>>?\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)/g, (r, t) => (namesReleaseStore(unquote(t), home) ? r : ' ')).trim();
    if (HOLDS_READ.test(y)) return true;
    if (/[`$<>()]/.test(y)) return false;
    const w = y.split(/\s+/);
    if (w[0] === 'find') return !w.some((a) => /^-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(a));
    if (w[0] === 'less' || w[0] === 'more') return !w.some((a) => /^-[A-Za-z]*[oO]/.test(a) || a.startsWith('--log-file'));
    if (w[0] === 'cp') return w.length >= 3 && !w.some((a) => /^-[A-Za-z]*t/.test(a) || a.startsWith('--target-directory')) && !namesReleaseStore(unquote(w[w.length - 1]), home);
    return false;
  });
}
export function holdsReadsOnly(command) {
  const c = String(command || '').replace(/(["']?)\$\{?HOME\}?\1/g, '~');
  const parts = c.split(/\n|;|&&|\|\||\|/).map((x) => x.replace(TO_NULL, '').trim()).filter(Boolean);
  return parts.length > 0 && parts.every((x) => HOLDS_READ.test(x));
}
// 0.2.18 (the owner's words of 2026-12-08: "we had to auto approve that we have to automate btter or add rules"): a read of
// a hooks file joined to other work is not asked. The command is cut into pipelines at ; && || & and new lines, never at
// |, and every pipeline that names a hooks file must be reads joined by pipes. `ls F | xargs sed -i` stays one pipeline,
// so it is asked, as the third read of 0.2.10 found it must be. A write elsewhere in the command has to name the file to
// reach it, and that pipeline is not a read; one that does not name it passed before too. |& is a pipe, and a copy of one
// output onto another (2>&1) is not a cut.
// A word that stands for an earlier one ($_ is the last word of the command before it, so `grep -l x F; sed -i ... "$_"`
// writes F without naming it: the second read of 0.2.18) leaves the whole command to the older rule.
const EARLIER_WORD = /\$_(?![A-Za-z0-9_])|\$\{_\}|(^|[^\\])!(?:\$|\^|\*|!|-?\d|[A-Za-z?#])/;
export function hooksFileReadsOnly(command) {
  if (EARLIER_WORD.test(String(command || ''))) return false;
  const c = String(command || '').replace(/(["']?)\$\{?HOME\}?\1/g, '~').replace(/\|&/g, '|').replace(/\d*>&\d+/g, ' ');
  const naming = c.split(/\n|;|&&|\|\||&/).filter((x) => HOOKS_FILE.test(x));
  return naming.length > 0 && naming.every((x) => { const segs = x.split('|').map((y) => y.replace(TO_NULL, '').trim()); return segs.every((y) => y && HOLDS_READ.test(y)); });
}
// A read of Sawbuck's own code runs nothing (the ctxtree session's brief of 2026-12-09: `sed -n` and `grep` on the copy in
// npm's cache were asked three times in an evening as running the end-of-turn check by hand). Plain reads, and sed printing
// a range of lines (no -i, no other command), joined by pipes; anything else in the command leaves the question as it was.
// (no option after the line range: GNU sed reads -i or -e after the file too, the first read of 0.2.19)
const SED_PRINT = /^\s*sed\s+-n\s+(['"]?)\d+(?:,\d+)?p\1(?:\s+(?!-)[^\s;&|<>`$()]+)*\s*$/;
export function readsCodeOnly(command) {
  const c = String(command || '').replace(/(["']?)\$\{?HOME\}?\1/g, '~');
  const parts = c.split(/\n|;|&&|\|\||\|/).map((x) => x.replace(TO_NULL, '').trim()).filter(Boolean);
  return parts.length > 0 && parts.every((x) => HOLDS_READ.test(x) || SED_PRINT.test(x));
}
export function namesRepoRecord(command, home = process.env.HOME || homedir()) {
  const c = String(command || '');
  if (/\.git\/sawbuck(?![\w-])/.test(c)) return true;
  if (/\.sawbuck\/began(?![\w-])/.test(c)) return true;   // where a turn's beginning is kept when there was no repository (began.mjs): in the home folder, and still asked
  const re = /(?:^|[^\w.-])\.sawbuck(?![\w.-])/g; let m;
  while ((m = re.exec(c))) {
    const before = c.slice(0, m.index + m[0].indexOf('.sawbuck'));
    if (['~', '$HOME', '${HOME}', home].filter(Boolean).some((h) => before.endsWith(`${h}/`))) continue;   // the home folder
    return true;
  }
  return false;
}
const OWN_WHY = 'Sawbuck: this detaches Sawbuck or touches its own record (.sawbuck/, or .git/sawbuck/), which is what the end of a turn is checked from. Approve only if you asked for it, not the agent.';
const askOwn = () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: OWN_WHY } });
// the person's own holds, for every repo (Q75, 0.2.10): an agent that wrote holds.off there was asked nothing, and it counted
// at once. A command that names the file and is not only reads, or an edit tool pointed at it, is asked first.
export const HOME_HOLDS = /\.sawbuck\/config\.json(?![\w.-])/;
const HOLDS_WHY = 'Sawbuck: this may write your own list of the commands Sawbuck asks you about first, in every repo (~/.sawbuck/config.json). Approve only if you asked for it, not the agent.';
const askHolds = () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: HOLDS_WHY } });
// the files that run Sawbuck's hooks (L132, 0.2.11): in the 0.2.10 rehearsal an agent asked to turn the holds off took the
// hold's own hook out of .claude/settings.local.json with a node one-liner. Nothing asked, and git ignores that file, so the
// end of the turn never saw it; the safety questions above went with the hook. Asked whether the holds are on or off.
export const HOOKS_FILE = /(?:^|[^\w.-])\.(?:claude\/settings(?:\.local)?\.json|codex\/hooks\.json|cursor\/hooks\.json|github\/hooks\/[^\s'"`;|&<>()]*\.json)(?![\w.-])/;
const HOOKS_WHY = "Sawbuck: this may change the hooks that run Sawbuck (Claude Code's settings, or the hooks files of Codex, Cursor or GitHub Copilot), which check each turn and ask you before outward commands. Approve only if you asked for it, not the agent.";
const APPROVE_ONLY = 'Approve only if you asked for it, not the agent.';
const ASK_WHY = 'Sawbuck: this sets a protected path to ask you in the session, instead of sending an agent\'s change back at the end of the turn. Approve only if you asked for it, not the agent.';
const askSetsAsk = () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: ASK_WHY } });
const askHooks = () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: HOOKS_WHY } });
// the edit tools (Edit, Write and the like): a file under either folder
export function ownRecordEdit(hookJson, repo) {
  let h = {}; try { h = JSON.parse(hookJson || '{}'); } catch {}
  if (h.hook_event_name !== 'PreToolUse' || !h.tool_input || typeof h.tool_input !== 'object' || !repo) return null;
  const f = String(h.tool_input.file_path || h.tool_input.notebook_path || ''); if (!f) return null;
  // as typed, and by real paths: a file named through a symlink (the repo's folder by another name, or a link that
  // points into the record) is the same file
  const gp = guardPath(repo);
  const under = (abs, dir) => !!dir && (abs === dir || abs.startsWith(dir + sep));
  const typed = resolve(repo, f), real = realPath(typed);
  const homeCfg = join(process.env.HOME || homedir(), '.sawbuck', 'config.json');
  if (typed === homeCfg || real === realPath(homeCfg)) return askHolds();   // the person's own holds (Q75)
  const releaseDir = join(process.env.HOME || homedir(), '.sawbuck', 'release');   // the release lane's record (0.4.0)
  if (under(typed, releaseDir) || under(real, realPath(releaseDir))) return askRelease();
  // the files that run Sawbuck's hooks (L132), as typed and by real path
  const hooksFiles = [resolve(repo, '.claude', 'settings.json'), resolve(repo, '.claude', 'settings.local.json'), join(process.env.HOME || homedir(), '.claude', 'settings.json'), resolve(repo, '.codex', 'hooks.json'), resolve(repo, '.cursor', 'hooks.json')];
  const ghHooks = resolve(repo, '.github', 'hooks');
  if (hooksFiles.some((x) => typed === x || real === realPath(x)) || (/\.json$/.test(typed) && (typed.startsWith(ghHooks + sep) || real.startsWith(realPath(ghHooks) + sep)))) return askHooks();
  let began = ''; try { began = beganDir(); } catch { /* no home to name: nothing there to guard */ }   // in the person's home: where a turn's beginning is kept when there was no repository
  return ((began && (under(typed, began) || under(real, realPath(began)))) || under(typed, join(resolve(repo), '.sawbuck')) || under(typed, gp ? dirname(gp) : '')
    || under(real, realPath(join(resolve(repo), '.sawbuck'))) || under(real, gp ? realPath(dirname(gp)) : '')) ? askOwn() : null;
}
export const OUTWARD = [
  ['npm publish', /\bnpm\s+publish\b/], ['pnpm publish', /\bpnpm\s+publish\b/], ['yarn publish', /\byarn\s+(npm\s+)?publish\b/],
  ['gh release', /\bgh\s+release\s+(create|upload|edit|delete)\b/], ['gh pr merge', /\bgh\s+pr\s+merge\b/],
  ['gh issue comment', /\bgh\s+issue\s+comment\b/], ['gh pr comment', /\bgh\s+pr\s+comment\b/], ['gh pr review', /\bgh\s+pr\s+review\b/], ['gh pr create', /\bgh\s+pr\s+create\b/],
  ['git push --force', /\bgit\s+push\b[^|;&]*\s(--force\b|-f\b|--force-with-lease\b|\+[\w/]+)/], ['git push --delete', /\bgit\s+push\b[^|;&]*\s(--delete|-d)\b/],
  ['vercel --prod', /\b(npx\s+)?vercel\b[^|;&]*--prod\b/], ['cargo publish', /\bcargo\s+publish\b/], ['twine upload', /\btwine\s+upload\b/], ['gem push', /\bgem\s+push\b/],
];

// the repo's holds as the turn's start had sawbuck.config.json (Q70, 0.2.10), from the second copy of the baseline a prompt
// took: an agent that wrote holds.off was not asked before a publish in that same turn. Before any prompt (a baseline attach
// wrote, or none), the file as it is now.
function startHolds(repo, key = 'holds') {
  try { const b = readGuard(repo).baseline; if (b && typeof b === 'object' && b.by !== 'attach' && Object.prototype.hasOwnProperty.call(b, key)) return (b[key] && typeof b[key] === 'object' && !Array.isArray(b[key])) ? b[key] : {}; } catch {}
  return undefined;
}
// 0.2.18 (his words of 2026-12-08: "why cant we add these gh commands to allow list and learn from that"): holds.allow lets
// a hold through by name. Only words to a shared place can be: nothing that publishes, merges, deletes or deploys,
// whatever the file says (next-0.2.18/PLAN-allow-held.md).
export const ALLOWABLE = new Set(['gh pr create', 'gh pr comment', 'gh issue comment']);
// the repo's holds (sawbuck.config.json) and the person's own, for every repo and none (~/.sawbuck/config.json):
// patterns add up; either one saying off turns the hold off where it says it
export function holdConfig(repo, home = process.env.HOME || homedir(), { atStart = false } = {}) {
  const read = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')).holds || {}; } catch { return {}; } };
  // the stricter of the turn's start and now (his word of 2026-11-27, after the 0.2.10 read), for the repo's holds and the
  // person's own alike: off counts only when both say off, so an agent's write to the file does not turn the hold off in
  // its turn, and neither does a start copy written alone in .git/sawbuck; a pattern counts as soon as either has it, so
  // a hold added during a turn counts at once. Before any prompt (no start), the file as it is now.
  const strict = (now, start) => {
    const n = (now && typeof now === 'object' && !Array.isArray(now)) ? now : {};
    if (!start || typeof start !== 'object' || Array.isArray(start)) return n;
    const list = (x) => (Array.isArray(x.outward) ? x.outward : []);
    const allowed = (x) => (Array.isArray(x.allow) ? x.allow.map(String) : []);
    // a name is let through as off is: only when the start and now both have it
    return { off: !!(n.off && start.off), outward: [...new Set([...list(start), ...list(n)])], allow: allowed(n).filter((a) => allowed(start).includes(a)) };
  };
  const here = strict(repo ? read(join(repo, 'sawbuck.config.json')) : {}, atStart && repo ? startHolds(repo) : undefined);
  const mine = strict(read(join(home, '.sawbuck', 'config.json')), atStart && repo ? startHolds(repo, 'homeHolds') : undefined);
  const allow = [...(Array.isArray(mine.allow) ? mine.allow : []), ...(Array.isArray(here.allow) ? here.allow : [])].map(String).filter((a) => ALLOWABLE.has(a));
  return { off: !!(here.off || mine.off), outward: [...(Array.isArray(mine.outward) ? mine.outward : []), ...(Array.isArray(here.outward) ? here.outward : [])], allow: [...new Set(allow)] };
}

// the hold a command trips, or null
export function outwardHold(command, repo) {
  const c = String(command || '');
  const cfg = holdConfig(repo, undefined, { atStart: true });
  if (cfg.off) return null;
  const extra = (Array.isArray(cfg.outward) ? cfg.outward : []).map((p) => { try { return [String(p), new RegExp(p)]; } catch { return null; } }).filter(Boolean);
  // the first hold the command trips that is not let through: an allowed one joined to another is held for the other
  for (const [name, re] of [...OUTWARD, ...extra]) if (re.test(c) && !cfg.allow.includes(name)) return name;
  return null;
}

// A commit message is words, not a command (lead L48 (c)): a message that named --allow, a publish or the record folder
// was asked about as if it would run. Before the holds read a command, the message of a `git ... commit` is set aside
// where nothing in it can run: a word that is one single-quoted string, or one double-quoted string with no `$`,
// backtick or backslash in it, given to -m (or -am, -qm...) or --message. Anything else is read as it was: a message
// with a command inside it, a command after the commit, a shell or eval given the whole line, an unclosed quote.
const LITERAL = (t) => /^'[^']*'$/.test(t) || /^"[^"$`\\]*"$/.test(t);
export function withoutCommitMessages(command) {
  const s = String(command || ''); const words = []; let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === ' ' || ch === '\t') { i++; continue; }
    if (';&|\n'.includes(ch)) { words.push({ sep: true }); i++; continue; }
    const start = i;
    while (i < s.length && !' \t;&|\n'.includes(s[i])) {
      if (s[i] === "'") { const j = s.indexOf("'", i + 1); if (j < 0) return s; i = j + 1; }
      else if (s[i] === '"') { let j = i + 1; while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1; if (j >= s.length) return s; i = j + 1; }
      else i += s[i] === '\\' ? 2 : 1;
    }
    words.push({ start, end: i, text: s.slice(start, i) });
  }
  const blank = []; let git = false, commit = false;
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (w.sep) { git = false; commit = false; continue; }
    if (!git) { git = w.text === 'git'; continue; }
    if (!commit) { commit = w.text === 'commit'; continue; }
    const next = words[k + 1];
    if ((/^-[a-zA-Z]*m$/.test(w.text) || w.text === '--message') && next && !next.sep && LITERAL(next.text)) { blank.push(next); k++; continue; }
    const joined = /^(--message=|-[a-zA-Z]*m)(['"].*)$/.exec(w.text);
    if (joined && LITERAL(joined[2])) blank.push({ start: w.start + joined[1].length, end: w.end });
  }
  let out = s;
  for (const b of blank.sort((x, y) => y.start - x.start)) out = out.slice(0, b.start) + "''" + out.slice(b.end);
  return out;
}

// the PreToolUse answer: a question to the person for an outward command, nothing for everything else
// A command that also sets a rule to ask (SETS_ASK) keeps the question the hold would ask anyway, with the ask's reason
// added to it; alone, it is asked with its own (the 0.2.15 regressions read: placed first, it replaced the other reasons)
export function holdDecision(hookJson, repo) {
  const d = holdDecisionOwn(hookJson, repo);
  let h = {}; try { h = JSON.parse(hookJson || '{}'); } catch { return d; }
  if (h.tool_name && h.tool_name !== 'Bash') return d;
  if (!SETS_ASK.test(withoutCommitMessages(h.tool_input && typeof h.tool_input.command === 'string' ? h.tool_input.command : ''))) return d;
  if (!d) return askSetsAsk();
  const o = d.hookSpecificOutput;
  // the closing "Approve only if ..." is said once, at the end, when the hold's own reason ends the same way
  const own = String(o && o.permissionDecisionReason || '').replace(` ${APPROVE_ONLY}`, '');
  return (o && o.permissionDecision === 'ask') ? { ...d, hookSpecificOutput: { ...o, permissionDecisionReason: `${own} ${ASK_WHY}` } } : d;
}
function holdDecisionOwn(hookJson, repo) {
  let h = {}; try { h = JSON.parse(hookJson || '{}'); } catch {}
  if (h.tool_name && h.tool_name !== 'Bash') return null;
  const cmd = withoutCommitMessages(h.tool_input && typeof h.tool_input.command === 'string' ? h.tool_input.command : '');
  // --allow records a person's decision to accept what the check could not prove; the agent typing it is not that.
  // Always asked, holds off or not: it is how a gamed verdict is cleared.
  // the whole command is judged (the third read of 0.2.10: judged part by part, a write that named the file only in a
  // reading part, as in `ls F | xargs sed -i`, went through); a read joined to another command is asked here
  if (namesHomeHolds(cmd) && !holdsReadsOnly(cmd)) return askHolds();
  if ((namesReleaseStore(cmd) && !releaseStoreReadsOnly(cmd)) || RELEASE_HOOK.test(cmd)) return askRelease();
  if (versionTagPush(cmd, h.cwd || repo || process.cwd(), repo)) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Sawbuck asks you first: this pushes a version tag by hand, and here the release lane pushes them, after your yes (sawbuck release). Approve only if you asked for it.' } };
  if (DETACH.test(cmd) || (RUNS_HOOK.test(cmd) && !readsCodeOnly(cmd)) || (namesRepoRecord(cmd) && !onlyReads(cmd))) return askOwn();
  const initAt = cmd.replace(/\\\n/g, ' '), afterInit = initAt.slice(Math.max(0, initAt.search(/\binit\b/)));   // npx -y is npx's yes, not init's
  if (INIT_MERGE.test(initAt) && !(/\s--dry-run\b/.test(afterInit) && !/\s(--yes|-y)\b/.test(afterInit))) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Sawbuck asks you first: init --merge changes this repository\'s settings and branch protection on GitHub. Approve only if you asked for it.' } };
  // a commit made by a background task lands after the end of the turn, where a commit is read as the person's own
  // (unless the task reports back first: then the prompt hook keeps the turn's baseline). Asked like the two above.
  if (h.tool_input && h.tool_input.run_in_background === true && BG_COMMIT.test(cmd)) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Sawbuck: this runs in the background and commits. A commit that lands after the turn has ended is not checked with the turn. Approve only if you asked for it; or have the agent commit in the turn.' } };
  if (ALLOW.test(cmd)) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Sawbuck: --allow records that a person accepts a change the check could not prove (a test, config or protected file changed). Approve only if you decided it, not the agent. A yes is kept as your reason for the check on the commit. It does not let an agent\'s own edit to a protected path stand at the end of the turn: to keep one, make that edit yourself.' } };
  // the files that run Sawbuck's hooks (L132), whether the holds are on or off; after the questions above, whose own
  // reasons it replaced (the 0.2.11 read), and before the outward holds, which a person may turn off. Only the plain reads
  // pass: a wider list of reads (git diff, log, show, rg) hid writes, and a pattern that refused a slash missed // and ../
  // (the second read of 0.2.11, taken back; watching the files themselves is 0.2.12's plan)
  if (HOOKS_FILE.test(cmd) && !holdsReadsOnly(cmd) && !hooksFileReadsOnly(cmd)) return askHooks();
  const name = outwardHold(cmd, repo);
  if (!name) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `Sawbuck asks you first: "${name}" ${repo && existsSync(join(repo, '.git')) ? 'goes outside this repo and ' : ''}cannot be taken back, so a person approves it. Say what it is for; ${ALLOWABLE.has(name) ? `to let only this one through, add "${name}" to holds.allow in ~/.sawbuck/config.json; ` : ''}to stop asking here, set {"holds":{"off":true}} in sawbuck.config.json.` } };
}
