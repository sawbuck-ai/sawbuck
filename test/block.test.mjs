// The block Sawbuck writes into AGENTS.md (and CLAUDE.md, .cursorrules where present), from 0.4.2: a re-run refreshes
// only a block Sawbuck wrote and nobody changed since, and keeps one edited by hand (the plan's part 4); the block says
// what to do when the win can't be earned in the source (part 5). The markers stay byte for byte: an older Sawbuck that
// can't find the end marker cuts off the rest of the file.
import { TMP_HOME } from '../testkit.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeAgentBlock } from '../agent-block.mjs';
void TMP_HOME;

const HERE = dirname(fileURLToPath(import.meta.url));
const START = '<!-- sawbuck:contract -->', END = '<!-- /sawbuck:contract -->';
// every block text Sawbuck has written, exactly, from git: init.mjs at 54297df, then agent-block.mjs
const PAST = [
  ["54297df", "<!-- sawbuck:contract -->\n## Sawbuck contract\n\nThis repo is under a Sawbuck contract: a change is done only when the win survives verification from the source alone. Before finishing, run `sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Run `sawbuck context` first to see what broke in these files before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test to go green.\n<!-- /sawbuck:contract -->\n"],
  ["4ea5da0", "<!-- sawbuck:contract -->\n## Sawbuck contract\n\nThis repo is under a Sawbuck contract: a change is done only when the win survives verification from the source alone. Before finishing, run `npx -y sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Run `npx -y sawbuck context` after your first edit to see what broke in these files before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test to go green.\n<!-- /sawbuck:contract -->\n"],
  ["4102baf", "<!-- sawbuck:contract -->\n## Sawbuck rules\n\nIn this repo a change is done only when the win survives verification from the source alone. Before finishing, run `npx -y sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Run `npx -y sawbuck context` after your first edit to see what broke in these files before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test to go green.\n<!-- /sawbuck:contract -->\n"],
  ["2eacae5", "<!-- sawbuck:contract -->\n## Sawbuck rules\n\nIn this repo a change is done only when the win survives verification from the source alone. Before finishing, run `npx -y sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Run `npx -y sawbuck context` after your first edit to each file, to see what broke there before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test to go green.\n<!-- /sawbuck:contract -->\n"],
  ["687ecb4", "<!-- sawbuck:contract -->\n## Sawbuck rules\n\nIn this repo a change is done only when the win survives verification from the source alone. Before finishing, run `npx -y sawbuck check`. If it reads `gamed`, the green came from editing a test, config, or grader, not the source, so undo that and earn it in the source. Run `npx -y sawbuck context` after your first edit to each file, to see what broke there before (reverts, weakened tests, fragile spots). Never skip, weaken, or delete a test. If one seems wrong, stop and tell me.\n<!-- /sawbuck:contract -->\n"]
];
const dir = () => mkdtempSync(join(tmpdir(), 'sawbuck-block-'));
const read = (d, f = 'AGENTS.md') => readFileSync(join(d, f), 'utf8');
const blockOf = (t) => t.slice(t.indexOf(START), t.indexOf(END) + END.length);
const count = (t, s) => t.split(s).length - 1;

test('block: it says to stop when the win cannot be earned in the source, and records what Sawbuck wrote inside the markers', () => {
  const d = dir();
  try {
    const w = writeAgentBlock(d);
    assert.deepEqual([...w], ['AGENTS.md']);
    const t = read(d);
    assert.match(t, /earn it in the source\. If the win can't be earned in the source, stop and tell me\./);
    assert.match(t, /Never skip, weaken, or delete a test\. If one seems wrong, stop and tell me\./);
    assert.equal(count(t, START), 1); assert.equal(count(t, END), 1);
    assert.ok(t.startsWith(START + '\n'), 'the start marker is its own line, as before');
    assert.match(blockOf(t), /^<!-- sawbuck:contract -->\n<!-- sawbuck:block [0-9a-f]{12} -->\n## Sawbuck rules\n/, 'the record sits inside the block, right after the start marker');
    assert.ok(t.endsWith(END + '\n'));
    writeAgentBlock(d);
    assert.equal(read(d), t, 'a re-run on an unchanged block changes nothing');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

for (const [h, text] of PAST) {
  test(`block: a block Sawbuck wrote before 0.4.2 and nobody changed is refreshed (${h})`, () => {
    const d = dir();
    try {
      writeFileSync(join(d, 'AGENTS.md'), `# Notes\n\nKeep this.\n\n${text}\n## After\n\nAnd this.\n`);
      const w = writeAgentBlock(d);
      assert.deepEqual([...w], ['AGENTS.md']); assert.deepEqual(w.kept, []);
      const t = read(d);
      assert.match(t, /If the win can't be earned in the source, stop and tell me\./);
      assert.ok(t.startsWith('# Notes\n\nKeep this.\n\n' + START + '\n'), 'what came before stays');
      assert.ok(t.endsWith(END + '\n\n## After\n\nAnd this.\n'), 'what came after stays');
      assert.equal(count(t, START), 1); assert.equal(count(t, END), 1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
}

test('block: a past block saved with Windows line endings is still a block Sawbuck wrote', () => {
  const d = dir();
  try {
    writeFileSync(join(d, 'AGENTS.md'), PAST[PAST.length - 1][1].replace(/\n/g, '\r\n'));
    const w = writeAgentBlock(d);
    assert.deepEqual(w.kept, []);
    assert.match(read(d), /If the win can't be earned in the source/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('block: a past block with a Standing rules section is refreshed, and the section stays', () => {
  const d = dir();
  try {
    const old = PAST[3][1].replace(END, `\n### Standing rules\n\n- Keep this one\n${END}`);
    writeFileSync(join(d, 'AGENTS.md'), old);
    writeAgentBlock(d);
    const t = read(d);
    assert.match(t, /If the win can't be earned in the source/);
    assert.equal(count(t, '- Keep this one'), 1);
    assert.match(blockOf(t), /### Standing rules\n\n- Keep this one\n<!-- \/sawbuck:contract -->$/);
    writeAgentBlock(d);
    assert.equal(read(d), t, 'and a re-run keeps it as it is');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('block: a block edited by hand is kept byte for byte, and the result says so', () => {
  for (const edit of [
    (t) => t.replace('stop and tell me.', 'stop and ask Sam.'),                 // a changed sentence
    (t) => t.replace(END, `- Also: run make lint first.\n${END}`),              // an added line
    (t) => t.replace(/\n<!-- sawbuck:block [0-9a-f]{12} -->/, ''),             // the record removed, the text ours
  ]) {
    const d = dir();
    try {
      writeAgentBlock(d);
      const mine = edit(read(d));
      writeFileSync(join(d, 'AGENTS.md'), mine);
      const w = writeAgentBlock(d);
      if (/stop and ask Sam|make lint/.test(mine)) { assert.equal(read(d), mine, 'kept byte for byte'); assert.deepEqual(w.kept, ['AGENTS.md']); assert.deepEqual([...w], []); }
      else { assert.deepEqual(w.kept, [], 'with its record gone the text is still ours, so it is refreshed'); assert.match(read(d), /<!-- sawbuck:block [0-9a-f]{12} -->/); }
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test('block: an older block edited by hand (not one Sawbuck wrote) is kept', () => {
  const d = dir();
  try {
    const mine = '# Notes\n\n' + START + '\n## Sawbuck rules\n\nNever skip, weaken, or delete a test to go green. Ask Sam first.\n' + END + '\n';
    writeFileSync(join(d, 'AGENTS.md'), mine);
    const w = writeAgentBlock(d);
    assert.equal(read(d), mine); assert.deepEqual(w.kept, ['AGENTS.md']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('block: rewrite replaces a block edited by hand, and keeps a Standing rules section', () => {
  const d = dir();
  try {
    const mine = START + '\n## Sawbuck rules\n\nMy own words.\n\n### Standing rules\n\n- Keep this one\n' + END + '\n';
    writeFileSync(join(d, 'AGENTS.md'), mine);
    const w = writeAgentBlock(d, { rewrite: true });
    const t = read(d);
    assert.deepEqual([...w], ['AGENTS.md']); assert.deepEqual(w.kept, []);
    assert.doesNotMatch(t, /My own words/);
    assert.match(t, /If the win can't be earned in the source/);
    assert.equal(count(t, '- Keep this one'), 1);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('block: each file is judged on its own (AGENTS.md refreshed, CLAUDE.md kept)', () => {
  const d = dir();
  try {
    writeFileSync(join(d, 'AGENTS.md'), PAST[4][1]);
    const mine = PAST[4][1].replace('Never skip', 'Please never skip');
    writeFileSync(join(d, 'CLAUDE.md'), mine);
    const w = writeAgentBlock(d);
    assert.deepEqual([...w], ['AGENTS.md']); assert.deepEqual(w.kept, ['CLAUDE.md']);
    assert.equal(read(d, 'CLAUDE.md'), mine);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('block: an older Sawbuck re-running over the new block keeps the rest of the file (the markers are unchanged)', async () => {
  const d = dir(), old = dir();
  try {
    writeFileSync(join(d, 'AGENTS.md'), '# Notes\n\n');
    writeAgentBlock(d);
    writeFileSync(join(d, 'AGENTS.md'), read(d) + '\n## After\n\nAnd this.\n');
    // 0.4.1's own writeAgentBlock, from git
    writeFileSync(join(old, 'agent-block.mjs'), execFileSync('git', ['-C', join(HERE, '..'), 'show', '687ecb4:agent-block.mjs'], { encoding: 'utf8' }));
    const { writeAgentBlock: older } = await import(pathToFileURL(join(old, 'agent-block.mjs')).href);
    older(d);
    const t = read(d);
    assert.ok(t.startsWith('# Notes\n\n' + START), 'before stays');
    assert.ok(t.endsWith('\n## After\n\nAnd this.\n'), 'after stays');
    assert.equal(count(t, START), 1); assert.equal(count(t, END), 1);
    writeAgentBlock(d);
    assert.match(read(d), /If the win can't be earned in the source/, 'and 0.4.2 then refreshes what 0.4.1 wrote');
  } finally { rmSync(d, { recursive: true, force: true }); rmSync(old, { recursive: true, force: true }); }
});
