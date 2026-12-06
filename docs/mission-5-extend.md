# Mission 5 — Extend Portaless (optional)

> **Estimated time:** 1 afternoon (optional — your site is already complete after [Mission 4](./mission-4-make-it-yours.md)).  
> **What you need:** Missions 1–4 completed and an interest in building your own [plugin](./glossary.md#plain-language-glossary) or running your own server.  
> **Visible success signal:** at the end, you will see `{ valid: true, errors: [] }` from validating your first plugin manifest with `@portaless/plugin-sdk`, or you will have picked your hosting path.

---

## Step 1 — Validate your first plugin manifest (20 minutes)

A third-party plugin in Portaless never imports core internals: its sole public contract is `@portaless/plugin-sdk` (MIT license).

Run this check to validate a minimal plugin manifest with the SDK:

```bash
node -e "import('@portaless/plugin-sdk').then(({ validateManifest }) => console.log(validateManifest({ name: 'hello-plugin', version: '1.0.0', entry: 'index.js', runtime: 'javascript', requestedCapabilities: [{ id: 'content:read', reason: 'Read public pages to build a summary.' }] })))"
```

You will see output like:

```text
{ valid: true, errors: [] }
```

Follow the full step-by-step tutorial in the [**Plugin Author Guide**](./plugin-author-guide.md).

> **Honest note:** 7 of 12 plugin capabilities have a real execution path today (`content:read`, `content:write`, `storage:read`, `storage:write`, `agent:identify`, `email:send`, and `network:fetch`). The other 5 of 12 capabilities (`media:read`, `media:write`, `commerce:read`, `commerce:checkout`, `site:admin`) intentionally return `501 NOT_CONFIGURED` until a backend is implemented.

---

## Step 2 — Optional modules and hosting

Every advanced module in Portaless is optional by default, and turning it off never breaks the site:

- **Self-hosting (Node, Docker, Railway, or Render):** follow [`docs/self-hosting.md`](./self-hosting.md).
- **Dynamic hosting on Cloudflare Pages + D1:** follow [`docs/DEPLOY_CLOUDFLARE_PAGES.md`](./DEPLOY_CLOUDFLARE_PAGES.md).
- **Optional commerce module:** enable `ENABLE_COMMERCE=true` following [`docs/COMMERCE_SETUP.md`](./COMMERCE_SETUP.md).

---

## Common errors

| If you see this | What it means | What to do |
|---|---|---|
| `501 NOT_CONFIGURED` when calling a plugin capability | That capability is one of the 5 capabilities without a backend yet. | Build around the 7 active capabilities listed in [`docs/plugin-author-guide.md`](./plugin-author-guide.md). |
| `Capacidad '<id>' no concedida` | The plugin requested a permission that an administrator has not granted yet. | Open `/admin/permissions` and grant the minimum required capability. |
| Manifest validation error on `network:fetch` | A plugin requesting `network:fetch` must declare an explicit `allowedHosts` list. | Add `allowedHosts: ["api.example.com"]` to the plugin manifest. |

---

## Next step

When you are ready to explore the full architecture (cryptography, federation, and standards), continue to the technical reference:  
→ [**Ecosystem Architecture Guide**](./ecosystem-architecture.md)
