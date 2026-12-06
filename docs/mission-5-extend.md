# Misión 5 — Extenderlo (opcional)

> **Metodología Portaless-Linsall** (*Linsall* = «enlace para todos» en idioma Nuvid).  
> **Tiempo estimado:** 1 tarde (opcional — tu sitio ya está completo al terminar la [Misión 4](./mission-4-make-it-yours.md)).  
> **Qué necesitas:** haber completado las Misiones 1–4 y ganas de crear tu propio [plugin](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) o operar tu propio servidor.  
> **Señal de éxito:** al terminar tendrás un manifiesto de plugin validado con `@portaless/plugin-sdk` o sabrás exactamente qué ruta avanzada elegir.

---

## Paso 1 — Crea el manifiesto de tu primer plugin (20 minutos)

Un plugin en Portaless nunca importa archivos internos del núcleo: su única puerta de entrada es el paquete público `@portaless/plugin-sdk` (licencia MIT).

Crea una carpeta nueva para tu plugin, instala el SDK y valida un manifiesto mínimo:

```bash
node -e "import('@portaless/plugin-sdk').then(({ validateManifest }) => console.log(validateManifest({ name: 'hola-linsall', version: '1.0.0', entry: 'index.js', runtime: 'javascript', requestedCapabilities: [{ id: 'content:read', reason: 'Leer páginas públicas para mostrar un resumen.' }] })))"
```

Verás algo como:

```text
{ valid: true, errors: [] }
```

Sigue el tutorial completo paso a paso en la [**Guía para autores de plugins**](./plugin-author-guide.md).

> **Nota honesta:** hoy 7 de las 12 capacidades de plugin tienen ejecución real (`content:read`, `content:write`, `storage:read`, `storage:write`, `agent:identify`, `email:send` y `network:fetch`). Las otras 5 capacidades (`media:read`, `media:write`, `commerce:read`, `commerce:checkout`, `site:admin`) responden de forma intencional `501 NOT_CONFIGURED` mientras no tengan backend implementado.

---

## Paso 2 — Módulos opcionales (comercio o servidor propio)

En Portaless cada módulo avanzado es opcional y apagarlo nunca rompe el sitio:

- **Servidor propio (Node, Docker, Railway o Render):** sigue [`docs/self-hosting.md`](./self-hosting.md).
- **Despliegue dinámico en Cloudflare Pages + D1:** sigue [`docs/DEPLOY_CLOUDFLARE_PAGES.md`](./DEPLOY_CLOUDFLARE_PAGES.md).
- **Comercio opcional:** activa `ENABLE_COMMERCE=true` siguiendo [`docs/COMMERCE_SETUP.md`](./COMMERCE_SETUP.md).

---

## Errores frecuentes

| Si ves esto | Qué significa | Qué hacer |
|---|---|---|
| `501 NOT_CONFIGURED` al invocar una capacidad de plugin | Esa capacidad está en el grupo de las 5 capacidades aún sin backend en el núcleo. | Usa las 7 capacidades activas descritas en [`docs/plugin-author-guide.md`](./plugin-author-guide.md). |
| `Capacidad '<id>' no concedida` | El plugin solicitó un permiso que aún no aprobaste como administrador. | Abre `/admin/permissions` y concede el permiso mínimo necesario. |
| Error de validación en `network:fetch` | Un plugin que pide `network:fetch` debe declarar la lista exacta `allowedHosts`. | Añade `allowedHosts: ["api.ejemplo.com"]` en el manifiesto del plugin. |

---

## Siguiente paso

Si deseas conocer la arquitectura interna completa del ecosistema (criptografía poscuántica, federación y estándares), continúa en la guía avanzada:  
→ [**Guía canónica de arquitectura del ecosistema**](./ecosystem-architecture.md)
