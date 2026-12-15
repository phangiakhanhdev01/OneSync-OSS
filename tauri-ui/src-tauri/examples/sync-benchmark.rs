use std::error::Error;
use std::fs;
use std::path::Path;
use std::time::Instant;

use app_lib::sync::{ComparisonMode, TreeReconcileOptions, reconcile_one_way_tree};
use notify::{RecursiveMode, Watcher};

fn main() {
    if let Err(error) = run() {
        eprintln!("Tauri sync benchmark failed: {error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let mut arguments = std::env::args().skip(1);
    let source = arguments.next().ok_or("source directory is required")?;
    let destination = arguments
        .next()
        .ok_or("destination directory is required")?;
    let comparison = match arguments.next().as_deref() {
        Some("fast") | None => ComparisonMode::Fast,
        Some("content") => ComparisonMode::Content,
        Some(other) => return Err(format!("unsupported comparison mode: {other}").into()),
    };
    let max_concurrent_files =
        parse_bounded_option(arguments.next(), "max concurrent files", 1, 64, 16)?;
    let batch_size = parse_bounded_option(arguments.next(), "batch size", 1, 4096, 512)?;

    fs::create_dir_all(&destination)?;
    let started_at = Instant::now();
    let mut watcher = notify::recommended_watcher(|_: notify::Result<notify::Event>| {})?;
    watcher.watch(Path::new(&source), RecursiveMode::Recursive)?;

    let summary = reconcile_one_way_tree(
        &source,
        &destination,
        comparison,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size,
            max_concurrent_files,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
    )?;
    let elapsed_ms = started_at.elapsed().as_secs_f64() * 1000.0;
    drop(watcher);

    println!(
        "{}",
        serde_json::json!({
            "comparisonMode": match comparison {
                ComparisonMode::Fast => "fast",
                ComparisonMode::Content => "content",
            },
            "batchSize": batch_size,
            "maxConcurrentFiles": max_concurrent_files,
            "elapsedMs": elapsed_ms,
            "scanned": summary.scanned,
            "copied": summary.copied,
            "unchanged": summary.unchanged,
            "skipped": summary.skipped,
            "cancelled": summary.cancelled,
            "filesPerSecond": summary.scanned as f64 / (elapsed_ms / 1000.0),
        })
    );
    Ok(())
}

fn parse_bounded_option(
    value: Option<String>,
    name: &str,
    minimum: usize,
    maximum: usize,
    default_value: usize,
) -> Result<usize, Box<dyn Error>> {
    let Some(value) = value else {
        return Ok(default_value);
    };
    let parsed = value.parse::<usize>()?;
    if !(minimum..=maximum).contains(&parsed) {
        return Err(format!("{name} must be between {minimum} and {maximum}").into());
    }
    Ok(parsed)
}
