# OneSync contribution rules

## Product scope and project map

The active product is [tauri-ui/](tauri-ui/): Tauri 2, Rust, React, TypeScript and shadcn/ui (Radix, preset `b27I2r6G`). Tauri keeps only the legacy data-import paths needed to preserve existing user settings and History.

Legacy settings and History imports are supported, but passing source tests does not establish full operational parity. Record the limits of every verification run.

| Location | Responsibility |
| --- | --- |
| [tauri-ui/src/](tauri-ui/src/) | React UI, shadcn components, localization and typed desktop service. |
| [tauri-ui/src/remote/](tauri-ui/src/remote/) | React remote web surface using shadcn/ui and the shared OneSync theme. |
| [tauri-ui/src-tauri/src/lib.rs](tauri-ui/src-tauri/src/lib.rs), [tauri-ui/src-tauri/src/main.rs](tauri-ui/src-tauri/src/main.rs) | Tauri lifecycle, commands/events, paths, settings and sync orchestration. |
| [tauri-ui/src-tauri/remote-assets/](tauri-ui/src-tauri/remote-assets/) | Generated web bundle embedded by Rust; rebuild from `tauri-ui/src/remote/` with `npm run build:remote`. |
| [tauri-ui/src-tauri/src/sync/](tauri-ui/src-tauri/src/sync/) | Rust comparison, copy and reconciliation engine. |
| [tauri-ui/src-tauri/src/tray.rs](tauri-ui/src-tauri/src/tray.rs) | Native tray menu and icon state. |
| [scripts/](scripts/), [tauri-ui/scripts/](tauri-ui/scripts/) | Shared workspace/version tools and Tauri package build/test harnesses. |
| [.github/](.github/), [.vscode/](.vscode/) | CI workflows and workspace editor tasks/settings. |
| [assets/brand/](assets/brand/) | Canonical shared SVG brand artwork. Generated formats are build output. |
| [config/release-notes.json](config/release-notes.json) | Shared English/Vietnamese release metadata. |
| [docs/](docs/) | Maintained guides and dated audit snapshots. |
| [dist/](dist/) | Ignored Tauri staging, releases and local test evidence. Preserve existing artifacts. |

The root [package.json](package.json) and [package-lock.json](package-lock.json) are workspace metadata, version source and shared tooling. Do not add another desktop runtime or packaging dependencies; the application is built from the Tauri package.

## Tauri implementation rules

- Keep UI changes in `tauri-ui/src/` and native/data/sync changes in `tauri-ui/src-tauri/src/`. Use `tauri-ui/src/services/desktop.ts` for typed command/event access; validate command input and return safe, serializable error codes.
- Use React, shadcn/ui (Radix Rhea) and Tailwind CSS. Prefer the preset’s semantic tokens and component variants over hardcoded colors and layout values. Preserve loading, empty, error and success states, both themes, keyboard focus, localization and narrow/wide layouts. Design and verify mobile first, tablet second, and desktop last. Use Lucide icons that accurately represent their object or action; mark active navigation distinctly. Prefer localized placeholders over redundant visible labels on simple single-line fields, but preserve accessible names and visible labels for required, sensitive, validation, or ambiguous fields. Theme selection belongs in Settings; do not put a theme switch in the app or remote page header.
- Compose layout through Tailwind utilities in JSX or scoped `@apply` rules that reference the shared preset. Use semantic preset tokens for visual values and retain shared native, touch and viewport exceptions; do not add a second palette or raw component stylesheet.
- Keep remote page and nav headers free of hover tooltips; retain accessible names and keep longer help in the existing popovers.
- Use the shared `--onesync-form-control-height` token for single-line entry, search, selection controls, and single-line Buttons in desktop and remote forms: Input, Select trigger, search input, combobox input, numeric input, equivalent date/time controls, and Button. The token is 32px on wide layouts and 40px at widths up to 760px. Do not set one-off heights on individual controls; keep the shared values in [layout-tokens.css](tauri-ui/src/layout-tokens.css) and enforce them in both renderers. Multiline fields and toggles keep their own content/target sizing. Native window controls retain title-bar sizing.
- Keep page-title headers compact with the shared `--onesync-page-header-height` token: 64px wide, 56px at tablet widths, and 48px at mobile widths. The remote header may grow to 52px on mobile to contain its 44px account-menu touch target. Use minimum heights so long localized titles can wrap without clipping. Leave the native Windows title bar unchanged.
- Adapt touch with `any-pointer: coarse` and `hover: none` as well as viewport width. Keep visual control sizes on the shared token, expand small action hit areas to at least 44px, and retain tap, keyboard, and mouse paths. Compact History rows open event details on tap; left-swipe shortcuts may reveal only non-destructive details/open/download actions. Keep vertical pan native, provide a tap menu and Arrow-key alternative for wide-table column resizing, and fit dialogs to the visual viewport when the on-screen keyboard is open.
- Whenever navigation is horizontal, keep all items in one no-wrap row. Hide the brand/wordmark and collapse control while the nav is horizontal. Center each icon, label, and active marker on the same item axis. Allow horizontal scrolling with the scrollbar visually hidden; preserve touch and keyboard scrolling, and keep the selected item visible. Do not wrap a horizontal nav into multiple rows.
- At mobile and tablet widths (1024px and below), hide the page header and navigation after deliberate downward scrolling; reveal them on reverse scrolling or at the top. Keep them visible while an editable control is focused. Leave the native desktop title bar and wide desktop navigation unchanged, and collapse the responsive layout tracks so content can use the recovered space. Desktop History is the exception: keep its navigation and compact toolbar fixed while results scroll so the controls do not move beneath the pointer. At 761–1024px use a temporary Desktop icon rail without changing the saved sidebar preference.
- Remote pages refresh the active view automatically while the browser is visible; do not add routine Refresh buttons. Keep Overview recent activity capped at five events. Put visible list pagination at the bottom of the scrollable content. Size the Showing range and control group intrinsically and keep them on one row whenever the combined content fits; keep the range at the start edge and controls at the end edge. Do not stack them at a generic viewport breakpoint. Preserve the shared 40px visible control token and 44px touch hit areas without inflating layout boxes. At 420px and below, use a compact numeric range and hide first/last shortcut buttons when a page-size selector is present; the direct page entry remains available to jump to any page. Wrap only when the measured minimum content width still does not fit, without horizontal overflow or losing page size, range, or direct page entry.
- Use the shared shadcn/Radix components for both the desktop renderer and LAN remote web. Keep Inter locally bundled and keep the LAN CSP nonce-only for runtime styles. Keep remote UI source in `tauri-ui/src/remote/`; `remote-assets/` is generated build output, not a second hand-authored renderer. Share the OneSync brand theme and pagination component where the interaction matches.
- Put application-owned English/Vietnamese copy in `tauri-ui/src/i18n.ts`. Preserve user-entered names, paths and imported text literally. Keep technical details in Rust diagnostics, not user-facing messages.
- Resolve Setup and Portable storage through the Tauri data-path helpers. Preserve the shared `%APPDATA%\OneSync` Setup root, the `OneSyncData` Portable sidecar, source-preserving import, atomic settings writes, SQLite safety and single-instance boundary.
- Keep sync semantics aligned with the compatibility rules: one-way source authority, two-way conflict behavior, no deletion propagation, safe atomic copies, watcher recovery and lifecycle serialization. Extend Rust tests for semantic changes.
- Preserve the process-wide limit of 32 concurrent per-file operations in addition to each profile's worker limit. It does not bound every directory scan or filesystem metadata call.
- Derive application icons from [assets/brand/onesync.svg](assets/brand/onesync.svg) and its tray overlay. Do not load brand assets remotely.
- Test destructive filesystem/history behavior only with isolated fixtures, never real sync folders or user app data.

## Commands and verification

Install shared tools with `npm ci` and Tauri UI tools with `npm ci --prefix tauri-ui`.

| Command | Scope |
| --- | --- |
| `npm test` | Tauri React component and build-script tests; not Rust or packaged-release tests. |
| `npm run test:tauri:coverage` | Tauri TypeScript/React source coverage from the Vitest unit suite; browser smoke coverage is reported separately. |
| `npm run lint` | Tauri frontend and scripts (ESLint). |
| `npm run format` / `npm run format:check` | Prettier for frontend source, scripts and configs; excludes generated assets and the lockfile. |
| `npm run typecheck` | Tauri TypeScript build check. |
| `npm run test:tauri:remote-ui` | Remote React/shadcn browser smoke with isolated populated and empty fixtures. |
| `npm run test:tauri:native-ui` | Isolated Windows WebView2 smoke; not a packaged-release smoke. |
| `npm run test:tauri:wdio` | Tauri debug build and Windows WebDriver desktop flows. |
| `cargo fmt --manifest-path tauri-ui/src-tauri/Cargo.toml -- --check` | Rust formatting. |
| `cargo clippy --manifest-path tauri-ui/src-tauri/Cargo.toml --all-targets --all-features --locked -- -D warnings` | Strict Rust lint. |
| `npm run test:tauri:rust` | Rust unit and integration tests. |
| `npm run lint:md` | Maintained Markdown and local-link check. |
| `npm run build:setup` / `npm run build:portable` | Tauri Windows packages under root `dist/`. |

After changes, run the relevant documented checks. For UI changes inspect both themes and narrow/wide widths; component tests do not replace direct interaction checks. If assets/runtime paths change, package the affected target and verify packaged resources. Report test scope, skipped scenarios and environment limits honestly.

See the [repository hygiene policy](docs/REPOSITORY-HYGIENE.md). Keep UI evidence under `dist/test-results/` and use synthetic fixtures, never user data.

## Versioning and release artifacts

- Root `package.json.version` is the shared OneSync version source. Use root `npm run version:patch`, `version:minor` or `version:major` to update it and shared bilingual release metadata. A bump does not update Tauri dependencies, publish or close migration gates.
- Tauri Setup/Portable scripts live under `tauri-ui/`; root aliases invoke them. All active Tauri release output belongs in root [dist/](dist/), including staging, failure records, artifacts and SHA-256 manifests. Preserve prior builds/evidence; clean only output owned by the current operation.
- Source publication does not publish Windows executables. Verify packages separately and follow the [release security guidance](docs/SECURITY-CHECKS.md#windows-packages).
- Do not add a second runtime/package tree as part of routine Tauri work. If legacy data-import behavior changes, preserve source data and cover it with isolated Tauri tests.
