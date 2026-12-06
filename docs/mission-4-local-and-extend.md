# Mission 4 — Run locally with Docker, self-host, or build a plugin (optional)

> **Estimated time:** 15 minutes (Docker) to 1 afternoon (plugins). This mission is **optional** — your site is already live and editable after [Mission 2](./mission-2-visual-editor.md).  
> **What you need:**
> - **For Part A (Local Docker node):** [Docker Desktop](https://www.docker.com/products/docker-desktop/) installed and running, plus a copy of your Portaless repository on your computer.
> - **For Part B (First plugin):** **Node.js 24+** and `npm ci` completed inside your cloned Portaless repository.
>
> **Visible success signal:** your local node opens at `http://localhost:3000/admin` (Part A), or your terminal prints `{ valid: true, errors: [] }` from validating your first plugin manifest with `@portaless/plugin-sdk` (Part B).

*(Prefieres una guía paso a paso en español solo para Docker local? Consulta [`docs/first-steps.md`](./first-steps.md).)*

---

## Part A — Run a full local node with Docker (10 minutes)

Running Portaless locally gives you a full database-backed node (`/setup`, `/admin`, SQLite backups, and local testing) on your own computer.

### Step 1 — Download your repository folder (2 minutes)

If you do not have your fork on your computer yet, open your fork on GitHub and either:
- Select **Code → Download ZIP** and unzip the folder, **or**
- Clone it in your [terminal](./glossary.md#plain-language-glossary):
  ```bash
  git clone https://github.com/<your-username>/portaless.git
  cd portaless
  ```

### Step 2 — Create your `.env` file and start Docker (3 minutes)

Open your terminal inside your `portaless` folder, create the [`.env` file](./glossary.md#plain-language-glossary) with your local URL, and start the container:

**macOS / Linux:**
```bash
echo 'PORTALESS_PUBLIC_URL=http://localhost:3000' > .env
docker compose up -d
```

**Windows (PowerShell):**
```powershell
Set-Content -Path .env -Value "PORTALESS_PUBLIC_URL=http://localhost:3000"
docker compose up -d
```

You will see output like:

```text
[+] Running 2/2
 ✔ Network portaless_default  Created
 ✔ Container portaless        Started
```

### Step 3 — Read your setup code and create your admin account (3 minutes)

Read the one-time setup code from the container logs:

```bash
docker compose logs portaless
```

You will see output like *(note: the server currently prints this startup log in Spanish)*:

```text
[Portaless] CODIGO DE CONFIGURACION: A1B2-C3D4-E5F6
[Portaless] Servidor escuchando en http://0.0.0.0:3000
```

Now open [http://localhost:3000/setup](http://localhost:3000/setup) in your browser, paste the setup code, and choose a username and a password of **at least 12 characters**.

### Step 4 — Open your local site and admin panel (2 minutes)

1. Open [http://localhost:3000](http://localhost:3000) to see your clean starter home page.
2. Open [http://localhost:3000/admin](http://localhost:3000/admin) and sign in with your new account.

---

## Part B — Validate your first plugin manifest (20 minutes)

> **Requires:** Node.js 24+ and `npm ci` completed inside your cloned `portaless` repository.

A third-party [plugin](./glossary.md#plain-language-glossary) in Portaless never imports core internals: its sole public contract is `@portaless/plugin-sdk` (MIT license).

Run this check from your `portaless` folder to validate a minimal plugin manifest with the SDK:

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

## Part C — Optional modules and hosting paths

Every advanced module in Portaless is optional by default, and turning it off never breaks the site:

- **Self-hosting (Node, Docker, Railway, or Render):** follow [`docs/self-hosting.md`](./self-hosting.md).
- **Dynamic hosting on Cloudflare Pages + D1:** follow [`docs/DEPLOY_CLOUDFLARE_PAGES.md`](./DEPLOY_CLOUDFLARE_PAGES.md).
- **Optional commerce module:** enable `ENABLE_COMMERCE=true` following [`docs/COMMERCE_SETUP.md`](./COMMERCE_SETUP.md).

---

## Common errors

| If you see this | What it means | What to do |
|---|---|---|
| `Cannot connect to the Docker daemon` | Docker Desktop is not running yet. | Open Docker Desktop, wait for the green status indicator, and re-run `docker compose up -d`. |
| `port is already allocated` | Another program is already using port `3000`. | Stop the other program, or change the port mapping in `docker-compose.yml` (for example `3001:3000`) and update `PORTALESS_PUBLIC_URL=http://localhost:3001` in `.env`. |
| `Invalid setup code` | More than 60 minutes passed since container startup. | Run `docker compose restart` and read the fresh code with `docker compose logs portaless`. |
| `ERR_MODULE_NOT_FOUND` for `@portaless/plugin-sdk` | Dependencies have not been installed locally yet. | Run `npm ci` inside your cloned `portaless` folder (Node.js 24+ required) and re-run the check. |
| `501 NOT_CONFIGURED` when calling a plugin capability | That capability is one of the 5 capabilities without a backend yet. | Build around the 7 active capabilities listed in [`docs/plugin-author-guide.md`](./plugin-author-guide.md). |
| `Capacidad '<id>' no concedida` *(printed in Spanish by the runtime)* | The plugin requested a permission that an administrator has not granted yet. | Open `/admin/permissions` and grant the minimum required capability. |
| Manifest validation error on `network:fetch` | A plugin requesting `network:fetch` must declare an explicit `allowedHosts` list. | Add `allowedHosts: ["api.example.com"]` to the plugin manifest. |

---

## Next step

When you are ready to explore the full architecture (cryptography, federation, and standards), continue to the technical reference:  
→ [**Ecosystem Architecture Guide**](./ecosystem-architecture.md)
