// Actionable, human-friendly configuration error payloads (v1.0.1).
//
// Compatibility contract:
//   - Preserves the exact machine `error` code so existing tests and clients keep working.
//   - Adds clear English `message` and `hint` fields explaining which environment variable
//     is missing, where to set it (.env locally or Environment Variables/Secrets in
//     Cloudflare Pages), and how to generate a random key when applicable.
//   - Never reflects or logs any secret value.

export const CONFIG_ERROR_GUIDANCE = Object.freeze({
  not_configured: {
    message: "This feature requires a connected database (local Docker/Node or Cloudflare Pages with D1).",
    hint: "Locally, add PORTALESS_SQLITE_PATH=./portaless.db to your .env file and restart. On Cloudflare Pages, bind a D1 database named DB under Settings -> Functions -> D1 database bindings.",
  },
  storage_not_configured: {
    message: "No database is configured to save data on this site.",
    hint: "Set PORTALESS_SQLITE_PATH=./portaless.db in your .env file (local/Docker) or bind a D1 database as DB on Cloudflare Pages.",
  },
  webhook_secret_key_not_configured: {
    message: "The encryption key for storing webhook secrets is not configured.",
    hint: "Set PORTALESS_WEBHOOK_SECRET_KEY (at least 32 characters) in your .env file (local) or under Settings -> Environment variables (Secret) on Cloudflare Pages. Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\" (or generate any random 32+ character string with a password manager).",
  },
  backup_code_secret_not_configured: {
    message: "The server secret for 2FA backup codes is not configured.",
    hint: "Set PORTALESS_BACKUP_CODE_SECRET (at least 32 characters) in your .env file (local) or under Settings -> Environment variables (Secret) on Cloudflare Pages. Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\" (or generate any random 32+ character string with a password manager).",
  },
  public_origin_not_configured: {
    message: "Your site's public URL is not configured.",
    hint: "Add PORTALESS_PUBLIC_URL=https://your-site.example (or http://localhost:3000 locally) to your .env file or Cloudflare Pages Environment variables.",
  },
  server_misconfigured: {
    message: "A required server environment variable is missing.",
    hint: "Check your .env file (local) or Settings -> Environment variables (Cloudflare Pages) for required variables such as IP_HASH_SALT (used for anonymous community voting) or PORTALESS_PUBLIC_URL. Generate a random salt with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\" (or generate any random 32+ character string with a password manager).",
  },
});

/**
 * Builds the standard JSON payload for a configuration error.
 * Preserves the exact `error` code and attaches actionable `message` + `hint`.
 */
export function configErrorPayload(errorCode, overrides = {}) {
  const base = CONFIG_ERROR_GUIDANCE[errorCode] ?? CONFIG_ERROR_GUIDANCE.server_misconfigured;
  return {
    error: errorCode,
    message: overrides.message ?? base.message,
    hint: overrides.hint ?? base.hint,
  };
}
