// functions/admin/api/index/sync-peers.js
//
// POST /admin/api/index/sync-peers -- baja el /.well-known/apw-index.json
// de cada par configurado (o de los indicados en el body) y usa sus
// entradas como descubrimiento: por cada (sujeto, testigos) del par corre
// el MISMO pipeline fail-closed de /admin/api/index/sync (cadena del
// testigo -> statements anclados -> firma -> jti), re-verificando todo
// localmente. Un par malicioso solo puede lograr que este nodo verifique
// cadenas reales; nunca inyecta observaciones sin verificar.
//
// Body (opcional): { peers?: ["<hostname>", ...] }  (default: todos)
//
// Seguridad: sesion + rol admin (mismo patron que /admin/api/index/sync).
// Sin step-up: todo lo que baja y verifica es publico (apw-index.json de
// pares + TXT/.well-known de terceros); el endpoint solo decide QUE nodos
// escucha este nodo.

import { createWitnessIndexStore, createSiteIdentityStore } from "@portaless/trust-storage-adapters";
import { resolveApwHistory } from "@verared/apw/did-apw";
import { createBoundedPublicFetch } from "../../../_shared/public-egress.js";
import { syncIndexPeers } from "@verared/apw/did-apw";
import { UnsafeUrlError, assertSafeHttpsUrl } from "../../../_shared/url-guard.js";
import {
  DEFAULT_PEERS_PER_RUN,
  MAX_FEED_BYTES,
  MAX_ITEMS_PER_PEER,
  MAX_PEERS_PER_RUN,
  PEER_TIMEOUT_MS,
  SYNC_DEADLINE_MS,
  buildPagination,
  clampInt,
} from "../../../../src/lib/federation-caps.ts";

const SITE_ID = "default";
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_PEER_PAGE = 10_000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function normalizeDomain(value) {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/[.]$/, "") : "";
}

async function fetchText(url, fetchImpl) {
  try {
    const res = await fetchImpl(url);
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > MAX_FEED_BYTES) return null;
    return text;
  } catch {
    return null;
  }
}

function resolveHistory(domain, fetchImpl) {
  return resolveApwHistory(domain, fetchImpl, { includeEntries: true, includeKeys: true, maxPages: 10 });
}

export async function onRequestPost(context) {
  const { env, request } = context;
  const user = context.data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (user.role !== "admin") {
    return json({ error: "forbidden", message: `El rol '${user.role}' no tiene permiso de escritura. Se requiere rol 'admin'.` }, 403);
  }

  let body = {};
  const hasBody = request.headers.get("content-type")?.includes("application/json");
  if (hasBody) {
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_json_body" }, 400);
    }
  }

  let peers;
  if (body?.peers !== undefined) {
    if (!Array.isArray(body.peers) || body.peers.length === 0 || body.peers.length > MAX_PEERS_PER_RUN) {
      return json(
        { error: "invalid_peers", message: `peers debe ser un array de 1..${MAX_PEERS_PER_RUN} hostnames.` },
        400
      );
    }
    peers = [...new Set(body.peers.map(normalizeDomain))];
    for (const p of peers) {
      if (!DOMAIN_RE.test(p)) {
        return json({ error: "invalid_peers", message: `'${p}' no es un hostname valido de par.` }, 400);
      }
    }
  }

  const store = await createWitnessIndexStore(env);
  const identityStore = await createSiteIdentityStore(env);
  const identity = await identityStore.get(SITE_ID);
  const ownDomain = identity?.did?.startsWith("did:apw:") ? identity.did.slice("did:apw:".length) : undefined;

  // v0.12.0: caps y paginacion estrictos. Un nodo con muchos pares no puede
  // agotar memoria ni egress en un solo POST: se sincroniza una pagina de como
  // mucho MAX_PEERS_PER_RUN y el llamador avanza con `nextCursor`. La
  // validacion anti-SSRF de cada peer ocurre ANTES de tocar la red.
  let candidates = peers;
  if (!candidates) {
    const configured = await store.listPeers(SITE_ID);
    candidates = configured.map((record) => normalizeDomain(record?.peerDomain)).filter(Boolean);
  }

  const safePeers = [];
  const rejected = [];
  for (const candidate of candidates) {
    try {
      assertSafeHttpsUrl(`https://${candidate}/.well-known/apw-index.json`);
      safePeers.push(candidate);
    } catch (error) {
      rejected.push({ peer: candidate, reason: error instanceof UnsafeUrlError ? error.reason : "invalid_peer" });
    }
  }

  const page = clampInt(body?.page, { min: 1, max: MAX_PEER_PAGE, fallback: 1 });
  const limit = clampInt(body?.limit, { min: 1, max: MAX_PEERS_PER_RUN, fallback: DEFAULT_PEERS_PER_RUN });
  const totalPeers = safePeers.length;
  const start = (page - 1) * limit;
  const slice = safePeers.slice(start, start + limit);
  const pagination = buildPagination(page, limit, totalPeers, (nextPage) => `page=${nextPage}&limit=${limit}`);

  const fetchImpl = createBoundedPublicFetch(env, {
    timeoutMs: PEER_TIMEOUT_MS,
    maxRequests: Math.max(1, slice.length * MAX_ITEMS_PER_PEER),
    deadlineMs: SYNC_DEADLINE_MS,
    maxBytes: MAX_FEED_BYTES,
  });

  const result = slice.length
    ? await syncIndexPeers(
        {
          fetchText: (url) => fetchText(url, fetchImpl),
          resolveHistory: (domain) => resolveHistory(domain, fetchImpl),
        },
        store,
        { siteId: SITE_ID, peers: slice, ownDomain, maxSubjectsPerPeer: MAX_ITEMS_PER_PEER }
      )
    : { peers: [], subjectsSynced: 0 };

  const synced = result.peers.filter((report) => report.outcome === "ok").length;
  const failed = result.peers.length - synced;

  return json({
    ...result,
    // Metricas explicitas de lo que se hizo y de lo que quedo fuera del ciclo,
    // para que nada se trunque en silencio.
    synced,
    failed,
    capped: totalPeers > limit,
    skipped: totalPeers - slice.length,
    rejected,
    caps: {
      maxPeersPerRun: MAX_PEERS_PER_RUN,
      maxItemsPerPeer: MAX_ITEMS_PER_PEER,
      maxFeedBytes: MAX_FEED_BYTES,
      peerTimeoutMs: PEER_TIMEOUT_MS,
    },
    pagination,
    nextCursor: pagination.nextPage,
  });
}
