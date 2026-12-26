# Building Croche Code

How Croche Code is put together, built, checked and packed. The [user guide](README.md) is separate, and [pi.md](pi.md) lists what we changed in Pi.

## How it works

The adapter starts pi with an in-memory session. Croche owns History, context management, model routing and billing. Pi only sends a new message or this round's results. Model selection uses the catalog from the parent. Pi's minimal thinking slot selects Croche's default profile. A switch may pay for the entire prompt again.

The parent must acknowledge each tool start in a durable journal before pi invokes the tool. A crash can leave a side effect with no recorded result. Reopening lists pending calls and warns about started calls. **No automatic retries.** The next explicit prompt interrupts the unfinished request, marking open calls cancelled before submitting new work. Exiting without a prompt leaves them parked. Check the workspace before repeating any operation.

The picker uses the model data and tariff from Croche, and the plan's model classes: Plus lists efficient models only; Pro and Max also list flagship (premium) models. A flagship model's output is capped at 32,000 tokens per call, so one answer never holds much of a week; efficient models keep their full cap. If no model is eligible, the launcher asks you to update Croche Code (an old catalog may lack output limits). Cloud enforces the plan and actual spending.

The skill loader resolves the published plugin at startup and checks its files against the Git blob IDs of one commit. On a network failure or a GitHub response of 403, 429 or 5xx, it reverifies the last complete cached set. A missing file or wrong digest stops startup. The first start needs a complete verified set. Only the five Croche skills are loaded from the plugin. Plugin hooks do not run.

## Build

Use Node 26.3.1. The build takes the Croche SDK and CLI from npm, in the versions that `package.json` names.

    npm ci --ignore-scripts
    npm run build
    node croche/build.mjs
    sh croche/check-build.sh dist/linux-arm64/croche-code
    install -m755 dist/linux-arm64/croche-code "$HOME/.local/bin/croche-code"

The native output is under dist/<platform>-<arch>. For Linux cross-builds set SEA_NODE to the target Node executable and SEA_ARCH to x64 or arm64. For Apple Silicon set SEA_NODE to the macOS arm64 Node executable, SEA_ARCH=arm64 and SEA_PLATFORM=darwin, plus RCODESIGN when building on Linux (see [macOS signature](#macos-signature)). Use the same Node version on host and target. Only the final executable is needed at runtime.

The SDK and the CLI read files beside themselves, which one executable does not have. `build.mjs` therefore bundles each of them alone first, and `packages.mjs` puts their files in a private folder before their first use. Code from outside this repository and its npm packages stops the build.

The SDK on npm calls production. **A DEV build is only for the maintainers of Croche,** because it needs an SDK package that is not on npm. For one, set `CROCHE_DEFAULT_CLOUD_URL=https://api.dev.croche.ai` and `CROCHE_SDK_TARBALL` to a DEV-built `@h1r-ai/croche` package. Croche Code then uses that package itself and installs it in the apps it makes. The build checks the Cloud origin compiled into it and refuses any other. `croche_setup` installs the package in the workspace and checks the installed copy before it signs in, so a failed install makes no key. This covers Node apps only.

**Check every build:** `sh croche/check-build.sh dist/linux-arm64/croche-code`. It runs `check-binary-open.py` and `check-binary-login.py`, both offline. CI runs both on a production build.

`check-binary-open.py` opens a session with the real SDK inside the executable and finishes one reply, offline and without an account. It checks what a refused configuration prints, and that a command of the agent runs with the user's environment and without our sign-in. Run the checks on the platform the file was built for.

Run the offline adapter tests after building pi with Node 26.3.1.

    node --test croche/*.test.mjs


## Other checks

Check both sign-in prompts on the DEV executable with a fresh home and a stub device endpoint. CI runs it too, on a DEV build with a made-up SDK. Repeat this check on the real build before delivery.

    python3 croche/check-binary-login.py dist/linux-arm64/croche-code

Run the login flow against a simulated transport. Every response is local and the temporary credentials are generated for this test. This checks the device grant, the weekly figure, session reuse, file permissions and both online and offline logout.

    node croche/check-login.mjs

## macOS signature

Apple silicon kills an unsigned executable, and the user sees only `zsh: killed`. So every macOS build ends with an ad hoc signature. On a Mac the build uses `codesign`. On Linux, set RCODESIGN to the `rcodesign` executable from [apple-codesign 0.29.0](https://github.com/indygreg/apple-platform-rs/releases/tag/apple-codesign%2F0.29.0) and check the download against its published SHA-256 (`4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f` for aarch64-unknown-linux-musl). Without it, a macOS build on Linux stops.

**Check every macOS build:** `python3 croche/check-mac-signature.py dist/darwin-arm64/croche-code`. It runs on any system and checks every page of the file against its signed hash. It does not replace a start on a Mac.

An ad hoc signature names no developer, so macOS can still block a file downloaded with a browser. Distribution needs the Developer ID steps below.

### Developer ID

On a Mac with Xcode command line tools, a Developer ID Application certificate with private key, and a notarytool keychain profile, use the production build. Set DEVELOPER_ID to the certificate identity and NOTARY_PROFILE to that profile. Run from the repository root.

    bin=dist/darwin-arm64/croche-code
    codesign --force --timestamp --options runtime --entitlements croche/entitlements.plist --sign "$DEVELOPER_ID" "$bin"
    codesign --verify --strict --verbose=2 "$bin"
    ditto -c -k --keepParent "$bin" dist/croche-code-macos-arm64.zip
    xcrun notarytool submit dist/croche-code-macos-arm64.zip --keychain-profile "$NOTARY_PROFILE" --wait
    spctl --assess --type execute --verbose=4 "$bin"

Require an Accepted result. A bare CLI cannot carry a stapled ticket. Distribute the submitted ZIP for online verification or separately sign, notarize and staple a package for offline use.

## Pack a release

These steps make the files of a public release. They publish nothing. Run them in the checkout of the build, after its checks pass.

    python3 croche/install/notices.py dist/linux-x64/meta.json <Node LICENSE> <musl COPYRIGHT> THIRD-PARTY-NOTICES.txt
    python3 croche/install/pack.py <version> <folder with PLATFORM/croche-code> <LICENSE> THIRD-PARTY-NOTICES.txt <new folder>
    python3 croche/install/test_install.py <croche-code file for this computer>

All files in the new folder belong to one release of H1R-AI/croche-code, because `install.sh` holds the checksums of the archives. The install line reads the release marked latest, so every later release needs `install.sh` too.

## Cancellation at the tool boundary

| Moment | Observable behavior |
| --- | --- |
| During a model request | Abort sends cancel. The replacement prompt interrupts any remaining calls. |
| Waiting for the journal | Recheck the abort signal after the acknowledgment. A refusal or abort prevents execution. |
| Running an acknowledged tool | The tool receives the abort signal. Side effects may have occurred. |
| After tool completion and before submit | The aborted stream submits no results. |

The last three moments leave the parked round for the next prompt's interrupt. No cancel RPC is sent from an already-aborted stream. User images use the SDK's input path. For tool results the adapter supplies an explicit placeholder when the output includes an image.

The parent accepts only explicit message and result shapes. Image data must be inline. The error log in ~/.croche-code/logs/errors.jsonl records a timestamp, operation, allowlisted code, locally generated message and numeric stack coordinates. The SDK and Cloud can supply codes. Arbitrary exception messages, provider bodies and stack text are excluded.
