# Release OneSync for Windows

## Merge to main

Open a pull request and wait for **Quality gate**, **Dependency audit (Windows runtime + npm)**,
and both **CodeQL** checks. The Quality gate always checks documentation and repository hygiene.
It also requires Desktop and LAN jobs when the change detector selects the application. A
documentation-only pull request does not have to run the Windows jobs.

## Prepare a tagged release

1. Update the version and release notes in a pull request. Merge it and wait for both Quality and
   Security to pass on that exact commit on `main`, not just on the pull request.
2. Create and push a new `v<version>` tag on that commit. The tag must match the root
   [package.json](../package.json). Do not move or reuse published tags.
3. The [Quality workflow](../.github/workflows/quality.yml) validates the tag and main CI, then
   runs Desktop, LAN and accessibility checks. It builds Setup and Portable once, verifies their
   manifests, and runs a smoke test using that Portable build. It creates a **draft** only after
   those checks pass. The draft contains the verified Setup, the complete Portable ZIP, the
   Setup manifest and SHA-256 checksums. It does not publish automatically.

A manual Quality run with `build_tauri_artifacts=true` still builds test artifacts without creating
a release. This is useful for a packaging rehearsal. If the hosted screen cannot fit an exact
native viewport, read the explicit skips and use a dedicated Windows VM for those cases.

## Review and publish

Download the exact draft assets and verify them against `SHA256SUMS.txt`. In an isolated Windows VM,
check Setup install, launch and uninstall; include an upgrade with disposable data when a prior
public version exists. Check that Portable runs after moving the complete extracted directory and
preserves its test data. Do not rebuild or swap executables after approval. Review the release notes
and record any untested scenarios before clicking **Publish release**.

The packages are unsigned by default. Windows may show a publisher or SmartScreen warning; a
matching checksum verifies the downloaded bytes, not publisher identity. See the
[security guidance](SECURITY-CHECKS.md#windows-packages) and [build guide](BUILDING.md).
