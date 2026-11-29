export interface FormattedEmail {
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

export interface ConfirmationEmailInput {
  siteTitle: string;
  siteUrl: string;
  confirmUrl: string;
  unsubscribeUrl: string;
}

export interface NewsletterEmailInput {
  title: string;
  slug: string;
  description?: string;
  bodyHtml: string;
  bodyText: string;
  siteTitle: string;
  siteUrl: string;
  unsubscribeUrl: string;
}

export function escapeHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeSiteUrl(raw: string): string {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return "https://localhost";
}

export function stripMarkdownToText(markdown: string): string {
  return String(markdown || "")
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?/g, "").trim())
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>-]{1,3}/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatConfirmationEmail(input: ConfirmationEmailInput): FormattedEmail {
  const siteTitle = String(input.siteTitle || "Portaless").trim() || "Portaless";
  const siteUrl = normalizeSiteUrl(input.siteUrl);
  const confirmUrl = String(input.confirmUrl || "").trim();
  const unsubscribeUrl = String(input.unsubscribeUrl || "").trim();

  const subject = `Confirma tu suscripción a ${siteTitle}`;
  const html = [
    `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#111827;line-height:1.6;">`,
    `<h1 style="font-size:20px;margin:0 0 12px;">Confirma tu suscripción</h1>`,
    `<p>Has solicitado recibir nuevas publicaciones de <strong>${escapeHtml(siteTitle)}</strong> (${escapeHtml(siteUrl)}).</p>`,
    `<p style="margin:24px 0;"><a href="${escapeHtml(confirmUrl)}" style="display:inline-block;padding:12px 20px;background:#111827;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Confirmar suscripción</a></p>`,
    `<p style="font-size:13px;color:#4b5563;">Si el botón no funciona, copia este enlace en tu navegador:<br>${escapeHtml(confirmUrl)}</p>`,
    `<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;">`,
    `<p style="font-size:12px;color:#6b7280;">Si no solicitaste esta suscripción, puedes ignorar este mensaje o <a href="${escapeHtml(unsubscribeUrl)}">darte de baja aquí</a>.</p>`,
    `</div>`,
  ].join("\n");

  const text = [
    `Confirma tu suscripción a ${siteTitle}`,
    "",
    `Has solicitado recibir nuevas publicaciones de ${siteTitle} (${siteUrl}).`,
    "",
    `Confirma aquí: ${confirmUrl}`,
    "",
    `Si no solicitaste esta suscripción, ignora este correo o date de baja en: ${unsubscribeUrl}`,
  ].join("\n");

  return {
    subject,
    html,
    text,
    headers: {
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

export function formatNewsletterEmail(input: NewsletterEmailInput): FormattedEmail {
  const siteTitle = String(input.siteTitle || "Portaless").trim() || "Portaless";
  const siteUrl = normalizeSiteUrl(input.siteUrl);
  const canonicalUrl = `${siteUrl}/blog/${encodeURIComponent(input.slug)}/`;
  const title = String(input.title || input.slug).trim();
  const description = String(input.description || "").trim();
  const unsubscribeUrl = String(input.unsubscribeUrl || "").trim();

  const subject = `${title} — ${siteTitle}`;
  const html = [
    `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:640px;margin:0 auto;padding:24px;color:#111827;line-height:1.65;">`,
    `<p style="font-size:12px;text-transform:uppercase;letter-spacing:0.06em;color:#6b7280;margin:0 0 8px;">${escapeHtml(siteTitle)}</p>`,
    `<h1 style="font-size:24px;margin:0 0 8px;"><a href="${escapeHtml(canonicalUrl)}" style="color:#111827;text-decoration:none;">${escapeHtml(title)}</a></h1>`,
    description ? `<p style="font-size:16px;color:#4b5563;margin:0 0 20px;">${escapeHtml(description)}</p>` : "",
    `<div class="newsletter-body">${input.bodyHtml}</div>`,
    `<hr style="border:none;border-top:1px solid #e5e7eb;margin:28px 0 16px;">`,
    `<p style="font-size:12px;color:#6b7280;">Publicado en <a href="${escapeHtml(canonicalUrl)}">${escapeHtml(canonicalUrl)}</a> · <a href="${escapeHtml(unsubscribeUrl)}">Darse de baja en 1 clic</a></p>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join("\n");

  const text = [
    title,
    description ? `\n${description}` : "",
    "",
    input.bodyText,
    "",
    `---`,
    `Leer en la web: ${canonicalUrl}`,
    `Darse de baja: ${unsubscribeUrl}`,
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  return {
    subject,
    html,
    text,
    headers: {
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}
