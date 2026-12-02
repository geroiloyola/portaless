// Public provenance history (v21): GET /blog/:slug/history
// Línea de tiempo tipo Wikipedia de los eventos firmados (provenance_events)
// de una publicación del nodo. Fail-closed: 404 si el slug no existe, es
// draft, privado o está programado a futuro. Sin DB (estático puro) -> next().
// Todo el HTML se escapa (sin innerHTML, sin inline JS/CSS — CSP A-07).

import { createPublicationsStore } from "../../_shared/publications-store.js";
import { createProvenanceStore } from "../../_shared/provenance-store.js";
import { escapeHtml, isPublicationLive, PUBLICATION_SLUG_RE } from "../../_shared/publications.js";
import { withSecurityHeaders } from "../../_shared/security-headers.js";
import { publicOriginFromEnv } from "../../_shared/public-origin.js";
import { renderPublicHeaderHtml } from "../../../src/lib/public-shell.ts";
import { deriveProvenanceState, shortenDid, verifyProvenanceChain } from "../../../src/lib/provenance-core.mjs";
import { computeCertificationForTarget } from "../../_shared/certification-runtime.js";

const ACTION_LABELS = {
  es: { create: "Creación", edit: "Edición", approve: "Aprobación", publish: "Publicación", vote: "Voto" },
  en: { create: "Created", edit: "Edited", approve: "Approved", publish: "Published", vote: "Vote" },
};

function notFound() {
  return withSecurityHeaders(
    new Response("Not Found", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    })
  );
}

function renderHistoryHtml({ pub, events, actors, chain, certification, request, env }) {
  const lang = pub.lang === "en" ? "en" : "es";
  const labels = ACTION_LABELS[lang];
  const origin = publicOriginFromEnv(env, request) || new URL(request.url).origin;
  const canonicalUrl = `${origin}/blog/${encodeURIComponent(pub.slug)}/history`;
  const apiUrl = `/api/provenance?target=${encodeURIComponent(`publication:${pub.slug}`)}`;
  const state = deriveProvenanceState(events);
  const actorByDid = new Map(actors.map((a) => [a.did, a]));

  const title = escapeHtml(pub.title);
  const backLabel = lang === "en" ? "← Back to post" : "← Volver al post";
  const heading = lang === "en" ? "Declared provenance history" : "Historial de provenance declarada";
  const subtitle =
    lang === "en"
      ? "Every change signed by a key (Ed25519, did:key). Verifiable offline — this is declared provenance, not an AI detector or a truth guarantee."
      : "Cada cambio firmado por una llave (Ed25519, did:key). Verificable offline: esto es provenance declarada, no un detector de IA ni una garantía de veracidad.";
  const chainOkLabel = lang === "en" ? "Chain verified" : "Cadena verificada";
  const chainBadLabel = lang === "en" ? "Chain BROKEN" : "Cadena ROTA";
  const jsonLabel = lang === "en" ? "JSON (offline verification)" : "JSON (verificación offline)";
  const stateLabel = lang === "en" ? "Current state" : "Estado actual";

  const items = events
    .map((ev) => {
      const actor = actorByDid.get(ev.actor_did);
      const name = escapeHtml(actor?.displayName || ev.actor_did);
      const didShort = escapeHtml(shortenDid(ev.actor_did));
      const action = escapeHtml(labels[ev.action] ?? ev.action);
      const when = escapeHtml(ev.created_at);
      const meta = ev.metadata?.model || ev.metadata?.agentKeyId ? ` <span class="badge">${escapeHtml(String(ev.metadata.model ?? ev.metadata.agentKeyId))}</span>` : "";
      const execution = [ev.metadata?.agentRuntime, ev.metadata?.generatedAt].filter(Boolean).map((value) => `<p class="prov-execution"><code>${escapeHtml(value)}</code></p>`).join("");
      return `<li class="prov-event">
  <p class="prov-event-meta"><span class="badge">${action}</span> <strong>${name}</strong> <span class="badge" title="${escapeHtml(ev.actor_did)}">${didShort}</span>${meta}</p>
  <p class="prov-event-time"><time datetime="${when}">${when}</time> · <code>${escapeHtml(ev.event_hash.slice(0, 16))}…</code></p>
  ${execution}
</li>`;
    })
    .join("\n");

  const attestations = Array.isArray(certification?.attestations) ? certification.attestations : [];
  const attestationItems = attestations.length
    ? `<ol class="prov-timeline prov-attestation-list">${attestations
        .map((a) => {
          const name = escapeHtml(a.displayName || a.iss);
          const didShort = escapeHtml(shortenDid(a.iss));
          const typeBadge = escapeHtml(a.actorType === "agent" ? "agent" : a.actorType);
          const score = escapeHtml(`${Number(a.scoreOutOf10 ?? a.val * 2).toFixed(1)}/10`);
          const weight = escapeHtml(String(a.weight));
          const when = escapeHtml(new Date(Number(a.iat) * 1000).toISOString());
          return `<li class="prov-event prov-attestation">
  <p class="prov-event-meta"><span class="badge">${typeBadge}</span> <strong>${name}</strong> <span class="badge" title="${escapeHtml(a.iss)}">${didShort}</span> <span class="badge">${score}</span> <span class="badge" title="${lang === "en" ? "anti-Sybil weight F4" : "peso anti-Sybil F4"}">w=${weight}</span></p>
  <p class="prov-event-time"><time datetime="${when}">${when}</time></p>
</li>`;
        })
        .join("\n")}</ol>`
    : `<p>${lang === "en" ? "No community attestations yet." : "Aún no hay atestaciones comunitarias."}</p>`;

  const headerHtml = renderPublicHeaderHtml({
    base: "/",
    locale: lang,
    hasPosts: true,
    commerceEnabled: String(env?.ENABLE_COMMERCE || "").toLowerCase() === "true",
    context: null,
  });

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title} — ${escapeHtml(heading)}</title>
<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
<link rel="stylesheet" href="/api/site-skin" />
<link rel="stylesheet" href="/api/core-styles.css" />
<script src="/portaless-theme-init.js"></script>
<script src="/portaless-shell.js" defer></script>
</head>
<body>
${headerHtml}
<main class="container">
  <nav class="pub-breadcrumb" aria-label="Breadcrumb">
    <a href="/blog/${encodeURIComponent(pub.slug)}/">${escapeHtml(backLabel)}</a>
  </nav>
  <article class="pub-history">
    <header class="pub-header">
      <h1>${title}</h1>
      <p class="badge">${escapeHtml(heading)}</p>
      <p class="pub-description">${escapeHtml(subtitle)}</p>
      <p class="pub-provenance">
        <span class="badge">${escapeHtml(stateLabel)}: ${escapeHtml(state.status)}</span>
        <span class="badge">${chain.valid ? chainOkLabel : chainBadLabel}</span>
        <a href="${escapeHtml(apiUrl)}">${escapeHtml(jsonLabel)}</a>
      </p>
    </header>
    <section class="prov-section">
      <h2>${lang === "en" ? "1 · Declared provenance chain" : "1 · Cadena de provenance declarada"}</h2>
      <ol class="prov-timeline">
${items || `<li class="prov-event"><p>${lang === "en" ? "No signed events yet." : "Aún no hay eventos firmados."}</p></li>`}
      </ol>
    </section>
    <section class="prov-section prov-attestations">
      <h2>${lang === "en" ? "2 · Community attestations (veracity)" : "2 · Atestaciones comunitarias (veracidad)"}</h2>
      <p class="pub-description">${lang === "en"
        ? "Each issuer is a distinct DID with its anti-Sybil weight (F4). This is a community review level, verifiable offline — not a truth guarantee."
        : "Cada emisor es un DID distinto con su peso anti-Sybil (F4). Es un nivel de revisión comunitaria, verificable offline — no una garantía de veracidad."}</p>
${attestationItems}
    </section>
  </article>
</main>
</body>
</html>`;
}

export async function onRequestGet(context) {
  const { params, env = {}, request, next } = context;
  const rawSlug = typeof params?.slug === "string" ? params.slug.trim().toLowerCase() : "";
  if (!rawSlug || !PUBLICATION_SLUG_RE.test(rawSlug)) return next();

  let pub = null;
  let store = null;
  try {
    store = await createPublicationsStore(env);
    if (!store) return next();
    pub = await store.getBySlug(rawSlug);
  } catch {
    return next();
  } finally {
    store?.db?.close?.();
  }

  if (!pub || !isPublicationLive(pub)) return notFound();

  const provStore = await createProvenanceStore(env);
  if (!provStore) return next();

  try {
    const events = await provStore.listEvents("publication", rawSlug, { limit: 200, offset: 0 });
    const actors = await provStore.listActorsForEvents(events);
    const chain = await verifyProvenanceChain(events);
    let certification = null;
    try {
      certification = await computeCertificationForTarget(env, "publication", rawSlug);
    } catch {
      certification = null;
    }
    const html = renderHistoryHtml({ pub, events, actors, chain, certification, request, env });
    return withSecurityHeaders(
      new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      })
    );
  } finally {
    provStore.db?.close?.();
  }
}
