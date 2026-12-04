# LCode Design System

Read this entry for every UI change. It retains complete common constraints. Before implementing an affected topic, you must read its detailed rules below; explicit full-document requirements still take precedence. Do not pre-load every unrelated reference.

| Affected topic                                                | Required reference                                                                |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Colors, status and overlay tokens                             | [Color palette](docs/design/reference.md#color-palette)                           |
| Fonts, UI scale or Markdown typography                        | [Typography](docs/design/reference.md#typography)                                 |
| Any new or changed container, border radius or overlay        | [Radius](docs/design/reference.md#radius)                                         |
| Control dimensions or hit targets                             | [Sizing](docs/design/reference.md#sizing)                                         |
| Buttons, inputs, cards, menus, dialogs, tabs, chat or tool UI | [Components](docs/design/reference.md#components) — read the affected subsections |

The [complete reference](docs/design/reference.md) retains the original detailed guide. Keep common rules below synchronized with that reference; the design-entry regression checks this boundary.

## Highest-priority UI constraint

The dedicated `text-ui-*` scale is a mandatory repository-wide constraint for application interface typography:

- UI components must use `text-ui-xl`, `text-ui-lg`, `text-ui-base`, `text-ui-caption`, `text-ui-sm`, or `text-ui-xs`.
- The new-conversation welcome heading alone may use `text-ui-greeting`: the user requested the larger hero greeting. It follows the UI setting with a +16px desktop / +10px compact offset; do not use it for ordinary controls or other headings.
- Do not introduce Tailwind's built-in `text-base`, `text-sm`, or `text-xs` for application UI.
- Do not introduce arbitrary UI font sizes such as `text-[13px]` or inline `font-size` values.
- The only content-level exceptions are code, Diff, and terminal rendering that consume their independent numeric font-size settings. Their surrounding controls, labels, headers, and metadata must still use `text-ui-*`.
- Mobile Web editable inputs that must prevent iOS focus zoom use the fixed `text-mobile-input-safe` compatibility token (16px). Do not use it as a general UI hierarchy token.
- Never implement interface font scaling by changing `html` or `document.documentElement.style.fontSize`; update only `--ui-font-size`.

Treat violations of this section as design-system defects, not stylistic preferences.

### Public website typography

The standalone pages in `cfworker-remote/site` use scoped `--site-text-*` tokens: hero
`clamp(2.5rem, 5vw, 4.75rem)`, heading `clamp(1.8rem, 3vw, 2.75rem)`, lead `1.125rem`,
body `1rem`, and caption `0.875rem`. These marketing pages are separate documents;
their CSS must never load in the application or change application font settings.
Use the Botanical Gray / Night Black semantic palette, inline disclosures instead of
modal navigation, visible keyboard focus, and single-column layouts on small screens.

## Product Character

LCode is a desktop-first and web-compatible AI workspace. The interface should feel calm, dense, and operational rather than decorative.

Design for:

- long sessions
- high information density
- readable chat and tool output
- keyboard-driven workflows
- desktop and web parity
- macOS, Windows, and Linux compatibility
- internationalization and variable text length
- light and dark themes, plus Zai variants already supported by the codebase

Avoid:

- oversized marketing-style spacing
- playful gradients as the default UI language
- bright full-surface brand fills
- ambiguous hierarchy between background, card, and popover surfaces

## Theme Modes

User-facing theme choices are, in display order:

- System (dynamic: resolves to Night Black / Botanical Gray via `prefers-color-scheme`)
- Night Black / 暗夜黑 (`zai-dark`, dark base, default)
- Botanical Gray / 草木灰 (`zai-light`, light base)
- Sunset Yellow / 落晖黄 (`sepia-light`, light base)
- Sky Blue / 天空蓝 (`midnight-blue`, light base)
- Mountain Green / 远山绿 (`forest-dark`, light base)
- Cinnabar Red / 朱砂红 (`cinnabar`, light base)
- Ink Purple / 烟墨紫 (`inkpurple`, dark base)
- Kraft Parchment / 素笺褐 (`kraft`, light base)

The canonical registry lives in `packages/ui/src/themeConfig.ts` (`THEME_OPTIONS`), re-exported by `useTheme.ts`. Pickers, validation, runtime projection and the Vite-generated HTML bootstrap all derive from it. Extend the registry, its variable blocks in `packages/ui/src/styles.css`, and both locales; never add a bootstrap whitelist copy. Theme ids remain compatible with saved preferences.

Layering rules:

- Dark-base themes activate with `dark` + `theme-<id>` on the document root; the `theme-<id>` block only overrides variables that differ from the `.dark` foundation. Light-base themes activate with `theme-<id>` only, layering diffs on the `:root`/`@theme` light foundation. `theme-<id>` must never be used as a subtree-forced class — local light-forcing keeps reusing the full `theme-zai-light` block.
- All themes share the canonical CSS variable set (including the `--color-chat-*` conversation typography tokens defined in `specs/ui-theme-modes.md`). Do not add single-theme private variable names, do not redefine legacy `--color-icon-blue` or `--color-markdown-inline-code` compatibility aliases, and keep the transparent root background (Electron vibrancy).
- Follow-system always resolves to the Zai pair, never to the new themes, and theme toggling shortcuts land on the opposite Zai side.
- `dark:` utilities follow the selected root `.dark` class through the global custom variant. Prefer semantic tokens for theme styling; explicit user choice takes precedence over OS preference. Validate all eight palettes, including a selected base opposite to the OS.

Default light and dark CSS variables still exist as fallback foundations, but new UI should be validated against Zai Light and Zai Dark as the active light/dark experiences.

## Color Usage Rules

- Use semantic tokens, not raw one-off color values.
- Prefer `bg-background + text-foreground` for page roots.
- Prefer `bg-card` or `bg-surface` for normal content containers.
- Prefer `bg-popover` or `bg-menu` for overlays; pair with `border-popover-border` or `border-border`.
- Prefer `bg-hover` for generic hover and `bg-selected` for selection.
- Each theme has three distinct roles: page background, hover surface, and selected surface (palette in `specs/ui-theme-modes.md`). Selected controls retain their fill on hover/focus; navigation text and icons inherit the active or inactive foreground. Input and unchecked-checkbox borders must remain visible on popovers and surfaces.
- Prefer `bg-primary text-primary-foreground` for the default primary button.
- Prefer text hierarchy to create information density before adding more borders or colors.
- Keep brand color usage sparse and intentional.
- Never mix `bg-background`, `bg-card`, and `bg-surface` without a clear layering reason.
- Never replace semantic tokens with ad hoc values like `text-white/60`, `border-white/10`, or arbitrary neutral alpha fills.

- `DesktopWindowFrame` uses `bg-background-alt` on macOS desktop. Windows, Linux, and Web keep `bg-background-win-alt`; child surface colors remain independent.
- Linux desktop uses a `16px` outer window-shell radius around the `12px` workspace panels and their `4px` outer inset. Keep the shell radius and compositor clip path equal; maximized windows use `0px`.

## Spacing

Base spacing unit is `4px`.

Recommended rhythm:

- `4px`: tight icon/text spacing
- `8px`: compact control padding and inline gaps
- `12px`: dense list items and menu rows
- `16px`: standard card and panel padding
- `20px` to `24px`: larger sections or dialog interiors

Spacing rules:

- Keep dense operational UI compact by default.
- Prefer a small set of repeated gaps and paddings instead of arbitrary values.
- In flex layouts with text, add `min-w-0` where truncation or shrink is required.
- In nested scroll or split-panel layouts, add `min-h-0` where scrolling must be allowed.
- Prefer `w-full + max-w-*` over hard-coded widths when possible.

## Elevation and Depth

LCode should use restrained depth. Layer primarily through background contrast, borders, and radius before relying on heavy shadows.

Recommended elevation levels:

- **Base**: no shadow, structure comes from background contrast
- **Surface**: very subtle border-led separation
- **Overlay**: `shadow-md` for menus, popovers, dialogs
- **Attention**: `shadow-lg` only for toast, important floating cards, or rare emphasized panels

Depth rules:

- Do not rely on large soft shadows for ordinary layout.
- Menus and dialogs can feel elevated, but still compact and controlled.
- Background layering is usually more important than shadow strength.

## Motion

- Keep transitions fast and low-drama.
- Favor subtle fade, zoom, and directional slide for overlays.
- Motion should clarify state change, not decorate the screen.
- Avoid long, springy, or playful animations in the main workspace.

## Workspace layout

Desktop and wide Web workspace content uses independent conversation, bottom terminal, and Side Pane frames. The conversation frame contains WorkspaceHeader and conversation; the optional terminal has its own frame below it, and Side Pane owns its tab bar. Frames use their own background and border, with 4px resizable gaps matching the macOS outer inset. Resize handles keep a transparent 4px hit area and show a 2px tertiary foreground (`foreground-subtlest/50`) line on hover, focus or drag. The indicator extends along the panel edge, inset by the panel radius at both ends, with rounded ends and no mask. Layout frames do not count toward content radius levels. Mobile remote control retains its single-column and drawer presentation.

## Responsive Behavior

The product is desktop-first, but UI must remain functional on smaller screens.

Rules:

- Start with a stable base layout, then enhance with breakpoints.
- Use breakpoints mainly for layout, width, visibility, and density changes.
- Do not change the semantic meaning of components across breakpoints.
- Prefer changing `max-width`, `grid`, `flex`, and visibility over changing component identity.
- Preserve primary actions at all breakpoints; do not hide core workflows behind desktop-only affordances.

## Accessibility and Internationalization

- Support keyboard navigation as a first-class interaction path.
- Preserve visible focus behavior through the repo's established focus styling patterns.
- Ensure contrast remains safe in light, dark, and Zai modes.
- Write layouts that tolerate longer translations.
- Avoid icon-only meaning when a text label is practical.
- Use semantic status colors together with readable text, never by color alone.

## Implementation Guidance

- Reuse existing semantic Tailwind utilities before adding new tokens.
- Reuse component primitives in `packages/ui/src/components/ui/` before inventing one-off variants.
- Match current density and component proportions already established in the repo.
- If a new UI need appears, first decide whether it belongs to structure, surface, interaction, or state. Then choose tokens accordingly.
- When in doubt, prefer quieter UI and stronger information hierarchy.

## Do

- use semantic color tokens consistently
- preserve the distinction between page background, card, and overlay surfaces
- keep controls compact and operational
- use text hierarchy to express density
- use monospace for technical values and command-like content
- support all shipped themes
- design for desktop, web, and cross-platform rendering constraints
- account for localization and long labels

## Don't

- use raw one-off colors in ordinary UI work
- fill large surfaces with brand color
- add arbitrary radii, shadows, widths, or heights without a stable system reason
- make menus and dialogs airy when they should be dense
- use semantic error or success colors for non-semantic decoration
- create components that only look correct in one theme
- trade clarity for visual novelty in tool-heavy screens
