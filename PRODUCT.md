# Product

<!-- impeccable:product-schema 1 -->

## Users

Individual Windows desktop users who synchronize selected local folders, plus Standard Users and Guests who view a running OneSync installation over a trusted local network. The Administrator role belongs to one local installation; it is not an organization-wide admin model.

## Product Purpose

OneSync keeps configured local folders aligned through user-created sync profiles. Success means expected file changes reach the selected destination and conflicts follow the user's chosen direction and policy. The project has no confirmed reliability or latency target.

## Positioning

The user-confirmed core value is flexible local folder synchronization: live change monitoring, one-way or two-way profiles, and configurable conflict handling. The workspace does not contain a validated exclusive market differentiator or competitive claim; do not invent one.

## Operating Context

- The documented product target is Windows x64 desktop, with Setup and Portable distribution modes.
- The primary workflow is to create profiles by choosing source and destination folders, select sync behavior, and review status and History.
- Sync still operates on local folders. Remote Access can expose read-only status, History and eligible copied-file downloads to a browser on the same trusted LAN. Its on/off preference is saved; when enabled, the LAN listener starts with OneSync and is stopped when the app exits.
- Guest sessions pair with a short-lived code. Administrator and Standard User accounts sign in with local usernames and passwords. Accounts are scoped to the active OneSync data directory; there is no cloud identity service.
- Administrators manage accounts and registration. Standard Users and Guests cannot edit profiles, delete History, or control synchronization remotely.
- The UI defaults to English and supports Vietnamese. UI language remains separate from region-based date and number formatting.

## Capabilities and Constraints

- Profiles support one-way source-authoritative sync and two-way sync with conflict policies including newest and Keep Both.
- File changes are watched and reconciled; deletions are not propagated, and empty directories are not copied.
- Profiles can define exclusions, include patterns, hidden-file handling, file-size limits, concurrency, and auto-start behavior.
- Settings, History, and sync totals persist locally. Setup uses `%APPDATA%\OneSync`; Portable stores data in `OneSyncData` beside the executable.
- Remote account records and Argon2id password hashes persist in `remote_accounts.sqlite` in the active application data directory. Sessions remain in memory and end when Remote Access is disabled or OneSync exits.
- Preserve user-entered profile names, paths, filenames, and imported custom text literally.
- The repository does not establish a minimum supported Windows release or a formal accessibility conformance target; leave these undecided until confirmed.

## Brand Commitments

- Product name: OneSync.
- Reuse the canonical OneSync logo and icon family in the Tauri app.
- No broader brand voice or personality rules have been confirmed.

## Evidence on Hand

- Product behavior and distribution scope are documented in [README.md](./README.md) and [AGENTS.md](./AGENTS.md).
- Existing visual assets are sourced from [assets/brand/onesync.svg](./assets/brand/onesync.svg) and its shared tray-overlay SVG. Generated PNG/ICO variants are build output.
- The repository contains implementation tests, migration reports, and performance measurements. These support technical claims only; no customer testimonials, market research, or independently validated outcome claims are present. Do not fabricate them.

## Product Principles

1. Let users control which folders sync, in which direction, and how conflicts are handled.
2. Preserve user files and data; never propagate deletions or silently replace saved choices.
3. Make sync status, History, and failures understandable in the user's selected UI language.
4. Keep user-entered names, paths, and custom text unchanged.
5. Keep remote roles least-privileged and enforce them at the server on every request.
6. Keep product claims within the evidence available in the codebase and reports.
