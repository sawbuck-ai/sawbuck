// yes.mjs against transcripts of its own: the lane's cases of the owner's yes (release-lane-test.py), in node:test.
//   node --test test/release/
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firstLine, promptRows, atTheHook, answerRows, chose, typed } from '../../release/yes.mjs';

const made = []; const tmp = (p) => { const d = mkdtempSync(join(tmpdir(), p)); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });   // what the tests made goes when they end


const dir = tmp('yes-');
let n = 0;
const transcript = () => { const p = join(dir, `t${++n}.jsonl`); writeFileSync(p, ''); return p; };
const add = (p, row) => appendFileSync(p, JSON.stringify(row) + '\n');
const user = (p, text, { origin = 'human', meta = false, uuid = `u${++n}` } = {}) => { add(p, { type: 'user', uuid, isMeta: meta, origin: { kind: origin }, message: { role: 'user', content: text } }); return uuid; };
const answer = (p, q, a, { source = 'user_temporary', side = false, uuid = `a${++n}`, notes } = {}) => {
  add(p, { type: 'user', uuid, isSidechain: side, permissionDecision: { decision: 'accept', source }, message: { role: 'user', content: [{ type: 'tool_result', content: 'answered' }] },
    toolUseResult: { questions: [{ question: q }], answers: { [q]: a }, annotations: notes ? { [q]: { notes } } : {} } });
  return uuid;
};
const LINE = 'approve 12 ab34: ship it';
const Q = 'Release tool 1.2.3? Release request 12 at commit ab34cd56ef: the lane tags v1.2.3, which starts its publish.';
const YES = 'Approve 12 ab34';

test('firstLine: the first line, trimmed, of anything', () => {
  assert.equal(firstLine('  approve 1 abcd: go \nmore'), 'approve 1 abcd: go');
  assert.equal(firstLine(null), '');
});

test('at the hook: a line the owner typed is taken, with its row', async () => {
  const p = transcript(); const u = user(p, LINE);
  assert.deepEqual(await atTheHook(p, LINE, 0), ['typed', u]);
});

test('at the hook: the very line from another session (origin peer) is refused, so no peer can make a record', async () => {
  const p = transcript(); user(p, LINE, { origin: 'peer' });
  const [how, why] = await atTheHook(p, LINE, 0);
  assert.equal(how, null); assert.match(why, /another session/);
});

test("at the hook: a line in a task's notice, or a meta row, is refused", async () => {
  const p = transcript(); user(p, LINE, { origin: 'task-notification' });
  assert.equal((await atTheHook(p, LINE, 0))[0], null);
  const q = transcript(); user(q, LINE, { meta: true });
  assert.equal((await atTheHook(q, LINE, 0))[0], null);
});

test('at the hook: typed while a turn ran (put in the queue) is queued, and a row not on disk yet is pending', async () => {
  const p = transcript(); add(p, { type: 'queue-operation', operation: 'enqueue', content: LINE });
  assert.deepEqual(await atTheHook(p, LINE, 0), ['queued', null]);
  const q = transcript(); user(q, 'something else');
  assert.deepEqual(await atTheHook(q, LINE, 0), ['pending', null]);
});

test("the owner's choice, answered by them in the session, is their yes; a hook's answer, Not now, another wording or a side conversation is not", () => {
  const p = transcript();
  answer(p, Q, YES, { source: 'hook' }); answer(p, Q, 'Not now'); answer(p, Q.replace('Release', 'Releasing'), YES); answer(p, Q, YES, { side: true });
  assert.equal(answerRows(p).filter((r) => chose(r, Q, YES)).length, 0);
  const u = answer(p, Q, YES, { notes: 'after lunch' });
  const ok = answerRows(p).filter((r) => chose(r, Q, YES));
  assert.equal(ok.length, 1); assert.equal(ok[0].uuid, u); assert.equal(ok[0].notes, 'after lunch');
});

test('typed(): a choice is the yes only while that very row still holds it; a made-up row is refused', () => {
  const p = transcript(); const u = answer(p, Q, YES);
  assert.equal(typed({ how: 'answer', transcript: p, row: u, question: Q, line: YES }), true);
  assert.equal(typed({ how: 'answer', transcript: p, row: 'a-made-up', question: Q, line: YES }), false);
  assert.equal(typed({ how: 'answer', transcript: p, row: u, question: Q + ' (changed)', line: YES }), false);
});

test("typed(): a typed yes needs its row, of origin human, with the line; a pending one is found as the owner's row or queued command", () => {
  const p = transcript(); const u = user(p, LINE); const peer = user(p, LINE, { origin: 'peer' });
  assert.equal(typed({ how: 'typed', transcript: p, row: u, line: LINE }), true);
  assert.equal(typed({ how: 'typed', transcript: p, row: peer, line: LINE }), false);
  const q = transcript(); user(q, LINE, { origin: 'peer' });
  assert.equal(typed({ how: 'pending', transcript: q, line: LINE }), false);
  add(q, { type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'human' }, prompt: LINE } });
  assert.equal(typed({ how: 'pending', transcript: q, line: LINE }), true);
});

// Reason: runwatch's autopilot may press an answer for the owner after a countdown, and in the transcript it looks
// exactly like his; runwatch records it by the question's tool_use id (guess-log.jsonl kind "auto", autopilot.json kind
// "answers" ok true), and such an answer is never his yes.
test("an answer runwatch's autopilot pressed is not the owner's yes; one it did not press is", () => {
  const st = tmp('rw-'); const p = transcript(); const env = { RUNWATCH_STATE: st };
  const row = (q, a, tid) => { add(p, { type: 'user', uuid: `u-${tid}`, isSidechain: false, permissionDecision: { source: 'user_temporary' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: 'answered' }] }, toolUseResult: { answers: { [q]: a } } }); };
  row(Q, YES, 'toolu_auto'); row(Q, YES, 'toolu_pilot'); row(Q, YES, 'toolu_noKey'); row(Q, YES, 'toolu_owner');
  writeFileSync(join(st, 'guess-log.jsonl'), `${JSON.stringify({ kind: 'guess', tool_use_id: 'toolu_owner' })}\n${JSON.stringify({ kind: 'auto', tool_use_id: 'toolu_auto' })}\n`);
  writeFileSync(join(st, 'autopilot.json'), JSON.stringify([{ kind: 'answers', ok: true, tool_use_id: 'toolu_pilot' }, { kind: 'answers', ok: false, tool_use_id: 'toolu_noKey' }]));
  const ok = answerRows(p, env).filter((r) => chose(r, Q, YES)).map((r) => r.tid);
  assert.deepEqual(ok, ['toolu_noKey', 'toolu_owner']);
  assert.equal(typed({ how: 'answer', transcript: p, row: 'u-toolu_auto', question: Q, line: YES }, env), false);
  assert.equal(typed({ how: 'answer', transcript: p, row: 'u-toolu_owner', question: Q, line: YES }, env), true);
});

// Reason: the dialog's record of who answered is a string that starts with "user"; anything else there (a list like
// ["user_x"], an object, a number) is not that record, and must not read as the owner's by being turned into text
// (found by the Sawbuck session's first read of the port, 2026-12-10: String(["user_x"]) is "user_x").
test("an answer whose source is not a plain string is not the owner's", () => {
  const p = transcript();
  for (const source of [['user_x'], { toString: 'user' }, 7, null]) add(p, { type: 'user', uuid: `s${++n}`, isSidechain: false, permissionDecision: { source }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'answered' }] }, toolUseResult: { answers: { [Q]: YES } } });
  assert.equal(answerRows(p).filter((r) => chose(r, Q, YES)).length, 0);
  assert.deepEqual(answerRows(p).map((r) => r.source), ['', '', '', '']);
});

test('a transcript that is missing or holds broken lines reads as no rows, never as a yes', () => {
  assert.deepEqual(promptRows('/nonexistent/x.jsonl'), []);
  const p = transcript(); appendFileSync(p, '{not json\n');
  assert.deepEqual(answerRows(p), []);
  assert.equal(typed({ how: 'pending', transcript: p, line: LINE }), false);
});
