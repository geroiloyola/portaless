# Mission 2 — Make it yours (visual editor and starter profile)

> **Estimated time:** 15 minutes.  
> **What you need:** your live GitHub Pages site from [Mission 1](./DEPLOY_GITHUB_PAGES.md) and a web browser. No terminal required.  
> **Visible success signal:** at the end, your live site displays your customized home page, your chosen colors, and a second published page, with zero demo or marketing filler.

---

## Step 1 — Open `/admin/` and sign in with GitHub Direct Mode (4 minutes)

Portaless builds your site with the clean [`starter` profile](./glossary.md#plain-language-glossary) by default (zero demo pages and zero marketing filler).

1. Open your admin panel in your browser:  
   `https://<your-username>.github.io/portaless/admin/`
2. Select **GitHub Direct Mode** and follow the short inline guide on screen to create a fine-grained [token (PAT)](./glossary.md#plain-language-glossary) scoped only to your `portaless` repository (`Contents: Read and write`).
3. Enter your GitHub username, repository name (`portaless`), and token, then sign in.

*(If you later run Portaless on a local Docker/Node node or on Cloudflare Pages, you use the exact same `/admin/` screen — edits save directly to your node database instead of committing to GitHub.)*

---

## Step 2 — Edit your home page in the Visual Editor (5 minutes)

1. In `/admin/`, open the home page in the [visual editor](./glossary.md#plain-language-glossary) (`/admin/editor?slug=home`).
2. Drag blocks from the left palette (headings, text, buttons, FAQs, contact forms, galleries, or videos) into the center canvas.
3. Select any block to edit its text, link, or image in the right panel.
4. Select **Publish**. In GitHub Direct Mode, Portaless commits your change to your repository and GitHub Actions automatically rebuilds your live site in about 1 minute.
5. Refresh your public URL (`https://<your-username>.github.io/portaless/`) to confirm your updated home page is live.

---

## Step 3 — Choose your colors and style in Appearance (3 minutes)

1. In `/admin/`, open **Appearance** (`/admin/appearance`).
2. Pick a built-in theme (such as `base`, `portafolio`, or `lanzamiento`) or adjust the accent color.
3. Save your changes: the updated style applies to both your public site and your admin panel from one place.

---

## Step 4 — Create your second page (3 minutes)

1. Open **Pages** (`/admin/pages`) and create a new page (for example `contact` or `about`).
2. Add a text block and a contact form block.
3. Select **Publish**. Once GitHub Actions finishes (about 1 minute), open `https://<your-username>.github.io/portaless/pages/contact` to confirm your new page is live.

---

## Common errors

| If you see this | What it means | What to do |
|---|---|---|
| Edits do not appear immediately on GitHub Pages | GitHub Actions takes about 1 minute to rebuild and deploy your static site after each commit. | Open the **Actions** tab in your GitHub repository, wait for the green checkmark (`✔`), and refresh your site. |
| `401` or `403` when saving in GitHub Direct Mode | Your fine-grained [token (PAT)](./glossary.md#plain-language-glossary) is expired or lacks `Contents: Read and write` permission on your `portaless` repository. | Generate a new fine-grained token in GitHub with **Contents: Read and write** on your `portaless` repo and reconnect in `/admin/`. |
| The contact form block shows a placeholder notice instead of sending mail | No form endpoint URL is configured yet. | Select the form block in `/admin/editor` and enter your form provider URL (such as Formspree or Basin). |
| The edit controls do not appear | Your session expired or you signed in with a `viewer` account (on a Node/Cloudflare deployment). | Sign in again at `/admin/login` using your `admin` account, or reconnect your token in GitHub Direct Mode. |

---

## Next step

Your live site now has your own design and content. Continue to **Mission 3**:  
→ [**Mission 3 — Edit it by talking (AI assistant + MCP)**](./mission-3-ai-editor.md)
