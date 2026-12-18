# OneSync Release Notes

## 1.0.10 - 2026-12-18

### Fix false sync errors on Windows rescans

- When matching files need no changes but OneSync cannot verify their Windows NTFS alternate data streams, it now counts them as skipped and shows one summary warning instead of reporting an error for each file.
- OneSync leaves those files untouched. If a file needs to be changed, the existing safety checks still apply. Existing History entries are kept.

## 1.0.9 - 2026-12-18

### Safer sync and more reliable History

- OneSync checks that Windows drives still match your saved sync folders before writing. It pauses affected syncs and explains what to check if a drive no longer matches.
- Sync protects files that change during a run and preserves the last known totals when the latest totals cannot be read.
- History handles interrupted imports and unreadable records more reliably, while keeping existing settings and activity where possible.
- Desktop starts more responsively. Remote access gives clearer feedback for accounts, downloads, and session changes.
- Setup and Portable can run at the same time while keeping their application data separate. The Setup uninstaller keeps application data unless you choose to remove it.

## 1.0.8 - 2026-12-17

### Automatic updates and a clearer interface

- Setup checks for and downloads stable updates from GitHub Releases automatically. OneSync asks before installing and restarts after the update.
- The History deletion form fits narrow windows without horizontal scrolling. Date controls and keyboard focus are easier to use.
- Navigation colors and text are more consistent across layouts, and English and Vietnamese labels are clearer.

## 1.0.7 - 2026-12-16

### Desktop navigation and History improvements

- The Desktop sidebar uses consistent colors when expanded, collapsed, or horizontal.
- Scrolling back up restores controls on compact Desktop layouts.
- History filters are easier to use, with working month and year selection.
- Updated compatible npm and Cargo dependencies.
