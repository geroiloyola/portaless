import type { BlockDefinition, ProfileProps } from "./block-schema";
import { isExternalHttpUrl, isSafeUrl } from "./md-ast-to-dom";

const LINK_KINDS = new Set(["web", "github", "mastodon", "email", "rss"]);

export const profileBlock: BlockDefinition<"profile"> = {
  type: "profile",
  label: "Perfil",
  description: "Tarjeta de autor con biografía y hasta 6 enlaces verificables (rel=me).",
  defaultProps: (): ProfileProps => ({
    name: "Tu nombre",
    role: "Autor / Creador",
    bio: "Una breve presentación sobre tu trabajo y tus temas.",
    links: [{ label: "Sitio web", href: "https://example.com", kind: "web" }],
  }),
  validate(props) {
    const errors: string[] = [];
    if (!props.name || props.name.trim().length === 0 || props.name.length > 60) {
      errors.push("El nombre es obligatorio (≤60 caracteres).");
    }
    if (props.bio && props.bio.length > 400) {
      errors.push("La biografía admite como máximo 400 caracteres.");
    }
    if (props.avatar && (!isSafeUrl(props.avatar.src) || !props.avatar.alt.trim())) {
      errors.push("El avatar requiere una URL válida y texto alternativo.");
    }
    if (!Array.isArray(props.links) || props.links.length > 6) {
      errors.push("Máximo 6 enlaces en Perfil.");
    } else {
      props.links.forEach((link, idx) => {
        if (!link.label.trim()) errors.push(`Enlace ${idx + 1}: etiqueta requerida.`);
        if (!isSafeUrl(link.href)) errors.push(`Enlace ${idx + 1}: URL inválida.`);
        if (!LINK_KINDS.has(link.kind)) errors.push(`Enlace ${idx + 1}: tipo inválido.`);
      });
    }
    return { valid: errors.length === 0, errors };
  },
  render(props, ctx = {}) {
    const doc = ctx.doc ?? document;
    const section = doc.createElement("section");
    section.className = "pl-block pl-profile";

    if (props.avatar && isSafeUrl(props.avatar.src)) {
      const img = doc.createElement("img");
      img.className = "pl-profile__avatar";
      img.setAttribute("src", props.avatar.src);
      img.setAttribute("alt", props.avatar.alt || props.name);
      img.setAttribute("loading", "lazy");
      section.appendChild(img);
    }

    const body = doc.createElement("div");
    body.className = "pl-profile__body";

    const nameEl = doc.createElement("h2");
    nameEl.className = "pl-profile__name";
    nameEl.textContent = props.name || "Tu nombre";
    body.appendChild(nameEl);

    if (props.role && props.role.trim()) {
      const roleEl = doc.createElement("p");
      roleEl.className = "pl-profile__role";
      roleEl.textContent = props.role.trim();
      body.appendChild(roleEl);
    }

    if (props.bio && props.bio.trim()) {
      const bioEl = doc.createElement("p");
      bioEl.className = "pl-profile__bio";
      bioEl.textContent = props.bio.trim();
      body.appendChild(bioEl);
    }

    if (Array.isArray(props.links) && props.links.length > 0) {
      const nav = doc.createElement("div");
      nav.className = "pl-profile__links";
      for (const link of props.links.slice(0, 6)) {
        if (!link.label.trim() || !isSafeUrl(link.href)) continue;
        const a = doc.createElement("a");
        a.className = "pl-profile__link";
        a.dataset.kind = LINK_KINDS.has(link.kind) ? link.kind : "web";
        a.setAttribute("href", link.href.trim());
        const isIdentity = link.kind === "mastodon" || link.kind === "github";
        if (isExternalHttpUrl(link.href)) {
          a.setAttribute("target", "_blank");
          a.setAttribute("rel", isIdentity ? "me noopener noreferrer" : "noopener noreferrer");
        } else if (isIdentity) {
          a.setAttribute("rel", "me");
        }
        a.textContent = link.label.trim();
        nav.appendChild(a);
      }
      body.appendChild(nav);
    }

    section.appendChild(body);
    return section;
  },
};
