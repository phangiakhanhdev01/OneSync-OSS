# Security checks and Windows release policy

The `Security` GitHub Actions workflow checks npm and Cargo dependencies without running npm package lifecycle scripts. It compares a pull request with its base commit using the same RustSec database snapshot. A new high/critical advisory in an npm production dependency or in the Windows x64 Cargo runtime graph fails the dependency check. Other warnings and advisories are saved in workflow artifacts. Scheduled and manual runs are reports, not comparisons. Make the dependency job a required branch check in GitHub before treating it as a merge gate.

Run the same report from the repository root with Node 26 LTS (see `.node-version`), Rust and cargo-audit installed:

```powershell
node scripts/security-audit.cjs --out dist/test-results/security-audit
```

Add `--base <40-character-commit-SHA>` to run the PR comparison locally. CodeQL is configured for Rust and JavaScript/TypeScript. It runs automatically for public repositories; set `ONESYNC_CODEQL_ENABLED=true` only for a private repository that is eligible and has GitHub Code Security enabled. There is no second static scanner.

### Additional gate before signing a release tag

After verifying the tag and earlier main checks, packaging runs a fresh audit on the exact tagged lockfiles, in parallel with quality checks. It blocks signing and draft creation on **any** high or critical runtime advisory, including known ones. An unrated RustSec runtime vulnerability also blocks pending assessment. A failed fetch, scanner, or unreadable report does not count as a pass. Development-only and other-target findings remain in the report. To run this policy locally, add `--release` to the command above instead of `--base`. This gate does not change PR comparisons or unsigned manual packaging. A tag already exists when this workflow starts; it does not publish a release.

The signed Setup check must execute its named artifact-verification test exactly once and pass. A successful Cargo exit with zero matches is not verification.

## Temporary npm security overrides

The root and Tauri UI lockfiles are checked separately. The overrides below apply only to transitive development tools, not dependencies shipped with OneSync:

- Root: use patched KaTeX under micromark’s math extension (used by Markdownlint).
- Tauri UI: use patched Glob and Minimatch under Mocha, patched CSS What under Cheerio Select, and Readdir Glob 4 under Archiver to use the patched Minimatch line.

Remove an override once the parent package resolves a patched version on its own. Reinstall from both lockfiles, check both audits, and run the Markdown and Windows WebDriver checks before merging.

## Windows packages

The source distribution includes no Windows executables. Locally built Setup and Portable packages are unsigned by default. Windows may warn about unsigned executables. Verify the manifest and each package before running it; do not bypass Windows security controls.

See the [build guide](BUILDING.md#verify-packages-before-running) for the checks. A matching hash confirms the bytes, not the publisher. Do not disable Windows security controls to run an unsigned build.

## Optional signing for future public releases

Do not reuse private build artifacts for a public release. If signing a public release, use an approved Authenticode signing identity and a trusted timestamp service. Sign the final Setup and Portable executables, regenerate their manifests from the signed files, and run the following on Windows with PowerShell 7 before publishing:

```powershell
pwsh -File scripts/verify-release-signatures.ps1 -SetupDirectory <setup-dir> -PortableDirectory <portable-dir> -SignerSha256 <approved-certificate-fingerprint>
```

This check rejects unsigned or untrusted executables, missing timestamp signatures, an unexpected signer, mismatched versions/manifests and a missing/modified Portable marker. Obtain the expected SHA-256 certificate fingerprint through the release owner's trusted channel. No certificate or signing secret is kept in the repository. This repository has no automatic public publication step; the verifier is only for a future signed public release, not required for source publication.

## Sync path policy on Windows

Windows holds the source and destination directory chain open while copying or publishing files and rejects reparse points rather than following them. This includes directory junctions and may include paths managed by cloud placeholder providers. Use a regular local directory with fully available files; do not run sync from folders whose contents or directory structure you do not trust. The LAN download path uses its checked open file and does not reopen by path during streaming.

### Recovering an interrupted replacement

OneSync stages the new file in the destination directory. On Windows it locks and rechecks the previous version, moves that version aside and publishes the staged file. Neither rename can overwrite an entry created by another writer. Readers can briefly see a missing name between these two operations, but never a partly copied file at that name.

If another writer claims the name, OneSync does not overwrite it to roll back. An interruption or a failed rollback or cleanup can leave the old version beside it as `.onesync-recovery-<uuid>-<name>`. The name suffix may be shortened. These files are ignored by sync even when hidden files are included. Pause the profile, copy the recovery file outside both roots and compare it with the current versions before restoring anything. Do not remove it until the desired contents are backed up.
