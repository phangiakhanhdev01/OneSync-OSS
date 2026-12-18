//! Profile lifecycle, bounded watcher bursts and authoritative recovery scans.
use super::watch_inbox::{Changes, WatchInbox, WatchSignal};
use super::{
    HistoryStore, LegacyProfile, ProfileMode, is_sync_result, normalize_profile_mode,
    record_file_activity, record_watcher_loss, sync,
};
use notify::{RecursiveMode, Watcher};
use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

const SAFETY_INTERVAL: Duration = Duration::from_secs(5 * 60);

pub(super) fn run_profile_with_phases<P, W, A, H, B>(
    directory: &Path,
    profile_id: &str,
    profile: LegacyProfile,
    cancellation: Arc<AtomicBool>,
    (
        mut on_progress,
        mut on_watching,
        mut on_copy_activity,
        mut on_history_error,
        mut before_watch_work,
    ): (P, W, A, H, B),
) -> std::io::Result<sync::TreeReconcileSummary>
where
    P: FnMut(u64, sync::TreeReconcileSummary),
    W: FnMut(u64, sync::TreeReconcileSummary),
    A: FnMut(&sync::FileActivity),
    H: FnMut(&rusqlite::Error),
    B: FnMut() -> bool,
{
    let profile_name = profile
        .name
        .as_deref()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(profile_id)
        .to_string();
    let source = profile
        .source
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "source required"))?;
    let destination = profile
        .destination
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::InvalidInput, "destination required")
        })?;
    let max_file_size_bytes = profile
        .max_file_size_mb
        .filter(|value| value.is_finite() && *value > 0.0)
        .map(|value| (value * 1024.0 * 1024.0) as u64);
    let options = sync::TreeReconcileOptions {
        include_subfolders: profile.include_subfolders != Some(false),
        include_hidden: profile.include_hidden == Some(true),
        max_file_size_bytes,
        batch_size: 512,
        max_concurrent_files: profile
            .max_concurrent_files
            .filter(|value| [2, 4, 8, 16].contains(value))
            .unwrap_or(8),
        exclusions: profile
            .exclusions
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|pattern| !pattern.is_empty())
            .map(str::to_string)
            .collect(),
        include_patterns: profile
            .include_patterns
            .unwrap_or_default()
            .split(',')
            .map(str::to_string)
            .collect(),
        cancellation: Some(Arc::clone(&cancellation)),
    };
    let comparison_mode = if profile.compare_mode.as_deref() == Some("content") {
        sync::ComparisonMode::Content
    } else {
        sync::ComparisonMode::Fast
    };
    let mode = normalize_profile_mode(profile.mode.as_deref());
    let conflict_policy = if profile.conflict_policy.as_deref() == Some("keep-both") {
        sync::ConflictPolicy::KeepBoth
    } else {
        sync::ConflictPolicy::Newest
    };
    let reconcile_plan = ProfileReconcilePlan {
        #[cfg(windows)]
        expected_volumes: Some((
            profile.source_volume_id.as_deref(),
            profile.destination_volume_id.as_deref(),
        )),
        data_directory: Some(directory),
        source: &source,
        destination: &destination,
        mode,
        comparison_mode,
        conflict_policy,
        options: &options,
    };
    reconcile_plan.check_data_boundary()?;
    let open_history = || {
        HistoryStore::open(
            directory.join("history.sqlite"),
            directory.join("history.json"),
        )
    };
    let mut history_store = match open_history() {
        Ok(store) => Some(store),
        Err(err) => {
            on_history_error(&err);
            None
        }
    };
    let mut delay = Duration::from_secs(1);
    let mut retry_at = Instant::now() + delay;
    let mut missed = 0u64;
    let mut stream_warning_recorded = false;
    let mut on_activity = |activity: sync::FileActivity| {
        let stream_warning = activity.message_key == "syncStreamMetadataWarning";
        if stream_warning && stream_warning_recorded {
            return;
        }
        if let Some(diagnostic) = &activity.diagnostic {
            log::error!("OneSync file activity failed: {diagnostic}");
        }
        if history_store.is_none() && Instant::now() >= retry_at {
            match open_history() {
                Ok(store) => {
                    history_store = Some(store);
                    delay = Duration::from_secs(1);
                }
                Err(error) => {
                    on_history_error(&error);
                    delay = (delay * 2).min(Duration::from_secs(60));
                    retry_at = Instant::now() + delay;
                }
            }
        }
        if let Some(store) = &history_store {
            match record_file_activity(store, profile_id, &profile_name, &activity) {
                Ok(()) => {
                    // Targeted and periodic scans may see the same skips.
                    // Record one advisory per run, but retry after DB errors.
                    stream_warning_recorded |= stream_warning;
                    if missed > 0 {
                        log::warn!("History resumed after {missed} unrecorded activities");
                        missed = 0;
                    }
                }
                Err(error) => {
                    on_history_error(&error);
                    missed = missed.saturating_add(1);
                    history_store = None;
                    retry_at = Instant::now() + delay;
                }
            }
        } else {
            missed = missed.saturating_add(1);
        }
        if is_sync_result(activity.message_key) {
            on_copy_activity(&activity);
        }
    };
    let watcher_status = Arc::new(AtomicUsize::new(0));
    let progress_scan_id = std::cell::Cell::new(0u64);
    let progress_watcher_status = Arc::clone(&watcher_status);
    let mut publish_progress = |mut progress: sync::TreeReconcileSummary| {
        progress.watchers_degraded = progress_watcher_status.load(Ordering::Acquire);
        on_progress(progress_scan_id.get(), progress);
    };
    let watching_watcher_status = Arc::clone(&watcher_status);
    let mut publish_watching = |mut progress: sync::TreeReconcileSummary| {
        progress.watchers_degraded = watching_watcher_status.load(Ordering::Acquire);
        on_watching(progress_scan_id.get(), progress);
    };
    let inbox = WatchInbox::default();
    let mut watcher = watch_profile_roots(
        &source,
        &destination,
        mode,
        options.include_subfolders,
        inbox.clone(),
    )
    .map_err(notify_io_error)?;

    let mut summary = sync::TreeReconcileSummary::default();
    progress_scan_id.set(progress_scan_id.get().saturating_add(1));
    let mut scan_summary = reconcile_plan.reconcile(
        &sync::ScanScope::All,
        &mut on_activity,
        &mut publish_progress,
    )?;
    sync::add_tree_summary(&mut summary, scan_summary);
    if scan_summary.cancelled {
        return Ok(summary);
    }
    publish_watching(scan_summary);

    let mut next_safety_scan = Instant::now() + SAFETY_INTERVAL;
    'watch: loop {
        if cancellation.load(Ordering::Acquire) {
            summary.cancelled = true;
            break;
        }
        let remaining = next_safety_scan
            .saturating_duration_since(Instant::now())
            .min(Duration::from_millis(250));
        let mut changes = Changes::All;
        let mut failure = match inbox.recv_timeout(remaining) {
            Some(WatchSignal::Changed(first)) => {
                changes = first;
                match collect_event_burst(&inbox, &cancellation, &mut changes) {
                    Ok(false) => continue,
                    Ok(true) => None,
                    Err(error) => Some(error.to_string()),
                }
            }
            Some(WatchSignal::Error(error)) => Some(error.to_string()),
            None if Instant::now() >= next_safety_scan => None,
            None => continue,
        };
        if !before_watch_work() {
            summary.cancelled = true;
            break;
        }
        // Busy profiles must not indefinitely postpone a full safety pass.
        let mut scope = match changes {
            Changes::Paths(paths) if Instant::now() < next_safety_scan => {
                sync::ScanScope::for_paths(Path::new(&source), Path::new(&destination), paths)
            }
            _ => sync::ScanScope::All,
        };
        loop {
            if let Some(reason) = failure.take() {
                if watcher_status.load(Ordering::Acquire) == 0 {
                    record_watcher_loss(
                        &mut scan_summary,
                        &watcher_status,
                        &reason,
                        &mut on_activity,
                        &mut publish_progress,
                    );
                }
                let Some(restarted) = restart_profile_watcher(
                    watcher,
                    &source,
                    &destination,
                    mode,
                    options.include_subfolders,
                    inbox.clone(),
                    &cancellation,
                ) else {
                    summary.cancelled = true;
                    break 'watch;
                };
                watcher = restarted;
                scope = sync::ScanScope::All;
            }
            progress_scan_id.set(progress_scan_id.get().saturating_add(1));
            match reconcile_plan.reconcile(&scope, &mut on_activity, &mut publish_progress) {
                Ok(next) => {
                    scan_summary = next;
                    sync::add_tree_summary(&mut summary, next);
                    if scan_summary.cancelled {
                        break 'watch;
                    }
                    watcher_status.store(0, Ordering::Release);
                    publish_watching(scan_summary);
                    if matches!(scope, sync::ScanScope::All) {
                        next_safety_scan = Instant::now() + SAFETY_INTERVAL;
                    }
                    break;
                }
                // A one-way destination has no native watcher. Root loss
                // surfaces at reconciliation instead of as a notify error.
                Err(error) if error.kind() != std::io::ErrorKind::InvalidInput => {
                    failure = Some(format!("cannot scan profile roots: {error}"));
                }
                Err(error) => return Err(error),
            }
        }
    }

    summary.watchers_degraded = watcher_status.load(Ordering::Acquire);
    Ok(summary)
}

pub(super) fn watch_profile_roots(
    source: &str,
    destination: &str,
    mode: ProfileMode,
    include_subfolders: bool,
    inbox: WatchInbox,
) -> notify::Result<notify::RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |event| inbox.observe(event))?;
    let recursive_mode = if include_subfolders {
        RecursiveMode::Recursive
    } else {
        RecursiveMode::NonRecursive
    };
    watcher.watch(Path::new(source), recursive_mode)?;
    if mode == ProfileMode::TwoWay {
        watcher.watch(Path::new(destination), recursive_mode)?;
    }
    Ok(watcher)
}

pub(super) fn restart_profile_watcher(
    current: notify::RecommendedWatcher,
    source: &str,
    destination: &str,
    mode: ProfileMode,
    include_subfolders: bool,
    inbox: WatchInbox,
    cancellation: &AtomicBool,
) -> Option<notify::RecommendedWatcher> {
    drop(current);
    // A successful reattach is followed immediately by a full scan.
    inbox.clear();
    let mut retry_delay = Duration::from_secs(1);
    loop {
        if cancellation.load(Ordering::Acquire) {
            return None;
        }
        // Check both roots, including an unwatched one-way destination.
        let deadline = Instant::now() + retry_delay;
        while Instant::now() < deadline {
            if cancellation.load(Ordering::Acquire) {
                return None;
            }
            thread::sleep(
                Duration::from_millis(100).min(deadline.saturating_duration_since(Instant::now())),
            );
        }
        if Path::new(source).is_dir()
            && Path::new(destination).is_dir()
            && let Ok(watcher) =
                watch_profile_roots(source, destination, mode, include_subfolders, inbox.clone())
        {
            return Some(watcher);
        }
        retry_delay = (retry_delay * 2).min(Duration::from_secs(60));
    }
}

pub(super) struct ProfileReconcilePlan<'a> {
    #[cfg(windows)]
    pub(super) expected_volumes: Option<(Option<&'a str>, Option<&'a str>)>,
    pub(super) data_directory: Option<&'a Path>,
    pub(super) source: &'a str,
    pub(super) destination: &'a str,
    pub(super) mode: ProfileMode,
    pub(super) comparison_mode: sync::ComparisonMode,
    pub(super) conflict_policy: sync::ConflictPolicy,
    pub(super) options: &'a sync::TreeReconcileOptions,
}

impl ProfileReconcilePlan<'_> {
    fn check_data_boundary(&self) -> std::io::Result<()> {
        if let Some(directory) = self.data_directory {
            super::check_profile_data_boundary(
                directory,
                Path::new(self.source),
                Path::new(self.destination),
            )?;
        }
        Ok(())
    }

    pub(super) fn reconcile(
        &self,
        scope: &sync::ScanScope,
        on_activity: &mut impl FnMut(sync::FileActivity),
        on_progress: &mut impl FnMut(sync::TreeReconcileSummary),
    ) -> std::io::Result<sync::TreeReconcileSummary> {
        // Hold the directory names stable through traversal and publication.
        // Recheck after attachment, including before every recovery scan.
        #[cfg(windows)]
        let _guarded_roots = self
            .data_directory
            .map(|directory| {
                std::io::Result::Ok((
                    crate::file_boundary::guard_directory(directory, None)?,
                    crate::file_boundary::guard_directory(Path::new(self.source), None)?,
                    crate::file_boundary::guard_directory(Path::new(self.destination), None)?,
                ))
            })
            .transpose()?;
        #[cfg(windows)]
        if let Some((src, dst)) = self.expected_volumes {
            for (root, id) in [(self.source, src), (self.destination, dst)] {
                if let Some(id) = id {
                    super::volume_binding::validate(
                        &super::volume_binding::read(Path::new(root))?,
                        Some(id),
                    )?;
                }
            }
        }
        self.check_data_boundary()?;
        sync::reconcile_changes(
            Path::new(self.source),
            Path::new(self.destination),
            self.comparison_mode,
            (self.mode == ProfileMode::TwoWay).then_some(self.conflict_policy),
            (self.options, scope),
            on_activity,
            on_progress,
        )
    }
}

pub(super) fn collect_event_burst(
    inbox: &WatchInbox,
    cancellation: &AtomicBool,
    changes: &mut Changes,
) -> notify::Result<bool> {
    let quiet_period = Duration::from_millis(100);
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        if cancellation.load(Ordering::Acquire) {
            return Ok(false);
        }
        // A busy tree may never become quiet. Reconcile after a bounded burst.
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Ok(true);
        }
        match inbox.recv_timeout(quiet_period.min(remaining)) {
            Some(WatchSignal::Changed(more)) => changes.merge(more),
            Some(WatchSignal::Error(error)) => return Err(error),
            None => return Ok(true),
        }
    }
}

fn notify_io_error(error: notify::Error) -> std::io::Error {
    std::io::Error::other(error.to_string())
}
