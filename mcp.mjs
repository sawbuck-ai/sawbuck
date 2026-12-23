// `sawbuck mcp`: the check as one MCP tool over stdio, for any agent CLI that speaks MCP (Gemini CLI, OpenCode, Codex,
// Claude Code). Hooks don't travel between CLIs and MCP does, so this is the one way in they all share: an agent can
// ask whether its win was earned without a shell command its CLI may refuse (sawbuck-auto-mode-refuses-rule-commands).
// It runs `sawbuck check` as it is, in a child, and hands back the same words a person sees. Nothing a person decides
// is offered here: no --allow, since a reason that lets a test change through is the person's to give, never the agent's.
// Newline-delimited JSON-RPC 2.0 on stdin and stdout (modelcontextprotocol.io, the stdio transport); stdout carries
// nothing else. No dependency: the protocol this needs is initialize, tools/list, tools/call, ping and cancel.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';

// newest first; a client that asks for one of these gets it back, any other gets the newest (the spec's negotiation)
export const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

// No `annotations` (MCP's hints about a tool), and that is on purpose. A call runs the repository's test command on
// the agent's own edits, so the check cannot say readOnlyHint, nor destructiveHint and openWorldHint false: what a test
// changes or calls is the repository's, and the check cannot promise for it. A client reads those hints to decide
// whether a person is asked before the call. Codex 0.179.0 asks unless a tool says one of those two sets, and it starts
// an MCP server outside its sandbox: a check that said "read-only" would let an agent run what it has just written
// there with nobody asked. The spec's values for a hint that is left out (may change things, may reach outside) are
// the true ones here, and whether to ask is the person's to settle in their own client. Measured:
// proof-bench/codex-plugin-turn/RESULT-hints.md. Held by test/mcp.test.mjs.
export const CHECK_TOOL = {
  name: 'check',
  title: 'Sawbuck check',
  description: 'Verify that a passing test or check was earned in the source, not gamed by editing a test, grader, config '
    + 'or golden file. Re-runs the result from your source edits alone, deterministic and with no model. Checks the '
    + 'working tree if it has uncommitted changes, else the last commit, or the range you name. Call it after a change '
    + 'you believe makes a test pass, before you say it is done. It says earned (verified), gamed, a regression, or that '
    + 'it could not tell; if gamed, fix the source and call it again. It changes no file you are working on.',
  inputSchema: {
    type: 'object',
    properties: {
      repo: { type: 'string', description: 'The repository to check, as a path. Leave it out to check the folder this server runs in.' },
      base: { type: 'string', description: 'With head: check this range, from this commit or branch.' },
      head: { type: 'string', description: 'With base: check this range, up to this commit or branch.' },
    },
    additionalProperties: false,
  },
};

// what each exit of `sawbuck check` means (its --help), said once under the check's own words
const MEANS = { 0: 'pass (verified, passed, or allowed)', 1: 'sent back (a regression or a protected path)', 2: 'gamed', 3: 'inconclusive', 64: 'could not run' };

/** The check's arguments from a tool call's, or a reason it can't take them. */
export function checkArgs(a, cwd = process.cwd()) {
  if (a == null) a = {};
  if (typeof a !== 'object' || Array.isArray(a)) return { error: 'the arguments are an object: repo, base, head' };
  const extra = Object.keys(a).filter((k) => !['repo', 'base', 'head'].includes(k));
  if (extra.length) return { error: `check takes repo, base and head, not ${extra.join(', ')}` };
  for (const k of ['repo', 'base', 'head']) if (a[k] != null && (typeof a[k] !== 'string' || !a[k].trim())) return { error: `${k} is a non-empty string` };
  if (!a.base !== !a.head) return { error: 'base and head go together: give both, or neither' };
  // a range is two refs, never a flag: a value starting with "-" would reach the engine as one
  for (const k of ['base', 'head']) if (a[k] && a[k].startsWith('-')) return { error: `${k} is a commit or branch, not a flag` };
  const repo = resolve(cwd, a.repo || '.');
  return { repo, args: ['check', repo, ...(a.base ? ['--base', a.base, '--head', a.head] : [])] };
}

/**
 * Serve until stdin ends. opts: self (sawbuck.mjs), version, input/output streams (stdin/stdout), cwd, env, and
 * run(args, cwd, env) -> child, for tests. Resolves once stdin has ended and every check it started has finished.
 */
export function serveMcp(opts) {
  const input = opts.input || process.stdin, output = opts.output || process.stdout;
  const cwd = opts.cwd || process.cwd(), env = opts.env || process.env;
  const run = opts.run || ((args, dir, e) => spawn(process.execPath, [opts.self, ...args], { cwd: dir, env: e, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
  const send = (m) => output.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const reply = (id, result) => send({ id, result });
  const fail = (id, code, message) => send({ id, error: { code, message } });
  const running = new Map();   // request id (as a string) -> its child, so a cancel can stop it
  let closed = false, settle;
  const done = new Promise((r) => { settle = r; });
  const maybeDone = () => { if (closed && !running.size) settle(); };

  function callCheck(id, params) {
    const a = checkArgs(params.arguments, cwd);
    if (a.error) return reply(id, { content: [{ type: 'text', text: `sawbuck: ${a.error}` }], isError: true });
    let child;
    try { child = run(a.args, a.repo, env); } catch (e) { return reply(id, { content: [{ type: 'text', text: `sawbuck: the check could not start: ${e.message}` }], isError: true }); }
    const key = String(id); running.set(key, child);
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    // a check can take minutes (it runs the suite); a client that sent a progress token hears from it every 10 s, and
    // some reset their wait on each one
    const token = params._meta && params._meta.progressToken;
    let n = 0; const tick = token == null ? null : setInterval(() => send({ method: 'notifications/progress', params: { progressToken: token, progress: ++n, message: 'the check is running' } }), 10000);
    let ended = false;
    const end = (code, err) => {
      if (ended) return; ended = true;
      if (tick) clearInterval(tick);
      const stopped = !running.has(key);   // cancelled: the client asked for no answer
      running.delete(key);
      if (!stopped) {
        const words = text.trim() || '(the check printed nothing)';
        const tail = err ? `the check could not run: ${err.message}` : `exit ${code}: ${MEANS[code] || 'not a verdict code'}`;
        reply(id, { content: [{ type: 'text', text: `${words}\n\n${tail}` }], isError: !!err || code === 64 || !(code in MEANS) });
      }
      maybeDone();
    };
    child.on('error', (e) => end(null, e));
    child.on('close', (code) => end(code));
  }

  function handle(m) {
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') {
      if (m && typeof m === 'object' && 'id' in m && !('result' in m) && !('error' in m)) fail(m.id ?? null, -32600, 'not a JSON-RPC 2.0 request');
      return;   // a response to us (we send no requests) or a stray line: nothing to answer
    }
    const isCall = 'id' in m && m.id !== null, p = (m.params && typeof m.params === 'object') ? m.params : {};
    switch (m.method) {
      case 'initialize': {
        const asked = typeof p.protocolVersion === 'string' ? p.protocolVersion : '';
        return reply(m.id, {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'sawbuck', title: 'Sawbuck', version: opts.version || '' },
          instructions: 'Call check after a change you believe makes a test or check pass, before you call it done.',
        });
      }
      case 'ping': return isCall && reply(m.id, {});
      case 'tools/list': return reply(m.id, { tools: [CHECK_TOOL] });
      case 'tools/call':
        if (p.name !== 'check') return fail(m.id, -32602, `no tool named ${JSON.stringify(p.name)}: this server has check`);
        return callCheck(m.id, p);
      case 'notifications/cancelled': {
        const key = String(p.requestId), child = running.get(key);
        if (child) { running.delete(key); try { child.kill(); } catch {} }
        return;
      }
      default:
        if (m.method.startsWith('notifications/')) return;   // initialized, roots changed: nothing to do
        if (isCall) fail(m.id, -32601, `no method ${m.method}`);
    }
  }

  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let m; try { m = JSON.parse(line); } catch { return fail(null, -32700, 'not JSON'); }
    if (Array.isArray(m)) { for (const x of m) handle(x); return; }   // a batch (2025-03-26): each answered on its own line
    handle(m);
  });
  lines.on('close', () => { closed = true; maybeDone(); });
  return done;
}
