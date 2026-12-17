#[cfg(not(windows))]
use std::fs::File;
use std::io;
#[cfg(not(windows))]
use std::io::Read;
use std::path::Path;

#[cfg(not(windows))]
use sha2::{Digest, Sha256};

const NEAR_TIMESTAMP_WINDOW_NS: u128 = 2_000_000_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ComparisonMode {
    Fast,
    Content,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ConflictPolicy {
    Newest,
    KeepBoth,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct FileMetadata {
    pub size: u64,
    pub modified_ns: i128,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ComparisonDecision {
    Skip,
    Hash,
    CopyByMetadata,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ComparisonResult {
    Unchanged,
    CopyByMetadata,
    SameContent,
    DifferentContent,
}

pub fn plan_file_comparison(
    source: &FileMetadata,
    destination: &FileMetadata,
    mode: ComparisonMode,
    conflict_policy: ConflictPolicy,
) -> ComparisonDecision {
    let same_size = source.size == destination.size;
    let same_modified_time = source.modified_ns == destination.modified_ns;
    let nearly_same_modified_time =
        source.modified_ns.abs_diff(destination.modified_ns) <= NEAR_TIMESTAMP_WINDOW_NS;
    let compare_content = same_size
        && (conflict_policy == ConflictPolicy::KeepBoth
            || mode == ComparisonMode::Content
            || (nearly_same_modified_time && !same_modified_time));

    if same_size && same_modified_time && !compare_content {
        ComparisonDecision::Skip
    } else if compare_content {
        ComparisonDecision::Hash
    } else {
        ComparisonDecision::CopyByMetadata
    }
}

pub fn compare_file_contents(
    source_path: impl AsRef<Path>,
    destination_path: impl AsRef<Path>,
    source: &FileMetadata,
    destination: &FileMetadata,
    mode: ComparisonMode,
    conflict_policy: ConflictPolicy,
) -> io::Result<ComparisonResult> {
    compare_with_source_hash(
        source_path.as_ref(),
        destination_path.as_ref(),
        source,
        destination,
        mode,
        conflict_policy,
    )
    .map(|(result, _)| result)
}

/// Keep Both needs the source digest to name a conflict. Reuse only this
/// comparison's digest; publishing still verifies the actual staged bytes.
pub(super) fn compare_with_source_hash(
    source_path: &Path,
    destination_path: &Path,
    source: &FileMetadata,
    destination: &FileMetadata,
    mode: ComparisonMode,
    conflict_policy: ConflictPolicy,
) -> io::Result<(ComparisonResult, Option<[u8; 32]>)> {
    match plan_file_comparison(source, destination, mode, conflict_policy) {
        ComparisonDecision::Skip => Ok((ComparisonResult::Unchanged, None)),
        ComparisonDecision::CopyByMetadata => Ok((ComparisonResult::CopyByMetadata, None)),
        ComparisonDecision::Hash => {
            let source_hash = hash_file(source_path)?;
            let destination_hash = hash_file(destination_path)?;
            let result = if source_hash == destination_hash {
                ComparisonResult::SameContent
            } else {
                ComparisonResult::DifferentContent
            };
            Ok((result, Some(source_hash)))
        }
    }
}

#[cfg(windows)]
pub fn hash_file(path: impl AsRef<Path>) -> io::Result<[u8; 32]> {
    super::windows_hash::hash_file(path)
}

#[cfg(not(windows))]
pub fn hash_file(path: impl AsRef<Path>) -> io::Result<[u8; 32]> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0; 64 * 1024];

    loop {
        let bytes_read = file.read(&mut buffer)?;
        if bytes_read == 0 {
            break;
        }
        hasher.update(&buffer[..bytes_read]);
    }

    Ok(hasher.finalize().into())
}
