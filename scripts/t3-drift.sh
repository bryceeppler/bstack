#!/usr/bin/env bash
set -euo pipefail

usage="usage: scripts/t3-drift.sh [<sandbox checkout>]

Re-captures t3/snapshot/, reruns every probe into t3/probes/results.json, closes
the sandbox's probe PRs and worktrees, runs the checker and its tests, and prints
what changed under t3/. The sandbox defaults to ~/git/t3-probe-sandbox.
Settle the threads the capture and the probes print afterwards."

[ "${1:-}" != "-h" ] && [ "${1:-}" != "--help" ] || { echo "$usage"; exit 0; }

root=$(git rev-parse --show-toplevel)
sandbox=${1:-$HOME/git/t3-probe-sandbox}

node "$root/scripts/t3-snapshot.mjs" --project "$sandbox"
node "$root/scripts/t3-probe.mjs" --project "$sandbox"
node "$root/scripts/t3-probe.mjs" --project "$sandbox" --cleanup
git -C "$root" diff --stat -- t3/
node --test "$root/scripts/"
node "$root/scripts/check-t3-native.mjs"
