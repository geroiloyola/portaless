// v0.14.0 (Fase R3) — Puente C2PA 2.x: manifiesto de aserciones + sidecar JUMBF.
//
// Traduce un registro APWC + linaje + evidencia PQC/SLH-DSA/witnessing de
// Portaless a un manifiesto de aserciones C2PA 2.x y a una caja superbox JUMBF
// (ISO/IEC 19566-5) determinista, de modo que un verificador C2PA pueda leer
// las aserciones sin dependencias nativas.
//
// Alcance honesto (ver docs/c2pa-interoperability.md): se exportan aserciones
// C2PA 2.x y el empaquetado JUMBF del sidecar. La firma COSE con certificados
// X.509 de una CA externa (lo que produce `c2patool`) NO se genera aqui: el
// linaje criptografico sigue siendo el de Portaless (Ed25519 + ML-DSA-65 +
// sello SLH-DSA + recibo de witnessing), que se declara en la asercion
// org.portaless.pqc.
//
// Modulo puro: solo Web Crypto y TextEncoder; nunca importa node:*.

export const C2PA_MANIFEST_VERSION = "portaless-c2pa-manifest/v1";
export const C2PA_CLAIM_GENERATOR_NAME = "Portaless";

/** UUID de descripcion C2PA dentro de la superbox JUMBF. */
const C2PA_JUMBF_UUID = new Uint8Array([
  0x63, 0x32, 0x61, 0x70, 0x00, 0x11, 0x00, 0x10, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
]);
const JUMBF_LABEL = "c2pa";
/** Toggles de jumd: label presente (0x02) + id presente (0x01). */
const JUMD_TOGGLES = 0x03;

const IPTC_BASE = "http://cv.iptc.org/newscodes/digitalsourcetype/";

export type C2paProvenanceType = "manual" | "reviewed" | "auto";

export interface C2paAssertion {
  label: string;
  data: Record<string, unknown>;
}

export interface C2paLineageEntry {
  version: number;
  apwc?: string | null;
  parentApwc?: string | null;
  previousHash?: string | null;
  contentHash?: string | null;
}

export interface C2paPqcEvidence {
  hybridAlg?: string | null;
  hybridSignature?: string | null;
  slhSeal?: unknown;
  witnessReceipt?: unknown;
}

export interface C2paRecordInput {
  /** Codigo APWC del registro. */
  apwc: string;
  /** DID del autor (did:apw). */
  did: string;
  title?: string | null;
  author?: string | null;
  /** Instante UTC del registro (ISO-8601). */
  utcTimestamp: string;
  /** Marca temporal canonica GUS del registro (gt-*). */
  gusTimestamp: string;
  /** Contenido exacto al que se ata la asercion c2pa.hash.data. */
  content: string | Uint8Array;
  /** Estado de provenance declarado por el autor. */
  provenanceType: C2paProvenanceType;
  lineage?: C2paLineageEntry[] | null;
}

export interface C2paManifest {
  claim_generator: string;
  claim_generator_info: Array<{ name: string; version: string }>;
  format: string;
  title?: string;
  assertions: C2paAssertion[];
}

const textEncoder = new TextEncoder();

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? textEncoder.encode(content) : content;
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function sha256(content: string | Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", toBytes(content) as unknown as BufferSource));
}

/**
 * Mapea honestamente el provenance.type de Portaless al `digitalSourceType`
 * de IPTC/C2PA: `manual` no es material generado por IA, `auto` si lo es, y
 * `reviewed` es una composicion con material generado y revision humana.
 */
export function mapProvenanceToDigitalSourceType(type: C2paProvenanceType): string {
  switch (type) {
    case "manual":
      return `${IPTC_BASE}digitalCreation`;
    case "reviewed":
      return `${IPTC_BASE}compositeWithTrainedAlgorithmicMedia`;
    case "auto":
      return `${IPTC_BASE}trainedAlgorithmicMedia`;
    default:
      throw new Error(`buildC2paManifest: unknown provenance type "${String(type)}"`);
  }
}

/** Acciones C2PA coherentes con el provenance declarado. */
export function buildC2paActions(type: C2paProvenanceType): Array<Record<string, unknown>> {
  const sourceType = mapProvenanceToDigitalSourceType(type);
  if (type === "reviewed") {
    // Componer material generado encima de una creacion humana es dos pasos
    // honestos: creacion digital y edicion con material de IA.
    return [
      { action: "c2pa.created", digitalSourceType: `${IPTC_BASE}digitalCreation` },
      { action: "c2pa.edited", digitalSourceType: sourceType },
    ];
  }
  return [{ action: "c2pa.created", digitalSourceType: sourceType }];
}

/**
 * Construye el manifiesto de aserciones C2PA 2.x de un registro APWC.
 * Determinista: no lee el reloj ni genera identificadores aleatorios.
 */
export async function buildC2paManifest(input: {
  version: string;
  record: C2paRecordInput;
  pqc?: C2paPqcEvidence | null;
}): Promise<C2paManifest> {
  const { version, record, pqc } = input ?? ({} as never);
  if (!version) throw new Error("buildC2paManifest: version is required");
  if (!record?.apwc || !record?.did) throw new Error("buildC2paManifest: record.apwc and record.did are required");
  if (!record.gusTimestamp) throw new Error("buildC2paManifest: record.gusTimestamp is required");
  if (Number.isNaN(Date.parse(record.utcTimestamp))) {
    throw new Error("buildC2paManifest: record.utcTimestamp must be an ISO-8601 instant");
  }

  const digest = await sha256(record.content ?? "");
  const lineage = Array.isArray(record.lineage) ? record.lineage : [];

  const assertions: C2paAssertion[] = [
    {
      label: "c2pa.actions",
      data: { actions: buildC2paActions(record.provenanceType) },
    },
    {
      label: "c2pa.hash.data",
      data: {
        exclusions: [],
        alg: "sha256",
        hash: toBase64(digest),
        hashHex: toHex(digest),
        name: "jumbf manifest",
      },
    },
    {
      label: "stds.schema-org.CreativeWork",
      data: {
        "@context": "https://schema.org",
        "@type": "CreativeWork",
        name: record.title ?? record.apwc,
        author: [{ "@type": "Person", name: record.author ?? record.did, identifier: record.did }],
        datePublished: record.utcTimestamp,
        additionalProperty: [
          { "@type": "PropertyValue", propertyID: "gt-*", value: record.gusTimestamp },
          { "@type": "PropertyValue", propertyID: "apwc", value: record.apwc },
        ],
      },
    },
    {
      label: "org.portaless.apwc",
      data: {
        code: record.apwc,
        did: record.did,
        lineageVersion: lineage.length,
        lineage,
      },
    },
  ];

  if (pqc && (pqc.hybridAlg || pqc.slhSeal || pqc.witnessReceipt)) {
    assertions.push({
      label: "org.portaless.pqc",
      data: {
        hybridAlg: pqc.hybridAlg ?? null,
        hybridSignature: pqc.hybridSignature ?? null,
        slhSeal: pqc.slhSeal ?? null,
        witnessReceipt: pqc.witnessReceipt ?? null,
      },
    });
  }

  const manifest: C2paManifest = {
    claim_generator: `${C2PA_CLAIM_GENERATOR_NAME}/${version}`,
    claim_generator_info: [{ name: C2PA_CLAIM_GENERATOR_NAME, version }],
    format: "application/json",
    assertions,
  };
  if (record.title) manifest.title = record.title;
  return manifest;
}

// ------------------------------------------------------------------ JUMBF I/O

class JumbfWriter {
  private readonly chunks: Uint8Array[] = [];
  private length = 0;

  push(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.length += bytes.length;
  }

  uint32(value: number): void {
    const buffer = new Uint8Array(4);
    new DataView(buffer.buffer).setUint32(0, value, false);
    this.push(buffer);
  }

  get size(): number {
    return this.length;
  }

  concat(): Uint8Array {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

function box(type: string, payload: Uint8Array): Uint8Array {
  const writer = new JumbfWriter();
  writer.uint32(8 + payload.length);
  writer.push(textEncoder.encode(type));
  writer.push(payload);
  return writer.concat();
}

/**
 * Empaqueta el manifiesto en una superbox JUMBF determinista:
 *   jumb [ jumd (UUID c2pa + label "c2pa" + id) , json (manifiesto canonico) ]
 */
export function encodeJumbfManifest(manifest: C2paManifest, options: { id?: string } = {}): Uint8Array {
  if (!manifest || typeof manifest !== "object") throw new Error("encodeJumbfManifest: manifest is required");
  const id = options.id ?? manifest.claim_generator;
  const description = new JumbfWriter();
  description.push(C2PA_JUMBF_UUID);
  description.push(new Uint8Array([JUMD_TOGGLES]));
  description.push(textEncoder.encode(`${JUMBF_LABEL}\0`));
  description.push(textEncoder.encode(`${id}\0`));

  const json = textEncoder.encode(JSON.stringify(manifest));
  const jumd = box("jumd", description.concat());
  const jsonBox = box("json", json);

  const superbox = new JumbfWriter();
  const payload = new JumbfWriter();
  payload.push(jumd);
  payload.push(jsonBox);
  const body = payload.concat();
  superbox.uint32(8 + body.length);
  superbox.push(textEncoder.encode("jumb"));
  superbox.push(body);
  return superbox.concat();
}

interface ParsedBox {
  type: string;
  payload: Uint8Array;
  total: number;
}

function readBox(bytes: Uint8Array, offset: number): ParsedBox {
  if (offset + 8 > bytes.length) throw new Error("decodeJumbfManifest: truncated box header");
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
  const length = view.getUint32(0, false);
  const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
  if (length < 8) throw new Error(`decodeJumbfManifest: invalid box length ${length} for "${type}"`);
  if (offset + length > bytes.length) throw new Error(`decodeJumbfManifest: box "${type}" overflows the buffer`);
  return {
    type,
    payload: bytes.subarray(offset + 8, offset + length),
    total: length,
  };
}

/** Desempaqueta el sidecar JUMBF y devuelve el manifiesto (round-trip estricto). */
export function decodeJumbfManifest(bytes: Uint8Array): C2paManifest {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new Error("decodeJumbfManifest: bytes are required");
  }
  const superbox = readBox(bytes, 0);
  if (superbox.type !== "jumb") throw new Error(`decodeJumbfManifest: expected a jumb superbox, got "${superbox.type}"`);
  if (superbox.total !== bytes.length) throw new Error("decodeJumbfManifest: trailing bytes after the superbox");

  let payload = superbox.payload;
  const description = readBox(payload, 0);
  if (description.type !== "jumd") throw new Error(`decodeJumbfManifest: expected jumd, got "${description.type}"`);
  const uuid = description.payload.subarray(0, 16);
  if (uuid.length !== 16 || !uuid.every((byte, index) => byte === C2PA_JUMBF_UUID[index])) {
    throw new Error("decodeJumbfManifest: the description box is not a C2PA manifest");
  }
  const toggles = description.payload[16] ?? 0;
  if ((toggles & 0x02) === 0) throw new Error("decodeJumbfManifest: missing JUMBF label");
  const labels = new TextDecoder().decode(description.payload.subarray(17)).split("\0");
  if (labels[0] !== JUMBF_LABEL) throw new Error(`decodeJumbfManifest: unexpected JUMBF label "${labels[0]}"`);

  payload = payload.subarray(description.total);
  const content = readBox(payload, 0);
  if (content.type !== "json") throw new Error(`decodeJumbfManifest: expected a json box, got "${content.type}"`);
  if (content.total !== payload.length) throw new Error("decodeJumbfManifest: unexpected extra content boxes");

  let manifest: C2paManifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(content.payload)) as C2paManifest;
  } catch {
    throw new Error("decodeJumbfManifest: the json box does not contain valid JSON");
  }
  if (typeof manifest?.claim_generator !== "string" || !manifest.claim_generator.startsWith(`${C2PA_CLAIM_GENERATOR_NAME}/`)) {
    throw new Error("decodeJumbfManifest: unexpected claim_generator");
  }
  if (!Array.isArray(manifest.assertions)) throw new Error("decodeJumbfManifest: the manifest has no assertions");
  return manifest;
}
