# Misión 3 — Editarlo conversando (agente IA + MCP)

> **Metodología Portaless-Linsall** (*Linsall* = «enlace para todos» en idioma Nuvid).  
> **Tiempo estimado:** 10 minutos.  
> **Qué necesitas:** tu sitio local encendido de la [Misión 1](./first-steps.md) y un cliente de IA compatible con [MCP](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) (por ejemplo Claude Desktop o Cursor).  
> **Señal de éxito:** al terminar le pedirás a tu asistente de IA en lenguaje natural que cree una página borrador y verás la página lista en tu panel `/admin`.

---

## Paso 1 — Inicia el puente MCP de Portaless (3 minutos)

Portaless incluye un servidor [MCP](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) con **20 tools** para que tu asistente de IA pueda leer páginas, crear borradores, añadir bloques y proponer cambios respetando los permisos que tú apruebes.

En la carpeta de tu proyecto, inicia el puente HTTP en tu computadora:

```bash
MCP_AGENT_KEY=mi-clave-local PORTALESS_SQLITE_PATH=./portaless.db npm run mcp:http
```

Verás algo como:

```text
[portaless-mcp] HTTP transport listening on http://127.0.0.1:8788/mcp
```

*(Si usas un cliente de escritorio que prefiere modo local directo `stdio`, el comando equivalente es `MCP_AGENT_KEY=mi-clave-local PORTALESS_SQLITE_PATH=./portaless.db npm run mcp`.)*

---

## Paso 2 — Conecta tu cliente de IA (4 minutos)

1. Abre la configuración de servidores MCP en tu cliente de IA (por ejemplo Claude Desktop o Cursor).
2. Si conectas por **HTTP**, indica la dirección `http://127.0.0.1:8788/mcp` y añade la cabecera `Authorization: Bearer <token>` con el [token](./glossary.md#glosario-en-lenguaje-humano-portaless-linsall) generado desde tu panel (`/admin`).
3. Si conectas por **stdio**, indica el comando `npm run mcp` apuntando a la carpeta de tu proyecto Portaless.
4. Reinicia el cliente de IA para que cargue las **20 tools** de Portaless.

---

## Paso 3 — Pídele tu primera página conversando (3 minutos)

Escribe una instrucción clara en el chat de tu IA, por ejemplo:

> «Crea una página borrador llamada `hola` con un título de bienvenida, un párrafo corto sobre mi proyecto y una sección de preguntas frecuentes.»

Verás que el asistente propone la página y te confirma el resultado. Abre [http://localhost:3000/admin/pages](http://localhost:3000/admin/pages) en tu navegador: verás la nueva página creada y lista para revisar antes de publicarla.

> **Nota honesta:** el flujo MCP local (`stdio` y HTTP en `127.0.0.1`) está verificado en pruebas del proyecto. La conexión desde clientes externos alojados en la nube (como ChatGPT custom MCP) requiere exponer HTTPS y permanece marcada como no verificada externamente en [`ROADMAP.md`](../ROADMAP.md).

---

## Errores frecuentes

| Si ves esto | Qué significa | Qué hacer |
|---|---|---|
| `ECONNREFUSED 127.0.0.1:8788` | El servidor MCP no está encendido todavía. | Ejecuta el comando del Paso 1 y deja esa ventana abierta mientras editas. |
| `401 Unauthorized` | Falta el token o la cabecera `Authorization: Bearer <token>` no coincide. | Genera un token nuevo en tu panel `/admin` y pégalo sin espacios extra. |
| `403 capability_denied` | El asistente intentó hacer una acción para la que no tiene permiso concedido. | Abre `/admin/permissions` y concede el permiso mínimo necesario para esa tarea. |
| `portaless.db` no encontrado | No se ha inicializado la base de datos local. | Ejecuta `npm run setup` (o completa la [Misión 1](./first-steps.md)) antes de iniciar el servidor MCP. |

---

## Siguiente paso

Ya puedes editar tu sitio conversando con un asistente de IA. Continúa con la **Misión 4**:  
→ [**Misión 4 — Hacerlo tuyo (editor visual y perfil starter)**](./mission-4-make-it-yours.md)
