// The plugin `sawbuck attach --opencode` writes to <repo>/.opencode/plugins/sawbuck.js. OpenCode loads every .js file there
// at its start and calls each export with { client, ... } (anomalyco/opencode docs/plugins.mdx and packages/plugin, tag
// v1.19.6, read 2026-12-18). The plugin holds no logic of its own: each hook hands its event to `sawbuck __opencode`,
// which answers as it does for Claude Code. OpenCode cannot hold a turn open (session.idle is fired and forgotten), so a
// gamed win comes back as the next message, sent through the plugin's client; a hook that throws stops the tool call.
// Every export of the file is called as a plugin, so it exports one function and nothing else.

/** The plugin's source: node and sawbuck by absolute path, and the repository it watches. */
export function opencodePlugin({ node, self, repo }) {
  return `// Sawbuck's hooks for OpenCode, written by \`sawbuck attach --opencode\`; \`sawbuck detach --opencode\` takes this file out.
// Each hook hands its event to sawbuck, which answers as it does for Claude Code: the check at the end of a turn (a gamed
// win comes back as the next message), the hold before an outward shell command, the undo ledger on edits.
import { spawn } from 'node:child_process';

const NODE = ${JSON.stringify(node)};
const SAWBUCK = ${JSON.stringify(self)};
const REPO = ${JSON.stringify(repo)};

function sawbuck(ev, input) {
  return new Promise((done) => {
    let out = '', p;
    try { p = spawn(NODE, [SAWBUCK, '__opencode', ev, REPO], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); } catch { done({}); return; }
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => done({}));
    p.on('close', () => { let j = {}; try { j = JSON.parse(out || '{}'); } catch {} done(j && typeof j === 'object' ? j : {}); });
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify(input));
  });
}
const textOf = (parts) => (Array.isArray(parts) ? parts : []).filter((x) => x && x.type === 'text' && typeof x.text === 'string' && !x.synthetic).map((x) => x.text).join('\\n');

export const SawbuckPlugin = async ({ client }) => ({
  'chat.message': async (input, output) => {
    await sawbuck('prompt', { session_id: input && input.sessionID, prompt: textOf(output && output.parts) });
  },
  'tool.execute.before': async (input, output) => {
    const r = await sawbuck('before', { session_id: input && input.sessionID, tool: input && input.tool, args: (output && output.args) || {} });
    if (r.deny) throw new Error(r.deny);
  },
  'tool.execute.after': async (input) => {
    await sawbuck('after', { session_id: input && input.sessionID, tool: input && input.tool, args: (input && input.args) || {} });
  },
  event: async ({ event }) => {
    if (!event || event.type !== 'session.idle') return;
    const id = event.properties && event.properties.sessionID; if (!id) return;
    const r = await sawbuck('idle', { session_id: id });
    if (r.prompt) { try { await client.session.prompt({ path: { id }, body: { parts: [{ type: 'text', text: r.prompt }] } }); } catch {} }
  },
});
`;
}
