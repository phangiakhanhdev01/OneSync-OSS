//! One-time settings transfer and independently retryable History migration
//! from the previous Tauri Setup directory. Never write into the source.

use super::{
    HistoryStore, LegacySettingsFile, lock_settings_for_write, publish_imported_settings,
    same_directory, settings_file_path_for_dir, validate_legacy_settings,
    validate_profile_conflicts, write_settings_document,
};
use std::collections::HashSet;
use std::fs;
use std::path::Path;

#[cfg(test)]
mod tests;

const SETTINGS_MIGRATED: &str = ".previous-tauri-settings-v1";

#[derive(Default)]
struct PreviousHistoryMigration {
    events_imported: usize,
    json_incomplete: bool,
    sqlite_incomplete: bool,
}

fn import_legacy_history_directory(
    source_directory: &Path,
    destination_directory: &Path,
) -> rusqlite::Result<PreviousHistoryMigration> {
    let source_json = source_directory.join("history.json");
    let source_database = source_directory.join("history.sqlite");
    if matches!(source_json.try_exists(), Ok(false))
        && matches!(source_database.try_exists(), Ok(false))
    {
        return Ok(PreviousHistoryMigration::default());
    }
    let mut store = HistoryStore::open(
        destination_directory.join("history.sqlite"),
        destination_directory.join("history.json"),
    )?;
    // Each format owns its own transaction. An unreadable or unsupported
    // backup in one format never prevents an attempt on the other.
    let json = store.import_legacy_json_file_report(source_json);
    let sqlite = store.import_legacy_database_report(source_database);
    let mut summary = PreviousHistoryMigration::default();
    match json {
        Ok(report) => {
            summary.events_imported += report.imported;
            summary.json_incomplete = report.invalid != 0;
            if report.invalid != 0 {
                log::warn!(
                    "Previous Tauri JSON History contained {} invalid rows; source preserved",
                    report.invalid
                );
            }
        }
        Err(error) => {
            summary.json_incomplete = true;
            log::warn!("Unable to import previous Tauri JSON History; source preserved: {error}");
        }
    }
    match sqlite {
        Ok(report) => {
            summary.events_imported += report.imported;
            summary.sqlite_incomplete = report.invalid != 0;
            if report.invalid != 0 {
                log::warn!(
                    "Previous Tauri SQLite History contained {} invalid rows; source preserved",
                    report.invalid
                );
            }
        }
        Err(error) => {
            summary.sqlite_incomplete = true;
            log::warn!("Unable to import previous Tauri SQLite History; source preserved: {error}");
        }
    }
    Ok(summary)
}

#[derive(Default)]
pub(super) struct PreviousTauriMigrationSummary {
    pub(super) settings_incomplete: bool,
    pub(super) profiles_imported: usize,
    pub(super) profiles_skipped_conflict: usize,
    pub(super) history_events_imported: usize,
    pub(super) history_json_incomplete: bool,
    pub(super) history_sqlite_incomplete: bool,
}

fn merge_previous_tauri_settings(
    source_settings_file: &Path,
    destination_directory: &Path,
) -> std::io::Result<(usize, usize)> {
    let original = fs::read(source_settings_file)?;
    let source_bytes = super::importable_settings_bytes(&original)?;
    let source_value = serde_json::from_slice::<serde_json::Value>(&source_bytes)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let source_settings = serde_json::from_value::<LegacySettingsFile>(source_value.clone())
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    validate_legacy_settings(&source_settings)?;

    let destination_settings_file = settings_file_path_for_dir(destination_directory);
    let destination_bytes = match fs::read(&destination_settings_file) {
        Ok(bytes) if bytes == source_bytes.as_ref() => {
            return Ok((0, 0));
        }
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            publish_imported_settings(&source_bytes, destination_directory, None)?;
            return Ok((
                source_settings.syncs.map_or(0, |profiles| profiles.len()),
                0,
            ));
        }
        Err(error) => return Err(error),
    };

    let mut destination_value = serde_json::from_slice::<serde_json::Value>(&destination_bytes)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    if !destination_value.is_object()
        || destination_value
            .get("syncs")
            .is_some_and(|profiles| !profiles.is_array())
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "destination settings are not a valid object",
        ));
    }
    let destination_settings =
        serde_json::from_value::<LegacySettingsFile>(destination_value.clone())
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    validate_legacy_settings(&destination_settings)?;

    let source_object = source_value.as_object().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "source settings are not an object",
        )
    })?;
    let destination_object = destination_value.as_object_mut().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "destination settings are not an object",
        )
    })?;
    let mut changed = false;
    for (key, value) in source_object {
        if key != "syncs" && !destination_object.contains_key(key) {
            destination_object.insert(key.clone(), value.clone());
            changed = true;
        }
    }

    let source_profiles = source_value
        .get("syncs")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut destination_profile_ids = destination_value
        .get("syncs")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|profile| profile.get("id").and_then(serde_json::Value::as_str))
        .map(str::to_string)
        .collect::<HashSet<_>>();
    let mut profiles_imported = 0;
    let mut profiles_skipped_conflict = 0;

    for profile in source_profiles {
        let profile_id = profile
            .get("id")
            .and_then(serde_json::Value::as_str)
            .expect("validated source profile has an id")
            .to_string();
        if destination_profile_ids.contains(&profile_id) {
            continue;
        }

        // Keep unresolved legacy drafts; only confirmed overlap is a
        // migration conflict. Starting an imported profile rechecks its roots.
        match validate_profile_conflicts(&destination_value, &profile, None) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                profiles_skipped_conflict += 1;
                continue;
            }
            Err(error) => return Err(error),
        }

        let profiles = destination_value
            .as_object_mut()
            .expect("destination settings remain an object")
            .entry("syncs")
            .or_insert_with(|| serde_json::json!([]))
            .as_array_mut()
            .ok_or_else(|| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "destination profile list is not an array",
                )
            })?;
        profiles.push(profile);
        destination_profile_ids.insert(profile_id);
        profiles_imported += 1;
        changed = true;
    }

    if changed {
        write_settings_document(destination_directory, &destination_value)?;
    }
    Ok((profiles_imported, profiles_skipped_conflict))
}

pub(super) fn migrate_previous_tauri_setup_data(
    previous_directory: &Path,
    destination_directory: &Path,
) -> std::io::Result<PreviousTauriMigrationSummary> {
    let mut summary = PreviousTauriMigrationSummary::default();
    if !previous_directory.is_dir() || same_directory(previous_directory, destination_directory) {
        return Ok(summary);
    }

    let previous_settings_file = settings_file_path_for_dir(previous_directory);
    let settings = (|| -> std::io::Result<()> {
        if !previous_settings_file.try_exists()? {
            return Ok(());
        }
        let _settings_write_guard = lock_settings_for_write();
        let completed = destination_directory.join(SETTINGS_MIGRATED);
        if !completed.try_exists()? {
            let (profiles_imported, profiles_skipped_conflict) =
                merge_previous_tauri_settings(&previous_settings_file, destination_directory)?;
            // This fixed Setup source is consumed once, including IDs already
            // present or skipped for conflicts. Mark it before attempting History:
            // retrying History must never recreate a removed auto-start profile.
            // A crash before publication can only retry the idempotent merge.
            fs::File::create_new(completed)?.sync_all()?;
            summary.profiles_imported = profiles_imported;
            summary.profiles_skipped_conflict = profiles_skipped_conflict;
        }
        Ok(())
    })();
    if let Err(error) = settings {
        summary.settings_incomplete = true;
        log::warn!("Previous Tauri settings migration incomplete; source preserved: {error}");
    }
    let history = import_legacy_history_directory(previous_directory, destination_directory)
        .map_err(std::io::Error::other)?;
    summary.history_events_imported = history.events_imported;
    summary.history_json_incomplete = history.json_incomplete;
    summary.history_sqlite_incomplete = history.sqlite_incomplete;
    Ok(summary)
}
