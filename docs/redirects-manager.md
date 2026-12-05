# Redirect manager declarativo (v0.10.0)

Portaless ya redirigía las URLs legadas del sistema con un mapa fijo
(`src/lib/routes.ts`, `LEGACY_ROUTES`). Desde v0.10.0 el dueño del sitio
puede declarar **sus propios redirects** en
`src/config/redirects.json` (archivo editable, incluido en `userOwnedPaths`
del core-manifest):

```json
{
  "redirects": [
    { "from": "/mi-post-viejo/", "to": "/blog/mi-post/", "code": 301 },
    { "from": "/viejo-anuncio/", "to": "/pages/anuncio/" }
  ]
}
```

## Formato y validación (fail-closed)

- `from`: ruta relativa que empieza con `/`. Sin esquemas, sin `//`, sin
  traversal `..`, sin query ni hash.
- `to`: **siempre relativa** y con las mismas restricciones — esto bloquea
  open redirects hacia otros orígenes o protocolos no-HTTP(S).
- `code`: opcional, `301` por defecto. Permitidos: `301`, `302`, `307`, `308`.
- Se rechazan por entrada: self-redirects, `from` duplicados, bucles
  (`A → B → A`) y cadenas de más de 10 saltos. Cada regla inválida se omite
  y se reporta; nunca rompe el sitio.

Valida en CLI (CI-friendly, sale non-zero con la lista de problemas):

```bash
npm run validate:redirects
# o apuntando a otro archivo:
node node_modules/tsx/dist/cli.mjs scripts/validate-redirects.mjs --file=otro.json
```

## Doble salida (sin fricción en ningún modo)

| Modo | Cómo se aplica |
|---|---|
| **Modo Nodo** (self-host / Cloudflare Pages Functions) | `functions/_middleware.js` resuelve la regla y responde con el **status HTTP real** (301/302/307/308), query preservada, `location` relativo (un Host manipulado nunca controla un redirect cachable). |
| **Cloudflare Pages estático** | El build escribe `dist/_redirects` (formato Cloudflare) con las reglas válidas. |
| **GitHub Pages estático** | El build emite una página HTML mínima por regla en la URL legada: `<meta http-equiv="refresh">` + `<link rel="canonical">` al destino — 0 scripts inline, 0 atributos `[style]` (CSP A-07). |

## Carga opcional (compatibilidad satélites)

El archivo se carga con `import.meta.glob(..., { eager: true })` desde
`src/lib/redirects-config.ts` (nunca con un import estático literal), así un
satélite sin `src/config/redirects.json` compila sin `UNRESOLVED_IMPORT`. En
Modo Nodo self-host también se puede apuntar a otra ruta con la variable de
entorno `PORTALESS_REDIRECTS_CONFIG`.

## Importadores

`portaless import` (WordPress WXR / Ghost JSON) imprime además un **mapa
sugerido** de redirects (`/mi-post-viejo/ → /blog/mi-post/`) al importar:
revísalo y cópialo a `src/config/redirects.json` — nunca se aplica
automáticamente.
