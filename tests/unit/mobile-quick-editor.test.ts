import { describe, expect, it } from "vitest";
import { ADMIN_COPY } from "../../src/lib/admin/copy.es";
import {
  MOBILE_QUICK_EDITOR_NOTICE,
  summarizeBlock,
} from "@portaless/visual-elements/studio";
import { createBlock, type AnyBlock } from "@portaless/visual-elements/blocks";

describe("Mobile Quick Content Editor helpers & copy parity", () => {
  it("matches exact honest mobile notice copy in copy.es.ts and studio", () => {
    expect(ADMIN_COPY.studio.mobileNotice).toBe(MOBILE_QUICK_EDITOR_NOTICE);
    expect(MOBILE_QUICK_EDITOR_NOTICE).toContain("Modo móvil");
    expect(MOBILE_QUICK_EDITOR_NOTICE).toContain("escritorio");
  });

  it("summarizes all 7 V1 semantic blocks cleanly including empty fallbacks", () => {
    const hero = createBlock("hero");
    expect(summarizeBlock(hero)).toBe(hero.props.title);
    expect(
      summarizeBlock({
        ...hero,
        props: { ...hero.props, title: "   ", lede: "Subtítulo" },
      })
    ).toBe("Subtítulo");
    expect(
      summarizeBlock({
        ...hero,
        props: { ...hero.props, title: "", lede: "" },
      })
    ).toBe("Portada sin título");

    const prose = createBlock("prose");
    expect(summarizeBlock(prose).length).toBeGreaterThan(0);
    expect(
      summarizeBlock({ ...prose, props: { ...prose.props, markdown: "\n## Encabezado limpio\nTexto" } })
    ).toBe("Encabezado limpio");
    expect(
      summarizeBlock({ ...prose, props: { ...prose.props, markdown: "   \n  " } })
    ).toBe("Texto vacío");

    const cards = createBlock("cards");
    expect(summarizeBlock(cards)).toContain("tarjetas");
    expect(
      summarizeBlock({ ...cards, props: { ...cards.props, items: [] } })
    ).toBe("0 tarjetas");

    const feed = createBlock("feed");
    expect(summarizeBlock(feed)).toContain("Últimas");
    expect(
      summarizeBlock({ ...feed, props: { ...feed.props, order: "top" } })
    ).toContain("Destacados");

    const profile = createBlock("profile");
    expect(summarizeBlock(profile)).toBe(profile.props.name);
    expect(
      summarizeBlock({ ...profile, props: { ...profile.props, name: "" } })
    ).toBe("Perfil sin nombre");

    const cta = createBlock("cta");
    expect(summarizeBlock(cta)).toBe(cta.props.title);
    expect(
      summarizeBlock({ ...cta, props: { ...cta.props, title: "" } })
    ).toBe(cta.props.primary.label);

    const divider = createBlock("divider");
    expect(summarizeBlock(divider)).toContain("Línea");
    const customDivider: AnyBlock = {
      ...divider,
      props: { style: "ornament", size: "xl" },
    };
    expect(summarizeBlock(customDivider)).toBe("Adorno · XL");
  });
});
