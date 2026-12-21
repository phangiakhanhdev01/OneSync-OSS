use std::fs;
use std::io;
use std::path::Path;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;

use super::ScanScope;
use super::compare::{
    ComparisonMode, ComparisonResult, ConflictPolicy, compare_with_source_hash, hash_file,
};
use super::copy::{
    AtomicCopyOutcome, ConflictCopyOutcome, align_destination_time, copy_file_atomically,
    preserve_conflict_copy_with_path, resolve_destination, snapshot_file,
};

const MAX_PROCESS_FILE_OPERATIONS: usize = 32;

#[derive(Debug)]
struct ProcessFileOperationLimiter {
    active: AtomicUsize,
    waiter_count: AtomicUsize,
    waiters: Mutex<()>,
    available: Condvar,
}

impl ProcessFileOperationLimiter {
    fn try_acquire(&self) -> bool {
        loop {
            let active = self.active.load(Ordering::Acquire);
            if active >= MAX_PROCESS_FILE_OPERATIONS {
                return false;
            }
            if self
                .active
                .compare_exchange_weak(active, active + 1, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
            {
                return true;
            }
        }
    }

    fn acquire(&self) -> ProcessFileOperationPermit<'_> {
        loop {
            if self.try_acquire() {
                return ProcessFileOperationPermit { limiter: self };
            }
            let mut waiters = self
                .waiters
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if self.active.load(Ordering::Acquire) < MAX_PROCESS_FILE_OPERATIONS {
                continue;
            }
            self.waiter_count.fetch_add(1, Ordering::AcqRel);
            while self.active.load(Ordering::Acquire) >= MAX_PROCESS_FILE_OPERATIONS {
                waiters = self
                    .available
                    .wait(waiters)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
            }
            self.waiter_count.fetch_sub(1, Ordering::AcqRel);
        }
    }
}

struct ProcessFileOperationPermit<'a> {
    limiter: &'a ProcessFileOperationLimiter,
}

impl Drop for ProcessFileOperationPermit<'_> {
    fn drop(&mut self) {
        let previous = self.limiter.active.fetch_sub(1, Ordering::AcqRel);
        debug_assert!(previous > 0);
        if previous == MAX_PROCESS_FILE_OPERATIONS
            || self.limiter.waiter_count.load(Ordering::Acquire) > 0
        {
            let _waiters = self
                .limiter
                .waiters
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            self.limiter.available.notify_one();
        }
    }
}

fn process_file_operation_limiter() -> &'static ProcessFileOperationLimiter {
    static LIMITER: OnceLock<ProcessFileOperationLimiter> = OnceLock::new();
    LIMITER.get_or_init(|| ProcessFileOperationLimiter {
        active: AtomicUsize::new(0),
        waiter_count: AtomicUsize::new(0),
        waiters: Mutex::new(()),
        available: Condvar::new(),
    })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OneWayOutcome {
    Copied,
    Unchanged,
    TimestampUpdated,
    ChangedDuringSync,
    SkippedAccessPolicy,
    SkippedStreamMetadata,
    SourceMissing,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TwoWayNewestOutcome {
    Copied,
    Unchanged,
    TimestampUpdated,
    ChangedDuringSync,
    SkippedAccessPolicy,
    SkippedStreamMetadata,
    SourceMissing,
    DestinationNewer,
    EqualTimestampConflict,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TwoWayOutcome {
    Copied,
    Unchanged,
    TimestampUpdated,
    ChangedDuringSync,
    SkippedAccessPolicy,
    SkippedStreamMetadata,
    SourceMissing,
    DestinationNewer,
    EqualTimestampConflict,
    ConflictPreserved,
    ConflictAlreadyPresent,
}

#[derive(Clone, Debug)]
pub struct TreeReconcileOptions {
    pub include_subfolders: bool,
    pub include_hidden: bool,
    pub max_file_size_bytes: Option<u64>,
    pub batch_size: usize,
    pub max_concurrent_files: usize,
    pub exclusions: Vec<String>,
    pub include_patterns: Vec<String>,
    pub cancellation: Option<Arc<AtomicBool>>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TreeReconcileSummary {
    pub total: usize,
    pub scanned: usize,
    pub entries_scanned: usize,
    pub copied: usize,
    pub unchanged: usize,
    pub timestamp_updated: usize,
    pub skipped: usize,
    pub filtered: usize,
    pub oversized: usize,
    pub errors: usize,
    pub bytes_copied: u64,
    pub watchers_degraded: usize,
    pub cancelled: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FileActivity {
    pub message_key: &'static str,
    pub detail: String,
    pub file_path: std::path::PathBuf,
    pub bytes: u64,
    pub error_code: Option<&'static str>,
    pub diagnostic: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum TreeFileOutcome {
    Copied,
    Unchanged,
    TimestampUpdated,
    Skipped,
    Oversized,
}

type ReconciledTreeFile = (TreeFileOutcome, Vec<FileActivity>);

struct TreeBatchConfig<'a> {
    source_root: &'a Path,
    destination_root: &'a Path,
    max_concurrent_files: usize,
    cancellation: Option<&'a Arc<AtomicBool>>,
}

pub fn reconcile_one_way_tree(
    source_root: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    mode: ComparisonMode,
    options: TreeReconcileOptions,
) -> io::Result<TreeReconcileSummary> {
    reconcile_one_way_tree_with_activity(source_root, destination_root, mode, options, |_| {})
}

pub fn reconcile_one_way_tree_with_activity<F>(
    source_root: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    mode: ComparisonMode,
    options: TreeReconcileOptions,
    on_activity: F,
) -> io::Result<TreeReconcileSummary>
where
    F: FnMut(FileActivity),
{
    reconcile_one_way_tree_with_activity_and_progress(
        source_root,
        destination_root,
        mode,
        options,
        on_activity,
        |_| {},
    )
}

pub fn reconcile_one_way_tree_with_activity_and_progress<F, P>(
    source_root: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    mode: ComparisonMode,
    options: TreeReconcileOptions,
    mut on_activity: F,
    mut on_progress: P,
) -> io::Result<TreeReconcileSummary>
where
    F: FnMut(FileActivity),
    P: FnMut(TreeReconcileSummary),
{
    reconcile_changes(
        source_root.as_ref(),
        destination_root.as_ref(),
        mode,
        None,
        (&options, &ScanScope::All),
        &mut on_activity,
        &mut on_progress,
    )
}

pub fn reconcile_two_way_tree(
    source_root: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    mode: ComparisonMode,
    conflict_policy: ConflictPolicy,
    options: TreeReconcileOptions,
) -> io::Result<TreeReconcileSummary> {
    reconcile_two_way_tree_with_activity(
        source_root,
        destination_root,
        mode,
        conflict_policy,
        options,
        |_| {},
    )
}

pub fn reconcile_two_way_tree_with_activity<F>(
    source_root: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    mode: ComparisonMode,
    conflict_policy: ConflictPolicy,
    options: TreeReconcileOptions,
    on_activity: F,
) -> io::Result<TreeReconcileSummary>
where
    F: FnMut(FileActivity),
{
    reconcile_two_way_tree_with_activity_and_progress(
        source_root,
        destination_root,
        mode,
        conflict_policy,
        options,
        on_activity,
        |_| {},
    )
}

pub fn reconcile_two_way_tree_with_activity_and_progress<F, P>(
    source_root: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    mode: ComparisonMode,
    conflict_policy: ConflictPolicy,
    options: TreeReconcileOptions,
    mut on_activity: F,
    mut on_progress: P,
) -> io::Result<TreeReconcileSummary>
where
    F: FnMut(FileActivity),
    P: FnMut(TreeReconcileSummary),
{
    reconcile_changes(
        source_root.as_ref(),
        destination_root.as_ref(),
        mode,
        Some(conflict_policy),
        (&options, &ScanScope::All),
        &mut on_activity,
        &mut on_progress,
    )
}

/// None means one-way source authority. In two-way mode either file may
/// become the source, so a size limit protects both peers in either pass.
pub(crate) fn reconcile_changes(
    source_root: &Path,
    destination_root: &Path,
    mode: ComparisonMode,
    policy: Option<ConflictPolicy>,
    (options, scope): (&TreeReconcileOptions, &ScanScope),
    on_activity: &mut impl FnMut(FileActivity),
    on_progress: &mut impl FnMut(TreeReconcileSummary),
) -> io::Result<TreeReconcileSummary> {
    let mut summary = TreeReconcileSummary::default();
    let reconcile_file = |source: &Path, destination: &Path, relative: &Path| {
        let mut activities = Vec::new();
        #[cfg(windows)]
        if !options.include_hidden {
            let depth = relative.components().count();
            if hidden_branch(source, depth)? || hidden_branch(&destination.join(relative), depth)? {
                return Ok((TreeFileOutcome::Skipped, activities));
            }
        }
        let result = reconcile_selected(
            source,
            destination,
            relative,
            mode,
            policy,
            options.max_file_size_bytes,
            &mut |activity| activities.push(activity),
        )?;
        let status = match result {
            FileResult::SourceTooLarge => TreeFileOutcome::Oversized,
            // The oversized peer is counted by its own scan.
            FileResult::PeerTooLarge => TreeFileOutcome::Skipped,
            FileResult::Done(outcome) => match outcome {
                TwoWayOutcome::Copied | TwoWayOutcome::ConflictPreserved => TreeFileOutcome::Copied,
                TwoWayOutcome::Unchanged | TwoWayOutcome::ConflictAlreadyPresent => {
                    TreeFileOutcome::Unchanged
                }
                TwoWayOutcome::TimestampUpdated => TreeFileOutcome::TimestampUpdated,
                TwoWayOutcome::ChangedDuringSync
                | TwoWayOutcome::SkippedAccessPolicy
                | TwoWayOutcome::SkippedStreamMetadata
                | TwoWayOutcome::SourceMissing
                | TwoWayOutcome::DestinationNewer
                | TwoWayOutcome::EqualTimestampConflict => TreeFileOutcome::Skipped,
            },
        };
        Ok((status, activities))
    };
    let reverse = policy.map(|_| (destination_root, source_root));
    let mut stream_warning_reported = false;
    let mut report_activity = |mut activity: FileActivity| {
        if activity.message_key == "syncStreamMetadataWarning" {
            if std::mem::replace(&mut stream_warning_reported, true) {
                return;
            }
            // One advisory covers the entire scan; its skipped count still
            // includes every affected file in both directions.
            activity.detail.clear();
            activity.file_path.clear();
        }
        on_activity(activity);
    };
    for (from_root, to_root) in std::iter::once((source_root, destination_root)).chain(reverse) {
        let completed_directions = summary;
        let mut report_progress = |direction_progress| {
            let mut cumulative = completed_directions;
            add_tree_summary(&mut cumulative, direction_progress);
            on_progress(cumulative);
        };
        let direction_summary = reconcile_tree_direction(
            from_root,
            to_root,
            options,
            scope,
            &reconcile_file,
            &mut report_activity,
            &mut report_progress,
        )?;
        add_tree_summary(&mut summary, direction_summary);
        if summary.cancelled {
            break;
        }
    }

    Ok(summary)
}

// Batch entries may wait while another application changes a visible file or
// its parent folder to hidden. Check both branches again before resolving or
// creating the destination, stopping at the user-selected root.
#[cfg(windows)]
fn hidden_branch(path: &Path, relative_depth: usize) -> io::Result<bool> {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN;
    for entry in path.ancestors().take(relative_depth) {
        match fs::symlink_metadata(entry) {
            Ok(metadata) if metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 => {
                return Ok(true);
            }
            Ok(_) => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(error),
        }
    }
    Ok(false)
}

fn is_sync_artifact(name: &std::ffi::OsStr) -> bool {
    let Some(rest) = name.to_str().and_then(|s| s.strip_prefix(".onesync-")) else {
        return false;
    };
    let id = if let Some(recovery) = rest.strip_prefix("recovery-") {
        let Some((id, tail)) = recovery.split_at_checked(36) else {
            return false;
        };
        if tail.strip_prefix('-').is_none_or(|name| name.is_empty()) {
            return false;
        }
        id
    } else if let Some(id) = rest.strip_suffix(".tmp") {
        id
    } else {
        return false;
    };
    // Match the canonical hyphenated lowercase v4 representation emitted by
    // create_temporary_file / recovery_path, not a user naming convention.
    id.len() == 36
        && uuid::Uuid::parse_str(id).is_ok_and(|u| {
            u.get_version_num() == 4
                && u.get_variant() == uuid::Variant::RFC4122
                && u.hyphenated().to_string() == id
        })
}

fn check_root(path: &Path) -> io::Result<()> {
    if !fs::metadata(path)?.is_dir() {
        return Err(io::ErrorKind::NotADirectory.into());
    }
    Ok(())
}

fn reconcile_tree_direction<F, P>(
    source_root: &Path,
    destination_root: &Path,
    options: &TreeReconcileOptions,
    scope: &ScanScope,
    reconcile_file: &F,
    on_activity: &mut impl FnMut(FileActivity),
    on_progress: &mut P,
) -> io::Result<TreeReconcileSummary>
where
    F: Fn(&Path, &Path, &Path) -> io::Result<ReconciledTreeFile> + Sync,
    P: FnMut(TreeReconcileSummary),
{
    if is_cancelled(options) {
        return Ok(TreeReconcileSummary {
            cancelled: true,
            ..TreeReconcileSummary::default()
        });
    }

    let canonical_source = fs::canonicalize(source_root)?;
    let canonical_destination = fs::canonicalize(destination_root)?;
    check_root(destination_root)?;
    if canonical_source.starts_with(&canonical_destination)
        || canonical_destination.starts_with(&canonical_source)
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "sync roots must not overlap",
        ));
    }

    let batch_size = options.batch_size.max(1);
    let exclusions = compile_patterns(&options.exclusions);
    let include_patterns = compile_patterns(&options.include_patterns);
    let mut pending_directories = vec![(std::path::PathBuf::new(), scope)];
    let mut batch = Vec::with_capacity(batch_size);
    let mut summary = TreeReconcileSummary::default();
    let batch_config = TreeBatchConfig {
        source_root,
        destination_root,
        max_concurrent_files: options.max_concurrent_files,
        cancellation: options.cancellation.as_ref(),
    };

    while let Some((relative_directory, branch)) = pending_directories.pop() {
        if is_cancelled(options) {
            summary.cancelled = true;
            break;
        }
        let directory = source_root.join(&relative_directory);
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) if relative_directory.as_os_str().is_empty() => return Err(error),
            Err(error) => {
                record_scan_error(
                    &mut summary,
                    source_root,
                    &relative_directory,
                    "syncFolderFailed",
                    &error,
                    on_activity,
                    on_progress,
                );
                continue;
            }
        };
        for entry_result in entries {
            if is_cancelled(options) {
                summary.cancelled = true;
                break;
            }
            let entry = match entry_result {
                Ok(entry) => entry,
                Err(error) => {
                    record_scan_error(
                        &mut summary,
                        source_root,
                        &relative_directory,
                        "syncFolderFailed",
                        &error,
                        on_activity,
                        on_progress,
                    );
                    continue;
                }
            };
            let file_name = entry.file_name();
            let Some(child) = branch.child(&file_name) else {
                continue;
            };
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(error) => {
                    let relative_path = relative_directory.join(entry.file_name());
                    record_scan_error(
                        &mut summary,
                        source_root,
                        &relative_path,
                        "syncFileFailed",
                        &error,
                        on_activity,
                        on_progress,
                    );
                    continue;
                }
            };
            let relative_path = relative_directory.join(&file_name);
            let is_internal_file = file_type.is_file() && is_sync_artifact(&file_name);
            summary.entries_scanned += 1;
            if summary.entries_scanned % 250 == 0 {
                on_progress(summary);
            }

            if !options.include_hidden
                && relative_path
                    .components()
                    .any(|component| component.as_os_str().to_string_lossy().starts_with('.'))
            {
                summary.filtered += 1;
                continue;
            }

            if is_internal_file || matches_any_pattern(&relative_path, &exclusions) {
                summary.filtered += 1;
                continue;
            }

            #[cfg(windows)]
            if !options.include_hidden {
                use std::os::windows::fs::MetadataExt;

                const FILE_ATTRIBUTE_HIDDEN: u32 = 0x0000_0002;
                let hidden_on_either_side = entry.metadata().and_then(|source| {
                    if source.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
                        return Ok(true);
                    }
                    // Each directory is checked before descent, so a hidden
                    // peer parent excludes its whole branch on both passes.
                    match fs::symlink_metadata(destination_root.join(&relative_path)) {
                        Ok(peer) => Ok(peer.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0),
                        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
                        Err(error) => Err(error),
                    }
                });
                match hidden_on_either_side {
                    Ok(true) => {
                        summary.filtered += 1;
                        continue;
                    }
                    Ok(_) => {}
                    Err(error) => {
                        record_scan_error(
                            &mut summary,
                            source_root,
                            &relative_path,
                            "syncFileFailed",
                            &error,
                            on_activity,
                            on_progress,
                        );
                        continue;
                    }
                }
            }

            if file_type.is_dir() {
                if options.include_subfolders {
                    pending_directories.push((relative_path, child));
                } else {
                    summary.filtered += 1;
                }
                continue;
            }

            if !file_type.is_file() {
                summary.filtered += 1;
                continue;
            }

            if !include_patterns.is_empty()
                && !matches_any_pattern(&relative_path, &include_patterns)
            {
                summary.filtered += 1;
                continue;
            }

            if let Some(limit) = options.max_file_size_bytes {
                let metadata = match entry.metadata() {
                    Ok(metadata) => metadata,
                    Err(error) => {
                        record_scan_error(
                            &mut summary,
                            source_root,
                            &relative_path,
                            "syncFileFailed",
                            &error,
                            on_activity,
                            on_progress,
                        );
                        continue;
                    }
                };
                if metadata.len() > limit {
                    summary.oversized += 1;
                    continue;
                }
            }

            batch.push(relative_path);
            if batch.len() >= batch_size {
                reconcile_tree_batch(
                    &mut batch,
                    &mut summary,
                    reconcile_file,
                    on_activity,
                    &batch_config,
                    on_progress,
                )?;
                if summary.cancelled {
                    break;
                }
            }
        }
        if summary.cancelled {
            break;
        }
    }

    reconcile_tree_batch(
        &mut batch,
        &mut summary,
        reconcile_file,
        on_activity,
        &batch_config,
        on_progress,
    )?;
    // A stop request during the last file or progress callback has no next
    // directory entry or worker iteration to observe it.
    summary.cancelled |= is_cancelled(options);
    // A root can go offline after the last successful copy or while scanning
    // filtered entries. A one-way destination has no watcher of its own.
    if !summary.cancelled {
        check_root(source_root)?;
        check_root(destination_root)?;
    }
    Ok(summary)
}

fn record_scan_error(
    summary: &mut TreeReconcileSummary,
    source_root: &Path,
    relative_path: &Path,
    message_key: &'static str,
    error: &io::Error,
    on_activity: &mut impl FnMut(FileActivity),
    on_progress: &mut impl FnMut(TreeReconcileSummary),
) {
    summary.errors += 1;
    on_activity(FileActivity {
        message_key,
        detail: relative_path.to_string_lossy().into_owned(),
        file_path: source_root.join(relative_path),
        bytes: 0,
        error_code: Some("sync_failed"),
        diagnostic: Some(format!("filesystem scan failed: {:?}", error.kind())),
    });
    on_progress(*summary);
}

pub(crate) fn add_tree_summary(total: &mut TreeReconcileSummary, next: TreeReconcileSummary) {
    total.total += next.total;
    total.scanned += next.scanned;
    total.entries_scanned += next.entries_scanned;
    total.copied += next.copied;
    total.unchanged += next.unchanged;
    total.timestamp_updated += next.timestamp_updated;
    total.skipped += next.skipped;
    total.filtered += next.filtered;
    total.oversized += next.oversized;
    total.errors += next.errors;
    total.bytes_copied += next.bytes_copied;
    total.watchers_degraded = total.watchers_degraded.max(next.watchers_degraded);
    total.cancelled |= next.cancelled;
}

fn is_cancelled(options: &TreeReconcileOptions) -> bool {
    options
        .cancellation
        .as_ref()
        .is_some_and(|token| token.load(Ordering::Acquire))
}

fn compile_patterns(patterns: &[String]) -> Vec<Vec<char>> {
    patterns
        .iter()
        .map(|pattern| pattern.trim().replace('\\', "/"))
        .filter(|pattern| !pattern.is_empty())
        .map(|pattern| pattern.chars().collect())
        .collect()
}

fn matches_any_pattern(relative_path: &Path, patterns: &[Vec<char>]) -> bool {
    if patterns.is_empty() {
        return false;
    }
    let normalized_path = relative_path.to_string_lossy().replace('\\', "/");
    let path_chars: Vec<char> = normalized_path.chars().collect();
    patterns
        .iter()
        .any(|pattern| path_matches_pattern(&path_chars, pattern))
}

fn path_matches_pattern(path: &[char], pattern: &[char]) -> bool {
    let mut states = vec![false; pattern.len() + 1];
    let mut next_states = vec![false; pattern.len() + 1];

    for position in 0..=path.len() {
        if position == 0 || path[position - 1] == '/' {
            states[0] = true;
        }

        for pattern_position in 0..pattern.len() {
            if states[pattern_position] && pattern[pattern_position] == '*' {
                states[pattern_position + 1] = true;
            }
        }

        // Directories are matched separately when the scanner decides to descend.
        // A matching parent alone must never include a non-matching child.
        if states[pattern.len()] && position == path.len() {
            return true;
        }

        if position == path.len() {
            break;
        }

        next_states.fill(false);
        for pattern_position in 0..pattern.len() {
            if !states[pattern_position] {
                continue;
            }

            match pattern[pattern_position] {
                '*' => next_states[pattern_position] = true,
                '?' => next_states[pattern_position + 1] = true,
                expected if expected.eq_ignore_ascii_case(&path[position]) => {
                    next_states[pattern_position + 1] = true;
                }
                _ => {}
            }
        }
        std::mem::swap(&mut states, &mut next_states);
    }

    false
}

fn reconcile_tree_batch<F, P>(
    batch: &mut Vec<std::path::PathBuf>,
    summary: &mut TreeReconcileSummary,
    reconcile_file: &F,
    on_activity: &mut impl FnMut(FileActivity),
    config: &TreeBatchConfig<'_>,
    on_progress: &mut P,
) -> io::Result<()>
where
    F: Fn(&Path, &Path, &Path) -> io::Result<ReconciledTreeFile> + Sync,
    P: FnMut(TreeReconcileSummary),
{
    if batch.is_empty() {
        return Ok(());
    }

    let files = std::mem::take(batch);
    summary.total += files.len();
    let worker_count = config.max_concurrent_files.max(1).min(files.len());
    if worker_count == 1 {
        for relative_path in files {
            if config
                .cancellation
                .is_some_and(|token| token.load(Ordering::Acquire))
            {
                summary.cancelled = true;
                break;
            }
            let _permit = process_file_operation_limiter().acquire();
            if config
                .cancellation
                .is_some_and(|token| token.load(Ordering::Acquire))
            {
                summary.cancelled = true;
                break;
            }
            let result = reconcile_file(
                &config.source_root.join(&relative_path),
                config.destination_root,
                &relative_path,
            );
            apply_reconciled_tree_file(
                summary,
                &relative_path,
                result,
                config,
                on_activity,
                on_progress,
            );
        }
        return Ok(());
    }

    let next_file = AtomicUsize::new(0);
    let (sender, receiver) = mpsc::channel();

    thread::scope(|scope| {
        for _ in 0..worker_count {
            let sender = sender.clone();
            let next_file = &next_file;
            let files = &files;
            scope.spawn(move || {
                loop {
                    if config
                        .cancellation
                        .is_some_and(|token| token.load(Ordering::Acquire))
                    {
                        break;
                    }
                    let index = next_file.fetch_add(1, Ordering::Relaxed);
                    let Some(relative_path) = files.get(index).cloned() else {
                        break;
                    };
                    let _permit = process_file_operation_limiter().acquire();
                    if config
                        .cancellation
                        .is_some_and(|token| token.load(Ordering::Acquire))
                    {
                        break;
                    }
                    let result = reconcile_file(
                        &config.source_root.join(&relative_path),
                        config.destination_root,
                        &relative_path,
                    );
                    if sender.send((relative_path, result)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(sender);

        for (relative_path, result) in receiver {
            apply_reconciled_tree_file(
                summary,
                &relative_path,
                result,
                config,
                on_activity,
                on_progress,
            );
        }
    });

    if config
        .cancellation
        .is_some_and(|token| token.load(Ordering::Acquire))
    {
        summary.cancelled = true;
    }
    Ok(())
}

fn apply_reconciled_tree_file<P, A>(
    summary: &mut TreeReconcileSummary,
    relative_path: &Path,
    result: io::Result<ReconciledTreeFile>,
    config: &TreeBatchConfig<'_>,
    on_activity: &mut A,
    on_progress: &mut P,
) where
    P: FnMut(TreeReconcileSummary),
    A: FnMut(FileActivity),
{
    summary.scanned += 1;
    match result {
        Ok((outcome, activities)) => {
            summary.bytes_copied += activities
                .iter()
                .map(|activity| activity.bytes)
                .sum::<u64>();
            for activity in activities {
                on_activity(activity);
            }
            match outcome {
                TreeFileOutcome::Copied => summary.copied += 1,
                TreeFileOutcome::Unchanged => summary.unchanged += 1,
                TreeFileOutcome::TimestampUpdated => summary.timestamp_updated += 1,
                TreeFileOutcome::Skipped => summary.skipped += 1,
                TreeFileOutcome::Oversized => summary.oversized += 1,
            }
        }
        Err(error) => {
            summary.errors += 1;
            on_activity(FileActivity {
                message_key: "syncFileFailed",
                detail: relative_path.to_string_lossy().into_owned(),
                file_path: config.source_root.join(relative_path),
                bytes: 0,
                error_code: Some("sync_failed"),
                diagnostic: Some(format!("file synchronization failed: {:?}", error.kind())),
            });
        }
    }
    on_progress(*summary);
}

pub fn reconcile_one_way_file(
    source: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    relative_destination: impl AsRef<Path>,
    mode: ComparisonMode,
) -> io::Result<OneWayOutcome> {
    reconcile_one_way_file_with_activity(
        source,
        destination_root,
        relative_destination,
        mode,
        |_| {},
    )
}

pub fn reconcile_one_way_file_with_activity<F>(
    source: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    relative_destination: impl AsRef<Path>,
    mode: ComparisonMode,
    mut on_activity: F,
) -> io::Result<OneWayOutcome>
where
    F: FnMut(FileActivity),
{
    let result = reconcile_unlimited(
        source.as_ref(),
        destination_root.as_ref(),
        relative_destination.as_ref(),
        mode,
        None,
        &mut on_activity,
    )?;
    Ok(match result {
        TwoWayOutcome::Copied => OneWayOutcome::Copied,
        TwoWayOutcome::Unchanged => OneWayOutcome::Unchanged,
        TwoWayOutcome::TimestampUpdated => OneWayOutcome::TimestampUpdated,
        TwoWayOutcome::SourceMissing => OneWayOutcome::SourceMissing,
        TwoWayOutcome::ChangedDuringSync => OneWayOutcome::ChangedDuringSync,
        TwoWayOutcome::SkippedAccessPolicy => OneWayOutcome::SkippedAccessPolicy,
        TwoWayOutcome::SkippedStreamMetadata => OneWayOutcome::SkippedStreamMetadata,
        _ => unreachable!("one-way sync never resolves two-way conflicts"),
    })
}

pub fn reconcile_two_way_newest_file(
    source: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    relative_destination: impl AsRef<Path>,
    mode: ComparisonMode,
) -> io::Result<TwoWayNewestOutcome> {
    reconcile_two_way_newest_file_with_activity(
        source,
        destination_root,
        relative_destination,
        mode,
        |_| {},
    )
}

pub fn reconcile_two_way_newest_file_with_activity<F>(
    source: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    relative_destination: impl AsRef<Path>,
    mode: ComparisonMode,
    mut on_activity: F,
) -> io::Result<TwoWayNewestOutcome>
where
    F: FnMut(FileActivity),
{
    let result = reconcile_unlimited(
        source.as_ref(),
        destination_root.as_ref(),
        relative_destination.as_ref(),
        mode,
        Some(ConflictPolicy::Newest),
        &mut on_activity,
    )?;
    Ok(match result {
        TwoWayOutcome::Copied => TwoWayNewestOutcome::Copied,
        TwoWayOutcome::Unchanged => TwoWayNewestOutcome::Unchanged,
        TwoWayOutcome::TimestampUpdated => TwoWayNewestOutcome::TimestampUpdated,
        TwoWayOutcome::SourceMissing => TwoWayNewestOutcome::SourceMissing,
        TwoWayOutcome::ChangedDuringSync => TwoWayNewestOutcome::ChangedDuringSync,
        TwoWayOutcome::SkippedAccessPolicy => TwoWayNewestOutcome::SkippedAccessPolicy,
        TwoWayOutcome::SkippedStreamMetadata => TwoWayNewestOutcome::SkippedStreamMetadata,
        TwoWayOutcome::DestinationNewer => TwoWayNewestOutcome::DestinationNewer,
        TwoWayOutcome::EqualTimestampConflict => TwoWayNewestOutcome::EqualTimestampConflict,
        _ => unreachable!("newest never creates conflict copies"),
    })
}

fn emit_copy_activity<F>(
    on_activity: &mut F,
    message_key: &'static str,
    relative_path: &Path,
    file_path: std::path::PathBuf,
    bytes: u64,
    outcome: AtomicCopyOutcome,
) where
    F: FnMut(FileActivity),
{
    if outcome == AtomicCopyOutcome::SkippedAccessPolicy {
        on_activity(FileActivity {
            message_key: "syncAccessPolicyWarning",
            detail: relative_path.to_string_lossy().into_owned(),
            file_path,
            bytes: 0,
            error_code: None,
            diagnostic: None,
        });
    } else if matches!(
        outcome,
        AtomicCopyOutcome::Copied | AtomicCopyOutcome::CopiedWithCleanupWarning
    ) {
        on_activity(FileActivity {
            message_key,
            detail: relative_path.to_string_lossy().into_owned(),
            file_path: file_path.clone(),
            bytes,
            error_code: None,
            diagnostic: None,
        });
        if outcome == AtomicCopyOutcome::CopiedWithCleanupWarning {
            on_activity(FileActivity {
                message_key: "syncCleanupWarning",
                detail: relative_path.to_string_lossy().into_owned(),
                file_path,
                bytes: 0,
                error_code: None,
                diagnostic: None,
            });
        }
    }
}

pub fn reconcile_two_way_file(
    source: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    relative_destination: impl AsRef<Path>,
    mode: ComparisonMode,
    conflict_policy: ConflictPolicy,
) -> io::Result<TwoWayOutcome> {
    reconcile_two_way_file_with_activity(
        source,
        destination_root,
        relative_destination,
        mode,
        conflict_policy,
        |_| {},
    )
}

pub fn reconcile_two_way_file_with_activity<F>(
    source: impl AsRef<Path>,
    destination_root: impl AsRef<Path>,
    relative_destination: impl AsRef<Path>,
    mode: ComparisonMode,
    conflict_policy: ConflictPolicy,
    mut on_activity: F,
) -> io::Result<TwoWayOutcome>
where
    F: FnMut(FileActivity),
{
    reconcile_unlimited(
        source.as_ref(),
        destination_root.as_ref(),
        relative_destination.as_ref(),
        mode,
        Some(conflict_policy),
        &mut on_activity,
    )
}

enum FileResult {
    Done(TwoWayOutcome),
    SourceTooLarge,
    PeerTooLarge,
}

fn reconcile_unlimited(
    source: &Path,
    destination_root: &Path,
    relative: &Path,
    mode: ComparisonMode,
    policy: Option<ConflictPolicy>,
    on_activity: &mut impl FnMut(FileActivity),
) -> io::Result<TwoWayOutcome> {
    match reconcile_selected(
        source,
        destination_root,
        relative,
        mode,
        policy,
        None,
        on_activity,
    )? {
        FileResult::Done(outcome) => Ok(outcome),
        _ => unreachable!("single file calls have no size limit"),
    }
}

fn reconcile_selected(
    source: &Path,
    destination_root: &Path,
    relative_destination: &Path,
    mode: ComparisonMode,
    policy: Option<ConflictPolicy>,
    limit: Option<u64>,
    on_activity: &mut impl FnMut(FileActivity),
) -> io::Result<FileResult> {
    use FileResult::Done;
    let source_snapshot = match snapshot_file(source) {
        #[cfg(windows)]
        Err(error) if is_unverified_file_streams(&error) => {
            return skip_unverified_streams_on_no_write(
                source,
                destination_root,
                relative_destination,
                (mode, policy, limit),
                error,
                on_activity,
            );
        }
        result => result?,
    };
    let Some(source_snapshot) = source_snapshot else {
        return Ok(Done(TwoWayOutcome::SourceMissing));
    };
    // A file may grow while queued. Check the very snapshots passed to
    // copy/align/preserve, not a separate metadata read before dispatch.
    if limit.is_some_and(|bytes| source_snapshot.size() > bytes) {
        return Ok(FileResult::SourceTooLarge);
    }
    let resolved = resolve_destination(destination_root, relative_destination)?;
    let destination = match snapshot_file(&resolved.path) {
        #[cfg(windows)]
        Err(error) if is_unverified_file_streams(&error) => {
            return skip_unverified_streams_on_no_write(
                source,
                destination_root,
                relative_destination,
                (mode, policy, limit),
                error,
                on_activity,
            );
        }
        result => result?,
    };
    if let Some(peer) = destination.as_ref() {
        if policy.is_some() && limit.is_some_and(|bytes| peer.size() > bytes) {
            return Ok(FileResult::PeerTooLarge);
        }
        let (comparison, digest) = compare_with_source_hash(
            source,
            &resolved.path,
            &source_snapshot.comparison_metadata(),
            &peer.comparison_metadata(),
            mode,
            policy.unwrap_or(ConflictPolicy::Newest),
        )?;
        if comparison == ComparisonResult::Unchanged {
            return Ok(Done(TwoWayOutcome::Unchanged));
        }
        // Leave a newer peer intact even when the bytes match. The reverse
        // pass will carry its modification time back to the older file.
        if policy == Some(ConflictPolicy::Newest) && peer.modified() > source_snapshot.modified() {
            return Ok(Done(TwoWayOutcome::DestinationNewer));
        }
        if comparison == ComparisonResult::SameContent {
            if source_snapshot.modified() == peer.modified() {
                return Ok(Done(TwoWayOutcome::Unchanged));
            }
            let outcome = align_destination_time(
                source,
                destination_root,
                relative_destination,
                &source_snapshot,
                peer,
            )?;
            return map_atomic_outcome(outcome).map(Done);
        }
        if policy == Some(ConflictPolicy::Newest) && peer.modified() == source_snapshot.modified() {
            return Ok(Done(TwoWayOutcome::EqualTimestampConflict));
        }
        if policy == Some(ConflictPolicy::KeepBoth) {
            let hash = match digest {
                Some(hash) => hash,
                None => hash_file(source)?,
            };
            let outcome = preserve_conflict_copy_with_path(
                source,
                destination_root,
                relative_destination,
                &source_snapshot,
                &hash,
            )?;
            if let ConflictCopyOutcome::CreatedAt(file_path) = &outcome {
                let file_name = file_path.file_name().unwrap_or_default();
                let relative_conflict_path = relative_destination
                    .parent()
                    .unwrap_or_else(|| Path::new(""))
                    .join(file_name);
                on_activity(FileActivity {
                    message_key: "savedConflict",
                    detail: file_name.to_string_lossy().into_owned(),
                    file_path: destination_root.join(relative_conflict_path),
                    bytes: source_snapshot.size(),
                    error_code: None,
                    diagnostic: None,
                });
            }
            return map_conflict_outcome(outcome).map(Done);
        }
    }
    let outcome = copy_file_atomically(
        source,
        destination_root,
        relative_destination,
        &source_snapshot,
        destination.as_ref(),
    )?;
    emit_copy_activity(
        on_activity,
        "copiedFile",
        relative_destination,
        destination_root.join(relative_destination),
        source_snapshot.size(),
        outcome,
    );
    map_atomic_outcome(outcome).map(Done)
}

#[cfg(windows)]
fn is_unverified_file_streams(error: &io::Error) -> bool {
    error
        .get_ref()
        .is_some_and(|cause| cause.is::<super::windows_streams::UnverifiedFileStreams>())
}

#[cfg(windows)]
fn skip_unverified_streams_on_no_write(
    source: &Path,
    destination_root: &Path,
    relative: &Path,
    (mode, policy, limit): (ComparisonMode, Option<ConflictPolicy>, Option<u64>),
    original_error: io::Error,
    on_activity: &mut impl FnMut(FileActivity),
) -> io::Result<FileResult> {
    use super::copy::{resolve_existing_destination, snapshot_file_for_read_only_comparison};

    let source = std::path::absolute(source)?;
    let source_parent = source
        .parent()
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    let _source_guard = crate::file_boundary::guard_directory(source_parent, None)?;
    let destination = match resolve_existing_destination(destination_root, relative) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Err(original_error),
        result => result?,
    };
    let (Some(a), Some(b)) = (
        snapshot_file_for_read_only_comparison(&source)?,
        snapshot_file_for_read_only_comparison(&destination.path)?,
    ) else {
        return Err(original_error);
    };
    if limit.is_some_and(|bytes| a.size() > bytes || (policy.is_some() && b.size() > bytes)) {
        return Err(original_error);
    }
    let (comparison, _) = compare_with_source_hash(
        &source,
        &destination.path,
        &a.comparison_metadata(),
        &b.comparison_metadata(),
        mode,
        policy.unwrap_or(ConflictPolicy::Newest),
    )?;
    let no_write = comparison == ComparisonResult::Unchanged
        || (comparison == ComparisonResult::SameContent && a.modified() == b.modified());
    if !no_write
        || snapshot_file_for_read_only_comparison(&source)?.as_ref() != Some(&a)
        || snapshot_file_for_read_only_comparison(&destination.path)?.as_ref() != Some(&b)
    {
        return Err(original_error);
    }
    // The main-stream comparison would make no changes. Other streams were
    // not verified: preserve both files, do not claim that they match.
    on_activity(FileActivity {
        message_key: "syncStreamMetadataWarning",
        detail: relative.to_string_lossy().into_owned(),
        file_path: source,
        bytes: 0,
        error_code: None,
        diagnostic: None,
    });
    Ok(FileResult::Done(TwoWayOutcome::SkippedStreamMetadata))
}

fn map_atomic_outcome(outcome: AtomicCopyOutcome) -> io::Result<TwoWayOutcome> {
    match outcome {
        AtomicCopyOutcome::Copied | AtomicCopyOutcome::CopiedWithCleanupWarning => {
            Ok(TwoWayOutcome::Copied)
        }
        AtomicCopyOutcome::TimestampUpdated => Ok(TwoWayOutcome::TimestampUpdated),
        AtomicCopyOutcome::Changed => Ok(TwoWayOutcome::ChangedDuringSync),
        AtomicCopyOutcome::SkippedAccessPolicy => Ok(TwoWayOutcome::SkippedAccessPolicy),
    }
}

fn map_conflict_outcome(outcome: ConflictCopyOutcome) -> io::Result<TwoWayOutcome> {
    match outcome {
        ConflictCopyOutcome::Created | ConflictCopyOutcome::CreatedAt(_) => {
            Ok(TwoWayOutcome::ConflictPreserved)
        }
        ConflictCopyOutcome::AlreadyPresent => Ok(TwoWayOutcome::ConflictAlreadyPresent),
        ConflictCopyOutcome::Changed => Ok(TwoWayOutcome::ChangedDuringSync),
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::thread;
    use std::time::Duration;

    use super::{
        FileActivity, MAX_PROCESS_FILE_OPERATIONS, TreeBatchConfig, TreeFileOutcome,
        TreeReconcileSummary, reconcile_one_way_file_with_activity, reconcile_tree_batch,
    };

    fn temp_sync_dirs() -> (PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("onesync-reconcile-{}", uuid::Uuid::new_v4()));
        let source = root.join("source");
        let destination = root.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        (root, source, destination)
    }

    fn tree_options() -> super::TreeReconcileOptions {
        super::TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 4,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        }
    }

    #[test]
    fn newest_preserves_the_later_timestamp_when_contents_match() {
        let (root, source, destination) = temp_sync_dirs();
        let older = source.join("report.txt");
        let newer = destination.join("report.txt");
        fs::write(&older, b"same bytes").unwrap();
        fs::write(&newer, b"same bytes").unwrap();
        let latest = fs::metadata(&newer).unwrap().modified().unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&older)
            .unwrap()
            .set_modified(latest - Duration::from_secs(60))
            .unwrap();

        let summary = super::reconcile_two_way_tree(
            &source,
            &destination,
            super::ComparisonMode::Content,
            super::ConflictPolicy::Newest,
            tree_options(),
        )
        .unwrap();

        assert_eq!(summary.errors, 0);
        assert_eq!(summary.copied, 0);
        assert_eq!(summary.timestamp_updated, 1);
        for path in [older, newer] {
            assert_eq!(fs::metadata(path).unwrap().modified().unwrap(), latest);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_destination_lost_after_the_last_copy_is_not_reported_as_healthy() {
        let (root, source, destination) = temp_sync_dirs();
        fs::write(source.join("file.txt"), b"done").unwrap();
        let offline = root.join("offline");
        let result = super::reconcile_one_way_tree_with_activity_and_progress(
            &source,
            &destination,
            super::ComparisonMode::Fast,
            tree_options(),
            |_| {},
            |_| fs::rename(&destination, &offline).unwrap(),
        );

        assert_eq!(fs::read(offline.join("file.txt")).unwrap(), b"done");
        fs::remove_dir_all(root).unwrap();
        assert_eq!(result.unwrap_err().kind(), std::io::ErrorKind::NotFound);
    }

    #[test]
    fn filter_states_reset_between_characters_and_pattern_attempts() {
        let patterns = super::compile_patterns(&["*.jpg".into(), "albums/??.txt".into()]);
        for (path, expected) in [
            ("albums/ab.TXT", true),
            ("albums/abc.txt", false),
            ("albums/ab.txt.tmp", false),
            ("nested/albums/ab.txt", true),
            ("nested/photo.jpg", true),
            ("nested/photo.jpg/notes", false),
        ] {
            assert_eq!(
                super::matches_any_pattern(Path::new(path), &patterns),
                expected,
                "{path}"
            );
        }
        assert!(!super::matches_any_pattern(Path::new("file.txt"), &[]));
    }

    #[test]
    fn cancellation_during_final_progress_keeps_the_completed_file_count() {
        let (root, source, destination) = temp_sync_dirs();
        fs::write(source.join("file.txt"), b"done").unwrap();
        let cancelled = Arc::new(AtomicBool::new(false));
        let summary = super::reconcile_one_way_tree_with_activity_and_progress(
            &source,
            &destination,
            super::ComparisonMode::Fast,
            super::TreeReconcileOptions {
                cancellation: Some(Arc::clone(&cancelled)),
                ..tree_options()
            },
            |_| {},
            |_| cancelled.store(true, Ordering::Release),
        )
        .unwrap();

        assert!(summary.cancelled);
        assert_eq!(summary.copied, 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn transient_empty_file_is_not_recorded_before_its_writer_finishes() {
        let (root, source, destination) = temp_sync_dirs();
        let source_file = source.join("capture.png");
        fs::write(&source_file, []).unwrap();
        let writer_path = source_file.clone();
        let writer = thread::spawn(move || {
            thread::sleep(Duration::from_millis(100));
            fs::write(writer_path, b"finished capture").unwrap();
        });

        let mut activities = Vec::new();
        let first_attempt = reconcile_one_way_file_with_activity(
            &source_file,
            &destination,
            "capture.png",
            super::super::ComparisonMode::Fast,
            |activity| activities.push(activity),
        )
        .unwrap();
        writer.join().unwrap();

        assert_eq!(
            first_attempt,
            super::super::OneWayOutcome::ChangedDuringSync
        );
        assert!(
            activities.is_empty(),
            "an in-progress empty placeholder is not a copied file"
        );

        let final_attempt = reconcile_one_way_file_with_activity(
            &source_file,
            &destination,
            "capture.png",
            super::super::ComparisonMode::Fast,
            |activity| activities.push(activity),
        )
        .unwrap();

        assert_eq!(final_attempt, super::super::OneWayOutcome::Copied);
        assert_eq!(
            activities.len(),
            1,
            "only the completed file should appear in History"
        );
        assert_eq!(activities[0].bytes, b"finished capture".len() as u64);
        assert_eq!(
            fs::read(destination.join("capture.png")).unwrap(),
            b"finished capture"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stable_empty_file_remains_a_valid_successful_sync() {
        let (root, source, destination) = temp_sync_dirs();
        let source_file = source.join("empty.marker");
        fs::write(&source_file, []).unwrap();

        let mut activities = Vec::new();
        let outcome = reconcile_one_way_file_with_activity(
            &source_file,
            &destination,
            "empty.marker",
            super::super::ComparisonMode::Fast,
            |activity| activities.push(activity),
        )
        .unwrap();

        assert_eq!(outcome, super::super::OneWayOutcome::Copied);
        assert_eq!(activities.len(), 1);
        assert_eq!(activities[0].bytes, 0);
        assert_eq!(
            fs::metadata(destination.join("empty.marker"))
                .unwrap()
                .len(),
            0
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reconcile_batch_uses_the_configured_worker_limit() {
        let source = Path::new("source");
        let destination = Path::new("destination");
        let mut batch = (0..12)
            .map(|index| PathBuf::from(format!("file-{index}.bin")))
            .collect::<Vec<_>>();
        let active_workers = Arc::new(AtomicUsize::new(0));
        let maximum_workers = Arc::new(AtomicUsize::new(0));
        let active = Arc::clone(&active_workers);
        let maximum = Arc::clone(&maximum_workers);
        let reconcile_file = move |_: &Path, _: &Path, _: &Path| {
            let active_count = active.fetch_add(1, Ordering::AcqRel) + 1;
            maximum.fetch_max(active_count, Ordering::AcqRel);
            thread::sleep(Duration::from_millis(25));
            active.fetch_sub(1, Ordering::AcqRel);
            Ok((TreeFileOutcome::Copied, Vec::new()))
        };
        let mut summary = TreeReconcileSummary::default();
        let mut progress_updates = Vec::new();
        let config = TreeBatchConfig {
            source_root: source,
            destination_root: destination,
            max_concurrent_files: 3,
            cancellation: None,
        };

        reconcile_tree_batch(
            &mut batch,
            &mut summary,
            &reconcile_file,
            &mut |_| {},
            &config,
            &mut |update| progress_updates.push(update),
        )
        .unwrap();

        assert_eq!(summary.scanned, 12);
        assert_eq!(summary.copied, 12);
        assert_eq!(progress_updates.len(), 12);
        assert!(maximum_workers.load(Ordering::Acquire) > 1);
        assert!(maximum_workers.load(Ordering::Acquire) <= 3);
    }

    #[test]
    fn concurrent_profile_batches_share_a_process_wide_file_operation_limit() {
        let active_operations = Arc::new(AtomicUsize::new(0));
        let maximum_operations = Arc::new(AtomicUsize::new(0));

        thread::scope(|scope| {
            for profile_index in 0..8 {
                let active = Arc::clone(&active_operations);
                let maximum = Arc::clone(&maximum_operations);
                scope.spawn(move || {
                    let source = Path::new("source");
                    let destination = Path::new("destination");
                    let mut batch = (0..64)
                        .map(|index| PathBuf::from(format!("profile-{profile_index}-{index}.bin")))
                        .collect::<Vec<_>>();
                    let reconcile_file = move |_: &Path, _: &Path, _: &Path| {
                        let active_count = active.fetch_add(1, Ordering::AcqRel) + 1;
                        maximum.fetch_max(active_count, Ordering::AcqRel);
                        thread::sleep(Duration::from_millis(5));
                        active.fetch_sub(1, Ordering::AcqRel);
                        Ok((TreeFileOutcome::Copied, Vec::new()))
                    };
                    let config = TreeBatchConfig {
                        source_root: source,
                        destination_root: destination,
                        max_concurrent_files: 16,
                        cancellation: None,
                    };

                    reconcile_tree_batch(
                        &mut batch,
                        &mut TreeReconcileSummary::default(),
                        &reconcile_file,
                        &mut |_| {},
                        &config,
                        &mut |_| {},
                    )
                    .unwrap();
                });
            }
        });

        let maximum = maximum_operations.load(Ordering::Acquire);
        assert!(maximum > 1);
        assert!(maximum <= MAX_PROCESS_FILE_OPERATIONS);
        assert_eq!(active_operations.load(Ordering::Acquire), 0);
    }

    #[test]
    fn reconcile_batch_records_a_file_error_and_continues_the_remaining_files() {
        let source = Path::new("source");
        let destination = Path::new("destination");
        let mut batch = vec![
            PathBuf::from("bad.bin"),
            PathBuf::from("good-1.bin"),
            PathBuf::from("good-2.bin"),
        ];
        let reconcile_file = |source: &Path, _: &Path, _: &Path| {
            if source.file_name().is_some_and(|name| name == "bad.bin") {
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "simulated file access failure",
                ))
            } else {
                Ok((TreeFileOutcome::Copied, Vec::new()))
            }
        };
        let mut summary = TreeReconcileSummary::default();
        let mut activities = Vec::<FileActivity>::new();
        let config = TreeBatchConfig {
            source_root: source,
            destination_root: destination,
            max_concurrent_files: 2,
            cancellation: None,
        };

        reconcile_tree_batch(
            &mut batch,
            &mut summary,
            &reconcile_file,
            &mut |activity| activities.push(activity),
            &config,
            &mut |_| {},
        )
        .unwrap();

        assert_eq!(summary.total, 3);
        assert_eq!(summary.scanned, 3);
        assert_eq!(summary.copied, 2);
        assert_eq!(summary.errors, 1);
        assert_eq!(activities.len(), 1);
        assert_eq!(activities[0].message_key, "syncFileFailed");
        assert_eq!(activities[0].error_code, Some("sync_failed"));
        assert_eq!(activities[0].detail, "bad.bin");
    }
}
