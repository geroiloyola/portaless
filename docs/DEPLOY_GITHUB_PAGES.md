# Mission 1 — Put your site on the internet for free (GitHub Pages)

> **Estimated time:** 10 minutes.  
> **What you need:** a free GitHub account and a web browser. No Docker, no terminal, and no paid hosting required.  
> **Visible success signal:** at the end, your live site opens over HTTPS at `https://<your-username>.github.io/portaless/`.

---

## Step 1 — Make your own copy on GitHub (2 minutes)

1. Sign in to GitHub and open [github.com/geroiloyola/portaless](https://github.com/geroiloyola/portaless).
2. Select **Fork** in the top-right corner, then select **Create fork** to create your own independent [fork](./glossary.md#plain-language-glossary) in your account.
3. Inside your new [repository](./glossary.md#plain-language-glossary), select **Settings** (top tab) → **Pages** (left sidebar).
4. Under **Build and deployment → Source**, choose **GitHub Actions**.

---

## Step 2 — Set your site address (2 minutes)

When you fork Portaless, your repository is named `portaless`, so your site address will be `https://<your-username>.github.io/portaless/`. Tell GitHub Pages that address so styles and links load properly:

1. In your repository, select **Settings → Secrets and variables → Actions**.
2. Open the **Variables** tab and select **New repository variable**.
3. Add these two variables one by one (replace `<your-username>` with your GitHub username):
   - Name: `PORTALESS_SITE_URL` — Value: `https://<your-username>.github.io`
   - Name: `PORTALESS_BASE_PATH` — Value: `/portaless/` *(include both leading and trailing slashes; if you renamed your repository, use `/<your-repo-name>/`; if your repository is named `<your-username>.github.io`, leave `PORTALESS_BASE_PATH` unset)*.

---

## Step 3 — Add the automatic publish workflow in your browser (4 minutes)

1. Go back to the **Code** tab of your repository.
2. Select **Add file → Create new file**.
3. In the **Name your file…** box at the top, type:
   ```text
   .github/workflows/deploy-pages.yml
   ```
   *(GitHub creates the `.github` and `workflows` folders automatically as you type the slashes.)*
4. Paste this workflow into the editor:

```yaml
name: Deploy Portaless to GitHub Pages

on:
  push:
    branches: ["main"]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "24"
          cache: npm
      - run: npm ci --no-audit --no-fund
      - name: Build static starter site
        env:
          PORTALESS_SITE_PROFILE: starter
          PORTALESS_SITE_URL: ${{ vars.PORTALESS_SITE_URL }}
          PORTALESS_BASE_PATH: ${{ vars.PORTALESS_BASE_PATH }}
          ENABLE_COMMERCE: ${{ vars.ENABLE_COMMERCE }}
        run: npm run build
      - uses: actions/upload-pages-artifact@v3
        with:
          path: dist

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

5. Select **Commit changes…** in the top-right corner.
6. Confirm **Commit directly to the `main` branch** and select **Commit changes**.

---

## Step 4 — Open your live site (2 minutes)

1. Select the **Actions** tab at the top of your GitHub repository.
2. You will see a workflow run named **Deploy Portaless to GitHub Pages** with a spinning yellow icon. Wait about 1–2 minutes until it turns into a green checkmark (`✔`).
3. Click the run name, then click the live `https://<your-username>.github.io/portaless/` link shown under the **deploy** job. Your clean starter site is now live on the internet over HTTPS.

> **Honest note:** [GitHub Pages](./glossary.md#plain-language-glossary) hosts the static version of your site for \$0 (fast and zero servers to operate). You can edit pages directly from `/admin/` using GitHub Direct Mode in Mission 2. Database-backed features (such as multi-user login or server-side webhooks) require Cloudflare Pages or a local Docker/Node node ([see the runtime parity matrix](./architecture/runtime-parity-matrix.md)).

### Custom domain (optional)

To use `mydomain.com` instead of `*.github.io`, add a file named `public/CNAME` (via **Add file → Create new file**) containing only your domain name, configure your DNS records following the [official GitHub Pages custom domain guide](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site), and turn on **Enforce HTTPS** under **Settings → Pages**.

---

## Common errors

| If you see this | What it means | What to do |
|---|---|---|
| `404` when opening your GitHub Pages URL | **Source: GitHub Actions** is not enabled yet, or the workflow has not finished. | Check **Settings → Pages → Source: GitHub Actions**, then open **Actions → Deploy Portaless to GitHub Pages → Run workflow**. |
| The page loads without styles or colors | `PORTALESS_BASE_PATH` is missing or does not match your repository name. | Open **Settings → Secrets and variables → Actions → Variables**, set `PORTALESS_BASE_PATH` to `/portaless/` (with both slashes), and re-run the workflow. |
| `Invalid PORTALESS_SITE_PROFILE` in Actions logs | `PORTALESS_SITE_PROFILE` was set to an unknown value. | Set it to `starter` (clean default profile) or `demo`. |
| `Resource not accessible by integration` | The `permissions:` block is missing from the workflow file. | Confirm that the entire `permissions:` block (`contents: read`, `pages: write`, `id-token: write`) is present in `.github/workflows/deploy-pages.yml`. |

---

## Next step

Your site is live on the internet for free. Continue to **Mission 2**:  
→ [**Mission 2 — Make it yours (visual editor and starter profile)**](./mission-2-visual-editor.md)
