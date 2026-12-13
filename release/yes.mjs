// The owner's yes, read from a Claude Code transcript: the release part of the one install (SPEC-v2.md, property 1),
// a port of release-lane.py's prompt_rows, at_the_hook, answer_rows, chose and typed. Zero dependencies.
//
// A yes is one of two things, and no agent can make either:
//  - a line the owner typed, `approve <id> <code>: <words>`: a user row of origin human, not meta (or, typed while a
//    turn ran, a queued_command of origin human), found by the UserPromptSubmit hook and again where it is used;
//  - a choice he answered in the session's dialog: the answer row with its uuid, the question word for word, the
//    label, a source that is a user's, and not a side conversation.
// A peer session's message, a task's notice, a meta row, a hook's own answer: none of them is a yes.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const firstLine = (x) => String(x ?? '').trim().split('\n', 1)[0].trim();

function* rowsOf(path) {
  let text = '';
  try { text = readFileSync(path ?? '', 'utf8'); } catch { return; }
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { yield JSON.parse(l); } catch { /* a line that is not JSON is skipped, as the lane does */ }
  }
}

/** The rows that carry a message into the session, oldest first: typed (or pasted, or a peer's, or a notice), a queued
 * message as it was taken in, or as it was put in the queue. */
export function promptRows(path) {
  const rows = [];
  for (const d of rowsOf(path)) {
    const c = d?.message?.content; const a = d?.attachment ?? {};
    if (d.type === 'user' && typeof c === 'string') rows.push({ kind: 'user', origin: d?.origin?.kind ?? null, meta: Boolean(d.isMeta), line: firstLine(c), uuid: d.uuid ?? null });
    else if (d.type === 'attachment' && a.type === 'queued_command') rows.push({ kind: 'queued', origin: a?.origin?.kind ?? null, meta: false, line: firstLine(a.prompt), uuid: d.uuid ?? null });
    else if (d.type === 'queue-operation' && d.operation === 'enqueue') rows.push({ kind: 'enqueue', origin: null, meta: false, line: firstLine(d.content), uuid: null });
  }
  return rows;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** At the hook: the newest message row must be this very line, typed by the owner. Returns [how, uuid] with how
 * 'typed' (its row kept), 'queued' (typed while a turn ran) or 'pending' (the row is not on disk yet: Claude Code may
 * write it after its hooks; checked again where the yes is used), or [null, why]. */
export async function atTheHook(path, line, waitMs = 1000) {
  const end = Date.now() + waitMs;
  for (;;) {
    const rows = promptRows(path); const last = rows.at(-1);
    if (last && last.line === line) {
      if (last.kind === 'user' && last.origin === 'human' && !last.meta) return ['typed', last.uuid];
      if (last.kind === 'enqueue') return ['queued', null];
      return [null, `it came as ${last.origin === 'peer' ? 'another session' : last.origin ?? last.kind}'s message, not as your typing`];
    }
    if (Date.now() >= end) return ['pending', null];
    await sleep(100);
  }
}

/** Did runwatch's autopilot press this answer, and not the owner? It may answer a question for him after a countdown
 * (runwatch's brief, 2026-12-09), and in the transcript that answer looks exactly like his. runwatch keeps each answer it
 * makes by the question's tool_use id: guess-log.jsonl (kind "auto", never pruned) and autopilot.json (kind "answers",
 * ok true), in RUNWATCH_STATE or ~/.local/state/runwatch. Read only. */
export function runwatchAnswered(tid, env = process.env) {
  if (!tid) return false;
  const d = env.RUNWATCH_STATE || join(env.HOME || homedir(), '.local', 'state', 'runwatch');
  let log = ''; try { log = readFileSync(join(d, 'guess-log.jsonl'), 'utf8'); } catch { /* none */ }
  for (const l of log.split('\n')) {
    if (!l.includes(tid)) continue;
    try { const x = JSON.parse(l); if (x?.kind === 'auto' && x.tool_use_id === tid) return true; } catch { /* a broken line */ }
  }
  try { const a = JSON.parse(readFileSync(join(d, 'autopilot.json'), 'utf8')); return Array.isArray(a) && a.some((x) => x?.kind === 'answers' && x.ok === true && x.tool_use_id === tid); } catch { return false; }
}

/** The owner's answers to a choice put in the session: [{uuid, tid, auto, answers, source, side, notes}]; tid is the
 * question's tool_use id, auto whether runwatch pressed it. */
export function answerRows(path, env = process.env) {
  const rows = [];
  for (const d of rowsOf(path)) {
    const tr = d?.toolUseResult;
    if (d.type !== 'user' || !tr || typeof tr !== 'object' || !tr.answers || typeof tr.answers !== 'object' || Array.isArray(tr.answers)) continue;
    const notes = Object.values(tr.annotations ?? {}).filter((v) => v && typeof v === 'object' && v.notes).map((v) => String(v.notes)).join('; ');
    const c = d?.message?.content; const tid = Array.isArray(c) ? c.find((x) => x?.type === 'tool_result')?.tool_use_id ?? null : null;
    rows.push({ uuid: d.uuid ?? null, tid, auto: runwatchAnswered(tid, env), answers: tr.answers, source: typeof d?.permissionDecision?.source === 'string' ? d.permissionDecision.source : '', side: Boolean(d.isSidechain), notes });   // a string only: String(['user_x']) is 'user_x'
  }
  return rows;
}

/** A person's answer (the dialog's own record says a user decided), in the main conversation, naming the yes, and not
 * one runwatch's autopilot pressed. */
export const chose = (row, question, label) => row.answers[question] === label && row.source.startsWith('user') && !row.side && !row.auto;

/** Is the recorded yes still in the transcript as the owner's own act? Checked where the yes is used (the tag). */
export function typed(via, env = process.env) {
  if (via.how === 'answer') return answerRows(via.transcript, env).some((x) => x.uuid === via.row && chose(x, via.question, via.line));
  if (via.row) return promptRows(via.transcript).some((r) => r.uuid === via.row && r.kind === 'user' && r.origin === 'human' && !r.meta && r.line === via.line);
  for (const d of rowsOf(via.transcript)) {   // a pending yes: the line as a row of origin human, typed or queued
    const c = d?.message?.content; const a = d?.attachment ?? {};
    if (d.type === 'user' && d?.origin?.kind === 'human' && !d.isMeta && typeof c === 'string' && firstLine(c) === via.line) return true;
    if (d.type === 'attachment' && a.type === 'queued_command' && a?.origin?.kind === 'human' && firstLine(a.prompt) === via.line) return true;
  }
  return false;
}
