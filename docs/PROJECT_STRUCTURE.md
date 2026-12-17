# Project structure

The active product is Tauri. Dated migration reports are historical snapshots; the current migration audit tracks verification gates independently from those snapshots.

| Area | Location | Rules |
| --- | --- | --- |
| Workspace policy and product definition | [AGENTS.md](../AGENTS.md), [PRODUCT.md](../PRODUCT.md), [DESIGN.md](../DESIGN.md) | Root files define contribution rules, product scope, and the shared design system. |
| Shared workspace scripts | [scripts/](../scripts/) | Versioning, release metadata, and repository validation helpers. |
| CI and editor setup | [.github/](../.github/), [.vscode/](../.vscode/) | Keep workflow and task configuration in their standard tool folders. |
| Tauri React UI and Rust backend | [tauri-ui/](../tauri-ui/) | Add current product features and native behavior here. |
| Profile lifecycle | [useProfileRuns.ts](../tauri-ui/src/features/profiles/useProfileRuns.ts), [profile_watcher.rs](../tauri-ui/src-tauri/src/profile_watcher.rs), [watch_inbox.rs](../tauri-ui/src-tauri/src/watch_inbox.rs) | Independent Desktop run state, native watcher recovery and bounded event batches. |
| Reconciliation and file publication | [sync/](../tauri-ui/src-tauri/src/sync/), [file_boundary.rs](../tauri-ui/src-tauri/src/file_boundary.rs) | Filtered traversal, comparison, staging and guarded publication. |
| Setup and History data | [setup_migration.rs](../tauri-ui/src-tauri/src/setup_migration.rs), [history_store.rs](../tauri-ui/src-tauri/src/history_store.rs) | One-time settings transfer, import tracking and transactional History operations. |
| shadcn/Rhea UI | [tauri-ui/src/components/ui/](../tauri-ui/src/components/ui/) | Rendering primitives, including the Table component generated from the preset. |
| Shared application tables | [tauri-ui/src/components/data-table/](../tauri-ui/src/components/data-table/) | TanStack state/model and shared pagination controls; feature-owned row rendering stays in its view. Keep Rust/LAN pagination and filtering authoritative. |
| Desktop screens | [tauri-ui/src/features/](../tauri-ui/src/features/) | Feature components and colocated tests. App.tsx owns the Desktop shell and orchestration. |
| LAN screens and composition | [tauri-ui/src/remote/features/](../tauri-ui/src/remote/features/), [tauri-ui/src/remote/components/](../tauri-ui/src/remote/components/) | LAN-specific screens and shared composition. [session.ts](../tauri-ui/src/remote/session.ts) scopes requests to a session; [RemoteApp.tsx](../tauri-ui/src/remote/RemoteApp.tsx) owns navigation. |
| LAN remote React/shadcn/ui | [tauri-ui/src/remote/](../tauri-ui/src/remote/) | Source for the embedded browser view; built with `npm run build:remote --prefix tauri-ui`. |
| Tauri package scripts | [tauri-ui/scripts/](../tauri-ui/scripts/) | Package-owned build, native smoke, and test harnesses. |
| Embedded remote bundle | [tauri-ui/src-tauri/remote-assets/](../tauri-ui/src-tauri/remote-assets/) | Generated bundle served by the Rust remote-access server; do not hand-edit. |
| Shared OneSync version and tooling metadata | [package.json](../package.json), [package-lock.json](../package-lock.json) | Root version is synchronized into Tauri metadata before packaging. Shared dependencies are limited to docs and brand-asset tooling. |
| Shared brand artwork | [assets/brand/](../assets/brand/) | Canonical SVGs. Generated application icons are outputs, not source. |
| Shared bilingual release notes | [config/release-notes.json](../config/release-notes.json) | Embedded by the Tauri application. |
| Maintained documentation | [docs/](./) | Maintained guides live at the docs root; design specs and implementation plans live in [`superpowers/`](superpowers/). Keep local reports and screenshots under the ignored `dist/test-results/` directory. |
| Local output/evidence | [dist/](../dist/) | Tauri staging, release artifacts and verification evidence; preserve existing artifacts. |

## Version and build boundaries

Root package.json is the active OneSync version source. Root npm commands target Tauri or shared tooling; Tauri application dependencies live under `tauri-ui/`.

Tauri icon generation imports the shared root brand tool and consumes assets/brand/. Generated icon formats remain in their Tauri app output locations.

Vite output, Vitest output, and WDIO logs remain in the Tauri package's ignored build/runtime folders. Release packages and retained test evidence belong in root `dist/`. The embedded remote bundle in `tauri-ui/src-tauri/remote-assets/` is generated from `tauri-ui/src/remote/` and must be rebuilt rather than edited by hand. Run `npm run build:remote --prefix tauri-ui` and commit the updated bundle when it changes. The Windows quality workflow rebuilds it and rejects a stale or incomplete checked-in bundle.

## Migration status

Legacy compatibility is not fully verified across all Windows configurations. See the [test guide](TESTING.md) and distinguish source checks, packaged tests, and host integration in reports.
