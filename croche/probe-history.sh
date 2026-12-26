#!/bin/sh
set -eu
file=packages/agent/dist/agent-loop.js
tmp=$(mktemp -d)
cp "$file" "$tmp/original"
trap 'cp "$tmp/original" "$file"; rm -f "$tmp/original" "$tmp/result"; rmdir "$tmp"' EXIT
sed 's/messages.slice(start).filter/messages.filter/' "$tmp/original" >"$file"
if node --test croche/history.test.mjs >"$tmp/result" 2>&1; then exit 1; fi
grep -q 'passive sends only deltas' "$tmp/result"
grep -q 'deep-equal' "$tmp/result"
