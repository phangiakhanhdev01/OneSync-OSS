use super::*;
use futures_util::StreamExt;
use std::path::PathBuf;

#[test]
fn update_cache_replaces_the_previous_package_without_accumulating_files() {
    let cache = tempfile::tempdir().unwrap();
    let path = cache.path().join("setup.bin");
    assert!(read_cached_installer(&path, "1.0.7", 8).is_err());
    write_cached_installer(&path, "1.0.7", b"first").unwrap();
    write_cached_installer(&path, "1.0.8", b"second").unwrap();
    assert_eq!(read_cached_installer(&path, "1.0.8", 8).unwrap(), b"second");
    assert!(read_cached_installer(&path, "1.0.7", 8).is_err());
    assert!(read_cached_installer(&path, "1.0.8", 4).is_err());
    assert_eq!(std::fs::read_dir(cache.path()).unwrap().count(), 1);
}

#[test]
fn only_a_successful_upgrade_or_newer_installed_version_clears_the_cache() {
    let cache = tempfile::tempdir().unwrap();
    let path = cache.path().join("setup.bin");
    write_cached_installer(&path, "1.0.8", b"installer").unwrap();
    discard_installed_cache(&path, &Version::parse("1.0.7").unwrap()).unwrap();
    assert!(
        path.exists(),
        "cancelled or failed install keeps the package"
    );
    discard_installed_cache(&path, &Version::parse("1.0.8").unwrap()).unwrap();
    assert!(
        !path.exists(),
        "completed install cleans the prepared package"
    );
}

fn fixture_update(public_key: &str, version: &str, signature: &str) -> Result<Update, Error> {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".to_owned(),
        serde_json::json!({ "pubkey": public_key, "requireSignedVersion": true }),
    );
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .expect("mock updater app");
    let updater = app
        .updater_builder()
        .pubkey(public_key)
        .endpoints(vec![FEED.parse().unwrap()])?
        .version_comparator(|_, _| true)
        .build()?;
    let update = updater
        .restore_update(serde_json::json!({
            "version": version,
            "platforms": {
                "windows-x86_64": { "url": expected_setup_url(version), "signature": signature }
            }
        }))?
        .expect("update version must be accepted by the test comparator");
    Ok(update)
}

fn verify_installer(
    public_key: &str,
    version: &str,
    signature: &str,
    bytes: &[u8],
) -> Result<(), Error> {
    fixture_update(public_key, version, signature)?.verify(bytes)
}

// Public throwaway "test" fixture from tauri-plugin-updater 2.14.1 (MIT/Apache-2.0).
// Only public verification data is embedded. No release secrets or network are used.
#[tokio::test]
async fn signed_http_response_is_verified_then_atomically_cached() {
    let cache = tempfile::tempdir().unwrap();
    let path = cache.path().join("setup.bin");
    let version = "2.0.0";
    let key = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEE0OUVGNDc0NkZBNkU2RDcKUldUWDVxWnZkUFNlcERHV2cyYno4bjZBclFuQk13Z1FLMWdlVm9zb3JjYkx6Y3VuRCtLSitjWWU=";
    let signature = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUWDVxWnZkUFNlcFBGMnpzanZQL0wvVFF0QkxSbldSdmFxKzRvbUsxVUV1Z3RRcC9VU3JHaUkxdjc2MnNEeTNpZDNhb3I3YlJDOUVUeWVvdDZsTUhIcldvWjVoalVNMVFjPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkxNjQ5MDUxCWZpbGU6cGF5bG9hZAl2ZXJzaW9uOjIuMC4wCkREcTJDTE9FbDVjUW1DMmVKUkhsblpQVlZpT1pzdTFDanBQS1FvZWk0QS9YQmZrRHFHTzBCK1FNcmNySGdFUTVxVjNtbmU3NXRkRldoSnBxVVhoOUFBPT0=";
    let update = fixture_update(key, version, signature).unwrap();
    let response = axum::http::Response::builder()
        .status(200)
        .body(reqwest::Body::from(b"test".to_vec()))
        .unwrap()
        .into();
    cache_installer_response(&update, &path, response, |_| {})
        .await
        .unwrap();
    let stored = read_cached_installer(&path, version, 4).unwrap();
    assert_eq!(stored, b"test");
    update.verify(&stored).unwrap();
    let stale_response = axum::http::Response::builder()
        .status(503)
        .body(reqwest::Body::from("unavailable"))
        .unwrap()
        .into();
    assert!(
        cache_installer_response(&update, &path, stale_response, |_| {})
            .await
            .is_err()
    );
    let bad_signature_response = axum::http::Response::builder()
        .status(200)
        .body(reqwest::Body::from("different fixture"))
        .unwrap()
        .into();
    assert!(
        cache_installer_response(&update, &path, bad_signature_response, |_| {})
            .await
            .is_err()
    );
    assert_eq!(read_cached_installer(&path, version, 4).unwrap(), b"test");
}

#[test]
fn verifies_the_release_setup_artifact() {
    let Some(path) = std::env::var_os("ONESYNC_VERIFY_SIGNED_SETUP_PATH").map(PathBuf::from) else {
        // Ordinary test runs have no signed package.
        return;
    };
    let version = env!("CARGO_PKG_VERSION");
    assert_eq!(
        path.file_name().unwrap().to_str().unwrap(),
        format!("OneSync-{version}-win-x64-setup.exe"),
    );
    let signature = std::fs::read_to_string(path.with_extension("exe.sig")).unwrap();
    let key = std::env::var("ONESYNC_OSS_UPDATER_PUBLIC_KEY").unwrap();
    let mut bytes = std::fs::read(path).unwrap();
    let cache = tempfile::tempdir().unwrap();
    let cached_setup = cache.path().join("setup.bin");
    write_cached_installer(&cached_setup, version, &bytes).unwrap();
    let cached_bytes =
        read_cached_installer(&cached_setup, version, MAX_CACHED_INSTALLER_BYTES).unwrap();
    verify_installer(key.trim(), version, signature.trim(), &cached_bytes).unwrap();
    assert!(verify_installer(key.trim(), "0.0.0", signature.trim(), &bytes).is_err());
    bytes[0] ^= 1;
    assert!(verify_installer(key.trim(), version, signature.trim(), &bytes).is_err());
}

#[test]
fn update_channel_requires_a_public_release_build() {
    assert_eq!(update_mode(None, Some("public-key"), false, false), None);
    assert_eq!(update_mode(Some("setup"), Some(""), false, false), None);
    assert_eq!(update_mode(Some("setup"), Some("key"), true, false), None);
    assert_eq!(
        update_mode(Some("setup"), Some("key"), false, false),
        Some("setup")
    );
    assert_eq!(
        update_mode(Some("setup"), Some("key"), false, true),
        Some("portable")
    );
    assert_eq!(
        update_mode(Some("portable"), Some("key"), false, false),
        Some("portable")
    );
}

#[test]
fn only_the_exact_newer_stable_setup_can_be_offered() {
    let current = semver::Version::parse("1.0.6-beta.2").unwrap();
    let stable = semver::Version::parse("1.0.6").unwrap();
    let beta = semver::Version::parse("1.0.7-beta.1").unwrap();
    assert!(is_newer_stable(&current, &stable));
    assert!(!is_newer_stable(&stable, &stable));
    assert!(!is_newer_stable(&stable, &current));
    assert!(!is_newer_stable(&stable, &beta));
    let url = expected_setup_url("1.0.6");
    assert_eq!(
        url,
        "https://github.com/phangiakhanhdev01/OneSync-OSS/releases/download/v1.0.6/OneSync-1.0.6-win-x64-setup.exe"
    );
}

#[test]
fn update_reservation_and_sync_run_are_mutually_exclusive() {
    let registry = SyncRunRegistry::default();
    let run = registry.begin("profile").unwrap();
    assert!(registry.reserve_update().is_none());
    registry.finish("profile", &run);
    let reservation = registry.reserve_update().unwrap();
    assert!(registry.begin("new-profile").is_err());
    assert!(registry.reserve_update().is_none());
    drop(reservation);
    assert!(registry.begin("new-profile").is_ok());
}

#[test]
fn idle_watchers_do_not_block_updates_but_scanning_and_copying_do() {
    let registry = SyncRunRegistry::default();
    let _run = registry.begin("profile").unwrap();
    let mut progress = registry.progress_for("profile").unwrap();
    for phase in [
        crate::SyncProgressPhase::Scanning,
        crate::SyncProgressPhase::Copying,
    ] {
        progress.phase = phase;
        assert!(registry.update_progress(progress.clone()));
        assert!(registry.reserve_update().is_none());
    }
    progress.phase = crate::SyncProgressPhase::Watching;
    assert!(registry.update_progress(progress));
    assert!(registry.reserve_update().is_some());
}

#[test]
fn a_watcher_cannot_start_new_io_during_installer_handoff() {
    use std::{sync::mpsc, thread};

    let registry = SyncRunRegistry::default();
    let run = registry.begin("profile").unwrap();
    let mut watching = registry.progress_for("profile").unwrap();
    watching.phase = crate::SyncProgressPhase::Watching;
    assert!(registry.update_progress(watching.clone()));
    let reservation = registry.reserve_update().unwrap();
    let worker_registry = registry.clone();
    let (ready_tx, ready_rx) = mpsc::channel();
    let (claimed_tx, claimed_rx) = mpsc::channel();
    let worker = thread::spawn(move || {
        ready_tx.send(()).unwrap();
        claimed_tx
            .send(worker_registry.begin_watch_work("profile", &run))
            .unwrap();
    });

    ready_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert!(claimed_rx.recv_timeout(Duration::from_millis(40)).is_err());
    drop(reservation);
    assert!(claimed_rx.recv_timeout(Duration::from_secs(2)).unwrap());
    worker.join().unwrap();
    // New work was claimed even though the last progress event still says "Watching".
    assert!(registry.reserve_update().is_none());
    assert!(registry.update_progress(watching));
    assert!(registry.reserve_update().is_some());
}

#[test]
fn pausing_a_parked_watcher_does_not_deadlock_installer_handoff() {
    use std::{sync::mpsc, thread};

    let registry = SyncRunRegistry::default();
    let run = registry.begin("profile").unwrap();
    let mut watching = registry.progress_for("profile").unwrap();
    watching.phase = crate::SyncProgressPhase::Watching;
    assert!(registry.update_progress(watching));
    let reservation = registry.reserve_update().unwrap();
    let worker_registry = registry.clone();
    let (result_tx, result_rx) = mpsc::channel();
    let worker = thread::spawn(move || {
        let claimed = worker_registry.begin_watch_work("profile", &run);
        worker_registry.finish("profile", &run);
        result_tx.send(claimed).unwrap();
    });
    let pause_registry = registry.clone();
    let pause = thread::spawn(move || pause_registry.cancel_and_wait("profile"));
    assert!(!result_rx.recv_timeout(Duration::from_secs(2)).unwrap());
    assert!(pause.join().unwrap());
    worker.join().unwrap();
    drop(reservation);
}

#[test]
fn a_real_filesystem_change_waits_for_handoff_then_syncs() {
    use std::{sync::mpsc, thread};

    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("source");
    let target = root.path().join("target");
    fs::create_dir_all(&source).unwrap();
    fs::create_dir_all(&target).unwrap();
    let profile = serde_json::from_value(serde_json::json!({
        "id": "profile",
        "source": source,
        "destination": target
    }))
    .unwrap();
    let registry = SyncRunRegistry::default();
    let worker_registry = registry.clone();
    let token = registry.begin("profile").unwrap();
    let (idle_tx, idle_rx) = mpsc::channel();
    let (claim_tx, claim_rx) = mpsc::channel();
    let directory = root.path().join("app-data");
    fs::create_dir(&directory).unwrap();
    thread::scope(|scope| {
        let watcher = scope.spawn(move || {
            let result = crate::run_profile_with_phases(
                &directory,
                "profile",
                profile,
                token.clone(),
                (
                    |_, _| {},
                    |scan_id, _| {
                        let mut status = worker_registry.progress_for("profile").unwrap();
                        status.phase = crate::SyncProgressPhase::Watching;
                        status.scan_id = scan_id;
                        worker_registry.update_progress(status);
                        let _ = idle_tx.send(());
                    },
                    |_| {},
                    |_| {},
                    || {
                        let _ = claim_tx.send(());
                        worker_registry.begin_watch_work("profile", &token)
                    },
                ),
            );
            worker_registry.finish("profile", &token);
            result
        });
        let outcome = || {
            idle_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            let reservation = registry.reserve_update().unwrap();
            fs::write(source.join("probe.txt"), b"after handoff").unwrap();
            claim_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            assert!(!target.join("probe.txt").exists());
            drop(reservation);
            idle_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            fs::read(target.join("probe.txt"))
        };
        // Stop the real watcher even when assertions fail, so the scoped thread can exit.
        let result = std::panic::catch_unwind(outcome);
        registry.cancel_and_wait("profile");
        watcher.join().unwrap().unwrap();
        assert_eq!(result.unwrap().unwrap(), b"after handoff");
    });
}

#[test]
fn download_progress_is_measured_only_with_a_nonzero_known_total() {
    assert_eq!(download_percent(10, None), None);
    assert_eq!(download_percent(10, Some(0)), None);
    assert_eq!(download_percent(5, Some(12)), Some(41));
    assert_eq!(download_percent(80, Some(40)), Some(100));
    assert_eq!(download_percent(u64::MAX - 1, Some(u64::MAX)), Some(99));
}

#[test]
fn install_progress_matches_the_frontend_channel_contract() {
    assert_eq!(
        serde_json::to_value(InstallProgress::Downloading { percent: 42 }).unwrap(),
        serde_json::json!({"phase": "downloading", "percent": 42})
    );
    assert_eq!(
        serde_json::to_value(InstallProgress::Verifying).unwrap(),
        serde_json::json!({"phase": "verifying"})
    );
    assert_eq!(
        serde_json::to_value(InstallProgress::Installing).unwrap(),
        serde_json::json!({"phase": "installing"})
    );
}

#[tokio::test]
async fn installer_stream_returns_exact_bytes_at_or_below_limit() {
    for (chunks, expected) in [
        (vec![b"ab".as_slice(), b"c".as_slice()], b"abc".as_slice()),
        (vec![b"ab".as_slice(), b"cd".as_slice()], b"abcd".as_slice()),
    ] {
        let chunks = futures_util::stream::iter(chunks.into_iter().map(Ok::<_, io::Error>));
        let bytes = read_installer_stream(chunks, None, 4, |_| {})
            .await
            .unwrap();
        assert_eq!(bytes, expected);
        assert!(bytes.capacity() <= 4);
    }
}

#[tokio::test]
async fn installer_stream_rejects_oversize_length_without_polling_body() {
    let body =
        futures_util::stream::poll_fn(|_| -> std::task::Poll<Option<io::Result<&'static [u8]>>> {
            panic!("an oversized response must not poll the body");
        });

    let error = read_installer_stream(body, Some(5), 4, |_| {})
        .await
        .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::InvalidData);
}

#[tokio::test]
async fn installer_stream_stops_before_consuming_chunks_after_the_limit() {
    for total in [None, Some(4)] {
        let chunks = futures_util::stream::iter([
            Ok::<_, io::Error>(b"abc".as_slice()),
            Ok(b"de".as_slice()),
        ])
        .chain(futures_util::stream::poll_fn(|_| {
            panic!("must stop reading as soon as a chunk exceeds the limit");
        }));
        let mut progress = Vec::new();
        let error = read_installer_stream(chunks, total, 4, |len| progress.push(len))
            .await
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert_eq!(progress, [3], "must not accept or report the excess chunk");
    }
}
