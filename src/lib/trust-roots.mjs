// M-11 (Ola 4 PR-1) — Fuente Única de Verdad (SSOT) de raíces de confianza.
//
// CERO dependencias externas y CERO imports node:*: este módulo viaja a los
// satélites dentro de corePaths (src/lib/) y lo consumen tanto el núcleo
// isomórfico (src/lib/plugin-trust.ts, src/lib/ed25519-signing-core.mjs) como
// las Functions de admin. Los scripts de release que corren en CI SIN npm ci
// (scripts/sign-release-manifest.mjs, scripts/upgrade-core.mjs) lo importan
// por ruta relativa pura con node plano.
//
// Solo material PÚBLICO vive aquí (DIDs, kids, huellas y claves públicas).
// Las claves privadas nunca salen de la custodia del dueño y jamás se
// commitean a ningún repositorio.

// ---------------------------------------------------------------------------
// Raíces de release de Portaless (puente v2.3.2).
// DID-B permanece ACTIVO e intocable para las releases de portaless: está
// prohibido retirarlo en v2.3.2.
// ---------------------------------------------------------------------------
export const PORTALESS_RELEASE_ROOTS = Object.freeze([
  Object.freeze({
    rootId: "PORTALESS-RELEASE-ROOT",
    did: "did:key:z6MkoLCsLN3TxQNZwP9jqJbws4fmnt93RNDqiCy22Vn93jtW", // DID-B (gitleaks:allow)
    purpose: "portaless-release-manifests",
    status: "active",
    bridge: "v2.3.2",
  }),
]);

// ---------------------------------------------------------------------------
// Raíz oficial del catálogo de Applins (DID permanente de Camino B, Ola 3).
// Los campos públicos exactos se verifican contra
// https://geroiloyola.github.io/portaless-applins/publisher.json
// (tests/unit/trust-roots.test.ts falla cerrado si difieren).
// ---------------------------------------------------------------------------
export const OFFICIAL_APPLINS_ROOT = Object.freeze({
  rootId: "PORTALESS-APPLINS-ROOT",
  repoId: "portaless-applins",
  name: "Portaless Official Applins",
  indexUrl: "https://geroiloyola.github.io/portaless-applins/index.json",
  publisherDid: "did:key:z6MknibY3iSEvSVBheenayX18xrx2zvQrEM67XL5XP1TV1Ew", // gitleaks:allow (DID público, no secreto)
  kid: "did:key:z6MknibY3iSEvSVBheenayX18xrx2zvQrEM67XL5XP1TV1Ew#hybrid-1",
  fingerprint: "sha256:ff3246f5c915f6f15440f113456025df38057b9ee3f3b22b4074e424dc452e1f",
  ed25519PublicKey: "ess-5CmdfMPPw7a1UaGWc1awNHZllTwaL8n4QArAgag",
  mlDsa65PublicKey: "_xqFqBd6wMON2_1S1oP_2Y2srU8lgT6QTI-2a2Dtod_0aYH-PPbxUW-uNRwK98k5mS6XnlPoB9Xjldbh1o_YFKuM7L8e5Vk1K8h1T3gSLxUecvsOQjn4QycOvjoDb-HV-XkOUYGw8-527dnr6wraq5RPUDoXoROdcDIIIjvjQiag7EBWq-01R885ek8ZyEtrkfEwtF0EMi0p1e1Sh9G_GUmEHUUzAaEP0o1TiIVRXgqsu24al8qiv_eVMpJqzg37X3f0xazge3SkiDsg-O1nWeDlZ2bybKyGEdcOlSANV0RWcR-L9CMfy0RS90e3qLw1NairqPHpBG5ASuj48eSFRA1saGPZS_wiNnfoH0GjzCG6HiFw0JqrYuZOFnN5Ho1Hi1SH2OMJLwYZBhrqNxCXMHIRmI8EhZ4log3DRLWMhJ-_ff_kS6DYipwhstKG-sjA5YB6ZBDeDxAQQOMjBUOMcUJirgaA5mG_bGdfbMUa2mVkl7XoX2O80xkt_MQyUU_QIUKE-uwfd297CZHN_lX2lxIeC3TOb-IxVcJTmOhApa18kLuX0ZTcHl5y2IG_B6bHsP5RhQmz1JWMLReoi7Ty0ARLxHCeNkI_E_M3yCGQ915PIuA9HgKBv-rJOtLcXv8HxfnsNm-1sZ9hnGfJHeApp1qAWxbh-v1hb5hkHISCSkbAK9SHWt4aADpuFx4qkPxhk6oZN7bcMPtDxFwH0tvS1dHizbkuaBWlgaelVV8lQoaEi2GKCnu8IDfxH7yWGOP3oVnCZ9k0Y9XKbPLmXy9_Rdc7fKgYWs_O_YGish-_7bVQdj-FO0a-bq7b6Za1IRCgw8I3MZJu46Gz7MPQ3rmoyIUFBqfveuEeniJFQ1zVjdfoBWwydNyUcrGpm1XWtQV8QIzcVmChEtoX1iZMqaZ2Vf51aW8s3glUfdjMfZOsTI8kT-NW9UGdSM9TGOrH3EDFmyEPpce7ejw_fdSYbxs0hEZY1mnG7v4T7VYY4gjr-qndhyWmUzmNZ6c6uvp64vMNUiE2YWrre9pJZYHg_T56ULpPchbPCSVf9WH6faW76WgGbJPjd80toYO08jC5xIB0uQUOIhRT6zLdcXRYNFKB8i6eehojvH--W9l9oSEi__X2WOeU9Lxs6lYf_-LUVNwcbC5kSCxse4QqHMAthrclEA42KZWTpIKpF6cpyXkZQAibwBwmWb4-qsB-vMfcOoYlov20azy91sAITseiudqRo5RVvYg0p6_J_Ur0UnTmvD0Fg72xIVVvQ95_WcwqPOGK3RjS8umDQ_q2jCraen8kUxoPspgVXl5rvql_tgkGKGaxBNb7Hq4icbbls_kH4ute6jteztx3It9dzX01955Bn_apDnL4BkpNO7nTTHJYtAXeammdetkWF4uLSu5T_46iEoISj2Kq3lL8WOO4PJiDYC99a2mpQlCUfb42Q1W4M4Oww0kJzRI7hg9HFSFUa0QPHp6uMSn_klw-p8ST6DatPnUXwuACenDwp5sgNo8fgX7G6-3WTJvkvLY5jgaW2GlpB52Bxm1qBQphEljszhed11spL5pORI301hlm6NmuswO1HXA-KFh6c5zcHSb6vcIn3Bz2Esgc_MRTh_PRHTuEFNOl6dvkcDA81nJfvz69UyjJMjwJoYEV-eH-SIM-wshFW-ZGob_87a1rwn32Inr74Oh5e21Rqs8H46O8zV_0Zt8WYDMRrTDdXoQ2B9KZElOu4JUeIt8Bt-CCvK8xswX045y_DDm1-su3IRU_Yg_Mhto3ews8Hd0RtLEM2X8HLPEis2FtHDT-N-3n7aSFnLScWz48zy0LT_ON7Txg3Fj2xDRd-SUbvg2YCuJcl4hjz3F4VmNfP3tkp04wDk8iyYxrg1cCQ3QG2miWs-mPjnUFlyV24--4Im1CcrzYgcZuLbrcOz-oyY5abjrFWdM3VwYnapWkPrqpBnR3PJbuVQb9NkgZhK6EbtAaRPmnTEj4GdpyLa1tGAiaqILlnWz9oX5KFSORfZ31fcCGiXy-SJIJJFTfuThvjRm9fPmpySzzYJHiMkrUO9jg7BHklxOs2bSTjr741I1hMKaAr2rV0jZoMp9aLCjMHyJzaI04lP0yspNWNoVd5Oh3Wc6HHUpmDWmSfIZz_9Aqt1KeaibtmgnYxi0fFgm8Nuyy02FWu6Oh_e6ElBvgI9zTPvIZvNfpb04WDtWWI4rlKvHv07cDLI0juMD16ag4u3a8mPfBPFac-Pi7-fnYodk-uQanlFiiym8zWMkGGWyyDyu7U3WzFX_phkXDvbSw6Da4Sfs_X4owCAxaYpCdoDT_O1Tu0vmJ7sUlSTMox_2ywCBztMqcq5AHpSpHdS1lDcXG0u79bqBfpVHQMftaMDavLUfEghENzHdh5CDY7KHdV3gtgeZ9j3G1njIk00HFslBKcrvBUsqZGXo5Gl-CC6l6W1lIAmtEAd3xQsCkM5ir-6ky0aWwcEpmfhO9RNkkhrQ92KK_lxRA2M0O35ONxMt1FNrUnKzuD9FKg8SAVaxC8Xxz4wV7MBigUSl10X0-xbI3ztUjpm_VGWCr-R47N39aGTPTGgnUx3p0sI0odLWtqS_DWMh0Pv2IQO4",
  alg: "ed25519+ml-dsa-65",
  status: "active",
});

// ---------------------------------------------------------------------------
// Raíz declarativa del especificador Vera, alineada con
// verared/vera-trust-spec:spec/roots/trust-roots-v1.json (schema
// verared-trust-roots/v1). Ese registro no contiene material de clave alguno:
// VERARED-SPEC-ROOT está en "bootstrap-pending-ceremony" y los verificadores
// conformes DEBEN fallar cerrado hasta la ceremonia de claves del dueño.
// ---------------------------------------------------------------------------
export const VERARED_SPEC_ROOT = Object.freeze({
  rootId: "VERARED-SPEC-ROOT",
  specRepo: "verared/vera-trust-spec",
  specVersion: "0.2.1",
  specCommit: "d6089f58924f53b1244734cdfbf234409f789726",
  registrySchema: "verared-trust-roots/v1",
  rootsFile: "spec/roots/trust-roots-v1.json",
  status: "bootstrap-pending-ceremony",
  policy: "fail-closed",
});

// ---------------------------------------------------------------------------
// DIDs de solo LECTURA legacy: sobres portaless-plugin-signature/v1 ya
// emitidos que deben seguir verificando (retrocompatibilidad de lectura).
// No son raíces activas para nuevas emisiones.
// ---------------------------------------------------------------------------
export const LEGACY_PLUGIN_SIGNING_DIDS = Object.freeze([
  "did:key:z6MkrYPryAQgcdExSwCquabDzHjfKunpeLpZT9rgjD8Uo8WC", // gitleaks:allow
]);

// ---------------------------------------------------------------------------
// Lista oficial de DIDs firmantes de plugins (composición SSOT):
// legacy de solo lectura + raíces de release activas + raíz oficial de Applins.
// Consumida por src/lib/ed25519-signing-core.mjs (y su gemelo Node-L0
// sincronizado a mano), core-upgrade y node-certificate.
// ---------------------------------------------------------------------------
export const OFFICIAL_PLUGIN_SIGNING_DIDS = Object.freeze([
  ...LEGACY_PLUGIN_SIGNING_DIDS,
  ...PORTALESS_RELEASE_ROOTS.map((root) => root.did),
  OFFICIAL_APPLINS_ROOT.publisherDid,
]);
