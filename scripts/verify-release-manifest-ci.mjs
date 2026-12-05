#!/usr/bin/env node
// CI verification of the signed `release-manifest.json` pipeline (#184/#185).
//
// Runs in the PR workflow WITHOUT production secrets: it generates an
// EPHEMERAL Ed25519 key pair, builds a synthetic release tarball, signs a
// real release-manifest.json with the production signer
// (scripts/sign-release-manifest.mjs -> src/lib/core-upgrade-core.mjs, the
// same verifier the updater uses) and checks the two required outcomes:
//
//   1. Valid signature + matching artifact hashes -> ACCEPT.
//   2. Manifest altered by 1 byte, invalid signature, wrong signer DID, or
//      tampered tarball -> REJECT (fail-closed, exit 1).
//
// Exit code 0 only if every expectation holds.

import { generateKeyPairSync } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_UPSTREAM_REPO,
  loadSigningKeyFromEnv,
  signReleaseManifest,
  verifyReleaseManifestFile,
} from "./sign-release-manifest.mjs";

export const CI_RELEASE_TAG = "v0.0.0-ci";

export async function runReleaseManifestCiCheck({
  stdout = (line) => console.log(line),
  stderr = (line) => console.error(line),
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "portaless-release-manifest-ci-"));
  const failures = [];
  let signingDid = null;

  try {
    // Ephemeral Ed25519 key pair: no production secrets are read or needed.
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const publicKeyRaw = new Uint8Array(publicKey.export({ format: "jwk" }).x, "base64url");
    const signingKey = loadSigningKeyFromEnv(pem);
    signingDid = signingKey.did;
    const wrongDid = `did:key:${Buffer.from(publicKeyRaw).toString("base64url")}X`;

    // Synthetic release tarball (deterministic bytes, gzipped).
    const tarballBytes = gzipSync(Buffer.from(`portaless-ci-tarball-${CI_RELEASE_TAG}\n`, "utf8"));
    const tarballPath = join(dir, "release.tar.gz");
    writeFileSync(tarballPath, tarballBytes);

    // 1) Sign a real manifest with the production signer (hybrid PQC path:
    //    Ed25519 + ML-DSA-65 over the same canonical payload). The ML-DSA-65
    //    seed is a FIXED TEST seed (never a production key).
    const pqcSeed = Buffer.alloc(32, 7).toString("base64");
    const manifest = await signReleaseManifest({
      tag: CI_RELEASE_TAG,
      tarball: tarballPath,
      repo: DEFAULT_UPSTREAM_REPO,
      signingKey,
      pqcSeed: pqcSeed,
    });
    if (!manifest.pqc || manifest.pqc.alg !== "ed25519+ml-dsa-65") {
      failures.push("hybrid signing did not produce a pqc envelope");
    }
    const manifestPath = join(dir, "release-manifest.json");
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

    const verify = (overrides = {}) =>
      verifyReleaseManifestFile({
        manifestPath,
        tarball: tarballPath,
        repo: DEFAULT_UPSTREAM_REPO,
        tag: CI_RELEASE_TAG,
        ...overrides,
      });

    // 1a) Valid signature + matching hashes -> ACCEPT.
    const ok = await verify({ trustedDids: [signingDid] });
    if (ok.valid) {
      stdout(`[release-manifest-ci] OK: valid signature + matching hashes accepted (signerDid=${signingDid})`);
    } else {
      failures.push(`valid manifest rejected: ${ok.reason}`);
    }

    // 2a) Manifest altered in exactly 1 byte -> REJECT (fail-closed).
    const raw = JSON.stringify(manifest, null, 2) + "\n";
    const tamperedIdx = raw.indexOf(manifest.tarballSha256) + 1; // 1 byte inside the hash
    const tampered =
      raw.slice(0, tamperedIdx) +
      (raw[tamperedIdx] === "a" ? "b" : "a") +
      raw.slice(tamperedIdx + 1);
    const tamperedPath = join(dir, "release-manifest.tampered.json");
    writeFileSync(tamperedPath, tampered, "utf8");
    const one = await verify({ manifestPath: tamperedPath, trustedDids: [signingDid] });
    if (!one.valid) {
      stdout(`[release-manifest-ci] OK: 1-byte-tampered manifest rejected (fail-closed): ${one.reason}`);
    } else {
      failures.push("1-byte-tampered manifest was ACCEPTED (fail-open!)");
    }

    // 2b) Invalid signature (flip one char of the signature) -> REJECT.
    const badSig = {
      ...manifest,
      signature:
        manifest.signature.slice(0, -2) +
        (manifest.signature.slice(-2, -1) === "A" ? "B" : "A") +
        manifest.signature.slice(-1),
    };
    const badSigPath = join(dir, "release-manifest.bad-sig.json");
    writeFileSync(badSigPath, JSON.stringify(badSig, null, 2) + "\n", "utf8");
    const bad = await verify({ manifestPath: badSigPath, trustedDids: [signingDid] });
    if (!bad.valid) {
      stdout(`[release-manifest-ci] OK: invalid signature rejected (fail-closed): ${bad.reason}`);
    } else {
      failures.push("manifest with an invalid signature was ACCEPTED (fail-open!)");
    }

    // 2c) Correctly signed but NOT by a trusted DID -> REJECT.
    const untrusted = await verify({ trustedDids: [wrongDid] });
    if (!untrusted.valid) {
      stdout(`[release-manifest-ci] OK: untrusted signer DID rejected (fail-closed): ${untrusted.reason}`);
    } else {
      failures.push("manifest signed by an untrusted DID was ACCEPTED (fail-open!)");
    }

    // 2d) Valid manifest but tampered tarball (hash mismatch) -> REJECT.
    const tamperedTarballPath = join(dir, "release-tampered.tar.gz");
    const tamperedTarball = Buffer.from(tarballBytes);
    tamperedTarball[tamperedTarball.length - 1] ^= 0x01; // 1 byte
    writeFileSync(tamperedTarballPath, tamperedTarball);
    const mismatch = await verify({
      tarball: tamperedTarballPath,
      trustedDids: [signingDid],
    });
    if (!mismatch.valid) {
      stdout(`[release-manifest-ci] OK: tampered tarball rejected (fail-closed): ${mismatch.reason}`);
    } else {
      failures.push("tampered tarball with valid manifest was ACCEPTED (fail-open!)");
    }

    // 2e) Hybrid manifest with 1 tampered byte in the Ed25519 half -> REJECT.
    const badEd = JSON.parse(JSON.stringify(manifest));
    badEd.signature =
      badEd.signature.slice(0, -2) +
      (badEd.signature.slice(-2, -1) === "A" ? "B" : "A") +
      badEd.signature.slice(-1);
    const badEdPath = join(dir, "release-manifest.bad-ed.json");
    writeFileSync(badEdPath, JSON.stringify(badEd, null, 2) + "\n", "utf8");
    const hybridBadEd = await verify({ manifestPath: badEdPath, trustedDids: [signingDid] });
    if (!hybridBadEd.valid) {
      stdout(`[release-manifest-ci] OK: hybrid manifest with tampered Ed25519 half rejected: ${hybridBadEd.reason}`);
    } else {
      failures.push("hybrid manifest with a tampered Ed25519 half was ACCEPTED (fail-open!)");
    }

    // 2f) Hybrid manifest with 1 tampered byte in the ML-DSA-65 half -> REJECT.
    const badMl = JSON.parse(JSON.stringify(manifest));
    const mlSig = badMl.pqc.mlDsa65;
    badMl.pqc.mlDsa65 =
      mlSig.slice(0, 10) + (mlSig[10] === "A" ? "B" : "A") + mlSig.slice(11);
    const badMlPath = join(dir, "release-manifest.bad-ml.json");
    writeFileSync(badMlPath, JSON.stringify(badMl, null, 2) + "\n", "utf8");
    const hybridBadMl = await verify({ manifestPath: badMlPath, trustedDids: [signingDid] });
    if (!hybridBadMl.valid) {
      stdout(`[release-manifest-ci] OK: hybrid manifest with tampered ML-DSA-65 half rejected: ${hybridBadMl.reason}`);
    } else {
      failures.push("hybrid manifest with a tampered ML-DSA-65 half was ACCEPTED (fail-open!)");
    }

    // 2g) Hybrid declared but ML-DSA-65 half missing -> REJECT (fail-closed).
    const noMl = JSON.parse(JSON.stringify(manifest));
    delete noMl.pqc.mlDsa65;
    const noMlPath = join(dir, "release-manifest.no-ml.json");
    writeFileSync(noMlPath, JSON.stringify(noMl, null, 2) + "\n", "utf8");
    const hybridNoMl = await verify({ manifestPath: noMlPath, trustedDids: [signingDid] });
    if (!hybridNoMl.valid) {
      stdout(`[release-manifest-ci] OK: hybrid manifest without its ML-DSA-65 half rejected: ${hybridNoMl.reason}`);
    } else {
      failures.push("hybrid manifest with a missing ML-DSA-65 half was ACCEPTED (fail-open!)");
    }
  } catch (err) {
    failures.push(`unexpected error: ${err?.message || String(err)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    for (const failure of failures) stderr(`[release-manifest-ci] FAIL: ${failure}`);
    return { ok: false, failures, signingDid };
  }
  stdout("[release-manifest-ci] All checks passed: the updater verifier accepts only untampered, correctly signed manifests.");
  return { ok: true, failures: [], signingDid };
}

const isDirectRun =
  typeof process !== "undefined" &&
  Boolean(process.argv[1]) &&
  process.argv[1] === new URL(import.meta.url).pathname;

if (isDirectRun) {
  runReleaseManifestCiCheck().then((result) => {
    if (!result.ok) process.exit(1);
  });
}
