#![cfg(all(windows, target_arch = "x86_64"))]

use app_lib::sync::{
    ComparisonMode, ConflictPolicy, TreeReconcileOptions, reconcile_one_way_file,
    reconcile_one_way_tree_with_activity, reconcile_two_way_file,
    reconcile_two_way_tree_with_activity, snapshot_file,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

fn side_note(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(":FixtureNote");
    name.into()
}

fn options() -> TreeReconcileOptions {
    TreeReconcileOptions {
        include_subfolders: true,
        include_hidden: false,
        max_file_size_bytes: None,
        batch_size: 512,
        max_concurrent_files: 2,
        exclusions: Vec::new(),
        include_patterns: Vec::new(),
        cancellation: None,
    }
}

fn set_modified(path: &Path, modified: SystemTime) {
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified))
        .unwrap();
}

#[test]
fn compare_tagged_and_plain_pairs_without_editing_either_tree() {
    let dir = tempfile::Builder::new()
        .prefix("onesync-v109-readonly-")
        .tempdir()
        .unwrap();
    let source = dir.path().join("source");
    let target = dir.path().join("target");
    fs::create_dir(&source).unwrap();
    fs::create_dir(&target).unwrap();
    let modified = SystemTime::now() - Duration::from_secs(600);
    let mut readonly_fixtures = Vec::new();
    for root in [&source, &target] {
        for name in [
            "plain.txt",
            "tagged.txt",
            "source_note_only.txt",
            "target_note_only.txt",
            "readonly.txt",
        ] {
            let file = root.join(name);
            fs::write(&file, b"already synced data").unwrap();
            if name == "tagged.txt"
                || (name == "source_note_only.txt" && root == &source)
                || (name == "target_note_only.txt" && root == &target)
            {
                fs::write(side_note(&file), b"innocuous fixture metadata").unwrap();
            }
            set_modified(&file, modified);
            if name == "readonly.txt" {
                let original_permissions = fs::metadata(&file).unwrap().permissions();
                let mut permissions = original_permissions.clone();
                permissions.set_readonly(true);
                fs::set_permissions(&file, permissions).unwrap();
                readonly_fixtures.push((file, original_permissions));
            }
        }
    }
    for (mode, two_way) in [
        (ComparisonMode::Fast, false),
        (ComparisonMode::Content, false),
        (ComparisonMode::Content, true),
    ] {
        let mut events = Vec::new();
        let result = if two_way {
            reconcile_two_way_tree_with_activity(
                &source,
                &target,
                mode,
                ConflictPolicy::KeepBoth,
                options(),
                |activity| events.push(activity),
            )
        } else {
            reconcile_one_way_tree_with_activity(&source, &target, mode, options(), |activity| {
                events.push(activity)
            })
        }
        .unwrap();
        let directions = if two_way { 2 } else { 1 };
        assert_eq!(result.copied, 0);
        assert_eq!(result.timestamp_updated, 0);
        assert_eq!(result.unchanged, 2 * directions);
        assert_eq!(result.errors, 0);
        assert_eq!(result.skipped, 3 * directions);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].message_key, "syncStreamMetadataWarning");
        assert!(events[0].detail.is_empty());
        assert!(events[0].file_path.as_os_str().is_empty());
    }
    for root in [&source, &target] {
        for name in [
            "plain.txt",
            "tagged.txt",
            "source_note_only.txt",
            "target_note_only.txt",
            "readonly.txt",
        ] {
            let path = root.join(name);
            assert_eq!(fs::read(&path).unwrap(), b"already synced data");
            assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), modified);
        }
        assert_eq!(
            fs::read(side_note(&root.join("tagged.txt"))).unwrap(),
            b"innocuous fixture metadata"
        );
    }
    for (file, permissions) in readonly_fixtures {
        fs::set_permissions(file, permissions).unwrap();
    }
    assert_eq!(
        fs::read(side_note(&source.join("source_note_only.txt"))).unwrap(),
        b"innocuous fixture metadata"
    );
    assert!(!side_note(&target.join("source_note_only.txt")).exists());
    assert!(!side_note(&source.join("target_note_only.txt")).exists());
    assert_eq!(
        fs::read(side_note(&target.join("target_note_only.txt"))).unwrap(),
        b"innocuous fixture metadata"
    );
}

#[test]
fn stream_validation_still_blocks_creating_updating_and_retiming_files() {
    let dir = tempfile::tempdir().unwrap();
    let source_root = dir.path().join("src");
    let target_root = dir.path().join("dst");
    fs::create_dir(&source_root).unwrap();
    fs::create_dir(&target_root).unwrap();
    let source = source_root.join("report.txt");
    let destination = target_root.join("report.txt");
    fs::write(&source, b"newer data").unwrap();
    fs::write(side_note(&source), b"source note").unwrap();
    let older = SystemTime::now() - Duration::from_secs(120);
    let newer = older + Duration::from_secs(30);
    set_modified(&source, newer);
    assert_eq!(
        snapshot_file(&source).unwrap_err().kind(),
        std::io::ErrorKind::Unsupported
    );

    let error = reconcile_one_way_file(
        &source,
        &target_root,
        "not_created/report.txt",
        ComparisonMode::Fast,
    )
    .unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::Unsupported);
    assert!(!target_root.join("not_created").exists());

    fs::write(&destination, b"older data").unwrap();
    set_modified(&destination, older);
    let error =
        reconcile_one_way_file(&source, &target_root, "report.txt", ComparisonMode::Content)
            .unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::Unsupported);
    assert_eq!(fs::read(&destination).unwrap(), b"older data");
    let error = reconcile_two_way_file(
        &source,
        &target_root,
        "report.txt",
        ComparisonMode::Content,
        ConflictPolicy::KeepBoth,
    )
    .unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::Unsupported);
    assert_eq!(fs::read_dir(&target_root).unwrap().count(), 1);

    fs::write(&destination, b"newer data").unwrap();
    set_modified(&destination, older);
    let error =
        reconcile_one_way_file(&source, &target_root, "report.txt", ComparisonMode::Content)
            .unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::Unsupported);
    assert_eq!(
        fs::metadata(&destination).unwrap().modified().unwrap(),
        older
    );
    assert_eq!(fs::read(side_note(&source)).unwrap(), b"source note");
    assert!(!side_note(&destination).exists());
}
