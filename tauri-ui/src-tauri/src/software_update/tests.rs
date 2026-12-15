use super::*;
use std::path::PathBuf;

fn verify_installer(
    public_key: &str,
    version: &str,
    signature: &str,
    bytes: &[u8],
) -> Result<(), Error> {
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
    update.verify(bytes)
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
    verify_installer(key.trim(), version, signature.trim(), &bytes).unwrap();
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
