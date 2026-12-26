#!/bin/sh
# Build the program with the SDK from npm and check it. Then build it for DEV with a made-up SDK package.
set -eu
unset CROCHE_DEFAULT_CLOUD_URL CROCHE_SDK_TARBALL
binary="$PWD/dist/$(node -p 'process.platform+"-"+process.arch')/croche-code"
check_build() {
  node croche/build.mjs
  if [ "$(uname -s)" = Darwin ]; then
    codesign --verify --strict "$binary"
  fi
  version=$("$binary" --version)
  echo "$version"
  case "$version" in
    "Croche Code "*" beta"*", Croche SDK $1; $2)") ;;
    *) exit 1 ;;
  esac
}

check_build "$(node -p 'require("./package.json").devDependencies["@h1r-ai/croche"]')" api.croche.ai
sh croche/check-build.sh "$binary"

fixture="$RUNNER_TEMP/guard-fixture"
mkdir -p "$fixture/package/dist" "$fixture/home"
cp croche/fixtures/guard-sdk.mjs "$fixture/package/dist/index.mjs"
printf '{"name":"@h1r-ai/croche","version":"1.2.3","exports":"./dist/index.mjs"}' > "$fixture/package/package.json"
printf '\000CROCHE_DEFAULT_CLOUD_URL=https://api.dev.croche.ai\000' > "$fixture/package/dist/core.wasm"
tar -czf "$fixture/sdk.tgz" -C "$fixture" package
export CROCHE_DEFAULT_CLOUD_URL=https://api.dev.croche.ai CROCHE_SDK_TARBALL="$fixture/sdk.tgz"
check_build 1.2.3 api.dev.croche.ai
python3 croche/check-binary-login.py "$binary"
(
  export HOME="$fixture/home"
  keys="$HOME/.croche-code/credentials"
  umask 077
  mkdir -p "$keys" "$HOME/work"
  cd "$HOME/work"
  # Key files are no sign-in: only the sign-in of this program counts.
  for key in project.key server.key; do echo synthetic > "$keys/$key"; done
  if "$binary" </dev/null 2>error; then exit 1; fi
  grep -Fx 'Run croche-code login to sign in.' error
)
