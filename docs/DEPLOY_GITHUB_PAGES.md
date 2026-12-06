# Mission 2 — Put your site on the internet for free (GitHub Pages)

> **Estimated time:** 10 minutes.  
> **What you need:** a free GitHub account and Portaless running locally from [Mission 1](./START_HERE.md#mission-1--run-your-site-on-your-computer) (or a copy of the project in GitHub).  
> **Visible success signal:** at the end, your live site opens over HTTPS at `https://<your-username>.github.io/<your-repo>/`.

---

## Step 1 — Make your own copy on GitHub (2 minutes)

1. Sign in to GitHub and open `github.com/geroiloyola/portaless`.
2. Select **Fork** in the top-right corner to create your own independent [fork](./glossary.md#plain-language-glossary) in your account.
3. In your new [repository](./glossary.md#plain-language-glossary), open **Settings → Pages**.
4. Under **Build and deployment → Source**, choose **GitHub Actions**.

---

## Step 2 — Set your site address (2 minutes)

In your GitHub repository, open **Settings → Secrets and variables → Actions → Variables** and add these variables if your repository is not named `<your-username>.github.io`:

- `PORTALESS_SITE_URL`: for example `https://your-username.github.io`
- `PORTALESS_BASE_PATH`: for example `/portaless/` (include both leading and trailing slashes)

---

## Step 3 — Add the automatic publish workflow (4 minutes)

In your repository, create `.github/workflows/deploy-pages.yml` (in the browser via **Add file → Create new file**) and paste this file:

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

Commit the file to `main` (or push it from your computer with `git push origin main`).

If you push from your [terminal](./glossary.md#plain-language-glossary), you will see output like:

```text
To https://github.com/your-username/portaless.git
   1a2b3c4..5d6e7f8  main -> main
```

---

## Step 4 — Open your live site (2 minutes)

1. Open the **Actions** tab in your GitHub repository.
2. Wait for **Deploy Portaless to GitHub Pages** to finish with a green checkmark (`✔`).
3. Select the URL shown under the **deploy** step. Your public site is now live on the internet with HTTPS.

> **Honest note:** [GitHub Pages](./glossary.md#plain-language-glossary) hosts the static version of your site for \$0 (fast and zero servers to operate). Database-backed features (such as live login) require your local node from Mission 1 or Cloudflare Pages ([see the runtime parity matrix](./architecture/runtime-parity-matrix.md)).

### Custom domain (optional)

To use `mydomain.com` instead of `*.github.io`, add a `public/CNAME` file containing your domain, configure your DNS records following the [official GitHub Pages custom domain guide](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site), and turn on **Enforce HTTPS** under **Settings → Pages**.

---

## Common errors

| If you see this | What it means | What to do |
|---|---|---|
| `404` when opening your GitHub Pages URL | **Source: GitHub Actions** is not enabled yet, or the workflow has not finished. | Check **Settings → Pages → Source: GitHub Actions** and run the workflow under **Actions → Run workflow**. |
| The page loads without styles or colors | `PORTALESS_BASE_PATH` is missing when the repository is not `<your-username>.github.io`. | Set `PORTALESS_BASE_PATH=/repo-name/` under **Settings → Actions → Variables** and re-run the workflow. |
| `Invalid PORTALESS_SITE_PROFILE` in Actions logs | `PORTALESS_SITE_PROFILE` was set to an unknown value. | Set it to `starter` (clean default profile) or `demo`. |
| `Resource not accessible by integration` | The `pages: write` permission block is missing from the workflow file. | Confirm that the entire `permissions:` block is present in `.github/workflows/deploy-pages.yml`. |

---

## Next step

Your site is live on the internet for free. Continue to **Mission 3**:  
→ [**Mission 3 — Edit it by talking (AI assistant + MCP)**](./mission-3-ai-editor.md)
