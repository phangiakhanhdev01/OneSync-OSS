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

fn recovery_path(destination: &Path) -> PathBuf {
    // The scanner ignores the .onesync- prefix. Leave enough of the original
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
fn replace_existing(
    mut staged: TemporaryFile,
    resolved: &ResolvedDestination,
    expected: &FileSnapshot,
) -> io::Result<AtomicCopyOutcome> {
    use crate::file_boundary::{delete_by_handle, lock_for_replacement, rename_no_replace};
    use windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION;

    let destination = &resolved.path;
    let guard = &resolved._guard;
    let original = match lock_for_replacement(destination) {
        Ok(file) => file,
        Err(error)
            if error.kind() == io::ErrorKind::NotFound
                || error.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32) =>
        {
            return Ok(AtomicCopyOutcome::Changed);
        }
        Err(error) => return Err(error),
    };
    if FileSnapshot::from_open_file(&original, &original.metadata()?)? != *expected {
        return Ok(AtomicCopyOutcome::Changed);
    }

    // ReplaceFileW would reopen the checked names, losing our no-reparse and
    // exclusive staging guarantees. Move only the locked object. Between these
    // two atomic renames the destination can be absent; a new claimant wins.
    let recovery = recovery_path(destination);
    rename_no_replace(&original, guard, &recovery)?;
    if let Err(error) = staged.publish_new(resolved, destination) {
        if let Err(restore) = rename_no_replace(&original, guard, destination) {
            log::warn!(
                "Could not restore displaced file; retained {:?}: {restore}",
                recovery
            );
            if restore.kind() != io::ErrorKind::AlreadyExists {
                return Err(restore);
            }
        }
        return publication_result(Err(error));
    }

    // Nothing can write to or substitute the locked file between verification
    // and deletion. Never clean up by path, even on the error path.
    delete_by_handle(&original).inspect_err(|error| {
        log::warn!(
            "Could not remove verified previous version {:?}: {error}",
            recovery
        );
    })?;
    Ok(AtomicCopyOutcome::Copied)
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
            std::fs::remove_file(&staged.path)?;
            return Ok(AtomicCopyOutcome::Copied);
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
