# C2PA interoperability bridge

`packages/pqc-crypto/src/c2pa-bridge.ts` turns a Portaless APWC record (plus its
lineage and its post-quantum evidence) into C2PA 2.x assertion manifests and a
deterministic JUMBF sidecar. The CLI lives in `scripts/export-c2pa.mjs`
(`npm run export:c2pa`) and never ships a byte to `dist/`.

```bash
npm run export:c2pa -- --record registro.json --out registro.c2pa --manifest-json manifiesto.json
npm run export:c2pa -- --record registro.json --check     # round-trip only, writes nothing
```

## What the bridge covers

| Piece | Status |
| --- | --- |
| `claim_generator` / `claim_generator_info` (`Portaless/<version>`) | Yes |
| `c2pa.actions` (`c2pa.created`, `c2pa.edited`) with an honest `digitalSourceType` | Yes |
| `c2pa.hash.data` (SHA-256 of the exact published bytes, base64 + hex) | Yes |
| `stds.schema-org.CreativeWork` (author DID, UTC date, `gt-*` and APWC properties) | Yes |
| `org.portaless.apwc` (APWC code, `did:apw`, lineage v1 -> vN) | Yes |
| `org.portaless.pqc` (hybrid alg, SLH-DSA / GST v2 seal, witness receipt) | Yes |
| `org.verared.pqc` (sole active `v2` emission profile since `v2.1.0`: signed `alg`/`kid`, `gst-v2-jcs-sha256/1` binding, TCJ timestamp; `profile: "v1"` retired fail-closed while `decodeJumbfManifest` stays dual `v1 \| v2` read-only) | Yes |
| JUMBF sidecar (ISO/IEC 19566-5 superbox: `jumd` with the C2PA UUID + `json`) | Yes, deterministic and round-trip verified |
| COSE_Sign1 signature with X.509 certificates from an external CA | **No** — see below |

### Provenance mapping

The declared `provenanceType` is mapped to IPTC's `digitalSourceType` without
optimism:

| `provenanceType` | `c2pa.actions` | `digitalSourceType` |
| --- | --- | --- |
| `manual` | `c2pa.created` | `digitalCreation` (no trained algorithmic media) |
| `reviewed` | `c2pa.created` + `c2pa.edited` | `digitalCreation` then `compositeWithTrainedAlgorithmicMedia` |
| `auto` | `c2pa.created` | `trainedAlgorithmicMedia` |

## What the bridge does NOT cover

Interoperability with the C2PA conformance programme requires a **COSE_Sign1
signature over the claim** whose certificate chains to a C2PA-trusted CA, and
(for hard binding) the JUMBF box embedded in the asset container itself. Both
need a CA-issued X.509 credential and, for embedded assets, format-specific
box placement. That work belongs to `c2patool` or to a signing service that
holds the certificate:

- The sidecar produced here is **unsigned**: it carries assertions, not a
  certified claim signature.
- The cryptographic lineage stays Portaless-native: Ed25519 + ML-DSA-65 hybrid
  signature, SLH-DSA (FIPS 205) seal over `gt-*`, and the transparency-log
  witness receipt. Those are declared in `org.portaless.pqc`, so a C2PA reader
  can hand that assertion to a Portaless verifier.
- No asset rewriting: the bridge does not patch JPEG/PNG/MP4 containers.

To certify a manifest, take `manifiesto.json` to a C2PA signer (or `c2patool`
with a certificate), which produces the COSE_Sign1 claim and the embedded box.
The assertions this bridge emits are already in the shape those tools consume,
which is the part that actually needs to be interoperable.

## JUMBF layout

```
jumb                                  (superbox, LBox = total length)
  jumd                                (16-byte C2PA UUID 63326170-0011-0010-8000-00aa00389b71,
                                       toggles 0x03, label "c2pa\0", id "<apwc>\0")
  json                                (UTF-8 JSON of the assertion manifest)
```

`decodeJumbfManifest` re-reads the sidecar and rejects truncated boxes, a box
length below 8, boxes that overflow the buffer, trailing bytes, a foreign UUID,
a missing label, extra content boxes and a `claim_generator` that is not
`Portaless/<version>`. `scripts/export-c2pa.mjs` refuses to write a sidecar
whose round-trip does not reproduce the manifest byte-for-byte in JSON.

## Tests

`tests/unit/c2pa-bridge.test.ts` pins the provenance mapping, the assertion
set, the SHA-256 binding, the deterministic round-trip and the rejection of
every corrupted-box case listed above.
