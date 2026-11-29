import {
  formatConfirmationEmail,
  formatNewsletterEmail,
  stripMarkdownToText,
  type FormattedEmail,
} from "@portaless/newsletter-plugin";
import { renderSafeMarkdown } from "./publications";
import { validatePublicHttpsOrigin } from "../../functions/_shared/posse-client.js";

export type NewsletterProvider = "resend" | "postmark" | "webhook";

export interface NewsletterProviderConfig {
  provider: NewsletterProvider;
  fromEmail: string;
  fromName?: string;
  endpointUrl?: string;
  apiKey?: string;
}

export interface NewsletterSendMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

export interface NewsletterDeliveryResult {
  ok: boolean;
  status: number;
  providerMessageId?: string;
  error?: string;
}

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/;

export function normalizeSubscriberEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254) return null;
  if (!EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

export function isValidFromEmail(raw: unknown): boolean {
  return normalizeSubscriberEmail(raw) !== null;
}

export function isValidNewsletterProvider(raw: unknown): raw is NewsletterProvider {
  return raw === "resend" || raw === "postmark" || raw === "webhook";
}

export function validateNewsletterConfigInput(
  input: Partial<NewsletterProviderConfig>,
  options: { requireApiKey?: boolean } = {},
): { ok: true; config: NewsletterProviderConfig } | { ok: false; error: string } {
  if (!isValidNewsletterProvider(input.provider)) {
    return { ok: false, error: "Proveedor inválido. Usa resend, postmark o webhook." };
  }
  const fromEmail = normalizeSubscriberEmail(input.fromEmail);
  if (!fromEmail) {
    return { ok: false, error: "fromEmail inválido." };
  }
  const fromName = typeof input.fromName === "string" ? input.fromName.trim().slice(0, 120) : "";
  let endpointUrl = "";
  if (input.provider === "webhook") {
    const check = validatePublicHttpsOrigin(String(input.endpointUrl || ""));
    if (!check) {
      return { ok: false, error: "endpointUrl inválido para webhook (debe ser HTTPS público)." };
    }
    endpointUrl = String(input.endpointUrl || "").trim();
  } else if (typeof input.endpointUrl === "string" && input.endpointUrl.trim()) {
    const check = validatePublicHttpsOrigin(input.endpointUrl.trim());
    if (!check) {
      return { ok: false, error: "endpointUrl inválido (debe ser HTTPS público)." };
    }
    endpointUrl = input.endpointUrl.trim();
  }
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (options.requireApiKey && input.provider !== "webhook" && !apiKey) {
    return { ok: false, error: "apiKey requerida para Resend o Postmark." };
  }
  return {
    ok: true,
    config: {
      provider: input.provider,
      fromEmail,
      fromName: fromName || undefined,
      endpointUrl: endpointUrl || undefined,
      apiKey: apiKey || undefined,
    },
  };
}

export function buildPublicationNewsletterEmail(input: {
  title: string;
  slug: string;
  description?: string;
  bodyMarkdown: string;
  siteTitle: string;
  siteUrl: string;
  unsubscribeUrl: string;
}): FormattedEmail {
  const bodyHtml = renderSafeMarkdown(input.bodyMarkdown || "");
  const bodyText = stripMarkdownToText(input.bodyMarkdown || "");
  return formatNewsletterEmail({
    title: input.title,
    slug: input.slug,
    description: input.description,
    bodyHtml,
    bodyText,
    siteTitle: input.siteTitle,
    siteUrl: input.siteUrl,
    unsubscribeUrl: input.unsubscribeUrl,
  });
}

export function buildConfirmationNewsletterEmail(input: {
  siteTitle: string;
  siteUrl: string;
  confirmUrl: string;
  unsubscribeUrl: string;
}): FormattedEmail {
  return formatConfirmationEmail(input);
}

function formatFromHeader(fromEmail: string, fromName?: string): string {
  const cleanName = String(fromName || "").replace(/[\r\n"<>]/g, "").trim();
  return cleanName ? `${cleanName} <${fromEmail}>` : fromEmail;
}

export async function sendEmailViaProvider(
  config: NewsletterProviderConfig,
  message: NewsletterSendMessage,
  fetchImpl: typeof fetch = fetch,
): Promise<NewsletterDeliveryResult> {
  const fromHeader = formatFromHeader(config.fromEmail, config.fromName);

  if (config.provider === "resend") {
    if (!config.apiKey) {
      return { ok: false, status: 501, error: "Falta apiKey de Resend" };
    }
    const url = config.endpointUrl
      ? `${config.endpointUrl.replace(/\/+$/, "")}/emails`
      : "https://api.resend.com/emails";
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: fromHeader,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        headers: message.headers,
      }),
    });
    const data = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) {
      return { ok: false, status: res.status, error: String(data.message || data.error || `HTTP ${res.status}`) };
    }
    return { ok: true, status: res.status, providerMessageId: typeof data.id === "string" ? data.id : undefined };
  }

  if (config.provider === "postmark") {
    if (!config.apiKey) {
      return { ok: false, status: 501, error: "Falta apiKey de Postmark" };
    }
    const url = config.endpointUrl
      ? `${config.endpointUrl.replace(/\/+$/, "")}/email`
      : "https://api.postmarkapp.com/email";
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "x-postmark-server-token": config.apiKey,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        From: fromHeader,
        To: message.to,
        Subject: message.subject,
        HtmlBody: message.html,
        TextBody: message.text,
        Headers: Object.entries(message.headers).map(([Name, Value]) => ({ Name, Value })),
      }),
    });
    const data = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) {
      return { ok: false, status: res.status, error: String(data.Message || `HTTP ${res.status}`) };
    }
    return { ok: true, status: res.status, providerMessageId: typeof data.MessageID === "string" ? data.MessageID : undefined };
  }

  if (config.provider === "webhook") {
    if (!config.endpointUrl) {
      return { ok: false, status: 501, error: "Falta endpointUrl para webhook" };
    }
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (config.apiKey) {
      headers.authorization = `Bearer ${config.apiKey}`;
    }
    const res = await fetchImpl(config.endpointUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        from: fromHeader,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        headers: message.headers,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, status: res.status, error: text.slice(0, 200) || `HTTP ${res.status}` };
    }
    return { ok: true, status: res.status };
  }

  return { ok: false, status: 400, error: "Proveedor no soportado" };
}
