# LCode Computer Use Helper (`cua-helper` standalone branch)

This branch contains **only** the LCode Computer Use Helper runtime, unit tests, native PiP presenter, and 6-platform release packaging scripts (`darwin-arm64`, `darwin-x64`, `win32-x64`, `win32-arm64`, `linux-x64`, `linux-arm64`). It contains zero LCode desktop/web main application code.

## Release Artifacts (`cua-helper-v<version>`)

Tagging a commit on this branch with `cua-helper-v<version>` (matching `package.json#version`, e.g. `cua-helper-v1.0.10`) triggers `.github/workflows/cua-helper-release.yml` to build, verify, sign or seal, smoke-test, and publish the following assets.

- `LCode-Computer-Use-<version>-darwin-arm64.zip` (Signed/sealed Node SEA `.app` + Swift PiP)
- `LCode-Computer-Use-<version>-darwin-x64.zip` (Signed/sealed Node SEA `.app` + Swift PiP)
- `LCode-Computer-Use-<version>-win32-x64.zip` (Runtime closure + `@crowecawcaw/xa11y` MSVC x64 + `runtime-manifest.json`)
- `LCode-Computer-Use-<version>-win32-arm64.zip` (Runtime closure + `@crowecawcaw/xa11y` MSVC arm64 + `runtime-manifest.json`)
- `LCode-Computer-Use-<version>-linux-x64.zip` (Runtime closure + `manylinux_2_28` `GLIBC <= 2.28` x64 `.node` + `runtime-manifest.json`)
- `LCode-Computer-Use-<version>-linux-arm64.zip` (Runtime closure + `manylinux_2_28` `GLIBC <= 2.28` arm64 `.node` + `runtime-manifest.json`)
- `cua-helper-release.json` (`schemaVersion: 2` release receipt recording `version`, `sourceId`, `sourceCommit`, and SHA-256 digests for all 6 platform archives)

## Local Commands

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
node scripts/release-inputs.mjs
node scripts/release-artifact.mjs build win32 x64 ./dist-release
```
