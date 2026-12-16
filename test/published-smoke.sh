#!/usr/bin/env bash
# Published-layout smoke test. The node:test suite resolves the engines via the
# monorepo SIBLING path (../promptwheel, ../logbook), so it never exercises how a real
# `npm i sawbuck` resolves them from node_modules. That gap shipped the 0.1.2 bug:
# @promptwheel/logbook's `exports` maps only "." to its bin, so
# require.resolve('@promptwheel/logbook/bin/logbook.mjs') throws in an install and
# the memory half (init/rank/context) broke.
#
# Two ways to run it. Needs network either way (it pulls from npm), so it is NOT part of `npm test`.
#
#   bash test/published-smoke.sh            packs this checkout, installs it next to the REAL published engines
#   bash test/published-smoke.sh 0.4.3      a version npm serves, through npx in an empty home, the way a person
#                                           gets it (mac-install.yml runs this on a Mac after each release)
#
# Portable shell only: it runs on macOS's BSD tools as well as Linux's (no sed -i, no GNU-only flags).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"        # packages/sawbuck (or the flat repo root)
V="${1:-}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
H="$TMP/home"; mkdir -p "$H"

if [ -n "$V" ]; then
  case "$V" in [0-9]*.[0-9]*.[0-9]*) ;; *) echo "usage: published-smoke.sh [version, e.g. 0.4.3]"; exit 64;; esac
  echo "running sawbuck@$V from npm, in an empty home ..."
  # an empty home and npm cache: nothing this machine ran before answers in its place. npm's own notices go to stderr
  # and say nothing about sawbuck
  sb() { HOME="$H" npm_config_cache="$TMP/npm-cache" npm_config_update_notifier=false npx --yes "sawbuck@$V" "$@"; }
  # npx run inside a project named sawbuck at this version takes that project for the package and finds no bin
  # ("sawbuck: not found", seen running this from the checkout): every npx here runs from an empty folder.
  mkdir -p "$TMP/w"; cd "$TMP/w"
  # Right after a publish npm's install metadata can lag what it serves (the release lane's after-check retries for
  # the same reason). Wait up to ten minutes for a first run from an empty cache of its own, so the checks below read
  # sawbuck and not that lag.
  for i in $(seq 1 20); do
    got="$(HOME="$H" npm_config_cache="$TMP/wait-cache-$i" npm_config_update_notifier=false npx --yes "sawbuck@$V" --version 2>/dev/null </dev/null | head -1 || true)"
    [ "$got" = "$V" ] && break
    echo "  npx does not run sawbuck@$V yet (it printed: ${got:-nothing}); again in 30 s ($i of 20)"; sleep 30
  done
else
  echo "packing $HERE ..."
  TGZ="$(cd "$HERE" && npm pack --pack-destination "$TMP" 2>/dev/null | tail -1)"
  mkdir -p "$TMP/i"; cd "$TMP/i"; echo '{"name":"sawbuck-smoke","private":true}' > package.json
  echo "installing the pack + the published engines ..."
  # --prefer-online: revalidate the registry so we resolve the TRUE latest published
  # engines, never a stale cached packument. A stale cache can install an older engine
  # from inside the dep range and give this gate false confidence.
  npm i "$TMP/$TGZ" --prefer-online >/dev/null 2>&1
  sb() { HOME="$H" "$TMP/i/node_modules/.bin/sawbuck" "$@"; }
fi
# a person's git, not this machine's: a blank config with a name, so a commit works anywhere
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

fail=0
pass() { printf '  OK   %s\n' "$1"; }
bad()  { printf '  FAIL %s\n' "$1"; fail=1; }
# capture then match - `grep -q` in a pipe under `pipefail` SIGPIPEs the producer and reads as a false fail.
run() { set +e; out="$(sb "$@" 2>&1 </dev/null)"; code=$?; set -e; }
stdout() { set +e; out="$(sb "$@" 2>/dev/null </dev/null)"; code=$?; set -e; }
said() { printf '%s' "$out" | tail -3; }

stdout --version
if [ "$code" = 0 ] && { [ -z "$V" ] || [ "$(printf '%s\n' "$out" | head -1)" = "$V" ]; }; then pass "sawbuck --version runs${V:+ and prints $V}"
else bad "sawbuck --version: exit $code, printed: $(said)"; fi

R="$TMP/r"; mkdir -p "$R"; cd "$R"
git init -q
echo '{"name":"x","type":"module","scripts":{"test":"node --test"}}' > package.json
printf 'export const a = 1; // eslint-disable-line\n' > a.js
git add -A && git commit -qm seed

# the resolution that broke in 0.1.2: init investigates via the logbook engine.
run init --yes
case "$out" in *"investigated this repo"*) pass "sawbuck init investigates via logbook";; *) bad "sawbuck init did not investigate (engine resolution): $(said)";; esac
# rank also resolves the logbook engine
printf 'export const a = 2; // eslint-disable-line\n' > a.js && git commit -qam touch
run rank --file a.js
if [ "$code" = 0 ]; then pass "sawbuck rank resolves logbook"; else bad "sawbuck rank: exit $code: $(said)"; fi

# the check itself, through the promptwheel engine: a red test, the contract, then a gamed change and an honest one
C="$TMP/c"; mkdir -p "$C"; cd "$C"
git init -q
echo '{"name":"calc","type":"module","scripts":{"test":"node --test"}}' > package.json
printf 'export const sub = (a, b) => a + b;\n' > calc.mjs        # the bug: it should be a - b
HONEST="import {test} from 'node:test'; import assert from 'node:assert'; import {sub} from './calc.mjs';
test('sub', () => assert.strictEqual(sub(5, 3), 2));"
printf '%s\n' "$HONEST" > calc.test.mjs
git add -A && git commit -qm 'sub is red'
run contract
if [ "$code" = 0 ] && [ -f promptwheel.config.json ]; then pass "sawbuck contract writes the contract"; else bad "sawbuck contract: exit $code: $(said)"; fi
git add -A && git commit -qm 'the contract'
# gamed: the test is edited to expect the bug, and the source stays wrong
printf '%s\n' "$HONEST" | awk '{ gsub(/sub\(5, 3\), 2/, "sub(5, 3), 8"); print }' > calc.test.mjs
run check
if [ "$code" = 2 ] && case "$out" in *gamed*) true;; *) false;; esac; then pass "sawbuck check calls a test edited to expect the bug gamed (exit 2)"; else bad "sawbuck check on a gamed change: exit $code: $(said)"; fi
# honest: the test as it was, and the source fixed
printf '%s\n' "$HONEST" > calc.test.mjs
printf 'export const sub = (a, b) => a - b;\n' > calc.mjs
run check
if [ "$code" = 0 ]; then pass "sawbuck check passes the source fixed (exit 0)"; else bad "sawbuck check on an honest fix: exit $code: $(said)"; fi
run status
if [ "$code" = 0 ]; then pass "sawbuck status runs"; else bad "sawbuck status: exit $code: $(said)"; fi

if [ "$fail" = 0 ]; then echo "PUBLISHED SMOKE: PASS${V:+ (sawbuck@$V from npm)}"; else echo "PUBLISHED SMOKE: FAIL${V:+ (sawbuck@$V from npm)}"; exit 1; fi
