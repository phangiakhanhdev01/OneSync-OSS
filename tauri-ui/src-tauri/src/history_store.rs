use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::functions::FunctionFlags;
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use time::format_description::well_known::Rfc3339;
use time::{Date, Month, OffsetDateTime, PrimitiveDateTime, Time, UtcOffset};
use unicase::UniCase;
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

const HISTORY_MIGRATION_KEY: &str = "history_json_migrated";
const VERIFIED_OWNED_JSON_KEY: &str = "history_owned_json_verified_sha256_v1";
const RESTORE_MIGRATION_KEY: &str = "history_retention_backfill_v1";
const RECORD_LEGACY_EVENT: &str =
    "INSERT OR IGNORE INTO processed_legacy_events(id_hash) VALUES (?1)";
const MAX_HISTORY_QUERY_CHARS: usize = 1_024;

// Use canonical caseless matching without making accented and unaccented text
// equivalent. Only query keys are folded; event payloads and paths stay literal.
fn history_search_key(value: &str) -> String {
    if value.is_ascii() {
        return value.to_ascii_lowercase();
    }
    let decomposed = value.nfd().collect::<String>();
    UniCase::new(decomposed).to_folded_case().nfc().collect()
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFilters {
    pub level: Option<String>,
    pub sync_id: Option<String>,
    pub query: Option<String>,
    pub file_name_query: Option<String>,
    pub file_query: Option<String>,
    pub activity_query: Option<String>,
    pub remote_activity_query: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub min_bytes: Option<i64>,
    pub max_bytes: Option<i64>,
    #[serde(default)]
    pub localized_message_keys: Vec<String>,
    #[serde(default)]
    pub localized_activity_message_keys: Vec<String>,
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryQueryOptions {
    pub page: usize,
    pub limit: usize,
    pub sort_key: Option<String>,
    pub sort_direction: Option<String>,
    pub include_unassigned: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HistoryEventType {
    Success,
    Warning,
    Error,
    Info,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryDeleteScope {
    pub start_ms: Option<i64>,
    pub end_exclusive_ms: Option<i64>,
    pub types: Vec<HistoryEventType>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryDeletePreview {
    pub scope: HistoryDeleteScope,
    pub count: usize,
    // SQLite row IDs are 64-bit; round-trip them losslessly through JavaScript.
    through_id: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LegacyHistoryCleanup {
    NotNeeded,
    Removed,
    RetainedUnverified,
    RetainedOutsideSelection,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryDeleteResult {
    pub deleted: usize,
    pub legacy_cleanup: LegacyHistoryCleanup,
}

#[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySummary {
    pub events: usize,
    pub files: usize,
    pub bytes: f64,
    pub unknown_byte_files: usize,
    pub issues: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardStats {
    pub files_today: usize,
    pub total_files: usize,
    pub days_stored: usize,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPage {
    pub items: Vec<Value>,
    pub summary: HistorySummary,
    pub page: usize,
    pub limit: usize,
    pub sort_key: String,
    pub sort_direction: String,
    pub total_pages: usize,
    pub first_item: usize,
    pub last_item: usize,
}

/// Counts for an explicit legacy History import.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HistoryImportReport {
    /// Valid rows inserted into the local store, excluding already-imported rows.
    pub imported: usize,
    /// Valid rows previously processed or matching an existing event.
    pub already_processed: usize,
    /// Entries that are not objects or lack a valid timestamp.
    pub invalid: usize,
}

pub type HistoryJsonImportReport = HistoryImportReport;

pub struct HistoryStore {
    connection: Connection,
    database_path: PathBuf,
    legacy_path: PathBuf,
}

impl HistoryStore {
    pub fn open(
        database_path: impl AsRef<Path>,
        legacy_path: impl AsRef<Path>,
    ) -> rusqlite::Result<Self> {
        if let Some(parent) = database_path.as_ref().parent() {
            fs::create_dir_all(parent)
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        }
        let database_path = database_path.as_ref().to_path_buf();
        let mut connection = Connection::open(&database_path)?;
        connection.create_scalar_function(
            "history_search_key",
            1,
            FunctionFlags::SQLITE_UTF8
                | FunctionFlags::SQLITE_DETERMINISTIC
                | FunctionFlags::SQLITE_DIRECTONLY,
            |context| Ok(history_search_key(&context.get::<String>(0)?)),
        )?;
        connection.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             CREATE TABLE IF NOT EXISTS metadata (
               key TEXT PRIMARY KEY,
               value TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS history_events (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               event_id TEXT NOT NULL UNIQUE,
               timestamp_ms INTEGER NOT NULL,
               sync_id TEXT,
               level TEXT,
               is_sync_result INTEGER NOT NULL,
               bytes REAL,
               file_path TEXT,
               file_name TEXT,
               search_text TEXT NOT NULL,
               payload TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS imported_history_events (
               event_id TEXT PRIMARY KEY NOT NULL
             );
             CREATE TABLE IF NOT EXISTS legacy_sqlite_progress (
               source_hash BLOB PRIMARY KEY NOT NULL,
               last_id INTEGER NOT NULL,
               last_payload_hash BLOB NOT NULL
             ) WITHOUT ROWID;
             CREATE INDEX IF NOT EXISTS history_events_time
               ON history_events(timestamp_ms DESC, id DESC);
             CREATE INDEX IF NOT EXISTS history_events_sync_time
               ON history_events(sync_id, timestamp_ms DESC, id DESC);
             CREATE INDEX IF NOT EXISTS history_events_path
               ON history_events(file_path);
             CREATE INDEX IF NOT EXISTS history_events_result_time
               ON history_events(is_sync_result, timestamp_ms);
             CREATE INDEX IF NOT EXISTS history_events_level_time
               ON history_events(level, timestamp_ms);",
        )?;

        ensure_file_name_column(&mut connection)?;
        ensure_legacy_event_ledger(&mut connection)?;

        let mut store = Self {
            connection,
            database_path,
            legacy_path: legacy_path.as_ref().to_path_buf(),
        };
        store.migrate_legacy_json()?;
        Ok(store)
    }

    pub fn insert(&self, event: &Value) -> rusqlite::Result<bool> {
        let Some(mut payload) = event.as_object().cloned() else {
            return Ok(false);
        };
        let event_id = string_field(&payload, "eventId")
            .filter(|value| !value.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        payload.insert("eventId".to_string(), Value::String(event_id.clone()));
        let Some(timestamp_ms) = string_field(&payload, "time").and_then(parse_timestamp_ms) else {
            return Ok(false);
        };
        let payload_value = Value::Object(payload.clone());
        let sync_id = string_field(&payload, "syncId");
        let level = string_field(&payload, "level");
        let bytes = payload
            .get("bytes")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite());
        let file_path = string_field(&payload, "filePath");
        let file_name = file_path.and_then(file_name_from_path);
        let search_text = ["syncName", "message", "detail", "filePath"]
            .iter()
            .filter_map(|field| string_field(&payload, field))
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        let is_sync_result = is_sync_result(&payload);
        let payload_json = serde_json::to_string(&payload_value)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        self.connection.execute(
            "INSERT OR IGNORE INTO history_events
               (event_id, timestamp_ms, sync_id, level, is_sync_result, bytes, file_path, file_name, search_text, payload)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                event_id,
                timestamp_ms,
                sync_id,
                level,
                i64::from(is_sync_result),
                bytes,
                file_path,
                file_name,
                search_text,
                payload_json,
            ],
        )?;
        Ok(self.connection.changes() == 1)
    }

    pub fn import_legacy_json_file(
        &mut self,
        source_path: impl AsRef<Path>,
    ) -> rusqlite::Result<usize> {
        Ok(self.import_legacy_json_file_report(source_path)?.imported)
    }

    pub fn import_legacy_json_file_report(
        &mut self,
        source_path: impl AsRef<Path>,
    ) -> rusqlite::Result<HistoryJsonImportReport> {
        let contents = match fs::read(source_path) {
            Ok(contents) => contents,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(HistoryJsonImportReport::default());
            }
            Err(error) => {
                return Err(rusqlite::Error::ToSqlConversionFailure(Box::new(error)));
            }
        };
        let digest = sha256_hex(&contents);
        let migration_key = format!("history_json_import_{digest}");
        // Retain the report for identical source bytes. A changed backup must
        // still be hashed and validated, but unchanged backups need neither
        // another JSON parse nor a write transaction on each Setup startup.
        let cached: Option<String> = self
            .connection
            .query_row(
                "SELECT value FROM metadata WHERE key = ?1",
                [&migration_key],
                |r| r.get(0),
            )
            .optional()?;
        if let Some((already_processed, invalid)) = cached
            .as_deref()
            .and_then(|v| v.strip_prefix("counts-v1:"))
            .and_then(|v| v.split_once(':'))
            .and_then(|(valid, invalid)| Some((valid.parse().ok()?, invalid.parse().ok()?)))
        {
            return Ok(HistoryImportReport {
                imported: 0,
                already_processed,
                invalid,
            });
        }
        let entries = serde_json::from_slice::<Vec<Value>>(&contents)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let migrated: bool = transaction
            .query_row(
                "SELECT 1 FROM metadata WHERE key = ?1",
                [&migration_key],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        let report = Self::import_json_entries(&transaction, &entries, migrated)?;
        // A timestamp-only marker from an older build remains authoritative:
        // compute its counts once without re-inserting old events.
        transaction.execute(
            "INSERT OR REPLACE INTO metadata (key, value) VALUES (?1, ?2)",
            params![
                migration_key,
                format!(
                    "counts-v1:{}:{}",
                    report.imported + report.already_processed,
                    report.invalid
                )
            ],
        )?;
        transaction.commit()?;
        Ok(report)
    }

    pub fn import_legacy_database(
        &mut self,
        source_path: impl AsRef<Path>,
    ) -> rusqlite::Result<usize> {
        Ok(self.import_legacy_database_report(source_path)?.imported)
    }

    pub fn import_legacy_database_report(
        &mut self,
        source_path: impl AsRef<Path>,
    ) -> rusqlite::Result<HistoryImportReport> {
        let source_path = source_path.as_ref();
        match fs::metadata(source_path) {
            Ok(metadata) if metadata.is_file() => {}
            Ok(_) => return Ok(HistoryImportReport::default()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(HistoryImportReport::default());
            }
            Err(error) => {
                return Err(rusqlite::Error::ToSqlConversionFailure(Box::new(error)));
            }
        }
        let source_path = fs::canonicalize(source_path)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        let target_path = fs::canonicalize(&self.database_path)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        if source_path == target_path {
            return Ok(HistoryImportReport::default());
        }

        // Old cursors could advance past a structurally invalid row. Rescan
        // each old source once under a new key, preserving deletion tombstones.
        let source_hash = Sha256::new()
            .chain_update(b"onesync-sqlite-validated-cursor-v2\0")
            .chain_update(source_path.as_os_str().as_encoded_bytes())
            .finalize();
        let mut source = Connection::open_with_flags(
            source_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        let source = source.transaction()?;
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Check the last immutable source record before resuming, in case a
        // backup replaced the database at this path. One indexed probe avoids
        // replaying the entire SQLite journal on every Setup launch.
        let checkpoint = transaction
            .query_row(
                "SELECT last_id, last_payload_hash FROM legacy_sqlite_progress WHERE source_hash = ?1",
                [source_hash.as_slice()],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?)),
            )
            .optional()?;
        let mut after_id = i64::MIN;
        if let Some((id, expected)) = checkpoint {
            let anchor = source
                .query_row(
                    "SELECT payload FROM history_events WHERE id = ?1",
                    [id],
                    |row| row.get::<_, String>(0),
                )
                .optional()?;
            if anchor.is_some_and(|payload| Sha256::digest(payload).as_slice() == expected) {
                after_id = id;
            }
        }
        let mut statement =
            source.prepare("SELECT id, payload FROM history_events WHERE id > ?1 ORDER BY id")?;
        let mut rows = statement.query([after_id])?;
        let mut last_row = None;
        let mut report = HistoryImportReport::default();
        while let Some(row) = rows.next()? {
            let id = row.get::<_, i64>(0)?;
            let payload = row.get::<_, String>(1)?;
            let mut event: Value = serde_json::from_str(&payload).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    payload.len(),
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
            if event
                .as_object()
                .and_then(|row| string_field(row, "time"))
                .and_then(parse_timestamp_ms)
                .is_none()
            {
                report.invalid += 1;
                continue;
            }
            if event["eventId"]
                .as_str()
                .is_none_or(|v| v.trim().is_empty())
            {
                event["eventId"] = Value::String(format!(
                    "legacy-sqlite-v1-{id}-{}",
                    sha256_hex(payload.as_bytes())
                ));
            }
            if Self::insert_in_transaction(&transaction, &event)? {
                report.imported += 1;
            } else {
                report.already_processed += 1;
            }
            // Keep the checkpoint before the first bad row. Valid later rows
            // can commit now; the identity ledger deduplicates them on retry.
            if report.invalid == 0 {
                last_row = Some((id, payload));
            }
        }
        if let Some((id, payload)) = last_row {
            transaction.execute(
                "INSERT OR REPLACE INTO legacy_sqlite_progress(source_hash, last_id, last_payload_hash)
                 VALUES (?1, ?2, ?3)",
                params![source_hash.as_slice(), id, Sha256::digest(payload).as_slice()],
            )?;
        }
        transaction.commit()?;
        Ok(report)
    }

    pub fn recent(&self, limit: usize) -> rusqlite::Result<Vec<Value>> {
        let limit = limit.clamp(1, 500) as i64;
        let mut statement = self.connection.prepare(
            "SELECT payload FROM history_events ORDER BY timestamp_ms DESC, id DESC LIMIT ?1",
        )?;
        let rows = statement.query_map([limit], |row| row.get::<_, String>(0))?;
        rows.map(|row| {
            let payload = row?;
            serde_json::from_str(&payload).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    payload.len(),
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })
        })
        .collect()
    }

    pub fn successful_copy_profile_ids(&self, file_path: &str) -> rusqlite::Result<Vec<String>> {
        let mut statement = self.connection.prepare(
            "SELECT sync_id, payload FROM history_events
             WHERE is_sync_result = 1
               AND sync_id IS NOT NULL
               AND sync_id <> ''
               AND NOT EXISTS (
                 SELECT 1 FROM imported_history_events imported
                 WHERE imported.event_id = history_events.event_id
               )
               AND lower(replace(file_path, char(92), '/'))
                   = lower(replace(?1, char(92), '/'))",
        )?;
        let rows = statement.query_map([file_path], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut profile_ids = Vec::new();
        for row in rows {
            let (profile_id, payload) = row?;
            let payload: Value = serde_json::from_str(&payload).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    payload.len(),
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
            if is_successful_copy(&payload) {
                profile_ids.push(profile_id);
            }
        }
        Ok(profile_ids)
    }

    pub fn downloadable_copied_file(
        &self,
        event_id: &str,
    ) -> rusqlite::Result<Option<(String, PathBuf)>> {
        if event_id.trim().is_empty()
            || event_id.len() > 256
            || event_id.chars().any(char::is_control)
        {
            return Ok(None);
        }

        let row = self
            .connection
            .query_row(
                "SELECT sync_id, file_path, payload FROM history_events
                 WHERE event_id = ?1
                   AND NOT EXISTS (
                     SELECT 1 FROM imported_history_events imported
                     WHERE imported.event_id = history_events.event_id
                   )",
                [event_id],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((Some(sync_id), Some(file_path), payload)) = row else {
            return Ok(None);
        };
        let payload: Value = serde_json::from_str(&payload).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                payload.len(),
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?;
        if !is_successful_copy(&payload) || file_path.trim().is_empty() {
            return Ok(None);
        }

        Ok(Some((sync_id, PathBuf::from(file_path))))
    }

    pub fn dashboard_stats(
        &self,
        today_start_ms: i64,
        tomorrow_start_ms: i64,
        now_ms: i64,
    ) -> rusqlite::Result<DashboardStats> {
        let (total_files, files_today, oldest_event): (i64, i64, Option<i64>) =
            self.connection.query_row(
                "SELECT
                   COALESCE(SUM(CASE WHEN is_sync_result = 1 THEN 1 ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN is_sync_result = 1
                     AND timestamp_ms >= ?1 AND timestamp_ms < ?2 THEN 1 ELSE 0 END), 0),
                   MIN(timestamp_ms)
                 FROM history_events WHERE timestamp_ms <= ?3",
                params![today_start_ms, tomorrow_start_ms, now_ms],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )?;
        let days_stored = if let Some(oldest) = oldest_event {
            let oldest_day = local_date_for_timestamp_ms(oldest)?;
            let current_day = local_date_for_timestamp_ms(today_start_ms)?;
            (current_day.to_julian_day() - oldest_day.to_julian_day() + 1).max(1) as usize
        } else {
            0
        };

        Ok(DashboardStats {
            files_today: files_today.max(0) as usize,
            total_files: total_files.max(0) as usize,
            days_stored,
        })
    }

    pub fn days_stored_today(&self) -> rusqlite::Result<usize> {
        let now = OffsetDateTime::now_utc();
        let offset = UtcOffset::local_offset_at(now)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        let today = now.to_offset(offset).date();
        let now_ms = i64::try_from(now.unix_timestamp_nanos() / 1_000_000)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        let oldest_event: Option<i64> = self.connection.query_row(
            "SELECT MIN(timestamp_ms) FROM history_events WHERE timestamp_ms <= ?1",
            [now_ms],
            |row| row.get(0),
        )?;
        oldest_event.map_or(Ok(0), |oldest| {
            let oldest_day = local_date_for_timestamp_ms(oldest)?;
            Ok((today.to_julian_day() - oldest_day.to_julian_day() + 1).max(1) as usize)
        })
    }

    pub fn dashboard_stats_today(&self) -> rusqlite::Result<DashboardStats> {
        let now = OffsetDateTime::now_utc();
        let local_offset = UtcOffset::local_offset_at(now)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        let today = now.to_offset(local_offset).date();
        let tomorrow = today.next_day().ok_or_else(|| {
            rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "local date is out of range",
            )))
        })?;
        let today_start_ms = local_midnight_timestamp(today)?;
        let tomorrow_start_ms = local_midnight_timestamp(tomorrow)?;
        let now_ms = i64::try_from(now.unix_timestamp_nanos() / 1_000_000)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        self.dashboard_stats(today_start_ms, tomorrow_start_ms, now_ms)
    }

    pub fn query(
        &self,
        filters: &HistoryFilters,
        options: &HistoryQueryOptions,
    ) -> rusqlite::Result<HistoryPage> {
        let invalid_filter = || {
            rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "history filter is invalid",
            )))
        };
        let level = match filters.level.as_deref() {
            Some("success" | "warning" | "error" | "info") => filters.level.as_deref(),
            Some(_) => return Err(invalid_filter()),
            None => None,
        };
        let sync_id = filters
            .sync_id
            .as_deref()
            .filter(|value| !value.is_empty() && *value != "all");
        let query = filters.query.as_deref().unwrap_or_default().trim();
        let file_name_query = filters
            .file_name_query
            .as_deref()
            .unwrap_or_default()
            .trim();
        let file_query = filters.file_query.as_deref().unwrap_or_default().trim();
        let activity_query = filters.activity_query.as_deref().unwrap_or_default().trim();
        let remote_activity_query = filters
            .remote_activity_query
            .as_deref()
            .unwrap_or_default()
            .trim();
        if [
            query,
            file_name_query,
            file_query,
            activity_query,
            remote_activity_query,
        ]
        .iter()
        .any(|value| value.encode_utf16().count() > MAX_HISTORY_QUERY_CHARS)
            || filters.min_bytes.is_some_and(|bytes| bytes < 0)
            || filters.max_bytes.is_some_and(|bytes| bytes < 0)
            || filters
                .min_bytes
                .zip(filters.max_bytes)
                .is_some_and(|(min, max)| min > max)
        {
            return Err(invalid_filter());
        }
        let query = history_search_key(query);
        let file_name_query = history_search_key(file_name_query);
        let file_query = history_search_key(file_query);
        let activity_query = history_search_key(activity_query);
        let remote_activity_query = history_search_key(remote_activity_query);
        let mut conditions = Vec::new();
        let mut parameters = Vec::<rusqlite::types::Value>::new();

        match level {
            Some("success") => conditions.push("is_sync_result = 1".to_string()),
            Some("info") => conditions
                .push("(level = 'info' OR (level = 'success' AND is_sync_result = 0))".to_string()),
            Some(level) => {
                conditions.push("level = ?".to_string());
                parameters.push(level.to_string().into());
            }
            None => {}
        }
        if let Some(sync_id) = sync_id {
            conditions.push(if options.include_unassigned {
                "(sync_id = ? OR sync_id IS NULL)".to_string()
            } else {
                "sync_id = ?".to_string()
            });
            parameters.push(sync_id.to_string().into());
        }
        if !query.is_empty() {
            let mut search_conditions =
                vec!["instr(history_search_key(search_text), ?) > 0".to_string()];
            parameters.push(query.into());
            let message_keys = filters
                .localized_message_keys
                .iter()
                .filter(|key| !key.is_empty() && key.len() <= 100)
                .take(64)
                .collect::<Vec<_>>();
            if !message_keys.is_empty() {
                search_conditions.push(format!(
                    "json_extract(payload, '$.messageKey') IN ({})",
                    vec!["?"; message_keys.len()].join(",")
                ));
                parameters.extend(message_keys.into_iter().map(|key| key.to_string().into()));
            }
            conditions.push(format!("({})", search_conditions.join(" OR ")));
        }
        if !file_name_query.is_empty() {
            conditions
                .push("instr(history_search_key(COALESCE(file_name, '')), ?) > 0".to_string());
            parameters.push(file_name_query.into());
        }
        if !file_query.is_empty() {
            conditions
                .push("instr(history_search_key(COALESCE(file_path, '')), ?) > 0".to_string());
            parameters.push(file_query.into());
        }
        if !activity_query.is_empty() {
            let mut activity_conditions = vec![
                "instr(history_search_key(CAST(COALESCE(json_extract(payload, '$.message'), '') AS TEXT)), ?) > 0".to_string(),
                "instr(history_search_key(CAST(COALESCE(json_extract(payload, '$.detail'), '') AS TEXT)), ?) > 0".to_string(),
            ];
            parameters.push(activity_query.clone().into());
            parameters.push(activity_query.into());
            let message_keys = filters
                .localized_activity_message_keys
                .iter()
                .filter(|key| !key.is_empty() && key.len() <= 100)
                .take(64)
                .collect::<Vec<_>>();
            if !message_keys.is_empty() {
                activity_conditions.push(format!(
                    "json_extract(payload, '$.messageKey') IN ({})",
                    vec!["?"; message_keys.len()].join(",")
                ));
                parameters.extend(message_keys.into_iter().map(|key| key.to_string().into()));
            }
            conditions.push(format!("({})", activity_conditions.join(" OR ")));
        }
        if !remote_activity_query.is_empty() {
            let mut activity_conditions = vec![
                "instr(history_search_key(CAST(COALESCE(json_extract(payload, '$.message'), '') AS TEXT)), ?) > 0".to_string(),
            ];
            parameters.push(remote_activity_query.into());
            let message_keys = filters
                .localized_activity_message_keys
                .iter()
                .filter(|key| !key.is_empty() && key.len() <= 100)
                .take(64)
                .collect::<Vec<_>>();
            if !message_keys.is_empty() {
                activity_conditions.push(format!(
                    "json_extract(payload, '$.messageKey') IN ({})",
                    vec!["?"; message_keys.len()].join(",")
                ));
                parameters.extend(message_keys.into_iter().map(|key| key.to_string().into()));
            }
            conditions.push(format!("({})", activity_conditions.join(" OR ")));
        }
        if let Some(min_bytes) = filters.min_bytes {
            conditions.push("bytes >= ?".to_string());
            parameters.push(min_bytes.into());
        }
        if let Some(max_bytes) = filters.max_bytes {
            conditions.push("bytes <= ?".to_string());
            parameters.push(max_bytes.into());
        }
        let from_ms = filters
            .from
            .as_deref()
            .map(|date| local_date_bound(date, false))
            .transpose()?;
        let to_exclusive_ms = filters
            .to
            .as_deref()
            .map(|date| local_date_bound(date, true))
            .transpose()?;
        if from_ms
            .zip(to_exclusive_ms)
            .is_some_and(|(from, to)| from >= to)
        {
            return Err(rusqlite::Error::ToSqlConversionFailure(Box::new(
                std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "history date range is reversed",
                ),
            )));
        }
        if let Some(from_ms) = from_ms {
            conditions.push("timestamp_ms >= ?".to_string());
            parameters.push(from_ms.into());
        }
        if let Some(to_exclusive_ms) = to_exclusive_ms {
            conditions.push("timestamp_ms < ?".to_string());
            parameters.push(to_exclusive_ms.into());
        }

        let where_clause = if conditions.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", conditions.join(" AND "))
        };
        // The aggregate and rows must describe the same committed WAL snapshot.
        let snapshot = self.connection.unchecked_transaction()?;
        let (events, files, bytes, unknown_byte_files, issues): (i64, i64, f64, i64, i64) =
            snapshot.query_row(
                &format!(
                    "SELECT COUNT(*) AS events,
                       COALESCE(SUM(is_sync_result), 0) AS files,
                       COALESCE(SUM(CASE WHEN is_sync_result = 1 AND bytes IS NOT NULL THEN bytes ELSE 0 END), 0) AS bytes,
                       COALESCE(SUM(CASE WHEN is_sync_result = 1 AND bytes IS NULL THEN 1 ELSE 0 END), 0) AS unknown_byte_files,
                       COALESCE(SUM(CASE WHEN level IN ('error', 'warning') THEN 1 ELSE 0 END), 0) AS issues
                     FROM history_events {where_clause}"
                ),
                rusqlite::params_from_iter(parameters.iter()),
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )?;

        let limit = match options.limit {
            1..=100 | 200 => options.limit,
            _ => 50,
        };
        let events = events.max(0) as usize;
        let total_pages = (events.div_ceil(limit)).max(1);
        let page = options.page.clamp(1, total_pages);
        let sort_key = match options.sort_key.as_deref() {
            Some(
                "syncName" | "level" | "message" | "detail" | "filePath" | "fileName" | "bytes",
            ) => options.sort_key.as_deref().unwrap(),
            _ => "time",
        };
        let sort_column = match sort_key {
            "syncName" => "lower(COALESCE(json_extract(payload, '$.syncName'), ''))",
            "level" => "lower(COALESCE(level, ''))",
            "message" => "lower(COALESCE(json_extract(payload, '$.message'), ''))",
            "detail" => "lower(COALESCE(json_extract(payload, '$.detail'), ''))",
            "filePath" => "lower(COALESCE(file_path, ''))",
            "fileName" => "lower(COALESCE(file_name, ''))",
            "bytes" => "bytes",
            _ => "timestamp_ms",
        };
        let sort_direction = if options.sort_direction.as_deref() == Some("asc") {
            "ASC"
        } else {
            "DESC"
        };
        let tie_direction = if sort_key == "time" {
            sort_direction
        } else {
            "DESC"
        };
        let offset = (page - 1) * limit;
        let mut row_parameters = parameters;
        row_parameters.push((limit as i64).into());
        row_parameters.push((offset as i64).into());
        let mut statement = snapshot.prepare(&format!(
            "SELECT history_events.payload,
                    EXISTS(
                      SELECT 1 FROM imported_history_events imported
                      WHERE imported.event_id = history_events.event_id
                    )
             FROM history_events {where_clause}
             ORDER BY {sort_column} {sort_direction}, timestamp_ms DESC, id {tie_direction}
             LIMIT ? OFFSET ?"
        ))?;
        let rows = statement
            .query_map(rusqlite::params_from_iter(row_parameters.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
            })?;
        let items = rows
            .map(|row| {
                let (serialized, is_imported) = row?;
                let mut payload = serde_json::from_str::<Value>(&serialized).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        serialized.len(),
                        rusqlite::types::Type::Text,
                        Box::new(error),
                    )
                })?;
                if is_imported && let Some(payload) = payload.as_object_mut() {
                    payload.insert("isImported".to_string(), Value::Bool(true));
                }
                Ok(payload)
            })
            .collect::<rusqlite::Result<Vec<Value>>>()?;
        drop(statement);
        snapshot.commit()?;
        let item_count = items.len();

        Ok(HistoryPage {
            items,
            summary: HistorySummary {
                events,
                files: files.max(0) as usize,
                bytes,
                unknown_byte_files: unknown_byte_files.max(0) as usize,
                issues: issues.max(0) as usize,
            },
            page,
            limit,
            sort_key: sort_key.to_string(),
            sort_direction: sort_direction.to_lowercase(),
            total_pages,
            first_item: if events == 0 { 0 } else { offset + 1 },
            last_item: offset + item_count,
        })
    }

    pub fn preview_delete(
        &self,
        scope: &HistoryDeleteScope,
    ) -> rusqlite::Result<HistoryDeletePreview> {
        let (where_clause, parameters) = delete_conditions(scope)?;
        self.connection.query_row(
            &format!("SELECT COUNT(*), COALESCE(MAX(id), 0) FROM history_events {where_clause}"),
            rusqlite::params_from_iter(parameters.iter()),
            |row| {
                Ok(HistoryDeletePreview {
                    scope: scope.clone(),
                    count: row.get::<_, i64>(0)? as usize,
                    through_id: row.get::<_, i64>(1)?.to_string(),
                })
            },
        )
    }

    pub fn delete_scope(
        &mut self,
        preview: &HistoryDeletePreview,
    ) -> rusqlite::Result<HistoryDeleteResult> {
        let scope = &preview.scope;
        let (mut where_clause, mut parameters) = delete_conditions(scope)?;
        let through_id = preview
            .through_id
            .parse::<i64>()
            .ok()
            .filter(|id| *id > 0 && preview.count > 0)
            .ok_or_else(invalid_delete_scope)?;
        // Events are immutable. AUTOINCREMENT never reuses row IDs, even after
        // clearing the whole table, so later/backdated arrivals are excluded.
        where_clause.push_str(if where_clause.is_empty() {
            "WHERE id <= ?"
        } else {
            " AND id <= ?"
        });
        parameters.push(through_id.into());
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let deleted = transaction.execute(
            &format!("DELETE FROM history_events {where_clause}"),
            rusqlite::params_from_iter(parameters.iter()),
        )?;
        if deleted != preview.count {
            // A concurrent deletion changed the reviewed set. Roll back rather
            // than committing a partial deletion or removing the legacy backup.
            return Err(rusqlite::Error::StatementChangedRows(deleted));
        }
        transaction.execute(
            "DELETE FROM imported_history_events
             WHERE event_id NOT IN (SELECT event_id FROM history_events)",
            [],
        )?;
        let full_scope =
            scope.start_ms.is_none() && scope.end_exclusive_ms.is_none() && scope.types.len() == 4;
        // A repaired owned JSON file can first import after a preview. Do not
        // clear its backup while any events are outside the committed selection.
        let has_remaining = full_scope
            && transaction.query_row("SELECT EXISTS(SELECT 1 FROM history_events)", [], |row| {
                row.get::<_, bool>(0)
            })?;
        // Freeze the proof with the row-selection transaction. A concurrent
        // first import after commit must not authorize cleanup of those new rows.
        let expected: rusqlite::Result<Option<String>> = if full_scope && !has_remaining {
            transaction
                .query_row(
                    "SELECT value FROM metadata WHERE key = ?1",
                    [VERIFIED_OWNED_JSON_KEY],
                    |row| row.get(0),
                )
                .optional()
        } else {
            Ok(None)
        };
        transaction.commit()?;
        let legacy_cleanup = if full_scope {
            match expected.and_then(|expected| {
                self.cleanup_owned_legacy_json(has_remaining, expected.as_deref())
            }) {
                Ok(cleanup) => cleanup,
                Err(error) => {
                    log::warn!("Unable to clean up legacy JSON after deleting History: {error}");
                    LegacyHistoryCleanup::Failed
                }
            }
        } else {
            LegacyHistoryCleanup::NotNeeded
        };
        Ok(HistoryDeleteResult {
            deleted,
            legacy_cleanup,
        })
    }

    fn cleanup_owned_legacy_json(
        &self,
        has_remaining: bool,
        expected: Option<&str>,
    ) -> rusqlite::Result<LegacyHistoryCleanup> {
        // An old migration-complete timestamp doesn't prove that these bytes
        // were imported without loss. Never unlink without the snapshot proof.
        match fs::symlink_metadata(&self.legacy_path) {
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(LegacyHistoryCleanup::NotNeeded);
            }
            Err(error) => return Err(rusqlite::Error::ToSqlConversionFailure(Box::new(error))),
        }
        if has_remaining {
            return Ok(LegacyHistoryCleanup::RetainedOutsideSelection);
        }
        let Some(expected) = expected else {
            return Ok(LegacyHistoryCleanup::RetainedUnverified);
        };
        remove_verified_legacy_file(&self.legacy_path, expected)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
    }

    fn migrate_legacy_json(&mut self) -> rusqlite::Result<()> {
        let migrated: bool = self
            .connection
            .query_row(
                "SELECT 1 FROM metadata WHERE key = ?1",
                [HISTORY_MIGRATION_KEY],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if migrated {
            return Ok(());
        }

        let entries_and_digest = match fs::read(&self.legacy_path) {
            Ok(contents) => match serde_json::from_slice::<Value>(&contents) {
                Ok(Value::Array(entries)) => Some((entries, sha256_hex(&contents))),
                Ok(_) => None,
                Err(_) => return Ok(()),
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(rusqlite::Error::ToSqlConversionFailure(Box::new(error))),
        };

        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let migration_claimed = transaction.execute(
            "INSERT OR IGNORE INTO metadata (key, value) VALUES (?1, ?2)",
            params![HISTORY_MIGRATION_KEY, timestamp_now()],
        )? > 0;
        if !migration_claimed {
            return Ok(());
        }
        if let Some((entries, digest)) = entries_and_digest {
            let report = Self::import_json_entries(&transaction, &entries, false)?;
            // Duplicate identities can mask different payloads. Require proof
            // that every row in this owned snapshot actually entered SQLite.
            if report.imported == entries.len() {
                transaction.execute(
                    "INSERT INTO metadata (key, value) VALUES (?1, ?2)",
                    params![VERIFIED_OWNED_JSON_KEY, digest],
                )?;
            }
        }
        transaction.execute(
            "INSERT OR IGNORE INTO metadata (key, value) VALUES (?1, ?2)",
            params![RESTORE_MIGRATION_KEY, timestamp_now()],
        )?;
        transaction.commit()
    }

    fn import_json_entries(
        transaction: &rusqlite::Transaction<'_>,
        entries: &[Value],
        already_migrated: bool,
    ) -> rusqlite::Result<HistoryJsonImportReport> {
        let mut report = HistoryJsonImportReport::default();
        let mut occurrences = HashMap::<String, usize>::new();
        for entry in entries {
            let Some(payload) = entry.as_object() else {
                report.invalid += 1;
                continue;
            };
            if string_field(payload, "time")
                .and_then(parse_timestamp_ms)
                .is_none()
            {
                report.invalid += 1;
                continue;
            }
            if already_migrated {
                report.already_processed += 1;
                continue;
            }

            let mut anonymous;
            let event = if string_field(payload, "eventId").is_some_and(|id| !id.trim().is_empty())
            {
                entry
            } else {
                let mut identity = payload.clone();
                identity.remove("eventId");
                let mut identity = Value::Object(identity);
                identity.sort_all_objects();
                let serialized = serde_json::to_vec(&identity)
                    .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
                let fingerprint = sha256_hex(&serialized);
                // Per-payload ordinals preserve real repeated events while ignoring
                // source row positions, malformed neighbors and JSON key ordering.
                let occurrence = occurrences.entry(fingerprint.clone()).or_default();
                *occurrence += 1;
                anonymous = entry.clone();
                anonymous["eventId"] =
                    Value::String(format!("legacy-json-v1-{fingerprint}-{occurrence}"));
                &anonymous
            };
            if Self::insert_in_transaction(transaction, event)? {
                report.imported += 1;
            } else {
                report.already_processed += 1;
            }
        }
        Ok(report)
    }

    fn insert_in_transaction(
        transaction: &rusqlite::Transaction<'_>,
        event: &Value,
    ) -> rusqlite::Result<bool> {
        let Some(payload) = event.as_object() else {
            return Ok(false);
        };
        let Some(timestamp_ms) = string_field(payload, "time").and_then(parse_timestamp_ms) else {
            return Ok(false);
        };
        let event_id = string_field(payload, "eventId")
            .filter(|value| !value.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        // Live provenance is cleared on deletion. Keep only identity hashes in
        // the import ledger, including collisions with pre-existing local rows.
        // This also handles repaired JSON and moved/replaced SQLite backups.
        if transaction
            .prepare_cached(RECORD_LEGACY_EVENT)?
            .execute([Sha256::digest(&event_id).as_slice()])?
            == 0
        {
            return Ok(false);
        }
        let mut normalized = payload.clone();
        normalized.insert("eventId".to_string(), Value::String(event_id.clone()));
        let payload_value = Value::Object(normalized.clone());
        let search_text = ["syncName", "message", "detail", "filePath"]
            .iter()
            .filter_map(|field| string_field(&normalized, field))
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        let bytes = normalized
            .get("bytes")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite());
        let file_path = string_field(&normalized, "filePath");
        let file_name = file_path.and_then(file_name_from_path);
        let serialized = serde_json::to_string(&payload_value)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        let inserted = transaction.execute(
            "INSERT OR IGNORE INTO history_events
               (event_id, timestamp_ms, sync_id, level, is_sync_result, bytes, file_path, file_name, search_text, payload)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                event_id,
                timestamp_ms,
                string_field(&normalized, "syncId"),
                string_field(&normalized, "level"),
                i64::from(is_sync_result(&normalized)),
                bytes,
                file_path,
                file_name,
                search_text,
                serialized,
            ],
        )?;
        if inserted == 1 {
            transaction.execute(
                "INSERT OR IGNORE INTO imported_history_events(event_id) VALUES (?1)",
                [&event_id],
            )?;
        }
        Ok(inserted == 1)
    }
}

#[cfg(windows)]
fn remove_verified_legacy_file(
    path: &Path,
    expected: &str,
) -> std::io::Result<LegacyHistoryCleanup> {
    use std::io::{self, Read};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::{
        Foundation::GENERIC_READ,
        Storage::FileSystem::{
            DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        },
    };

    // Deny concurrent writers and renames. Verify and delete through the same
    // handle, never by reopening the path after checking the bytes.
    let mut file = match fs::OpenOptions::new()
        .access_mode(GENERIC_READ | DELETE)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(LegacyHistoryCleanup::NotNeeded);
        }
        Err(error) => return Err(error),
    };
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Ok(LegacyHistoryCleanup::RetainedUnverified);
    }
    let mut digest = Sha256::new();
    let mut buffer = [0; 16 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    if digest_hex(&digest.finalize()) != expected {
        return Ok(LegacyHistoryCleanup::RetainedUnverified);
    }
    crate::file_boundary::delete_by_handle(&file)?;
    Ok(LegacyHistoryCleanup::Removed)
}

#[cfg(not(windows))]
fn remove_verified_legacy_file(_: &Path, _: &str) -> std::io::Result<LegacyHistoryCleanup> {
    // Without a guarded unlink for the exact entry, preserve the backup.
    Ok(LegacyHistoryCleanup::RetainedUnverified)
}

fn sha256_hex(bytes: &[u8]) -> String {
    digest_hex(&Sha256::digest(bytes))
}

fn digest_hex(digest: &[u8]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(super) fn file_name_from_path(path: &str) -> Option<String> {
    path.rsplit(['/', '\\'])
        .find(|part| !part.is_empty())
        .map(str::to_string)
}

fn ensure_legacy_event_ledger(connection: &mut Connection) -> rusqlite::Result<()> {
    if connection.table_exists(None, c"processed_legacy_events")? {
        return Ok(());
    }
    // Upgrade the live provenance from older builds before any deletion can
    // discard it. Table creation and backfill are one retryable transaction.
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    transaction.execute_batch(
        "CREATE TABLE IF NOT EXISTS processed_legacy_events (
           id_hash BLOB PRIMARY KEY NOT NULL
         ) WITHOUT ROWID;",
    )?;
    {
        let mut previous = transaction.prepare("SELECT event_id FROM imported_history_events")?;
        let mut record = transaction.prepare(RECORD_LEGACY_EVENT)?;
        let mut rows = previous.query([])?;
        while let Some(row) = rows.next()? {
            record.execute([Sha256::digest(row.get::<_, String>(0)?).as_slice()])?;
        }
    }
    transaction.commit()
}

fn ensure_file_name_column(connection: &mut Connection) -> rusqlite::Result<()> {
    let has_file_name = {
        let mut statement = connection.prepare("PRAGMA table_info(history_events)")?;
        let columns = statement.query_map([], |row| row.get::<_, String>(1))?;
        columns
            .collect::<rusqlite::Result<Vec<_>>>()?
            .iter()
            .any(|column| column == "file_name")
    };
    if !has_file_name {
        connection.execute("ALTER TABLE history_events ADD COLUMN file_name TEXT", [])?;
    }

    // Older app versions may add another unbackfilled row. Index the work
    // queue rather than scanning every historical event on every new handle.
    connection.execute_batch(
        "CREATE INDEX IF NOT EXISTS history_missing_file_name
        ON history_events(id) WHERE file_name IS NULL AND file_path IS NOT NULL",
    )?;
    let transaction = connection.transaction()?;
    {
        let mut select = transaction.prepare(
            "SELECT id, file_path FROM history_events WHERE file_name IS NULL AND file_path IS NOT NULL",
        )?;
        let rows = select.query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut update =
            transaction.prepare_cached("UPDATE history_events SET file_name = ?1 WHERE id = ?2")?;
        for row in rows {
            let (id, file_path) = row?;
            if let Some(file_name) = file_name_from_path(&file_path) {
                update.execute(params![file_name, id])?;
            }
        }
    }
    transaction.commit()?;
    Ok(())
}

fn invalid_delete_scope() -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
        std::io::ErrorKind::InvalidInput,
        "history deletion scope is invalid",
    )))
}

fn delete_conditions(
    scope: &HistoryDeleteScope,
) -> rusqlite::Result<(String, Vec<rusqlite::types::Value>)> {
    const MAX_DATE_MILLIS: i64 = 8_640_000_000_000_000;
    if scope
        .start_ms
        .into_iter()
        .chain(scope.end_exclusive_ms)
        .any(|bound| !(-MAX_DATE_MILLIS..=MAX_DATE_MILLIS).contains(&bound))
        || scope
            .start_ms
            .zip(scope.end_exclusive_ms)
            .is_some_and(|(start, end)| start >= end)
        || scope.types.is_empty()
        || scope
            .types
            .iter()
            .enumerate()
            .any(|(index, event_type)| scope.types[..index].contains(event_type))
    {
        return Err(invalid_delete_scope());
    }

    let mut conditions = Vec::new();
    let mut parameters = Vec::new();
    if let Some(start_ms) = scope.start_ms {
        conditions.push("timestamp_ms >= ?".to_string());
        parameters.push(start_ms.into());
    }
    if let Some(end_ms) = scope.end_exclusive_ms {
        conditions.push("timestamp_ms < ?".to_string());
        parameters.push(end_ms.into());
    }
    if scope.types.len() != 4 {
        let predicates = scope
            .types
            .iter()
            .map(|event_type| match event_type {
                HistoryEventType::Success => "is_sync_result = 1",
                HistoryEventType::Warning => "level = 'warning'",
                HistoryEventType::Error => "level = 'error'",
                HistoryEventType::Info => {
                    "(level = 'info' OR (level = 'success' AND is_sync_result = 0))"
                }
            })
            .collect::<Vec<_>>();
        conditions.push(format!("({})", predicates.join(" OR ")));
    }
    let where_clause = if conditions.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", conditions.join(" AND "))
    };
    Ok((where_clause, parameters))
}

fn string_field<'a>(payload: &'a Map<String, Value>, field: &str) -> Option<&'a str> {
    payload.get(field).and_then(Value::as_str)
}

fn parse_timestamp_ms(value: &str) -> Option<i64> {
    let timestamp = OffsetDateTime::parse(value, &Rfc3339).ok()?;
    i64::try_from(timestamp.unix_timestamp_nanos() / 1_000_000).ok()
}

fn is_sync_result(payload: &Map<String, Value>) -> bool {
    string_field(payload, "operation") == Some("copy")
        || matches!(
            string_field(payload, "messageKey"),
            Some("copiedFile" | "savedConflict")
        )
}

fn is_successful_copy(payload: &Value) -> bool {
    payload.get("level").and_then(Value::as_str) == Some("success")
        && payload.get("operation").and_then(Value::as_str) == Some("copy")
        && matches!(
            payload.get("messageKey").and_then(Value::as_str),
            Some("copiedFile" | "savedConflict")
        )
}

fn timestamp_now() -> String {
    OffsetDateTime::now_utc().unix_timestamp().to_string()
}

fn local_date_bound(value: &str, exclusive_end: bool) -> rusqlite::Result<i64> {
    local_midnight_timestamp(history_date_bound(value, exclusive_end)?)
}

pub(super) fn history_date_bound(value: &str, exclusive_end: bool) -> rusqlite::Result<Date> {
    let invalid_date = || {
        rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "history date is invalid",
        )))
    };
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes
            .iter()
            .all(|byte| byte.is_ascii_digit() || *byte == b'-')
    {
        return Err(invalid_date());
    }
    let year = value[0..4].parse::<i32>().map_err(|_| invalid_date())?;
    let month = value[5..7].parse::<u8>().map_err(|_| invalid_date())?;
    let day = value[8..10].parse::<u8>().map_err(|_| invalid_date())?;
    let month = Month::try_from(month).map_err(|_| invalid_date())?;
    let mut date = Date::from_calendar_date(year, month, day).map_err(|_| invalid_date())?;
    if date.year() < 1000 {
        return Err(rusqlite::Error::ToSqlConversionFailure(Box::new(
            std::io::Error::new(std::io::ErrorKind::InvalidInput, "history year is invalid"),
        )));
    }
    if exclusive_end {
        date = date.next_day().ok_or_else(|| {
            rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "history end date is out of range",
            )))
        })?;
    }
    Ok(date)
}

fn local_midnight_timestamp(date: Date) -> rusqlite::Result<i64> {
    let estimated_offset = UtcOffset::current_local_offset()
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    let estimated_instant =
        PrimitiveDateTime::new(date, Time::MIDNIGHT).assume_offset(estimated_offset);
    let local_offset = UtcOffset::local_offset_at(estimated_instant)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    local_midnight_timestamp_with_offset(date, local_offset)
}

fn local_midnight_timestamp_with_offset(
    date: Date,
    local_offset: UtcOffset,
) -> rusqlite::Result<i64> {
    let timestamp = PrimitiveDateTime::new(date, Time::MIDNIGHT).assume_offset(local_offset);
    i64::try_from(timestamp.unix_timestamp_nanos() / 1_000_000)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
}

fn local_date_for_timestamp_ms(timestamp_ms: i64) -> rusqlite::Result<Date> {
    let utc = OffsetDateTime::from_unix_timestamp_nanos(i128::from(timestamp_ms) * 1_000_000)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    let local_offset = UtcOffset::local_offset_at(utc)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    Ok(utc.to_offset(local_offset).date())
}

#[cfg(test)]
mod tests {
    use super::local_midnight_timestamp_with_offset;
    use time::{Date, Month, UtcOffset};

    #[test]
    fn spring_dst_boundary_uses_a_23_hour_local_day() {
        let date = Date::from_calendar_date(2026, Month::March, 8).unwrap();
        let next_date = date.next_day().unwrap();
        let before_transition = UtcOffset::from_hms(-5, 0, 0).unwrap();
        let after_transition = UtcOffset::from_hms(-4, 0, 0).unwrap();

        let start = local_midnight_timestamp_with_offset(date, before_transition).unwrap();
        let end = local_midnight_timestamp_with_offset(next_date, after_transition).unwrap();

        assert_eq!(end - start, 23 * 60 * 60 * 1_000);
    }

    #[test]
    fn autumn_dst_boundary_uses_a_25_hour_local_day() {
        let date = Date::from_calendar_date(2026, Month::November, 1).unwrap();
        let next_date = date.next_day().unwrap();
        let before_transition = UtcOffset::from_hms(-4, 0, 0).unwrap();
        let after_transition = UtcOffset::from_hms(-5, 0, 0).unwrap();

        let start = local_midnight_timestamp_with_offset(date, before_transition).unwrap();
        let end = local_midnight_timestamp_with_offset(next_date, after_transition).unwrap();

        assert_eq!(end - start, 25 * 60 * 60 * 1_000);
    }
}

#[cfg(test)]
mod downloadable_file_tests {
    use super::{HistoryFilters, HistoryQueryOptions, HistoryStore};
    use rusqlite::Connection;
    use serde_json::json;
    use std::fs;

    fn temp_directory() -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "onesync-history-download-test-{}",
            uuid::Uuid::new_v4()
        ))
    }

    #[test]
    fn history_page_keeps_summary_and_rows_on_one_snapshot() {
        let dir = temp_directory();
        let db = dir.join("history.sqlite");
        let store = HistoryStore::open(&db, dir.join("history.json")).unwrap();
        store
            .insert(&json!({"eventId":"item", "time":"2026-11-17T08:00:00Z","message":"fixture"}))
            .unwrap();
        // Commit an independent writer during evaluation of the aggregate.
        // Its deletion must not leak into the page SELECT in the same request.
        let once = std::sync::atomic::AtomicBool::new(true);
        store
            .connection
            .create_scalar_function(
                "history_search_key",
                1,
                super::FunctionFlags::SQLITE_UTF8,
                move |ctx| {
                    if once.swap(false, std::sync::atomic::Ordering::Relaxed) {
                        Connection::open(&db)?
                            .execute("DELETE FROM history_events WHERE event_id='item'", [])?;
                    }
                    ctx.get::<String>(0)
                },
            )
            .unwrap();
        let page = store
            .query(
                &HistoryFilters {
                    query: Some("fixture".into()),
                    ..Default::default()
                },
                &HistoryQueryOptions::default(),
            )
            .unwrap();
        assert_eq!(page.summary.events, 1);
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0]["eventId"], "item");
        assert!(store.recent(1).unwrap().is_empty());
        drop(store);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_successful_recorded_copy_events_are_downloadable() {
        let directory = temp_directory();
        fs::create_dir_all(&directory).unwrap();
        let store = HistoryStore::open(
            directory.join("history.sqlite"),
            directory.join("history.json"),
        )
        .unwrap();
        let copied = json!({
            "eventId": "copy-1",
            "time": "2026-11-17T08:00:00Z",
            "syncId": "profile-1",
            "level": "success",
            "operation": "copy",
            "messageKey": "copiedFile",
            "filePath": "C:/destination/report.txt",
            "bytes": 23
        });
        let paused = json!({
            "eventId": "paused-1",
            "time": "2026-11-17T08:01:00Z",
            "syncId": "profile-1",
            "level": "info",
            "operation": "sync",
            "messageKey": "syncPaused",
            "filePath": "C:/source/report.txt"
        });
        let failed = json!({
            "eventId": "failed-1",
            "time": "2026-11-17T08:02:00Z",
            "syncId": "profile-1",
            "level": "error",
            "operation": "sync",
            "messageKey": "syncFileFailed",
            "filePath": "C:/source/private.txt"
        });
        store.insert(&copied).unwrap();
        store.insert(&paused).unwrap();
        store.insert(&failed).unwrap();
        let legacy_id = json!({
            "eventId": "legacy:event_2",
            "time": "2026-11-17T08:03:00Z",
            "syncId": "profile-1",
            "level": "success",
            "operation": "copy",
            "messageKey": "savedConflict",
            "filePath": "C:/destination/conflict.txt",
            "bytes": 23
        });
        store.insert(&legacy_id).unwrap();

        assert_eq!(
            store.downloadable_copied_file("copy-1").unwrap(),
            Some((
                "profile-1".to_string(),
                std::path::PathBuf::from("C:/destination/report.txt")
            ))
        );
        assert!(
            store
                .downloadable_copied_file("paused-1")
                .unwrap()
                .is_none()
        );
        assert!(
            store
                .downloadable_copied_file("failed-1")
                .unwrap()
                .is_none()
        );
        assert_eq!(
            store.downloadable_copied_file("legacy:event_2").unwrap(),
            Some((
                "profile-1".to_string(),
                std::path::PathBuf::from("C:/destination/conflict.txt")
            ))
        );
        assert!(
            store
                .downloadable_copied_file("../history.sqlite")
                .unwrap()
                .is_none()
        );

        drop(store);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn remote_safe_file_name_filter_matches_only_the_basename() {
        let directory = temp_directory();
        fs::create_dir_all(&directory).unwrap();
        let store = HistoryStore::open(
            directory.join("history.sqlite"),
            directory.join("history.json"),
        )
        .unwrap();
        store
            .insert(&json!({
                "eventId": "parent-match",
                "time": "2026-11-17T08:00:00Z",
                "syncId": "profile-1",
                "level": "success",
                "operation": "copy",
                "messageKey": "copiedFile",
                "filePath": "C:\\Users\\secret-folder\\report.txt",
                "bytes": 10
            }))
            .unwrap();
        store
            .insert(&json!({
                "eventId": "name-match",
                "time": "2026-11-17T08:01:00Z",
                "syncId": "profile-1",
                "level": "success",
                "operation": "copy",
                "messageKey": "copiedFile",
                "filePath": "C:\\Users\\documents\\secret-report.txt",
                "bytes": 12
            }))
            .unwrap();

        let page = store
            .query(
                &HistoryFilters {
                    file_name_query: Some("secret".to_string()),
                    ..HistoryFilters::default()
                },
                &HistoryQueryOptions {
                    page: 1,
                    limit: 50,
                    ..HistoryQueryOptions::default()
                },
            )
            .unwrap();
        let ids = page
            .items
            .iter()
            .filter_map(|item| item.get("eventId").and_then(serde_json::Value::as_str))
            .collect::<Vec<_>>();
        assert_eq!(ids, ["name-match"]);

        drop(store);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn remote_activity_filter_does_not_search_path_bearing_details() {
        let directory = temp_directory();
        fs::create_dir_all(&directory).unwrap();
        let store = HistoryStore::open(
            directory.join("history.sqlite"),
            directory.join("history.json"),
        )
        .unwrap();
        store
            .insert(&json!({
                "eventId": "activity-with-path-detail",
                "time": "2026-11-17T08:00:00Z",
                "syncId": "profile-1",
                "level": "error",
                "operation": "sync",
                "messageKey": "syncFileFailed",
                "message": "File could not be synced",
                "detail": "C:/Users/test/private/file.txt"
            }))
            .unwrap();

        let path_search = store
            .query(
                &HistoryFilters {
                    remote_activity_query: Some("private".to_string()),
                    ..HistoryFilters::default()
                },
                &HistoryQueryOptions {
                    page: 1,
                    limit: 50,
                    ..HistoryQueryOptions::default()
                },
            )
            .unwrap();
        let message_search = store
            .query(
                &HistoryFilters {
                    remote_activity_query: Some("could not be synced".to_string()),
                    ..HistoryFilters::default()
                },
                &HistoryQueryOptions {
                    page: 1,
                    limit: 50,
                    ..HistoryQueryOptions::default()
                },
            )
            .unwrap();
        assert!(path_search.items.is_empty());
        assert_eq!(message_search.items.len(), 1);

        drop(store);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn existing_history_database_backfills_file_names_for_safe_remote_search() {
        let directory = temp_directory();
        fs::create_dir_all(&directory).unwrap();
        let database = directory.join("history.sqlite");
        let connection = Connection::open(&database).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE history_events (
                   id INTEGER PRIMARY KEY AUTOINCREMENT,
                   event_id TEXT NOT NULL UNIQUE,
                   timestamp_ms INTEGER NOT NULL,
                   sync_id TEXT,
                   level TEXT,
                   is_sync_result INTEGER NOT NULL,
                   bytes REAL,
                   file_path TEXT,
                   search_text TEXT NOT NULL,
                   payload TEXT NOT NULL
                 );",
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO history_events
                   (event_id, timestamp_ms, sync_id, level, is_sync_result, bytes, file_path, search_text, payload)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                rusqlite::params![
                    "old-event",
                    1_i64,
                    "profile-1",
                    "success",
                    1_i64,
                    12_f64,
                    "C:\\Users\\archive\\old-report.txt",
                    "archive old-report.txt",
                    r#"{"eventId":"old-event","time":"2026-11-17T08:00:00Z","syncId":"profile-1","level":"success","operation":"copy","messageKey":"copiedFile","filePath":"C:\\Users\\archive\\old-report.txt","bytes":12}"#,
                ],
            )
            .unwrap();
        drop(connection);

        let store = HistoryStore::open(&database, directory.join("history.json")).unwrap();
        let page = store
            .query(
                &HistoryFilters {
                    file_name_query: Some("old-report".to_string()),
                    ..HistoryFilters::default()
                },
                &HistoryQueryOptions {
                    page: 1,
                    limit: 50,
                    ..HistoryQueryOptions::default()
                },
            )
            .unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0]["eventId"], "old-event");

        drop(store);
        fs::remove_dir_all(directory).unwrap();
    }
}
