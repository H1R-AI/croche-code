#!/bin/sh
set -eu
work=$(mktemp -d ./croche/probe.XXXXXX)
trap 'rm -rf "$work"' EXIT
# Work on copies one level deeper. Do not edit a running session's adapter.
sed 's|from "../packages|from "../../packages|g;s/await rpc("started",id);/void id;/' croche/adapter.mjs > "$work/adapter.mjs"
sed 's|from "../packages|from "../../packages|g' croche/adapter.test.mjs > "$work/adapter.test.mjs"
if node --test "$work/adapter.test.mjs" >"$work/log" 2>&1; then
 echo "Missing journal acknowledgment survived" >&2
 exit 1
fi
grep -q 'tool boundary reject' "$work/log"
grep -q 'AssertionError' "$work/log"
echo 'killed missing journal acknowledgment'
