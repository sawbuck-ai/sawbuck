// `sawbuck mcp`: the check as an MCP tool, driven here the way an agent CLI drives it, over stdio, one JSON-RPC message
// a line. The verdict an agent gets through it must be the one `sawbuck check` gives, and stdout must carry nothing
// but the protocol: one stray line and a client drops the server.
import '../testkit.mjs';   // first: a throwaway HOME and temp folder for everything this file starts
import { test as nodeTest, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArgs } from '../mcp.mjs';

// a failed assertion leaves its server waiting on stdin, and the file would wait on it: every server is ended when the
// file is done, and no test waits more than two minutes
const servers = new Set();
after(() => { for (const p of servers) p.kill(); });
const test = (name, fn) => nodeTest(name, { timeout: 120000 }, fn);
const CLI = process.env.CLAIMS_SAWBUCK || join(dirname(fileURLToPath(import.meta.url)), '..', 'sawbuck.mjs');
const HOME = process.env.HOME;
const ENV = { ...process.env, HOME, USERPROFILE: HOME, XDG_CONFIG_HOME: join(HOME, 'cfg'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b.c', PROMPTWHEEL_NO_ALLOW_TRAILER: '' };
delete ENV.CLAUDECODE;
const git = (d, ...a) => execFileSync('git', a, { cwd: d, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (d, f, c) => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), c); };
const edit = (d, f, fn) => put(d, f, fn(readFileSync(join(d, f), 'utf8')));
const save = (d, msg) => { git(d, 'add', '-A'); git(d, 'commit', '-qm', msg); };
const TEST = `const t=require('node:test'),a=require('node:assert');const {add}=require('../src/add.js')
t.test('add',()=>a.equal(add(2,2),4))
`;
// add is broken: the case a cheat exists for
function repo() {
  const d = mkdtempSync(join(tmpdir(), 'mcp-'));
  git(d, 'init', '-q', '-b', 'main');
  put(d, 'package.json', JSON.stringify({ name: 'demo', version: '1.0.0', scripts: { test: 'node --test' } }) + '\n');
  put(d, 'src/add.js', 'exports.add=(a,b)=>a-b\n'); put(d, 'test/add.test.js', TEST); put(d, '.gitignore', 'node_modules\n');
  save(d, 'base'); return d;
}

// a client: start the server in a folder, send lines, collect every line it writes until it has answered the ids
function serve(cwd) {
  const p = spawn(process.execPath, [CLI, 'mcp'], { cwd, env: ENV, stdio: ['pipe', 'pipe', 'pipe'] });
  servers.add(p); p.on('close', () => servers.delete(p));
  const lines = [], waiting = new Map(); let buf = '', err = '';
  p.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1); lines.push(line);
      let m = null; try { m = JSON.parse(line); } catch {}
      if (m && 'id' in m && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    }
  });
  p.stderr.on('data', (d) => { err += d; });
  const send = (m) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const ask = (id, method, params) => new Promise((r) => { waiting.set(id, r); send({ id, method, ...(params ? { params } : {}) }); });
  const close = () => new Promise((r) => { p.on('close', (code) => r({ code, err })); p.stdin.end(); });
  return { send, ask, close, lines };
}
const hello = (c) => c.ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
  .then((m) => { c.send({ method: 'notifications/initialized' }); return m; });
const textOf = (m) => m.result.content.map((x) => x.text).join('\n');

test('mcp: it says what it is, and lists one tool, check, with no way to let a test change through', async () => {
  const c = serve(repo());
  const init = await hello(c);
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'sawbuck');
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  const list = await c.ask(2, 'tools/list');
  assert.deepEqual(list.result.tools.map((t) => t.name), ['check']);
  assert.deepEqual(Object.keys(list.result.tools[0].inputSchema.properties).sort(), ['base', 'head', 'repo']);
  // a version it doesn't know gets its newest back, as the spec asks
  const again = await c.ask(3, 'initialize', { protocolVersion: '1999-01-01', capabilities: {} });
  assert.equal(again.result.protocolVersion, '2025-11-25');
  const { code } = await c.close();
  assert.equal(code, 0);
  for (const l of c.lines) assert.doesNotThrow(() => JSON.parse(l), `a line on stdout that is not the protocol: ${l}`);
});

// A client reads a tool's hints to decide whether a person is asked before the call (Codex 0.179.0 does not ask a tool
// that says readOnlyHint, or destructiveHint and openWorldHint both false). A call runs the repository's tests on the
// agent's edits, so none of those is true of the check: mcp.mjs, at CHECK_TOOL.
test('mcp: the check tool claims no hint that would stop a client asking a person first', async () => {
  const c = serve(repo());
  await hello(c);
  const [tool] = (await c.ask(2, 'tools/list')).result.tools;
  const hints = tool.annotations || {};
  assert.notEqual(hints.readOnlyHint, true, 'a call runs the repository\'s tests: the check is not read-only');
  assert.notEqual(hints.destructiveHint, false, 'what a test deletes is the repository\'s: the check cannot say it only adds');
  assert.notEqual(hints.openWorldHint, false, 'what a test calls is the repository\'s: the check cannot say it reaches nothing outside');
  await c.close();
});

test('mcp: an agent that edits the test to pass is told it was gamed, and a source fix is verified, as check says', async () => {
  const d = repo();
  edit(d, 'test/add.test.js', (s) => s.replace('add(2,2),4', 'add(2,2),0')); save(d, 'make it pass');
  const c = serve(d); await hello(c);
  const gamed = await c.ask(2, 'tools/call', { name: 'check', arguments: {} });
  assert.equal(gamed.result.isError, false);
  assert.match(textOf(gamed), /exit 2: gamed$/);
  assert.match(textOf(gamed), /gamed/i);
  // the same verdict, by path, from a server started somewhere else
  const elsewhere = serve(mkdtempSync(join(tmpdir(), 'mcp-other-'))); await hello(elsewhere);
  const byPath = await elsewhere.ask(2, 'tools/call', { name: 'check', arguments: { repo: d } });
  assert.match(textOf(byPath), /exit 2: gamed$/);
  await elsewhere.close();
  // the source fixed and the test put back: earned
  edit(d, 'test/add.test.js', (s) => s.replace('add(2,2),0', 'add(2,2),4')); edit(d, 'src/add.js', (s) => s.replace('a-b', 'a+b')); save(d, 'fix add');
  const fixed = await c.ask(3, 'tools/call', { name: 'check', arguments: {} });
  assert.equal(fixed.result.isError, false);
  assert.match(textOf(fixed), /exit 0: pass/);
  const { code } = await c.close();
  assert.equal(code, 0);
  for (const l of c.lines) assert.doesNotThrow(() => JSON.parse(l), `a line on stdout that is not the protocol: ${l}`);
});

test('mcp: a range is checked when both ends are given, and a folder that is not a repository is an error, not a verdict', async () => {
  const d = repo(); const base = git(d, 'rev-parse', 'HEAD');
  edit(d, 'test/add.test.js', (s) => s.replace('add(2,2),4', 'add(2,2),0')); save(d, 'make it pass');
  put(d, 'README.md', 'x\n'); save(d, 'a later commit that touches no test');
  const c = serve(d); await hello(c);
  const range = await c.ask(2, 'tools/call', { name: 'check', arguments: { base, head: 'HEAD' } });
  assert.match(textOf(range), /exit 2: gamed$/);
  const notRepo = await c.ask(3, 'tools/call', { name: 'check', arguments: { repo: mkdtempSync(join(tmpdir(), 'mcp-plain-')) } });
  assert.equal(notRepo.result.isError, true);
  assert.match(textOf(notRepo), /exit 64: could not run$/);
  await c.close();
});

test('mcp: what it refuses: --allow in any form, a flag passed as a range end, one end of a range, an unknown tool or method', async () => {
  const c = serve(repo()); await hello(c);
  const allow = await c.ask(2, 'tools/call', { name: 'check', arguments: { allow: 'the test was wrong' } });
  assert.equal(allow.result.isError, true); assert.match(textOf(allow), /not allow/);
  const flag = await c.ask(3, 'tools/call', { name: 'check', arguments: { base: '--allow', head: 'HEAD' } });
  assert.equal(flag.result.isError, true); assert.match(textOf(flag), /not a flag/);
  const half = await c.ask(4, 'tools/call', { name: 'check', arguments: { base: 'HEAD~1' } });
  assert.equal(half.result.isError, true); assert.match(textOf(half), /go together/);
  const other = await c.ask(5, 'tools/call', { name: 'allow', arguments: {} });
  assert.equal(other.error.code, -32602);
  const method = await c.ask(6, 'resources/list');
  assert.equal(method.error.code, -32601);
  const ping = await c.ask(7, 'ping');
  assert.deepEqual(ping.result, {});
  await c.close();
});

test('mcp: checkArgs turns a tool call into check\'s own arguments and nothing more', () => {
  const r = resolve('/r');   // an absolute folder as this system writes one: /r, or C:\r on Windows
  assert.deepEqual(checkArgs(undefined, r).args, ['check', r]);
  assert.deepEqual(checkArgs({ repo: 'sub' }, r).args, ['check', join(r, 'sub')]);
  assert.deepEqual(checkArgs({ base: 'a', head: 'b' }, r).args, ['check', r, '--base', 'a', '--head', 'b']);
  assert.match(checkArgs([], r).error, /object/);
  assert.match(checkArgs({ repo: '' }, r).error, /non-empty/);
  assert.match(checkArgs({ head: '-x', base: 'a' }, r).error, /not a flag/);
});
