---
name: ui-accessibility
description: Accessibility and keyboard checklist for re-dbviewer UI. Apply when adding or changing dialogs, buttons, menus, tabs, forms, or data-grid interactions.
---

# UI accessibility (re-dbviewer)

Radix/shadcn primitives already give roles, focus trapping and keyboard support — **keep them; don't replace with plain `div`s.**

1. **Icon-only controls** (`size="icon"` buttons, toolbar icons) need `aria-label` (and a `Tooltip` for sighted users).
2. **Dialogs** use `Dialog` with a `DialogTitle` (visually hidden if needed) so screen readers name them; Esc closes, focus returns to the trigger.
3. **Forms:** every `Input` has a `Label` (`htmlFor`) or `aria-label`; show errors in text, not color alone.
4. **Keyboard:** everything reachable by Tab; custom shortcuts must not shadow browser/OS ones and are listed in `ShortcutsDialog`. Grid/tree interactions (select, edit, context menu) need a keyboard path, not only click/right-click.
5. **Focus:** never remove focus rings (`outline-none` only with a `focus-visible:ring-*` replacement).
6. **Contrast:** text/background from tokens (see `tailwind-v4-tokens`) — don't use `text-muted-foreground` for essential info on `bg-muted`.
7. **Test hooks:** query by role/label in tests (`getByRole`, `getByLabel`) so a11y regressions fail tests; keep `data-testid` for e2e only.
