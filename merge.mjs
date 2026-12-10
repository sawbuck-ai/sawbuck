// sawbuck init --merge: pull requests merge on their own once CI and Sawbuck pass (0.3.0, the one install's v1;
// framework PACKAGING.md). The owner's choices of 2026-12-09: v1 first (C116), part of `sawbuck init` (C117), the check's
// known-safe edits stricter only (C119), and a code owner's review required everywhere, a one-person repository
// included (C120: there the owner merges a change to what judges himself, since GitHub does not count an author's
// review). Everything goes through gh, which the person has signed in. The step is all or nothing: it reads first,
// and where it cannot do the whole of it (a private repository on GitHub Free, no admin, gh not signed in) it changes
// nothing, on GitHub or in the repository. It never makes a branch's protection weaker than it was.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// the job of the pull request check `sawbuck contract --full` writes (.github/workflows/sawbuck.yml, `jobs: contract`)
export const SAWBUCK_CHECK = 'contract';
// what judges a pull request, for CODEOWNERS: a change to these waits for a code owner's review
const JUDGES = ['/.github/workflows/', '/.github/CODEOWNERS', '/promptwheel.config.json', '/sawbuck.config.json', '/release.json'];

// owner/name of a GitHub remote, from the URL forms git keeps
export function githubRepo(url) {
  const m = String(url || '').trim().match(/^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/(?:[^@/]+@)?github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  return m ? { owner: m[1], name: m[2] } : null;
}

// the protection to PUT: what the branch asks already, never less, with the checks and a code owner's review added
export function mergedProtection(was, checks) {
  const e = was || {};
  const rsc = e.required_status_checks || null, rpr = e.required_pull_request_reviews || null;
  const on = (x) => !!(x && (x.enabled === true || x === true));
  const out = {
    required_status_checks: { strict: !!(rsc && rsc.strict), contexts: [...new Set([...((rsc && rsc.contexts) || []), ...checks])] },
    enforce_admins: on(e.enforce_admins),
    required_pull_request_reviews: {
      require_code_owner_reviews: true,
      required_approving_review_count: Math.max(0, Number((rpr && rpr.required_approving_review_count) || 0)),
      ...(rpr && rpr.dismiss_stale_reviews ? { dismiss_stale_reviews: true } : {}),
      ...(rpr && rpr.require_last_push_approval ? { require_last_push_approval: true } : {}),
    },
    restrictions: e.restrictions ? { users: (e.restrictions.users || []).map((u) => u.login).filter(Boolean), teams: (e.restrictions.teams || []).map((t) => t.slug).filter(Boolean), apps: (e.restrictions.apps || []).map((a) => a.slug).filter(Boolean) } : null,
  };
  for (const k of ['required_linear_history', 'required_conversation_resolution', 'block_creations', 'lock_branch']) if (on(e[k])) out[k] = true;
  // allowed by the branch before: kept as it was (taking it away would be stricter, and not this step's to decide)
  for (const k of ['allow_force_pushes', 'allow_deletions', 'allow_fork_syncing']) if (e[k] && typeof e[k].enabled === 'boolean') out[k] = e[k].enabled;
  return out;
}

// CODEOWNERS with a line for each path that judges, the lines already there kept
export function codeownersText(was, login) {
  const have = new Set(String(was || '').split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean));
  const add = JUDGES.filter((p) => !have.has(p)).map((p) => `${p} @${login}`);
  if (!add.length) return null;
  const head = was ? (was.endsWith('\n') ? was : was + '\n') : '# Written by sawbuck init --merge: a change to what judges a pull request waits for a code owner\'s review.\n';
  return head + add.join('\n') + '\n';
}

export function mergeStep(repo, { yes = false, dryRun = false, out = (s) => process.stdout.write(s + '\n'), gh = 'gh' } = {}) {
  const run = (args, input) => execFileSync(gh, args, { encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], ...(input === undefined ? {} : { input }) });
  const api = (path) => { try { return JSON.parse(run(['api', path])); } catch { return null; } };
  const stop = (why) => { out(`sawbuck init --merge: ${why}`); out('  nothing was changed, on GitHub or here.'); return 1; };
  let url = ''; try { url = execFileSync('git', ['-C', repo, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  const gr = githubRepo(url);
  if (!gr) return stop('this repository has no GitHub remote named origin, so there is nothing on GitHub to set.');
  try { run(['auth', 'status']); } catch { return stop('it needs gh, signed in to GitHub: gh auth login'); }
  const slug = `${gr.owner}/${gr.name}`;
  const info = api(`repos/${slug}`);
  if (!info) return stop(`gh could not read ${slug}.`);
  if (!(info.permissions && info.permissions.admin)) return stop(`it needs admin on ${slug}, to set its branch protection.`);
  if (info.private) {
    const kind = info.owner && info.owner.type;
    const plan = kind === 'Organization' ? (api(`orgs/${gr.owner}`) || {}).plan : (() => { const u = api('user'); return u && u.login === (info.owner && info.owner.login) ? u.plan : null; })();
    if (plan && plan.name === 'free') return stop(`${slug} is private, and GitHub Free has no branch protection for private repositories. It works on a public repository or a paid plan.`);
  }
  const branch = info.default_branch || 'main';
  const cfgPath = join(repo, 'promptwheel.config.json');
  let cfg = null; try { cfg = JSON.parse(readFileSync(cfgPath, 'utf8')); } catch {}
  if (!cfg) return stop('this repository has no contract yet: run sawbuck contract first, so Sawbuck\'s check has rules to judge by.');
  const ran = api(`repos/${slug}/commits/${encodeURIComponent(branch)}/check-runs?per_page=100`);
  const ci = [...new Set(((ran && ran.check_runs) || []).map((c) => c && c.name).filter((n) => n && n !== SAWBUCK_CHECK))];
  const checks = [...ci, SAWBUCK_CHECK];
  const was = api(`repos/${slug}/branches/${encodeURIComponent(branch)}/protection`);
  const protection = mergedProtection(was, checks);
  const login = (api('user') || {}).login || gr.owner;
  const coPath = [join(repo, '.github', 'CODEOWNERS'), join(repo, 'CODEOWNERS'), join(repo, 'docs', 'CODEOWNERS')].find((p) => existsSync(p)) || join(repo, '.github', 'CODEOWNERS');
  const coRel = coPath.slice(repo.length + 1);
  const coNew = codeownersText(existsSync(coPath) ? readFileSync(coPath, 'utf8') : '', login);
  const wf = (cfg.mandates || []).find((m) => m && m.name === 'workflows-frozen');
  const cfgChanges = !!(wf && wf.knownSafe !== true);
  const pushers = api(`repos/${slug}/collaborators?permission=push&per_page=100`);
  const alone = Array.isArray(pushers) && pushers.length <= 1;

  out(`sawbuck init --merge: pull requests to ${slug}'s ${branch} merge on their own once CI and Sawbuck pass${dryRun ? ' (a dry run: nothing is changed)' : ''}`);
  out('  auto-merge on, and a merged branch deleted');
  out(`  ${branch} needs a pull request, a code owner's review where CODEOWNERS names one, and these checks: ${protection.required_status_checks.contexts.join(', ')}`);
  if (was) out(`  what ${branch}'s protection already asked stays${protection.enforce_admins ? ', admins included' : ''}${protection.required_pull_request_reviews.required_approving_review_count ? `, with ${protection.required_pull_request_reviews.required_approving_review_count} approvals` : ''}`);
  if (coNew) out(`  ${coRel} names ${login} for what judges: ${JUDGES.join(', ')}`);
  if (cfgChanges) out('  the contract\'s workflow rule lets its known-safe edits through: a timeout, a name, the same action pinned by a full commit, and others that only make CI stricter');
  if (dryRun) return 0;
  if (!yes) { out('  (run it again with --yes to make these changes)'); return 1; }

  try {
    run(['api', '--method', 'PATCH', `repos/${slug}`, '--input', '-'], JSON.stringify({ allow_auto_merge: true, delete_branch_on_merge: true }));
    run(['api', '--method', 'PUT', `repos/${slug}/branches/${encodeURIComponent(branch)}/protection`, '--input', '-'], JSON.stringify(protection));
  } catch (e) { out(`sawbuck init --merge: GitHub refused: ${String((e.stderr || e.message || '')).trim().split('\n').pop()}`); return 1; }
  if (coNew) { mkdirSync(join(coPath, '..'), { recursive: true }); writeFileSync(coPath, coNew); }
  if (cfgChanges) { wf.knownSafe = true; writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); }
  const files = [...(coNew ? [coRel] : []), ...(cfgChanges ? ['promptwheel.config.json'] : [])];
  out('  done on GitHub.');
  if (files.length) {
    out(`  commit what it wrote here: git add ${files.join(' ')} && git commit -m "Sawbuck: pull requests merge on their own"`);
    if (cfgChanges) out('  the contract is protected, so the check on that commit needs your reason: sawbuck check --allow "<why>"');
  }
  if (alone) out('  you are the only one who can push here: you merge a change to what judges yourself, since GitHub doesn\'t count your own review.');
  out(`  the required checks are the ones the last commit on ${branch} ran: if a CI job is renamed, merges wait until you run sawbuck init --merge again.`);
  return 0;
}
