# Contributing to Portaless

> Canonical English version (`v1.0.x`). The frozen Spanish archive is [`CONTRIBUTING_es.md`](./docs/es/CONTRIBUTING_es.md).

Thanks for your interest in contributing! You do not need to know the entire codebase to help. Before starting, check the real per-module status in [`ROADMAP.md`](./ROADMAP.md) and the [Plain-language Glossary](./docs/glossary.md#plain-language-glossary).

## Pull Requests we welcome

- **Clarity and usability:** fixing confusing steps in the 4 getting-started missions, improving error messages so they state what is missing and how to fix it, or fixing broken links.
- **Focused bug fixes with tests:** reproducing an issue with a unit test in `tests/unit/` and fixing it with the smallest safe change.
- **Security reviews:** auditing authentication, permissions, or plugin isolation using [`docs/security-review-guide.md`](./docs/security-review-guide.md) (no commit rights required).
- **Specification ambiguity reports:** opening a [Specification ambiguity](./.github/ISSUE_TEMPLATE/spec_ambiguity.md) issue whenever a rule or conformance vector forced you to guess.
- **Third-party plugins:** building external plugins that import **only** `@portaless/plugin-sdk` (maintained in its own repository, [`geroiloyola/portaless-plugin-sdk`](https://github.com/geroiloyola/portaless-plugin-sdk); see [`docs/plugin-author-guide.md`](./docs/plugin-author-guide.md)).

## Pull Requests we reject (and why)

- **Breaking optional modules:** toggling `ENABLE_COMMERCE` or `ENABLE_TRUST_LAYER` off must never break the base site.
- **Importing core internals from a plugin or adding heavy dependencies to `src/`:** static satellite sites must remain lightweight and compliant with strict CSP A-07.
- **Hiding limitations or marking unfinished `TODO` work as shipped:** Portaless documents `501` capabilities and open gates honestly.
- **Commits without a DCO sign-off (`git commit -s`)** or edits to protected files (`SPEC-PIN.json`, frozen archives in `docs/archive/` or `docs/es/`).

## Example of a great first PR

1. Pick a small, concrete improvement (for example: *"Add expected command output to a step in `docs/DEPLOY_GITHUB_PAGES.md`"* or *"Add a unit test for a missing environment variable error"*).
2. Create a branch from `main`: `git checkout -b fix/clear-error-hint origin/main`.
3. Make the smallest change needed and run local checks (`npm run check:boundaries`, `npm run verify:claims`, `npm test`).
4. Commit with DCO sign-off: `git commit -s -m "docs: add expected output for Mission 1"`.
5. Open a Pull Request explaining **what problem it solves**, **how you tested it**, and **any known limits**.

## General engineering rules

1. Open an Issue before a large PR to align on the approach.
2. Every new module must be optional by default.
3. Any `TODO` you resolve must include a test in `tests/unit/` or `tests/e2e/`.
4. Plugins must declare their capabilities in a manifest and never add implicit access to network, storage, or user data.
5. Respect the license boundaries (Core AGPL-3.0, specification CC BY 4.0, `@verared/*` Apache-2.0, Plugin SDK MIT) documented in [`docs/architecture/licensing-boundaries.md`](./docs/architecture/licensing-boundaries.md) and the section below.

## Licensing, the Plugin SDK, and the DCO

Portaless has two licenses: the core (`functions/`, `src/`, every `packages/` except the SDK) is **AGPL-3.0** (`LICENSE`); the Plugin SDK (external repository [`geroiloyola/portaless-plugin-sdk`](https://github.com/geroiloyola/portaless-plugin-sdk)) is **MIT** (`LICENSE` in that repository), so a closed-source plugin that imports it never incorporates AGPL code.

**Copyright ownership (recorded 2026-10-15).** The two commit identities in this repository's history — `geroiloyola` and `linstarkcorp` — are **the same copyright holder** (Linstark is the corporate entity behind the commercial layer; see `docs/architecture/ecosystem-boundaries.md`). This is stated explicitly because the SDK's MIT license is only clean if code moved from AGPL to MIT has a single holder, and a reviewer years later must not have to infer it. Verify against a full clone (this repository's own clone may be shallow and see only part of the history):

```sh
git log --format='%ae %an' | sort -u
git log --format='%ae' -- packages/plugin-sandbox/src/types.ts | sort -u
```

**One-way rule.** Only code whose copyright holder is the author crosses from the core (AGPL) to the SDK (MIT). The reverse direction — MIT-licensed SDK code reused inside the AGPL core — is fine: MIT is compatible with AGPL. Copying AGPL code into the MIT SDK is **not** allowed without the permission of every holder, which is what the check above establishes, file by file. The SDK re-declares its own types and catalog as its own document; equivalence with the core is guaranteed by a test on the AGPL side (`tests/unit/plugin-sdk-parity.test.ts`), not by a runtime import.

**DCO.** Contributions are accepted under the **Developer Certificate of Origin 1.1** (full text below): sign off every commit with `git commit -s` (`Signed-off-by: Name <email>`). The DCO certifies each contribution; it does **not**, by itself, authorize moving existing AGPL code to the MIT SDK — the ownership note above is what does that.

### Developer Certificate of Origin 1.1

```text
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.

Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

## Code of conduct

Be respectful, specific in your bug reports, and honest about limitations when proposing a feature — this project prioritizes clearly documenting what does not work yet over pretending everything is solved.
