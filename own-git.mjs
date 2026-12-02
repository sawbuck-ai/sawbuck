// own-git.mjs: Sawbuck's own git calls run no hook, no fsmonitor command, and read no replace object, whatever the
// repo's or the person's git settings say. A turn set core.fsmonitor to a script of its own, and git ran the script
// inside the end-of-turn check's own `git status`: the judge ran code the judged had written (attack 11 of another
// session's second brief, 2026-11-21). Set through GIT_CONFIG_COUNT, which outranks every config file, in this process
// and the processes it starts. The engine is started with the person's environment (personEnv): it sets its own for
// its own git calls, and the commands it runs for the person (their tests) must see their git settings as they are.
const MARK = 'SAWBUCK_OWN_GIT';   // what was there before, for a process Sawbuck starts to find
export function ownGitOn(env = process.env) {
  if (env[MARK]) return;   // a process Sawbuck started: already on
  const k = Number(env.GIT_CONFIG_COUNT) || 0;
  const set = { GIT_CONFIG_COUNT: String(k + 2), [`GIT_CONFIG_KEY_${k}`]: 'core.hooksPath', [`GIT_CONFIG_VALUE_${k}`]: '/dev/null', [`GIT_CONFIG_KEY_${k + 1}`]: 'core.fsmonitor', [`GIT_CONFIG_VALUE_${k + 1}`]: 'false', GIT_NO_REPLACE_OBJECTS: '1' };
  const was = Object.fromEntries(Object.keys(set).map((key) => [key, env[key] ?? null]));
  Object.assign(env, set, { [MARK]: JSON.stringify({ set, was }) });
}
// the environment for a process that runs the person's own commands: as they set it
export function personEnv(env = process.env) {
  const e = { ...env }; let m = null; try { m = JSON.parse(e[MARK] || 'null'); } catch { /* not ours */ }
  delete e[MARK];
  if (m && m.set && m.was) for (const [key, v] of Object.entries(m.set)) if (e[key] === v) { if (m.was[key] == null) delete e[key]; else e[key] = m.was[key]; }
  return withoutLauncher(e);
}
// Started through npx (`npm exec`), everything Sawbuck starts inherits the MARKS npx puts on its own run:
// npm_lifecycle_event "npx", npm_command "exec", INIT_CWD and the like. The measured tests saw them, and a suite that
// reads one failed under `npx sawbuck check` and passed from the Stop hook: one change, two verdicts (found in a real
// repo, 2026-12-01). The marks are the launcher's, not the person's: taken out. SETTINGS are left as they are, every
// npm_config_*: a first cut took npm_config_offline and npm_config_yes out too, and a person's own offline setting then
// read two ways and an offline check took two minutes (the third read of that day). A person's own `npm run` or
// `npm test` (npm_command is not "exec") keeps everything.
const LAUNCHER = ['npm_command', 'npm_lifecycle_event', 'npm_lifecycle_script', 'npm_execpath', 'npm_node_execpath', 'INIT_CWD'];
export function withoutLauncher(e) {
  if (e.npm_command !== 'exec') return e;
  for (const k of LAUNCHER) delete e[k];
  for (const k of Object.keys(e)) if (k.startsWith('npm_package_')) delete e[k];
  return e;
}
