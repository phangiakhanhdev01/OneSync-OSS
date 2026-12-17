use std::fs;
use std::path::PathBuf;

use app_lib::history_store::{
    HistoryDeleteScope, HistoryEventType, HistoryFilters, HistoryQueryOptions, HistoryStore,
    LegacyHistoryCleanup,
};
use serde_json::{Value, json};
use time::format_description::well_known::Rfc3339;
use time::{Date, Month, OffsetDateTime, PrimitiveDateTime, Time, UtcOffset};

struct Fixture {
    root: PathBuf,
    database: PathBuf,
    legacy: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let unique = uuid::Uuid::new_v4();
        let root = std::env::temp_dir().join(format!("onesync-history-test-{unique}"));
        fs::create_dir_all(&root).unwrap();
        Self {
            database: root.join("history.sqlite"),
            legacy: root.join("history.json"),
            root,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn event(event_id: &str, time: &str) -> Value {
    json!({
        "eventId": event_id,
        "level": "success",
        "operation": "copy",
        "messageKey": "copiedFile",
        "syncId": "profile-1",
        "syncName": "Work backup",
        "filePath": "C:/Source/report.txt",
        "bytes": 512,
        "time": time
    })
}

fn local_day(timestamp_ms: i64) -> Date {
    let utc =
        OffsetDateTime::from_unix_timestamp_nanos(i128::from(timestamp_ms) * 1_000_000).unwrap();
    utc.to_offset(UtcOffset::local_offset_at(utc).unwrap())
        .date()
}

#[test]
fn imports_legacy_json_once_and_preserves_the_backup() {
    let fixture = Fixture::new();
    let legacy_bytes =
        serde_json::to_vec(&vec![event("legacy-1", "2026-01-02T03:04:05Z")]).unwrap();
    fs::write(&fixture.legacy, &legacy_bytes).unwrap();

    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    assert_eq!(
        store.recent(10).unwrap(),
        vec![event("legacy-1", "2026-01-02T03:04:05Z")]
    );
    drop(store);

    let replacement_backup =
        serde_json::to_vec(&vec![event("legacy-2", "2026-01-03T03:04:05Z")]).unwrap();
    fs::write(&fixture.legacy, &replacement_backup).unwrap();
    let reopened = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();

    assert_eq!(
        reopened.recent(10).unwrap(),
        vec![event("legacy-1", "2026-01-02T03:04:05Z")]
    );
    assert_eq!(fs::read(&fixture.legacy).unwrap(), replacement_backup);
}

#[test]
fn imports_legacy_sqlite_once_without_modifying_the_source_database() {
    let fixture = Fixture::new();
    let legacy_database = fixture.root.join("legacy-history.sqlite");
    let legacy_json = fixture.root.join("legacy-history.json");
    let expected = event("legacy-sqlite-1", "2026-01-02T03:04:05Z");
    {
        let source = HistoryStore::open(&legacy_database, &legacy_json).unwrap();
        assert!(source.insert(&expected).unwrap());
    }
    let source_bytes = fs::read(&legacy_database).unwrap();
    let mut target = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();

    assert_eq!(target.import_legacy_database(&legacy_database).unwrap(), 1);
    assert_eq!(target.import_legacy_database(&legacy_database).unwrap(), 0);
    assert_eq!(target.recent(10).unwrap(), vec![expected]);
    drop(target);

    assert_eq!(fs::read(&legacy_database).unwrap(), source_bytes);
}

#[test]
fn legacy_sqlite_retry_imports_only_new_events_after_the_original_was_deleted() {
    let fixture = Fixture::new();
    let legacy = Fixture::new();
    let source = HistoryStore::open(&legacy.database, &legacy.legacy).unwrap();
    let original = event("original", "2026-01-02T03:04:05Z");
    source.insert(&original).unwrap();
    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    assert_eq!(store.import_legacy_database(&legacy.database).unwrap(), 1);
    let scope = HistoryDeleteScope {
        start_ms: None,
        end_exclusive_ms: None,
        types: vec![HistoryEventType::Success],
    };
    let preview = store.preview_delete(&scope).unwrap();
    assert_eq!(store.delete_scope(&preview).unwrap().deleted, 1);
    drop(store);

    let next = event("next", "2026-01-02T04:04:05Z");
    source.insert(&next).unwrap();
    let mut reopened = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    assert_eq!(
        reopened.import_legacy_database(&legacy.database).unwrap(),
        1
    );
    assert_eq!(reopened.recent(10).unwrap(), vec![next.clone()]);
    assert_eq!(source.recent(10).unwrap(), vec![next, original]);
    drop(source);

    // A second copy at another path has no cursor; its rows must still stay deleted.
    let moved = fixture.root.join("old-backup.sqlite");
    fs::copy(&legacy.database, &moved).unwrap();
    assert_eq!(reopened.import_legacy_database(&moved).unwrap(), 0);
    assert_eq!(reopened.recent(10).unwrap().len(), 1);
}

#[test]
fn history_delete_remembers_pre_upgrade_imports_before_clearing_their_provenance() {
    let fixture = Fixture::new();
    let legacy = Fixture::new();
    let old = event("pre-upgrade", "2026-01-02T03:04:05Z");
    let source = HistoryStore::open(&legacy.database, &legacy.legacy).unwrap();
    source.insert(&old).unwrap();
    {
        // Simulate a previous release with live import provenance only.
        let inserted = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
        inserted.insert(&old).unwrap();
        rusqlite::Connection::open(&fixture.database)
            .unwrap()
            .execute_batch(
                "DROP TABLE processed_legacy_events;
                 DROP TABLE legacy_sqlite_progress;
                 INSERT INTO imported_history_events(event_id) VALUES ('pre-upgrade');",
            )
            .unwrap();
    }
    let mut target = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let preview = target
        .preview_delete(&HistoryDeleteScope {
            start_ms: None,
            end_exclusive_ms: None,
            types: vec![HistoryEventType::Success],
        })
        .unwrap();
    assert_eq!(target.delete_scope(&preview).unwrap().deleted, 1);
    assert_eq!(target.import_legacy_database(&legacy.database).unwrap(), 0);
    assert!(target.recent(10).unwrap().is_empty());
}

#[test]
fn sqlite_partial_import_keeps_good_rows_and_retries_invalid_shapes() {
    let legacy = Fixture::new();
    let dest = Fixture::new();
    let source = rusqlite::Connection::open(&legacy.database).unwrap();
    source
        .execute_batch("CREATE TABLE history_events(id INTEGER PRIMARY KEY, payload TEXT);")
        .unwrap();
    let time = "2026-01-02T03:04:05Z";
    for (i, row) in [
        event("first", time),
        json!(null),
        json!({"time":"missing"}),
        event("last", time),
    ]
    .into_iter()
    .enumerate()
    {
        source
            .execute(
                "INSERT INTO history_events VALUES (?1, ?2)",
                rusqlite::params![i as i64 + 1, row.to_string()],
            )
            .unwrap();
    }
    let mut target = HistoryStore::open(&dest.database, &dest.legacy).unwrap();
    // A pre-fix cursor could match the last valid row even though it silently
    // skipped an invalid middle row. The upgrade must rescan that source.
    {
        use sha2::{Digest, Sha256};
        let old_key = Sha256::digest(
            fs::canonicalize(&legacy.database)
                .unwrap()
                .as_os_str()
                .as_encoded_bytes(),
        );
        let last_hash = Sha256::digest(event("last", time).to_string().as_bytes());
        rusqlite::Connection::open(&dest.database).unwrap().execute(
            "INSERT INTO legacy_sqlite_progress(source_hash,last_id,last_payload_hash) VALUES (?1,4,?2)",
            rusqlite::params![old_key.as_slice(),last_hash.as_slice()]
        ).unwrap();
    }
    let first = target
        .import_legacy_database_report(&legacy.database)
        .unwrap();
    assert_eq!((first.imported, first.invalid), (2, 2));
    let retry = target
        .import_legacy_database_report(&legacy.database)
        .unwrap();
    assert_eq!(
        (retry.imported, retry.invalid, retry.already_processed),
        (0, 2, 1)
    );
    source
        .execute(
            "UPDATE history_events SET payload=?1 WHERE id=2",
            [event("fixed", time).to_string()],
        )
        .unwrap();
    source
        .execute("DELETE FROM history_events WHERE id=3", [])
        .unwrap();
    let repaired = target
        .import_legacy_database_report(&legacy.database)
        .unwrap();
    assert_eq!((repaired.imported, repaired.invalid), (1, 0));
    assert_eq!(target.recent(10).unwrap().len(), 3);
}

#[test]
fn legacy_sqlite_failed_import_rolls_back_progress_and_accepts_a_replacement_backup() {
    let fixture = Fixture::new();
    let legacy = Fixture::new();
    let first = event("first", "2026-01-02T03:04:05Z");
    let recovered = event("recovered", "2026-01-03T03:04:05Z");
    let replacement = event("replacement", "2026-01-04T03:04:05Z");
    let source = rusqlite::Connection::open(&legacy.database).unwrap();
    source
        .execute_batch(
            "CREATE TABLE history_events(id INTEGER PRIMARY KEY, payload TEXT);
             INSERT INTO history_events VALUES (2, '{');",
        )
        .unwrap();
    source
        .execute(
            "INSERT INTO history_events VALUES (1, ?1)",
            [first.to_string()],
        )
        .unwrap();
    let mut target = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    assert!(target.import_legacy_database(&legacy.database).is_err());
    assert!(target.recent(10).unwrap().is_empty());
    source
        .execute(
            "UPDATE history_events SET payload = ?1 WHERE id = 2",
            [recovered.to_string()],
        )
        .unwrap();
    assert_eq!(target.import_legacy_database(&legacy.database).unwrap(), 2);

    source.execute("DELETE FROM history_events", []).unwrap();
    source
        .execute(
            "INSERT INTO history_events VALUES (1, ?1)",
            [replacement.to_string()],
        )
        .unwrap();
    assert_eq!(target.import_legacy_database(&legacy.database).unwrap(), 1);
    assert_eq!(
        target.recent(10).unwrap(),
        vec![replacement, recovered, first]
    );
}

#[test]
fn history_delete_rolls_back_a_stale_preview_when_another_command_removes_some_matches() {
    let fixture = Fixture::new();
    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let first = event("first", "2026-01-02T03:04:05Z");
    let second = event("second", "2026-01-04T03:04:05Z");
    store.insert(&first).unwrap();
    store.insert(&second).unwrap();
    let all = HistoryDeleteScope {
        start_ms: None,
        end_exclusive_ms: None,
        types: vec![HistoryEventType::Success],
    };
    let stale = store.preview_delete(&all).unwrap();
    let mut writer = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let before = HistoryDeleteScope {
        end_exclusive_ms: Some(
            OffsetDateTime::parse("2026-01-03T00:00:00Z", &Rfc3339)
                .unwrap()
                .unix_timestamp()
                * 1000,
        ),
        ..all
    };
    let earlier = writer.preview_delete(&before).unwrap();
    assert_eq!(writer.delete_scope(&earlier).unwrap().deleted, 1);
    let later = event("later", "2026-01-05T03:04:05Z");
    writer.insert(&later).unwrap();
    assert!(store.delete_scope(&stale).is_err());
    assert_eq!(store.recent(10).unwrap(), vec![later, second]);
}

#[test]
fn history_delete_keeps_later_matching_events_even_when_backdated() {
    let fixture = Fixture::new();
    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let scope = HistoryDeleteScope {
        start_ms: None,
        end_exclusive_ms: None,
        types: vec![HistoryEventType::Success],
    };
    store
        .insert(&event("previewed", "2026-02-02T01:04:05Z"))
        .unwrap();
    let preview = store.preview_delete(&scope).unwrap();
    let later = event("late", "2026-01-02T01:04:05Z");
    let writer = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    writer.insert(&later).unwrap();
    assert_eq!(store.delete_scope(&preview).unwrap().deleted, 1);
    assert_eq!(store.recent(10).unwrap(), vec![later]);
}

#[test]
fn inserted_events_persist_when_the_database_is_reopened() {
    let fixture = Fixture::new();
    let expected = event("new-1", "2026-04-05T06:07:08Z");
    {
        let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
        assert!(store.insert(&expected).unwrap());
    }

    let reopened = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    assert_eq!(reopened.recent(10).unwrap(), vec![expected]);
}

#[test]
fn insert_rejects_non_objects_and_invalid_timestamps_and_deduplicates_ids() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();

    assert!(!store.insert(&json!("not an event object")).unwrap());
    assert!(
        !store
            .insert(&json!({ "eventId": "bad-time", "time": "not-a-timestamp" }))
            .unwrap()
    );

    let mut event_without_id = json!({
        "time": "2026-04-05T06:07:08Z",
        "operation": "copy",
        "bytes": 12,
    });
    event_without_id["eventId"] = json!("   ");
    assert!(store.insert(&event_without_id).unwrap());
    let inserted = store.recent(1).unwrap().pop().unwrap();
    assert!(
        inserted["eventId"]
            .as_str()
            .is_some_and(|id| !id.trim().is_empty())
    );
    assert!(!store.insert(&inserted).unwrap());
    assert_eq!(store.recent(10).unwrap().len(), 1);
}

#[test]
fn query_filters_profile_and_search_before_pagination_and_summarizes_all_matches() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    for index in 0..27 {
        let event_id = format!("copy-{index:02}");
        let time = format!("2026-04-05T06:07:{:02}Z", 59 - index);
        let mut copy = event(&event_id, &time);
        copy["detail"] = json!(format!("report-{index}.txt"));
        store.insert(&copy).unwrap();
    }
    let mut other_profile = event("other-profile", "2026-04-05T06:07:06Z");
    other_profile["syncId"] = json!("profile-2");
    store.insert(&other_profile).unwrap();

    let page = store
        .query(
            &HistoryFilters {
                level: Some("success".to_string()),
                sync_id: Some("profile-1".to_string()),
                query: Some("REPORT".to_string()),
                ..HistoryFilters::default()
            },
            &HistoryQueryOptions {
                page: 2,
                limit: 25,
                ..HistoryQueryOptions::default()
            },
        )
        .unwrap();

    assert_eq!(page.summary.events, 27);
    assert_eq!(page.summary.files, 27);
    assert_eq!(page.summary.bytes, 13_824.0);
    assert_eq!(
        page.items
            .iter()
            .map(|event| event["eventId"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["copy-25", "copy-26"]
    );
    assert_eq!(page.page, 2);
    assert_eq!(page.total_pages, 2);
    assert_eq!(page.first_item, 26);
    assert_eq!(page.last_item, 27);
}

#[test]
fn large_history_import_filters_and_pages_ten_thousand_events() {
    let fixture = Fixture::new();
    let events = (0..10_000)
        .map(|index| {
            let event_id = format!("large-history-{index:05}");
            let mut record = event(&event_id, "2026-04-05T06:07:08Z");
            record["detail"] = json!(format!("archive-{index:05}.txt"));
            record
        })
        .collect::<Vec<_>>();
    fs::write(&fixture.legacy, serde_json::to_vec(&events).unwrap()).unwrap();

    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let page = store
        .query(
            &HistoryFilters {
                query: Some("archive-".to_string()),
                ..HistoryFilters::default()
            },
            &HistoryQueryOptions {
                page: 400,
                limit: 25,
                ..HistoryQueryOptions::default()
            },
        )
        .unwrap();

    assert_eq!(page.summary.events, 10_000);
    assert_eq!(page.summary.files, 10_000);
    assert_eq!(page.summary.bytes, 5_120_000.0);
    assert_eq!(page.items.len(), 25);
    assert_eq!(page.total_pages, 400);
    assert_eq!(page.first_item, 9_976);
    assert_eq!(page.last_item, 10_000);
    assert!(page.items.iter().all(|record| {
        record["detail"]
            .as_str()
            .is_some_and(|detail| detail.starts_with("archive-"))
    }));
}

#[test]
fn query_matches_localized_activity_by_message_key() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let mut copied = event("localized-copy", "2026-04-05T06:07:08Z");
    copied["message"] = json!("File synced");
    store.insert(&copied).unwrap();

    let page = store
        .query(
            &HistoryFilters {
                query: Some("Đã sao chép tệp".to_string()),
                localized_message_keys: vec!["copiedFile".to_string()],
                ..HistoryFilters::default()
            },
            &HistoryQueryOptions::default(),
        )
        .unwrap();

    assert_eq!(page.summary.events, 1);
    assert_eq!(page.items[0]["eventId"], "localized-copy");
}

#[test]
fn unicode_history_search_matches_legacy_filename_path_and_activity_without_changing_display() {
    let fixture = Fixture::new();
    let mut imported = event("unicode-import", "2026-04-05T06:07:08Z");
    imported["filePath"] = json!("C:\\N\u{1ed8}I_B\u{1ed8}\\\u{110}\u{1a0}N_H\u{c0}NG.xlsx");
    imported["message"] = json!("\u{110}\u{c3} SAO CH\u{c9}P");
    imported["detail"] = json!("\u{110}\u{1eca}A \u{110}\u{1ec2}M RI\u{ca}NG Stra\u{df}e");
    fs::write(&fixture.legacy, serde_json::to_vec(&[&imported]).unwrap()).unwrap();

    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let match_one = |filters| {
        let page = store
            .query(&filters, &HistoryQueryOptions::default())
            .unwrap();
        assert_eq!(page.summary.events, 1, "{filters:?}");
        let mut expected = imported.clone();
        expected["isImported"] = json!(true);
        assert_eq!(page.items, vec![expected]);
    };
    for query in [
        "\u{110}\u{1a0}N_H\u{c0}NG.xlsx",
        "  \u{111}\u{1a1}n_h\u{e0}ng  ",
        "\u{111}o\u{31b}n_ha\u{300}ng",
        ".XLSX",
    ] {
        match_one(HistoryFilters {
            file_name_query: Some(query.into()),
            ..HistoryFilters::default()
        });
    }
    match_one(HistoryFilters {
        file_query: Some("n\u{1ed9}i_b\u{1ed9}\\".into()),
        ..HistoryFilters::default()
    });
    match_one(HistoryFilters {
        query: Some("\u{111}o\u{31b}n_ha\u{300}ng".into()),
        ..HistoryFilters::default()
    });
    match_one(HistoryFilters {
        activity_query: Some("sao che\u{301}p".into()),
        ..HistoryFilters::default()
    });
    match_one(HistoryFilters {
        activity_query: Some("STRASSE".into()),
        ..HistoryFilters::default()
    });
    match_one(HistoryFilters {
        remote_activity_query: Some("sao ch\u{e9}p".into()),
        ..HistoryFilters::default()
    });

    for filters in [
        HistoryFilters {
            file_name_query: Some("n\u{1ed9}i_b\u{1ed9}".into()),
            ..HistoryFilters::default()
        },
        HistoryFilters {
            remote_activity_query: Some("STRASSE".into()),
            ..HistoryFilters::default()
        },
        HistoryFilters {
            remote_activity_query: Some("\u{111}\u{1a1}n_h\u{e0}ng".into()),
            ..HistoryFilters::default()
        },
        HistoryFilters {
            file_name_query: Some("don_hang".into()),
            ..HistoryFilters::default()
        },
    ] {
        let page = store
            .query(&filters, &HistoryQueryOptions::default())
            .unwrap();
        assert_eq!(page.summary.events, 0, "{filters:?}");
        assert!(page.items.is_empty(), "{filters:?}");
    }
}

fn local_timestamp(day: u8, hour: u8, minute: u8) -> String {
    let date = Date::from_calendar_date(2026, Month::April, day).unwrap();
    let time = Time::from_hms(hour, minute, 0).unwrap();
    PrimitiveDateTime::new(date, time)
        .assume_offset(UtcOffset::current_local_offset().unwrap())
        .format(&Rfc3339)
        .unwrap()
}

#[test]
fn history_query_rejects_oversized_search_and_unknown_status_filters() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let options = HistoryQueryOptions {
        page: 1,
        limit: 25,
        sort_key: Some("time".to_string()),
        sort_direction: Some("desc".to_string()),
        include_unassigned: false,
    };
    let oversized_query = HistoryFilters {
        query: Some("x".repeat(1_025)),
        ..HistoryFilters::default()
    };
    let oversized_file_query = HistoryFilters {
        file_query: Some("x".repeat(1_025)),
        ..HistoryFilters::default()
    };
    let oversized_activity_query = HistoryFilters {
        activity_query: Some("x".repeat(1_025)),
        ..HistoryFilters::default()
    };
    let invalid_level = HistoryFilters {
        level: Some("error' OR 1=1 --".to_string()),
        ..HistoryFilters::default()
    };
    let invalid_size_range = HistoryFilters {
        min_bytes: Some(10),
        max_bytes: Some(5),
        ..HistoryFilters::default()
    };

    assert!(store.query(&oversized_query, &options).is_err());
    assert!(store.query(&oversized_file_query, &options).is_err());
    assert!(store.query(&oversized_activity_query, &options).is_err());
    assert!(store.query(&invalid_level, &options).is_err());
    assert!(store.query(&invalid_size_range, &options).is_err());
}

#[test]
fn history_search_treats_sql_injection_text_as_a_literal() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    store
        .insert(&event("security-copy", "2026-04-05T06:07:08Z"))
        .unwrap();
    let page = store
        .query(
            &HistoryFilters {
                query: Some("' OR 1=1 --".to_string()),
                ..HistoryFilters::default()
            },
            &HistoryQueryOptions {
                page: 1,
                limit: 25,
                sort_key: Some("time".to_string()),
                sort_direction: Some("desc".to_string()),
                include_unassigned: false,
            },
        )
        .unwrap();

    assert!(page.items.is_empty());
    assert_eq!(page.summary.events, 0);
    assert_eq!(store.recent(10).unwrap().len(), 1);
}

#[test]
fn query_uses_inclusive_local_date_bounds_and_safe_sort_fallback() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let mut small = event("small", &local_timestamp(5, 10, 0));
    small["bytes"] = json!(2);
    let mut large = event("large", &local_timestamp(5, 11, 0));
    large["bytes"] = json!(100);
    let mut next_day = event("next-day", &local_timestamp(6, 0, 0));
    next_day["bytes"] = json!(1);
    store.insert(&small).unwrap();
    store.insert(&large).unwrap();
    store.insert(&next_day).unwrap();

    let sorted = store
        .query(
            &HistoryFilters {
                from: Some("2026-04-05".to_string()),
                to: Some("2026-04-05".to_string()),
                ..HistoryFilters::default()
            },
            &HistoryQueryOptions {
                sort_key: Some("bytes".to_string()),
                sort_direction: Some("asc".to_string()),
                ..HistoryQueryOptions::default()
            },
        )
        .unwrap();

    assert_eq!(sorted.summary.events, 2);
    assert_eq!(sorted.items[0]["eventId"], "small");
    assert_eq!(sorted.items[1]["eventId"], "large");

    let fallback = store
        .query(
            &HistoryFilters::default(),
            &HistoryQueryOptions {
                sort_key: Some("time; DROP TABLE history_events".to_string()),
                ..HistoryQueryOptions::default()
            },
        )
        .unwrap();
    assert_eq!(fallback.sort_key, "time");
    assert_eq!(fallback.items[0]["eventId"], "next-day");
    assert_eq!(store.recent(10).unwrap().len(), 3);
}

#[test]
fn history_delete_preview_resolves_local_day_bounds_and_types() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let local_date = Date::from_calendar_date(2026, Month::April, 5).unwrap();
    let next_local_date = local_date.next_day().unwrap();
    let local_offset = UtcOffset::current_local_offset().unwrap();
    let start = PrimitiveDateTime::new(local_date, Time::MIDNIGHT).assume_offset(local_offset);
    let end = PrimitiveDateTime::new(next_local_date, Time::MIDNIGHT).assume_offset(local_offset);
    let noon = PrimitiveDateTime::new(local_date, Time::from_hms(12, 0, 0).unwrap())
        .assume_offset(local_offset)
        .to_offset(UtcOffset::UTC)
        .format(&Rfc3339)
        .unwrap();
    store.insert(&event("local-day-copy", &noon)).unwrap();
    let mut warning = event("local-day-warning", &noon);
    warning["level"] = json!("warning");
    warning["operation"] = json!("warning");
    warning["messageKey"] = json!("syncWarning");
    store.insert(&warning).unwrap();
    let scope = HistoryDeleteScope {
        start_ms: Some((start.unix_timestamp_nanos() / 1_000_000) as i64),
        end_exclusive_ms: Some((end.unix_timestamp_nanos() / 1_000_000) as i64),
        types: vec![HistoryEventType::Success],
    };

    assert_eq!(store.preview_delete(&scope).unwrap().count, 1);
}

#[test]
fn history_delete_preview_handles_custom_and_before_ranges() {
    let fixture = Fixture::new();
    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let start_ms = time::OffsetDateTime::parse("2026-04-05T06:07:00Z", &Rfc3339)
        .unwrap()
        .unix_timestamp_nanos() as i64
        / 1_000_000;
    let end_ms = time::OffsetDateTime::parse("2026-04-05T06:08:00Z", &Rfc3339)
        .unwrap()
        .unix_timestamp_nanos() as i64
        / 1_000_000;
    let inside = event("inside-range", "2026-04-05T06:07:08Z");
    let at_end = event("at-exclusive-end", "2026-04-05T06:08:00Z");
    let mut warning = event("warning-in-range", "2026-04-05T06:07:20Z");
    warning["level"] = json!("warning");
    warning["operation"] = json!("warning");
    warning["messageKey"] = json!("syncWarning");
    store.insert(&inside).unwrap();
    store.insert(&at_end).unwrap();
    store.insert(&warning).unwrap();

    let scope = HistoryDeleteScope {
        start_ms: Some(start_ms),
        end_exclusive_ms: Some(end_ms),
        types: vec![HistoryEventType::Success],
    };

    let preview = store.preview_delete(&scope).unwrap();
    assert_eq!(preview.count, 1);
    assert_eq!(store.delete_scope(&preview).unwrap().deleted, 1);
    let before_scope = HistoryDeleteScope {
        start_ms: None,
        end_exclusive_ms: Some(end_ms + 1),
        types: vec![HistoryEventType::Success],
    };
    assert_eq!(store.preview_delete(&before_scope).unwrap().count, 1);
    assert_eq!(
        store
            .recent(10)
            .unwrap()
            .iter()
            .map(|entry| entry["eventId"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["at-exclusive-end", "warning-in-range"]
    );
}

#[test]
fn json_import_repair_keeps_previous_anonymous_occurrences_and_preserves_explicit_ids() {
    let fixture = Fixture::new();
    let source = fixture.root.join("import.json");
    let mut anonymous = event("  ", "2026-04-05T06:07:08Z");
    anonymous["nested"] = json!({"b": 2, "a": [{"y": 1, "x": 2}]});
    let explicit = event("explicit-id", "2026-04-06T06:07:08Z");
    let mut repaired = anonymous.clone();
    repaired["time"] = json!("2026-04-07T06:07:08Z");
    let broken = json!({"time": "not a timestamp"});
    let original =
        serde_json::to_vec(&json!([anonymous, broken, anonymous, explicit, null])).unwrap();
    fs::write(&source, &original).unwrap();

    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let report = store.import_legacy_json_file_report(&source).unwrap();
    assert_eq!((report.imported, report.invalid), (3, 2));
    assert_eq!(fs::read(&source).unwrap(), original);
    let report = store.import_legacy_json_file_report(&source).unwrap();
    assert_eq!((report.imported, report.invalid), (0, 2));

    let old_ids = store
        .recent(10)
        .unwrap()
        .into_iter()
        .map(|entry| entry["eventId"].as_str().unwrap().to_owned())
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(old_ids.len(), 3);
    assert!(old_ids.contains("explicit-id"));

    // Reorder the valid rows, remove the blank ID, and repair the damaged row.
    anonymous.as_object_mut().unwrap().remove("eventId");
    anonymous["nested"] = json!({"a": [{"x": 2, "y": 1}], "b": 2});
    let new_contents =
        serde_json::to_vec_pretty(&json!([explicit, repaired, anonymous, anonymous])).unwrap();
    fs::write(&source, &new_contents).unwrap();
    let report = store.import_legacy_json_file_report(&source).unwrap();
    assert_eq!((report.imported, report.invalid), (1, 0));
    let ids = store
        .recent(10)
        .unwrap()
        .into_iter()
        .map(|entry| entry["eventId"].as_str().unwrap().to_owned())
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(ids.len(), 4);
    assert!(old_ids.is_subset(&ids));
    assert_eq!(fs::read(&source).unwrap(), new_contents);

    // An extra genuinely repeated occurrence adds one event, not zero or three.
    fs::write(
        &source,
        serde_json::to_vec(&json!([
            anonymous, repaired, anonymous, explicit, anonymous
        ]))
        .unwrap(),
    )
    .unwrap();
    let report = store.import_legacy_json_file_report(&source).unwrap();
    assert_eq!((report.imported, report.invalid), (1, 0));
    assert_eq!(store.recent(10).unwrap().len(), 5);
}

#[test]
fn unchanged_json_report_uses_no_writer_lock_and_remembers_invalid_rows() {
    let fixture = Fixture::new();
    let source = fixture.root.join("previous.json");
    fs::write(
        &source,
        serde_json::to_vec(&json!([event("good", "2026-04-05T06:07:08Z"), null])).unwrap(),
    )
    .unwrap();
    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let first = store.import_legacy_json_file_report(&source).unwrap();
    assert_eq!((first.imported, first.invalid), (1, 1));
    let mut writer = rusqlite::Connection::open(&fixture.database).unwrap();
    let _pending = writer
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    let repeated = store.import_legacy_json_file_report(&source).unwrap();
    assert_eq!(
        (
            repeated.imported,
            repeated.already_processed,
            repeated.invalid
        ),
        (0, 1, 1)
    );
}

#[test]
fn json_import_honors_an_existing_legacy_digest_without_reinserting_old_rows() {
    use sha2::{Digest, Sha256};

    let fixture = Fixture::new();
    let source = fixture.root.join("pre-fix.json");
    let row = event("", "2026-04-05T06:07:08Z");
    let bytes = serde_json::to_vec(&json!([row, null])).unwrap();
    fs::write(&source, &bytes).unwrap();
    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let old = event(
        "428fe3c6-71fb-4a94-8fda-1795ebb38296",
        "2026-04-05T06:07:08Z",
    );
    assert!(store.insert(&old).unwrap());
    let digest = Sha256::digest(&bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let old_key = format!("history_json_import_{digest}");
    rusqlite::Connection::open(&fixture.database)
        .unwrap()
        .execute(
            "INSERT INTO metadata(key, value) VALUES (?1, 'old')",
            [old_key],
        )
        .unwrap();

    let report = store.import_legacy_json_file_report(&source).unwrap();
    assert_eq!((report.imported, report.invalid), (0, 1));
    assert_eq!(store.recent(10).unwrap(), vec![old]);
}

fn all_history() -> HistoryDeleteScope {
    HistoryDeleteScope {
        start_ms: None,
        end_exclusive_ms: None,
        types: vec![
            HistoryEventType::Success,
            HistoryEventType::Warning,
            HistoryEventType::Error,
            HistoryEventType::Info,
        ],
    }
}

#[test]
fn whole_history_deletion_keeps_legacy_rows_imported_after_preview() {
    let fixture = Fixture::new();
    fs::write(&fixture.legacy, b"[").unwrap();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    store
        .insert(&event("previewed", "2026-04-05T06:07:08Z"))
        .unwrap();
    let preview = store.preview_delete(&all_history()).unwrap();
    drop(store);
    let repaired = br#"[{"eventId":"repaired","time":"2026-04-06T06:07:08Z","level":"success"}]"#;
    fs::write(&fixture.legacy, repaired).unwrap();
    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();

    let result = store.delete_scope(&preview).unwrap();
    assert_eq!(result.deleted, 1);
    assert_eq!(
        result.legacy_cleanup,
        LegacyHistoryCleanup::RetainedOutsideSelection
    );
    assert_eq!(store.recent(10).unwrap()[0]["eventId"], "repaired");
    assert_eq!(fs::read(&fixture.legacy).unwrap(), repaired);
}

#[test]
fn whole_history_deletion_preserves_json_changed_after_import() {
    let fixture = Fixture::new();
    let initial = br#"[{"eventId":"old","time":"2026-04-05T06:07:08Z","level":"success"}]"#;
    fs::write(&fixture.legacy, initial).unwrap();
    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let preview = store.preview_delete(&all_history()).unwrap();
    let changed = br#"[{"eventId":"new","time":"2026-04-06T06:07:08Z","level":"success"}]"#;
    fs::write(&fixture.legacy, changed).unwrap();

    let result = store.delete_scope(&preview).unwrap();
    assert_eq!(result.deleted, 1);
    assert_eq!(
        result.legacy_cleanup,
        LegacyHistoryCleanup::RetainedUnverified
    );
    assert!(store.recent(10).unwrap().is_empty());
    assert_eq!(fs::read(&fixture.legacy).unwrap(), changed);
}

#[cfg(windows)]
#[test]
fn whole_history_deletion_commits_even_when_legacy_cleanup_is_blocked() {
    use std::os::windows::fs::OpenOptionsExt;

    let fixture = Fixture::new();
    let initial = br#"[{"eventId":"old","time":"2026-04-05T06:07:08Z","level":"success"}]"#;
    fs::write(&fixture.legacy, initial).unwrap();
    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let preview = store.preview_delete(&all_history()).unwrap();
    let blocker = fs::OpenOptions::new()
        .read(true)
        .share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ)
        .open(&fixture.legacy)
        .unwrap();
    let result = store.delete_scope(&preview);
    drop(blocker);

    let result = result.unwrap();
    assert_eq!(result.deleted, 1);
    assert_eq!(result.legacy_cleanup, LegacyHistoryCleanup::Failed);
    assert!(store.recent(10).unwrap().is_empty());
    assert_eq!(fs::read(&fixture.legacy).unwrap(), initial);
}

#[test]
fn whole_history_deletion_keeps_unverified_legacy_json_bytes() {
    for source in [
        b"{unreadable json".as_slice(),
        br#"{"unexpected":"not an array"}"#,
        br#"[{"time":"missing timestamp"}, {"time":"2026-04-05T06:07:08Z"}]"#,
    ] {
        let fixture = Fixture::new();
        fs::write(&fixture.legacy, source).unwrap();
        let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
        store
            .insert(&event("native", "2026-04-06T06:07:08Z"))
            .unwrap();
        let preview = store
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

        let result = store.delete_scope(&preview).unwrap();
        assert_eq!(result.deleted, preview.count);
        assert_eq!(
            result.legacy_cleanup,
            LegacyHistoryCleanup::RetainedUnverified
        );
        assert!(store.recent(10).unwrap().is_empty());
        assert_eq!(fs::read(&fixture.legacy).unwrap(), source);
    }
}

#[test]
fn history_delete_preserves_imported_electron_sources() {
    let fixture = Fixture::new();
    let imported_directory = fixture.root.join("imported-electron-data");
    fs::create_dir_all(&imported_directory).unwrap();
    let owned_event = event("tauri-sidecar-event", "2026-04-05T06:07:08Z");
    let imported_event = event("electron-source-event", "2026-04-05T06:08:08Z");
    fs::write(
        &fixture.legacy,
        serde_json::to_vec(&vec![owned_event]).unwrap(),
    )
    .unwrap();
    let imported_source = imported_directory.join("history.json");
    let imported_bytes = serde_json::to_vec(&vec![imported_event]).unwrap();
    fs::write(&imported_source, &imported_bytes).unwrap();
    let mut store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    assert_eq!(store.import_legacy_json_file(&imported_source).unwrap(), 1);
    let scope = HistoryDeleteScope {
        start_ms: None,
        end_exclusive_ms: None,
        types: vec![
            HistoryEventType::Success,
            HistoryEventType::Warning,
            HistoryEventType::Error,
            HistoryEventType::Info,
        ],
    };

    let preview = store.preview_delete(&scope).unwrap();
    assert_eq!(preview.count, 2);
    let result = store.delete_scope(&preview).unwrap();
    assert_eq!(result.deleted, 2);
    #[cfg(windows)]
    {
        assert_eq!(result.legacy_cleanup, LegacyHistoryCleanup::Removed);
        assert!(!fixture.legacy.exists());
    }
    #[cfg(not(windows))]
    {
        assert_eq!(
            result.legacy_cleanup,
            LegacyHistoryCleanup::RetainedUnverified
        );
        assert!(fixture.legacy.exists());
    }
    assert_eq!(fs::read(&imported_source).unwrap(), imported_bytes);
    assert!(store.recent(10).unwrap().is_empty());
}

#[test]
fn history_delete_rejects_invalid_or_empty_scopes() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let scope = HistoryDeleteScope {
        start_ms: Some(i64::MIN),
        end_exclusive_ms: None,
        types: vec![HistoryEventType::Success],
    };

    assert!(store.preview_delete(&scope).is_err());
    let empty_types = HistoryDeleteScope {
        start_ms: None,
        end_exclusive_ms: None,
        types: Vec::new(),
    };
    assert!(store.preview_delete(&empty_types).is_err());
}

#[test]
fn dashboard_stats_count_today_and_total_sync_results() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    for (event_id, timestamp) in [
        ("yesterday-copy", "2026-04-04T23:59:00Z"),
        ("today-copy", "2026-04-05T11:00:00Z"),
        ("future-copy", "2026-04-05T12:01:00Z"),
    ] {
        store.insert(&event(event_id, timestamp)).unwrap();
    }
    let mut information = event("today-information", "2026-04-05T10:00:00Z");
    information["operation"] = json!("sync");
    information["messageKey"] = json!("syncCompleted");
    information["level"] = json!("info");
    store.insert(&information).unwrap();

    let stats = store
        .dashboard_stats(1_775_347_200_000, 1_775_433_600_000, 1_775_390_400_000)
        .unwrap();

    assert_eq!(stats.files_today, 1);
    assert_eq!(stats.total_files, 2);
    let oldest = OffsetDateTime::parse("2026-04-04T23:59:00Z", &Rfc3339)
        .unwrap()
        .unix_timestamp()
        * 1_000;
    let expected_days =
        (local_day(1_775_347_200_000).to_julian_day() - local_day(oldest).to_julian_day() + 1)
            .max(1) as usize;
    assert_eq!(stats.days_stored, expected_days);
}

#[test]
fn dashboard_stats_today_uses_the_current_local_day() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let timestamp = OffsetDateTime::now_utc().format(&Rfc3339).unwrap();
    store
        .insert(&event("current-day-copy", &timestamp))
        .unwrap();

    let stats = store.dashboard_stats_today().unwrap();

    assert_eq!(stats.files_today, 1);
    assert_eq!(stats.total_files, 1);
    assert_eq!(stats.days_stored, 1);
}

#[test]
fn successful_copy_profile_ids_requires_a_recorded_sync_result_path() {
    let fixture = Fixture::new();
    let store = HistoryStore::open(&fixture.database, &fixture.legacy).unwrap();
    let copied = event("recorded-copy", "2026-04-05T06:07:08Z");
    let mut warning = event("warning-with-path", "2026-04-05T06:08:08Z");
    warning["level"] = json!("warning");
    warning["messageKey"] = json!("syncWarning");
    warning["operation"] = json!("warning");
    store.insert(&copied).unwrap();
    store.insert(&warning).unwrap();

    assert_eq!(
        store
            .successful_copy_profile_ids("C:/Source/report.txt")
            .unwrap(),
        vec!["profile-1"]
    );
    assert!(
        store
            .successful_copy_profile_ids("C:/Source/missing.txt")
            .unwrap()
            .is_empty()
    );
}
