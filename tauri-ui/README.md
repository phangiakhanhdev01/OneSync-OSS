# OneSync Tauri app

Tauri 2, Rust, React, TypeScript, and shadcn/ui (Radix Rhea with Tailwind CSS v4) in this folder are the active product. Legacy application source and package trees are not part of this checkout. Tauri retains import support for existing OneSync user data. Operational parity is not fully verified.

## Development

Install shared brand tooling and Tauri dependencies from the project root on Windows x64 with Node.js 26 LTS (see the root `.node-version`) and the Rust toolchain:

```powershell
npm ci
npm ci --prefix tauri-ui
npm start
```

The shared icon generator reads canonical SVG assets from the workspace root; running `npm ci` only inside this folder is sufficient for UI development but not for Setup/Portable packaging.

The UI has Overview, Profiles, History, Settings, and About. Profiles paginates at 50 cards; this is a page size, not a limit on stored profiles. Brand icons are generated from the shared OneSync SVG sources in `../assets/brand/`.

Settings includes an opt-in LAN-only remote view. It serves a separate HTTPS read-only dashboard, uses one-time browser pairing, and stops when OneSync exits. See the [remote access guide](../docs/REMOTE_ACCESS.md) for certificate verification, data scope, and network limitations.

## Verification

See the [Tauri STLC](../docs/STLC.md) for requirement-to-test traceability, test selection, environment setup, defect handling, and completion criteria.

```powershell
npm test
npm run lint
npm run test:wdio
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --all-features --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --all-features --locked
```

`npm test` runs React and build-script tests. WDIO launches a debug desktop runtime with disposable data and folders. These are not release packages or clean-account installer tests. See the [test matrix](../docs/TESTING.md) for the current suites for coverage and platform limits.

The CI workflow runs Tauri UI tests/lint/typecheck, Rust format/Clippy/Cargo tests, and WDIO. Run the [Release workflow](../.github/workflows/release.yml) manually on a branch to build unsigned Setup and Portable test artifacts after full checks. Manual runs never publish a release. For signed drafts, follow the [release guide](../docs/RELEASING.md).

`npm run test:native-ui` launches Windows WebView2 with isolated temporary app data. `ONESYNC_WATCHER_STRESS_COUNT` controls files per profile (1–10,000), and `ONESYNC_WATCHER_STRESS_PROFILES` controls the number of concurrent profiles (2–8; default 2). The smoke verifies every destination, progress/counters, source bytes, restart persistence, and a same-size content-hash copy. The latest run tested 8 profiles ×1,250 files (10,000 total). `npm run test:portable-ui` runs the same smoke harness against the EXE in `ONESYNC_PORTABLE_EXE_PATH`. `npm run benchmark:profiles` seeds isolated data for 50, 100, 500, and 1,000 synthetic profiles and writes measurements under `../dist/test-results/profile-list-benchmark/`.

## Setup and Portable data

Tauri Setup uses `%APPDATA%\OneSync`. On first Setup start, Tauri can import settings, History, and sync stats from the previous OneSync data directory at `%APPDATA%\com.onesync.desktop`. Existing `OneSync` settings take precedence; missing fields and profiles with new IDs merge, path conflicts are preserved in the old directory, and History import is idempotent. The previous Tauri folder is kept as a recovery source. Portable mode stores data in `OneSyncData` beside the executable.

Only one app instance should access a shared OneSync data directory at a time; cross-process settings writes are unsupported because the lock is process-local. Unit coverage exercises populated-root merge and profile-path conflicts, but interrupted import and relocation of an existing Portable data folder remain unverified.

### Windows profile root safeguards

Participating Setup and Portable processes reserve their live data directory and running profile roots. Disjoint trees and shared read-only sources can run concurrently. A profile cannot write into another active reader or writer's tree (including a parent or child). The reservation lasts for the active profile session, not the saved configuration. Stopping it lets another instance claim the same tree. Reservations are Windows kernel handles: stopping the profile or exiting the application releases them. These reservations are scoped to the Windows account. They do not coordinate different accounts, third-party writers, older builds, or other machines accessing a share. Do not point those at the same writable trees. The same-account, same-session case has regression coverage; cross-session behavior has not been verified. A Windows access error refuses the operation instead of dropping protection.

Local Windows profile paths are bound to the volume GUID at creation or after a root change. Older profiles without an identifier bind on their first validated start; verify the correct drives are connected before that start. A changed volume is not adopted automatically, even after reconnecting. Restore the original drive, or deliberately configure a new profile for the replacement after checking both roots. Identity is checked before each scan, not a guarantee against forcibly disconnecting hardware during a write. Network shares use their UNC identity, which does not prove the identity of the remote backing disk.

If History becomes temporarily unavailable, sync reports the error and keeps copying. New activity retries the database with bounded backoff. Entries missed while History was unavailable cannot be reconstructed.

## Implemented feature areas

- Rust profile validation and persistence, one-way/two-way reconciliation, comparison, atomic copy, filesystem watching, cancellation, progress events, a process-wide limit of 32 concurrent file operations, and History SQLite storage.
- Overview bulk start/pause, running status, dashboard counts, and recent History.
- History localized search, filters, server-side paging, deletion preview/confirmation, recorded-file checks, and opening the data folder.
- Settings for theme, language, tray/startup, notifications, and number/date format locale, plus explicit legacy import.
- Optional LAN remote view for read-only sync status and History, with paired sessions and verified in-profile file downloads.
- Tauri tray, single-instance, autostart, notification, diagnostics, Setup/Portable staging, and shared bilingual release metadata.

The presence of a feature in source is not a verification result. Native tray actions, OS autostart, notification delivery, clean-account Setup, direct screen-reader use, native watcher disconnect/overflow, and performance acceptance remain open. Fixed internal Windows volumes skip per-file flush; removable, remote, USB-class, and unknown volumes flush. Historical benchmarks do not establish current throughput.
