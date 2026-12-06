# AI, MCP & Skills Theme Guide

This guide is the public contract for AI assistants, MCP clients, and design Skills creating or customizing themes on a Portaless site.

Portaless separates **creative freedom** (colors, typography, rhythm, surfaces, light/dark moods) from **non-negotiable safety invariants** (strict CSP A-07, WCAG AA legibility, 375px mobile responsiveness, and satellite upgrade safety).

---

## 1. Where custom themes live (`userOwnedPaths` only)

Custom themes and styling belong strictly in `userOwnedPaths` (declared in `core-manifest.json`), never in `corePaths`:

- `src/config/site-skin.json` — active skin name and custom token overrides.
- `src/config/header.json` — `siteTitle`, `ecosystemTheme`, navigation links, and `publicLocales`.
- `src/styles/custom.css` — optional user-owned CSS overrides.

Keeping theme edits inside `userOwnedPaths` guarantees that future Portaless core updates never overwrite a creator's visual design.

---

## 2. Customizable CSS tokens (full creative freedom)

You can customize any of these tokens in `tokens`, `lightVars`, or `darkVars`:

| Category | Allowed tokens |
|---|---|
| **Surfaces & backgrounds** | `bg`, `surface`, `panel-bg`, `--portaless-bg`, `--ve-card-bg`, `--ve-hero-bg` |
| **Text & muted copy** | `text`, `fg`, `muted`, `--portaless-fg`, `--portaless-muted` |
| **Accent & interactive states** | `accent`, `accent-text`, `--portaless-accent`, `--ve-btn-bg`, `--ve-btn-fg` |
| **Borders & elevation** | `border`, `elevation`, `--portaless-border`, `--ve-card-border` |
| **Typography** | `font-display`, `font-sans`, `font-mono` (system or local self-hosted font stacks) |
| **Radii & spacing** | `radius-card`, `radius-button`, `radius-input`, `space-section` |

Any custom CSS variable inside the `--portaless-*` or `--ve-*` namespace is also accepted when its value passes safety validation.

---

## 3. Non-negotiable Portaless boundaries

Every theme created by a human, MCP client, or Skill must pass [`validateThemeDefinition()`](../src/lib/theme-contract.ts) and `npm run verify:design`:

1. **Strict CSP A-07:**
   - Zero remote `@import` rules and zero external `url(https://...)` assets.
   - Zero `javascript:`, `expression(`, `data:text/html`, `<script`, or `</style` payloads.
   - Zero inline `style="..."` attributes or inline `<script>` tags in templates.
2. **WCAG AA contrast (`>= 4.5:1`):**
   - Body text on background/surface must meet at least `4.5:1` contrast in both light and dark modes.
   - `validateThemeDefinition()` calculates contrast for hex and `rgb()` pairs and emits actionable warnings if contrast falls below `4.5:1`.
3. **Mobile & keyboard accessibility (`375px`):**
   - Zero horizontal overflow at `375px` viewport width.
   - Interactive controls must keep visible `:focus-visible` outlines and touch targets of at least `44px` on mobile.
4. **Zero new dependencies in `src/`:**
   - Do not add external CSS frameworks or runtime font CDNs.

---

## 4. Example valid theme definition

```json
{
  "name": "warm-editorial",
  "lightVars": {
    "bg": "#faf8f5",
    "surface": "#ffffff",
    "text": "#1f1d1a",
    "muted": "#5c5649",
    "accent": "#5a6b24",
    "border": "#e2ddd3",
    "font-display": "Georgia, 'Times New Roman', serif",
    "font-sans": "system-ui, -apple-system, sans-serif",
    "radius-card": "12px",
    "radius-button": "8px"
  },
  "darkVars": {
    "bg": "#171614",
    "surface": "#22201d",
    "text": "#f4f1ea",
    "muted": "#b8b1a3",
    "accent": "#9eb64d",
    "border": "#36322c"
  }
}
```

Validate programmatically before saving:

```ts
import { validateThemeDefinition } from "../src/lib/theme-contract";

const result = validateThemeDefinition(themeJson);
// -> { valid: true, errors: [], warnings: [], normalizedTokens: { ... } }
```

---

## 5. Verification before publishing

```bash
npm run verify:design
PORTALESS_SITE_PROFILE=starter npm run build
```

Both `/admin/appearance` and the MCP `apply_theme` tool enforce this contract automatically before persisting theme changes.
