// Pause releases: the release part of the one install (SPEC-v2.md, property 6), a port of release-lane.py's hold and
// mirror_pause. The owner's word for it is lockdown ("i meant we cant release until 3pm", 2026-12-09). Zero dependencies.
//
// Until a time, kept in his words, nothing is tagged or published (tag.mjs and after.mjs read it); requests, yeses and
// checks after release go on. Any session may write a pause down or make it longer, since it only stops; shortening
// or ending it is the owner's (from a terminal, or `pause off` or `hold off` typed in the session, taken at the hook). The pause is
// also written as paused.json beside the store, {until, said, at} or {}, the file other machines and the sites' gates
// read; `onPause` (optional) is told each change, for the install's switch to turn auto-merge off and on.
import { writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { held } from './state.mjs';

const inSession = (env = process.env) => Boolean(env.CLAUDECODE);
const now = () => Date.now() / 1000;

/** "YYYY-MM-DD HH:MM", or "HH:MM" for today, in local time: seconds, or an error that says how to write it. */
export function parseUntil(s) {
  const m = /^(?:(\d{4})-(\d{2})-(\d{2})\s+)?(\d{1,2}):(\d{2})$/.exec(String(s ?? '').trim());
  const bad = () => new Error('pause until "YYYY-MM-DD HH:MM" (or "HH:MM" for today) --said "the owner\'s words"');
  if (!m) throw bad();
  const d = new Date(); if (m[1]) d.setFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const h = Number(m[4]); const mi = Number(m[5]); if (h > 23 || mi > 59) throw bad();
  d.setHours(h, mi, 0, 0);
  if (m[1] && (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3]))) throw bad();
  return d.getTime() / 1000;
}

/** Write paused.json beside the store, and tell onPause. */
export function writePaused(store, opts = {}) {
  const h = store.get('hold', 0) ?? {};
  const doc = (h.until ?? 0) > now() ? { until: h.until, said: h.said ?? '', at: now() } : {};
  mkdirSync(store.dir, { recursive: true }); const p = join(store.dir, 'paused.json');
  writeFileSync(`${p}.tmp`, JSON.stringify(doc)); renameSync(`${p}.tmp`, p);
  opts.onPause?.(doc);
  return doc;
}

/** Pause releases until a time, in the owner's words. A session may make a pause longer, never shorter. */
export function pause(store, until, said, opts = {}) {
  const { env = process.env } = opts;
  const t = parseUntil(until);
  if (t <= now()) throw new Error(`${until} has passed: a pause names a time still to come`);
  if (!String(said ?? '').trim()) throw new Error('a pause is kept in the owner\'s words: --said "..."');
  const old = store.get('hold', 0)?.until ?? 0;
  if (inSession(env) && old > now() && t < old) throw new Error('a session may make a pause longer, not shorter: the owner does that in a terminal of their own');
  store.put('hold', 0, { until: t, said: String(said).trim(), at: now() });
  writePaused(store, opts);
  return held(store);
}

/** End the pause early: the owner's own act, never a session's (the owner types `pause off` or `hold off` in the session instead). */
export function pauseOff(store, opts = {}) {
  const { env = process.env } = opts;
  if (inSession(env)) throw new Error("ending the pause early is the owner's own act: `pause off` typed in the session, or in a terminal of their own: sawbuck pause off");
  store.put('hold', 0, {});
  writePaused(store, opts);
  return 'releases are not paused';
}
