#!/bin/sh
# Run every check a build needs before handoff, on the platform it was built for: sh croche/check-build.sh <executable>...
# Offline, with no account or key. All checks run, also after a failure.
set -u
[ $# -gt 0 ] || { echo "usage: sh croche/check-build.sh <executable>..." >&2; exit 2; }
failed=0
check() {
  echo "== $*"
  if "$@"; then echo "PASS $*"; else echo "FAIL $*"; failed=1; fi
}
for binary in "$@"; do
  check "$binary" --version
  check python3 croche/check-binary-open.py "$binary"
  check python3 croche/check-binary-login.py "$binary"
done
exit $failed
