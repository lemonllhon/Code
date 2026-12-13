---
name: public-content-check
description: Audit LCode code, UI copy, specs, tests, fixtures, licenses, and commit messages before committing or running 3-way releases (origin, code, cfworker-remote) to ensure product claims match enforced behavior and zero credentials, internal addresses, personal paths, or unverified claims are disclosed.
---

# Public Content & Pre-Commit Disclosure Check

Run this check before committing or publishing changes across LCode's repositories (`origin`, `code`, `cfworker-remote`). Removing sensitive data in a later commit still leaves it in Git history.

## 1. Zero Unintended Disclosure

Audit diffs, test fixtures, snapshots, comments, and commit messages for:

- **Credentials & real user data:** Zero API keys, OAuth tokens, cookies, real account emails, phone numbers, or session transcripts from real user directories.
- **Internal endpoints & machine paths:** Never commit internal intranet URLs, private proxy addresses, developer local absolute paths (`C:\Users\<realname>`, `/Users/<realname>`), or build-machine symbols in binaries/bundles.
- **Reserved synthetic test identifiers:** Use RFC 2606 / RFC 5737 reserved domains and IPs in tests and examples (`example.com`, `.test`, `.invalid`, `192.0.2.0/24`, `user@example.com`, `/workspace/app`) and synthetic model IDs (`test-model`, `fixture-model`).

## 2. Claim Accuracy & Code Parity

- Substantive guarantees in UI labels, settings descriptions, and docs (`only`, `never`, `always`, `local-only`, `encrypted`, `read-only`, `isolated`) are valid **only** when enforced by the checked-out code and covered by an automated test; otherwise state the exact enforced boundary.
- Performance or token-saving claims must name the measured workload, platform, and recorded benchmark rather than unverified estimates.
- When removing or renaming a capability, clean up stale references across `specs/`, `.agents/skills/`, settings labels, and protocol schemas in the same change.

## 3. Third-Party Attribution & Release Inputs

- Whenever package manifests, vendored plugins, bundled language servers, or copied third-party files change, update `third-party/copied-components.json` / run `node scripts/licenses.mjs notices` and verify `node scripts/licenses.mjs check` + `node scripts/verify-release-inputs.mjs --source=index` pass before committing.
