# Release OneSync for Windows

## Merge to main

Open a pull request and wait for **Quality gate**, **Dependency audit (Windows runtime + npm)**,
and both **CodeQL** checks. The Quality gate always checks documentation and repository hygiene.
It also requires Desktop and LAN jobs when the change detector selects the application. A
documentation-only pull request does not have to run the Windows jobs. The Quality workflow
runs on pull requests and pushes to main; a feature-branch push without a PR does not run it.
Use the [Extended checks workflow](../.github/workflows/extended.yml) for an on-demand full
Desktop and LAN run. It also runs weekly.
Pull requests that change the release notes or Tauri release configuration also run the full
LAN responsive, accessibility, and real Rust TLS suite before a release tag is pushed.

## Configure updater signing once

In a trusted local terminal, use the [Tauri signer](https://v2.tauri.app/plugin/updater/)
to generate a dedicated OneSync-OSS signing key pair outside the repository and back up
the password-protected private key. Keep the same key across releases: already-installed
versions trust that public key. Never commit the private key or send it in chat.

Create the GitHub environment `oss-release-signing` and restrict deployment to protected
release tags (`v*`). Add the public `.pub` file contents as environment variable
`ONESYNC_OSS_UPDATER_PUBLIC_KEY`. Add environment secrets `TAURI_SIGNING_PRIVATE_KEY`
(private key file contents) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (the password).
Do not use repository-wide secrets for this. If signing configuration is missing, the
tagged build fails rather than producing an unusable updater. Portable never gets the
private key. Developer builds, manual packages and the private release remain opted out.

### Rehearsing a signing change

Use a disposable key and isolated runner outside the production signing
environment. Build the unsigned Setup without access to a private key, then
sign the exact Setup bytes in a separate step that runs no project build or
dependency scripts. Verify against the rehearsal public key, reject a modified
fixture, and exercise install, update and relaunch with disposable data before
proposing a production workflow change. An unsigned build or a passing source
test does not verify the production signing path.

## Prepare a tagged release

1. Update the version and release notes in a pull request. Merge it and wait for both Quality and
   Security to pass on that exact commit on `main`, not just on the pull request.
2. Create and push a new `v<version>` tag on that commit. The tag must match the root
   [package.json](../package.json). Do not move or reuse published tags. Keep both successful
   main-push workflow runs through draft verification; a deleted run cannot satisfy the tag gate.
3. The [Release workflow](../.github/workflows/release.yml) validates the tag and main CI first, then
   runs Desktop, LAN and accessibility checks. It builds Setup and Portable once, verifies their
   manifests, and runs a smoke test using that Portable build. It creates a **draft** only after
   those checks pass. The draft contains the verified Setup, the complete Portable ZIP, the
   Setup manifest, its matching Tauri signature and SHA-256 checksums. The Windows job
   verifies the exact Setup and signed version with Tauri before upload. A stable draft
   also contains `latest.json`; prereleases never include the stable feed file.
   It does not publish automatically. The draft job explicitly requires a successful tag check
   and Windows artifact build. Full checks start only after the tag gate passes.

A manual run of the Release workflow on a branch builds unsigned test artifacts without creating
a release. This is useful for a packaging rehearsal. Windows release packaging
uses Rust 1.94.0, also exercised by the Windows CI test job. Release drafts carry
GitHub build attestations for the exact Setup and Portable downloads. If the hosted screen cannot fit an exact
native viewport, read the explicit skips and use a dedicated Windows VM for those cases.

## Verify upgrades in Windows Actions

Use [Windows Setup upgrade verification](../.github/workflows/setup-upgrade.yml)
on a GitHub-hosted Windows VM:

- **baseline** installs the pinned public Setup and proves that disposable
  profile, theme and History data survive restarting the app. The source and
  SHA-256 are pinned in [the baseline config](../config/setup-upgrade-baseline.json).
  Use **current** (1.0.8) for normal runs. For older compatibility, manually
  select **previous** (1.0.7). Move the default only after the signed draft
  digest matches the public asset and a real public upgrade passes. For
  1.0.8 see the [draft verification](https://github.com/phangiakhanhdev01/OneSync-OSS/actions/runs/49973958701)
  and [public upgrade from 1.0.7](https://github.com/phangiakhanhdev01/OneSync-OSS/actions/runs/49975461130).
- **draft** installs that baseline, then installs the exact draft Setup over it
  and checks the version and data. Supply the successful tagged Release run ID
  as `release_run` and the draft Setup asset's 64-character GitHub SHA-256 digest
  (without `sha256:`) as `setup_sha256`. The runner downloads the matching
  Actions artifact and will not install a file whose digest differs. This does
  not contact the public updater feed or grant write access to drafts.
  The draft fixture also starts Setup and Portable in both orders, without
  overriding their WebView2 storage locations. It checks for distinct processes,
  browser profiles and application data, and confirms the remaining window
  still works when the other process stops. Keep the signed-Setup and Portable
  checks in the tagged release workflow.
- **public** runs after publication. It installs the baseline, accepts the update
  from the real GitHub Releases feed in About, and checks relaunch, new version
  and the same disposable data on the actual auto-started process, without
  restarting it a second time. If that process's debugger/window cannot be
  identified the test fails, rather than replacing it. It then checks that the
  app reports no newer version.

For a copy-notification smoke, select **notification_smoke** in a manual run.
It uses only the install scenario's hosted baseline, temporary sync folders
and profile. It checks that the WebView requests a notification after copying
a new fixture; it does not prove Windows displayed a toast. A local or
forwarded debugger endpoint is not supported.

Baseline and draft runs also launch the interactive NSIS uninstaller in two
isolated jobs. The unchecked choice must preserve the profile, theme and
History through reinstall. The checked choice must remove the OneSync app-data
directory without touching the original and copied sync files. Neither job
tests Windows standard-user elevation or runs on the developer's computer.
For a standard user supplying a different administrator's credentials, the
delete-data option is intentionally refused. Leave the checkbox unchecked
to uninstall without removing either account's application data. Do not retry
the delete option using the other administrator's account.

Use the exact candidate version for draft and public runs. Both test with the
hosted runner account, not Windows standard-user UAC. A dedicated VM remains
useful if that prompt or an interactive setup wizard needs manual verification.

## Review and publish

Download the exact draft assets and verify them against `SHA256SUMS.txt`. In an isolated Windows VM,
check Setup install, launch and uninstall; include an upgrade with disposable data when a prior
public version exists. Check that Portable runs after moving the complete extracted directory and
preserves its test data. Do not rebuild or swap executables after approval. Review the release notes
and record any untested scenarios before clicking **Publish release**.

For stable releases, keep `latest.json` paired with the exact Setup and publish as the
latest release. While Desktop Setup is running, it checks shortly after launch and
every six hours, retries failed background checks after 15 minutes, and prepares only a
newer stable updater-signed installer. It shows an in-app notice once ready and a Windows
notification when notifications are enabled. **About → Check for updates** also checks
on demand. Setup waits for **Install and restart** and blocks installation while a
profile is scanning or reconciling. A profile that is only watching does not block
installation, and cannot start another sync while the installer is being launched.

The verified download is cached as `%LOCALAPPDATA%\com.onesync.desktop\updates\setup.bin`.
After reopening OneSync, a successful check against the official feed can reuse the
cache only if the package still matches the offered version and signature. The cache
holds one installer; Setup checks its signature again before handing off to NSIS.
On startup, Setup removes the cached package once the installed version has reached
that version, even offline. If installation was cancelled, the existing cache remains.
Portable checks on demand and only offers the Releases page. Replace its executable
manually while OneSync is closed, keeping its marker and data. LAN has no update controls.

Verify an actual update from an older updater-enabled Setup in Windows Actions or VMware before relying on
this channel, including settings/history preservation and relaunch. Check standard-user elevation separately.
Older packages that lack the updater must be upgraded manually the first time. The public
Setup and prior internal Setup currently share the installation identity and data path;
do not treat them as side-by-side installations.

The updater signature is not Windows Authenticode. Windows may still show a publisher or
SmartScreen warning; a matching checksum verifies the bytes, not publisher identity. See the
[security guidance](SECURITY-CHECKS.md#windows-packages) and [build guide](BUILDING.md).
