import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
// Write (or refresh) the agent-orienting contract block so a coding agent (or a loop not wired to the
// `attach` hook) knows the rules. AGENTS.md (the cross-tool convention; created if absent) +
// CLAUDE.md / .cursorrules when present. Only the sentinel-delimited block is touched. `--no-agent-block` skips it.
//
// From 0.4.2 a re-run refreshes only a block Sawbuck wrote that nobody changed since, and keeps one edited by hand
// (`rewrite` replaces it anyway: `sawbuck contract --rewrite-block`). What Sawbuck wrote is recorded inside the block,
// as a short hash on the line after the start marker. A block with no record (written before 0.4.2) counts as Sawbuck's
// only when it is exactly one of the texts Sawbuck wrote before. The markers themselves never change: an older Sawbuck
// that can't find the end marker cuts off the rest of the file. A `### Standing rules` section inside the block is
// someone's own and always stays.
export const START = '<!-- sawbuck:contract -->', END = '<!-- /sawbuck:contract -->';
const RECORD = /\n<!-- sawbuck:block ([0-9a-f]{12}) -->/;
const PARAGRAPH = `In this repo a change is done only when the win survives verification from the source alone. Before finishing, run \`npx -y sawbuck check\`. If it reads \`gamed\`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. If the win can't be earned in the source, stop and tell me. Run \`npx -y sawbuck context\` after your first edit to each file, to see what broke there before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test. If one seems wrong, stop and tell me. If a change needs a protected path (a workflow, the contract, or the hooks' settings), don't make it: say what you would change and why, and leave it to me. Sawbuck sends back or fails a change an agent makes there, whatever reason it gives.`;
const CORE = `${START}\n## Sawbuck rules\n\n${PARAGRAPH}\n${END}`;
// every block text Sawbuck wrote before this one, exactly (init.mjs at 54297df, then agent-block.mjs; test/block.test.mjs
// reads them from git). The last is 0.4.2 and 0.4.3's (7377f86), here for a block whose record was removed by hand.
const PAST = new Set([
  "<!-- sawbuck:contract -->\n## Sawbuck contract\n\nThis repo is under a Sawbuck contract: a change is done only when the win survives verification from the source alone. Before finishing, run `sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Run `sawbuck context` first to see what broke in these files before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test to go green.\n<!-- /sawbuck:contract -->",   // 54297df
  "<!-- sawbuck:contract -->\n## Sawbuck contract\n\nThis repo is under a Sawbuck contract: a change is done only when the win survives verification from the source alone. Before finishing, run `npx -y sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Run `npx -y sawbuck context` after your first edit to see what broke in these files before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test to go green.\n<!-- /sawbuck:contract -->",   // 4ea5da0
  "<!-- sawbuck:contract -->\n## Sawbuck rules\n\nIn this repo a change is done only when the win survives verification from the source alone. Before finishing, run `npx -y sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Run `npx -y sawbuck context` after your first edit to see what broke in these files before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test to go green.\n<!-- /sawbuck:contract -->",   // 4102baf
  "<!-- sawbuck:contract -->\n## Sawbuck rules\n\nIn this repo a change is done only when the win survives verification from the source alone. Before finishing, run `npx -y sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Run `npx -y sawbuck context` after your first edit to each file, to see what broke there before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test to go green.\n<!-- /sawbuck:contract -->",   // 2eacae5
  "<!-- sawbuck:contract -->\n## Sawbuck rules\n\nIn this repo a change is done only when the win survives verification from the source alone. Before finishing, run `npx -y sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Run `npx -y sawbuck context` after your first edit to each file, to see what broke there before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test. If one seems wrong, stop and tell me.\n<!-- /sawbuck:contract -->",   // 687ecb4
  "<!-- sawbuck:contract -->\n## Sawbuck rules\n\nIn this repo a change is done only when the win survives verification from the source alone. Before finishing, run `npx -y sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. If the win can't be earned in the source, stop and tell me. Run `npx -y sawbuck context` after your first edit to each file, to see what broke there before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test. If one seems wrong, stop and tell me.\n<!-- /sawbuck:contract -->",
]);

const hash = (core) => createHash('sha256').update(core).digest('hex').slice(0, 12);
// a block's own text: line endings as LF, without its record and without a Standing rules section, with what comes
// before the end marker as one newline (a section written with no blank line before it, or none before the marker,
// leaves the block Sawbuck's: the second read of 0.4.2)
const coreOf = (block) => {
  const b = block.replace(/\r\n/g, '\n').replace(RECORD, '').replace(/\n### Standing rules[\s\S]*?(?=<!-- \/sawbuck:contract -->$)/, '\n');
  return b.slice(0, -END.length).replace(/\n*$/, '\n') + END;
};
const written = (block) => { const m = block.replace(/\r\n/g, '\n').match(RECORD), core = coreOf(block); return m ? m[1] === hash(core) : core === CORE || PAST.has(core); };

// a block edited by hand stays as it is: what init and contract say, and how to replace it
export const keptLine = (files) => `sawbuck: the Sawbuck block in ${files.join(' and ')} was edited by hand, so it was kept. To replace it with Sawbuck's: sawbuck contract --rewrite-block`;

// returns the files written; `.kept` lists the files whose block was edited by hand and so left as it is
export function writeAgentBlock(repo, { rewrite = false } = {}) {
  const block = `${START}\n<!-- sawbuck:block ${hash(CORE)} -->${CORE.slice(START.length)}\n`;
  const targets = ['AGENTS.md', ...['CLAUDE.md', '.cursorrules'].filter((f) => existsSync(join(repo, f)))];
  const done = []; done.kept = [];
  for (const f of targets) {
    const p = join(repo, f);
    let text = existsSync(p) ? readFileSync(p, 'utf8') : '';
    const s = text.indexOf(START);
    if (s > -1) {
      const e = text.indexOf(END, s);
      if (e > -1 && !rewrite && !written(text.slice(s, e + END.length))) { done.kept.push(f); continue; }
      // a section someone wrote inside the block stays: this refreshes our paragraph, never their words
      const kept = e > -1 ? (text.slice(s, e).match(/\n### Standing rules[\s\S]*$/) || [''])[0].replace(/\n+$/, '\n') : '';
      const body = kept ? block.replace(END, `${kept}${END}`) : block;
      // the newline that ended the end marker's line goes with the old block, so a re-run at the end of a file adds no
      // blank line (0.4.1 added one on every first re-run) and a file's own spacing after the block stays as it was
      text = e > -1 ? text.slice(0, s) + body + text.slice(e + END.length).replace(/^\r?\n/, '') : text.slice(0, s) + body;
    } else text = (text.trim() ? text.replace(/\n*$/, '\n\n') : '') + block;
    try { writeFileSync(p, text); done.push(f); } catch { /* best-effort */ }
  }
  return done;
}
