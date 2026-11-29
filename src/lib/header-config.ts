import type { HeaderPrimaryAction } from "./atomic-responsive-icons";

/**
 * Configuracion editable del header publico y del buscador de /explore/.
 * Vive en un JSON versionado (src/config/header.json): funciona igual en GitHub
 * Pages estatico (se edita por commit directo) y en nodos D1/SQLite, sin
 * migraciones de esquema.
 */
export interface HeaderConfig {
  siteTitle: string;
  headerPrimaryAction: HeaderPrimaryAction;
  exploreSearchEnabled: boolean;
  exploreSearchPlaceholderName: string;
}

export const DEFAULT_HEADER_CONFIG: HeaderConfig = {
  siteTitle: "Portaless",
  headerPrimaryAction: "theme",
  exploreSearchEnabled: true,
  exploreSearchPlaceholderName: "",
};

const ACTIONS: readonly HeaderPrimaryAction[] = ["theme", "share", "language", "none"];

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Fail-closed: cualquier valor invalido cae al default, nunca se propaga. */
export function normalizeHeaderConfig(input: unknown): HeaderConfig {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const action = ACTIONS.includes(raw.headerPrimaryAction as HeaderPrimaryAction)
    ? (raw.headerPrimaryAction as HeaderPrimaryAction)
    : DEFAULT_HEADER_CONFIG.headerPrimaryAction;
  return {
    siteTitle: cleanText(raw.siteTitle, 60) || DEFAULT_HEADER_CONFIG.siteTitle,
    headerPrimaryAction: action,
    exploreSearchEnabled: raw.exploreSearchEnabled === false ? false : true,
    exploreSearchPlaceholderName: cleanText(raw.exploreSearchPlaceholderName, 60),
  };
}
