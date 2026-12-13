---
name: ui-design-and-responsive
description: Design, implement, and verify LCode Desktop and mobile Web remote-control UI components in packages/ui, packages/web, and packages/desktop/src/renderer. Complements DESIGN.md with responsive viewport rules, touch/hover isolation, focus preservation, overlay escaping, i18n copy discipline, and CSS selector performance.
---

# UI Interaction & Responsive Discipline

Read `DESIGN.md` first for theme tokens, typography, and component reuse; apply these behavioral rules across Desktop and mobile Web (`320px–390px`) surfaces.

## 1. Platform & Locale Boundaries

- Access platform capabilities strictly through `packages/ui/src/hooks/` and `IPlatformService` (`packages/shared/src/domains/ui-platform/platform.ts`)—never call `window.lcode` or `console.log` directly (use `packages/ui/src/logger.ts`).
- Route all user-visible natural-language product copy through typed i18n dictionaries (`verify-client-ui-i18n` rejects hardcoded JSX text and copy-bearing attributes).
- In `packages/ui` and `packages/web`, never call unguarded `crypto.randomUUID()` directly—plain-HTTP LAN mobile remote origins lack a Secure Context and throw at runtime; always guard with optional chaining and fallback (`verify-no-unknown-casts`).

## 2. Responsive Layout & Decision Order (`320px–390px` Mobile Web)

1. Reallocate space or wrap secondary toolbars first, then apply single-line truncation (ensuring full content remains inspectable via detail view/menu), then collapse familiar controls to icon-only with tooltips, and finally move secondary actions to an overflow menu.
2. Never hide primary actions, shrink touch targets, or mask layout collisions with global `overflow: hidden` clipping.

## 3. Touch Hover, Focus & Mobile Keyboard Discipline

- Gate pure hover visuals behind `@media (hover: hover)` and ignore touch pointer events in JS hover handlers so phone taps never leave sticky hover backgrounds or ghost action buttons.
- Keep text inputs at a **`>= 16px` font floor under `@media (pointer: coarse)`** to prevent iOS Safari auto-zoom on focus, and never auto-raise the mobile virtual keyboard unless the user explicitly tapped an input action.
- Preserve DOM identity and input/IME focus across width changes and session switches—avoid remounting heavy subtrees via `key={sessionId}`.

## 4. Feedback Lifetime, Overlays & Stylesheet Performance

- Mount transient success/error Toasts in an app-shell overlay host that survives closing the originating panel or dialog; failed deletions must keep the target row visible.
- Menus, popovers, and tooltips must close on `Escape` and outside click, escape ancestor `overflow` clipping via portals, and flip without oscillating.
- Keep CSS selectors bucketed on the rightmost subject (`verify-css-selectors`): never place `:has()` in an ancestor compound or leave `:has()`/`:not()`/`:empty` unkeyed.
