/**
 * Admin dashboard language (ES/EN). Pure module: zero dependencies, no DOM.
 * The shell controller applies these strings via `data-admin-i18n` attributes.
 */

export type AdminLang = "es" | "en";

export const ADMIN_LANGS: readonly AdminLang[] = ["es", "en"];
export const ADMIN_LANG_STORAGE_KEY = "portaless.admin.lang";
export const ADMIN_LANG_EVENT = "portaless:admin-lang-change";
export const DEFAULT_ADMIN_LANG: AdminLang = "es";

export const ADMIN_LANG_NAMES: Record<AdminLang, string> = {
  es: "Español",
  en: "English",
};

const ES = {
  "lang.label": "Idioma",
  "lang.menu": "Seleccionar idioma",
  "group.editorial": "Editorial",
  "group.site": "Sitio",
  "group.server": "Nodo y operación",
  "group.trust": "Confianza y protocolo",
  "nav.dashboard": "Escritorio",
  "nav.publications": "Publicaciones",
  "nav.pub-drafts": "Borradores",
  "nav.pub-scheduled": "Programadas",
  "nav.pub-manual": "Publicación Manual",
  "nav.pub-review": "Revisar Publicaciones",
  "nav.flairs": "Flairs / Temas",
  "nav.pages": "Páginas",
  "nav.editor": "Editor Visual",
  "nav.appearance": "Apariencia",
  "nav.plugins": "Plugins y firmas",
  "nav.updates": "Actualizaciones",
  "nav.wizard": "Asistente inicial",
  "nav.agent-policy": "Límites de agentes IA",
  "nav.newsletter": "Newsletter",
  "nav.webmentions": "Webmentions",
  "nav.federation": "Federación (did:apw)",
  "nav.publish": "Publicar a GitHub Pages",
  "nav.security": "Seguridad y Gatekeeper",
  "nav.users": "Usuarios y roles",
  "nav.permissions": "Centro de Permisos",
  "nav.agents": "Acceso de agentes",
  "nav.backup": "Backups del nodo",
  "nav.settlement": "Liquidaciones",
  "nav.email": "Email transaccional",
  "nav.analytics": "Analytics",
  "nav.recents": "Actividad reciente",
  "nav.node-certificates": "Certificados del nodo",
  "nav.trust-svri": "SVRI",
  "nav.trust-hsvr": "HSVR",
  "nav.witness-index": "Portaless Index (Witness)",
  "nav.authorized-agents": "Agentes autorizados",
  "nav.authorized-escrow": "Proveedores Escrow",
  "nav.wizard-rotate": "Rotar identidad del nodo",
  "top.viewSite": "Ir a portal en vivo",
  "view.published.title": "Publicaciones",
  "view.published.desc": "Artículos ya publicados en tu sitio.",
  "view.drafts.title": "Borradores",
  "view.drafts.desc": "Borradores locales sin sincronizar y archivos con draft: true.",
  "view.scheduled.title": "Programadas",
  "view.scheduled.desc": "Publicaciones con fecha futura, en orden cronológico.",
  "view.review.title": "Revisar Publicaciones",
  "view.review.desc": "Publicaciones automáticas de agentes IA pendientes de revisión humana.",
  "view.loading": "Cargando…",
  "view.connect": "Conecta GitHub Directo o inicia sesión en un nodo para ver tus publicaciones.",
  "view.error": "No se pudieron cargar las publicaciones.",
  "empty.published": "Todavía no hay publicaciones publicadas.",
  "empty.drafts": "No tienes borradores.",
  "empty.scheduled": "No tienes publicaciones programadas para hoy.",
  "empty.review": "No hay publicaciones automatizadas pendientes de revisión.",
  "status.published": "Publicada",
  "status.draft": "Borrador",
  "status.scheduled": "Programada",
  "status.localDraft": "Local sin sincronizar",
  "prov.manual": "Manual",
  "prov.revisada": "Revisada",
  "prov.auto": "Auto",
  "action.edit": "Editar",
  "action.viewLive": "Ver en vivo",
  "action.continue": "Continuar",
  "action.discard": "Descartar",
  "action.delete": "Eliminar",
  "action.review": "Revisar y corregir",
  "action.cancel": "Cancelar",
  "action.confirmDiscard": "Confirmar descarte",
  "confirm.discard": "¿Descartar este borrador local? No se puede deshacer.",
  "meta.agent": "Agente",
  "meta.apwc": "APWC",
  "meta.date": "Fecha",
  "meta.scheduledFor": "Programada para",
  "flairs.title": "Flairs / Temas",
  "flairs.desc": "Usos de cada flair en tus publicaciones. Renombra o fusiona en lote.",
  "flairs.count": "publicaciones",
  "flairs.filter": "Ver artículos",
  "flairs.rename": "Renombrar / Fusionar",
  "flairs.empty": "Aún no hay flairs en tus publicaciones.",
  "flairs.newName": "Nuevo nombre (o flair existente para fusionar)",
  "flairs.preview": "Previsualizar cambios",
  "flairs.affected": "Archivos afectados",
  "flairs.apply": "Aplicar cambios",
  "flairs.none": "Ningún archivo cambia.",
  "flairs.nodeUnavailable": "Este nodo no expone un endpoint de renombrado en lote; usa Modo GitHub Directo.",
  "flairs.done": "Flair actualizado.",
  "desk.draftsLink": "Ver Borradores",
} as const;

export type AdminI18nKey = keyof typeof ES;

const EN: Record<AdminI18nKey, string> = {
  "lang.label": "Language",
  "lang.menu": "Select language",
  "group.editorial": "Editorial",
  "group.site": "Site",
  "group.server": "Node & operations",
  "group.trust": "Trust & protocol",
  "nav.dashboard": "Dashboard",
  "nav.publications": "Publications",
  "nav.pub-drafts": "Drafts",
  "nav.pub-scheduled": "Scheduled",
  "nav.pub-manual": "Manual Publication",
  "nav.pub-review": "Review Publications",
  "nav.flairs": "Flairs",
  "nav.pages": "Pages",
  "nav.editor": "Visual Editor",
  "nav.appearance": "Appearance",
  "nav.plugins": "Plugins & signatures",
  "nav.updates": "Updates",
  "nav.wizard": "Setup wizard",
  "nav.agent-policy": "AI agent limits",
  "nav.newsletter": "Newsletter",
  "nav.webmentions": "Webmentions",
  "nav.federation": "Federation (did:apw)",
  "nav.publish": "Publish to GitHub Pages",
  "nav.security": "Security & Gatekeeper",
  "nav.users": "Users & roles",
  "nav.permissions": "Permissions Center",
  "nav.agents": "Agent access",
  "nav.backup": "Node backups",
  "nav.settlement": "Settlements",
  "nav.email": "Transactional email",
  "nav.analytics": "Analytics",
  "nav.recents": "Recent activity",
  "nav.node-certificates": "Node certificates",
  "nav.trust-svri": "SVRI",
  "nav.trust-hsvr": "HSVR",
  "nav.witness-index": "Portaless Index (Witness)",
  "nav.authorized-agents": "Authorized agents",
  "nav.authorized-escrow": "Escrow providers",
  "nav.wizard-rotate": "Rotate node identity",
  "top.viewSite": "Go to live site",
  "view.published.title": "Publications",
  "view.published.desc": "Articles already published on your site.",
  "view.drafts.title": "Drafts",
  "view.drafts.desc": "Unsynced local drafts and files marked draft: true.",
  "view.scheduled.title": "Scheduled",
  "view.scheduled.desc": "Publications with a future date, in chronological order.",
  "view.review.title": "Review Publications",
  "view.review.desc": "Automatic AI-agent publications awaiting human review.",
  "view.loading": "Loading…",
  "view.connect": "Connect GitHub Direct or sign in to a node to see your publications.",
  "view.error": "Publications could not be loaded.",
  "empty.published": "There are no published publications yet.",
  "empty.drafts": "You have no drafts.",
  "empty.scheduled": "You have no publications scheduled for today.",
  "empty.review": "There are no automated publications pending review.",
  "status.published": "Published",
  "status.draft": "Draft",
  "status.scheduled": "Scheduled",
  "status.localDraft": "Local, unsynced",
  "prov.manual": "Manual",
  "prov.revisada": "Reviewed",
  "prov.auto": "Auto",
  "action.edit": "Edit",
  "action.viewLive": "View live",
  "action.continue": "Continue",
  "action.discard": "Discard",
  "action.delete": "Delete",
  "action.review": "Review and correct",
  "action.cancel": "Cancel",
  "action.confirmDiscard": "Confirm discard",
  "confirm.discard": "Discard this local draft? This cannot be undone.",
  "meta.agent": "Agent",
  "meta.apwc": "APWC",
  "meta.date": "Date",
  "meta.scheduledFor": "Scheduled for",
  "flairs.title": "Flairs",
  "flairs.desc": "How often each flair is used across your publications. Rename or merge in bulk.",
  "flairs.count": "publications",
  "flairs.filter": "Show articles",
  "flairs.rename": "Rename / Merge",
  "flairs.empty": "No flairs in your publications yet.",
  "flairs.newName": "New name (or an existing flair to merge)",
  "flairs.preview": "Preview changes",
  "flairs.affected": "Affected files",
  "flairs.apply": "Apply changes",
  "flairs.none": "No file changes.",
  "flairs.nodeUnavailable": "This node has no bulk-rename endpoint; use GitHub Direct mode.",
  "flairs.done": "Flair updated.",
  "desk.draftsLink": "View Drafts",
};

export const ADMIN_I18N: Record<AdminLang, Record<AdminI18nKey, string>> = {
  es: ES,
  en: EN,
};

export function resolveAdminLang(raw: unknown): AdminLang {
  return raw === "en" || raw === "es" ? raw : DEFAULT_ADMIN_LANG;
}

type StorageLike = { getItem(k: string): string | null; setItem(k: string, v: string): void };

export function readAdminLang(storage: StorageLike | null | undefined): AdminLang {
  try {
    return resolveAdminLang(storage?.getItem(ADMIN_LANG_STORAGE_KEY));
  } catch {
    return DEFAULT_ADMIN_LANG;
  }
}

export function writeAdminLang(storage: StorageLike | null | undefined, lang: AdminLang): void {
  try {
    storage?.setItem(ADMIN_LANG_STORAGE_KEY, resolveAdminLang(lang));
  } catch {
    // storage unavailable: preference is session-only
  }
}

export function adminT(lang: AdminLang, key: string): string {
  const dict = ADMIN_I18N[resolveAdminLang(lang)] as Record<string, string>;
  return dict[key] ?? (ADMIN_I18N.es as Record<string, string>)[key] ?? key;
}

/** Trigger label: `Idioma: Español ▴` / `Language: English ▴`. */
export function adminLangButtonLabel(lang: AdminLang): string {
  return `${adminT(lang, "lang.label")}: ${ADMIN_LANG_NAMES[resolveAdminLang(lang)]} ▴`;
}
