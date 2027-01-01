// Where a request stands: the release part of the one install, a port of release-lane.py's state_of, superseded_by,
// vkey, held, how_to_say_yes and hook_wired. Zero dependencies.
//
// Shown commands go through `cli` (sawbuck's copies.mjs cli() where it lands; `sawbuck <args>` here).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const plainCli = (a) => `sawbuck ${a}`;
const two = (x) => String(x).padStart(2, '0');
/** A time in seconds as the lane shows it, in local time: "YYYY-MM-DD HH:MM", or with `short` "MM-DD HH:MM". */
export function when(at, short = false) {
  const d = new Date(at * 1000); const md = `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
  return short ? md : `${d.getFullYear()}-${md}`;
}

/** A request's code, the second half of the owner's yes: its number and its commit's first four characters. */
export const codeOf = (r) => `${r.id} ${String(r.commit).slice(0, 4)}`;

function vkey(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(v ?? '') ?? [null, 0, 0, 0, ''];
  const pre = m[4] ?? '';
  return [Number(m[1]), Number(m[2]), Number(m[3]), pre ? 0 : 1, (pre.match(/\d+|[A-Za-z]+/g) ?? []).map((t) => (/^\d+$/.test(t) ? [0, Number(t), ''] : [1, 0, t]))];
}
function cmp(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; }
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}
/** Versions in order: numbers as numbers, then a release above its prereleases, then the prerelease's parts. */
export const vcmp = (a, b) => cmp(vkey(a), vkey(b));

/** The request that overtook this one, or null: while its checks after release have not passed, a request is overtaken
 * by another of its version that was released (when it was never tagged), or by a newer version of its tool that is
 * tagged and not withdrawn. Its own tag, if any, is not touched. */
export function supersededBy(r, store) {
  if (r.after_ok || r.withdrawn || !r.ok) return null;
  for (const x of store.every('req').sort((a, b) => b.id - a.id)) {
    if (x.name !== r.name || x.id === r.id) continue;
    if (x.version === r.version && x.after_ok && !r.tagged) return x;
    if (x.tagged && !x.withdrawn && vcmp(x.version, r.version) > 0) return x;
  }
  return null;
}

/** Why nothing is to be released right now, or null: the owner's pause, until its time. */
export function held(store, now = Date.now() / 1000) {
  const h = store.get('hold', 0);
  if (!h || now >= (h.until ?? 0)) return null;
  return `releases are paused until ${when(h.until)}, in the owner's words "${h.said}": nothing is tagged or published before then`;
}

// The framework writes the weekly rule as well as a one-off deadline. Use its zone and Monday-based
// weekdays, even on a machine whose clock is in another zone. A lift lasts through this window's end.
function standingPause(rule, now) {
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (typeof rule.days !== 'string' || !/^[0-6]+$/.test(rule.days) || !clock.test(rule.from) || !clock.test(rule.to) || rule.from >= rule.to ||
      !rule.zone || !Number.isFinite(rule.off_until ?? 0)) throw new Error('invalid standing pause');
  const format = new Intl.DateTimeFormat('en-GB', { timeZone: rule.zone, year: 'numeric', month: '2-digit',
    day: '2-digit', weekday: 'short', hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  const local = (t) => {
    const fields = Object.fromEntries(format.formatToParts(t * 1000).map((p) => [p.type, p.value]));
    return { day: `${fields.year}-${fields.month}-${fields.day}`, time: `${fields.hour}:${fields.minute}`,
      weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(fields.weekday) };
  };
  const d = local(now);
  if (d.weekday < 0) throw new Error('unrecognized weekday');
  if (!rule.days.includes(String(d.weekday)) || d.time < rule.from || d.time >= rule.to) return null;
  if (rule.off_until > now) {
    const lift = local(rule.off_until);
    if (lift.day > d.day || (lift.day === d.day && lift.time >= rule.to)) return null;
  }
  return `releases are paused until ${d.day} ${rule.to} ${rule.zone} by the release lane's standing rule: nothing is tagged or published before then`;
}

/** The pause of the release lane this part was ported from, where its file exists on this machine
 * (~/.local/state/release-lane/paused.json: {until, said}, or {} for none): while both run side by side, a pause set
 * there holds here too. Only that file is read. One that cannot be read holds as well: a pause is not guessed away. */
export function heldElsewhere(env = process.env, now = Date.now() / 1000) {
  const p = join(env.HOME || env.USERPROFILE || homedir(), '.local', 'state', 'release-lane', 'paused.json');
  let text; try { text = readFileSync(p, 'utf8'); } catch (e) {   // only a file that is not there is no pause (the second read of 0.4.0: one
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return null;   // with no permission, or a folder, let the tag go)
    return `the release lane's pause file cannot be read (${p}): nothing is tagged or published until it can be`;
  }
  let d; try { d = JSON.parse(text); } catch { return `the release lane's pause file cannot be read (${p}): nothing is tagged or published until it can be`; }
  if (!d || typeof d !== 'object' || Array.isArray(d) || !Number.isFinite(d.until ?? 0)) return `the release lane's pause file cannot be read (${p}): nothing is tagged or published until it can be`;
  if (now >= (d.until ?? 0)) {
    try { return d.standing ? standingPause(d.standing, now) : null; }
    catch { return `the release lane's standing pause cannot be read (${p}): nothing is tagged or published until it can be`; }
  }
  return `releases are paused until ${when(d.until)} in the release lane on this machine, in the owner's words "${d.said ?? ''}" (${p}): nothing is tagged or published before then; it ends at its time, or with "hold off" typed by you in a session where the release lane's hook runs, or release-lane hold off in a terminal of your own`;
}

/** Is the prompt hook in Claude Code's settings (the owner's file)? */
export function hookWired(settings = join(process.env.HOME || process.env.USERPROFILE || homedir(), '.claude', 'settings.json')) {
  let s; try { s = JSON.parse(readFileSync(settings, 'utf8')); } catch { return false; }
  return (s?.hooks?.UserPromptSubmit ?? []).some((h) => (h?.hooks ?? []).some((x) => {
    const c = String(x?.command ?? '').trim(); return c.includes('sawbuck') && /(^|\s)release\s+hook$/.test(c);
  }));
}

/** How the owner gives a yes: in the session (with the hook wired), as a choice, or in a terminal of their own. */
export function howToSayYes(code, terminal, { wired = false, cli = plainCli } = {}) {
  return wired
    ? `${inTheChat(`approve ${code}: <your words>`)}; or have the session ask you as a choice (${cli(`release ask ${code.split(' ')[0]}`)}); or in a terminal of your own: \`${terminal}\``
    : `in a terminal of your own: \`${terminal}\``;
}

/** A line the prompt hook takes, and where it goes: an owner pasted one into a terminal, where it is no command (2026-12-25). */
const inTheChat = (line) => `in the chat with Claude, not in a terminal, as a message of its own: \`${line}\``;

/** How the owner takes a tag back: their withdraw line where the hook is wired, or a terminal. Never `release ask`,
 * whose choice is a yes to the release. */
export const howToWithdraw = (code, terminal, { wired = false } = {}) =>
  `${wired ? `${inTheChat(`withdraw ${code}: <why>`)}; or ` : ''}in a terminal of your own: \`${terminal}\``;

/** The publish run passed and only a registry's check failed: a version staged for approval there, or not shown yet.
 * `again` would run a publish that already passed. */
export function publishedButNotServed(r) {
  const a = r.after ?? [];
  return a.some((x) => x.what.includes('publish workflow') && x.ok) && a.some((x) => !x.ok && !x.what.includes('publish workflow'));
}

/** Where a request stands, in words. opts: cli, settings (the Claude Code settings file read for the hook). */
export function stateOf(r, store, { cli = plainCli, settings } = {}) {
  if (r.withdrawn) return `withdrawn ("${r.withdrawn.said}"): its tag is taken back; the version may be asked for again`;
  if (r.replaced) return `replaced by request ${r.replaced.by}, the commit of its group's step, which carries the same yes`;
  if (!r.ok) return 'the checks before release did not pass: fix it and ask again (a release request is for one commit)';
  const by = supersededBy(r, store);
  if (by && by.version === r.version) return `replaced by release request ${by.id}, which released ${r.name} ${r.version} at ${String(by.commit).slice(0, 10)}; this one is not tagged or asked again`;
  if (by) return `replaced by ${by.version} (release request ${by.id}): a newer version is tagged; ${r.tagged ? `${r.tag} stays where it is; ` : ''}its checks after release are not run, nor is it asked again`;
  if (r.waiting?.length && !r.after_ok) return `TAGGED; its publish waits for the owner's approval of a protected environment: ${r.waiting[0].url} (${r.waiting[0].workflow}); once approved: ${cli(`release after ${r.id}`)}`;
  if (r.receipt && !r.after_ok && publishedButNotServed(r)) return `TAGGED and published; a registry does not serve it yet: if it waits as a staged version, approve it there, then ${cli(`release after ${r.id}`)} (again would run a publish that passed)`;
  if (r.receipt) {
    return r.after_ok ? `released: the receipt is ${r.receipt}`
      : `TAGGED, and a check after release failed: ${r.receipt}. Outside the repository: ${cli(`release again ${r.id}`)}. In it: the owner's ${cli(`release withdraw ${r.id} --said "..."`)}, or the next version. In the check itself: mend it in release.json, then ${cli(`release after ${r.id}`)}`;
  }
  if (r.tagged) return `tagged ${when(r.tagged, true)}: the publish runs; next: ${cli(`release after ${r.id}`)}`;
  if (r.approved) return `approved ("${r.approved.said}"); next: ${cli(`release tag ${r.id}`)}`;
  return `waits for the owner's yes: ${howToSayYes(codeOf(r), cli(`release approve ${r.id} --said "<their words>"`), { wired: hookWired(settings), cli })}`;
}

/** The state the history keeps: the part before the first colon, at most 60 characters. */
export const savedState = (r, store, opts) => stateOf(r, store, opts).split(':')[0].slice(0, 60);

/** Keep a request, its state in the history. */
export function save(store, r, opts) { store.put('req', r.id, r, savedState(r, store, opts)); return r; }
