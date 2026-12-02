# Trust ledger and certification security boundary

Certification requires at least two issuers whose identity is explicitly marked
`verified` by the host. A numeric F4 weight, a DID prefix, actor type or display
name does not establish identity. Unverified issuers contribute at most 0.15 each
and 0.75 in aggregate; their combined weight cannot independently certify content.
This is a local admission policy, not proof against collusion among verified actors.

Only integer `content_accuracy` values 1–5 are admitted. Latest `iat` wins per
issuer; equal timestamps use lexicographically greatest authenticated `jti`.
Conflicting bodies with identical issuer/timestamp/identifier are excluded. Stores
must supply the identifier from the signature-verified, admitted attestation.

When the ledger paywall is enabled, receipt syntax never proves payment. Without
a trusted host binding `TRUST_LEDGER_PAYMENT_VERIFIER.verify`, payment requests
return 402. The binding receives receipt, scheme, price, scope, evaluation time and
HTTP method/URL. It must validate settlement, audience and terms and atomically
consume the receipt to prevent replay before returning the boolean `true`.
Truthy objects, exceptions, strings and unavailability cannot grant access. JSON site
settings and request fields cannot install a verifier. No settlement provider is
bundled by this patch. The MCP-token path remains a separate authorization path.

Token hashes are compared with fixed-length XOR work across all stored SHA-256
digests, without `Set.has` or matching-prefix exits. JavaScript runtimes provide
no formal cycle-level timing guarantee. Tokens, receipts and verifier exceptions
are not written to activity logs. Authorized responses use `private, no-store`.

Migration v22 adds nullable verification fields to existing actors: implicit NULL
means no additional verified identity evidence. Regression coverage checks actor
row preservation, NULL defaults, backup creation and idempotence. No schema or
data migration is introduced by the hardening patch itself.
