import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { applySchema } from "../../scripts/setup.mjs";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import {
  canCreatePublicationDraft,
  canDeletePublication,
  canEditPublication,
  canManageNodeAdmin,
  canManagePagesAndProposals,
  canPublishOrSchedule,
  canReadAdmin,
  canTriggerPosseSyndication,
  canUploadImages,
  isValidRole,
  ROLES,
} from "../../src/lib/rbac";
import {
  onRequestGet as getPublications,
  onRequestPost as createPublication,
} from "../../functions/admin/api/publications.js";
import {
  onRequestDelete as deletePublication,
  onRequestPut as updatePublication,
} from "../../functions/admin/api/publications/[slug].js";
import { handleSyndicatePost } from "../../functions/admin/api/publications/[slug]/syndicate.js";
import { onRequestPost as uploadCloudImage } from "../../functions/admin/api/cloud-images.js";
import { onRequestGet as getMe } from "../../functions/admin/api/me.js";
import { onRequestPut as putAdminPage } from "../../functions/admin/pages/[slug].js";
import { onRequestGet as getPageProposals } from "../../functions/admin/api/page-proposals.js";
import {
  onRequestGet as getPosseConfig,
  onRequestPut as putPosseConfig,
} from "../../functions/admin/api/posse/config.js";
import { onRequestPost as postSiteIdentity } from "../../functions/admin/api/site-identity.js";
import { onRequestGet as getBackup } from "../../functions/admin/api/backup.js";
import { onRequestGet as getPublicPublicationsJson } from "../../functions/publications.json.js";
import { onRequestGet as getPublicBlogPost } from "../../functions/blog/[slug].js";

function jsonRequest(url: string, method: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("editorial roles & granular RBAC", () => {
  it("validates pure RBAC matrix in src/lib/rbac.ts fail-closed", () => {
    expect(ROLES).toEqual(["viewer", "author", "editor", "admin"]);
    expect(isValidRole("author")).toBe(true);
    expect(isValidRole("editor")).toBe(true);
    expect(isValidRole("superadmin")).toBe(false);
    expect(isValidRole(null)).toBe(false);
    expect(isValidRole(undefined)).toBe(false);

    // viewer
    expect(canReadAdmin("viewer")).toBe(true);
    expect(canCreatePublicationDraft("viewer")).toBe(false);
    expect(canUploadImages("viewer")).toBe(false);
    expect(canPublishOrSchedule("viewer")).toBe(false);
    expect(canManagePagesAndProposals("viewer")).toBe(false);
    expect(canTriggerPosseSyndication("viewer")).toBe(false);
    expect(canManageNodeAdmin("viewer")).toBe(false);

    // author
    expect(canReadAdmin("author")).toBe(true);
    expect(canCreatePublicationDraft("author")).toBe(true);
    expect(canUploadImages("author")).toBe(true);
    expect(canPublishOrSchedule("author")).toBe(false);
    expect(canManagePagesAndProposals("author")).toBe(false);
    expect(canTriggerPosseSyndication("author")).toBe(false);
    expect(canManageNodeAdmin("author")).toBe(false);
    expect(canEditPublication("author", "alice", { authorId: "alice", status: "draft" })).toBe(true);
    expect(canEditPublication("author", "alice", { authorId: "alice", status: "published" })).toBe(false);
    expect(canEditPublication("author", "alice", { authorId: "bob", status: "draft" })).toBe(false);
    expect(canDeletePublication("author", "alice", { authorId: "alice", status: "draft" })).toBe(true);
    expect(canDeletePublication("author", "alice", { authorId: "bob", status: "draft" })).toBe(false);

    // editor
    expect(canCreatePublicationDraft("editor")).toBe(true);
    expect(canUploadImages("editor")).toBe(true);
    expect(canPublishOrSchedule("editor")).toBe(true);
    expect(canManagePagesAndProposals("editor")).toBe(true);
    expect(canTriggerPosseSyndication("editor")).toBe(true);
    expect(canManageNodeAdmin("editor")).toBe(false);
    expect(canEditPublication("editor", "ed", { authorId: "alice", status: "published" })).toBe(true);
    expect(canDeletePublication("editor", "ed", { authorId: "alice", status: "published" })).toBe(true);

    // admin
    expect(canManageNodeAdmin("admin")).toBe(true);

    // unknown/null fail-closed
    expect(canReadAdmin("guest")).toBe(false);
    expect(canEditPublication("guest", "x", { authorId: "x", status: "draft" })).toBe(false);
  });

  it("enforces author ownership, blocks publishing/POSSE/admin-only routes, and allows editor/admin workflows in SQLite", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "portaless-rbac-"));
    const dbPath = join(tmpDir, "rbac.db");
    await applySchema(dbPath, { quiet: true });
    const env = { PORTALESS_SQLITE_PATH: dbPath };

    const alice = { username: "alice", userId: "alice", role: "author" };
    const bob = { username: "bob", userId: "bob", role: "author" };
    const ed = { username: "ed", userId: "ed", role: "editor" };
    const viewer = { username: "view", userId: "view", role: "viewer" };
    const admin = { username: "admin", userId: "admin", role: "admin" };

    try {
      // GET /admin/api/me returns { id, role }
      const meRes = await getMe({ data: { user: alice } });
      expect(meRes.status).toBe(200);
      expect(await meRes.json()).toEqual({ id: "alice", role: "author" });

      // 1. Author (alice) creates a draft (client-supplied authorId is ignored)
      const createDraftRes = await createPublication({
        request: jsonRequest("https://example.com/admin/api/publications", "POST", {
          title: "Borrador de Alice",
          slug: "alice-draft",
          body: "Hola",
          status: "draft",
          authorId: "spoofed-bob",
        }),
        data: { user: alice },
        env,
      });
      expect(createDraftRes.status).toBe(201);
      const createdJson = await createDraftRes.json();
      expect(createdJson.publication).not.toHaveProperty("authorId");
      expect(createdJson.publication).not.toHaveProperty("updatedBy");
      expect(createdJson.publication.permissions).toEqual({ edit: true, delete: true });
      const ownership = await createPublicationsStore(env);
      expect((await ownership.getBySlug("alice-draft")).authorId).toBe("alice");
      ownership.db?.close?.();

      // 2. Author cannot publish or schedule on POST
      const authorPublishRes = await createPublication({
        request: jsonRequest("https://example.com/admin/api/publications", "POST", {
          title: "Intento publicar",
          slug: "alice-pub",
          body: "No",
          status: "published",
        }),
        data: { user: alice },
        env,
      });
      expect(authorPublishRes.status).toBe(403);

      const authorScheduleRes = await createPublication({
        request: jsonRequest("https://example.com/admin/api/publications", "POST", {
          title: "Intento programar",
          slug: "alice-sched",
          body: "No",
          status: "draft",
          publishAt: "2026-12-10T00:00:00.000Z",
        }),
        data: { user: alice },
        env,
      });
      expect(authorScheduleRes.status).toBe(403);

      // 3. Author (alice) can edit her own draft
      const aliceEditOwn = await updatePublication({
        request: jsonRequest("https://example.com/admin/api/publications/alice-draft", "PUT", {
          title: "Borrador de Alice v2",
        }),
        data: { user: alice },
        env,
        params: { slug: "alice-draft" },
      });
      expect(aliceEditOwn.status).toBe(200);

      // 4. Another author (bob) CANNOT edit or delete alice's draft (403)
      const bobEditAlice = await updatePublication({
        request: jsonRequest("https://example.com/admin/api/publications/alice-draft", "PUT", {
          title: "Hijacked",
        }),
        data: { user: bob },
        env,
        params: { slug: "alice-draft" },
      });
      expect(bobEditAlice.status).toBe(403);

      const bobDeleteAlice = await deletePublication({
        data: { user: bob },
        env,
        params: { slug: "alice-draft" },
      });
      expect(bobDeleteAlice.status).toBe(403);

      // 5. Editor publishes alice's draft
      const edPublish = await updatePublication({
        request: jsonRequest("https://example.com/admin/api/publications/alice-draft", "PUT", {
          status: "published",
        }),
        data: { user: ed },
        env,
        params: { slug: "alice-draft" },
      });
      expect(edPublish.status).toBe(200);
      expect((await edPublish.json()).publication.status).toBe("published");

      // 6. Once published, alice (author) can no longer edit or delete it (403)
      const aliceEditPublished = await updatePublication({
        request: jsonRequest("https://example.com/admin/api/publications/alice-draft", "PUT", {
          title: "Edit after publish",
        }),
        data: { user: alice },
        env,
        params: { slug: "alice-draft" },
      });
      expect(aliceEditPublished.status).toBe(403);

      // 7. Public /publications.json and /blog/:slug NEVER expose authorId or author_id
      const pubJsonRes = await getPublicPublicationsJson({ env });
      const pubJsonText = await pubJsonRes.text();
      expect(pubJsonText).toContain("alice-draft");
      expect(pubJsonText).not.toContain("authorId");
      expect(pubJsonText).not.toContain("author_id");

      const blogHtmlRes = await getPublicBlogPost({
        params: { slug: "alice-draft" },
        env,
        request: new Request("https://example.com/blog/alice-draft/"),
        next: () => new Response("next", { status: 404 }),
      });
      expect(blogHtmlRes.status).toBe(200);
      const blogHtml = await blogHtmlRes.text();
      expect(blogHtml).not.toContain("authorId");
      expect(blogHtml).not.toContain("author_id");

      // 8. Author & viewer get 403 on POSSE syndicate, pages, page-proposals
      const aliceSyndicate = await handleSyndicatePost({
        request: jsonRequest("https://example.com/admin/api/publications/alice-draft/syndicate", "POST", {}),
        data: { user: alice },
        env,
        params: { slug: "alice-draft" },
      });
      expect(aliceSyndicate.status).toBe(403);

      const alicePagePut = await putAdminPage({
        request: jsonRequest("https://example.com/admin/pages/inicio", "PUT", {
          version: "0.1",
          slug: "inicio",
          title: "Inicio",
          root: [],
        }),
        params: { slug: "inicio" },
        data: { user: alice },
        env,
      });
      expect(alicePagePut.status).toBe(403);

      const aliceProposals = await getPageProposals({
        request: new Request("https://example.com/admin/api/page-proposals?slug=inicio"),
        data: { user: alice },
        env,
      });
      expect(aliceProposals.status).toBe(403);

      // 9. Author can upload image (not 403; fails later on missing body/identity), viewer gets 403
      const viewerImg = await uploadCloudImage({
        request: jsonRequest("https://example.com/admin/api/cloud-images", "POST", {}),
        data: { user: viewer },
        env,
      });
      expect(viewerImg.status).toBe(403);

      const aliceImg = await uploadCloudImage({
        request: jsonRequest("https://example.com/admin/api/cloud-images", "POST", {}),
        data: { user: alice },
        env,
      });
      expect(aliceImg.status).not.toBe(403);

      // 10. Viewer is read-only: GET /admin/api/publications allowed, POST 403
      const viewerList = await getPublications({ data: { user: viewer }, env });
      expect(viewerList.status).toBe(200);

      const viewerCreate = await createPublication({
        request: jsonRequest("https://example.com/admin/api/publications", "POST", {
          title: "No",
          slug: "no",
          body: "No",
        }),
        data: { user: viewer },
        env,
      });
      expect(viewerCreate.status).toBe(403);

      // 11. Admin-only routes reject editor & author with 403
      for (const nonAdmin of [alice, ed, viewer]) {
        const posseCfg = await putPosseConfig({
          request: jsonRequest("https://example.com/admin/api/posse/config", "PUT", {}),
          data: { user: nonAdmin },
          env,
        });
        expect(posseCfg.status).toBe(403);

        const siteIdRes = await postSiteIdentity({
          request: jsonRequest("https://example.com/admin/api/site-identity", "POST", {}),
          data: { user: nonAdmin },
          env,
        });
        expect(siteIdRes.status).toBe(403);

        const backupRes = await getBackup({
          request: new Request("https://example.com/admin/api/backup"),
          data: { user: nonAdmin },
          env,
        });
        expect(backupRes.status).toBe(403);
      }

      // 12. Admin has full access to POSSE config & deletes
      const adminPosseCfg = await getPosseConfig({ data: { user: admin }, env });
      expect(adminPosseCfg.status).toBe(200);

      const aliceOwnDraft2 = await createPublication({
        request: jsonRequest("https://example.com/admin/api/publications", "POST", {
          title: "Borrador para borrar",
          slug: "alice-del",
          body: "Bye",
        }),
        data: { user: alice },
        env,
      });
      expect(aliceOwnDraft2.status).toBe(201);

      const aliceDeleteOwn = await deletePublication({
        data: { user: alice },
        env,
        params: { slug: "alice-del" },
      });
      expect(aliceDeleteOwn.status).toBe(200);
      expect((await aliceDeleteOwn.json()).removed).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

function authorOr<T>(x: T): T {
  return x;
}
