// notes.mjs: the notes name each change to what ships since the last release. A change is one commit on the branch's
// first-parent line since the last release's tag: a merged pull request, or a commit made on the branch itself. It
// counts when it changes a file the package ships. The notes' section for this version names it by its pull request's
// number (#32) or its commit (7 or more of its hex digits), in a line or in a comment readers do not see:
// <!-- covers: #38 -->. A change that needs no line is named in that comment too, so each one has been looked at. Not
// counted: the notes file itself, and a file whose every changed line holds the last version or this one (the version
// change). Zero dependencies; git is handed in as g(...args) -> {rc, out}, run in the package's folder.
//
// Why: sawbuck 0.4.5's notes were written from the pull requests one session made, and a fix another merged (#32) was
// about to ship unnamed (2026-12-20). Nothing read the notes against what had changed.
import { shipsFiles } from './checks.mjs';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SEMVER = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;

/** <0, 0 or >0 as version a is older, the same or newer than b; a pre-release is older than its release. */
export function versionOrder(a, b) {
  const [ca, pa = ''] = a.split('-', 2); const [cb, pb = ''] = b.split('-', 2);
  const x = ca.split('.').map(Number); const y = cb.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  if (pa === pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  return pa < pb ? -1 : 1;
}

/** The newest release tag in HEAD's history other than this version's, by the tag pattern: {tag, version}, or null. */
export function lastTag(g, pattern, version) {
  const re = new RegExp(`^${esc(pattern).replace(esc('{version}'), `(${SEMVER})`)}$`);
  const r = g('tag', '--merged', 'HEAD', '--list', pattern.replace('{version}', '*'));
  if (r.rc) return null;
  let best = null;
  for (const t of r.out.split('\n').map((l) => l.trim())) {
    const m = re.exec(t);
    if (m && m[1] !== version && (!best || versionOrder(m[1], best.version) > 0)) best = { tag: t, version: m[1] };
  }
  return best;
}

/** A change's name: its pull request's number from a merge's subject (GitHub's "Merge pull request #N from ...") or a
 * squash's ("... (#N)"), else its commit's first 7 hex digits. */
export function changeName(subject, sha) {
  const m = /^Merge pull request #(\d+)\b/.exec(subject) ?? /\(#(\d+)\)\s*$/.exec(subject);
  return m ? `#${m[1]}` : sha.slice(0, 7);
}

/** The notes' section for this version: its heading's line (as the heading check reads one) to the next heading of
 * the same level or higher. '' when no heading names it. */
export function notesSection(text, version) {
  const lines = String(text ?? '').split(/\r?\n/);
  const head = new RegExp(`^(#{1,4}) .*(?<![\\d.])${esc(version)}(?![\\d.])`);
  const i = lines.findIndex((l) => head.test(l));
  if (i < 0) return '';
  const level = head.exec(lines[i])[1].length;
  let j = i + 1;
  for (; j < lines.length; j++) { const h = /^(#{1,6}) /.exec(lines[j]); if (h && h[1].length <= level) break; }
  return lines.slice(i, j).join('\n');
}

/** The section names the change: its pull request's number, or a run of 7 or more hex digits its commit starts with. */
export function names(section, change) {
  if (change.name.startsWith('#') && new RegExp(`(?<![\\w&])${esc(change.name)}(?!\\d)`).test(section)) return true;
  return (section.match(/\b[0-9a-f]{7,40}\b/g) ?? []).some((h) => change.sha.startsWith(h));
}

// The file's change in this commit is the version's alone: every changed line holds one of the versions.
function versionOnly(g, sha, file, versions) {
  const d = g('diff', '-U0', '--no-color', '--no-ext-diff', '--relative', `${sha}^1`, sha, '--', file).out.split('\n');
  const changed = d.slice(d.findIndex((l) => l.startsWith('@@'))).filter((l) => /^[+-]/.test(l));
  return d.some((l) => l.startsWith('@@')) && changed.length > 0 && changed.every((l) => versions.some((v) => l.includes(v)));
}

/** Each change to what ships since the tag, oldest first: {sha, name, subject, files}. shipped: a Set of the files the
 * package ships (null: every file counts); skip: files never counted (the notes). */
export function changesSince(g, since, { shipped = null, skip = [], versions = [] } = {}) {
  const r = g('rev-list', '--first-parent', '--reverse', `${since}..HEAD`);
  if (r.rc) throw new Error(`git could not list the commits since ${since}: ${r.out.slice(0, 200)}`);
  const out = [];
  for (const sha of r.out.split('\n').filter(Boolean)) {
    const listed = g('-c', 'core.quotePath=false', 'diff', '--no-renames', '--relative', '--name-only', `${sha}^1`, sha).out;
    const files = listed.split('\n').filter((f) => f && (!shipped || shipped.has(f)) && !skip.includes(f) && !versionOnly(g, sha, f, versions));
    if (!files.length) continue;
    const subject = g('log', '-1', '--format=%s', sha).out;
    out.push({ sha, name: changeName(subject, sha), subject, files });
  }
  return out;
}

const listed = (files) => (files.length > 4 ? `${files.slice(0, 4).join(', ')} and ${files.length - 4} more` : files.join(', '));

/** The check: {ok, since, changes, unnamed, said}. shipsText: what the package's ships command printed (null when it
 * has none, and every file counts; a list that reads as empty counts every file too, never none). */
export function notesNameEachChange({ g, notesText, notesFile, version, pattern = 'v{version}', shipsText = null }) {
  // This version is tagged in this commit's history already (master after a release, before the next bump): its
  // section is not read; what changed since its tag is said for the next one. Before this, the check counted from the
  // tag before it and asked the released section to name what merged after it (sawbuck 0.4.5, 2026-12-20).
  const own = pattern.replace('{version}', version);
  const tagged = g('tag', '--merged', 'HEAD', '--list', own);
  if (!tagged.rc && tagged.out.split('\n').map((t) => t.trim()).includes(own)) {
    const files = shipsText == null ? [] : shipsFiles(shipsText);
    const changes = changesSince(g, own, { shipped: files.length ? new Set(files) : null, skip: [notesFile], versions: [version] });
    const said = `${version} is released, so its section is not read; ${changes.length ? `the next version's section names these: ${changes.map((c) => `${c.name} (${listed(c.files)})`).join('; ')}` : 'no change to what ships since'}`;
    return { ok: true, since: own, changes, unnamed: [], said };
  }
  const last = lastTag(g, pattern, version);
  if (!last) return { ok: true, since: null, changes: [], unnamed: [], said: `no earlier release tag (${pattern.replace('{version}', '*')}) is in this commit's history: nothing to compare` };
  const files = shipsText == null ? [] : shipsFiles(shipsText);
  const changes = changesSince(g, last.tag, { shipped: files.length ? new Set(files) : null, skip: [notesFile], versions: [last.version, version] });
  const section = notesSection(notesText, version);
  const unnamed = changes.filter((c) => !names(section, c));
  const said = unnamed.length
    ? `not named in ${notesFile}'s ${version} section: ${unnamed.map((c) => `${c.name} (${listed(c.files)})`).join('; ')}. Give each a line there, or name it in a comment readers do not see (<!-- covers: ${unnamed.map((c) => c.name).join(' ')} -->) when it needs no line`
    : changes.length ? `each named: ${changes.map((c) => c.name).join(', ')}` : `no change to what ships since ${last.tag}`;
  return { ok: !unnamed.length, since: last.tag, changes, unnamed, said };
}
