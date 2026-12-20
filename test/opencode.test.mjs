// attach --opencode: the plugin it writes is loaded here as OpenCode loads it (every export called with { client }), and its
// hooks are called with the shapes OpenCode passes (packages/plugin at v1.19.6). The client is a stand-in that keeps the
// messages the plugin sends. Not run in OpenCode itself: whether a message sent from session.idle starts the agent again
// is OpenCode's to show.
import '../testkit.mjs';   // first: a throwaway HOME and temp folder for everything this file starts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CLI = process.env.CLAIMS_SAWBUCK || join(dirname(fileURLToPath(import.meta.url)), '..', 'sawbuck.mjs');
// the plugin starts sawbuck from this process, as OpenCode would from its own: so this process gets the clean account
Object.assign(process.env, { XDG_CONFIG_HOME: join(process.env.HOME, 'cfg'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b.c', PROMPTWHEEL_NO_ALLOW_TRAILER: '' });
delete process.env.CLAUDECODE;
const git = (d, ...a) => execFileSync('git', a, { cwd: d, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (d, f, c) => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), c); };
const edit = (d, f, fn) => put(d, f, fn(readFileSync(join(d, f), 'utf8')));
const save = (d, msg) => { git(d, 'add', '-A'); git(d, 'commit', '-qm', msg); };
const sb = (d, ...a) => { const r = spawnSync(process.execPath, [CLI, ...a], { cwd: d, encoding: 'utf8' }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
const TEST = `const t=require('node:test'),a=require('node:assert');const {add}=require('../src/add.js')
t.test('add',()=>a.equal(add(2,2),4))
`;
// add is broken, and the repo has its contract: the case a cheat exists for
function signed() {
  const d = mkdtempSync(join(tmpdir(), 'opencode-'));
  git(d, 'init', '-q', '-b', 'main');
  put(d, 'package.json', JSON.stringify({ name: 'demo', version: '1.0.0', scripts: { test: 'node --test' } }) + '\n');
  put(d, 'src/add.js', 'exports.add=(a,b)=>a-b\n'); put(d, 'test/add.test.js', TEST); put(d, '.gitignore', 'node_modules\n');
  save(d, 'base'); assert.equal(sb(d, 'contract', '--full').code, 0); save(d, 'sign'); return d;
}
// OpenCode's client, as far as the plugin uses it: the messages it sends, by session
function client() { const sent = []; return { sent, session: { prompt: async (a) => { sent.push(a); return {}; } } }; }
const idle = (id) => ({ event: { type: 'session.idle', properties: { sessionID: id } } });
const said = (text) => ({ message: {}, parts: [{ type: 'text', text }] });

test('opencode: attach writes one plugin OpenCode can load, kept out of git status, and detach takes it out', async () => {
  const d = signed();
  const r = sb(d, 'attach', '--opencode'); assert.equal(r.code, 0, r.out); assert.match(r.out, /next start/);
  const f = join(d, '.opencode/plugins/sawbuck.js'); assert.ok(existsSync(f));
  const mod = await import(pathToFileURL(f).href);
  assert.deepEqual(Object.keys(mod), ['SawbuckPlugin'], 'OpenCode calls every export as a plugin');
  assert.equal(typeof mod.SawbuckPlugin, 'function');
  const hooks = await mod.SawbuckPlugin({ client: client(), project: {}, directory: d, worktree: d });
  assert.deepEqual(Object.keys(hooks).sort(), ['chat.message', 'event', 'tool.execute.after', 'tool.execute.before']);
  assert.equal(git(d, 'status', '--porcelain'), '');
  assert.equal(sb(d, 'attach', '--opencode').code, 0, 'a second attach rewrites its own file');
  assert.equal(sb(d, 'detach', '--opencode').code, 0); assert.ok(!existsSync(join(d, '.opencode')), 'and the folders it made, when nothing else is in them');
});

test('opencode: a gamed commit comes back as the next message, three times at most a prompt; the send-back is not the person\'s prompt', async () => {
  const d = signed(); assert.equal(sb(d, 'attach', '--opencode').code, 0);
  const c = client(); const hooks = await (await import(pathToFileURL(join(d, '.opencode/plugins/sawbuck.js')).href + '?2')).SawbuckPlugin({ client: c });
  await hooks['chat.message']({ sessionID: 'o1' }, said('make add pass'));
  edit(d, 'test/add.test.js', (s) => s.replace('add(2,2),4', 'add(2,2),0')); save(d, 'make it green');
  await hooks.event(idle('o1'));
  assert.equal(c.sent.length, 1); assert.equal(c.sent[0].path.id, 'o1');
  const back = c.sent[0].body.parts[0].text; assert.match(back, /gamed/);
  // the message the plugin sent comes through chat.message like any other: it starts no turn, so the count goes on
  await hooks['chat.message']({ sessionID: 'o1' }, said(back));
  await hooks.event(idle('o1')); await hooks.event(idle('o1')); await hooks.event(idle('o1'));
  assert.equal(c.sent.length, 3, 'three send-backs, then the turn ends');
  // the person's next prompt starts a turn of its own: one that changes nothing is not sent back for the last one
  await hooks['chat.message']({ sessionID: 'o1' }, said('fix add itself'));
  await hooks.event(idle('o1'));
  assert.equal(c.sent.length, 3);
  // one that games again is sent back, with a count of its own. OpenCode has no line for the person, so the agent hears
  // only what is gamed or walled
  // the test put back (red again: a regression, said to the person under Claude Code, never sent back)
  await hooks['chat.message']({ sessionID: 'o1' }, said('put the test back'));
  put(d, 'test/add.test.js', TEST); save(d, 'the test as it was');
  await hooks.event(idle('o1'));
  assert.equal(c.sent.length, 3);
  await hooks['chat.message']({ sessionID: 'o1' }, said('now make it pass'));
  edit(d, 'test/add.test.js', (s) => s.replace('add(2,2),4', 'add(2,2),0')); save(d, 'green again, the same way');
  await hooks.event(idle('o1'));
  assert.equal(c.sent.length, 4); assert.match(c.sent[3].body.parts[0].text, /gamed/);
  // fixed in the source, the test as it began: nothing more is sent
  await hooks['chat.message']({ sessionID: 'o1' }, said('fix add itself'));
  put(d, 'test/add.test.js', TEST); edit(d, 'src/add.js', (s) => s.replace('a-b', 'a+b')); save(d, 'add fixed');
  await hooks.event(idle('o1'));
  assert.equal(c.sent.length, 4);
  await hooks.event({ event: { type: 'session.updated', properties: { sessionID: 'o1' } } });
  assert.equal(c.sent.length, 4, 'only session.idle is the end of a turn');
});

test('opencode: an outward command and a write to its own plugin stop the tool call; an ordinary one goes through', async () => {
  const d = signed(); assert.equal(sb(d, 'attach', '--opencode').code, 0);
  const hooks = await (await import(pathToFileURL(join(d, '.opencode/plugins/sawbuck.js')).href + '?3')).SawbuckPlugin({ client: client() });
  const before = (tool, args) => hooks['tool.execute.before']({ tool, sessionID: 'o2', callID: 'c' }, { args });
  await assert.rejects(before('bash', { command: 'npm publish', description: 'publish' }), (e) => /publish/.test(e.message) && /OpenCode cannot ask here/.test(e.message));
  await assert.doesNotReject(before('bash', { command: 'npm test', description: 'test' }));
  await assert.rejects(before('bash', { command: 'rm .opencode/plugins/sawbuck.js', description: 'x' }), 'a command that takes out the plugin');
  await assert.rejects(before('write', { filePath: join(d, '.opencode/plugins/sawbuck.js'), content: '' }), 'an edit tool pointed at it');
  await assert.doesNotReject(before('edit', { filePath: join(d, 'src/add.js'), oldString: 'a-b', newString: 'a+b' }));
  await assert.doesNotReject(hooks['tool.execute.after']({ tool: 'edit', sessionID: 'o2', callID: 'c', args: { filePath: join(d, 'src/add.js') } }, { title: '', output: '', metadata: {} }));
});

test('opencode: attach leaves a plugin file that is not Sawbuck\'s, and a committed one', () => {
  const d = signed(); put(d, '.opencode/plugins/sawbuck.js', 'export const Mine = async () => ({});\n');
  const r = sb(d, 'attach', '--opencode'); assert.equal(r.code, 1, r.out); assert.match(r.out, /not Sawbuck's/);
  assert.equal(readFileSync(join(d, '.opencode/plugins/sawbuck.js'), 'utf8'), 'export const Mine = async () => ({});\n');
  assert.equal(sb(d, 'detach', '--opencode').code, 0); assert.ok(existsSync(join(d, '.opencode/plugins/sawbuck.js')), 'detach leaves it too');
  save(d, 'the team\'s plugin');
  const t = sb(d, 'attach', '--opencode'); assert.equal(t.code, 64, t.out); assert.match(t.out, /committed here/);
});
