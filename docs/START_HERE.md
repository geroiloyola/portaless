# Start Here — Launch your Portaless site in 5 missions

> This onboarding follows the Linsall method ("link for everyone" in Nuvid): every step is designed so anyone can use Portaless without prior technical experience.

---

## Your linear path (5 missions)

You do not need to read the other 40 technical documents before getting started. Follow these **5 missions in order** — each one assumes only what you completed in the step before it:

1. [**Mission 1 — Run your site on your computer**](#mission-1--run-your-site-on-your-computer) *(~10 min)* — Start Portaless locally with [Docker](./glossary.md#plain-language-glossary) and open `/admin` in your browser *(Spanish step-by-step version: [`first-steps.md`](./first-steps.md))*.
2. [**Mission 2 — Put it on the internet for free (GitHub Pages)**](./DEPLOY_GITHUB_PAGES.md) *(~10 min)* — Create a [fork](./glossary.md#plain-language-glossary), enable GitHub Pages, and publish your site over HTTPS.
3. [**Mission 3 — Edit it by talking (AI assistant + MCP)**](./mission-3-ai-editor.md) *(~10 min)* — Connect your AI client to the built-in [MCP](./glossary.md#plain-language-glossary) server (**20 tools**) to draft and edit pages in plain language.
4. [**Mission 4 — Make it yours (visual editor and starter profile)**](./mission-4-make-it-yours.md) *(~15 min)* — Customize your home page, colors, and pages in the [visual editor](./glossary.md#plain-language-glossary) on the clean [`starter` profile](./glossary.md#plain-language-glossary).
5. [**Mission 5 — Extend it (optional)**](./mission-5-extend.md) *(1 afternoon)* — Build your first [plugin](./glossary.md#plain-language-glossary) or configure self-hosting.

> **Unfamiliar with words like *repository*, *fork*, or *token*?** Check the [**Plain-language Glossary**](./glossary.md#plain-language-glossary).

---

## Mission 1 — Run your site on your computer

> **Estimated time:** 10 minutes.  
> **What you need:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) installed and running, plus a web browser.  
> **Visible success signal:** at the end, your site opens at `http://localhost:3000` and your admin panel opens at `http://localhost:3000/admin`.

### Step 1 — Start Portaless locally (2 minutes)

Open your [terminal](./glossary.md#plain-language-glossary) in your Portaless folder and run:

```bash
touch .env
grep -q '^PORTALESS_PUBLIC_URL=' .env || echo 'PORTALESS_PUBLIC_URL=http://localhost:3000' >> .env
docker compose up -d
```

You will see output like:

```text
[+] Running 2/2
 ✔ Network portaless_default  Created
 ✔ Container portaless        Started
```

### Step 2 — Read your setup code and create your account (3 minutes)

Read the one-time setup code from the container logs:

```bash
docker compose logs portaless
```

You will see output like:

```text
[Portaless] CODIGO DE CONFIGURACION: A1B2-C3D4-E5F6
[Portaless] Servidor escuchando en http://0.0.0.0:3000
```

Now open [http://localhost:3000/setup](http://localhost:3000/setup) in your browser, paste the setup code, and choose a username and a password of **at least 12 characters**.

### Step 3 — Open your site and admin panel (2 minutes)

1. Open [http://localhost:3000](http://localhost:3000) to see your clean starter home page.
2. Open [http://localhost:3000/admin](http://localhost:3000/admin) and sign in with your new account.

### Common errors

| If you see this | What it means | What to do |
|---|---|---|
| `Cannot connect to the Docker daemon` | Docker Desktop is not running yet. | Open Docker Desktop, wait for the green status indicator, and re-run `docker compose up -d`. |
| `port is already allocated` | Another program is already using port `3000`. | Stop the other program, or change the port mapping in `docker-compose.yml` (e.g. `3001:3000`) and update `PORTALESS_PUBLIC_URL=http://localhost:3001` in `.env`. |
| `Invalid setup code` | More than 60 minutes passed since startup. | Run `docker compose restart` and read the fresh code with `docker compose logs portaless`. |

### Next step

Continue to **Mission 2**:  
→ [**Mission 2 — Put your site on the internet for free (GitHub Pages)**](./DEPLOY_GITHUB_PAGES.md)

---

## Advanced / Architecture & Security

> This section is kept separate from the beginner path and links to the technical references for developers, operators, and reviewers.

| I want to… | Document |
|---|---|
| Understand the full ecosystem architecture (VERAPQC, Node Mode, Core vs Satellites) | [`ecosystem-architecture.md`](./ecosystem-architecture.md) |
| Deploy the dynamic node on Cloudflare Pages + D1 | [`DEPLOY_CLOUDFLARE_PAGES.md`](./DEPLOY_CLOUDFLARE_PAGES.md) |
| Self-host on Node, Docker, Railway, or Render | [`self-hosting.md`](./self-hosting.md) |
| Compare Static vs Cloudflare Pages vs Node self-host features | [`architecture/runtime-parity-matrix.md`](./architecture/runtime-parity-matrix.md) |
| Review MCP security or connect an OpenAI-compatible provider | [`architecture/mcp-agents.md`](./architecture/mcp-agents.md) · [`openai-compatible-provider.md`](./openai-compatible-provider.md) |
| Write a third-party plugin with `@portaless/plugin-sdk` | [`plugin-author-guide.md`](./plugin-author-guide.md) |
| Run the APW / APWC conformance suite (71/71 vectors) | [`apw-conformance.md`](./apw-conformance.md) |
| Export unsigned C2PA 2.x / JUMBF sidecar manifests | [`c2pa-interoperability.md`](./c2pa-interoperability.md) |
| Check real per-module status and release evidence | [`../ROADMAP.md`](../ROADMAP.md) · [`testing/release-acceptance.md`](./testing/release-acceptance.md) |
| Browse the complete documentation index | [`README.md`](./README.md) |
