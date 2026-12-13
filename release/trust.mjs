// npm's trusted publisher, kept with a clock: a port of release-lane.py's trust_set, trust_validated, trust_left and
// trust_warn. A setting no publish has gone through lapses 48 hours after it is made, and one that has published never
// does (npm, 2026-10-02: "Unvalidated npm trusted publishing configurations now expire"; the owner, 2026-12-07: "we need
// notifications when they expire"). Setting it is the owner's own act at npm (his login and second factor); this
// records when, so an automatic release never tags into a lapsed setting and the owner is told before it lapses.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TRUST_HOURS = 48;
const now = () => Date.now() / 1000;

/** The npm package a repository publishes, or null (no package.json, or a private one). */
export function npmName(repo) {
  try { const pj = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')); return pj.private ? null : pj.name ?? null; } catch { return null; }
}

const all = (store) => store.get('trust', 0) ?? {};

/** The owner set (or set again) the trusted publisher for pkg at `at` (seconds). */
export function trustSet(store, pkg, at = now(), repo = '') {
  const t = all(store); t[pkg] = { set: at, validated: null, repo: repo || t[pkg]?.repo || '', warned: null }; store.put('trust', 0, t);
}

/** A publish went through it: it no longer lapses. */
export function trustValidated(store, pkg) {
  const t = all(store); if (t[pkg] && !t[pkg].validated) { t[pkg].validated = now(); store.put('trust', 0, t); }
}

/** Hours before an unvalidated setting lapses (0 or less: lapsed); null with no record or once validated. */
export function trustLeft(store, pkg, at = now(), hours = TRUST_HOURS) {
  const x = all(store)[pkg];
  return !x || x.validated ? null : hours - (at - x.set) / 3600;
}

/** The warnings due now, once each: 12 hours before an unvalidated setting lapses, and once when it has. Each is
 * {pkg, stage, text}; `tell` (optional) puts it on the owner's list and returns true when it did, and only then is
 * the stage kept as said. */
export function trustWarn(store, { tell, at = now(), hours = TRUST_HOURS } = {}) {
  const t = all(store); const out = []; let changed = false;
  for (const [pkg, x] of Object.entries(t)) {
    const left = trustLeft(store, pkg, at, hours); if (left === null) continue;
    const stage = left <= 0 ? 'lapsed' : left <= 12 ? 'soon' : null;
    if (!stage || x.warned === stage) continue;
    const when = new Date((x.set + hours * 3600) * 1000).toLocaleString('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    const text = stage === 'soon'
      ? `npm's trusted publisher for ${pkg} lapses ${when} unless a release publishes through it first: release a version before then, or set it again`
      : `npm's trusted publisher for ${pkg} lapsed (${when}, unused since it was set): set it again just before its next release`;
    out.push({ pkg, stage, text });
    if (!tell || tell({ pkg, stage, text, repo: x.repo })) { x.warned = stage; changed = true; }
  }
  if (changed) store.put('trust', 0, t);
  return out;
}
