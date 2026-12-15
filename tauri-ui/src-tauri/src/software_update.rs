use std::time::Duration;

use semver::Version;
use serde::Serialize;
use tauri::{AppHandle, State, WebviewWindow, ipc::Channel};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::{PortableInstall, SyncRunRegistry, SyncStatsStore};

const RELEASES: &str = "https://github.com/phangiakhanhdev01/OneSync-OSS/releases";
const FEED: &str =
    "https://github.com/phangiakhanhdev01/OneSync-OSS/releases/latest/download/latest.json";
const PUBLIC_KEY: Option<&str> = option_env!("ONESYNC_OSS_UPDATER_PUBLIC_KEY");

#[derive(Default)]
pub(crate) struct UpdateState(tokio::sync::Mutex<Option<Update>>);

fn update_mode(
    package: Option<&str>,
    public_key: Option<&str>,
    debug: bool,
    runtime_portable: bool,
) -> Option<&'static str> {
    if debug || !public_key.is_some_and(|key| !key.trim().is_empty()) {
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
) -> Result<Option<UpdateCheck>, &'static str> {
    let Some(mode) = build_update_mode(portable.0) else {
        return Err("update_unavailable");
    };
    if window.label() != "main" {
        return Err("update_unavailable");
    }

    let mut offer = state.0.try_lock().map_err(|_| "update_busy")?;
    *offer = None;
    let updater = app
        .updater_builder()
        .pubkey(PUBLIC_KEY.unwrap_or_default().trim())
        .endpoints(vec![FEED.parse().expect("the OneSync feed is a fixed URL")])
        .and_then(|builder| {
            builder
                .timeout(Duration::from_secs(20))
                .version_comparator(|current, release| is_newer_stable(&current, &release.version))
                .build()
        })
        .map_err(|error| {
            log::warn!("Unable to initialize the update check: {error}");
            "update_check_failed"
        })?;

    match updater.check().await {
        Ok(Some(mut update)) => {
            if update.download_url.as_str() != expected_setup_url(&update.version) {
                return Err("update_check_failed");
            }
            let result = UpdateCheck::Available {
                version: update.version.clone(),
            };
            if mode == "setup" {
                update.timeout = Some(Duration::from_secs(300));
                *offer = Some(update);
            }
            Ok(Some(result))
        }
        Ok(None) => Ok(None),
        Err(Error::ReleaseNotFound) => Ok(Some(UpdateCheck::Unavailable("unavailable"))),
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

    let mut offer = state.0.try_lock().map_err(|_| "update_busy")?;
    if !offer
        .as_ref()
        .is_some_and(|update| update.version == version)
    {
        return Err("update_offer_expired");
    }
    let reservation = sync_runs.reserve_update().ok_or("update_sync_running")?;
    let update = offer.take().ok_or("update_offer_expired")?;
    let mut received = 0_u64;
    let mut last_percent = None;
    let outcome = update
        .download(
            |chunk, total| {
                received = received.saturating_add(chunk as u64);
                if let Some(percent) = download_percent(received, total)
                    && last_percent.is_none_or(|last| last < percent)
                {
                    last_percent = Some(percent);
                    let _ = progress.send(InstallProgress::Downloading { percent });
                }
            },
            || {
                let _ = progress.send(InstallProgress::Verifying);
            },
        )
        .await
        .map_err(|error| {
            log::warn!("Unable to download and verify the OneSync update: {error}");
            "update_install_failed"
        });
    let bytes = outcome?;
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
