# Pi pin and inherited edits

Croche Code stays on Pi 1.10.0. Take no upstream updates. Backport only a named important fix with a reproducer and a regression test. Never show Pi update prompts. The parent still verifies Croche skills and supplies the model catalog.

From the repository root, derive the inherited patch from Pi's public repository. Keep the committed tree as the only copy. Update this inventory when touching another inherited file.

```sh
git fetch --depth 1 https://github.com/earendil-works/pi e3cbc23cd206efce6f294a36ca6f618f39189a71
git diff --no-renames --binary --diff-filter=MT FETCH_HEAD HEAD > /tmp/croche-inherited.patch
```

The filter excludes additions, including `croche/` and the two new interactive files, and the parts of Pi that we removed. Use `--diff-filter=A` or `D` to list those.

**Removed, because Croche Code does not use it:**
- `apps/`, and the packages `chord`, `durable`, `env` and `evals`
- `packages/coding-agent/docs`, all `examples`, the changelogs, and the tests that need them (in `extensions-discovery.test.ts` only one case)
- Pi's own tools: `.pi/`, `.husky/`, `nix/`, `flake.*`, `AGENTS.md`, `pi-test.*`, `test.sh`, the CI workflows and most of `scripts/`

Runtime paths are relative to `packages/`. Here `ui/` means `coding-agent/src/modes/interactive/`. Run `node --test croche/*.test.mjs` after building. Manual checks use the Croche terminal.

| Inherited file | Purpose | Check |
| --- | --- | --- |
| `agent/src/agent-loop.ts` | Send only new input or current tool results | `history.test.mjs` includes ordinary Pi as a control |
| `coding-agent/src/core/agent-session.ts` | Delegate history, compaction and auth, interrupt on steering, a line break after `/skill:name` | `history.test.mjs`, `adapter.test.mjs`, `check-binary-open.py` |
| `coding-agent/src/core/client-identity.ts`, `coding-agent/src/core/model-runtime.ts`, `coding-agent/README.md` | Pi's Google sign-in client is out: Google approved it for Pi only | `git grep googleusercontent` finds only this line |
| `coding-agent/src/core/package-manager.ts` | Export how Pi finds skills and templates | `trust.test.mjs`, `check-binary-open.py` |
| `ui/components/settings-selector.ts` | Show only the settings that Croche Code keeps | `settings.test.mjs` |
| `ui/interactive-mode.ts` | Croche commands, session switching, our question for `/trust`, and startup without Pi checks | `commands.test.mjs`, `adapter.test.mjs`, `check-binary-open.py` |
| `ui/components/footer.ts` | Show prompt, target and plan percentage | `commands.test.mjs`, manually check after a turn |
| `ui/components/model-selector.ts` | Use the parent's catalog without refreshing Pi | Manually open `/model` and check the plan choices |
| `ui/components/thinking-selector.ts` | Label and filter the default profile | Manually search for Default in `/thinking` on a supported model |

Repository edits are relative to the root.

| Inherited file | Purpose | Check |
| --- | --- | --- |
| `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `.github/ISSUE_TEMPLATE/` | Speak for Croche Code instead of Pi | Read them |
| `LICENSE` | Add our copyright line below Pi's | Read it |
| `tsconfig.json`, `vitest.base.ts` | No paths to removed packages | The tests that CI runs |
| `.gitignore` | Ignore Python's `__pycache__/` | Read it |
| `package.json`, `package-lock.json`, `.npmrc` | Pin the bundled Croche SDK and CLI, without the wait for new versions. Build only what is left | `npm ci --ignore-scripts`, `skills.test.mjs`, CI bundle build |
