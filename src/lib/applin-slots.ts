/**
 * Generic fail-closed public slot loader for third-party Applins (`portaless-ui/v1`).
 *
 * Core stays minimal: it has zero knowledge of any specific Applin (badges, forms,
 * offers, etc.). It reads optional pre-approved slot snapshots (Mode $0 static
 * config `src/config/applin-slots.json` or `PORTALESS_APPLIN_SLOTS_JSON`, or
 * SSR/runtime entries passed by the host), validates EVERY entry fail-closed
 * against `validateUiSurface()` from `@portaless/plugin-sdk/ui`, enforces that
 * `surface === "slot"` and `slot === slotId`, and discards anything invalid.
 *
 * When zero Applins are assigned to a slot, this returns `[]` and zero DOM
 * nodes are emitted.
 */

import {
  UI_SLOT_IDS,
  validateUiSurface,
  type UiLocale,
  type UiSlotId,
  type UiSurface,
} from "@portaless/plugin-sdk/ui";

export interface ApplinSlotBinding {
  /** Optional list of post/page slugs this surface applies to. Omit for all. */
  targetSlugs?: string[];
  ui: UiSurface;
}

export interface ApplinSlotsConfig {
  slots?: Partial<Record<UiSlotId, unknown[]>>;
  surfaces?: unknown[];
}

export interface GetPublicSlotOptions {
  /** Current post/page slug when rendering post.meta or post.footer. */
  slug?: string | null;
  /** Optional explicit raw config/surfaces (SSR/Node Mode or tests). */
  source?: unknown;
  /** Optional environment map (defaults to process.env). */
  env?: Record<string, string | undefined>;
  /** Optional eager module glob override (for tests). */
  configModules?: Record<string, unknown>;
}

const MAX_SURFACES_PER_SLOT = 4;

const SLOT_CONFIG_MODULES = import.meta.glob<{ default?: unknown }>(
  "../config/applin-slots.json",
  { eager: true }
);

export function normalizeUiLocale(lang: string | undefined): UiLocale {
  const raw = (lang ?? "").trim().toLowerCase();
  if (raw.startsWith("es")) return "es";
  if (raw.startsWith("zh")) return "zh";
  if (raw.startsWith("pt")) return "pt";
  return "en";
}

function isValidSlotId(slotId: string): slotId is UiSlotId {
  return (UI_SLOT_IDS as readonly string[]).includes(slotId);
}

function extractCandidates(rawSource: unknown, slotId: UiSlotId): unknown[] {
  if (!rawSource || typeof rawSource !== "object") return [];
  if (Array.isArray(rawSource)) return rawSource;
  const obj = rawSource as Record<string, unknown>;
  const collected: unknown[] = [];
  if (obj.slots && typeof obj.slots === "object" && !Array.isArray(obj.slots)) {
    const slotList = (obj.slots as Record<string, unknown>)[slotId];
    if (Array.isArray(slotList)) collected.push(...slotList);
  }
  if (Array.isArray(obj.surfaces)) {
    collected.push(...obj.surfaces);
  }
  return collected;
}

function matchesSlug(targetSlugs: unknown, currentSlug: string | null | undefined): boolean {
  if (targetSlugs === undefined) return true;
  if (!Array.isArray(targetSlugs) || targetSlugs.length === 0) return false;
  if (typeof currentSlug !== "string" || currentSlug.trim().length === 0) return false;
  return targetSlugs.some(
    (entry) => typeof entry === "string" && entry.trim() === currentSlug.trim()
  );
}

function loadStaticSlotConfig(modules: Record<string, unknown>): unknown {
  const entry = Object.values(modules)[0];
  if (!entry || typeof entry !== "object") return null;
  return "default" in entry ? (entry as { default?: unknown }).default : entry;
}

/**
 * Resolves validated `portaless-ui/v1` surfaces bound to a public slot.
 * Fail-closed: malformed JSON, invalid surfaces, admin surfaces, or surfaces
 * targeting a different slot are silently dropped (never leak raw plugin
 * errors onto public HTML).
 */
export function getPublicSlotSurfaces(
  slotId: UiSlotId,
  options: GetPublicSlotOptions = {}
): UiSurface[] {
  if (!isValidSlotId(slotId)) return [];

  const env = options.env ?? (typeof process !== "undefined" ? process.env : {});
  let rawSource: unknown = options.source ?? null;

  if (!rawSource && typeof env.PORTALESS_APPLIN_SLOTS_JSON === "string" && env.PORTALESS_APPLIN_SLOTS_JSON.trim()) {
    try {
      rawSource = JSON.parse(env.PORTALESS_APPLIN_SLOTS_JSON);
    } catch {
      rawSource = null;
    }
  }

  if (!rawSource) {
    rawSource = loadStaticSlotConfig(options.configModules ?? SLOT_CONFIG_MODULES);
  }

  const candidates = extractCandidates(rawSource, slotId);
  if (candidates.length === 0) return [];

  const accepted: UiSurface[] = [];
  for (const item of candidates) {
    if (accepted.length >= MAX_SURFACES_PER_SLOT) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;

    const record = item as Record<string, unknown>;
    const hasEnvelope = "ui" in record;
    if (hasEnvelope && !matchesSlug(record.targetSlugs, options.slug)) {
      continue;
    }
    const candidateSurface = hasEnvelope ? record.ui : item;
    const validation = validateUiSurface(candidateSurface);
    if (!validation.valid) continue;

    const surface = candidateSurface as UiSurface;
    if (surface.surface !== "slot" || surface.slot !== slotId) continue;

    accepted.push(surface);
  }

  return accepted;
}
