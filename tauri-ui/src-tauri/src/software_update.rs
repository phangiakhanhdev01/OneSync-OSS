use std::{
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

use futures_util::{Stream, StreamExt};
use reqwest::header::{ACCEPT, HeaderValue};
use semver::Version;
use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow, ipc::Channel};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::{PortableInstall, SyncRunRegistry, SyncStatsStore};

const RELEASES: &str = "https://github.com/phangiakhanhdev01/OneSync-OSS/releases";
const FEED: &str =
    "https://github.com/phangiakhanhdev01/OneSync-OSS/releases/latest/download/latest.json";
const PUBLIC_KEY: Option<&str> = option_env!("ONESYNC_OSS_UPDATER_PUBLIC_KEY");
const MAX_CACHED_INSTALLER_BYTES: u64 = 128 * 1024 * 1024;
const CACHE_HEADER_PREFIX: &str = "onesync-setup-v1 ";
const MAX_CACHE_HEADER_BYTES: u64 = 128;

fn cache_path(app: &AppHandle) -> Result<PathBuf, &'static str> {
    app.path()
        .app_local_data_dir()
        .map(|path| path.join("updates").join("setup.bin"))
        .map_err(|_| "update_cache_unavailable")
}

fn read_cache_header(path: &Path) -> io::Result<(Version, BufReader<fs::File>)> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "invalid update cache header");
    if !fs::symlink_metadata(path)?.is_file() {
        return Err(invalid());
    }
    let mut reader = BufReader::new(fs::File::open(path)?);
    let mut header = Vec::new();
    reader
        .by_ref()
        .take(MAX_CACHE_HEADER_BYTES)
        .read_until(b'\n', &mut header)?;
    let version = std::str::from_utf8(&header)
        .ok()
        .and_then(|line| line.strip_prefix(CACHE_HEADER_PREFIX))
        .and_then(|line| line.strip_suffix('\n'))
        .and_then(|version| Version::parse(version).ok())
        .ok_or_else(invalid)?;
    Ok((version, reader))
}

fn read_cached_installer(path: &Path, expected: &str, limit: u64) -> io::Result<Vec<u8>> {
    let (version, reader) = read_cache_header(path)?;
    if version.to_string() != expected {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "different update version",
        ));
    }
    let mut bytes = Vec::new();
    reader.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "update cache too large",
        ));
    }
    Ok(bytes)
}

fn write_cached_installer(path: &Path, version: &str, bytes: &[u8]) -> io::Result<()> {
    if CACHE_HEADER_PREFIX.len() + version.len() + 1 > MAX_CACHE_HEADER_BYTES as usize
        || Version::parse(version).is_err()
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let directory = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(directory)?;
    let mut temp = tempfile::Builder::new()
        .prefix("pending-")
        .tempfile_in(directory)?;
    writeln!(temp, "{CACHE_HEADER_PREFIX}{version}")?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|error| error.error)?;
    Ok(())
}

fn discard_installed_cache(path: &Path, installed: &Version) -> io::Result<()> {
    let cached = match read_cache_header(path) {
        Ok((version, _)) => version,
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::InvalidData
            ) =>
        {
            return Ok(());
        }
        Err(error) => return Err(error),
    };
    if cached.cmp_precedence(installed).is_le() {
        fs::remove_file(path)?;
    }
    Ok(())
}

pub(crate) fn clean_cache_after_upgrade(app: &AppHandle, portable: bool) {
    if build_update_mode(portable) == Some("setup")
        && let Ok(path) = cache_path(app)
        && let Err(error) = discard_installed_cache(&path, &app.package_info().version)
    {
        log::warn!("Unable to clean the installed OneSync update: {error}");
    }
}

fn remove_cached_installer(app: &AppHandle) {
    if let Ok(path) = cache_path(app)
        && let Err(error) = fs::remove_file(path)
        && error.kind() != io::ErrorKind::NotFound
    {
        log::warn!("Unable to clean the OneSync update cache: {error}");
    }
}

#[derive(Default)]
pub(crate) struct UpdateState(tokio::sync::Mutex<Option<Update>>);

fn update_mode(
    package: Option<&str>,
    public_key: Option<&str>,
    debug: bool,
    runtime_portable: bool,
) -> Option<&'static str> {
    if debug || public_key.is_none_or(|key| key.trim().is_empty()) {
        return None;
    }
    match package {
        Some("setup") if !runtime_portable => Some("setup"),
        Some("setup" | "portable") => Some("portable"),
        _ => None,
    }
}

pub(crate) fn build_update_mode(portable: bool) -> Option<&'static str> {
    update_mode(
        option_env!("ONESYNC_OSS_UPDATE_PACKAGE"),
        PUBLIC_KEY,
        cfg!(debug_assertions),
        portable,
    )
}

fn is_newer_stable(current: &Version, available: &Version) -> bool {
    available.pre.is_empty()
        && available.build.is_empty()
        && available.cmp_precedence(current).is_gt()
}

fn expected_setup_url(version: &str) -> String {
    format!("{RELEASES}/download/v{version}/OneSync-{version}-win-x64-setup.exe")
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum UpdateCheck {
    Available { version: String },
    Unavailable(&'static str),
}

#[tauri::command]
pub(crate) async fn check_software_update(
    app: AppHandle,
    window: WebviewWindow,
    portable: State<'_, PortableInstall>,
    state: State<'_, UpdateState>,
    progress: Channel<InstallProgress>,
) -> Result<Option<UpdateCheck>, &'static str> {
    let Some(mode) = build_update_mode(portable.0) else {
        return Err("update_unavailable");
    };
    if window.label() != "main" {
        return Err("update_unavailable");
    }

    let mut offer = state.0.try_lock().map_err(|_| "update_busy")?;
    let updater = app
        .updater_builder()
        .pubkey(PUBLIC_KEY.unwrap_or_default().trim())
        .endpoints(vec![FEED.parse().expect("the OneSync feed is a fixed URL")])
        .and_then(|builder| {
            builder
                .timeout(Duration::from_secs(20))
                .restart_after_install(true)
                .version_comparator(|current, release| is_newer_stable(&current, &release.version))
                .build()
        })
        .map_err(|error| {
            log::warn!("Unable to initialize the update check: {error}");
            "update_check_failed"
        })?;

    match updater.check().await {
        Ok(Some(update)) => {
            if update.download_url.as_str() != expected_setup_url(&update.version) {
                return Err("update_check_failed");
            }
            let result = UpdateCheck::Available {
                version: update.version.clone(),
            };
            if mode == "setup" {
                let path = cache_path(&app)?;
                let cached =
                    read_cached_installer(&path, &update.version, MAX_CACHED_INSTALLER_BYTES)
                        .is_ok_and(|bytes| update.verify(&bytes).is_ok());
                if !cached {
                    let response = request_installer(&update).await.map_err(download_error)?;
                    cache_installer_response(&update, &path, response, |event| {
                        let _ = progress.send(event);
                    })
                    .await?;
                }
                *offer = Some(update);
            }
            Ok(Some(result))
        }
        Ok(None) => {
            *offer = None;
            if mode == "setup" {
                remove_cached_installer(&app);
            }
            Ok(None)
        }
        Err(Error::ReleaseNotFound) => {
            *offer = None;
            if mode == "setup" {
                remove_cached_installer(&app);
            }
            Ok(Some(UpdateCheck::Unavailable("unavailable")))
        }
        Err(error) => {
            log::warn!("Unable to check for OneSync updates: {error}");
            Err("update_check_failed")
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub(crate) enum InstallProgress {
    Downloading { percent: u8 },
    Verifying,
    Installing,
}

fn download_percent(received: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|&size| size > 0)?;
    // Wider arithmetic avoids overflow even if a response reports a very large size.
    Some((u128::from(received.min(total)) * 100 / u128::from(total)) as u8)
}

async fn read_installer_stream<B: AsRef<[u8]>>(
    body: impl Stream<Item = io::Result<B>>,
    content_length: Option<u64>,
    limit: usize,
    mut on_received: impl FnMut(u64),
) -> io::Result<Vec<u8>> {
    let too_large = || {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "installer exceeds the size limit",
        )
    };
    if content_length.is_some_and(|length| length > limit as u64) {
        return Err(too_large());
    }

    let mut body = std::pin::pin!(body);
    let mut bytes = Vec::new();
    while let Some(chunk) = body.next().await {
        let chunk = chunk?;
        let chunk = chunk.as_ref();
        let new_len = bytes
            .len()
            .checked_add(chunk.len())
            .filter(|&len| len <= limit)
            .ok_or_else(too_large)?;
        if new_len > bytes.capacity() {
            let capacity = new_len.max(bytes.capacity().saturating_mul(2)).min(limit);
            bytes
                .try_reserve_exact(capacity - bytes.len())
                .map_err(io::Error::other)?;
        }
        bytes.extend_from_slice(chunk);
        on_received(new_len as u64);
    }
    Ok(bytes)
}

fn download_error(error: Error) -> &'static str {
    log::warn!("Unable to download and verify the OneSync update: {error}");
    "update_download_failed"
}

async fn request_installer(update: &Update) -> Result<reqwest::Response, Error> {
    // The updater's own downloader has no size limit or fallible progress hook.
    // Use the same HTTP client and updater metadata, but bound the stream before verification.
    let mut headers = update.headers.clone();
    headers
        .entry(ACCEPT)
        .or_insert(HeaderValue::from_static("application/octet-stream"));
    let mut client = reqwest::Client::builder()
        .https_only(true)
        .user_agent(concat!("OneSync/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(300));
    if update.no_proxy {
        client = client.no_proxy();
    } else if let Some(proxy) = &update.proxy {
        client = client.proxy(reqwest::Proxy::all(proxy.as_str())?);
    }
    Ok(client
        .build()?
        .get(update.download_url.clone())
        .headers(headers)
        .send()
        .await
        .map_err(reqwest::Error::without_url)?)
}

async fn cache_installer_response(
    update: &Update,
    path: &Path,
    response: reqwest::Response,
    notify: impl FnMut(InstallProgress),
) -> Result<(), &'static str> {
    let bytes = verify_installer_response(update, response, notify)
        .await
        .map_err(download_error)?;
    write_cached_installer(path, &update.version, &bytes).map_err(|error| {
        log::warn!("Unable to cache the OneSync installer: {error}");
        "update_cache_unavailable"
    })
}

async fn verify_installer_response(
    update: &Update,
    response: reqwest::Response,
    mut notify: impl FnMut(InstallProgress),
) -> Result<Vec<u8>, Error> {
    if !response.status().is_success() {
        return Err(Error::Network(format!(
            "installer download returned status {}",
            response.status()
        )));
    }

    let total = response.content_length();
    let body = response
        .bytes_stream()
        .map(|chunk| chunk.map_err(|error| io::Error::other(error.without_url())));
    let mut last_percent = None;
    let bytes = read_installer_stream(
        body,
        total,
        MAX_CACHED_INSTALLER_BYTES as usize,
        |received| {
            if let Some(percent) = download_percent(received, total)
                && last_percent.is_none_or(|last| last < percent)
            {
                last_percent = Some(percent);
                notify(InstallProgress::Downloading { percent });
            }
        },
    )
    .await?;

    notify(InstallProgress::Verifying);
    // Preserve Tauri's checks for the configured public key and signed version.
    update.verify(&bytes)?;
    Ok(bytes)
}

#[tauri::command]
pub(crate) async fn install_software_update(
    window: WebviewWindow,
    portable: State<'_, PortableInstall>,
    state: State<'_, UpdateState>,
    sync_runs: State<'_, SyncRunRegistry>,
    sync_stats: State<'_, SyncStatsStore>,
    version: String,
    progress: Channel<InstallProgress>,
) -> Result<(), &'static str> {
    if window.label() != "main" || build_update_mode(portable.0) != Some("setup") {
        return Err("update_unavailable");
    }

    let offer = state.0.try_lock().map_err(|_| "update_busy")?;
    let update = offer
        .as_ref()
        .filter(|update| update.version == version)
        .ok_or("update_offer_expired")?;
    let reservation = sync_runs.reserve_update().ok_or("update_sync_running")?;
    let bytes = read_cached_installer(
        &cache_path(window.app_handle())?,
        &version,
        MAX_CACHED_INSTALLER_BYTES,
    )
    .map_err(|_| "update_offer_expired")?;
    let _ = progress.send(InstallProgress::Verifying);
    update.verify(&bytes).map_err(|_| "update_offer_expired")?;
    // The Windows updater exits directly after starting NSIS, bypassing the usual exit hook.
    sync_stats.flush().map_err(|error| {
        log::warn!("Unable to flush OneSync statistics before updating: {error}");
        "update_install_failed"
    })?;
    let _ = progress.send(InstallProgress::Installing);
    let result = update.install(bytes).map_err(|error| {
        log::warn!("Unable to start the OneSync installer: {error}");
        "update_install_failed"
    });
    drop(reservation);
    result
}

#[tauri::command]
pub(crate) fn open_software_releases(
    app: AppHandle,
    window: WebviewWindow,
    portable: State<'_, PortableInstall>,
) -> Result<(), &'static str> {
    if window.label() != "main" || build_update_mode(portable.0) != Some("portable") {
        return Err("update_unavailable");
    }
    app.opener()
        .open_url(RELEASES, None::<&str>)
        .map_err(|_| "update_open_failed")
}

#[cfg(test)]
mod tests;
