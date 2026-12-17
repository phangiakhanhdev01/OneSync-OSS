use std::fs;
use std::path::PathBuf;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(windows)]
struct AccessDeniedAcl(PathBuf);

#[cfg(windows)]
impl Drop for AccessDeniedAcl {
    fn drop(&mut self) {
        let _ = std::process::Command::new("icacls.exe")
            .arg(&self.0)
            .args(["/remove:d", "*S-1-1-0"])
            .output();
    }
}

use app_lib::sync::{
    ComparisonMode, ConflictPolicy, OneWayOutcome, TreeReconcileOptions, TwoWayNewestOutcome,
    TwoWayOutcome, hash_file, reconcile_one_way_file, reconcile_one_way_tree,
    reconcile_one_way_tree_with_activity, reconcile_one_way_tree_with_activity_and_progress,
    reconcile_two_way_file, reconcile_two_way_newest_file, reconcile_two_way_tree,
    reconcile_two_way_tree_with_activity, reconcile_two_way_tree_with_activity_and_progress,
};

struct Fixture {
    root: PathBuf,
    destination_root: PathBuf,
    source_root: PathBuf,
    source: PathBuf,
    destination: PathBuf,
}

static FIXTURE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = unique_fixture_root(std::process::id(), nonce);
        let source_root = root.join("source");
        let destination_root = root.join("destination");
        fs::create_dir_all(source_root.join("nested")).unwrap();
        fs::create_dir_all(destination_root.join("nested")).unwrap();
        Self {
            source: source_root.join("nested/report.txt"),
            destination: destination_root.join("nested/report.txt"),
            root,
            destination_root,
            source_root,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn set_modified(path: &PathBuf, modified: SystemTime) {
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified))
        .unwrap();
}

fn unique_fixture_root(process_id: u32, nonce: u128) -> PathBuf {
    let sequence = FIXTURE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!("onesync-reconcile-{process_id}-{nonce}-{sequence}"))
}

#[test]
fn fixture_roots_are_unique_when_clock_values_match() {
    assert_ne!(unique_fixture_root(42, 7), unique_fixture_root(42, 7));
}

#[test]
fn one_way_copies_a_missing_destination() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source revision").unwrap();

    let outcome = reconcile_one_way_file(
        &fixture.source,
        &fixture.destination_root,
        "nested/report.txt",
        ComparisonMode::Fast,
    )
    .unwrap();

    assert_eq!(outcome, OneWayOutcome::Copied);
    assert_eq!(fs::read(&fixture.destination).unwrap(), b"source revision");
}

#[test]
fn one_way_content_mode_copies_divergent_files() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source version").unwrap();
    fs::write(&fixture.destination, b"target version").unwrap();
    let older = SystemTime::now() - Duration::from_secs(3);
    set_modified(&fixture.source, older);
    set_modified(&fixture.destination, SystemTime::now());

    let outcome = reconcile_one_way_file(
        &fixture.source,
        &fixture.destination_root,
        "nested/report.txt",
        ComparisonMode::Content,
    )
    .unwrap();

    assert_eq!(outcome, OneWayOutcome::Copied);
    assert_eq!(fs::read(&fixture.destination).unwrap(), b"source version");
}

#[test]
fn one_way_content_mode_aligns_timestamps_when_contents_match() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"same content").unwrap();
    fs::write(&fixture.destination, b"same content").unwrap();
    let source_time = SystemTime::now() - Duration::from_secs(86_400);
    set_modified(&fixture.source, source_time);
    set_modified(&fixture.destination, SystemTime::now());

    let outcome = reconcile_one_way_file(
        &fixture.source,
        &fixture.destination_root,
        "nested/report.txt",
        ComparisonMode::Content,
    )
    .unwrap();

    assert_eq!(outcome, OneWayOutcome::TimestampUpdated);
    assert_eq!(
        fs::metadata(&fixture.destination)
            .unwrap()
            .modified()
            .unwrap(),
        source_time,
    );
}

#[test]
fn missing_source_does_not_delete_destination() {
    let fixture = Fixture::new();
    fs::write(&fixture.destination, b"preserved target").unwrap();

    let outcome = reconcile_one_way_file(
        &fixture.source,
        &fixture.destination_root,
        "nested/report.txt",
        ComparisonMode::Fast,
    )
    .unwrap();

    assert_eq!(outcome, OneWayOutcome::SourceMissing);
    assert_eq!(fs::read(&fixture.destination).unwrap(), b"preserved target");
}

#[test]
fn one_way_tree_copies_nested_files_without_deleting_destination_only_files() {
    let fixture = Fixture::new();
    fs::create_dir_all(fixture.source_root.join("empty")).unwrap();
    fs::write(&fixture.source, b"nested source").unwrap();
    fs::write(fixture.source_root.join("root.txt"), b"root source").unwrap();
    fs::write(
        fixture.destination_root.join("destination-only.txt"),
        b"keep me",
    )
    .unwrap();

    let summary = reconcile_one_way_tree(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
    )
    .unwrap();

    assert_eq!(summary.scanned, 2);
    assert_eq!(summary.copied, 2);
    assert_eq!(fs::read(&fixture.destination).unwrap(), b"nested source");
    assert_eq!(
        fs::read(fixture.destination_root.join("root.txt")).unwrap(),
        b"root source"
    );
    assert_eq!(
        fs::read(fixture.destination_root.join("destination-only.txt")).unwrap(),
        b"keep me"
    );
    assert!(!fixture.destination_root.join("empty").exists());
}

#[cfg(windows)]
#[test]
fn one_way_tree_reports_a_locked_file_and_continues_remaining_files() {
    use std::os::windows::fs::OpenOptionsExt;

    let fixture = Fixture::new();
    let locked_source = fixture.source_root.join("locked.bin");
    let available_source = fixture.source_root.join("available.bin");
    fs::write(&locked_source, b"locked source").unwrap();
    fs::write(&available_source, b"available source").unwrap();
    let locked_handle = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&locked_source)
        .unwrap();

    let summary = reconcile_one_way_tree(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
    )
    .unwrap();
    drop(locked_handle);

    assert_eq!(summary.scanned, 2);
    assert_eq!(summary.errors, 1);
    assert_eq!(summary.copied, 1);
    assert!(!fixture.destination_root.join("locked.bin").exists());
    assert_eq!(
        fs::read(fixture.destination_root.join("available.bin")).unwrap(),
        b"available source"
    );
}

#[cfg(windows)]
#[test]
fn one_way_tree_records_an_access_denied_directory_and_continues() {
    use std::io::ErrorKind;

    let fixture = Fixture::new();
    let denied_directory = fixture.source_root.join("denied");
    let denied_file = denied_directory.join("secret.txt");
    let readable_file = fixture.source_root.join("readable.txt");
    fs::create_dir_all(&denied_directory).unwrap();
    fs::write(&denied_file, b"unreadable fixture").unwrap();
    fs::write(&readable_file, b"readable fixture").unwrap();
    let _restore_acl = AccessDeniedAcl(denied_directory.clone());

    let deny_result = std::process::Command::new("icacls.exe")
        .arg(&denied_directory)
        .args(["/deny", "*S-1-1-0:(OI)(CI)(RX)"])
        .output()
        .unwrap();
    assert!(
        deny_result.status.success(),
        "icacls could not deny the isolated fixture: {}",
        String::from_utf8_lossy(&deny_result.stdout)
    );
    assert_eq!(
        fs::read(&denied_file).unwrap_err().kind(),
        ErrorKind::PermissionDenied
    );

    let mut activities = Vec::new();
    let summary = reconcile_one_way_tree_with_activity(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
        |activity| activities.push(activity),
    )
    .unwrap();

    assert_eq!(summary.errors, 1);
    assert_eq!(summary.copied, 1);
    assert!(activities.iter().any(|activity| {
        activity.error_code == Some("sync_failed")
            && activity.file_path == denied_directory
            && activity.message_key == "syncFolderFailed"
    }));
    assert_eq!(
        fs::read(fixture.destination_root.join("readable.txt")).unwrap(),
        b"readable fixture"
    );
    assert!(!fixture.destination_root.join("denied/secret.txt").exists());
}

#[test]
fn one_way_tree_parallel_batches_copy_all_file_bytes() {
    let fixture = Fixture::new();
    for index in 0..128 {
        let content = format!("parallel-copy-{index:03}");
        fs::write(
            fixture.source_root.join(format!("parallel-{index:03}.bin")),
            content,
        )
        .unwrap();
    }

    let mut activities = Vec::new();
    let mut progress = Vec::new();
    let summary = reconcile_one_way_tree_with_activity_and_progress(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 64,
            max_concurrent_files: 8,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
        |activity| activities.push(activity),
        |update| progress.push(update),
    )
    .unwrap();

    assert_eq!(summary.scanned, 128);
    assert_eq!(summary.copied, 128);
    assert_eq!(activities.len(), 128);
    assert_eq!(progress.len(), 128);
    assert!(
        progress
            .windows(2)
            .all(|pair| { pair[1].scanned >= pair[0].scanned && pair[1].copied >= pair[0].copied })
    );
    for index in 0..128 {
        let name = format!("parallel-{index:03}.bin");
        assert_eq!(
            fs::read(fixture.destination_root.join(&name)).unwrap(),
            format!("parallel-copy-{index:03}").as_bytes(),
        );
    }
}

#[test]
fn one_way_tree_emits_activity_only_for_a_completed_file_copy() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"nested source").unwrap();
    let mut activities = Vec::new();

    let summary = reconcile_one_way_tree_with_activity(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
        |activity| activities.push(activity),
    )
    .unwrap();

    assert_eq!(summary.copied, 1);
    assert_eq!(activities.len(), 1);
    assert_eq!(activities[0].message_key, "copiedFile");
    assert_eq!(
        activities[0].detail,
        PathBuf::from("nested").join("report.txt").to_string_lossy()
    );
    assert_eq!(activities[0].file_path, fixture.destination);
    assert_eq!(activities[0].bytes, 13);
}

#[test]
fn one_way_tree_emits_monotonic_progress_for_each_scanned_file() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"nested source").unwrap();
    fs::write(fixture.source_root.join("root.txt"), b"root source").unwrap();
    fs::write(fixture.source_root.join("second.txt"), b"second source").unwrap();
    let mut progress = Vec::new();

    let summary = reconcile_one_way_tree_with_activity_and_progress(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
        |_| {},
        |update| progress.push(update),
    )
    .unwrap();

    assert_eq!(summary.scanned, 3);
    assert_eq!(summary.copied, 3);
    assert_eq!(progress.len(), 3);
    assert!(
        progress
            .windows(2)
            .all(|pair| { pair[1].scanned >= pair[0].scanned && pair[1].copied >= pair[0].copied })
    );
    assert_eq!(progress.last(), Some(&summary));
}

#[test]
fn two_way_tree_emits_monotonic_progress_across_both_roots() {
    let fixture = Fixture::new();
    fs::write(fixture.source_root.join("source.txt"), b"from source").unwrap();
    fs::write(
        fixture.destination_root.join("destination.txt"),
        b"from destination",
    )
    .unwrap();
    let mut progress = Vec::new();

    let summary = reconcile_two_way_tree_with_activity_and_progress(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        ConflictPolicy::Newest,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
        |_| {},
        |update| progress.push(update),
    )
    .unwrap();

    assert!(summary.scanned >= 2);
    assert_eq!(summary.copied, 2);
    assert!(
        progress
            .windows(2)
            .all(|pair| { pair[1].scanned >= pair[0].scanned && pair[1].copied >= pair[0].copied })
    );
    assert_eq!(progress.last(), Some(&summary));
}

#[test]
fn limits_protect_either_two_way_peer_before_overwrite_or_conflict() {
    for policy in [ConflictPolicy::Newest, ConflictPolicy::KeepBoth] {
        for reverse in [false, true] {
            let f = Fixture::new();
            let (small, large) = if reverse {
                (&f.destination, &f.source)
            } else {
                (&f.source, &f.destination)
            };
            fs::write(large, b"large payload").unwrap();
            fs::write(small, b"new").unwrap();
            set_modified(large, SystemTime::now() - Duration::from_secs(60));
            let summary = reconcile_two_way_tree(
                &f.source_root,
                &f.destination_root,
                ComparisonMode::Fast,
                policy,
                limited_options(),
            )
            .unwrap();
            assert_eq!(fs::read(large).unwrap(), b"large payload");
            assert_eq!(fs::read(small).unwrap(), b"new");
            assert_eq!(summary.copied, 0);
            assert_eq!(summary.errors, 0);
            assert_eq!(summary.oversized, 1);
        }
    }
}

fn limited_options() -> TreeReconcileOptions {
    TreeReconcileOptions {
        include_subfolders: true,
        include_hidden: false,
        max_file_size_bytes: Some(8),
        batch_size: 512,
        max_concurrent_files: 1,
        exclusions: vec![],
        include_patterns: vec![],
        cancellation: None,
    }
}

#[test]
fn limits_are_rechecked_when_a_queued_source_grows() {
    let f = Fixture::new();
    for name in ["a", "b"] {
        fs::write(f.source_root.join(name), b"tiny").unwrap();
    }
    let summary = reconcile_one_way_tree_with_activity(
        &f.source_root,
        &f.destination_root,
        ComparisonMode::Fast,
        limited_options(),
        |event| {
            let queued = if event.detail == "a" { "b" } else { "a" };
            fs::write(f.source_root.join(queued), b"over the limit").unwrap();
        },
    )
    .unwrap();
    assert_eq!(summary.copied, 1);
    assert_eq!(summary.oversized, 1);
}

#[test]
fn include_patterns_must_match_the_file_not_only_a_directory() {
    let f = Fixture::new();
    let dir = f.source_root.join("archive.jpg");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("notes.pdf"), b"private").unwrap();
    fs::write(dir.join("photo.JPG"), b"picture").unwrap();
    let mut options = limited_options();
    options.include_patterns = vec!["*.jpg".into()];
    reconcile_one_way_tree(
        &f.source_root,
        &f.destination_root,
        ComparisonMode::Fast,
        options,
    )
    .unwrap();
    assert!(!f.destination_root.join("archive.jpg/notes.pdf").exists());
    assert_eq!(
        fs::read(f.destination_root.join("archive.jpg/photo.JPG")).unwrap(),
        b"picture"
    );
}

#[test]
fn a_file_in_place_of_a_destination_root_is_not_a_healthy_pass() {
    let fixture = Fixture::new();
    fs::write(&fixture.destination, b"unrelated").unwrap();
    let error = reconcile_one_way_tree(
        &fixture.source_root,
        &fixture.destination,
        ComparisonMode::Fast,
        limited_options(),
    )
    .unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::NotADirectory);
    assert_eq!(fs::read(&fixture.destination).unwrap(), b"unrelated");
}

#[test]
fn one_way_tree_honors_depth_hidden_and_file_size_options() {
    let fixture = Fixture::new();
    fs::create_dir_all(fixture.source_root.join(".hidden")).unwrap();
    fs::create_dir_all(fixture.source_root.join("nested")).unwrap();
    fs::write(fixture.source_root.join("small.txt"), b"tiny").unwrap();
    fs::write(fixture.source_root.join("large.txt"), b"too large").unwrap();
    fs::write(fixture.source_root.join("nested/deep.txt"), b"deep").unwrap();
    fs::write(fixture.source_root.join(".hidden/secret.txt"), b"secret").unwrap();

    let summary = reconcile_one_way_tree(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        TreeReconcileOptions {
            include_subfolders: false,
            include_hidden: false,
            max_file_size_bytes: Some(8),
            batch_size: 2,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
    )
    .unwrap();

    assert_eq!(summary.scanned, 1);
    assert_eq!(summary.total, 1);
    assert_eq!(summary.entries_scanned, 4);
    assert_eq!(summary.copied, 1);
    assert_eq!(summary.filtered, 2);
    assert_eq!(summary.oversized, 1);
    assert_eq!(summary.errors, 0);
    assert_eq!(
        fs::read(fixture.destination_root.join("small.txt")).unwrap(),
        b"tiny"
    );
    assert!(!fixture.destination_root.join("large.txt").exists());
    assert!(!fixture.destination_root.join("nested/deep.txt").exists());
    assert!(!fixture.destination_root.join(".hidden/secret.txt").exists());
}

#[cfg(windows)]
#[test]
fn one_way_tree_honors_windows_hidden_attributes_on_files_and_directories() {
    let fixture = Fixture::new();
    let hidden_file = fixture.source_root.join("secret.txt");
    let hidden_folder = fixture.source_root.join("private");
    fs::write(&hidden_file, b"hidden file").unwrap();
    fs::create_dir(&hidden_folder).unwrap();
    fs::write(hidden_folder.join("nested.txt"), b"hidden folder").unwrap();
    fs::write(fixture.source_root.join("visible.txt"), b"visible file").unwrap();
    fs::write(fixture.source_root.join(".dotfile"), b"dotfile").unwrap();

    for path in [&hidden_file, &hidden_folder] {
        let output = std::process::Command::new("attrib.exe")
            .arg("+h")
            .arg(path)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "could not hide {}: {} {}",
            path.display(),
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        use std::os::windows::fs::MetadataExt;
        assert_ne!(fs::metadata(path).unwrap().file_attributes() & 0x2, 0);
    }

    for include_hidden in [false, true] {
        let destination_root = fixture.root.join(if include_hidden {
            "including-hidden"
        } else {
            "excluding-hidden"
        });
        fs::create_dir(&destination_root).unwrap();
        let summary = reconcile_one_way_tree(
            &fixture.source_root,
            &destination_root,
            ComparisonMode::Fast,
            TreeReconcileOptions {
                include_subfolders: true,
                include_hidden,
                max_file_size_bytes: None,
                batch_size: 2,
                max_concurrent_files: 1,
                exclusions: Vec::new(),
                include_patterns: Vec::new(),
                cancellation: None,
            },
        )
        .unwrap();

        for path in ["secret.txt", "private", "private/nested.txt", ".dotfile"] {
            assert_eq!(
                destination_root.join(path).exists(),
                include_hidden,
                "unexpected result for {path} with include_hidden={include_hidden}"
            );
        }
        assert_eq!(
            fs::read(destination_root.join("visible.txt")).unwrap(),
            b"visible file"
        );
        assert_eq!(summary.filtered, if include_hidden { 0 } else { 3 });
        assert_eq!(summary.errors, 0);
    }
}

#[test]
fn cancelled_tree_run_reports_cancelled_without_copying_files() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"not copied after stop").unwrap();
    let cancelled = Arc::new(AtomicBool::new(true));

    let summary = reconcile_one_way_tree(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: Some(Arc::clone(&cancelled)),
        },
    )
    .unwrap();

    assert!(summary.cancelled);
    assert_eq!(summary.scanned, 0);
    assert!(!fixture.destination.exists());
    assert!(cancelled.load(Ordering::SeqCst));
}

#[test]
fn one_way_tree_honors_exclusion_and_include_patterns_recursively() {
    let fixture = Fixture::new();
    fs::create_dir_all(fixture.source_root.join("nested")).unwrap();
    fs::create_dir_all(fixture.source_root.join("cache")).unwrap();
    fs::write(fixture.source_root.join("keep.txt"), b"keep").unwrap();
    fs::write(fixture.source_root.join("skip.tmp"), b"skip").unwrap();
    fs::write(fixture.source_root.join("notes.md"), b"not included").unwrap();
    fs::write(fixture.source_root.join("nested/deep.txt"), b"nested keep").unwrap();
    fs::write(
        fixture.source_root.join("cache/ignored.txt"),
        b"excluded folder",
    )
    .unwrap();
    fs::write(
        fixture
            .source_root
            .join(".onesync-recovery-a33fd5dc-1acd-4b2d-8081-faffc123c79a-saved.txt"),
        b"internal",
    )
    .unwrap();

    let summary = reconcile_one_way_tree(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: true,
            max_file_size_bytes: None,
            batch_size: 2,
            max_concurrent_files: 1,
            exclusions: vec!["*.tmp".to_string(), "cache".to_string()],
            include_patterns: vec!["*.txt".to_string()],
            cancellation: None,
        },
    )
    .unwrap();

    assert_eq!(summary.scanned, 2);
    assert_eq!(summary.copied, 2);
    assert_eq!(
        fs::read(fixture.destination_root.join("keep.txt")).unwrap(),
        b"keep"
    );
    assert_eq!(
        fs::read(fixture.destination_root.join("nested/deep.txt")).unwrap(),
        b"nested keep"
    );
    assert!(!fixture.destination_root.join("skip.tmp").exists());
    assert!(!fixture.destination_root.join("notes.md").exists());
    assert!(!fixture.destination_root.join("cache/ignored.txt").exists());
    assert!(
        !fixture
            .destination_root
            .join(".onesync-recovery-a33fd5dc-1acd-4b2d-8081-faffc123c79a-saved.txt")
            .exists()
    );
}

#[test]
fn two_way_tree_reconciles_both_directions_and_keeps_the_newer_conflict() {
    let fixture = Fixture::new();
    fs::write(fixture.source_root.join("source-only.txt"), b"from source").unwrap();
    fs::write(
        fixture.destination_root.join("destination-only.txt"),
        b"from destination",
    )
    .unwrap();
    let source_conflict = fixture.source_root.join("conflict.txt");
    let destination_conflict = fixture.destination_root.join("conflict.txt");
    let source_newer_destination = fixture.source_root.join("destination-newer.txt");
    let destination_newer_source = fixture.destination_root.join("destination-newer.txt");
    fs::write(&source_conflict, b"new source").unwrap();
    fs::write(&destination_conflict, b"old destination").unwrap();
    set_modified(&source_conflict, SystemTime::now());
    set_modified(
        &destination_conflict,
        SystemTime::now() - Duration::from_secs(10),
    );
    fs::write(&source_newer_destination, b"old source").unwrap();
    fs::write(&destination_newer_source, b"new destination").unwrap();
    set_modified(
        &source_newer_destination,
        SystemTime::now() - Duration::from_secs(10),
    );
    set_modified(&destination_newer_source, SystemTime::now());

    let summary = reconcile_two_way_tree(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        ConflictPolicy::Newest,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 2,
            max_concurrent_files: 2,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
    )
    .unwrap();

    assert_eq!(
        fs::read(fixture.destination_root.join("source-only.txt")).unwrap(),
        b"from source"
    );
    assert_eq!(
        fs::read(fixture.source_root.join("destination-only.txt")).unwrap(),
        b"from destination"
    );
    assert_eq!(fs::read(&destination_conflict).unwrap(), b"new source");
    assert_eq!(fs::read(&source_conflict).unwrap(), b"new source");
    assert_eq!(
        fs::read(&source_newer_destination).unwrap(),
        b"new destination"
    );
    assert_eq!(summary.copied, 4);
}

#[test]
fn two_way_tree_keep_both_preserves_both_versions_on_both_roots() {
    let fixture = Fixture::new();
    let source_file = fixture.source_root.join("report.txt");
    let destination_file = fixture.destination_root.join("report.txt");
    fs::write(&source_file, b"source version").unwrap();
    fs::write(&destination_file, b"destination version").unwrap();
    let timestamp = SystemTime::now() - Duration::from_secs(30);
    set_modified(&source_file, timestamp);
    set_modified(&destination_file, timestamp);
    let source_hash = hex_digest(hash_file(&source_file).unwrap());
    let destination_hash = hex_digest(hash_file(&destination_file).unwrap());

    reconcile_two_way_tree(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        ConflictPolicy::KeepBoth,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 4,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
    )
    .unwrap();

    assert_eq!(fs::read(&source_file).unwrap(), b"source version");
    assert_eq!(fs::read(&destination_file).unwrap(), b"destination version");
    assert_eq!(
        fs::read(
            fixture
                .destination_root
                .join(format!("report.conflict-{source_hash}.txt"))
        )
        .unwrap(),
        b"source version"
    );
    assert_eq!(
        fs::read(
            fixture
                .source_root
                .join(format!("report.conflict-{destination_hash}.txt"))
        )
        .unwrap(),
        b"destination version"
    );
}

#[test]
fn two_way_newest_copies_a_newer_source() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source version").unwrap();
    fs::write(&fixture.destination, b"target version").unwrap();
    set_modified(&fixture.source, SystemTime::now() + Duration::from_secs(5));
    set_modified(
        &fixture.destination,
        SystemTime::now() - Duration::from_secs(5),
    );

    let outcome = reconcile_two_way_newest_file(
        &fixture.source,
        &fixture.destination_root,
        "nested/report.txt",
        ComparisonMode::Fast,
    )
    .unwrap();

    assert_eq!(outcome, TwoWayNewestOutcome::Copied);
    assert_eq!(fs::read(&fixture.destination).unwrap(), b"source version");
}

#[test]
fn two_way_newest_keeps_a_newer_destination() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source version").unwrap();
    fs::write(&fixture.destination, b"target version").unwrap();
    set_modified(&fixture.source, SystemTime::now() - Duration::from_secs(5));
    set_modified(
        &fixture.destination,
        SystemTime::now() + Duration::from_secs(5),
    );

    let outcome = reconcile_two_way_newest_file(
        &fixture.source,
        &fixture.destination_root,
        "nested/report.txt",
        ComparisonMode::Fast,
    )
    .unwrap();

    assert_eq!(outcome, TwoWayNewestOutcome::DestinationNewer);
    assert_eq!(fs::read(&fixture.source).unwrap(), b"source version");
    assert_eq!(fs::read(&fixture.destination).unwrap(), b"target version");
}

#[test]
fn two_way_newest_keeps_both_files_when_divergent_timestamps_match() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source version").unwrap();
    fs::write(&fixture.destination, b"target version").unwrap();
    let timestamp = SystemTime::now() - Duration::from_secs(10);
    set_modified(&fixture.source, timestamp);
    set_modified(&fixture.destination, timestamp);

    let outcome = reconcile_two_way_newest_file(
        &fixture.source,
        &fixture.destination_root,
        "nested/report.txt",
        ComparisonMode::Content,
    )
    .unwrap();

    assert_eq!(outcome, TwoWayNewestOutcome::EqualTimestampConflict);
    assert_eq!(fs::read(&fixture.source).unwrap(), b"source version");
    assert_eq!(fs::read(&fixture.destination).unwrap(), b"target version");
}

fn hex_digest(digest: [u8; 32]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[test]
fn keep_both_preserves_divergent_source_with_a_hash_name() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source version").unwrap();
    fs::write(&fixture.destination, b"target version").unwrap();
    let timestamp = SystemTime::now() - Duration::from_secs(10);
    set_modified(&fixture.source, timestamp);
    set_modified(&fixture.destination, timestamp);
    let source_hash = hex_digest(hash_file(&fixture.source).unwrap());

    let outcome = reconcile_two_way_file(
        &fixture.source,
        &fixture.destination_root,
        "nested/report.txt",
        ComparisonMode::Fast,
        ConflictPolicy::KeepBoth,
    )
    .unwrap();

    assert_eq!(outcome, TwoWayOutcome::ConflictPreserved);
    assert_eq!(fs::read(&fixture.source).unwrap(), b"source version");
    assert_eq!(fs::read(&fixture.destination).unwrap(), b"target version");
    assert_eq!(
        fs::read(
            fixture
                .destination_root
                .join(format!("nested/report.conflict-{source_hash}.txt")),
        )
        .unwrap(),
        b"source version",
    );
}

#[test]
fn two_way_keep_both_emits_the_actual_conflict_copy_paths() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source version").unwrap();
    fs::write(&fixture.destination, b"target version").unwrap();
    let timestamp = SystemTime::now() - Duration::from_secs(10);
    set_modified(&fixture.source, timestamp);
    set_modified(&fixture.destination, timestamp);
    let mut activities = Vec::new();

    let summary = reconcile_two_way_tree_with_activity(
        &fixture.source_root,
        &fixture.destination_root,
        ComparisonMode::Fast,
        ConflictPolicy::KeepBoth,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 1,
            max_concurrent_files: 1,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
        |activity| activities.push(activity),
    )
    .unwrap();

    assert_eq!(summary.copied, 3);
    assert_eq!(activities.len(), 3);
    assert_eq!(
        activities
            .iter()
            .filter(|activity| activity.message_key == "savedConflict")
            .count(),
        2
    );
    assert!(activities.iter().all(|activity| {
        activity
            .file_path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .contains(".conflict-")
            && activity.file_path.is_file()
    }));
}

#[test]
fn keep_both_uses_a_suffix_when_the_hash_name_is_user_owned() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source version").unwrap();
    fs::write(&fixture.destination, b"target version").unwrap();
    let timestamp = SystemTime::now() - Duration::from_secs(10);
    set_modified(&fixture.source, timestamp);
    set_modified(&fixture.destination, timestamp);
    let source_hash = hex_digest(hash_file(&fixture.source).unwrap());
    let occupied = fixture
        .destination_root
        .join(format!("nested/report.conflict-{source_hash}.txt"));
    fs::write(&occupied, b"user-owned data").unwrap();

    let outcome = reconcile_two_way_file(
        &fixture.source,
        &fixture.destination_root,
        "nested/report.txt",
        ComparisonMode::Content,
        ConflictPolicy::KeepBoth,
    )
    .unwrap();

    assert_eq!(outcome, TwoWayOutcome::ConflictPreserved);
    assert_eq!(fs::read(occupied).unwrap(), b"user-owned data");
    assert_eq!(
        fs::read(
            fixture
                .destination_root
                .join(format!("nested/report.conflict-{source_hash}-1.txt")),
        )
        .unwrap(),
        b"source version",
    );
}

#[test]
fn keep_both_truncates_long_extensions_to_fit_a_valid_filename() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source version").unwrap();
    let extension = "x".repeat(220);
    let relative = format!("nested/report.{extension}");
    let destination = fixture.destination_root.join(&relative);
    fs::write(&destination, b"target version").unwrap();
    let timestamp = SystemTime::now() - Duration::from_secs(10);
    set_modified(&fixture.source, timestamp);
    set_modified(&destination, timestamp);
    let source_hash = hex_digest(hash_file(&fixture.source).unwrap());

    let outcome = reconcile_two_way_file(
        &fixture.source,
        &fixture.destination_root,
        &relative,
        ComparisonMode::Fast,
        ConflictPolicy::KeepBoth,
    )
    .unwrap();

    assert_eq!(outcome, TwoWayOutcome::ConflictPreserved);
    assert_eq!(
        fs::read(fixture.destination_root.join(format!(
            "nested/report.conflict-{source_hash}.{}",
            "x".repeat(63)
        )),)
        .unwrap(),
        b"source version",
    );
}

#[cfg(windows)]
#[test]
fn preservation_source_catalog_stream_is_not_silently_dropped() {
    let f = Fixture::new();
    fs::write(&f.source, b"image content").unwrap();
    let catalog = f.source.with_file_name("report.txt:catalog");
    fs::write(&catalog, b"photo 12").unwrap();
    let result = reconcile_one_way_file(
        &f.source,
        &f.destination_root,
        "nested/report.txt",
        ComparisonMode::Fast,
    );
    assert_eq!(result.unwrap_err().kind(), std::io::ErrorKind::Unsupported);
    assert!(!f.destination.exists());
    assert_eq!(fs::read(catalog).unwrap(), b"photo 12");
}

#[cfg(windows)]
#[test]
fn preservation_existing_peer_catalog_stream_is_not_replaced() {
    let f = Fixture::new();
    fs::write(&f.source, b"new image content").unwrap();
    fs::write(&f.destination, b"previous image").unwrap();
    let catalog = f.destination.with_file_name("report.txt:catalog");
    fs::write(&catalog, b"photo 12").unwrap();
    let result = reconcile_one_way_file(
        &f.source,
        &f.destination_root,
        "nested/report.txt",
        ComparisonMode::Fast,
    );
    assert_eq!(result.unwrap_err().kind(), std::io::ErrorKind::Unsupported);
    assert_eq!(fs::read(&f.destination).unwrap(), b"previous image");
    assert_eq!(fs::read(catalog).unwrap(), b"photo 12");
}

#[cfg(windows)]
#[test]
fn preservation_hidden_peers_and_their_children_are_out_of_scope() {
    let f = Fixture::new();
    fs::write(&f.source, b"revision").unwrap();
    fs::write(&f.destination, b"draft").unwrap();
    let albums = f.destination_root.join("albums");
    fs::create_dir(&albums).unwrap();
    fs::create_dir_all(f.source_root.join("albums/new")).unwrap();
    fs::write(f.source_root.join("albums/new/img.txt"), b"photo").unwrap();
    for path in [&f.destination, &albums] {
        assert!(
            std::process::Command::new("attrib.exe")
                .arg("+h")
                .arg(path)
                .status()
                .unwrap()
                .success()
        );
    }
    for policy in [
        None,
        Some(ConflictPolicy::KeepBoth),
        Some(ConflictPolicy::Newest),
    ] {
        let options = limited_options();
        let result = match policy {
            None => reconcile_one_way_tree(
                &f.source_root,
                &f.destination_root,
                ComparisonMode::Content,
                options,
            ),
            Some(policy) => reconcile_two_way_tree(
                &f.source_root,
                &f.destination_root,
                ComparisonMode::Content,
                policy,
                options,
            ),
        }
        .unwrap();
        assert_eq!(result.copied, 0);
        assert_eq!(result.errors, 0);
        assert_eq!(fs::read(&f.destination).unwrap(), b"draft");
        assert!(!albums.join("new").exists());
    }
}

#[test]
fn preservation_ordinary_onesync_names_remain_user_files() {
    let f = Fixture::new();
    let id = "a33fd5dc-1acd-4b2d-8081-faffc123c79a";
    let staging = format!(".onesync-{id}.tmp");
    let recovery = format!(".onesync-recovery-{id}-report.txt");
    for name in [
        ".onesync-notes.txt",
        ".onesync-recovery-notes.txt",
        &staging,
        &recovery,
    ] {
        fs::write(f.source_root.join(name), b"notes").unwrap();
    }
    let folder = ".onesync-albums";
    fs::create_dir(f.source_root.join(folder)).unwrap();
    fs::write(f.source_root.join(folder).join("list"), b"album").unwrap();
    let mut options = limited_options();
    options.include_hidden = true;
    let result = reconcile_one_way_tree(
        &f.source_root,
        &f.destination_root,
        ComparisonMode::Fast,
        options,
    )
    .unwrap();
    assert_eq!(result.errors, 0);
    for name in [
        ".onesync-notes.txt",
        ".onesync-recovery-notes.txt",
        ".onesync-albums/list",
    ] {
        assert!(
            f.destination_root.join(name).is_file(),
            "user file {name} was filtered"
        );
    }
    for name in [staging, recovery] {
        assert!(!f.destination_root.join(name).exists());
    }
}

#[cfg(windows)]
#[test]
fn preservation_queued_copy_respects_a_newly_hidden_peer_parent() {
    let f = Fixture::new();
    let folder = f.source_root.join("nested");
    fs::write(folder.join("a"), b"one").unwrap();
    fs::write(folder.join("b"), b"two").unwrap();
    let mut copied = 0;
    let result = reconcile_one_way_tree_with_activity(
        &f.source_root,
        &f.destination_root,
        ComparisonMode::Fast,
        limited_options(),
        |event| {
            if event.message_key == "copiedFile" {
                copied += 1;
                assert!(
                    std::process::Command::new("attrib.exe")
                        .arg("+h")
                        .arg(f.destination_root.join("nested"))
                        .status()
                        .unwrap()
                        .success()
                );
            }
        },
    )
    .unwrap();
    assert_eq!(copied, 1);
    assert_eq!(result.errors, 0);
    assert_eq!(
        fs::read_dir(f.destination_root.join("nested"))
            .unwrap()
            .count(),
        1
    );
}
