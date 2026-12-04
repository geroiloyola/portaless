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
  it("has identical ES/EN key sets and no empty values", () => {
    expect(Object.keys(ADMIN_I18N.en).sort()).toEqual(Object.keys(ADMIN_I18N.es).sort());
    for (const lang of ["es", "en"] as const) {
      for (const [k, v] of Object.entries(ADMIN_I18N[lang])) expect(v, `${lang}:${k}`).toBeTruthy();
    }
  });

  it("covers every nav item", () => {
    for (const item of ADMIN_NAV_ITEMS) {
      expect(ADMIN_I18N.es, item.id).toHaveProperty(`nav.${item.id}`);
    }
  });

  it("resolves and persists language (default es)", () => {
    expect(resolveAdminLang(undefined)).toBe("es");
    expect(resolveAdminLang("fr")).toBe("es");
    expect(resolveAdminLang("en")).toBe("en");
    const s = memStorage();
    expect(readAdminLang(s)).toBe("es");
    writeAdminLang(s, "en");
    expect(s.getItem(ADMIN_LANG_STORAGE_KEY)).toBe("en");
    expect(readAdminLang(s)).toBe("en");
    expect(ADMIN_LANG_STORAGE_KEY).toBe("portaless.admin.lang");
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
