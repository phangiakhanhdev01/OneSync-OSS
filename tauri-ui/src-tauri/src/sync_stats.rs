use crate::history_store::DashboardStats;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;
use time::{Date, Month, OffsetDateTime, UtcOffset};

const SYNC_STATS_FILE: &str = "sync-stats.json";
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
static NEXT_TEMPORARY_FILE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatsSnapshot {
    pub total_files_synced: u64,
    pub files_synced_today: u64,
    pub date: String,
}

#[derive(Clone)]
pub struct SyncStatsStore(Arc<SyncStatsInner>);

struct SyncStatsInner {
    path: PathBuf,
    state: Mutex<SyncStatsState>,
    writer_scheduled: AtomicBool,
    file_write_lock: Mutex<()>,
}

struct SyncStatsState {
    snapshot: SyncStatsSnapshot,
    provenance: StatsProvenance,
    generation: u64,
    // A History estimate is display-only when the canonical file could not
    // be loaded. Track only this session's new copies for eventual recovery.
    pending_baseline: Option<SyncStatsSnapshot>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum StatsProvenance {
    HistoryBaseline,
    LegacyImport,
    NativeCopies,
    #[serde(other)]
    ExistingTotals,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredSyncStats {
    #[serde(flatten)]
    snapshot: SyncStatsSnapshot,
    provenance: Option<StatsProvenance>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LegacyStatsImport {
    Imported,
    Missing,
    Preserved,
    Failed,
}

struct TemporaryStatsFile(PathBuf);

impl Drop for TemporaryStatsFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

impl StoredSyncStats {
    fn provenance(&self) -> StatsProvenance {
        // Old unmarked nonzero totals may be real; never replace them with an import.
        self.provenance.unwrap_or(
            if self.snapshot.total_files_synced == 0 && self.snapshot.files_synced_today == 0 {
                StatsProvenance::HistoryBaseline
            } else {
                StatsProvenance::ExistingTotals
            },
        )
    }
}

impl SyncStatsSnapshot {
    fn record_copy(&mut self, today: &str) {
        if self.date != today {
            self.files_synced_today = 0;
            self.date = today.to_owned();
        }
        self.total_files_synced = self
            .total_files_synced
            .saturating_add(1)
            .min(MAX_SAFE_INTEGER);
        self.files_synced_today = self
            .files_synced_today
            .saturating_add(1)
            .min(MAX_SAFE_INTEGER);
    }
}

impl SyncStatsStore {
    pub fn open(directory: &Path, history_fallback: &DashboardStats) -> Self {
        let today = local_date_key();
        let path = directory.join(SYNC_STATS_FILE);
        let fallback = snapshot_from_history(history_fallback, &today);
        let mut pending_baseline = None;
        let (snapshot, provenance, should_write) = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<StoredSyncStats>(&bytes) {
                Ok(stored) => {
                    let provenance = stored.provenance();
                    let snapshot =
                        normalize_snapshot(stored.snapshot.clone(), history_fallback, &today);
                    let should_write = snapshot != stored.snapshot || stored.provenance.is_none();
                    (snapshot, provenance, should_write)
                }
                Err(error) => {
                    log::error!("Preserving unreadable OneSync sync statistics: {error}");
                    pending_baseline =
                        Some(snapshot_from_history(&DashboardStats::default(), &today));
                    (fallback, StatsProvenance::HistoryBaseline, false)
                }
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                (fallback, StatsProvenance::HistoryBaseline, true)
            }
            Err(error) => {
                log::error!("Preserving inaccessible OneSync sync statistics: {error}");
                pending_baseline = Some(snapshot_from_history(&DashboardStats::default(), &today));
                (fallback, StatsProvenance::HistoryBaseline, false)
            }
        };
        let store = Self(Arc::new(SyncStatsInner {
            path,
            state: Mutex::new(SyncStatsState {
                snapshot,
                provenance,
                generation: 0,
                pending_baseline,
            }),
            writer_scheduled: AtomicBool::new(false),
            file_write_lock: Mutex::new(()),
        }));
        if should_write && let Err(error) = store.flush() {
            log::error!("Unable to initialize OneSync sync statistics: {error}");
        }
        store
    }

    #[cfg(test)]
    pub fn snapshot(&self) -> SyncStatsSnapshot {
        self.lock_state().snapshot.clone()
    }

    /// Copy counts come from the same journal-independent store on Desktop and LAN.
    pub fn copy_counts(&self) -> (usize, usize) {
        self.copy_counts_for_date(&local_date_key())
    }

    fn copy_counts_for_date(&self, today: &str) -> (usize, usize) {
        let state = self.lock_state();
        let snapshot = &state.snapshot;
        let files_today = if snapshot.date == today {
            snapshot.files_synced_today
        } else {
            0
        };
        (
            usize::try_from(files_today).unwrap_or(usize::MAX),
            usize::try_from(snapshot.total_files_synced).unwrap_or(usize::MAX),
        )
    }

    pub fn record_sync_result(&self) -> SyncStatsSnapshot {
        let today = local_date_key();
        let mut state = self.lock_state();
        state.snapshot.record_copy(&today);
        if let Some(pending) = &mut state.pending_baseline {
            pending.record_copy(&today);
        }
        state.provenance = StatsProvenance::NativeCopies;
        state.generation = state.generation.wrapping_add(1);
        state.snapshot.clone()
    }

    pub fn import_legacy_from_settings(
        &self,
        source_settings_file: &Path,
    ) -> io::Result<LegacyStatsImport> {
        let source_directory = source_settings_file.parent().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "legacy settings file has no parent directory",
            )
        })?;
        let source_path = source_directory.join(SYNC_STATS_FILE);
        let bytes = match fs::read(&source_path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(LegacyStatsImport::Missing);
            }
            Err(error) => return Err(error),
        };
        let imported = serde_json::from_slice::<SyncStatsSnapshot>(&bytes)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        if !valid_counter(imported.total_files_synced)
            || !valid_counter(imported.files_synced_today)
            || !valid_date_key(&imported.date)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "legacy sync statistics are invalid",
            ));
        }

        let today = local_date_key();
        let mut imported = normalize_snapshot(imported, &DashboardStats::default(), &today);
        let _write_guard = self
            .0
            .file_write_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut state = self.lock_state();
        if state.pending_baseline.is_some() || state.provenance != StatsProvenance::HistoryBaseline
        {
            return Ok(LegacyStatsImport::Preserved);
        }
        // Imported and History-derived figures can overlap. Keep the larger
        // observed count rather than adding estimates or reducing a valid total.
        imported.total_files_synced = imported
            .total_files_synced
            .max(state.snapshot.total_files_synced);
        if state.snapshot.date == today {
            imported.files_synced_today = imported
                .files_synced_today
                .max(state.snapshot.files_synced_today);
        }
        write_sync_stats_file(&self.0.path, &imported, StatsProvenance::LegacyImport)?;
        state.snapshot = imported;
        state.provenance = StatsProvenance::LegacyImport;
        state.generation = state.generation.wrapping_add(1);
        Ok(LegacyStatsImport::Imported)
    }

    pub fn refresh_history_fallback(&self, history_fallback: &DashboardStats) {
        let today = local_date_key();
        let mut state = self.lock_state();
        if state.provenance != StatsProvenance::HistoryBaseline {
            return;
        }
        state.snapshot = snapshot_from_history(history_fallback, &today);
        state.generation = state.generation.wrapping_add(1);
        drop(state);
        if let Err(error) = self.flush() {
            log::error!("Unable to refresh OneSync sync statistics from History: {error}");
        }
    }

    pub fn schedule_flush(&self) {
        if self
            .0
            .writer_scheduled
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }

        let store = self.clone();
        if let Err(error) = thread::Builder::new()
            .name("onesync-sync-stats-write".to_string())
            .spawn(move || {
                loop {
                    thread::sleep(Duration::from_millis(300));
                    let (generation, result) = store.write_latest_snapshot();
                    if let Err(error) = result {
                        log::error!("Unable to persist OneSync sync statistics: {error}");
                    }
                    if generation == store.lock_state().generation {
                        store.0.writer_scheduled.store(false, Ordering::Release);
                        if generation == store.lock_state().generation {
                            break;
                        }
                        if store
                            .0
                            .writer_scheduled
                            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            })
        {
            self.0.writer_scheduled.store(false, Ordering::Release);
            log::error!("Unable to start OneSync sync statistics writer: {error}");
        }
    }

    pub fn flush(&self) -> io::Result<()> {
        self.write_latest_snapshot().1
    }

    fn write_latest_snapshot(&self) -> (u64, io::Result<()>) {
        // Order snapshot capture with file publication. A delayed writer must not
        // overwrite a newer explicit flush (including the application's exit flush).
        let _write_guard = self
            .0
            .file_write_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Under the publication lock, retry the original read before ever
        // writing a History estimate back to a file that may contain real totals.
        if self.lock_state().pending_baseline.is_some() {
            let result = self.recover_existing_baseline();
            // Return the exact published generation, not a newer concurrent copy.
            return match result {
                Ok(generation) => (generation, Ok(())),
                Err(error) => (self.lock_state().generation, Err(error)),
            };
        }
        let (snapshot, provenance, generation) = {
            let state = self.lock_state();
            (state.snapshot.clone(), state.provenance, state.generation)
        };
        (
            generation,
            write_sync_stats_file(&self.0.path, &snapshot, provenance),
        )
    }

    // Caller holds file_write_lock. Ordinary copy counters can advance while
    // we reread; capture all deltas once the canonical baseline is verified.
    fn recover_existing_baseline(&self) -> io::Result<u64> {
        let stored: StoredSyncStats = serde_json::from_slice(&fs::read(&self.0.path)?)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
        if !valid_counter(stored.snapshot.total_files_synced)
            || !valid_counter(stored.snapshot.files_synced_today)
            || !valid_date_key(&stored.snapshot.date)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid sync statistics baseline",
            ));
        }
        let today = local_date_key();
        let mut provenance = stored.provenance();
        let mut recovered = normalize_snapshot(stored.snapshot, &DashboardStats::default(), &today);
        let mut state = self.lock_state();
        let pending = state
            .pending_baseline
            .as_ref()
            .expect("recoveries are serialized");
        if pending.total_files_synced != 0 {
            recovered.total_files_synced = recovered
                .total_files_synced
                .saturating_add(pending.total_files_synced)
                .min(MAX_SAFE_INTEGER);
            if pending.date == today {
                recovered.files_synced_today = recovered
                    .files_synced_today
                    .saturating_add(pending.files_synced_today)
                    .min(MAX_SAFE_INTEGER);
            }
            provenance = StatsProvenance::NativeCopies;
            write_sync_stats_file(&self.0.path, &recovered, provenance)?;
        }
        state.pending_baseline = None;
        state.snapshot = recovered;
        state.provenance = provenance;
        Ok(state.generation)
    }

    fn lock_state(&self) -> MutexGuard<'_, SyncStatsState> {
        self.0
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn snapshot_from_history(history: &DashboardStats, today: &str) -> SyncStatsSnapshot {
    SyncStatsSnapshot {
        total_files_synced: u64::try_from(history.total_files).unwrap_or(u64::MAX),
        files_synced_today: u64::try_from(history.files_today).unwrap_or(u64::MAX),
        date: today.to_string(),
    }
}

fn normalize_snapshot(
    stored: SyncStatsSnapshot,
    history_fallback: &DashboardStats,
    today: &str,
) -> SyncStatsSnapshot {
    let fallback = snapshot_from_history(history_fallback, today);
    SyncStatsSnapshot {
        total_files_synced: if valid_counter(stored.total_files_synced) {
            stored.total_files_synced
        } else {
            fallback.total_files_synced
        },
        files_synced_today: if stored.date == today && valid_counter(stored.files_synced_today) {
            stored.files_synced_today
        } else if stored.date == today {
            fallback.files_synced_today
        } else {
            0
        },
        date: today.to_string(),
    }
}

fn valid_counter(value: u64) -> bool {
    value <= MAX_SAFE_INTEGER
}

fn valid_date_key(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
    {
        return false;
    }
    let Ok(year) = value[..4].parse::<i32>() else {
        return false;
    };
    let Some(month) = value[5..7]
        .parse::<u8>()
        .ok()
        .and_then(|m| Month::try_from(m).ok())
    else {
        return false;
    };
    let Ok(day) = value[8..].parse::<u8>() else {
        return false;
    };
    Date::from_calendar_date(year, month, day).is_ok()
}

fn local_date_key() -> String {
    let now = OffsetDateTime::now_utc();
    let offset = UtcOffset::local_offset_at(now).unwrap_or(UtcOffset::UTC);
    now.to_offset(offset).date().to_string()
}

fn write_sync_stats_file(
    path: &Path,
    snapshot: &SyncStatsSnapshot,
    provenance: StatsProvenance,
) -> io::Result<()> {
    let directory = path.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "sync statistics path has no parent directory",
        )
    })?;
    fs::create_dir_all(directory)?;
    let serialized = serde_json::to_vec_pretty(&StoredSyncStats {
        snapshot: snapshot.clone(),
        provenance: Some(provenance),
    })
    .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    let temporary_path = directory.join(format!(
        ".sync-stats.json-{}-{}.tmp",
        std::process::id(),
        NEXT_TEMPORARY_FILE.fetch_add(1, Ordering::Relaxed)
    ));
    let temporary = TemporaryStatsFile(temporary_path.clone());
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary_path)?;
    file.write_all(&serialized)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temporary_path, path)?;
    drop(temporary);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{LegacyStatsImport, MAX_SAFE_INTEGER, SyncStatsSnapshot, SyncStatsStore};
    use crate::history_store::DashboardStats;
    use std::fs;
    use std::path::{Path, PathBuf};
    use uuid::Uuid;

    fn temporary_directory() -> PathBuf {
        let directory = std::env::temp_dir().join(format!("onesync-stats-{}", Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    fn settings_path(directory: &Path) -> PathBuf {
        let path = directory.join("settings.json");
        fs::write(&path, b"{}").unwrap();
        path
    }

    #[test]
    fn stored_totals_survive_reopen_independently_of_history() {
        let directory = temporary_directory();
        let store = SyncStatsStore::open(
            &directory,
            &DashboardStats {
                files_today: 3,
                total_files: 8,
                days_stored: 4,
            },
        );
        assert_eq!(store.snapshot().total_files_synced, 8);
        let reopened = SyncStatsStore::open(&directory, &DashboardStats::default());
        assert_eq!(reopened.snapshot().total_files_synced, 8);
        assert_eq!(reopened.snapshot().files_synced_today, 3);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn sync_results_increment_cumulative_and_daily_totals() {
        let directory = temporary_directory();
        let store = SyncStatsStore::open(&directory, &DashboardStats::default());
        let first = store.record_sync_result();
        assert_eq!(first.total_files_synced, 1);
        assert_eq!(first.files_synced_today, 1);
        store.flush().unwrap();
        assert_eq!(
            serde_json::from_slice::<SyncStatsSnapshot>(
                &fs::read(directory.join("sync-stats.json")).unwrap()
            )
            .unwrap(),
            first
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn legacy_cumulative_stats_import_once_without_overwriting_native_totals() {
        let source = temporary_directory();
        let destination = temporary_directory();
        let settings = settings_path(&source);
        let today = super::local_date_key();
        let legacy = SyncStatsSnapshot {
            total_files_synced: 42,
            files_synced_today: 4,
            date: today,
        };
        fs::write(
            source.join("sync-stats.json"),
            serde_json::to_vec(&legacy).unwrap(),
        )
        .unwrap();
        let store = SyncStatsStore::open(&destination, &DashboardStats::default());
        assert_eq!(
            store.import_legacy_from_settings(&settings).unwrap(),
            LegacyStatsImport::Imported
        );
        assert_eq!(store.snapshot(), legacy);
        assert_eq!(
            store.import_legacy_from_settings(&settings).unwrap(),
            LegacyStatsImport::Preserved
        );

        store.record_sync_result();
        assert_eq!(
            store.import_legacy_from_settings(&settings).unwrap(),
            LegacyStatsImport::Preserved
        );
        assert_eq!(store.snapshot().total_files_synced, 43);
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(destination).unwrap();
    }

    #[test]
    fn legacy_import_after_restart_preserves_provenance_and_native_counts() {
        let source = temporary_directory();
        let destination = temporary_directory();
        let settings = settings_path(&source);
        let legacy = br#"{"totalFilesSynced":9876,"filesSyncedToday":0,"date":"2024-02-29"}"#;
        fs::write(source.join("sync-stats.json"), legacy).unwrap();
        let baseline = DashboardStats {
            total_files: 2,
            ..Default::default()
        };
        drop(SyncStatsStore::open(&destination, &baseline));
        let store = SyncStatsStore::open(&destination, &baseline);
        assert_eq!(
            store.import_legacy_from_settings(&settings).unwrap(),
            LegacyStatsImport::Imported
        );
        assert_eq!(store.snapshot().total_files_synced, 9876);
        assert_eq!(fs::read(source.join("sync-stats.json")).unwrap(), legacy);
        store.record_sync_result();
        store.flush().unwrap();
        drop(store);
        let reopened = SyncStatsStore::open(&destination, &baseline);
        assert_eq!(
            reopened.import_legacy_from_settings(&settings).unwrap(),
            LegacyStatsImport::Preserved
        );
        assert_eq!(reopened.snapshot().total_files_synced, 9877);
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(destination).unwrap();
    }

    #[test]
    fn older_zero_seed_can_import_but_a_nonzero_unmarked_total_is_protected() {
        let source = temporary_directory();
        let settings = settings_path(&source);
        let destination = temporary_directory();
        fs::write(
            source.join("sync-stats.json"),
            br#"{"totalFilesSynced":42,"filesSyncedToday":0,"date":"2024-02-29"}"#,
        )
        .unwrap();
        let path = destination.join("sync-stats.json");
        for (total, expected) in [
            (17, LegacyStatsImport::Preserved),
            (0, LegacyStatsImport::Imported),
        ] {
            fs::write(
                &path,
                format!(
                    r#"{{"totalFilesSynced":{total},"filesSyncedToday":0,"date":"2024-02-29"}}"#
                ),
            )
            .unwrap();
            let store = SyncStatsStore::open(&destination, &DashboardStats::default());
            assert_eq!(
                store.import_legacy_from_settings(&settings).unwrap(),
                expected
            );
            assert_eq!(
                store.snapshot().total_files_synced,
                if total == 0 { 42 } else { 17 }
            );
        }
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(destination).unwrap();
    }

    #[test]
    fn malformed_legacy_stats_are_rejected_without_changing_current_totals() {
        let source = temporary_directory();
        let destination = temporary_directory();
        let settings = settings_path(&source);
        fs::write(source.join("sync-stats.json"), b"{\"totalFilesSynced\":-1}").unwrap();
        let store = SyncStatsStore::open(&destination, &DashboardStats::default());
        assert!(store.import_legacy_from_settings(&settings).is_err());
        assert_eq!(store.snapshot().total_files_synced, 0);
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(destination).unwrap();
    }

    #[test]
    fn opening_stats_repairs_unsafe_counters_and_resets_old_daily_totals() {
        let today = super::local_date_key();
        let fallback = DashboardStats {
            files_today: 3,
            total_files: 5,
            days_stored: 2,
        };
        let cases = [
            (
                SyncStatsSnapshot {
                    total_files_synced: MAX_SAFE_INTEGER + 1,
                    files_synced_today: 7,
                    date: today.clone(),
                },
                5,
                7,
            ),
            (
                SyncStatsSnapshot {
                    total_files_synced: 7,
                    files_synced_today: MAX_SAFE_INTEGER + 1,
                    date: today.clone(),
                },
                7,
                3,
            ),
            (
                SyncStatsSnapshot {
                    total_files_synced: 9,
                    files_synced_today: 8,
                    date: "2000-01-01".to_string(),
                },
                9,
                0,
            ),
        ];

        for (stored, expected_total, expected_today) in cases {
            let directory = temporary_directory();
            fs::write(
                directory.join("sync-stats.json"),
                serde_json::to_vec(&stored).unwrap(),
            )
            .unwrap();

            let snapshot = SyncStatsStore::open(&directory, &fallback).snapshot();

            assert_eq!(snapshot.total_files_synced, expected_total);
            assert_eq!(snapshot.files_synced_today, expected_today);
            assert_eq!(snapshot.date, today);
            fs::remove_dir_all(directory).unwrap();
        }
    }

    #[test]
    fn sync_result_counters_saturate_at_the_safe_json_integer_limit() {
        let directory = temporary_directory();
        let today = super::local_date_key();
        fs::write(
            directory.join("sync-stats.json"),
            serde_json::to_vec(&SyncStatsSnapshot {
                total_files_synced: MAX_SAFE_INTEGER,
                files_synced_today: MAX_SAFE_INTEGER,
                date: today,
            })
            .unwrap(),
        )
        .unwrap();
        let store = SyncStatsStore::open(&directory, &DashboardStats::default());

        let snapshot = store.record_sync_result();

        assert_eq!(snapshot.total_files_synced, MAX_SAFE_INTEGER);
        assert_eq!(snapshot.files_synced_today, MAX_SAFE_INTEGER);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn history_fallback_refreshes_until_a_native_sync_is_recorded() {
        let directory = temporary_directory();
        let store = SyncStatsStore::open(
            &directory,
            &DashboardStats {
                files_today: 1,
                total_files: 2,
                days_stored: 1,
            },
        );
        store.refresh_history_fallback(&DashboardStats {
            files_today: 4,
            total_files: 8,
            days_stored: 2,
        });
        assert_eq!(store.snapshot().total_files_synced, 8);
        assert_eq!(store.snapshot().files_synced_today, 4);

        let after_sync = store.record_sync_result();
        store.refresh_history_fallback(&DashboardStats {
            files_today: 100,
            total_files: 100,
            days_stored: 10,
        });

        assert_eq!(store.snapshot(), after_sync);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn legacy_import_reports_missing_stats_and_rejects_invalid_date_keys() {
        let source = temporary_directory();
        let destination = temporary_directory();
        let settings = settings_path(&source);
        let store = SyncStatsStore::open(&destination, &DashboardStats::default());

        assert_eq!(
            store.import_legacy_from_settings(&settings).unwrap(),
            LegacyStatsImport::Missing
        );
        fs::write(
            source.join("sync-stats.json"),
            serde_json::to_vec(&SyncStatsSnapshot {
                total_files_synced: 5,
                files_synced_today: 1,
                date: "not-a-date".to_string(),
            })
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            store
                .import_legacy_from_settings(&settings)
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::InvalidData,
        );
        assert_eq!(store.snapshot().total_files_synced, 0);
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(destination).unwrap();
    }

    #[test]
    fn copy_counts_reset_only_the_daily_value_on_a_new_date() {
        let directory = temporary_directory();
        let store = SyncStatsStore::open(&directory, &DashboardStats::default());
        let today = store.record_sync_result().date;
        assert_eq!(store.copy_counts_for_date(&today), (1, 1));
        let another_date = if today == "2024-01-01" {
            "2024-01-02"
        } else {
            "2024-01-01"
        };
        assert_eq!(store.copy_counts_for_date(another_date), (0, 1));
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn legacy_stats_require_valid_calendar_dates() {
        let source = temporary_directory();
        let destination = temporary_directory();
        let settings = settings_path(&source);
        let store = SyncStatsStore::open(&destination, &DashboardStats::default());
        let stats_path = source.join("sync-stats.json");

        for invalid in ["2026-02-29", "2024-04-31", "2024-13-01", "2024-01-00"] {
            fs::write(
                &stats_path,
                serde_json::to_vec(&SyncStatsSnapshot {
                    total_files_synced: 5,
                    files_synced_today: 1,
                    date: invalid.to_string(),
                })
                .unwrap(),
            )
            .unwrap();
            let error = store.import_legacy_from_settings(&settings).unwrap_err();
            assert_eq!(error.kind(), std::io::ErrorKind::InvalidData, "{invalid}");
            assert_eq!(store.snapshot().total_files_synced, 0);
        }

        fs::write(
            stats_path,
            br#"{"totalFilesSynced":42,"filesSyncedToday":1,"date":"2024-02-29"}"#,
        )
        .unwrap();
        assert_eq!(
            store.import_legacy_from_settings(&settings).unwrap(),
            LegacyStatsImport::Imported
        );
        assert_eq!(store.snapshot().total_files_synced, 42);
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(destination).unwrap();
    }

    #[test]
    fn unreadable_baseline_preserves_malformed_bytes_until_repaired() {
        let directory = temporary_directory();
        fs::write(directory.join("sync-stats.json"), b"not valid JSON").unwrap();
        let fallback = DashboardStats {
            files_today: 3,
            total_files: 11,
            days_stored: 4,
        };

        let store = SyncStatsStore::open(&directory, &fallback);

        assert_eq!(store.snapshot().total_files_synced, 11);
        assert_eq!(store.snapshot().files_synced_today, 3);
        let path = directory.join("sync-stats.json");
        assert_eq!(fs::read(&path).unwrap(), b"not valid JSON");
        let source = temporary_directory();
        let settings = settings_path(&source);
        let repaired = format!(
            r#"{{"totalFilesSynced":80,"filesSyncedToday":7,"date":"{}"}}"#,
            store.snapshot().date
        );
        fs::write(source.join("sync-stats.json"), &repaired).unwrap();
        assert_eq!(
            store.import_legacy_from_settings(&settings).unwrap(),
            LegacyStatsImport::Preserved
        );
        store.refresh_history_fallback(&fallback);
        store.record_sync_result();
        assert_eq!(
            store.flush().unwrap_err().kind(),
            std::io::ErrorKind::InvalidData
        );
        assert_eq!(fs::read(&path).unwrap(), b"not valid JSON");
        fs::write(&path, repaired).unwrap();
        store.flush().unwrap();
        store.flush().unwrap();
        assert_eq!(
            SyncStatsStore::open(&directory, &fallback).copy_counts(),
            (8, 81)
        );
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn unreadable_baseline_retries_locked_totals_without_losing_or_double_counting_copies() {
        use std::os::windows::fs::OpenOptionsExt;
        let directory = temporary_directory();
        let path = directory.join("sync-stats.json");
        let date = super::local_date_key();
        let original = format!(r#"{{"totalFilesSynced":70,"filesSyncedToday":6,"date":"{date}"}}"#);
        fs::write(&path, &original).unwrap();
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        let history = DashboardStats {
            files_today: 2,
            total_files: 8,
            days_stored: 1,
        };
        let store = SyncStatsStore::open(&directory, &history);
        store.record_sync_result();
        assert!(store.flush().is_err());
        drop(lock);
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        store.flush().unwrap();
        assert_eq!(store.copy_counts(), (7, 71));
        assert_eq!(
            SyncStatsStore::open(&directory, &history).copy_counts(),
            (7, 71)
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn unreadable_stats_path_keeps_the_history_fallback_available() {
        let root = temporary_directory();
        let blocker = root.join("not-a-directory");
        fs::write(&blocker, b"block the stats directory").unwrap();
        let fallback = DashboardStats {
            files_today: 2,
            total_files: 7,
            days_stored: 1,
        };

        let store = SyncStatsStore::open(&blocker, &fallback);

        assert_eq!(store.snapshot().total_files_synced, 7);
        assert_eq!(store.snapshot().files_synced_today, 2);
        fs::remove_dir_all(root).unwrap();
    }
}
