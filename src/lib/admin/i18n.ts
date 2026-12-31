/**
 * Native 4-language i18n for /admin/ (en, es, zh, pt) — zero dependencies.
 *
 * - Default language: "en" (English).
 * - Persists user choice in localStorage ("portaless_admin_lang").
 * - First visit detects navigator.language (es* -> es, zh* -> zh, pt* -> pt, else en).
 * - Flat dictionary structure: adding another language (fr, de, ja, ...) is copying `en`
 *   and translating its values.
 * - Safe DOM updates only (textContent and setAttribute, strict CSP A-07).
 */

export const ADMIN_UI_LANG_STORAGE_KEY = "portaless_admin_lang";
export const ADMIN_UI_LANG_EVENT = "portaless:admin-ui-lang-changed";

export const ADMIN_UI_LANGS = ["en", "es", "zh", "pt"] as const;
export type AdminUiLang = (typeof ADMIN_UI_LANGS)[number];

export const ADMIN_UI_LANG_LABELS: Record<AdminUiLang, string> = {
  en: "English",
  es: "Español",
  zh: "中文",
  pt: "Português",
};

const EN_DICT = {
  "lang.selectLabel": "Admin language",

  "daily.heading": "Daily tasks",
  "daily.writePost": "Write a post",
  "daily.writePostDesc": "Draft or publish articles and updates.",
  "daily.editPages": "Edit pages",
  "daily.editPagesDesc": "Update your home page and site sections.",
  "daily.customizeLook": "Customize look & menu",
  "daily.customizeLookDesc": "Change colors, theme, and top navigation.",
  "daily.viewSite": "View my site",
  "daily.viewSiteDesc": "Open your live website in a new tab.",
  "daily.advancedSummary": "Advanced & site settings",
  "daily.plugins": "Plugins",
  "daily.agentPolicy": "Agent Policy",
  "daily.authorizedAgents": "Authorized Agents",
  "daily.updates": "Updates",
  "daily.permissionsApiKeys": "Permissions & API Keys",
  "daily.federationWebhooks": "Federation & Webhooks",
  "daily.security2fa": "Security / 2FA",
  "daily.trustDid": "Trust / DID",

  "pub.title": "Title",
  "pub.titlePlaceholder": "Article title",
  "pub.summary": "Summary",
  "pub.summaryPlaceholder": "Short summary for listings and search previews",
  "pub.topics": "Topics / tags (comma-separated)",
  "pub.topicsPlaceholder": "guide, news, notes",
  "pub.status": "Status",
  "pub.statusDraft": "Draft",
  "pub.statusPublished": "Published",
  "pub.language": "Language",
  "pub.advancedOptions": "Advanced options",
  "pub.slug": "URL path (slug)",
  "pub.schedule": "Schedule publication (optional)",
  "pub.clearSchedule": "Clear schedule",
  "pub.repostSummary": "Repost / Quote / Reply (optional)",
  "pub.provenanceSummary": "Declared provenance & execution metadata",
  "pub.insertImage": "Insert image (PNG, JPEG, WebP · max 4 MiB)",

  "login.title": "Portaless Admin",
  "login.subtitle": "Sign in with your administrator username and password.",
  "login.username": "Username",
  "login.password": "Password",
  "login.submit": "Sign in",
  "login.error": "Incorrect username or password. Check your credentials and try again.",

  "agents.title": "Authorized Agents",
  "agents.subtitle":
    "Manage AI agents allowed to report verification checks for your site. Proving identity (Web Bot Auth) is separate from authorization — an agent can only report here after you approve it below.",
  "agents.loading": "Loading authorized agents…",
  "agents.formTitle": "Authorize an agent",
  "agents.keyId": "Agent Key ID",
  "agents.signatureUrl": "Signature Agent URL",
  "agents.displayName": "Display name",
  "agents.submit": "Authorize agent",
  "agents.empty": "No authorized agents yet.",
  "agents.active": "Active",
  "agents.revoked": "Revoked",
  "agents.revoke": "Revoke",

  "appearance.publicLocalesTitle": "Public site languages",
  "appearance.publicLocalesDesc":
    "Add 2 or more languages to show a language switcher in your public header. Leave empty or with 1 language to keep the header unchanged.",
  "appearance.publicLocalesAdd": "+ Add language",
  "appearance.publicLocalesCode": "Code (e.g. en, es, fr, zh, pt)",
  "appearance.publicLocalesLabel": "Visible label (e.g. Français)",
  "appearance.publicLocalesUrl": "Base URL (e.g. /fr/)",
  "appearance.publicLocalesRemove": "Remove",
  "appearance.themeValidationError": "Theme settings did not pass safety validation.",

  "publish.savingToGithub": "Saving to GitHub…",
  "publish.savedToGithub": "Saved to GitHub. Your live site updates automatically in about 1 minute.",
  "publish.savedToGithubWithFile":
    "Saved to GitHub ({filePath}). Your live site updates automatically in about 1 minute.",
  "publish.viewLivePage": "View live page",
  "publish.watchActions": "Watch publish progress on GitHub Actions",

  "error.network.message": "Could not connect to the server. Check your internet connection and try again.",
  "error.unauthorized.message": "Your session expired. Sign in again to continue.",
  "error.forbidden.message": "Your account does not have permission to perform this action.",
  "error.not_found.message": "The requested item could not be found.",
  "error.conflict.message": "This item changed since you opened it. Reload or save a copy before retrying.",
  "error.rate_limited.message": "Too many requests right now. Wait a moment and try again.",
  "error.invalid_credentials.message": "Incorrect username or password.",

  "error.not_configured.message":
    "This feature requires a connected database (local Docker/Node or Cloudflare Pages with D1).",
  "error.not_configured.hint":
    "Locally, add PORTALESS_SQLITE_PATH=./portaless.db to your .env file and restart. On Cloudflare Pages, bind a D1 database named DB under Settings -> Functions -> D1 database bindings.",
  "error.storage_not_configured.message": "No database is configured to save data on this site.",
  "error.storage_not_configured.hint":
    "Set PORTALESS_SQLITE_PATH=./portaless.db in your .env file (local/Docker) or bind a D1 database as DB on Cloudflare Pages.",
  "error.webhook_secret_key_not_configured.message":
    "The encryption key for storing webhook secrets is not configured.",
  "error.webhook_secret_key_not_configured.hint":
    "Set PORTALESS_WEBHOOK_SECRET_KEY (at least 32 characters) in your .env file or Cloudflare Pages Secrets. Generate a random 32+ character string with Node or a password manager.",
  "error.backup_code_secret_not_configured.message":
    "The server secret for 2FA backup codes is not configured.",
  "error.backup_code_secret_not_configured.hint":
    "Set PORTALESS_BACKUP_CODE_SECRET (at least 32 characters) in your .env file or Cloudflare Pages Secrets. Generate a random 32+ character string with Node or a password manager.",
  "error.public_origin_not_configured.message": "Your site's public URL is not configured.",
  "error.public_origin_not_configured.hint":
    "Add PORTALESS_PUBLIC_URL=https://your-site.example (or http://localhost:3000 locally) to your .env file or Cloudflare Pages Environment variables.",
  "error.server_misconfigured.message": "A required server environment variable is missing.",
  "error.server_misconfigured.hint":
    "Check your .env file or Cloudflare Pages Environment variables for required values such as IP_HASH_SALT (used for anonymous community voting) or PORTALESS_PUBLIC_URL.",

  "mode.label": "Interface mode",
  "mode.simple": "Simple",
  "mode.pro": "Advanced",
  "mode.switchedSimple": "Switched to Simple mode.",
  "mode.switchedPro": "Switched to Advanced mode.",
  "daily.viewSiteShort": "View site",
  "desk.simpleRecent": "Recent",
  "pub.backToPosts": "Posts",
  "pub.savedLocal": "Saved on this device",
  "pub.publishAction": "Publish",
  "pub.saveDraftAction": "Save draft",
  "pages.defaultHomeTitle": "Home page",

  "dock.navLabel": "Mobile quick navigation",
  "dock.home": "Home",
  "dock.write": "Write",
  "dock.pages": "Pages",
  "dock.look": "Look",

  "autosave.savedLocal": "Draft saved on this device.",
  "autosave.recoveryPrompt": "A newer local draft was found on this device.",
  "autosave.restoreBtn": "Restore local draft",
  "autosave.discardBtn": "Discard",
  "autosave.restored": "Local draft restored.",
  "autosave.discarded": "Local draft discarded.",
  "autosave.offlineSaved": "You appear offline. Your draft is saved on this device and ready to retry when reconnected.",

  "toast.dismiss": "Dismiss notification",
  "daily.backups": "Backups",
  "nav.backups": "Backups",
  "backups.title": "Backups & Restore",
  "backups.subtitle": "Validate and restore your site content and appearance from a Portaless JSON backup. Core files are never modified.",
  "backups.step1Title": "1. Select a backup file",
  "backups.step1Badge": "JSON",
  "backups.downloadSample": "Download backup template",
  "backups.step2Title": "2. Dry-run preview",
  "backups.step2Badge": "Verified",
  "backups.coreProtectedNotice": "Core files are protected and will not be touched. Only user-owned content and appearance files are restored.",
  "backups.colCategory": "Category",
  "backups.colCount": "Files",
  "backups.catPosts": "Posts",
  "backups.catPages": "Pages",
  "backups.catAppearance": "Appearance",
  "backups.colSelectedTotal": "Selected total",
  "backups.filesPreview": "Files included in restore",
  "backups.step3Title": "3. Restore selected files",
  "backups.step3Badge": "Safe",
  "backups.restoreBtn": "Restore backup",
  "backups.progressStarting": "Preparing restore…",
  "backups.progressRestoring": "Restoring",
  "backups.progressDone": "Restore complete",
  "backups.toastDownloaded": "Backup template downloaded.",
  "backups.toastInvalid": "The backup file failed validation.",
  "backups.toastDryRunReady": "Dry-run preview verified. Review before restoring.",
  "backups.toastSuccess": "Backup restored successfully.",
  "backups.toastFailed": "Could not restore backup.",
  "publicSync.title": "Publish to Public Site",
  "publicSync.subtitle": "Project only published, sanitized content from your Private Space to your public GitHub Pages repository ($0, fail-closed).",
  "publicSync.nodeNoticeTitle": "Node Mode detected",
  "publicSync.nodeNoticeBody": "The browser $0 Git Bridge uses GitHub Direct. On a self-hosted Node, run npm run sync:public:api with your PORTALESS_PUBLIC_API_KEY.",
  "publicSync.publicRepoWarning": "You are currently editing a public repository. Dual-Repo projection is designed to run from your Private Space towards your Public Site.",
  "publicSync.step1Title": "1. Connect public destination",
  "publicSync.step1Badge": "Config",
  "publicSync.targetRepoLabel": "Public repository (owner/repo)",
  "publicSync.targetRepoHint": "Only sanitized published content is projected here. Core files are never modified.",
  "publicSync.targetBranchLabel": "Target branch",
  "publicSync.deliveryModeLabel": "Delivery mode",
  "publicSync.deliveryModePr": "Pull Request (recommended)",
  "publicSync.deliveryModeDirect": "Direct push to branch",
  "publicSync.directWarning": "Direct mode pushes straight to the target branch without Pull Request review.",
  "publicSync.saveDestination": "Save destination",
  "publicSync.saving": "Saving destination to src/config/public-sync.json…",
  "publicSync.saved": "Destination saved in src/config/public-sync.json.",
  "publicSync.saveError": "Could not save destination configuration.",
  "publicSync.errInvalidTarget": "Enter a valid owner/repo (no '..' or leading '-').",
  "publicSync.errSelfSync": "Target repository cannot be the same as your current repository.",
  "publicSync.errInvalidBranch": "Enter a valid branch name.",
  "publicSync.step2Title": "2. Authorize in GitHub (no terminal)",
  "publicSync.step2Badge": "1-Click",
  "publicSync.step2Hint": "Create a Fine-Grained PAT scoped strictly to your public repository (Contents: Read & write, Pull requests: Read & write) and save it as a repository secret in your Private Space.",
  "publicSync.createPatBtn": "Create publishing key",
  "publicSync.saveSecretBtn": "Save key in my Private Space",
  "publicSync.copySecretName": "Copy PUBLIC_SYNC_TOKEN",
  "publicSync.copied": "Copied",
  "publicSync.installWorkflowBtn": "Install / update workflow in GitHub",
  "publicSync.workflowPreviewLabel": "Workflow template (.github/workflows/publish-to-public.yml)",
  "publicSync.workflowNotInstalled": "Workflow publish-to-public.yml is not installed yet. Install it in 1 click using the link below.",
  "publicSync.step3Title": "3. Preview & publish",
  "publicSync.step3Badge": "Fail-Closed",
  "publicSync.previewReady": "Ready to publish",
  "publicSync.previewDrafts": "Drafts protected",
  "publicSync.previewPrivate": "Private protected",
  "publicSync.previewScheduled": "Scheduled protected",
  "publicSync.refreshPreview": "Refresh preview",
  "publicSync.invalidFrontmatterWarning": "Files with invalid frontmatter will block projection",
  "publicSync.dryRunBtn": "Test without publishing (Dry-Run)",
  "publicSync.publishBtn": "Publish to my public site",
  "publicSync.dispatchingDryRun": "Starting Dry-Run verification in GitHub Actions…",
  "publicSync.dispatchingPublish": "Starting public projection in GitHub Actions…",
  "publicSync.dispatchedDryRun": "Dry-Run dispatched. Checking workflow status…",
  "publicSync.dispatchedPublish": "Projection dispatched. Checking workflow status…",
  "publicSync.dispatchError": "Could not dispatch the public projection workflow.",
  "publicSync.runInProgress": "Workflow running",
  "publicSync.runCompletedOk": "Projection finished cleanly.",
  "publicSync.runCompletedFail": "Projection stopped (fail-closed)",
  "publicSync.openPrLabel": "Open Pull Request in public site:",
  "publicSync.viewActions": "View run in GitHub Actions",
  "publicSync.runsTitle": "Recent projection runs",
  "publicSync.runsEmpty": "No workflow runs recorded yet.",
  "publicSync.colStatus": "Status",
  "publicSync.colDate": "Date",
  "publicSync.colLink": "Details",
  "publicSync.viewRun": "View run",
  "offline.title": "No internet connection",
  "offline.retry": "Try again",

  "applins.breadcrumb": "Applins & Signatures",
  "applins.title": "Applins & signature verification",
  "applins.subtitle":
    "F-Droid-style signed repositories and fail-closed verification (portaless-plugin-signature/v1 and v2 hybrid Ed25519 + ML-DSA-65). No Applin ever receives Official or Certified trust by self-declaration.",
  "applins.runtimeNoticeTitle": "Static host ($0 GitHub Pages) vs. active node",
  "applins.runtimeNoticeBody":
    "On GitHub Pages ($0), the catalog, permissions, and Ed25519 signature verifier run locally in your browser. Adding persistent community repositories and verifying hybrid ML-DSA-65 signatures requires a node with storage (Cloudflare Pages + D1 or local Docker/Node).",
  "applins.reposHeading": "Applins repositories",
  "applins.reposHelp":
    "Subscribe to signed HTTPS repositories (portaless-applins-index/v1). Every community repository pins its publisher DID and SHA-256 fingerprint on first use (TOFU) and never auto-installs.",
  "applins.reposEmpty": "No community repositories added yet.",
  "applins.reposAddUrl": "Repository index URL (HTTPS)",
  "applins.reposAddUrlPlaceholder": "https://applins.example.org/index.json",
  "applins.reposAddName": "Display label (optional)",
  "applins.reposAddNamePlaceholder": "Community Applins",
  "applins.reposAddSubmit": "Verify & add repository",
  "applins.reposRemove": "Remove",
  "applins.reposBuiltIn": "Official (built-in)",
  "applins.reposCommunity": "Community (TOFU pinned)",
  "applins.reposAddedToast": "Repository verified and saved.",
  "applins.reposRemovedToast": "Repository removed.",
  "applins.reposPinLabel": "Pinned fingerprint",
  "applins.reposDidLabel": "Publisher DID",
  "applins.reposVerifiedBadge": "Ed25519 + ML-DSA-65",
  "applins.reposStaticNotice":
    "Showing the built-in official catalog. Connect a node with storage to persist custom repositories.",
  "applins.catalogHeading": "Applins catalog & permissions",
  "applins.catalogHelp":
    "Inspect declared capabilities, isolated-vm sandbox status, and network egress before enabling any Applin.",
  "applins.searchLabel": "Search Applins",
  "applins.searchPlaceholder": "Filter by name, id, or capability…",
  "applins.catAll": "All",
  "applins.catMonetization": "Monetization",
  "applins.catCommunity": "Community",
  "applins.catThemes": "Themes",
  "applins.catTools": "Tools",
  "applins.catalogEmpty": "No Applins match the current filter.",
  "applins.sandboxBadge": "isolated-vm sandbox",
  "applins.egressNone": "egress: none",
  "applins.egressNetwork": "egress: declared network",
  "applins.permissionsLabel": "Capabilities",
  "applins.sigHybridBadge": "v2 hybrid PQC",
  "applins.sigV1Badge": "v1 Ed25519",
  "applins.coreIntegrated": "Built into core",
  "applins.trustDirHeading": "Trust directory",
  "applins.trustDirHelp": "Official signing DIDs pinned in Portaless core:",
  "applins.verifyHeading": "Live signature verifier (v1 & v2)",
  "applins.verifyHelp":
    "Paste a manifest.json and optional plugin-signature.json (v1 Ed25519 or v2 Ed25519 + ML-DSA-65) to verify integrity and trust tier.",
  "applins.manifestLabel": "manifest.json (required for v1; optional for v2)",
  "applins.signatureLabel": "plugin-signature.json (v1 or v2; empty = Community)",
  "applins.verifySubmit": "Verify cryptographic signature",
  "applins.verifyClear": "Clear",
  "applins.verifyResultFallback": "Verification result",
  "applins.openConsole": "Open console",
  "applins.appBreadcrumb": "Applin console",
  "applins.appTitle": "Applin console",
  "applins.appBackLink": "Back to Applins & Signatures",
  "applins.appUnknownId": "Unknown or invalid Applin id.",
  "applins.appRunHeading": "Run in sandbox",
  "applins.appRunHelp":
    "Executes the registered, active Applin on the node. The code never comes from the browser; the sandbox re-verifies the artifact SHA-256 before running.",
  "applins.appPayloadLabel": "Payload (JSON, optional)",
  "applins.appRunSubmit": "Run Applin",
  "applins.appResultHeading": "Result",
  "applins.appStaticNotice":
    "Sandbox execution requires Node mode. On static hosts ($0 GitHub Pages) this console is read-only: catalog, DIDs and capabilities remain inspectable.",
  "applins.appError": "The Applin could not be executed.",
  "applins.installedHeading": "Installed Applins",
  "applins.installedHelp": "Applins registered on this node, with their active permission grants. Execution happens in the isolated-vm sandbox.",
  "applins.installedEmpty": "No Applins installed yet on this node.",
  "applins.installerOff": "HTTP installer disabled (PORTALESS_PLUGIN_INSTALLER). The catalog remains inspectable; installing requires a node with the flag enabled.",
  "applins.activeBadge": "active",
  "applins.inactiveBadge": "inactive",
  "applins.installButton": "Install",
  "applins.installDialogTitle": "Install Applin (HTTP installer)",
  "applins.installManifestLabel": "manifest.json (JSON, with canonical id)",
  "applins.installSignatureLabel": "plugin-signature.json (v2 hybrid envelope)",
  "applins.installCodeLabel": "Plugin code (entry file)",
  "applins.installPasswordLabel": "Admin password (step-up)",
  "applins.installTotpLabel": "TOTP code (if enabled)",
  "applins.installSubmit": "Install Applin",
  "applins.installCancel": "Cancel",
  "applins.installSuccess": "Applin installed.",
  "applins.installFailed": "Installation failed.",
  "applins.installInvalidJson": "Invalid JSON in manifest or signature.",
} as const;

export type AdminUiKey = keyof typeof EN_DICT;

const ES_DICT: Record<AdminUiKey, string> = {
  "lang.selectLabel": "Idioma del panel",

  "daily.heading": "Tareas diarias",
  "daily.writePost": "Escribir una publicación",
  "daily.writePostDesc": "Redacta o publica artículos y novedades.",
  "daily.editPages": "Editar páginas",
  "daily.editPagesDesc": "Actualiza tu portada y las secciones del sitio.",
  "daily.customizeLook": "Personalizar apariencia y menú",
  "daily.customizeLookDesc": "Cambia colores, tema y navegación superior.",
  "daily.viewSite": "Ver mi sitio",
  "daily.viewSiteDesc": "Abre tu sitio público en una pestaña nueva.",
  "daily.advancedSummary": "Opciones avanzadas y ajustes del sitio",
  "daily.plugins": "Plugins",
  "daily.agentPolicy": "Política de agentes",
  "daily.authorizedAgents": "Agentes autorizados",
  "daily.updates": "Actualizaciones",
  "daily.permissionsApiKeys": "Permisos y API Keys",
  "daily.federationWebhooks": "Federación y Webhooks",
  "daily.security2fa": "Seguridad / 2FA",
  "daily.trustDid": "Confianza / DID",

  "pub.title": "Título",
  "pub.titlePlaceholder": "Título del artículo",
  "pub.summary": "Resumen",
  "pub.summaryPlaceholder": "Resumen breve para listados y buscadores",
  "pub.topics": "Temas / etiquetas (separadas por comas)",
  "pub.topicsPlaceholder": "guia, noticias, notas",
  "pub.status": "Estado",
  "pub.statusDraft": "Borrador",
  "pub.statusPublished": "Publicada",
  "pub.language": "Idioma",
  "pub.advancedOptions": "Opciones avanzadas",
  "pub.slug": "Ruta URL (slug)",
  "pub.schedule": "Programar publicación (opcional)",
  "pub.clearSchedule": "Quitar programación",
  "pub.repostSummary": "Repost / Cita / Respuesta (opcional)",
  "pub.provenanceSummary": "Provenance declarada y metadatos de ejecución",
  "pub.insertImage": "Insertar imagen (PNG, JPEG, WebP · máx. 4 MiB)",

  "login.title": "Portaless Admin",
  "login.subtitle": "Inicia sesión con tu usuario y contraseña de administrador.",
  "login.username": "Usuario",
  "login.password": "Contraseña",
  "login.submit": "Iniciar sesión",
  "login.error": "Usuario o contraseña incorrectos. Revisa tus datos e inténtalo de nuevo.",

  "agents.title": "Agentes autorizados",
  "agents.subtitle":
    "Administra los agentes de IA con permiso para reportar verificaciones de tu sitio. Demostrar identidad (Web Bot Auth) es distinto de tener autorización: un agente solo puede reportar después de aprobarlo aquí.",
  "agents.loading": "Cargando agentes autorizados…",
  "agents.formTitle": "Autorizar un agente",
  "agents.keyId": "ID de clave del agente",
  "agents.signatureUrl": "URL de Signature Agent",
  "agents.displayName": "Nombre visible",
  "agents.submit": "Autorizar agente",
  "agents.empty": "Todavía no hay agentes autorizados.",
  "agents.active": "Activo",
  "agents.revoked": "Revocado",
  "agents.revoke": "Revocar",

  "appearance.publicLocalesTitle": "Idiomas del sitio público",
  "appearance.publicLocalesDesc":
    "Añade 2 o más idiomas para mostrar un selector de idioma en la cabecera pública. Con 0 o 1 idioma la cabecera no cambia.",
  "appearance.publicLocalesAdd": "+ Añadir idioma",
  "appearance.publicLocalesCode": "Código (ej. en, es, fr, zh, pt)",
  "appearance.publicLocalesLabel": "Etiqueta visible (ej. Español)",
  "appearance.publicLocalesUrl": "URL base (ej. /es/)",
  "appearance.publicLocalesRemove": "Quitar",
  "appearance.themeValidationError": "Los ajustes del tema no pasaron la validación de seguridad.",

  "publish.savingToGithub": "Guardando en GitHub…",
  "publish.savedToGithub": "Guardado en GitHub. Tu sitio público se actualiza automáticamente en ~1 minuto.",
  "publish.savedToGithubWithFile":
    "Guardado en GitHub ({filePath}). Tu sitio público se actualiza automáticamente en ~1 minuto.",
  "publish.viewLivePage": "Ver página pública",
  "publish.watchActions": "Ver progreso en GitHub Actions",

  "error.network.message": "No se pudo conectar con el servidor. Revisa tu conexión a internet e inténtalo de nuevo.",
  "error.unauthorized.message": "Tu sesión venció. Inicia sesión de nuevo para continuar.",
  "error.forbidden.message": "Tu cuenta no tiene permisos para realizar esta acción.",
  "error.not_found.message": "No se encontró el elemento solicitado.",
  "error.conflict.message": "Este elemento cambió desde que lo abriste. Recarga o guarda una copia antes de reintentar.",
  "error.rate_limited.message": "Demasiadas solicitudes en este momento. Espera unos segundos e inténtalo de nuevo.",
  "error.invalid_credentials.message": "Usuario o contraseña incorrectos.",

  "error.not_configured.message":
    "Esta función requiere una base de datos conectada (Docker/Node local o Cloudflare Pages con D1).",
  "error.not_configured.hint":
    "En local, añade PORTALESS_SQLITE_PATH=./portaless.db en tu archivo .env y reinicia. En Cloudflare Pages, vincula una base D1 llamada DB en Settings -> Functions -> D1 database bindings.",
  "error.storage_not_configured.message": "No hay una base de datos configurada para guardar datos en este sitio.",
  "error.storage_not_configured.hint":
    "Define PORTALESS_SQLITE_PATH=./portaless.db en .env (local/Docker) o vincula una base D1 como DB en Cloudflare Pages.",
  "error.webhook_secret_key_not_configured.message":
    "La clave de cifrado para guardar secretos de webhooks no está configurada.",
  "error.webhook_secret_key_not_configured.hint":
    "Define PORTALESS_WEBHOOK_SECRET_KEY (al menos 32 caracteres) en .env o en Secrets de Cloudflare Pages. Genera una cadena aleatoria de 32+ caracteres con Node o un gestor de contraseñas.",
  "error.backup_code_secret_not_configured.message":
    "El secreto del servidor para códigos de respaldo 2FA no está configurado.",
  "error.backup_code_secret_not_configured.hint":
    "Define PORTALESS_BACKUP_CODE_SECRET (al menos 32 caracteres) en .env o en Secrets de Cloudflare Pages. Genera una cadena aleatoria de 32+ caracteres con Node o un gestor de contraseñas.",
  "error.public_origin_not_configured.message": "La URL pública de tu sitio no está configurada.",
  "error.public_origin_not_configured.hint":
    "Añade PORTALESS_PUBLIC_URL=https://tu-sitio.example (o http://localhost:3000 en local) en .env o en Environment variables de Cloudflare Pages.",
  "error.server_misconfigured.message": "Falta una variable de entorno obligatoria del servidor.",
  "error.server_misconfigured.hint":
    "Revisa .env o Environment variables en Cloudflare Pages para variables como IP_HASH_SALT (usada para votación comunitaria anónima) o PORTALESS_PUBLIC_URL.",

  "mode.label": "Modo de interfaz",
  "mode.simple": "Simple",
  "mode.pro": "Avanzado",
  "mode.switchedSimple": "Cambiado a modo Simple.",
  "mode.switchedPro": "Cambiado a modo Avanzado.",
  "daily.viewSiteShort": "Ver sitio",
  "desk.simpleRecent": "Recientes",
  "pub.backToPosts": "Publicaciones",
  "pub.savedLocal": "Guardado en este dispositivo",
  "pub.publishAction": "Publicar",
  "pub.saveDraftAction": "Guardar borrador",
  "pages.defaultHomeTitle": "Portada",

  "dock.navLabel": "Navegación rápida móvil",
  "dock.home": "Inicio",
  "dock.write": "Escribir",
  "dock.pages": "Páginas",
  "dock.look": "Estilo",

  "autosave.savedLocal": "Borrador guardado en este dispositivo.",
  "autosave.recoveryPrompt": "Se encontró un borrador local más reciente en este dispositivo.",
  "autosave.restoreBtn": "Restaurar borrador local",
  "autosave.discardBtn": "Descartar",
  "autosave.restored": "Borrador local restaurado.",
  "autosave.discarded": "Borrador local descartado.",
  "autosave.offlineSaved": "Parece que estás sin conexión. Tu borrador está guardado en este dispositivo y listo para reintentar al reconectar.",

  "toast.dismiss": "Cerrar notificación",
  "daily.backups": "Backups",
  "nav.backups": "Backups",
  "backups.title": "Backups y Restauración",
  "backups.subtitle": "Valida y restaura el contenido y la apariencia de tu sitio desde un backup JSON de Portaless. Los archivos del Core nunca se modifican.",
  "backups.step1Title": "1. Selecciona un archivo de backup",
  "backups.step1Badge": "JSON",
  "backups.downloadSample": "Descargar plantilla de backup",
  "backups.step2Title": "2. Vista previa Dry-Run",
  "backups.step2Badge": "Verificado",
  "backups.coreProtectedNotice": "Los archivos del Core están protegidos y no se tocarán. Solo se restauran archivos de contenido y apariencia propiedad del usuario.",
  "backups.colCategory": "Categoría",
  "backups.colCount": "Archivos",
  "backups.catPosts": "Publicaciones",
  "backups.catPages": "Páginas",
  "backups.catAppearance": "Apariencia",
  "backups.colSelectedTotal": "Total seleccionado",
  "backups.filesPreview": "Archivos incluidos en la restauración",
  "backups.step3Title": "3. Restaurar archivos seleccionados",
  "backups.step3Badge": "Seguro",
  "backups.restoreBtn": "Restaurar backup",
  "backups.progressStarting": "Preparando restauración…",
  "backups.progressRestoring": "Restaurando",
  "backups.progressDone": "Restauración completada",
  "backups.toastDownloaded": "Plantilla de backup descargada.",
  "backups.toastInvalid": "El archivo de backup no superó la validación.",
  "backups.toastDryRunReady": "Vista previa verificada. Revísala antes de restaurar.",
  "backups.toastSuccess": "Backup restaurado correctamente.",
  "backups.toastFailed": "No se pudo restaurar el backup.",
  "publicSync.title": "Publicar a Sitio Público",
  "publicSync.subtitle": "Proyecta únicamente contenido publicado y sanitizado desde tu Espacio Privado hacia tu repositorio público de GitHub Pages ($0, fail-closed).",
  "publicSync.nodeNoticeTitle": "Modo Nodo detectado",
  "publicSync.nodeNoticeBody": "El puente Git de $0 desde el navegador usa GitHub Direct. En un Nodo propio ejecuta npm run sync:public:api con tu PORTALESS_PUBLIC_API_KEY.",
  "publicSync.publicRepoWarning": "Estás editando un repositorio público. El flujo Dual-Repo está diseñado para operarse desde tu Espacio Privado hacia tu Sitio Público.",
  "publicSync.step1Title": "1. Conectar destino público",
  "publicSync.step1Badge": "Config",
  "publicSync.targetRepoLabel": "Repositorio público (usuario/repo)",
  "publicSync.targetRepoHint": "Solo el contenido publicado y sanitizado se proyecta aquí. Los archivos del núcleo nunca se modifican.",
  "publicSync.targetBranchLabel": "Rama destino",
  "publicSync.deliveryModeLabel": "Modo de entrega",
  "publicSync.deliveryModePr": "Pull Request (recomendado)",
  "publicSync.deliveryModeDirect": "Push directo a la rama",
  "publicSync.directWarning": "El modo directo envía cambios sin revisión previa por Pull Request.",
  "publicSync.saveDestination": "Guardar destino",
  "publicSync.saving": "Guardando destino en src/config/public-sync.json…",
  "publicSync.saved": "Destino guardado en src/config/public-sync.json.",
  "publicSync.saveError": "No se pudo guardar la configuración de destino.",
  "publicSync.errInvalidTarget": "Ingresa un owner/repo válido (sin '..' ni '-' inicial).",
  "publicSync.errSelfSync": "El repositorio destino no puede ser el mismo que tu repositorio actual.",
  "publicSync.errInvalidBranch": "Ingresa un nombre de rama válido.",
  "publicSync.step2Title": "2. Autorizar en GitHub (sin terminal)",
  "publicSync.step2Badge": "1 clic",
  "publicSync.step2Hint": "Crea un Fine-Grained PAT limitado únicamente a tu repositorio público (Contents: Read & write, Pull requests: Read & write) y guárdalo como secreto en tu Espacio Privado.",
  "publicSync.createPatBtn": "Crear llave de publicación",
  "publicSync.saveSecretBtn": "Guardar llave en mi espacio privado",
  "publicSync.copySecretName": "Copiar PUBLIC_SYNC_TOKEN",
  "publicSync.copied": "Copiado",
  "publicSync.installWorkflowBtn": "Instalar / actualizar workflow en GitHub",
  "publicSync.workflowPreviewLabel": "Plantilla de workflow (.github/workflows/publish-to-public.yml)",
  "publicSync.workflowNotInstalled": "El workflow publish-to-public.yml todavía no está instalado. Instálalo en 1 clic con el enlace de abajo.",
  "publicSync.step3Title": "3. Vista previa y publicación",
  "publicSync.step3Badge": "Fail-Closed",
  "publicSync.previewReady": "Listos para publicar",
  "publicSync.previewDrafts": "Borradores protegidos",
  "publicSync.previewPrivate": "Privados protegidos",
  "publicSync.previewScheduled": "Programados protegidos",
  "publicSync.refreshPreview": "Actualizar vista previa",
  "publicSync.invalidFrontmatterWarning": "Hay archivos con frontmatter inválido que bloquearán la proyección",
  "publicSync.dryRunBtn": "Probar sin publicar (Dry-Run)",
  "publicSync.publishBtn": "Publicar a mi sitio público",
  "publicSync.dispatchingDryRun": "Iniciando verificación Dry-Run en GitHub Actions…",
  "publicSync.dispatchingPublish": "Iniciando proyección pública en GitHub Actions…",
  "publicSync.dispatchedDryRun": "Dry-Run enviado. Consultando estado del workflow…",
  "publicSync.dispatchedPublish": "Proyección enviada. Consultando estado del workflow…",
  "publicSync.dispatchError": "No se pudo disparar el workflow de proyección pública.",
  "publicSync.runInProgress": "Workflow en ejecución",
  "publicSync.runCompletedOk": "Proyección finalizada correctamente.",
  "publicSync.runCompletedFail": "Proyección detenida (fail-closed)",
  "publicSync.openPrLabel": "Pull Request abierto en el sitio público:",
  "publicSync.viewActions": "Ver ejecución en GitHub Actions",
  "publicSync.runsTitle": "Últimas ejecuciones de proyección",
  "publicSync.runsEmpty": "Todavía no hay ejecuciones registradas.",
  "publicSync.colStatus": "Estado",
  "publicSync.colDate": "Fecha",
  "publicSync.colLink": "Detalle",
  "publicSync.viewRun": "Ver ejecución",
  "offline.title": "Sin conexión a internet",
  "offline.retry": "Reintentar",

  "applins.breadcrumb": "Applins y firmas",
  "applins.title": "Applins y verificación de firmas",
  "applins.subtitle":
    "Repositorios firmados estilo F-Droid y verificación fail-closed (portaless-plugin-signature/v1 y v2 híbrido Ed25519 + ML-DSA-65). Ningún Applin recibe nivel Oficial o Certificado solo por declararlo.",
  "applins.runtimeNoticeTitle": "Sitio estático ($0 GitHub Pages) frente a nodo activo",
  "applins.runtimeNoticeBody":
    "En GitHub Pages ($0), el catálogo, los permisos y el verificador Ed25519 funcionan en tu navegador. Guardar repositorios comunitarios y verificar firmas híbridas ML-DSA-65 requiere un nodo con almacenamiento (Cloudflare Pages + D1 o Docker/Node local).",
  "applins.reposHeading": "Repositorios de Applins",
  "applins.reposHelp":
    "Suscríbete a repositorios HTTPS firmados (portaless-applins-index/v1). Cada repositorio comunitario fija su DID y huella SHA-256 en el primer uso (TOFU) y nunca instala nada automáticamente.",
  "applins.reposEmpty": "Todavía no hay repositorios comunitarios añadidos.",
  "applins.reposAddUrl": "URL del índice del repositorio (HTTPS)",
  "applins.reposAddUrlPlaceholder": "https://applins.example.org/index.json",
  "applins.reposAddName": "Etiqueta visible (opcional)",
  "applins.reposAddNamePlaceholder": "Applins de la comunidad",
  "applins.reposAddSubmit": "Verificar y añadir repositorio",
  "applins.reposRemove": "Quitar",
  "applins.reposBuiltIn": "Oficial (integrado)",
  "applins.reposCommunity": "Comunidad (fijado TOFU)",
  "applins.reposAddedToast": "Repositorio verificado y guardado.",
  "applins.reposRemovedToast": "Repositorio eliminado.",
  "applins.reposPinLabel": "Huella fijada",
  "applins.reposDidLabel": "DID del publicador",
  "applins.reposVerifiedBadge": "Ed25519 + ML-DSA-65",
  "applins.reposStaticNotice":
    "Mostrando el catálogo oficial integrado. Conecta un nodo con almacenamiento para guardar repositorios personalizados.",
  "applins.catalogHeading": "Catálogo de Applins y permisos",
  "applins.catalogHelp":
    "Revisa las capacidades declaradas, el aislamiento isolated-vm y el acceso de red antes de activar cualquier Applin.",
  "applins.searchLabel": "Buscar Applins",
  "applins.searchPlaceholder": "Filtrar por nombre, id o capacidad…",
  "applins.catAll": "Todos",
  "applins.catMonetization": "Monetización",
  "applins.catCommunity": "Comunidad",
  "applins.catThemes": "Temas",
  "applins.catTools": "Herramientas",
  "applins.catalogEmpty": "Ningún Applin coincide con el filtro actual.",
  "applins.sandboxBadge": "sandbox isolated-vm",
  "applins.egressNone": "egress: ninguno",
  "applins.egressNetwork": "egress: red declarada",
  "applins.permissionsLabel": "Capacidades",
  "applins.sigHybridBadge": "v2 híbrido PQC",
  "applins.sigV1Badge": "v1 Ed25519",
  "applins.coreIntegrated": "Integrado en el core",
  "applins.trustDirHeading": "Directorio de confianza",
  "applins.trustDirHelp": "DIDs oficiales fijados en el core de Portaless:",
  "applins.verifyHeading": "Verificador de firmas en vivo (v1 y v2)",
  "applins.verifyHelp":
    "Pega un manifest.json y un plugin-signature.json opcional (v1 Ed25519 o v2 Ed25519 + ML-DSA-65) para verificar su integridad y nivel de confianza.",
  "applins.manifestLabel": "manifest.json (obligatorio en v1; opcional en v2)",
  "applins.signatureLabel": "plugin-signature.json (v1 o v2; vacío = Comunidad)",
  "applins.verifySubmit": "Verificar firma criptográfica",
  "applins.verifyClear": "Limpiar",
  "applins.verifyResultFallback": "Resultado de verificación",
  "applins.openConsole": "Abrir consola",
  "applins.appBreadcrumb": "Consola del Applin",
  "applins.appTitle": "Consola del Applin",
  "applins.appBackLink": "Volver a Applins y firmas",
  "applins.appUnknownId": "Id de Applin desconocido o inválido.",
  "applins.appRunHeading": "Ejecutar en el sandbox",
  "applins.appRunHelp":
    "Ejecuta el Applin registrado y activo en el nodo. El código nunca viene del navegador; el sandbox reverifica el SHA-256 del artefacto antes de ejecutar.",
  "applins.appPayloadLabel": "Payload (JSON, opcional)",
  "applins.appRunSubmit": "Ejecutar Applin",
  "applins.appResultHeading": "Resultado",
  "applins.appStaticNotice":
    "La ejecución del sandbox requiere Modo Nodo. En hosts estáticos ($0 GitHub Pages) esta consola es de solo lectura: catálogo, DIDs y capacidades siguen siendo inspeccionables.",
  "applins.appError": "No se pudo ejecutar el Applin.",
  "applins.installedHeading": "Applins instalados",
  "applins.installedHelp": "Applins registrados en este nodo, con sus permisos activos. La ejecución ocurre en el sandbox isolated-vm.",
  "applins.installedEmpty": "Aún no hay Applins instalados en este nodo.",
  "applins.installerOff": "Instalador HTTP desactivado (PORTALESS_PLUGIN_INSTALLER). El catálogo sigue siendo inspeccionable; instalar requiere un nodo con el flag activado.",
  "applins.activeBadge": "activo",
  "applins.inactiveBadge": "inactivo",
  "applins.installButton": "Instalar",
  "applins.installDialogTitle": "Instalar Applin (instalador HTTP)",
  "applins.installManifestLabel": "manifest.json (JSON, con id canónico)",
  "applins.installSignatureLabel": "plugin-signature.json (sobre híbrido v2)",
  "applins.installCodeLabel": "Código del plugin (archivo entry)",
  "applins.installPasswordLabel": "Contraseña de admin (step-up)",
  "applins.installTotpLabel": "Código TOTP (si está habilitado)",
  "applins.installSubmit": "Instalar Applin",
  "applins.installCancel": "Cancelar",
  "applins.installSuccess": "Applin instalado.",
  "applins.installFailed": "La instalación falló.",
  "applins.installInvalidJson": "JSON inválido en el manifiesto o la firma.",
};

const ZH_DICT: Record<AdminUiKey, string> = {
  "lang.selectLabel": "管理后台语言",

  "daily.heading": "日常操作",
  "daily.writePost": "撰写文章",
  "daily.writePostDesc": "起草或发布文章与更新。",
  "daily.editPages": "编辑页面",
  "daily.editPagesDesc": "更新首页和站点各个版块。",
  "daily.customizeLook": "自定义外观与菜单",
  "daily.customizeLookDesc": "调整配色、主题和顶部导航。",
  "daily.viewSite": "查看我的网站",
  "daily.viewSiteDesc": "在新标签页中打开公开网站。",
  "daily.advancedSummary": "高级与站点设置",
  "daily.plugins": "插件",
  "daily.agentPolicy": "代理策略",
  "daily.authorizedAgents": "已授权代理",
  "daily.updates": "系统更新",
  "daily.permissionsApiKeys": "权限与 API 密钥",
  "daily.federationWebhooks": "联邦与 Webhooks",
  "daily.security2fa": "安全 / 两步验证",
  "daily.trustDid": "信任 / DID",

  "pub.title": "标题",
  "pub.titlePlaceholder": "文章标题",
  "pub.summary": "摘要",
  "pub.summaryPlaceholder": "用于列表和搜索预览的简短说明",
  "pub.topics": "主题 / 标签（用逗号分隔）",
  "pub.topicsPlaceholder": "指南, 动态, 笔记",
  "pub.status": "状态",
  "pub.statusDraft": "草稿",
  "pub.statusPublished": "已发布",
  "pub.language": "语言",
  "pub.advancedOptions": "高级选项",
  "pub.slug": "URL 路径 (slug)",
  "pub.schedule": "定时发布（可选）",
  "pub.clearSchedule": "清除定时",
  "pub.repostSummary": "转发 / 引用 / 回复（可选）",
  "pub.provenanceSummary": "声明来源与执行元数据",
  "pub.insertImage": "插入图片（PNG、JPEG、WebP · 最大 4 MiB）",

  "login.title": "Portaless 管理后台",
  "login.subtitle": "请使用管理员用户名和密码登录。",
  "login.username": "用户名",
  "login.password": "密码",
  "login.submit": "登录",
  "login.error": "用户名或密码不正确。请检查后重试。",

  "agents.title": "已授权代理",
  "agents.subtitle":
    "管理允许为你的网站提交验证报告的 AI 代理。身份验证（Web Bot Auth）与授权不同，代理只有在下方批准后才能提交报告。",
  "agents.loading": "正在加载已授权代理…",
  "agents.formTitle": "授权新代理",
  "agents.keyId": "代理密钥 ID",
  "agents.signatureUrl": "Signature Agent URL",
  "agents.displayName": "显示名称",
  "agents.submit": "授权代理",
  "agents.empty": "暂无已授权代理。",
  "agents.active": "已启用",
  "agents.revoked": "已撤销",
  "agents.revoke": "撤销",

  "appearance.publicLocalesTitle": "公开站点语言",
  "appearance.publicLocalesDesc":
    "添加 2 种或更多语言后，网站顶部将显示语言切换器。留空或仅 1 种语言时不会改动现有顶部导航。",
  "appearance.publicLocalesAdd": "+ 添加语言",
  "appearance.publicLocalesCode": "语言代码（如 en、es、fr、zh、pt）",
  "appearance.publicLocalesLabel": "显示名称（如 中文）",
  "appearance.publicLocalesUrl": "基础路径（如 /zh/）",
  "appearance.publicLocalesRemove": "移除",
  "appearance.themeValidationError": "主题设置未通过安全校验。",

  "publish.savingToGithub": "正在保存到 GitHub…",
  "publish.savedToGithub": "已保存到 GitHub。公开网站将在约 1 分钟内自动更新。",
  "publish.savedToGithubWithFile": "已保存到 GitHub（{filePath}）。公开网站将在约 1 分钟内自动更新。",
  "publish.viewLivePage": "查看公开页面",
  "publish.watchActions": "在 GitHub Actions 查看发布进度",

  "error.network.message": "无法连接到服务器。请检查网络连接后重试。",
  "error.unauthorized.message": "登录会话已过期，请重新登录。",
  "error.forbidden.message": "当前账号没有执行此操作的权限。",
  "error.not_found.message": "未找到请求的内容。",
  "error.conflict.message": "该内容在你打开后已被修改。请重新加载或另存副本后再试。",
  "error.rate_limited.message": "当前请求过多，请稍后再试。",
  "error.invalid_credentials.message": "用户名或密码不正确。",

  "error.not_configured.message": "此功能需要连接数据库（本地 Docker/Node 或 Cloudflare Pages + D1）。",
  "error.not_configured.hint":
    "本地请在 .env 中添加 PORTALESS_SQLITE_PATH=./portaless.db 并重启；在 Cloudflare Pages 请在 Settings -> Functions -> D1 database bindings 中绑定名为 DB 的数据库。",
  "error.storage_not_configured.message": "此站点尚未配置用于保存数据的数据库。",
  "error.storage_not_configured.hint":
    "在 .env 中设置 PORTALESS_SQLITE_PATH=./portaless.db（本地/Docker），或在 Cloudflare Pages 绑定名为 DB 的 D1 数据库。",
  "error.webhook_secret_key_not_configured.message": "尚未配置用于加密存储 Webhook 密钥的密钥。",
  "error.webhook_secret_key_not_configured.hint":
    "请在 .env 或 Cloudflare Pages Secrets 中设置至少 32 位字符的 PORTALESS_WEBHOOK_SECRET_KEY（可用 Node 或密码管理器生成随机字符串）。",
  "error.backup_code_secret_not_configured.message": "尚未配置用于两步验证备用码的服务器密钥。",
  "error.backup_code_secret_not_configured.hint":
    "请在 .env 或 Cloudflare Pages Secrets 中设置至少 32 位字符的 PORTALESS_BACKUP_CODE_SECRET（可用 Node 或密码管理器生成随机字符串）。",
  "error.public_origin_not_configured.message": "尚未配置站点的公开访问 URL。",
  "error.public_origin_not_configured.hint":
    "请在 .env 或 Cloudflare Pages 环境变量中添加 PORTALESS_PUBLIC_URL=https://your-site.example（本地可用 http://localhost:3000）。",
  "error.server_misconfigured.message": "缺少必需的服务器环境变量。",
  "error.server_misconfigured.hint":
    "请检查 .env 或 Cloudflare Pages 环境变量，确认已设置 IP_HASH_SALT（用于匿名社区投票）或 PORTALESS_PUBLIC_URL 等必需项。",

  "mode.label": "界面模式",
  "mode.simple": "简洁",
  "mode.pro": "高级",
  "mode.switchedSimple": "已切换到简洁模式。",
  "mode.switchedPro": "已切换到高级模式。",
  "daily.viewSiteShort": "查看网站",
  "desk.simpleRecent": "最近内容",
  "pub.backToPosts": "文章",
  "pub.savedLocal": "已保存在此设备",
  "pub.publishAction": "发布",
  "pub.saveDraftAction": "保存草稿",
  "pages.defaultHomeTitle": "首页",

  "dock.navLabel": "移动端快捷导航",
  "dock.home": "首页",
  "dock.write": "写作",
  "dock.pages": "页面",
  "dock.look": "外观",

  "autosave.savedLocal": "草稿已保存在此设备。",
  "autosave.recoveryPrompt": "在此设备上发现更新的本地草稿。",
  "autosave.restoreBtn": "恢复本地草稿",
  "autosave.discardBtn": "放弃",
  "autosave.restored": "已恢复本地草稿。",
  "autosave.discarded": "已放弃本地草稿。",
  "autosave.offlineSaved": "当前似乎处于离线状态。你的草稿已安全保存在此设备，重新联网后可重试。",

  "toast.dismiss": "关闭通知",
  "daily.backups": "备份",
  "nav.backups": "备份",
  "backups.title": "备份与恢复",
  "backups.subtitle": "从 Portaless JSON 备份验证并恢复站点内容和外观。Core 核心文件绝不会被修改。",
  "backups.step1Title": "1. 选择备份文件",
  "backups.step1Badge": "JSON",
  "backups.downloadSample": "下载备份模板",
  "backups.step2Title": "2. 演练预览（Dry-Run）",
  "backups.step2Badge": "已验证",
  "backups.coreProtectedNotice": "Core 核心文件受保护且不会被触碰。仅恢复用户拥有的内容和外观文件。",
  "backups.colCategory": "类别",
  "backups.colCount": "文件数",
  "backups.catPosts": "文章",
  "backups.catPages": "页面",
  "backups.catAppearance": "外观",
  "backups.colSelectedTotal": "已选总计",
  "backups.filesPreview": "本次恢复包含的文件",
  "backups.step3Title": "3. 恢复所选文件",
  "backups.step3Badge": "安全",
  "backups.restoreBtn": "恢复备份",
  "backups.progressStarting": "正在准备恢复…",
  "backups.progressRestoring": "正在恢复",
  "backups.progressDone": "恢复完成",
  "backups.toastDownloaded": "已下载备份模板。",
  "backups.toastInvalid": "备份文件未通过验证。",
  "backups.toastDryRunReady": "演练预览已验证。恢复前请先确认。",
  "backups.toastSuccess": "备份已成功恢复。",
  "backups.toastFailed": "无法恢复备份。",
  "publicSync.title": "发布到公开站点",
  "publicSync.subtitle": "仅将已发布且经过净化的内容从私有空间投影到公开的 GitHub Pages 仓库（$0，默认失败关闭）。",
  "publicSync.nodeNoticeTitle": "检测到节点模式",
  "publicSync.nodeNoticeBody": "浏览器端 $0 Git 桥接使用 GitHub Direct。在自托管节点上请使用 PORTALESS_PUBLIC_API_KEY 运行 npm run sync:public:api。",
  "publicSync.publicRepoWarning": "您当前正在编辑一个公开仓库。双仓库投影流程设计为从私有空间发布到公开站点。",
  "publicSync.step1Title": "1. 连接公开目标仓库",
  "publicSync.step1Badge": "配置",
  "publicSync.targetRepoLabel": "公开仓库 (owner/repo)",
  "publicSync.targetRepoHint": "此处仅接收经过净化的已发布内容，核心文件永不修改。",
  "publicSync.targetBranchLabel": "目标分支",
  "publicSync.deliveryModeLabel": "交付方式",
  "publicSync.deliveryModePr": "Pull Request（推荐）",
  "publicSync.deliveryModeDirect": "直接推送到分支",
  "publicSync.directWarning": "直接模式会跳过 Pull Request 审查并直接推送至目标分支。",
  "publicSync.saveDestination": "保存目标",
  "publicSync.saving": "正在保存到 src/config/public-sync.json…",
  "publicSync.saved": "目标已保存到 src/config/public-sync.json。",
  "publicSync.saveError": "无法保存目标配置。",
  "publicSync.errInvalidTarget": "请输入有效的 owner/repo（不能包含 '..' 或以 '-' 开头）。",
  "publicSync.errSelfSync": "目标仓库不能与当前私有仓库相同。",
  "publicSync.errInvalidBranch": "请输入有效的分支名称。",
  "publicSync.step2Title": "2. 在 GitHub 中授权（无需终端）",
  "publicSync.step2Badge": "一键",
  "publicSync.step2Hint": "创建一个仅限公开仓库的 Fine-Grained PAT（Contents: Read & write, Pull requests: Read & write），并将其保存为私有空间的仓库 Secret。",
  "publicSync.createPatBtn": "创建发布密钥",
  "publicSync.saveSecretBtn": "将密钥保存到我的私有空间",
  "publicSync.copySecretName": "复制 PUBLIC_SYNC_TOKEN",
  "publicSync.copied": "已复制",
  "publicSync.installWorkflowBtn": "在 GitHub 中安装 / 更新工作流",
  "publicSync.workflowPreviewLabel": "工作流模板 (.github/workflows/publish-to-public.yml)",
  "publicSync.workflowNotInstalled": "尚未安装 publish-to-public.yml 工作流。请点击下方链接一键安装。",
  "publicSync.step3Title": "3. 预览并发布",
  "publicSync.step3Badge": "失败关闭",
  "publicSync.previewReady": "准备发布",
  "publicSync.previewDrafts": "受保护的草稿",
  "publicSync.previewPrivate": "受保护的私有文章",
  "publicSync.previewScheduled": "受保护的定时文章",
  "publicSync.refreshPreview": "刷新预览",
  "publicSync.invalidFrontmatterWarning": "存在无效 frontmatter 的文件将阻止投影",
  "publicSync.dryRunBtn": "测试而不发布 (Dry-Run)",
  "publicSync.publishBtn": "发布到我的公开站点",
  "publicSync.dispatchingDryRun": "正在 GitHub Actions 中启动 Dry-Run 验证…",
  "publicSync.dispatchingPublish": "正在 GitHub Actions 中启动公开投影…",
  "publicSync.dispatchedDryRun": "Dry-Run 已触发，正在查询状态…",
  "publicSync.dispatchedPublish": "投影已触发，正在查询状态…",
  "publicSync.dispatchError": "无法触发公开投影工作流。",
  "publicSync.runInProgress": "工作流运行中",
  "publicSync.runCompletedOk": "投影已成功完成。",
  "publicSync.runCompletedFail": "投影已中止（失败关闭）",
  "publicSync.openPrLabel": "公开站点中打开的 Pull Request：",
  "publicSync.viewActions": "在 GitHub Actions 中查看运行",
  "publicSync.runsTitle": "最近的投影运行",
  "publicSync.runsEmpty": "暂无工作流运行记录。",
  "publicSync.colStatus": "状态",
  "publicSync.colDate": "日期",
  "publicSync.colLink": "详情",
  "publicSync.viewRun": "查看运行",
  "offline.title": "当前无网络连接",
  "offline.retry": "重试",

  "applins.breadcrumb": "Applins 与签名",
  "applins.title": "Applins 与签名验证",
  "applins.subtitle":
    "类 F-Droid 签名仓库与默认拒绝验证（portaless-plugin-signature/v1 与 v2 混合 Ed25519 + ML-DSA-65）。任何 Applin 都不能仅凭自声明获得官方或认证信任级别。",
  "applins.runtimeNoticeTitle": "静态托管（$0 GitHub Pages）与运行节点",
  "applins.runtimeNoticeBody":
    "在 GitHub Pages（$0）上，目录、权限与 Ed25519 验证器在浏览器本地运行。保存社区仓库以及验证 ML-DSA-65 混合签名需要带存储的节点（Cloudflare Pages + D1 或本地 Docker/Node）。",
  "applins.reposHeading": "Applins 仓库",
  "applins.reposHelp":
    "订阅已签名的 HTTPS 仓库（portaless-applins-index/v1）。每个社区仓库会在首次使用时固定发布者 DID 与 SHA-256 指纹（TOFU），且绝不自动安装。",
  "applins.reposEmpty": "尚未添加社区仓库。",
  "applins.reposAddUrl": "仓库索引 URL（HTTPS）",
  "applins.reposAddUrlPlaceholder": "https://applins.example.org/index.json",
  "applins.reposAddName": "显示标签（可选）",
  "applins.reposAddNamePlaceholder": "社区 Applins",
  "applins.reposAddSubmit": "验证并添加仓库",
  "applins.reposRemove": "移除",
  "applins.reposBuiltIn": "官方（内置）",
  "applins.reposCommunity": "社区（TOFU 固定）",
  "applins.reposAddedToast": "仓库已验证并保存。",
  "applins.reposRemovedToast": "仓库已移除。",
  "applins.reposPinLabel": "已固定指纹",
  "applins.reposDidLabel": "发布者 DID",
  "applins.reposVerifiedBadge": "Ed25519 + ML-DSA-65",
  "applins.reposStaticNotice":
    "当前显示内置官方目录。连接带存储的节点即可持久保存自定义仓库。",
  "applins.catalogHeading": "Applins 目录与权限",
  "applins.catalogHelp":
    "在启用任何 Applin 之前，请先查看其声明的能力、isolated-vm 沙箱状态与网络出站权限。",
  "applins.searchLabel": "搜索 Applins",
  "applins.searchPlaceholder": "按名称、ID 或能力筛选…",
  "applins.catAll": "全部",
  "applins.catMonetization": "变现",
  "applins.catCommunity": "社区",
  "applins.catThemes": "主题",
  "applins.catTools": "工具",
  "applins.catalogEmpty": "没有符合当前筛选条件的 Applins。",
  "applins.sandboxBadge": "isolated-vm 沙箱",
  "applins.egressNone": "出站网络：无",
  "applins.egressNetwork": "出站网络：已声明",
  "applins.permissionsLabel": "能力列表",
  "applins.sigHybridBadge": "v2 混合 PQC",
  "applins.sigV1Badge": "v1 Ed25519",
  "applins.coreIntegrated": "核心内置",
  "applins.trustDirHeading": "信任目录",
  "applins.trustDirHelp": "固定在 Portaless 核心中的官方签名 DID：",
  "applins.verifyHeading": "实时签名验证器（v1 与 v2）",
  "applins.verifyHelp":
    "粘贴 manifest.json 和可选的 plugin-signature.json（v1 Ed25519 或 v2 Ed25519 + ML-DSA-65）以验证完整性与信任级别。",
  "applins.manifestLabel": "manifest.json（v1 必填；v2 可选）",
  "applins.signatureLabel": "plugin-signature.json（v1 或 v2；留空 = 社区）",
  "applins.verifySubmit": "验证加密签名",
  "applins.verifyClear": "清空",
  "applins.verifyResultFallback": "验证结果",
  "applins.openConsole": "打开控制台",
  "applins.appBreadcrumb": "Applin 控制台",
  "applins.appTitle": "Applin 控制台",
  "applins.appBackLink": "返回 Applins 与签名",
  "applins.appUnknownId": "未知或无效的 Applin 标识。",
  "applins.appRunHeading": "在沙箱中运行",
  "applins.appRunHelp":
    "在节点上执行已注册且处于活跃状态的 Applin。代码绝不会来自浏览器；沙箱在执行前会重新验证构件的 SHA-256。",
  "applins.appPayloadLabel": "Payload（JSON，可选）",
  "applins.appRunSubmit": "运行 Applin",
  "applins.appResultHeading": "结果",
  "applins.appStaticNotice":
    "沙箱执行需要节点模式。在静态托管（$0 GitHub Pages）上，此控制台为只读：目录、DID 和能力仍可检查。",
  "applins.appError": "无法执行该 Applin。",
  "applins.installedHeading": "已安装的 Applin",
  "applins.installedHelp": "此节点上已注册的 Applin 及其有效权限。执行在 isolated-vm 沙箱中进行。",
  "applins.installedEmpty": "此节点尚未安装任何 Applin。",
  "applins.installerOff": "HTTP 安装器已禁用（PORTALESS_PLUGIN_INSTALLER）。目录仍可检查；安装需要在已启用该标志的节点上进行。",
  "applins.activeBadge": "活跃",
  "applins.inactiveBadge": "未激活",
  "applins.installButton": "安装",
  "applins.installDialogTitle": "安装 Applin（HTTP 安装器）",
  "applins.installManifestLabel": "manifest.json（JSON，含规范 id）",
  "applins.installSignatureLabel": "plugin-signature.json（v2 混合签名信封）",
  "applins.installCodeLabel": "插件代码（入口文件）",
  "applins.installPasswordLabel": "管理员密码（step-up）",
  "applins.installTotpLabel": "TOTP 验证码（如已启用）",
  "applins.installSubmit": "安装 Applin",
  "applins.installCancel": "取消",
  "applins.installSuccess": "Applin 已安装。",
  "applins.installFailed": "安装失败。",
  "applins.installInvalidJson": "清单或签名中的 JSON 无效。",
};

const PT_DICT: Record<AdminUiKey, string> = {
  "lang.selectLabel": "Idioma do painel",

  "daily.heading": "Tarefas diárias",
  "daily.writePost": "Escrever uma publicação",
  "daily.writePostDesc": "Crie rascunhos ou publique artigos e novidades.",
  "daily.editPages": "Editar páginas",
  "daily.editPagesDesc": "Atualize a página inicial e as seções do site.",
  "daily.customizeLook": "Personalizar visual e menu",
  "daily.customizeLookDesc": "Altere cores, tema e navegação superior.",
  "daily.viewSite": "Ver meu site",
  "daily.viewSiteDesc": "Abra seu site público em uma nova aba.",
  "daily.advancedSummary": "Configurações avançadas do site",
  "daily.plugins": "Plugins",
  "daily.agentPolicy": "Política de agentes",
  "daily.authorizedAgents": "Agentes autorizados",
  "daily.updates": "Atualizações",
  "daily.permissionsApiKeys": "Permissões e chaves de API",
  "daily.federationWebhooks": "Federação e Webhooks",
  "daily.security2fa": "Segurança / 2FA",
  "daily.trustDid": "Confiança / DID",

  "pub.title": "Título",
  "pub.titlePlaceholder": "Título do artigo",
  "pub.summary": "Resumo",
  "pub.summaryPlaceholder": "Resumo curto para listagens e buscadores",
  "pub.topics": "Temas / tags (separados por vírgula)",
  "pub.topicsPlaceholder": "guia, novidades, notas",
  "pub.status": "Status",
  "pub.statusDraft": "Rascunho",
  "pub.statusPublished": "Publicado",
  "pub.language": "Idioma",
  "pub.advancedOptions": "Opções avançadas",
  "pub.slug": "Caminho URL (slug)",
  "pub.schedule": "Agendar publicação (opcional)",
  "pub.clearSchedule": "Limpar agendamento",
  "pub.repostSummary": "Repost / Citação / Resposta (opcional)",
  "pub.provenanceSummary": "Proveniência declarada e metadados de execução",
  "pub.insertImage": "Inserir imagem (PNG, JPEG, WebP · máx. 4 MiB)",

  "login.title": "Portaless Admin",
  "login.subtitle": "Entre com seu usuário e senha de administrador.",
  "login.username": "Usuário",
  "login.password": "Senha",
  "login.submit": "Entrar",
  "login.error": "Usuário ou senha incorretos. Verifique seus dados e tente novamente.",

  "agents.title": "Agentes autorizados",
  "agents.subtitle":
    "Gerencie agentes de IA autorizados a enviar verificações para o seu site. Provar identidade (Web Bot Auth) é diferente de autorização — um agente só pode reportar após sua aprovação abaixo.",
  "agents.loading": "Carregando agentes autorizados…",
  "agents.formTitle": "Autorizar um agente",
  "agents.keyId": "ID da chave do agente",
  "agents.signatureUrl": "URL do Signature Agent",
  "agents.displayName": "Nome visível",
  "agents.submit": "Autorizar agente",
  "agents.empty": "Nenhum agente autorizado ainda.",
  "agents.active": "Ativo",
  "agents.revoked": "Revogado",
  "agents.revoke": "Revogar",

  "appearance.publicLocalesTitle": "Idiomas do site público",
  "appearance.publicLocalesDesc":
    "Adicione 2 ou mais idiomas para exibir um seletor de idioma no cabeçalho público. Com 0 ou 1 idioma o cabeçalho permanece inalterado.",
  "appearance.publicLocalesAdd": "+ Adicionar idioma",
  "appearance.publicLocalesCode": "Código (ex. en, es, fr, zh, pt)",
  "appearance.publicLocalesLabel": "Rótulo visível (ex. Português)",
  "appearance.publicLocalesUrl": "URL base (ex. /pt/)",
  "appearance.publicLocalesRemove": "Remover",
  "appearance.themeValidationError": "As configurações do tema não passaram na validação de segurança.",

  "publish.savingToGithub": "Salvando no GitHub…",
  "publish.savedToGithub": "Salvo no GitHub. Seu site público será atualizado automaticamente em cerca de 1 minuto.",
  "publish.savedToGithubWithFile":
    "Salvo no GitHub ({filePath}). Seu site público será atualizado automaticamente em cerca de 1 minuto.",
  "publish.viewLivePage": "Ver página pública",
  "publish.watchActions": "Acompanhar publicação no GitHub Actions",

  "error.network.message": "Não foi possível conectar ao servidor. Verifique sua conexão com a internet e tente novamente.",
  "error.unauthorized.message": "Sua sessão expirou. Faça login novamente para continuar.",
  "error.forbidden.message": "Sua conta não tem permissão para realizar esta ação.",
  "error.not_found.message": "O item solicitado não foi encontrado.",
  "error.conflict.message": "Este item mudou desde que você o abriu. Recarregue ou salve uma cópia antes de tentar novamente.",
  "error.rate_limited.message": "Muitas solicitações no momento. Aguarde um instante e tente novamente.",
  "error.invalid_credentials.message": "Usuário ou senha incorretos.",

  "error.not_configured.message":
    "Este recurso requer um banco de dados conectado (Docker/Node local ou Cloudflare Pages com D1).",
  "error.not_configured.hint":
    "Localmente, adicione PORTALESS_SQLITE_PATH=./portaless.db ao arquivo .env e reinicie. No Cloudflare Pages, vincule um banco D1 chamado DB em Settings -> Functions -> D1 database bindings.",
  "error.storage_not_configured.message": "Nenhum banco de dados está configurado para salvar dados neste site.",
  "error.storage_not_configured.hint":
    "Defina PORTALESS_SQLITE_PATH=./portaless.db no .env (local/Docker) ou vincule um banco D1 como DB no Cloudflare Pages.",
  "error.webhook_secret_key_not_configured.message":
    "A chave de criptografia para armazenar segredos de webhooks não está configurada.",
  "error.webhook_secret_key_not_configured.hint":
    "Defina PORTALESS_WEBHOOK_SECRET_KEY (pelo menos 32 caracteres) no .env ou em Secrets no Cloudflare Pages. Gere uma sequência aleatória de 32+ caracteres com Node ou um gerenciador de senhas.",
  "error.backup_code_secret_not_configured.message":
    "O segredo do servidor para códigos de backup 2FA não está configurado.",
  "error.backup_code_secret_not_configured.hint":
    "Defina PORTALESS_BACKUP_CODE_SECRET (pelo menos 32 caracteres) no .env ou em Secrets no Cloudflare Pages. Gere uma sequência aleatória de 32+ caracteres com Node ou um gerenciador de senhas.",
  "error.public_origin_not_configured.message": "A URL pública do seu site não está configurada.",
  "error.public_origin_not_configured.hint":
    "Adicione PORTALESS_PUBLIC_URL=https://seu-site.example (ou http://localhost:3000 localmente) ao .env ou às variáveis de ambiente do Cloudflare Pages.",
  "error.server_misconfigured.message": "Falta uma variável de ambiente obrigatória do servidor.",
  "error.server_misconfigured.hint":
    "Verifique o .env ou Environment variables no Cloudflare Pages para variáveis obrigatórias como IP_HASH_SALT (usada na votação comunitária anônima) ou PORTALESS_PUBLIC_URL.",

  "mode.label": "Modo de interface",
  "mode.simple": "Simples",
  "mode.pro": "Avançado",
  "mode.switchedSimple": "Alterado para o modo Simples.",
  "mode.switchedPro": "Alterado para o modo Avançado.",
  "daily.viewSiteShort": "Ver site",
  "desk.simpleRecent": "Recentes",
  "pub.backToPosts": "Publicações",
  "pub.savedLocal": "Salvo neste dispositivo",
  "pub.publishAction": "Publicar",
  "pub.saveDraftAction": "Salvar rascunho",
  "pages.defaultHomeTitle": "Página inicial",

  "dock.navLabel": "Navegação rápida móvel",
  "dock.home": "Início",
  "dock.write": "Escrever",
  "dock.pages": "Páginas",
  "dock.look": "Visual",

  "autosave.savedLocal": "Rascunho salvo neste dispositivo.",
  "autosave.recoveryPrompt": "Um rascunho local mais recente foi encontrado neste dispositivo.",
  "autosave.restoreBtn": "Restaurar rascunho local",
  "autosave.discardBtn": "Descartar",
  "autosave.restored": "Rascunho local restaurado.",
  "autosave.discarded": "Rascunho local descartado.",
  "autosave.offlineSaved": "Você parece estar offline. Seu rascunho está salvo neste dispositivo e pronto para tentar novamente ao reconectar.",

  "toast.dismiss": "Fechar notificação",
  "daily.backups": "Backups",
  "nav.backups": "Backups",
  "backups.title": "Backups e Restauração",
  "backups.subtitle": "Valide e restaure o conteúdo e a aparência do seu site a partir de um backup JSON do Portaless. Os arquivos do Core nunca são modificados.",
  "backups.step1Title": "1. Selecionar arquivo de backup",
  "backups.step1Badge": "JSON",
  "backups.downloadSample": "Baixar modelo de backup",
  "backups.step2Title": "2. Pré-visualização Dry-Run",
  "backups.step2Badge": "Verificado",
  "backups.coreProtectedNotice": "Os arquivos do Core são protegidos e não serão tocados. Apenas conteúdo e arquivos de aparência do usuário são restaurados.",
  "backups.colCategory": "Categoria",
  "backups.colCount": "Arquivos",
  "backups.catPosts": "Publicações",
  "backups.catPages": "Páginas",
  "backups.catAppearance": "Aparência",
  "backups.colSelectedTotal": "Total selecionado",
  "backups.filesPreview": "Arquivos incluídos na restauração",
  "backups.step3Title": "3. Restaurar arquivos selecionados",
  "backups.step3Badge": "Seguro",
  "backups.restoreBtn": "Restaurar backup",
  "backups.progressStarting": "Preparando restauração…",
  "backups.progressRestoring": "Restaurando",
  "backups.progressDone": "Restauração concluída",
  "backups.toastDownloaded": "Modelo de backup baixado.",
  "backups.toastInvalid": "O arquivo de backup falhou na validação.",
  "backups.toastDryRunReady": "Pré-visualização verificada. Revise antes de restaurar.",
  "backups.toastSuccess": "Backup restaurado com sucesso.",
  "backups.toastFailed": "Não foi possível restaurar o backup.",
  "publicSync.title": "Publicar no Site Público",
  "publicSync.subtitle": "Projete apenas conteúdo publicado e sanitizado do seu Espaço Privado para seu repositório público do GitHub Pages ($0, fail-closed).",
  "publicSync.nodeNoticeTitle": "Modo Nó detectado",
  "publicSync.nodeNoticeBody": "A ponte Git de $0 no navegador usa GitHub Direct. Em um Nó próprio execute npm run sync:public:api com sua PORTALESS_PUBLIC_API_KEY.",
  "publicSync.publicRepoWarning": "Você está editando um repositório público. O fluxo Dual-Repo foi feito para operar do seu Espaço Privado para o seu Site Público.",
  "publicSync.step1Title": "1. Conectar destino público",
  "publicSync.step1Badge": "Config",
  "publicSync.targetRepoLabel": "Repositório público (usuario/repo)",
  "publicSync.targetRepoHint": "Apenas conteúdo publicado e sanitizado é projetado aqui. Arquivos do núcleo nunca são modificados.",
  "publicSync.targetBranchLabel": "Branch destino",
  "publicSync.deliveryModeLabel": "Modo de entrega",
  "publicSync.deliveryModePr": "Pull Request (recomendado)",
  "publicSync.deliveryModeDirect": "Push direto na branch",
  "publicSync.directWarning": "O modo direto envia alterações sem revisão prévia por Pull Request.",
  "publicSync.saveDestination": "Salvar destino",
  "publicSync.saving": "Salvando destino em src/config/public-sync.json…",
  "publicSync.saved": "Destino salvo em src/config/public-sync.json.",
  "publicSync.saveError": "Não foi possível salvar a configuração de destino.",
  "publicSync.errInvalidTarget": "Informe um owner/repo válido (sem '..' nem '-' inicial).",
  "publicSync.errSelfSync": "O repositório destino não pode ser igual ao seu repositório atual.",
  "publicSync.errInvalidBranch": "Informe um nome de branch válido.",
  "publicSync.step2Title": "2. Autorizar no GitHub (sem terminal)",
  "publicSync.step2Badge": "1 clique",
  "publicSync.step2Hint": "Crie um Fine-Grained PAT limitado apenas ao seu repositório público (Contents: Read & write, Pull requests: Read & write) e salve-o como secret no seu Espaço Privado.",
  "publicSync.createPatBtn": "Criar chave de publicação",
  "publicSync.saveSecretBtn": "Salvar chave no meu espaço privado",
  "publicSync.copySecretName": "Copiar PUBLIC_SYNC_TOKEN",
  "publicSync.copied": "Copiado",
  "publicSync.installWorkflowBtn": "Instalar / atualizar workflow no GitHub",
  "publicSync.workflowPreviewLabel": "Modelo de workflow (.github/workflows/publish-to-public.yml)",
  "publicSync.workflowNotInstalled": "O workflow publish-to-public.yml ainda não está instalado. Instale em 1 clique usando o link abaixo.",
  "publicSync.step3Title": "3. Pré-visualização e publicação",
  "publicSync.step3Badge": "Fail-Closed",
  "publicSync.previewReady": "Prontos para publicar",
  "publicSync.previewDrafts": "Rascunhos protegidos",
  "publicSync.previewPrivate": "Privados protegidos",
  "publicSync.previewScheduled": "Agendados protegidos",
  "publicSync.refreshPreview": "Atualizar pré-visualização",
  "publicSync.invalidFrontmatterWarning": "Arquivos com frontmatter inválido bloquearão a projeção",
  "publicSync.dryRunBtn": "Testar sem publicar (Dry-Run)",
  "publicSync.publishBtn": "Publicar no meu site público",
  "publicSync.dispatchingDryRun": "Iniciando verificação Dry-Run no GitHub Actions…",
  "publicSync.dispatchingPublish": "Iniciando projeção pública no GitHub Actions…",
  "publicSync.dispatchedDryRun": "Dry-Run enviado. Verificando status do workflow…",
  "publicSync.dispatchedPublish": "Projeção enviada. Verificando status do workflow…",
  "publicSync.dispatchError": "Não foi possível disparar o workflow de projeção pública.",
  "publicSync.runInProgress": "Workflow em execução",
  "publicSync.runCompletedOk": "Projeção concluída com sucesso.",
  "publicSync.runCompletedFail": "Projeção interrompida (fail-closed)",
  "publicSync.openPrLabel": "Pull Request aberto no site público:",
  "publicSync.viewActions": "Ver execução no GitHub Actions",
  "publicSync.runsTitle": "Execuções recentes de projeção",
  "publicSync.runsEmpty": "Nenhuma execução registrada ainda.",
  "publicSync.colStatus": "Status",
  "publicSync.colDate": "Data",
  "publicSync.colLink": "Detalhes",
  "publicSync.viewRun": "Ver execução",
  "offline.title": "Sem conexão com a internet",
  "offline.retry": "Tentar novamente",

  "applins.breadcrumb": "Applins e assinaturas",
  "applins.title": "Applins e verificação de assinaturas",
  "applins.subtitle":
    "Repositórios assinados no estilo F-Droid e verificação fail-closed (portaless-plugin-signature/v1 e v2 híbrido Ed25519 + ML-DSA-65). Nenhum Applin recebe nível Oficial ou Certificado apenas por autodeclaração.",
  "applins.runtimeNoticeTitle": "Hospedagem estática ($0 GitHub Pages) vs. nó ativo",
  "applins.runtimeNoticeBody":
    "No GitHub Pages ($0), o catálogo, as permissões e o verificador Ed25519 funcionam no navegador. Salvar repositórios comunitários e verificar assinaturas híbridas ML-DSA-65 exige um nó com armazenamento (Cloudflare Pages + D1 ou Docker/Node local).",
  "applins.reposHeading": "Repositórios de Applins",
  "applins.reposHelp":
    "Inscreva-se em repositórios HTTPS assinados (portaless-applins-index/v1). Cada repositório comunitário fixa seu DID e impressão digital SHA-256 no primeiro uso (TOFU) e nunca instala automaticamente.",
  "applins.reposEmpty": "Nenhum repositório comunitário adicionado ainda.",
  "applins.reposAddUrl": "URL do índice do repositório (HTTPS)",
  "applins.reposAddUrlPlaceholder": "https://applins.example.org/index.json",
  "applins.reposAddName": "Rótulo visível (opcional)",
  "applins.reposAddNamePlaceholder": "Applins da comunidade",
  "applins.reposAddSubmit": "Verificar e adicionar repositório",
  "applins.reposRemove": "Remover",
  "applins.reposBuiltIn": "Oficial (integrado)",
  "applins.reposCommunity": "Comunidade (fixado TOFU)",
  "applins.reposAddedToast": "Repositório verificado e salvo.",
  "applins.reposRemovedToast": "Repositório removido.",
  "applins.reposPinLabel": "Impressão digital fixada",
  "applins.reposDidLabel": "DID do publicador",
  "applins.reposVerifiedBadge": "Ed25519 + ML-DSA-65",
  "applins.reposStaticNotice":
    "Exibindo o catálogo oficial integrado. Conecte um nó com armazenamento para salvar repositórios personalizados.",
  "applins.catalogHeading": "Catálogo de Applins e permissões",
  "applins.catalogHelp":
    "Revise as capacidades declaradas, o isolamento isolated-vm e o acesso de rede antes de ativar qualquer Applin.",
  "applins.searchLabel": "Buscar Applins",
  "applins.searchPlaceholder": "Filtrar por nome, id ou capacidade…",
  "applins.catAll": "Todos",
  "applins.catMonetization": "Monetização",
  "applins.catCommunity": "Comunidade",
  "applins.catThemes": "Temas",
  "applins.catTools": "Ferramentas",
  "applins.catalogEmpty": "Nenhum Applin corresponde ao filtro atual.",
  "applins.sandboxBadge": "sandbox isolated-vm",
  "applins.egressNone": "egress: nenhum",
  "applins.egressNetwork": "egress: rede declarada",
  "applins.permissionsLabel": "Capacidades",
  "applins.sigHybridBadge": "v2 híbrido PQC",
  "applins.sigV1Badge": "v1 Ed25519",
  "applins.coreIntegrated": "Integrado no core",
  "applins.trustDirHeading": "Diretório de confiança",
  "applins.trustDirHelp": "DIDs oficiais fixados no core do Portaless:",
  "applins.verifyHeading": "Verificador de assinaturas ao vivo (v1 e v2)",
  "applins.verifyHelp":
    "Cole um manifest.json e um plugin-signature.json opcional (v1 Ed25519 ou v2 Ed25519 + ML-DSA-65) para verificar integridade e nível de confiança.",
  "applins.manifestLabel": "manifest.json (obrigatório em v1; opcional em v2)",
  "applins.signatureLabel": "plugin-signature.json (v1 ou v2; vazio = Comunidade)",
  "applins.verifySubmit": "Verificar assinatura criptográfica",
  "applins.verifyClear": "Limpar",
  "applins.verifyResultFallback": "Resultado da verificação",
  "applins.openConsole": "Abrir console",
  "applins.appBreadcrumb": "Console do Applin",
  "applins.appTitle": "Console do Applin",
  "applins.appBackLink": "Voltar a Applins e assinaturas",
  "applins.appUnknownId": "Id de Applin desconhecido ou inválido.",
  "applins.appRunHeading": "Executar no sandbox",
  "applins.appRunHelp":
    "Executa o Applin registrado e ativo no nó. O código nunca vem do navegador; o sandbox reverifica o SHA-256 do artefato antes de executar.",
  "applins.appPayloadLabel": "Payload (JSON, opcional)",
  "applins.appRunSubmit": "Executar Applin",
  "applins.appResultHeading": "Resultado",
  "applins.appStaticNotice":
    "A execução do sandbox requer o Modo Nó. Em hosts estáticos ($0 GitHub Pages) este console é somente leitura: catálogo, DIDs e capacidades continuam inspecionáveis.",
  "applins.appError": "Não foi possível executar o Applin.",
  "applins.installedHeading": "Applins instalados",
  "applins.installedHelp": "Applins registrados neste nó, com suas permissões ativas. A execução ocorre no sandbox isolated-vm.",
  "applins.installedEmpty": "Ainda não há Applins instalados neste nó.",
  "applins.installerOff": "Instalador HTTP desativado (PORTALESS_PLUGIN_INSTALLER). O catálogo continua inspecionável; instalar requer um nó com a flag ativada.",
  "applins.activeBadge": "ativo",
  "applins.inactiveBadge": "inativo",
  "applins.installButton": "Instalar",
  "applins.installDialogTitle": "Instalar Applin (instalador HTTP)",
  "applins.installManifestLabel": "manifest.json (JSON, com id canónico)",
  "applins.installSignatureLabel": "plugin-signature.json (envelope híbrido v2)",
  "applins.installCodeLabel": "Código do plugin (arquivo entry)",
  "applins.installPasswordLabel": "Senha de admin (step-up)",
  "applins.installTotpLabel": "Código TOTP (se habilitado)",
  "applins.installSubmit": "Instalar Applin",
  "applins.installCancel": "Cancelar",
  "applins.installSuccess": "Applin instalado.",
  "applins.installFailed": "A instalação falhou.",
  "applins.installInvalidJson": "JSON inválido no manifesto ou na assinatura.",
};

export const ADMIN_UI_DICTIONARY: Record<AdminUiLang, Record<AdminUiKey, string>> = {
  en: EN_DICT,
  es: ES_DICT,
  zh: ZH_DICT,
  pt: PT_DICT,
};

export function resolveAdminUiLang(raw?: string | null): AdminUiLang {
  if (!raw || typeof raw !== "string") return "en";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "es" || normalized.startsWith("es-")) return "es";
  if (normalized === "zh" || normalized.startsWith("zh-")) return "zh";
  if (normalized === "pt" || normalized.startsWith("pt-")) return "pt";
  return "en";
}

export function detectBrowserAdminLang(navLang?: string | null): AdminUiLang {
  if (typeof navLang === "string") return resolveAdminUiLang(navLang);
  if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
    return resolveAdminUiLang(navigator.language);
  }
  return "en";
}

function safeStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access restrictions
  }
  return null;
}

export function readAdminUiLang(
  storage: Pick<Storage, "getItem"> | null = safeStorage(),
  navLang?: string | null
): AdminUiLang {
  try {
    const stored = storage?.getItem(ADMIN_UI_LANG_STORAGE_KEY);
    if (stored && (ADMIN_UI_LANGS as readonly string[]).includes(stored)) {
      return stored as AdminUiLang;
    }
  } catch {
    // fallback to browser language
  }
  return detectBrowserAdminLang(navLang);
}

export function writeAdminUiLang(
  lang: string,
  storage: Pick<Storage, "setItem"> | null = safeStorage()
): AdminUiLang {
  const resolved = resolveAdminUiLang(lang);
  try {
    storage?.setItem(ADMIN_UI_LANG_STORAGE_KEY, resolved);
  } catch {
    // ignore quota/private-mode errors
  }
  return resolved;
}

export function tAdmin(
  key: string,
  lang: AdminUiLang = readAdminUiLang(),
  params?: Record<string, string>
): string {
  const dict = ADMIN_UI_DICTIONARY[lang] ?? ADMIN_UI_DICTIONARY.en;
  let value = (dict as Record<string, string>)[key] ?? (ADMIN_UI_DICTIONARY.en as Record<string, string>)[key] ?? key;
  if (params) {
    for (const [paramKey, paramValue] of Object.entries(params)) {
      value = value.replaceAll(`{${paramKey}}`, paramValue);
    }
  }
  return value;
}

export function hasAdminUiKey(key: string): key is AdminUiKey {
  return Object.prototype.hasOwnProperty.call(ADMIN_UI_DICTIONARY.en, key);
}

export function applyAdminUiTranslations(root: ParentNode, lang: AdminUiLang): void {
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    if (key && hasAdminUiKey(key)) {
      el.textContent = tAdmin(key, lang);
    }
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-placeholder]")) {
    const key = el.getAttribute("data-i18n-placeholder");
    if (key && hasAdminUiKey(key)) {
      el.setAttribute("placeholder", tAdmin(key, lang));
    }
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-aria]")) {
    const key = el.getAttribute("data-i18n-aria");
    if (key && hasAdminUiKey(key)) {
      el.setAttribute("aria-label", tAdmin(key, lang));
    }
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-title]")) {
    const key = el.getAttribute("data-i18n-title");
    if (key && hasAdminUiKey(key)) {
      el.setAttribute("title", tAdmin(key, lang));
    }
  }
}

export function initAdminUiLang(root: Document = document): AdminUiLang {
  const initial = readAdminUiLang();
  const selects = Array.from(root.querySelectorAll<HTMLSelectElement>("[data-portaless-admin-lang]"));

  function syncAll(next: AdminUiLang, persist: boolean): void {
    const resolved = persist ? writeAdminUiLang(next) : resolveAdminUiLang(next);
    for (const sel of selects) {
      if (sel.value !== resolved) sel.value = resolved;
    }
    applyAdminUiTranslations(root, resolved);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(ADMIN_UI_LANG_EVENT, { detail: { lang: resolved } }));
    }
  }

  for (const sel of selects) {
    sel.value = initial;
    sel.addEventListener("change", () => {
      syncAll(resolveAdminUiLang(sel.value), true);
    });
  }

  syncAll(initial, false);
  return initial;
}
