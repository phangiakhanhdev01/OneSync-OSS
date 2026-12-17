use super::*;
fn fixture() -> PathBuf {
    let root = std::env::temp_dir().join(format!("onesync-r5-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    root
}
fn settings(data: &Path, source: &Path, dest: &Path) {
    for dir in [data, source, dest] {
        fs::create_dir_all(dir).unwrap();
    }
    write_settings_document(data,&serde_json::json!({"syncs":[{"name":"test","id":"x","source":source,"destination":dest,"mode":"one-way"}]})).unwrap();
}
#[cfg(windows)]
#[test]
fn independent_registries_refuse_overlapping_writes_but_allow_shared_readers() {
    let base = fixture();
    let (a, b, src, dst, child, sibling) = (
        base.join("setup"),
        base.join("portable"),
        base.join("src"),
        base.join("dst"),
        base.join("dst/nested"),
        base.join("dst2"),
    );
    settings(&a, &src, &dst);
    settings(&b, &src, &child);
    let r1 = SyncRunRegistry::default();
    let r2 = SyncRunRegistry::default();
    let live = begin_validated_sync_run(&a, "x", &r1).unwrap();
    assert_eq!(
        begin_validated_sync_run(&b, "x", &r2).unwrap_err(),
        "profile_path_conflict"
    );
    settings(&b, &src, &sibling);
    let other = begin_validated_sync_run(&b, "x", &r2).unwrap();
    r1.finish("x", &live.cancellation);
    r2.finish("x", &other.cancellation);
    settings(&b, &src, &child);
    let after = begin_validated_sync_run(&b, "x", &r2).unwrap();
    r2.finish("x", &after.cancellation);
    fs::remove_dir_all(base).unwrap();
}
#[cfg(windows)]
#[test]
fn mismatched_persisted_volume_stops_profile_before_it_touches_files() {
    let base = fixture();
    let data = base.join("data");
    let src = base.join("src");
    let dst = base.join("dst");
    settings(&data, &src, &dst);
    let mut doc = read_settings_document(&data).unwrap();
    doc["syncs"][0]["destinationVolumeId"] = serde_json::json!("wrong-test-volume");
    write_settings_document(&data, &doc).unwrap();
    let previous = &doc["syncs"][0];
    let mut cosmetic = previous.clone();
    cosmetic["destination"] = serde_json::json!(dst.to_string_lossy().to_ascii_uppercase());
    assert!(
        volume_binding::bind(&mut cosmetic, Some(previous)).is_err(),
        "cosmetic path edits must not rebind the drive"
    );
    let alternate = src.join("..").join("dst");
    assert_eq!(
        alternate.canonicalize().unwrap(),
        dst.canonicalize().unwrap()
    );
    cosmetic["destination"] = serde_json::json!(alternate);
    assert!(
        volume_binding::bind(&mut cosmetic, Some(previous)).is_err(),
        "an alias of the same existing folder must not rebind the drive"
    );
    let reg = SyncRunRegistry::default();
    assert_eq!(
        begin_validated_sync_run(&data, "x", &reg).unwrap_err(),
        "profile_volume_changed"
    );
    assert!(!reg.is_running("x"));
    assert_eq!(
        read_settings_document(&data).unwrap()["syncs"][0]["destinationVolumeId"],
        "wrong-test-volume"
    );
    fs::remove_dir_all(base).unwrap();
}
#[test]
fn watcher_history_recovers_after_initial_open_error() {
    let base = fixture();
    let data = base.join("data");
    let src = base.join("src");
    let dst = base.join("dst");
    settings(&data, &src, &dst);
    let database = data.join("history.sqlite");
    fs::create_dir(&database).unwrap();
    fs::write(src.join("first.txt"), b"first").unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let cancel = stop.clone();
    let worker_data = data.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = thread::spawn(move || {
        run_sync_profile_from_dir_with_phases(
            &worker_data,
            "x",
            cancel,
            |_, _| {},
            |_, _| {
                let _ = tx.send(());
            },
            |_| {},
            |_| {},
        )
    });
    let result = (|| -> Option<i64> {
        rx.recv_timeout(Duration::from_secs(20)).ok()?;
        fs::remove_dir(&database).ok()?;
        thread::sleep(Duration::from_millis(1200));
        fs::write(src.join("second.txt"), b"second").ok()?;
        let until = Instant::now() + Duration::from_secs(12);
        while Instant::now() < until {
            if database.is_file()
                && let Ok(db) = rusqlite::Connection::open_with_flags(
                    &database,
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                )
                && let Ok(n) = db.query_row::<i64, _, _>(
                    "SELECT COUNT(*) FROM history_events WHERE file_name='second.txt'",
                    [],
                    |r| r.get(0),
                )
                && n > 0
            {
                return Some(n);
            }
            thread::sleep(Duration::from_millis(50));
        }
        None
    })();
    stop.store(true, Ordering::Release);
    worker.join().unwrap().unwrap();
    fs::remove_dir_all(base).unwrap();
    assert_eq!(result, Some(1));
}
#[cfg(windows)]
#[test]
fn kernel_leases_use_ancestor_modes_across_process_boundaries() {
    use super::root_claim::RootClaim;
    const KEY: &str = "ONESYNC_R5_LEASE_FIXTURE_CHILD";
    if let Some(temp) = std::env::var_os(KEY) {
        let root = PathBuf::from(temp);
        let writer = root.join("writer");
        let reader = root.join("reader");
        assert!(RootClaim::acquire(&writer, true).is_err());
        assert!(RootClaim::acquire(&writer, false).is_err());
        assert!(RootClaim::acquire(&writer.join("sub"), false).is_err());
        assert!(RootClaim::acquire(&root, false).is_err());
        assert!(RootClaim::acquire(&root, true).is_err());
        assert!(RootClaim::acquire(&reader, false).is_ok());
        assert!(RootClaim::acquire(&reader.join("sub"), true).is_err());
        assert!(RootClaim::acquire(&root.join("sibling"), true).is_ok());
        return;
    }
    let root = fixture();
    for p in ["writer/sub", "reader/sub", "sibling"] {
        fs::create_dir_all(root.join(p)).unwrap();
    }
    let w = RootClaim::acquire(&root.join("writer"), true).unwrap();
    let r = RootClaim::acquire(&root.join("reader"), false).unwrap();
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "r5_data_tests::kernel_leases_use_ancestor_modes_across_process_boundaries",
        ])
        .env(KEY, &root)
        .output()
        .unwrap();
    assert!(
        child.status.success(),
        "{}",
        String::from_utf8_lossy(&child.stdout)
    );
    assert!(String::from_utf8_lossy(&child.stdout).contains("1 passed"));
    drop((w, r));
    assert!(RootClaim::acquire(&root, true).is_ok());
    fs::remove_dir_all(root).unwrap();
}
#[cfg(windows)]
#[test]
fn legacy_volume_pin_is_recorded_once_and_preserved_on_metadata_edit() {
    let base = fixture();
    let data = base.join("d");
    let src = base.join("s");
    let dst = base.join("t");
    settings(&data, &src, &dst);
    let registry = SyncRunRegistry::default();
    let first = begin_validated_sync_run(&data, "x", &registry).unwrap();
    registry.finish("x", &first.cancellation);
    let before = read_settings_document(&data).unwrap();
    assert!(
        before["syncs"][0]["destinationVolumeId"]
            .as_str()
            .is_some_and(|v| !v.is_empty())
    );
    let draft = ProfileDraft {
        name: "renamed".into(),
        source: src.to_string_lossy().into(),
        destination: dst.to_string_lossy().into(),
        mode: ProfileMode::OneWay,
        include_subfolders: true,
        exclusions: String::new(),
        include_patterns: String::new(),
        max_file_size_mb: 0.0,
        include_hidden: false,
        conflict_policy: ProfileConflictPolicy::Newest,
        compare_mode: ProfileCompareMode::Fast,
        auto_start: false,
        max_concurrent_files: 4,
    };
    fs::remove_dir(&dst).unwrap();
    update_profile_in_dir(&data, "x", draft, &registry).unwrap();
    let after = read_settings_document(&data).unwrap();
    assert_eq!(
        before["syncs"][0]["destinationVolumeId"],
        after["syncs"][0]["destinationVolumeId"]
    );
    fs::remove_dir_all(base).unwrap();
}

#[cfg(windows)]
#[test]
fn reconnect_scan_rechecks_the_pinned_volume_before_emitting_file_activity() {
    let base = fixture();
    let data = base.join("d");
    let src = base.join("s");
    let dst = base.join("t");
    settings(&data, &src, &dst);
    fs::write(src.join("example.txt"), b"test").unwrap();
    let options = sync::TreeReconcileOptions {
        include_subfolders: true,
        include_hidden: false,
        max_file_size_bytes: None,
        batch_size: 1,
        max_concurrent_files: 1,
        exclusions: vec![],
        include_patterns: vec![],
        cancellation: None,
    };
    let plan = profile_watcher::ProfileReconcilePlan {
        data_directory: Some(&data),
        expected_volumes: Some((None, Some("different-volume"))),
        source: src.to_str().unwrap(),
        destination: dst.to_str().unwrap(),
        mode: ProfileMode::OneWay,
        comparison_mode: sync::ComparisonMode::Fast,
        conflict_policy: sync::ConflictPolicy::Newest,
        options: &options,
    };
    let err = plan
        .reconcile(
            &sync::ScanScope::All,
            &mut |_| panic!("activity on changed volume"),
            &mut |_| panic!("scan on changed volume"),
        )
        .unwrap_err();
    assert!(
        err.get_ref()
            .is_some_and(|e| e.is::<volume_binding::VolumeChanged>())
    );
    assert!(!dst.join("example.txt").exists());
    fs::remove_dir_all(base).unwrap();
}
#[cfg(windows)]
#[test]
fn active_data_reservation_blocks_a_sync_root_in_either_launch_order() {
    use super::root_claim::RootClaim;
    let base = fixture();
    let data = base.join("fixture-data");
    let src = base.join("source");
    let other_data = base.join("fixture-other");
    let dst = other_data.join("nested");
    settings(&data, &src, &dst);
    let reg = SyncRunRegistry::default();
    let live_data = RootClaim::acquire(&other_data, true).unwrap();
    assert_eq!(
        begin_validated_sync_run(&data, "x", &reg).unwrap_err(),
        "profile_path_conflict"
    );
    drop(live_data);
    let live_sync = begin_validated_sync_run(&data, "x", &reg).unwrap();
    assert!(RootClaim::acquire(&other_data, true).is_err());
    reg.finish("x", &live_sync.cancellation);
    assert!(RootClaim::acquire(&other_data, true).is_ok());
    fs::remove_dir_all(base).unwrap();
}
