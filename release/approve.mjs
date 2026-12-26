// The owner's yes, recorded: the release part of the one install (SPEC-v2.md, property 1), a port of release-lane.py's
// approve, record_yes, ask_of, approve_answered, yes_holds and hook. Zero dependencies.
//
// A session never writes the owner's yes. A yes comes three ways, each the owner's own act:
//  - typed in the session as a message of its own, `approve <id> <code>: <words>`, taken by the UserPromptSubmit hook
//    (`sawbuck release hook`) from the transcript as it is then, and found again where it is used (the tag);
//  - a choice the owner answered in the session's dialog, with the question as `askOf` writes it, found in the
//    session's own transcript (`approve --answered`);
//  - in a terminal of their own (`sawbuck release approve <id> --said "..."`), which refuses inside a session.
// Release groups' yeses come with the groups.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { atTheHook, answerRows, chose, typed } from './yes.mjs';
import { save, stateOf, codeOf, held, heldElsewhere, howToSayYes, hookWired } from './state.mjs';
import { writePaused } from './pause.mjs';
import { groupLoad, groupCode, recordGroupYes } from './groups.mjs';

const plainCli = (a) => `sawbuck ${a}`;
export const YES_LINE = /^(approve|withdraw)\s+(S?\d+)\s+([0-9a-f]{4})\s*:\s*(\S.*?)\s*$/i;
export const HOLD_OFF = /^(?:sawbuck\s+)?((?:hold|pause)\s+off)\.?$/i;
/** Inside a Claude Code session (its Bash tool sets CLAUDECODE). */
export const inSession = (env = process.env) => Boolean(env.CLAUDECODE);

/** A request, or an error that says how to find one. */
export function load(store, id, cli = plainCli) {
  const r = store.get('req', id);
  if (!r) throw new Error(`no release request ${id} (${cli('release status')} lists them)`);
  return r;
}

/** The question and the one label that is a yes, for a request put to the owner as a choice in the session
 * (AskUserQuestion): written here word for word, and the answer is checked against them. */
export function askOf(r) {
  const code = codeOf(r);
  const question = `Release ${r.name} ${r.version}? Release request ${r.id} at commit ${String(r.commit).slice(0, 10)}: Sawbuck tags ${r.tag}, which starts its publish.`;
  const label = `Approve ${code}`;
  return { question, label, dialog: { question, header: `Release ${r.id}`, multiSelect: false, options: [
    { label, description: `${r.name} ${r.version}: tag ${r.tag} on ${String(r.commit).slice(0, 10)}, pushed to ${r.remote ?? 'origin'}` },
    { label: 'Not now', description: 'nothing is tagged; ask again when you like' },
  ] } };
}

/** Keep the yes on the request (its checks passed, words given, not withdrawn, not tagged unless its publish failed). */
export function recordYes(store, r, said, via, opts = {}) {
  const { cli = plainCli } = opts; const i = r.id;
  if (!r.ok) throw new Error(`release request ${i} did not pass its checks before release: there is nothing to approve`);
  if (!String(said ?? '').trim()) throw new Error('the yes is kept in the owner\'s own words: --said "..."');
  if (r.withdrawn) throw new Error(`release request ${i} was withdrawn: ask again (${cli(`release request ${r.repo}`)})`);
  if (r.tagged && (r.after_ok || !r.receipt)) throw new Error(`release request ${i} is tagged already${r.receipt ? '' : `: run its checks after release first (${cli(`release after ${i}`)})`}`);
  if (r.tagged) (r.yeses ??= []).push(r.approved);   // tagged, and its publish failed: a new yes, for the publish to run again
  r.approved = { said: String(said).trim(), at: Date.now() / 1000, ...(via ?? {}) };
  save(store, r, opts);
  return stateOf(r, store, opts);
}

/** The yes from a terminal of the owner's own: refused inside a session, which is told the line the owner gives. */
export function approve(store, id, said, opts = {}) {
  const { env = process.env, cli = plainCli, settings } = opts;
  const r = load(store, id, cli);
  if (inSession(env) && !opts.rehearsal) {
    throw new Error(`a session does not write the owner's yes for a release. The owner gives it: ${howToSayYes(codeOf(r), cli(`release approve ${r.id} --said "..."`), { wired: hookWired(settings), cli })}`);
  }
  return recordYes(store, r, said, null, opts);
}

/** The folder Claude Code keeps every session's transcript under. */
export const sessionsFolder = (env = process.env) => join(env.HOME || env.USERPROFILE || homedir(), '.claude', 'projects');

/** This session's transcript: <projects>/<folder>/<CLAUDE_CODE_SESSION_ID>.jsonl, or null. */
export function sessionTranscript(env = process.env, projects = sessionsFolder(env)) {
  const sid = String(env.CLAUDE_CODE_SESSION_ID ?? '');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(sid)) return null;
  let dirs = []; try { dirs = readdirSync(projects); } catch { return null; }
  for (const d of dirs) { const p = join(projects, d, `${sid}.jsonl`); if (existsSync(p)) return { path: p, session: sid }; }
  return null;
}

/** The owner's yes, chosen in a dialog the session put to them: found in this session's own transcript, the question
 * word for word, its yes label, and the dialog's record that a user answered it. No agent can write that row. */
export function approveAnswered(store, id, opts = {}) {
  const { env = process.env, cli = plainCli, projects } = opts;
  const r = load(store, id, cli); const { question, label } = askOf(r);
  const t = sessionTranscript(env, projects);
  if (!t) throw new Error('this session\'s transcript was not found (CLAUDE_CODE_SESSION_ID): approve --answered runs in the session that asked');
  const row = answerRows(t.path, env).reverse().find((x) => chose(x, question, label));
  if (!row) throw new Error(`no answer in this session chose "${label}" for release request ${id}'s question as Sawbuck asks it (${cli(`release ask ${id}`)}): nothing recorded`);
  return recordYes(store, r, `chose "${label}" in the session${row.notes ? ` (${row.notes})` : ''}`,
    { by: 'a choice the owner answered in the session', how: 'answer', session: t.session, transcript: t.path, row: row.uuid, line: label, question }, opts);
}

/** A yes the hook or a choice recorded must still be in the transcript as the owner's own act; a terminal's is as it was. */
export function yesHolds(r, what) {
  const a = r.approved ?? {};
  if (a.by && !typed(a)) throw new Error(`the yes recorded for request ${r.id} is not in the session's transcript as a message the owner typed: nothing is ${what}`);
}

/**
 * Claude Code's UserPromptSubmit hook: the owner's own message, which no agent can make it receive. Given the hook's
 * event (JSON text), returns what to print (an object) or null when the message is none of these first lines:
 *   approve 3 4baa: <words>    a yes for a request (its number and its commit's first 4 characters)
 *   withdraw 3 4baa: <why>     the yes for `withdraw`, which a session then runs
 *   hold off | pause off       ends the pause of releases
 */
export async function hook(store, text, opts = {}) {
  const { cli = plainCli, waitMs = 1000, now = () => Date.now() / 1000 } = opts;
  let ev; try { ev = JSON.parse(text || '{}'); } catch { return null; }
  const first = String(ev?.prompt ?? '').trim().split('\n', 1)[0].trim();
  const m = YES_LINE.exec(first); const off = HOLD_OFF.exec(first); const h = Boolean(off); const offLine = off ? off[1].toLowerCase().replace(/\s+/, ' ') : '';
  if (!m && !h) return null;
  const say = (you, agent) => ({ systemMessage: `sawbuck release: ${you}`, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `sawbuck release: ${agent}` } });
  const [how, row] = await atTheHook(ev.transcript_path, first, waitMs);
  if (!how) return say(`not recorded: ${row}`, `a line '${first}' reached Sawbuck's hook and was not taken: ${row}.`);
  if (h && how === 'pending') return say(`not taken yet: the session's transcript does not show '${offLine}' as your message yet: send it again`, `the owner's '${offLine}' reached Sawbuck's hook before its row was on disk; nothing was changed.`);
  const via = { by: "the prompt hook, from the owner's own message", session: ev.session_id, transcript: ev.transcript_path, line: first, how, ...(row ? { row } : {}) };
  try {
    if (h) {
      const other = heldElsewhere(opts.env ?? process.env);   // the release lane's own pause still holds the tag (the second read of 0.4.0)
      if (!held(store, now())) return say(other ? `Sawbuck's releases were not paused; ${other}` : 'releases were not paused', `the owner's message said '${offLine}', and Sawbuck's releases were not paused.${other ? ` ${other}.` : ''}`);
      store.put('hold', 0, {}); writePaused(store, opts);
      return say(other ? `your pause of Sawbuck's releases is ended; ${other}` : 'releases are no longer paused: you ended the pause', `the owner ended the pause of releases with their own message.${other ? ` ${other}.` : ''}`);
    }
    const [, actWord, target, codeWord, words] = m; const act = actWord.toLowerCase(); const code = codeWord.toLowerCase();
    if (target.toUpperCase().startsWith('S')) {   // a release group: its one yes, kept for every member
      const x = groupLoad(store, target, cli); const want = groupCode(store, x).split(' ')[1]; const S = target.toUpperCase();
      if (act !== 'approve') return say('a release group is withdrawn one release at a time: withdraw <id> <code>: <why>', "the owner's line named a release group for withdraw; nothing was recorded.");
      if (code !== want) return say(`not recorded: release group ${S}'s code is ${want}, the line named ${code}`, `the owner's yes for release group ${S} named the wrong code; nothing was recorded.`);
      recordGroupYes(store, x, words, via, opts);
      return say(`approved: release group ${S}, in your words: "${words}"`, `the owner's yes for release group ${S} (${x.members.map((m) => m.name).join(', ')}) was recorded by the prompt hook from their own message ("${words}"). Next: ${cli(`release tag ${S}`)}. Never write a yes yourself.`);
    }
    const r = load(store, target, cli);
    if (!String(r.commit).startsWith(code)) return say(`not recorded: release request ${target} is at ${String(r.commit).slice(0, 4)}, the line named ${code}`, `the owner's line named the wrong commit for release request ${target}; nothing was recorded.`);
    if (act === 'approve') {
      recordYes(store, r, words, via, opts);
      return say(`approved: ${r.name} ${r.version} (release request ${target}), in your words: "${words}"`,
        `the owner's yes for ${r.name} ${r.version} (release request ${target}, commit ${String(r.commit).slice(0, 10)}) was recorded by the prompt hook from their own message ("${words}"). Next: ${cli(`release tag ${target}`)}. Never write a yes yourself.`);
    }
    if (!r.tagged || r.withdrawn || r.after_ok) return say(`not recorded: release request ${target} has no tag that can be taken back`, `the owner asked to withdraw release request ${target}, which has no tag that can be taken back.`);
    r.withdraw_yes = { said: words, at: now(), ...via }; save(store, r, opts);
    return say(`recorded: withdraw ${r.tag}, in your words: "${words}"`, `the owner's word to take back ${r.tag} (release request ${target}) was recorded by the prompt hook from their own message ("${words}"). Next, within two hours: ${cli(`release withdraw ${target}`)}.`);
  } catch (e) {
    return say(`not recorded: ${e.message}`, `the owner's line '${first}' was not taken: ${e.message}`);
  }
}
