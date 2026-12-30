# APW / APWC conformance suite

`scripts/apw-conformance.mjs` is the public, self-contained conformance suite for
the APW / APWC 1.0 stack. Any third-party implementer can run it against this
repository to check whether their implementation agrees with the reference
vectors — and the same suite gates every pull request in CI.

```bash
npm ci
npm run conformance:apw              # human-readable report (all 68 v1 read-only historical vectors)
npm run conformance:apw:v2           # parallel v2 suite (28 vectors: apw-apwc-2.0.json)
npm run conformance:apw -- --json    # machine-readable JSON on stdout
npm run conformance:apw -- --level L0
npm run conformance:apw -- --area gus-gt
npm run conformance:apw -- --list
npm run conformance:l0               # L0: Core Time & Quick Verify (25 vectors)
npm run conformance:l1               # L1: Hybrid Envelope & Anti-Downgrade (20 vectors)
npm run conformance:l2               # L2: Identity & Key Event Log (12 vectors)
npm run conformance:l3               # L3: Local Policy & Trust Evidence (11 vectors)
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

## Areas, levels, and vectors (68 v1 read-only + 28 v2)

In **v2.1.0** (Phase 4 safe prune), the 3 `v1` emission vectors (`hybrid.envelope.shape`,
`slh.seal.shape`, `slh.reject.seal_malformed_gus`) were retired alongside public `v1`
emission APIs, leaving **68** `v1` read-only historical regression vectors graded into
four conformance levels (`--level L0|L1|L2|L3`):
**L0** = `25` (`apwc-1.0` + `gus-gt`), **L1** = `20` (`hybrid-signatures` + `slh-dsa-seals`),
**L2** = `12` (`did-apw` + `witness-merkle`), **L3** = `11` (`lineage-provenance` + `rfc9421-multilabel`).

| Level | Area | Vectors | What it guarantees |
| --- | --- | --- | --- |
| `L0` | `apwc-1.0` | 14 | APWC codes are 21 characters of unambiguous Base-58 with the `AW` prefix; `parseApwc` extracts timestamp, version, host, entity, scope and channel; malformed prefix, length, alphabet, host code and checksum are rejected fail-closed (9 runtime + 5 normative JSON). |
| `L0` | `gus-gt` | 11 | `gt-*` timestamps reproduce the frozen golden table, match `@verared/gerarion-time` as an independent oracle, flip the solar cycle exactly at `06:00:00` UTC, keep the 2024 leap day distinct, and return `null` for unparsable instants (7 runtime + 4 normative JSON). |
| `L1` | `hybrid-signatures` | 11 | A historical `ed25519+ml-dsa-65` envelope with both halves valid verifies read-only; a tampered Ed25519 half, a tampered ML-DSA-65 half, a missing half, a one-byte payload change, an unknown algorithm and an Ed25519-only downgrade are all rejected fail-closed (7 runtime + 4 normative JSON). |
| `L1` | `slh-dsa-seals` | 9 | A historical `portaless-gus-seal/v1` SLH-DSA seal verifies read-only against its exact binding; a one-second shift in `gt-*`, a one-byte change in `contentHash`, a foreign subject DID, a foreign key and a wrong schema or algorithm are rejected fail-closed (6 runtime + 3 normative JSON). |
| `L2` | `did-apw` | 9 | `did:apw` documents carry a W3C `@context`, an Ed25519 `verificationMethod` bound to the document DID and an `assertionMethod` reference; the hybrid ML-DSA-65 method can be published next to it; documents without a usable method, with an unsupported key type or with a foreign controller are rejected; key event logs verify inception, rotation and revocation (5 runtime + 4 normative JSON). |
| `L2` | `witness-merkle` | 3 | The canonical `sealHash` of a SLH-DSA seal, the RFC 6962 Merkle inclusion proof for its leaf and the rejection of a proof with one altered sibling hash (3 normative JSON). |
| `L3` | `lineage-provenance` | 7 | v1 has version 1 and no parent; v2 chains through `parentApwc` + `previousHash` and carries the new `contentHash`; unchanged content does not bump the version; a one-byte change produces a different `sha256:` hash; declared provenance states match the published enum and unknown labels are not silently accepted. |
| `L3` | `rfc9421-multilabel` | 4 | The RFC 9421 signature base is byte-exact for a single label and for the Ed25519 label inside a two-member dictionary; labels containing `.` and `*` are literal and a label never matches partially inside another entry (4 normative JSON). |

Total: **14 + 11 + 11 + 9 + 9 + 3 + 7 + 4 = 68 vectors** (25 L0 + 20 L1 + 12 L2 + 11 L3).

## Cross-language vector set

`spec/conformance-vectors/apw-apwc-1.0.json` is the normative, language-neutral
half of the suite (v0.14.0). An implementer in Rust, Go or Python validates it
without executing any JavaScript: every vector carries its exact input, the
canonical bytes (hex/UTF-8), public keys only, verifiable signatures and the
expected result.

```json
{
  "vectorSet": "apw-apwc-1.0.cross-language",
  "version": "1.0.0",
  "suite": "apw-apwc-1.0",
  "vectorCount": 26,
  "vectors": [
    {
      "id": "hybrid.verify.one-byte-tamper",
      "area": "hybrid-signatures",
      "kind": "negative",
      "title": "un byte alterado en la mitad ML-DSA-65",
      "check": "hybrid.verify",
      "input": {
        "domain": "apw-provenance",
        "payload": "sha256:...",
        "envelope": { "alg": "ed25519+ml-dsa-65", "ed25519": "...", "mlDsa65": "..." },
        "ed25519PublicKeyJwk": { "kty": "OKP", "crv": "Ed25519", "x": "..." },
        "mlDsa65PublicKeyB64u": "...",
        "requirePqc": true
      },
      "expected": { "valid": false, "reason": "hybrid_ml_dsa65_invalid" }
    }
  ]
}
```

`check` names the operation an implementer must perform; `expected` is the value
the reference implementation returns for `input`. Supported checks:

| `check` | Meaning |
| --- | --- |
| `apwc.validate` | Validate a 21-character APWC 1.0 code. |
| `apwc.contentHash` | `sha256:` content hash of a UTF-8 body. |
| `apwc.canonicalJson` | Stable canonical JSON (sorted keys, no whitespace). |
| `gus.format` | UTC instant to canonical `gt-*`. |
| `gus.valid` | Whether a string is the canonical `gt-*` grammar. |
| `did.keylog.verify` | Verify a `did:apw` key event log (`inception`/`rotation`/`revocation`). |
| `rfc9421.signatureBase` | Exact RFC 9421 signature base (optional `label` selects a dictionary member). |
| `rfc9421.signatureValue` | Signature bytes of a label, base64url, or `null`. |
| `hybrid.verify` | Verify a hybrid Ed25519 + ML-DSA-65 envelope under a domain. |
| `slh.verifySeal` | Verify a SLH-DSA seal against its `(subjectDid, contentHash, gt-*)` binding. |
| `witness.sealHash` | Canonical `sealHash` of a seal (the only value sent to a witness). |
| `witness.inclusionProof` | Verify an RFC 6962 Merkle inclusion proof. |

The set carries **public material only**: public keys, canonical messages,
hashes, signatures and expected results. It never contains a private key, a
secret key or a seed — `npm run conformance:apw` enforces that with the
`vectorset.public.material.only` guard, and `tests/unit/apw-conformance.test.ts`
asserts the same on the raw file.

Regenerate it after changing any implementation behaviour:

```bash
npm run generate:conformance-vectors   # rewrites the JSON from the reference implementation
npm run conformance:apw                # every normative vector must still pass
```

## Parallel v2 conformance vector set (`apw-apwc-2.0.json`, suite `v2.1.0`)

`spec/conformance-vectors/apw-apwc-2.0.json` runs alongside the intact **68/68** `v1` read-only historical regression suite (`apw-apwc-1.0.json`):

```bash
npm run conformance:apw:v2                 # human-readable report (28 v2 vectors)
npm run conformance:apw:v2 -- --json       # machine-readable JSON on stdout
npm run conformance:apw -- --spec v2 --level L0
npm run conformance:apw -- --spec v2 --list
```

| Level | Area | Vectors | What it guarantees |
| --- | --- | --- | --- |
| `L0` | `gus-tcj-v2` | 8 | Embedded `IERS-C-2026.1` leap-second table (`2016→2017` jump, inclusive horizon, fail-closed `TABLE_EXTRAPOLATED`, bit-for-bit parity with `@verared/gerarion-time@0.2.0`, negative rejection of UTC mislabeled as `TCJ+0` 8,437 s offset, and public-material-only guard). |
| `L1` | `hybrid-v2` | 5 | `portaless-pqc-hybrid/v2` signed `alg` + `kid`, substitution rejection, `minVersion: 2` anti-downgrade, and fail-closed invalid `minVersion`. |
| `L1` | `gst-v2` | 4 | Offline GST v2 seal verification, whitespace `kid` rejection, domain-bound `REPLAY_DETECTED`, and fail-closed `UNSUPPORTED_SEAL_SCHEMA`. |
| `L2` | `c2pa-v2` | 2 | C2PA v2 `org.verared.pqc` assertion JUMBF round-trip and fail-closed decode of corrupted JUMBF payloads. |
| `L3` | `release-manifest-v2` | 5 | Dual-verify `portaless-release-manifest/v2` with signed `alg`/`kid`, substitution rejection, unknown schema rejection, and `pqc_unavailable` fail-closed. |

Total: **8 + 7 + 4 + 3 + 6 = 28 vectors** (`8 L0 + 11 L1 + 3 L2 + 6 L3`), carrying public material only (enforced on both `apw-apwc-1.0.json` and `apw-apwc-2.0.json` in `tests/unit/apw-conformance.test.ts`).

## Machine-readable output

`--json` prints a single JSON object on stdout:

```json
{
  "suite": "apw-apwc-1.0",
  "version": "2.1.0",
  "generatedAt": "2026-11-25T12:00:00.000Z",
  "passed": 68,
  "failed": 0,
  "total": 68,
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
   `hybridVectorVectors`, `slhVectors`) for runtime vectors, or to
   `scripts/generate-conformance-vectors.mjs` (then regenerate the JSON) when
   the vector must be verifiable from another language.
2. Give it a stable dotted `id`, a `kind` of `positive` or `negative`, a
   one-sentence `title`, and a `run` that throws on failure.
3. Return a short `detail` string with the observed reason code.
4. Keep the suite deterministic: generate keys at runtime, never hardcode
   secrets, never reach the network.

`tests/unit/apw-conformance.test.ts` runs the whole suite and fails the build if
any vector regresses, so a new vector is covered by CI automatically.
