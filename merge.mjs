// sawbuck init --merge: pull requests merge on their own once CI and Sawbuck pass (0.3.0, the one install's v1;
// framework PACKAGING.md). The owner's choices of 2026-12-09: v1 first (C116), part of `sawbuck init` (C117), the check's
// known-safe edits stricter only (C119), and a code owner's review required everywhere, a one-person repository
// included (C120: there the owner merges a change to what judges himself, since GitHub does not count an author's
// review). Everything goes through gh, which the person has signed in.
// It reads everything first, and where it cannot read what it needs it changes nothing. It sets the branch's protection
// before anything else, so a protection GitHub refuses leaves the repository as it was. It never makes a protection
// weaker: what the branch asked is kept, and the checks are added. The first read of 0.3.0 shaped it: the checks it
// requires are the ones a recent pull request ran and passed (a push-only, tag or failing job would block every merge),
// Sawbuck's only where its workflow is here; an existing CODEOWNERS is left as it is (its last match decides, so a line
// added could take an owner away).
import { execFileSync } from 'node:child_process';
import { ghCommand } from './gh-cmd.mjs';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, sep } from 'node:path';

// the job of the pull request check `sawbuck contract --full` writes (.github/workflows/sawbuck.yml, `jobs: contract`)
export const SAWBUCK_CHECK = 'contract';
const SAWBUCK_WORKFLOW = join('.github', 'workflows', 'sawbuck.yml');
// what judges a pull request, for CODEOWNERS: a change to these waits for a code owner's review
const JUDGES = ['/.github/workflows/', '/promptwheel.config.json', '/sawbuck.config.json', '/release.json'];

// owner/name of a GitHub remote, from the URL forms git keeps (ssh on 22 or 443, https, any case of the host)
export function githubRepo(url) {
  const m = String(url || '').trim().match(/^(?:git@(?:ssh\.)?github\.com:|ssh:\/\/git@(?:ssh\.)?github\.com(?::\d+)?\/|https:\/\/(?:[^@/]+@)?github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i);
  return m ? { owner: m[1], name: m[2] } : null;
}

const logins = (list, key) => (Array.isArray(list) ? list : []).map((x) => x && x[key]).filter(Boolean);
// the protection to PUT: what the branch asks already, never less, with the checks and a code owner's review added
export function mergedProtection(was, checks) {
  const e = was || {};
  const rsc = e.required_status_checks || null, rpr = e.required_pull_request_reviews || null;
  const on = (x) => !!(x && (x.enabled === true || x === true));
  // contexts, the body framework's merge gate set on real repositories (gate-here.sh); GitHub binds each to the app that
  // last reported it (LIMITS)
  const had = rsc ? [...new Set([...(rsc.contexts || []), ...(Array.isArray(rsc.checks) ? rsc.checks.map((c) => c && c.context).filter(Boolean) : [])])] : [];
  const out = {
    required_status_checks: { strict: !!(rsc && rsc.strict), contexts: [...new Set([...had, ...checks])] },
    enforce_admins: on(e.enforce_admins),
    required_pull_request_reviews: {
      require_code_owner_reviews: true,
      required_approving_review_count: Math.max(0, Number((rpr && rpr.required_approving_review_count) || 0)),
      ...(rpr && rpr.dismiss_stale_reviews ? { dismiss_stale_reviews: true } : {}),
      ...(rpr && rpr.require_last_push_approval ? { require_last_push_approval: true } : {}),
      ...(rpr && rpr.dismissal_restrictions && ['users', 'teams', 'apps'].some((k) => (rpr.dismissal_restrictions[k] || []).length) ? { dismissal_restrictions: { users: logins(rpr.dismissal_restrictions.users, 'login'), teams: logins(rpr.dismissal_restrictions.teams, 'slug'), apps: logins(rpr.dismissal_restrictions.apps, 'slug') } } : {}),
      ...(rpr && rpr.bypass_pull_request_allowances ? { bypass_pull_request_allowances: { users: logins(rpr.bypass_pull_request_allowances.users, 'login'), teams: logins(rpr.bypass_pull_request_allowances.teams, 'slug'), apps: logins(rpr.bypass_pull_request_allowances.apps, 'slug') } } : {}),
    },
    restrictions: e.restrictions ? { users: logins(e.restrictions.users, 'login'), teams: logins(e.restrictions.teams, 'slug'), apps: logins(e.restrictions.apps, 'slug') } : null,
  };
  for (const k of ['required_linear_history', 'required_conversation_resolution', 'block_creations', 'lock_branch']) if (on(e[k])) out[k] = true;
  // allowed by the branch before: kept as it was (taking it away would be stricter, and not this step's to decide)
  for (const k of ['allow_force_pushes', 'allow_deletions', 'allow_fork_syncing']) if (e[k] && typeof e[k].enabled === 'boolean') out[k] = e[k].enabled;
  return out;
}

// a new CODEOWNERS: a line for each path that judges, and for itself
export function codeownersText(login, rel) {
  return '# Written by sawbuck init --merge: a change to what judges a pull request waits for a code owner\'s review.\n'
    + [...JUDGES, `/${rel}`].map((p) => `${p} @${login}`).join('\n') + '\n';
}

export function mergeStep(repo, { yes = false, dryRun = false, out = (s) => process.stdout.write(s + '\n'), gh = ghCommand() } = {}) {
  const [gc, ...gpre] = Array.isArray(gh) ? gh : [gh];   // gh, or node and the script it runs (gh-cmd.mjs)
  const run = (args, input) => execFileSync(gc, [...gpre, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], input: input === undefined ? '' : input });
  const read = (path) => { try { return { ok: true, data: JSON.parse(run(['api', path])) }; } catch (e) { const err = String((e && (e.stderr || e.message)) || '').trim(); return { ok: false, err: err.split('\n').pop(), missing: /HTTP 404|Not Found|not protected/i.test(err) }; } };
  const stop = (why) => { out(`sawbuck init --merge: ${why}`); out('  nothing was changed, on GitHub or here.'); return 64; };
  let url = ''; try { url = execFileSync('git', ['-C', repo, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  const gr = githubRepo(url);
  if (!gr) return stop('this repository has no GitHub remote named origin, so there is nothing on GitHub to set.');
  try { run(['auth', 'status']); } catch { return stop('it needs gh, signed in to GitHub: gh auth login'); }
  const slug = `${gr.owner}/${gr.name}`;
  const info = read(`repos/${slug}`);
  if (!info.ok) return stop(`gh could not read ${slug} (${info.err}).`);
  const repoInfo = info.data;
  if (!(repoInfo.permissions && repoInfo.permissions.admin)) return stop(`it needs admin on ${slug}, to set its branch protection.`);
  if (repoInfo.private) {
    const kind = repoInfo.owner && repoInfo.owner.type;
    const plan = kind === 'Organization' ? ((read(`orgs/${gr.owner}`).data || {}).plan) : (() => { const u = read('user').data; return u && u.login === (repoInfo.owner && repoInfo.owner.login) ? u.plan : null; })();
    if (plan && plan.name === 'free') return stop(`${slug} is private, and GitHub Free has no branch protection for private repositories. It works on a public repository or a paid plan.`);
  }
  const branch = repoInfo.default_branch || 'main';
  const cfgPath = join(repo, 'promptwheel.config.json');
  let cfg = null; try { cfg = JSON.parse(readFileSync(cfgPath, 'utf8')); } catch {}
  if (!cfg) return stop('this repository has no contract yet: run sawbuck contract --full first, so Sawbuck\'s check has rules to judge by and a workflow to run in.');
  let wf = ''; try { wf = execFileSync('git', ['-C', repo, 'show', `HEAD:${SAWBUCK_WORKFLOW.split('\\').join('/')}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
  if (!wf) return stop(`Sawbuck's pull request check is not committed here (${SAWBUCK_WORKFLOW}), so requiring it would block every merge: run sawbuck contract --full (with origin on GitHub), commit what it writes, then run this again.`);
  const commentOnly = /comment-only:\s*['"]?true/.test(wf.split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s#.*$/, '')).join('\n'));
  const otherCi = (() => { try { return execFileSync('git', ['-C', repo, 'ls-tree', '--name-only', 'HEAD', '.github/workflows/'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter((f) => /\.ya?ml$/.test(f) && !/sawbuck\.ya?ml$/.test(f)).length > 0; } catch { return false; } })();
  // the CI checks a recent pull request ran and passed: only those run on a pull request and can pass there
  // the CI checks every recent pull request passed: up to three whose runs all finished. A job that ran on only some
  // (a path filter, a draft, a fork waiting for approval) is not required, nor one still running or red (the second read)
  let ci = [], ciSaid = '';
  const pulls = read(`repos/${slug}/pulls?state=all&per_page=10`);
  if (!pulls.ok) return stop(`gh could not read the pull requests (${pulls.err}), so it cannot tell which CI checks run on one.`);
  const seen = [];
  for (const pr of (Array.isArray(pulls.data) ? pulls.data : [])) {
    if (seen.length >= 3) break;
    const sha = pr && pr.head && pr.head.sha; if (!sha) continue;
    const ran = read(`repos/${slug}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100`);
    const runs = ((ran.ok && ran.data && Array.isArray(ran.data.check_runs)) ? ran.data.check_runs : []).filter((c) => c && c.name && c.name !== SAWBUCK_CHECK);
    if (!runs.length || runs.some((c) => (c.status && c.status !== 'completed') || c.conclusion == null)) continue;
    seen.push({ number: pr.number, passed: new Set(runs.filter((c) => c.conclusion === 'success').map((c) => c.name)) });
  }
  if (seen.length) ci = [...seen[0].passed].filter((n) => seen.every((s) => s.passed.has(n)));
  if (ci.length) ciSaid = `the CI checks pull request${seen.length > 1 ? 's' : ''} ${seen.map((s) => `#${s.number}`).join(', ')} all passed`;
  else if (otherCi) return stop('no recent pull request has passed CI here yet, so it cannot tell which CI checks to require (requiring only Sawbuck\'s would let a pull request with failing CI merge): run sawbuck init --merge again after one has.');
  else ciSaid = 'there is no CI workflow here besides Sawbuck\'s';
  // a check a ruleset already requires is not repeated in the branch's protection (GitHub answers 422)
  const rulesets = read(`repos/${slug}/rules/branches/${encodeURIComponent(branch)}`);
  const byRuleset = new Set((rulesets.ok && Array.isArray(rulesets.data) ? rulesets.data : []).filter((r) => r && r.type === 'required_status_checks').flatMap((r) => ((r.parameters && r.parameters.required_status_checks) || []).map((c) => c && c.context)).filter(Boolean));
  const checks = [...ci, SAWBUCK_CHECK].filter((n) => !byRuleset.has(n));
  const was = read(`repos/${slug}/branches/${encodeURIComponent(branch)}/protection`);
  if (!was.ok && !was.missing) return stop(`gh could not read ${branch}'s protection (${was.err}), and a protection it cannot read is not taken for none.`);
  const protection = mergedProtection(was.ok ? was.data : null, checks);
  protection.required_status_checks.contexts = protection.required_status_checks.contexts.filter((n) => !byRuleset.has(n));
  const login = (read('user').data || {}).login;
  const found = [join(repo, '.github', 'CODEOWNERS'), join(repo, 'CODEOWNERS'), join(repo, 'docs', 'CODEOWNERS')].find((p) => existsSync(p));
  const coRel = found ? found.slice(repo.length + 1).split(sep).join('/') : '.github/CODEOWNERS';
  const coNew = !found && login ? codeownersText(login, coRel) : null;
  const rules = (cfg.mandates || []).filter((m) => m && m.name === 'workflows-frozen');
  const cfgChanges = rules.some((m) => m.knownSafe !== true);
  const pushers = read(`repos/${slug}/collaborators?permission=push&per_page=100`);
  const alone = pushers.ok && Array.isArray(pushers.data) && pushers.data.length <= 1;

  out(`sawbuck init --merge: pull requests to ${slug}'s ${branch} merge on their own once CI and Sawbuck pass${dryRun ? ' (a dry run: nothing is changed)' : ''}`);
  out('  auto-merge on, and a merged branch deleted');
  out(`  ${branch} needs a pull request, a code owner's review where CODEOWNERS names one, and these checks: ${protection.required_status_checks.contexts.join(', ') || '(only those its rulesets require)'} (${ciSaid})${byRuleset.size ? `; its rulesets keep requiring ${[...byRuleset].join(', ')}` : ''}`);
  if (was.ok) out(`  what ${branch}'s protection already asked stays${protection.enforce_admins ? ', admins included' : ''}${protection.required_pull_request_reviews.required_approving_review_count ? `, with ${protection.required_pull_request_reviews.required_approving_review_count} approvals` : ''}`);
  if (coNew) out(`  ${coRel} names ${login} for what judges: ${[...JUDGES, `/${coRel}`].join(', ')}`);
  else if (found) out(`  ${coRel} is left as it is: give a code owner ${[...JUDGES, `/${coRel}`].join(', ')} there yourself, since its last matching line decides`);
  else out(`  no CODEOWNERS written: gh did not say who you are. Write ${coRel} naming a code owner for ${[...JUDGES, `/${coRel}`].join(', ')}`);
  if (cfgChanges) out('  the contract\'s workflow rule lets its known-safe edits through (engine 0.8.26 or later): a name, a timeout, a runner, the same action pinned by a full commit, and edits that only make CI stricter');
  if (commentOnly) out(`  Sawbuck's check is comment-only here (${SAWBUCK_WORKFLOW}), so it never blocks a merge: take "comment-only: true" out to make it count`);
  if (dryRun) return 0;
  if (!yes) { out('  (run it again with --yes to make these changes)'); return 1; }

  try { run(['api', '--method', 'PUT', `repos/${slug}/branches/${encodeURIComponent(branch)}/protection`, '--input', '-'], JSON.stringify(protection)); }
  catch (e) { const err = String((e && (e.stderr || e.message)) || '').trim().split('\n').pop(); return stop(/upgrade to github (pro|team)|github (pro|team)\b/i.test(err) ? `GitHub refused branch protection: ${slug} is private, and that needs GitHub Pro or Team (${err}).` : `GitHub refused the branch protection (${err}).`); }
  // what GitHub holds, never what was asked for: the live run of 2026-12-10 (C127) got a change answered without an error
  // and not applied, and the step said auto-merge was on. One more try after a pause, then the truth.
  let settingsSaid = '';
  const holds = (x) => !!(x && x.allow_auto_merge === true && x.delete_branch_on_merge === true);
  const setSettings = () => { try { return JSON.parse(run(['api', '--method', 'PATCH', `repos/${slug}`, '--input', '-'], JSON.stringify({ allow_auto_merge: true, delete_branch_on_merge: true })) || '{}'); } catch (e) { return { err: String((e && (e.stderr || e.message)) || '').trim().split('\n').pop() }; } };
  let got = setSettings();
  if (!got.err && !holds(got)) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
    const now = read(`repos/${slug}`);
    if (!(now.ok && holds(now.data))) got = setSettings();
    else got = now.data;
  }
  if (got.err) settingsSaid = got.err;
  else if (!holds(got)) settingsSaid = 'GitHub answered, and kept it off';
  if (coNew) { mkdirSync(join(repo, coRel, '..'), { recursive: true }); writeFileSync(join(repo, coRel), coNew); }
  if (cfgChanges) { for (const m of rules) m.knownSafe = true; writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); }
  const files = [...(coNew ? [coRel] : []), ...(cfgChanges ? ['promptwheel.config.json'] : [])];
  out(`  done on GitHub: ${branch} is protected${settingsSaid ? `; auto-merge could not be turned on (${settingsSaid}): turn it on under Settings, General` : ', and auto-merge is on'}.`);
  if (files.length) {
    out(`  what it wrote here goes in through a pull request, since ${branch} is protected now: ${files.join(' ')}`);
    if (cfgChanges) out('  the contract is protected, so Sawbuck\'s check on that pull request needs your reason (sawbuck check --allow on the commit, or a sawbuck-allow: comment from someone with write access who did not open it).');
  }
  if (alone && protection.enforce_admins) out(`  you are the only one who can push here, and ${branch}'s protection includes admins: a change to what judges needs a second person's review, since GitHub doesn't count your own.`);
  else if (alone) out('  you are the only one who can push here: you merge a change to what judges yourself, since GitHub doesn\'t count your own review.');
  out('  the required checks are the ones a pull request ran: if a CI job is renamed, merges wait until you run sawbuck init --merge again.');
  return 0;
}
