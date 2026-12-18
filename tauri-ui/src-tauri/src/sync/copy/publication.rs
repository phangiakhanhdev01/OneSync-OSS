//! Commit only complete, closed-for-writing copies. No operation may silently
//! replace a name that another writer could have claimed.
use super::{AtomicCopyOutcome, FileSnapshot, ResolvedDestination, TemporaryFile};
use std::io;
use std::path::{Path, PathBuf};

pub(super) fn publish(
    mut staged: TemporaryFile,
    resolved: &ResolvedDestination,
    expected: Option<&FileSnapshot>,
) -> io::Result<AtomicCopyOutcome> {
    if let Some(expected) = expected {
        return replace_existing(staged, resolved, expected);
    }
    publication_result(staged.publish_new(resolved, &resolved.path))
}

fn publication_result(result: io::Result<()>) -> io::Result<AtomicCopyOutcome> {
    match result {
        Ok(()) => Ok(AtomicCopyOutcome::Copied),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            Ok(AtomicCopyOutcome::Changed)
        }
        Err(error) => Err(error),
    }
}

#[cfg(any(
    windows,
    target_os = "linux",
    target_os = "android",
    target_vendor = "apple"
))]
fn cleanup_after_publication(
    previous: &Path,
    cleanup: impl FnOnce() -> io::Result<()>,
) -> AtomicCopyOutcome {
    #[cfg(all(test, windows))]
    let simulate_error = SIMULATE_PREVIOUS_VERSION_CLEANUP_FAILURE.replace(false);
    #[cfg(not(all(test, windows)))]
    let simulate_error = false;
    let result = if simulate_error {
        Err(io::ErrorKind::PermissionDenied.into())
    } else {
        cleanup()
    };
    match result {
        Ok(()) => AtomicCopyOutcome::Copied,
        Err(error) => {
            log::warn!("Copied destination; previous version remains at {previous:?}: {error}");
            AtomicCopyOutcome::CopiedWithCleanupWarning
        }
    }
}

fn recovery_path(destination: &Path) -> PathBuf {
    // The scanner recognizes this UUID-based recovery name. Leave enough of the original
    // name to identify a recovery file even after an interrupted operation.
    let prefix = format!(".onesync-recovery-{}-", uuid::Uuid::new_v4());
    let name = destination
        .file_name()
        .unwrap_or_default()
        .to_string_lossy();
    let suffix = super::truncate_utf8(&name, 255 - prefix.len());
    destination.with_file_name(format!("{prefix}{suffix}"))
}

#[cfg(windows)]
fn destination_open_outcome(error: io::Error) -> AtomicCopyOutcome {
    use windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION;
    if error.kind() == io::ErrorKind::NotFound
        || error.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32)
    {
        return AtomicCopyOutcome::Changed;
    }
    log::warn!(
        "Skipped replacement because Windows could not open the previous destination for access verification: {error}"
    );
    AtomicCopyOutcome::SkippedAccessPolicy
}

#[cfg(windows)]
fn access_policy_failed(error: io::Error) -> AtomicCopyOutcome {
    log::warn!(
        "Skipped replacement because Windows file access policy could not be verified: {error}"
    );
    AtomicCopyOutcome::SkippedAccessPolicy
}

#[cfg(windows)]
pub(super) fn verify_empty_replacement(
    staged: &mut TemporaryFile,
    resolved: &ResolvedDestination,
    expected: &FileSnapshot,
) -> Result<(), AtomicCopyOutcome> {
    use crate::file_boundary::{open_replacement_for_access_check, read_file_access_policy};

    let original =
        open_replacement_for_access_check(&resolved.path).map_err(destination_open_outcome)?;
    let metadata = original.metadata().map_err(access_policy_failed)?;
    if FileSnapshot::from_open_file(&original, &metadata).map_err(access_policy_failed)?
        != *expected
    {
        return Err(AtomicCopyOutcome::Changed);
    }
    #[cfg(test)]
    if SIMULATE_ACCESS_QUERY_FAILURE.replace(false) {
        return Err(access_policy_failed(io::ErrorKind::PermissionDenied.into()));
    }
    let before = read_file_access_policy(&original).map_err(access_policy_failed)?;
    let replacement = read_file_access_policy(&staged.file).map_err(access_policy_failed)?;
    if before != replacement {
        log::warn!(
            "Skipped replacement because the staged file has a different Windows access policy"
        );
        return Err(AtomicCopyOutcome::SkippedAccessPolicy);
    }
    // Never write any file bytes to a stage whose access looks broader or
    // different. Repeat this proof on guarded handles at publication time.
    staged.verified_access = Some(before);
    Ok(())
}

#[cfg(windows)]
fn verify_replacement_at_publication(staged: &TemporaryFile, original: &std::fs::File) -> bool {
    use crate::file_boundary::read_file_access_policy;

    let Some(expected) = &staged.verified_access else {
        return false;
    };
    match (
        read_file_access_policy(original),
        read_file_access_policy(&staged.file),
    ) {
        (Ok(original), Ok(replacement)) if original == *expected && replacement == *expected => {
            true
        }
        (Err(error), _) | (_, Err(error)) => {
            access_policy_failed(error);
            false
        }
        _ => {
            log::warn!(
                "Skipped replacement because the staged or previous Windows access policy changed"
            );
            false
        }
    }
}

#[cfg(windows)]
fn restore_displaced(
    original: &std::fs::File,
    guard: &crate::file_boundary::DirectoryGuard,
    destination: &Path,
    recovery: &Path,
) -> io::Result<()> {
    if let Err(error) = crate::file_boundary::rename_no_replace(original, guard, destination) {
        log::warn!("Could not restore displaced file; retained {recovery:?}: {error}");
        // Do not overwrite a concurrent claimant. Leave the old file at the
        // recovery name even if we can't restore the normal name.
        if error.kind() != io::ErrorKind::AlreadyExists {
            return Err(error);
        }
    }
    Ok(())
}

#[cfg(windows)]
fn replace_existing(
    mut staged: TemporaryFile,
    resolved: &ResolvedDestination,
    expected: &FileSnapshot,
) -> io::Result<AtomicCopyOutcome> {
    use crate::file_boundary::{delete_by_handle, lock_for_replacement, rename_no_replace};

    let destination = &resolved.path;
    let guard = &resolved._guard;
    let original = match lock_for_replacement(destination) {
        Ok(file) => file,
        Err(error) => return Ok(destination_open_outcome(error)),
    };
    if FileSnapshot::from_open_file(&original, &original.metadata()?)? != *expected {
        return Ok(AtomicCopyOutcome::Changed);
    }
    if !verify_replacement_at_publication(&staged, &original) {
        return Ok(AtomicCopyOutcome::SkippedAccessPolicy);
    }

    // ReplaceFileW would reopen the checked names, losing our no-reparse and
    // exclusive staging guarantees. Move only the locked object. Between the
    // two renames a new claimant wins; a post-displacement access mismatch
    // restores the previous entry without publishing any staged content.
    let recovery = recovery_path(destination);
    rename_no_replace(&original, guard, &recovery)?;
    if !verify_replacement_at_publication(&staged, &original) {
        restore_displaced(&original, guard, destination, &recovery)?;
        return Ok(AtomicCopyOutcome::SkippedAccessPolicy);
    }
    if let Err(error) = staged.publish_new(resolved, destination) {
        restore_displaced(&original, guard, destination, &recovery)?;
        return publication_result(Err(error));
    }

    Ok(cleanup_after_publication(&recovery, || {
        delete_by_handle(&original)
    }))
}

#[cfg(any(target_os = "linux", target_os = "android", target_vendor = "apple"))]
fn replace_existing(
    mut staged: TemporaryFile,
    resolved: &ResolvedDestination,
    expected: &FileSnapshot,
) -> io::Result<AtomicCopyOutcome> {
    use rustix::fs::{CWD, RenameFlags, renameat_with};

    let destination = &resolved.path;
    if super::snapshot_file(destination)?.as_ref() != Some(expected) {
        return Ok(AtomicCopyOutcome::Changed);
    }
    // Swap rather than overwrite. The old directory entry now occupies our
    // staging name, so disarm automatic cleanup before any fallible operation.
    match renameat_with(CWD, &staged.path, CWD, destination, RenameFlags::EXCHANGE) {
        Ok(()) => staged.published = true,
        Err(rustix::io::Errno::NOENT) => return Ok(AtomicCopyOutcome::Changed),
        Err(error) => return Err(error.into()),
    }
    let previous = super::snapshot_file(&staged.path);
    if let Ok(Some(mut displaced)) = previous {
        // The exchange itself updates ctime. Still require the same inode,
        // device, size and modification time before unlinking the old version.
        displaced.changed_seconds = expected.changed_seconds;
        displaced.changed_nanoseconds = expected.changed_nanoseconds;
        if displaced == *expected {
            return Ok(cleanup_after_publication(&staged.path, || {
                std::fs::remove_file(&staged.path)
            }));
        }
    }
    let recovery = recovery_path(destination);
    renameat_with(CWD, &staged.path, CWD, &recovery, RenameFlags::NOREPLACE).inspect_err(
        |error| log::warn!("Displaced entry retained at {:?}: {error}", staged.path),
    )?;
    log::warn!(
        "Destination changed during publication; retained {:?}",
        recovery
    );
    Ok(AtomicCopyOutcome::Changed)
}

#[cfg(not(any(
    windows,
    target_os = "linux",
    target_os = "android",
    target_vendor = "apple"
)))]
fn replace_existing(
    _: TemporaryFile,
    _: &ResolvedDestination,
    _: &FileSnapshot,
) -> io::Result<AtomicCopyOutcome> {
    // No safe conditional replacement primitive on this platform.
    Err(io::Error::from(io::ErrorKind::Unsupported))
}

#[cfg(all(test, windows))]
thread_local! {
    static SIMULATE_PREVIOUS_VERSION_CLEANUP_FAILURE: std::cell::Cell<bool> =
        const { std::cell::Cell::new(false) };
    static SIMULATE_ACCESS_QUERY_FAILURE: std::cell::Cell<bool> =
        const { std::cell::Cell::new(false) };
}

#[cfg(all(test, windows))]
#[test]
fn cleanup_failure_keeps_copy_success_and_reports_a_warning() {
    use crate::sync::{ComparisonMode, OneWayOutcome, reconcile_one_way_file_with_activity};
    use std::fs;

    let root = crate::tests::temp_settings_dir();
    let source = root.join("source.txt");
    let destination = root.join("destination");
    let name = Path::new("report.txt");
    fs::create_dir(&destination).unwrap();
    fs::write(&source, b"updated fixture").unwrap();
    fs::write(destination.join(name), b"previous").unwrap();

    SIMULATE_PREVIOUS_VERSION_CLEANUP_FAILURE.set(true);
    let mut activity = Vec::new();
    let result = reconcile_one_way_file_with_activity(
        &source,
        &destination,
        name,
        ComparisonMode::Content,
        |event| activity.push(event.message_key),
    )
    .unwrap();
    assert_eq!(result, OneWayOutcome::Copied);
    assert_eq!(
        fs::read(destination.join(name)).unwrap(),
        b"updated fixture"
    );
    assert_eq!(activity, ["copiedFile", "syncCleanupWarning"]);
    assert!(fs::read_dir(&destination).unwrap().flatten().any(|entry| {
        entry
            .file_name()
            .to_string_lossy()
            .starts_with(".onesync-recovery-")
            && fs::read(entry.path()).is_ok_and(|bytes| bytes == b"previous")
    }));
    fs::remove_dir_all(root).unwrap();
}

#[cfg(all(test, windows))]
#[test]
fn normal_copy_retains_verified_access_and_unverifiable_copy_only_warns() {
    use crate::file_boundary::read_file_access_policy;
    use crate::sync::{ComparisonMode, OneWayOutcome, reconcile_one_way_file_with_activity};
    use std::fs::{self, File};

    let root = crate::tests::temp_settings_dir();
    let source = root.join("source.txt");
    let destination = root.join("destination");
    let name = Path::new("report.txt");
    fs::create_dir(&destination).unwrap();
    fs::write(&source, b"updated synthetic file").unwrap();
    let existing = destination.join(name);
    fs::write(&existing, b"previous synthetic file").unwrap();
    let read_policy = || read_file_access_policy(&File::open(&existing).unwrap()).unwrap();
    let before = read_policy();

    SIMULATE_ACCESS_QUERY_FAILURE.set(true);
    let mut warned = Vec::new();
    let skipped = reconcile_one_way_file_with_activity(
        &source,
        &destination,
        name,
        ComparisonMode::Content,
        |event| warned.push(event.message_key),
    )
    .unwrap();
    assert_eq!(skipped, OneWayOutcome::SkippedAccessPolicy);
    assert_eq!(warned, ["syncAccessPolicyWarning"]);
    assert_eq!(fs::read(&existing).unwrap(), b"previous synthetic file");
    assert_eq!(fs::read_dir(&destination).unwrap().count(), 1);
    assert!(read_policy() == before);

    let mut copied = Vec::new();
    let result = reconcile_one_way_file_with_activity(
        &source,
        &destination,
        name,
        ComparisonMode::Content,
        |event| copied.push(event.message_key),
    )
    .unwrap();
    assert_eq!(result, OneWayOutcome::Copied);
    assert_eq!(copied, ["copiedFile"]);
    assert_eq!(fs::read(&existing).unwrap(), b"updated synthetic file");
    assert!(read_policy() == before);
    fs::remove_dir_all(root).unwrap();
}
