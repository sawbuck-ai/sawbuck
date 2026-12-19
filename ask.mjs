// A protected path that asks the person in the session (0.2.15; proof-bench/ask-protected: RESULT.md measured, BUILD-PLAN.md
// planned, his yes of 2026-12-02 to its recommendations: off unless a person turns it on, rule by rule).
//
// Without this, an agent's change to a protected path is sent back at the end of every turn until it is undone, and the
// way through is the person's own hands. With a rule set to ask (`sawbuck contract --ask <rule>`, typed by the person),
// an edit tool's change to a path under it asks the person first, through the harness's own permission prompt, which the
// agent cannot answer. A yes makes the change the person's, as if they had made it before the prompt: the end of the turn
// spares it by its content (sawbuck-hook.mjs, 2b), and the next prompt's baseline takes it in.
//
// What a yes is: not the PreToolUse (its permission_mode said `default` both where a prompt was shown and under
// `claude -p`, where none can be), but the PostToolUse for the same tool_use_id, which in five sessions came only after a
// person's Yes; under `-p` the ask became a denial with no PostToolUse. Asked only in the modes where asking was seen
// (default, acceptEdits, auto): in bypass or dontAsk mode, a mode this does not know, a harness that sends no mode
// (Codex, Copilot, Cursor), or with enforcement off, nothing is asked and the wall stands as before.
//
// Never for Sawbuck's own files (the contract, the lock, its packs and record, the hooks' files): an agent must not be
// one prompt from loosening what checks it. The rules read are the ones the turn began with (the guard's copy), so an
// agent that sets a rule to ask in the middle of a turn changes nothing in that turn, and the contract edit is sent back.
//
// Kept in the guard (.git/sawbuck/guard.json) through the wall's own code: `asked` (tool_use_id -> file) between the two
// hooks, and `approved` (file -> the content's hash) for the end of the turn. A record rewritten by hand to say a person
// approved copies a person's yes: guard.mjs names that open case, and the hold asks before a command that names the guard.
// No model, no network. Never throws.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { readGuard, writeGuard } from './guard.mjs';
import { hashOf, globToRe } from './contract.mjs';
import { EDIT_TOOLS, relFile } from './undo.mjs';

export const ASK_MODES = new Set(['default', 'acceptEdits', 'auto']);
const GATE = [/^promptwheel\.config\.json$/, /^sawbuck\.config\.json$/, /^promptwheel\.lock\.json$/, /^\.promptwheel\//, /^\.sawbuck\//,
  /^\.claude\/settings(\.local)?\.json$/, /^\.github\/hooks\//, /^\.cursor\/hooks\.json$/, /^\.codex\//, /^\.gemini\/settings\.json$/, /^\.opencode\/plugins?\//];
const GATE_SAMPLES = ['promptwheel.config.json', 'sawbuck.config.json', 'promptwheel.lock.json', '.promptwheel/packs/x.json', '.sawbuck/x',
  '.claude/settings.json', '.claude/settings.local.json', '.github/hooks/x.json', '.cursor/hooks.json', '.codex/hooks.json', '.gemini/settings.json', '.opencode/plugins/sawbuck.js'];
export const gateOwn = (f) => GATE.some((re) => re.test(f));
const pathsOf = (m) => (m && Array.isArray(m.paths) ? m.paths.filter((s) => typeof s === 'string' && s.trim()) : []);
const covers = (m, f) => pathsOf(m).some((p) => globToRe(p).test(f));
const keepLast = (o, n) => Object.fromEntries(Object.entries(o).slice(-n));
const posixRel = (repo, p) => relFile(repo, p).split(sep).join('/');

// the names of the rules over `file` when every one of them asks, by the rules the turn began with; else null
function askingRules(repo, file) {
  const g = readGuard(repo);
  const rules = (g.baseline && Array.isArray(g.baseline.rules)) ? g.baseline.rules : null;
  if (!rules) return null;   // no turn on record: nothing to judge the ask by, so the wall alone
  const over = rules.filter((m) => covers(m, file));
  return over.length && over.every((m) => m.onEdit === 'ask') ? [...new Set(over.map((m) => String(m.name)))] : null;
}

// the edit tools' hooks (attach wires `undo --hook` on PreToolUse and PostToolUse): before an edit, the answer to print, or
// null; after it, the yes is kept and null comes back
export function protectedAsk(body, repo, { codex = false } = {}) {
  try {
    if (codex || process.env.SAWBUCK_NO_ENFORCE) return null;
    let h; try { h = JSON.parse(body || '{}'); } catch { return null; }
    if (!EDIT_TOOLS.includes(String(h.tool_name || ''))) return null;
    const id = String(h.tool_use_id || ''); if (!id) return null;
    const input = h.tool_input || {};
    const file = posixRel(repo, input.file_path || input.notebook_path);
    if (!file || gateOwn(file)) return null;
    if (h.hook_event_name === 'PreToolUse') {
      if (!ASK_MODES.has(String(h.permission_mode || ''))) return null;
      const names = askingRules(repo, file); if (!names) return null;
      const g = readGuard(repo);
      writeGuard(repo, { asked: keepLast({ ...(g.asked || {}), [id]: { file, at: new Date().toISOString() } }, 20) });
      const why = `Sawbuck: ${file} is protected (${names.map((n) => `"${n}"`).join(', ')}), and this repo asks you before an agent changes it. Say yes only if you want this change: it then counts as yours.`;
      return { systemMessage: why, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: why } };
    }
    if (h.hook_event_name === 'PostToolUse') {
      const g = readGuard(repo); const a = g.asked && g.asked[id];
      if (!a || a.file !== file) return null;
      const asked = { ...g.asked }; delete asked[id];
      const approved = { ...(g.approved || {}) }; delete approved[file];
      approved[file] = { hash: hashOf(repo, file, { store: true }), at: new Date().toISOString() };   // stored: a restore can name it
      writeGuard(repo, { asked, approved: keepLast(approved, 50) });
    }
    return null;
  } catch { return null; }
}

// the approvals on record: { file: { hash, at, told? } }
export function approvals(repo) {
  const a = readGuard(repo).approved;
  return (a && typeof a === 'object' && !Array.isArray(a)) ? a : {};
}

// `sawbuck contract --ask <rule>` / `--wall <rule>`: the person's own line. Only the repo's own promptwheel.config.json is
// changed; a rule that guards Sawbuck itself always stays the wall. Returns the line to print and an exit code.
export function setOnEdit(repo, name, mode, { dry = false } = {}) {
  const p = join(repo, 'promptwheel.config.json');
  let raw = ''; try { raw = readFileSync(p, 'utf8'); } catch { return { code: 1, line: 'sawbuck: no promptwheel.config.json here. Give the repo its rules first: sawbuck contract' }; }
  let cfg; try { cfg = JSON.parse(raw); } catch { return { code: 1, line: 'sawbuck: promptwheel.config.json is not valid JSON, so nothing was changed.' }; }
  const list = Array.isArray(cfg && cfg.mandates) ? cfg.mandates : [];
  const names = list.filter((m) => m && m.name).map((m) => String(m.name));
  // the rule in force: of two with one name, the last (resolvedMandates keeps only the last)
  const m = list.findLast((x) => x && String(x.name) === String(name || ''));
  if (!m) return { code: 1, line: `sawbuck: no rule named "${name || ''}" in promptwheel.config.json.${names.length ? ` Its rules: ${names.join(', ')}.` : ''}` };
  if (mode === 'ask' && GATE_SAMPLES.some((f) => covers(m, f))) return { code: 1, line: `sawbuck: "${m.name}" guards Sawbuck's own files, so it stays as it is: a change there is sent back at the end of the turn.` };
  const was = m.onEdit === 'ask' ? 'ask' : 'wall';
  if (was === mode) return { code: 0, line: `sawbuck: "${m.name}" already ${mode === 'ask' ? 'asks you before an agent edits its paths' : 'sends an agent\'s edit back at the end of the turn'}. Nothing changed.` };
  if (mode === 'ask') m.onEdit = 'ask'; else delete m.onEdit;
  const indent = (raw.match(/^[ \t]+(?=")/m) || ['  '])[0];
  if (!dry) writeFileSync(p, JSON.stringify(cfg, null, indent) + (raw.endsWith('\n') ? '\n' : ''));
  return { code: 0, line: (dry ? 'sawbuck contract --dry-run: nothing was written. A real run would say: ' : '') + (mode === 'ask'
    ? `sawbuck: "${m.name}" now asks you in the session before an agent's edit tool changes ${pathsOf(m).join(', ')}, from the next prompt on, in Claude Code. A yes makes the change yours. A change made through the shell is still sent back. Commit promptwheel.config.json to keep it.`
    : `sawbuck: "${m.name}" is the wall again: an agent's change to ${pathsOf(m).join(', ')} is sent back at the end of the turn. Commit promptwheel.config.json to keep it.`) };
}
