# Portaless Security Policy

> Canonical English version. The Spanish archive is [`SECURITY_es.md`](./docs/es/SECURITY_es.md).

## Reporting a vulnerability

> **Owner action pending.** This repository does not yet publish a private
> security contact. No email address, form or GitHub private-vulnerability
> channel is configured here, and this policy does not invent one. The owner
> must publish a private channel before the project can offer coordinated
> private disclosure to the general public.

Do not open a public issue to report a vulnerability. Until a private channel
is published, use the private contact the owner provided when onboarding the
operator, and include:

- description and potential impact;
- affected version and component;
- steps to reproduce;
- proof of concept, if available;
- proposed mitigation, if you have one.

Do not publish exploitation details until an assessment and coordinated disclosure have happened.

## Security status

Portaless **v2.1.0** is open: anyone can create their own site today, free, on GitHub Pages or on their own node — no invitation and no waitlist. It is under active development, so it must not be considered production-ready, nor used with sensitive data, without an independent review and validation of the deployment environment.

Areas that require special attention:

- authentication, MFA/TOTP, sessions and OAuth/SSO;
- password recovery and persistence of its tokens;
- plugin sandbox isolation and limits;
- permissions, especially `content:write`;
- self-hosted and edge execution adapters;
- npm dependencies and supply-chain vulnerabilities;
- Cloudflare, SQLite, and deployment secret configuration.

## Bus factor (single-maintainer risk)

Portaless has **one human point of failure**: a single author with merge
permissions and the only deep knowledge of the codebase. This is a
documented risk, not a hidden one.

**Decision (recorded 2026-10-15; revised for v1.1.1): open product, guarded third-party onboarding.**

Portaless does not open public sign-up while there is a single
maintainer. Instead:

1. **The product is open; only third-party production data is
   guarded.** Anyone can install, publish and self-host Portaless today
   without asking permission. What this section does not do is offer a
   hosted, account-based onboarding for a stranger's production data
   while there is a single maintainer — and any operator who wants that
   is told about the risk explicitly before onboarding.
2. **An account-based hosted sign-up requires a second maintainer with real merge
   permissions first.** Not a full-time hire — someone who reviews and
   can merge pull requests **without the author's approval being
   required**. This does not mean the author is absent from every pull
   request; it means that person *could* merge alone if it came to
   that, so that an unavailable author does not leave the project
   stalled. That is the minimum that turns "one point of failure" into
   "two people who can catch each other's mistakes."
3. **Where that second maintainer is expected to come from**: the
   author's existing network of people with demonstrated technical
   trust (prior collaborators, clients from unrelated projects who
   understand the codebase's domain), or an external APW/LTP
   implementer from Phase 4 of the [roadmap](./ROADMAP.md) — someone
   who, by successfully implementing the protocol independently, has
   already demonstrated they understand it well enough to review code
   against it.
4. **This section is updated, not just the ROADMAP checkbox**, the day
   a second maintainer gains merge permissions — with their name (or
   handle) and the date, so this stays a verifiable fact, not a stale
   promise.

Until all four conditions above are met, Portaless stays openly
installable and freely publishable, while account-based hosted
onboarding for third-party production data waits — and this file is the
place that says so, not a marketing page.

The companion review item — a minimal external security review of the
auth flow and plugin sandbox — is mapped in
[`docs/security-review-guide.md`](./docs/security-review-guide.md) so a
second pair of eyes has a concrete starting point.

## Minimum operational requirements

Before a public deployment:

- store secrets in environment variables or a secret manager;
- never commit `.env` files, databases, private keys, or certificates;
- use `npm ci` and keep `package-lock.json` up to date;
- run the build, the tests, and the dependency audit;
- apply rate limiting to login, MFA, and password recovery;
- set `Secure`, `HttpOnly`, and `SameSite` cookies where applicable;
- validate `state`, PKCE, and redirect URLs in OAuth;
- use shared persistence for sessions and recovery in distributed deployments;
- validate manifests and grant capabilities with a deny-by-default policy;
- limit memory, CPU, execution time, and network output for each plugin;
- review every third-party plugin as untrusted code.

## Secrets and sensitive data

The repository contains example files, not production secrets. Before publishing or deploying, run a secret scanner over the tree and, where applicable, over the history. If a credential is found, revoke and rotate it before attempting to clean the history.

Never enable `PORTALESS_DEV_MODE` in production: that option can return recovery tokens in the HTTP response.

## CI controls

Continuous integration must block changes when these fail:

- reproducible install with `npm ci`;
- production build;
- automated tests;
- `npm audit --audit-level=high`;
- manifest validation and secret scanning.

An audit result must not be silenced with `|| true` unless there is a documented, scoped, reviewed exception with an expiration date.

The checked-in workflows install from the lockfile with `npm ci`; `Security Scan`
runs on pull requests and pushes to `main`, checks the installed sandbox runtime,
audits dependencies against the time-bounded allowlist, and scans fetched Git
history for secrets.

**A workflow existing does not make it a merge gate.** Branch protection on
`main` is an external GitHub setting. It was verified on **2026-10-22** with
`GET /repos/geroiloyola/portaless/branches/main/protection`:

- required status checks: `build`, `docker-smoke`, `upgrade`,
  `Todos los tests + cobertura (Node 24)`, `vitest tests/unit (Node 24)`,
  `audit`; `strict: true`;
- required approving reviews: `1`; `dismiss_stale_reviews: true`;
  `require_code_owner_reviews: false`; `require_last_push_approval: false`;
- `enforce_admins: true`;
- `allow_force_pushes: false`; `allow_deletions: false`;
- `required_conversation_resolution: true`;
- `required_signatures: false`; `required_linear_history: false`;
  `lock_branch: false`; `allow_fork_syncing: false`.

`GET /repos/geroiloyola/portaless/rulesets` returned `[]`: there are no
repository rulesets, so the classic branch protection above is the effective
rule. That response does not expose a `bypass_actors` field, so this policy
makes no claim about bypass actors. If the GitHub setting changes,
this paragraph is stale and the setting is the source of truth. The security
scan uses `npm ci`, the time-bounded audit allowlist, the `isolated-vm` version
check, and a pinned Gitleaks action over fetched history. The Gitleaks scan is
a **step inside the `audit` job**, not a separate commit status. Playwright is
a **step inside the `build` job** of `ci.yml`, not a separate commit status;
requiring `build` therefore requires Playwright, and requiring `audit`
therefore requires Gitleaks plus `npm audit` and the `isolated-vm` check.

## Technical transparency (v2.1.0)

Three verifiable facts about the current cryptographic surface, stated without
polish.

### 1. Signing-input coverage (`alg` / `kid`), `gst-v2`, `v1` emission retirement & anti-downgrade

Since **v2.0.0** (Phase 3 cutover) and finalized in **v2.1.0** (Phase 4 safe
prune), `alg` and `kid` travel **inside the signed bytes** across all active
emission surfaces and public `v1` emission APIs are retired:

- `packages/pqc-crypto/src/hybrid.ts` emits `portaless-pqc-hybrid/v2` only
  (`signHybridV1` is retired from `@portaless/pqc-crypto`), signing
  `{ schema, version, alg, kid, domain, payloadSha256 }` via JCS under both
  Ed25519 and ML-DSA-65.
- `packages/pqc-crypto/src/slh.ts` retires public `sealGusTimestamp` emission
  while permanently preserving read-only `verifySlhTimestampSeal` and
  `verifyWitnessReceipt` for historical `portaless-gus-seal/v1` artifacts.
- `packages/pqc-crypto/src/witness.ts`, `portaless-plugin-signature/v2`, and
  `portaless-release-manifest/v2` (`src/lib/core-upgrade-core.mjs`, zero PQC
  imports in `src/`) bind `alg`, `kid`, and the public key descriptors inside
  the canonical signed payload. `packages/pqc-crypto/src/c2pa-bridge.ts` and
  `scripts/export-c2pa.mjs` emit `org.verared.pqc` (`v2`) only and reject
  `profile: "v1"` fail-closed (`V1_EMISSION_RETIRED`), while
  `decodeJumbfManifest` remains dual `v1 | v2` read-only.
- `functions/_shared/provenance-pqc.js` emits `gst-v2` seals exclusively
  (rejecting `sealFormat: "v1"` / `slh` emission fail-closed with
  `V1_EMISSION_RETIRED`), paired with atomic domain-bound anti-replay
  (`SQLiteReplayStore` on migration `v28`, `gst_replay_nonces`), and enforces
  fail-closed per-identity anti-downgrade (`minVersion: 2`) post-cutover, on
  malformed `artifactCreatedAt`, and — since `v2.1.0` (`H-C`) — when both
  `artifactCreatedAt` and `evidence.createdAt` are absent.
- Anti-downgrade is enforced **per identity** (`POST /api/votes` and
  `verifyProvenancePqc`): there is **no global `allowLegacyV1` flag**. External
  voters without a pinned or KEL-registered PQC key keep Ed25519-only voting,
  and historical `v1` artifacts (`portaless-gus-seal/v1` via `slh.ts` and
  pre-cutover `v1` hybrid envelopes with a valid signed/persisted pre-cutover
  timestamp) remain permanently verifiable in read-only mode.

### 2. TCJ+0 time-scale (resolved in v2.0.0)

`src/lib/gus-time.ts` embeds the frozen **`IERS-C-2026.1`** leap-second table
(zero external imports in `src/`, bit-for-bit parity with
`@verared/gerarion-time@0.2.0`) and emits **real TCJ** (`TCJ = TAI + 8400 s`,
8,437 s ahead of UTC post-2017) by default. Legacy UTC-labeled `gt-*` timestamps
are rejected by the `v2.1.0` conformance suite (`gus-tcj-v2.reject.utc-labeled-tcj`)
and remain accepted only on the read-only historical `v1` verification path.
Existing `v1.x` satellite sites must upgrade via the `v1.9.0` dual-verification
bridge (`v1.x → v1.9.0 → v2.0.0 → v2.1.0`).

### 3. Reference-model status (open walls)

Portaless / VeraPQC is a reference implementation, not a standard. Three
external requirements stay open before that claim could be made, and none can be
closed from inside this repository:

- **(a) A second independent implementer.** Someone else, working from the
  specification and the published conformance vectors rather than from this
  code, must pass **L0** and **L1** of the APW / APWC conformance suite
  (`npm run conformance:l0`, `npm run conformance:l1`, `npm run conformance:apw:v2`).
  Until then, "conformant" means "agrees with this implementation".
- **(b) An independent external cryptographic audit.** No third party has
  audited the hybrid Ed25519 + ML-DSA-65 v2 envelope, the `gst-v2` / SLH-DSA
  seals, the `did:apw` key-event log or the witness/transparency-log path.
- **(c) External CA-backed C2PA COSE_Sign1 / X.509 signing.** The C2PA `v2`
  bridge (`org.verared.pqc` + JUMBF sidecar) remains unsigned; claim-level
  COSE_Sign1 signatures with a C2PA-trusted CA certificate are external.

All three are tracked as external milestones in [`ROADMAP.md`](./ROADMAP.md).
The repository does not describe any of them as done.

## Scope and limitations

This policy describes the project's process and security expectations; it is not a security guarantee nor a certification. Final security also depends on configuration, the infrastructure provider, dependencies, installed plugins, and the deployment's operational controls.

Architecture documentation and the roadmap may contain experimental or pending functionality. Do not assume a feature is production-ready just because its file or interface exists.
