// pause.mjs: pause releases (SPEC-v2.md, property 6; the owner's word for it is lockdown), against stores of its own
// (release-lane-test.py's hold cases), in node:test.
//   node --test test/release/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kit } from './testkit.mjs';
import { pause, pauseOff, parseUntil } from '../../release/pause.mjs';
import { hook } from '../../release/approve.mjs';
import { held } from '../../release/state.mjs';

const K = kit('pause');
const two = (x) => String(x).padStart(2, '0');
const at = (secs) => { const d = new Date(Date.now() + secs * 1000); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const paused = (s) => JSON.parse(readFileSync(join(s.dir, 'paused.json'), 'utf8'));

// Reason: a pause only stops, so any session may write it down in the owner's words; it is kept as a file other
// machines and the sites' gates read.
test('a session may write a pause down, in the owner\'s words; paused.json holds its time and words', () => {
  const s = K.store(); let told;
  const line = pause(s, at(7200), 'not before 3pm', { env: K.inSession, onPause: (d) => { told = d; } });
  assert.match(line, /^releases are paused until .*"not before 3pm"/);
  assert.ok(held(s)); assert.equal(paused(s).said, 'not before 3pm'); assert.ok(paused(s).until > Date.now() / 1000);
  assert.equal(told.said, 'not before 3pm');
});

// Reason: a session may make a pause longer, never shorter, and never end it: those are the owner's.
test('a session cannot shorten a pause or end it; the owner can do both', () => {
  const s = K.store(); pause(s, at(7200), 'until 3pm', { env: K.inSession });
  assert.throws(() => pause(s, at(600), 'sooner', { env: K.inSession }), /longer, not shorter/);
  pause(s, at(10800), 'until 4pm', { env: K.inSession });
  assert.throws(() => pauseOff(s, { env: K.inSession }), /owner's own act/);
  assert.ok(held(s));
  pause(s, at(600), 'sooner after all', { env: K.ENV });
  assert.equal(paused(s).said, 'sooner after all');
  pauseOff(s, { env: K.ENV });
  assert.equal(held(s), null); assert.deepEqual(paused(s), {});
});

// Reason: a pause names a time that reads (YYYY-MM-DD HH:MM, or HH:MM for today) and is kept in the owner's words.
test('a pause needs a time that reads, still to come, and the owner\'s words', () => {
  const s = K.store();
  assert.throws(() => pause(s, 'tomorrow-ish', 'x', { env: K.ENV }), /YYYY-MM-DD HH:MM/);
  assert.throws(() => pause(s, at(7200), '  ', { env: K.ENV }), /owner's words/);
  assert.throws(() => pause(s, at(-7200), 'past', { env: K.ENV }), /has passed/);
  const d = new Date(Date.now() + 2 * 3600_000); if (d.getDate() === new Date().getDate()) {
    const t = parseUntil(`${two(d.getHours())}:${two(d.getMinutes())}`);
    assert.ok(Math.abs(t - d.getTime() / 1000) < 61);
  }
});

// Reason: 'hold off' typed by the owner, taken at the hook, ends the pause everywhere it is read.
test("'hold off' at the hook ends the pause, and paused.json says so", async () => {
  const s = K.store(); pause(s, at(7200), 'until 3pm', { env: K.ENV });
  const t = K.transcript(); t.user('hold off');
  await hook(s, JSON.stringify({ prompt: 'hold off', session_id: t.session, transcript_path: t.path }), { waitMs: 0 });
  assert.equal(held(s), null); assert.deepEqual(paused(s), {});
});
