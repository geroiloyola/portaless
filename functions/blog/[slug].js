// Public dynamic serving for node-authored Publications: GET /blog/:slug
// - Serves `status = 'published'` rows from `publications` table (D1 / SQLite)
//   inside the Portaless public shell with sanitized Markdown -> HTML.
// - Returns 404 if the row exists with `status = 'draft'` (fail-closed privacy).
// - Delegates via `next()` to static Astro posts (src/content/posts/*.md) and
//   `.md` projections when no DB row exists or DB is unconfigured.

import { createPublicationsStore } from "../_shared/publications-store.js";
import { createPosseSyndicationStore } from "../_shared/posse-store.js";
import { createWebmentionsStore } from "../_shared/webmentions-store.js";
import {
  escapeHtml,
  isPublicationLive,
  PUBLICATION_SLUG_RE,
  renderSafeMarkdown,
} from "../_shared/publications.js";
import { renderProvenanceBadgeHtml, renderCertificationBadgeHtml, renderRepostAttributionHtml } from "../../src/lib/publications.ts";
import { computeCertificationForTarget } from "../_shared/certification-runtime.js";
import { createProvenanceStore } from "../_shared/provenance-store.js";
import { deriveProvenanceState } from "../../src/lib/provenance-core.mjs";
import { withSecurityHeaders } from "../_shared/security-headers.js";
import { publicOriginFromEnv } from "../_shared/public-origin.js";
import { SITE_LANG } from "../../src/lib/site-lang.ts";
import { t } from "../../src/lib/i18n.ts";
import { renderPublicHeaderHtml } from "../../src/lib/public-shell.ts";
import { isProtectedAccess, publicBodyForAccess } from "../../src/lib/post-access.ts";
import { readProvenancePolicy, readPublicationProvenance } from "../_shared/provenance-policy.js";
import { displayProvenance } from "../../src/lib/provenance-policy-core.mjs";
import { readNodeTrust } from "../_shared/node-certificates.js";
import { renderNodeTrustHtml } from "../../src/lib/node-trust-render.ts";

function renderSyndicationHtml(syndications, lang) {
  const synced = (syndications ?? []).filter(
    (s) => s?.status === "synced" && typeof s.remoteUrl === "string" && /^https:\/\//i.test(s.remoteUrl)
  );
  if (synced.length === 0) return "";
  const heading = lang === "en" ? "Also syndicated on" : "También publicado en";
  const links = synced
    .map((s) => {
      const label = s.provider === "atproto" ? "Bluesky" : "Mastodon";
      const atAttr = s.provider === "atproto" && s.remoteUri ? ` data-at-uri="${escapeHtml(s.remoteUri)}"` : "";
      return `<a rel="syndication noopener noreferrer" target="_blank" href="${escapeHtml(s.remoteUrl)}"${atAttr}>${label}</a>`;
    })
    .join(" · ");
  return `<aside class="pub-syndication" aria-label="${escapeHtml(heading)}"><p><strong>${escapeHtml(heading)}:</strong> ${links}</p></aside>`;
}

function mentionTypeLabel(type, lang) {
  if (lang === "en") {
    if (type === "reply") return "Reply";
    if (type === "like") return "Like";
    if (type === "repost") return "Repost";
    return "Mention";
  }
  if (type === "reply") return "Respuesta";
  if (type === "like") return "Me gusta";
  if (type === "repost") return "Compartido";
  return "Mención";
}

function renderWebmentionsHtml(webmentions, lang) {
  const approved = (webmentions ?? []).filter((m) => m?.status === "approved");
  if (approved.length === 0) return "";
  const heading = lang === "en" ? "Mentions & Replies" : "Menciones y respuestas";
  const items = approved
    .map((m) => {
      const typeText = escapeHtml(mentionTypeLabel(m.mentionType, lang));
      const authorText = escapeHtml(m.authorName || m.sourceUrl);
      const sourceHref = escapeHtml(m.sourceUrl);
      const excerptHtml = m.excerpt ? `<p class="wm-item-excerpt">${escapeHtml(m.excerpt)}</p>` : "";
      return `<li class="wm-item"><p class="wm-item-meta"><span class="badge">${typeText}</span> <a rel="ugc nofollow noopener noreferrer" target="_blank" href="${sourceHref}">${authorText}</a></p>${excerptHtml}</li>`;
    })
    .join("");
  return `<section class="pub-webmentions" aria-label="${escapeHtml(heading)}"><h2>${escapeHtml(heading)}</h2><ul class="wm-list">${items}</ul></section>`;
}

function renderPublicationHtml(pub, request, env, syndications = [], webmentions = [], provenanceState = null, certification = null, showProvenance = true, nodeTrust = null) {
  const lang = pub.lang === "en" ? "en" : "es";
  const title = escapeHtml(pub.title);
  const description = escapeHtml(pub.description || "");
  const origin = publicOriginFromEnv(env, request) || new URL(request.url).origin;
  const canonicalUrl = `${origin}/blog/${encodeURIComponent(pub.slug)}/`;
  // M-20A (paywall fail-closed): un post con access !== "public" NUNCA renderiza
  // su cuerpo en la pagina publica del nodo — solo teaser ?? description y una
  // nota editorial con el puntero al catalogo de comercio.
  const access = pub.access ?? "public";
  const protectedPost = isProtectedAccess(access);
  const renderedBody = protectedPost
    ? renderSafeMarkdown(publicBodyForAccess(access, "", pub.teaser, pub.description))
    : renderSafeMarkdown(pub.body);
  const paywallNoteHtml = protectedPost
    ? `<div class="paywall-note" data-access="${escapeHtml(access)}"><p>${escapeHtml(
        access === "paid" ? "Este contenido requiere adquirir el acceso." : "Este contenido requiere una membresía."
      )} Consulta las condiciones y el desbloqueo en el <a href="/.well-known/portaless-commerce.json">catálogo para agentes</a>.</p></div>`
    : "";
  const repostHtml = renderRepostAttributionHtml(pub.repostOf);
  const provenanceHtml = renderProvenanceBadgeHtml(
    provenanceState ?? {
      status: pub.provenance ?? "manual",
      lastActorDid: pub.lastActorDid ?? null,
    },
    { historyHref: `/blog/${encodeURIComponent(pub.slug)}/history`, lang }
  );
  const certificationHtml = renderCertificationBadgeHtml(certification, { lang });
  const syndicationHtml = renderSyndicationHtml(syndications, lang);
  const webmentionsHtml = renderWebmentionsHtml(webmentions, lang);
  const dateLabel = (() => {
    try {
      return new Date(pub.pubDate).toLocaleDateString(lang === "en" ? "en-US" : "es-CL");
    } catch {
      return pub.pubDate;
    }
  })();

  const flairsHtml =
    Array.isArray(pub.flairs) && pub.flairs.length > 0
      ? `<div class="pub-flairs">${pub.flairs
          .map((f) => `<span class="badge">${escapeHtml(f)}</span>`)
          .join(" ")}</div>`
      : "";

  const headerHtml = renderPublicHeaderHtml({
    base: "/",
    locale: lang,
    hasPosts: true,
    commerceEnabled: String(env?.ENABLE_COMMERCE || "").toLowerCase() === "true",
    context: null,
  });

  const breadcrumbLabel = lang === "en" ? "Publications" : "Publicaciones";

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title}</title>
${description ? `<meta name="description" content="${description}" />` : ""}
<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
<link rel="webmention" href="/api/webmention" />
<link rel="stylesheet" href="/api/site-skin" />
<link rel="stylesheet" href="/api/core-styles.css" />
<script src="/portaless-theme-init.js"></script>
<script src="/portaless-shell.js" defer></script>
</head>
<body>
${headerHtml}
<main class="container">
  <nav class="pub-breadcrumb" aria-label="Breadcrumb">
    <a href="/blog/">← ${escapeHtml(breadcrumbLabel)}</a>
  </nav>
  <article class="pub-article h-entry">
    <header class="pub-header">
      <h1 class="p-name">${title}</h1>
      <p class="badge"><time datetime="${escapeHtml(pub.pubDate)}">${escapeHtml(dateLabel)}</time></p>
      ${description ? `<p class="pub-description">${description}</p>` : ""}
      ${flairsHtml}
    </header>
    ${repostHtml}
    ${paywallNoteHtml}
    <div class="pub-body e-content">${renderedBody}</div>
    ${showProvenance ? `<footer class="publication-trust-footer" aria-label="Provenance / Community review">${provenanceHtml}${certificationHtml}</footer>` : ""}
    ${syndicationHtml}
    ${webmentionsHtml}
  </article>
</main>
<footer class="site-footer">
  <div class="container">
    <nav class="footer-eco" aria-label="${escapeHtml(t(SITE_LANG, "footer.ecoAria"))}">
      <a href="/trust/">${escapeHtml(t(SITE_LANG, "footer.trust"))}</a>
      <span class="sep" aria-hidden="true">·</span>
      <a href="/explore/">${escapeHtml(t(SITE_LANG, "footer.explore"))}</a>
      <span class="sep" aria-hidden="true">·</span>
      <a href="https://github.com/geroiloyola/portaless" target="_blank" rel="noopener noreferrer">${escapeHtml(t(SITE_LANG, "footer.poweredBy"))}</a>
    </nav>
    <p class="footer-note">${escapeHtml(t(SITE_LANG, "footer.promise"))}</p>
    ${renderNodeTrustHtml(nodeTrust)}
  </div>
</footer>
</body>
</html>`;
}

export async function onRequestGet(context) {
  const { params, env = {}, request, next } = context;
  const rawSlug = typeof params?.slug === "string" ? params.slug.trim().toLowerCase() : "";
  if (!rawSlug || rawSlug.endsWith(".md") || !PUBLICATION_SLUG_RE.test(rawSlug)) {
    return next();
  }

  let pub = null;
  let syndications = [];
  let webmentions = [];
  let provenanceState = null;
  let showProvenance = false;
  let certification = null;
  let store = null;
  let posseStore = null;
  let wmStore = null;
  let provStore = null;
  try {
    store = await createPublicationsStore(env);
    if (!store) return next();
    pub = await store.getBySlug(rawSlug);
    if (pub && isPublicationLive(pub)) {
      showProvenance = displayProvenance(await readProvenancePolicy(env), await readPublicationProvenance(env, rawSlug));
      try {
        posseStore = await createPosseSyndicationStore(env);
        if (posseStore) syndications = await posseStore.listBySlug(rawSlug);
      } catch {
        syndications = [];
      }
      try {
        wmStore = await createWebmentionsStore(env);
        if (wmStore) webmentions = await wmStore.listApprovedByTargetKey(`/blog/${rawSlug}/`);
      } catch {
        webmentions = [];
      }
      try {
        provStore = await createProvenanceStore(env);
        if (provStore) {
          const events = await provStore.listEvents("publication", rawSlug, { limit: 200, offset: 0 });
          if (events.length > 0) provenanceState = deriveProvenanceState(events);
        }
      } catch {
        provenanceState = null;
      }
      try {
        certification = await computeCertificationForTarget(env, "publication", rawSlug);
      } catch {
        certification = null;
      }
    }
  } catch {
    return next();
  } finally {
    store?.db?.close?.();
    posseStore?.db?.close?.();
    wmStore?.db?.close?.();
    provStore?.db?.close?.();
  }

  if (!pub) return next();

  if (!isPublicationLive(pub)) {
    return withSecurityHeaders(
      new Response("Not Found", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      })
    );
  }

  const html = renderPublicationHtml(pub, request, env, syndications, webmentions, provenanceState, certification, showProvenance, await readNodeTrust(env));
  return withSecurityHeaders(
    new Response(html, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    })
  );
}
