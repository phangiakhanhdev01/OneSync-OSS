use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use app_lib::sync::{
    AtomicCopyOutcome, ConflictCopyOutcome, copy_file_atomically, hash_file,
    preserve_conflict_copy, snapshot_file,
};

struct Fixture {
    root: PathBuf,
    destination: PathBuf,
    source: PathBuf,
}

static FIXTURE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let sequence = FIXTURE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "onesync-copy-{}-{nonce}-{sequence}",
            std::process::id()
        ));
        let destination = root.join("destination");
        fs::create_dir_all(&destination).unwrap();
        let source = root.join("source.bin");
        Self {
            root,
            destination,
            source,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn copies_bytes_and_preserves_source_modification_time() {
    let fixture = Fixture::new();
    let source_time = SystemTime::now() - Duration::from_secs(86_400);
    fs::write(&fixture.source, b"source revision").unwrap();
    let source_file = fs::OpenOptions::new()
        .write(true)
        .open(&fixture.source)
        .unwrap();
    source_file
        .set_times(fs::FileTimes::new().set_modified(source_time))
        .unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();

    let outcome = copy_file_atomically(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        None,
    )
    .unwrap();
    let target = fixture.destination.join("report.txt");

    assert_eq!(outcome, AtomicCopyOutcome::Copied);
    assert_eq!(fs::read(target).unwrap(), b"source revision");
    assert_eq!(
        fs::metadata(fixture.destination.join("report.txt"))
            .unwrap()
            .modified()
            .unwrap(),
        source_time,
    );
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 1);
}

#[cfg(windows)]
#[test]
fn replacement_before_copy_with_identical_size_and_times_keeps_the_user_edit() {
    use std::os::windows::fs::FileTimesExt;
    let fixture = Fixture::new();
    let target = fixture.destination.join("report.txt");
    fs::write(&fixture.source, b"source revision").unwrap();
    fs::write(&target, b"original").unwrap();
    let source = snapshot_file(&fixture.source).unwrap().unwrap();
    let previous = snapshot_file(&target).unwrap().unwrap();
    let old = fs::metadata(&target).unwrap();
    let edit = fixture.destination.join("edit.txt");
    fs::write(&edit, b"modified").unwrap();
    fs::File::options()
        .write(true)
        .open(&edit)
        .unwrap()
        .set_times(
            fs::FileTimes::new()
                .set_created(old.created().unwrap())
                .set_modified(old.modified().unwrap()),
        )
        .unwrap();
    fs::rename(edit, &target).unwrap();
    let current = fs::metadata(&target).unwrap();
    assert_eq!(old.len(), current.len());
    assert_eq!(old.created().unwrap(), current.created().unwrap());
    assert_eq!(old.modified().unwrap(), current.modified().unwrap());

    let result = copy_file_atomically(
        &fixture.source,
        &fixture.destination,
        "report.txt",
        &source,
        Some(&previous),
    )
    .unwrap();
    assert_eq!(result, AtomicCopyOutcome::Changed);
    assert_eq!(fs::read(&target).unwrap(), b"modified");
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 1);
}

#[cfg(windows)]
#[test]
fn publishes_new_and_existing_files_beyond_max_path() {
    let fixture = Fixture::new();
    let relative = PathBuf::from("folder".repeat(24))
        .join("nested".repeat(24))
        .join("report.txt");
    let target = fixture.destination.join(&relative);
    assert!(target.as_os_str().len() > 260);

    for bytes in [b"first revision".as_slice(), b"a longer second revision"] {
        fs::write(&fixture.source, bytes).unwrap();
        let source = snapshot_file(&fixture.source).unwrap().unwrap();
        let previous = snapshot_file(&target).unwrap();
        let result = copy_file_atomically(
            &fixture.source,
            &fixture.destination,
            &relative,
            &source,
            previous.as_ref(),
        )
        .unwrap();
        assert_eq!(result, AtomicCopyOutcome::Copied);
        assert_eq!(fs::read(&target).unwrap(), bytes);
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);
    }
}

#[cfg(windows)]
#[test]
fn copies_large_files_and_preserves_timestamps() {
    let fixture = Fixture::new();
    let contents = vec![0x5A; 2 * 1024 * 1024];
    let source_time = SystemTime::now() - Duration::from_secs(86_400);
    fs::write(&fixture.source, &contents).unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&fixture.source)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(source_time))
        .unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();

    let outcome = copy_file_atomically(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("large.bin"),
        &expected_source,
        None,
    )
    .unwrap();
    let target = fixture.destination.join("large.bin");

    assert_eq!(outcome, AtomicCopyOutcome::Copied);
    assert_eq!(fs::read(&target).unwrap(), contents);
    assert_eq!(
        fs::metadata(&target).unwrap().modified().unwrap(),
        source_time
    );
}

#[test]
fn creates_missing_destination_parent_directories() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source revision").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();

    let outcome = copy_file_atomically(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("nested/report.txt"),
        &expected_source,
        None,
    )
    .unwrap();

    assert_eq!(outcome, AtomicCopyOutcome::Copied);
    assert_eq!(
        fs::read(fixture.destination.join("nested/report.txt")).unwrap(),
        b"source revision",
    );
}

#[test]
fn atomically_replaces_an_existing_destination() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source revision").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    let target = fixture.destination.join("report.txt");
    fs::write(&target, b"old destination").unwrap();
    let expected_destination = snapshot_file(&target).unwrap().unwrap();

    let outcome = copy_file_atomically(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        Some(&expected_destination),
    )
    .unwrap();

    assert_eq!(outcome, AtomicCopyOutcome::Copied);
    assert_eq!(fs::read(target).unwrap(), b"source revision");
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 1);
}

#[test]
fn changed_source_snapshot_does_not_publish_a_copy() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"initial").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    fs::write(&fixture.source, b"changed to a different size").unwrap();

    let outcome = copy_file_atomically(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        None,
    )
    .unwrap();

    assert_eq!(outcome, AtomicCopyOutcome::Changed);
    assert!(!fixture.destination.join("report.txt").exists());
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 0);
}

#[test]
fn target_created_after_the_expected_snapshot_is_not_overwritten() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source revision").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    fs::write(fixture.destination.join("report.txt"), b"user edit").unwrap();

    let outcome = copy_file_atomically(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        None,
    )
    .unwrap();

    assert_eq!(outcome, AtomicCopyOutcome::Changed);
    assert_eq!(
        fs::read(fixture.destination.join("report.txt")).unwrap(),
        b"user edit",
    );
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 1);
}

#[test]
fn destination_path_cannot_escape_its_root() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source revision").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();

    let result = copy_file_atomically(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("..").join("outside.txt"),
        &expected_source,
        None,
    );

    assert!(result.is_err());
    assert!(!fixture.root.join("outside.txt").exists());
}

#[test]
fn snapshot_reports_missing_files_and_rejects_directories() {
    let fixture = Fixture::new();

    assert_eq!(
        snapshot_file(fixture.root.join("missing.bin")).unwrap(),
        None
    );
    let error = snapshot_file(&fixture.destination).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
}

#[test]
fn changed_destination_snapshot_is_not_overwritten() {
    let fixture = Fixture::new();
    let target = fixture.destination.join("report.txt");
    fs::write(&fixture.source, b"source revision").unwrap();
    fs::write(&target, b"original user data").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    let expected_destination = snapshot_file(&target).unwrap().unwrap();
    fs::write(&target, b"a changed destination with different bytes").unwrap();

    let outcome = copy_file_atomically(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        Some(&expected_destination),
    )
    .unwrap();

    assert_eq!(outcome, AtomicCopyOutcome::Changed);
    assert_eq!(
        fs::read(&target).unwrap(),
        b"a changed destination with different bytes"
    );
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 1);
}

#[test]
fn recent_empty_placeholder_that_grows_is_not_published() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    let source_to_grow = fixture.source.clone();
    let writer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        fs::write(source_to_grow, b"capture finished").unwrap();
    });

    let outcome = copy_file_atomically(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("capture.txt"),
        &expected_source,
        None,
    )
    .unwrap();
    writer.join().unwrap();

    assert_eq!(outcome, AtomicCopyOutcome::Changed);
    assert!(!fixture.destination.join("capture.txt").exists());
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 0);
}

#[test]
fn preserves_a_hash_named_conflict_copy_and_reuses_an_identical_copy() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source conflict bytes").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    let expected_hash = hash_file(&fixture.source).unwrap();

    let first = preserve_conflict_copy(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        &expected_hash,
    )
    .unwrap();
    let created_path = fs::read_dir(&fixture.destination)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(first, ConflictCopyOutcome::Created);
    assert_eq!(fs::read(&created_path).unwrap(), b"source conflict bytes");

    let repeated = preserve_conflict_copy(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        &expected_hash,
    )
    .unwrap();

    assert_eq!(repeated, ConflictCopyOutcome::AlreadyPresent);
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 1);
}

#[test]
fn reusing_a_numbered_conflict_copy_leaves_the_directory_unchanged() {
    let fixture = Fixture::new();
    let contents = b"source conflict bytes";
    fs::write(&fixture.source, contents).unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    let expected_hash = hash_file(&fixture.source).unwrap();
    let digest: String = expected_hash
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let occupied = fixture
        .destination
        .join(format!("report.conflict-{digest}.txt"));
    let matching = fixture
        .destination
        .join(format!("report.conflict-{digest}-1.txt"));
    fs::write(&occupied, vec![0; contents.len()]).unwrap();
    fs::write(&matching, contents).unwrap();

    // A create/delete pair changes the directory timestamp even if no temp file remains.
    #[cfg(windows)]
    let directory = {
        use std::os::windows::fs::OpenOptionsExt;

        const FILE_WRITE_ATTRIBUTES: u32 = 0x100;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
        fs::OpenOptions::new()
            .access_mode(FILE_WRITE_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(&fixture.destination)
            .unwrap()
    };
    #[cfg(not(windows))]
    let directory = fs::File::open(&fixture.destination).unwrap();
    let old_time = SystemTime::now() - Duration::from_secs(86_400);
    directory
        .set_times(fs::FileTimes::new().set_modified(old_time))
        .unwrap();
    let before = directory.metadata().unwrap().modified().unwrap();

    let outcome = preserve_conflict_copy(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        &expected_hash,
    )
    .unwrap();

    assert_eq!(outcome, ConflictCopyOutcome::AlreadyPresent);
    assert_eq!(directory.metadata().unwrap().modified().unwrap(), before);
    assert_eq!(fs::read(&occupied).unwrap(), vec![0; contents.len()]);
    assert_eq!(fs::read(&matching).unwrap(), contents);
}

#[test]
fn existing_matching_conflict_does_not_hide_wrong_source_hash() {
    let fixture = Fixture::new();
    let contents = b"source conflict bytes";
    fs::write(&fixture.source, contents).unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    let expected_hash = hash_file(&fixture.source).unwrap();
    assert_eq!(
        preserve_conflict_copy(
            &fixture.source,
            &fixture.destination,
            "report.txt",
            &expected_source,
            &expected_hash,
        )
        .unwrap(),
        ConflictCopyOutcome::Created,
    );

    // The new snapshot is current and the same size, but its bytes no longer
    // match the hash used by the already-preserved conflict.
    fs::write(&fixture.source, vec![0; contents.len()]).unwrap();
    let current_source = snapshot_file(&fixture.source).unwrap().unwrap();
    assert_eq!(
        preserve_conflict_copy(
            &fixture.source,
            &fixture.destination,
            "report.txt",
            &current_source,
            &expected_hash,
        )
        .unwrap(),
        ConflictCopyOutcome::Changed,
    );
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 1);
}

#[test]
fn preserves_user_owned_conflict_and_allocates_a_numbered_copy() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source conflict bytes").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    let expected_hash = hash_file(&fixture.source).unwrap();
    preserve_conflict_copy(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        &expected_hash,
    )
    .unwrap();
    let first_path = fs::read_dir(&fixture.destination)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    fs::write(&first_path, b"user-owned data").unwrap();

    let outcome = preserve_conflict_copy(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        &expected_hash,
    )
    .unwrap();

    assert_eq!(outcome, ConflictCopyOutcome::Created);
    assert_eq!(fs::read(&first_path).unwrap(), b"user-owned data");
    let copies = fs::read_dir(&fixture.destination)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect::<Vec<_>>();
    assert_eq!(copies.len(), 2);
    assert!(copies.iter().any(|path| {
        path != &first_path && fs::read(path).unwrap() == b"source conflict bytes"
    }));
}

#[test]
fn changed_conflict_source_or_hash_is_not_published() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source conflict bytes").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    let wrong_hash = [0; 32];

    let outcome = preserve_conflict_copy(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        &wrong_hash,
    )
    .unwrap();

    assert_eq!(outcome, ConflictCopyOutcome::Changed);
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 0);

    fs::write(&fixture.source, b"changed source bytes").unwrap();
    let changed = preserve_conflict_copy(
        &fixture.source,
        &fixture.destination,
        PathBuf::from("report.txt"),
        &expected_source,
        &wrong_hash,
    )
    .unwrap();
    assert_eq!(changed, ConflictCopyOutcome::Changed);
    assert_eq!(fs::read_dir(&fixture.destination).unwrap().count(), 0);
}

#[test]
fn conflict_filename_truncation_keeps_utf8_boundaries_and_path_limit() {
    let fixture = Fixture::new();
    fs::write(&fixture.source, b"source conflict bytes").unwrap();
    let expected_source = snapshot_file(&fixture.source).unwrap().unwrap();
    let expected_hash = hash_file(&fixture.source).unwrap();
    let relative_name = format!("{}.{}", "é".repeat(60), "界".repeat(40));

    let outcome = preserve_conflict_copy(
        &fixture.source,
        &fixture.destination,
        PathBuf::from(&relative_name),
        &expected_source,
        &expected_hash,
    )
    .unwrap();

    assert_eq!(outcome, ConflictCopyOutcome::Created);
    let created_path = fs::read_dir(&fixture.destination)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let created_name = created_path.file_name().unwrap().to_str().unwrap();
    assert!(created_name.len() <= 255);
    assert!(created_name.starts_with(&"é".repeat(58)));
    assert!(created_name.ends_with(&format!(".{}", "界".repeat(21))));
    assert_eq!(fs::read(created_path).unwrap(), b"source conflict bytes");
}
