# OneSync-OSS Windows updates

Add a manual update check to Desktop About. Only public release builds opt in.
Setup offers the newer stable version and asks before downloading/installing.
Portable opens the project Releases page instead of running an installer.
LAN and private builds stay unchanged.

The Windows Rust backend uses the Tauri v2 updater directly, with no updater IPC
capabilities. Require HTTPS, the OneSync-OSS stable feed, a newer stable SemVer,
the matching NSIS asset URL, and the exact version in the signed package.
Do not interrupt any registered sync run. Keep settings, history and app identity
unchanged. Keep release creation draft-only and require trusted signing material
for tagged builds. Keys are not stored in Git.
