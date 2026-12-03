import { describe, expect, it } from "vitest";
import {
  searchCommandPaletteItems,
  type PaletteDynamicEntry,
} from "../../src/lib/admin/command-palette";
import { ADMIN_COPY } from "../../src/lib/admin/copy.es";
import { getAdminCommands } from "../../src/lib/admin/nav-registry";

const REAL_COMMANDS = getAdminCommands("");

const SAMPLE_DYNAMIC: PaletteDynamicEntry[] = [
  {
    id: "dyn-1",
    label: "Ensayo soberano sobre redes locales",
    hint: "#soberania · claude-code",
    href: "/admin/publications?slug=ensayo-soberano",
    keywords: [
      "did:web:geroiloyola.github.io",
      "claude-code",
      "#soberania",
      "#apw",
    ],
  },
  {
    id: "dyn-2",
    label: "Manifiesto de la web abierta",
    hint: "did:web:autor.example",
    href: "/admin/pages?slug=manifiesto",
    keywords: ["did:web:autor.example", "codex-agent", "#manifiesto"],
  },
];

describe("CommandPalette unified search (VA4) & copy (VA5)", () => {
  it("exposes updated search placeholder and live portal CTA copy", () => {
    expect(ADMIN_COPY.searchBarPlaceholder).toBe(
      "Buscar publicaciones, páginas y más por DID, Agentes o #"
    );
    expect(ADMIN_COPY.commandPalettePlaceholder).toBe(
      "Buscar publicaciones, páginas y más por DID, Agentes o #"
    );
    expect(ADMIN_COPY.viewSite).toBe("Ir a portal en vivo");
  });

  it("matches commands by label and filters node-only commands by mode", () => {
    const githubResults = searchCommandPaletteItems(
      REAL_COMMANDS,
      SAMPLE_DYNAMIC,
      "usuarios",
      "github"
    );
    expect(githubResults).toEqual([]);

    const nodeResults = searchCommandPaletteItems(
      REAL_COMMANDS,
      SAMPLE_DYNAMIC,
      "usuarios",
      "node"
    );
    expect(nodeResults.some((r) => r.href?.includes("/admin/users"))).toBe(true);
  });

  it("matches dynamic entries by DID, agentRuntime, and #tag", () => {
    const byDid = searchCommandPaletteItems(
      REAL_COMMANDS,
      SAMPLE_DYNAMIC,
      "did:web:autor.example",
      "github"
    );
    expect(byDid.map((r) => r.id)).toEqual(["dyn-2"]);

    const byAgent = searchCommandPaletteItems(
      REAL_COMMANDS,
      SAMPLE_DYNAMIC,
      "claude-code",
      "github"
    );
    expect(byAgent.map((r) => r.id)).toEqual(["dyn-1"]);

    const byTag = searchCommandPaletteItems(
      REAL_COMMANDS,
      SAMPLE_DYNAMIC,
      "#apw",
      "github"
    );
    expect(byTag.map((r) => r.id)).toEqual(["dyn-1"]);
  });

  it("returns no results when locked", () => {
    const locked = searchCommandPaletteItems(
      REAL_COMMANDS,
      SAMPLE_DYNAMIC,
      "#apw",
      "locked"
    );
    expect(locked).toEqual([]);
  });

  it("matches dynamic entries by APWC code and versioned subjectDid", () => {
    const apwcDynamic: PaletteDynamicEntry[] = [
      ...SAMPLE_DYNAMIC,
      {
        id: "apwc-dyn-1",
        label: "APWC AW1111111112GHPBESGD1",
        hint: "did:apw:geroiloyola.github.io:publications:nota:v1",
        href: "/admin/publications?slug=nota",
        keywords: [
          "AW1111111112GHPBESGD1",
          "did:apw:geroiloyola.github.io:publications:nota:v1",
          "#deadbeef",
        ],
      },
    ];

    const byCode = searchCommandPaletteItems(
      REAL_COMMANDS,
      apwcDynamic,
      "AW1111111112GHPBESGD1",
      "github"
    );
    expect(byCode.map((r) => r.id)).toEqual(["apwc-dyn-1"]);

    const bySubjectDid = searchCommandPaletteItems(
      REAL_COMMANDS,
      apwcDynamic,
      "did:apw:geroiloyola.github.io:publications:nota:v1",
      "github"
    );
    expect(bySubjectDid.map((r) => r.id)).toEqual(["apwc-dyn-1"]);
  });
});
