// For the tests only: a HOME of its own, git repositories each with a bare remote beside it, and Claude Code
// transcripts written row by row. Nothing here reads the real ~/.claude or ~/.sawbuck.
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { after } from 'node:test';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openStore } from '../../release/store.mjs';

export function kit(prefix) {
  const T = mkdtempSync(join(tmpdir(), `${prefix}-`));
  after(() => rmSync(T, { recursive: true, force: true }));   // the folders a file's tests made go when they end
  const HOME = join(T, 'home'); mkdirSync(HOME);
  writeFileSync(join(HOME, '.gitconfig'), '[user]\n\tname = t\n\temail = t@t\n[init]\n\tdefaultBranch = main\n');
  const ENV = { ...process.env, HOME, USERPROFILE: HOME, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(HOME, '.gitconfig') };
  delete ENV.GH_TOKEN; delete ENV.GITHUB_TOKEN; ENV.GH_HOST = 'gh.invalid';   // no case reaches GitHub: a real gh is given no login and no host of ours
  delete ENV.CLAUDECODE; delete ENV.CLAUDE_CODE_SESSION_ID;   // the cases stand for the owner at a terminal, unless they say otherwise
  const git = (d, ...a) => execFileSync('git', ['-C', d, ...a], { env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  let n = 0;
  const store = () => openStore(join(T, `state-${++n}`));
  const write = (d, files) => {
    for (const [k, v] of Object.entries(files)) { mkdirSync(dirname(join(d, k)), { recursive: true }); writeFileSync(join(d, k), typeof v === 'string' ? v : JSON.stringify(v)); }
  };
  // The repositories' own commands, as node lines: a POSIX shell and Windows' cmd both run them (no $, no backslash).
  const js = (code) => `node -e ${JSON.stringify(code)}`;
  const CAT = (f) => `node -p ${JSON.stringify(`require('fs').readFileSync('${f}', 'utf8').trim()`)}`;
  const EXISTS = (f) => js(`process.exit(require('fs').existsSync('${f}') ? 0 : 1)`);

  /** A repository with a bare remote: VERSION 1.2.3, a check that passes while `passes` is there. */
  function repo(manifest = {}, files = {}) {
    const name = `tool${++n}`; const d = join(T, name); const bare = join(T, `${name}.git`);
    mkdirSync(d); git(T, 'init', '-q', '--bare', '-b', 'main', bare); git(d, 'init', '-q', '-b', 'main');
    write(d, { VERSION: '1.2.3\n', passes: '', ...files, 'release.json': { name, version: CAT('VERSION'), preflight: [{ what: 'its tests', run: EXISTS('passes') }], ...manifest } });
    git(d, 'add', '-A'); git(d, 'commit', '-qm', 'one'); git(d, 'remote', 'add', 'origin', bare); git(d, 'push', '-q', 'origin', 'main');
    const r = { d, bare, name, g: (...a) => git(d, ...a), remoteTags: () => git(d, 'ls-remote', '--tags', bare), heads: () => git(d, 'ls-remote', '--heads', bare) };
    r.commit = (msg, more = {}) => { write(d, more); git(d, 'add', '-A'); git(d, 'commit', '-qm', msg); return r; };
    r.push = () => { git(d, 'push', '-q', 'origin', 'HEAD'); return r; };
    return r;
  }

  /** A transcript under HOME's ~/.claude/projects, as Claude Code writes one for a session. */
  function transcript(session = `sess-${++n}`) {
    const dir = join(HOME, '.claude', 'projects', '-some-project'); mkdirSync(dir, { recursive: true });
    const path = join(dir, `${session}.jsonl`); writeFileSync(path, '');
    const add = (row) => appendFileSync(path, `${JSON.stringify(row)}\n`);
    return {
      path, session, add,
      user(text, { origin = 'human', meta = false, uuid = `u${++n}` } = {}) { add({ type: 'user', uuid, isMeta: meta, origin: { kind: origin }, message: { role: 'user', content: text } }); return uuid; },
      enqueue(text) { add({ type: 'queue-operation', operation: 'enqueue', content: text }); },
      queued(text, origin = 'human') { const uuid = `q${++n}`; add({ type: 'attachment', uuid, attachment: { type: 'queued_command', origin: { kind: origin }, prompt: text } }); return uuid; },
      answer(question, label, { source = 'user_temporary', side = false, uuid = `a${++n}`, notes } = {}) {
        add({ type: 'user', uuid, isSidechain: side, permissionDecision: { decision: 'accept', source }, message: { role: 'user', content: [{ type: 'tool_result', content: 'answered' }] },
          toolUseResult: { questions: [{ question }], answers: { [question]: label }, annotations: notes ? { [question]: { notes } } : {} } });
        return uuid;
      },
    };
  }

  /** The Claude Code settings file with the prompt hook wired (or an empty one). */
  function settings(wired) {
    const p = join(T, `settings-${++n}.json`);
    writeFileSync(p, JSON.stringify(wired ? { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'npx -y sawbuck release hook' }] }] } } : {}));
    return p;
  }

  return { T, HOME, ENV, git, store, write, js, CAT, EXISTS, repo, transcript, settings, inSession: { ...ENV, CLAUDECODE: '1' } };
}
