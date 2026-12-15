mod compare;
mod copy;
mod reconcile;
#[cfg(windows)]
mod windows_hash;
#[cfg(windows)]
mod windows_storage;

pub use compare::{
    ComparisonDecision, ComparisonMode, ComparisonResult, ConflictPolicy, FileMetadata,
    compare_file_contents, hash_file, plan_file_comparison,
};
pub use copy::{
    AtomicCopyOutcome, ConflictCopyOutcome, FileSnapshot, copy_file_atomically,
    preserve_conflict_copy, snapshot_file,
};
pub use reconcile::{
    FileActivity, OneWayOutcome, TreeReconcileOptions, TreeReconcileSummary, TwoWayNewestOutcome,
    TwoWayOutcome, reconcile_one_way_file, reconcile_one_way_file_with_activity,
    reconcile_one_way_tree, reconcile_one_way_tree_with_activity,
    reconcile_one_way_tree_with_activity_and_progress, reconcile_two_way_file,
    reconcile_two_way_file_with_activity, reconcile_two_way_newest_file,
    reconcile_two_way_newest_file_with_activity, reconcile_two_way_tree,
    reconcile_two_way_tree_with_activity, reconcile_two_way_tree_with_activity_and_progress,
};
