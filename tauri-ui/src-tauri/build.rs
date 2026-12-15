use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    let release_notes_path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../config/release-notes.json");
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
