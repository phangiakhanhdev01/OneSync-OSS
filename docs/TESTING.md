# Tauri testing

The only active application test target is the Windows Tauri app in [tauri-ui/](../tauri-ui/). Source tests do not replace packaged Windows, upgrade, uninstall, and clean-environment checks.

Install dependencies:

~~~powershell
npm ci
npm ci --prefix tauri-ui
~~~

## Check npm dependencies

The root and `tauri-ui/` have separate lockfiles. Run both checks from the root:

~~~powershell
npm outdated
npm outdated --prefix tauri-ui
~~~

The Security workflow already audits both lockfiles in one job.

## CSS tools in VS Code

Open the repository root and install the workspace-recommended Tailwind CSS IntelliSense, Stylelint, and Prettier extensions.
Tailwind language mode understands Tailwind v4 syntax and provides class suggestions. Stylelint checks authored CSS in
the editor and in CI; the workspace disables the generic VS Code CSS validator to avoid reporting the same CSS twice.
Tailwind IntelliSense still flags invalid Tailwind syntax. Its optional shorthand suggestions are disabled in this workspace.

Prettier is the CSS formatter. CSS in build and test outputs (`dist/` and `tauri-ui/src-tauri/remote-assets/`) is not linted.
Regenerate the LAN bundle from source rather than editing it; CI still verifies that the tracked bundle is current.

## Test matrix

| Command | What it checks | Important limit |
| --- | --- | --- |
| `npm test` | Vitest React and build/contract tests; generates dependency notices. | Not Rust or browser E2E. |
| `npm run test:unit --prefix tauri-ui` | Vitest only, used by the Ubuntu frontend job. | Does not generate dependency notices. |
| `npm run test:tauri:coverage` | V8 coverage of the React/TypeScript source. | Does not count native or browser smoke coverage. |
| `npm run lint` / `npm run typecheck` | ESLint rules and TypeScript types, separately. | Not runtime tests. |
| `npm run lint:css` | Stylelint rules for Desktop and LAN source CSS. | Excludes generated bundles; visual issues still need UI tests. |
| `npm run format:check` / `npm run lint:md` | Prettier, Markdown rules and local links. | Rust has its own formatter. |
| `npm run test:tauri:rust` | Rust engine, History/storage, and API unit/integration tests. | Filesystem tests use isolated fixtures. |
| `npm run test:tauri:wdio` | Desktop E2E on a Tauri debug build; WDIO Spec, JUnit and failure screenshots. | Not a release build. |
| `npm run test:tauri:remote-ui:smoke` | Playwright LAN mock: session recovery, populated History, Vietnamese date display and ISO API query. | No actual Rust backend or TLS. |
| `npm run test:tauri:remote-ui` | Full Playwright LAN mock: layouts, themes, interaction, screenshot evidence. | Screenshots are evidence, not image-diff baselines. |
| `npm run test:tauri:remote-ui:a11y` | Playwright LAN smoke plus targeted axe checks. | Not a substitute for keyboard, Narrator and high-contrast review. |
| `npm run test:tauri:remote-lan` | Playwright against the actual Rust router/TLS in a test-only loopback fixture, including an exact-byte download. | Does not verify LAN discovery or an installed Windows package. |
| `npm run test:tauri:native-ui` | Legacy Playwright Desktop WebView2 and Portable smoke, retained during the WDIO handover. | Defaults to a dev run; use the tested Portable executable explicitly. |

Rust formatting and lint run separately from tests:

~~~powershell
cargo fmt --manifest-path tauri-ui/src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path tauri-ui/src-tauri/Cargo.toml --all-targets --all-features --locked -- -D warnings
~~~

## Sync and History regression fixtures

The Windows quality job repeats long-path publication and conflict-name tests with an extended temporary path. The Rust watcher fixtures simulate an unavailable one-way destination by renaming a temporary directory, then check reattachment and a full recovery pass. A separate deterministic case feeds one changed path after a 64-file scan and checks the number of files reconciled, not elapsed time or the number of directory entries read. Normal notifications select branches of the filtered traversal; unknown paths, queue overflow, recovery and the five-minute safety pass trigger a full scan.

Setup records the completed settings transfer in the destination before retrying History. Imported event fingerprints survive History deletion. SQLite replay resumes after an unchanged checkpoint, assuming immutable rows with increasing IDs. The fixtures cover moved and replaced backups, stale deletion previews and events inserted after preview, including backdated events. A deletion made before the first migration record exists cannot always be distinguished from data that has never been imported.

Windows replacement fixtures check that ordinary files retain a verifiable access-policy match and that an injected query failure skips the replacement with a History warning. Verification compares owner, group, discretionary access, and queryable access labels/policy on open file handles; it does not clone ACLs, read the privileged audit list, or prove equivalent EFS access. Encrypted destinations and unsupported or unverifiable policies are skipped. New files and conflict copies are not existing-file replacements.

## When suites run

- Pull requests and relevant pushes: Vitest, static checks, Cargo, Desktop WDIO and the fast Playwright LAN mock.
- Weekly or manually: the same gates plus full LAN mock, targeted axe checks and the real LAN TLS/API fixture. Set
  `ONESYNC_WDIO_AXE=1` to include the Desktop axe check locally.
- Release candidate: inspect the exact Setup and Portable manifests/hashes and run the Windows package checklist below.
  Debug WDIO and Playwright against a mocked server cannot certify a release.

Run native Desktop and WDIO package/debug checks sequentially on the same Windows machine. Keep report artifacts
under `dist/test-results/`: Vitest and WDIO JUnit, WDIO screenshots on failure, and Playwright JSON/screenshots.
For an unattended local run, install Chromium with `npm exec --prefix tauri-ui -- playwright install chromium`;
the LAN Playwright suite uses Edge when available before falling back to bundled Chromium.

## Real browser input regressions

Keep direct DOM/event tests for component logic and geometry, but do not count
them as mouse, keyboard, clipboard or touch interaction coverage.

| Surface | Actual browser input in the suite | Scope |
| --- | --- | --- |
| LAN PR smoke | Wheel to the bottom and back three times, verify chrome visibility and stable scrollport; swipe a compact History row left/right, check vertical pan and tap an exposed action, then drag a wide-table column using Chromium touch input. | Edge/Chromium with a mocked LAN API, not a physical phone. |
| LAN PR smoke and Desktop `--shadcn-smoke` | Reach History date filters with Tab/Shift+Tab, type a leap date one character at a time, and remove/retype a character. | Does not cover every locale or every keyboard path through the app. |
| LAN PR smoke on a disposable GitHub-hosted runner | Write a fixture value to that runner's clipboard and paste with Ctrl+V into the masked date field. | Explicitly skipped on local and self-hosted runners to preserve the user's clipboard. |

Targeted commands for the interaction regressions:

- `node tauri-ui/scripts/test-remote-ui.cjs --touch-swipe-audit` (run
  `npm run build:remote --prefix tauri-ui` first) runs the LAN touch checks alone.
  The same assertions also run in LAN PR smoke.
- `npm run test:tauri:native-ui -- --shadcn-smoke --prebuilt-remote --native-wheel-chrome-audit`
  runs ten consecutive bottom/top cycles on a compact Desktop viewport, with real
  wheel events and visible-state assertions at both boundaries. Standard Desktop
  `--shadcn-smoke` runs three strict cycles.

## Desktop E2E geometry

WebdriverIO resizes and centers the actual Windows application within a monitor's usable work area.
It keeps feasible viewport sizes exact. If a physical matrix case cannot fit any active monitor,
the runner reports the requested case as unsupported instead of reducing the dimensions silently.

GitHub Actions sets the Windows runner's display to 1920x1080 before WebdriverIO and checks
the usable work area with the same probe as the tests. The taskbar and frame can still prevent
exact fullscreen-width or taller optional cases from fitting; their documented fallbacks still run.

The Playwright WebView2 harness sets renderer viewport metrics for its responsive matrix without moving
or resizing the native application. Run `npm run test:tauri:native-ui -- --viewport-simulation-smoke`
to assert the native bounds are unchanged while taking screenshots at 390×844, 1180×780 and 3840×2160.
Native maximize/restore remains a separate check that operates on the real window.

To check the short-window dialog and compact History regressions on the
exact Portable executable, run the focused layout smoke:

~~~powershell
$env:ONESYNC_PORTABLE_EXE_PATH = (Resolve-Path 'dist/releases/<build ID>/OneSync-<version>-win-x64-portable.exe').Path
npm run test:tauri:native-ui -- --desktop-layout-smoke
~~~

The isolated WebView run measures dialog scrolling and button reachability
at 320x360, and checks that compact History fits at 320 and 390 px with
populated data. It writes measurements and screenshots under
`dist/test-results/tauri-native-ui/`.

For the minimum-window document, switch and checkbox geometry, filter
scrolling, and the wide History table defaults, run the narrower resize
regression on that same Portable executable:

~~~powershell
npm run test:tauri:native-ui -- --desktop-resize-smoke
~~~

This probe separates root scrolling from intentional pane or table
scrolling, and checks visible control sizes separately from hit targets.

To check caption painting and keyboard focus on the same Portable executable,
run the isolated WebView2 focus probe:

~~~powershell
npm run test:tauri:native-ui -- --desktop-focus-smoke
~~~

The LAN focus probe checks edge controls, grouped fields, addon buttons,
and the forced-colors fallback:

~~~powershell
npm run build:remote --prefix tauri-ui
node tauri-ui/scripts/test-remote-ui.cjs --focus-ownership
~~~

## Windows 11 Snap Layouts

On an interactive Windows 11 desktop, close other OneSync instances before running the native probe. It uses a
temporary Portable copy, moves the mouse and selects a Windows Shell Snap tile; do not interact with the desktop
during that short run. It does not change Snap preferences or install the application. Desktop smoke tests that
only drive WebView2 cannot prove the operating-system menu appeared.

~~~powershell
python tauri-ui/scripts/test-desktop-snap-layout.py "dist/releases/<build ID>/OneSync-<version>-win-x64-portable.exe"
~~~

For a geometry-only cold-start check, append `--startup-only` to the Python command above.
It reads the window bounds before any focus, resize, click, or reposition operation and writes `startup.json`.

Use the primary screen with a work area of at least 1024×740, display scaling at 100% for the recorded baseline,
and Windows **Settings → System → Multitasking → Snap windows** enabled. The native probe is intentionally
not an unattended CI gate. It records the hover flyout, a real snapped window and maximize/restore evidence
under `dist/test-results/windows-snap-layout/` with no application data from the current profile.

## Package and environment validation

Use a disposable Windows VM for Setup install, upgrade, and uninstall. Verify that Setup leaves the test profile and History intact after uninstall.

In draft mode the [hosted upgrade check](../.github/workflows/setup-upgrade.yml) also checks that starting the matching Portable build and changing its preferences leave the installed Setup login entry unchanged. Run this only on a disposable hosted Windows runner. Reading the entry is not a test of a real sign-out and sign-in.
The release CI also runs the existing Playwright smoke on the exact generated Portable executable.

Setup/Portable packaging and VMware install tests are separate from the suite above. After a release-affecting change, build with npm run build:all, verify each manifest and hash, then test the packaged EXEs in a Windows VM. Test Setup install/uninstall and data preservation separately from Portable sidecar relocation/restart. Do not infer screen-reader speech, actual sign-in startup, physical USB reconnect, external network recovery, or visible toast presentation from unit tests or WebView2 smoke.

Report which gates were exercised and which were not. Include actual Windows behavior, screen-reader coverage, and results on the exact packaged build separately from source tests.

### Workspace density on Windows

Run `npm run test:tauri:native-ui -- --desktop-workspace-layout` with
`ONESYNC_PORTABLE_EXE_PATH` set to the Portable under test. The harness copies
it and its flag into an isolated directory and measures actual Win32
320×360, 958×780 and 1180×780 windows with a populated fixture. Without a
package, add `--prebuilt-remote` for the development WebView simulation.
Add `--layout-baseline` only to record the previous layout without applying
the new geometry assertions. Inspect the saved JSON and screenshots for
visible rows, file widths, horizontal overflow, dialogs and themes.

### Workspace layout continuity

Run `node tauri-ui/scripts/test-native-ui.cjs --desktop-page-continuity --prebuilt-remote` against isolated fixtures. Set `ONESYNC_PORTABLE_EXE_PATH` to exercise a physical 320×360, 958×780 and 1180×780 Windows viewport; without it the runner simulates the WebView viewport. It checks Overview, Profiles, Settings and About in both themes. The LAN browser suite covers the metric strip and the corresponding browser pages.
