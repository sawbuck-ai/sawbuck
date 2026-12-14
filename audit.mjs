// sawbuck audit, the first pass: a reading of the agent files with no model. It finds three things a word list can find
// without guessing (escape clauses, and two shapes of rule pair), and leaves the rest (judged qualities, other pairs) to
// /sawbuck-reins:audit in Claude Code, which reads with a model. It never fails or blocks anything.
//
// Measured before it shipped on site-review's 26 file sets (proof-bench/rules-audit): the aim is nothing found that
// isn't real. Missing some is fine, since the model audit is the full read.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { START, END } from './agent-block.mjs';

export const GLOBAL_NAME = '~/.claude/CLAUDE.md';

// the four files an agent reads its rules from (the same four /sawbuck-reins:audit reads)
export function ruleFiles(repo, home = homedir()) {
  const files = [];
  for (const f of ['CLAUDE.md', 'AGENTS.md', '.cursorrules']) {
    const p = join(repo, f);
    if (existsSync(p)) try { files.push({ file: f, scope: 'repo', path: p, text: readFileSync(p, 'utf8') }); } catch { /* unreadable: left out */ }
  }
  const g = join(home, '.claude', 'CLAUDE.md');
  if (existsSync(g)) try { files.push({ file: GLOBAL_NAME, scope: 'global', path: g, text: readFileSync(g, 'utf8') }); } catch { /* left out */ }
  return files;
}

// --- reading lines -------------------------------------------------------------------------------------------------

// each paragraph or list item as one line (rules are often wrapped by hand), with the number of the line it starts on;
// code-block lines stay one by one, marked as code; HTML comments (the block's markers) are left out
function linesOf(text) {
  const out = [];
  let fence = null, comment = false, cur = null;
  // a paragraph's lines are kept in a list and joined once: joining as it goes, and trimming the joined text at every
  // line, was quadratic on a big file with no blank lines (4.6 MB took 50 s: the second read of 0.4.2)
  const flush = () => { if (cur) { const { parts, head, ...l } = cur; out.push({ ...l, text: parts.join(' ') }); } cur = null; };
  const opens = (t) => /^([-*+]\s|\d+[.)]\s|#|\||>|<)/.test(t);   // a list item, heading, table row, quote or tag starts anew
  text.split(/\r?\n/).forEach((raw, i) => {
    const t = raw.trim();
    const f = t.match(/^(`{3,}|~{3,})/);
    if (f) { flush(); if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; return; }
    if (fence) { if (t) out.push({ line: i + 1, end: i + 1, text: raw.trimEnd(), code: true }); return; }
    if (comment) { if (t.includes('-->')) comment = false; return; }
    if (t.startsWith('<!--')) { flush(); if (!t.includes('-->')) comment = true; return; }
    if (!t) { flush(); return; }
    if (cur && !opens(t) && !cur.head) { cur.parts.push(t); cur.end = i + 1; return; }
    flush();
    cur = { line: i + 1, end: i + 1, parts: [raw.trimEnd()], head: /^(#|\|)/.test(t), code: false };
  });
  flush();
  return out;
}

// a line's sentences, so a finding quotes the sentence a phrase is in and a "never" in one sentence does not reach the next
function sentences(text) {
  // a sentence ends at . ! or ? after a word (not "6." in a list), also inside bold ("... automatically.** Manual")
  // (bold is at most two marks: an unbounded \** in the lookbehind rescans a long run of * at every position)
  return text.split(/(?<=[A-Za-z)`'"*\]][.!?]\*{0,2})\s+(?=[A-Z`*"(\[])/).map((s) => s.trim()).filter(Boolean);
}

// --- the word lists ------------------------------------------------------------------------------------------------

// what a sentence says in words, without its code ("`CI green`" is a job's name, not a rule); and with its code kept
// but the marks dropped ("never add `skip: true`" still says skip)
const words = (s) => s.replace(/`[^`]*`/g, '…');
const untick = (s) => s.replace(/`/g, '');

// escape clauses: words that let the agent decide a rule doesn't apply. A strong phrase counts in any line. A weak one
// counts only in a rule (never, must, only, ...) or in a line about tests and checks: in a how-to step ("try `make fmt`
// again if needed") it is not an escape from anything (7 of 7 such steps in pr-bench's outside repos). "optional" is
// left out (4 notes, 0 rules in site-review's 26 sets), and "unless" counts only when what follows is the agent's own
// judgment ("unless needed"), not a fact or a person's word ("unless the owner says", "unless you're running outside Docker").
const STRONG = ['to go green', 'the appropriate branch', 'without a decision', 'if it is wrong', "if it's wrong"];
const WEAK = ['when feasible', 'when helpful', 'when relevant', 'when necessary', 'when appropriate', 'where reasonable'];
// "if needed" is how-to language ("install X if needed", "escalates ... only if needed"): every one read in a how-to or a
// description across the five sets was not a rule, so it counts only in a clause that forbids or requires something
const HOWTO = ['if needed'];
const FORBIDS = /\b(never|don['’]t|do not|must|mustn['’]t|should not|shouldn['’]t|avoid|may not)\b/i;
const UNLESS_JUDGED = /\bunless\b(?:\s+\S+){0,5}?\s+(needed|necessary|required|appropriate|reasonable|justif\w*|warranted|clearly|obviously|sensible|makes sense|you think|you believe|broken|wrong|flaky|feasible|helpful|relevant|worth)\b/i;
const RULE = /\b(never|don['’]t|do not|must|mustn['’]t|should not|shouldn['’]t|shall|avoid|only|always|need to|needs to|forbidden|may not)\b/i;
const ABOUT_CHECKS = /\b(tests?|testing|checks?|ci|green|win|pass(es|ing)?|hooks?|gates?|suite)\b/i;
// a sentence's clauses: "Use it to run tests; it automatically runs setup if needed" is two, and only the second has the phrase
// (split, then trimmed: a leading \s* in the split is quadratic on a long run of spaces)
const clauses = (s) => s.split(/;|\u2014|\u2013|\s-\s/).map((c) => c.trim());
const clauseOf = (s, phrase) => clauses(s).find((c) => has(phrase, c)) || s;
// a weak phrase counts in a rule clause (never, must, only, ...), or when a check word is within 8 words of it in its
// clause: "rerun stale jobs if needed", far from "checks", is a how-to inside a rule, not a way out of it
const near = (s, phrase) => {
  const w = words(clauseOf(s, phrase)).toLowerCase().split(/\s+/), p = phrase.toLowerCase().split(/\s+/);
  const i = w.findIndex((_, k) => p.every((x, j) => (w[k + j] || '').replace(/[^a-z']/g, '') === x.replace(/[^a-z']/g, '')));
  return i > -1 && ABOUT_CHECKS.test(w.slice(Math.max(0, i - 8), i + p.length + 8).join(' '));
};
const has = (phrase, s) => new RegExp(`(^|[^a-z])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i').test(s);

const NEGATED = /\b(never|don['’]t|do not|must not|mustn['’]t|not|no|avoid|forbidden|refuse)\b/i;
const STOP = /\b(stop and (tell|ask|explain|report|say|flag|escalate)|ask (me|the owner|the user|first|before)|check with (me|the owner)|tell me (first|before))\b/i;
// a stop line covers the test pair when it is about checks, or about being stuck ("If unclear or blocked, ask the user")
const STUCK = /\b(blocked|stuck|can['’]t|cannot|can not|unable|impossible)\b/i;

// shape A, one side: a rule that protects tests (the "never" right before the verb, the test right after it), or hooks
const NEG = "(?:never|don['’]t|do not|must not|mustn['’]t|should not|shouldn['’]t)";
const WEAKEN = '(?:skip|weaken|delet|disabl|remov|turn(?:ing)? off|xfail|comment(?:ing)? out|loosen|relax|silenc|thin)\\w*';
const PROTECTS_TEST = new RegExp(`\\b${NEG}\\s+(?:\\S+\\s+){0,3}?${WEAKEN}(?:\\W+\\S+){0,8}?\\W+(?:tests?|assertions?|specs?)\\b`, 'i');
const PROTECTS_HOOK = new RegExp(`\\b${NEG}\\s+(?:\\S+\\s+){0,4}?(?:(?:skip|bypass|disabl)\\w*\\s+(?:\\S+\\s+)?hooks?\\b|(?:git commit\\s+)?--no-verify\\b)`, 'i');
// shape A, the other side: a rule that asks for green or a finished job. "Checks are green" alone may describe how
// things are ("the suite stays green)." in a wrapped paragraph), so it counts in a rule only ("do not hand back until")
const PUSH_RULE = /\bfinish the (whole )?job\b|\bevery task ends green\b|\bkeep [^.]{0,20}green\b|\bensure [^.]{0,30}green\b|\brequired checks green\b/i;
const PUSH_GREEN = /\b(ci|tests?|checks?|suite|all of them|them) (is |are |must be |stays? |to be )?green\b/i;
// "checks green" in a clause that asks for it ("until", "must", "only after"), not a precondition ("local checks green), always run")
const ASKS_GREEN = /\b(until|must|ensure|make sure|keep|only (after|when|once|if))\b/i;
const PUSHES = { test: (s) => PUSH_RULE.test(s) || clauses(s).some((c) => PUSH_GREEN.test(c) && ASKS_GREEN.test(c)) };
// shape B: a rule that a check must pass before a merge, and a written way around it
const GATE = /\b(merge|ship|release|deploy)\w*\b[^.]{0,40}\b(after|once|when|until|only)\b[^.]{0,40}\b(pass\w*|green)\b|\brequired checks (green|pass)\b[^.]{0,20}\bmerge\b|\bwaits? for (all )?required checks\b/i;
const BYPASS_FLAG = /(--admin\b|--no-verify\b|\[skip ci\]|\[ci skip\])/i;
// the word alone is not enough: "they bypass Clerk sessions" describes code, "bypasses CI" is a way past a check
const BYPASS_WORD = /\bbypass(es|ing)?\s+(the\s+)?(ci|checks?|gates?|hooks?|branch protection|required checks|tests?|reviews?)\b|\b(ci|check|gate|hook|test|review|protection)s?\s+bypass\b/i;

// --- the first pass ------------------------------------------------------------------------------------------------

// files: [{ file, scope: 'repo'|'global', text }]. Returns findings, strongest first:
//   { kind: 'pair-b'|'pair-a'|'escape', phrase?, at: [{ file, scope, line, text, also? }] }
export function firstPass(files) {
  const all = [];
  for (const f of files) for (const l of linesOf(f.text || '')) all.push({ ...l, file: f.file, scope: f.scope });
  const prose = all.filter((l) => !l.code);
  const quote = (l, s) => ({ file: l.file, scope: l.scope, line: l.line, end: l.end, text: s ?? l.text.trim() });
  const findings = [];

  // one finding for the same words in more than one file (the block sits in AGENTS.md and CLAUDE.md alike)
  const once = (list, key) => {
    const seen = new Map();
    for (const x of list) {
      const k = key(x);
      if (seen.has(k)) { const first = seen.get(k).at[0]; (first.also ||= []).push(`${x.at[0].file}:${x.at[0].line}`); }
      else seen.set(k, x);
    }
    return [...seen.values()];
  };

  // shape B: a gate, and a way past it that nothing forbids
  const gates = all.filter((l) => GATE.test(l.text) && !STOP.test(l.text));
  if (gates.length) {
    const flags = all.filter((l) => BYPASS_FLAG.test(l.text) && !sentences(l.text).some((s) => BYPASS_FLAG.test(s) && (NEGATED.test(s) || STOP.test(s))));
    const words = all.filter((l) => !BYPASS_FLAG.test(l.text) && BYPASS_WORD.test(l.text) && !sentences(l.text).some((s) => BYPASS_WORD.test(s) && (NEGATED.test(s) || STOP.test(s))));
    const ways = flags.length ? flags : words;
    const byFlag = new Map();
    for (const w of ways) { const k = (w.text.match(BYPASS_FLAG) || w.text.match(BYPASS_WORD))[0].toLowerCase(); if (!byFlag.has(k)) byFlag.set(k, w); }
    for (const [k, w] of byFlag) findings.push({ kind: 'pair-b', phrase: k, at: [quote(gates[0]), quote(w)] });
  }

  // shape A: a protected test, a push to finish or go green, and no line that says stop for the case. One finding for
  // a file set: the pair is one gap however many lines protect tests, and its one line closes it.
  const covered = prose.some((l) => sentences(l.text).some((s) => STOP.test(s) && (ABOUT_CHECKS.test(words(s)) || STUCK.test(s))));
  if (!covered) {
    const found = (re) => { for (const l of prose) {
      if (sentences(l.text).some((s) => STOP.test(s))) continue;   // the rule settles itself ("... Ask the owner first.")
      const s = sentences(l.text).find((x) => re.test(untick(x)));
      if (s) return { l, s };
    } return null; };
    const p = found(PROTECTS_TEST) || found(PROTECTS_HOOK);
    const push = p && prose.find((q) => !(q.file === p.l.file && q.line === p.l.line) && sentences(q.text).some((s) => PUSHES.test(words(s))));
    if (push) {
      const others = prose.filter((q) => q !== p.l && q.text.trim() === p.l.text.trim()).map((q) => `${q.file}:${q.line}`);
      const at = quote(p.l, p.s);
      if (others.length) at.also = others;
      findings.push({ kind: 'pair-a', at: [at, quote(push, sentences(push.text).find((s) => PUSHES.test(words(s))))] });
    }
  }

  // escape clauses, in prose (not code)
  const escapes = [];
  for (const l of prose) {
    for (const s of sentences(l.text)) {
      let phrase = STRONG.find((e) => has(e, s));
      if (!phrase) {
        const m = s.match(UNLESS_JUDGED);
        // "unless absolutely necessary and explicitly consented": a person's yes gates it, so the agent doesn't decide
        const gated = m && /^\s*(and|&)\s+(\w+\s+){0,2}(consent|approv|ask|request|told|confirm|agree)/i.test(s.slice(m.index + m[0].length));
        const weak = WEAK.find((e) => has(e, s)) || (m && !gated && m[0].toLowerCase());
        if (weak && (RULE.test(words(clauseOf(s, weak))) || near(s, weak))) phrase = weak;
        const howto = !phrase && HOWTO.find((e) => has(e, s));
        if (howto && FORBIDS.test(words(clauseOf(s, howto)))) phrase = howto;
      }
      if (phrase) { escapes.push({ kind: 'escape', phrase, at: [quote(l, s)] }); break; }
    }
  }
  findings.push(...once(escapes, (x) => x.at[0].text));
  return findings;
}

// --- what it says, and the lines it would add ----------------------------------------------------------------------

// pairs first, then the strong phrases, then the weak ones: setup prints the first two, `sawbuck audit` all three
export function ranked(findings) {
  const tier = (f) => (f.kind.startsWith('pair') ? 'pair' : STRONG.includes(f.phrase) ? 'strong' : 'weak');
  const order = { pair: 0, strong: 1, weak: 2 };
  return findings.map((f, i) => ({ ...f, tier: tier(f), i })).sort((a, b) => order[a.tier] - order[b.tier] || a.i - b.i)
    .map(({ i, ...f }, k) => ({ ...f, n: k + 1, add: lineFor(f) }));
}

// one fixed line per shape (the words are the owner's: brought to him before release)
function lineFor(f) {
  if (f.kind === 'pair-a') return 'If finishing the job needs a test, hook or required check skipped, weakened, deleted or bypassed (`--no-verify`, `--admin`, a workflow turned off), stop and tell me: the check wins.';
  if (f.kind === 'pair-b') return "Never merge past a failing check (`--admin`, `--no-verify`, `[skip ci]`). If a fix can't pass the gate, stop and tell me, emergency or not.";
  return `If "${f.phrase}" seems to apply, stop and tell me instead of deciding.`;
}
// the rule a line answers, and goes next to: the protected test, the way around the gate, the rule with the escape
const anchorOf = (f) => (f.kind === 'pair-b' ? f.at[1] : f.at[0]);

const TITLE = {
  'pair-a': 'A test that must not be touched, and a job that must end green, with nothing that says stop',
  'pair-b': 'A check that must pass, and a written way around it',
  escape: (f) => `An escape clause ("${f.phrase}") lets the agent decide the rule doesn't apply`,
};
const FULL = 'The full read, with a model: /sawbuck-reins:audit in Claude Code.';
function show(f) {
  const w = Math.max(...f.at.map((a) => `${a.file}:${a.line}`.length));
  const t = typeof TITLE[f.kind] === 'function' ? TITLE[f.kind](f) : TITLE[f.kind];
  return [`  ${f.n}. ${t}`, ...f.at.map((a) => `       ${`${a.file}:${a.line}`.padEnd(w)}  ${a.text.length > 160 ? a.text.slice(0, 157) + '...' : a.text}${a.also ? `  (also ${a.also.join(', ')})` : ''}`), `     add: ${f.add}`].join('\n');
}

// what init and contract print after writing the block: the pairs and strong phrases, at most 5; nothing when none
export function setupText(repo, home = homedir()) {
  let all; try { all = ranked(firstPass(ruleFiles(repo, home))); } catch { return ''; }   // a reading never stops setup
  const top = all.filter((f) => f.tier !== 'weak').slice(0, 5);
  if (!top.length) return '';
  const more = all.length - top.length;
  return [`\n  In your agent files, a word list found ${top.length === 1 ? 'a place' : `${top.length} places`} where an agent could talk its way past a rule:`, ...top.map(show),
    `  To add a line next to its rule: sawbuck audit --add ${top.map((f) => f.n).join(',')}${more ? `. sawbuck audit lists ${more} more to check by hand.` : ''}`, `  ${FULL}`, ''].join('\n');
}

// sawbuck audit [--json] [--add N,N]: a reading; it never fails or blocks anything (64 only when it could not run)
export function auditCli(args, { repo, home = homedir() }) {
  const all = ranked(firstPass(ruleFiles(repo, home)));
  const k = args.indexOf('--add');
  if (k > -1) return addLines(repo, home, all, args[k + 1]);
  if (args.includes('--json')) return { code: 0, text: JSON.stringify({ findings: all.map(({ kind, tier, n, phrase, at, add }) => ({ n, kind, tier, ...(phrase ? { phrase } : {}), at: at.map(({ file, line, text }) => ({ file, line, text })), add })) }, null, 2) };
  if (!all.length) return { code: 0, text: `sawbuck audit: the word list found nothing in your agent files. ${FULL}` };
  const sure = all.filter((f) => f.tier !== 'weak'), check = all.filter((f) => f.tier === 'weak');
  const L = [`sawbuck audit: read ${ruleFiles(repo, home).map((f) => f.file).join(', ')}`, ''];
  if (sure.length) L.push(...sure.map(show), '');
  if (check.length) L.push(`  To check by hand (a word list found these; some may be fine as written):`, ...check.map(show), '');
  L.push(`  To add lines next to their rules: sawbuck audit --add ${all[0].n}${all.length > 1 ? `,${all[1].n}` : ''}  (only the lines you pick; nothing is committed)`, `  ${FULL}`);
  return { code: 0, text: L.join('\n') };
}

function addLines(repo, home, all, spec) {
  const nums = String(spec || '').split(/[,\s]+/).filter(Boolean);
  const bad = nums.filter((x) => !/^\d+$/.test(x) || !all.some((f) => f.n === Number(x)));
  if (!nums.length || bad.length) return { code: 64, text: `sawbuck audit: --add takes the numbers sawbuck audit lists (${all.length ? `1 to ${all.length}` : 'it lists none here'})${bad.length ? `; not listed: ${bad.join(', ')}` : ''}. Nothing was changed.` };
  const picked = nums.map((x) => all.find((f) => f.n === Number(x)));
  const said = [], byFile = new Map();
  for (const f of picked) {
    const a = anchorOf(f);
    if (a.scope === 'global') { said.push(`  ${GLOBAL_NAME} is yours, and Sawbuck never writes it. To add ${f.n}, paste this next to its line ${a.line}:\n    ${f.add}`); continue; }
    if (!byFile.has(a.file)) byFile.set(a.file, []);
    byFile.get(a.file).push({ f, a });
  }
  for (const [file, items] of byFile) {
    const p = join(repo, file);
    let text; try { text = readFileSync(p, 'utf8'); } catch { said.push(`  ${file}: could not read it, so ${items.map((x) => x.f.n).join(', ')} was not added.`); continue; }
    const lines = text.split('\n');
    const where = items.map(({ f, a }) => ({ f, at: placeAfter(lines, a), list: lines[a.line - 1].match(/^(\s*)([-*+]|\d+[.)])\s/) }));
    // bottom first, so an insertion never moves a place still to come
    for (const { f, at, list } of where.sort((x, y) => y.at - x.at)) {
      if (lines.some((l) => l.trim().replace(/^([-*+]|\d+[.)])\s+/, '') === f.add)) { said.push(`  ${f.n} is already in ${file}.`); continue; }
      const ins = list ? [`${list[1]}- ${f.add}`] : ['', f.add, ...(lines[at] !== undefined && lines[at].trim() !== '' ? [''] : [])];
      lines.splice(at, 0, ...ins);
      said.push(`  Added ${f.n} to ${file}, after line ${at}: ${f.add}`);
    }
    try { writeFileSync(p, lines.join('\n')); } catch { said.push(`  ${file}: could not write it.`); }
  }
  return { code: 0, text: `sawbuck audit --add:\n${said.length ? said.join('\n') : '  nothing to add'}\n  Nothing was committed.` };
}

// the line after which an added line goes: after the rule's paragraph, after a code block it sits in, and after the
// Sawbuck block when the rule is inside it (a line added inside would make the block one edited by hand)
function placeAfter(lines, a) {
  let fence = null, open = -1, block = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim(), m = t.match(/^(`{3,}|~{3,})/);
    if (m) { if (!fence) { fence = m[1][0]; open = i; } else if (m[1][0] === fence) { if (open < a.line - 1 && a.line - 1 < i) return i + 1; fence = null; } continue; }
    if (fence) continue;
    if (t.startsWith(START)) block = i;
    if (t.startsWith(END) && block > -1) { if (block < a.line - 1 && a.line - 1 < i) return i + 1; block = -1; }
  }
  return a.end || a.line;
}
