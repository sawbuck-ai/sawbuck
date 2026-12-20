// The agent CLIs on this machine, and which of them are wired in a repository: what `sawbuck init` at a terminal offers
// to wire (the one install, ask 2). An agent is on the machine when its own folder is in the home, so it has run here;
// a program on PATH that never ran has nothing to wire into yet, and a PATH differs between a terminal and a test.
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { OURS } from './repo-state.mjs';

const has = (f) => { try { return OURS.test(readFileSync(f, 'utf8')); } catch { return false; } };
const tracked = (repo, rel) => { try { execFileSync('git', ['-C', repo, 'ls-files', '--error-unmatch', '--', rel], { stdio: 'ignore' }); return true; } catch { return false; } };

/** [{ name, flags, wired, can }]: each agent CLI found here, the attach flags that wire it, whether it is wired in repo,
 *  and whether attach can wire it here (Gemini's and OpenCode's files are left alone where the team commits them). */
export function agentsHere(repo, env = process.env) {
  const home = env.HOME || env.USERPROFILE || homedir();
  const cfg = env.XDG_CONFIG_HOME || join(home, '.config');
  const all = [
    { name: 'Claude Code', dir: join(home, '.claude'), flags: [], wired: () => has(join(repo, '.claude', 'settings.local.json')) || has(join(repo, '.claude', 'settings.json')) || has(join(home, '.claude', 'settings.json')) },
    { name: 'Codex', dir: join(home, '.codex'), flags: ['--codex'], wired: () => has(join(repo, '.codex', 'hooks.json')) },
    { name: 'Gemini CLI', dir: join(home, '.gemini'), flags: ['--gemini'], wired: () => has(join(repo, '.gemini', 'settings.json')), can: () => !tracked(repo, '.gemini/settings.json') },
    { name: 'OpenCode', dir: join(cfg, 'opencode'), flags: ['--opencode'], wired: () => has(join(repo, '.opencode', 'plugins', 'sawbuck.js')), can: () => !tracked(repo, '.opencode/plugins/sawbuck.js') },
    { name: 'Cursor', dir: join(home, '.cursor'), flags: ['--cursor'], wired: () => has(join(repo, '.cursor', 'hooks.json')) },
  ];
  return all.filter((a) => existsSync(a.dir)).map((a) => ({ name: a.name, flags: a.flags, wired: a.wired(), can: a.can ? a.can() : true }));
}

/** "a", "a and b", "a, b and c" */
export const listed = (xs) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
