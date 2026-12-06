# Misión 4 — Hacerlo tuyo (editor visual y perfil starter)

> **Metodología Portaless-Linsall** (*Linsall* = «enlace para todos» en idioma Nuvid).  
> **Tiempo estimado:** 15 minutos.  
> **Qué necesitas:** tu sitio encendido de la [Misión 1](./first-steps.md) (o tu sitio en GitHub Pages de la [Misión 2](./DEPLOY_GITHUB_PAGES.md)).  
> **Señal de éxito:** al terminar verás tu propia portada personalizada con tus colores y textos, sin ninguna página de demostración ni textos de relleno.

---

## Paso 1 — Verifica que usas el perfil limpio `starter` (2 minutos)

Portaless arranca por defecto con el [perfil starter](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall): un sitio limpio sin páginas de marketing ni ejemplos ficticios.

Si compilas tu sitio en local para comprobarlo, ejecuta:

```bash
PORTALESS_SITE_PROFILE=starter npm run build
```

Verás algo como:

```text
[build] 35 page(s) built in ...
[build] Complete!
```

Si por error escribes un nombre de perfil que no existe, Portaless detiene la compilación de inmediato y nunca publica páginas de demo por accidente.

---

## Paso 2 — Edita tu portada en el Editor Visual (6 minutos)

1. Abre [http://localhost:3000/admin](http://localhost:3000/admin) en tu navegador.
2. En el bloque **Tu sitio**, pulsa **Editar portada (`/`)** para abrir el [editor visual](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall).
3. Arrastra bloques desde la columna izquierda (títulos, texto, botones, preguntas frecuentes, formularios de contacto, galerías o videos) hasta el centro.
4. Haz clic en cualquier bloque para cambiar su texto, enlace o imagen desde el panel derecho.
5. Pulsa **Publicar** y luego abre el enlace **Ver portada pública (`/`)** para confirmar el cambio al instante.

---

## Paso 3 — Cambia los colores y el estilo en Apariencia (4 minutos)

1. Entra a **Apariencia** (`/admin/appearance`).
2. Elige un tema visual (como `base`, `portafolio` o `lanzamiento`) o ajusta el color principal.
3. Guarda los cambios: el nuevo estilo se aplica a tu sitio público y a tu panel desde un mismo lugar.

---

## Paso 4 — Crea tu segunda página (3 minutos)

1. Entra a **Páginas** (`/admin/pages`) y crea una página nueva (por ejemplo `contacto` o `sobre-mi`).
2. Añade un bloque de texto y un formulario de contacto.
3. Pulsa **Publicar** y comprueba el resultado en `/pages/contacto`.

---

## Errores frecuentes

| Si ves esto | Qué significa | Qué hacer |
|---|---|---|
| `Invalid PORTALESS_SITE_PROFILE="..."` | Se indicó un perfil desconocido en la variable de entorno. | Usa `PORTALESS_SITE_PROFILE=starter` (recomendado) o `demo`. |
| Los cambios en `/admin/editor` no aparecen en GitHub Pages | En GitHub Pages el sitio es estático; las ediciones en vivo se ven en tu nodo local o Cloudflare Pages hasta que envíes el commit a GitHub. | Usa el botón de guardado en GitHub Directo con tu [token](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) o publica desde `/admin/publish` en tu nodo local. |
| El bloque de formulario muestra un aviso en lugar de enviar correos | Aún no configuraste la dirección de destino del formulario. | Haz clic en el bloque de formulario y pega el enlace de tu servicio de formularios (por ejemplo Formspree o Basin). |
| No ves el menú de edición | Tu sesión caducó o entraste con un usuario con rol `viewer`. | Inicia sesión de nuevo en `/admin/login` con tu cuenta `admin`. |

---

## Siguiente paso

Tu sitio ya tiene tu diseño y tu contenido propio. Si deseas ir más allá (opcional), continúa con la **Misión 5**:  
→ [**Misión 5 — Extenderlo (opcional: tu primer plugin, self-hosting o arquitectura avanzada)**](./mission-5-extend.md)
