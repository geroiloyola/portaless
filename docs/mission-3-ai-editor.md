# Mission 3 — Edit your site by talking (AI assistant + MCP)

> **Estimated time:** 10 minutes.  
> **What you need:** your local Portaless site running from [Mission 1](./START_HERE.md#mission-1--run-your-site-on-your-computer) and an AI client that supports [MCP](./glossary.md#plain-language-glossary) (such as Claude Desktop or Cursor).  
> **Visible success signal:** at the end, you will ask your AI assistant in plain language to create a draft page and see that new page waiting in `/admin/pages`.

---

## Step 1 — Start the Portaless MCP bridge (3 minutes)

Portaless includes a built-in [MCP](./glossary.md#plain-language-glossary) server with **20 tools** so your AI assistant can read pages, create drafts, add blocks, and propose updates strictly within the permissions you approve.

In your project folder, start the local HTTP bridge:

```bash
MCP_AGENT_KEY=my-local-key PORTALESS_SQLITE_PATH=./portaless.db npm run mcp:http
```

You will see output like:

```text
[portaless-mcp] HTTP transport listening on http://127.0.0.1:8788/mcp
```

*(If your desktop AI client prefers local `stdio` mode, the equivalent command is `MCP_AGENT_KEY=my-local-key PORTALESS_SQLITE_PATH=./portaless.db npm run mcp`.)*

---

## Step 2 — Connect your AI client (4 minutes)

1. Open the MCP server settings in your AI client (for example Claude Desktop or Cursor).
2. For **HTTP**, enter `http://127.0.0.1:8788/mcp` and add the header `Authorization: Bearer <token>` using a [token](./glossary.md#plain-language-glossary) created in your `/admin` panel.
3. For **stdio**, point the client configuration to `npm run mcp` inside your Portaless folder.
4. Restart your AI client so it loads all **20 tools** from Portaless.

---

## Step 3 — Ask for your first page in plain language (3 minutes)

Type a clear request in your AI chat, for example:

> "Create a draft page called `hello` with a welcome heading, a short paragraph about my project, and a frequently asked questions section."

Your assistant will create the draft and report back. Open [http://localhost:3000/admin/pages](http://localhost:3000/admin/pages) in your browser: you will see the new page ready for you to review and publish.

> **Honest note:** the local MCP flow (`stdio` and HTTP on `127.0.0.1`) is verified by the repository test suite. Hosted cloud MCP clients (such as ChatGPT custom MCP) require exposing HTTPS and remain marked as externally unverified in [`ROADMAP.md`](../ROADMAP.md).

---

## Common errors

| If you see this | What it means | What to do |
|---|---|---|
| `ECONNREFUSED 127.0.0.1:8788` | The MCP server is not running yet. | Run the command from Step 1 and leave that window open while editing. |
| `401 Unauthorized` | The bearer token is missing or does not match. | Generate a new token in `/admin` and paste it without extra spaces. |
| `403 capability_denied` | The assistant tried an action you have not granted permission for. | Open `/admin/permissions` and grant the minimum permission required for that task. |
| `portaless.db` not found | The local database has not been initialized yet. | Run `npm run setup` (or complete [Mission 1](./START_HERE.md#mission-1--run-your-site-on-your-computer)) before starting MCP. |

---

## Next step

You can now edit your site by talking to an AI assistant. Continue to **Mission 4**:  
→ [**Mission 4 — Make it yours (visual editor and starter profile)**](./mission-4-make-it-yours.md)
