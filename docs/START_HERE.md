# Start Here — Launch your Portaless site in 4 missions

> Every step in this onboarding is designed so anyone can launch and use Portaless without prior technical experience.

---

## Your linear path (4 missions)

You do not need Docker, a terminal, or the other 40 technical documents to put your site online. Follow these **4 missions in order** — each one builds only on the step before it:

1. [**Mission 1 — Put your site on the internet for free (GitHub Pages)**](./DEPLOY_GITHUB_PAGES.md) *(~10 min)* — Create a [fork](./glossary.md#plain-language-glossary) in your browser, enable [GitHub Pages](./glossary.md#plain-language-glossary), and publish your live HTTPS site at \$0.
2. [**Mission 2 — Make it yours (visual editor and starter profile)**](./mission-2-visual-editor.md) *(~15 min)* — Open `/admin/` in your browser, customize your home page and colors in the [visual editor](./glossary.md#plain-language-glossary), and publish updates on the clean [`starter` profile](./glossary.md#plain-language-glossary).
3. [**Mission 3 — Edit it by talking (AI assistant + MCP)**](./mission-3-ai-editor.md) *(~10 min)* — Connect your AI client to the built-in [MCP](./glossary.md#plain-language-glossary) server (**20 tools**) to draft and edit pages in plain language.
4. [**Mission 4 — Run locally with Docker, self-host, or build a plugin (optional)**](./mission-4-local-and-extend.md) *(15 min – 1 afternoon)* — Run a full local node with [Docker](./glossary.md#plain-language-glossary), deploy on Cloudflare Pages or your own server, or validate your first [plugin](./glossary.md#plain-language-glossary).

> **Unfamiliar with words like *repository*, *fork*, or *token*?** Check the [**Plain-language Glossary**](./glossary.md#plain-language-glossary).

---

## Next step

Start with **Mission 1** right in your web browser:  
→ [**Mission 1 — Put your site on the internet for free (GitHub Pages)**](./DEPLOY_GITHUB_PAGES.md)

---

<details>
<summary>For developers &amp; operators: Architecture, Security &amp; Standards</summary>

| I want to… | Document |
|---|---|
| Keep drafts and private notes in a private repo while publishing to a public GitHub Pages site (`$0`, `/admin/public-sync` or `npm run setup:dual-repo`) | [`dual-repo-priv-public.md`](./dual-repo-priv-public.md) |
| Understand the full ecosystem architecture (Node Mode, Core vs Satellites, cryptography) | [`ecosystem-architecture.md`](./ecosystem-architecture.md) |
| Deploy the dynamic node on Cloudflare Pages + D1 | [`DEPLOY_CLOUDFLARE_PAGES.md`](./DEPLOY_CLOUDFLARE_PAGES.md) |
| Self-host on Node, Docker, Railway, or Render | [`self-hosting.md`](./self-hosting.md) |
| Compare Static vs Cloudflare Pages vs Node self-host features | [`architecture/runtime-parity-matrix.md`](./architecture/runtime-parity-matrix.md) |
| Review MCP security or connect an OpenAI-compatible provider | [`architecture/mcp-agents.md`](./architecture/mcp-agents.md) · [`openai-compatible-provider.md`](./openai-compatible-provider.md) |
| Write a third-party plugin with `@portaless/plugin-sdk` | [`plugin-author-guide.md`](./plugin-author-guide.md) |
| Run the APW / APWC conformance suite (71/71 vectors) | [`apw-conformance.md`](./apw-conformance.md) |
| Check real per-module status and release evidence | [`../ROADMAP.md`](../ROADMAP.md) · [`testing/release-acceptance.md`](./testing/release-acceptance.md) |
| Browse the complete documentation index | [`README.md`](./README.md) |

</details>
