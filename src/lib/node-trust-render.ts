import { escapeHtml } from "./publications";
export function renderNodeTrustHtml(nodeTrust: any): string {
  if (!nodeTrust?.certificates?.length) return "";
  const labels = nodeTrust.certificates.map((cert: any) => `${cert.issuerName} · ${cert.issuedAt}`).join(" / ");
  return `<p class="node-certificate-status"><a href="/did.json">Node audit · ${escapeHtml(labels)}</a> · ${escapeHtml(nodeTrust.disclaimer)}</p>`;
}
