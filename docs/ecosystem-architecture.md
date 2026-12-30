# Portaless Ecosystem Architecture (v2.3.8)

> **Canonical guide to the Portaless v2.3.8 ecosystem:** how every layer, package, prefix, and standard fits together — from a \$0 static site on GitHub Pages to a full post-quantum, federated Node.

---

## 1. Plain-language overview (for anyone from 15 to 60+)

Think of a normal website platform (like WordPress or a paid SaaS CMS) as renting an apartment where someone else holds the master keys, charges monthly rent, and can change the locks tomorrow.

**Portaless v2.3.8** works differently:

- **Local-first and \$0 by default:** Your site compiles to plain HTML files you can host for free on **GitHub Pages**, editing straight from `/admin/` using a GitHub Personal Access Token (Direct Commit) — no server to maintain, no database bill, and zero 404 console errors when dynamic endpoints are off. Whenever you want dynamic features (login, votes, webhooks, ActivityPub, API keys), you run the exact same repo in **Node Mode** (Cloudflare Pages + D1, or self-hosted Node/Docker with SQLite).
- **Post-quantum for real, today:** Most websites still rely on a single classical signature that a future quantum computer could forge. Portaless v2.3.8 signs critical records with **two locks at once** (classical Ed25519 + NIST FIPS 204 ML-DSA-65) and seals long-lived publication timestamps with **`gst-v2`** (hybrid Ed25519 + ML-DSA-65 over deterministic GUS time, with atomic anti-replay). **Hash-based SLH-DSA seals** (NIST FIPS 205) survive only as **read-only historical verification** of `v1` artifacts — they are not emitted for new records.
- **No black boxes:** Every claim, signature, timestamp, and trust level can be checked offline with public keys and our open conformance suite (`npm run conformance:apw` + `npm run conformance:apw:v2`, **68/68 `v1` + 28/28 `v2` vectors**).

---

## 2. VERAPQC — Verifiable Agile Post-Quantum Cryptography

*(En español: **Criptografía Post-Cuántica Ágil y Verificable**.)*

Portaless does not do "blind PQC" (swapping one single algorithm for another and hoping it lasts forever). Instead, v2.3.8 implements **VERAPQC**: a four-layer stack combining hybrid post-quantum signatures, cryptographic agility, deterministic timestamping, and graduated trust evidence:

1. **Hybrid with cryptographic agility:** Every hybrid envelope declares its `alg` (e.g. `ed25519+ml-dsa-65`), and identity tables track `key_algorithm` so keys can migrate over time without breaking historical verification. Verification is **dual fail-closed**: when an envelope or peer declares hybrid PQC, **both** Ed25519 and ML-DSA-65 must verify; stripping one half or downgrading silently is rejected.
2. **Strict domain separation:** Every signing surface binds its own context string (`apw-did`, `apw-vote`, `apw-federation`, `apw-provenance`, `apw-plugin`, `apw-release`, `apw-bot-auth`) so a valid signature from one surface can never be replayed on another.
3. **Long-lived timestamp seals (GUS + Witnessing; `gst-v2` active, SLH-DSA is v1 read-only):** `gst-v2` is the active timestamp format; `SLH-DSA` seals are kept as **v1 read-only** historical verification and are not emitted for new records. Historically: Archival provenance seals use `slh-dsa-sha2-128s` (NIST FIPS 205, stateless hash-based) over deterministic **GUS (`gt-*`)** timestamps, anchored in an RFC 6962 Merkle transparency log (`apw-witness/v1`) so proofs remain verifiable decades from now without relying solely on lattice assumptions or the node's own clock.
4. **Graduated trust above cryptography (`vera-trust` / Vera Trust Stack):** A cryptographic signature is binary (valid or invalid), whereas real-world trust is graduated. On top of verified signatures, the **Vera Trust Stack** (APW + Local Trust Protocol + SVRI + HSVR, evidence tiers T1–T5, reputation v22, and external witnesses) weights evidence locally according to each node's own policy — all auditable offline.

Together, VERAPQC forms a verifiable defense-in-depth stack:
`Ed25519` (classical, widely verifiable) + `ML-DSA-65` (lattice, FIPS 204) + `SLH-DSA` (hash-based, FIPS 205) + `SHA-256` (128-bit post-quantum collision/preimage margin under Grover) + `GUS` (deterministic time) + `vera-trust` (graduated reputation).

---

## 3. Ecosystem map: Static Core, Node Mode, and Core vs. Satellites

### 3.1 Static Core (\$0 on GitHub Pages)

- Built with **Astro + TypeScript** (no React/Vue), compiling to static HTML (`site-profiles/starter/` by default, or `PORTALESS_SITE_PROFILE=demo`).
- **Strict CSP A-07:** Zero inline executable `<script>`, zero `on*=` handlers, zero `<style>` tags, zero `style=` attributes, and zero `innerHTML`/`outerHTML`/`insertAdjacentHTML` sinks across the migrated `/admin/` shell, studio, and admin libraries (`tests/unit/admin-csp-sweep.test.ts` + `tests/unit/static-sweep.test.ts`).
- **GitHub Direct Mode:** The `/admin/` panel edits content and configuration directly against the owner's GitHub repository via PAT commits. Dynamic endpoints degrade silently (`/explore.json` emits `source: "static"`, `/api/site-skin` emits static CSS, zero 404 console noise).
- **Zero-deps satellite guard:** Static code under `src/` **never** imports `@noble/post-quantum` or `@portaless/pqc-crypto`. When the node-side PQC adapter is absent, hybrid verification fails closed with `pqc_unavailable` rather than degrading silently.

### 3.2 Node Mode (Cloudflare Pages + D1, or Self-Hosted Node/Docker + SQLite)

- Runs the full dynamic runtime under `functions/` (Cloudflare Pages Functions) and `server/` (Node self-host mirror) backed by D1 or SQLite with numbered forward-only migrations **v1 → v27** (`packages/persistence-migrations/src/index.ts`, master `schema.sql`).
- **Perimeter defense:** Persistent fixed-window rate limits (`public_rate_limits`), pre-auth public egress budgets (`functions/_shared/preauth-public-budget.js`), pre-auth identity resolution budgets (`functions/_shared/preauth-egress-guard.js`), and shared anti-SSRF URL validation (`functions/_shared/url-guard.js`).
- **Account & API security:** Role-based access (`admin`/`viewer`), active sessions with immediate soft revocation (`revoked_at`, `/admin/api/sessions*`), TOTP 2FA with single-use salted/HMAC backup codes (`totp_backup_codes`), scoped API keys (`pk_live_*`, SHA-256 + `timingSafeEqual`), signed outbound webhooks (AES-256-GCM at rest, HMAC-SHA256 in transit), and active ActivityPub federation.

### 3.3 Core vs. Satellites (`core-manifest.json`)

Portaless separates upstream core code from each site owner's files in [`core-manifest.json`](../core-manifest.json):

- **`corePaths`:** Managed by the zero-deps core updater (`scripts/upgrade-core.mjs` + `src/lib/core-upgrade-core.mjs`), which verifies signed `release-manifest.json` artifacts (Ed25519 + injected ML-DSA-65 verification + SHA-256 tarball check) before applying updates via Pull Request to satellite sites such as `geroiloyola.github.io`.
- **`userOwnedPaths`:** Content and owner configuration (`src/content/`, `src/config/header.json`, `src/config/site-skin.json`, `src/config/redirects.json`, `src/styles/custom.css`, `public/images/`, `public/uploads/`, `plugins/`, `.env*`, `wrangler.*`). Optional owner files (`site-skin.json`, `redirects.json`, `custom.css`) are loaded via `import.meta.glob` so satellites without those files never fail builds with `UNRESOLVED_IMPORT`.

---

## 4. Technical glossary of entities, prefixes, and packages

| Entity / Prefix / Package | Where it lives | Exact responsibility |
|---|---|---|
| **`vera-trust-*` / Vera Trust Stack** (`verared/vera-trust-spec`, `verared/vera-trust-stack`, `@verared/*`, `@portaless/trust-storage-adapters`) | External repos (`@verared/spec` CC BY 4.0, `@verared/*` Apache-2.0) + local `packages/trust-storage-adapters/` | Neutral protocol layer (**APW + Local Trust Protocol + SVRI + HSVR**): `did:apw` resolution, evidence tiers T1–T5, SVRI/HSVR scoring, Web Bot Auth, and reputation math. `@portaless/trust-storage-adapters` bridges those neutral engines to D1/SQLite persistence (provenance, voter reputation v22, certification). Unidirectional package and license boundaries are enforced strictly by `npm run check:boundaries`. |
| **Gerarion-time (`@verared/gerarion-time`) & `gt-*` (GUS)** | `src/lib/gus-time.ts`, `src/lib/lineage-summary.ts`, `@verared/gerarion-time` (oracle) | Deterministic Gerarion Universal System (GUS) calendar. `src/lib/gus-time.ts` implements a zero-dependency pure formatter producing canonical `gt-YYYYDY-MM-DD-T-HH:MM:SS-SC\|LC-TCJ+0` timestamps with exact parity against `@verared/gerarion-time` and UTC (including leap days and the 06:00:00 UTC solar-cycle flip). Long-lived archival proof uses active `gst-v2` hybrid seals; historical `v1` SLH-DSA seals remain verifiable read-only. |
| **`did:apw` & `did_key_events`** | `functions/.well-known/did.json.js`, `functions/api/did/key-log.js`, `packages/pqc-crypto/src/did-key-log.ts`, migration v27 | Decentralized node identity served at `/did.json` and `/.well-known/did.json` (Ed25519 + hybrid `ML-DSA-65` `verificationMethod`). `did_key_events` records an append-only verifiable Key Event Log (`inception` → `rotation` with pre-rotation `nextKeyCommitment` → `revocation`), inspectable at `GET /api/did/key-log`. |
| **`APWC 1.0` & immutable lineage** | `src/lib/apwc.ts`, `src/lib/lineage-summary.ts`, `functions/_shared/provenance-*.js` | 21-character Base-58 canonical publication identifier (`AW...`) with embedded checksum, version chain `v1 → vN` (`parentApwc` + `previousHash` + `contentHash`), SQLite/D1 `no_update`/`no_delete` triggers, and explicit authorship provenance (`manual`, `reviewed`, `auto`). |
| **Hybrid PQC (`packages/pqc-crypto` + `src/lib/pqc-key-pins.mjs`)** | `packages/pqc-crypto/src/{hybrid,slh,rfc9421,witness,did-key-log,c2pa-bridge}.ts`, `src/lib/pqc-key-pins.mjs` | Node-only post-quantum crypto module (lazy-loading `@noble/post-quantum`): **(1)** Ed25519 + ML-DSA-65 (FIPS 204) across 7 domain-separated surfaces (`did:apw`, votes, federation, provenance/APWC, plugins, `release-manifest.json`, and RFC 9421 Web Bot Auth supporting multi-label `sig1`/`sig2` + `Signature-Pqc`); **(2)** opt-in ML-DSA-65 key pinning in trust anchors (`src/lib/pqc-key-pins.mjs`); **(3)** SLH-DSA (FIPS 205, `slh-dsa-sha2-128s`) **read-only verification** of historical `v1` seals over `gt-*` + RFC 6962 Merkle Transparency Log witnessing (`apw-witness/v1`, `functions/_shared/slh-witness.js`) — emission retired, verification preserved permanently. |
| **ActivityPub (`POST /ap/inbox`)** | `functions/ap/inbox.js`, `functions/_shared/ap-http-signature.js`, `functions/_shared/ap-inbox-store.js`, `functions/_shared/url-guard.js` | Native ActivityPub inbox handling `Follow`, `Undo`, `Create`, and `Delete` (with `deleted_at` tombstones and idempotency by `activity_id`). Enforces HTTP Signatures (`Digest` SHA-256 constant-time + ±300 s `Date` window + strict actor/origin binding) and shared anti-SSRF protection (`url-guard.js`, blocking private IPv4/IPv6, IPv4-compatible/mapped, NAT64, trailing-dot internal hostnames, and HTTP redirects). |
| **OpenAPI 3.1, Content API v1 & Webhooks** | `functions/_shared/openapi.js`, `public/openapi.json`, `functions/api/v1/content/*`, `functions/_shared/api-keys.js`, `functions/_shared/webhooks.js` | Single-source OpenAPI 3.1 specification (runtime + static copy with 0 drift). Content API v1 with scoped `pk_live_*` API keys (`content:read`, `content:write`, `webhooks:manage`, `metrics:read`), draft isolation, and `authorId` redaction. Signed webhooks with AES-256-GCM encrypted secrets at rest and HMAC-SHA256 (`X-Portaless-Signature-256`) delivery with bounded retries. |
| **Web publishing utilities** | `scripts/import-content.mjs`, `src/lib/redirects-config.ts`, `docs/redirects-manager.md`, `src/lib/i18n*.ts` | Multi-language `hreflang` routing, WordPress/Ghost CLI importers (`npm run import`), responsive media (`srcset`/AVIF/PDF), and declarative redirect manager (`src/config/redirects.json` → middleware HTTP status + static meta-refresh/`_redirects` with loop and open-redirect protection). |
| **Conformance Suite (APW/APWC)** | `scripts/apw-conformance.mjs`, `spec/conformance-vectors/apw-apwc-1.0.json`, [`docs/apw-conformance.md`](./apw-conformance.md) | Executable deterministic suite covering **68/68 `v1` + 28/28 `v2` vectors** across APWC 1.0, GUS `gt-*`, `did:apw`, lineage/provenance, hybrid Ed25519+ML-DSA-65, SLH-DSA seals (read-only), RFC 9421 multi-label, and Merkle witnessing — including **26 `v1` + 27 `v2` language-neutral JSON vectors** with public material only (no private keys or seeds). Complements the **110/110** APW v1.3 normative vectors in `verared/vera-trust-spec`. |
| **C2PA interoperability bridge** | `packages/pqc-crypto/src/c2pa-bridge.ts`, `scripts/export-c2pa.mjs`, [`docs/c2pa-interoperability.md`](./c2pa-interoperability.md) | Exports Portaless APWC records and PQC evidence to C2PA 2.x assertion manifests (`c2pa.actions`, `c2pa.hash.data`, `stds.schema-org.CreativeWork`, `org.portaless.apwc`, `org.portaless.pqc`) and deterministic JUMBF sidecars (ISO/IEC 19566-5). **Does not** emit COSE_Sign1/X.509 signatures from an external C2PA CA. |

---

## 5. Declared boundaries of v2.3.8

Portaless v2.3.8 is an **open reference implementation** with 68/68 `v1` + 28/28 `v2` passing APW/APWC conformance vectors and strict automated verification gates (`verify:claims`, `verify:design`, `check:boundaries`, Gitleaks, Vitest, Playwright). In keeping with the project's honesty contract, the following remain **outside** v2.3.8:

1. **Independent third-party cryptographic audit:** No external security firm has yet audited `packages/pqc-crypto`, `@noble/post-quantum` integration, or the auth/sandbox boundary.
2. **Second independent implementation:** All 26 cross-language vectors in `spec/conformance-vectors/apw-apwc-1.0.json` are ready for Rust, Go, or Python verifiers, but no external implementer has yet published a second passing implementation.
3. **C2PA CA-backed COSE/X.509 signing:** `scripts/export-c2pa.mjs` produces unsigned assertion manifests and JUMBF sidecars ready for `c2patool` or a certified C2PA signer; Portaless does not operate or embed a C2PA Certificate Authority.
4. **Multi-maintainer governance:** The repository currently has a single maintainer (see [`SECURITY.md`](../SECURITY.md#bus-factor-single-maintainer-risk)); publishing is open to anyone today, while account-based hosted onboarding for third-party production data waits until a second maintainer with merge capacity joins.
