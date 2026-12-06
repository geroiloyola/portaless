<div align="center">

# Portaless

**Less Portals, More Simplicity**

Your own website, hosted for free, built so anyone can run and edit it without depending on a paid platform.

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-5A6B24?style=flat&labelColor=261C15)](./LICENSE)
[![Release: v1.0.1](https://img.shields.io/badge/release-v1.0.1-5A6B24?style=flat&labelColor=261C15)](./ROADMAP.md)
[![Status: Beta, invite-only](https://img.shields.io/badge/status-beta%20%2F%20invite--only-6E6653?style=flat&labelColor=261C15)](./ROADMAP.md)
[![Astro](https://img.shields.io/badge/built%20with-Astro-6E6653?style=flat&labelColor=261C15)](https://astro.build)

[Start Here](./docs/START_HERE.md) · [Plain-language Glossary](./docs/glossary.md#plain-language-glossary) · [Live Demo](https://geroiloyola.github.io/portaless-templates/) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md)

</div>

---

## Start Here — 5 missions to launch your site today

You do not need prior programming experience to use Portaless. Follow these **5 missions in order**. Each step builds only on the previous one:

| Mission | What you will achieve | Time | Guide |
|---|---|---|---|
| **Mission 1** | **Run your site on your computer** (Docker + browser, with `/admin` panel) | ~10 min | [`docs/START_HERE.md#mission-1`](./docs/START_HERE.md#mission-1--run-your-site-on-your-computer) *(Spanish guide: [`docs/first-steps.md`](./docs/first-steps.md))* |
| **Mission 2** | **Put it on the internet for free** on GitHub Pages (`fork` → `push` → live HTTPS URL) | ~10 min | [`docs/DEPLOY_GITHUB_PAGES.md`](./docs/DEPLOY_GITHUB_PAGES.md) |
| **Mission 3** | **Edit it by talking** with your AI assistant (built-in MCP server, 20 tools) | ~10 min | [`docs/mission-3-ai-editor.md`](./docs/mission-3-ai-editor.md) |
| **Mission 4** | **Make it yours** with the visual editor and the clean `starter` profile (zero marketing filler) | ~15 min | [`docs/mission-4-make-it-yours.md`](./docs/mission-4-make-it-yours.md) |
| **Mission 5** | **Extend it (optional):** build your first plugin in an afternoon or self-host | 1 afternoon | [`docs/mission-5-extend.md`](./docs/mission-5-extend.md) |

> **New to words like *repository*, *fork*, or *token*?** Read the [**Plain-language Glossary**](./docs/glossary.md#plain-language-glossary) first.  
> **Want to preview Portaless without installing anything?** Visit the [official live demo](https://geroiloyola.github.io/portaless-templates/).

### Quick start for Node 24+ users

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

> This section is for developers, security reviewers, and node operators. You do not need to read any of it to complete the 5 missions above.

**Vera Trust Stack** is APW + Local Trust Protocol + SVRI + HSVR. **Local Trust Protocol** means each node applies its own policy to verified evidence.

- **Ecosystem Architecture & VERAPQC (`v1.0.x`):** [`docs/ecosystem-architecture.md`](./docs/ecosystem-architecture.md) — Static Core (\$0 on GitHub Pages, strict CSP A-07) vs Node Mode (Cloudflare Pages/D1 or self-hosted Node/Docker + SQLite, migrations v1 → v27), Core vs Satellites (`core-manifest.json`), hybrid Ed25519 + ML-DSA-65 (FIPS 204), SLH-DSA (FIPS 205) seals over GUS `gt-*` + RFC 6962 Merkle witnessing, `did:apw` key-event logs, ActivityPub inbox, OpenAPI 3.1 + Content API v1 + HMAC webhooks.
- **APW / APWC Conformance Suite (71/71 vectors):** [`docs/apw-conformance.md`](./docs/apw-conformance.md) (including 26 language-neutral JSON vectors in `spec/conformance-vectors/apw-apwc-1.0.json`).
- **C2PA 2.x / JUMBF Interoperability Bridge (unsigned sidecar):** [`docs/c2pa-interoperability.md`](./docs/c2pa-interoperability.md).
- **Declarative Redirect Manager:** [`docs/redirects-manager.md`](./docs/redirects-manager.md).
- **Plugin Sandbox & Capabilities:** 7 of 12 plugin capabilities have a real execution path; five plugin capabilities still answer an explicit `501` by decision. Third-party plugins import [`@portaless/plugin-sdk`](https://github.com/geroiloyola/portaless-plugin-sdk) (MIT) only ([plugin author guide](./docs/plugin-author-guide.md)).
- **AI Agent Policies & MCP:** Web Bot Auth (RFC 9421, including hybrid ML-DSA-65) enforces the `ai_input` rule on signed agent requests; search and training remain cooperative signals (not enforced per request). Native MCP server exposes 20 tools (`stdio` + HTTP bearer tokens) plus an optional server-side OpenAI-compatible provider subset ([connection guide](./docs/openai-compatible-provider.md)).
- **Governance & Status (`Beta, invite-only`):** Single maintainer ([`SECURITY.md`](./SECURITY.md#bus-factor-single-maintainer-risk)); plugin HTTP installer is behind `PORTALESS_PLUGIN_INSTALLER` off by default pending external sandbox review; independent cryptographic audit, second independent implementer, and CA-backed C2PA COSE/X.509 signing remain post-v1.0.0 milestones ([`ROADMAP.md`](./ROADMAP.md)). Local release evidence is recorded in [`docs/testing/release-acceptance.md`](./docs/testing/release-acceptance.md).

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
npm run conformance:apw                                    # 71/71 APW/APWC conformance vectors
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
