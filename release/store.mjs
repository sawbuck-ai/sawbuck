// The lane's store: the release part of the one install (SPEC-v2.md, "Notes for Node"), a port of release-lane.py's
// db, get, every, reserve, put and its history table. Zero dependencies, Node >=18 (so no node:sqlite).
//
// One JSON file per document, `<kind>-<id>.json` in the store's folder, holding {doc, history}: the document as last
// put, and every state it has had, oldest first. The kinds are the lane's: a request (req) and a release group (set)
// are numbered from 1; the pause (hold), the automatic rule (auto), npm's trusted-publisher record (trust) and the
// repositories a pause takes out of auto-merge (automerge, release/automerge.mjs) are one document each, id 0.
//  - A number is taken by creating its file exclusively, so two processes asking at one moment get two numbers.
//  - A save writes a file of its own and renames it over the document, so a reader sees the old document or the new,
//    never half of one; the save holds `<file>.lock` meanwhile, so two saves of one document lose neither's state.
//  - A document that is reserved and not yet written, or cleared ({}), reads as null, as the lane's empty row did.
//  - A broken document stops the read, naming its file: a request read as missing could be asked again and tagged twice.
import { mkdirSync, openSync, writeSync, fsyncSync, closeSync, readFileSync, renameSync, readdirSync, unlinkSync, statSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const KINDS = Object.freeze(['req', 'set', 'hold', 'auto', 'trust', 'automerge']);

/** The store's folder: SAWBUCK_RELEASE_STATE, else ~/.sawbuck/release (HOME, or USERPROFILE on Windows). */
export function defaultDir(env = process.env) {
  return env.SAWBUCK_RELEASE_STATE || join(env.HOME || env.USERPROFILE || homedir(), '.sawbuck', 'release');
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const idOf = (id) => (typeof id === 'number' ? (Number.isSafeInteger(id) && id >= 0 ? id : null) : /^\d{1,15}$/.test(String(id ?? '')) ? Number(id) : null);
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }   // EPERM: it lives, as another user
};

// What Windows answers when it refuses a file for a moment.
const REFUSED = ['EPERM', 'EACCES', 'EBUSY'];

// Windows refuses a rename over a file another process has open for a moment (a reader, an antivirus): try again briefly.
function replace(from, to) {
  for (let n = 0; ; n++) {
    try { return renameSync(from, to); } catch (e) {
      if (n >= 40 || !REFUSED.includes(e.code)) throw e;
      pause(25);
    }
  }
}

function writeWhole(path, text, flag) {
  const fd = openSync(path, flag);
  try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
}

// Take away a lock its holder left behind: only the very file that was judged, and one process at a time. Between a
// waiter's read of the lock and its look at the holder, that holder can leave and another process take the lock: an
// unlink by path alone then removes the live one, two saves run at once and one loses its state (78 of 80 kept, the
// Windows check of sawbuck#60, 2026-12-25).
function clearLeft(lock, seen) {
  const turn = lock + '.take';
  try { writeWhole(turn, String(process.pid), 'wx'); } catch {
    try { if (Date.now() - statSync(turn).mtimeMs > 5000) unlinkSync(turn); } catch { /* gone meanwhile */ }   // its taker died
    return;
  }
  try {
    if (statSync(lock).mtimeMs === seen.mtimeMs && readFileSync(lock, 'utf8') === seen.text) unlinkSync(lock);
  } catch { /* gone, or refused for a moment: the caller tries again */ } finally { try { unlinkSync(turn); } catch { /* already gone */ } }
}

/** The store in `dir` (made on first use). lockMs: how long a save waits on another's lock before it says so.
 *  platform: the system whose answers the lock expects (the tests' way to try Windows' on another system). */
export function openStore(dir = defaultDir(), { lockMs = 30_000, now = () => Date.now() / 1000, platform = process.platform } = {}) {
  const kindOk = (kind) => {
    if (!KINDS.includes(kind)) throw new Error(`store: no kind ${JSON.stringify(kind)}: the store keeps ${KINDS.join(', ')}`);
    return kind;
  };
  const file = (kind, id) => join(dir, `${kindOk(kind)}-${id}.json`);
  const ready = () => mkdirSync(dir, { recursive: true });

  function read(path) {
    let text;
    try { text = readFileSync(path, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    if (text === '') return { doc: {}, history: [] };   // reserved this instant, its first bytes not written yet
    try {
      const x = JSON.parse(text);
      if (!x || typeof x !== 'object' || typeof x.doc !== 'object' || !Array.isArray(x.history)) throw new Error('not {doc, history}');
      return x;
    } catch (e) {
      throw new Error(`store: ${path} does not read (${e.message}); it is left as it is: move it aside or mend it`);
    }
  }
  const docOf = (x) => (x && x.doc && Object.keys(x.doc).length ? x.doc : null);

  function locked(path, fn) {
    const lock = path + '.lock'; const end = Date.now() + lockMs;
    let refused = 0;   // since when the create has been refused, where Windows refuses one for a moment
    for (;;) {
      try { writeWhole(lock, String(process.pid), 'wx'); break; } catch (e) {
        if (e.code !== 'EEXIST') {
          // Windows now and then refuses the create outright (EPERM), where it should make the lock or say "there
          // already", when several processes take and leave it at one moment: 7 of 150 rounds of the store test's
          // load on the CI's Windows machine, 2026-12-20. Why is not known. It passes in a moment, so it is waited on
          // like a held lock. One that lasts is a folder that cannot be written: the error itself, as before.
          if (platform !== 'win32' || !REFUSED.includes(e.code)) throw e;
          refused = refused || Date.now();
          if (Date.now() - refused >= Math.min(lockMs, 2000)) throw e;
          pause(10 + Math.floor(Math.random() * 20));
          continue;
        }
      }
      refused = 0;
      let holder = NaN, age = 0, seen = null;
      try {
        const { mtimeMs } = statSync(lock); const text = readFileSync(lock, 'utf8');
        seen = { mtimeMs, text }; holder = Number(text); age = Date.now() - mtimeMs;
      } catch (e) {
        if (e.code === 'ENOENT' && Date.now() < end) continue;   // gone meanwhile: it is tried again at once
        // There and not read (another user's lock, or one on its way out): held, by a process not known. Waited on
        // below like any held lock, where before this went round with no pause and no end.
        holder = NaN; age = 0;
      }
      // A holder that is gone left it behind; so did one killed before it wrote its number (empty, a few seconds old).
      if ((Number.isInteger(holder) && holder > 0 && !alive(holder)) || (!holder && age > 5000)) {
        clearLeft(lock, seen);
        if (!existsSync(lock)) continue;
      }
      if (Date.now() >= end) throw new Error(`store: ${path} is held by process ${holder || '?'} (its lock ${lock}); waited ${lockMs} ms`);
      pause(10 + Math.floor(Math.random() * 20));
    }
    try { return fn(); } finally { try { unlinkSync(lock); } catch { /* already gone */ } }
  }

  return {
    dir,

    /** The document, or null: none, reserved and not written, cleared, or an id that is not a number. */
    get(kind, id) {
      const i = idOf(id); kindOk(kind);
      return i === null ? null : docOf(read(file(kind, i)));
    },

    /** Every written document of a kind, by number. */
    every(kind) {
      kindOk(kind);
      let names = [];
      try { names = readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const re = new RegExp(`^${kind}-(\\d+)\\.json$`);
      return names.map((n) => re.exec(n)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b)
        .map((i) => docOf(read(file(kind, i)))).filter(Boolean);
    },

    /** The next number of a kind, taken at once: its file is created here and no other process can take it. */
    reserve(kind) {
      kindOk(kind); ready();
      const re = new RegExp(`^${kind}-(\\d+)\\.json$`);
      let i = Math.max(0, ...readdirSync(dir).map((n) => re.exec(n)).filter(Boolean).map((m) => Number(m[1])));
      for (;;) {
        i += 1;
        try { writeWhole(file(kind, i), JSON.stringify({ doc: {}, history: [] }), 'wx'); return i; } catch (e) { if (e.code !== 'EEXIST') throw e; }
      }
    },

    /** Save a document whole; with a state, keep it in the history if it differs from the last one kept. */
    put(kind, id, doc, state) {
      const i = idOf(id); kindOk(kind);
      if (i === null) throw new Error(`store: the id ${JSON.stringify(id)} is not a number`);
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('store: a document is an object');
      ready(); const path = file(kind, i);
      locked(path, () => {
        const history = read(path)?.history ?? [];
        if (state && history.at(-1)?.state !== state) history.push({ state: String(state), at: now() });
        const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
        try { writeWhole(tmp, JSON.stringify({ doc, history }), 'w'); replace(tmp, path); } catch (e) { try { unlinkSync(tmp); } catch { /* never made */ } throw e; }
      });
    },

    /** Every state the document has had, oldest first: [{state, at}], at in seconds as the lane keeps it. */
    history(kind, id) {
      const i = idOf(id); kindOk(kind);
      return i === null ? [] : (read(file(kind, i))?.history ?? []).map((h) => ({ state: h.state, at: h.at }));
    },
  };
}
