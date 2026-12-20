// private-write.mjs: write a file that only its owner can read. On POSIX that is mode 0600. Windows has no mode bits (the
// mode argument does nothing there), so the file's access list is cut down to the current user: inherited entries are
// removed, and only that user is granted. The file is made owner-only while it is empty and the text goes in after, so
// when that step fails (icacls, or chmod) the write throws with none of the text on disk.
import { writeFileSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';

export function ownerOnly(file) {
  if (process.platform !== 'win32') return chmodSync(file, 0o600);
  execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${userInfo().username}:F`], { stdio: 'ignore' });
}

// the mode alone only applies to a new file, so an existing one is set too, and before it holds the text
export function privateWrite(file, text) {
  writeFileSync(file, '', { mode: 0o600 });
  ownerOnly(file);
  writeFileSync(file, text);
}
