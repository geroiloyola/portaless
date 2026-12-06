// Codigos de respaldo 2FA (v0.11.0, Fase 1B).
//
//   GET  /admin/api/2fa/backup-codes  -> { remaining, total }
//   POST /admin/api/2fa/backup-codes  -> genera 10 codigos nuevos, UNA sola vez
//
// Reglas:
//   - Los codigos se devuelven solo en la respuesta que los crea. En la base
//     queda unicamente SHA-256(codigo normalizado) en `totp_backup_codes`.
//   - Regenerar invalida todos los codigos previos no usados (y conserva el
//     registro de los ya usados como historial).
//   - El consumo de un codigo ocurre en el flujo de login 2FA
//     (functions/admin/login-mfa.js -> AuthService.completeMfaLogin), de forma
//     atomica: un segundo intento con el mismo codigo falla.

import { canReadAdmin, resolveUserId } from "../../../../src/lib/rbac.ts";
import { configErrorPayload } from "../../../_shared/config-errors.js";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import {
  BACKUP_CODE_COUNT,
  createTotpBackupCodesStore,
  generateBackupCodes,
} from "../../../_shared/totp-backup-codes.js";

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    })
  );
}

function resolveTargetUser(context) {
  const user = context?.data?.user;
  if (!user) return null;
  if (!canReadAdmin(user.role)) return null;
  const userId = resolveUserId(user);
  if (!userId) return null;
  return { ...user, userId };
}

export async function onRequestGet(context) {
  const target = resolveTargetUser(context);
  if (!target) return json({ error: "unauthenticated" }, 401);

  const store = await createTotpBackupCodesStore(context?.env ?? {});
  if (!store) return json(configErrorPayload("not_configured"), 501);

  const remaining = await store.remaining(target.userId);
  return json({ remaining, total: BACKUP_CODE_COUNT });
}

export async function onRequestPost(context) {
  const target = resolveTargetUser(context);
  if (!target) return json({ error: "unauthenticated" }, 401);

  const store = await createTotpBackupCodesStore(context?.env ?? {});
  if (!store) return json(configErrorPayload("not_configured"), 501);

  const codes = generateBackupCodes(BACKUP_CODE_COUNT);
  await store.replaceForUser(target.userId, codes);

  // Unica respuesta que contiene los codigos en claro.
  return json({ codes, remaining: codes.length, total: BACKUP_CODE_COUNT }, 201);
}
