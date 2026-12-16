# UI language and terminology

English (`en`) is the default and fallback, including absent/unknown saved values. Vietnamese (`vi`) remains available when explicitly chosen. A language change affects application copy, not user data, number/date region, currency or timezone.

| Use | Meaning |
| --- | --- |
| Profile | A saved set of sync folders and rules; avoid “configuration” as the user-facing noun. |
| Source folder / Destination folder | The two selected folder locations. |
| Start / Pause | Begin monitoring or pause it; a paused profile remains saved. |
| One-way / Two-way | Source-to-destination sync or updates in both directions. |
| Prefer newer / Keep both | Conflict policies. |
| History / Activity | The stored activity list and an individual event. |
| Conflict copy | A preserved alternative file version. |
| System tray / Launch at sign-in | Windows integration; avoid inconsistent “login/startup” labels. |
| Minimize to the system tray | The `startInTray` preference controls closing to tray; it defaults off. Do not describe it as launch-at-sign-in or startup visibility. |

Keep instructions brief and actionable. Errors describe what the user can do next. Do not expose OS codes, IPC channel names, stack traces or translation keys. Profile/file names may be in any language and must remain unchanged.

Use `tauri-ui/src/i18n.ts` for Tauri UI copy. Keep stable event/error keys and parameters; render them in the current language. Preserve unknown imported/custom messages as data; never machine-translate them. See the [test guide](TESTING.md) for coverage and limitations.

`formatLocale` follows an explicit regional override or the system region. Calendar labels use the UI language; numeric dates and week start follow the formatting region. Technical byte units remain B/KB/MB/GB/TB. Do not introduce `en-US` as a consequence of choosing English.

History renders stable event keys in the current UI language while preserving imported/user text. Calendar input and backend date validation support years 1000–9999.

Tauri localization is covered by its frontend/component tests and Rust message-key handling. Keep English fallback and Vietnamese translations in sync; dynamic resource families still need direct UI review. These checks do not replace editorial review or screen-reader verification.

Code identifiers, SQL expressions, diagnostics and user data are not UI copy. Developer-supplied release notes remain literal; application-owned localized release descriptions use the shared release-note metadata.

Before submitting copy changes, run the Tauri frontend tests and lint described in [TESTING.md](TESTING.md). Check both languages, English fallback, placeholder values containing braces/quotes, saved language and unchanged regional formatting.

The [Quality workflow](../.github/workflows/quality.yml) calls the shared Windows job for Tauri UI/Rust checks and WDIO. Hosted execution and required branch checks must be verified separately; a workflow file alone does not establish merge protection.

Native Windows folder-dialog chrome and error text owned by the operating system may follow Windows language; OneSync controls its own titles, buttons and messages. A browser preview cannot validate these dialogs, IPC, tray or Windows startup integration.
