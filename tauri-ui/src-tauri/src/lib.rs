mod file_boundary;
pub mod history_store;
mod profile_watcher;
mod remote_access;
mod remote_accounts;
#[cfg(windows)]
mod root_claim;
mod setup_migration;
#[cfg(all(windows, target_arch = "x86_64"))]
mod software_update;
pub mod sync;
mod sync_stats;
mod tray;
#[cfg(windows)]
mod volume_binding;
mod watch_inbox;

use history_store::{
    DashboardStats, HistoryDeletePreview, HistoryDeleteResult, HistoryDeleteScope, HistoryFilters,
    HistoryPage, HistoryQueryOptions, HistoryStore,
};
use profile_watcher::run_profile_with_phases;
#[cfg(test)]
use profile_watcher::{
    ProfileReconcilePlan, collect_event_burst, restart_profile_watcher, watch_profile_roots,
};
use setup_migration::migrate_previous_tauri_setup_data;
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sync_stats::{LegacyStatsImport, SyncStatsStore};
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
#[cfg(test)]
use watch_inbox::{WatchInbox, WatchSignal};

static SETTINGS_WRITE_LOCK: Mutex<()> = Mutex::new(());
static APPLICATION_PREFERENCES_LOCK: Mutex<()> = Mutex::new(());
const PACKAGE_MODE: Option<&str> = option_env!("ONESYNC_PACKAGE_MODE");
const PORTABLE_MARKER_FILE: &str = "OneSyncPortable.flag";
const PORTABLE_MARKER_UNAVAILABLE: &str =
    "OneSync Portable cannot read OneSyncPortable.flag. Keep the marker beside the executable.";
const LEGACY_ELECTRON_DATA_DIRECTORY: &str = "onesync";
const LEGACY_TAURI_DATA_DIRECTORY: &str = "com.onesync.desktop";
const SHARED_DATA_DIRECTORY: &str = "OneSync";

fn lock_settings_for_write() -> std::sync::MutexGuard<'static, ()> {
    SETTINGS_WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn effective_launch_at_login(enabled: bool, is_portable: bool) -> bool {
    enabled && !is_portable
}

fn starts_hidden(arguments: &[String]) -> bool {
    arguments.iter().any(|argument| argument == "--hidden")
}

fn portable_directory_for(
    executable_path: &Path,
    test_portable_directory: Option<&Path>,
) -> std::io::Result<Option<PathBuf>> {
    // Compiled into the artifact; a renamed executable or a missing sidecar
    // must never let a packaged Portable process use Setup's data.
    let requires_marker = PACKAGE_MODE == Some("portable");
    if PACKAGE_MODE == Some("setup") {
        return Ok(None);
    }
    if !requires_marker && let Some(directory) = test_portable_directory {
        return Ok(Some(directory.to_path_buf()));
    }
    let Some(directory) = executable_path.parent() else {
        return if requires_marker {
            Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Portable executable must have a parent directory",
            ))
        } else {
            Ok(None)
        };
    };
    let marker = directory.join(PORTABLE_MARKER_FILE);
    if requires_marker {
        if !fs::symlink_metadata(&marker)?.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "Portable marker must be a regular file",
            ));
        }
        // A real marker is just the word "portable". Bound the read even for
        // malformed files; never fall back to the installed state.
        let mut contents = Vec::new();
        fs::File::open(&marker)?
            .take(11)
            .read_to_end(&mut contents)?;
        if !matches!(
            contents.as_slice(),
            b"portable" | b"portable\n" | b"portable\r\n"
        ) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "Portable marker is invalid",
            ));
        }
        return Ok(Some(directory.to_path_buf()));
    }
    Ok(marker.is_file().then(|| directory.to_path_buf()))
}

#[cfg(test)]
fn resolve_data_directory(
    setup_directory: &Path,
    executable_path: &Path,
    test_portable_directory: Option<&Path>,
) -> std::io::Result<PathBuf> {
    match portable_directory_for(executable_path, test_portable_directory)? {
        Some(directory) => prepare_portable_data_directory(
            &directory,
            (PACKAGE_MODE == Some("portable")).then_some(setup_directory),
        )
        .map(|prepared| prepared.path),
        None => Ok(setup_directory.to_path_buf()),
    }
}

struct PortableDataDirectory {
    path: PathBuf,
    #[cfg(windows)]
    _guard: Option<file_boundary::DirectoryGuard>,
}

fn installed_data_location(setup_directory: &Path) -> std::io::Result<PathBuf> {
    match setup_directory.canonicalize() {
        Ok(resolved) => Ok(resolved),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            // Only project the name under the real parent if the Setup leaf
            // is genuinely absent, not a broken redirect or inaccessible.
            match fs::symlink_metadata(setup_directory) {
                Err(metadata_error) if metadata_error.kind() == std::io::ErrorKind::NotFound => {}
                Err(metadata_error) => return Err(metadata_error),
                Ok(_) => return Err(error),
            }
            let (Some(parent), Some(name)) =
                (setup_directory.parent(), setup_directory.file_name())
            else {
                return Err(std::io::ErrorKind::InvalidInput.into());
            };
            Ok(parent.canonicalize()?.join(name))
        }
        Err(error) => Err(error),
    }
}

fn prepare_portable_data_directory(
    portable_directory: &Path,
    setup_directory: Option<&Path>,
) -> std::io::Result<PortableDataDirectory> {
    if !portable_directory.is_absolute() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Portable executable directory must be absolute",
        ));
    }
    let data_directory = portable_directory.join("OneSyncData");
    // The temporary guard stabilizes the parent across the native-data overlap
    // check and the no-follow open/create of OneSyncData. Guard only packaged
    // Portable; raw/debug builds retain their existing fixture behavior.
    #[cfg(windows)]
    let _parent_guard = setup_directory
        .map(|_| file_boundary::guard_directory(portable_directory, None))
        .transpose()?;
    if let Some(setup_directory) = setup_directory {
        let prospective = portable_directory.canonicalize()?.join("OneSyncData");
        if paths_overlap(&prospective, &installed_data_location(setup_directory)?) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Portable and Setup cannot share or contain each other's data directory",
            ));
        }
    }
    #[cfg(windows)]
    let guard = if setup_directory.is_some() {
        // Pin only this Portable path chain; otherwise entry or ancestor
        // redirection could invalidate the startup decision after the probe.
        Some(file_boundary::guard_directory(
            &data_directory,
            Some(portable_directory),
        )?)
    } else {
        fs::create_dir_all(&data_directory)?;
        None
    };
    #[cfg(not(windows))]
    fs::create_dir_all(&data_directory)?;
    let probe_path =
        data_directory.join(format!(".onesync-write-test-{}.tmp", uuid::Uuid::new_v4()));
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe_path)?;
    fs::remove_file(probe_path)?;
    Ok(PortableDataDirectory {
        path: data_directory,
        #[cfg(windows)]
        _guard: guard,
    })
}

fn setup_data_directory(config_base_directory: &Path) -> PathBuf {
    // Electron userData is keyed by the product name, while Tauri defaults to its bundle identifier.
    config_base_directory.join(SHARED_DATA_DIRECTORY)
}

fn detect_legacy_settings_path(
    current_data_directory: &Path,
    legacy_data_directories: &[PathBuf],
    is_portable: bool,
) -> Option<PathBuf> {
    if is_portable || settings_file_path_for_dir(current_data_directory).is_file() {
        return None;
    }
    legacy_data_directories
        .iter()
        .filter(|directory| !same_directory(directory, current_data_directory))
        .map(|directory| settings_file_path_for_dir(directory))
        .find(|legacy_settings| legacy_settings.is_file())
}

fn same_directory(first: &Path, second: &Path) -> bool {
    match (first.canonicalize(), second.canonicalize()) {
        (Ok(first), Ok(second)) => first == second,
        _ if cfg!(windows) => first
            .to_string_lossy()
            .eq_ignore_ascii_case(&second.to_string_lossy()),
        _ => first == second,
    }
}

fn application_data_directory(
    app: &tauri::AppHandle,
) -> Result<(PathBuf, bool, Option<PathBuf>), String> {
    let executable = std::env::current_exe().map_err(|_| "app_data_unavailable".to_string())?;
    #[cfg(debug_assertions)]
    let test_portable_directory =
        std::env::var_os("ONESYNC_TEST_PORTABLE_EXECUTABLE_DIR").map(PathBuf::from);
    #[cfg(not(debug_assertions))]
    let test_portable_directory: Option<PathBuf> = None;
    let portable_directory =
        portable_directory_for(&executable, test_portable_directory.as_deref())
            .map_err(|_| "portable_marker_unavailable".to_string())?;
    if let Some(directory) = portable_directory {
        let setup_directory = if PACKAGE_MODE == Some("portable") {
            Some(setup_data_directory(
                &app.path()
                    .config_dir()
                    .map_err(|_| "portable_data_unavailable".to_string())?,
            ))
        } else {
            None
        };
        let prepared = prepare_portable_data_directory(&directory, setup_directory.as_deref())
            .map_err(|error| {
                log::warn!("Unable to prepare isolated Portable data: {error}");
                "portable_data_unavailable".to_string()
            })?;
        let data_directory = prepared.path.clone();
        // Retain the Portable guard until app shutdown, including while its
        // watchers, settings and History still use the sidecar.
        app.manage(prepared);
        return Ok((data_directory, true, None));
    }

    let config_base_directory = app
        .path()
        .config_dir()
        .map_err(|_| "app_data_unavailable".to_string())?;
    let previous_tauri_directory = app
        .path()
        .app_data_dir()
        .map_err(|_| "app_data_unavailable".to_string())?;
    let setup_directory = setup_data_directory(&config_base_directory);
    fs::create_dir_all(&setup_directory).map_err(|_| "app_data_unavailable".to_string())?;
    Ok((setup_directory, false, Some(previous_tauri_directory)))
}

#[cfg(desktop)]
fn set_os_autostart(app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;

    let manager = app.autolaunch();
    let result = if enabled {
        manager.enable()
    } else {
        manager.disable()
    };
    result.map_err(|_| "autostart_update_failed".to_string())
}

#[cfg(not(desktop))]
fn set_os_autostart(_: &tauri::AppHandle, _: bool) -> Result<(), String> {
    Ok(())
}

#[derive(Clone)]
struct ApplicationDataDirectory(PathBuf);

#[derive(Clone)]
struct PreviousTauriDataDirectory(Option<PathBuf>);

#[derive(Clone, Copy)]
struct PortableInstall(bool);

#[derive(Default)]
struct ShutdownState {
    started: AtomicBool,
    completed: AtomicBool,
}

#[derive(Default)]
struct LifecyclePreferences {
    start_in_tray: AtomicBool,
}

#[derive(Default)]
struct StartupSettingsWarning(Mutex<Option<String>>);

impl StartupSettingsWarning {
    fn set(&self, backup_path: Option<String>) {
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = backup_path;
    }

    fn get(&self) -> Option<String> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum SyncProgressPhase {
    Started,
    Scanning,
    Copying,
    Watching,
    Completed,
    Cancelled,
    Failed,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct SyncProgressEvent {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error_code: Option<String>,
    profile_id: String,
    run_id: String,
    scan_id: u64,
    phase: SyncProgressPhase,
    scanned: usize,
    processed: usize,
    total: usize,
    copied: usize,
    unchanged: usize,
    timestamp_updated: usize,
    skipped: usize,
    filtered: usize,
    oversized: usize,
    errors: usize,
    bytes_copied: u64,
    watchers_degraded: usize,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct SyncCopyEvent {
    profile_id: String,
    message_key: String,
    detail: String,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct SyncHistoryErrorEvent {
    code: String,
}

fn emit_sync_history_error(app_handle: &tauri::AppHandle) {
    if let Err(error) = app_handle.emit(
        "sync-history-error",
        SyncHistoryErrorEvent {
            code: "historyWriteFailed".to_string(),
        },
    ) {
        log::error!("Unable to publish OneSync History write error: {error}");
    }
}

fn is_sync_result(message_key: &str) -> bool {
    matches!(message_key, "copiedFile" | "savedConflict")
}

#[derive(Clone, Debug, Default, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct BulkSyncResult {
    profile_id: String,
    started: Option<bool>,
    stopped: Option<bool>,
    error: Option<String>,
}

fn run_bulk_start<F>(profile_ids: &[String], mut start: F) -> Vec<BulkSyncResult>
where
    F: FnMut(&str) -> Result<(), String>,
{
    profile_ids
        .iter()
        .map(|profile_id| match start(profile_id) {
            Ok(()) => BulkSyncResult {
                profile_id: profile_id.clone(),
                started: Some(true),
                ..BulkSyncResult::default()
            },
            Err(error) => BulkSyncResult {
                profile_id: profile_id.clone(),
                error: Some(error),
                ..BulkSyncResult::default()
            },
        })
        .collect()
}

#[cfg(desktop)]
fn refresh_tray(app: &tauri::AppHandle, sync_runs: &SyncRunRegistry) {
    let directory = app.state::<ApplicationDataDirectory>().0.clone();
    let language = read_settings_from_dir(&directory).language;
    let remote_access_enabled = app
        .state::<remote_access::RemoteAccessManager>()
        .snapshot()
        .is_enabled();
    if let Err(error) = tray::refresh(
        app,
        language.as_deref(),
        sync_runs.running_count(),
        remote_access_enabled,
    ) {
        log::error!("Unable to update OneSync tray menu: {error}");
    }
}

#[cfg(not(desktop))]
fn refresh_tray(_: &tauri::AppHandle, _: &SyncRunRegistry) {}

#[derive(Clone, Default)]
struct SyncRunRegistry {
    active: Arc<Mutex<HashMap<String, ActiveSyncRun>>>,
    drained: Arc<Condvar>,
    #[cfg(all(windows, target_arch = "x86_64"))]
    update_reserved: Arc<AtomicBool>,
}

#[derive(Clone)]
struct ActiveSyncRun {
    #[cfg(windows)]
    _claims: Option<Arc<[root_claim::RootClaim; 2]>>,
    cancellation: Arc<AtomicBool>,
    progress: SyncProgressEvent,
    #[cfg(all(windows, target_arch = "x86_64"))]
    reconciling: bool,
    last_published_at: Instant,
    last_published_phase: SyncProgressPhase,
    last_published_scan_id: u64,
    last_published_watchers_degraded: usize,
}

#[cfg(all(windows, target_arch = "x86_64"))]
struct UpdateReservation<'a>(&'a SyncRunRegistry);

#[cfg(all(windows, target_arch = "x86_64"))]
impl Drop for UpdateReservation<'_> {
    fn drop(&mut self) {
        let active = self
            .0
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        self.0.update_reserved.store(false, Ordering::Release);
        drop(active);
        self.0.drained.notify_all();
    }
}

impl SyncRunRegistry {
    #[cfg(all(windows, target_arch = "x86_64"))]
    fn reserve_update(&self) -> Option<UpdateReservation<'_>> {
        let active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if active.values().any(|run| {
            run.reconciling
                || run.progress.phase != SyncProgressPhase::Watching
                || run.cancellation.load(Ordering::Acquire)
        }) || self.update_reserved.swap(true, Ordering::AcqRel)
        {
            return None;
        }
        Some(UpdateReservation(self))
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    fn begin_watch_work(&self, profile_id: &str, cancellation: &Arc<AtomicBool>) -> bool {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        loop {
            let Some(run) = active.get_mut(profile_id) else {
                return false;
            };
            if !Arc::ptr_eq(&run.cancellation, cancellation) || cancellation.load(Ordering::Acquire)
            {
                return false;
            }
            // Claim work under the same lock as the installer. The last UI event can still
            // say Watching while a filesystem change is about to start a reconciliation.
            if !self.update_reserved.load(Ordering::Acquire) {
                run.reconciling = true;
                return true;
            }
            active = self
                .drained
                .wait(active)
                .unwrap_or_else(|error| error.into_inner());
        }
    }
    #[cfg(test)]
    fn begin(&self, profile_id: &str) -> Result<Arc<AtomicBool>, ()> {
        self.begin_with_claims(
            profile_id,
            #[cfg(windows)]
            None,
        )
    }

    fn begin_with_claims(
        &self,
        profile_id: &str,
        #[cfg(windows)] claims: Option<Arc<[root_claim::RootClaim; 2]>>,
    ) -> Result<Arc<AtomicBool>, ()> {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        #[cfg(all(windows, target_arch = "x86_64"))]
        if self.update_reserved.load(Ordering::Acquire) {
            return Err(());
        }
        if active.contains_key(profile_id) {
            return Err(());
        }
        let cancellation = Arc::new(AtomicBool::new(false));
        active.insert(
            profile_id.to_string(),
            ActiveSyncRun {
                #[cfg(windows)]
                _claims: claims,
                cancellation: Arc::clone(&cancellation),
                #[cfg(all(windows, target_arch = "x86_64"))]
                reconciling: true,
                progress: SyncProgressEvent {
                    error_code: None,
                    profile_id: profile_id.to_string(),
                    run_id: uuid::Uuid::new_v4().to_string(),
                    scan_id: 0,
                    phase: SyncProgressPhase::Started,
                    scanned: 0,
                    processed: 0,
                    total: 0,
                    copied: 0,
                    unchanged: 0,
                    timestamp_updated: 0,
                    skipped: 0,
                    filtered: 0,
                    oversized: 0,
                    errors: 0,
                    bytes_copied: 0,
                    watchers_degraded: 0,
                },
                last_published_at: Instant::now(),
                last_published_phase: SyncProgressPhase::Started,
                last_published_scan_id: 0,
                last_published_watchers_degraded: 0,
            },
        );
        Ok(cancellation)
    }

    fn progress_for(&self, profile_id: &str) -> Option<SyncProgressEvent> {
        self.active
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(profile_id)
            .map(|run| run.progress.clone())
    }

    fn progress_snapshot(&self) -> Vec<SyncProgressEvent> {
        let mut progress = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .values()
            .map(|run| run.progress.clone())
            .collect::<Vec<_>>();
        progress.sort_by(|left, right| left.profile_id.cmp(&right.profile_id));
        progress
    }

    fn active_profile_ids(&self) -> Vec<String> {
        let mut profile_ids = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        profile_ids.sort();
        profile_ids
    }

    fn update_progress(&self, event: SyncProgressEvent) -> bool {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let Some(run) = active.get_mut(&event.profile_id) else {
            return false;
        };
        if run.progress.run_id != event.run_id || event.scan_id < run.progress.scan_id {
            return false;
        }
        let counters_regressed = event.scanned < run.progress.scanned
            || event.processed < run.progress.processed
            || event.total < run.progress.total
            || event.copied < run.progress.copied
            || event.unchanged < run.progress.unchanged
            || event.timestamp_updated < run.progress.timestamp_updated
            || event.skipped < run.progress.skipped
            || event.filtered < run.progress.filtered
            || event.oversized < run.progress.oversized
            || event.errors < run.progress.errors
            || event.bytes_copied < run.progress.bytes_copied;
        if counters_regressed && event.scan_id == run.progress.scan_id {
            return false;
        }
        #[cfg(all(windows, target_arch = "x86_64"))]
        if event.phase == SyncProgressPhase::Watching {
            run.reconciling = false;
        }
        run.progress = event;
        true
    }

    fn should_publish_progress(&self, event: &SyncProgressEvent) -> bool {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let Some(run) = active.get_mut(&event.profile_id) else {
            return false;
        };
        if run.progress.run_id != event.run_id || run.progress != *event {
            return false;
        }
        let terminal = matches!(
            event.phase,
            SyncProgressPhase::Started
                | SyncProgressPhase::Completed
                | SyncProgressPhase::Cancelled
                | SyncProgressPhase::Failed
        );
        let state_changed = event.phase != run.last_published_phase
            || event.scan_id != run.last_published_scan_id
            || event.watchers_degraded != run.last_published_watchers_degraded;
        if !terminal
            && !state_changed
            && run.last_published_at.elapsed() < Duration::from_millis(250)
        {
            return false;
        }
        run.last_published_at = Instant::now();
        run.last_published_phase = event.phase;
        run.last_published_scan_id = event.scan_id;
        run.last_published_watchers_degraded = event.watchers_degraded;
        true
    }

    fn cancel_and_wait(&self, profile_id: &str) -> bool {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let Some(cancellation) = active
            .get(profile_id)
            .map(|run| Arc::clone(&run.cancellation))
        else {
            return false;
        };
        cancellation.store(true, Ordering::Release);
        self.drained.notify_all();

        while active
            .get(profile_id)
            .is_some_and(|run| Arc::ptr_eq(&run.cancellation, &cancellation))
        {
            active = self
                .drained
                .wait(active)
                .unwrap_or_else(|error| error.into_inner());
        }
        true
    }

    fn finish(&self, profile_id: &str, finished: &Arc<AtomicBool>) {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let removed = if active
            .get(profile_id)
            .is_some_and(|current| Arc::ptr_eq(&current.cancellation, finished))
        {
            active.remove(profile_id);
            true
        } else {
            false
        };
        drop(active);
        if removed {
            self.drained.notify_all();
        }
    }

    fn cancel_all_and_wait(&self) {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        while !active.is_empty() {
            for run in active.values() {
                run.cancellation.store(true, Ordering::Release);
            }
            self.drained.notify_all();
            active = self
                .drained
                .wait(active)
                .unwrap_or_else(|error| error.into_inner());
        }
    }

    fn active_token(&self, profile_id: &str) -> Option<Arc<AtomicBool>> {
        self.active
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(profile_id)
            .map(|run| Arc::clone(&run.cancellation))
    }

    fn is_running(&self, profile_id: &str) -> bool {
        self.active_token(profile_id).is_some()
    }

    fn running_count(&self) -> usize {
        self.active
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .len()
    }
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyProfile {
    #[cfg(windows)]
    source_volume_id: Option<String>,
    #[cfg(windows)]
    destination_volume_id: Option<String>,
    id: Option<String>,
    name: Option<String>,
    source: Option<String>,
    destination: Option<String>,
    mode: Option<String>,
    status: Option<String>,
    include_subfolders: Option<bool>,
    exclusions: Option<String>,
    include_patterns: Option<String>,
    #[serde(rename = "maxFileSizeMB")]
    max_file_size_mb: Option<f64>,
    include_hidden: Option<bool>,
    conflict_policy: Option<String>,
    compare_mode: Option<String>,
    auto_start: Option<bool>,
    max_concurrent_files: Option<usize>,
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacySettingsFile {
    theme: Option<String>,
    language: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_bool")]
    notifications_enabled: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_optional_string")]
    format_locale: Option<String>,
    last_sync_run_id: Option<String>,
    imported: Option<String>,
    launch_at_login: Option<bool>,
    start_in_tray: Option<bool>,
    remote_access_enabled: Option<bool>,
    syncs: Option<Vec<LegacyProfile>>,
}

fn deserialize_optional_bool<'de, D>(deserializer: D) -> Result<Option<bool>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = <serde_json::Value as serde::Deserialize>::deserialize(deserializer)?;
    Ok(value.as_bool())
}

fn deserialize_optional_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = <serde_json::Value as serde::Deserialize>::deserialize(deserializer)?;
    Ok(value.as_str().map(str::to_string))
}

fn default_settings_snapshot() -> SettingsSnapshot {
    SettingsSnapshot {
        theme: "system".to_string(),
        language: None,
        last_sync_run_id: None,
        imported: None,
        launch_at_login: false,
        start_in_tray: false,
        remote_access_enabled: false,
        notifications_enabled: false,
        format_locale: None,
        recovery_backup: None,
    }
}

fn settings_file_path_for_dir(directory: &Path) -> PathBuf {
    directory.join("settings.json")
}

fn normalize_theme(value: Option<&str>) -> String {
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        Some("dark") => "dark".to_string(),
        Some("light") => "light".to_string(),
        _ => "system".to_string(),
    }
}

fn normalize_language(value: Option<&str>) -> Option<String> {
    let normalized = value.map(str::trim).filter(|value| !value.is_empty());
    normalized.map(str::to_string)
}

fn normalize_format_locale(value: Option<&str>) -> Option<String> {
    let value = value?.trim();
    if value.is_empty() || value.eq_ignore_ascii_case("system") || !is_valid_format_locale(value) {
        None
    } else {
        Some(value.to_string())
    }
}

fn is_valid_format_locale(value: &str) -> bool {
    // ICU accepts some non-Intl spellings (e.g. underscores). Require
    // ASCII hyphenated input before parsing the Unicode locale grammar.
    !value.is_empty()
        && value.len() <= 255
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && icu_locale_core::Locale::try_from_str(value).is_ok()
}

fn validate_format_locale(value: Option<&str>) -> std::io::Result<Option<String>> {
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        None => Ok(None),
        Some(value) if value.eq_ignore_ascii_case("system") => Ok(None),
        Some(value) if is_valid_format_locale(value) => Ok(Some(value.to_string())),
        Some(_) => Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "invalid format locale",
        )),
    }
}

fn normalize_profile_mode(value: Option<&str>) -> ProfileMode {
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        Some("two-way") => ProfileMode::TwoWay,
        _ => ProfileMode::OneWay,
    }
}

fn normalize_profile_status(value: Option<&str>) -> ProfileStatus {
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        Some("error") => ProfileStatus::Error,
        _ => ProfileStatus::Idle,
    }
}

fn profile_status_for_runtime(stored_status: ProfileStatus, is_running: bool) -> ProfileStatus {
    if is_running {
        ProfileStatus::Running
    } else if stored_status == ProfileStatus::Running {
        ProfileStatus::Idle
    } else {
        stored_status
    }
}

fn read_settings_from_dir(directory: &Path) -> SettingsSnapshot {
    let path = settings_file_path_for_dir(directory);
    let Ok(contents) = fs::read_to_string(path) else {
        return default_settings_snapshot();
    };

    let Ok(parsed) = serde_json::from_str::<LegacySettingsFile>(&contents) else {
        return default_settings_snapshot();
    };

    settings_snapshot(&parsed)
}

fn read_settings_snapshot_from_dir(directory: &Path) -> std::io::Result<SettingsSnapshot> {
    read_checked_settings(directory).map(|parsed| settings_snapshot(&parsed))
}

fn read_checked_settings(directory: &Path) -> std::io::Result<LegacySettingsFile> {
    let settings_value = read_settings_document(directory)?;
    if settings_value
        .get("syncs")
        .is_some_and(|profiles| !profiles.is_array())
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "profile list must be an array",
        ));
    }
    let parsed = serde_json::from_value::<LegacySettingsFile>(settings_value)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    validate_legacy_settings(&parsed)?;
    Ok(parsed)
}

fn validate_startup_settings(directory: &Path) -> std::io::Result<(SettingsSnapshot, Vec<String>)> {
    let parsed = read_checked_settings(directory)?;
    let settings = settings_snapshot(&parsed);
    let profiles = parsed
        .syncs
        .unwrap_or_default()
        .into_iter()
        .filter_map(profile_summary_from_legacy)
        .collect::<Vec<_>>();
    Ok((settings, auto_start_profile_ids(&profiles)))
}

fn backup_corrupt_settings_file(directory: &Path) -> std::io::Result<PathBuf> {
    let settings_path = settings_file_path_for_dir(directory);
    let timestamp_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let backup_path = directory.join(format!(
        "settings.json.corrupt-{timestamp_ms}-{}.bak",
        uuid::Uuid::new_v4()
    ));
    fs::rename(settings_path, &backup_path)?;
    Ok(backup_path)
}

fn load_startup_settings_from_dir(
    directory: &Path,
) -> (SettingsSnapshot, bool, Option<String>, Vec<String>) {
    match validate_startup_settings(directory) {
        Ok((settings, ids)) => (settings, true, None, ids),
        Err(error) if error.kind() == std::io::ErrorKind::InvalidData => {
            match backup_corrupt_settings_file(directory) {
                Ok(backup_path) => {
                    let backup = backup_path.to_string_lossy().into_owned();
                    log::error!("Corrupt OneSync settings were preserved at {backup}: {error}");
                    (default_settings_snapshot(), true, Some(backup), vec![])
                }
                Err(backup_error) => {
                    log::error!("Unable to back up corrupt OneSync settings: {backup_error}");
                    (default_settings_snapshot(), false, None, vec![])
                }
            }
        }
        Err(error) => {
            log::error!("Unable to load saved settings during startup: {error}");
            (default_settings_snapshot(), false, None, vec![])
        }
    }
}

fn read_profiles_checked_from_dir(directory: &Path) -> std::io::Result<Vec<ProfileSummary>> {
    let parsed = read_checked_settings(directory)?;
    parsed
        .syncs
        .unwrap_or_default()
        .into_iter()
        .map(|profile| {
            profile_summary_from_legacy(profile).ok_or_else(|| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "profile identifier is missing",
                )
            })
        })
        .collect()
}

fn settings_read_error_code(error: &std::io::Error) -> String {
    log::error!("Unable to read OneSync settings: {error}");
    match error.kind() {
        std::io::ErrorKind::InvalidData => "settings_invalid".to_string(),
        _ => "settings_read_failed".to_string(),
    }
}

fn settings_snapshot(parsed: &LegacySettingsFile) -> SettingsSnapshot {
    SettingsSnapshot {
        theme: normalize_theme(parsed.theme.as_deref()),
        language: normalize_language(parsed.language.as_deref()),
        last_sync_run_id: parsed
            .last_sync_run_id
            .clone()
            .filter(|value| !value.trim().is_empty()),
        imported: parsed
            .imported
            .clone()
            .filter(|value| !value.trim().is_empty()),
        launch_at_login: parsed.launch_at_login == Some(true),
        start_in_tray: parsed.start_in_tray == Some(true),
        remote_access_enabled: parsed.remote_access_enabled == Some(true),
        notifications_enabled: parsed.notifications_enabled == Some(true),
        format_locale: normalize_format_locale(parsed.format_locale.as_deref()),
        recovery_backup: None,
    }
}

fn update_user_preferences_in_dir(
    directory: &Path,
    notifications_enabled: bool,
    format_locale: Option<&str>,
) -> std::io::Result<SettingsSnapshot> {
    let _settings_write_guard = lock_settings_for_write();
    let format_locale = validate_format_locale(format_locale)?;
    let mut settings_value = read_settings_document(directory)?;
    let Some(settings_object) = settings_value.as_object_mut() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "settings must be a JSON object",
        ));
    };
    settings_object.insert(
        "notificationsEnabled".to_string(),
        serde_json::Value::Bool(notifications_enabled),
    );
    settings_object.insert(
        "formatLocale".to_string(),
        format_locale.map_or(serde_json::Value::Null, serde_json::Value::String),
    );

    let parsed = serde_json::from_value::<LegacySettingsFile>(settings_value.clone())
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let updated_settings = settings_snapshot(&parsed);
    write_settings_document(directory, &settings_value)?;
    Ok(updated_settings)
}

fn update_application_preferences_in_dir(
    directory: &Path,
    launch_at_login: bool,
    start_in_tray: bool,
) -> std::io::Result<SettingsSnapshot> {
    let _settings_write_guard = lock_settings_for_write();
    let mut settings_value = read_settings_document(directory)?;
    let Some(settings_object) = settings_value.as_object_mut() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "settings must be a JSON object",
        ));
    };
    settings_object.insert(
        "launchAtLogin".to_string(),
        serde_json::Value::Bool(launch_at_login),
    );
    settings_object.insert(
        "startInTray".to_string(),
        serde_json::Value::Bool(start_in_tray),
    );

    let parsed = serde_json::from_value::<LegacySettingsFile>(settings_value.clone())
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let updated_settings = settings_snapshot(&parsed);
    write_settings_document(directory, &settings_value)?;
    Ok(updated_settings)
}

fn update_remote_access_preference_in_dir(
    directory: &Path,
    enabled: bool,
) -> std::io::Result<SettingsSnapshot> {
    let _settings_write_guard = lock_settings_for_write();
    let mut settings_value = read_settings_document(directory)?;
    let Some(settings_object) = settings_value.as_object_mut() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "settings must be a JSON object",
        ));
    };
    settings_object.insert(
        "remoteAccessEnabled".to_string(),
        serde_json::Value::Bool(enabled),
    );
    let parsed = serde_json::from_value::<LegacySettingsFile>(settings_value.clone())
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let updated_settings = settings_snapshot(&parsed);
    write_settings_document(directory, &settings_value)?;
    Ok(updated_settings)
}

fn update_application_preferences_transaction<A, L>(
    directory: &Path,
    launch_at_login: bool,
    start_in_tray: bool,
    is_portable: bool,
    apply_autostart: A,
    apply_start_in_tray: L,
) -> Result<SettingsSnapshot, String>
where
    A: Fn(bool) -> Result<(), String>,
    L: Fn(bool),
{
    let _application_preferences_guard = APPLICATION_PREFERENCES_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let previous = read_settings_snapshot_from_dir(directory)
        .map_err(|error| settings_read_error_code(&error))?;
    let launch_at_login = effective_launch_at_login(launch_at_login, is_portable);
    // The Run value belongs to Setup. Disabling it is not a no-op for Portable.
    if !is_portable {
        apply_autostart(launch_at_login)?;
    }

    let updated_settings =
        match update_application_preferences_in_dir(directory, launch_at_login, start_in_tray) {
            Ok(settings) => settings,
            Err(error) => {
                if !is_portable {
                    let _ = apply_autostart(previous.launch_at_login);
                }
                log::error!("Unable to persist OneSync application preferences: {error}");
                return Err(match error.kind() {
                    std::io::ErrorKind::InvalidData => "settings_invalid".to_string(),
                    _ => "settings_update_failed".to_string(),
                });
            }
        };

    apply_start_in_tray(updated_settings.start_in_tray);
    Ok(updated_settings)
}

// An imported preference is not local consent to start a network service.
fn importable_settings_bytes(bytes: &[u8]) -> std::io::Result<std::borrow::Cow<'_, [u8]>> {
    let mut value: serde_json::Value = serde_json::from_slice(bytes)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    if !value.is_object() || value.get("syncs").is_some_and(|v| !v.is_array()) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "invalid settings document",
        ));
    }
    if value.get("remoteAccessEnabled") == Some(&serde_json::Value::Bool(true)) {
        value["remoteAccessEnabled"] = serde_json::Value::Bool(false);
        return serde_json::to_vec(&value)
            .map(std::borrow::Cow::Owned)
            .map_err(std::io::Error::other);
    }
    Ok(std::borrow::Cow::Borrowed(bytes))
}

fn import_legacy_settings_file(
    source_file: &Path,
    destination_directory: &Path,
) -> std::io::Result<SettingsSnapshot> {
    let _settings_write_guard = lock_settings_for_write();
    let bytes = fs::read(source_file)?;
    // Validate the original input first, including serde's duplicate-field checks.
    let mut settings = serde_json::from_slice::<LegacySettingsFile>(&bytes)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    validate_legacy_settings(&settings)?;
    let sanitized = importable_settings_bytes(&bytes)?;
    // Older releases published the exact original, including this preference.
    // Treat an exact match as a retry, not new consent and not a settings edit.
    let alternate = (sanitized.as_ref() != bytes).then_some(bytes.as_slice());
    let matched_original = publish_imported_settings(&sanitized, destination_directory, alternate)?;
    if !matched_original {
        settings.remote_access_enabled = Some(false);
    }
    Ok(settings_snapshot(&settings))
}

// Caller holds SETTINGS_WRITE_LOCK and has validated both accepted byte forms.
// Returns true only if the existing file exactly matches the optional original.
fn publish_imported_settings(
    bytes: &[u8],
    destination_directory: &Path,
    accepted_original: Option<&[u8]>,
) -> std::io::Result<bool> {
    let target = settings_file_path_for_dir(destination_directory);
    let check_existing = |existing: &[u8]| {
        if existing == bytes {
            Ok(false)
        } else if accepted_original == Some(existing) {
            Ok(true)
        } else {
            Err(std::io::Error::new(
                std::io::ErrorKind::AlreadyExists,
                "Tauri settings already exist",
            ))
        }
    };
    match fs::read(&target) {
        Ok(existing) => return check_existing(&existing),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }

    fs::create_dir_all(destination_directory)?;
    let temporary_path = destination_directory.join(format!(
        ".settings.json.import-{}.tmp",
        uuid::Uuid::new_v4()
    ));
    let temporary = StagedDataFile::write(&temporary_path, bytes)?;

    match publish_new_settings_file(&temporary_path, &target) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            return check_existing(&fs::read(&target)?);
        }
        Err(error) => return Err(error),
    }
    drop(temporary);
    Ok(false)
}

#[cfg(not(windows))]
fn publish_new_settings_file(staged: &Path, target: &Path) -> std::io::Result<()> {
    fs::hard_link(staged, target)
}

#[cfg(windows)]
fn publish_new_settings_file(staged: &Path, target: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_WRITE_THROUGH, MoveFileExW};

    // The staged file lives in the destination directory. Canonicalize the
    // directory for Windows long-path handling without resolving the new leaf.
    let parent = staged
        .parent()
        .filter(|parent| Some(*parent) == target.parent())
        .ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "settings must be staged beside the target",
            )
        })?;
    let parent = fs::canonicalize(parent)?;
    let encode = |path: &Path| -> std::io::Result<Vec<u16>> {
        let name = path.file_name().ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "missing settings filename",
            )
        })?;
        let mut wide: Vec<_> = parent.join(name).as_os_str().encode_wide().collect();
        if wide.contains(&0) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "invalid settings filename",
            ));
        }
        wide.push(0);
        Ok(wide)
    };
    let staged = encode(staged)?;
    let target = encode(target)?;
    // SAFETY: both arguments are live, NUL-terminated UTF-16 buffers.
    // No REPLACE_EXISTING or COPY_ALLOWED: never overwrite a concurrent
    // publication or fall back to a non-atomic cross-volume copy.
    if unsafe { MoveFileExW(staged.as_ptr(), target.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

fn update_language_in_dir(directory: &Path, language: &str) -> std::io::Result<SettingsSnapshot> {
    let _settings_write_guard = lock_settings_for_write();
    if !matches!(language, "en" | "vi") {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "unsupported language preference",
        ));
    }

    let mut settings_value = read_settings_document(directory)?;
    let Some(settings_object) = settings_value.as_object_mut() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "settings must be a JSON object",
        ));
    };
    settings_object.insert(
        "language".to_string(),
        serde_json::Value::String(language.to_string()),
    );

    let parsed = serde_json::from_value::<LegacySettingsFile>(settings_value.clone())
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let updated_settings = settings_snapshot(&parsed);
    write_settings_document(directory, &settings_value)?;
    Ok(updated_settings)
}

fn update_theme_in_dir(directory: &Path, theme: &str) -> std::io::Result<SettingsSnapshot> {
    let _settings_write_guard = lock_settings_for_write();
    if !matches!(theme, "system" | "light" | "dark") {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "unsupported theme preference",
        ));
    }

    let mut settings_value = read_settings_document(directory)?;
    let Some(settings_object) = settings_value.as_object_mut() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "settings must be a JSON object",
        ));
    };
    settings_object.insert(
        "theme".to_string(),
        serde_json::Value::String(theme.to_string()),
    );

    let parsed = serde_json::from_value::<LegacySettingsFile>(settings_value.clone())
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let updated_settings = settings_snapshot(&parsed);
    write_settings_document(directory, &settings_value)?;
    Ok(updated_settings)
}

fn read_settings_document(directory: &Path) -> std::io::Result<serde_json::Value> {
    let path = settings_file_path_for_dir(directory);
    let value = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice::<serde_json::Value>(&bytes)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => serde_json::json!({}),
        Err(error) => return Err(error),
    };
    if !value.is_object() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "settings must be a JSON object",
        ));
    }
    Ok(value)
}

fn write_settings_document(directory: &Path, settings: &serde_json::Value) -> std::io::Result<()> {
    fs::create_dir_all(directory)?;
    let serialized = serde_json::to_vec(settings)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let temporary_path = directory.join(format!(
        ".settings.json.update-{}.tmp",
        uuid::Uuid::new_v4()
    ));
    let temporary = StagedDataFile::write(&temporary_path, &serialized)?;

    fs::rename(&temporary_path, settings_file_path_for_dir(directory))?;
    drop(temporary);
    Ok(())
}

fn canonical_profile_directory(path: &Path) -> std::io::Result<PathBuf> {
    let directory = fs::canonicalize(path)?;
    if fs::metadata(&directory)?.is_dir() {
        Ok(directory)
    } else {
        Err(std::io::ErrorKind::NotADirectory.into())
    }
}

fn profile_path_resolution_error(error: std::io::Error) -> std::io::Error {
    match error.kind() {
        std::io::ErrorKind::InvalidInput | std::io::ErrorKind::NotConnected => error,
        _ => std::io::Error::new(std::io::ErrorKind::NotConnected, error),
    }
}

fn resolve_profile_path(path: &str) -> std::io::Result<PathBuf> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "profile paths must be absolute",
        ));
    }
    match canonical_profile_directory(path) {
        Ok(resolved) => return Ok(resolved),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    if path
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "profile paths cannot contain unresolved parent segments",
        ));
    }

    let mut candidate = path.to_path_buf();
    let mut missing = Vec::new();
    loop {
        match canonical_profile_directory(&candidate) {
            Ok(mut resolved) => {
                for component in missing.iter().rev() {
                    resolved.push(component);
                }
                return Ok(resolved);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let Some(name) = candidate.file_name() else {
                    // The volume/share itself couldn't be resolved. A raw spelling
                    // isn't evidence that this root is disjoint from another one.
                    return Err(std::io::Error::new(std::io::ErrorKind::NotConnected, error));
                };
                missing.push(name.to_os_string());
                if !candidate.pop() {
                    return Err(std::io::Error::new(std::io::ErrorKind::NotConnected, error));
                }
            }
            Err(error) => return Err(error),
        }
    }
}

fn path_key(path: &Path) -> String {
    let path = path.components().collect::<PathBuf>();
    let key = path
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    if let Some(unc) = key.strip_prefix("\\\\?\\unc\\") {
        return format!("\\\\{unc}");
    }
    if let Some(disk) = key
        .strip_prefix("\\\\?\\")
        .filter(|suffix| suffix.as_bytes().get(1) == Some(&b':'))
    {
        return disk.to_string();
    }
    key
}

fn paths_overlap(first: &Path, second: &Path) -> bool {
    let first = path_key(first);
    let second = path_key(second);
    first == second
        || first
            .strip_prefix(&second)
            .is_some_and(|suffix| suffix.starts_with('\\'))
        || second
            .strip_prefix(&first)
            .is_some_and(|suffix| suffix.starts_with('\\'))
}

const MAX_PROFILE_NAME_UTF16_UNITS: usize = 80;
const MAX_PROFILE_PATH_UTF16_UNITS: usize = 32_767;
const MAX_PROFILE_PATTERN_CHARS: usize = 4_096;

fn profile_value(draft: ProfileDraft, id: &str) -> std::io::Result<serde_json::Value> {
    let profile = profile_value_for_save(draft, id)?;
    validate_profile_root_configuration(&profile)?;
    Ok(profile)
}

fn profile_value_for_save(draft: ProfileDraft, id: &str) -> std::io::Result<serde_json::Value> {
    let name = draft.name.trim();
    if name.is_empty()
        || name.encode_utf16().count() > MAX_PROFILE_NAME_UTF16_UNITS
        || name.chars().any(char::is_control)
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "profile name is invalid",
        ));
    }
    if draft.source.trim().is_empty()
        || draft.destination.trim().is_empty()
        || [draft.source.as_str(), draft.destination.as_str()]
            .into_iter()
            .any(|path| {
                path.encode_utf16().count() > MAX_PROFILE_PATH_UTF16_UNITS
                    || path.chars().any(char::is_control)
            })
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "profile folder paths are invalid",
        ));
    }
    if [&draft.exclusions, &draft.include_patterns]
        .into_iter()
        .any(|value| {
            value.encode_utf16().count() > MAX_PROFILE_PATTERN_CHARS
                || value.chars().any(char::is_control)
        })
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "profile patterns are invalid",
        ));
    }
    if !draft.max_file_size_mb.is_finite() || draft.max_file_size_mb < 0.0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "maximum file size is invalid",
        ));
    }
    if ![2, 4, 8, 16].contains(&draft.max_concurrent_files) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "profile concurrency is invalid",
        ));
    }

    Ok(serde_json::json!({
        "id": id,
        "name": name,
        "source": draft.source,
        "destination": draft.destination,
        "mode": draft.mode,
        "includeSubfolders": draft.include_subfolders,
        "exclusions": draft.exclusions,
        "includePatterns": draft.include_patterns,
        "maxFileSizeMB": draft.max_file_size_mb,
        "includeHidden": draft.include_hidden,
        "conflictPolicy": draft.conflict_policy,
        "compareMode": draft.compare_mode,
        "autoStart": draft.auto_start,
        "maxConcurrentFiles": draft.max_concurrent_files
    }))
}

fn validate_profile_root_configuration(
    profile: &serde_json::Value,
) -> std::io::Result<(PathBuf, PathBuf)> {
    let source = resolve_profile_path(profile["source"].as_str().unwrap_or_default())
        .map_err(profile_path_resolution_error)?;
    let destination = resolve_profile_path(profile["destination"].as_str().unwrap_or_default())
        .map_err(profile_path_resolution_error)?;
    if paths_overlap(&source, &destination) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "profile source and destination overlap",
        ));
    }
    Ok((source, destination))
}

struct ConfiguredProfileRoot<'a> {
    lexical: Option<&'a Path>,
    resolved: Option<PathBuf>,
}

impl<'a> ConfiguredProfileRoot<'a> {
    fn from_value(profile: &'a serde_json::Value, field: &str) -> Option<Self> {
        let root = profile.get(field)?;
        if root.is_null() || root.as_str().is_some_and(|path| path.trim().is_empty()) {
            return None;
        }

        let resolved = root
            .as_str()
            .and_then(|path| resolve_profile_path(path).ok());
        let lexical = root.as_str().map(Path::new).filter(|path| {
            path.is_absolute()
                && !path
                    .components()
                    .any(|part| matches!(part, Component::ParentDir))
        });
        Some(Self { lexical, resolved })
    }

    fn overlaps(&self, other: &Self) -> bool {
        if let (Some(first), Some(second)) = (&self.resolved, &other.resolved) {
            return paths_overlap(first, second);
        }
        // A known identical or nested spelling still conflicts if a canonical
        // comparison can't be made. Don't infer disjointness from this fallback.
        self.lexical
            .into_iter()
            .chain(self.resolved.as_deref())
            .any(|first| {
                other
                    .lexical
                    .into_iter()
                    .chain(other.resolved.as_deref())
                    .any(|second| paths_overlap(first, second))
            })
    }
}

fn configured_profile_roots(
    profile: &serde_json::Value,
) -> impl Iterator<Item = (ConfiguredProfileRoot<'_>, bool)> {
    let source_is_writable =
        normalize_profile_mode(profile["mode"].as_str()) == ProfileMode::TwoWay;
    [("source", source_is_writable), ("destination", true)]
        .into_iter()
        .filter_map(|(field, writable)| {
            ConfiguredProfileRoot::from_value(profile, field).map(|root| (root, writable))
        })
}

fn validate_profile_conflicts(
    settings: &serde_json::Value,
    next_profile: &serde_json::Value,
    ignored_id: Option<&str>,
) -> std::io::Result<()> {
    validate_profile_conflicts_with_active(settings, next_profile, ignored_id, &[])
}

fn validate_profile_conflicts_with_active(
    settings: &serde_json::Value,
    next_profile: &serde_json::Value,
    ignored_id: Option<&str>,
    active_profiles: &[String],
) -> std::io::Result<()> {
    let Some(profiles) = settings.get("syncs").and_then(serde_json::Value::as_array) else {
        if settings.get("syncs").is_some() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "profile list must be an array",
            ));
        }
        return Ok(());
    };

    let next_roots = configured_profile_roots(next_profile).collect::<Vec<_>>();
    let mut active_root_unverified = false;
    for existing in profiles {
        let existing_id = existing["id"].as_str();
        if ignored_id.is_some() && existing_id == ignored_id {
            continue;
        }
        let active =
            existing_id.is_some_and(|id| active_profiles.iter().any(|active| active == id));
        for (existing_root, existing_writable) in configured_profile_roots(existing) {
            for (next_root, next_writable) in &next_roots {
                if !(existing_writable || *next_writable) {
                    continue;
                }
                if existing_root.overlaps(next_root) {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::AlreadyExists,
                        "profile paths overlap another profile",
                    ));
                }
                if active && (existing_root.resolved.is_none() || next_root.resolved.is_none()) {
                    active_root_unverified = true;
                }
            }
        }
    }
    if active_root_unverified {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotConnected,
            "cannot verify a configured root of another active profile is disjoint",
        ));
    }
    Ok(())
}

fn create_profile_in_dir(directory: &Path, draft: ProfileDraft) -> std::io::Result<ProfileSummary> {
    let _settings_write_guard = lock_settings_for_write();
    let mut settings = read_settings_document(directory)?;
    let id = uuid::Uuid::new_v4().to_string();
    let profile = profile_value_for_save(draft, &id)?;
    let (source, destination) = validate_profile_root_configuration(&profile)?;
    reject_profile_data_overlap(directory, &source, &destination)?;
    validate_profile_conflicts(&settings, &profile, None)?;
    #[cfg(windows)]
    let profile = {
        let mut bound = profile;
        volume_binding::bind(&mut bound, None)?;
        bound
    };

    if settings.get("syncs").is_none() {
        settings["syncs"] = serde_json::json!([]);
    }
    let profiles = settings
        .get_mut("syncs")
        .and_then(serde_json::Value::as_array_mut)
        .ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "profile list must be an array",
            )
        })?;
    profiles.push(profile.clone());
    write_settings_document(directory, &settings)?;
    profile_summary_from_value(&profile)
}

fn lock_stopped_profile(
    registry: &SyncRunRegistry,
    profile_id: &str,
) -> std::io::Result<std::sync::MutexGuard<'static, ()>> {
    // Same ordering as Start: settings, then registry. Hold settings through
    // the write so a new run cannot reserve this profile between check and save.
    let guard = lock_settings_for_write();
    if registry.is_running(profile_id) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::WouldBlock,
            "profile is running",
        ));
    }
    Ok(guard)
}

fn update_profile_in_dir(
    directory: &Path,
    profile_id: &str,
    draft: ProfileDraft,
    registry: &SyncRunRegistry,
) -> std::io::Result<ProfileSummary> {
    let _settings_write_guard = lock_stopped_profile(registry, profile_id)?;
    let mut settings = read_settings_document(directory)?;
    let profiles = settings
        .get("syncs")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "profile was not found")
        })?;
    let index = profiles
        .iter()
        .position(|profile| profile["id"].as_str() == Some(profile_id))
        .ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "profile was not found")
        })?;
    let old_profile = &profiles[index];
    let replacement = profile_value_for_save(draft, profile_id)?;
    let topology_changed = old_profile["source"] != replacement["source"]
        || old_profile["destination"] != replacement["destination"]
        || normalize_profile_mode(old_profile["mode"].as_str())
            != normalize_profile_mode(replacement["mode"].as_str());
    if topology_changed {
        let (source, destination) = validate_profile_root_configuration(&replacement)?;
        reject_profile_data_overlap(directory, &source, &destination)?;
        validate_profile_conflicts(&settings, &replacement, Some(profile_id))?;
    }
    // Keeping the same paths and mode doesn't make an unavailable root claim
    // a new location. Start still validates the actual roots before reserving.
    #[cfg(windows)]
    let replacement = {
        let mut updated = replacement;
        if topology_changed {
            volume_binding::bind(&mut updated, Some(old_profile))?;
        }
        updated
    };
    let mut updated_profile = old_profile.clone();
    let Some(updated_object) = updated_profile.as_object_mut() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "profile must be an object",
        ));
    };
    let Some(replacement_object) = replacement.as_object() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "profile update must be an object",
        ));
    };
    for (key, value) in replacement_object {
        updated_object.insert(key.clone(), value.clone());
    }
    settings["syncs"][index] = updated_profile.clone();
    write_settings_document(directory, &settings)?;
    profile_summary_from_value(&updated_profile)
}

fn delete_profile_in_dir(
    directory: &Path,
    profile_id: &str,
    registry: &SyncRunRegistry,
) -> std::io::Result<()> {
    let _settings_write_guard = lock_stopped_profile(registry, profile_id)?;
    let mut settings = read_settings_document(directory)?;
    let profiles = settings
        .get_mut("syncs")
        .and_then(serde_json::Value::as_array_mut)
        .ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "profile was not found")
        })?;
    let index = profiles
        .iter()
        .position(|profile| profile["id"].as_str() == Some(profile_id))
        .ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "profile was not found")
        })?;
    profiles.remove(index);
    write_settings_document(directory, &settings)
}

fn query_history_from_dir(
    directory: &Path,
    filters: HistoryFilters,
    options: HistoryQueryOptions,
) -> rusqlite::Result<HistoryPage> {
    let store = HistoryStore::open(
        directory.join("history.sqlite"),
        directory.join("history.json"),
    )?;
    store.query(&filters, &options)
}

fn record_sync_summary(
    directory: &Path,
    profile_id: &str,
    summary: &SyncRunSummary,
) -> rusqlite::Result<()> {
    let profile_name = read_profiles_from_dir(directory)
        .into_iter()
        .find(|profile| profile.id == profile_id)
        .map(|profile| profile.name)
        .unwrap_or_else(|| profile_id.to_string());
    let time = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    let level = if summary.cancelled {
        "info"
    } else if summary.errors > 0 || summary.skipped > 0 {
        "warning"
    } else {
        "success"
    };
    let message_key = if summary.cancelled {
        "syncCancelled"
    } else if summary.errors > 0 {
        "syncCompletedWithErrors"
    } else {
        "syncCompleted"
    };
    let event = serde_json::json!({
        "eventId": uuid::Uuid::new_v4().to_string(),
        "time": time,
        "syncId": profile_id,
        "syncName": profile_name,
        "level": level,
        "operation": "sync",
        "messageKey": message_key,
        "total": summary.total,
        "scanned": summary.scanned,
        "entriesScanned": summary.entries_scanned,
        "copied": summary.copied,
        "unchanged": summary.unchanged,
        "timestampUpdated": summary.timestamp_updated,
        "skipped": summary.skipped,
        "filtered": summary.filtered,
        "oversized": summary.oversized,
        "errors": summary.errors,
        "bytesCopied": summary.bytes_copied,
        "watchersDegraded": summary.watchers_degraded,
        "cancelled": summary.cancelled
    });
    let store = HistoryStore::open(
        directory.join("history.sqlite"),
        directory.join("history.json"),
    )?;
    store.insert(&event)?;
    Ok(())
}

fn record_file_activity(
    store: &HistoryStore,
    profile_id: &str,
    profile_name: &str,
    activity: &sync::FileActivity,
) -> rusqlite::Result<()> {
    let time = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    let failed = activity.error_code.is_some();
    let warning = matches!(
        activity.message_key,
        "watchLost"
            | "syncCleanupWarning"
            | "syncAccessPolicyWarning"
            | "syncStreamMetadataWarning"
    );
    let event = serde_json::json!({
        "eventId": uuid::Uuid::new_v4().to_string(),
        "time": time,
        "syncId": profile_id,
        "syncName": profile_name,
        "level": if failed { "error" } else if warning { "warning" } else { "success" },
        "operation": if failed || warning { "sync" } else { "copy" },
        "messageKey": activity.message_key,
        "detail": activity.detail,
        "filePath": activity.file_path.to_string_lossy(),
        "bytes": activity.bytes,
        "errorCode": activity.error_code,
    });
    store.insert(&event)?;
    Ok(())
}

fn record_watcher_loss(
    summary: &mut sync::TreeReconcileSummary,
    watcher_status: &AtomicUsize,
    diagnostic: &str,
    on_activity: &mut impl FnMut(sync::FileActivity),
    on_progress: &mut impl FnMut(sync::TreeReconcileSummary),
) {
    watcher_status.store(1, Ordering::Release);
    summary.watchers_degraded = 1;
    on_activity(sync::FileActivity {
        message_key: "watchLost",
        detail: String::new(),
        file_path: PathBuf::new(),
        bytes: 0,
        error_code: None,
        diagnostic: Some(diagnostic.to_string()),
    });
    on_progress(*summary);
}

fn record_auto_start_failure(directory: &Path, profile_id: &str) -> rusqlite::Result<()> {
    let profile_name = read_profiles_from_dir(directory)
        .into_iter()
        .find(|profile| profile.id == profile_id)
        .map(|profile| profile.name)
        .unwrap_or_else(|| profile_id.to_string());
    let time = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    let event = serde_json::json!({
        "eventId": uuid::Uuid::new_v4().to_string(),
        "time": time,
        "syncId": profile_id,
        "syncName": profile_name,
        "level": "error",
        "operation": "sync",
        "messageKey": "autoStartFailed",
        "errorCode": "sync_failed",
        "bytes": 0
    });
    let store = HistoryStore::open(
        directory.join("history.sqlite"),
        directory.join("history.json"),
    )?;
    store.insert(&event)?;
    Ok(())
}

fn record_settings_recovery(directory: &Path, backup_path: &str) -> rusqlite::Result<()> {
    let time = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    let event = serde_json::json!({
        "eventId": uuid::Uuid::new_v4().to_string(),
        "time": time,
        "level": "warning",
        "operation": "settings",
        "messageKey": "settingsRecovered",
        "detail": backup_path,
        "bytes": 0
    });
    let store = HistoryStore::open(
        directory.join("history.sqlite"),
        directory.join("history.json"),
    )?;
    store.insert(&event)?;
    Ok(())
}

#[derive(Debug)]
struct ProfileDataOverlap;

impl std::fmt::Display for ProfileDataOverlap {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("profile roots must be disjoint from OneSync's live data folder")
    }
}

impl std::error::Error for ProfileDataOverlap {}

fn reject_profile_data_overlap(
    directory: &Path,
    resolved_source: &Path,
    resolved_destination: &Path,
) -> std::io::Result<()> {
    let canonical_directory = fs::canonicalize(directory)?;
    if [resolved_source, resolved_destination]
        .into_iter()
        .any(|root| paths_overlap(root, &canonical_directory))
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            ProfileDataOverlap,
        ));
    }
    Ok(())
}

fn check_profile_data_boundary(
    directory: &Path,
    source: &Path,
    destination: &Path,
) -> std::io::Result<()> {
    let source = canonical_profile_directory(source).map_err(profile_path_resolution_error)?;
    let destination =
        canonical_profile_directory(destination).map_err(profile_path_resolution_error)?;
    reject_profile_data_overlap(directory, &source, &destination)
}

fn validate_profile_for_start(
    directory: &Path,
    profile_id: &str,
    active_profiles: &[String],
) -> std::io::Result<LegacyProfile> {
    let settings = read_settings_document(directory)?;
    let profiles = settings.get("syncs").and_then(serde_json::Value::as_array);
    let mut matches = profiles
        .into_iter()
        .flatten()
        .filter(|profile| profile["id"].as_str() == Some(profile_id));
    let profile = matches.next().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::NotFound, "profile was not found")
    })?;
    if matches.next().is_some() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "ambiguous profile identifier",
        ));
    }
    let summary = profile_summary_from_value(profile)?;
    let validated_profile = profile_value(
        ProfileDraft {
            name: summary.name,
            source: summary.source,
            destination: summary.destination,
            mode: summary.mode,
            include_subfolders: summary.include_subfolders,
            exclusions: summary.exclusions,
            include_patterns: summary.include_patterns,
            max_file_size_mb: summary.max_file_size_mb,
            include_hidden: summary.include_hidden,
            conflict_policy: summary.conflict_policy,
            compare_mode: summary.compare_mode,
            auto_start: summary.auto_start,
            max_concurrent_files: summary.max_concurrent_files,
        },
        profile_id,
    )?;
    validate_profile_conflicts_with_active(
        &settings,
        &validated_profile,
        Some(profile_id),
        active_profiles,
    )?;
    check_profile_data_boundary(
        directory,
        Path::new(validated_profile["source"].as_str().unwrap_or_default()),
        Path::new(
            validated_profile["destination"]
                .as_str()
                .unwrap_or_default(),
        ),
    )?;
    #[cfg(windows)]
    let validated_profile = {
        let mut bound = validated_profile;
        volume_binding::bind(&mut bound, Some(profile))?;
        if profile["sourceVolumeId"].is_null() || profile["destinationVolumeId"].is_null() {
            // Legacy profiles have no historical identity. Bind on first verified
            // start, under the settings write lock retained by the caller.
            let mut settings = settings;
            let item = settings["syncs"]
                .as_array_mut()
                .and_then(|rows| {
                    rows.iter_mut()
                        .find(|p| p["id"].as_str() == Some(profile_id))
                })
                .ok_or(std::io::ErrorKind::NotFound)?;
            for key in ["sourceVolumeId", "destinationVolumeId"] {
                item[key] = bound[key].clone();
            }
            write_settings_document(directory, &settings)?;
        }
        bound
    };
    serde_json::from_value(validated_profile)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))
}

#[derive(Debug)]
struct StartedProfile {
    cancellation: Arc<AtomicBool>,
    profile: LegacyProfile,
}

fn begin_validated_sync_run(
    directory: &Path,
    profile_id: &str,
    registry: &SyncRunRegistry,
) -> Result<StartedProfile, String> {
    let _settings_guard = lock_settings_for_write();
    if registry.is_running(profile_id) {
        return Err("sync_already_running".to_string());
    }
    // While the settings lock is held, new starts and saved-path edits can't
    // race this check. Stopping runs remain active until the worker has drained.
    let active_profiles = registry.active_profile_ids();
    let profile = validate_profile_for_start(directory, profile_id, &active_profiles)
        .map_err(profile_command_error)?;
    #[cfg(windows)]
    let claims = Arc::new([
        root_claim::RootClaim::acquire(
            Path::new(profile.source.as_deref().unwrap_or_default()),
            normalize_profile_mode(profile.mode.as_deref()) == ProfileMode::TwoWay,
        )
        .map_err(profile_command_error)?,
        root_claim::RootClaim::acquire(
            Path::new(profile.destination.as_deref().unwrap_or_default()),
            true,
        )
        .map_err(profile_command_error)?,
    ]);
    let cancellation = registry
        .begin_with_claims(
            profile_id,
            #[cfg(windows)]
            Some(claims),
        )
        .map_err(|_| "sync_already_running".to_string())?;
    Ok(StartedProfile {
        cancellation,
        profile,
    })
}

fn emit_sync_progress(
    app_handle: &tauri::AppHandle,
    registry: &SyncRunRegistry,
    event: SyncProgressEvent,
) {
    if !registry.update_progress(event.clone()) {
        return;
    }
    if !registry.should_publish_progress(&event) {
        return;
    }
    if let Err(error) = app_handle.emit("sync-progress", event) {
        log::error!("Unable to publish OneSync sync progress: {error}");
    }
}

fn sync_progress_event(
    profile_id: &str,
    run_id: &str,
    scan_id: u64,
    phase: SyncProgressPhase,
    summary: sync::TreeReconcileSummary,
) -> SyncProgressEvent {
    SyncProgressEvent {
        error_code: None,
        profile_id: profile_id.to_string(),
        run_id: run_id.to_string(),
        scan_id,
        phase,
        scanned: summary.entries_scanned,
        processed: summary.scanned,
        total: summary.total,
        copied: summary.copied,
        unchanged: summary.unchanged,
        timestamp_updated: summary.timestamp_updated,
        skipped: summary.skipped,
        filtered: summary.filtered,
        oversized: summary.oversized,
        errors: summary.errors,
        bytes_copied: summary.bytes_copied,
        watchers_degraded: summary.watchers_degraded,
    }
}

fn run_sync_profile_and_record(
    app_handle: &tauri::AppHandle,
    registry: &SyncRunRegistry,
    directory: &Path,
    profile_id: &str,
    profile: LegacyProfile,
    cancellation: Arc<AtomicBool>,
    run_id: &str,
) -> Result<SyncRunSummary, String> {
    let progress_scan_id = Arc::new(AtomicU64::new(0));
    let worker_app_handle = app_handle.clone();
    let worker_registry = registry.clone();
    let worker_profile_id = profile_id.to_string();
    let worker_run_id = run_id.to_string();
    let progress_scan_id_for_events = Arc::clone(&progress_scan_id);
    let mut on_progress = move |scan_id: u64, progress: sync::TreeReconcileSummary| {
        progress_scan_id_for_events.store(scan_id, Ordering::Release);
        let phase = if progress.total > 0 {
            SyncProgressPhase::Copying
        } else {
            SyncProgressPhase::Scanning
        };
        emit_sync_progress(
            &worker_app_handle,
            &worker_registry,
            sync_progress_event(&worker_profile_id, &worker_run_id, scan_id, phase, progress),
        );
    };
    let watching_app_handle = app_handle.clone();
    let watching_registry = registry.clone();
    let watching_profile_id = profile_id.to_string();
    let watching_run_id = run_id.to_string();
    let progress_scan_id_for_watching = Arc::clone(&progress_scan_id);
    let mut on_watching = move |scan_id: u64, progress: sync::TreeReconcileSummary| {
        progress_scan_id_for_watching.store(scan_id, Ordering::Release);
        emit_sync_progress(
            &watching_app_handle,
            &watching_registry,
            sync_progress_event(
                &watching_profile_id,
                &watching_run_id,
                scan_id,
                SyncProgressPhase::Watching,
                progress,
            ),
        );
    };
    let copy_app_handle = app_handle.clone();
    let copy_profile_id = profile_id.to_string();
    let mut on_copy_activity = move |activity: &sync::FileActivity| {
        if is_sync_result(activity.message_key) {
            let stats_store = copy_app_handle.state::<SyncStatsStore>().inner().clone();
            let stats = stats_store.record_sync_result();
            stats_store.schedule_flush();
            if let Err(error) = copy_app_handle.emit("sync-stats", stats) {
                log::error!("Unable to publish OneSync sync statistics: {error}");
            }
        }
        let event = SyncCopyEvent {
            profile_id: copy_profile_id.clone(),
            message_key: activity.message_key.to_string(),
            detail: activity.detail.clone(),
        };
        if let Err(error) = copy_app_handle.emit("sync-copy", event) {
            log::error!("Unable to publish OneSync copy activity: {error}");
        }
    };
    let history_app_handle = app_handle.clone();
    let history_profile_id = profile_id.to_string();
    let history_error_reported = Arc::new(AtomicBool::new(false));
    let history_error_flag = Arc::clone(&history_error_reported);
    let mut on_history_error = move |error: &rusqlite::Error| {
        if history_error_flag
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            log::error!("Unable to persist History for profile {history_profile_id}: {error}");
            emit_sync_history_error(&history_app_handle);
        }
    };
    let before_watch_work = || {
        #[cfg(all(windows, target_arch = "x86_64"))]
        {
            registry.begin_watch_work(profile_id, &cancellation)
        }
        #[cfg(not(all(windows, target_arch = "x86_64")))]
        {
            !cancellation.load(Ordering::Acquire)
        }
    };
    let result = run_profile_with_phases(
        directory,
        profile_id,
        profile,
        Arc::clone(&cancellation),
        (
            &mut on_progress,
            &mut on_watching,
            &mut on_copy_activity,
            &mut on_history_error,
            before_watch_work,
        ),
    )
    .map(SyncRunSummary::from)
    .map_err(|error| {
        log::error!("OneSync synchronization failed for profile {profile_id}: {error}");
        #[cfg(windows)]
        if error
            .get_ref()
            .is_some_and(|e| e.is::<volume_binding::VolumeChanged>())
        {
            return "profile_volume_changed".to_string();
        }
        match error.kind() {
            std::io::ErrorKind::InvalidInput | std::io::ErrorKind::InvalidData => {
                "profile_invalid".to_string()
            }
            _ => "sync_failed".to_string(),
        }
    });
    if let Ok(summary) = &result
        && let Err(error) = record_sync_summary(directory, profile_id, summary)
    {
        on_history_error(&error);
    }
    let final_event = match &result {
        Ok(summary) => sync_progress_event(
            profile_id,
            run_id,
            progress_scan_id.load(Ordering::Acquire),
            if summary.cancelled {
                SyncProgressPhase::Cancelled
            } else {
                SyncProgressPhase::Completed
            },
            sync::TreeReconcileSummary {
                total: summary.total,
                scanned: summary.scanned,
                entries_scanned: summary.entries_scanned,
                copied: summary.copied,
                unchanged: summary.unchanged,
                timestamp_updated: summary.timestamp_updated,
                skipped: summary.skipped,
                filtered: summary.filtered,
                oversized: summary.oversized,
                errors: summary.errors,
                bytes_copied: summary.bytes_copied,
                watchers_degraded: summary.watchers_degraded,
                cancelled: summary.cancelled,
            },
        ),
        Err(code) => {
            let mut event = registry.progress_for(profile_id).unwrap_or_else(|| {
                sync_progress_event(
                    profile_id,
                    run_id,
                    progress_scan_id.load(Ordering::Acquire),
                    SyncProgressPhase::Failed,
                    sync::TreeReconcileSummary::default(),
                )
            });
            event.phase = SyncProgressPhase::Failed;
            event.error_code = (code == "profile_volume_changed").then(|| code.clone());
            event
        }
    };
    emit_sync_progress(app_handle, registry, final_event);
    result
}

fn start_sync_profile_background(
    app_handle: &tauri::AppHandle,
    directory: &Path,
    profile_id: &str,
    registry: &SyncRunRegistry,
) -> Result<(), String> {
    let StartedProfile {
        cancellation,
        profile,
    } = begin_validated_sync_run(directory, profile_id, registry)?;
    let run_id = registry
        .progress_for(profile_id)
        .map(|event| event.run_id)
        .ok_or_else(|| "sync_failed".to_string())?;
    if let Some(event) = registry.progress_for(profile_id) {
        emit_sync_progress(app_handle, registry, event);
    }
    let worker_registry = registry.clone();
    let worker_app_handle = app_handle.clone();
    let worker_directory = directory.to_path_buf();
    let worker_profile_id = profile_id.to_string();
    let worker_cancellation = Arc::clone(&cancellation);
    let worker_run_id = run_id.clone();
    let spawn_result = thread::Builder::new()
        .name(format!("onesync-autostart-{profile_id}"))
        .spawn(move || {
            if let Err(error) = run_sync_profile_and_record(
                &worker_app_handle,
                &worker_registry,
                &worker_directory,
                &worker_profile_id,
                profile,
                Arc::clone(&worker_cancellation),
                &worker_run_id,
            ) {
                log::error!("Auto-start sync failed for profile {worker_profile_id}: {error}");
                if let Err(history_error) =
                    record_auto_start_failure(&worker_directory, &worker_profile_id)
                {
                    log::error!("Unable to record auto-start failure: {history_error}");
                }
            }
            worker_registry.finish(&worker_profile_id, &worker_cancellation);
            refresh_tray(&worker_app_handle, &worker_registry);
        });
    match spawn_result {
        Ok(_) => {
            refresh_tray(app_handle, registry);
            Ok(())
        }
        Err(error) => {
            emit_sync_progress(
                app_handle,
                registry,
                sync_progress_event(
                    profile_id,
                    &run_id,
                    0,
                    SyncProgressPhase::Failed,
                    sync::TreeReconcileSummary::default(),
                ),
            );
            registry.finish(profile_id, &cancellation);
            refresh_tray(app_handle, registry);
            Err(error.to_string())
        }
    }
}

fn history_query_error(error: rusqlite::Error) -> String {
    log::error!("Unable to query OneSync History: {error}");
    if matches!(
        &error,
        rusqlite::Error::ToSqlConversionFailure(source)
            if source.downcast_ref::<std::io::Error>()
                .is_some_and(|error| error.kind() == std::io::ErrorKind::InvalidInput)
    ) {
        "history_filter_invalid".to_string()
    } else {
        "history_query_failed".to_string()
    }
}

fn history_delete_error(error: rusqlite::Error) -> String {
    log::error!("Unable to delete OneSync History: {error}");
    if matches!(
        &error,
        rusqlite::Error::ToSqlConversionFailure(source)
            if source.downcast_ref::<std::io::Error>()
                .is_some_and(|error| error.kind() == std::io::ErrorKind::InvalidInput)
    ) {
        "history_delete_scope_invalid".to_string()
    } else {
        "history_delete_failed".to_string()
    }
}

fn synced_file_path_for_open(directory: &Path, file_path: &str) -> std::io::Result<PathBuf> {
    let path = Path::new(file_path);
    if file_path.trim().is_empty() || file_path.contains('\0') || !path.is_absolute() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "sync file path is invalid",
        ));
    }
    let store = HistoryStore::open(
        directory.join("history.sqlite"),
        directory.join("history.json"),
    )
    .map_err(std::io::Error::other)?;
    let recorded_profile_ids = store
        .successful_copy_profile_ids(file_path)
        .map_err(std::io::Error::other)?;
    if recorded_profile_ids.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "file is not a recorded sync result",
        ));
    }
    let resolved = fs::canonicalize(path)?;
    if !resolved.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "sync result is not a regular file",
        ));
    }
    let profiles = read_profiles_checked_from_dir(directory)?;
    let is_inside_recorded_profile = profiles
        .iter()
        .filter(|profile| recorded_profile_ids.iter().any(|id| id == &profile.id))
        .any(|profile| {
            [&profile.source, &profile.destination]
                .into_iter()
                .filter_map(|root| fs::canonicalize(root).ok())
                .any(|root| resolved.starts_with(root))
        });
    if !is_inside_recorded_profile {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "sync result is outside its profile folders",
        ));
    }
    Ok(resolved)
}

fn open_path_error(error: impl std::fmt::Display) -> String {
    log::error!("Unable to open a recorded OneSync file: {error}");
    "file_open_failed".to_string()
}

fn profile_command_error(error: std::io::Error) -> String {
    log::error!("Unable to update OneSync profile: {error}");
    #[cfg(windows)]
    if error
        .get_ref()
        .is_some_and(|e| e.is::<volume_binding::VolumeChanged>())
    {
        return "profile_volume_changed".to_string();
    }
    if error
        .get_ref()
        .is_some_and(|cause| cause.is::<ProfileDataOverlap>())
    {
        return "profile_data_overlap".to_string();
    }
    match error.kind() {
        std::io::ErrorKind::NotFound => "profile_not_found".to_string(),
        std::io::ErrorKind::InvalidInput => "profile_invalid".to_string(),
        std::io::ErrorKind::InvalidData => "settings_invalid".to_string(),
        std::io::ErrorKind::AlreadyExists => "profile_path_conflict".to_string(),
        std::io::ErrorKind::NotConnected => "profile_path_unverified".to_string(),
        std::io::ErrorKind::WouldBlock => "profile_running".to_string(),
        _ => "profile_save_failed".to_string(),
    }
}

fn validate_legacy_settings(settings: &LegacySettingsFile) -> std::io::Result<()> {
    let mut profile_ids = HashSet::new();
    for profile in settings.syncs.iter().flatten() {
        let Some(profile_id) = profile
            .id
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "legacy profile is missing an id",
            ));
        };
        if !profile_ids.insert(profile_id) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "legacy profile ids are not unique",
            ));
        }
    }
    Ok(())
}

struct StagedDataFile<'a>(&'a Path);

impl<'a> StagedDataFile<'a> {
    fn write(path: &'a Path, bytes: &[u8]) -> std::io::Result<Self> {
        // Only take responsibility for cleanup after exclusive creation succeeds.
        let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
        let staged = Self(path);
        let result = file.write_all(bytes).and_then(|()| file.sync_all());
        drop(file);
        result?;
        Ok(staged)
    }
}

impl Drop for StagedDataFile<'_> {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.0);
    }
}

fn read_runtime_status_from_dir(directory: &Path) -> RuntimeStatus {
    let profiles = read_profiles_from_dir(directory);
    let settings = read_settings_from_dir(directory);
    RuntimeStatus {
        profiles: profiles.len(),
        running: profiles
            .iter()
            .filter(|profile| profile.status == ProfileStatus::Running)
            .count(),
        last_updated: settings.last_sync_run_id,
    }
}

fn profile_summary_from_legacy(profile: LegacyProfile) -> Option<ProfileSummary> {
    let id = profile.id.filter(|value| !value.trim().is_empty())?;
    Some(ProfileSummary {
        id,
        name: profile
            .name
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "Imported profile".to_string()),
        source: profile.source.unwrap_or_default(),
        destination: profile.destination.unwrap_or_default(),
        mode: normalize_profile_mode(profile.mode.as_deref()),
        status: normalize_profile_status(profile.status.as_deref()),
        include_subfolders: profile.include_subfolders != Some(false),
        exclusions: profile.exclusions.unwrap_or_default(),
        include_patterns: profile.include_patterns.unwrap_or_default(),
        max_file_size_mb: profile
            .max_file_size_mb
            .filter(|value| value.is_finite() && *value >= 0.0)
            .unwrap_or_default(),
        include_hidden: profile.include_hidden == Some(true),
        conflict_policy: if profile.conflict_policy.as_deref() == Some("keep-both") {
            ProfileConflictPolicy::KeepBoth
        } else {
            ProfileConflictPolicy::Newest
        },
        compare_mode: if profile.compare_mode.as_deref() == Some("content") {
            ProfileCompareMode::Content
        } else {
            ProfileCompareMode::Fast
        },
        auto_start: profile.auto_start == Some(true),
        max_concurrent_files: profile
            .max_concurrent_files
            .filter(|value| [2, 4, 8, 16].contains(value))
            .unwrap_or(8),
    })
}

fn auto_start_profile_ids(profiles: &[ProfileSummary]) -> Vec<String> {
    profiles
        .iter()
        .filter(|profile| {
            profile.auto_start
                && !profile.source.trim().is_empty()
                && !profile.destination.trim().is_empty()
        })
        .map(|profile| profile.id.clone())
        .collect()
}

fn start_profiles_independently<F>(profile_ids: &[String], mut start: F) -> Vec<String>
where
    F: FnMut(&str) -> Result<(), String>,
{
    let mut failures = Vec::new();
    for profile_id in profile_ids {
        if let Err(error) = start(profile_id) {
            log::error!("Unable to auto-start profile {profile_id}: {error}");
            failures.push(profile_id.clone());
        }
    }
    failures
}

fn profile_summary_from_value(value: &serde_json::Value) -> std::io::Result<ProfileSummary> {
    let profile = serde_json::from_value::<LegacyProfile>(value.clone())
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    profile_summary_from_legacy(profile).ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "profile identifier is missing",
        )
    })
}

fn read_profiles_from_dir(directory: &Path) -> Vec<ProfileSummary> {
    let path = settings_file_path_for_dir(directory);
    let Ok(contents) = fs::read_to_string(path) else {
        return Vec::new();
    };

    let Ok(parsed) = serde_json::from_str::<LegacySettingsFile>(&contents) else {
        return Vec::new();
    };

    let Some(syncs) = parsed.syncs else {
        return Vec::new();
    };

    syncs
        .into_iter()
        .filter_map(profile_summary_from_legacy)
        .collect()
}

#[cfg(test)]
fn run_sync_profile_from_dir(
    directory: &Path,
    profile_id: &str,
    cancellation: Arc<AtomicBool>,
) -> std::io::Result<sync::TreeReconcileSummary> {
    run_sync_profile_from_dir_with_progress(
        directory,
        profile_id,
        cancellation,
        |_| {},
        |_| {},
        |_| {},
    )
}

#[cfg(test)]
fn run_sync_profile_from_dir_with_progress<P, A, H>(
    directory: &Path,
    profile_id: &str,
    cancellation: Arc<AtomicBool>,
    on_progress: P,
    on_copy_activity: A,
    on_history_error: H,
) -> std::io::Result<sync::TreeReconcileSummary>
where
    P: FnMut(sync::TreeReconcileSummary),
    A: FnMut(&sync::FileActivity),
    H: FnMut(&rusqlite::Error),
{
    let mut on_progress = on_progress;
    let on_progress_with_scan = move |_: u64, summary| on_progress(summary);
    run_sync_profile_from_dir_with_phases(
        directory,
        profile_id,
        cancellation,
        on_progress_with_scan,
        |_, _| {},
        on_copy_activity,
        on_history_error,
    )
}

#[cfg(test)]
fn run_sync_profile_from_dir_with_phases<P, W, A, H>(
    directory: &Path,
    profile_id: &str,
    cancellation: Arc<AtomicBool>,
    on_progress: P,
    on_watching: W,
    on_copy_activity: A,
    on_history_error: H,
) -> std::io::Result<sync::TreeReconcileSummary>
where
    P: FnMut(u64, sync::TreeReconcileSummary),
    W: FnMut(u64, sync::TreeReconcileSummary),
    A: FnMut(&sync::FileActivity),
    H: FnMut(&rusqlite::Error),
{
    let contents = fs::read_to_string(settings_file_path_for_dir(directory))?;
    let settings = serde_json::from_str::<LegacySettingsFile>(&contents)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let profile = settings
        .syncs
        .unwrap_or_default()
        .into_iter()
        .find(|profile| profile.id.as_deref() == Some(profile_id))
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "profile not found"))?;
    run_profile_with_phases(
        directory,
        profile_id,
        profile,
        cancellation,
        (
            on_progress,
            on_watching,
            on_copy_activity,
            on_history_error,
            || true,
        ),
    )
}

fn verify_portable_startup() -> std::io::Result<()> {
    if PACKAGE_MODE == Some("portable") {
        portable_directory_for(&std::env::current_exe()?, None)?;
    }
    Ok(())
}

#[cfg(all(desktop, windows))]
fn same_activation_executable(running: &Path, requested: Option<&std::ffi::OsStr>) -> bool {
    // argv[0] is display/activation metadata, not a trusted file to open. A
    // relative name (including a PATH lookup) or alias cannot prove identity.
    requested.is_some_and(|requested| {
        let requested = Path::new(requested);
        running.is_absolute() && requested.is_absolute() && requested == running
    })
}

#[cfg(all(desktop, windows))]
fn warn_about_unmatched_instance() {
    // The plugin delivers the request synchronously. Never block Explorer
    // on a warning dialog or open an unverified copy's data directory.
    static SHOWING: AtomicBool = AtomicBool::new(false);
    if SHOWING.swap(true, Ordering::AcqRel) {
        return;
    }
    if thread::Builder::new()
        .name("onesync-activation".into())
        .spawn(|| {
            show_startup_error(
                concat!(
                    "The requested copy could not be matched to the running OneSync. ",
                    "Quit OneSync from the tray before opening another copy.\n\n",
                    "Không xác định được đây là cùng một bản OneSync. ",
                    "Hãy thoát OneSync từ khay hệ thống trước khi mở bản khác.",
                ),
                "OneSync",
            );
            SHOWING.store(false, Ordering::Release);
        })
        .is_err()
    {
        SHOWING.store(false, Ordering::Release);
        log::warn!("Unable to display the single-instance location warning");
    }
}

#[cfg(windows)]
fn show_startup_error(message: &str, title: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};

    let wide = |s: &str| {
        s.encode_utf16()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>()
    };
    let message = wide(message);
    let title = wide(title);
    // SAFETY: both UTF-16 strings are null terminated and live for the call.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        )
    };
}

#[cfg(not(windows))]
fn show_startup_error(message: &str, title: &str) {
    eprintln!("{title}: {message}");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The configured WebView can initialize before Tauri's setup callback.
    if verify_portable_startup().is_err() {
        show_startup_error(PORTABLE_MARKER_UNAVAILABLE, "Data folder unavailable");
        std::process::exit(1);
    }
    let context = tauri::generate_context!();
    // Check the fully resolved configuration, including platform config, before
    // Tauri takes an instance lock or creates a WebView for the wrong package.
    if context.config().identifier != env!("ONESYNC_EXPECTED_IDENTIFIER") {
        show_startup_error(
            "This OneSync build does not match its package type. Use an intact Setup or Portable package.",
            "Invalid OneSync package",
        );
        std::process::exit(1);
    }
    let mut builder = tauri::Builder::default();
    #[cfg(feature = "wdio-test")]
    {
        builder = builder.plugin(tauri_plugin_wdio::init());
    }
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _| {
            #[cfg(windows)]
            if !std::env::current_exe().is_ok_and(|current| {
                same_activation_executable(&current, _args.first().map(std::ffi::OsStr::new))
            }) {
                warn_about_unmatched_instance();
                return;
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
        if PACKAGE_MODE != Some("portable") {
            builder = builder.plugin(
                tauri_plugin_autostart::Builder::new()
                    .arg("--hidden")
                    .app_name("OneSync")
                    .build(),
            );
        }
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    let builder = builder
        .manage(software_update::UpdateState::default())
        .plugin(tauri_plugin_updater::Builder::new().build());

    let app = builder
        .manage(SyncRunRegistry::default())
        .manage(remote_access::RemoteAccessManager::default())
        .manage(ShutdownState::default())
        .manage(LifecyclePreferences::default())
        .manage(StartupSettingsWarning::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        // Bind the native Windows hit-test overlay to the existing caption button.
        .plugin(
            tauri_plugin_snap_layout::init()
                .button_id("onesync-snap-maximize")
                .build(),
        )
        .setup(|app| {
            let (data_directory, is_portable, previous_tauri_directory) =
                match application_data_directory(app.handle()) {
                    Ok(paths) => paths,
                    Err(error) => {
                        let message = match error.as_str() {
                            "portable_marker_unavailable" => PORTABLE_MARKER_UNAVAILABLE,
                            "portable_data_unavailable" => {
                                "OneSync Portable cannot safely open OneSyncData. Use a writable path without folder redirects and keep it separate from Setup data."
                            }
                            _ => "OneSync cannot access its data folder.",
                        };
                        app.dialog()
                            .message(message)
                            .title("Data folder unavailable")
                            .kind(MessageDialogKind::Error)
                            .blocking_show();
                        return Err(
                            std::io::Error::other("application data directory is unavailable")
                                .into(),
                        );
                    }
                };
            #[cfg(windows)]
            app.manage(root_claim::RootClaim::acquire(&data_directory, true)?);
            app.manage(PortableInstall(is_portable));
            #[cfg(all(windows, target_arch = "x86_64"))]
            software_update::clean_cache_after_upgrade(app.handle(), is_portable);
            app.manage(ApplicationDataDirectory(data_directory));
            app.manage(PreviousTauriDataDirectory(previous_tauri_directory));
            let startup_directory = app.state::<ApplicationDataDirectory>().0.clone();
            let log_directory = startup_directory.join("logs");
            let log_plugin = tauri_plugin_log::Builder::new()
                .targets([tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Folder {
                        path: log_directory,
                        file_name: Some("onesync".to_string()),
                    },
                )])
                .level(log::LevelFilter::Info)
                .max_file_size(1_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                .build();
            if let Err(error) = app.handle().plugin(log_plugin) {
                eprintln!("Unable to initialize OneSync diagnostic logging: {error}");
            }
            let previous_tauri_directory = app.state::<PreviousTauriDataDirectory>().0.clone();
            if let Some(previous_directory) = previous_tauri_directory.as_deref() {
                match migrate_previous_tauri_setup_data(previous_directory, &startup_directory) {
                    Ok(summary) => {
                        if summary.settings_incomplete || summary.profiles_imported > 0
                            || summary.profiles_skipped_conflict > 0
                            || summary.history_events_imported > 0
                            || summary.history_json_incomplete
                            || summary.history_sqlite_incomplete
                        {
                            log::info!(
                                "Previous Tauri data migration: {} profiles imported, {} profiles kept in the previous data folder due to path conflicts, {} History events imported (settings incomplete: {}, JSON incomplete: {}, SQLite incomplete: {})",
                                summary.profiles_imported,
                                summary.profiles_skipped_conflict,
                                summary.history_events_imported,
                                summary.settings_incomplete,
                                summary.history_json_incomplete,
                                summary.history_sqlite_incomplete
                            );
                        }
                    }
                    Err(error) => {
                        log::error!(
                            "Unable to migrate previous Tauri data ({}); the previous data folder was preserved",
                            error.kind()
                        );
                    }
                }
            }
            let history_fallback = HistoryStore::open(
                startup_directory.join("history.sqlite"),
                startup_directory.join("history.json"),
            )
            .and_then(|store| store.dashboard_stats_today())
            .unwrap_or_else(|error| {
                log::error!("Unable to load OneSync sync statistics baseline: {error}");
                DashboardStats::default()
            });
            let sync_stats = SyncStatsStore::open(&startup_directory, &history_fallback);
            if let Some(previous_directory) = previous_tauri_directory.as_deref() {
                let previous_settings = settings_file_path_for_dir(previous_directory);
                if previous_settings.is_file() {
                    match sync_stats.import_legacy_from_settings(&previous_settings) {
                        Ok(LegacyStatsImport::Imported) => log::info!("Previous Tauri sync statistics were imported"),
                        Ok(_) => {}
                        Err(error) => log::warn!(
                            "Unable to import previous Tauri sync statistics ({})",
                            error.kind()
                        ),
                    }
                }
            }
            app.manage(sync_stats);
            let (settings, settings_are_valid, recovery_backup, profile_ids) =
                load_startup_settings_from_dir(&startup_directory);
            app.state::<StartupSettingsWarning>().set(recovery_backup.clone());
            if let Some(backup_path) = recovery_backup
                && let Err(error) = record_settings_recovery(&startup_directory, &backup_path)
            {
                log::error!("Unable to record settings recovery in History: {error}");
            }
            app.state::<LifecyclePreferences>()
                .start_in_tray
                .store(settings.start_in_tray, Ordering::Release);
            if settings_are_valid && !is_portable
                && let Err(error) = set_os_autostart(app.handle(), settings.launch_at_login)
            {
                log::error!("Unable to apply launch-at-login preference: {error}");
            }
            let sync_runs = app.state::<SyncRunRegistry>().inner().clone();
            #[cfg(desktop)]
            {
                tray::install(app, settings.language.as_deref(), sync_runs.running_count())?;
                if let Some(window) = app.get_webview_window("main") {
                    let app_handle = app.handle().clone();
                    let close_window = window.clone();
                    window.on_window_event(move |event| {
                        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                            if tray::should_hide_on_close(
                                app_handle
                                    .state::<LifecyclePreferences>()
                                    .start_in_tray
                                    .load(Ordering::Acquire),
                            ) {
                                api.prevent_close();
                                let _ = close_window.hide();
                                let registry = app_handle.state::<SyncRunRegistry>().inner().clone();
                                refresh_tray(&app_handle, &registry);
                            } else {
                                app_handle.exit(0);
                            }
                        }
                    });
                }
            }
            if settings.remote_access_enabled {
                let remote_access = app
                    .state::<remote_access::RemoteAccessManager>()
                    .inner()
                    .clone();
                let app_handle = app.handle().clone();
                let data_directory = startup_directory.clone();
                tauri::async_runtime::spawn(async move {
                    match remote_access.start(app_handle.clone(), data_directory).await {
                        Ok(_) => {
                            let sync_runs = app_handle.state::<SyncRunRegistry>();
                            refresh_tray(&app_handle, &sync_runs);
                        }
                        Err(error) => {
                            log::error!("Unable to restore Remote Access at startup: {error}");
                        }
                    }
                });
            }
            let start_hidden = starts_hidden(&std::env::args().collect::<Vec<_>>());
            if let Some(window) = app.get_webview_window("main") {
                if start_hidden {
                    if let Err(error) = window.hide() {
                        log::error!("Unable to hide the window for autostart: {error}");
                    }
                } else if let Err(error) = window.show() {
                    log::error!("Unable to show the main window: {error}");
                }
            }
            let sync_runs = app.state::<SyncRunRegistry>().inner().clone();
            let failed_profiles = start_profiles_independently(&profile_ids, |profile_id| {
                start_sync_profile_background(
                    app.handle(),
                    &startup_directory,
                    profile_id,
                    &sync_runs,
                )
            });
            for profile_id in failed_profiles {
                if let Err(error) = record_auto_start_failure(&startup_directory, &profile_id) {
                    log::error!("Unable to record auto-start failure for {profile_id}: {error}");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_info,
            #[cfg(all(windows, target_arch = "x86_64"))]
            software_update::check_software_update,
            #[cfg(all(windows, target_arch = "x86_64"))]
            software_update::install_software_update,
            #[cfg(all(windows, target_arch = "x86_64"))]
            software_update::open_software_releases,
            list_profiles,
            get_runtime_status,
            get_dashboard_stats,
            get_sync_status,
            remote_access::get_remote_access_status,
            remote_access::set_remote_access_enabled,
            remote_access::refresh_remote_access_pairing,
            remote_access::revoke_remote_access_sessions,
            remote_accounts::get_remote_account_status,
            remote_accounts::create_initial_remote_administrator,
            remote_accounts::reset_remote_administrator_password,
            start_all_sync_profiles,
            stop_all_sync_profiles,
            get_settings,
            get_legacy_settings_path,
            create_profile,
            update_profile,
            delete_profile,
            query_history,
            preview_history_deletion,
            delete_history,
            update_theme,
            update_language,
            update_application_preferences,
            update_user_preferences,
            log_diagnostic,
            import_legacy_settings,
            open_synced_file,
            open_data_folder,
            run_sync_profile,
            stop_sync_profile,
        ])
        .build(context)
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        #[cfg(all(desktop, windows))]
        tray::handle_run_event(app_handle, &event);

        if let tauri::RunEvent::ExitRequested { code, api, .. } = event {
            app_handle
                .state::<remote_access::RemoteAccessManager>()
                .stop();
            let shutdown = app_handle.state::<ShutdownState>();
            if shutdown.completed.load(Ordering::Acquire) {
                return;
            }
            api.prevent_exit();
            if shutdown
                .started
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
            {
                return;
            }

            let handle = app_handle.clone();
            let registry = handle.state::<SyncRunRegistry>().inner().clone();
            if let Err(error) = thread::Builder::new()
                .name("onesync-orderly-shutdown".to_string())
                .spawn(move || {
                    registry.cancel_all_and_wait();
                    if let Err(error) = handle.state::<SyncStatsStore>().flush() {
                        log::error!(
                            "Unable to flush OneSync sync statistics during shutdown: {error}"
                        );
                    }
                    handle
                        .state::<ShutdownState>()
                        .completed
                        .store(true, Ordering::Release);
                    handle.exit(code.unwrap_or(0));
                })
            {
                app_handle
                    .state::<ShutdownState>()
                    .started
                    .store(false, Ordering::Release);
                log::error!("Unable to start orderly shutdown: {error}");
            }
        }
    });
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub portable: bool,
    pub developer: String,
    pub release_notes: Vec<ReleaseNoteInfo>,
    pub update_mode: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalizedReleaseText {
    pub en: String,
    pub vi: String,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalizedReleaseItems {
    pub en: Vec<String>,
    pub vi: Vec<String>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseNoteInfo {
    pub version: String,
    pub date: String,
    pub draft: bool,
    pub title: LocalizedReleaseText,
    pub items: LocalizedReleaseItems,
}

#[derive(serde::Deserialize)]
struct SharedReleaseMetadata {
    developer: String,
    releases: Vec<ReleaseNoteInfo>,
}

fn shared_release_metadata() -> &'static SharedReleaseMetadata {
    static METADATA: OnceLock<SharedReleaseMetadata> = OnceLock::new();
    METADATA.get_or_init(|| {
        serde_json::from_str(env!("ONESYNC_RELEASE_NOTES_JSON"))
            .expect("shared release metadata must be valid at compile time")
    })
}

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ProfileMode {
    OneWay,
    TwoWay,
}

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ProfileConflictPolicy {
    Newest,
    KeepBoth,
}

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ProfileCompareMode {
    Fast,
    Content,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileDraft {
    pub name: String,
    pub source: String,
    pub destination: String,
    pub mode: ProfileMode,
    pub include_subfolders: bool,
    pub exclusions: String,
    pub include_patterns: String,
    #[serde(rename = "maxFileSizeMB")]
    pub max_file_size_mb: f64,
    pub include_hidden: bool,
    pub conflict_policy: ProfileConflictPolicy,
    pub compare_mode: ProfileCompareMode,
    pub auto_start: bool,
    pub max_concurrent_files: usize,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ProfileStatus {
    Idle,
    Running,
    Error,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSummary {
    pub id: String,
    pub name: String,
    pub source: String,
    pub destination: String,
    pub mode: ProfileMode,
    pub status: ProfileStatus,
    pub include_subfolders: bool,
    pub exclusions: String,
    pub include_patterns: String,
    #[serde(rename = "maxFileSizeMB")]
    pub max_file_size_mb: f64,
    pub include_hidden: bool,
    pub conflict_policy: ProfileConflictPolicy,
    pub compare_mode: ProfileCompareMode,
    pub auto_start: bool,
    pub max_concurrent_files: usize,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub profiles: usize,
    pub running: usize,
    pub last_updated: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSnapshot {
    pub theme: String,
    pub language: Option<String>,
    pub last_sync_run_id: Option<String>,
    pub imported: Option<String>,
    pub launch_at_login: bool,
    pub start_in_tray: bool,
    pub remote_access_enabled: bool,
    pub notifications_enabled: bool,
    pub format_locale: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery_backup: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRunSummary {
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

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyImportSummary {
    pub settings: SettingsSnapshot,
    pub profiles_imported: usize,
    pub history_events_imported: usize,
    pub history_import_incomplete: bool,
    pub lifecycle_apply_failed: bool,
    pub history_rows_rejected: usize,
    pub history_json_rows_already_processed: usize,
    pub sync_stats_imported: bool,
    pub sync_stats_status: LegacyStatsImport,
}

impl From<sync::TreeReconcileSummary> for SyncRunSummary {
    fn from(summary: sync::TreeReconcileSummary) -> Self {
        Self {
            total: summary.total,
            scanned: summary.scanned,
            entries_scanned: summary.entries_scanned,
            copied: summary.copied,
            unchanged: summary.unchanged,
            timestamp_updated: summary.timestamp_updated,
            skipped: summary.skipped,
            filtered: summary.filtered,
            oversized: summary.oversized,
            errors: summary.errors,
            bytes_copied: summary.bytes_copied,
            watchers_degraded: summary.watchers_degraded,
            cancelled: summary.cancelled,
        }
    }
}

#[tauri::command]
fn get_app_info(portable: tauri::State<'_, PortableInstall>) -> AppInfo {
    app_info(portable.0)
}

fn app_info(portable: bool) -> AppInfo {
    let release_metadata = shared_release_metadata();
    AppInfo {
        name: "OneSync".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        portable,
        developer: release_metadata.developer.clone(),
        release_notes: release_metadata.releases.clone(),
        #[cfg(all(windows, target_arch = "x86_64"))]
        update_mode: software_update::build_update_mode(portable).map(str::to_string),
        #[cfg(not(all(windows, target_arch = "x86_64")))]
        update_mode: None,
    }
}

#[tauri::command]
fn log_diagnostic(context: String, detail: String) {
    let context = context
        .chars()
        .filter(|character| !character.is_control())
        .take(80)
        .collect::<String>();
    let detail = detail.chars().take(16_000).collect::<String>();
    log::error!("renderer:{context}: {detail}");
}

#[tauri::command]
fn list_profiles(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    sync_runs: tauri::State<'_, SyncRunRegistry>,
) -> Result<Vec<ProfileSummary>, String> {
    read_profiles_checked_from_dir(&data_directory.0)
        .map_err(|error| settings_read_error_code(&error))
        .map(|profiles| {
            profiles
                .into_iter()
                .map(|mut profile| {
                    profile.status = profile_status_for_runtime(
                        profile.status,
                        sync_runs.is_running(&profile.id),
                    );
                    profile
                })
                .collect()
        })
}

#[tauri::command]
fn get_runtime_status(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    sync_runs: tauri::State<'_, SyncRunRegistry>,
) -> RuntimeStatus {
    let mut status = read_runtime_status_from_dir(&data_directory.0);
    status.running = sync_runs.running_count();
    status
}

#[tauri::command]
fn get_settings(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    portable: tauri::State<'_, PortableInstall>,
    startup_warning: tauri::State<'_, StartupSettingsWarning>,
) -> Result<SettingsSnapshot, String> {
    let mut settings = read_settings_snapshot_from_dir(&data_directory.0)
        .map_err(|error| settings_read_error_code(&error))?;
    settings.launch_at_login = effective_launch_at_login(settings.launch_at_login, portable.0);
    settings.recovery_backup = startup_warning.get();
    Ok(settings)
}

#[tauri::command]
fn get_legacy_settings_path(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    previous_tauri_directory: tauri::State<'_, PreviousTauriDataDirectory>,
    portable: tauri::State<'_, PortableInstall>,
) -> Option<String> {
    let app_data_directory = data_directory.0.parent()?;
    let mut legacy_directories = vec![
        app_data_directory.join(LEGACY_ELECTRON_DATA_DIRECTORY),
        app_data_directory.join(LEGACY_TAURI_DATA_DIRECTORY),
    ];
    if let Some(previous_directory) = previous_tauri_directory.0.as_ref() {
        legacy_directories.push(previous_directory.clone());
    }
    detect_legacy_settings_path(&data_directory.0, &legacy_directories, portable.0)
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
async fn create_profile(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    profile: ProfileDraft,
) -> Result<ProfileSummary, String> {
    let directory = data_directory.0.clone();
    let result =
        tauri::async_runtime::spawn_blocking(move || create_profile_in_dir(&directory, profile))
            .await
            .map_err(|_| "profile_save_failed".to_string())?;
    result.map_err(profile_command_error)
}

#[tauri::command]
async fn update_profile(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    sync_runs: tauri::State<'_, SyncRunRegistry>,
    profile_id: String,
    profile: ProfileDraft,
) -> Result<ProfileSummary, String> {
    let directory = data_directory.0.clone();
    let registry = sync_runs.inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        update_profile_in_dir(&directory, &profile_id, profile, &registry)
    })
    .await
    .map_err(|_| "profile_save_failed".to_string())?;
    result.map_err(profile_command_error)
}

#[tauri::command]
async fn delete_profile(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    sync_runs: tauri::State<'_, SyncRunRegistry>,
    profile_id: String,
) -> Result<(), String> {
    let directory = data_directory.0.clone();
    let registry = sync_runs.inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        delete_profile_in_dir(&directory, &profile_id, &registry)
    })
    .await
    .map_err(|_| "profile_delete_failed".to_string())?;
    result.map_err(profile_command_error)
}

#[tauri::command]
async fn query_history(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    filters: HistoryFilters,
    options: HistoryQueryOptions,
) -> Result<HistoryPage, String> {
    let directory = data_directory.0.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        query_history_from_dir(&directory, filters, options)
    })
    .await
    .map_err(|_| "history_query_failed".to_string())?;
    result.map_err(history_query_error)
}

#[tauri::command]
async fn get_dashboard_stats(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    sync_stats: tauri::State<'_, SyncStatsStore>,
) -> Result<DashboardStats, String> {
    let directory = data_directory.0.clone();
    let sync_stats = sync_stats.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        overview_stats_from_stores(&directory, &sync_stats)
    })
    .await
    .map_err(|_| "history_query_failed".to_string())
}

fn overview_stats_from_stores(directory: &Path, sync_stats: &SyncStatsStore) -> DashboardStats {
    let days_stored = HistoryStore::open(
        directory.join("history.sqlite"),
        directory.join("history.json"),
    )
    .and_then(|store| store.days_stored_today())
    .unwrap_or_else(|error| {
        log::warn!("Unable to read Overview history age: {error}");
        0
    });
    let (files_today, total_files) = sync_stats.copy_counts();
    DashboardStats {
        files_today,
        total_files,
        days_stored,
    }
}

fn dashboard_stats_from_history_directory(directory: &Path) -> rusqlite::Result<DashboardStats> {
    let store = HistoryStore::open(
        directory.join("history.sqlite"),
        directory.join("history.json"),
    )?;
    store.dashboard_stats_today()
}

#[tauri::command]
fn get_sync_status(sync_runs: tauri::State<'_, SyncRunRegistry>) -> Vec<SyncProgressEvent> {
    sync_runs.progress_snapshot()
}

#[tauri::command]
async fn start_all_sync_profiles(
    app_handle: tauri::AppHandle,
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    sync_runs: tauri::State<'_, SyncRunRegistry>,
) -> Result<Vec<BulkSyncResult>, String> {
    let directory = data_directory.0.clone();
    let registry = sync_runs.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let profile_ids = read_profiles_checked_from_dir(&directory)
            .map_err(|e| settings_read_error_code(&e))?
            .into_iter()
            .filter(|profile| !registry.is_running(&profile.id))
            .map(|profile| profile.id)
            .collect::<Vec<_>>();
        let results = run_bulk_start(&profile_ids, |profile_id| {
            start_sync_profile_background(&app_handle, &directory, profile_id, &registry)
        });
        refresh_tray(&app_handle, &registry);
        Ok(results)
    })
    .await
    .map_err(|_| "sync_failed".to_string())?
}

#[tauri::command]
async fn stop_all_sync_profiles(
    app_handle: tauri::AppHandle,
    sync_runs: tauri::State<'_, SyncRunRegistry>,
) -> Result<Vec<BulkSyncResult>, String> {
    let registry = sync_runs.inner().clone();
    let profile_ids = registry.active_profile_ids();
    let stop_registry = registry.clone();
    tauri::async_runtime::spawn_blocking(move || stop_registry.cancel_all_and_wait())
        .await
        .map_err(|_| "sync_stop_failed".to_string())?;
    refresh_tray(&app_handle, &registry);
    Ok(profile_ids
        .into_iter()
        .map(|profile_id| BulkSyncResult {
            profile_id,
            stopped: Some(true),
            ..BulkSyncResult::default()
        })
        .collect())
}

#[tauri::command]
async fn preview_history_deletion(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    scope: HistoryDeleteScope,
) -> Result<HistoryDeletePreview, String> {
    let directory = data_directory.0.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let store = HistoryStore::open(
            directory.join("history.sqlite"),
            directory.join("history.json"),
        )?;
        store.preview_delete(&scope)
    })
    .await
    .map_err(|_| "history_delete_failed".to_string())?;
    result.map_err(history_delete_error)
}

#[tauri::command]
async fn delete_history(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    preview: HistoryDeletePreview,
) -> Result<HistoryDeleteResult, String> {
    let directory = data_directory.0.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut store = HistoryStore::open(
            directory.join("history.sqlite"),
            directory.join("history.json"),
        )?;
        store.delete_scope(&preview)
    })
    .await
    .map_err(|_| "history_delete_failed".to_string())?;
    result.map_err(history_delete_error)
}

#[tauri::command]
async fn open_synced_file(
    app_handle: tauri::AppHandle,
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    file_path: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let directory = data_directory.0.clone();
    let resolved_path = tauri::async_runtime::spawn_blocking(move || {
        synced_file_path_for_open(&directory, &file_path)
    })
    .await
    .map_err(|_| "file_open_failed".to_string())?
    .map_err(|error| match error.kind() {
        std::io::ErrorKind::InvalidInput => "file_path_invalid".to_string(),
        std::io::ErrorKind::NotFound => "file_not_found".to_string(),
        std::io::ErrorKind::PermissionDenied => "file_not_recorded".to_string(),
        _ => "file_open_failed".to_string(),
    })?;
    app_handle
        .opener()
        .open_path(resolved_path.to_string_lossy().into_owned(), None::<&str>)
        .map_err(open_path_error)
}

#[tauri::command]
fn open_data_folder(
    app_handle: tauri::AppHandle,
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    app_handle
        .opener()
        .open_path(
            data_directory.0.to_string_lossy().into_owned(),
            None::<&str>,
        )
        .map_err(open_path_error)
}

#[tauri::command]
async fn update_theme(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    theme: String,
) -> Result<SettingsSnapshot, String> {
    let directory = data_directory.0.clone();
    let result =
        tauri::async_runtime::spawn_blocking(move || update_theme_in_dir(&directory, &theme))
            .await
            .map_err(|_| "settings_update_failed".to_string())?;

    result.map_err(|error| match error.kind() {
        std::io::ErrorKind::InvalidInput => "theme_invalid".to_string(),
        std::io::ErrorKind::InvalidData => "settings_invalid".to_string(),
        _ => "settings_update_failed".to_string(),
    })
}

#[tauri::command]
async fn update_language(
    app_handle: tauri::AppHandle,
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    sync_runs: tauri::State<'_, SyncRunRegistry>,
    language: String,
) -> Result<SettingsSnapshot, String> {
    let directory = data_directory.0.clone();
    let result =
        tauri::async_runtime::spawn_blocking(move || update_language_in_dir(&directory, &language))
            .await
            .map_err(|_| "settings_update_failed".to_string())?;
    let settings = result.map_err(|error| match error.kind() {
        std::io::ErrorKind::InvalidInput => "language_invalid".to_string(),
        std::io::ErrorKind::InvalidData => "settings_invalid".to_string(),
        _ => "settings_update_failed".to_string(),
    })?;
    refresh_tray(&app_handle, &sync_runs);
    Ok(settings)
}

#[tauri::command]
async fn update_application_preferences(
    app_handle: tauri::AppHandle,
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    portable: tauri::State<'_, PortableInstall>,
    launch_at_login: bool,
    start_in_tray: bool,
) -> Result<SettingsSnapshot, String> {
    let directory = data_directory.0.clone();
    let is_portable = portable.0;
    let app_handle_for_autostart = app_handle.clone();
    let app_handle_for_lifecycle = app_handle.clone();
    let updated_settings = tauri::async_runtime::spawn_blocking(move || {
        update_application_preferences_transaction(
            &directory,
            launch_at_login,
            start_in_tray,
            is_portable,
            |enabled| set_os_autostart(&app_handle_for_autostart, enabled),
            |enabled| {
                app_handle_for_lifecycle
                    .state::<LifecyclePreferences>()
                    .start_in_tray
                    .store(enabled, Ordering::Release);
            },
        )
    })
    .await
    .map_err(|_| "settings_update_failed".to_string())??;
    Ok(updated_settings)
}

#[tauri::command]
async fn update_user_preferences(
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    notifications_enabled: bool,
    format_locale: Option<String>,
) -> Result<SettingsSnapshot, String> {
    let directory = data_directory.0.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        update_user_preferences_in_dir(&directory, notifications_enabled, format_locale.as_deref())
    })
    .await
    .map_err(|_| "settings_update_failed".to_string())?;
    result.map_err(|error| match error.kind() {
        std::io::ErrorKind::InvalidInput => "format_locale_invalid".to_string(),
        std::io::ErrorKind::InvalidData => "settings_invalid".to_string(),
        _ => "settings_update_failed".to_string(),
    })
}

fn import_legacy_history_best_effort(
    source_directory: &Path,
    destination_directory: &Path,
) -> (usize, bool, usize, usize) {
    let mut store = match HistoryStore::open(
        destination_directory.join("history.sqlite"),
        destination_directory.join("history.json"),
    ) {
        Ok(store) => store,
        Err(error) => {
            log::error!("Unable to open destination History during settings import: {error}");
            return (0, true, 0, 0);
        }
    };
    // Each format commits independently. Keep valid rows even on partial import.
    let (json_imported, json_incomplete, rejected, already_processed) =
        match store.import_legacy_json_file_report(source_directory.join("history.json")) {
            Ok(report) => (
                report.imported,
                report.invalid > 0,
                report.invalid,
                report.already_processed,
            ),
            Err(error) => {
                log::error!("Unable to import legacy OneSync JSON History: {error}");
                (0, true, 0, 0)
            }
        };
    let (database_imported, database_incomplete, database_rejected) =
        match store.import_legacy_database_report(source_directory.join("history.sqlite")) {
            Ok(report) => (report.imported, report.invalid != 0, report.invalid),
            Err(error) => {
                log::error!("Unable to import legacy OneSync SQLite History: {error}");
                (0, true, 0)
            }
        };
    (
        json_imported + database_imported,
        json_incomplete || database_incomplete,
        rejected + database_rejected,
        already_processed,
    )
}

fn import_legacy_bundle(
    source_path: &Path,
    destination_directory: &Path,
    sync_stats: &SyncStatsStore,
) -> std::io::Result<LegacyImportSummary> {
    let source_directory = source_path.parent().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "legacy settings file has no parent",
        )
    })?;
    let settings = import_legacy_settings_file(source_path, destination_directory)?;
    let profiles_imported = read_profiles_from_dir(destination_directory).len();
    let (
        history_events_imported,
        history_import_incomplete,
        history_rows_rejected,
        history_json_rows_already_processed,
    ) = import_legacy_history_best_effort(source_directory, destination_directory);

    let sync_stats_status = match sync_stats.import_legacy_from_settings(source_path) {
        Ok(imported) => imported,
        Err(error) => {
            log::error!("Unable to import legacy OneSync sync statistics: {error}");
            LegacyStatsImport::Failed
        }
    };
    let sync_stats_imported = sync_stats_status == LegacyStatsImport::Imported;
    if !sync_stats_imported {
        match dashboard_stats_from_history_directory(destination_directory) {
            Ok(history_fallback) => sync_stats.refresh_history_fallback(&history_fallback),
            Err(error) => {
                log::error!(
                    "Unable to rebuild OneSync sync statistics after legacy import: {error}"
                );
            }
        }
    }
    Ok(LegacyImportSummary {
        settings,
        profiles_imported,
        history_events_imported,
        history_import_incomplete,
        lifecycle_apply_failed: false,
        history_rows_rejected,
        history_json_rows_already_processed,
        sync_stats_imported,
        sync_stats_status,
    })
}

fn apply_imported_lifecycle(
    result: &mut LegacyImportSummary,
    portable: bool,
    apply_login: impl FnOnce(bool) -> Result<(), String>,
    apply_tray: impl FnOnce(bool),
) {
    result.settings.launch_at_login =
        effective_launch_at_login(result.settings.launch_at_login, portable);
    apply_tray(result.settings.start_in_tray);
    if !portable && let Err(error) = apply_login(result.settings.launch_at_login) {
        log::warn!("Settings imported but launch-at-login could not be applied: {error}");
        result.lifecycle_apply_failed = true;
    }
}

#[tauri::command]
async fn import_legacy_settings(
    app_handle: tauri::AppHandle,
    portable: tauri::State<'_, PortableInstall>,
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    sync_stats: tauri::State<'_, SyncStatsStore>,
    source_path: String,
) -> Result<LegacyImportSummary, String> {
    let destination_directory = data_directory.0.clone();
    let sync_stats = sync_stats.inner().clone();
    let source_path = PathBuf::from(source_path);
    let is_portable = portable.0;
    let result = tauri::async_runtime::spawn_blocking(move || {
        // Serialize publication and OS/tray application against lifecycle edits.
        let _guard = APPLICATION_PREFERENCES_LOCK
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let mut result = import_legacy_bundle(&source_path, &destination_directory, &sync_stats)?;
        apply_imported_lifecycle(
            &mut result,
            is_portable,
            |enabled| set_os_autostart(&app_handle, enabled),
            |enabled| {
                app_handle
                    .state::<LifecyclePreferences>()
                    .start_in_tray
                    .store(enabled, Ordering::Release)
            },
        );
        Ok::<_, std::io::Error>(result)
    })
    .await
    .map_err(|_| "settings_import_failed".to_string())?;

    result.map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => "legacy_settings_not_found".to_string(),
        std::io::ErrorKind::InvalidData => "legacy_settings_invalid".to_string(),
        std::io::ErrorKind::AlreadyExists => "settings_already_initialized".to_string(),
        _ => "settings_import_failed".to_string(),
    })
}

#[tauri::command]
async fn run_sync_profile(
    app_handle: tauri::AppHandle,
    data_directory: tauri::State<'_, ApplicationDataDirectory>,
    sync_runs: tauri::State<'_, SyncRunRegistry>,
    profile_id: String,
) -> Result<SyncRunSummary, String> {
    let directory = data_directory.0.clone();
    let registry = sync_runs.inner().clone();
    let start_registry = registry.clone();
    let start_directory = directory.clone();
    let start_profile_id = profile_id.clone();
    let StartedProfile {
        cancellation,
        profile,
    } = tauri::async_runtime::spawn_blocking(move || {
        begin_validated_sync_run(&start_directory, &start_profile_id, &start_registry)
    })
    .await
    .map_err(|_| "sync_failed".to_string())??;
    let run_id = registry
        .progress_for(&profile_id)
        .map(|event| event.run_id)
        .ok_or_else(|| "sync_failed".to_string())?;
    if let Some(event) = registry.progress_for(&profile_id) {
        emit_sync_progress(&app_handle, &registry, event);
    }
    refresh_tray(&app_handle, &registry);
    let worker_profile_id = profile_id.clone();
    let worker_cancellation = Arc::clone(&cancellation);
    let worker_app_handle = app_handle.clone();
    let worker_registry = registry.clone();
    let worker_run_id = run_id.clone();
    let task_result = tauri::async_runtime::spawn_blocking(move || {
        run_sync_profile_and_record(
            &worker_app_handle,
            &worker_registry,
            &directory,
            &worker_profile_id,
            profile,
            Arc::clone(&worker_cancellation),
            &worker_run_id,
        )
    })
    .await;
    let result = task_result.unwrap_or_else(|_| {
        let mut event = registry.progress_for(&profile_id).unwrap_or_else(|| {
            sync_progress_event(
                &profile_id,
                &run_id,
                0,
                SyncProgressPhase::Failed,
                sync::TreeReconcileSummary::default(),
            )
        });
        event.phase = SyncProgressPhase::Failed;
        emit_sync_progress(&app_handle, &registry, event);
        Err("sync_failed".to_string())
    });
    registry.finish(&profile_id, &cancellation);
    refresh_tray(&app_handle, &registry);
    result
}

#[tauri::command]
async fn stop_sync_profile(
    app_handle: tauri::AppHandle,
    sync_runs: tauri::State<'_, SyncRunRegistry>,
    profile_id: String,
) -> Result<bool, String> {
    let registry = sync_runs.inner().clone();
    let stop_registry = registry.clone();
    let stopped =
        tauri::async_runtime::spawn_blocking(move || stop_registry.cancel_and_wait(&profile_id))
            .await
            .map_err(|_| "sync_stop_failed".to_string())?;
    refresh_tray(&app_handle, &registry);
    Ok(stopped)
}

#[cfg(test)]
mod tests {
    use super::history_store::{HistoryDeleteScope, HistoryEventType};
    use super::{
        HistoryStore, SyncRunRegistry, import_legacy_settings_file, read_profiles_from_dir,
        read_runtime_status_from_dir, read_settings_from_dir, run_sync_profile_from_dir,
        run_sync_profile_from_dir_with_progress, setup_data_directory, watch_profile_roots,
    };
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::mpsc;
    use std::thread;
    use std::time::{Duration, Instant};

    pub(super) fn temp_settings_dir() -> PathBuf {
        let unique = uuid::Uuid::new_v4();
        let dir = std::env::temp_dir().join(format!("onesync-tauri-test-{unique}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn setup_data_directory_uses_shared_onesync_product_folder() {
        let root = temp_settings_dir();

        assert_eq!(setup_data_directory(&root), root.join("OneSync"));

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn overview_copy_counts_survive_history_deletion() {
        let directory = temp_settings_dir();
        let timestamp = time::OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
        let history_path = directory.join("history.sqlite");
        let legacy_path = directory.join("history.json");
        let history = HistoryStore::open(&history_path, &legacy_path).unwrap();
        history
            .insert(&serde_json::json!({
                "eventId": "dashboard-copy",
                "level": "success",
                "operation": "copy",
                "messageKey": "copiedFile",
                "syncId": "profile-1",
                "syncName": "Archive",
                "filePath": "C:/Source/report.txt",
                "bytes": 12,
                "time": timestamp,
            }))
            .unwrap();
        drop(history);

        let before_delete = super::dashboard_stats_from_history_directory(&directory).unwrap();
        assert_eq!(before_delete.files_today, 1);
        assert_eq!(before_delete.total_files, 1);
        let sync_stats = super::SyncStatsStore::open(&directory, &before_delete);
        sync_stats.record_sync_result();
        let overview_before = super::overview_stats_from_stores(&directory, &sync_stats);
        assert_eq!(overview_before.total_files, 2);
        assert_eq!(overview_before.days_stored, 1);

        let mut history = HistoryStore::open(&history_path, &legacy_path).unwrap();
        let preview = history
            .preview_delete(&HistoryDeleteScope {
                start_ms: None,
                end_exclusive_ms: None,
                types: vec![
                    HistoryEventType::Success,
                    HistoryEventType::Warning,
                    HistoryEventType::Error,
                    HistoryEventType::Info,
                ],
            })
            .unwrap();
        assert_eq!(history.delete_scope(&preview).unwrap().deleted, 1);
        drop(history);

        let after_delete = super::dashboard_stats_from_history_directory(&directory).unwrap();
        assert_eq!(after_delete.files_today, 0);
        assert_eq!(after_delete.total_files, 0);
        let overview_after = super::overview_stats_from_stores(&directory, &sync_stats);
        assert_eq!(overview_after.total_files, 2);
        assert_eq!(overview_after.files_today, overview_before.files_today);
        assert_eq!(overview_after.days_stored, 0);
        fs::remove_dir_all(directory).unwrap();
    }

    fn test_profile_draft(name: String, source: &Path, destination: &Path) -> super::ProfileDraft {
        super::ProfileDraft {
            name,
            source: source.to_string_lossy().into_owned(),
            destination: destination.to_string_lossy().into_owned(),
            mode: super::ProfileMode::OneWay,
            include_subfolders: true,
            exclusions: String::new(),
            include_patterns: String::new(),
            max_file_size_mb: 0.0,
            include_hidden: false,
            conflict_policy: super::ProfileConflictPolicy::Newest,
            compare_mode: super::ProfileCompareMode::Fast,
            auto_start: false,
            max_concurrent_files: 8,
        }
    }

    #[test]
    fn portable_data_resolution_uses_marked_sidecar_and_keeps_setup_root() {
        let dir = temp_settings_dir();
        let executable = dir.join("OneSync.exe");
        let marker = dir.join("OneSyncPortable.flag");
        let setup_data = dir.join("setup-data");
        fs::write(&executable, b"fixture").unwrap();

        if option_env!("ONESYNC_PACKAGE_MODE") != Some("portable") {
            let setup_root = super::resolve_data_directory(&setup_data, &executable, None).unwrap();
            assert_eq!(setup_root, setup_data);
        }

        fs::write(marker, b"portable").unwrap();
        let detected_root = super::resolve_data_directory(&setup_data, &executable, None).unwrap();

        if option_env!("ONESYNC_PACKAGE_MODE") == Some("setup") {
            assert_eq!(detected_root, setup_data);
        } else {
            assert_eq!(detected_root, dir.join("OneSyncData"));
            assert!(detected_root.is_dir());
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(all(desktop, windows))]
    #[test]
    fn activation_focuses_only_the_requested_copy() {
        let current = std::path::Path::new(r"C:\Apps\Setup\OneSync.exe");
        assert!(super::same_activation_executable(
            current,
            Some(current.as_os_str())
        ));
        for other in [
            r"C:\Portable\OneSync.exe",
            "OneSync.exe",
            "",
            r"..\Setup\OneSync.exe",
        ] {
            assert!(!super::same_activation_executable(
                current,
                Some(std::ffi::OsStr::new(other))
            ));
        }
        assert!(!super::same_activation_executable(current, None));
    }

    #[test]
    #[ignore = "requires compilation with ONESYNC_PACKAGE_MODE=setup"]
    fn setup_package_ignores_a_stray_portable_marker() {
        assert_eq!(option_env!("ONESYNC_PACKAGE_MODE"), Some("setup"));
        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert_eq!(context.config().identifier, "com.onesync.desktop");
        let root = temp_settings_dir();
        let executable = root.join("OneSync.exe");
        let setup = root.join("setup-data");
        fs::write(&executable, b"fixture").unwrap();
        fs::write(root.join("OneSyncPortable.flag"), b"portable").unwrap();
        let detected = super::resolve_data_directory(&setup, &executable, None).unwrap();

        assert_eq!(detected, setup);
        assert!(!root.join("OneSyncData").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "requires compilation with ONESYNC_PACKAGE_MODE=portable"]
    fn portable_package_requires_marker_even_when_renamed_like_setup() {
        assert_eq!(option_env!("ONESYNC_PACKAGE_MODE"), Some("portable"));
        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert_eq!(context.config().identifier, "com.onesync.portable");
        let root = temp_settings_dir();
        let executable = root.join("OneSync.exe");
        let setup = root.join("setup-data");
        fs::write(&executable, b"fixture").unwrap();

        assert!(super::resolve_data_directory(&setup, &executable, None).is_err());
        assert!(!root.join("OneSyncData").exists());
        fs::create_dir(root.join("OneSyncPortable.flag")).unwrap();
        assert!(super::resolve_data_directory(&setup, &executable, None).is_err());
        fs::remove_dir(root.join("OneSyncPortable.flag")).unwrap();

        for malformed in [b"".as_slice(), b"setup", b"portable\nextra"] {
            fs::write(root.join("OneSyncPortable.flag"), malformed).unwrap();
            assert!(super::resolve_data_directory(&setup, &executable, None).is_err());
            assert!(!root.join("OneSyncData").exists());
        }

        fs::write(root.join("OneSyncPortable.flag"), b"portable").unwrap();
        let detected = super::resolve_data_directory(&setup, &executable, None).unwrap();
        assert_eq!(detected, root.join("OneSyncData"));
        assert!(!setup.exists());
        // Real settings writes must still work while the Portable path is pinned.
        let live = super::prepare_portable_data_directory(&root, Some(&setup)).unwrap();
        let settings = serde_json::json!({"syncs": [], "theme": "dark"});
        super::write_settings_document(&live.path, &settings).unwrap();
        assert_eq!(
            super::read_settings_document(&live.path).unwrap()["theme"],
            "dark"
        );
        assert!(!setup.exists());
        drop(live);
        // Neither packaging mode may start with its native data inside the other.
        fs::create_dir(&setup).unwrap();
        let nested = setup.join("portable-copy");
        fs::create_dir(&nested).unwrap();
        let nested_executable = nested.join("OneSync.exe");
        fs::write(&nested_executable, b"fixture").unwrap();
        fs::write(nested.join("OneSyncPortable.flag"), b"portable").unwrap();
        assert!(super::resolve_data_directory(&setup, &nested_executable, None).is_err());
        assert!(!nested.join("OneSyncData").exists());

        let setup_inside_portable = root.join("OneSyncData").join("OneSync");
        assert!(super::resolve_data_directory(&setup_inside_portable, &executable, None).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn portable_data_resolution_fails_instead_of_falling_back_when_sidecar_is_blocked() {
        let dir = temp_settings_dir();
        let executable = dir.join("OneSync.exe");
        let setup_data = dir.join("setup-data");
        fs::write(&executable, b"fixture").unwrap();
        fs::write(dir.join("OneSyncPortable.flag"), b"portable").unwrap();
        fs::write(dir.join("OneSyncData"), b"not a directory").unwrap();

        let result = super::resolve_data_directory(&setup_data, &executable, None);

        if option_env!("ONESYNC_PACKAGE_MODE") == Some("setup") {
            assert_eq!(result.unwrap(), setup_data);
        } else {
            assert!(result.is_err());
        }
        assert!(!setup_data.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    fn profile_draft(name: &str, source: &Path, destination: &Path) -> super::ProfileDraft {
        super::ProfileDraft {
            name: name.to_string(),
            source: source.to_string_lossy().into_owned(),
            destination: destination.to_string_lossy().into_owned(),
            mode: super::ProfileMode::OneWay,
            include_subfolders: true,
            exclusions: String::new(),
            include_patterns: String::new(),
            max_file_size_mb: 0.0,
            include_hidden: false,
            conflict_policy: super::ProfileConflictPolicy::Newest,
            compare_mode: super::ProfileCompareMode::Fast,
            auto_start: false,
            max_concurrent_files: 8,
        }
    }

    fn profile_summary(
        id: &str,
        source: &str,
        destination: &str,
        auto_start: bool,
    ) -> super::ProfileSummary {
        super::ProfileSummary {
            id: id.to_string(),
            name: id.to_string(),
            source: source.to_string(),
            destination: destination.to_string(),
            mode: super::ProfileMode::OneWay,
            status: super::ProfileStatus::Idle,
            include_subfolders: true,
            exclusions: String::new(),
            include_patterns: String::new(),
            max_file_size_mb: 0.0,
            include_hidden: false,
            conflict_policy: super::ProfileConflictPolicy::Newest,
            compare_mode: super::ProfileCompareMode::Fast,
            auto_start,
            max_concurrent_files: 8,
        }
    }

    #[test]
    fn app_info_uses_the_cargo_package_version() {
        let app_info = super::app_info(false);

        assert_eq!(app_info.name, "OneSync");
        assert_eq!(app_info.version, env!("CARGO_PKG_VERSION"));
        assert!(!app_info.portable);
        assert_eq!(app_info.developer, "OneSync");
        assert_eq!(app_info.release_notes[0].version, env!("CARGO_PKG_VERSION"));
        assert!(!app_info.release_notes[0].title.vi.is_empty());
    }

    #[test]
    fn portable_mode_disables_launch_at_login() {
        assert!(!super::effective_launch_at_login(true, true));
        assert!(!super::effective_launch_at_login(false, true));
        assert!(super::effective_launch_at_login(true, false));
    }

    #[test]
    fn portable_preferences_never_mutate_the_setup_login_entry() {
        let dir = temp_settings_dir();
        fs::write(dir.join("settings.json"), r#"{"launchAtLogin":true}"#).unwrap();
        let saved = super::update_application_preferences_transaction(
            &dir,
            true,
            true,
            true,
            |_| panic!("Portable must not touch Windows autostart"),
            |tray| assert!(tray),
        )
        .unwrap();
        assert!(!saved.launch_at_login);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn hidden_start_is_selected_only_for_autostart_launches() {
        let autostart_arguments = vec!["app.exe".to_string(), "--hidden".to_string()];
        let normal_arguments = vec!["app.exe".to_string()];
        let unrelated_arguments = vec!["app.exe".to_string(), "--not-hidden".to_string()];

        assert!(super::starts_hidden(&autostart_arguments));
        assert!(!super::starts_hidden(&normal_arguments));
        assert!(!super::starts_hidden(&unrelated_arguments));
    }

    #[test]
    fn auto_start_selection_skips_disabled_or_unconfigured_profiles() {
        let profiles = vec![
            profile_summary("configured", "C:/Source", "D:/Destination", true),
            profile_summary("disabled", "C:/Other", "D:/Other", false),
            profile_summary("missing-source", "", "D:/Missing", true),
            profile_summary("missing-destination", "C:/Missing", "", true),
        ];

        assert_eq!(super::auto_start_profile_ids(&profiles), vec!["configured"]);
    }

    #[test]
    fn startup_profile_failure_does_not_stop_later_profiles() {
        let ids = vec![
            "first".to_string(),
            "failing".to_string(),
            "last".to_string(),
        ];
        let mut started = Vec::new();
        let failures = super::start_profiles_independently(&ids, |profile_id| {
            started.push(profile_id.to_string());
            if profile_id == "failing" {
                Err("profile start failed".to_string())
            } else {
                Ok(())
            }
        });

        assert_eq!(started, vec!["first", "failing", "last"]);
        assert_eq!(failures, vec!["failing"]);
    }

    #[test]
    fn stop_all_cancels_and_drains_active_runs() {
        let registry = SyncRunRegistry::default();
        let cancellation = registry.begin("profile-1").unwrap();
        let waiting_registry = registry.clone();
        let (finished_sender, finished_receiver) = mpsc::channel();
        thread::spawn(move || {
            waiting_registry.cancel_all_and_wait();
            finished_sender.send(()).unwrap();
        });

        let deadline = Instant::now() + Duration::from_secs(1);
        while !cancellation.load(Ordering::Acquire) && Instant::now() < deadline {
            thread::yield_now();
        }
        assert!(cancellation.load(Ordering::Acquire));
        assert!(
            finished_receiver
                .recv_timeout(Duration::from_millis(10))
                .is_err()
        );

        registry.finish("profile-1", &cancellation);
        finished_receiver
            .recv_timeout(Duration::from_secs(1))
            .unwrap();
    }

    #[test]
    fn stop_one_profile_cancels_and_drains_that_run() {
        let registry = SyncRunRegistry::default();
        let cancellation = registry.begin("profile-1").unwrap();
        let waiting_registry = registry.clone();
        let (finished_sender, finished_receiver) = mpsc::channel();
        thread::spawn(move || {
            let stopped = waiting_registry.cancel_and_wait("profile-1");
            finished_sender.send(stopped).unwrap();
        });

        let deadline = Instant::now() + Duration::from_secs(1);
        while !cancellation.load(Ordering::Acquire) && Instant::now() < deadline {
            thread::yield_now();
        }
        assert!(cancellation.load(Ordering::Acquire));
        assert!(
            finished_receiver
                .recv_timeout(Duration::from_millis(10))
                .is_err()
        );

        registry.finish("profile-1", &cancellation);
        assert!(
            finished_receiver
                .recv_timeout(Duration::from_secs(1))
                .unwrap()
        );
        assert!(!registry.is_running("profile-1"));
        assert!(!registry.cancel_and_wait("missing-profile"));
    }

    #[test]
    fn persisted_running_status_is_idle_until_a_run_is_active() {
        assert_eq!(
            super::normalize_profile_status(Some("running")),
            super::ProfileStatus::Idle,
        );
        assert_eq!(
            super::profile_status_for_runtime(super::ProfileStatus::Idle, true),
            super::ProfileStatus::Running,
        );
        assert_eq!(
            super::profile_status_for_runtime(super::ProfileStatus::Running, false),
            super::ProfileStatus::Idle,
        );
        assert_eq!(
            super::profile_status_for_runtime(super::ProfileStatus::Error, false),
            super::ProfileStatus::Error,
        );
    }

    #[test]
    fn saved_running_profile_is_loaded_as_idle_after_restart() {
        let directory = temp_settings_dir();
        fs::write(
            directory.join("settings.json"),
            serde_json::json!({
                "syncs": [{
                    "id": "profile-1",
                    "name": "Archive",
                    "source": "C:/Source",
                    "destination": "D:/Destination",
                    "status": "running"
                }]
            })
            .to_string(),
        )
        .unwrap();

        let profiles = read_profiles_from_dir(&directory);

        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].status, super::ProfileStatus::Idle);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn runtime_status_starts_empty_until_profiles_are_imported() {
        let status = read_runtime_status_from_dir(std::env::temp_dir().as_path());
        assert_eq!(status.profiles, 0);
        assert_eq!(status.running, 0);
        assert!(status.last_updated.is_none());
        assert!(read_profiles_from_dir(std::env::temp_dir().as_path()).is_empty());
    }

    #[test]
    fn settings_snapshot_defaults_are_explicitly_uninitialized() {
        let settings = read_settings_from_dir(std::env::temp_dir().as_path());

        assert_eq!(settings.theme, "system");
        assert_eq!(settings.language, None);
        assert_eq!(settings.last_sync_run_id, None);
        assert_eq!(settings.imported, None);
    }

    #[test]
    fn settings_snapshot_defaults_lifecycle_preferences_to_false() {
        let directory = temp_settings_dir();
        let settings = read_settings_from_dir(&directory);
        let value = serde_json::to_value(settings).unwrap();

        assert_eq!(value["launchAtLogin"], false);
        assert_eq!(value["startInTray"], false);
        assert_eq!(value["remoteAccessEnabled"], false);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn remote_access_preference_survives_restart_and_preserves_other_settings() {
        let directory = temp_settings_dir();
        fs::write(
            super::settings_file_path_for_dir(&directory),
            r#"{"customPreference":"keep","theme":"dark","startInTray":true}"#,
        )
        .unwrap();

        let updated = super::update_remote_access_preference_in_dir(&directory, true).unwrap();
        assert!(updated.remote_access_enabled);
        assert_eq!(updated.theme, "dark");
        assert!(updated.start_in_tray);

        let (reloaded, valid, recovery_backup, _) =
            super::load_startup_settings_from_dir(&directory);
        assert!(valid);
        assert!(reloaded.remote_access_enabled);
        assert!(reloaded.start_in_tray);
        assert!(recovery_backup.is_none());

        super::update_remote_access_preference_in_dir(&directory, false).unwrap();
        let (reloaded, valid, _, _) = super::load_startup_settings_from_dir(&directory);
        assert!(valid);
        assert!(!reloaded.remote_access_enabled);

        let saved: serde_json::Value = serde_json::from_slice(
            &fs::read(super::settings_file_path_for_dir(&directory)).unwrap(),
        )
        .unwrap();
        assert_eq!(saved["customPreference"], "keep");
        assert_eq!(saved["theme"], "dark");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn settings_snapshot_defaults_notifications_and_format_locale() {
        let settings = super::default_settings_snapshot();

        assert!(!settings.notifications_enabled);
        assert_eq!(settings.format_locale, None);
    }

    #[test]
    fn update_preferences_preserves_unknown_settings() {
        let directory = temp_settings_dir();
        fs::write(
            super::settings_file_path_for_dir(&directory),
            r#"{"custom":{"keep":true},"syncs":[]}"#,
        )
        .unwrap();

        let updated =
            super::update_user_preferences_in_dir(&directory, true, Some("de-DE")).unwrap();
        let persisted: serde_json::Value = serde_json::from_slice(
            &fs::read(super::settings_file_path_for_dir(&directory)).unwrap(),
        )
        .unwrap();

        assert!(updated.notifications_enabled);
        assert_eq!(updated.format_locale.as_deref(), Some("de-DE"));
        assert_eq!(persisted["custom"]["keep"], true);
        assert_eq!(persisted["notificationsEnabled"], true);
        assert_eq!(persisted["formatLocale"], "de-DE");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn format_locale_parses_complete_language_tags() {
        for value in ["vi-VN", "zh-Hant-TW", "en-US-u-hc-h23", "de-CH-1901"] {
            assert!(super::is_valid_format_locale(value), "{value}");
        }
        for value in [
            "en_US",
            "en-u",
            "en-a",
            "de-1901-1901",
            "en-US-US",
            "en-abc",
            "abcd",
            "en--US",
        ] {
            assert!(!super::is_valid_format_locale(value), "{value}");
            assert!(super::normalize_format_locale(Some(value)).is_none());
        }
    }

    #[test]
    fn startup_ids_come_only_from_the_validated_snapshot() {
        let dir = temp_settings_dir();
        let path = dir.join("settings.json");
        fs::write(
            &path,
            br#"{"syncs":[{"id":"first","source":"a","destination":"b","autoStart":true}]}"#,
        )
        .unwrap();
        let (_, valid, _, ids) = super::load_startup_settings_from_dir(&dir);
        assert!(valid);
        assert_eq!(ids, vec!["first"]);
        let bad = br#"{"syncs":[{"id":"duplicate","source":"a","destination":"b","autoStart":true},{"id":"duplicate"}]}"#;
        fs::write(&path, bad).unwrap();
        assert!(super::read_profiles_checked_from_dir(&dir).is_err());
        assert!(super::read_settings_snapshot_from_dir(&dir).is_err());
        assert_eq!(
            super::validate_profile_for_start(&dir, "duplicate", &[])
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidData
        );
        // The same read-only synthetic handle prevents Windows from renaming the
        // malformed file for recovery without requiring any special privileges.
        #[cfg(windows)]
        let _handle = {
            use std::os::windows::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(&path)
                .unwrap()
        };
        let (_, valid, _, ids) = super::load_startup_settings_from_dir(&dir);
        assert!(ids.is_empty());
        #[cfg(windows)]
        {
            assert!(!valid);
            drop(_handle);
        }
        #[cfg(not(windows))]
        assert!(valid);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn legacy_import_retry_accepts_exact_previous_settings_without_changing_remote() {
        let root = temp_settings_dir();
        let legacy = root.join("legacy");
        let target = root.join("target");
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&target).unwrap();
        let bytes = br#"{
  "remoteAccessEnabled": true,
  "theme": "dark",
  "syncs": [{"id":"saved-profile"}]
}"#;
        let source = legacy.join("settings.json");
        let installed = target.join("settings.json");
        fs::write(&source, bytes).unwrap();
        fs::write(&installed, bytes).unwrap();
        let history = legacy.join("history.json");
        fs::write(
            &history,
            br#"[{"eventId":"first","time":"2026-01-02T03:04:05Z"},null]"#,
        )
        .unwrap();
        let stats_source = legacy.join("sync-stats.json");
        fs::write(&stats_source, b"{").unwrap();

        let stats = super::SyncStatsStore::open(&target, &super::DashboardStats::default());
        let first = super::import_legacy_bundle(&source, &target, &stats).unwrap();
        assert!(first.settings.remote_access_enabled);
        assert!(first.history_import_incomplete);
        assert_eq!(first.history_events_imported, 1);
        assert_eq!(first.sync_stats_status, super::LegacyStatsImport::Failed);
        assert_eq!(fs::read(&installed).unwrap(), bytes);

        fs::write(&history, br#"[{"eventId":"first","time":"2026-01-02T03:04:05Z"},{"eventId":"repaired","time":"2026-01-02T03:04:05Z"}]"#).unwrap();
        fs::write(
            &stats_source,
            br#"{"totalFilesSynced":42,"filesSyncedToday":0,"date":"2026-01-02"}"#,
        )
        .unwrap();
        let replay = super::import_legacy_bundle(&source, &target, &stats).unwrap();
        assert!(replay.settings.remote_access_enabled);
        assert!(!replay.history_import_incomplete);
        assert_eq!(replay.history_events_imported, 1);
        assert_eq!(replay.history_json_rows_already_processed, 1);
        assert_eq!(replay.sync_stats_status, super::LegacyStatsImport::Imported);
        assert_eq!(stats.copy_counts().1, 42);
        assert_eq!(fs::read(&installed).unwrap(), bytes);
        assert_eq!(fs::read(&source).unwrap(), bytes);

        let divergent = br#"{"theme":"light","remoteAccessEnabled":true}"#;
        fs::write(&installed, divergent).unwrap();
        assert_eq!(
            super::import_legacy_bundle(&source, &target, &stats)
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read(&installed).unwrap(), divergent);
        assert_eq!(fs::read(&source).unwrap(), bytes);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn imported_lifecycle_is_applied_without_enabling_remote_or_mutating_portable_login() {
        let root = temp_settings_dir();
        let target = root.join("target");
        let source = root.join("settings.json");
        let bytes = br#"{"startInTray":true,"launchAtLogin":true,"remoteAccessEnabled":true,"extra":"keep"}"#;
        fs::write(&source, bytes).unwrap();
        let stats = super::SyncStatsStore::open(&target, &super::DashboardStats::default());
        let mut import = super::import_legacy_bundle(&source, &target, &stats).unwrap();
        super::apply_imported_lifecycle(
            &mut import,
            false,
            |login| {
                assert!(login);
                Err("fixture failure".into())
            },
            |tray| assert!(tray),
        );
        assert!(import.lifecycle_apply_failed);
        assert!(!import.settings.remote_access_enabled);
        let mut retry = super::import_legacy_bundle(&source, &target, &stats).unwrap();
        super::apply_imported_lifecycle(
            &mut retry,
            true,
            |_| panic!("portable login"),
            |tray| assert!(tray),
        );
        assert!(!retry.lifecycle_apply_failed);
        assert!(!retry.settings.launch_at_login);
        assert!(!super::read_settings_from_dir(&target).remote_access_enabled);
        assert_eq!(fs::read(source).unwrap(), bytes);
        assert_eq!(
            super::read_settings_document(&target).unwrap()["extra"],
            "keep"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn format_locale_rejects_invalid_values() {
        let directory = temp_settings_dir();

        assert_eq!(
            super::normalize_format_locale(Some("en-US")),
            Some("en-US".to_string())
        );
        assert_eq!(super::normalize_format_locale(Some("en__US")), None);
        assert!(super::update_user_preferences_in_dir(&directory, false, Some("en__US")).is_err());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn sync_activity_event_identifies_only_file_results() {
        assert!(super::is_sync_result("copiedFile"));
        assert!(super::is_sync_result("savedConflict"));
        assert!(!super::is_sync_result("syncCompleted"));
    }

    #[test]
    fn watcher_loss_is_reported_in_history_and_progress() {
        let directory = temp_settings_dir();
        let history = HistoryStore::open(
            directory.join("history.sqlite"),
            directory.join("history.json"),
        )
        .unwrap();
        let watcher_status = AtomicUsize::new(0);
        let mut summary = super::sync::TreeReconcileSummary::default();
        let mut activities = Vec::new();
        let mut progress = Vec::new();

        super::record_watcher_loss(
            &mut summary,
            &watcher_status,
            "simulated watcher interruption",
            &mut |activity| activities.push(activity),
            &mut |event| progress.push(event),
        );
        super::record_file_activity(&history, "profile-1", "Archive", &activities[0]).unwrap();

        assert_eq!(watcher_status.load(Ordering::Acquire), 1);
        assert_eq!(progress[0].watchers_degraded, 1);
        assert_eq!(history.recent(1).unwrap()[0]["messageKey"], "watchLost");
        assert_eq!(history.recent(1).unwrap()[0]["level"], "warning");
        assert_eq!(history.recent(1).unwrap()[0]["operation"], "sync");
        drop(history);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn failed_file_activity_is_recorded_as_an_error_not_a_sync_result() {
        let directory = temp_settings_dir();
        let history = HistoryStore::open(
            directory.join("history.sqlite"),
            directory.join("history.json"),
        )
        .unwrap();
        let activity = super::sync::FileActivity {
            message_key: "syncFileFailed",
            detail: "locked.txt".to_string(),
            file_path: directory.join("source").join("locked.txt"),
            bytes: 0,
            error_code: Some("sync_failed"),
            diagnostic: Some("PermissionDenied".to_string()),
        };

        super::record_file_activity(&history, "profile-1", "Archive", &activity).unwrap();
        let event = history.recent(1).unwrap().remove(0);

        assert_eq!(event["level"], "error");
        assert_eq!(event["operation"], "sync");
        assert_eq!(event["messageKey"], "syncFileFailed");
        assert_eq!(event["errorCode"], "sync_failed");
        assert_eq!(
            event["filePath"],
            activity.file_path.to_string_lossy().as_ref()
        );
        assert_eq!(history.dashboard_stats_today().unwrap().total_files, 0);
        drop(history);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn stream_metadata_advisory_records_a_warning_without_counting_a_copy() {
        let directory = temp_settings_dir();
        let history = HistoryStore::open(
            directory.join("history.sqlite"),
            directory.join("history.json"),
        )
        .unwrap();
        let activity = super::sync::FileActivity {
            message_key: "syncStreamMetadataWarning",
            detail: String::new(),
            file_path: PathBuf::new(),
            bytes: 0,
            error_code: None,
            diagnostic: None,
        };

        assert!(!super::is_sync_result(activity.message_key));
        super::record_file_activity(&history, "profile-1", "Archive", &activity).unwrap();
        let event = history.recent(1).unwrap().remove(0);
        assert_eq!(event["level"], "warning");
        assert_eq!(event["operation"], "sync");
        assert_eq!(event["messageKey"], "syncStreamMetadataWarning");
        assert_eq!(history.dashboard_stats_today().unwrap().total_files, 0);
        drop(history);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn update_application_preferences_preserves_unknown_settings() {
        let directory = temp_settings_dir();
        fs::write(
            directory.join("settings.json"),
            r#"{"theme":"dark","launchAtLogin":false,"startInTray":false,"customValue":{"keep":true}}"#,
        )
        .unwrap();

        let settings =
            super::update_application_preferences_in_dir(&directory, true, true).unwrap();
        let snapshot = serde_json::to_value(settings).unwrap();
        let persisted = serde_json::from_slice::<serde_json::Value>(
            &fs::read(directory.join("settings.json")).unwrap(),
        )
        .unwrap();

        assert_eq!(snapshot["launchAtLogin"], true);
        assert_eq!(snapshot["startInTray"], true);
        assert_eq!(persisted["theme"], "dark");
        assert_eq!(persisted["customValue"]["keep"], true);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn concurrent_application_preference_transactions_keep_side_effects_aligned() {
        use std::sync::Barrier;

        let directory = temp_settings_dir();
        fs::write(
            super::settings_file_path_for_dir(&directory),
            r#"{"theme":"light","launchAtLogin":false,"startInTray":false}"#,
        )
        .unwrap();
        let autostart = Arc::new(AtomicBool::new(false));
        let start_in_tray = Arc::new(AtomicBool::new(false));
        let barrier = Arc::new(Barrier::new(3));

        let first_directory = directory.clone();
        let first_autostart = Arc::clone(&autostart);
        let first_start_in_tray = Arc::clone(&start_in_tray);
        let first_barrier = Arc::clone(&barrier);
        let first = thread::spawn(move || {
            first_barrier.wait();
            super::update_application_preferences_transaction(
                &first_directory,
                true,
                false,
                false,
                |enabled| {
                    first_autostart.store(enabled, Ordering::Release);
                    Ok(())
                },
                |enabled| first_start_in_tray.store(enabled, Ordering::Release),
            )
            .unwrap();
        });

        let second_directory = directory.clone();
        let second_autostart = Arc::clone(&autostart);
        let second_start_in_tray = Arc::clone(&start_in_tray);
        let second_barrier = Arc::clone(&barrier);
        let second = thread::spawn(move || {
            second_barrier.wait();
            super::update_application_preferences_transaction(
                &second_directory,
                false,
                true,
                false,
                |enabled| {
                    second_autostart.store(enabled, Ordering::Release);
                    Ok(())
                },
                |enabled| second_start_in_tray.store(enabled, Ordering::Release),
            )
            .unwrap();
        });

        barrier.wait();
        first.join().unwrap();
        second.join().unwrap();

        let settings = super::read_settings_snapshot_from_dir(&directory).unwrap();
        assert_eq!(autostart.load(Ordering::Acquire), settings.launch_at_login);
        assert_eq!(
            start_in_tray.load(Ordering::Acquire),
            settings.start_in_tray
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn settings_snapshot_reads_legacy_file_values() {
        let dir = temp_settings_dir();
        let settings_path = dir.join("settings.json");
        fs::write(
            &settings_path,
            r#"{
                "theme": "dark",
                "language": "vi",
                "lastSyncRunId": "run-42",
                "imported": "2026-11-11T00:00:00Z",
                "syncs": [
                    {
                        "id": "profile-1",
                        "name": "Work backup",
                        "source": "C:/Source",
                        "destination": "D:/Destination",
                        "mode": "two-way"
                    }
                ]
            }"#,
        )
        .unwrap();

        let settings = read_settings_from_dir(&dir);
        assert_eq!(settings.theme, "dark");
        assert_eq!(settings.language, Some("vi".to_string()));
        assert_eq!(settings.last_sync_run_id, Some("run-42".to_string()));
        assert_eq!(settings.imported, Some("2026-11-11T00:00:00Z".to_string()));

        let profiles = read_profiles_from_dir(&dir);
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].id, "profile-1");
        assert_eq!(profiles[0].name, "Work backup");
        assert_eq!(profiles[0].source, "C:/Source");
        assert_eq!(profiles[0].destination, "D:/Destination");
        assert_eq!(profiles[0].mode, super::ProfileMode::TwoWay);
        assert_eq!(profiles[0].status, super::ProfileStatus::Idle);
    }

    #[test]
    fn corrupt_settings_are_backed_up_and_defaults_are_loaded() {
        let directory = temp_settings_dir();
        let settings_path = super::settings_file_path_for_dir(&directory);
        let original = br#"{"theme":"dark","syncs":["#;
        fs::write(&settings_path, original).unwrap();

        assert_eq!(
            super::read_settings_snapshot_from_dir(&directory)
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidData
        );
        assert_eq!(
            super::read_profiles_checked_from_dir(&directory)
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidData
        );
        let (startup_settings, startup_settings_are_valid, backup_path, _) =
            super::load_startup_settings_from_dir(&directory);
        assert!(startup_settings_are_valid);
        assert_eq!(startup_settings.theme, "system");
        assert!(!startup_settings.launch_at_login);
        let backup_path = PathBuf::from(backup_path.unwrap());
        assert!(!settings_path.exists());
        assert_eq!(fs::read(&backup_path).unwrap(), original);

        let updated = super::update_theme_in_dir(&directory, "light").unwrap();
        assert_eq!(updated.theme, "light");
        assert!(settings_path.is_file());
        assert_eq!(fs::read(&backup_path).unwrap(), original);

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn invalid_saved_profiles_are_preserved_in_the_recovery_backup() {
        let directory = temp_settings_dir();
        let settings_path = super::settings_file_path_for_dir(&directory);
        let original = br#"{"theme":"dark","syncs":[{"id":"duplicate"},{"id":"duplicate"}]}"#;
        fs::write(&settings_path, original).unwrap();

        let (settings, settings_are_valid, backup_path, _) =
            super::load_startup_settings_from_dir(&directory);

        assert!(settings_are_valid);
        assert_eq!(settings.theme, "system");
        let backup_path = PathBuf::from(backup_path.unwrap());
        assert!(!settings_path.exists());
        assert_eq!(fs::read(&backup_path).unwrap(), original);
        assert!(
            super::read_profiles_checked_from_dir(&directory)
                .unwrap()
                .is_empty()
        );

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn staging_cleans_up_only_files_it_created() {
        let directory = temp_settings_dir();
        let path = directory.join("data.tmp");
        let staged = super::StagedDataFile::write(&path, b"first").unwrap();
        assert!(matches!(
            super::StagedDataFile::write(&path, b"second"),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists
        ));
        assert_eq!(fs::read(&path).unwrap(), b"first");
        drop(staged);
        assert!(!path.exists());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn interrupted_settings_temp_does_not_replace_or_block_valid_settings() {
        let directory = temp_settings_dir();
        let settings_path = super::settings_file_path_for_dir(&directory);
        fs::write(&settings_path, br#"{"theme":"dark","language":"en"}"#).unwrap();
        // A reused process ID must not collide with an interrupted first save.
        let interrupted_temp = directory.join(format!(
            ".settings.json.update-{}-0.tmp",
            std::process::id()
        ));
        fs::write(&interrupted_temp, br#"{"theme":"light""#).unwrap();

        let loaded = super::read_settings_snapshot_from_dir(&directory).unwrap();
        assert_eq!(loaded.theme, "dark");
        assert_eq!(loaded.language.as_deref(), Some("en"));

        super::update_language_in_dir(&directory, "vi").unwrap();
        let saved = super::read_settings_snapshot_from_dir(&directory).unwrap();
        assert_eq!(saved.theme, "dark");
        assert_eq!(saved.language.as_deref(), Some("vi"));
        assert_eq!(fs::read(&interrupted_temp).unwrap(), br#"{"theme":"light""#);

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn updating_theme_preserves_legacy_and_unknown_settings() {
        let dir = temp_settings_dir();
        let original = br#"{"theme":"light","language":"vi","releaseNote":"keep this","syncs":[{"id":"profile-1","name":"Work backup","source":"C:/Source","destination":"D:/Destination","mode":"two-way","futureOption":true}]}"#;
        fs::write(dir.join("settings.json"), original).unwrap();

        let updated = super::update_theme_in_dir(&dir, "dark").unwrap();
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("settings.json")).unwrap()).unwrap();

        assert_eq!(updated.theme, "dark");
        assert_eq!(updated.language.as_deref(), Some("vi"));
        assert_eq!(saved["releaseNote"], "keep this");
        assert_eq!(saved["syncs"][0]["futureOption"], true);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn settings_updates_wait_for_other_settings_writes() {
        let directory = temp_settings_dir();
        fs::write(
            super::settings_file_path_for_dir(&directory),
            r#"{"language":"en","theme":"system"}"#,
        )
        .unwrap();

        let held_guard = super::SETTINGS_WRITE_LOCK.lock().unwrap();
        let worker_directory = directory.clone();
        let (started_sender, started_receiver) = mpsc::channel();
        let (result_sender, result_receiver) = mpsc::channel();
        let worker = thread::spawn(move || {
            started_sender.send(()).unwrap();
            let result = super::update_theme_in_dir(&worker_directory, "dark");
            result_sender.send(result.map(|_| ())).unwrap();
        });

        started_receiver
            .recv_timeout(Duration::from_secs(1))
            .unwrap();
        let completed_while_locked = result_receiver
            .recv_timeout(Duration::from_millis(100))
            .is_ok();
        drop(held_guard);

        if !completed_while_locked {
            result_receiver
                .recv_timeout(Duration::from_secs(1))
                .unwrap()
                .unwrap();
        }
        worker.join().unwrap();

        assert!(
            !completed_while_locked,
            "a settings update must wait until the active settings write completes"
        );
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(
                &fs::read(super::settings_file_path_for_dir(&directory)).unwrap()
            )
            .unwrap()["theme"],
            "dark"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn concurrent_settings_updates_preserve_both_preferences() {
        let directory = temp_settings_dir();

        for _ in 0..12 {
            fs::write(
                super::settings_file_path_for_dir(&directory),
                r#"{"language":"en","theme":"system"}"#,
            )
            .unwrap();

            let start = Arc::new(std::sync::Barrier::new(3));
            let theme_start = Arc::clone(&start);
            let theme_directory = directory.clone();
            let theme_update = thread::spawn(move || {
                theme_start.wait();
                super::update_theme_in_dir(&theme_directory, "dark")
            });
            let language_start = Arc::clone(&start);
            let language_directory = directory.clone();
            let language_update = thread::spawn(move || {
                language_start.wait();
                super::update_language_in_dir(&language_directory, "vi")
            });

            start.wait();
            theme_update.join().unwrap().unwrap();
            language_update.join().unwrap().unwrap();

            let saved: serde_json::Value = serde_json::from_slice(
                &fs::read(super::settings_file_path_for_dir(&directory)).unwrap(),
            )
            .unwrap();
            assert_eq!(saved["theme"], "dark");
            assert_eq!(saved["language"], "vi");
        }

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn mixed_settings_and_profile_writes_preserve_all_fields_after_reopen() {
        let workspace = temp_settings_dir();
        let directory = workspace.join("app-data");
        fs::create_dir(&directory).unwrap();
        fs::write(
            super::settings_file_path_for_dir(&directory),
            r#"{"customPreference":"keep","syncs":[]}"#,
        )
        .unwrap();

        let profile_roots = (0..40)
            .map(|index| {
                let source = workspace.join(format!("sources/source-{index}"));
                let destination = workspace.join(format!("destinations/destination-{index}"));
                fs::create_dir_all(&source).unwrap();
                fs::create_dir_all(&destination).unwrap();
                (source, destination)
            })
            .collect::<Vec<_>>();
        let start = Arc::new(std::sync::Barrier::new(6));

        let theme_start = Arc::clone(&start);
        let theme_directory = directory.clone();
        let themes = thread::spawn(move || {
            theme_start.wait();
            for index in 0..40 {
                let theme = if index % 2 == 0 { "dark" } else { "light" };
                super::update_theme_in_dir(&theme_directory, theme).unwrap();
            }
        });

        let language_start = Arc::clone(&start);
        let language_directory = directory.clone();
        let languages = thread::spawn(move || {
            language_start.wait();
            for index in 0..40 {
                let language = if index % 2 == 0 { "vi" } else { "en" };
                super::update_language_in_dir(&language_directory, language).unwrap();
            }
        });

        let user_preferences_start = Arc::clone(&start);
        let user_preferences_directory = directory.clone();
        let user_preferences = thread::spawn(move || {
            user_preferences_start.wait();
            for index in 0..40 {
                let locale = if index % 2 == 0 { "de-DE" } else { "en-US" };
                super::update_user_preferences_in_dir(
                    &user_preferences_directory,
                    index % 2 == 0,
                    Some(locale),
                )
                .unwrap();
            }
        });

        let application_preferences_start = Arc::clone(&start);
        let application_preferences_directory = directory.clone();
        let application_preferences = thread::spawn(move || {
            application_preferences_start.wait();
            for index in 0..40 {
                super::update_application_preferences_in_dir(
                    &application_preferences_directory,
                    index % 2 == 0,
                    index % 2 != 0,
                )
                .unwrap();
            }
        });

        let profile_start = Arc::clone(&start);
        let profile_directory = directory.clone();
        let profiles = thread::spawn(move || {
            profile_start.wait();
            for (index, (source, destination)) in profile_roots.into_iter().enumerate() {
                super::create_profile_in_dir(
                    &profile_directory,
                    test_profile_draft(format!("Profile {index}"), &source, &destination),
                )
                .unwrap();
            }
        });

        start.wait();
        themes.join().unwrap();
        languages.join().unwrap();
        user_preferences.join().unwrap();
        application_preferences.join().unwrap();
        profiles.join().unwrap();

        let reopened = super::read_settings_snapshot_from_dir(&directory).unwrap();
        let saved = super::read_settings_document(&directory).unwrap();
        assert_eq!(saved["customPreference"], "keep");
        assert_eq!(saved["syncs"].as_array().unwrap().len(), 40);
        assert!(matches!(reopened.theme.as_str(), "dark" | "light"));
        assert!(matches!(reopened.language.as_deref(), Some("en" | "vi")));
        assert!(matches!(
            reopened.format_locale.as_deref(),
            Some("de-DE" | "en-US")
        ));
        assert_eq!(
            super::read_profiles_checked_from_dir(&directory)
                .unwrap()
                .len(),
            40
        );

        fs::remove_dir_all(workspace).unwrap();
    }

    #[test]
    fn concurrent_profile_deletion_and_settings_updates_preserve_both_results() {
        let workspace = temp_settings_dir();
        let directory = workspace.join("app-data");
        fs::create_dir(&directory).unwrap();
        fs::write(
            super::settings_file_path_for_dir(&directory),
            r#"{"customPreference":"keep","syncs":[]}"#,
        )
        .unwrap();
        let source = workspace.join("source");
        let destination = workspace.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let profile = super::create_profile_in_dir(
            &directory,
            test_profile_draft("Delete me".to_string(), &source, &destination),
        )
        .unwrap();
        let start = Arc::new(std::sync::Barrier::new(3));

        let delete_start = Arc::clone(&start);
        let delete_directory = directory.clone();
        let profile_id = profile.id.clone();
        let deletion = thread::spawn(move || {
            delete_start.wait();
            super::delete_profile_in_dir(
                &delete_directory,
                &profile_id,
                &SyncRunRegistry::default(),
            )
            .unwrap();
        });

        let update_start = Arc::clone(&start);
        let update_directory = directory.clone();
        let update = thread::spawn(move || {
            update_start.wait();
            for index in 0..30 {
                super::update_user_preferences_in_dir(
                    &update_directory,
                    index % 2 == 0,
                    Some("fr-FR"),
                )
                .unwrap();
            }
        });

        start.wait();
        deletion.join().unwrap();
        update.join().unwrap();

        let saved = super::read_settings_document(&directory).unwrap();
        assert_eq!(saved["customPreference"], "keep");
        assert!(saved["syncs"].as_array().unwrap().is_empty());
        assert_eq!(saved["formatLocale"], "fr-FR");
        assert_eq!(
            super::read_profiles_checked_from_dir(&directory)
                .unwrap()
                .len(),
            0
        );

        fs::remove_dir_all(workspace).unwrap();
    }

    #[test]
    fn concurrent_profile_update_and_preference_changes_preserve_both_results() {
        let workspace = temp_settings_dir();
        let directory = workspace.join("app-data");
        fs::create_dir(&directory).unwrap();
        fs::write(
            super::settings_file_path_for_dir(&directory),
            r#"{"theme":"light","syncs":[]}"#,
        )
        .unwrap();
        let source = workspace.join("source");
        let destination = workspace.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let profile = super::create_profile_in_dir(
            &directory,
            test_profile_draft("Original name".to_string(), &source, &destination),
        )
        .unwrap();
        let mut settings = super::read_settings_document(&directory).unwrap();
        settings["syncs"][0]["customProfileField"] = serde_json::json!("preserve");
        super::write_settings_document(&directory, &settings).unwrap();
        let start = Arc::new(std::sync::Barrier::new(3));

        let profile_start = Arc::clone(&start);
        let profile_directory = directory.clone();
        let profile_source = source.clone();
        let profile_destination = destination.clone();
        let profile_id = profile.id.clone();
        let profile_update = thread::spawn(move || {
            profile_start.wait();
            super::update_profile_in_dir(
                &profile_directory,
                &profile_id,
                test_profile_draft(
                    "Updated name".to_string(),
                    &profile_source,
                    &profile_destination,
                ),
                &SyncRunRegistry::default(),
            )
            .unwrap();
        });

        let preferences_start = Arc::clone(&start);
        let preferences_directory = directory.clone();
        let preferences = thread::spawn(move || {
            preferences_start.wait();
            for index in 0..20 {
                super::update_theme_in_dir(
                    &preferences_directory,
                    if index % 2 == 0 { "dark" } else { "light" },
                )
                .unwrap();
            }
        });

        start.wait();
        profile_update.join().unwrap();
        preferences.join().unwrap();

        let saved = super::read_settings_document(&directory).unwrap();
        assert_eq!(saved["syncs"][0]["name"], "Updated name");
        assert_eq!(saved["syncs"][0]["customProfileField"], "preserve");
        assert_eq!(
            super::read_profiles_checked_from_dir(&directory).unwrap()[0].name,
            "Updated name"
        );
        assert!(matches!(saved["theme"].as_str(), Some("dark" | "light")));

        fs::remove_dir_all(workspace).unwrap();
    }

    #[test]
    fn legacy_import_racing_with_preferences_never_overwrites_the_winning_settings() {
        let directory = temp_settings_dir();
        let legacy_directory = directory.join("legacy");
        fs::create_dir_all(&legacy_directory).unwrap();
        let legacy_settings = legacy_directory.join("settings.json");
        let legacy_bytes =
            br#"{"theme":"dark","language":"vi","syncs":[],"legacyNote":"preserve"}"#;
        fs::write(&legacy_settings, legacy_bytes).unwrap();
        let target_directory = directory.join("target");
        fs::create_dir_all(&target_directory).unwrap();
        let start = Arc::new(std::sync::Barrier::new(3));

        let import_start = Arc::clone(&start);
        let import_source = legacy_settings.clone();
        let import_target = target_directory.clone();
        let import = thread::spawn(move || {
            import_start.wait();
            super::import_legacy_settings_file(&import_source, &import_target)
        });

        let update_start = Arc::clone(&start);
        let update_target = target_directory.clone();
        let update = thread::spawn(move || {
            update_start.wait();
            super::update_user_preferences_in_dir(&update_target, true, Some("de-DE"))
        });

        start.wait();
        let import_result = import.join().unwrap();
        let update_result = update.join().unwrap();
        assert!(update_result.is_ok());
        assert!(
            import_result.is_ok()
                || import_result.as_ref().unwrap_err().kind() == std::io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read(&legacy_settings).unwrap(), legacy_bytes);

        let saved = super::read_settings_document(&target_directory).unwrap();
        assert_eq!(saved["notificationsEnabled"], true);
        assert_eq!(saved["formatLocale"], "de-DE");
        if import_result.is_ok() {
            assert_eq!(saved["theme"], "dark");
            assert_eq!(saved["language"], "vi");
            assert_eq!(saved["legacyNote"], "preserve");
        }

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn asynchronous_settings_callers_share_the_writer_lock() {
        let directory = temp_settings_dir();
        fs::write(
            super::settings_file_path_for_dir(&directory),
            r#"{"theme":"system","language":"en","customPreference":"keep"}"#,
        )
        .unwrap();

        tauri::async_runtime::block_on(async {
            let tasks = (0..100)
                .map(|index| {
                    let directory = directory.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        if index % 2 == 0 {
                            super::update_theme_in_dir(&directory, "dark")
                        } else {
                            super::update_language_in_dir(&directory, "vi")
                        }
                    })
                })
                .collect::<Vec<_>>();
            for task in tasks {
                task.await.unwrap().unwrap();
            }
        });

        let saved = super::read_settings_document(&directory).unwrap();
        assert_eq!(saved["customPreference"], "keep");
        assert!(matches!(saved["theme"].as_str(), Some("system" | "dark")));
        assert!(matches!(saved["language"].as_str(), Some("en" | "vi")));
        assert_eq!(
            super::read_settings_snapshot_from_dir(&directory)
                .unwrap()
                .language
                .as_deref(),
            Some("vi")
        );

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn updating_language_preserves_legacy_and_unknown_settings() {
        let dir = temp_settings_dir();
        let original = br#"{"theme":"dark","language":"en","releaseNote":"keep this","syncs":[{"id":"profile-1","name":"Work backup","futureOption":true}]}"#;
        fs::write(dir.join("settings.json"), original).unwrap();

        let updated = super::update_language_in_dir(&dir, "vi").unwrap();
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("settings.json")).unwrap()).unwrap();

        assert_eq!(updated.language.as_deref(), Some("vi"));
        assert_eq!(updated.theme, "dark");
        assert_eq!(saved["releaseNote"], "keep this");
        assert_eq!(saved["syncs"][0]["futureOption"], true);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn creating_profile_preserves_unknown_settings_and_full_sync_options() {
        let workspace = temp_settings_dir();
        let dir = workspace.join("app-data");
        fs::create_dir(&dir).unwrap();
        let source = workspace.join("source");
        let destination = workspace.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(
            dir.join("settings.json"),
            r#"{"theme":"dark","customPreference":"preserve","syncs":[]}"#,
        )
        .unwrap();

        let created = super::create_profile_in_dir(
            &dir,
            super::ProfileDraft {
                name: "Archive".to_string(),
                source: source.to_string_lossy().into_owned(),
                destination: destination.to_string_lossy().into_owned(),
                mode: super::ProfileMode::TwoWay,
                include_subfolders: false,
                exclusions: "*.tmp".to_string(),
                include_patterns: "*.txt".to_string(),
                max_file_size_mb: 4.5,
                include_hidden: true,
                conflict_policy: super::ProfileConflictPolicy::KeepBoth,
                compare_mode: super::ProfileCompareMode::Content,
                auto_start: true,
                max_concurrent_files: 4,
            },
        )
        .unwrap();
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("settings.json")).unwrap()).unwrap();

        assert_eq!(created.name, "Archive");
        assert_eq!(created.mode, super::ProfileMode::TwoWay);
        assert_eq!(created.max_file_size_mb, 4.5);
        assert_eq!(saved["theme"], "dark");
        assert_eq!(saved["customPreference"], "preserve");
        assert_eq!(saved["syncs"][0]["includeSubfolders"], false);
        assert_eq!(saved["syncs"][0]["maxFileSizeMB"], 4.5);
        assert_eq!(saved["syncs"][0]["maxConcurrentFiles"], 4);
        fs::remove_dir_all(&workspace).unwrap();
    }

    #[test]
    fn profile_creation_rejects_overlapping_destinations_without_writing() {
        let workspace = temp_settings_dir();
        let dir = workspace.join("app-data");
        fs::create_dir(&dir).unwrap();
        let source_one = workspace.join("source-one");
        let source_two = workspace.join("source-two");
        let destination = workspace.join("destination");
        let nested_destination = destination.join("nested");
        fs::create_dir_all(&source_one).unwrap();
        fs::create_dir_all(&source_two).unwrap();
        fs::create_dir_all(&nested_destination).unwrap();
        fs::write(dir.join("settings.json"), r#"{"syncs":[]}"#).unwrap();

        super::create_profile_in_dir(&dir, profile_draft("First", &source_one, &destination))
            .unwrap();
        let result = super::create_profile_in_dir(
            &dir,
            profile_draft("Second", &source_two, &nested_destination),
        );
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("settings.json")).unwrap()).unwrap();

        assert_eq!(
            result.unwrap_err().kind(),
            std::io::ErrorKind::AlreadyExists
        );
        assert_eq!(saved["syncs"].as_array().unwrap().len(), 1);
        fs::remove_dir_all(&workspace).unwrap();
    }

    #[test]
    fn disabled_auto_start_can_be_saved_while_a_profile_root_is_unavailable() {
        let root = temp_settings_dir();
        let data = root.join("app-data");
        fs::create_dir(&data).unwrap();
        let source = root.join("source");
        fs::create_dir(&source).unwrap();
        let unavailable = root.join("not-a-directory");
        fs::write(&unavailable, b"fixture").unwrap();
        let destination = unavailable.join("sync-root");
        super::write_settings_document(
            &data,
            &serde_json::json!({"syncs":[ {
                "id": "offline", "name": "Old", "source": source,
                "destination": destination, "mode": "one-way", "autoStart": true,
            }]}),
        )
        .unwrap();
        let registry = SyncRunRegistry::default();
        let draft = profile_draft("Renamed", &source, &destination);
        let saved = super::update_profile_in_dir(&data, "offline", draft, &registry).unwrap();
        assert_eq!(saved.name, "Renamed");
        assert!(!saved.auto_start);
        assert_eq!(Path::new(&saved.destination), destination);
        let mut new_topology = profile_draft("Renamed", &source, &destination);
        new_topology.mode = super::ProfileMode::TwoWay;
        let refused =
            super::update_profile_in_dir(&data, "offline", new_topology, &registry).unwrap_err();
        assert_eq!(
            super::profile_command_error(refused),
            "profile_path_unverified"
        );
        let blocked = super::begin_validated_sync_run(&data, "offline", &registry).unwrap_err();
        assert_eq!(blocked, "profile_path_unverified");
        assert!(!registry.is_running("offline"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn save_rejects_live_data_overlap_but_allows_a_missing_disjoint_root() {
        let workspace = temp_settings_dir();
        let data = workspace.join("app-data");
        fs::create_dir(&data).unwrap();
        let source = workspace.join("source");
        let missing_disjoint = workspace.join("future-folder");
        let new_profile =
            super::create_profile_in_dir(&data, profile_draft("New", &source, &missing_disjoint))
                .unwrap();
        let unsafe_create = super::create_profile_in_dir(
            &data,
            profile_draft("Overlapping", &source, &data.join("future-folder")),
        )
        .unwrap_err();
        let unsafe_edit = super::update_profile_in_dir(
            &data,
            &new_profile.id,
            profile_draft("Overlapping", &data.join("history"), &missing_disjoint),
            &SyncRunRegistry::default(),
        )
        .unwrap_err();
        assert_eq!(
            super::profile_command_error(unsafe_create),
            "profile_data_overlap"
        );
        assert_eq!(
            super::profile_command_error(unsafe_edit),
            "profile_data_overlap"
        );
        assert_eq!(
            super::read_settings_document(&data).unwrap()["syncs"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        fs::remove_dir_all(workspace).unwrap();
    }

    #[test]
    fn profile_containing_app_data_never_reserves_a_run() {
        let root = temp_settings_dir();
        let source = root.join("source");
        let destination = root.join("destination");
        let data = destination.join("app-data");
        fs::create_dir(&source).unwrap();
        fs::create_dir_all(&data).unwrap();
        // Older settings can already contain an overlapping root.
        let profile =
            super::profile_value(profile_draft("Copy", &source, &destination), "legacy").unwrap();
        super::write_settings_document(&data, &serde_json::json!({"syncs": [profile]})).unwrap();
        let registry = SyncRunRegistry::default();

        let error = super::begin_validated_sync_run(&data, "legacy", &registry).unwrap_err();
        assert_eq!(error, "profile_data_overlap");
        assert!(!registry.is_running("legacy"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reconciliation_checks_data_overlap_before_a_direction_can_scan_or_write() {
        let workspace = temp_settings_dir();
        let source = workspace.join("source");
        let destination = workspace.join("destination");
        let data = source.join("app-data");
        fs::create_dir_all(&data).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let source = source.to_string_lossy();
        let destination = destination.to_string_lossy();
        let options = super::sync::TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: true,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: vec![],
            include_patterns: vec![],
            cancellation: None,
        };
        for (source, destination) in [(&source, &destination), (&destination, &source)] {
            let plan = super::ProfileReconcilePlan {
                #[cfg(windows)]
                expected_volumes: None,
                data_directory: Some(&data),
                source,
                destination,
                mode: super::ProfileMode::TwoWay,
                comparison_mode: super::sync::ComparisonMode::Content,
                conflict_policy: super::sync::ConflictPolicy::Newest,
                options: &options,
            };
            let error = plan
                .reconcile(
                    &super::sync::ScanScope::All,
                    &mut |_| panic!("protected profile must not report file activity"),
                    &mut |_| panic!("protected profile must not traverse sync roots"),
                )
                .unwrap_err();
            assert_eq!(super::profile_command_error(error), "profile_data_overlap");
        }
        fs::remove_dir_all(workspace).unwrap();
    }

    #[test]
    fn saved_unverified_root_does_not_block_a_disjoint_stopped_profile() {
        let workspace = temp_settings_dir();
        let dir = workspace.join("app-data");
        fs::create_dir(&dir).unwrap();
        fs::create_dir(workspace.join("target-two")).unwrap();
        fs::create_dir(workspace.join("source-two")).unwrap();
        let existing = serde_json::json!({"syncs": [{
            "id": "existing",
            "source": workspace.join("source-one"),
            "destination": "unresolved-relative-folder",
            "mode": "one-way"
        }]});
        super::write_settings_document(&dir, &existing).unwrap();
        let draft = profile_draft(
            "New",
            &workspace.join("source-two"),
            &workspace.join("target-two"),
        );
        let profile = super::create_profile_in_dir(&dir, draft).unwrap();
        let registry = SyncRunRegistry::default();
        assert!(super::begin_validated_sync_run(&dir, &profile.id, &registry).is_ok());
        fs::remove_dir_all(workspace).unwrap();
    }

    #[test]
    fn active_unverified_root_prevents_a_new_run_reservation() {
        let dir = temp_settings_dir();
        let settings = serde_json::json!({"syncs": [
            {
                "id": "existing",
                "source": dir.join("source-one"),
                "destination": "unresolved-relative-folder",
                "mode": "one-way"
            },
            {
                "id": "next",
                "name": "New",
                "source": dir.join("source-two"),
                "destination": dir.join("target-two"),
                "mode": "one-way"
            }
        ]});
        super::write_settings_document(&dir, &settings).unwrap();
        let registry = SyncRunRegistry::default();
        let _existing = registry.begin("existing").unwrap();
        let blocked = super::begin_validated_sync_run(&dir, "next", &registry);
        fs::remove_dir_all(dir).unwrap();
        assert_eq!(blocked.unwrap_err(), "profile_path_unverified");
        assert!(!registry.is_running("next"));
    }

    #[test]
    fn known_destination_is_checked_even_without_a_resolvable_source() {
        let dir = temp_settings_dir();
        let destination = dir.join("target");
        let settings = serde_json::json!({"syncs": [{
            "id": "existing",
            "source": "unresolved-relative-folder",
            "destination": destination,
            "mode": "one-way"
        }]});
        let draft = profile_draft("New", &dir.join("source"), &destination.join("nested"));
        let next = super::profile_value(draft, "next").unwrap();

        let conflicted = super::validate_profile_conflicts(&settings, &next, None);
        let self_edit = super::validate_profile_conflicts(&settings, &next, Some("existing"));
        fs::remove_dir_all(dir).unwrap();
        let error = conflicted.unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(error.to_string(), "profile paths overlap another profile");
        assert!(self_edit.is_ok());
    }

    #[test]
    fn profile_creation_prevents_either_two_way_profile_from_writing_into_shared_source() {
        for first_is_two_way in [false, true] {
            let workspace = temp_settings_dir();
            let dir = workspace.join("app-data");
            fs::create_dir(&dir).unwrap();
            let source = workspace.join("source");
            let nested_source = source.join("nested");
            fs::create_dir_all(&nested_source).unwrap();
            let mut first = profile_draft("First", &source, &workspace.join("target-one"));
            let mut second = profile_draft("Second", &nested_source, &workspace.join("target-two"));
            if first_is_two_way {
                first.mode = super::ProfileMode::TwoWay;
            } else {
                second.mode = super::ProfileMode::TwoWay;
            }
            super::create_profile_in_dir(&dir, first).unwrap();
            let result = super::create_profile_in_dir(&dir, second);
            fs::remove_dir_all(workspace).unwrap();
            assert_eq!(
                result.unwrap_err().kind(),
                std::io::ErrorKind::AlreadyExists
            );
        }
    }

    #[test]
    fn one_way_profiles_can_share_a_read_only_source() {
        let workspace = temp_settings_dir();
        let dir = workspace.join("app-data");
        fs::create_dir(&dir).unwrap();
        let source = workspace.join("source");
        fs::create_dir_all(&source).unwrap();
        super::create_profile_in_dir(
            &dir,
            profile_draft("First", &source, &workspace.join("target-one")),
        )
        .unwrap();
        let second = super::create_profile_in_dir(
            &dir,
            profile_draft("Second", &source, &workspace.join("target-two")),
        );
        fs::remove_dir_all(workspace).unwrap();
        assert!(second.is_ok());
    }

    #[test]
    fn active_profile_keeps_validated_snapshot_and_rejects_mutations() {
        let workspace = temp_settings_dir();
        let directory = workspace.join("app-data");
        fs::create_dir(&directory).unwrap();
        fs::create_dir(workspace.join("target")).unwrap();
        let source = workspace.join("source");
        let target = workspace.join("target");
        fs::create_dir_all(&source).unwrap();
        let registry = SyncRunRegistry::default();
        let profile =
            super::create_profile_in_dir(&directory, profile_draft("Original", &source, &target))
                .unwrap();
        let start = super::begin_validated_sync_run(&directory, &profile.id, &registry).unwrap();
        assert_eq!(start.profile.name.as_deref(), Some("Original"));
        let baseline = fs::read(directory.join("settings.json")).unwrap();
        let edit = super::update_profile_in_dir(
            &directory,
            &profile.id,
            profile_draft("New name", &source, &target),
            &registry,
        )
        .unwrap_err();
        let delete = super::delete_profile_in_dir(&directory, &profile.id, &registry).unwrap_err();
        assert_eq!(super::profile_command_error(edit), "profile_running");
        assert_eq!(super::profile_command_error(delete), "profile_running");
        assert_eq!(fs::read(directory.join("settings.json")).unwrap(), baseline);
        registry.finish(&profile.id, &start.cancellation);
        super::update_profile_in_dir(
            &directory,
            &profile.id,
            profile_draft("New name", &source, &target),
            &registry,
        )
        .unwrap();
        assert_eq!(start.profile.name.as_deref(), Some("Original"));
        let next = super::begin_validated_sync_run(&directory, &profile.id, &registry).unwrap();
        assert_eq!(next.profile.name.as_deref(), Some("New name"));
        registry.finish(&profile.id, &next.cancellation);
        super::delete_profile_in_dir(&directory, &profile.id, &registry).unwrap();
        fs::remove_dir_all(workspace).unwrap();
    }

    #[test]
    fn legacy_publish_does_not_overwrite_an_existing_target() {
        let directory = temp_settings_dir();
        let staged = directory.join("staged.json");
        let target = directory.join("settings.json");
        fs::write(&staged, b"new").unwrap();
        fs::write(&target, b"original").unwrap();
        assert_eq!(
            super::publish_new_settings_file(&staged, &target)
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::AlreadyExists,
        );
        assert_eq!(fs::read(&staged).unwrap(), b"new");
        assert_eq!(fs::read(&target).unwrap(), b"original");
        let fresh = directory.join("fresh.json");
        super::publish_new_settings_file(&staged, &fresh).unwrap();
        assert_eq!(fs::read(fresh).unwrap(), b"new");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn starting_a_persisted_overlapping_profile_does_not_register_a_run() {
        let dir = temp_settings_dir();
        let source = dir.join("source");
        fs::create_dir_all(&source).unwrap();
        let mut first = profile_draft("First", &source, &dir.join("target-one"));
        first.mode = super::ProfileMode::TwoWay;
        let first = super::profile_value(first, "first").unwrap();
        let second = super::profile_value(
            profile_draft("Second", &source, &dir.join("target-two")),
            "second",
        )
        .unwrap();
        super::write_settings_document(&dir, &serde_json::json!({ "syncs": [first, second] }))
            .unwrap();
        let registry = SyncRunRegistry::default();
        let result = super::begin_validated_sync_run(&dir, "second", &registry);
        fs::remove_dir_all(dir).unwrap();
        assert_eq!(result.unwrap_err(), "profile_path_conflict");
        assert!(!registry.is_running("second"));
    }

    #[test]
    fn profile_validation_rejects_oversized_and_control_character_inputs() {
        let dir = temp_settings_dir();
        let source = dir.join("source");
        let destination = dir.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();

        let mut relative_path = profile_draft("Archive", &source, &destination);
        relative_path.source = "relative/source".to_string();
        assert_eq!(
            super::profile_value(relative_path, "profile-1")
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidInput
        );

        let mut oversized_path = profile_draft("Archive", &source, &destination);
        oversized_path.source = format!("C:\\{}", "s".repeat(super::MAX_PROFILE_PATH_UTF16_UNITS));
        assert_eq!(
            super::profile_value(oversized_path, "profile-1")
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidInput
        );

        let mut oversized_pattern = profile_draft("Archive", &source, &destination);
        oversized_pattern.exclusions = "*".repeat(super::MAX_PROFILE_PATTERN_CHARS + 1);
        assert_eq!(
            super::profile_value(oversized_pattern, "profile-1")
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidInput
        );

        let mut nul_path = profile_draft("Archive", &source, &destination);
        nul_path.source.push('\0');
        assert_eq!(
            super::profile_value(nul_path, "profile-1")
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidInput
        );

        let mut control_character_name = profile_draft("Archive", &source, &destination);
        control_character_name.name = "Archive\nHidden".to_string();
        assert_eq!(
            super::profile_value(control_character_name, "profile-1")
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidInput
        );

        let mut invalid_worker_count = profile_draft("Archive", &source, &destination);
        invalid_worker_count.max_concurrent_files = 3;
        assert_eq!(
            super::profile_value(invalid_worker_count, "profile-1")
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidInput
        );

        let mut negative_size_limit = profile_draft("Archive", &source, &destination);
        negative_size_limit.max_file_size_mb = -1.0;
        assert_eq!(
            super::profile_value(negative_size_limit, "profile-1")
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidInput
        );

        let mut non_finite_size_limit = profile_draft("Archive", &source, &destination);
        non_finite_size_limit.max_file_size_mb = f64::NAN;
        assert_eq!(
            super::profile_value(non_finite_size_limit, "profile-1")
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidInput
        );

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn profile_ipc_payload_rejects_invalid_enum_and_primitive_types() {
        let valid = serde_json::json!({
            "name": "Archive",
            "source": "C:/Source",
            "destination": "D:/Destination",
            "mode": "one-way",
            "includeSubfolders": true,
            "exclusions": "*.tmp",
            "includePatterns": "*.txt",
            "maxFileSizeMB": 0.0,
            "includeHidden": false,
            "conflictPolicy": "newest",
            "compareMode": "fast",
            "autoStart": false,
            "maxConcurrentFiles": 8
        });
        assert!(serde_json::from_value::<super::ProfileDraft>(valid.clone()).is_ok());

        for (field, invalid_value) in [
            ("mode", serde_json::json!("mirror")),
            ("conflictPolicy", serde_json::json!("overwrite")),
            ("compareMode", serde_json::json!("metadata")),
            ("includeHidden", serde_json::json!("false")),
            ("maxConcurrentFiles", serde_json::json!(8.5)),
            ("maxFileSizeMB", serde_json::json!("unlimited")),
        ] {
            let mut payload = valid.clone();
            payload[field] = invalid_value;
            assert!(
                serde_json::from_value::<super::ProfileDraft>(payload).is_err(),
                "field {field} should reject an invalid IPC value"
            );
        }
    }

    #[test]
    fn sync_start_revalidates_profiles_loaded_from_persisted_settings() {
        let dir = temp_settings_dir();
        let source = dir.join("source");
        let destination = dir.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let settings = serde_json::json!({
            "syncs": [{
                "id": "profile-1",
                "name": "Archive",
                "source": source,
                "destination": destination,
                "mode": "one-way",
                "includeSubfolders": true,
                "exclusions": "*".repeat(super::MAX_PROFILE_PATTERN_CHARS + 1),
                "includePatterns": "",
                "maxFileSizeMB": 0,
                "includeHidden": false,
                "conflictPolicy": "newest",
                "compareMode": "fast",
                "autoStart": true,
                "maxConcurrentFiles": 8
            }]
        });
        fs::write(
            dir.join("settings.json"),
            serde_json::to_vec(&settings).unwrap(),
        )
        .unwrap();

        let error = super::validate_profile_for_start(&dir, "profile-1", &[]).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn history_query_pages_legacy_events_through_sqlite() {
        let dir = temp_settings_dir();
        let events = (0..26)
            .map(|index| {
                serde_json::json!({
                    "eventId": format!("history-{index:02}"),
                    "level": "success",
                    "operation": "copy",
                    "messageKey": "copiedFile",
                    "syncId": "profile-1",
                    "syncName": "Archive",
                    "filePath": format!("C:/Source/report-{index}.txt"),
                    "detail": format!("report-{index}.txt"),
                    "bytes": 12,
                    "time": format!("2026-04-05T06:07:{index:02}Z")
                })
            })
            .collect::<Vec<_>>();
        fs::write(
            dir.join("history.json"),
            serde_json::to_vec(&events).unwrap(),
        )
        .unwrap();

        let page = super::query_history_from_dir(
            &dir,
            super::history_store::HistoryFilters {
                level: Some("success".to_string()),
                sync_id: Some("profile-1".to_string()),
                query: Some("REPORT".to_string()),
                ..super::history_store::HistoryFilters::default()
            },
            super::history_store::HistoryQueryOptions {
                page: 2,
                limit: 25,
                ..super::history_store::HistoryQueryOptions::default()
            },
        )
        .unwrap();

        assert_eq!(page.summary.events, 26);
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0]["eventId"], "history-00");
        assert_eq!(page.first_item, 26);
        assert_eq!(page.last_item, 26);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn history_query_applies_file_activity_and_size_column_filters() {
        let dir = temp_settings_dir();
        let events = [
            serde_json::json!({
                "eventId": "matching-event",
                "level": "success",
                "operation": "copy",
                "messageKey": "copiedFile",
                "syncId": "profile-1",
                "syncName": "Archive",
                "filePath": "C:/Source/Target.TXT",
                "message": "Fixture copied",
                "detail": "Copied file",
                "bytes": 1_048_576,
                "time": "2026-04-05T06:07:08Z"
            }),
            serde_json::json!({
                "eventId": "other-event",
                "level": "success",
                "operation": "copy",
                "messageKey": "copiedFile",
                "syncId": "profile-1",
                "syncName": "Archive",
                "filePath": "C:/Source/notes.txt",
                "message": "Fixture copied",
                "detail": "Copied file",
                "bytes": 5,
                "time": "2026-04-05T06:07:09Z"
            }),
        ];
        fs::write(
            dir.join("history.json"),
            serde_json::to_vec(&events).unwrap(),
        )
        .unwrap();

        let page = super::query_history_from_dir(
            &dir,
            super::history_store::HistoryFilters {
                file_query: Some("target".to_string()),
                activity_query: Some("Đã sao chép tệp".to_string()),
                localized_activity_message_keys: vec!["copiedFile".to_string()],
                min_bytes: Some(1_048_576),
                max_bytes: Some(1_048_576),
                ..super::history_store::HistoryFilters::default()
            },
            super::history_store::HistoryQueryOptions {
                page: 1,
                limit: 25,
                ..super::history_store::HistoryQueryOptions::default()
            },
        )
        .unwrap();

        assert_eq!(page.summary.events, 1);
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0]["eventId"], "matching-event");

        let invalid_range = super::query_history_from_dir(
            &dir,
            super::history_store::HistoryFilters {
                min_bytes: Some(10),
                max_bytes: Some(5),
                ..super::history_store::HistoryFilters::default()
            },
            super::history_store::HistoryQueryOptions::default(),
        )
        .unwrap_err();
        assert_eq!(
            super::history_query_error(invalid_range),
            "history_filter_invalid"
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn sync_summary_is_recorded_in_history_with_profile_identity() {
        let dir = temp_settings_dir();
        fs::write(
            dir.join("settings.json"),
            r#"{"syncs":[{"id":"profile-1","name":"Archive"}]}"#,
        )
        .unwrap();
        let summary = super::SyncRunSummary {
            total: 3,
            scanned: 3,
            entries_scanned: 3,
            copied: 2,
            unchanged: 1,
            timestamp_updated: 0,
            skipped: 0,
            filtered: 0,
            oversized: 0,
            errors: 0,
            bytes_copied: 128,
            watchers_degraded: 0,
            cancelled: true,
        };

        super::record_sync_summary(&dir, "profile-1", &summary).unwrap();
        let store = super::HistoryStore::open(dir.join("history.sqlite"), dir.join("history.json"))
            .unwrap();
        let events = store.recent(10).unwrap();

        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["syncId"], "profile-1");
        assert_eq!(events[0]["syncName"], "Archive");
        assert_eq!(events[0]["messageKey"], "syncCancelled");
        assert_eq!(events[0]["scanned"], 3);
        assert_eq!(events[0]["copied"], 2);
        assert_eq!(events[0]["watchersDegraded"], 0);
        drop(store);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn sync_summary_records_success_and_warning_outcomes_and_profile_fallback() {
        let dir = temp_settings_dir();
        fs::write(
            dir.join("settings.json"),
            r#"{"syncs":[{"id":"profile-1","name":"Archive"}]}"#,
        )
        .unwrap();
        let summary = |copied, skipped, errors| super::SyncRunSummary {
            total: 3,
            scanned: 3,
            entries_scanned: 3,
            copied,
            unchanged: 0,
            timestamp_updated: 0,
            skipped,
            filtered: 0,
            oversized: 0,
            errors,
            bytes_copied: 64,
            watchers_degraded: 0,
            cancelled: false,
        };

        super::record_sync_summary(&dir, "profile-1", &summary(3, 0, 0)).unwrap();
        super::record_sync_summary(&dir, "profile-1", &summary(2, 0, 1)).unwrap();
        super::record_sync_summary(&dir, "missing-profile", &summary(1, 2, 0)).unwrap();
        let store =
            HistoryStore::open(dir.join("history.sqlite"), dir.join("history.json")).unwrap();
        let events = store.recent(10).unwrap();

        assert!(events.iter().any(|event| {
            event["level"] == "success"
                && event["messageKey"] == "syncCompleted"
                && event["syncName"] == "Archive"
        }));
        assert!(events.iter().any(|event| {
            event["level"] == "warning"
                && event["messageKey"] == "syncCompletedWithErrors"
                && event["syncName"] == "Archive"
        }));
        assert!(events.iter().any(|event| {
            event["level"] == "warning"
                && event["messageKey"] == "syncCompleted"
                && event["syncName"] == "missing-profile"
        }));
        drop(store);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn startup_failures_and_settings_recovery_are_recorded_in_history() {
        let dir = temp_settings_dir();
        fs::write(
            dir.join("settings.json"),
            r#"{"syncs":[{"id":"profile-1","name":"Archive"}]}"#,
        )
        .unwrap();

        super::record_auto_start_failure(&dir, "profile-1").unwrap();
        super::record_auto_start_failure(&dir, "missing-profile").unwrap();
        super::record_settings_recovery(&dir, "C:/OneSync/settings.json.corrupt").unwrap();
        let store =
            HistoryStore::open(dir.join("history.sqlite"), dir.join("history.json")).unwrap();
        let events = store.recent(10).unwrap();

        assert!(events.iter().any(|event| {
            event["messageKey"] == "autoStartFailed"
                && event["syncId"] == "profile-1"
                && event["syncName"] == "Archive"
                && event["level"] == "error"
        }));
        assert!(events.iter().any(|event| {
            event["messageKey"] == "autoStartFailed"
                && event["syncId"] == "missing-profile"
                && event["syncName"] == "missing-profile"
        }));
        assert!(events.iter().any(|event| {
            event["messageKey"] == "settingsRecovered"
                && event["detail"] == "C:/OneSync/settings.json.corrupt"
                && event["level"] == "warning"
        }));
        drop(store);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn command_errors_map_to_stable_public_codes() {
        use std::io::{Error, ErrorKind};

        assert_eq!(
            super::profile_command_error(Error::from(ErrorKind::NotFound)),
            "profile_not_found"
        );
        assert_eq!(
            super::profile_command_error(Error::from(ErrorKind::InvalidInput)),
            "profile_invalid"
        );
        assert_eq!(
            super::profile_command_error(Error::from(ErrorKind::InvalidData)),
            "settings_invalid"
        );
        assert_eq!(
            super::profile_command_error(Error::from(ErrorKind::AlreadyExists)),
            "profile_path_conflict"
        );
        assert_eq!(
            super::profile_command_error(Error::from(ErrorKind::Other)),
            "profile_save_failed"
        );

        let invalid_scope =
            rusqlite::Error::ToSqlConversionFailure(Box::new(Error::from(ErrorKind::InvalidInput)));
        assert_eq!(
            super::history_query_error(invalid_scope),
            "history_filter_invalid"
        );
        let invalid_scope =
            rusqlite::Error::ToSqlConversionFailure(Box::new(Error::from(ErrorKind::InvalidInput)));
        assert_eq!(
            super::history_delete_error(invalid_scope),
            "history_delete_scope_invalid"
        );
        assert_eq!(
            super::history_delete_error(rusqlite::Error::InvalidQuery),
            "history_delete_failed"
        );
        assert_eq!(super::open_path_error("access denied"), "file_open_failed");
    }

    #[test]
    fn open_synced_file_validator_accepts_recorded_file() {
        let dir = temp_settings_dir();
        let source_directory = dir.join("source");
        let destination_directory = dir.join("destination");
        fs::create_dir_all(&source_directory).unwrap();
        fs::create_dir_all(&destination_directory).unwrap();
        let recorded_file = source_directory.join("recorded.txt");
        let unrecorded_file = dir.join("unrecorded.txt");
        fs::write(&recorded_file, b"recorded").unwrap();
        fs::write(&unrecorded_file, b"not recorded").unwrap();
        super::write_settings_document(
            &dir,
            &serde_json::json!({
                "syncs": [{
                    "id": "profile-1",
                    "source": source_directory.to_string_lossy(),
                    "destination": destination_directory.to_string_lossy()
                }]
            }),
        )
        .unwrap();
        let store =
            HistoryStore::open(dir.join("history.sqlite"), dir.join("history.json")).unwrap();
        store
            .insert(&serde_json::json!({
                "eventId": "recorded-copy",
                "time": "2026-04-05T06:07:08Z",
                "syncId": "profile-1",
                "level": "success",
                "operation": "copy",
                "messageKey": "copiedFile",
                "filePath": recorded_file.to_string_lossy(),
            }))
            .unwrap();
        drop(store);

        assert_eq!(
            super::synced_file_path_for_open(&dir, &recorded_file.to_string_lossy()).unwrap(),
            fs::canonicalize(&recorded_file).unwrap()
        );
        assert!(
            super::synced_file_path_for_open(&dir, &unrecorded_file.to_string_lossy()).is_err()
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn open_synced_file_rejects_unrecorded_paths() {
        let dir = temp_settings_dir();
        let unrecorded_file = dir.join("unrecorded.txt");
        fs::write(&unrecorded_file, b"not recorded").unwrap();

        assert!(
            super::synced_file_path_for_open(&dir, &unrecorded_file.to_string_lossy()).is_err()
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn open_synced_file_rejects_relative_empty_and_nul_paths() {
        let dir = temp_settings_dir();
        let relative = super::synced_file_path_for_open(&dir, "relative.txt").unwrap_err();
        let empty = super::synced_file_path_for_open(&dir, "  ").unwrap_err();
        let nul = format!("{}\0hidden", dir.join("file.txt").to_string_lossy());
        let nul = super::synced_file_path_for_open(&dir, &nul).unwrap_err();

        assert_eq!(relative.kind(), std::io::ErrorKind::InvalidInput);
        assert_eq!(empty.kind(), std::io::ErrorKind::InvalidInput);
        assert_eq!(nul.kind(), std::io::ErrorKind::InvalidInput);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn open_synced_file_rejects_missing_or_non_file_paths() {
        let dir = temp_settings_dir();
        let recorded_directory = dir.join("recorded-directory");
        let missing_file = dir.join("missing.txt");
        fs::create_dir_all(&recorded_directory).unwrap();
        let store =
            HistoryStore::open(dir.join("history.sqlite"), dir.join("history.json")).unwrap();
        store
            .insert(&serde_json::json!({
                "eventId": "recorded-directory",
                "time": "2026-04-05T06:07:08Z",
                "level": "success",
                "operation": "copy",
                "filePath": recorded_directory.to_string_lossy(),
            }))
            .unwrap();
        store
            .insert(&serde_json::json!({
                "eventId": "recorded-missing-file",
                "time": "2026-04-05T06:07:08Z",
                "level": "success",
                "operation": "copy",
                "filePath": missing_file.to_string_lossy(),
            }))
            .unwrap();
        drop(store);

        assert!(
            super::synced_file_path_for_open(&dir, &recorded_directory.to_string_lossy()).is_err()
        );
        assert!(super::synced_file_path_for_open(&dir, &missing_file.to_string_lossy()).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn updating_profile_preserves_unknown_profile_fields() {
        let workspace = temp_settings_dir();
        let dir = workspace.join("app-data");
        fs::create_dir(&dir).unwrap();
        let source = workspace.join("source");
        let destination = workspace.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(
            dir.join("settings.json"),
            serde_json::json!({
                "customPreference": "preserve",
                "syncs": [{
                    "id": "profile-1",
                    "name": "Old name",
                    "source": source,
                    "destination": destination,
                    "mode": "one-way",
                    "futureProfileOption": { "keep": true }
                }]
            })
            .to_string(),
        )
        .unwrap();

        let updated = super::update_profile_in_dir(
            &dir,
            "profile-1",
            super::ProfileDraft {
                name: "New name".to_string(),
                source: source.to_string_lossy().into_owned(),
                destination: destination.to_string_lossy().into_owned(),
                mode: super::ProfileMode::TwoWay,
                include_subfolders: true,
                exclusions: String::new(),
                include_patterns: String::new(),
                max_file_size_mb: 0.0,
                include_hidden: false,
                conflict_policy: super::ProfileConflictPolicy::Newest,
                compare_mode: super::ProfileCompareMode::Fast,
                auto_start: false,
                max_concurrent_files: 8,
            },
            &SyncRunRegistry::default(),
        )
        .unwrap();
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("settings.json")).unwrap()).unwrap();

        assert_eq!(updated.name, "New name");
        assert_eq!(updated.mode, super::ProfileMode::TwoWay);
        assert_eq!(saved["customPreference"], "preserve");
        assert_eq!(saved["syncs"][0]["futureProfileOption"]["keep"], true);
        fs::remove_dir_all(&workspace).unwrap();
    }

    #[test]
    fn deleting_profile_keeps_other_profiles_and_settings() {
        let dir = temp_settings_dir();
        fs::write(
            dir.join("settings.json"),
            r#"{"customPreference":"preserve","syncs":[{"id":"profile-1","name":"Remove me"},{"id":"profile-2","name":"Keep me","futureOption":true}]}"#,
        )
        .unwrap();

        super::delete_profile_in_dir(&dir, "profile-1", &SyncRunRegistry::default()).unwrap();
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("settings.json")).unwrap()).unwrap();

        assert_eq!(saved["customPreference"], "preserve");
        assert_eq!(saved["syncs"].as_array().unwrap().len(), 1);
        assert_eq!(saved["syncs"][0]["id"], "profile-2");
        assert_eq!(saved["syncs"][0]["futureOption"], true);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn legacy_setup_data_is_detected_only_when_tauri_setup_data_is_uninitialized() {
        let root = temp_settings_dir();
        let legacy_directory = root.join("com.onesync.desktop");
        let tauri_directory = root.join("OneSync");
        fs::create_dir_all(&legacy_directory).unwrap();
        fs::create_dir_all(&tauri_directory).unwrap();
        let legacy_settings = legacy_directory.join("settings.json");
        fs::write(&legacy_settings, br#"{"syncs":[]}"#).unwrap();

        assert_eq!(
            super::detect_legacy_settings_path(
                &tauri_directory,
                std::slice::from_ref(&legacy_directory),
                false
            ),
            Some(legacy_settings.clone())
        );
        assert_eq!(
            super::detect_legacy_settings_path(
                &tauri_directory,
                std::slice::from_ref(&legacy_directory),
                true
            ),
            None
        );

        fs::write(tauri_directory.join("settings.json"), br#"{"syncs":[]}"#).unwrap();
        assert_eq!(
            super::detect_legacy_settings_path(
                &tauri_directory,
                std::slice::from_ref(&legacy_directory),
                false
            ),
            None
        );

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn legacy_settings_import_preserves_bytes_and_is_idempotent() {
        let dir = temp_settings_dir();
        let legacy_file = dir.join("legacy-settings.json");
        let target_dir = dir.join("tauri-data");
        fs::create_dir_all(&target_dir).unwrap();
        let legacy_bytes = br#"{"theme":"dark","language":"vi","syncs":[{"id":"profile-1","name":"Work backup","source":"C:/Source","destination":"D:/Destination","mode":"two-way"}]}"#;
        fs::write(&legacy_file, legacy_bytes).unwrap();

        let imported = import_legacy_settings_file(&legacy_file, &target_dir).unwrap();
        let repeated = import_legacy_settings_file(&legacy_file, &target_dir).unwrap();

        assert_eq!(imported.theme, "dark");
        assert_eq!(imported.language.as_deref(), Some("vi"));
        assert_eq!(repeated.theme, "dark");
        assert_eq!(
            fs::read(target_dir.join("settings.json")).unwrap(),
            legacy_bytes
        );
        assert_eq!(read_profiles_from_dir(&target_dir).len(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn repaired_legacy_history_retries_report_bad_rows_without_duplicating_good_rows() {
        let root = temp_settings_dir();
        let legacy = root.join("legacy");
        let target = root.join("target");
        fs::create_dir_all(&legacy).unwrap();
        let settings = legacy.join("settings.json");
        fs::write(&settings, b"{}").unwrap();
        let history = legacy.join("history.json");
        let good = serde_json::json!({"time": "2026-01-03T03:04:05Z", "message": "first"});
        let repaired = serde_json::json!({"time": "2026-01-03T03:04:05Z", "message": "second"});
        fs::write(
            &history,
            serde_json::to_vec(&serde_json::json!([
                &good, null, {"time": "2026-02-30T03:04:05Z"}
            ]))
            .unwrap(),
        )
        .unwrap();
        let stats = super::SyncStatsStore::open(&target, &super::DashboardStats::default());
        let first = super::import_legacy_bundle(&settings, &target, &stats).unwrap();
        assert_eq!(first.history_events_imported, 1);
        assert_eq!(first.history_rows_rejected, 2);
        assert!(first.history_import_incomplete);
        assert_eq!(first.sync_stats_status, super::LegacyStatsImport::Missing);

        fs::write(&history, serde_json::to_vec(&[good, repaired]).unwrap()).unwrap();
        let second = super::import_legacy_bundle(&settings, &target, &stats).unwrap();
        assert_eq!(second.history_events_imported, 1);
        assert_eq!(second.history_rows_rejected, 0);
        assert_eq!(second.history_json_rows_already_processed, 1);
        assert!(!second.history_import_incomplete);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_import_reports_partial_history_and_retries_without_duplicates() {
        let root = temp_settings_dir();
        let legacy = root.join("legacy");
        let target = root.join("target");
        fs::create_dir_all(&legacy).unwrap();
        let settings = legacy.join("settings.json");
        let settings_bytes = serde_json::to_vec(&serde_json::json!({
            "syncs": [{
                "id": "legacy-profile",
                "name": "Legacy profile",
                "source": root.join("source"),
                "destination": root.join("destination")
            }]
        }))
        .unwrap();
        fs::write(&settings, &settings_bytes).unwrap();
        fs::write(legacy.join("history.json"), b"{not-recoverable").unwrap();
        let valid_entry = serde_json::json!({
            "eventId": "valid-sqlite-record",
            "time": "2026-01-03T03:04:05Z",
            "level": "info"
        });
        {
            let source =
                HistoryStore::open(legacy.join("history.sqlite"), legacy.join("unused.json"))
                    .unwrap();
            source.insert(&valid_entry).unwrap();
        }
        let stats = super::SyncStatsStore::open(&target, &super::DashboardStats::default());
        let first = super::import_legacy_bundle(&settings, &target, &stats).unwrap();
        assert_eq!(first.profiles_imported, 1);
        assert_eq!(first.history_events_imported, 1);
        assert!(first.history_import_incomplete);
        assert_eq!(fs::read(&settings).unwrap(), settings_bytes);
        assert_eq!(
            fs::read(legacy.join("history.json")).unwrap(),
            b"{not-recoverable"
        );

        fs::write(
            legacy.join("history.json"),
            br#"[{"eventId":"recovered-json-record","time":"2026-01-04T03:04:05Z","level":"info"}]"#,
        ).unwrap();
        let second = super::import_legacy_bundle(&settings, &target, &stats).unwrap();
        assert_eq!(second.profiles_imported, 1);
        assert_eq!(second.history_events_imported, 1);
        assert!(!second.history_import_incomplete);
        let third = super::import_legacy_bundle(&settings, &target, &stats).unwrap();
        assert_eq!(third.history_events_imported, 0);
        assert!(!third.history_import_incomplete);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_settings_import_does_not_replace_existing_tauri_settings() {
        let dir = temp_settings_dir();
        let legacy_file = dir.join("legacy-settings.json");
        let target_dir = dir.join("tauri-data");
        fs::create_dir_all(&target_dir).unwrap();
        let current_settings = br#"{"theme":"light"}"#;
        fs::write(&legacy_file, br#"{"theme":"dark"}"#).unwrap();
        fs::write(target_dir.join("settings.json"), current_settings).unwrap();

        let result = import_legacy_settings_file(&legacy_file, &target_dir);

        assert_eq!(
            result.unwrap_err().kind(),
            std::io::ErrorKind::AlreadyExists
        );
        assert_eq!(
            fs::read(target_dir.join("settings.json")).unwrap(),
            current_settings
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saved_one_way_profile_runs_through_the_rust_tree_engine() {
        let workspace = temp_settings_dir();
        let dir = workspace.join("app-data");
        fs::create_dir(&dir).unwrap();
        let source = workspace.join("source");
        let destination = workspace.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("report.txt"), b"source revision").unwrap();
        fs::write(destination.join("destination-only.txt"), b"preserve me").unwrap();
        let settings = serde_json::json!({
            "syncs": [{
                "id": "profile-1",
                "name": "Work backup",
                "source": source,
                "destination": destination,
                "mode": "one-way",
                "includeSubfolders": true,
                "includeHidden": false,
                "maxFileSizeMB": 0,
                "exclusions": "",
                "includePatterns": "",
                "compareMode": "fast",
                "conflictPolicy": "newest"
            }]
        });
        fs::write(dir.join("settings.json"), settings.to_string()).unwrap();

        let cancellation = Arc::new(AtomicBool::new(false));
        let worker_cancellation = Arc::clone(&cancellation);
        let worker_dir = dir.clone();
        let emitted_file_activities = Arc::new(AtomicUsize::new(0));
        let worker_file_activities = Arc::clone(&emitted_file_activities);
        let worker = thread::spawn(move || {
            run_sync_profile_from_dir_with_progress(
                &worker_dir,
                "profile-1",
                worker_cancellation,
                |_| {},
                move |_| {
                    worker_file_activities.fetch_add(1, Ordering::AcqRel);
                },
                |_| {},
            )
        });
        let expected_destination = destination.join("report.txt");
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut copied = false;
        while Instant::now() < deadline {
            if fs::read(&expected_destination).is_ok_and(|contents| contents == b"source revision")
            {
                copied = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        cancellation.store(true, std::sync::atomic::Ordering::Release);
        let result = worker.join().unwrap();
        let summary = match result {
            Ok(summary) => summary,
            Err(error) => {
                let _ = fs::remove_dir_all(&workspace);
                panic!("profile worker failed after copied={copied}: {error:?}");
            }
        };

        assert!(copied, "saved profile did not copy its source file");
        assert_eq!(emitted_file_activities.load(Ordering::Acquire), 1);
        assert_eq!(summary.copied, 1);
        assert!(summary.cancelled);
        assert_eq!(fs::read(&expected_destination).unwrap(), b"source revision");
        assert_eq!(
            fs::read(destination.join("destination-only.txt")).unwrap(),
            b"preserve me"
        );
        let history =
            HistoryStore::open(dir.join("history.sqlite"), dir.join("history.json")).unwrap();
        let events = history.recent(10).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["syncId"], "profile-1");
        assert_eq!(events[0]["syncName"], "Work backup");
        assert_eq!(events[0]["messageKey"], "copiedFile");
        assert_eq!(events[0]["detail"], "report.txt");
        assert_eq!(
            events[0]["filePath"],
            expected_destination.to_string_lossy().as_ref()
        );
        assert_eq!(events[0]["bytes"], 15);
        drop(history);
        fs::remove_dir_all(&workspace).unwrap();
    }

    #[test]
    fn sync_reports_history_write_failures_while_preserving_file_copies() {
        let workspace = temp_settings_dir();
        let dir = workspace.join("app-data");
        fs::create_dir(&dir).unwrap();
        let source = workspace.join("source");
        let destination = workspace.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("report.txt"), b"source revision").unwrap();
        fs::create_dir_all(dir.join("history.sqlite")).unwrap();
        fs::write(
            dir.join("settings.json"),
            serde_json::json!({
                "syncs": [{
                    "id": "profile-1",
                    "name": "Work backup",
                    "source": source,
                    "destination": destination,
                    "mode": "one-way"
                }]
            })
            .to_string(),
        )
        .unwrap();
        let history_errors = Arc::new(AtomicUsize::new(0));
        let cancellation = Arc::new(AtomicBool::new(false));
        let worker_cancellation = Arc::clone(&cancellation);
        let worker_history_errors = Arc::clone(&history_errors);
        let worker_directory = dir.clone();
        let worker = thread::spawn(move || {
            super::run_sync_profile_from_dir_with_progress(
                &worker_directory,
                "profile-1",
                worker_cancellation,
                |_| {},
                |_| {},
                |_| {
                    worker_history_errors.fetch_add(1, Ordering::AcqRel);
                },
            )
        });
        let destination_file = destination.join("report.txt");
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if fs::read(&destination_file).is_ok_and(|bytes| bytes == b"source revision") {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let copied = fs::read(&destination_file).is_ok_and(|bytes| bytes == b"source revision");
        cancellation.store(true, Ordering::Release);
        let summary = worker.join().unwrap().unwrap();

        assert!(
            copied,
            "sync did not copy the source file while History was unavailable"
        );
        assert_eq!(summary.copied, 1);
        assert!(summary.cancelled);
        assert_eq!(fs::read(destination_file).unwrap(), b"source revision");
        assert!(history_errors.load(Ordering::Acquire) > 0);
        fs::remove_dir_all(&workspace).unwrap();
    }

    #[test]
    fn sync_profile_watches_later_changes_until_cancelled() {
        let workspace = temp_settings_dir();
        let dir = workspace.join("app-data");
        fs::create_dir(&dir).unwrap();
        let source = workspace.join("source");
        let destination = workspace.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let source_file = source.join("report.txt");
        let destination_file = destination.join("report.txt");
        let destination_event_file = destination.join("from-destination.txt");
        let source_event_file = source.join("from-destination.txt");
        fs::write(&source_file, b"initial").unwrap();
        let settings = serde_json::json!({
            "syncs": [{
                "id": "profile-1",
                "name": "Work backup",
                "source": source,
                "destination": destination,
                "mode": "two-way",
                "includeSubfolders": true,
                "includeHidden": false,
                "maxFileSizeMB": 0,
                "exclusions": "",
                "includePatterns": "",
                "compareMode": "fast",
                "conflictPolicy": "newest"
            }]
        });
        fs::write(dir.join("settings.json"), settings.to_string()).unwrap();

        let cancellation = Arc::new(AtomicBool::new(false));
        let worker_cancellation = Arc::clone(&cancellation);
        let worker_dir = dir.clone();
        let watching_updates = Arc::new(AtomicUsize::new(0));
        let worker_watching_updates = Arc::clone(&watching_updates);
        let worker = thread::spawn(move || {
            super::run_sync_profile_from_dir_with_phases(
                &worker_dir,
                "profile-1",
                worker_cancellation,
                |_, _| {},
                move |_, _| {
                    worker_watching_updates.fetch_add(1, Ordering::AcqRel);
                },
                |_| {},
                |_| {},
            )
        });
        let wait_for_content = |file: &Path, expected: &[u8]| {
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                if fs::read(file).is_ok_and(|contents| contents == expected) {
                    return true;
                }
                thread::sleep(Duration::from_millis(25));
            }
            false
        };

        let initial_synced = wait_for_content(&destination_file, b"initial");
        if !initial_synced {
            cancellation.store(true, std::sync::atomic::Ordering::Release);
            let _ = worker.join();
            let _ = fs::remove_dir_all(&workspace);
            panic!("initial tree scan did not copy the source file");
        }
        let initial_watch_deadline = Instant::now() + Duration::from_secs(5);
        while watching_updates.load(Ordering::Acquire) == 0
            && Instant::now() < initial_watch_deadline
        {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(
            watching_updates.load(Ordering::Acquire) > 0,
            "initial reconciliation did not transition to watching"
        );
        thread::sleep(Duration::from_millis(100));
        if worker.is_finished() {
            let _ = worker.join();
            let _ = fs::remove_dir_all(&workspace);
            panic!("sync profile exited after its initial scan");
        }

        let before_source_change = watching_updates.load(Ordering::Acquire);
        fs::write(&source_file, b"updated").unwrap();
        let updated = wait_for_content(&destination_file, b"updated");
        let source_watch_deadline = Instant::now() + Duration::from_secs(5);
        while watching_updates.load(Ordering::Acquire) <= before_source_change
            && Instant::now() < source_watch_deadline
        {
            thread::sleep(Duration::from_millis(10));
        }
        let source_change_returned_to_watching =
            watching_updates.load(Ordering::Acquire) > before_source_change;
        let before_destination_change = watching_updates.load(Ordering::Acquire);
        fs::write(&destination_event_file, b"destination change").unwrap();
        let destination_change_synced = wait_for_content(&source_event_file, b"destination change");
        let destination_watch_deadline = Instant::now() + Duration::from_secs(5);
        while watching_updates.load(Ordering::Acquire) <= before_destination_change
            && Instant::now() < destination_watch_deadline
        {
            thread::sleep(Duration::from_millis(10));
        }
        let destination_change_returned_to_watching =
            watching_updates.load(Ordering::Acquire) > before_destination_change;
        cancellation.store(true, std::sync::atomic::Ordering::Release);
        let result = worker.join().unwrap();
        fs::remove_dir_all(&workspace).unwrap();
        let summary = result.unwrap();

        assert!(updated, "watcher did not reconcile the later source change");
        assert!(
            destination_change_synced,
            "watcher did not reconcile the later destination change"
        );
        assert!(source_change_returned_to_watching);
        assert!(destination_change_returned_to_watching);
        assert!(summary.cancelled);
    }

    #[test]
    fn watcher_reconciles_nested_file_bursts_modifications_renames_and_deletions() {
        let workspace = temp_settings_dir();
        let directory = workspace.join("app-data");
        fs::create_dir(&directory).unwrap();
        let source = workspace.join("source");
        let destination = workspace.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("seed.txt"), b"seed").unwrap();
        let profile = super::create_profile_in_dir(
            &directory,
            test_profile_draft("Watcher burst".to_string(), &source, &destination),
        )
        .unwrap();

        let cancellation = Arc::new(AtomicBool::new(false));
        let worker_cancellation = Arc::clone(&cancellation);
        let worker_directory = directory.clone();
        let profile_id = profile.id.clone();
        let worker = thread::spawn(move || {
            run_sync_profile_from_dir(&worker_directory, &profile_id, worker_cancellation)
        });
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline && fs::read(destination.join("seed.txt")).is_err() {
            thread::sleep(Duration::from_millis(25));
        }
        if fs::read(destination.join("seed.txt")).is_err() {
            cancellation.store(true, Ordering::Release);
            let _ = worker.join();
            let _ = fs::remove_dir_all(&workspace);
            panic!("initial watcher scan did not copy the seed file");
        }

        let burst_source = source.join("nested/burst");
        let burst_destination = destination.join("nested/burst");
        fs::create_dir_all(&burst_source).unwrap();
        for index in 0..100 {
            fs::write(
                burst_source.join(format!("file-{index:03}.bin")),
                format!("burst-{index:03}"),
            )
            .unwrap();
        }

        let all_files_deadline = Instant::now() + Duration::from_secs(30);
        let mut all_files_copied = false;
        while Instant::now() < all_files_deadline {
            all_files_copied = (0..100).all(|index| {
                let expected = format!("burst-{index:03}");
                fs::read(burst_destination.join(format!("file-{index:03}.bin")))
                    .is_ok_and(|actual| actual == expected.as_bytes())
            });
            if all_files_copied {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        if !all_files_copied {
            cancellation.store(true, Ordering::Release);
            let _ = worker.join();
            let _ = fs::remove_dir_all(&workspace);
            panic!("watcher did not reconcile the 100-file burst");
        }

        let changed_source = burst_source.join("file-002.bin");
        fs::write(&changed_source, b"change-one").unwrap();
        fs::write(&changed_source, b"change-two").unwrap();
        fs::write(&changed_source, b"final-content").unwrap();
        fs::rename(
            burst_source.join("file-000.bin"),
            burst_source.join("renamed.bin"),
        )
        .unwrap();
        fs::remove_file(burst_source.join("file-001.bin")).unwrap();

        let final_deadline = Instant::now() + Duration::from_secs(20);
        let mut final_state_reached = false;
        while Instant::now() < final_deadline {
            final_state_reached = fs::read(burst_destination.join("file-002.bin"))
                .is_ok_and(|actual| actual == b"final-content")
                && fs::read(burst_destination.join("renamed.bin"))
                    .is_ok_and(|actual| actual == b"burst-000");
            if final_state_reached {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }

        cancellation.store(true, Ordering::Release);
        let result = worker.join().unwrap();
        let summary = result.unwrap();

        assert!(
            final_state_reached,
            "watcher did not reconcile the final burst state"
        );
        assert_eq!(
            fs::read(burst_destination.join("file-001.bin")).unwrap(),
            b"burst-001",
            "one-way sync must preserve a destination file deleted only at the source"
        );
        assert!(summary.cancelled);
        fs::remove_dir_all(&workspace).unwrap();
    }

    #[test]
    fn non_array_profile_list_is_preserved_in_the_recovery_backup() {
        let directory = temp_settings_dir();
        let settings_path = super::settings_file_path_for_dir(&directory);
        let original = br#"{"theme":"dark","syncs":null}"#;
        fs::write(&settings_path, original).unwrap();

        let (settings, settings_are_valid, backup_path, _) =
            super::load_startup_settings_from_dir(&directory);

        assert!(settings_are_valid);
        assert_eq!(settings.theme, "system");
        assert_eq!(fs::read(backup_path.unwrap()).unwrap(), original);
        assert!(!settings_path.exists());

        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn watcher_returns_a_burst_while_changes_are_still_arriving() {
        let inbox = super::WatchInbox::default();
        let producing = Arc::new(AtomicBool::new(true));
        let producer_flag = Arc::clone(&producing);
        let producer_inbox = inbox.clone();
        let producer = thread::spawn(move || {
            let until = Instant::now() + Duration::from_secs(3);
            while producer_flag.load(Ordering::Acquire) && Instant::now() < until {
                producer_inbox.observe(Ok(notify::Event::new(notify::EventKind::Any)));
                thread::sleep(Duration::from_millis(10));
            }
        });
        assert!(inbox.recv_timeout(Duration::from_secs(1)).is_some());
        let start = Instant::now();
        let result = super::collect_event_burst(
            &inbox,
            &AtomicBool::new(false),
            &mut super::watch_inbox::Changes::All,
        );
        let elapsed = start.elapsed();
        producing.store(false, Ordering::Release);
        producer.join().unwrap();
        assert!(result.unwrap());
        assert!(
            elapsed < Duration::from_secs(2),
            "unbounded event burst: {elapsed:?}"
        );
    }

    #[test]
    fn watcher_checks_only_changed_branches_after_initial_scan() {
        let dir = temp_settings_dir();
        let source = dir.join("source");
        let destination = dir.join("destination");
        for root in [&source, &destination] {
            fs::create_dir_all(root.join("unrelated")).unwrap();
            fs::create_dir_all(root.join("active")).unwrap();
            for i in 0..64 {
                fs::write(root.join("unrelated").join(i.to_string()), b"same").unwrap();
            }
        }
        // Inject one notification explicitly: the Windows backend can also report
        // delayed directory metadata writes from creating the fixture itself.
        use super::sync::{ComparisonMode, ConflictPolicy, ScanScope, TreeReconcileOptions};
        let options = TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 64,
            max_concurrent_files: 4,
            exclusions: vec!["ignored".into()],
            include_patterns: vec![],
            cancellation: None,
        };
        let scan = |scope: &ScanScope, policy| {
            super::sync::reconcile_changes(
                &source,
                &destination,
                ComparisonMode::Content,
                policy,
                (&options, scope),
                &mut |_| {},
                &mut |_| {},
            )
            .unwrap()
        };
        assert_eq!(scan(&ScanScope::All, None).scanned, 64);
        let changed = source.join("active/change.txt");
        fs::write(&changed, b"new").unwrap();
        let scope = ScanScope::for_paths(&source, &destination, [changed]);
        assert_eq!(scan(&scope, None).scanned, 1);
        assert_eq!(
            fs::read(destination.join("active/change.txt")).unwrap(),
            b"new"
        );

        let moved = destination.join("moved");
        fs::create_dir_all(moved.join("ignored")).unwrap();
        fs::write(moved.join("ignored/skip"), b"excluded").unwrap();
        fs::write(moved.join("from-peer"), b"reverse").unwrap();
        let scope = ScanScope::for_paths(&source, &destination, [moved]);
        let reverse = scan(&scope, Some(ConflictPolicy::Newest));
        assert_eq!((reverse.scanned, reverse.copied), (1, 1));
        assert_eq!(
            fs::read(source.join("moved/from-peer")).unwrap(),
            b"reverse"
        );
        assert!(!source.join("moved/ignored/skip").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn watcher_recovers_after_a_one_way_destination_is_temporarily_missing() {
        let workspace = temp_settings_dir();
        let dir = workspace.join("app-data");
        fs::create_dir(&dir).unwrap();
        let source = workspace.join("source");
        let destination = workspace.join("destination");
        let offline = workspace.join("offline");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let settings = serde_json::json!({"syncs":[{"id":"p","source":source,"destination":destination,"mode":"one-way"}]});
        fs::write(dir.join("settings.json"), settings.to_string()).unwrap();
        let cancellation = Arc::new(AtomicBool::new(false));
        let stop = cancellation.clone();
        let (tx, rx) = mpsc::channel();
        let (lost_tx, lost_rx) = mpsc::channel();
        let worker_dir = dir.clone();
        let worker = thread::spawn(move || {
            super::run_sync_profile_from_dir_with_phases(
                &worker_dir,
                "p",
                stop,
                |_, summary| {
                    if summary.watchers_degraded > 0 {
                        let _ = lost_tx.send(());
                    }
                },
                |_, summary| {
                    let _ = tx.send(summary);
                },
                |_| {},
                |_| {},
            )
        });
        let timeout = Duration::from_secs(10);
        rx.recv_timeout(timeout).unwrap();
        fs::rename(&destination, &offline).unwrap();
        fs::write(source.join("first"), b"queued").unwrap();
        let degraded = lost_rx.recv_timeout(timeout).is_ok();
        fs::write(source.join("second"), b"also queued").unwrap();
        fs::rename(&offline, &destination).unwrap();
        let recovered = rx.recv_timeout(timeout);
        cancellation.store(true, Ordering::Release);
        let result = worker.join().unwrap();
        assert!(
            degraded,
            "missing destination ended the watcher: {result:?}"
        );
        assert_eq!(recovered.unwrap().watchers_degraded, 0);
        assert!(result.unwrap().cancelled);
        assert_eq!(fs::read(destination.join("first")).unwrap(), b"queued");
        assert_eq!(
            fs::read(destination.join("second")).unwrap(),
            b"also queued"
        );
        fs::remove_dir_all(workspace).unwrap();
    }

    #[test]
    fn watcher_can_stop_while_a_root_remains_offline() {
        let directory = temp_settings_dir();
        let source = directory.join("source");
        let missing = directory.join("missing");
        fs::create_dir(&source).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let cancel = stop.clone();
        let (ready, started) = mpsc::channel();
        let (finished, stopped) = mpsc::channel();
        let worker = thread::spawn(move || {
            let inbox = super::WatchInbox::default();
            let source = source.to_str().unwrap();
            let missing = missing.to_str().unwrap();
            let mode = super::ProfileMode::OneWay;
            let watcher = watch_profile_roots(source, missing, mode, true, inbox.clone()).unwrap();
            ready.send(()).unwrap();
            let result = super::restart_profile_watcher(
                watcher, source, missing, mode, true, inbox, &cancel,
            );
            finished.send(result.is_none()).unwrap();
        });
        started.recv_timeout(Duration::from_secs(5)).unwrap();
        stop.store(true, Ordering::Release);
        assert!(stopped.recv_timeout(Duration::from_secs(3)).unwrap());
        worker.join().unwrap();
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn watcher_error_is_detected_and_restarted_before_a_recovery_scan() {
        let directory = temp_settings_dir();
        let source = directory.join("source");
        let destination = directory.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let inbox = super::WatchInbox::default();
        let watcher = watch_profile_roots(
            source.to_string_lossy().as_ref(),
            destination.to_string_lossy().as_ref(),
            super::ProfileMode::OneWay,
            true,
            inbox.clone(),
        )
        .unwrap();
        inbox.observe(Err(notify::Error::generic("simulated watcher failure")));
        assert!(
            super::collect_event_burst(
                &inbox,
                &AtomicBool::new(false),
                &mut super::watch_inbox::Changes::All
            )
            .is_err()
        );

        fs::write(source.join("missed-event.txt"), b"recovered from scan").unwrap();
        let cancellation = AtomicBool::new(false);
        let restarted = super::restart_profile_watcher(
            watcher,
            source.to_string_lossy().as_ref(),
            destination.to_string_lossy().as_ref(),
            super::ProfileMode::OneWay,
            true,
            inbox,
            &cancellation,
        )
        .expect("watcher should reattach after a recoverable error");

        let options = super::sync::TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        };
        let source_path = source.to_string_lossy().into_owned();
        let destination_path = destination.to_string_lossy().into_owned();
        let plan = super::ProfileReconcilePlan {
            #[cfg(windows)]
            expected_volumes: None,
            data_directory: None,
            source: &source_path,
            destination: &destination_path,
            mode: super::ProfileMode::OneWay,
            comparison_mode: super::sync::ComparisonMode::Fast,
            conflict_policy: super::sync::ConflictPolicy::Newest,
            options: &options,
        };
        let summary = plan
            .reconcile(&super::sync::ScanScope::All, &mut |_| {}, &mut |_| {})
            .unwrap();
        drop(restarted);

        assert_eq!(summary.copied, 1);
        assert_eq!(
            fs::read(destination.join("missed-event.txt")).unwrap(),
            b"recovered from scan"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn watcher_scan_progress_is_per_pass_while_final_counts_remain_cumulative() {
        let directory = temp_settings_dir();
        let source = directory.join("source");
        let destination = directory.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("report.txt"), b"stable").unwrap();
        let options = super::sync::TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        };
        let source_path = source.to_string_lossy().into_owned();
        let destination_path = destination.to_string_lossy().into_owned();
        let plan = super::ProfileReconcilePlan {
            #[cfg(windows)]
            expected_volumes: None,
            data_directory: None,
            source: &source_path,
            destination: &destination_path,
            mode: super::ProfileMode::OneWay,
            comparison_mode: super::sync::ComparisonMode::Fast,
            conflict_policy: super::sync::ConflictPolicy::Newest,
            options: &options,
        };
        let mut first_scan_updates = Vec::new();
        let first_scan = plan
            .reconcile(&super::sync::ScanScope::All, &mut |_| {}, &mut |progress| {
                first_scan_updates.push(progress)
            })
            .unwrap();
        let mut second_scan_updates = Vec::new();
        let second_scan = plan
            .reconcile(&super::sync::ScanScope::All, &mut |_| {}, &mut |progress| {
                second_scan_updates.push(progress)
            })
            .unwrap();

        assert!(!first_scan_updates.is_empty());
        assert!(!second_scan_updates.is_empty());
        assert!(second_scan_updates.iter().all(|progress| {
            progress.scanned <= second_scan.scanned
                && progress.entries_scanned <= second_scan.entries_scanned
        }));
        assert_eq!(first_scan.entries_scanned, second_scan.entries_scanned);
        let mut cumulative = super::sync::TreeReconcileSummary::default();
        super::sync::add_tree_summary(&mut cumulative, first_scan);
        super::sync::add_tree_summary(&mut cumulative, second_scan);
        assert_eq!(cumulative.entries_scanned, first_scan.entries_scanned * 2);

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn duplicate_and_out_of_order_watcher_events_recover_from_current_tree_state() {
        let directory = temp_settings_dir();
        let source = directory.join("source");
        let destination = directory.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let recovered_file = source.join("new-file.txt");
        let inbox = super::WatchInbox::default();

        inbox.observe(Ok(notify::Event::new(notify::EventKind::Remove(
            notify::event::RemoveKind::File,
        ))
        .add_path(source.join("renamed-away.txt"))));
        inbox.observe(Ok(notify::Event::new(notify::EventKind::Create(
            notify::event::CreateKind::File,
        ))
        .add_path(recovered_file.clone())));
        inbox.observe(Ok(notify::Event::new(notify::EventKind::Modify(
            notify::event::ModifyKind::Any,
        ))
        .add_path(recovered_file.clone())));
        inbox.observe(Ok(notify::Event::new(notify::EventKind::Create(
            notify::event::CreateKind::File,
        ))
        .add_path(recovered_file.clone())));
        assert!(
            super::collect_event_burst(
                &inbox,
                &AtomicBool::new(false),
                &mut super::watch_inbox::Changes::All
            )
            .unwrap()
        );

        fs::write(&recovered_file, b"current tree is authoritative").unwrap();
        let options = super::sync::TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 8,
            max_concurrent_files: 4,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        };
        let source_path = source.to_string_lossy().into_owned();
        let destination_path = destination.to_string_lossy().into_owned();
        let plan = super::ProfileReconcilePlan {
            #[cfg(windows)]
            expected_volumes: None,
            data_directory: None,
            source: &source_path,
            destination: &destination_path,
            mode: super::ProfileMode::OneWay,
            comparison_mode: super::sync::ComparisonMode::Fast,
            conflict_policy: super::sync::ConflictPolicy::Newest,
            options: &options,
        };
        let summary = plan
            .reconcile(&super::sync::ScanScope::All, &mut |_| {}, &mut |_| {})
            .unwrap();

        assert_eq!(summary.copied, 1);
        assert_eq!(
            fs::read(destination.join("new-file.txt")).unwrap(),
            b"current tree is authoritative"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn stale_run_completion_does_not_clear_a_restarted_profile() {
        let registry = SyncRunRegistry::default();
        let old_token = registry.begin("profile-1").unwrap();
        let old_event = registry.progress_for("profile-1").unwrap();
        old_token.store(true, Ordering::Release);
        registry.finish("profile-1", &old_token);

        let new_token = registry.begin("profile-1").unwrap();
        let new_event = registry.progress_for("profile-1").unwrap();
        assert!(registry.begin("profile-1").is_err());
        assert!(!registry.update_progress(super::SyncProgressEvent {
            phase: super::SyncProgressPhase::Completed,
            ..old_event
        }));
        registry.finish("profile-1", &old_token);

        assert!(registry.is_running("profile-1"));
        assert_eq!(
            registry.progress_snapshot(),
            vec![new_event.clone()],
            "a stale run must not replace the restarted profile's progress"
        );
        assert!(Arc::ptr_eq(
            &registry.active_token("profile-1").unwrap(),
            &new_token
        ));
        registry.finish("profile-1", &new_token);
        assert!(!registry.is_running("profile-1"));
    }

    #[test]
    fn sync_progress_includes_run_identity_and_counts() {
        let registry = SyncRunRegistry::default();
        let token = registry.begin("profile-1").unwrap();
        let started = registry.progress_for("profile-1").unwrap();
        assert!(!started.run_id.is_empty());
        assert_eq!(started.phase, super::SyncProgressPhase::Started);
        let event = super::SyncProgressEvent {
            phase: super::SyncProgressPhase::Scanning,
            scanned: 7,
            processed: 5,
            total: 9,
            copied: 3,
            unchanged: 1,
            timestamp_updated: 0,
            skipped: 0,
            filtered: 2,
            oversized: 1,
            errors: 0,
            bytes_copied: 123,
            ..started.clone()
        };
        assert!(registry.update_progress(event.clone()));
        assert_eq!(registry.progress_snapshot(), vec![event.clone()]);

        assert_eq!(
            serde_json::to_value(event).unwrap(),
            serde_json::json!({
                "profileId": "profile-1",
                "runId": started.run_id,
                "scanId": 0,
                "phase": "scanning",
                "scanned": 7,
                "processed": 5,
                "total": 9,
                "copied": 3,
                "unchanged": 1,
                "timestampUpdated": 0,
                "skipped": 0,
                "filtered": 2,
                "oversized": 1,
                "errors": 0,
                "bytesCopied": 123,
                "watchersDegraded": 0,
            })
        );
        registry.finish("profile-1", &token);
    }

    #[test]
    fn sync_progress_rejects_non_monotonic_counters() {
        let registry = SyncRunRegistry::default();
        let token = registry.begin("profile-1").unwrap();
        let started = registry.progress_for("profile-1").unwrap();
        let scanning = super::SyncProgressEvent {
            phase: super::SyncProgressPhase::Scanning,
            scanned: 4,
            processed: 2,
            total: 4,
            copied: 1,
            ..started
        };
        assert!(registry.update_progress(scanning));
        let current = registry.progress_for("profile-1").unwrap();
        assert!(!registry.update_progress(super::SyncProgressEvent {
            phase: super::SyncProgressPhase::Copying,
            scanned: 3,
            processed: 1,
            copied: 1,
            ..current.clone()
        }));
        assert!(!registry.update_progress(super::SyncProgressEvent {
            phase: super::SyncProgressPhase::Copying,
            scanned: 4,
            processed: 2,
            copied: 0,
            ..current
        }));
        assert_eq!(registry.progress_snapshot()[0].scanned, 4);
        assert_eq!(registry.progress_snapshot()[0].copied, 1);
        registry.finish("profile-1", &token);
    }

    #[test]
    fn sync_progress_resets_counters_and_publishes_when_a_new_scan_starts() {
        let registry = SyncRunRegistry::default();
        let token = registry.begin("profile-1").unwrap();
        let started = registry.progress_for("profile-1").unwrap();
        let first_scan = super::SyncProgressEvent {
            scan_id: 1,
            phase: super::SyncProgressPhase::Watching,
            scanned: 80,
            processed: 30,
            total: 40,
            copied: 12,
            ..started.clone()
        };
        assert!(registry.update_progress(first_scan.clone()));
        assert!(registry.should_publish_progress(&first_scan));

        let next_scan = super::SyncProgressEvent {
            scan_id: 2,
            phase: super::SyncProgressPhase::Scanning,
            scanned: 1,
            processed: 1,
            total: 0,
            copied: 0,
            ..first_scan.clone()
        };
        assert!(registry.update_progress(next_scan.clone()));
        assert!(registry.should_publish_progress(&next_scan));
        assert_eq!(registry.progress_snapshot(), vec![next_scan]);

        assert!(!registry.update_progress(super::SyncProgressEvent {
            scan_id: 1,
            phase: super::SyncProgressPhase::Watching,
            ..first_scan
        }));
        registry.finish("profile-1", &token);
    }

    #[test]
    fn sync_progress_publication_is_throttled_but_terminal_updates_are_sent() {
        let registry = SyncRunRegistry::default();
        let token = registry.begin("profile-1").unwrap();
        let started = registry.progress_for("profile-1").unwrap();
        assert!(registry.should_publish_progress(&started));

        let scanning = super::SyncProgressEvent {
            phase: super::SyncProgressPhase::Copying,
            scanned: 1,
            processed: 1,
            total: 8,
            copied: 1,
            ..started
        };
        assert!(registry.update_progress(scanning.clone()));
        assert!(registry.should_publish_progress(&scanning));

        let next_copy = super::SyncProgressEvent {
            scanned: 2,
            processed: 2,
            copied: 2,
            ..scanning
        };
        assert!(registry.update_progress(next_copy.clone()));
        assert!(!registry.should_publish_progress(&next_copy));

        let watching = super::SyncProgressEvent {
            phase: super::SyncProgressPhase::Watching,
            ..next_copy.clone()
        };
        assert!(registry.update_progress(watching.clone()));
        assert!(registry.should_publish_progress(&watching));

        let completed = super::SyncProgressEvent {
            phase: super::SyncProgressPhase::Completed,
            ..watching
        };
        assert!(registry.update_progress(completed.clone()));
        assert!(registry.should_publish_progress(&completed));
        registry.finish("profile-1", &token);
    }

    #[test]
    fn start_all_continues_after_one_profile_fails() {
        let profiles = vec!["broken".to_string(), "healthy".to_string()];
        let mut attempted = Vec::new();
        let results = super::run_bulk_start(&profiles, |profile_id| {
            attempted.push(profile_id.to_string());
            if profile_id == "broken" {
                Err("profile_invalid".to_string())
            } else {
                Ok(())
            }
        });

        assert_eq!(attempted, vec!["broken", "healthy"]);
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].error.as_deref(), Some("profile_invalid"));
        assert_eq!(results[1].started, Some(true));
    }

    #[test]
    fn recreated_profile_watcher_observes_new_filesystem_events() {
        let dir = temp_settings_dir();
        let source = dir.join("source");
        let destination = dir.join("destination");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let inbox = super::WatchInbox::default();
        let first = watch_profile_roots(
            source.to_string_lossy().as_ref(),
            destination.to_string_lossy().as_ref(),
            super::ProfileMode::OneWay,
            true,
            inbox.clone(),
        )
        .unwrap();
        drop(first);
        let restarted = watch_profile_roots(
            source.to_string_lossy().as_ref(),
            destination.to_string_lossy().as_ref(),
            super::ProfileMode::OneWay,
            true,
            inbox.clone(),
        )
        .unwrap();

        fs::write(source.join("after-restart.txt"), b"observed").unwrap();
        let event_received = matches!(
            inbox.recv_timeout(Duration::from_secs(10)),
            Some(super::WatchSignal::Changed(_))
        );
        drop(restarted);
        fs::remove_dir_all(&dir).unwrap();

        assert!(
            event_received,
            "recreated watcher did not observe a new file"
        );
    }
}

#[cfg(windows)]
fn remove_setup_data(config_base: &Path) -> std::io::Result<()> {
    use std::{io, os::windows::fs::MetadataExt};
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    let directory = setup_data_directory(config_base);
    match fs::symlink_metadata(&directory) {
        Ok(metadata) => {
            if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "unsafe OneSync data root",
                ));
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    }

    // Rust's Windows implementation does not traverse junctions or symbolic links.
    fs::remove_dir_all(directory)
}

#[cfg(windows)]
#[doc(hidden)]
pub fn uninstall_setup_data() -> std::io::Result<()> {
    use std::{ffi::OsString, io, os::windows::ffi::OsStringExt, ptr, slice};
    use windows_sys::Win32::{
        Security::Authentication::Identity::{GetUserNameExW, NameSamCompatible},
        System::{
            Com::CoTaskMemFree,
            RemoteDesktop::{
                WTS_CURRENT_SESSION, WTS_INFO_CLASS, WTSDomainName, WTSFreeMemory,
                WTSQuerySessionInformationW, WTSUserName,
            },
        },
        UI::Shell::{FOLDERID_RoamingAppData, SHGetKnownFolderPath},
    };

    if PACKAGE_MODE == Some("portable") {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Portable cannot uninstall Setup data",
        ));
    }

    fn session_value(which: WTS_INFO_CLASS) -> Option<String> {
        let mut value = ptr::null_mut();
        let mut bytes = 0;
        // SAFETY: WTS provides a buffer of bytes whose lifetime ends at WTSFreeMemory.
        unsafe {
            if WTSQuerySessionInformationW(
                ptr::null_mut(),
                WTS_CURRENT_SESSION,
                which,
                &mut value,
                &mut bytes,
            ) == 0
                || value.is_null()
            {
                return None;
            }
            let wide = slice::from_raw_parts(value, bytes as usize / 2);
            let text = String::from_utf16_lossy(wide)
                .trim_end_matches('\0')
                .to_owned();
            WTSFreeMemory(value.cast());
            (!text.is_empty()).then_some(text)
        }
    }

    // With alternate admin credentials the elevated installer must not erase
    // that administrator's profile instead of the signed-in user's profile.
    let mut account = [0_u16; 513];
    let mut size = account.len() as u32;
    // SAFETY: account is a writable buffer of the declared capacity.
    let identity_ok =
        unsafe { GetUserNameExW(NameSamCompatible, account.as_mut_ptr(), &mut size) } != 0;
    let account = String::from_utf16_lossy(
        &account[..account
            .iter()
            .position(|&ch| ch == 0)
            .unwrap_or(account.len())],
    );
    let same_account = session_value(WTSDomainName)
        .zip(session_value(WTSUserName))
        .is_some_and(|(domain, user)| {
            account.to_lowercase() == format!("{domain}\\{user}").to_lowercase()
        });
    if !identity_ok || !same_account {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "OneSync cleanup requires the signed-in user's own administrator token",
        ));
    }

    let mut base = ptr::null_mut();
    // SAFETY: the known-folder API writes an allocated, NUL-terminated UTF-16 path.
    // We copy it before freeing it with its documented allocator.
    let base = unsafe {
        let result = SHGetKnownFolderPath(&FOLDERID_RoamingAppData, 0, ptr::null_mut(), &mut base);
        let path = if result >= 0 && !base.is_null() {
            let length = (0..).find(|&offset| *base.add(offset) == 0).unwrap_or(0);
            Some(PathBuf::from(OsString::from_wide(slice::from_raw_parts(
                base, length,
            ))))
        } else {
            None
        };
        if !base.is_null() {
            CoTaskMemFree(base.cast());
        }
        path
    }
    .filter(|base| base.is_absolute())
    .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "OneSync config folder unavailable"))?;

    remove_setup_data(&base)
}

#[cfg(all(test, windows))]
mod uninstall_data_tests {
    use super::*;
    use std::fs;

    #[test]
    fn uninstall_removes_only_the_onesync_data_directory() {
        let fixture =
            std::env::temp_dir().join(format!("onesync-uninstall-test-{}", uuid::Uuid::new_v4()));
        let config = fixture.join("roaming");
        let data = setup_data_directory(&config);
        let sync = fixture.join("sync");
        fs::create_dir_all(data.join("logs")).unwrap();
        fs::create_dir(&sync).unwrap();
        fs::write(data.join("settings.json"), b"synthetic profile").unwrap();
        fs::write(data.join("history.sqlite"), b"synthetic history").unwrap();
        fs::write(data.join("logs").join("test.log"), b"synthetic log").unwrap();
        fs::write(sync.join("file.txt"), b"keep").unwrap();
        fs::write(config.join("other.txt"), b"keep").unwrap();

        remove_setup_data(&config).unwrap();
        assert!(!data.exists());
        assert_eq!(fs::read(sync.join("file.txt")).unwrap(), b"keep");
        assert_eq!(fs::read(config.join("other.txt")).unwrap(), b"keep");
        remove_setup_data(&config).unwrap();
        fs::remove_dir_all(fixture).unwrap();
    }
}

#[cfg(test)]
mod r5_data_tests;
