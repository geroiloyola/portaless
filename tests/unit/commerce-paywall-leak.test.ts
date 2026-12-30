// M-20A — Paywall fail-closed: CERO fugas de contenido protegido.
//
// Verifica que un post con access: "paid" (y "members") tiene 0 bytes de su
// cuerpo en TODAS las superficies publicas:
//   - helpers puros (publicBodyForAccess / isProtectedAccess),
//   - search-index (buildSearchIndexItems),
//   - exportPublicProjection (Dual-Repo Priv -> Public: stub con teaser),
//   - el leak scanner del proyector (regla fail-closed anti-fuga),
//   - un build Astro real staged: dist/ HTML, .md, rss.xml, atom.xml,
//     search-index.json, publications.json y llms.txt.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMMERCE_CATALOG_PATH,
  isProtectedAccess,
  normalizePostAccess,
  publicBodyForAccess,
} from "../../src/lib/post-access";
import { buildSearchIndexItems } from "../../src/lib/search-index";
import {
  exportPublicProjection,
  scanProjectedFiles,
  splitFrontmatterDocument,
} from "../../scripts/lib/public-projection-core.mjs";

const root = join(__dirname, "../..");
const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(dir);
  return dir;
}

const PAID_BODY_CANARY = "CANARY-PAID-BODY-7f3a9c";
const MEMBERS_BODY_CANARY = "CANARY-MEMBERS-BODY-51bd02";
const PUBLIC_BODY = "CUERPO-PUBLICO-OK-33ee";
const TEASER_PAID = "Teaser publico del articulo pago.";
const TEASER_MEMBERS = "Teaser publico del articulo de miembros.";

describe("post-access: semantica fail-closed", () => {
  it("ausente/null/vacio = publico (legado); cualquier otra cosa = protegido", () => {
    expect(isProtectedAccess(undefined)).toBe(false);
    expect(isProtectedAccess(null)).toBe(false);
    expect(isProtectedAccess("")).toBe(false);
    expect(isProtectedAccess("public")).toBe(false);
    expect(isProtectedAccess("members")).toBe(true);
    expect(isProtectedAccess("paid")).toBe(true);
    // Fail-closed ante basura: un valor desconocido NUNCA se trata como publico.
    expect(isProtectedAccess("premium")).toBe(true);
    expect(isProtectedAccess(42)).toBe(true);
    expect(isProtectedAccess({})).toBe(true);
  });

  it("normalizePostAccess solo emite los 3 valores validos", () => {
    expect(normalizePostAccess("paid")).toBe("paid");
    expect(normalizePostAccess("members")).toBe("members");
    expect(normalizePostAccess("public")).toBe("public");
    expect(normalizePostAccess(undefined)).toBe("public");
    expect(normalizePostAccess("basura")).toBe("public");
  });

  it("publicBodyForAccess: protegido NUNCA devuelve el cuerpo", () => {
    expect(publicBodyForAccess("public", "CUERPO", "teaser", "desc")).toBe("CUERPO");
    expect(publicBodyForAccess("paid", PAID_BODY_CANARY, TEASER_PAID, "desc")).toBe(TEASER_PAID);
    expect(publicBodyForAccess("members", MEMBERS_BODY_CANARY, null, "desc")).toBe("desc");
    expect(publicBodyForAccess("paid", PAID_BODY_CANARY, null, null)).toBe("");
    expect(publicBodyForAccess("basura", PAID_BODY_CANARY, TEASER_PAID, null)).toBe(TEASER_PAID);
  });
});

describe("search-index: 0 caracteres del cuerpo protegido", () => {
  const basePost = {
    pubDate: new Date("2026-12-01T00:00:00Z"),
    draft: false,
  };

  it("posts paid/members indexan solo teaser + metadatos de acceso", () => {
    const entries = buildSearchIndexItems({
      pages: [],
      posts: [
        {
          id: "articulo-pago",
          body: `Texto inicial ${PAID_BODY_CANARY} texto final`,
          data: { ...basePost, title: "Pago", access: "paid", offerSlug: "pro", teaser: TEASER_PAID, tags: ["x"] },
        },
        {
          id: "articulo-miembros",
          body: `Texto ${MEMBERS_BODY_CANARY}`,
          data: { ...basePost, title: "Miembros", access: "members", teaser: TEASER_MEMBERS },
        },
        {
          id: "articulo-publico",
          body: `Texto ${PUBLIC_BODY}`,
          data: { ...basePost, title: "Publico", access: "public" },
        },
      ],
      basePath: "/",
      now: new Date("2026-12-30T00:00:00Z"),
    });

    const paid = entries.find((e) => e.id === "publication:articulo-pago")!;
    expect(paid.access).toBe("paid");
    expect(paid.offerSlug).toBe("pro");
    expect(paid.text).toBe(TEASER_PAID);
    expect(paid.text).not.toContain(PAID_BODY_CANARY);

    const members = entries.find((e) => e.id === "publication:articulo-miembros")!;
    expect(members.access).toBe("members");
    expect(members.text).toBe(TEASER_MEMBERS);
    expect(members.text).not.toContain(MEMBERS_BODY_CANARY);

    const pub = entries.find((e) => e.id === "publication:articulo-publico")!;
    expect(pub.access).toBe("public");
    expect(pub.text).toContain(PUBLIC_BODY);

    // El JSON serializado del indice completo no contiene ningun secreto.
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain(PAID_BODY_CANARY);
    expect(serialized).not.toContain(MEMBERS_BODY_CANARY);
  });
});

describe("exportPublicProjection (Dual-Repo): stub sanitizado, 0 cuerpo protegido", () => {
  function stageSourceDir(): string {
    const dir = tempDir("portaless-paywall-src-");
    const postsDir = join(dir, "site-profiles/starter/posts");
    require("node:fs").mkdirSync(postsDir, { recursive: true });
    writeFileSync(
      join(postsDir, "articulo-pago.md"),
      [
        "---",
        'title: "Articulo pago"',
        'description: "Descripcion publica."',
        "pubDate: 2026-12-01",
        "access: paid",
        "offerSlug: pro",
        `teaser: "${TEASER_PAID}"`,
        "---",
        "",
        `Cuerpo secreto ${PAID_BODY_CANARY} que no debe proyectarse.`,
      ].join("\n")
    );
    writeFileSync(
      join(postsDir, "articulo-publico.md"),
      [
        "---",
        'title: "Articulo publico"',
        "pubDate: 2026-12-01",
        "---",
        "",
        `Cuerpo publico ${PUBLIC_BODY}.`,
      ].join("\n")
    );
    return dir;
  }

  it("proyecta el post pago como stub (frontmatter + teaser) y el publico completo", async () => {
    const src = stageSourceDir();
    const out = tempDir("portaless-paywall-out-");
    const result = await exportPublicProjection({ sourceDir: src, outDir: out, now: "2026-12-30T00:00:00.000Z" });

    expect(result.summary.stubbedProtected).toBe(1);

    const paidPath = join(out, "site-profiles/starter/posts/articulo-pago.md");
    const paidRaw = readFileSync(paidPath, "utf8");
    expect(paidRaw).not.toContain(PAID_BODY_CANARY);
    expect(paidRaw).toContain(TEASER_PAID);
    const { frontmatter, body } = splitFrontmatterDocument(paidRaw, "articulo-pago.md");
    expect(frontmatter.access).toBe("paid");
    expect(frontmatter.offerSlug).toBe("pro");
    expect(body.trim()).toBe(TEASER_PAID);

    const publicRaw = readFileSync(join(out, "site-profiles/starter/posts/articulo-publico.md"), "utf8");
    expect(publicRaw).toContain(PUBLIC_BODY);
  });

  it("el leak scanner falla cerrado si un archivo proyectado protegido lleva cuerpo distinto del teaser", () => {
    const leaking = new Map<string, Buffer>();
    leaking.set(
      "site-profiles/starter/posts/articulo-pago.md",
      Buffer.from(
        [
          "---",
          'title: "Articulo pago"',
          "pubDate: 2026-12-01",
          "access: paid",
          `teaser: "${TEASER_PAID}"`,
          "---",
          "",
          `Cuerpo filtrado ${PAID_BODY_CANARY}`,
        ].join("\n")
      )
    );
    expect(() => scanProjectedFiles(leaking)).toThrow(/protected body leak/);

    // El stub correcto (cuerpo == teaser) si pasa el scanner.
    const clean = new Map<string, Buffer>();
    clean.set(
      "site-profiles/starter/posts/articulo-pago.md",
      Buffer.from(
        [
          "---",
          'title: "Articulo pago"',
          "pubDate: 2026-12-01",
          "access: paid",
          `teaser: "${TEASER_PAID}"`,
          "---",
          "",
          TEASER_PAID,
        ].join("\n")
      )
    );
    expect(() => scanProjectedFiles(clean)).not.toThrow();
  });
});

describe("build Astro real staged: 0 fugas en dist/", () => {
  it(
    "paid/members no filtran su cuerpo en HTML, .md, feeds, indice, publications.json ni llms.txt",
    { timeout: 180_000 },
    () => {
      const stageDir = tempDir("portaless-paywall-stage-");
      const outDir = tempDir("portaless-paywall-dist-");
      cpSync(join(root, "site-profiles/starter/pages"), join(stageDir, "pages"), { recursive: true });
      cpSync(join(root, "site-profiles/starter/posts"), join(stageDir, "posts"), { recursive: true });

      writeFileSync(
        join(stageDir, "posts/articulo-pago.md"),
        [
          "---",
          'title: "Articulo pago secreto"',
          'description: "Descripcion publica del pago."',
          "pubDate: 2026-12-01",
          "access: paid",
          "offerSlug: pro",
          `teaser: "${TEASER_PAID}"`,
          "---",
          "",
          `Cuerpo secreto ${PAID_BODY_CANARY} solo para compradores.`,
        ].join("\n")
      );
      writeFileSync(
        join(stageDir, "posts/articulo-miembros.md"),
        [
          "---",
          'title: "Articulo de miembros"',
          'description: "Descripcion publica de miembros."',
          "pubDate: 2026-12-01",
          "access: members",
          `teaser: "${TEASER_MEMBERS}"`,
          "---",
          "",
          `Cuerpo secreto ${MEMBERS_BODY_CANARY} solo para miembros.`,
        ].join("\n")
      );
      writeFileSync(
        join(stageDir, "posts/articulo-publico.md"),
        [
          "---",
          'title: "Articulo publico"',
          'description: "Descripcion publica."',
          "pubDate: 2026-12-01",
          "---",
          "",
          `Cuerpo publico ${PUBLIC_BODY}.`,
        ].join("\n")
      );

      execFileSync(process.execPath, ["node_modules/astro/bin/astro.mjs", "build", "--outDir", outDir], {
        cwd: root,
        env: {
          ...process.env,
          PORTALESS_SITE_PROFILE: "starter",
          PORTALESS_STAGE_PROFILE_DIR: stageDir,
        },
        stdio: "pipe",
      });

      const read = (rel: string) => {
        const full = join(outDir, rel);
        return existsSync(full) ? readFileSync(full, "utf8") : "";
      };

      // 1) HTML estatico del post pago: teaser + meta access + link al catalogo; 0 cuerpo.
      const paidHtml = read("blog/articulo-pago/index.html");
      expect(paidHtml).toContain(TEASER_PAID);
      expect(paidHtml).toContain('name="portaless:access" content="paid"');
      expect(paidHtml).toContain(COMMERCE_CATALOG_PATH);
      expect(paidHtml).not.toContain(PAID_BODY_CANARY);

      const membersHtml = read("blog/articulo-miembros/index.html");
      expect(membersHtml).toContain(TEASER_MEMBERS);
      expect(membersHtml).toContain('name="portaless:access" content="members"');
      expect(membersHtml).not.toContain(MEMBERS_BODY_CANARY);

      // Sanity: el post publico si renderiza su cuerpo.
      const publicHtml = read("blog/articulo-publico/index.html");
      expect(publicHtml).toContain(PUBLIC_BODY);

      // 2) Version .md: solo frontmatter publico + teaser + puntero al catalogo.
      const paidMd = read("blog/articulo-pago.md");
      expect(paidMd).toContain(TEASER_PAID);
      expect(paidMd).toContain(COMMERCE_CATALOG_PATH);
      expect(paidMd).not.toContain(PAID_BODY_CANARY);
      const membersMd = read("blog/articulo-miembros.md");
      expect(membersMd).not.toContain(MEMBERS_BODY_CANARY);
      const publicMd = read("blog/articulo-publico.md");
      expect(publicMd).toContain(PUBLIC_BODY);

      // 3) Feeds RSS/Atom: teaser en lugar del cuerpo.
      for (const feed of ["rss.xml", "atom.xml"]) {
        const xml = read(feed);
        expect(xml, feed).not.toContain(PAID_BODY_CANARY);
        expect(xml, feed).not.toContain(MEMBERS_BODY_CANARY);
        expect(xml, feed).toContain(TEASER_PAID);
        expect(xml, feed).toContain(PUBLIC_BODY);
      }

      // 4) search-index.json: 0 secretos, access visible.
      const searchIndex = read("search-index.json");
      expect(searchIndex).not.toContain(PAID_BODY_CANARY);
      expect(searchIndex).not.toContain(MEMBERS_BODY_CANARY);
      const entries = JSON.parse(searchIndex).entries as Array<Record<string, unknown>>;
      const paidEntry = entries.find((e) => e.id === "publication:articulo-pago")!;
      expect(paidEntry.access).toBe("paid");
      expect(paidEntry.offerSlug).toBe("pro");
      expect(String(paidEntry.text)).toBe(TEASER_PAID);

      // 5) publications.json: metadatos de acceso, 0 cuerpo.
      const pubsJson = read("publications.json");
      expect(pubsJson).not.toContain(PAID_BODY_CANARY);
      expect(pubsJson).not.toContain(MEMBERS_BODY_CANARY);
      const pubs = JSON.parse(pubsJson).publications as Array<Record<string, unknown>>;
      const paidPub = pubs.find((p) => p.slug === "articulo-pago")!;
      expect(paidPub.access).toBe("paid");
      expect(paidPub.offerSlug).toBe("pro");
      expect(paidPub.teaser).toBe(TEASER_PAID);

      // 6) llms.txt: referencia al catalogo de comercio, 0 secretos.
      const llms = read("llms.txt");
      expect(llms).toContain(COMMERCE_CATALOG_PATH);
      expect(llms).not.toContain(PAID_BODY_CANARY);
      expect(llms).not.toContain(MEMBERS_BODY_CANARY);

      // 7) Barrido total de dist/: ningun archivo contiene los secretos.
      const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const entry of require("node:fs").readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) out.push(...walk(full));
          else out.push(full);
        }
        return out;
      };
      for (const file of walk(outDir)) {
        if (/\.(png|jpg|jpeg|webp|ico|woff2?)$/i.test(file)) continue;
        const content = readFileSync(file, "utf8");
        expect(content, `fuga en ${file}`).not.toContain(PAID_BODY_CANARY);
        expect(content, `fuga en ${file}`).not.toContain(MEMBERS_BODY_CANARY);
      }
    }
  );
});
