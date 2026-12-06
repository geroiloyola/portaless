# Guía opcional en español — Levantar tu nodo local de Portaless con Docker

> **Uso de esta guía:** esta es una guía opcional y autocontenida en español para correr un nodo local completo con [Docker](./glossary.md#plain-language-glossary) *(glosario en inglés)*. Si quieres publicar gratis desde el navegador sin instalar Docker, sigue el camino principal en inglés desde [`docs/START_HERE.md`](./START_HERE.md).  
> **Tiempo estimado:** 10 minutos.  
> **Qué necesitas:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) instalado y abierto, más un navegador web. No necesitas experiencia previa con programación.  
> **Señal de éxito:** al terminar verás tu sitio funcionando en `http://localhost:3000` y podrás entrar a tu panel en `http://localhost:3000/admin`.

---

## Paso 1 — Descarga la carpeta de Portaless (2 minutos)

Si todavía no tienes Portaless en tu computadora, abre [github.com/geroiloyola/portaless](https://github.com/geroiloyola/portaless) (o tu propio fork) y elige una de estas dos opciones:

- **Desde el navegador:** pulsa **Code → Download ZIP** y descomprime la carpeta en tu computadora.
- **Desde la terminal:** clona el repositorio:
  ```bash
  git clone https://github.com/geroiloyola/portaless.git
  cd portaless
  ```

---

## Paso 2 — Crea el archivo `.env` y enciende Portaless (2 minutos)

Abre la terminal dentro de tu carpeta `portaless`, guarda la dirección local en `.env` y arranca Docker:

**macOS / Linux:**
```bash
echo 'PORTALESS_PUBLIC_URL=http://localhost:3000' > .env
docker compose up -d
```

**Windows (PowerShell):**
```powershell
Set-Content -Path .env -Value "PORTALESS_PUBLIC_URL=http://localhost:3000"
docker compose up -d
```

Verás algo como:

```text
[+] Running 2/2
 ✔ Network portaless_default  Created
 ✔ Container portaless        Started
```

Si Docker pide permiso de red en tu sistema operativo, acéptalo.

---

## Paso 3 — Obtén tu código inicial y crea tu cuenta (3 minutos)

Portaless genera un código temporal de configuración para que nadie más pueda tomar tu panel. Para verlo, ejecuta:

```bash
docker compose logs portaless
```

Verás algo como:

```text
[Portaless] CODIGO DE CONFIGURACION: A1B2-C3D4-E5F6
[Portaless] Servidor escuchando en http://0.0.0.0:3000
```

Ahora haz esto en tu navegador:

1. Abre [http://localhost:3000/setup](http://localhost:3000/setup).
2. Pega el código que apareció en el paso anterior.
3. Elige tu nombre de usuario y una contraseña de **al menos 12 caracteres**.
4. Pulsa el botón para finalizar la configuración.

> El código vence a los 60 minutos. Si caduca, ejecuta `docker compose restart` y vuelve a leer los registros con `docker compose logs portaless`.

---

## Paso 4 — Comprueba que tu sitio y tu panel están vivos (3 minutos)

1. Abre [http://localhost:3000](http://localhost:3000). Verás la portada limpia de tu sitio.
2. Abre [http://localhost:3000/admin](http://localhost:3000/admin) e inicia sesión con el usuario y contraseña que creaste.
3. Abre el **Asistente inicial** dentro de **Tu sitio** para darle nombre y descripción a tu página, y guarda tu respaldo en un lugar seguro cuando el asistente te lo pida.

---

## Errores frecuentes

| Si ves esto | Qué significa | Qué hacer |
|---|---|---|
| `Cannot connect to the Docker daemon` | Docker Desktop no está abierto. | Abre Docker Desktop, espera a que aparezca el ícono en verde y vuelve a ejecutar `docker compose up -d`. |
| `port is already allocated` o `address already in use` | Otro programa ya está usando el puerto `3000`. | Cierra el otro programa o cambia el puerto en `docker-compose.yml` (por ejemplo `3001:3000`) y actualiza `PORTALESS_PUBLIC_URL=http://localhost:3001` en `.env`. |
| `Invalid setup code` o código vencido | Pasaron más de 60 minutos desde que arrancó el contenedor. | Ejecuta `docker compose restart` y lee el código nuevo con `docker compose logs portaless`. |
| `PORTALESS_PUBLIC_URL` faltante al arrancar | El archivo `.env` no tiene la dirección local. | Ejecuta de nuevo el comando del Paso 2 (según macOS/Linux o Windows PowerShell) para crear `.env`. |

---

## Siguiente paso

Ya tienes tu nodo local de Portaless funcionando en tu computadora. Para continuar con la documentación principal del proyecto *(en inglés)*, abre el índice:  
→ [**Portaless Documentation Index (English)**](./README.md)
