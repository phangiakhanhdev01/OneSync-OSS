use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use app_lib::sync::{
    ComparisonDecision, ComparisonMode, ComparisonResult, ConflictPolicy, FileMetadata,
    compare_file_contents, hash_file, plan_file_comparison,
};
use sha2::{Digest, Sha256};

static TEMP_PATH_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn metadata(size: u64, modified_ms: i128) -> FileMetadata {
    FileMetadata {
        size,
        modified_ns: modified_ms * 1_000_000,
    }
}

#[test]
fn fast_mode_skips_files_with_matching_size_and_timestamp() {
    let source = metadata(128, 10_000);
    let destination = metadata(128, 10_000);

    assert_eq!(
        plan_file_comparison(
            &source,
            &destination,
            ComparisonMode::Fast,
            ConflictPolicy::Newest
        ),
        ComparisonDecision::Skip,
    );
}

#[test]
fn content_mode_hashes_same_size_files_even_with_matching_timestamps() {
    let source = metadata(128, 10_000);
    let destination = metadata(128, 10_000);

    assert_eq!(
        plan_file_comparison(
            &source,
            &destination,
            ComparisonMode::Content,
            ConflictPolicy::Newest
        ),
        ComparisonDecision::Hash,
    );
}

#[test]
fn keep_both_hashes_same_size_files_with_matching_timestamps() {
    let source = metadata(128, 10_000);
    let destination = metadata(128, 10_000);

    assert_eq!(
        plan_file_comparison(
            &source,
            &destination,
            ComparisonMode::Fast,
            ConflictPolicy::KeepBoth
        ),
        ComparisonDecision::Hash,
    );
}

#[test]
fn fast_mode_hashes_same_size_files_within_two_seconds() {
    let source = metadata(128, 12_000);
    let destination = metadata(128, 10_000);

    assert_eq!(
        plan_file_comparison(
            &source,
            &destination,
            ComparisonMode::Fast,
            ConflictPolicy::Newest
        ),
        ComparisonDecision::Hash,
    );
}

#[test]
fn fast_mode_copies_by_metadata_outside_two_seconds() {
    let source = metadata(128, 12_001);
    let destination = metadata(128, 10_000);

    assert_eq!(
        plan_file_comparison(
            &source,
            &destination,
            ComparisonMode::Fast,
            ConflictPolicy::Newest
        ),
        ComparisonDecision::CopyByMetadata,
    );
}

#[test]
fn size_mismatch_copies_without_content_comparison() {
    let source = metadata(129, 10_000);
    let destination = metadata(128, 10_000);

    assert_eq!(
        plan_file_comparison(
            &source,
            &destination,
            ComparisonMode::Content,
            ConflictPolicy::KeepBoth
        ),
        ComparisonDecision::CopyByMetadata,
    );
}

#[test]
fn hash_file_streams_sha256_for_a_known_content_vector() {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let sequence = TEMP_PATH_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!(
        "onesync-hash-{}-{nonce}-{sequence}.bin",
        std::process::id()
    ));
    fs::write(&path, b"abc").unwrap();

    let actual = hash_file(&path);
    let _ = fs::remove_file(&path);

    assert_eq!(
        actual.unwrap(),
        [
            0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea, 0x41, 0x41, 0x40, 0xde, 0x5d, 0xae,
            0x22, 0x23, 0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c, 0xb4, 0x10, 0xff, 0x61,
            0xf2, 0x00, 0x15, 0xad,
        ],
    );
}

fn temporary_directory() -> PathBuf {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let sequence = TEMP_PATH_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!(
        "onesync-compare-{}-{nonce}-{sequence}",
        std::process::id()
    ));
    fs::create_dir(&path).unwrap();
    path
}

#[test]
fn hash_file_matches_sha256_across_read_buffer_boundaries() {
    let directory = temporary_directory();
    let sizes = [
        0_usize,
        1,
        64 * 1024 - 1,
        64 * 1024,
        64 * 1024 + 1,
        1024 * 1024 + 17,
    ];
    let mut results = Vec::new();

    for (case_index, size) in sizes.into_iter().enumerate() {
        let contents = (0..size)
            .map(|offset| ((offset.wrapping_mul(31) + case_index) % 251) as u8)
            .collect::<Vec<_>>();
        let path = directory.join(format!("buffer-boundary-{size}.bin"));
        fs::write(&path, &contents).unwrap();
        let expected: [u8; 32] = Sha256::digest(&contents).into();
        results.push((size, hash_file(path).unwrap(), expected));
    }

    fs::remove_dir_all(directory).unwrap();
    for (size, actual, expected) in results {
        assert_eq!(actual, expected, "SHA-256 mismatch for {size} bytes");
    }
}

#[test]
fn hash_file_returns_independent_digests_for_concurrent_files() {
    let directory = temporary_directory();
    let mut cases = Vec::new();

    for case_index in 0..16_usize {
        let size = 32 * 1024 + case_index * 4093;
        let contents = (0..size)
            .map(|offset| ((offset.wrapping_mul(17) + case_index) % 239) as u8)
            .collect::<Vec<_>>();
        let path = directory.join(format!("concurrent-{case_index:02}.bin"));
        fs::write(&path, &contents).unwrap();
        let expected: [u8; 32] = Sha256::digest(&contents).into();
        cases.push((path, expected));
    }

    let results = std::thread::scope(|scope| {
        let handles = cases
            .iter()
            .map(|(path, _)| scope.spawn(move || hash_file(path).unwrap()))
            .collect::<Vec<_>>();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect::<Vec<_>>()
    });

    fs::remove_dir_all(directory).unwrap();
    for ((_, expected), actual) in cases.into_iter().zip(results) {
        assert_eq!(actual, expected);
    }
}

#[test]
fn equal_hashes_report_same_content() {
    let directory = temporary_directory();
    let source_path = directory.join("source.bin");
    let destination_path = directory.join("destination.bin");
    fs::write(&source_path, b"identical").unwrap();
    fs::write(&destination_path, b"identical").unwrap();

    let result = compare_file_contents(
        &source_path,
        &destination_path,
        &metadata(9, 10_000),
        &metadata(9, 10_000),
        ComparisonMode::Content,
        ConflictPolicy::Newest,
    );
    let _ = fs::remove_dir_all(directory);

    assert_eq!(result.unwrap(), ComparisonResult::SameContent);
}

#[test]
fn different_hashes_report_different_content() {
    let directory = temporary_directory();
    let source_path = directory.join("source.bin");
    let destination_path = directory.join("destination.bin");
    fs::write(&source_path, b"source").unwrap();
    fs::write(&destination_path, b"target").unwrap();

    let result = compare_file_contents(
        &source_path,
        &destination_path,
        &metadata(6, 10_000),
        &metadata(6, 10_000),
        ComparisonMode::Content,
        ConflictPolicy::Newest,
    );
    let _ = fs::remove_dir_all(directory);

    assert_eq!(result.unwrap(), ComparisonResult::DifferentContent);
}
