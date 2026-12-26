# Croche Code · Built on Pi

Croche Code is a free, open-source coding agent for your terminal, built on [Pi](https://pi.dev) and powered by [Croche](https://croche.ai). Pi provides the terminal and coding tools. Croche manages memory, models and usage. Croche Code is one of the official apps built on the Croche SDK.

**Croche Code is in beta.**

## Install

On macOS (Apple silicon) and Linux (x64 and arm64):

    curl -fsSL https://github.com/H1R-AI/croche-code/releases/latest/download/install.sh | sh

Run the same line again to update. Then start it in the folder you want to work in:

    croche-code

The first start asks you to sign in with your Croche account. Croche Code uses the weekly development allowance of your plan. The [user guide](croche/README.md) describes sign-in, conversations, app setup and the commands.

**Permissions.** Croche Code has no built-in sandbox and does not ask before it edits files or runs commands. It runs with the permissions of the user who started it, so it can reach your files, credentials and network. If you need stronger limits, run it in a container or a virtual machine.

## Build it yourself

With Node 26.3.1:

    npm ci --ignore-scripts
    npm run build
    node croche/build.mjs

The program is in `dist/<platform>-<arch>`. [croche/BUILDING.md](croche/BUILDING.md) has the details and the checks.

## Problems and ideas

Open an [issue](https://github.com/H1R-AI/croche-code/issues/new/choose) or write to support@h1r.ai. Report security problems [privately](SECURITY.md).

## Licence

The source is under the [MIT licence](LICENSE). It contains a modified copy of Pi, which is under the same licence.

**The MIT licence does not cover the Croche SDK and CLI.** They come from npm, are part of the built program and have their own licence. The Croche service has its own terms.
