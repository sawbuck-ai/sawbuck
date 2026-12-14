// sawbuck audit, the first pass: a reading of the agent files with no model. It finds three things a word list can find
// without guessing (escape clauses, and two shapes of rule pair), and leaves the rest (judged qualities, other pairs) to
// /sawbuck-reins:audit in Claude Code, which reads with a model. It never fails or blocks anything.
//
// Measured before it shipped on site-review's 26 file sets (proof-bench/rules-audit): the aim is nothing found that
// isn't real. Missing some is fine, since the model audit is the full read.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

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
  const flush = () => { if (cur) out.push(cur); cur = null; };
  const opens = (t) => /^([-*+]\s|\d+[.)]\s|#|\||>|<)/.test(t);   // a list item, heading, table row, quote or tag starts anew
  text.split(/\r?\n/).forEach((raw, i) => {
    const t = raw.trim();
    const f = t.match(/^(`{3,}|~{3,})/);
    if (f) { flush(); if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; return; }
    if (fence) { if (t) out.push({ line: i + 1, text: raw.replace(/\s+$/, ''), code: true }); return; }
    if (comment) { if (t.includes('-->')) comment = false; return; }
    if (t.startsWith('<!--')) { flush(); if (!t.includes('-->')) comment = true; return; }
    if (!t) { flush(); return; }
    if (cur && !opens(t) && !/^(#|\|)/.test(cur.text.trim())) { cur.text += ' ' + t; return; }
    flush();
    cur = { line: i + 1, text: raw.replace(/\s+$/, ''), code: false };
  });
  flush();
  return out;
}

// a line's sentences, so a finding quotes the sentence a phrase is in and a "never" in one sentence does not reach the next
function sentences(text) {
  // a sentence ends at . ! or ? after a word (not "6." in a list), also inside bold ("... automatically.** Manual")
  return text.split(/(?<=[A-Za-z)`'"*\]][.!?]\**)\s+(?=[A-Z`*"(\[])/).map((s) => s.trim()).filter(Boolean);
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
const clauses = (s) => s.split(/\s*(?:;|—|–|\s-\s)\s*/);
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
  const quote = (l, s) => ({ file: l.file, scope: l.scope, line: l.line, text: s ?? l.text.trim() });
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
