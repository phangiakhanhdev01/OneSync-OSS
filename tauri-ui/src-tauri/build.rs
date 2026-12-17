use std::env;
use std::fs;
use std::path::PathBuf;

fn configure_package_identity(manifest_directory: &std::path::Path) {
    const SETUP_IDENTIFIER: &str = "com.onesync.desktop";
    const PORTABLE_IDENTIFIER: &str = "com.onesync.portable";
    println!("cargo:rerun-if-env-changed=ONESYNC_PACKAGE_MODE");
    let mode = env::var("ONESYNC_PACKAGE_MODE").ok();
    let expected = match mode.as_deref() {
        Some("portable") => PORTABLE_IDENTIFIER,
        Some("setup") | None => SETUP_IDENTIFIER,
        Some(_) => panic!("Unknown OneSync package mode"),
    };
    let base_path = manifest_directory.join("tauri.conf.json");
    println!("cargo:rerun-if-changed={}", base_path.display());
    let base: serde_json::Value = serde_json::from_slice(
        &fs::read(base_path).expect("OneSync's base Tauri configuration must be readable"),
    )
    .expect("OneSync's base Tauri configuration must be valid JSON");
    // The Tauri CLI serializes its --config merge into this environment variable.
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    let merge = env::var("TAURI_CONFIG").ok().map(|value| {
        serde_json::from_str::<serde_json::Value>(&value).expect("Invalid TAURI_CONFIG")
    });
    let identifier = merge
        .as_ref()
        .and_then(|value| value.get("identifier"))
        .or_else(|| base.get("identifier"))
        .and_then(serde_json::Value::as_str);
    assert_eq!(
        identifier,
        Some(expected),
        "OneSync's compiled package mode and Tauri identifier must match; use its package build script"
    );
    println!("cargo:rustc-env=ONESYNC_EXPECTED_IDENTIFIER={expected}");
}

fn main() {
    let manifest_directory = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    configure_package_identity(&manifest_directory);
    let release_notes_path = manifest_directory.join("../../config/release-notes.json");
    println!("cargo:rerun-if-changed={}", release_notes_path.display());
    let contents = fs::read_to_string(&release_notes_path)
        .expect("shared release metadata must be readable during the Tauri build");
    let release_notes: serde_json::Value =
        serde_json::from_str(&contents).expect("shared release metadata must be valid JSON");
    println!(
        "cargo:rustc-env=ONESYNC_RELEASE_NOTES_JSON={}",
        release_notes
    );
    tauri_build::build()
}
