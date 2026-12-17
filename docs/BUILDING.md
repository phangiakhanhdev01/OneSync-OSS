# Build OneSync Tauri for Windows

The active product and Setup/Portable packages are built from [tauri-ui/](../tauri-ui/).

## Requirements and shared metadata

Use Windows x64 with Node.js 26 LTS (use the version in `.node-version` at the repository root) and a stable Rust toolchain (1.94 or newer) with `rustfmt` and `clippy`. Install the Microsoft C++ Build Tools with the Desktop development with C++ workload and the WebView2 runtime. See the [Tauri Windows prerequisites](https://v2.tauri.app/start/prerequisites/#windows). Install the workspace tools and Tauri dependencies:

```powershell
npm ci
npm ci --prefix tauri-ui
```

Root [package.json](../package.json) is the OneSync SemVer source. `tauri-ui/scripts/sync-product-version.cjs` copies the root version to `tauri.conf.json`, `Cargo.toml`, and `Cargo.lock` before packaging. English and Vietnamese release notes are read from [config/release-notes.json](../config/release-notes.json); [RELEASE_NOTES.md](../RELEASE_NOTES.md) contains the human-readable release history.

Use the root version scripts when changing a stable SemVer version. They intentionally reject prerelease versions: for a beta, update the root version and matching root lockfile metadata together, then update the bilingual release metadata and run `npm run version:sync --prefix tauri-ui`.

```powershell
npm run version:patch -- "Fix a small issue"
npm run version:minor -- "Add a compatible feature"
npm run version:major -- "Introduce an incompatible change"
```

Version bumps update root metadata and release notes. They do not publish or close migration gates.

## Verify before packaging

```powershell
npm test
npm run lint
npm run typecheck
cargo fmt --manifest-path tauri-ui/src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path tauri-ui/src-tauri/Cargo.toml --all-targets --all-features --locked -- -D warnings
npm run test:tauri:rust
npm run test:tauri:wdio
```

`npm test` covers React components and build scripts. Cargo tests cover Rust unit/integration behavior. The Windows quality workflow also compiles separate Setup and Portable test modes and runs the marker regression for each; the generic Cargo run skips those two mode-specific tests. WDIO compiles and drives a debug app; none of these commands is a packaged-installer test.

## Build Setup and Portable

```powershell
npm run build:setup
npm run build:portable
npm run build:all
```

Setup uses NSIS with `installMode: perMachine`; it requests elevation and installs to Program Files. Portable is a self-contained EXE and stores persistent state in `OneSyncData` beside the EXE. Uninstalling Setup leaves its application data by default. Selecting the delete-data checkbox removes that Windows account's OneSync profiles, preferences and History; neither choice removes the files in your sync source or destination. When Windows requires credentials for a different administrator, the uninstaller refuses the delete-data choice so it cannot erase the wrong account's data. Uncheck that option to remove the application and keep the data. Portable has no uninstaller; keep its sidecar folder with the executable.

All current Tauri build output is kept under root `dist/`:

```text
dist/
  .staging/<build-id>/
  .failed/<build-id>.json
  releases/<build-id>/
    OneSync-<version>-win-x64-setup.exe
    OneSync-<version>-win-x64-portable.exe
    OneSyncPortable.flag
    manifest.json
```

Build scripts create a manifest with artifact sizes and SHA-256 hashes. Preserve previous output and local evidence. A hash verifies bytes, not publisher identity. Setup and Portable are unsigned by default; building from source does not require Authenticode. Local builds do not publish or enable automatic updates. The [public release workflow](RELEASING.md#configure-updater-signing-once) enables signed updater packages for Setup only. Release preparation rejects Setup executables larger than 128 MiB, matching the updater's download limit. The limit does not apply to the Portable ZIP. Updater signatures are separate from Authenticode. See the [release security policy](SECURITY-CHECKS.md#windows-packages).

Root build aliases target Tauri Setup and Portable packages. Obsolete runtime build scripts are not part of the active workspace.

## Verify packages before running

For a package from a trusted publisher, compare its SHA-256 with the published checksum before running it. For Portable, extract the whole archive and keep the launch marker beside the executable.

For a direct folder handoff outside GitHub, run this on the build machine for each release folder and record the returned manifest SHA-256:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath 'dist/releases/<build-id>/manifest.json'
```

Share each complete release folder over a trusted internal channel. Send the build ID and manifest SHA-256 separately over a trusted channel. On the receiving machine, run the same hash command against the received manifest. If it does not match the separately received value, stop. Once the manifest is trusted, compare the sizes and SHA-256 values of the actual files with their entries in the manifest before running them. Keep `OneSyncPortable.flag` beside the Portable EXE. If the marker is missing or unreadable, the Portable package stops before creating its window or opening application data. The Setup package ignores stray Portable markers. Setup and Portable use separate Windows single-instance identities and WebView2 profiles; one copy of each can run at the same time. The Portable build uses a separate Tauri identifier only for its runtime and leaves Setup migration and login startup unchanged. Keep Portable and Setup data in separate directory trees. Windows Portable refuses redirected folders in its data path and holds that path in place while running; exit Portable before moving its parent folder or ejecting the drive.
