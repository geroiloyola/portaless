# Misión 2 — Verlo en internet gratis (GitHub Pages)

> **Metodología Portaless-Linsall** (*Linsall* = «enlace para todos» en idioma Nuvid).  
> **Tiempo estimado:** 10 minutos.  
> **Qué necesitas:** una cuenta gratuita en GitHub y haber completado la [Misión 1](./first-steps.md) (o tener el proyecto listo en GitHub).  
> **Señal de éxito:** al terminar verás tu sitio publicado en internet con HTTPS en `https://<tu-usuario>.github.io/<tu-repositorio>/`.

---

## Paso 1 — Haz una copia del proyecto en tu cuenta de GitHub (2 minutos)

1. Inicia sesión en GitHub y abre `github.com/geroiloyola/portaless`.
2. Pulsa el botón **Fork** arriba a la derecha para crear tu propia copia ([fork](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall)) en tu cuenta.
3. En tu nuevo [repositorio](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall), ve a **Settings → Pages**.
4. En **Build and deployment → Source**, elige **GitHub Actions**.

---

## Paso 2 — Configura la dirección de tu sitio (2 minutos)

En tu repositorio de GitHub, entra a **Settings → Secrets and variables → Actions → Variables** y crea estas variables si tu repositorio no se llama `<tu-usuario>.github.io`:

- `PORTALESS_SITE_URL`: por ejemplo `https://tu-usuario.github.io`
- `PORTALESS_BASE_PATH`: por ejemplo `/portaless/` (con barra al principio y al final)

---

## Paso 3 — Agrega el archivo de publicación automática (4 minutos)

En tu repositorio crea el archivo `.github/workflows/deploy-pages.yml` (puedes hacerlo desde el navegador con **Add file → Create new file**) y pega este contenido:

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

Guarda el archivo en `main` (o ejecuta `git push origin main` si trabajas desde tu computadora).

Si envías el cambio desde la terminal, verás algo como:

```text
To https://github.com/tu-usuario/portaless.git
   1a2b3c4..5d6e7f8  main -> main
```

---

## Paso 4 — Verifica tu sitio en vivo (2 minutos)

1. Abre la pestaña **Actions** de tu repositorio en GitHub.
2. Espera a que el flujo **Deploy Portaless to GitHub Pages** termine con marca verde (`✔`).
3. Haz clic en el enlace que aparece bajo el paso **deploy**. Verás tu sitio público en internet con candado HTTPS.

> **Nota honesta:** [GitHub Pages](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) publica la versión estática de tu sitio a \$0 (rápida y sin servidor que mantener). Las funciones con base de datos (como inicio de sesión en vivo) requieren tu nodo local de la Misión 1 o Cloudflare Pages ([ver tabla de compatibilidad](./architecture/runtime-parity-matrix.md)).

### Dominio propio (opcional)

Si prefieres usar `midominio.com` en lugar de `*.github.io`, crea el archivo `public/CNAME` con tu dominio, apunta los registros DNS según la [guía oficial de GitHub Pages](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site) y activa **Enforce HTTPS** en **Settings → Pages**.

---

## Errores frecuentes

| Si ves esto | Qué significa | Qué hacer |
|---|---|---|
| `404` al abrir la URL de GitHub Pages | Todavía no activaste **Source: GitHub Actions** en Pages o el flujo no terminó. | Revisa **Settings → Pages → Source: GitHub Actions** y ejecuta el flujo desde **Actions → Run workflow**. |
| La página carga sin estilos ni colores | Falta `PORTALESS_BASE_PATH` cuando el repositorio no se llama `<tu-usuario>.github.io`. | Define `PORTALESS_BASE_PATH=/nombre-del-repo/` en **Settings → Actions → Variables** y vuelve a ejecutar el flujo. |
| `Invalid PORTALESS_SITE_PROFILE` en el log de Actions | La variable `PORTALESS_SITE_PROFILE` tiene un valor desconocido. | Déjala en `starter` (perfil limpio por defecto) o `demo`. |
| Error de permisos `Resource not accessible by integration` | Faltan los permisos de `pages: write` en el workflow. | Verifica que el bloque `permissions:` esté copiado completo en `.github/workflows/deploy-pages.yml`. |

---

## Siguiente paso

Tu sitio ya está en internet gratis. Continúa con la **Misión 3**:  
→ [**Misión 3 — Editarlo conversando (agente IA + MCP)**](./mission-3-ai-editor.md)
