#[cfg(windows)]
use sha2::{Digest, Sha256};
#[cfg(not(windows))]
use std::fs::OpenOptions;
use std::fs::{self, File, FileTimes};
use std::io::{self, copy};
#[cfg(windows)]
use std::io::{Read, Seek};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::compare::{FileMetadata, hash_file};

mod publication;

const RECENT_EMPTY_FILE_MAX_AGE: Duration = Duration::from_secs(5);
// Capture tools may create a zero-byte placeholder before writing the file contents.
const EMPTY_FILE_SETTLE_WINDOW: Duration = Duration::from_secs(1);

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FileSnapshot {
    size: u64,
    modified: SystemTime,
    modified_ns: i128,
    #[cfg(unix)]
    device: u64,
    #[cfg(unix)]
    inode: u64,
    #[cfg(unix)]
    changed_seconds: i64,
    #[cfg(unix)]
    changed_nanoseconds: i64,
    #[cfg(windows)]
    attributes: u32,
    #[cfg(windows)]
    creation_time: u64,
    #[cfg(windows)]
    version: crate::file_boundary::FileVersion,
}

impl FileSnapshot {
    pub fn size(&self) -> u64 {
        self.size
    }

    pub fn comparison_metadata(&self) -> FileMetadata {
        FileMetadata {
            size: self.size,
            modified_ns: self.modified_ns,
        }
    }

    pub fn modified(&self) -> SystemTime {
        self.modified
    }

    // Keep the version used to make the comparison decision. Reopening by
    // name after hashing can accidentally adopt a concurrent save as our own.
    #[cfg(windows)]
    fn from_open_file(file: &File, metadata: &fs::Metadata) -> io::Result<Self> {
        super::windows_streams::require_unnamed_stream_only(file)?;
        Self::read_open_file_version(file, metadata)
    }

    #[cfg(not(windows))]
    fn from_open_file(_file: &File, metadata: &fs::Metadata) -> io::Result<Self> {
        Self::from_metadata(metadata)
    }

    #[cfg(windows)]
    fn read_open_file_version(file: &File, metadata: &fs::Metadata) -> io::Result<Self> {
        use std::os::windows::fs::MetadataExt;

        let modified = metadata.modified()?;
        Ok(Self {
            size: metadata.len(),
            modified,
            modified_ns: system_time_nanoseconds(modified),
            attributes: metadata.file_attributes(),
            creation_time: metadata.creation_time(),
            version: crate::file_boundary::file_version(file)?,
        })
    }

    #[cfg(not(windows))]
    fn from_metadata(metadata: &fs::Metadata) -> io::Result<Self> {
        let modified = metadata.modified()?;
        let modified_ns = system_time_nanoseconds(modified);

        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;

            Ok(Self {
                size: metadata.len(),
                modified,
                modified_ns,
                device: metadata.dev(),
                inode: metadata.ino(),
                changed_seconds: metadata.ctime(),
                changed_nanoseconds: metadata.ctime_nsec(),
            })
        }

        #[cfg(not(unix))]
        {
            Ok(Self {
                size: metadata.len(),
                modified,
                modified_ns,
            })
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AtomicCopyOutcome {
    Copied,
    CopiedWithCleanupWarning,
    SkippedAccessPolicy,
    TimestampUpdated,
    Changed,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ConflictCopyOutcome {
    Created,
    CreatedAt(PathBuf),
    AlreadyPresent,
    Changed,
}

struct TemporaryFile {
    #[cfg(not(windows))]
    path: PathBuf,
    #[cfg(windows)]
    file: File,
    #[cfg(windows)]
    verified_access: Option<crate::file_boundary::FileAccessPolicy>,
    published: bool,
}

impl Drop for TemporaryFile {
    fn drop(&mut self) {
        if self.published {
            return;
        }
        #[cfg(windows)]
        let _ = crate::file_boundary::delete_by_handle(&self.file);
        #[cfg(not(windows))]
        let _ = fs::remove_file(&self.path);
    }
}

impl TemporaryFile {
    fn publish_new(
        &mut self,
        resolved: &ResolvedDestination,
        destination: &Path,
    ) -> io::Result<()> {
        #[cfg(windows)]
        {
            #[cfg(test)]
            if let Some(interfere) = tests::BEFORE_RENAME.take() {
                interfere(destination)?;
            }
            crate::file_boundary::rename_no_replace(&self.file, &resolved._guard, destination)?;
            self.published = true;
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = resolved;
            fs::hard_link(&self.path, destination)
        }
    }
}

fn is_regular_file(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    metadata.is_file()
}

pub fn snapshot_file(path: impl AsRef<Path>) -> io::Result<Option<FileSnapshot>> {
    #[cfg(windows)]
    return snapshot_windows_file(path.as_ref(), FileSnapshot::from_open_file);
    #[cfg(not(windows))]
    {
        let metadata = match fs::symlink_metadata(path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        validate_snapshot_metadata(&metadata)?;
        FileSnapshot::from_metadata(&metadata).map(Some)
    }
}

// For a no-write comparison after stream validation already failed. Never
// pass this snapshot to a copy, overwrite, timestamp update, or conflict copy.
#[cfg(windows)]
pub(super) fn snapshot_file_for_read_only_comparison(
    path: &Path,
) -> io::Result<Option<FileSnapshot>> {
    snapshot_windows_file(path, FileSnapshot::read_open_file_version)
}

#[cfg(windows)]
fn snapshot_windows_file(
    path: &Path,
    read_version: impl FnOnce(&File, &fs::Metadata) -> io::Result<FileSnapshot>,
) -> io::Result<Option<FileSnapshot>> {
    let file = match crate::file_boundary::open_for_snapshot(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let metadata = file.metadata()?;
    validate_snapshot_metadata(&metadata)?;
    read_version(&file, &metadata).map(Some)
}

fn validate_snapshot_metadata(metadata: &fs::Metadata) -> io::Result<()> {
    if !is_regular_file(metadata) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "sync snapshots require a regular file",
        ));
    }

    Ok(())
}

pub fn copy_file_atomically(
    source: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    relative_destination: impl AsRef<Path>,
    expected_source: &FileSnapshot,
    expected_destination: Option<&FileSnapshot>,
) -> io::Result<AtomicCopyOutcome> {
    let source = source.as_ref();
    #[cfg(windows)]
    let _source_guard = guard_parent(source)?;
    let relative_destination = relative_destination.as_ref();
    let resolved = resolve_destination(destination_root.as_ref(), relative_destination)?;
    let destination = &resolved.path;
    let parent = &resolved.parent;

    if expected_source.size() == 0 && !empty_source_is_stable(source, expected_source)? {
        return Ok(AtomicCopyOutcome::Changed);
    }

    let source_file = open_source(source)?;
    let source_metadata = source_file.metadata()?;
    if FileSnapshot::from_open_file(&source_file, &source_metadata)? != *expected_source {
        return Ok(AtomicCopyOutcome::Changed);
    }
    let (temporary, mut temporary_file) = create_temporary_file(parent)?;
    #[cfg(windows)]
    let temporary = {
        let mut temporary = temporary;
        if let Some(expected) = expected_destination
            && let Err(outcome) =
                publication::verify_empty_replacement(&mut temporary, &resolved, expected)
        {
            return Ok(outcome);
        }
        temporary
    };

    let copied_bytes = copy(&mut &source_file, &mut temporary_file)?;

    if copied_bytes != expected_source.size() {
        if snapshot_file(source)?.as_ref() != Some(expected_source) {
            return Ok(AtomicCopyOutcome::Changed);
        }
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "file copy produced an incomplete temporary file",
        ));
    }

    temporary_file.set_times(
        FileTimes::new()
            .set_accessed(source_metadata.accessed()?)
            .set_modified(source_metadata.modified()?),
    )?;
    #[cfg(windows)]
    if super::windows_storage::should_flush_data(parent) {
        temporary_file.sync_data()?;
    }
    #[cfg(not(windows))]
    temporary_file.sync_data()?;
    drop(temporary_file);

    if snapshot_file(source)?.as_ref() != Some(expected_source)
        || snapshot_file(destination)?.as_ref() != expected_destination
    {
        return Ok(AtomicCopyOutcome::Changed);
    }

    #[cfg(test)]
    if let Some(interfere) = tests::BEFORE_PUBLISH.take() {
        interfere(destination);
    }
    publication::publish(temporary, &resolved, expected_destination)
}

fn empty_source_is_stable(source: &Path, expected: &FileSnapshot) -> io::Result<bool> {
    let age = SystemTime::now()
        .duration_since(expected.modified())
        .unwrap_or_default();
    if age > RECENT_EMPTY_FILE_MAX_AGE {
        return Ok(true);
    }

    std::thread::sleep(EMPTY_FILE_SETTLE_WINDOW);
    Ok(snapshot_file(source)?.as_ref() == Some(expected))
}

pub(crate) fn align_destination_time(
    source: &Path,
    root: &Path,
    relative: &Path,
    expected_source: &FileSnapshot,
    expected_destination: &FileSnapshot,
) -> io::Result<AtomicCopyOutcome> {
    #[cfg(windows)]
    let _source_guard = guard_parent(source)?;
    let resolved = resolve_destination(root, relative)?;
    let destination = &resolved.path;
    if snapshot_file(source)?.as_ref() != Some(expected_source)
        || snapshot_file(destination)?.as_ref() != Some(expected_destination)
    {
        return Ok(AtomicCopyOutcome::Changed);
    }

    let source_file = open_source(source)?;
    let destination_file = open_destination_for_times(destination)?;
    let source_metadata = source_file.metadata()?;
    let destination_metadata = destination_file.metadata()?;
    if FileSnapshot::from_open_file(&source_file, &source_metadata)? != *expected_source
        || FileSnapshot::from_open_file(&destination_file, &destination_metadata)?
            != *expected_destination
    {
        return Ok(AtomicCopyOutcome::Changed);
    }
    destination_file.set_times(
        FileTimes::new()
            .set_accessed(destination_metadata.accessed()?)
            .set_modified(source_metadata.modified()?),
    )?;
    Ok(AtomicCopyOutcome::TimestampUpdated)
}

pub fn preserve_conflict_copy(
    source: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    relative_destination: impl AsRef<Path>,
    expected_source: &FileSnapshot,
    expected_hash: &[u8; 32],
) -> io::Result<ConflictCopyOutcome> {
    preserve_conflict_copy_with_path(
        source,
        destination_root,
        relative_destination,
        expected_source,
        expected_hash,
    )
    .map(|outcome| match outcome {
        ConflictCopyOutcome::CreatedAt(_) => ConflictCopyOutcome::Created,
        other => other,
    })
}

pub fn preserve_conflict_copy_with_path(
    source: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    relative_destination: impl AsRef<Path>,
    expected_source: &FileSnapshot,
    expected_hash: &[u8; 32],
) -> io::Result<ConflictCopyOutcome> {
    let source = source.as_ref();
    #[cfg(windows)]
    let _source_guard = guard_parent(source)?;
    let relative_destination = relative_destination.as_ref();
    let resolved = resolve_destination(destination_root.as_ref(), relative_destination)?;
    let destination = &resolved.path;
    let parent = &resolved.parent;
    if expected_source.size() == 0 && !empty_source_is_stable(source, expected_source)? {
        return Ok(ConflictCopyOutcome::Changed);
    }
    if snapshot_file(source)?.as_ref() != Some(expected_source) {
        return Ok(ConflictCopyOutcome::Changed);
    }

    let file_name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "invalid destination filename")
        })?;
    let (name, extension) = split_file_name(file_name);
    let hash = digest_hex(expected_hash);
    let extension = truncate_utf8(&extension, 64);

    let mut staged_copy = None;
    for attempt in 0..1000 {
        if snapshot_file(source)?.as_ref() != Some(expected_source) {
            return Ok(ConflictCopyOutcome::Changed);
        }
        let tail = format!(
            ".conflict-{hash}{}{extension}",
            if attempt == 0 {
                String::new()
            } else {
                format!("-{attempt}")
            }
        );
        let max_prefix_bytes = 255usize.saturating_sub(tail.len());
        let prefix = truncate_utf8(name, max_prefix_bytes.min(120));
        let candidate = parent.join(format!("{prefix}{tail}"));

        match snapshot_file(&candidate) {
            Ok(Some(existing)) => {
                if existing.size() == expected_source.size
                    && &hash_file(&candidate)? == expected_hash
                {
                    // A new copy is verified from its staged bytes. On the reuse path,
                    // verify the source directly without writing it back out.
                    let source_hash = staged_copy.is_none().then(|| hash_file(source));
                    if snapshot_file(source)?.as_ref() != Some(expected_source) {
                        return Ok(ConflictCopyOutcome::Changed);
                    }
                    if let Some(source_hash) = source_hash
                        && &source_hash? != expected_hash
                    {
                        return Ok(ConflictCopyOutcome::Changed);
                    }
                    if snapshot_file(&candidate)?.as_ref() == Some(&existing) {
                        return Ok(ConflictCopyOutcome::AlreadyPresent);
                    }
                }
                continue;
            }
            Ok(None) => {}
            // An occupied non-file name is not ours to replace.
            Err(error) if error.kind() == io::ErrorKind::InvalidInput => continue,
            Err(error) => return Err(error),
        }

        if staged_copy.is_none() {
            let staged = {
                let source_file = open_source(source)?;
                let source_metadata = source_file.metadata()?;
                if FileSnapshot::from_open_file(&source_file, &source_metadata)? != *expected_source
                {
                    return Ok(ConflictCopyOutcome::Changed);
                }

                let (temporary, mut temporary_file) = create_temporary_file(parent)?;
                copy(&mut &source_file, &mut temporary_file)?;
                temporary_file.set_times(
                    FileTimes::new()
                        .set_accessed(source_metadata.accessed()?)
                        .set_modified(source_metadata.modified()?),
                )?;
                temporary_file.sync_all()?;
                #[cfg(windows)]
                let copy_hash = hash_open_file(&mut temporary_file)?;
                drop(temporary_file);
                #[cfg(not(windows))]
                let copy_hash = hash_file(&temporary.path)?;
                if &copy_hash != expected_hash {
                    return Ok(ConflictCopyOutcome::Changed);
                }
                (temporary, source_metadata)
            };
            staged_copy = Some(staged);
        };
        if snapshot_file(source)?.as_ref() != Some(expected_source) {
            return Ok(ConflictCopyOutcome::Changed);
        }

        #[cfg(windows)]
        {
            let (mut temporary, source_metadata) = staged_copy
                .take()
                .expect("copy is staged before publication");
            match temporary.publish_new(&resolved, &candidate) {
                Ok(()) => return Ok(ConflictCopyOutcome::CreatedAt(candidate)),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    // Keep the unchanged bytes staged for the next name.
                    staged_copy = Some((temporary, source_metadata));
                    continue;
                }
                Err(error) => return Err(error),
            }
        }

        #[cfg(not(windows))]
        {
            let (temporary, source_metadata) = staged_copy
                .as_ref()
                .expect("copy is staged before publication");
            match fs::hard_link(&temporary.path, &candidate) {
                Ok(()) => return Ok(ConflictCopyOutcome::CreatedAt(candidate)),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::Unsupported | io::ErrorKind::PermissionDenied
                    ) =>
                {
                    match copy_exclusive(
                        &temporary.path,
                        &candidate,
                        source_metadata.accessed()?,
                        source_metadata.modified()?,
                    ) {
                        Ok(()) => return Ok(ConflictCopyOutcome::CreatedAt(candidate)),
                        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                        Err(error) => return Err(error),
                    }
                }
                Err(error) => return Err(error),
            }
        }
    }

    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "could not allocate a unique conflict filename",
    ))
}

#[cfg(not(windows))]
fn copy_exclusive(
    source: &Path,
    destination: &Path,
    accessed: SystemTime,
    modified: SystemTime,
) -> io::Result<()> {
    let mut source_file = open_source(source)?;
    let mut destination_file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)?;
    if let Err(error) = copy(&mut source_file, &mut destination_file) {
        let _ = fs::remove_file(destination);
        return Err(error);
    }
    if let Err(error) = destination_file
        .set_times(
            FileTimes::new()
                .set_accessed(accessed)
                .set_modified(modified),
        )
        .and_then(|()| destination_file.sync_all())
    {
        let _ = fs::remove_file(destination);
        return Err(error);
    }
    Ok(())
}

fn split_file_name(file_name: &str) -> (&str, String) {
    match file_name.rsplit_once('.') {
        Some((name, extension)) if !name.is_empty() => (name, format!(".{extension}")),
        _ => (file_name, String::new()),
    }
}

fn truncate_utf8(value: &str, max_bytes: usize) -> &str {
    let mut end = 0;
    for (index, character) in value.char_indices() {
        let next = index + character.len_utf8();
        if next > max_bytes {
            break;
        }
        end = next;
    }
    &value[..end]
}

fn digest_hex(digest: &[u8; 32]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn system_time_nanoseconds(value: SystemTime) -> i128 {
    match value.duration_since(UNIX_EPOCH) {
        Ok(duration) => {
            i128::from(duration.as_secs()) * 1_000_000_000 + i128::from(duration.subsec_nanos())
        }
        Err(error) => {
            let duration = error.duration();
            -(i128::from(duration.as_secs()) * 1_000_000_000 + i128::from(duration.subsec_nanos()))
        }
    }
}

pub(crate) struct ResolvedDestination {
    pub(crate) path: PathBuf,
    parent: PathBuf,
    #[cfg(windows)]
    _guard: crate::file_boundary::DirectoryGuard,
}

#[cfg(windows)]
fn guard_parent(path: &Path) -> io::Result<crate::file_boundary::DirectoryGuard> {
    let path = std::path::absolute(path)?;
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    crate::file_boundary::guard_directory(parent, None)
}

fn open_source(source: &Path) -> io::Result<File> {
    #[cfg(windows)]
    return crate::file_boundary::open_plain_file(source, false);
    #[cfg(not(windows))]
    File::open(source)
}

fn open_destination_for_times(destination: &Path) -> io::Result<File> {
    #[cfg(windows)]
    return crate::file_boundary::open_plain_file(destination, true);
    #[cfg(not(windows))]
    OpenOptions::new().write(true).open(destination)
}

pub(crate) fn resolve_destination(root: &Path, relative: &Path) -> io::Result<ResolvedDestination> {
    resolve_destination_with_directory_creation(root, relative, true)
}

#[cfg(windows)]
pub(super) fn resolve_existing_destination(
    root: &Path,
    relative: &Path,
) -> io::Result<ResolvedDestination> {
    resolve_destination_with_directory_creation(root, relative, false)
}

fn resolve_destination_with_directory_creation(
    root: &Path,
    relative: &Path,
    create_directories: bool,
) -> io::Result<ResolvedDestination> {
    #[cfg(not(windows))]
    let root = root.canonicalize()?;
    #[cfg(windows)]
    let root = std::path::absolute(root)?;
    if !root.is_dir() || !relative.is_relative() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "destination must be relative to an existing directory",
        ));
    }

    let components = relative.components().collect::<Vec<_>>();
    if components.is_empty()
        || components
            .iter()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "destination path must not escape its root",
        ));
    }

    let mut parent = root.clone();
    for component in &components[..components.len() - 1] {
        parent.push(component.as_os_str());
        #[cfg(not(windows))]
        if create_directories {
            ensure_destination_directory(&parent)?;
        }
    }
    #[cfg(windows)]
    let guard = crate::file_boundary::guard_directory(
        &parent,
        create_directories.then_some(root.as_path()),
    )?;

    let name = components[components.len() - 1].as_os_str();
    #[cfg(windows)]
    if !crate::file_boundary::plain_component(name) {
        return Err(io::Error::from(io::ErrorKind::PermissionDenied));
    }
    let destination = parent.join(name);
    match fs::symlink_metadata(&destination) {
        Ok(metadata) if !is_regular_file(&metadata) => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "destination must be a regular file",
            ));
        }
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }

    Ok(ResolvedDestination {
        path: destination,
        parent,
        #[cfg(windows)]
        _guard: guard,
    })
}

#[cfg(not(windows))]
fn ensure_destination_directory(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if !metadata.file_type().is_symlink() && metadata.is_dir() => Ok(()),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "destination parent must be a regular directory",
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            match fs::create_dir(path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
            let metadata = fs::symlink_metadata(path)?;
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "destination parent must be a regular directory",
                ));
            }
            Ok(())
        }
        Err(error) => Err(error),
    }
}

#[cfg(windows)]
fn hash_open_file(file: &mut File) -> io::Result<[u8; 32]> {
    file.rewind()?;
    let mut digest = Sha256::new();
    let mut bytes = [0; 64 * 1024];
    loop {
        let n = file.read(&mut bytes)?;
        if n == 0 {
            return Ok(digest.finalize().into());
        }
        digest.update(&bytes[..n]);
    }
}

fn create_temporary_file(parent: &Path) -> io::Result<(TemporaryFile, File)> {
    for _ in 0..100 {
        let path = parent.join(format!(".onesync-{}.tmp", uuid::Uuid::new_v4()));
        #[cfg(windows)]
        let file = crate::file_boundary::create_staged_file(&path);
        #[cfg(not(windows))]
        let file = OpenOptions::new().write(true).create_new(true).open(&path);
        match file {
            #[cfg(windows)]
            Ok(file) => {
                let temporary = TemporaryFile {
                    file,
                    verified_access: None,
                    published: false,
                };
                let writer = temporary.file.try_clone()?;
                return Ok((temporary, writer));
            }
            #[cfg(not(windows))]
            Ok(file) => {
                return Ok((
                    TemporaryFile {
                        path,
                        published: false,
                    },
                    file,
                ));
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }

    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "could not allocate a unique temporary file",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    type Hook = fn(&Path);
    type RenameHook = fn(&Path) -> io::Result<()>;
    thread_local! {
        pub(super) static BEFORE_PUBLISH: Cell<Option<Hook>> = const { Cell::new(None) };
        pub(super) static BEFORE_RENAME: Cell<Option<RenameHook>> = const { Cell::new(None) };
    }

    struct Fixture(PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn race(existing: bool, before: Option<Hook>, after: Option<RenameHook>) -> Fixture {
        let root = std::env::temp_dir().join(format!("onesync-race-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let fixture = Fixture(root.clone());
        let source = root.join("source.txt");
        let dest = root.join("dest");
        fs::create_dir(&dest).unwrap();
        let target = dest.join("report.txt");
        fs::write(&source, b"staged data").unwrap();
        if existing {
            fs::write(&target, b"original").unwrap();
        }
        let old = snapshot_file(&target).unwrap();
        BEFORE_PUBLISH.set(before);
        BEFORE_RENAME.set(after);
        let outcome = copy_file_atomically(
            &source,
            &dest,
            "report.txt",
            &snapshot_file(&source).unwrap().unwrap(),
            old.as_ref(),
        )
        .unwrap();
        assert_eq!(outcome, AtomicCopyOutcome::Changed);
        assert_eq!(fs::read(&source).unwrap(), b"staged data");
        fixture
    }

    fn user_edit(target: &Path) {
        fs::write(target, b"concurrent edit").unwrap();
    }

    #[test]
    fn creation_after_the_last_snapshot_wins_publication() {
        let fixture = race(false, Some(user_edit), None);
        let dest = fixture.0.join("dest");
        assert_eq!(
            fs::read(dest.join("report.txt")).unwrap(),
            b"concurrent edit"
        );
        assert_eq!(fs::read_dir(dest).unwrap().count(), 1);
    }

    #[test]
    fn edit_after_the_last_snapshot_is_not_overwritten() {
        let fixture = race(true, Some(user_edit), None);
        let dest = fixture.0.join("dest");
        assert_eq!(
            fs::read(dest.join("report.txt")).unwrap(),
            b"concurrent edit"
        );
        assert_eq!(fs::read_dir(dest).unwrap().count(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn replacement_with_the_same_size_and_timestamps_is_not_discarded() {
        use std::os::windows::fs::FileTimesExt;
        let fixture = race(
            true,
            Some(|target| {
                let old = fs::metadata(target).unwrap();
                let new = target.with_file_name("edit.txt");
                fs::write(&new, b"modified").unwrap();
                File::options()
                    .write(true)
                    .open(&new)
                    .unwrap()
                    .set_times(
                        FileTimes::new()
                            .set_created(old.created().unwrap())
                            .set_modified(old.modified().unwrap()),
                    )
                    .unwrap();
                fs::rename(new, target).unwrap();
            }),
            None,
        );
        let dest = fixture.0.join("dest");
        assert_eq!(fs::read(dest.join("report.txt")).unwrap(), b"modified");
        assert_eq!(fs::read_dir(dest).unwrap().count(), 1);
    }

    #[test]
    fn disappearance_after_the_last_snapshot_skips_publication() {
        let fixture = race(true, Some(|target| fs::remove_file(target).unwrap()), None);
        assert_eq!(fs::read_dir(fixture.0.join("dest")).unwrap().count(), 0);
    }

    #[cfg(windows)]
    #[test]
    fn rollback_restores_the_original_if_the_competing_name_goes_away() {
        let fixture = race(
            true,
            None,
            Some(|target| {
                assert!(!target.exists());
                // Simulate a collision whose owner leaves before rollback.
                Err(io::Error::from(io::ErrorKind::AlreadyExists))
            }),
        );
        let dest = fixture.0.join("dest");
        assert_eq!(fs::read(dest.join("report.txt")).unwrap(), b"original");
        assert_eq!(fs::read_dir(dest).unwrap().count(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn contested_publication_keeps_the_edit_and_the_displaced_original() {
        let fixture = race(
            true,
            None,
            Some(|target| {
                assert!(!target.exists());
                fs::write(target, b"concurrent edit")
            }),
        );
        let dest = fixture.0.join("dest");
        assert_eq!(
            fs::read(dest.join("report.txt")).unwrap(),
            b"concurrent edit"
        );
        let mut others = fs::read_dir(dest)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.file_name().unwrap() != "report.txt");
        let recovery = others.next().unwrap();
        assert!(
            recovery
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(".onesync-recovery-")
        );
        assert_eq!(fs::read(recovery).unwrap(), b"original");
        assert!(others.next().is_none());
    }
}
