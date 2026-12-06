# Empieza aquí — Puerta 1 (Portaless-Linsall)

> **Portaless-Linsall** (*Linsall* significa **«enlace para todos»** en idioma Nuvid) es el sistema de facilidad de Portaless para que cualquier persona —sin saber programar ni usar una [terminal](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall)— pueda tener su sitio web funcionando hoy mismo.

---

## Tu camino en 5 misiones lineales

No necesitas leer los 40 documentos técnicos del proyecto para empezar. Sigue estas **5 misiones en orden exacto**: cada una asume únicamente lo que lograste en la anterior y te entrega un resultado visible.

1. [**Misión 1 — Tener tu sitio en tu computadora**](./first-steps.md) *(~10 min)*  
   Enciendes Portaless en tu computadora con [Docker](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) y abres tu sitio y tu panel `/admin` en el navegador.
2. [**Misión 2 — Verlo en internet gratis (GitHub Pages)**](./DEPLOY_GITHUB_PAGES.md) *(~10 min)*  
   Haces un [fork](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall), activas GitHub Pages y publicas tu sitio con HTTPS gratis en `*.github.io`.
3. [**Misión 3 — Editarlo conversando (agente IA + MCP)**](./mission-3-ai-editor.md) *(~10 min)*  
   Conectas tu asistente de IA al servidor [MCP](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) de Portaless (**20 tools**) para crear y editar páginas en lenguaje natural.
4. [**Misión 4 — Hacerlo tuyo (editor visual y perfil starter)**](./mission-4-make-it-yours.md) *(~15 min)*  
   Personalizas tu portada, colores y páginas en el [editor visual](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) sobre el [perfil starter](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) limpio (cero páginas de marketing).
5. [**Misión 5 — Extenderlo (opcional)**](./mission-5-extend.md) *(1 tarde)*  
   Opcional: creas tu primer [plugin](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) o despliegas tu propio servidor.

> **¿Alguna palabra te resulta desconocida?** Consulta el [**Glosario en lenguaje humano**](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall).

---

## Siguiente paso

Empieza ahora por la **Misión 1**:  
→ [**Misión 1 — Tener tu sitio en tu computadora**](./first-steps.md)

---

## Avanzado / Arquitectura y Seguridad

> Esta sección está separada del camino inicial y reúne las referencias técnicas para desarrolladores, operadores y auditores.

| Necesito… | Documento |
|---|---|
| Arquitectura completa del ecosistema (VERAPQC, Modo Nodo, Core vs Satélites) | [`ecosystem-architecture.md`](./ecosystem-architecture.md) |
| Desplegar el nodo dinámico en Cloudflare Pages + D1 | [`DEPLOY_CLOUDFLARE_PAGES.md`](./DEPLOY_CLOUDFLARE_PAGES.md) |
| Operar mi propio servidor (Node, Docker, Railway, Render) | [`self-hosting.md`](./self-hosting.md) |
| Ver qué funciona en cada entorno (Estático vs Cloudflare vs Node) | [`architecture/runtime-parity-matrix.md`](./architecture/runtime-parity-matrix.md) |
| Entender el modelo de seguridad MCP y conectar un proveedor OpenAI-compatible | [`architecture/mcp-agents.md`](./architecture/mcp-agents.md) · [`openai-compatible-provider.md`](./openai-compatible-provider.md) |
| Escribir un plugin de terceros con `@portaless/plugin-sdk` | [`plugin-author-guide.md`](./plugin-author-guide.md) |
| Ejecutar la Conformance Suite APW/APWC (71/71 vectores) | [`apw-conformance.md`](./apw-conformance.md) |
| Exportar manifiestos C2PA 2.x / JUMBF (sidecar sin firma CA) | [`c2pa-interoperability.md`](./c2pa-interoperability.md) |
| Consultar el estado real por módulo y los límites honestos del proyecto | [`../ROADMAP.md`](../ROADMAP.md) · [`testing/release-acceptance.md`](./testing/release-acceptance.md) |
| Explorar todo el índice documental | [`README.md`](./README.md) |
