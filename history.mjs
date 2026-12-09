// One reader for Claude Code history on this machine, so every feature counts the same way: side threads and meta lines
// are skipped, a line copied by a resumed session counts once, and sessions started in a temp folder are left out,
// because those are scripts and demos, not your work.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function typedText(message) {
  const c = message && message.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c) && c.length && c.every((b) => b.type === 'text')) return c.map((b) => b.text).join(' ');
  return null;
}

// A message the person types while the agent works is kept as an attachment (queued_command, origin human), never as a
// user row: it is handed on as one, so every feature reads it (the ctxtree session's brief of 2026-12-08: 26 of the
// owner's messages in 14 days, often corrections, were never read). Shapes read from this machine's transcripts first.
function typedWhileWorking(e) {
  const a = e.attachment;
  if (!a || a.type !== 'queued_command' || a.isMeta || !a.origin || a.origin.kind !== 'human' || typeof a.prompt !== 'string') return null;
  return { uuid: e.uuid, timestamp: e.timestamp || a.timestamp, sessionId: e.sessionId, cwd: e.cwd, type: 'user', queued: true, message: { role: 'user', content: a.prompt } };
}
// a user row that is not the person: another session's message, a background task's notice, a row a hook, the harness or a
// recording wrote
const notThePerson = (e) => (e.origin && (e.origin.kind === 'peer' || e.origin.kind === 'task-notification')) || ['hook', 'harness', 'recorded'].includes(e.rowSource);
// calls onSession() before each transcript and onEvent(e) for each line, and returns nothing
const SCRATCH_DIR = /^-(private-)?(tmp|var-folders)(-|$)|AppData-Local-Temp/;   // a project folder is named after the path the session started in
export function readHistory(root, { onSession = () => {}, onEvent }) {
  const seen = new Set();
  let dirs = []; try { dirs = readdirSync(root); } catch { return; }
  for (const d of dirs) {
    if (SCRATCH_DIR.test(d)) continue;
    let files = []; try { files = readdirSync(join(root, d)).filter((f) => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      let text = ''; try { text = readFileSync(join(root, d, f), 'utf8'); } catch { continue; }
      onSession();
      for (const line of text.split('\n')) {
        const queued = line.includes('"queued_command"');
        if (!queued && !line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
        let e; try { e = JSON.parse(line); } catch { continue; }
        if (e.isSidechain || e.isMeta) continue;
        if (e.type === 'attachment') { e = typedWhileWorking(e); if (!e) continue; }
        else if (e.type === 'user' && notThePerson(e)) continue;
        if (e.uuid) { if (seen.has(e.uuid)) continue; seen.add(e.uuid); }
        onEvent(e);
      }
    }
  }
  onSession();
}
