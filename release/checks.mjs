// The checks before release that read text and no repository: the release part of the one install (SPEC-v2.md,
// property 3), a port of release-lane.py's version pattern, tag, the places the version is written, the notes'
// heading, sawbuck_word, ships_files and manifest. Zero dependencies.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const VERSION = /^\d+\.\d+\.\d+((a|b|rc)\d+|[-+.][0-9A-Za-z.-]+)?$/;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Does it read as a version: semver with its prerelease and build, or as Python writes one (1.2.4rc1)? */
export const versionReads = (v) => typeof v === 'string' && VERSION.test(v);

/** The tag for a version: release.json's pattern, v{version} unless it names another. */
export const tagFor = (m, version) => String(m.tag ?? 'v{version}').replaceAll('{version}', version);

/** A line of release.json's for this request: {version} and {tag} are its own. */
export const fill = (x, r) => String(x).replaceAll('{version}', r.version).replaceAll('{tag}', r.tag);

/** The steps of "owner_after_tag" that are still the owner's on request r, each with how it stands. A step is plain
 * words, or {"say", "until"}: until is the "what" of the check after release that shows it done. Before those checks
 * have run every step is the owner's, by hand. Afterwards one whose check passed is left out, and one that names no
 * check there is not said to be theirs: a Drupal module's receipt told its owner to make the release page 19 hours
 * after they had, under its own line that drupal.org offered the version (mcp_tools 1.0.0-beta54, 2026-12-30). */
export function ownerSteps(m, r) {
  const ran = r.after && new Map(r.after.map((x) => [x.what, x.ok])); const out = [];
  for (const w of m.owner_after_tag ?? []) {
    const step = w && typeof w === 'object' ? w : { say: w };
    const until = step.until ? fill(step.until, r) : null; const ok = ran?.get(until);
    if (ok) continue;
    out.push(`${!ran ? 'yours, by hand' : ok === false ? 'yours still, its check has not passed'
      : `not checked by Sawbuck, it may be done already, so look first${until ? ` (its "until" names no check after release: ${until})` : ''}`}: ${fill(step.say ?? JSON.stringify(w), r)}`);
  }
  return out;
}

/** Does the text hold the version as itself: not inside 1.2.30, 11.2.3 or 1.2.3.4? */
export const hasVersion = (text, version) => new RegExp(`(?<![\\d.])${escape(version)}(?![\\d.])`).test(String(text ?? ''));

/** Do the notes have a heading (one to four #'s) that names the version? */
export const notesHeading = (text, version) => new RegExp(`^#{1,4} .*(?<![\\d.])${escape(version)}(?![\\d.])`, 'm').test(String(text ?? ''));

const WORDS = { pass: 'passed', fail: 'failed', gamed: 'gamed', inconclusive: "couldn't tell" };

/** Sawbuck's verdict in the lane's words (VOCABULARY.md: passed, failed, gamed, couldn't tell), and its JSON verdict
 * if it gave one: `sawbuck check --json` prints one object whose "verdict" is pass, fail, gamed or inconclusive, so a
 * rewording of Sawbuck's lines changes nothing here. A check that prints words (a stand-in) is read by them; an object
 * that does not parse, or a verdict it does not know, is "not read", never read by the words inside it. */
export function sawbuckWord(out) {
  const text = String(out ?? '');
  const objs = text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{'));
  for (const l of objs.reverse()) {
    let v;
    try { v = JSON.parse(l)?.verdict; } catch { continue; }
    if (Object.hasOwn(WORDS, v)) return { word: WORDS[v], verdict: v };
  }
  if (objs.length || text.includes('"verdict"')) return { word: 'not read', verdict: null };
  const low = text.toLowerCase();
  if (low.includes('gamed')) return { word: 'gamed', verdict: null };
  if (low.includes('sent back') || low.includes('failed:')) return { word: 'failed', verdict: null };
  if (['inconclusive', "couldn't tell", 'could not tell'].some((w) => low.includes(w))) return { word: "couldn't tell", verdict: null };
  if (['held', 'earned', 'passed', 'verified', 'allowed'].some((w) => low.includes(w))) return { word: 'passed', verdict: null };
  return { word: 'not read', verdict: null };
}

/** Passed and couldn't tell go on (couldn't tell is said, never as a pass); failed, gamed and not read stop. */
export const goesOn = (word) => word === 'passed' || word === "couldn't tell";

/** What ships, one entry a file: an `npm pack --dry-run` line keeps its path only (its size changes with each edit),
 * npm's summary lines and the tarball's own name are left out; other lines stay as they are. */
export function shipsFiles(text) {
  const out = [];
  for (const raw of String(text ?? '').split('\n')) {
    const l = raw.trim(); const m = /^npm notice\s+[\d.]+\s*[kKMG]?B\s+(\S.*)$/.exec(l);
    if (m) out.push(m[1]);
    else if (/^[^/\s]+-\d+\.\d+\.\d+[^/\s]*\.tgz$/.test(l)) continue;
    else if (l && !/^npm (notice|warn)\b/.test(l)) out.push(l);
  }
  return out;
}

/** The files new in what ships since the last release, and those gone, each sorted. */
export function compareShips(lastText, nowText) {
  const a = new Set(shipsFiles(lastText)); const b = new Set(shipsFiles(nowText));
  return { new: [...b].filter((x) => !a.has(x)).sort(), gone: [...a].filter((x) => !b.has(x)).sort() };
}

/** A repository's release.json, which says it takes part; its name and its version (a command, or "ask") are needed. */
export function readManifest(repo) {
  const path = join(repo, 'release.json'); let text;
  try { text = readFileSync(path, 'utf8'); } catch {
    throw new Error(`${repo} has no release.json at its top: it does not take part yet (give the repository's path, or a tool's name the lane knows)`);
  }
  let m;
  try { m = JSON.parse(text); } catch (e) { throw new Error(`${path} does not read as JSON: ${e.message}`); }
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error(`${path} does not read as JSON: not an object`);
  for (const k of ['name', 'version']) if (typeof m[k] !== 'string' || !m[k]) throw new Error(`release.json needs "${k}"`);
  return m;
}
