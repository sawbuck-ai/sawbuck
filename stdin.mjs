// A hook's input, all of it, and no longer than it takes. Two faults this answers:
// - `readFileSync(0)` after `process.stdin.isTTY` gave up (EAGAIN) on an input the writer had not finished sending: over
//   about 150 KB, or 64 KB behind `cat |`, or a payload a moment late, a hook read nothing and asked nothing (found
//   2026-12-01). So the read waits for the rest.
// - A read that waits for the end waits for ever on a writer that sends its JSON and never closes the pipe (the second
//   read of the same day). So the read ends when what has arrived is one whole JSON value, and it has three limits: no
//   first byte in FIRST ms means no input; SILENCE ms with nothing more ends it with what there is; TOTAL ms ends it.
// Touching `process.stdin` is what makes a pipe non-blocking, which is what lets the limits work: done on purpose here.
import { readSync } from 'node:fs';
import { isatty } from 'node:tty';
const FIRST = +(process.env.SAWBUCK_STDIN_FIRST_MS) || 5000, SILENCE = +(process.env.SAWBUCK_STDIN_SILENCE_MS) || 20000, TOTAL = 55000;
const whole = (t) => { const s = t.trimEnd(); if (!s || !'}]"'.includes(s[s.length - 1])) return false; try { JSON.parse(s); return true; } catch { return false; } };
// Windows: readSync on a pipe blocks until the writer sends or closes it, and no timer can end that read, so a writer that
// sends nothing and never closes the pipe held a hook for ever (test: "no input took 20007 ms"). There the read is an event
// read, which the same three limits can end, and the synchronous readStdin below returns what it took. Other platforms
// keep the read below, which their non-blocking pipes already let the limits end.
let prefetched = null;
export function prefetchStdin() {
  if (process.platform !== 'win32' || isatty(0)) return Promise.resolve();
  return new Promise((resolve) => {
    const chunks = []; const t0 = Date.now(); let last = t0, size = 0, ended = false, timer = null;
    const onData = (c) => { chunks.push(c); size += c.length; last = Date.now(); if (whole(Buffer.concat(chunks).toString('utf8'))) finish(); };
    const finish = () => {
      if (ended) return; ended = true; clearInterval(timer);
      process.stdin.removeListener('data', onData); process.stdin.removeListener('end', finish); process.stdin.removeListener('error', finish);
      prefetched = Buffer.concat(chunks).toString('utf8');
      process.stdin.destroy();   // the hook has what it reads; a pipe left open would keep the process waiting
      resolve();
    };
    process.stdin.on('data', onData); process.stdin.once('end', finish); process.stdin.once('error', finish);
    timer = setInterval(() => {
      const now = Date.now();
      if (now - t0 > TOTAL || (size ? now - last > SILENCE : now - t0 > FIRST)) finish();
    }, 50);
  });
}
export function readStdin() {
  if (prefetched !== null) return prefetched;
  if (isatty(0)) return '';
  try { void process.stdin; } catch { /* a closed descriptor: the read below says so */ }
  const chunks = [], b = Buffer.alloc(65536), nap = new Int32Array(new SharedArrayBuffer(4)); const t0 = Date.now(); let last = t0, size = 0;
  const text = () => Buffer.concat(chunks).toString('utf8');
  for (;;) {
    let n;
    try { n = readSync(0, b, 0, b.length, null); }
    catch (e) {
      if (e && e.code === 'EAGAIN') {
        const now = Date.now();
        if (now - t0 > TOTAL || (size ? now - last > SILENCE : now - t0 > FIRST)) break;
        Atomics.wait(nap, 0, 0, 5); continue;
      }
      if (e && e.code === 'EOF') break;
      throw e;
    }
    if (!n) break;
    chunks.push(Buffer.from(b.subarray(0, n))); size += n; last = Date.now();
    // a short read is the end of what the writer has sent so far: if that is one whole JSON value, it is the input
    if (n < b.length && whole(text())) break;
  }
  return text();
}
