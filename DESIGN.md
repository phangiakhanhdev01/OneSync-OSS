---
name: OneSync Tauri and LAN renderers
description: An operations interface shared by the desktop application and its LAN browser view.
---

# OneSync design system

Both renderers use shadcn/ui on Radix with Vite and Tailwind CSS 4. The source
of visual truth is [preset b27I2r6G](https://ui.shadcn.com/create?preset=b27I2r6G):
Rhea, Neutral, Blue, Lucide and variable Inter. Font files are bundled locally,
including Vietnamese, and no browser request to a font CDN is needed.

- [Preset and aliases](tauri-ui/components.json)
- [Theme tokens](tauri-ui/src/index.css)
- [Generated UI primitives](tauri-ui/src/components/ui/)
- [Shared OneSync controls](tauri-ui/src/components/primitives/)
- [Layout and touch tokens](tauri-ui/src/layout-tokens.css)
- [Desktop utility rules](tauri-ui/src/App.css) and [LAN utility rules](tauri-ui/src/remote/remote.css)

Put self-contained layouts in React with Tailwind utilities. For rules driven by a
container, pointer, viewport, or Radix slot, compose those same utilities with
`@apply` and a reference to the shared preset. Preserve the preset's light/dark
tokens; add named semantic colors only for product states the preset does not
have, such as sync success and degraded watchers. Keep native and behavioral
selectors, WebView fixes, and runtime dimension variables separate from theme
colors. Keep fixed control dimensions independent of renderer root font size.

Use Tailwind's shared spacing, text and radius scales across both renderers.
Use the Rhea component slots for Card padding and Field label spacing first.
Keep custom renderers' viewport, safe-area, native, and touch geometry
separate; don't add a second generic spacing scale. The shared
`text-caption` utility provides an explicit compact label size and line height.
Keep the preset's original primary and destructive values; derive primary
hover and accessible destructive text from the preset palette so tinted
backgrounds retain readable foregrounds in both themes.
Desktop and LAN primary navigation share the sidebar surface, primary
selection and hover colors, and a visible inset keyboard-focus outline.
Responsive layouts change geometry and marker placement, not the palette.
Apply hover only to hover-capable devices; touch still gets pressed feedback.
Navigation labels follow Rhea: 14/20, regular when idle, medium when selected.
Let Rhea controls own their type scale; do not apply an unlayered font reset to
buttons or inputs. Use sentence case for metadata and medium table headers.

Use Maskito for locale-formatted dates and numeric drafts, Input OTP for LAN
pairing, and Zod schemas to validate form data before submission. Display
dates according to the user's format, but send canonical date-only strings.
Keep incomplete drafts distinct from empty optional values. Do not mask
passwords, paths, or other free text. Rust remains authoritative for
filesystem, account, and deletion rules.

Keep the neutral canvas, blue selection and action accents, and semantic status
colors in both themes. Use Lucide for controls and keep the canonical OneSync
mark in the brand and native window. Do not put a theme switch in navigation;
the preference remains in Settings. The theme class lives on the document so
dialog, menu, popover and tooltip portals share the same colors.

Use the official Radix Rhea [Sidebar slots](tauri-ui/src/components/ui/sidebar.tsx)
for Desktop and LAN navigation. The same menu becomes a horizontal row at the
existing narrow breakpoint, without a modal drawer. Preserve the persisted
collapse state, active marker, native title bar, page order, and accessible names.
Keep the navigation landmark named without a visible Workspace heading.
Use a 32px circular background for the collapse/expand button in both renderers.
Desktop shares the Rhea sidebar surface and border across expanded, collapsed,
temporary rail, and horizontal layouts. The lightly rounded fills match the
primary Button: use `primary` for the current page, `primary-hover` for pointer
hover, and `primary-foreground` for text, icons and the active marker. Keep
keyboard focus distinct and do not show a lingering hover on touch-only devices.
On wide Desktop, use a 200px sidebar (64px collapsed), 44px rows, 4px gaps,
14px labels and 16px icons. Put the round toggle next to the OneSync wordmark
in the title bar, outside the drag region and the native window button group.
Hide it at 1024px and below. Keep the existing LAN colors and responsive
behavior. Use the shared 32px desktop and 40px narrow form control heights with
44px touch targets where needed. Preserve keyboard focus, visible loading,
empty, error and success states, and English/Vietnamese strings. Keep History
tables scrollable, use compact rows on touch widths, and keep pagination
visible beneath the data. Maintain the existing LAN CSP: use static CSS and
nonce only for runtime styles that need it.

On Desktop, widths 761–1024px use a temporary icon rail without changing
the user's saved expanded/collapsed choice. History keeps that rail or the
existing narrow navigation visible as the table scrolls. Its heading, search,
filter, sort and overflow menu share one toolbar. At 420px or narrower and
480px or shorter, fold the range into the summary and keep comfortable rows
to essential metadata, with complete information in the row details dialog.
Profiles composes its title with its controls when they fit. Overview uses a
single metric strip with section separators rather than individual cards.
LAN History keeps search next to the table tools when they fit and wraps the
tools as one group, retaining their existing dimensions and touch targets.
Keep the same grouping elsewhere: each Overview has one four-metric strip,
with a 2×2 grid on narrow surfaces. Desktop Settings uses aligned preference
rows and labeled sections; LAN keeps browser controls distinct from read-only
host values. Put the Sync guide beside the OneSync identity on both About
pages, wrapping only as needed. In LAN Accounts, group search, filter and
creation; keep the registration switch in a separate row so it is not
mistaken for a list filter. Use subtle dividing lines instead of nested
frames; preserve preset control sizes and the fully scrollable content area.

Give page headers and the content below them the same background. Align a
single one-pixel divider with the title and content edges in both renderers.
The native Windows caption, browser account controls and sidebar remain
independent of this page-header style.
Use section dividers between groups rather than both enclosing a group and
underlining it. Do not add a rule below a count-only profile summary or a
LAN data toolbar; retain table row boundaries and the pagination divider.

Keep modal titles and actions reachable at 320x360 and let one inner form
region scroll. In compact Desktop History, wrap detail text and keep the three
columns within their container. At narrow widths, LAN navigation uses a visual
overflow cue and remains a single horizontal row; read-only notifications do
not intercept navigation clicks. Browser language controls LAN display formats
independently of the displayed host preferences. Date filters still send
canonical date-only values.

Keep the Desktop document tied to the actual client viewport; page content
owns vertical scrolling, not the whole window. Never apply a single-line
input or button height token to a Switch track or a Checkbox indicator.
Use an associated label or padded hit area for touch and keep the preset
visual dimensions. Single-column filter dialogs keep the same 40/32 px
control sizing as their originating page. The complete History table may
scroll within its region, but the default column layout must not grow to
the length of the longest filename.

For flush caption buttons, paint hover fills through the transparent border
without removing the titlebar separator. For caption, narrow navigation,
and controls flush with a scrolling edge, keep the keyboard focus cue
inside the control. In LAN composite inputs the group owns the text-field
focus cue; keep an independent affordance for addon buttons and a visible
forced-colors fallback. Do not disable keyboard focus to hide a paint or
clipping defect.

Use square visual boxes for dialog close icons, scaled with the standard
control height, while keeping touch hit slop. Help and dialog close buttons
use one inset focus outline. Keep the compact filter's focused input outline
inside the field, leave vertical scroll padding, and put scrollable help
text in an inner pane so Radix can paint the arrow outside the surface.

Use the Rhea focus cue for regular controls. Do not add a second outline
over a component ring. Keep inset cues for clipped edges, the profile editor
tab panel, and independent calendar and password-visibility buttons. In
forced colors, use a system-color outline on the visible control or composite
owner, including the active pairing-code cell. Keep static compact History
activity and size text out of the Tab order. Imported/read-only file names
on the wide table open event details instead of acting as tooltip-only stops.

Use Empty for a search with no matching profiles, without adding a new card
or divider. At the compact breakpoint, pair the Filter and Sort buttons with
the Radix DialogTrigger; wider layouts continue to use PopoverTrigger. Keep
the page jump inside the Rhea Pagination landmark with real buttons and
locale-aware Maskito/Zod validation. Use FieldError for validation and Alert
for task failures without introducing duplicate announcements. The LAN
certificate instructions use Collapsible; the download link remains separate.

The shared Rhea calendar offers independent month and year controls and
keeps Maskito text entry and Zod validation. Use local calendar dates for
selection and serialize date-only strings without a UTC day shift. Use a
centered calendar dialog in short windows so the selectors stay reachable.
LAN uses Sonner with a same-origin bundled stylesheet under the existing
CSP. Its passive notices must not intercept navigation at narrow widths.

All data tables use TanStack Table v9 for the visible columns, row model,
sort intent, filter intent, page and column sizing state. Keep Rhea Table
markup and the existing compact layouts, gestures and keyboard controls.
Rust/LAN keep authority for filtering, sorting and pagination; never filter
or page the already paginated rows again in the browser.
