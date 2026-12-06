# Mission 4 — Make it yours (visual editor and starter profile)

> **Estimated time:** 15 minutes.  
> **What you need:** your local site running from [Mission 1](./START_HERE.md#mission-1--run-your-site-on-your-computer) (or your GitHub Pages site from [Mission 2](./DEPLOY_GITHUB_PAGES.md)).  
> **Visible success signal:** at the end, you will see your own customized home page with your chosen colors and text, with zero demo or marketing pages.

---

## Step 1 — Confirm you are on the clean `starter` profile (2 minutes)

Portaless defaults to the [`starter` profile](./glossary.md#plain-language-glossary): a clean site with zero demo pages and zero marketing filler.

To verify a clean local build, run:

```bash
PORTALESS_SITE_PROFILE=starter npm run build
```

You will see output like:

```text
[build] 50 page(s) built in ...
[build] Complete!
```

If an unknown profile name is provided by mistake, Portaless stops the build immediately and never falls back to `demo`.

---

## Step 2 — Edit your home page in the Visual Editor (6 minutes)

1. Open [http://localhost:3000/admin](http://localhost:3000/admin) in your browser.
2. In your site panel, open the home page in the [visual editor](./glossary.md#plain-language-glossary) (`/admin/editor?slug=home`).
3. Drag blocks from the left palette (headings, text, buttons, FAQs, contact forms, galleries, or videos) into the center canvas.
4. Select any block to edit its text, link, or image in the right panel.
5. Select **Publish**, then open the public link to see your updated home page live right away.

---

## Step 3 — Choose your colors and style in Appearance (4 minutes)

1. Open **Appearance** (`/admin/appearance`).
2. Pick a built-in theme (such as `base`, `portafolio`, or `lanzamiento`) or adjust the accent color.
3. Save your changes: the updated style applies to both your public site and your admin panel from one place.

---

## Step 4 — Create your second page (3 minutes)

1. Open **Pages** (`/admin/pages`) and create a new page (for example `contact` or `about`).
2. Add a text block and a contact form block.
3. Select **Publish** and open `/pages/contact` to confirm it is live.

---

## Common errors

| If you see this | What it means | What to do |
|---|---|---|
| `Invalid PORTALESS_SITE_PROFILE="..."` | An unknown profile name was set in the environment variable. | Set `PORTALESS_SITE_PROFILE=starter` (recommended) or `demo`. |
| Edits in `/admin/editor` do not appear on GitHub Pages | GitHub Pages serves static files; live database edits appear on your local node or Cloudflare Pages until you push a commit to GitHub. | Commit changes via GitHub Direct Mode using your [token](./glossary.md#plain-language-glossary), or publish from `/admin/publish` on your local node. |
| The contact form block shows a placeholder notice instead of sending mail | No form endpoint URL is configured yet. | Select the form block and enter your form provider URL (such as Formspree or Basin). |
| The edit controls do not appear | Your session expired or you signed in with a `viewer` account. | Sign in again at `/admin/login` using your `admin` account. |

---

## Next step

Your site now has your own design and content. If you want to go further (optional), continue to **Mission 5**:  
→ [**Mission 5 — Extend it (optional: your first plugin or self-hosting)**](./mission-5-extend.md)
