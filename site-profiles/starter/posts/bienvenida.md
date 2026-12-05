---
title: "Bienvenida a tu sitio Portaless"
description: "Tu primera publicacion canonica en Markdown — comparando la publicacion estatica con Git con un nodo Portaless self-hosted."
lang: es
translationKey: "welcome"
translations:
  en: "welcome"
pubDate: 2026-11-25
provenance:
  type: "manual"
  publisher: "@portaless"
---

# Bienvenida a tu sitio Portaless

Esta es la publicacion de ejemplo en espanol del perfil `starter`, enlazada con su traduccion inglesa mediante `translationKey` y `translations` en el frontmatter. El build emite `hreflang` y un selector de idioma cuando existe una traduccion publicable.

## Dos flujos de publicacion

- **Flujo estatico / Git (cero runtime):** edita publicaciones Markdown en `site-profiles/starter/posts/`, tu pagina de inicio en `site-profiles/starter/home.json` y compone paginas en `site-profiles/starter/pages/`. Compila con `npm run build` y despliega el HTML estatico a GitHub Pages o Cloudflare Pages.
- **Nodo self-hosted (Node o Docker):** ejecuta el runtime self-hosted para habilitar `/setup`, el editor visual en `/admin/`, edicion por agentes MCP, publicacion de snapshots aprobados y la capa de Trust opcional.

## Proximos pasos

- Inspirate en la pagina de referencia `/pages/starter-guide/` para ver como se componen los bloques de `Visual Elements` en JSON.
- Revisa `/explore/` para ver como se indexan tus paginas y publicaciones junto a `/rss.xml`, `/sitemap.xml` y `/llms.txt`.
