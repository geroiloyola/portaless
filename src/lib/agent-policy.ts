/**
 * Pure isomorphic Agent Policy engine (VA7) for Portaless sites.
 * Generates, validates, serializes, and versions `portaless-agent-policy/v1`
 * with APWC 1.0 (entity: "agent_policy" / "AP") and safely merges a managed
 * block into `AGENTS.md` without touching handwritten instructions.
 *
 * Zero external dependencies; works identically in Browser and Node.
 */

import {
  computeContentHash,
  evolveApwcLineage,
  type ApwcChannel,
  type ApwcHost,
  type ApwcLineage,
} from "./apwc";

export const AGENT_POLICY_SCHEMA = "portaless-agent-policy/v1" as const;
export const AGENTS_MD_BLOCK_START = "<!-- portaless:agent-policy:start -->";
export const AGENTS_MD_BLOCK_END = "<!-- portaless:agent-policy:end -->";
export const AGENT_POLICY_PUBLIC_PATH = "public/.well-known/portaless-agent-policy.json";
export const AGENTS_MD_REPO_PATH = "AGENTS.md";
export const MAX_CUSTOM_INSTRUCTIONS_LENGTH = 2000;

export type AgentWriteMode = "read-only" | "pr-only" | "drafts-only" | "direct";

export const VALID_WRITE_MODES: readonly AgentWriteMode[] = [
  "read-only",
  "pr-only",
  "drafts-only",
  "direct",
];

export const DEFAULT_ALLOWED_PATHS: readonly string[] = [
  "src/content/blog/**",
  "src/content/posts/**",
  "site-profiles/*/pages/**",
];

export const DEFAULT_FORBIDDEN_PATHS: readonly string[] = [
  "core-manifest.json",
  ".github/workflows/**",
  "src/lib/**",
  "functions/**",
  "public/.well-known/did.json",
  "package.json",
  ".env*",
];

export interface AgentProvenanceRules {
  requireProvenance: boolean;
  defaultType: "auto" | "revisada";
  requireAgentRuntime: boolean;
  requireApwcLineage: boolean;
}

export interface PortalessAgentPolicyV1 {
  schema: typeof AGENT_POLICY_SCHEMA;
  updatedAt: string;
  writeMode: AgentWriteMode;
  allowedPaths: string[];
  forbiddenPaths: string[];
  provenanceRules: AgentProvenanceRules;
  agentAllowlist: string[];
  agentDenylist: string[];
  customInstructions: string;
  apwc?: ApwcLineage;
}

export type AgentPolicyDraft = Omit<
  PortalessAgentPolicyV1,
  "schema" | "updatedAt" | "apwc"
>;

export interface AgentPolicyEvolveContext {
  host: ApwcHost;
  channel: ApwcChannel;
  domain: string;
  scope?: string;
  customTimestamp?: number;
}

export type AgentPolicyValidationResult =
  | { ok: true; policy: PortalessAgentPolicyV1 }
  | { ok: false; errors: string[] };

const SECRET_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "GitHub Personal Access Token (github_pat_)", re: /\bgithub_pat_[A-Za-z0-9_]{8,}/i },
  // v0.13.0: el formato nuevo (ghs_) usa `_` como separador interno (~520
  // chars), asi que el charset debe incluir `_` o el token se detecta a medias.
  { label: "GitHub Token (ghp_/gho_/ghu_/ghs_)", re: /\bgh[pous]_[A-Za-z0-9_]{8,}/ },
  { label: "API Key (sk-...)", re: /\bsk-[A-Za-z0-9_-]{12,}/ },
  { label: "AWS Access Key (AKIA...)", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "Clave privada PEM", re: /BEGIN\s+[A-Z0-9 ]*PRIVATE KEY/i },
  { label: "Slack Token (xox...)", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
];

export function detectSecretPattern(text: string): string | null {
  if (!text) return null;
  for (const { label, re } of SECRET_PATTERNS) {
    if (re.test(text)) return label;
  }
  return null;
}

function normalizeStringList(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function createDefaultAgentPolicy(): PortalessAgentPolicyV1 {
  return {
    schema: AGENT_POLICY_SCHEMA,
    updatedAt: new Date().toISOString(),
    writeMode: "pr-only",
    allowedPaths: [...DEFAULT_ALLOWED_PATHS],
    forbiddenPaths: [...DEFAULT_FORBIDDEN_PATHS],
    provenanceRules: {
      requireProvenance: true,
      defaultType: "auto",
      requireAgentRuntime: true,
      requireApwcLineage: true,
    },
    agentAllowlist: [],
    agentDenylist: [],
    customInstructions: "",
  };
}

export function validateAgentPolicy(input: unknown): AgentPolicyValidationResult {
  const errors: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["La política debe ser un objeto JSON válido."] };
  }

  const obj = input as Record<string, unknown>;
  const schema = obj.schema === undefined ? AGENT_POLICY_SCHEMA : obj.schema;
  if (schema !== AGENT_POLICY_SCHEMA) {
    errors.push(`Esquema no soportado: se esperaba "${AGENT_POLICY_SCHEMA}".`);
  }

  const writeMode = obj.writeMode as AgentWriteMode;
  if (!VALID_WRITE_MODES.includes(writeMode)) {
    errors.push(
      `Modo de escritura inválido ("${String(obj.writeMode)}"). Valores permitidos: ${VALID_WRITE_MODES.join(", ")}.`
    );
  }

  const allowedPaths = normalizeStringList(obj.allowedPaths);
  const forbiddenPaths = normalizeStringList(obj.forbiddenPaths);
  const agentAllowlist = normalizeStringList(obj.agentAllowlist);
  const agentDenylist = normalizeStringList(obj.agentDenylist);

  const customInstructions =
    typeof obj.customInstructions === "string" ? obj.customInstructions.trim() : "";
  if (customInstructions.length > MAX_CUSTOM_INSTRUCTIONS_LENGTH) {
    errors.push(
      `Las instrucciones adicionales superan el límite de ${MAX_CUSTOM_INSTRUCTIONS_LENGTH} caracteres.`
    );
  }

  // Secret-leak protection across all user-editable string fields
  const fieldsToScan: Array<{ name: string; value: string }> = [
    { name: "Instrucciones adicionales", value: customInstructions },
    ...allowedPaths.map((value) => ({ name: "Ruta permitida", value })),
    ...forbiddenPaths.map((value) => ({ name: "Ruta prohibida", value })),
    ...agentAllowlist.map((value) => ({ name: "Agente permitido", value })),
    ...agentDenylist.map((value) => ({ name: "Agente bloqueado", value })),
  ];
  for (const field of fieldsToScan) {
    const match = detectSecretPattern(field.value);
    if (match) {
      errors.push(
        `Posible secreto detectado en "${field.name}" (${match}). Este archivo es público: elimina cualquier token o clave antes de guardar.`
      );
    }
  }

  const rawProv =
    obj.provenanceRules && typeof obj.provenanceRules === "object"
      ? (obj.provenanceRules as Record<string, unknown>)
      : {};
  const defaultType = rawProv.defaultType === "revisada" ? "revisada" : "auto";
  const provenanceRules: AgentProvenanceRules = {
    requireProvenance: rawProv.requireProvenance !== false,
    defaultType,
    requireAgentRuntime: rawProv.requireAgentRuntime !== false,
    requireApwcLineage: rawProv.requireApwcLineage !== false,
  };

  const updatedAt =
    typeof obj.updatedAt === "string" && obj.updatedAt.trim()
      ? obj.updatedAt.trim()
      : new Date().toISOString();

  let apwc: ApwcLineage | undefined;
  if (obj.apwc && typeof obj.apwc === "object") {
    const rawApwc = obj.apwc as Record<string, unknown>;
    if (
      typeof rawApwc.code === "string" &&
      typeof rawApwc.subjectDid === "string" &&
      typeof rawApwc.contentHash === "string" &&
      typeof rawApwc.version === "number" &&
      Number.isInteger(rawApwc.version) &&
      rawApwc.version >= 1
    ) {
      apwc = {
        code: rawApwc.code,
        subjectDid: rawApwc.subjectDid,
        version: rawApwc.version,
        ...(typeof rawApwc.parentApwc === "string" && rawApwc.parentApwc
          ? { parentApwc: rawApwc.parentApwc }
          : {}),
        ...(typeof rawApwc.previousHash === "string" && rawApwc.previousHash
          ? { previousHash: rawApwc.previousHash }
          : {}),
        contentHash: rawApwc.contentHash,
      };
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    policy: {
      schema: AGENT_POLICY_SCHEMA,
      updatedAt,
      writeMode,
      allowedPaths,
      forbiddenPaths,
      provenanceRules,
      agentAllowlist,
      agentDenylist,
      customInstructions,
      ...(apwc ? { apwc } : {}),
    },
  };
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = stableSortValue(v);
    }
    return out;
  }
  return value;
}

export function serializeAgentPolicyJson(policy: PortalessAgentPolicyV1): string {
  return `${JSON.stringify(stableSortValue(policy), null, 2)}\n`;
}

const WRITE_MODE_DESCRIPTIONS: Record<AgentWriteMode, string> = {
  "read-only": "Solo lectura — NO modifiques ni crees archivos; propón cambios únicamente como texto al usuario.",
  "pr-only": "Solo Pull Request — Nunca hagas commit directo a `main`; crea siempre una rama y un Pull Request para revisión humana.",
  "drafts-only": "Solo borradores — Solo puedes crear o editar contenido marcado con `draft: true` / `status: \"draft\"`.",
  direct: "Publicación directa — Puedes guardar cambios directamente respetando estrictamente las rutas permitidas y prohibidas.",
};

export function renderAgentsMdBlock(policy: PortalessAgentPolicyV1): string {
  const lines: string[] = [
    AGENTS_MD_BLOCK_START,
    "## Política de límites para Agentes IA (Portaless)",
    "",
    `> Fuente canónica: \`/.well-known/portaless-agent-policy.json\` (\`${policy.schema}\`)` +
      (policy.apwc ? ` · APWC \`${policy.apwc.code}\` (v${policy.apwc.version})` : ""),
    "",
    `- **Modo de escritura permitido (\`${policy.writeMode}\`):** ${WRITE_MODE_DESCRIPTIONS[policy.writeMode]}`,
    `- **Procedencia obligatoria:** ${policy.provenanceRules.requireProvenance ? `Sí (tipo por defecto: \`${policy.provenanceRules.defaultType}\`)` : "Opcional"}`,
    `- **Identificador \`agentRuntime\` obligatorio:** ${policy.provenanceRules.requireAgentRuntime ? "Sí" : "No"}`,
    `- **Evolución de linaje APWC (\`v1 → v2\`):** ${policy.provenanceRules.requireApwcLineage ? "Obligatoria al modificar contenido" : "Opcional"}`,
    "",
    "### Rutas permitidas",
    ...(policy.allowedPaths.length
      ? policy.allowedPaths.map((p) => `- \`${p}\``)
      : ["- *(Ninguna ruta de escritura habilitada)*"]),
    "",
    "### Rutas prohibidas (NO tocar)",
    ...(policy.forbiddenPaths.length
      ? policy.forbiddenPaths.map((p) => `- \`${p}\``)
      : ["- *(Sin exclusiones adicionales)*"]),
  ];

  if (policy.agentAllowlist.length > 0) {
    lines.push("", "### Agentes permitidos", ...policy.agentAllowlist.map((a) => `- \`${a}\``));
  }
  if (policy.agentDenylist.length > 0) {
    lines.push("", "### Agentes bloqueados", ...policy.agentDenylist.map((a) => `- \`${a}\``));
  }
  if (policy.customInstructions.trim()) {
    lines.push("", "### Instrucciones adicionales del propietario", "", policy.customInstructions.trim());
  }

  lines.push("", AGENTS_MD_BLOCK_END);
  return lines.join("\n");
}

export function mergeAgentsMdPolicy(
  existingMarkdown: string | null,
  policy: PortalessAgentPolicyV1
): string {
  const managedBlock = renderAgentsMdBlock(policy);
  if (!existingMarkdown || !existingMarkdown.trim()) {
    return `# AGENTS.md\n\n${managedBlock}\n`;
  }

  const normalized = existingMarkdown.replace(/\r\n?/g, "\n");
  const startIdx = normalized.indexOf(AGENTS_MD_BLOCK_START);
  const endIdx = normalized.indexOf(AGENTS_MD_BLOCK_END);

  if (startIdx !== -1 && endIdx !== -1 && endIdx >= startIdx) {
    const before = normalized.slice(0, startIdx);
    const after = normalized.slice(endIdx + AGENTS_MD_BLOCK_END.length);
    const merged = `${before}${managedBlock}${after}`;
    return merged.endsWith("\n") ? merged : `${merged}\n`;
  }

  const trimmedEnd = normalized.replace(/\n+$/, "");
  return `${trimmedEnd}\n\n${managedBlock}\n`;
}

function canonicalPolicyHashPayload(draft: AgentPolicyDraft): string {
  return JSON.stringify(
    stableSortValue({
      schema: AGENT_POLICY_SCHEMA,
      writeMode: draft.writeMode,
      allowedPaths: normalizeStringList(draft.allowedPaths),
      forbiddenPaths: normalizeStringList(draft.forbiddenPaths),
      provenanceRules: draft.provenanceRules,
      agentAllowlist: normalizeStringList(draft.agentAllowlist),
      agentDenylist: normalizeStringList(draft.agentDenylist),
      customInstructions: draft.customInstructions.trim(),
    })
  );
}

export async function evolveAgentPolicy(
  current: PortalessAgentPolicyV1 | null,
  nextDraft: AgentPolicyDraft,
  ctx: AgentPolicyEvolveContext
): Promise<PortalessAgentPolicyV1> {
  const check = validateAgentPolicy({
    ...nextDraft,
    schema: AGENT_POLICY_SCHEMA,
    updatedAt: current?.updatedAt ?? new Date().toISOString(),
  });
  if (!check.ok) {
    throw new Error(check.errors.join(" "));
  }

  const nextHash = await computeContentHash(canonicalPolicyHashPayload(check.policy));
  const nextApwc = await evolveApwcLineage(current?.apwc, nextHash, {
    domain: ctx.domain,
    kind: "pages",
    slug: "agent-policy",
    host: ctx.host,
    entity: "agent_policy",
    scope: ctx.scope ?? "GL",
    channel: ctx.channel,
    customTimestamp: ctx.customTimestamp,
  });

  const unchanged = Boolean(current?.apwc && current.apwc.contentHash === nextHash);
  const updatedAt = unchanged
    ? current!.updatedAt
    : ctx.customTimestamp !== undefined
      ? new Date(ctx.customTimestamp * 1000).toISOString()
      : new Date().toISOString();

  return {
    ...check.policy,
    updatedAt,
    apwc: nextApwc,
  };
}
