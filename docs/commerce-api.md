# Neutral Commerce API (v2.4.0 — M-20A/B)

Portaless Core ships **neutral transactional rails**, not a checkout. This guide
explains the architecture, how an external system (store, newspaper, delivery,
or an Applin) connects its own payment flow, and how AI agents discover and
present offers to humans.

## 1. Core-agnostic architecture: why Portaless never processes payments

Portaless Core **never** includes its own checkout and **never** integrates
payment gateways (no Stripe, MercadoPago, Paddle, LemonSqueezy, PayPal SDKs,
constants, or webhook verification). Instead it provides:

- **Declarative offers** (`commerce_offers`): what is sold, at what display
  price, with a `checkoutUrl` that points to **your** external system.
- **Idempotent entitlements** (`commerce_entitlements`): access rights granted
  by any external system via a neutral API, with atomic anti-replay.
- **Fail-closed paywall**: publications carry `access: public | members | paid`;
  protected bodies never leak into RSS, Atom, search indexes, ActivityPub
  outboxes, `llms.txt`, or the Dual-Repo public projection (teaser-only stubs).
- **Reader sessions**: magic-link authentication isolated from `/admin/`.
- **Optional Trust Layer**: verifiable receipts and Web Bot Auth for agents.
- **Agent-first catalog**: one JSON document any AI agent can read instantly.

Everything lives behind `ENABLE_COMMERCE=true` (plus a persistent store: D1 or
`PORTALESS_SQLITE_PATH`). When disabled, every commerce endpoint answers
`404 { "error": "commerce_disabled" }` — fail-closed, never a silent success.

## 2. Connecting your own checkout (external systems & Applins)

Your payment system processes the charge, then grants access by calling:

```
POST /api/v1/commerce/entitlements
Authorization: Bearer pk_live_<prefix>_<random>     (scope: commerce:write)
Idempotency-Key: <your-unique-charge-ref>           (required, 1–128 chars)
Content-Type: application/json

{
  "email": "reader@example.com",
  "offerSlug": "pro",
  "status": "active",
  "currentPeriodEnd": "2027-01-30T00:00:00.000Z",   // null = perpetual
  "externalRef": "charge_123"                        // your opaque reference
}
```

Idempotency contract:

- Same `Idempotency-Key` + same payload → `200` with the existing record.
- Same key + different payload → `409 { "error": "idempotency_conflict" }`.
- The `UNIQUE(idempotency_key)` constraint is the atomic anti-replay; safe
  under retries and concurrent webhooks.

Refunds/cancellations: `DELETE /api/v1/commerce/entitlements/{id}` marks the
entitlement `revoked` (idempotent) and regenerates its trust receipt.

Offer management (scope `commerce:write` or admin session):
`GET/POST /api/v1/commerce/offers`, `PUT /api/v1/commerce/offers/{slug}`.
`checkoutUrl` is **required** at creation and strictly validated: public
`https://` only — no private/loopback IPs, no embedded credentials, no
`javascript:`/`data:` (anti-SSRF, same guard as webhooks).

Reader self-service: `POST /api/commerce/auth/magic-link` emails a one-time
link (only the SHA-256 of the token is stored, 15-min TTL); `GET
/api/commerce/auth/verify?token=…` exchanges it for a 30-day
`portaless_member_session` cookie (`HttpOnly; Secure; SameSite=Lax`);
`GET /api/commerce/content/{slug}` delivers the full body only with a valid
session **and** a current entitlement (`Cache-Control: private, no-store`),
otherwise `401`/`403` (the 403 includes the offer and its `checkoutUrl`).

Applins (MIT, via `@portaless/plugin-sdk`) use the same HTTP API or the
sandbox capabilities below — no gateway code ever runs inside Core.

## 3. Optional Trust Layer (`off | optional | required`)

Controlled by `COMMERCE_TRUST_LAYER` and/or `offer.trustMode`:

- **`off`** — no receipts, no agent inspection.
- **`optional`** (default) — every grant/revoke builds a canonical receipt
  (`portaless-commerce-receipt/v1`, with `payloadSha256` reproducible offline).
  If the node has an active Ed25519 key it signs the receipt; otherwise it is
  marked `verification: "hash-only"` — **never a faked signature**. Agent
  reads may carry Web Bot Auth; anonymous agents still pass, with
  `agentTrust.authenticated: false` attached.
- **`required`** — catalog reads demand a verified Web Bot Auth agent
  (`401 agent_auth_required` otherwise, fail-closed). An unknown env value
  degrades to `required`, never to `off`.

## 4. Agent-First Commerce

Any agent (MCP, ChatGPT, Claude, Mistral, Gemini, or plain `curl`) understands
what the site sells in **one** request:

```
GET /.well-known/portaless-commerce.json     (alias: GET /api/v1/commerce/catalog)
```

Returns `portaless-commerce-catalog/v1`: site identity, trust layer mode,
active offers (with `reviewAndCheckoutUrl`, `fulfillmentSummary`, terms), the
protected content each offer unlocks (**slug/title/teaser only — never paid
bodies**), and an `agentProtocol` block telling the agent to present
`summary`, `displayPrice`, `currency`, `fulfillmentSummary` and
`reviewAndCheckoutUrl` to the human for review and external payment
(`humanReviewRequired: true`; "Portaless Core no procesa tarjetas").
Discovery is also advertised from `<head>` (`<link rel="alternate">` +
`<meta name="portaless:access">`) on protected pages and from `/llms.txt`.

Native MCP tools (see `docs/architecture/mcp-agents.md`):

| Tool | Purpose |
|---|---|
| `commerce_get_catalog` | The same `portaless-commerce-catalog/v1` document, conversationally. |
| `commerce_inspect_offer` | Full offer fiche + unlocks + `humanReviewRequired: true`. |
| `commerce_check_entitlement` | `{ active, status, offerSlug, currentPeriodEnd, trustReceipt? }` for an email+offer — requires the `commerce:read` capability granted to the agent. |

All three fail closed with `commerce_disabled` when commerce is off.

## 5. Sandbox capabilities for plugins

Plugins (sandboxed, capability-granted) get two neutral commerce capabilities
since v2.4.0 — the remaining `501 NOT_CONFIGURED` capabilities are
`media:read`, `media:write` and `site:admin`:

- **`commerce:read`** — args allowlist `{ action?, slug? }`, default action
  `list_offers`: active offers (public fields only) plus aggregate counts
  (`activeOffersCount`, `activeEntitlementsByOffer`). `get_offer` requires
  `slug` and answers `OFFER_NOT_FOUND` for missing/inactive offers. **Never**
  returns member emails, `member_id`, `external_ref`, `idempotency_key` or
  token hashes.
- **`commerce:checkout`** — args allowlist `{ offerSlug, returnPath? }` only.
  Any attempt to inject `amount`, `price`, `currency` or `checkoutUrl` is
  **rejected** with `INVALID_ARGS` (price and checkout URL are fixed by the
  site, never by the plugin). `returnPath` must be a same-origin relative path
  (`/` but not `//`, no scheme/host — open-redirect blocked). Returns a
  `portaless-commerce-handoff/v1` envelope for human or agent review; the
  stored `checkout_url` is re-validated anti-SSRF before handing it out
  (`UNSAFE_CHECKOUT_URL` fail-closed).

Both fail closed with `501 NOT_CONFIGURED` when `ENABLE_COMMERCE` is off or no
persistent store is configured.

## 6. Reference

- Full OpenAPI 3.1 document: `GET /api/openapi.json` (static copy:
  `public/openapi.json`), tag `commerce`.
- Data model: migration `v29_neutral_commerce_rails` (`commerce_offers`,
  `commerce_members`, `commerce_entitlements`, `commerce_member_sessions`,
  plus `access`/`teaser`/`offer_slug` on `publications`).
- Legacy Medusa/Mercur storefront module (`src/commerce/`, `docs/COMMERCE_SETUP.md`)
  is a separate, older integration; the neutral rails above are the
  gateway-free path introduced in v2.4.0.
