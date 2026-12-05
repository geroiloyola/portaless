# APW / APWC conformance suite

`scripts/apw-conformance.mjs` is the public, self-contained conformance suite for
the APW / APWC 1.0 stack. Any third-party implementer can run it against this
repository to check whether their implementation agrees with the reference
vectors — and the same suite gates every pull request in CI.

```bash
npm ci
npm run conformance:apw              # human-readable report
npm run conformance:apw -- --json    # machine-readable JSON on stdout
npm run conformance:apw -- --area gus-gt
npm run conformance:apw -- --list
```

The process exits `0` only when every vector passes and `1` when any vector
fails, so it can be wired into any CI as a hard gate.

## Guarantees

The suite is deterministic: no wall-clock time, no network, no fixtures on disk.
Every key is generated at runtime (`node:crypto` for Ed25519,
`@noble/post-quantum` keygen for ML-DSA-65 and SLH-DSA), so the suite contains no
static PEM, token or signature and cannot trip a secret scanner.

It lives in `scripts/` on purpose: it must never ship a byte to `dist/`. Because
it only reads the repository's own pure modules, running it also proves that
those modules stay free of external dependencies (the satellite rule).

## Areas and vectors

| Area | Vectors | What it guarantees |
| --- | --- | --- |
| `apwc-1.0` | 9 | APWC codes are 21 characters of unambiguous Base-58 with the `AW` prefix; `parseApwc` extracts timestamp, version, host, entity, scope and channel; malformed prefix, length, alphabet, host code and checksum are rejected fail-closed. |
| `gus-gt` | 7 | `gt-*` timestamps reproduce the frozen golden table, match `@verared/gerarion-time` as an independent oracle, flip the solar cycle exactly at `06:00:00` UTC, keep the 2024 leap day distinct, and return `null` for unparsable instants. |
| `did-apw` | 5 | `did:apw` documents carry a W3C `@context`, an Ed25519 `verificationMethod` bound to the document DID and an `assertionMethod` reference; the hybrid ML-DSA-65 method can be published next to it; documents without a usable method, with an unsupported key type or with a foreign controller are rejected; the private scalar never reaches a published document. |
| `lineage-provenance` | 7 | v1 has version 1 and no parent; v2 chains through `parentApwc` + `previousHash` and carries the new `contentHash`; unchanged content does not bump the version; a one-byte change produces a different `sha256:` hash; declared provenance states match the published enum and unknown labels are not silently accepted. |
| `hybrid-signatures` | 8 | A `ed25519+ml-dsa-65` envelope with both halves valid verifies; a tampered Ed25519 half, a tampered ML-DSA-65 half, a missing half, a one-byte payload change, an unknown algorithm and an Ed25519-only downgrade are all rejected fail-closed. |
| `slh-dsa-seals` | 8 | A `portaless-gus-seal/v1` SLH-DSA seal verifies against its exact binding; a one-second shift in `gt-*`, a one-byte change in `contentHash`, a foreign subject DID, a foreign key and a wrong schema or algorithm are rejected; sealing a malformed `gt-*` throws instead of producing a seal. |

## Machine-readable output

`--json` prints a single JSON object on stdout:

```json
{
  "suite": "apw-apwc-1.0",
  "version": "1.0.0",
  "generatedAt": "2026-11-25T12:00:00.000Z",
  "passed": 44,
  "failed": 0,
  "total": 44,
  "ok": true,
  "vectors": [
    {
      "id": "gus.golden.reference_table",
      "area": "gus-gt",
      "kind": "positive",
      "title": "every published golden UTC instant maps to its frozen gt-* timestamp",
      "status": "pass",
      "detail": "12/12 golden vectors reproduced"
    }
  ]
}
```

`kind` is `positive` (a valid artefact must be accepted) or `negative` (a
malformed or tampered artefact must be rejected fail-closed). `status` is
`pass` or `fail`; `detail` carries the observed reason code or the failure
message.

## Golden GUS vectors

The frozen `gt-*` table below is the published reference set. An implementation
that reproduces all twelve instants, the leap-day row and the `SC`/`LC` boundary
row agrees with the reference calendar arithmetic.

| UTC instant | Canonical `gt-*` |
| --- | --- |
| `2000-01-01T00:00:00.000Z` | `gt-2004DY-10-22-T-00:00:00-LC-TCJ+0` |
| `2000-12-31T23:59:59.000Z` | `gt-2005DY-10-23-V-23:59:59-LC-TCJ+0` |
| `2024-02-29T12:00:00.000Z` | `gt-2028DY-12-23-M-12:00:00-SC-TCJ+0` |
| `2024-03-20T03:06:00.000Z` | `gt-2029DY-01-02-L-03:06:00-LC-TCJ+0` |
| `2025-06-21T02:42:00.000Z` | `gt-2030DY-04-06-T-02:42:00-LC-TCJ+0` |
| `2025-09-22T18:19:00.000Z` | `gt-2030DY-07-09-B-18:19:00-LC-TCJ+0` |
| `2025-12-21T15:03:00.000Z` | `gt-2030DY-10-09-V-15:03:00-SC-TCJ+0` |
| `2026-01-01T00:00:00.000Z` | `gt-2030DY-10-20-M-00:00:00-LC-TCJ+0` |
| `2026-03-19T05:59:59.000Z` | `gt-2031DY-01-03-M-05:59:59-LC-TCJ+0` |
| `2026-03-19T06:00:00.000Z` | `gt-2031DY-01-03-M-06:00:00-SC-TCJ+0` |
| `2026-11-25T12:00:00.000Z` | `gt-2031DY-09-14-L-12:00:00-SC-TCJ+0` |
| `2026-12-31T23:59:59.000Z` | `gt-2031DY-10-20-M-23:59:59-LC-TCJ+0` |

One notation is signed: the canonical form
(`gt-YYYYDY-MM-DD-W-hh:mm:ss-CYCLE-TCJ+0`) is both what sites display and the
only string accepted as a seal binding (`GUS_TIMESTAMP_RE`). The legacy dotted
form (`gt-YYYY-MM-DD-hh-mm-ss.d`) is rejected — the seal vectors pin that
rejection so an implementation cannot downgrade the grammar.

## Adding a vector

1. Add the vector to the matching group function in `scripts/apw-conformance.mjs`
   (`apwcVectors`, `gusVectors`, `didApwVectors`, `lineageVectors`,
   `hybridVectorVectors`, `slhVectors`).
2. Give it a stable dotted `id`, a `kind` of `positive` or `negative`, a
   one-sentence `title`, and a `run` that throws on failure.
3. Return a short `detail` string with the observed reason code.
4. Keep the suite deterministic: generate keys at runtime, never hardcode
   secrets, never reach the network.

`tests/unit/apw-conformance.test.ts` runs the whole suite and fails the build if
any vector regresses, so a new vector is covered by CI automatically.
