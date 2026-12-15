# Repository hygiene

A fresh clone contains the OneSync source and what is needed to build and test it. It is not a backup of any developer's machine or a copy of an installed OneSync profile.

| Commit | Keep local |
| --- | --- |
| Rust/React source, tests and fixtures, lockfiles, shared build configuration, brand assets, and maintained guides | Installed dependencies, build output, test output, real application data, credentials, and private development tool state |
| The embedded LAN web assets and the icon assets used by a clean Rust/Tauri build | Setup and Portable downloads, which belong in GitHub Releases |

Keep screenshots and test results under `dist/test-results/`. Share only what you have reviewed for personal paths, credentials, and real data. Use synthetic fixtures for evidence.

Use the shared `.gitignore` for project-generated or sensitive files that no contributor should commit. Use `.git/info/exclude` for machine-specific drafts or older local reports, scoped to the files or directories you want to keep private. That local list is not transferred to another clone. Do not rely on ignore rules for a file that is already tracked; inspect it and remove it from the index if it no longer belongs there.

Run `npm run check:repo` to check the Git index for common local-only paths and file types. CI runs the same check. It is an accidental-commit guard, not a secret scanner. Never add a real password, token, private key, or user dataset even if its filename passes the check. Environment templates may contain placeholders only.

For a new source checkout, follow the [build guide](BUILDING.md). Local build output and archived internal evidence are not part of the source distribution.
