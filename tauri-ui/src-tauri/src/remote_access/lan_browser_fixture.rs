// Only compiled into Cargo's test binary; no shipped binary can start this fixture.
use super::*;

#[test]
#[ignore = "driven by scripts/test-remote-lan.cjs"]
fn serve_for_playwright() {
    let root = PathBuf::from(
        std::env::var_os("ONESYNC_LAN_FIXTURE_DIR").expect("launch through test-remote-lan.cjs"),
    );
    assert!(root.is_absolute());
    assert!(
        root.file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("onesync-lan-")
    );
    let data_directory = root.join("data");
    fs::create_dir(&data_directory).unwrap();
    let source = root.join("source");
    let destination = root.join("destination");
    fs::create_dir(&source).unwrap();
    fs::create_dir(&destination).unwrap();
    let profile = serde_json::json!({
        "id": "lan-smoke-profile",
        "name": "LAN Smoke Profile",
        "source": source,
        "destination": destination
    });
    #[cfg(windows)]
    let profile = {
        let mut profile = profile;
        crate::volume_binding::bind(&mut profile, None).unwrap();
        profile
    };
    crate::write_settings_document(&data_directory, &serde_json::json!({"syncs": [profile]}))
        .unwrap();
    let copied_file = destination.join("lan-smoke.txt");
    let contents = b"OneSync LAN smoke fixture.\n";
    fs::write(&copied_file, contents).unwrap();
    let history = HistoryStore::open(
        data_directory.join("history.sqlite"),
        data_directory.join("history.json"),
    )
    .unwrap();
    assert!(
        history
            .insert(&serde_json::json!({
                "eventId": "lan-smoke-copy",
                "time": "2026-11-17T08:00:00Z",
                "syncId": "lan-smoke-profile",
                "syncName": "LAN Smoke Profile",
                "level": "success",
                "operation": "copy",
                "messageKey": "copiedFile",
                "filePath": copied_file,
                "bytes": contents.len(),
                "copied": 1
            }))
            .unwrap()
    );
    drop(history);

    // The authoritative total deliberately differs from the single History row.
    fs::write(
        data_directory.join("sync-stats.json"),
        br#"{"totalFilesSynced":41,"filesSyncedToday":0,"date":"2024-02-29"}"#,
    )
    .unwrap();
    let stats = SyncStatsStore::open(&data_directory, &crate::DashboardStats::default());
    stats.record_sync_result();

    let administrator = "lan-smoke-admin";
    let administrator_password = Uuid::new_v4().to_string();
    AccountStore::new(&data_directory)
        .create_initial_administrator(administrator, &administrator_password)
        .expect("seed isolated administrator");

    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .manage(SyncRunRegistry::default())
        .manage(stats)
        .manage(crate::PortableInstall(true))
        .build(context)
        .expect("create isolated Tauri state without a WebView");
    let app_handle = app.handle().clone();

    tauri::async_runtime::block_on(async {
        let ip = Ipv4Addr::LOCALHOST;
        let listener = TcpListener::bind((ip, 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let host = ip.to_string();
        let ca = load_or_create_local_certificate_authority(&data_directory).unwrap();
        let (leaf, key) = issue_remote_server_certificate(&host, ip.into(), &ca).unwrap();
        let config = RustlsConfig::from_pem(
            format!("{leaf}\n{}", ca.certificate_pem).into_bytes(),
            key.into_bytes(),
        )
        .await
        .unwrap();
        let mut pairing = PairingState::default();
        pairing.rotate_code();
        let pairing_code = pairing.pairing_code.clone().unwrap();
        let state = Arc::new(RemoteServerState {
            host,
            port,
            app_handle,
            data_directory,
            certificate_authority_pem: ca.certificate_pem.clone(),
            auth: Arc::new(Mutex::new(pairing)),
            download_slots: Arc::new(Semaphore::new(3)),
            password_verification_slots: Arc::new(Semaphore::new(
                MAX_CONCURRENT_PASSWORD_VERIFICATIONS,
            )),
            registration_slots: Arc::new(Semaphore::new(MAX_CONCURRENT_REGISTRATIONS)),
        });
        let handle = Handle::new();
        let server_task = tauri::async_runtime::spawn(
            axum_server::from_tcp_rustls(listener, config)
                .unwrap()
                .handle(handle.clone())
                .serve(remote_router(state).into_make_service_with_connect_info::<SocketAddr>()),
        );
        handle
            .listening()
            .await
            .expect("loopback listener is ready");
        let metadata = serde_json::json!({
            "origin": format!("https://{ip}:{port}"),
            "pairingCode": pairing_code,
            "rootCertificate": ca.certificate_pem,
            "administrator": administrator,
            "administratorPassword": administrator_password,
        });
        let ready = root.join("ready.json");
        let pending = root.join("ready.pending");
        fs::write(&pending, serde_json::to_vec(&metadata).unwrap()).unwrap();
        fs::rename(pending, ready).unwrap();

        // A hard upper bound also stops orphaned test runners.
        let deadline = Instant::now() + Duration::from_secs(90);
        while Instant::now() < deadline && !root.join("stop").exists() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        handle.graceful_shutdown(Some(Duration::from_secs(2)));
        server_task.await.unwrap().unwrap();
    });
}
