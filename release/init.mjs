// A drafted release path, and the version bumped: the release part of the one install (the release step in `sawbuck
// init`, and `sawbuck release bump`), a port of release-lane.py's facts, draft, init and bump. Zero dependencies; git
// with argument arrays. The drafts are release.json always, and a publish workflow where a registry takes an upload
// (npm, PyPI, crates.io); each is written only where there is none, and left uncommitted for the owner to read. No
// token is stored anywhere: each registry trusts the workflow (trusted publishing), set up once by the owner. The
// commands release.json holds are shell lines run on the release machine and on GitHub's Linux runners.
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, basename, dirname, relative, resolve as absolute, sep } from 'node:path';
import { realpathSync } from 'node:fs';
import { git, sh, lastLine } from './request.mjs';
import { readManifest, versionReads } from './checks.mjs';

const plainCli = (a) => `sawbuck ${a}`;
const TAG_RE = 'tags: ["v[0-9]+.[0-9]+.[0-9]+*"]';
const PUBLISH_NPM = `name: publish
# A version tag (v1.2.3) publishes that version to npm. No token is stored anywhere: npm trusts this workflow (trusted
# publishing), set up once at npmjs.com for this repository and this file's name. Drafted by \`sawbuck init\`; the tag is
# pushed by Sawbuck, after the owner's yes.
on:
  push:
    ${TAG_RE}   # a version tag only: a moving tag (v0, v1) must never start a publish
jobs:
  publish:
    runs-on: ubuntu-latest
    environment: release
    permissions:
      id-token: write  # what npm checks instead of a token
      contents: read
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "24"
          registry-url: "https://registry.npmjs.org"
      - name: The tag is the version in package.json
        run: test "v$(node -p "require('./package.json').version")" = "$GITHUB_REF_NAME"
      - name: __INSTALL_NAME__
        run: __INSTALL__npm test --if-present
      # npm pinned: an unpinned install in the job that publishes is code nobody read, run with the publishing identity
      - name: Publish on npm
        run: npm install -g npm@12.2.3 && npm publish --provenance --access public
`;
const PUBLISH_CRATES = `name: publish
# A version tag publishes that version to crates.io through trusted publishing: GitHub's token is traded for a short one
# at each run, and no token is stored anywhere. The crate's first version is published by hand.
on:
  push:
    ${TAG_RE}
jobs:
  publish:
    runs-on: ubuntu-latest
    environment: release
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@v4
      - name: The tag is the crate's version
        run: test "v$(python3 -c "import tomllib; print(tomllib.load(open('Cargo.toml','rb'))['package']['version'])")" = "$GITHUB_REF_NAME"
      - name: Test
        run: __TEST__
      - uses: rust-lang/crates-io-auth-action@v1
        id: auth
      - name: Publish
        run: cargo publish
        env:
          CARGO_REGISTRY_TOKEN: \${{ steps.auth.outputs.token }}
`;
const PYPI_STEPS = `      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - name: Build
        run: python -m pip install build && python -m build
      # PyPI last: a version there is never free again
      - uses: pypa/gh-action-pypi-publish@release/v1
`;
const TAG_ONLY = { packagist: 'a PHP library: Packagist reads the tag', tmux: 'a tmux plugin: a plugin manager fetches the tag',
  plugin: 'a Claude Code plugin marketplace: an install or an update reads what its default branch holds, and the tag names each version',
  action: 'a GitHub Action: `uses:` names the tag', drupal: 'a Drupal module: drupal.org packages the tag' };

const js = (repo, f) => { try { return JSON.parse(readFileSync(join(repo, f), 'utf8')); } catch { return null; } };
const read = (repo, f) => { try { return readFileSync(join(repo, f), 'utf8'); } catch { return ''; } };
const glob = (pat, path) => new RegExp(`^${pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*').replace(/\?/g, '.')}$`).test(path);

/** What a repository publishes, read from its own files: {kinds (the first decides the draft), name, slug, branch, ...},
 * or null. A site that deploys from git, with nothing to run from a registry, is not a tool that releases. */
export function facts(repo, env = process.env) {
  const ex = (...ps) => ps.some((p) => existsSync(join(repo, p)));
  const url = git(repo, ['remote', 'get-url', 'origin'], env).out; const m = /github\.com[:/]([^/]+\/[^/.\s]+)/.exec(url);
  // the release branch: the remote's default as this clone knows it, else its main or master, only then the branch checked out
  let head = git(repo, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'], env).rc === 0 ? git(repo, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], env).out.replace('origin/', '') : '';
  head = head || ['main', 'master'].find((b) => git(repo, ['rev-parse', '-q', '--verify', `refs/remotes/origin/${b}`], env).rc === 0) || git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], env).out || 'main';
  const pj = js(repo, 'package.json'); const cj = js(repo, 'composer.json'); const kinds = [];
  const f = { slug: m ? m[1] : null, branch: head, private: false, name: basename(repo) };
  const common = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'], env).out;
  f.main = basename(common) === '.git' ? dirname(common) : repo;   // a worktree's folder is not the tool's name
  const top = git(repo, ['rev-parse', '--show-toplevel'], env); f.top = top.rc === 0 ? top.out : repo;
  f.sub = realpathSync.native(f.top) === realpathSync.native(repo) ? '' : relative(f.top, repo);   // a package in a folder of the repository
  if (m) f.name = m[1].split('/')[1]; else if (f.main !== repo) f.name = basename(f.main);
  const site = ex('vercel.json', '.vercel') && !pj?.bin;
  if (pj?.name && !site) {
    Object.assign(f, { name: pj.name, private: Boolean(pj.private), has_test: 'test' in (pj.scripts ?? {}), lock: ex('package-lock.json'),
      deps: ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some((k) => pj[k] && Object.keys(pj[k]).length),
      repo_url: typeof pj.repository === 'object' && pj.repository ? pj.repository.url ?? '' : String(pj.repository ?? '') });
    if (!pj.private) kinds.push('npm');
  }
  if (ex('pyproject.toml')) { const n = /^name\s*=\s*"([^"]+)"/m.exec(read(repo, 'pyproject.toml')); f.pypi_name = n ? n[1] : f.name; kinds.push('pypi'); }
  if (ex('Cargo.toml')) {   // a Rust crate: its [package] table, unless it says publish = false
    const pk = /^\[package\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(read(repo, 'Cargo.toml')); const n = pk ? /^name\s*=\s*"([^"]+)"/m.exec(pk[1]) : null;
    if (n && !/^publish\s*=\s*false/m.test(pk[1])) {
      f.crate = n[1]; f.crate_lock = ex('Cargo.lock'); f.crate_ws_version = /^version\.workspace\s*=/m.test(pk[1]);
      if (!kinds.length) f.name = n[1];
      kinds.push('crates');
    }
  }
  const info = readdirSync(repo).filter((x) => x.endsWith('.info.yml'));
  if ((cj && String(cj.type ?? '').startsWith('drupal-')) || info.length) {
    f.drupal = String(cj?.name ?? `drupal/${info.length ? info[0].slice(0, -9) : f.name}`).split('/').at(-1); kinds.push('drupal');
    f.drupal_remote = git(repo, ['remote', '-v'], env).out.split('\n').find((l) => l.includes('drupal'))?.split(/\s+/)[0] ?? null;
  } else if (cj?.name && (cj.type ?? 'library') === 'library') { f.packagist = cj.name; kinds.push('packagist'); }
  if (ex('action.yml', 'action.yaml')) kinds.push('action');
  if (ex('.claude-plugin/marketplace.json', '.claude-plugin/plugin.json')) kinds.push('plugin');
  if (readdirSync(repo).some((x) => x.endsWith('.tmux'))) kinds.push('tmux');
  if (ex('server.json')) kinds.push('mcp');
  if (!kinds.length) return f.private ? { ...f, kinds: [] } : null;   // a private package publishes nothing, and init says so
  const pw = js(repo, 'promptwheel.config.json') ?? {};   // mandates: paths a change may not touch without a person's review
  f.wf_mandates = (pw.mandates ?? []).filter((x) => x && typeof x === 'object' && (x.paths ?? []).some((p) => glob(p, '.github/workflows/publish.yml'))).map((x) => x.name ?? '?');
  f.arch_lock = ex('promptwheel.lock.json'); f.kinds = kinds; f.kind = kinds[0];
  return f;
}

/** {manifest, workflow (text or null), tell: [lines for the owner]} for what the repository publishes. */
export function draft(repo, f, { env = process.env, cli = plainCli } = {}) {
  const k = f.kinds; const tell = []; const todo = []; const pre = []; let after = [];
  const m = { name: f.name.split('/').at(-1), session: basename(f.main ?? repo), remote: 'origin', branch: f.branch };
  const gh = f.slug ?? '<owner>/<repo>'; let wf = null;
  if (k.includes('npm')) {
    Object.assign(m, { version: 'node -p "require(\'./package.json\').version"', tag: 'v{version}', ships: 'npm pack --dry-run 2>&1 | tail -40' });
    if (f.has_test) pre.push({ what: 'the tests', run: 'npm test' });
    after.push({ what: 'npm serves {version}', run: `test "$(npm view ${f.name}@{version} version)" = {version}` });
    m.way_back = [`npm deprecate ${f.name}@{version} "released by mistake" (a version on npm stays; this only warns)`];
    const bare = !(f.deps || f.lock);   // nothing to install for a package with no dependencies; npm ci with a lock; else npm install
    wf = PUBLISH_NPM.replace('__INSTALL_NAME__', bare ? 'Test' : 'Install and test').replace('__INSTALL__', bare ? '' : f.lock ? 'npm ci && ' : 'npm install && ');
    tell.push(`at npmjs.com > the package > Settings > Trusted publisher: repository ${gh}, workflow file name publish.yml, environment release`);
    if (f.slug && !String(f.repo_url ?? '').toLowerCase().includes(f.slug.toLowerCase())) tell.push(`package.json names no repository that is this one: npm refuses provenance without it. Add "repository": {"type": "git", "url": "git+https://github.com/${f.slug}.git"}`);
  }
  if (k.includes('pypi')) {
    if (k.includes('npm')) wf = wf.replace('name: publish\n', 'name: publish\n# npm first and PyPI last: a PyPI version is never free again.\n') + PYPI_STEPS;
    else {
      Object.assign(m, { version: 'python3 -c "import tomllib; print(tomllib.load(open(\'pyproject.toml\',\'rb\'))[\'project\'][\'version\'])"', tag: 'v{version}',
        ships: 'python3 -m build --sdist -o /tmp/sawbuck-sdist > /dev/null 2>&1; tar tzf /tmp/sawbuck-sdist/*.tar.gz | tail -40; rm -rf /tmp/sawbuck-sdist' });
      wf = `name: publish\n# A version tag publishes that version to PyPI through trusted publishing: no token is stored anywhere.\non:\n  push:\n    ${TAG_RE}\njobs:\n  publish:\n    runs-on: ubuntu-latest\n    environment: release\n    permissions:\n      id-token: write\n      contents: read\n    steps:\n      - uses: actions/checkout@v4\n${PYPI_STEPS}`;
    }
    after.push({ what: 'PyPI serves {version}', run: `curl -fsS https://pypi.org/pypi/${f.pypi_name}/{version}/json > /dev/null` });
    (m.way_back ??= []).push(`yank {version} of ${f.pypi_name} at pypi.org (the number is never free again)`);
    tell.push(`at pypi.org > the project > Publishing > add a trusted publisher: owner and repository ${gh}, workflow publish.yml, environment release`);
  }
  if (k[0] === 'crates') {
    const test = f.crate_lock ? 'cargo test --locked' : 'cargo test';
    Object.assign(m, { version: 'python3 -c "import tomllib; print(tomllib.load(open(\'Cargo.toml\',\'rb\'))[\'package\'][\'version\'])"', tag: 'v{version}', ships: 'cargo package --list --allow-dirty 2>/dev/null | tail -40' });
    pre.push({ what: 'the tests', run: test });
    after.push({ what: 'crates.io serves {version}', run: `curl -fsS -A sawbuck https://crates.io/api/v1/crates/${f.crate}/{version} -o /dev/null` });   // crates.io refuses a request with no User-Agent
    m.way_back = [`cargo yank --version {version} ${f.crate} (the number is never free again; a yank only keeps new lockfiles from choosing it)`];
    wf = PUBLISH_CRATES.replace('__TEST__', test);
    tell.push(`at crates.io > ${f.crate} > Settings > Trusted Publishing: repository ${gh}, workflow publish.yml, environment release`);
    tell.push('the first version is yours, by hand: crates.io sets up trusted publishing only for a crate it already has. Once: cargo publish with a token of the scope publish-new, then remove the token; the workflow publishes every version after it');
    if (f.crate_ws_version) todo.push('the crate\'s version comes from its workspace (version.workspace = true): point "version" and "versions" at the workspace\'s Cargo.toml');
  }
  const pv = k[0] === 'plugin' ? js(repo, '.claude-plugin/plugin.json')?.version ?? null : null;   // a plugin keeps its version in plugin.json
  if (TAG_ONLY[k[0]]) {   // no registry takes an upload: pushing the tag is the release, so there is no workflow to write
    Object.assign(m, { version: 'ask', tag: k[0] === 'drupal' ? '{version}' : 'v{version}' });
    if (pv) { m.version = 'python3 -c "import json; print(json.load(open(\'.claude-plugin/plugin.json\'))[\'version\'])"'; tell.push(`this is ${TAG_ONLY[k[0]]}. Its version is the one in .claude-plugin/plugin.json (${cli(`release bump ${repo} X.Y.Z`)} sets it)`); }
    else tell.push(`this is ${TAG_ONLY[k[0]]}. Its files hold no version, so say it at the request: ${cli(`release request ${repo} --version X.Y.Z`)}`);
    if (f.slug && k[0] !== 'drupal') after.push({ what: "GitHub serves the tag's code", run: `curl -fsSIL https://github.com/${f.slug}/archive/refs/tags/v{version}.tar.gz > /dev/null` });
  }
  if (k.includes('packagist')) {
    pre.push({ what: 'composer.json is valid', run: 'composer validate --no-check-publish --quiet' });
    after.push({ what: 'Packagist serves {version}', run: `curl -fsS https://repo.packagist.org/p2/${f.packagist}.json | python3 -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if any(v.get('version') in ('{version}', 'v{version}') for v in d['packages']['${f.packagist}']) else 75)"` });
    m.way_back = ['delete the tag on GitHub and the version on packagist.org (a project that already installed it keeps its copy)'];
  }
  if (k.includes('drupal')) {
    m.remote = f.drupal_remote ?? 'origin';
    pre.push({ what: 'no .info.yml names a version (drupal.org writes it)', run: "! grep -lE '^version:' *.info.yml" }, { what: 'composer.json is valid', run: 'composer validate --no-check-publish --quiet' });
    m.owner_after_tag = [{ say: `create the release for {tag} at https://www.drupal.org/project/${f.drupal} (Edit > Releases > Add new release): drupal.org packages a tag only once its release is made`, until: 'drupal.org lists {version}' }];
    after.push({ what: 'drupal.org lists {version}', run: `curl -fsS https://updates.drupal.org/release-history/${f.drupal}/current | grep -q '<version>{version}</version>' || exit 75` });
    m.after_minutes = 120; m.way_back = ['unpublish the release at drupal.org (a release there is never deleted)'];
    if (!f.drupal_remote) todo.push('no remote here points at drupal.org: add it (git remote add drupal git@git.drupal.org:project/<name>.git) and set "remote"');
  }
  if (k.includes('action')) {   // the moving tag: the bare tag that points where the last version tag does, read from the repository
    const last = git(repo, ['describe', '--tags', '--match', 'v[0-9]*.[0-9]*', '--abbrev=0'], env);
    const bare = git(repo, ['tag', '--list', 'v[0-9]*'], env).out.split(/\s+/).filter((t) => /^v\d+$/.test(t));
    const at = (t) => git(repo, ['rev-parse', `${t}^{commit}`], env).out;
    const same = last.rc === 0 ? bare.filter((t) => at(t) === at(last.out)) : [];
    if (same.length === 1) { m.moving_tag = same[0]; tell.push(`a GitHub Action: its moving tag is ${same[0]} (it points where ${last.out} does); it moves to each release once the checks after release pass`); }
    else { m.moving_tag = 'v{major}'; todo.push(`a GitHub Action: "moving_tag" is a guess (v{major}): ${bare.length ? `the bare tags ${bare.join(', ')} do not point where ${last.rc === 0 ? last.out : 'the last release'} does` : 'no bare tag (v0, v1) is here yet'}; name the tag \`uses:\` follows`); }
  }
  if (k.includes('plugin')) {
    const files = ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json'].filter((x) => existsSync(join(repo, x)));
    if (pv) {
      m.versions = files.filter((x) => read(repo, x).includes('"version"'));
      pre.push({ what: 'Claude Code validates the plugin', run: 'claude plugin validate .' });
      if (existsSync(join(repo, 'tests'))) pre.push({ what: "the plugin's tests", run: 'claude plugin test .' });
      if (f.slug) after.push({ what: "the default branch's plugin.json says {version} (what an install or an update reads)", run: `curl -fsS https://raw.githubusercontent.com/${f.slug}/${f.branch}/.claude-plugin/plugin.json | python3 -c "import json,sys; sys.exit(0 if json.load(sys.stdin).get('version') == '{version}' else 75)"` });
    } else todo.push(`a Claude Code plugin's version is in ${files.join(', ')}: when it should equal the tool's, add those files to "versions"`);
  }
  if (k.includes('mcp')) { (m.versions ??= []).push('server.json'); todo.push('the MCP registry takes a version only after npm serves it: its publish step belongs after the npm one, and a check after release for the registry is yours to word'); }
  const held = ['package.json', 'pyproject.toml', 'composer.json', '.claude-plugin/plugin.json'].filter((x) => m.version !== 'ask' && /"?version"?\s*[:=]\s*"/.test(read(repo, x)));
  if (held.length > 1) m.versions = [...new Set([...(m.versions ?? []), ...held])].sort();
  if (existsSync(join(repo, 'CHANGELOG.md'))) m.notes = 'CHANGELOG.md';
  if (wf && f.slug) {   // the newest publish run of the tag, asked for its end, and its failed jobs run again
    const newest = `gh run list -R ${f.slug} --workflow publish.yml --branch v{version} --limit 1 --json`;
    after.unshift({ what: 'the publish workflow for v{version} ended in success', stops: true,
      run: `c=$(${newest} conclusion -q '.[0].conclusion // ""'); [ "$c" = success ] && exit 0; [ -z "$c" ] && exit 75; echo "the publish run ended: $c"; exit 1` });
    m.again = `gh run rerun "$(${newest} databaseId -q '.[0].databaseId')" --failed -R ${f.slug}`;
  }
  if (wf && f.wf_mandates?.length) todo.push(`promptwheel's mandate ${f.wf_mandates.join(', ')} protects the workflow: release.json goes in one pull request, .github/workflows/publish.yml in another, which the owner reviews${f.arch_lock ? '; and the architecture lock (promptwheel.lock.json) takes the new workflow only with the owner\'s reason' : ''}`);
  if (f.sub) {   // its own tag and workflow, so the top's never meets it
    const p = basename(f.sub).replace(/[^A-Za-z0-9._-]+/g, '-'); const old = m.tag ?? 'v{version}';
    m.tag = old === 'v{version}' ? `${p}-v{version}` : old;
    const fix = (x) => x.replace('--workflow publish.yml', `--workflow publish-${p}.yml`).replace('--branch v{version}', `--branch ${p}-v{version}`).replace('refs/tags/v{version}', `refs/tags/${p}-v{version}`);
    after = after.map((c) => ({ ...c, run: fix(c.run) })); if (m.again) m.again = fix(m.again);
    if (wf) {
      wf = wf.replace('name: publish\n', `name: publish-${p}\n`).replace(TAG_RE, `tags: ["${p}-v[0-9]+.[0-9]+.[0-9]+*"]`)
        .replace('    runs-on: ubuntu-latest\n', `    runs-on: ubuntu-latest\n    defaults:\n      run:\n        working-directory: ${f.sub}   # the package's folder in this repository\n`)
        .replace('test "v$(', `test "${p}-v$(`);
      if (k.includes('pypi')) todo.push(`a PyPI package in a subfolder: the publish step needs packages-dir: ${f.sub}/dist`);
    }
    m._sub = f.sub;
  }
  Object.assign(m, { preflight: pre, after }); m.after_minutes ??= 30;
  if (todo.length) m._todo = todo;
  return { manifest: m, workflow: wf, tell };
}

/** Write the drafts where there are none: {said: [lines], wrote: [paths]}. Refuses a folder that publishes nothing, and
 * a package marked private. */
export function init(repoArg, opts = {}) {
  const { env = process.env, cli = plainCli } = opts; const repo = realpathSync.native(absolute(repoArg));
  const f = facts(repo, env);
  if (!f) throw new Error(`nothing in ${repo} says what it publishes (a package.json with a name, pyproject.toml, a Cargo.toml with a [package], composer.json, action.yml, a .tmux file, a plugin manifest)`);
  if (f.private && !f.kinds.length) throw new Error(`${f.name} is marked private in package.json: it does not publish`);
  const { manifest: m, workflow: wf, tell } = draft(repo, f, { env, cli }); const wrote = []; const said = [];
  const rj = join(repo, 'release.json'); const p = f.sub ? m.tag.split('-v{version}')[0] : '';
  const wp = join(f.top, '.github', 'workflows', f.sub ? `publish-${p}.yml` : 'publish.yml'); const wd = dirname(wp); const wrel = relative(f.top, wp).split(sep).join('/');   // always '/': the name a person reads, and what the tests compare
  const others = (existsSync(wd) ? readdirSync(wd) : []).filter((x) => { const t = read(wd, x); return /npm (stage )?publish|pypi-publish|twine upload|cargo publish/.test(t) && (f.sub ? t.includes(`working-directory: ${f.sub}`) : !t.includes('working-directory:')); });
  if (!existsSync(rj)) { writeFileSync(rj, `${JSON.stringify(m, null, 2)}\n`); wrote.push('release.json'); }
  if (wf && !existsSync(wp) && !others.length) { mkdirSync(wd, { recursive: true }); writeFileSync(wp, wf); wrote.push(wrel); }
  said.push(`sawbuck release init: ${f.name} (${f.kinds.join(' + ')}) in ${repo}`);
  for (const w of ['release.json', ...(wf ? [wrel] : [])]) said.push(`  ${wrote.includes(w) ? 'written' : 'was there, left as it is'}: ${w}${w.endsWith('yml') && others.length && !wrote.includes(w) ? ` (a workflow that publishes is there: ${others.join(', ')})` : ''}`);
  if (!wf) said.push('  no workflow: pushing the tag is the whole release');
  for (const t of tell) said.push(`  ${t}`);
  for (const t of m._todo ?? []) said.push(`  to do: ${t}`);
  said.push(`  a draft, not committed: read it, add this tool's own checks (its CI as "real_only"), commit on a branch; then: ${cli(`release rehearse ${repo}${m.version === 'ask' ? ' --version X.Y.Z' : ''}`)}`);
  return { said, wrote, manifest: m };
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Set the version in every file release.json's "versions" names (or the one its version command reads), then check:
 * in a JSON file only a "version" key holding the old version; in a .toml only its [project], [tool.poetry] or
 * [package] table's version; elsewhere the old version as a whole token; package-lock.json's and Cargo.lock's own
 * entry follow; the prepare steps run with {version} and {old}. Nothing is committed. {ok, said}. */
export function bump(repoArg, neu, opts = {}) {
  const { env = process.env } = opts; const repo = realpathSync.native(absolute(repoArg)); const m = readManifest(repo); let old = opts.old;
  let files = m.versions ?? [];
  if (!files.length) files = ['package.json', 'pyproject.toml', 'Cargo.toml', '.claude-plugin/plugin.json', 'composer.json'].filter((f) => m.version.includes(f) && existsSync(join(repo, f))).slice(0, 1);
  if (!versionReads(neu)) throw new Error(`${neu} is not a version`);
  if (!files.length) throw new Error('release.json names no "versions" (the files that hold the version), and its version command reads none Sawbuck knows: nothing to bump');
  if (!old) {
    if (m.version === 'ask') throw new Error('this tool\'s version is in no file Sawbuck can read: give the old one (--from OLD)');
    const v = sh(m.version, repo, { timeoutS: 120, env }); old = v.rc === 0 ? lastLine(v) : '';
  }
  if (!old || old === neu) throw new Error(`the version is ${old || 'not read'}; ${neu} is no change`);
  const tok = new RegExp(`(?<![\\d.])${esc(old)}(?![\\d.])`, 'g'); const done = {}; const missing = []; const said = [];
  const locks = [...(existsSync(join(repo, 'package-lock.json')) && !files.includes('package-lock.json') ? ['package-lock.json'] : []),
    ...(existsSync(join(repo, 'Cargo.lock')) && !files.includes('Cargo.lock') && files.includes('Cargo.toml') ? ['Cargo.lock'] : [])];
  for (const f of [...files, ...locks]) {
    const p = join(repo, f); let text;
    try { text = readFileSync(p, 'utf8'); } catch { missing.push(`${f} (not there)`); continue; }
    let next = text; let n = 0;
    if (f === 'package-lock.json') {
      let lk; try { lk = JSON.parse(text); } catch { missing.push(`${f} (not JSON)`); continue; }
      if (lk.version === old) { lk.version = neu; n++; }
      if (lk.packages?.['']?.version === old) { lk.packages[''].version = neu; n++; }
      if (n) { writeFileSync(p, `${JSON.stringify(lk, null, 2)}\n`); done[f] = n; }
      continue;
    }
    if (f === 'Cargo.lock') {   // the crate's own [[package]] entry only
      const crate = /^\[package\]\s*$[\s\S]*?^name\s*=\s*"([^"]+)"/m.exec(read(repo, 'Cargo.toml'));
      if (!crate) { missing.push(`${f} (no crate named in Cargo.toml)`); continue; }
      next = text.replace(new RegExp(`(^\\[\\[package\\]\\]\\nname = "${esc(crate[1])}"\\nversion = ")${esc(old)}(")`, 'gm'), (x, a, b) => { n++; return `${a}${neu}${b}`; });
      if (n) { writeFileSync(p, next); done[f] = n; }
      continue;
    }
    if (f.endsWith('.toml')) {   // the [project] table's version only (else [tool.poetry]'s, or a crate's [package])
      const sec = /^\[(?:project|tool\.poetry|package)\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text);
      if (!sec) { missing.push(`${f} (no [project] or [package] table)`); continue; }
      const body = sec[1].replace(new RegExp(`^(version\\s*=\\s*")${esc(old)}(")`, 'm'), (x, a, b) => { n++; return `${a}${neu}${b}`; });
      const start = sec.index + sec[0].length - sec[1].length; next = text.slice(0, start) + body + text.slice(start + sec[1].length);
    } else if (f.endsWith('.json')) next = text.replace(new RegExp(`("version"\\s*:\\s*")${esc(old)}(")`, 'g'), (x, a, b) => { n++; return `${a}${neu}${b}`; });
    else next = text.replace(tok, () => { n++; return neu; });
    if (n) { writeFileSync(p, next); done[f] = n; } else missing.push(f);
  }
  for (const [f, n] of Object.entries(done)) said.push(`  ${f}: ${n} place${n !== 1 ? 's' : ''}`);
  for (const cmd of m.prepare ?? []) {   // the tool's own edits for a new version, which a replacement cannot make
    const c = String(cmd).replaceAll('{version}', neu).replaceAll('{old}', old); const x = sh(c, repo, { timeoutS: 600, env });
    said.push(`  prepare: ${c}: ${x.rc === 0 ? 'done' : `exit ${x.rc}: ${x.out.slice(-300)}`}`); if (x.rc) missing.push(`the prepare step (${c})`);
  }
  for (const f of missing) said.push(`  NOT found in ${f}: ${old}`);
  const has = new RegExp(`(?<![\\d.])${esc(neu)}(?![\\d.])`); const off = files.filter((f) => !has.test(read(repo, f)));
  said.push(`sawbuck release bump: ${old} to ${neu} in ${repo}: ${off.length ? `NOT every file says it: ${off.join(', ')}` : 'every file in "versions" says it now; nothing is committed (read the diff, then commit on a branch)'}`);
  return { ok: !off.length && !missing.length, said };
}
