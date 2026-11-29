---
name: tailwind-v4-tokens
description: Tailwind v4 CSS-first theming in re-dbviewer. Apply when adding colors, spacing, fonts, or dark-mode styles — use tokens from src/index.css, never raw hex or a tailwind.config.
---

# Tailwind v4 tokens (re-dbviewer)

- Config is CSS-first in `src/index.css` (`@import "tailwindcss"`, `@theme inline`). There is **no `tailwind.config.js`** — don't create one.
- Colors come from CSS variables (`--background`, `--primary` teal, `--accent`, `--muted`, `--border`…) mapped as `--color-*` in `@theme inline`. Use utilities (`bg-primary`, `text-muted-foreground`, `border-border`) — no raw hex/rgb in components.
- A new token = add the variable in `:root` **and** the dark variant, then expose it in `@theme inline`.
- Dark mode: `@custom-variant dark (&:is(.dark *))` → use `dark:` utilities. **Dark is the default theme; light is fully supported** — check both.
- Merge conditional classes with `cn()` from `@/lib/utils`; no string concatenation.
- Fonts: `font-sans` = IBM Plex Sans, `font-mono` = IBM Plex Mono (SQL, paths, cell values).
- Animations: `tw-animate-css` classes already imported; no extra animation lib.
