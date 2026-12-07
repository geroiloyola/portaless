import { describe, expect, it } from "vitest";
import {
  ADMIN_I18N,
  ADMIN_LANG_STORAGE_KEY,
  adminLangButtonLabel,
  adminT,
  readAdminLang,
  resolveAdminLang,
  writeAdminLang,
} from "../../src/lib/admin/admin-i18n";
import { ADMIN_NAV_ITEMS } from "../../src/lib/admin/nav-registry";

function memStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
}

describe("admin-i18n", () => {
  it("has identical EN/ES/ZH/PT key sets and no empty values", () => {
    const enKeys = Object.keys(ADMIN_I18N.en).sort();
    for (const lang of ["en", "es", "zh", "pt"] as const) {
      expect(Object.keys(ADMIN_I18N[lang]).sort(), `${lang} parity`).toEqual(enKeys);
      for (const [k, v] of Object.entries(ADMIN_I18N[lang])) expect(v, `${lang}:${k}`).toBeTruthy();
    }
  });

  it("covers every nav item", () => {
    for (const item of ADMIN_NAV_ITEMS) {
      expect(ADMIN_I18N.en, item.id).toHaveProperty(`nav.${item.id}`);
      expect(ADMIN_I18N.es, item.id).toHaveProperty(`nav.${item.id}`);
    }
  });

  it("resolves and persists language (default en)", () => {
    expect(resolveAdminLang(undefined)).toBe("en");
    expect(resolveAdminLang("fr")).toBe("en");
    expect(resolveAdminLang("es")).toBe("es");
    expect(resolveAdminLang("zh-CN")).toBe("zh");
    expect(resolveAdminLang("pt-BR")).toBe("pt");
    const s = memStorage();
    expect(readAdminLang(s)).toBe("en");
    writeAdminLang(s, "es");
    expect(s.getItem(ADMIN_LANG_STORAGE_KEY)).toBe("es");
    expect(readAdminLang(s)).toBe("es");
    expect(ADMIN_LANG_STORAGE_KEY).toBe("portaless_admin_lang");
  });

  it("renders button labels and exact empty copy", () => {
    expect(adminLangButtonLabel("es")).toBe("Idioma: Español ▴");
    expect(adminLangButtonLabel("en")).toBe("Language: English ▴");
    expect(adminT("es", "empty.scheduled")).toBe("No tienes publicaciones programadas para hoy.");
    expect(adminT("en", "empty.scheduled")).toBe("You have no publications scheduled for today.");
    expect(adminT("es", "search.placeholder")).toBe(
      "Buscar tus publicaciones o páginas por título, DID, agentes o código APWC"
    );
    expect(adminT("en", "search.placeholder")).toBe(
      "Search your publications or pages by title, DID, agents or APWC"
    );
    expect(adminT("es", "desk.community.staticNotice")).toBe("Métricas en vivo disponibles en Modo Nodo");
    expect(adminT("en", "desk.community.staticNotice")).toBe("Live metrics available in Node mode");
    expect(adminT("en", "nope")).toBe("nope");
  });
});

import {
  ADMIN_UI_DICTIONARY,
  ADMIN_UI_LANGS,
  ADMIN_UI_LANG_STORAGE_KEY,
  detectBrowserAdminLang,
  readAdminUiLang,
  resolveAdminUiLang,
  tAdmin,
  writeAdminUiLang,
} from "../../src/lib/admin/i18n";
import { CONFIG_ERROR_GUIDANCE } from "../../functions/_shared/config-errors.js";
import { extractAdminError } from "../../src/lib/admin/error-format";

describe("v1.1.0 native 4-language /admin/ i18n (en, es, zh, pt)", () => {
  it("has 100% key parity across en, es, zh, and pt with zero empty values", () => {
    const enKeys = Object.keys(ADMIN_UI_DICTIONARY.en).sort();
    expect(enKeys.length).toBeGreaterThan(40);
    for (const lang of ADMIN_UI_LANGS) {
      expect(Object.keys(ADMIN_UI_DICTIONARY[lang]).sort(), `${lang} key parity`).toEqual(enKeys);
      for (const [k, v] of Object.entries(ADMIN_UI_DICTIONARY[lang])) {
        expect(v.trim().length, `${lang}:${k}`).toBeGreaterThan(0);
      }
    }
  });

  it("detects navigator.language and falls back safely to en", () => {
    expect(detectBrowserAdminLang("es-AR")).toBe("es");
    expect(detectBrowserAdminLang("zh-CN")).toBe("zh");
    expect(detectBrowserAdminLang("pt-BR")).toBe("pt");
    expect(detectBrowserAdminLang("en-US")).toBe("en");
    expect(detectBrowserAdminLang("fr-FR")).toBe("en");
    expect(detectBrowserAdminLang(undefined)).toBe("en");
    expect(resolveAdminUiLang("unknown")).toBe("en");
  });

  it("persists selection under portaless_admin_lang and defaults to en when empty", () => {
    const s = memStorage();
    expect(ADMIN_UI_LANG_STORAGE_KEY).toBe("portaless_admin_lang");
    expect(readAdminUiLang(s, "en-US")).toBe("en");
    expect(readAdminUiLang(s, "zh-Hans")).toBe("zh");
    writeAdminUiLang("pt", s);
    expect(s.getItem(ADMIN_UI_LANG_STORAGE_KEY)).toBe("pt");
    expect(readAdminUiLang(s, "en-US")).toBe("pt");
  });

  it("translates all backend config error codes and network failures across all 4 languages", () => {
    for (const code of Object.keys(CONFIG_ERROR_GUIDANCE)) {
      for (const lang of ADMIN_UI_LANGS) {
        const parsed = extractAdminError({ error: code }, 501, lang);
        expect(parsed.code).toBe(code);
        expect(parsed.message.length, `${lang}:${code}:message`).toBeGreaterThan(0);
        expect(parsed.hint && parsed.hint.length, `${lang}:${code}:hint`).toBeGreaterThan(0);
      }
    }
    expect(tAdmin("publish.savedToGithub", "en")).toContain("Saved to GitHub");
    expect(extractAdminError(new TypeError("Failed to fetch"), undefined, "zh").message).toContain("无法连接");
    expect(extractAdminError(new TypeError("Failed to fetch"), undefined, "pt").message).toContain("conectar");
  });
});

