<div align="center">

# Portaless

**Less Portals, More Simplicity**

Your own website, hosted for free, built so anyone can run and edit it without depending on a paid platform.

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-5A6B24?style=flat&labelColor=261C15)](./LICENSE)
[![Release: v2.4.0](https://img.shields.io/badge/release-v2.4.0-5A6B24?style=flat&labelColor=261C15)](./ROADMAP.md)
[![Status: open to everyone](https://img.shields.io/badge/status-open%20to%20everyone-5A6B24?style=flat&labelColor=261C15)](./ROADMAP.md)
[![Astro](https://img.shields.io/badge/built%20with-Astro-6E6653?style=flat&labelColor=261C15)](https://astro.build)

[Start Here](./docs/START_HERE.md) · [Plain-language Glossary](./docs/glossary.md#plain-language-glossary) · [Live Demo](https://geroiloyola.github.io/portaless-templates/) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md)

</div>

---

## Start Here — 4 missions to launch your site today

You do not need prior programming experience, Docker, or a terminal to publish your site. Follow these **4 missions in order**. Each step builds only on the previous one:

| Mission | What you will achieve | Time | Guide |
|---|---|---|---|
| **Mission 1** | **Put your site on the internet for free** on GitHub Pages (100% in your browser, live HTTPS URL) | ~10 min | [`docs/DEPLOY_GITHUB_PAGES.md`](./docs/DEPLOY_GITHUB_PAGES.md) |
| **Mission 2** | **Make it yours** in the `/admin/` visual editor on the clean `starter` profile (zero marketing filler) | ~15 min | [`docs/mission-2-visual-editor.md`](./docs/mission-2-visual-editor.md) |
| **Mission 3** | **Edit it by talking** with your AI assistant (built-in MCP server, 23 tools) | ~10 min | [`docs/mission-3-ai-editor.md`](./docs/mission-3-ai-editor.md) |
| **Mission 4 (Optional)** | **Run locally with Docker, self-host, or build a plugin** | 15 min – 1 afternoon | [`docs/mission-4-local-and-extend.md`](./docs/mission-4-local-and-extend.md) |

> **New to words like *repository*, *fork*, or *token*?** Read the [**Plain-language Glossary**](./docs/glossary.md#plain-language-glossary) first.  
> **Want to preview Portaless without creating an account?** Visit the [official live demo](https://geroiloyola.github.io/portaless-templates/).

### Next step

→ [**Start Here — Launch your Portaless site in 4 missions**](./docs/START_HERE.md)

---

### Quick start for Node 24+ developers

```bash
git clone https://github.com/geroiloyola/portaless.git
cd portaless
npm ci

# Clean static site (starter profile)
npm run dev

# Full local node (/admin panel, login, and SQLite database)
npm run setup
npm run self-host:dev
```

---

## Advanced / Architecture & Security

> This section is for developers, security reviewers, and node operators. You do not need to read any of it to complete the 4 missions above.

**Vera Trust Stack** is APW + Local Trust Protocol + SVRI + HSVR. **Local Trust Protocol** means each node applies its own policy to verified evidence.

**Version numbers, so they do not get confused:** the **Core** release (this repository) is **v2.4.0** (M-20A/B neutral commerce rails: fail-closed paywall, idempotent entitlements, agent-first catalog, MCP commerce tools & sandbox commerce capabilities; on top of v2.3.8 release-`kid` P1 fix, `official` plugin tier, MCP pre-auth hardening & docs hygiene; on top of v2.3.5–v2.3.7 Simple/Advanced Mode UX and v2.3.4 M-18 hybrid v2 release signing, optional native deps, dynamic signed IERS; on top of v2.3.2 security hardening, Dual-Repo parity and supply-chain gates on top of the Native `/admin/public-sync` UI + 1-command `npm run setup:dual-repo` on top of Dual-Repo `Priv ↔ Public` Bridge & Phase 4 Safe Prune); `SUITE_VERSION` is **2.1.0** (68 read-only `v1` historical regression vectors + 28 `v2` vectors graded `L0–L3`); [`SPEC-PIN.json`](./SPEC-PIN.json) pins the *external* normative spec and stack (`@verared/spec` `0.2.1`, `@verared/*` `0.2.2`), which follow their own repositories. Existing `v1.x` satellite sites must upgrade through the **`v1.9.0`** dual-verification bridge before jumping to **`v2.0.0+`** (`v1.x → v1.9.0 → v2.0.0 → v2.4.0`).

- **Ecosystem Architecture & VERAPQC (`v2.4.0`):** [`docs/ecosystem-architecture.md`](./docs/ecosystem-architecture.md) — Static Core (\$0 on GitHub Pages, strict CSP A-07) vs Node Mode (Cloudflare Pages/D1 or self-hosted Node/Docker + SQLite, migrations v1 → v29 including `gst_replay_nonces` and the neutral commerce rails), Core vs Satellites (`core-manifest.json`), `v2`-only active emission (embedded real TCJ `IERS-C-2026.1` with 0 imports in `src/`, `portaless-pqc-hybrid/v2` with signed `alg`/`kid`, `gst-v2` seals + atomic `SQLiteReplayStore`, C2PA `org.verared.pqc`, and `portaless-release-manifest/v2`), permanent read-only historical `v1` verification (SLH-DSA FIPS 205 + RFC 6962 Merkle witnessing + pre-cutover `v1` hybrid envelopes), `did:apw` key-event logs, ActivityPub inbox, OpenAPI 3.1 + Content API v1 + HMAC webhooks.
- **Dual-Repo `Priv ↔ Public` Bridge (`v2.2.0–v2.3.0`):** [`docs/dual-repo-priv-public.md`](./docs/dual-repo-priv-public.md) — zero-terminal `/admin/public-sync` UI + Topbar `Private Space / Public Site` badge (`v2.3.0`), 1-command `npm run setup:dual-repo` + [`infra/github-pages/publish-to-public.yml`](./infra/github-pages/publish-to-public.yml), fail-closed Sanitizer Gate (`npm run export:public`), reusable Mode 1 (\$0 GitHub Pages) Git Bridge (`.github/workflows/sync-public-projection.yml`), Mode 2 (Node Mode) Content API bridge (`npm run sync:public:api`), and signed return webhook verification (`verifyPublicBridgeWebhook`).
- **APW / APWC Conformance Suite (68/68 `v1` read-only historical regression + 28/28 `v2` vectors, graded L0–L3):** [`docs/apw-conformance.md`](./docs/apw-conformance.md) (26 language-neutral `v1` JSON vectors in `spec/conformance-vectors/apw-apwc-1.0.json` plus 27 language-neutral `v2` JSON vectors + guard in `spec/conformance-vectors/apw-apwc-2.0.json` via `npm run conformance:apw:v2`). The 68 `v1` read-only historical regression vectors are graded by **conformance level**, so a third-party implementer can claim exactly what it implements instead of all-or-nothing:

  | Level | Name | Areas (vectors) | What it proves | Run it |
  | --- | --- | --- | --- | --- |
  | **L0** | Core Time & Quick Verify | `apwc-1.0` (14) + `gus-gt` (11) = **25** | APWC codes parse, canonicalise and reject fail-closed; `gt-*` timestamps format and validate. The minimum gate for a new implementer. | `npm run conformance:l0` |
  | **L1** | Hybrid Envelope & Anti-Downgrade | `hybrid-signatures` (11) + `slh-dsa-seals` (9) = **20** | Historical hybrid Ed25519 + ML-DSA-65 envelopes and SLH-DSA seals verify read-only with both halves, and a degraded, stripped or tampered half is rejected. | `npm run conformance:l1` |
  | **L2** | Identity & Key Event Log | `did-apw` (9) + `witness-merkle` (3) = **12** | `did:apw` documents, key rotation/revocation and RFC 6962 inclusion proofs. | `npm run conformance:l2` |
  | **L3** | Local Policy & Trust Evidence | `lineage-provenance` (7) + `rfc9421-multilabel` (4) = **11** | Lineage/provenance states and the signed request evidence a node evaluates under its own Local Trust Protocol policy. | `npm run conformance:l3` |

  Levels are metadata only: `npm run conformance:apw` runs all 68 `v1` read-only historical regression vectors (`L0 + L1 + L2 + L3 = 68`), while `npm run conformance:apw:v2` runs the 24-vector `v2.1.0` suite (`8 L0 + 9 L1 + 2 L2 + 5 L3`).
- **C2PA 2.x / JUMBF Interoperability Bridge (unsigned sidecar):** [`docs/c2pa-interoperability.md`](./docs/c2pa-interoperability.md).
- **Declarative Redirect Manager:** [`docs/redirects-manager.md`](./docs/redirects-manager.md).
- **Plugin Sandbox & Capabilities:** 9 of 12 plugin capabilities have a real execution path; three plugin capabilities still answer an explicit `501` by decision (`media:read`, `media:write`, `site:admin`; `commerce:read`/`commerce:checkout` shipped in v2.4.0). Third-party plugins import [`@portaless/plugin-sdk`](https://github.com/geroiloyola/portaless-plugin-sdk) (MIT) only ([plugin author guide](./docs/plugin-author-guide.md)).
- **AI Agent Policies & MCP:** Web Bot Auth (RFC 9421, including hybrid ML-DSA-65) enforces the `ai_input` rule on signed agent requests; search and training remain cooperative signals (not enforced per request). Native MCP server exposes 23 tools (`stdio` + HTTP bearer tokens) plus an optional server-side OpenAI-compatible provider subset ([connection guide](./docs/openai-compatible-provider.md)).
- **Admin UX & i18n (`v1.1.0`):** accessible `/admin/` shell with progressive disclosure and actionable error alerts, native 4-language admin i18n (English, Spanish, Chinese, Portuguese) with a configurable public locale switcher, the AI/MCP theme contract ([`docs/ai-theme-guide.md`](./docs/ai-theme-guide.md), `src/lib/theme-contract.ts`), and full strict CSP A-07 across the 10 `/admin/` pages that use `AdminShell`.
- **Governance & Status (`v1.1.1`, open to everyone):** Portaless is open: anyone can publish their own site today, free, on GitHub Pages or on their own node — no invitation, no waitlist, no paid platform. Single maintainer ([`SECURITY.md`](./SECURITY.md#bus-factor-single-maintainer-risk)); plugin HTTP installer is behind `PORTALESS_PLUGIN_INSTALLER` off by default pending external sandbox review; independent cryptographic audit, second independent implementer, and CA-backed C2PA COSE/X.509 signing remain open external milestones ([`ROADMAP.md`](./ROADMAP.md)). Local release evidence is recorded in [`docs/testing/release-acceptance.md`](./docs/testing/release-acceptance.md).

### Ecosystem (5 connected repositories)

| Repository | Role | License |
|---|---|---|
| [`verared/vera-trust-spec`](https://github.com/verared/vera-trust-spec) | Normative specification, JSON schemas & conformance vectors (`@verared/spec`) | **CC BY 4.0** |
| [`verared/vera-trust-stack`](https://github.com/verared/vera-trust-stack) | Neutral reference implementation (`@verared/*`, L0-net/L1/L2) | **Apache-2.0** |
| [`geroiloyola/portaless-plugin-sdk`](https://github.com/geroiloyola/portaless-plugin-sdk) | Third-party plugin types, manifest validator & capability catalog (`@portaless/plugin-sdk`) | **MIT** |
| [`geroiloyola/portaless-templates`](https://github.com/geroiloyola/portaless-templates) | Official fictional demo profile, templates, 21 original SVGs & live demo (`@portaless/templates`) | **CC0-1.0** |
| **`geroiloyola/portaless`** *(this repo)* | Sovereign reference CMS node (`starter` default) | **AGPL-3.0-or-later** |

### Verification Commands

```bash
npm run check:boundaries                                   # --strict architecture & license gate
npm run verify:claims                                      # boundaries + claims, honesty, links & runtime parity
npm run conformance:apw                                    # 68/68 v1 read-only historical regression vectors
npm run conformance:apw:v2                                 # 28/28 v2 vectors (suite 2.1.0)
npm run conformance:l0                                     # only the L0 vectors (25)
npm run conformance:l1                                     # only the L1 vectors (20)
npm run conformance:l2                                     # only the L2 vectors (12)
npm run conformance:l3                                     # only the L3 vectors (11)
npm run verify:design                                      # CSS-first, tokens, static sweep & headers
npm test                                                   # Vitest unit + e2e suite
npm run build                                              # starter profile build
PORTALESS_SITE_PROFILE=demo npm run build                  # demo profile build
node node_modules/tsx/dist/cli.mjs scripts/validate-manifests.ts
```

### Reference Index

- [`ROADMAP.md`](./ROADMAP.md) · [`AGENTS.md`](./AGENTS.md) · [`CHANGELOG.md`](./CHANGELOG.md)
- [`docs/VISION.md`](./docs/VISION.md) · [`docs/README.md`](./docs/README.md) · [`docs/api/README.md`](./docs/api/README.md)
- [`docs/architecture/ARCHITECTURE.md`](./docs/architecture/ARCHITECTURE.md) · [`docs/architecture/licensing-boundaries.md`](./docs/architecture/licensing-boundaries.md)
- [`docs/DEPLOY_CLOUDFLARE_PAGES.md`](./docs/DEPLOY_CLOUDFLARE_PAGES.md) · [`docs/self-hosting.md`](./docs/self-hosting.md) · [`SECURITY.md`](./SECURITY.md)

## License

Core node and CMS are licensed under **AGPL-3.0-or-later** ([`LICENSE`](./LICENSE)). External repositories carry their own compatible licenses as listed above; see [`docs/architecture/licensing-boundaries.md`](./docs/architecture/licensing-boundaries.md).
