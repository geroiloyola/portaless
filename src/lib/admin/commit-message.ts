export interface CommitMessageOptions {
  scope: "publications" | "page";
  action: "create" | "update" | "delete";
  title: string;
  slug: string;
  provenanceType?: string | null;
}

const ACTION_VERBS: Record<CommitMessageOptions["action"], string> = {
  create: "crea",
  update: "actualiza",
  delete: "elimina",
};

const TRAILER_RE = /^Portaless-Provenance:\s*.*$/m;

export function buildCommitMessage(opts: CommitMessageOptions): string {
  const verb = ACTION_VERBS[opts.action];
  const label = (opts.title || opts.slug || "contenido").replace(/[\r\n]+/g, " ").trim();
  const prov = opts.provenanceType ? String(opts.provenanceType).trim().toLowerCase() : "";
  const suffix = prov ? ` [provenance: ${prov}]` : "";
  const subject = `content(${opts.scope}): ${verb} «${label}»${suffix}`;
  if (!prov) return subject;
  return `${subject}\n\nPortaless-Provenance: ${prov}`;
}

export function ensureProvenanceTrailer(
  message: string,
  provenanceType?: string | null
): string {
  const trimmed = String(message ?? "").trim();
  const prov = provenanceType ? String(provenanceType).trim().toLowerCase() : "";
  if (!prov) return trimmed;
  if (TRAILER_RE.test(trimmed)) {
    return trimmed.replace(TRAILER_RE, `Portaless-Provenance: ${prov}`);
  }
  return `${trimmed}\n\nPortaless-Provenance: ${prov}`;
}
