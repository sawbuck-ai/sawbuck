// A hook's input, all of it. Asking `process.stdin.isTTY` first makes a piped stdin non-blocking, and readFileSync(0)
// then gives up (EAGAIN) on an input the writer has not finished sending: over about 150 KB a hook read nothing and
// asked nothing (the 0.2.12 regressions read, 2026-12-01). So: ask the descriptor, not the stream, and wait for the rest.
import { readSync } from 'node:fs';
import { isatty } from 'node:tty';
export function readStdin() {
  if (isatty(0)) return '';
  const chunks = [], b = Buffer.alloc(65536), nap = new Int32Array(new SharedArrayBuffer(4)); let waited = 0;
  for (;;) {
    let n;
    try { n = readSync(0, b, 0, b.length, null); }
    catch (e) {
      if (e && e.code === 'EAGAIN' && waited < 30000) { Atomics.wait(nap, 0, 0, 5); waited += 5; continue; }
      if (e && e.code === 'EOF') break;
      throw e;
    }
    if (!n) break;
    chunks.push(Buffer.from(b.subarray(0, n)));
  }
  return Buffer.concat(chunks).toString('utf8');
}
