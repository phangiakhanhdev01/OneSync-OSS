use super::{import_legacy_history_directory, migrate_previous_tauri_setup_data};
use crate::{
    HistoryStore, SyncRunRegistry, import_legacy_settings_file, read_profiles_from_dir,
    tests::temp_settings_dir,
};
use std::fs;

#[test]
fn malformed_previous_settings_do_not_block_history_or_mark_settings_complete() {
    let root = temp_settings_dir();
    let previous = root.join("legacy");
    let target = root.join("current");
    fs::create_dir_all(&previous).unwrap();
    let settings = previous.join("settings.json");
    fs::write(&settings, b"{").unwrap();
    fs::write(
        previous.join("history.json"),
        br#"[{"eventId":"old","time":"2026-01-03T03:04:05Z"}]"#,
    )
    .unwrap();
    let first = migrate_previous_tauri_setup_data(&previous, &target).unwrap();
    assert!(first.settings_incomplete);
    assert_eq!(first.history_events_imported, 1);
    assert!(!target.join(super::SETTINGS_MIGRATED).exists());
    assert_eq!(fs::read(&settings).unwrap(), b"{");
    fs::write(
        &settings,
        br#"{"syncs":[{"id":"repaired"}],"remoteAccessEnabled":true}"#,
    )
    .unwrap();
    let retry = migrate_previous_tauri_setup_data(&previous, &target).unwrap();
    assert!(!retry.settings_incomplete);
    assert_eq!(retry.profiles_imported, 1);
    assert_eq!(retry.history_events_imported, 0);
    assert!(!crate::read_settings_from_dir(&target).remote_access_enabled);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn previous_tauri_setup_data_migrates_into_shared_folder_and_keeps_source() {
    let root = temp_settings_dir();
    let previous_directory = root.join("com.onesync.desktop");
    let destination_directory = root.join("OneSync");
    fs::create_dir_all(&previous_directory).unwrap();
    fs::create_dir_all(&destination_directory).unwrap();
    let settings_bytes = br#"{"theme":"dark","language":"vi","syncs":[{"id":"tauri-profile","name":"Previous profile"}]}"#;
    let previous_settings = previous_directory.join("settings.json");
    fs::write(&previous_settings, settings_bytes).unwrap();
    let history_json = previous_directory.join("history.json");
    let json_event = serde_json::json!({
        "eventId": "previous-tauri-json-event",
        "time": "2026-11-12T03:04:05Z",
        "level": "info",
        "messageKey": "legacyNotice"
    });
    let json_history_bytes = serde_json::to_vec(&vec![json_event]).unwrap();
    fs::write(&history_json, &json_history_bytes).unwrap();
    let previous_database = previous_directory.join("history.sqlite");
    let database_event = serde_json::json!({
        "eventId": "previous-tauri-database-event",
        "time": "2026-11-12T04:04:05Z",
        "level": "info",
        "messageKey": "legacyNotice"
    });
    {
        let source = HistoryStore::open(
            &previous_database,
            previous_directory.join("unused-history.json"),
        )
        .unwrap();
        source.insert(&database_event).unwrap();
    }
    let previous_database_bytes = fs::read(&previous_database).unwrap();

    let first =
        migrate_previous_tauri_setup_data(&previous_directory, &destination_directory).unwrap();
    let repeated =
        migrate_previous_tauri_setup_data(&previous_directory, &destination_directory).unwrap();
    let imported_history = HistoryStore::open(
        destination_directory.join("history.sqlite"),
        destination_directory.join("history.json"),
    )
    .unwrap()
    .recent(10)
    .unwrap();

    assert_eq!(first.profiles_imported, 1);
    assert_eq!(first.profiles_skipped_conflict, 0);
    assert_eq!(first.history_events_imported, 2);
    assert_eq!(repeated.profiles_imported, 0);
    assert_eq!(repeated.history_events_imported, 0);
    assert_eq!(read_profiles_from_dir(&destination_directory).len(), 1);
    assert_eq!(imported_history.len(), 2);
    assert_eq!(fs::read(&previous_settings).unwrap(), settings_bytes);
    assert_eq!(fs::read(&history_json).unwrap(), json_history_bytes);
    assert_eq!(
        fs::read(&previous_database).unwrap(),
        previous_database_bytes
    );

    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn previous_tauri_migration_does_not_restore_a_deleted_auto_start_profile_on_history_retry() {
    let root = temp_settings_dir();
    let previous = root.join("com.onesync.desktop");
    let target = root.join("OneSync");
    fs::create_dir_all(&previous).unwrap();
    let source =
        br#"{"syncs":[{"id":"old","source":"C:/Old","destination":"D:/Old","autoStart":true}]}"#;
    fs::write(previous.join("settings.json"), source).unwrap();
    fs::write(previous.join("history.json"), b"[").unwrap();
    assert!(
        migrate_previous_tauri_setup_data(&previous, &target)
            .unwrap()
            .history_json_incomplete
    );
    crate::delete_profile_in_dir(&target, "old", &SyncRunRegistry::default()).unwrap();

    fs::write(
        previous.join("history.json"),
        br#"[{"eventId":"repaired","time":"2026-01-02T03:04:05Z"}]"#,
    )
    .unwrap();
    let retry = migrate_previous_tauri_setup_data(&previous, &target).unwrap();
    assert_eq!(retry.history_events_imported, 1);
    assert_eq!(retry.profiles_imported, 0);
    assert!(crate::auto_start_profile_ids(&read_profiles_from_dir(&target)).is_empty());
    assert_eq!(fs::read(previous.join("settings.json")).unwrap(), source);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn previous_tauri_migration_still_imports_sqlite_when_json_is_malformed() {
    let root = temp_settings_dir();
    let legacy = root.join("legacy");
    let target = root.join("target");
    fs::create_dir_all(&legacy).unwrap();
    fs::write(legacy.join("history.json"), b"[").unwrap();
    let database = legacy.join("history.sqlite");
    let event = serde_json::json!({"eventId":"sqlite-good", "time":"2026-01-02T03:04:05Z"});
    let store = HistoryStore::open(&database, legacy.join("unused.json")).unwrap();
    store.insert(&event).unwrap();
    drop(store);
    let original = fs::read(&database).unwrap();

    let result = migrate_previous_tauri_setup_data(&legacy, &target).unwrap();
    assert!(result.history_json_incomplete);
    assert!(!result.history_sqlite_incomplete);
    assert_eq!(result.history_events_imported, 1);
    let imported =
        HistoryStore::open(target.join("history.sqlite"), target.join("history.json")).unwrap();
    assert_eq!(imported.recent(10).unwrap()[0]["eventId"], "sqlite-good");
    assert_eq!(fs::read(&database).unwrap(), original);
    assert_eq!(fs::read(legacy.join("history.json")).unwrap(), b"[");
    drop(imported);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn previous_tauri_migration_still_imports_json_when_sqlite_is_unreadable() {
    let root = temp_settings_dir();
    let legacy = root.join("legacy");
    let target = root.join("target");
    fs::create_dir_all(&legacy).unwrap();
    let json = br#"[{"eventId":"json-good","time":"2026-01-02T03:04:05Z"}]"#;
    let sqlite = b"synthetic unreadable database";
    fs::write(legacy.join("history.json"), json).unwrap();
    fs::write(legacy.join("history.sqlite"), sqlite).unwrap();

    let result = migrate_previous_tauri_setup_data(&legacy, &target).unwrap();
    assert!(!result.history_json_incomplete);
    assert!(result.history_sqlite_incomplete);
    assert_eq!(result.history_events_imported, 1);
    let imported =
        HistoryStore::open(target.join("history.sqlite"), target.join("history.json")).unwrap();
    assert_eq!(imported.recent(10).unwrap()[0]["eventId"], "json-good");
    assert_eq!(fs::read(legacy.join("history.json")).unwrap(), json);
    assert_eq!(fs::read(legacy.join("history.sqlite")).unwrap(), sqlite);
    drop(imported);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn previous_tauri_migration_retries_history_after_an_interrupted_import() {
    let root = temp_settings_dir();
    let previous_directory = root.join("com.onesync.desktop");
    let destination_directory = root.join("OneSync");
    fs::create_dir_all(&previous_directory).unwrap();
    fs::create_dir_all(&destination_directory).unwrap();

    let settings_bytes = br#"{"theme":"dark","language":"vi","syncs":[{"id":"tauri-profile","name":"Previous profile"}]}"#;
    let previous_settings = previous_directory.join("settings.json");
    fs::write(&previous_settings, settings_bytes).unwrap();
    let previous_history = previous_directory.join("history.json");
    let interrupted_history_bytes = b"[{\"eventId\":\"truncated";
    fs::write(&previous_history, interrupted_history_bytes).unwrap();

    assert!(
        migrate_previous_tauri_setup_data(&previous_directory, &destination_directory)
            .unwrap()
            .history_json_incomplete
    );
    assert_eq!(
        fs::read(crate::settings_file_path_for_dir(&destination_directory)).unwrap(),
        settings_bytes
    );
    assert_eq!(fs::read(&previous_settings).unwrap(), settings_bytes);
    assert_eq!(
        fs::read(&previous_history).unwrap(),
        interrupted_history_bytes
    );

    let repaired_history = serde_json::to_vec(&vec![serde_json::json!({
        "eventId": "recovered-history-event",
        "time": "2026-11-16T03:04:05Z",
        "level": "info",
        "messageKey": "legacyNotice"
    })])
    .unwrap();
    fs::write(&previous_history, &repaired_history).unwrap();

    let recovered =
        migrate_previous_tauri_setup_data(&previous_directory, &destination_directory).unwrap();
    let repeated =
        migrate_previous_tauri_setup_data(&previous_directory, &destination_directory).unwrap();
    let imported_history = HistoryStore::open(
        destination_directory.join("history.sqlite"),
        destination_directory.join("history.json"),
    )
    .unwrap()
    .recent(10)
    .unwrap();

    assert_eq!(recovered.profiles_imported, 0);
    assert_eq!(recovered.history_events_imported, 1);
    assert_eq!(repeated.profiles_imported, 0);
    assert_eq!(repeated.history_events_imported, 0);
    assert_eq!(read_profiles_from_dir(&destination_directory).len(), 1);
    assert_eq!(imported_history.len(), 1);
    assert_eq!(imported_history[0]["eventId"], "recovered-history-event");
    assert_eq!(fs::read(&previous_settings).unwrap(), settings_bytes);
    assert_eq!(fs::read(&previous_history).unwrap(), repaired_history);

    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn previous_tauri_merge_preserves_a_profile_with_an_unverified_root() {
    let root = temp_settings_dir();
    let previous = root.join("legacy");
    let destination = root.join("current");
    fs::create_dir_all(&previous).unwrap();
    fs::create_dir_all(&destination).unwrap();
    let source_settings = serde_json::json!({"syncs": [{
        "id": "legacy-unverified",
        "source": root.join("source"),
        "destination": "unresolved-relative-folder"
    }]});
    let source_bytes = serde_json::to_vec(&source_settings).unwrap();
    fs::write(previous.join("settings.json"), &source_bytes).unwrap();
    fs::write(destination.join("settings.json"), br#"{"syncs":[]}"#).unwrap();

    let migrated = migrate_previous_tauri_setup_data(&previous, &destination).unwrap();
    assert_eq!(migrated.profiles_imported, 1);
    assert_eq!(migrated.profiles_skipped_conflict, 0);
    assert_eq!(
        read_profiles_from_dir(&destination)[0].id,
        "legacy-unverified"
    );
    assert_eq!(
        fs::read(previous.join("settings.json")).unwrap(),
        source_bytes
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn previous_tauri_settings_merge_only_missing_profiles_and_preferences() {
    let root = temp_settings_dir();
    let previous_directory = root.join("com.onesync.desktop");
    let destination_directory = root.join("OneSync");
    fs::create_dir_all(&previous_directory).unwrap();
    fs::create_dir_all(&destination_directory).unwrap();
    let previous_settings = previous_directory.join("settings.json");
    let previous_bytes = br#"{"theme":"dark","language":"vi","legacyPreference":"keep","syncs":[{"id":"same-id","name":"Previous version"},{"id":"tauri-only","name":"Tauri profile"}]}"#;
    fs::write(&previous_settings, previous_bytes).unwrap();
    fs::write(
            destination_directory.join("settings.json"),
            br#"{"theme":"light","customElectronPreference":"keep","syncs":[{"id":"same-id","name":"Electron profile"}]}"#,
        )
        .unwrap();

    let summary =
        migrate_previous_tauri_setup_data(&previous_directory, &destination_directory).unwrap();
    let saved: serde_json::Value =
        serde_json::from_slice(&fs::read(destination_directory.join("settings.json")).unwrap())
            .unwrap();

    assert_eq!(summary.profiles_imported, 1);
    assert_eq!(summary.profiles_skipped_conflict, 0);
    assert_eq!(saved["theme"], "light");
    assert_eq!(saved["language"], "vi");
    assert_eq!(saved["legacyPreference"], "keep");
    assert_eq!(saved["customElectronPreference"], "keep");
    assert_eq!(saved["syncs"].as_array().unwrap().len(), 2);
    assert_eq!(saved["syncs"][0]["name"], "Electron profile");
    assert_eq!(saved["syncs"][1]["id"], "tauri-only");
    assert_eq!(fs::read(&previous_settings).unwrap(), previous_bytes);

    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn previous_tauri_migration_skips_a_new_profile_with_conflicting_paths() {
    let root = temp_settings_dir();
    let previous_directory = root.join("com.onesync.desktop");
    let destination_directory = root.join("OneSync");
    let electron_source = root.join("electron-source");
    let previous_source = root.join("tauri-source");
    let shared_destination = root.join("shared-destination");
    fs::create_dir_all(&previous_directory).unwrap();
    fs::create_dir_all(&destination_directory).unwrap();
    fs::create_dir_all(&electron_source).unwrap();
    fs::create_dir_all(&previous_source).unwrap();
    fs::create_dir_all(&shared_destination).unwrap();

    fs::write(
        destination_directory.join("settings.json"),
        serde_json::json!({
            "syncs": [{
                "id": "electron-profile",
                "name": "Electron profile",
                "source": electron_source,
                "destination": shared_destination
            }]
        })
        .to_string(),
    )
    .unwrap();
    let previous_settings = previous_directory.join("settings.json");
    let previous_bytes = serde_json::to_vec(&serde_json::json!({
        "syncs": [{
            "id": "tauri-profile",
            "name": "Previous Tauri profile",
            "source": previous_source,
            "destination": shared_destination
        }]
    }))
    .unwrap();
    fs::write(&previous_settings, &previous_bytes).unwrap();

    let summary =
        migrate_previous_tauri_setup_data(&previous_directory, &destination_directory).unwrap();
    let saved: serde_json::Value =
        serde_json::from_slice(&fs::read(destination_directory.join("settings.json")).unwrap())
            .unwrap();

    assert_eq!(summary.profiles_imported, 0);
    assert_eq!(summary.profiles_skipped_conflict, 1);
    assert_eq!(saved["syncs"].as_array().unwrap().len(), 1);
    assert_eq!(saved["syncs"][0]["id"], "electron-profile");
    assert_eq!(fs::read(&previous_settings).unwrap(), previous_bytes);

    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn legacy_settings_import_migrates_sibling_history_files_idempotently() {
    let dir = temp_settings_dir();
    let legacy_dir = dir.join("legacy");
    let target_dir = dir.join("tauri-data");
    fs::create_dir_all(&legacy_dir).unwrap();
    fs::create_dir_all(&target_dir).unwrap();
    let legacy_settings = legacy_dir.join("settings.json");
    fs::write(&legacy_settings, br#"{"theme":"light","syncs":[]}"#).unwrap();
    let json_event = serde_json::json!({
        "eventId": "history-json-1",
        "time": "2026-01-02T03:04:05Z",
        "level": "info",
        "messageKey": "legacyNotice"
    });
    let legacy_json_bytes = serde_json::to_vec(&vec![json_event]).unwrap();
    let legacy_json = legacy_dir.join("history.json");
    fs::write(&legacy_json, &legacy_json_bytes).unwrap();
    let legacy_database = legacy_dir.join("history.sqlite");
    let sqlite_event = serde_json::json!({
        "eventId": "history-sqlite-1",
        "time": "2026-01-03T03:04:05Z",
        "level": "info",
        "messageKey": "legacyNotice"
    });
    {
        let source = HistoryStore::open(&legacy_database, legacy_dir.join("unused.json")).unwrap();
        source.insert(&sqlite_event).unwrap();
    }
    let legacy_database_bytes = fs::read(&legacy_database).unwrap();

    import_legacy_settings_file(&legacy_settings, &target_dir).unwrap();
    assert_eq!(
        import_legacy_history_directory(&legacy_dir, &target_dir)
            .unwrap()
            .events_imported,
        2
    );
    assert_eq!(
        import_legacy_history_directory(&legacy_dir, &target_dir)
            .unwrap()
            .events_imported,
        0
    );

    let imported = HistoryStore::open(
        target_dir.join("history.sqlite"),
        target_dir.join("history.json"),
    )
    .unwrap()
    .recent(10)
    .unwrap();
    assert_eq!(imported.len(), 2);
    assert_eq!(fs::read(&legacy_json).unwrap(), legacy_json_bytes);
    assert_eq!(fs::read(&legacy_database).unwrap(), legacy_database_bytes);
    fs::remove_dir_all(&dir).unwrap();
}
