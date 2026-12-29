// Hardened anti-SSRF JSON fetcher for remote Applins catalogs (v1.3.0).
//
// Security invariants:
// - HTTPS only (never http:, file:, data:, etc.) via functions/_shared/url-guard.js.
// - Blocks localhost, 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16,
//   169.254.0.0/16, 0.0.0.0, ::1, fc00::/7, fe80::/10, and redirects to any blocked target.
// - Hard body size cap <= 512 KiB (streamed byte counter) and strict 5000 ms timeout.

import { assertSafeHttpsUrl, UnsafeUrlError } from "./url-guard.js";
import { resolveNodeSsrfFetch } from "./node-ssrf-fetch.js";

export const APPLINS_MAX_INDEX_BYTES = 512 * 1024;
export const APPLINS_FETCH_TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;

export class ApplinsFetchError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "ApplinsFetchError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Validates that a remote Applins repository URL is safe to fetch (HTTPS + public host only).
 */
export function validateApplinsRepoUrl(rawUrl) {
  try {
    const safeUrlStr = assertSafeHttpsUrl(rawUrl, { allowInsecure: false });
    const parsed = new URL(typeof safeUrlStr === "string" ? safeUrlStr : String(safeUrlStr));
    if (parsed.protocol !== "https:") {
      throw new ApplinsFetchError("https_required", "Only HTTPS repository URLs are allowed.", 400);
    }
    return parsed.toString();
  } catch (err) {
    if (err instanceof ApplinsFetchError) throw err;
    if (err instanceof UnsafeUrlError) {
      throw new ApplinsFetchError("ssrf_blocked", err.message, 400);
    }
    throw new ApplinsFetchError("invalid_url", "Invalid repository URL.", 400);
  }
}

async function readStreamWithCap(response, maxBytes) {
  const declaredLen = Number(response.headers?.get?.("content-length") ?? "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new ApplinsFetchError(
      "response_too_large",
      `Repository index exceeds the ${Math.round(maxBytes / 1024)} KiB safety limit.`,
      413
    );
  }

  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    const byteLen = new TextEncoder().encode(text).byteLength;
    if (byteLen > maxBytes) {
      throw new ApplinsFetchError(
        "response_too_large",
        `Repository index exceeds the ${Math.round(maxBytes / 1024)} KiB safety limit.`,
        413
      );
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
        throw new ApplinsFetchError(
          "response_too_large",
          `Repository index exceeds the ${Math.round(maxBytes / 1024)} KiB safety limit.`,
          413
        );
      }
      chunks.push(value);
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

/**
 * Fetches and parses a remote Applins index JSON with strict anti-SSRF, redirect validation,
 * 512 KiB size cap, and 5000 ms timeout.
 */
export async function fetchSafeApplinsJson(rawUrl, options = {}) {
  const fetchImpl = await resolveNodeSsrfFetch({
    env: options.env ?? {},
    fetchImpl: options.fetchImpl,
    envKey: "__applinsFetch",
    extraEnvKeys: ["__PORTALESS_DIRECTORY_FETCHER"],
  });
  const maxBytes = options.maxBytes ?? APPLINS_MAX_INDEX_BYTES;
  const timeoutMs = options.timeoutMs ?? APPLINS_FETCH_TIMEOUT_MS;

  let currentUrl = validateApplinsRepoUrl(rawUrl);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res;
    try {
      res = await fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          accept: "application/json",
          "user-agent": "Portaless-Applins/1.3.0",
        },
      });
    } catch (err) {
      clearTimeout(timer);
      if (err && (err.name === "AbortError" || String(err).includes("abort"))) {
        throw new ApplinsFetchError("fetch_timeout", "Repository request timed out (5000 ms).", 504);
      }
      if (err && /^ssrf_/.test(String(err.message ?? ""))) {
        throw new ApplinsFetchError("ssrf_blocked", String(err.message), 400);
      }
      throw new ApplinsFetchError("fetch_failed", "Could not reach remote repository.", 502);
    }
    clearTimeout(timer);

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers?.get?.("location");
      if (!location || hop === MAX_REDIRECTS) {
        throw new ApplinsFetchError("redirect_blocked", "Too many or invalid redirects.", 400);
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new ApplinsFetchError("redirect_blocked", "Invalid redirect target.", 400);
      }
      currentUrl = validateApplinsRepoUrl(nextUrl);
      continue;
    }

    if (!res.ok) {
      throw new ApplinsFetchError(
        "upstream_http_error",
        `Repository returned HTTP ${res.status}.`,
        502
      );
    }

    const rawText = await readStreamWithCap(res, maxBytes);
    try {
      const data = JSON.parse(rawText);
      return { url: currentUrl, data };
    } catch {
      throw new ApplinsFetchError("invalid_json", "Remote repository did not return valid JSON.", 400);
    }
  }

  throw new ApplinsFetchError("redirect_blocked", "Too many redirects.", 400);
}
