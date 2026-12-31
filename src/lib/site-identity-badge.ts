/**
 * Identidad del sitio (badge opcional, APAGADO por defecto).
 *
 * `ENABLE_PROVENANCE_BADGE` debe ser "true" o "1" para que cualquier salida
 * exista; sin eso el helper devuelve null y el DOM público no cambia en absoluto.
 *
 * Regla de honestidad (fail-closed textual): el badge NUNCA afirma «verificada»
 * si no hay evidencia declareda en el build. Los estados son declarativos del
 * dueño del sitio (variables de entorno en build/despliegue estático):
 *
 *   - sin DID configurado o sin did.json publicado        → no renderiza nada
 *   - did.json presente, DNS _apw sin comprobar           → "publica una identidad"
 *   - resolución APW válida declarada (DNS + clave)       → "comprobada el {fecha}"
 *   - documento con revoked: true declarado               → "Identidad revocada"
 *
 * Este módulo es 100 % puro (sin node:fs, sin crypto, sin dependencias): corre
 * igual en build estático, en tests y en el borde.
 */

export type SiteIdentityStatus = "published" | "verified" | "revoked";
export type SiteIdentityLang = "es" | "en" | "zh" | "pt";

export interface SiteIdentityEnvInput {
  enabled: boolean;
  did: string | null;
  status: SiteIdentityStatus | null;
  verifiedAt: string | null;
}

export interface SiteIdentityBadgeInput extends SiteIdentityEnvInput {
  /** did.json publicado en el sitio (comprobado por el caller con fs en build). */
  didDocumentPresent: boolean;
}

export interface SiteIdentityBadge {
  state: SiteIdentityStatus;
  statusTag: string;
  title: string;
  body: string;
  did: string;
  /** Fecha ISO de comprobación (solo cuando state === "verified"). */
  verifiedAt: string | null;
  didDocumentHref: string;
  didDocumentLabel: string;
  howToVerifyHref: string;
  howToVerifyLabel: string;
}

/** DID del sitio válido: did:apw:, did:web: o did:key:, sin espacios ni controles. */
export function isValidSiteDid(did: unknown): did is string {
  if (typeof did !== "string") return false;
  const trimmed = did.trim();
  if (trimmed.length === 0 || trimmed.length > 256) return false;
  if (/[\s\u0000-\u001f]/.test(trimmed)) return false;
  return /^(did:apw|did:web|did:key):[^\s]+$/.test(trimmed);
}

/** Solo did:apw: califica para publisher.identifier en JSON-LD. */
export function isApwSiteDid(did: unknown): did is string {
  return isValidSiteDid(did) && (did as string).startsWith("did:apw:");
}

/** Lee la configuración declarativa del entorno (build estático / nodo). */
export function readSiteIdentityEnv(
  env: Record<string, string | undefined>
): SiteIdentityEnvInput {
  const enabledRaw = (env.ENABLE_PROVENANCE_BADGE ?? "").trim().toLowerCase();
  const enabled = enabledRaw === "true" || enabledRaw === "1";

  const didRaw = (env.PORTALESS_SITE_DID ?? "").trim();
  const did = isValidSiteDid(didRaw) ? didRaw : null;

  const statusRaw = (env.PORTALESS_IDENTITY_STATUS ?? "").trim().toLowerCase();
  const status: SiteIdentityStatus | null =
    statusRaw === "published" || statusRaw === "verified" || statusRaw === "revoked"
      ? statusRaw
      : null;

  const verifiedAtRaw = (env.PORTALESS_IDENTITY_VERIFIED_AT ?? "").trim();
  const parsed = verifiedAtRaw ? Date.parse(verifiedAtRaw) : Number.NaN;
  const verifiedAt = Number.isNaN(parsed) ? null : new Date(parsed).toISOString();

  return { enabled, did, status, verifiedAt };
}

function normalizeLang(lang: string | undefined): SiteIdentityLang {
  const raw = (lang ?? "").trim().toLowerCase();
  if (raw.startsWith("es")) return "es";
  if (raw.startsWith("zh")) return "zh";
  if (raw.startsWith("pt")) return "pt";
  return "en";
}

const PUB_DATE_LABELS: Record<SiteIdentityLang, string> = {
  es: "Publicado (según el sitio)",
  en: "Published (self-declared by site)",
  zh: "发布时间（站点自声明）",
  pt: "Publicado (autodeclarado pelo site)",
};

/**
 * Rótulo honesto para `pubDate` cuando `ENABLE_PROVENANCE_BADGE=true`.
 * Aclara que la fecha la declara el propio sitio (sin sello temporal externo).
 */
export function formatSelfDeclaredPubDateLabel(lang?: string): string {
  return PUB_DATE_LABELS[normalizeLang(lang)];
}

const TEXT: Record<SiteIdentityLang, {
  publishedTag: string;
  publishedTitle: string;
  publishedBody: string;
  verifiedTag: string;
  verifiedTitle: (date: string) => string;
  verifiedBody: (date: string) => string;
  revokedTag: string;
  revokedTitle: string;
  revokedBody: string;
  howToVerify: string;
  didDocument: string;
}> = {
  es: {
    publishedTag: "Solo declarada",
    publishedTitle: "Este sitio publica una identidad",
    publishedBody:
      "El documento DID está publicado en /.well-known/did.json. La resolución DNS _apw todavía no ha sido comprobada en este build: esto es una declaración del sitio, no una verificación.",
    verifiedTag: "Comprobada",
    verifiedTitle: (date) => `Identidad del dominio comprobada el ${date}`,
    verifiedBody: (date) =>
      `DNS _apw y clave coincidente comprobados el ${date}. Puedes reverificarlo de forma independiente con el documento DID público.`,
    revokedTag: "Revocada",
    revokedTitle: "Identidad revocada",
    revokedBody:
      "El documento DID de este sitio declara revoked: true. No se muestra ninguna marca positiva de confianza.",
    howToVerify: "Cómo comprobarlo",
    didDocument: "Documento técnico (/.well-known/did.json)",
  },
  en: {
    publishedTag: "Declared only",
    publishedTitle: "This site publishes an identity",
    publishedBody:
      "The DID document is published at /.well-known/did.json. DNS _apw resolution has not been checked in this build yet: this is a site declaration, not a verification.",
    verifiedTag: "Verified",
    verifiedTitle: (date) => `Domain identity verified on ${date}`,
    verifiedBody: (date) =>
      `DNS _apw and matching key verified on ${date}. You can re-verify it independently against the public DID document.`,
    revokedTag: "Revoked",
    revokedTitle: "Identity revoked",
    revokedBody:
      "This site's DID document declares revoked: true. No positive trust mark is shown.",
    howToVerify: "How to verify",
    didDocument: "Technical DID document (/.well-known/did.json)",
  },
  zh: {
    publishedTag: "仅声明",
    publishedTitle: "本站发布了一个身份",
    publishedBody:
      "DID 文档已发布在 /.well-known/did.json。本次构建尚未检查 DNS _apw 解析：这是站点声明，而非验证。",
    verifiedTag: "已验证",
    verifiedTitle: (date) => `域名身份已于 ${date} 验证`,
    verifiedBody: (date) =>
      `DNS _apw 与匹配密钥已于 ${date} 验证。您可以对照公开的 DID 文档独立复核。`,
    revokedTag: "已撤销",
    revokedTitle: "身份已撤销",
    revokedBody: "本站的 DID 文档声明 revoked: true。不展示任何正面信任标记。",
    howToVerify: "如何验证",
    didDocument: "技术文档 (/.well-known/did.json)",
  },
  pt: {
    publishedTag: "Declarada",
    publishedTitle: "Este site publica uma identidade",
    publishedBody:
      "O documento DID está publicado em /.well-known/did.json. A resolução DNS _apw ainda não foi verificada neste build: isso é uma declaração do site, não uma verificação.",
    verifiedTag: "Verificada",
    verifiedTitle: (date) => `Identidade do domínio verificada em ${date}`,
    verifiedBody: (date) =>
      `DNS _apw e chave correspondente verificados em ${date}. Você pode reverificar de forma independente com o documento DID público.`,
    revokedTag: "Revogada",
    revokedTitle: "Identidade revogada",
    revokedBody:
      "O documento DID deste site declara revoked: true. Nenhuma marca positiva de confiança é exibida.",
    howToVerify: "Como verificar",
    didDocument: "Documento técnico (/.well-known/did.json)",
  },
};

function formatVerifiedDate(iso: string, lang: SiteIdentityLang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const locale = lang === "es" ? "es-CL" : lang === "pt" ? "pt-BR" : lang === "zh" ? "zh-CN" : "en-US";
  try {
    return date.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
  } catch {
    return iso.slice(0, 10);
  }
}

/**
 * Resuelve el badge de identidad del sitio. Devuelve null cuando no debe
 * renderizarse nada (badge apagado, sin DID válido o sin did.json publicado).
 */
export function resolveSiteIdentityBadge(
  input: SiteIdentityBadgeInput,
  opts: { lang?: string; base?: string; howToVerifyHref?: string } = {}
): SiteIdentityBadge | null {
  if (!input.enabled) return null;
  if (!input.did || !isValidSiteDid(input.did)) return null;
  if (!input.didDocumentPresent) return null;

  const lang = normalizeLang(opts.lang);
  const t = TEXT[lang];
  const base = opts.base ?? "/";
  const baseNoSlash = base.replace(/\/+$/, "");
  const didDocumentHref = `${baseNoSlash}/.well-known/did.json`;
  const defaultVerifyPath = lang === "es" ? "/como-comprobarlo/" : "/verify-identity/";
  const howToVerifyHref = opts.howToVerifyHref ?? `${baseNoSlash}${defaultVerifyPath}`;

  if (input.status === "revoked") {
    return {
      state: "revoked",
      statusTag: t.revokedTag,
      title: t.revokedTitle,
      body: t.revokedBody,
      did: input.did,
      verifiedAt: null,
      didDocumentHref,
      didDocumentLabel: t.didDocument,
      howToVerifyHref,
      howToVerifyLabel: t.howToVerify,
    };
  }

  if (input.status === "verified" && input.verifiedAt) {
    const date = formatVerifiedDate(input.verifiedAt, lang);
    return {
      state: "verified",
      statusTag: t.verifiedTag,
      title: t.verifiedTitle(date),
      body: t.verifiedBody(date),
      did: input.did,
      verifiedAt: input.verifiedAt,
      didDocumentHref,
      didDocumentLabel: t.didDocument,
      howToVerifyHref,
      howToVerifyLabel: t.howToVerify,
    };
  }

  // "verified" sin fecha válida degrada honestamente a "published".
  return {
    state: "published",
    statusTag: t.publishedTag,
    title: t.publishedTitle,
    body: t.publishedBody,
    did: input.did,
    verifiedAt: null,
    didDocumentHref,
    didDocumentLabel: t.didDocument,
    howToVerifyHref,
    howToVerifyLabel: t.howToVerify,
  };
}
