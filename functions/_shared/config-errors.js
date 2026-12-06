// Mensajes de error humanos y accionables para fallos de configuracion (v1.0.1 — Linsall).
//
// Regla de compatibilidad:
//   - Conserva intacto el codigo maquina `error` para no romper tests ni clientes.
//   - Agrega `message` y `hint` en espanol claro indicando que variable falta,
//     en que archivo configurarla (.env en local o Variables/Secrets en
//     Cloudflare Pages) y como generarla si es una clave aleatoria.
//   - Jamas refleja ni registra el valor de ningun secreto.

export const CONFIG_ERROR_GUIDANCE = Object.freeze({
  not_configured: {
    message: "Esta función necesita una base de datos conectada (Modo Nodo).",
    hint: "En local, agrega PORTALESS_SQLITE_PATH=./portaless.db en tu archivo .env y reinicia. En Cloudflare Pages, vincula una base D1 con el nombre DB en Settings -> Functions -> D1 database bindings.",
  },
  storage_not_configured: {
    message: "No hay almacenamiento persistente configurado en este nodo.",
    hint: "Define PORTALESS_SQLITE_PATH=./portaless.db en tu archivo .env (local/Docker) o vincula la base D1 como DB en Cloudflare Pages.",
  },
  webhook_secret_key_not_configured: {
    message: "Falta configurar la clave de cifrado para guardar secretos de webhooks.",
    hint: "Define PORTALESS_WEBHOOK_SECRET_KEY (mínimo 32 caracteres) en tu archivo .env (local) o en Settings -> Environment variables (Secret) en Cloudflare Pages. Puedes generarla con: node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\"",
  },
  backup_code_secret_not_configured: {
    message: "Falta configurar el secreto del servidor para los códigos de respaldo 2FA.",
    hint: "Define PORTALESS_BACKUP_CODE_SECRET (mínimo 32 caracteres) en tu archivo .env (local) o en Settings -> Environment variables (Secret) en Cloudflare Pages. Puedes generarlo con: node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\"",
  },
  public_origin_not_configured: {
    message: "Falta definir la dirección pública (URL) de tu sitio.",
    hint: "Agrega PORTALESS_PUBLIC_URL=https://tu-sitio.com (o http://localhost:3000 en local) en tu archivo .env o en Variables de entorno de Cloudflare Pages.",
  },
  server_misconfigured: {
    message: "Falta una variable de entorno obligatoria en el servidor.",
    hint: "Revisa tu archivo .env (local) o Settings -> Environment variables (Cloudflare Pages) y verifica variables requeridas como IP_HASH_SALT o PORTALESS_PUBLIC_URL. Para generar una sal aleatoria: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"",
  },
});

/**
 * Construye el cuerpo JSON estandar para un error de configuracion.
 * Conserva `error` exacto y anade `message` + `hint` accionables.
 */
export function configErrorPayload(errorCode, overrides = {}) {
  const base = CONFIG_ERROR_GUIDANCE[errorCode] ?? CONFIG_ERROR_GUIDANCE.server_misconfigured;
  return {
    error: errorCode,
    message: overrides.message ?? base.message,
    hint: overrides.hint ?? base.hint,
  };
}
