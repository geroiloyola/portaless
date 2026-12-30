# Portaless documentation index

> These documents are also published as a site at **`/docs/`** (grouped as Getting started, Guides, Reference and Concepts). The site is a **projection** of the Markdown in `docs/` — the files below are the single source, and only a curated subset is published (`src/lib/docs-nav.mjs`); the rest stays on GitHub.

> As of October 2026, **canonical documentation is English**. Spanish originals are preserved intact as archives under [`docs/es/`](./es/) (nothing was deleted); where an archive and the English file disagree, the English file wins. Some deeper design/history documents remain Spanish-only (marked below) — translations are welcome as contributions.

## What lives where — the five repositories

Each document and each piece of code has one owner. Anything else is a short pointer.

| Repository | License | Owns | Does **not** own |
|---|---|---|---|
| [`geroiloyola/portaless`](https://github.com/geroiloyola/portaless) (this repo) | AGPL-3.0-or-later | The CMS node: Astro site, admin, visual editor, MCP server, self-host/deploy, Permissions Center, host integration of the stack (`functions/`, `server/`, `schema.sql`), `site-profiles/`, and these docs (`docs/architecture/` host design, `docs/testing/`, `docs/decisions/`) | The normative spec, the neutral `@verared/*` libraries, the plugin contract, the demo templates |
| [`verared/vera-trust-spec`](https://github.com/verared/vera-trust-spec) | CC BY 4.0 | Normative specification (APW, Local Trust Protocol, SVRI/HSVR), test vectors, gates, the A/B/C resolution-chain proposal, standard-level roadmap and vision | Any implementation or host code |
| [`verared/vera-trust-stack`](https://github.com/verared/vera-trust-stack) | Apache-2.0 | Neutral TypeScript reference implementation published as `@verared/*@0.1.0`, conformance tests, runtime parity, package roadmap | Host UI, persistence, admin |
| [`geroiloyola/portaless-plugin-sdk`](https://github.com/geroiloyola/portaless-plugin-sdk) | MIT | `@portaless/plugin-sdk`: the only surface a third-party plugin imports | Sandbox runtime (stays here) |
| [`geroiloyola/portaless-templates`](https://github.com/geroiloyola/portaless-templates) | CC0-1.0 | `@portaless/templates`: the fictional demo and visual gallery | Real site content |

Historical planning lives in [`archive/`](./archive/README.md); Spanish archives of the root documents live in [`es/`](./es/). Status is tracked only in [`../ROADMAP.md`](../ROADMAP.md).

## Start Here — 4 missions (no technical jargon)

If this is your first time with Portaless, follow the 4 linear missions in order (see [`START_HERE.md`](./START_HERE.md) and the [Plain-language Glossary](./glossary.md#plain-language-glossary)):

1. [**Mission 1 — Put your site on the internet for free**](./DEPLOY_GITHUB_PAGES.md) (~10 min, GitHub Pages — 100% in your browser)
2. [**Mission 2 — Make it yours**](./mission-2-visual-editor.md) (~15 min, `/admin/` visual editor + `starter` profile)
3. [**Mission 3 — Edit it by talking**](./mission-3-ai-editor.md) (~10 min, AI assistant + MCP)
4. [**Mission 4 — Run locally with Docker, self-host, or build a plugin (optional)**](./mission-4-local-and-extend.md) (15 min – 1 afternoon)

*Optional Spanish local Docker guide (outside the main English flow): [`first-steps.md`](./first-steps.md).*

---

## Technical & Architecture Index

| Document | Language | What it is |
|---|---|---|
| [`START_HERE.md`](./START_HERE.md) | English | **Beginner entry point**: 4 linear browser-first missions to launch and edit Portaless without prior technical experience |
| [`ecosystem-architecture.md`](./ecosystem-architecture.md) | English | **Canonical v1.0.x ecosystem guide**: Static Core (\$0) vs Node Mode, Core vs Satellites, VERAPQC (Ed25519+ML-DSA-65, SLH-DSA+GUS+Witnessing, `vera-trust`), technical glossary, and declared boundaries |
| [`apw-conformance.md`](./apw-conformance.md) · [`c2pa-interoperability.md`](./c2pa-interoperability.md) · [`redirects-manager.md`](./redirects-manager.md) | English | Executable APW/APWC conformance suite (71/71 vectors + 26 cross-language JSON vectors), unsigned C2PA 2.x/JUMBF export bridge, and declarative redirect manager |
| [`../README.md`](../README.md) | English | Project overview, 4-mission onboarding path, and advanced reference |
| [`ai-theme-guide.md`](./ai-theme-guide.md) | English | **AI, MCP & Skills Theme Guide**: customizable CSS tokens, CSP A-07 boundaries, WCAG AA contrast, and `validateThemeDefinition()` contract |
| [`glossary.md`](./glossary.md) | English | Shared vocabulary: APW, LTP, SVRI, HSVR, T1–T5, Veracier, Cloudum and the evidence-first terms |
| [`../ROADMAP.md`](../ROADMAP.md) | English (concise) | Source of truth for current status. Spanish long-form archive: [`es/ROADMAP_es.md`](es/ROADMAP_es.md) |
| [`../AGENTS.md`](../AGENTS.md) | English | Entry point & conventions for AI agents working on this repo. Spanish archive: [`es/AGENT_es.md`](es/AGENT_es.md) |
| [`architecture/ARCHITECTURE.md`](./architecture/ARCHITECTURE.md) | English | Two-org layer graph (`verared` vs `geroiloyola`) and package boundaries |
| [`../CHANGELOG.md`](../CHANGELOG.md) | English | Version history. Spanish archive (frozen): [`es/CHANGELOG_es.md`](es/CHANGELOG_es.md) |
| [`testing/release-acceptance.md`](./testing/release-acceptance.md) | English | C40–C41 release evidence: clean install, builds, upgrade/restore, privacy negative test, publication, mobile and resources; external gates still open |
| [`../SECURITY.md`](../SECURITY.md) · [`../CONTRIBUTING.md`](../CONTRIBUTING.md) | English | Security policy · contribution guide (Spanish archives: [`es/`](./es/)) |
| [`mvp/acceptance-contract.md`](./mvp/acceptance-contract.md) | English | Accepted target contract for private data, local/Cloudum canonical node, public projections, ChatGPT/OpenAI compatibility, resource budget and 320px navigation |
| [`testing/INTEROPERABILITY.md`](./testing/INTEROPERABILITY.md) | English | C31–C33: MCP connection profile, OpenAI-compatible provider subset, and the local/external acceptance evidence matrix |
| [`testing/p1-p2-adoption-protocol.md`](./testing/p1-p2-adoption-protocol.md) | English | Exact independent-operator test: install Portaless without Cloudum, publish APW identity, run an independent Index node, and record discovery/verification evidence |
| [`openai-compatible-provider.md`](./openai-compatible-provider.md) | English | How to configure and check the OpenAI-compatible provider, including the minimal Python mock; explicit subset and external-verification limits |
| [`private-node.md`](./private-node.md) | English | C37–C39: minimal/private Docker profiles, Tailscale, backups and the resource budget |
| [`dual-repo-priv-public.md`](./dual-repo-priv-public.md) | English | **Dual-Repo (`Priv ↔ Public`, `v2.2.0`)**: fail-closed Sanitizer Gate (`export:public`), Mode 1 (\$0 Git Bridge), Mode 2 (API Bridge + HMAC return webhooks), threat matrix & runbook |
| [`commerce-api.md`](./commerce-api.md) | English | **Neutral Commerce API (v2.4.0, M-20A/B)**: gateway-free transactional rails, idempotent entitlements, fail-closed paywall, optional Trust Layer, agent-first catalog, MCP tools and sandbox capabilities |

## Vera Trust Stack — APW, Witness Index, SVRI/HSVR — [`protocol-apw/`](./protocol-apw/)

Protocol contracts (CC BY 4.0), separate from their reference implementation
(`packages/apw-resolver/`, `packages/ltp-engine/`, `packages/ltp-reputation/`, Apache-2.0). The
[G4 pre-authorization review](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/LTP-G4-REPUTATION-PREAUTHORIZATION-REVIEW.md)
and the [runtime integration proposal](./architecture/ltp-runtime-integration-proposal.md)
record pending decisions without enabling them. See the
[G2/G3 implementation scope](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/LTP-G2-G3-IMPLEMENTATION-SCOPE.md) and
[Vera Trust Stack architecture](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/LTP-STACK-ARCHITECTURE.md) for identity,
trust/traceability and output/history responsibilities; paths retain their
historical names until a separately approved repository migration.

**Local Trust Protocol:** each node applies its own policy to verified
evidence. **Vera Trust Stack** denotes APW + Local Trust Protocol + SVRI + HSVR. The
[glossary](./glossary.md) defines these names and the unrelated RFC 5326 collision.

| Document | Language | Status |
|---|---|---|
| [`protocol-apw/README.md`](./protocol-apw/README.md) | English | Protocol overview, Verared vision, license/governance, real status |
| [`protocol-apw/APW-SPEC-v1.3.md`](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/APW-SPEC-v1.3.md) | English (canonical) | **Published consolidated specification** — APW identity/state structure, Local Trust Protocol witness/evidence evaluation and scoring, SVRI/HSVR contracts; current Witness Index directory representation |
| [`protocol-apw/APW-VECTORS-v1.3.md`](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/APW-VECTORS-v1.3.md) | English (canonical) | **Test vectors** V-01..V-13 for independent implementations |
| [`protocol-apw/APW-SPEC-v1.3_es.md`](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/APW-SPEC-v1.3_es.md) · [`APW-VECTORS-v1.3_es.md`](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/APW-VECTORS-v1.3_es.md) | Spanish archives | Full-context Spanish copies of the current normative set |
| [`protocol-apw/ERRATA.md`](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/ERRATA.md) | Spanish (historical) | Errata E-1..E-10; integrated into v1.3 |
| [`protocol-apw/APW-SPEC-v1.2.md`](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/APW-SPEC-v1.2.md) · [`APW-SPEC-v1.0.md`](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/APW-SPEC-v1.0.md) · [`apw-spec.md`](https://github.com/verared/vera-trust-spec/blob/v0.1.0-draft.1/spec/apw-spec.md) | Spanish (historical) | Superseded versions / citable prior art / conceptual summary |

## Integrator guide — [`api/`](./api/)

For third parties connecting to APW / Portaless / Index HTTP APIs.

| Document | What it covers |
|---|---|
| [`api/README.md`](./api/README.md) | Surface overview, auth model, 60-second end-to-end verification recipe |
| [`api/well-known.md`](./api/well-known.md) | The 8 public `/.well-known/*` endpoints + `GET /trust/:siteId`, response shapes, pagination, error codes |
| [`api/admin.md`](./api/admin.md) | Admin API catalog (witness record, Index sync/subjects, reader-conduct emit, SiteTrustScore management, …) |

## Architecture — [`architecture/`](./architecture/)

Mostly Spanish (design-era documents); verify claims against `ROADMAP.md` — some predate the module implementations.

- [`architecture/canonical-node-and-public-projections.md`](./architecture/canonical-node-and-public-projections.md) (English) — target contract for the private canonical node, approved public projections, local/Cloudum handover, and public revision evidence. Explicitly distinguishes target behavior from current implementation.
- [`architecture/public-revision-history.md`](./architecture/public-revision-history.md) (English) — implemented PageStore revision IDs, approved history/export/import and the unsigned/APW no-data limits.
- [`architecture/runtime-parity-matrix.md`](./architecture/runtime-parity-matrix.md) (English) — explicit feature × runtime parity matrix across Static, Cloudflare Pages, and Node self-host (`E-05`), guarded by `npm run verify:claims`.
- [`archive/ltp-next-phase-options.md`](./archive/ltp-next-phase-options.md) (English) — post-G4 owner proposal: Beta-first external adoption, optional minimal LTP runtime verification, frozen G5 offline DNSSEC, and Nuvid proof-package contract readiness. No implementation or activation is included.
- [`decisions/`](./decisions/README.md) (English) — accepted architecture decisions and their known risks/conditions for reconsideration.

- `REPO_STRUCTURE_MAP.md` (ES) — why the real repo structure differs from the original proposal (stub claims corrected).
- `site-trust-score.md`, `authentication.md`, `licensing-boundaries.md`, `ecosystem-boundaries.md`, `content-layer.md`, `persistence.md`, `deployment-engine.md`, `identity-atproto.md`, `cloud-images.md`, `mcp-agents.md`, `commerce-plugin.md`, `creator-sites-agentic-workflow.md`, `server-side-role-checks.md`, `seo-geo.md` (ES) — per-area design docs.

## Operations and history

- [`self-hosting.md`](./self-hosting.md) · [`self-hosting-verification.md`](./self-hosting-verification.md) (ES) — self-host guides.
- [`testing/disposable-staging.md`](./testing/disposable-staging.md) (English) — isolated local staging fixture, synthetic data and ownership-checked cleanup.
- [`DEPLOY_GITHUB_PAGES.md`](./DEPLOY_GITHUB_PAGES.md) (English) — static GitHub Pages setup (Mission 1).
- [`DEPLOY_CLOUDFLARE_PAGES.md`](./DEPLOY_CLOUDFLARE_PAGES.md) · [`COMMERCE_SETUP.md`](./COMMERCE_SETUP.md) · [`commerce-api.md`](./commerce-api.md) · [`first-steps.md`](./first-steps.md) (ES) — Cloudflare Pages, commerce (legacy Medusa module, neutral commerce rails v2.4.0), and optional Spanish local Docker guide.
- [`archive/ROADMAP-ARCHIVE.md`](./archive/ROADMAP-ARCHIVE.md) (ES) — PR-by-PR roadmap history (#1..#75).
- [`archive/v0.0.9.30-estado.md`](./archive/v0.0.9.30-estado.md) (ES) — historical release-state note.

## Other

- [`plugin-author-guide.md`](./plugin-author-guide.md) — write a sandboxed, closed-source plugin: manifest, capabilities (granted vs backend), the entry contract, storage limits, signing, install, licensing.
- [`veracier-onboarding.md`](./veracier-onboarding.md) — investigation + proposal for §15.2: what "become a Veracier" requires, and the open private-key-handling decision. No UI yet.
- [`i18n-design.md`](./i18n-design.md) — native internationalization: the model, the classification, and the minimal i18next-compatible MVP (locale routes, resources, `hreflang`).
- [`whitepaper/portaless-whitepaper.md`](./whitepaper/portaless-whitepaper.md) (ES) — original product vision (much of it design, not built code).
- Package-level docs: see each `packages/*/docs/` and `packages/*/README.md` (mixed ES/EN; `packages/apw-resolver/README.md` is English).
- Infra (incl. [`update-upstream.yml`](../infra/github-pages/update-upstream.yml)): [`../infra/`](../infra/) · Setup script: [`../scripts/SETUP.md`](../scripts/SETUP.md) (ES).
