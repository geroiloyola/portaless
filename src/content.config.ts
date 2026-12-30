import { isAbsolute } from "node:path";
import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";
import { docsLoader } from "./lib/docs-loader.mjs";
import { getSiteProfileConfig } from "./lib/site-profile.mjs";
import { AGENT_RUNTIME_RE } from "./lib/provenance-policy-core.mjs";

const siteProfile = getSiteProfileConfig(process.env);
const postsBase = isAbsolute(siteProfile.postsDir)
  ? siteProfile.postsDir
  : `./${siteProfile.postsDir}`;

const posts = defineCollection({
  loader: glob({ pattern: "**/[^_]*.{md,mdx}", base: postsBase }),
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    lang: z.string().optional(),
    // v0.10.0 (E1): vinculo entre traducciones de la misma publicacion.
    // translationKey compartido por todas las versiones y/o mapa explicito
    // lang -> slug de la traduccion. Opcionales y retrocompatibles.
    translationKey: z.string().min(1).max(200).optional(),
    translations: z.record(z.string().min(1).max(64), z.string().min(1).max(200)).optional(),
    pubDate: z.date(),
    publishAt: z.coerce.date().optional(),
    draft: z.boolean().default(false),
    private: z.boolean().default(false),
    // M-20A: control de acceso (paywall fail-closed). "public" (default) exposes
    // the full body everywhere; "members"/"paid" expose ONLY title, description,
    // teaser and access metadata on every public surface (feeds, search index,
    // publications.json, .md, static HTML, Dual-Repo projection).
    access: z.enum(["public", "members", "paid"]).default("public"),
    offerSlug: z.string().optional(),
    teaser: z.string().max(600).optional(),
    flairs: z.array(z.string()).optional(),
    flair: z.string().optional(),
    tags: z.array(z.string()).optional(),
    repostOf: z
      .object({
        kind: z.enum(["repost", "quote", "reply", "reaction"]),
        url: z.string().url(),
        title: z.string().optional(),
        author: z.string().optional(),
        origin: z.string().optional(),
        excerpt: z.string().optional(),
        did: z.string().optional(),
      })
      .optional(),
    // v21/v0.7.5/v0.7.6: provenance declarada (que llave firmo cada cambio). Opcional para
    // que los posts existentes sin el campo sigan validos (GitHub Pages).
    provenance: z
      .object({
        type: z.enum(["manual", "auto", "revisada", "mixed", "organizacion", "comunidad"]),
        publisher: z.string().optional(),
        dids: z.array(z.string()).default([]),
        agentName: z.string().optional(),
        agentRuntime: z.string().max(512).regex(AGENT_RUNTIME_RE).optional(),
        tool: z.string().optional(),
        via: z.string().optional(),
        agents: z
          .array(
            z.object({
              provider: z.string(),
              model: z.string(),
              role: z.enum(["assisted", "autonomous"]),
              tool: z.string().optional(),
            })
          )
          .optional(),
        svri: z
          .enum(["confiable", "seguro", "pendiente", "verificar", "bajo"])
          .optional(),
        generatedAt: z.string().datetime().optional(),
        display: z.boolean().optional(),
        reviewedBy: z.string().optional(),
        // v0.10.0 (E2): origen declarado del contenido importado
        // (p. ej. "import:wordpress" / "import:ghost" via portaless import).
        source: z.string().max(200).optional(),
        head: z.string().optional(),
      })
      .optional(),
    // v22: certificacion comunitaria (eje ortogonal). Opcional: en sitios
    // estaticos puros (GitHub Pages) se lee de aqui; con nodo (functions/)
    // se calcula en vivo desde la DB y esto solo es metadata de respaldo.
    certification: z
      .object({
        certified: z.boolean().default(false),
        scoreOutOf10: z.number().min(0).max(10).optional(),
        distinctIssuers: z.number().int().min(0).default(0),
      })
      .optional(),
    // v0.7.0: APWC 1.0 (Air Portaless Websites Code) + linaje versionado v1 -> v2.
    // Opcional para retrocompatibilidad con publicaciones existentes.
    apwc: z
      .object({
        code: z.string().length(21),
        subjectDid: z.string().min(8),
        version: z.number().int().min(1).max(3363),
        parentApwc: z.string().length(21).optional(),
        previousHash: z.string().optional(),
        contentHash: z.string().min(8),
      })
      .optional(),
  }),
});

// Docs: solo se cargan y publican en el perfil demo (D8/PR-B2). En starter,
// la coleccion queda vacia para no publicar documentacion de producto en un
// sitio limpio.
const docs = defineCollection({
  loader: siteProfile.features.docs
    ? docsLoader({ base: process.env.PORTALESS_BASE_PATH || "/" })
    : { name: "portaless-docs-disabled", load: async () => {} },
  schema: z.object({ title: z.string().optional(), description: z.string().optional() }),
});

export const collections = { posts, docs };
