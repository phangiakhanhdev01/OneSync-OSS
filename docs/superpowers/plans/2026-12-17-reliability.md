# OneSync reliability implementation plan

**Goal:** Protect concurrent edits, honor profile filters and user deletions,
and recover from transient failures without changing sync direction or propagating deletions.

**Architecture:** Keep policy in the Rust engine, storage invariants in SQLite
and the settings importer, and session and command state in the owning renderer.
Use isolated fixtures. Do not rely on browser controls as an authorization boundary.

## Regression checks and implementation

- [x] Exercise a competing save at publication for new and existing files.
  Guard the final operation, preserve unexpected contents and cover long Windows
  paths in the copy and reconciliation test suites, including in CI.
- [x] Reproduce an oversized two-way peer, source growth and a matching folder
  with a nonmatching file. Check the actual snapshots used by reconciliation.
- [x] Reproduce deletion after Setup import and insertion after a History preview.
  Persist import progress separately and bound the SQLite delete to the preview.
  Invalidate pending previews when the dialog closes.
- [x] Simulate loss and restoration of a root during watching. Use cancellable
  retries, reattach and rescan. Bound event memory and measure a single-file
  update against a full pass; retain periodic and overflow recovery scans.
- [x] Test that Portable launch and preference updates leave Setup autostart alone.
  Cover shared-machine behavior in the hosted Windows package checks.
- [x] Test independent Desktop starts and Remote session loss, modal dismissal
  and continuous typing under network delay. Rebuild the embedded LAN bundle.
- [x] Run the Rust suites, strict Clippy, formatting, frontend tests, lint,
  type checks and browser fixtures. Distinguish local runs from package and VM
  checks. Document version, updater and recovery behavior without publishing.

## Local verification boundaries

The Windows source checks used disposable directories and databases. A synthetic
watcher event selected one file after an initial pass over 64; this measures
reconciliation work, not elapsed time or native notification counts. Long-path
tests ran with both the normal and an extended temporary directory.

Browser checks used mock responses and a loopback Rust TLS listener. Both
normally ignored Rust fixtures (TLS and Windows DPAPI) were exercised separately.
The eight debug WebDriver flows passed with Desktop axe enabled. The physical
1920 × 780 pagination viewport did not fit the available Windows work area;
the harness used its near-full-width fallback instead. The packaged
Portable WebView2 smoke used an isolated sidecar and included a real copy and
History deletion. The local Setup package was built and its manifest checked,
not installed. The hosted Setup/Portable test was checked with mocks, not run
on a disposable VM. These checks do not establish sign-in behavior, upgrade or
uninstall behavior, physical drive reconnection, network-share semantics, crash
durability or full compatibility with every legacy installation.
