# Dual-Repo Architecture (`Portaless Priv ↔ Portaless Public`)

> Canonical operational guide for separating an implementer's private authoring repository (**Portaless Priv**) from their public publishing repository or node (**Portaless Public**), introduced in **`v2.2.0`** and expanded in **`v2.3.0`** with zero-terminal `/admin/public-sync` UI and 1-command `npm run setup:dual-repo` onboarding.

---

## Quick Start — Choose your setup path

| Path | Best for | How it works |
|---|---|---|
| **Option 1 — Zero-terminal in browser (`/admin/public-sync`)** | Non-technical authors & editors (`$0` GitHub Pages) | Open `/admin/public-sync` in your Private Space (confirmed by the permanent **`Private Space` / `Public Site`** badge in the topbar). Save your public destination repo (`src/config/public-sync.json`), follow the 1-click GitHub links to create your scoped Fine-Grained PAT and `PUBLIC_SYNC_TOKEN` secret, review the local preview of published vs protected drafts, and click **Dry-Run** or **Publish**. |
| **Option 2 — 1-command CLI (`npm run setup:dual-repo`)** | Developers & operators automating initial setup | Run `npm run setup:dual-repo -- --priv-repo <owner>/<site>-priv --public-repo <owner>/<owner>.github.io`. Validates inputs fail-closed, creates the private repo if needed, installs [`infra/github-pages/publish-to-public.yml`](../infra/github-pages/publish-to-public.yml) (`@v2.3.1`) and `src/config/public-sync.json`, uploads `PUBLIC_SYNC_TOKEN` via `stdin` (never argv), and runs a real Sanitizer Gate isolation smoke test (`--dry-run` and `--smoke-only` work completely offline). |

---

## 1. Why separate `Portaless Priv` and `Portaless Public` (while Core stays 100% public)

The Portaless core repository (`geroiloyola/portaless`) is and remains **100% public open-source software (AGPL-3.0-or-later)**. Separating **Priv** and **Public** applies to **site implementers / operators** who want:

1. **Zero draft or secret leaks:** unpublished drafts (`draft: true`), private posts (`private: true`), scheduled posts (`publishAt` in the future), editorial notes (`internalNotes`, `reviewerEmail`), SQLite backups, `.env*` secrets, and private keys stay strictly inside `<site>-priv`.
2. **Clean Git history on the public site:** `<site>-public` never inherits the commit history of `<site>-priv`. Reverting a post back to `draft: true` removes it from the next public projection without leaving historical commits in `<site>-public`.
3. **Zero modifications to Core:** `<site>-public` keeps `corePaths`, `package.json`, `core-manifest.json`, and `.github/` untouched by the sync bridge.

---

## 2. What lives in `Priv` vs `Public` (Sanitizer Gate contract)

The **Sanitizer Gate** (`npm run export:public` / [`scripts/export-public-projection.mjs`](../scripts/export-public-projection.mjs)) is **deny-by-default (fail-closed)**. Everything is excluded unless explicitly allowlisted:

| Path / Surface | `Portaless Priv` | `Portaless Public` (Projected) | Notes |
|---|---|---|---|
| `src/content/**` (`.md` / `.mdx`) | Drafts, private, scheduled, published + internal frontmatter | **Published only** (`draft != true`, `private != true`, `publishAt <= now`) | Frontmatter is stripped via recursive allowlist (`PUBLIC_FRONTMATTER_ALLOWLIST` aligned with [`src/content.config.ts`](../src/content.config.ts)). Ambiguous flags (e.g. `draft: yes`, `draft: on`, `draft: 1`) or malformed YAML **fail closed** (abort export). |
| `src/config/header.json`, `src/config/site-skin.json`, `src/config/redirects.json` | Maintained in Priv | Copied after JSON validation | Exact allowlist only; arbitrary `src/config/*.json` files are never copied. |
| `src/styles/custom.css`, `CNAME` | Maintained in Priv | Copied as-is (scanned for secrets) | — |
| `public/images/**`, `public/uploads/**` | All uploaded/draft/orphan media | **Referenced media only** | Copied only if referenced by at least one published doc passing the gate or `src/config/header.json`. Draft-only and orphan assets are skipped. |
| `.env*`, `*.sqlite*`, `*.db*`, `backups/`, `*portaless-backup*.json`, `*.pem`, `*.key`, `wrangler.toml`, `.git/` | Private state & ops | **Never projected** | Pre-write in-memory leak scanner aborts with exit code `1` if any secret pattern (`PRIVATE KEY`, `pk_live_`, `sk_live_`, `ghp_`, `gho_`, `github_pat_`, `AKIA...`, `mlDsa65SecretKey`, `ed25519PrivateKey`, `PORTALESS_*`) or forbidden filename is detected. |
| `corePaths` (Astro layouts, `src/lib/`, `functions/`, `packages/`, `core-manifest.json`) | Inherited from Core | Managed by Core upgrades (`npm run portaless:upgrade`) | Never overwritten by the Priv → Public sync bridge. |

Run a dry-run audit locally at any time without modifying files:

```bash
npm run export:public -- --dry-run --json
```

---

## 3. Mode 1 (\$0 — GitHub Pages / Git Bridge)

Use Mode 1 when `<site>-public` is a free static GitHub Pages repository (`owner/owner.github.io` or custom domain via `CNAME`).

### Prerequisites
- Two repositories: `<owner>/<site>-priv` (private) and `<owner>/<site>-public` (public).
- A **Fine-Grained PAT** or **GitHub App installation token** stored as secret `PUBLIC_SYNC_TOKEN` in `<owner>/<site>-priv` with permissions restricted **exclusively** to `<owner>/<site>-public`:
  - `Contents: Read and write`
  - `Pull requests: Read and write` (required for `delivery_mode: pr`, recommended)

### Setup in `<site>-priv`

You can install this automatically via **`/admin/public-sync`** (zero terminal) or **`npm run setup:dual-repo`**, or copy [`infra/github-pages/publish-to-public.yml`](../infra/github-pages/publish-to-public.yml) to `.github/workflows/publish-to-public.yml` in `<site>-priv` calling the reusable workflow [`.github/workflows/sync-public-projection.yml`](../.github/workflows/sync-public-projection.yml):

```yaml
name: Publish to Portaless Public

on:
  workflow_dispatch:
    inputs:
      delivery_mode:
        description: "Delivery mode: pr (recommended) or direct"
        required: false
        default: "pr"
        type: choice
        options:
          - pr
          - direct
      dry_run:
        description: "Run Sanitizer Gate without pushing (true by default for safe first run)"
        required: false
        default: true
        type: boolean

permissions:
  contents: read

jobs:
  sync:
    uses: geroiloyola/portaless/.github/workflows/sync-public-projection.yml@v2.3.1
    with:
      target_repo: "alice/alice.github.io"
      target_branch: "main"
      delivery_mode: ${{ inputs.delivery_mode || 'pr' }}
      dry_run: ${{ inputs.dry_run }}
    secrets:
      PUBLIC_SYNC_TOKEN: ${{ secrets.PUBLIC_SYNC_TOKEN }}
```

### Security invariants enforced by the workflow
- Top-level `GITHUB_TOKEN` has `contents: read` only.
- `target_repo` and `target_branch` are validated by strict regex before use; `target_repo` cannot equal `github.repository`.
- Workflow inputs are passed exclusively via `env:` (never interpolated directly inside `run:` scripts).
- `PUBLIC_SYNC_TOKEN` is supplied via ephemeral `GIT_ASKPASS` (cleaned up on exit) and never embedded in `.git/config`.
- If a previously published post is changed back to `draft: true` or `private: true` in `Priv`, the workflow removes it from `src/content/` in `Public`.

---

## 4. Mode 2 (Node Mode — Content API Bridge + Return Webhooks)

Use Mode 2 when `<site>-public` runs Portaless Node Mode (Cloudflare Pages + D1 or self-hosted Node/Docker + SQLite) and `<site>-priv` pushes sanitized publications over HTTPS.

### 4.1 Outbound sync (`Priv → Public` via `npm run sync:public:api`)

1. Create a scoped API key in `<site>-public` (`/admin/api-keys`) with **`content:write`** scope only (`pk_live_<prefix>_<random>`).
2. Export it in the environment of `<site>-priv` (never pass secrets as CLI flags — the CLI rejects `--api-key` / `--token`):

```bash
export PORTALESS_PUBLIC_API_KEY="pk_live_..."
export PORTALESS_PUBLIC_API_URL="https://public.example.org"

# Dry-run preflight (0 HTTP requests)
npm run sync:public:api -- --dry-run --json

# Live sanitized push (runs exportPublicProjection first, then POST/PUT /api/v1/content)
npm run sync:public:api -- --json
```

Implementation in [`scripts/lib/public-sync-api-core.mjs`](../scripts/lib/public-sync-api-core.mjs) and [`scripts/sync-public-api.mjs`](../scripts/sync-public-api.mjs):
- Runs `exportPublicProjection` first; any gate failure or secret detection aborts before opening a network connection.
- Enforces anti-SSRF on `--target-url` (`https://` required; rejects credentials, `localhost`, `.local`/`.internal`, RFC 1918, `169.254.169.254`, `::1`, NAT64 `64:ff9b::/96` & `64:ff9b:1::/48`; local `http://127.0.0.1` / `http://localhost` requires explicit `--allow-local-http` for dev/tests).
- Uses `redirect: "manual"`, bounded `AbortSignal.timeout(10000)`, up to 2 retries on transient `5xx`/network errors, zero retries on `4xx`, and redacts `pk_live_*` from all error messages.

### 4.2 Return channel (`Public → Priv` via signed webhooks)

When `<site>-public` sends events back to `<site>-priv` (e.g. moderated comments, webmentions, or publication receipts), verify every incoming request fail-closed using `verifyPublicBridgeWebhook` from [`scripts/lib/public-sync-api-core.mjs`](../scripts/lib/public-sync-api-core.mjs):

- `X-Portaless-Signature-256`: `sha256=<64 hex>` HMAC-SHA256 over `${timestamp}.${rawBody}`, verified with `crypto.timingSafeEqual`.
- `X-Portaless-Timestamp`: integer UTC epoch seconds within `<= 300 s` (`TIMESTAMP_OUT_OF_WINDOW` otherwise).
- `X-Portaless-Delivery`: unique delivery UUID checked against a persistent `replayStore` (`REPLAY_DETECTED` on duplicate).

---

## 5. Threat Matrix & Rotation / Recovery Runbook

| Threat | Mitigation | Operator Action if Triggered |
|---|---|---|
| Draft/private/secret accidentally added to `Priv` | Sanitizer Gate strips non-allowlisted frontmatter, excludes `draft`/`private`/future `publishAt`, and aborts before writing or making HTTP calls | Fix or remove the offending secret/frontmatter in `Priv`; `Public` remains untouched. |
| `PUBLIC_SYNC_TOKEN` compromised | Token is scoped solely to `<site>-public` (no access to `<site>-priv`, Core, or other repos) | 1. Revoke the PAT/App installation in GitHub immediately. 2. Inspect `<site>-public` commits/PRs and revert any unauthorized commit. 3. Issue a new single-repo token in `PUBLIC_SYNC_TOKEN`. |
| `pk_live_*` Content API key leaked | Token holds `content:write` only on `<site>-public` (cannot read drafts, manage users, or access `Priv`) | 1. Revoke the key in `<site>-public` `/admin/api-keys`. 2. Audit recent publications in `<site>-public`. 3. Mint a new `content:write` key and rotate `PORTALESS_PUBLIC_API_KEY`. |
| Webhook secret leaked or replay attack | 300 s timestamp window + `replayStore` + constant-time HMAC verification | 1. Rotate the webhook in `<site>-public` `/admin/webhooks`. 2. Update the verifier secret in `<site>-priv`. |
| `<site>-public` compromised | `<site>-public` contains only already-published static content and zero `Priv` secrets/history | 1. Revoke `PUBLIC_SYNC_TOKEN` / `pk_live_*`. 2. Reset `<site>-public` branch to a clean Core state. 3. Re-run `sync-public-projection.yml` (or `npm run sync:public:api`) from clean `Priv`. |
