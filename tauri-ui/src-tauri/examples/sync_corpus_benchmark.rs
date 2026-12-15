use app_lib::sync::{
    ComparisonMode, TreeReconcileOptions, TreeReconcileSummary, hash_file, reconcile_one_way_tree,
};
use std::collections::{BTreeMap, VecDeque};
use std::fs::{self, File, FileTimes};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const REAL_SAMPLE_MAX_FILES: usize = 128;
const REAL_SAMPLE_MAX_BYTES: u64 = 128 * 1024 * 1024;
const REAL_SAMPLE_MAX_FILE_BYTES: u64 = 96 * 1024 * 1024;
const SYNTHETIC_WORKERS: [usize; 3] = [1, 4, 8];
const SYNTHETIC_TRIALS: usize = 3;

#[derive(Clone)]
struct Candidate {
    path: PathBuf,
    extension: String,
    size: u64,
}

struct Inventory {
    files: Vec<Candidate>,
    directories: usize,
    total_bytes: u64,
    errors: usize,
}

struct TemporaryTree(PathBuf);

impl TemporaryTree {
    fn new(label: &str) -> io::Result<Self> {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "onesync-benchmark-{label}-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for TemporaryTree {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn main() -> io::Result<()> {
    let root = std::env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"D:\Pictures"));
    if !root.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            format!("benchmark corpus is not a directory: {}", root.display()),
        ));
    }

    println!("OneSync sync benchmark (read-only source corpus)");
    println!("Corpus root: {}", root.display());
    println!("All generated sources and destinations use a temporary directory.");
    let (sample, sample_bytes) = benchmark_real_corpus(&root)?;
    benchmark_synthetic_trees()?;
    if !sample.is_empty() {
        benchmark_real_sample_copy(&sample, sample_bytes)?;
    }
    Ok(())
}

fn benchmark_real_corpus(root: &Path) -> io::Result<(Vec<Candidate>, u64)> {
    let started = Instant::now();
    let inventory = inventory(root)?;
    let inventory_duration = started.elapsed();
    println!(
        "\n[real corpus] files={} directories={} bytes={} scan_errors={} metadata_scan_ms={}",
        inventory.files.len(),
        inventory.directories,
        inventory.total_bytes,
        inventory.errors,
        inventory_duration.as_millis()
    );

    let mut extension_counts = BTreeMap::<String, usize>::new();
    for file in &inventory.files {
        *extension_counts.entry(file.extension.clone()).or_default() += 1;
    }
    let mut common_extensions = extension_counts.into_iter().collect::<Vec<_>>();
    common_extensions.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
    println!(
        "[real corpus] extension_counts={}",
        common_extensions
            .iter()
            .take(8)
            .map(|(extension, count)| format!("{extension}:{count}"))
            .collect::<Vec<_>>()
            .join(",")
    );

    let sample = select_sample(inventory.files);
    let sample_bytes = sample.iter().map(|file| file.size).sum::<u64>();
    println!(
        "[real corpus] selected_files={} selected_bytes={} (limit={} bytes); paths are omitted",
        sample.len(),
        sample_bytes,
        REAL_SAMPLE_MAX_BYTES
    );
    if sample.is_empty() {
        return Ok((sample, sample_bytes));
    }
    let mut sample_extensions = BTreeMap::<String, usize>::new();
    for file in &sample {
        *sample_extensions.entry(file.extension.clone()).or_default() += 1;
    }
    println!(
        "[real corpus] sample_extensions={}",
        sample_extensions
            .iter()
            .map(|(extension, count)| format!("{extension}:{count}"))
            .collect::<Vec<_>>()
            .join(",")
    );

    let warmup = hash_sample(&sample, 1)?;
    if warmup != sample_bytes {
        return Err(io::Error::other("real-corpus hash byte count mismatch"));
    }
    for workers in SYNTHETIC_WORKERS {
        let started = Instant::now();
        let hashed_bytes = hash_sample(&sample, workers)?;
        let elapsed = started.elapsed();
        if hashed_bytes != sample_bytes {
            return Err(io::Error::other("real-corpus hash byte count mismatch"));
        }
        print_rate(
            "real-corpus warm-cache hash",
            workers,
            hashed_bytes,
            elapsed,
        );
    }
    Ok((sample, sample_bytes))
}

fn benchmark_real_sample_copy(files: &[Candidate], expected_bytes: u64) -> io::Result<()> {
    let temporary = TemporaryTree::new("pictures-copy")?;
    let source = temporary.0.join("source");
    fs::create_dir(&source)?;
    for (index, candidate) in files.iter().enumerate() {
        let extension = if candidate.extension.starts_with('.') {
            candidate.extension.as_str()
        } else {
            ".bin"
        };
        let target = source.join(format!("sample-{index:03}{extension}"));
        fs::copy(&candidate.path, target)?;
    }

    println!(
        "\n[real corpus isolated copy] {} sampled files, {} bytes from D:\\Pictures to temporary source; fresh temporary destination per worker count",
        files.len(),
        expected_bytes
    );
    let mut validation_destination = None;
    for workers in SYNTHETIC_WORKERS {
        let destination = temporary.0.join(format!("destination-{workers}"));
        fs::create_dir(&destination)?;
        let started = Instant::now();
        let summary = reconcile(&source, &destination, ComparisonMode::Fast, workers)?;
        let elapsed = started.elapsed();
        if summary.copied != files.len()
            || summary.errors != 0
            || summary.bytes_copied != expected_bytes
        {
            return Err(io::Error::other(format!(
                "real sample copy mismatch: copied={}, errors={}, bytes={}",
                summary.copied, summary.errors, summary.bytes_copied
            )));
        }
        print_rate(
            "real-corpus isolated copy",
            workers,
            summary.bytes_copied,
            elapsed,
        );

        let repeated_summary = reconcile(&source, &destination, ComparisonMode::Fast, workers)?;
        if repeated_summary.unchanged != files.len()
            || repeated_summary.copied != 0
            || repeated_summary.errors != 0
        {
            return Err(io::Error::other(format!(
                "real sample idempotency mismatch: unchanged={}, copied={}, errors={}",
                repeated_summary.unchanged, repeated_summary.copied, repeated_summary.errors
            )));
        }
        if workers == 8 {
            validation_destination = Some(destination);
        }
    }

    let validation_destination = validation_destination
        .ok_or_else(|| io::Error::other("real sample validation destination was not created"))?;
    let content_summary = reconcile(&source, &validation_destination, ComparisonMode::Content, 8)?;
    if content_summary.unchanged != files.len() || content_summary.errors != 0 {
        return Err(io::Error::other(format!(
            "real sample content verification mismatch: unchanged={}, errors={}",
            content_summary.unchanged, content_summary.errors
        )));
    }
    println!("[real corpus validation] repeated pass unchanged; content hashes match: passed");
    Ok(())
}

fn inventory(root: &Path) -> io::Result<Inventory> {
    let mut pending = vec![root.to_path_buf()];
    let mut inventory = Inventory {
        files: Vec::new(),
        directories: 0,
        total_bytes: 0,
        errors: 0,
    };
    while let Some(directory) = pending.pop() {
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(_) => {
                inventory.errors += 1;
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => {
                    inventory.errors += 1;
                    continue;
                }
            };
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(_) => {
                    inventory.errors += 1;
                    continue;
                }
            };
            if file_type.is_dir() {
                inventory.directories += 1;
                pending.push(entry.path());
            } else if file_type.is_file() {
                match entry.metadata() {
                    Ok(metadata) => {
                        let extension = entry
                            .path()
                            .extension()
                            .and_then(|value| value.to_str())
                            .map(|value| format!(".{}", value.to_ascii_lowercase()))
                            .unwrap_or_else(|| "[no extension]".to_owned());
                        let size = metadata.len();
                        inventory.total_bytes = inventory.total_bytes.saturating_add(size);
                        inventory.files.push(Candidate {
                            path: entry.path(),
                            extension,
                            size,
                        });
                    }
                    Err(_) => inventory.errors += 1,
                }
            }
        }
    }
    Ok(inventory)
}

fn size_bucket(size: u64) -> u8 {
    match size {
        0..=65_536 => 0,
        65_537..=4_194_304 => 1,
        4_194_305..=67_108_864 => 2,
        _ => 3,
    }
}

fn select_sample(files: Vec<Candidate>) -> Vec<Candidate> {
    let mut groups = BTreeMap::<(String, u8), VecDeque<Candidate>>::new();
    for candidate in files {
        if candidate.size <= REAL_SAMPLE_MAX_FILE_BYTES {
            groups
                .entry((candidate.extension.clone(), size_bucket(candidate.size)))
                .or_default()
                .push_back(candidate);
        }
    }
    for candidates in groups.values_mut() {
        let mut ordered = candidates.drain(..).collect::<Vec<_>>();
        ordered.sort_by_key(|candidate| candidate.size);
        *candidates = ordered.into();
    }

    let keys = groups.keys().cloned().collect::<Vec<_>>();
    let mut per_group = BTreeMap::<(String, u8), usize>::new();
    let mut sample = Vec::new();
    let mut sample_bytes = 0_u64;
    loop {
        let mut selected_any = false;
        for key in &keys {
            if sample.len() >= REAL_SAMPLE_MAX_FILES {
                return sample;
            }
            let group_count = per_group.entry(key.clone()).or_default();
            if *group_count >= 8 {
                continue;
            }
            let Some(candidate) = groups.get_mut(key).and_then(VecDeque::pop_front) else {
                continue;
            };
            if sample_bytes.saturating_add(candidate.size) > REAL_SAMPLE_MAX_BYTES {
                continue;
            }
            sample_bytes += candidate.size;
            sample.push(candidate);
            *group_count += 1;
            selected_any = true;
        }
        if !selected_any {
            return sample;
        }
    }
}

fn hash_sample(files: &[Candidate], workers: usize) -> io::Result<u64> {
    if files.is_empty() {
        return Ok(0);
    }
    let worker_count = workers.max(1).min(files.len());
    let chunk_size = files.len().div_ceil(worker_count);
    std::thread::scope(|scope| {
        let handles = files
            .chunks(chunk_size)
            .map(|chunk| {
                scope.spawn(move || {
                    let mut bytes_hashed = 0_u64;
                    for candidate in chunk {
                        let _digest = hash_file(&candidate.path)?;
                        bytes_hashed = bytes_hashed.saturating_add(candidate.size);
                    }
                    Ok::<u64, io::Error>(bytes_hashed)
                })
            })
            .collect::<Vec<_>>();
        let mut bytes_hashed = 0_u64;
        for handle in handles {
            let worker_bytes = handle
                .join()
                .map_err(|_| io::Error::other("hash benchmark worker panicked"))??;
            bytes_hashed = bytes_hashed.saturating_add(worker_bytes);
        }
        Ok(bytes_hashed)
    })
}

fn benchmark_synthetic_trees() -> io::Result<()> {
    let temporary = TemporaryTree::new("scenarios")?;
    let source = temporary.0.join("source");
    let identical_destination = temporary.0.join("identical-destination");
    fs::create_dir_all(&source)?;
    fs::create_dir_all(&identical_destination)?;

    create_tree_pair(&source, &identical_destination, 2_000, 128)?;
    println!("\n[synthetic metadata scan] 2,000 unchanged files across 20 folders");
    for workers in SYNTHETIC_WORKERS {
        let mut durations = Vec::new();
        let mut last_summary = TreeReconcileSummary::default();
        for _ in 0..SYNTHETIC_TRIALS {
            let started = Instant::now();
            last_summary = reconcile(
                &source,
                &identical_destination,
                ComparisonMode::Fast,
                workers,
            )?;
            durations.push(started.elapsed());
        }
        if last_summary.unchanged != 2_000 || last_summary.errors != 0 {
            return Err(io::Error::other(format!(
                "metadata scan correctness mismatch: unchanged={}, errors={}",
                last_summary.unchanged, last_summary.errors
            )));
        }
        print_duration("synthetic unchanged tree", workers, median(&mut durations));
    }

    let content_source = temporary.0.join("content-source");
    let content_destination = temporary.0.join("content-destination");
    fs::create_dir_all(&content_source)?;
    fs::create_dir_all(&content_destination)?;
    create_tree_pair(&content_source, &content_destination, 64, 1024 * 1024)?;
    println!("\n[synthetic content verification] 64 equal 1 MiB files; hashes both copies");
    for workers in SYNTHETIC_WORKERS {
        let mut durations = Vec::new();
        let mut last_summary = TreeReconcileSummary::default();
        for _ in 0..SYNTHETIC_TRIALS {
            let started = Instant::now();
            last_summary = reconcile(
                &content_source,
                &content_destination,
                ComparisonMode::Content,
                workers,
            )?;
            durations.push(started.elapsed());
        }
        if last_summary.unchanged != 64 || last_summary.errors != 0 {
            return Err(io::Error::other(format!(
                "content verification correctness mismatch: unchanged={}, errors={}",
                last_summary.unchanged, last_summary.errors
            )));
        }
        print_duration(
            "synthetic content verification",
            workers,
            median(&mut durations),
        );
    }

    let small_content_source = temporary.0.join("small-content-source");
    let small_content_destination = temporary.0.join("small-content-destination");
    fs::create_dir_all(&small_content_source)?;
    fs::create_dir_all(&small_content_destination)?;
    create_tree_pair(
        &small_content_source,
        &small_content_destination,
        1_000,
        1024,
    )?;
    println!(
        "\n[synthetic small-file verification] 1,000 equal 1 KiB files; isolates per-file hash setup"
    );
    for workers in SYNTHETIC_WORKERS {
        let mut durations = Vec::new();
        let mut last_summary = TreeReconcileSummary::default();
        for _ in 0..SYNTHETIC_TRIALS {
            let started = Instant::now();
            last_summary = reconcile(
                &small_content_source,
                &small_content_destination,
                ComparisonMode::Content,
                workers,
            )?;
            durations.push(started.elapsed());
        }
        if last_summary.unchanged != 1_000 || last_summary.errors != 0 {
            return Err(io::Error::other(format!(
                "small-file verification correctness mismatch: unchanged={}, errors={}",
                last_summary.unchanged, last_summary.errors
            )));
        }
        print_duration(
            "synthetic small-file verification",
            workers,
            median(&mut durations),
        );
    }

    let changed_source = temporary.0.join("changed-source");
    fs::create_dir_all(&changed_source)?;
    create_files(&changed_source, 96, 256 * 1024, 5)?;
    println!("\n[synthetic copy] 96 files × 256 KiB into a fresh isolated destination");
    for workers in SYNTHETIC_WORKERS {
        let mut durations = Vec::new();
        for trial in 0..SYNTHETIC_TRIALS {
            let destination = temporary
                .0
                .join(format!("copy-destination-{workers}-{trial}"));
            fs::create_dir(&destination)?;
            let started = Instant::now();
            let summary = reconcile(&changed_source, &destination, ComparisonMode::Fast, workers)?;
            durations.push(started.elapsed());
            if summary.copied != 96
                || summary.errors != 0
                || summary.bytes_copied != 96 * 256 * 1024
            {
                return Err(io::Error::other(format!(
                    "copy scenario correctness mismatch: copied={}, errors={}, bytes={}",
                    summary.copied, summary.errors, summary.bytes_copied
                )));
            }
        }
        print_duration("synthetic new-file copy", workers, median(&mut durations));
    }

    benchmark_mixed_correctness(&temporary.0)?;
    Ok(())
}

fn benchmark_mixed_correctness(root: &Path) -> io::Result<()> {
    let source = root.join("mixed-source");
    let destination = root.join("mixed-destination");
    fs::create_dir_all(&source)?;
    fs::create_dir_all(&destination)?;
    fs::create_dir(source.join("nested"))?;
    fs::create_dir(destination.join("nested"))?;
    fs::write(source.join("nested").join("same-size.txt"), b"source bytes")?;
    fs::write(
        destination.join("nested").join("same-size.txt"),
        b"target bytes",
    )?;
    fs::write(source.join("nested").join("empty.bin"), b"")?;
    fs::write(destination.join("destination-only.txt"), b"keep me")?;
    fs::write(source.join(".hidden.txt"), b"excluded by default")?;
    let old_time = UNIX_EPOCH + Duration::from_secs(1_600_000_000);
    for path in [
        source.join("nested").join("same-size.txt"),
        destination.join("nested").join("same-size.txt"),
        source.join("nested").join("empty.bin"),
    ] {
        File::options()
            .write(true)
            .open(path)?
            .set_times(FileTimes::new().set_modified(old_time))?;
    }

    let summary = reconcile(&source, &destination, ComparisonMode::Content, 4)?;
    if summary.copied != 2
        || summary.errors != 0
        || fs::read(destination.join("nested").join("same-size.txt"))? != b"source bytes"
        || fs::metadata(destination.join("nested").join("empty.bin"))?.len() != 0
        || fs::read(destination.join("destination-only.txt"))? != b"keep me"
        || destination.join(".hidden.txt").exists()
    {
        return Err(io::Error::other("mixed correctness scenario failed"));
    }

    println!(
        "\n[synthetic correctness] same-size changed content, stable empty file, hidden exclusion, destination-only preservation: passed"
    );
    Ok(())
}

fn create_tree_pair(
    source: &Path,
    destination: &Path,
    files: usize,
    size: usize,
) -> io::Result<()> {
    for directory_index in 0..20 {
        fs::create_dir_all(source.join(format!("folder-{directory_index:02}")))?;
        fs::create_dir_all(destination.join(format!("folder-{directory_index:02}")))?;
    }
    create_files(source, files, size, 1)?;
    for index in 0..files {
        let relative = PathBuf::from(format!("folder-{:02}/file-{index:05}.bin", index % 20));
        let source_path = source.join(&relative);
        let destination_path = destination.join(&relative);
        fs::copy(&source_path, &destination_path)?;
        set_modified(&source_path)?;
        set_modified(&destination_path)?;
    }
    Ok(())
}

fn create_files(root: &Path, files: usize, size: usize, seed: u8) -> io::Result<()> {
    let mut bytes = vec![0_u8; size];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = seed.wrapping_add((index % 251) as u8);
    }
    for index in 0..files {
        let relative = PathBuf::from(format!("folder-{:02}/file-{index:05}.bin", index % 20));
        let path = root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut file = File::create(&path)?;
        file.write_all(&bytes)?;
        set_modified(&path)?;
    }
    Ok(())
}

fn set_modified(path: &Path) -> io::Result<()> {
    let fixed_time = UNIX_EPOCH + Duration::from_secs(1_600_000_000);
    File::options()
        .write(true)
        .open(path)?
        .set_times(FileTimes::new().set_modified(fixed_time))
}

fn reconcile(
    source: &Path,
    destination: &Path,
    mode: ComparisonMode,
    workers: usize,
) -> io::Result<TreeReconcileSummary> {
    reconcile_one_way_tree(
        source,
        destination,
        mode,
        TreeReconcileOptions {
            include_subfolders: true,
            include_hidden: false,
            max_file_size_bytes: None,
            batch_size: 256,
            max_concurrent_files: workers,
            exclusions: Vec::new(),
            include_patterns: Vec::new(),
            cancellation: None,
        },
    )
}

fn median(durations: &mut [Duration]) -> Duration {
    durations.sort_unstable();
    durations[durations.len() / 2]
}

fn print_duration(label: &str, workers: usize, duration: Duration) {
    println!(
        "{label}: workers={workers} median_ms={}",
        duration.as_millis()
    );
}

fn print_rate(label: &str, workers: usize, bytes: u64, duration: Duration) {
    let seconds = duration.as_secs_f64().max(f64::EPSILON);
    let mebibytes_per_second = bytes as f64 / (1024.0 * 1024.0) / seconds;
    println!(
        "{label}: workers={workers} elapsed_ms={} throughput_mib_s={mebibytes_per_second:.1}",
        duration.as_millis()
    );
}
