# Mission 3 — Edit your site by talking (AI assistant + MCP)

> **Estimated time:** 10 minutes.  
> **What you need:**
> - Your Portaless repository downloaded to your computer with **Node.js 24+** (`npm ci` completed) or **Docker** (if you have not set up a local copy yet, you can also jump ahead to [Mission 4](./mission-4-local-and-extend.md) for the Docker setup first).
> - An AI desktop client that supports [MCP](./glossary.md#plain-language-glossary) (such as Claude Desktop or Cursor).
>
> **Visible success signal:** at the end, your AI client shows **20 Portaless tools** loaded, you ask it in plain language to create a draft page called `hello`, and you see that new draft waiting in `/admin/pages`.

---

## Step 1 — Get the repository on your computer and start the MCP bridge (4 minutes)

Portaless includes a built-in [MCP](./glossary.md#plain-language-glossary) server with **20 tools** so your AI assistant can read pages, create drafts, add blocks, and propose updates strictly within the permissions you approve.

1. If you do not have your fork on your computer yet, open your fork on GitHub and either:
   - Select **Code → Download ZIP** and unzip the folder, **or**
   - Clone it in your [terminal](./glossary.md#plain-language-glossary):
     ```bash
     git clone https://github.com/<your-username>/portaless.git
     cd portaless
     ```
2. Install dependencies and initialize the local database if you have not already:
   ```bash
   npm ci
   npm run setup
   ```
3. Start the local MCP HTTP bridge from inside your `portaless` folder:

**macOS / Linux:**
```bash
MCP_AGENT_KEY=my-local-key PORTALESS_SQLITE_PATH=./portaless.db npm run mcp:http
```

**Windows (PowerShell):**
```powershell
$env:MCP_AGENT_KEY="my-local-key"; $env:PORTALESS_SQLITE_PATH="./portaless.db"; npm run mcp:http
```

You will see output like:

```text
[portaless-mcp] HTTP transport listening on http://127.0.0.1:8788/mcp
```

*(Keep that terminal window open while you talk to your AI assistant. If your client uses local `stdio` mode instead of HTTP, replace `npm run mcp:http` with `npm run mcp`.)*

---

## Step 2 — Create a bearer token and connect your AI client (3 minutes)

1. Start your local admin panel (`npm run self-host:dev` or Docker from [Mission 4](./mission-4-local-and-extend.md)) and sign in at `http://localhost:3000/admin`.
2. Issue a per-agent bearer [token](./glossary.md#plain-language-glossary) through the admin endpoint `POST /admin/api/mcp-agents` (and review the capabilities granted to that agent in `/admin/permissions`).
3. Add Portaless to your AI client's MCP configuration file (for example, `claude_desktop_config.json` in Claude Desktop or `.cursor/mcp.json` in Cursor):

**Option A — HTTP transport (recommended, per-invocation bearer token):**
```json
{
  "mcpServers": {
    "portaless": {
      "url": "http://127.0.0.1:8788/mcp",
      "headers": {
        "Authorization": "Bearer <paste-your-mcp-token-here>"
      }
    }
  }
}
```

**Option B — Local `stdio` transport (desktop clients):**
```json
{
  "mcpServers": {
    "portaless": {
      "command": "npm",
      "args": ["run", "mcp"],
      "cwd": "/absolute/path/to/portaless",
      "env": {
        "MCP_AGENT_KEY": "my-local-key",
        "PORTALESS_SQLITE_PATH": "./portaless.db"
      }
    }
  }
}
```

4. Restart your AI client.
5. **Visual check:** open the tools indicator in your AI client (for example, the tools/hammer icon in Claude Desktop or the MCP status list in Cursor) and confirm **20 Portaless tools** (`create_page`, `update_page`, `insert_block`, `apply_theme`, …) are listed as connected.

---

## Step 3 — Ask for your first page in plain language (3 minutes)

Type a clear request in your AI chat, for example:

> "Create a draft page called `hello` with a welcome heading, a short paragraph about my project, and a frequently asked questions section."

Your assistant will create the draft and report back. Open [http://localhost:3000/admin/pages](http://localhost:3000/admin/pages) in your browser: you will see the new `hello` draft ready for you to review and publish.

> **Honest note:** the local MCP flow (`stdio` and HTTP on `127.0.0.1`) is verified by the repository test suite. Hosted cloud MCP clients (such as ChatGPT custom MCP) require exposing HTTPS and remain marked as externally unverified in [`ROADMAP.md`](../ROADMAP.md).
> **Designing custom themes with AI?** Share [`docs/ai-theme-guide.md`](./ai-theme-guide.md) with your AI assistant or Skill so generated themes respect Portaless tokens, WCAG AA contrast, and strict CSP A-07.

---

## Common errors

| If you see this | What it means | What to do |
|---|---|---|
| `ECONNREFUSED 127.0.0.1:8788` | The MCP bridge is not running yet. | Run the Step 1 command and leave that terminal window open while editing. |
| `401 Unauthorized` | The bearer token is missing, revoked, or copied with extra spaces. | Issue a fresh token via `POST /admin/api/mcp-agents` from your signed-in `/admin` session and paste it with no extra spaces. |
| `403 capability_denied` | The assistant tried an action you have not granted permission for. | Open `/admin/permissions` and grant the minimum permission required for that task. |
| `portaless.db` not found | The local database has not been initialized yet. | Run `npm run setup` inside your `portaless` folder before starting MCP. |
| `'MCP_AGENT_KEY' is not recognized` (Windows) | A macOS/Linux command was pasted into Windows PowerShell. | Use the **Windows (PowerShell)** command with `$env:...` shown in Step 1. |

---

## Next step

You can now edit your site by talking to an AI assistant. If you want to run a full local Docker node, self-host, or build a plugin (optional), continue to **Mission 4**:  
→ [**Mission 4 — Run locally with Docker, self-host, or build a plugin (optional)**](./mission-4-local-and-extend.md)
