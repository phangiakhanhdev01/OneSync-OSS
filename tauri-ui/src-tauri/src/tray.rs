#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TrayLabels {
    pub window_toggle: String,
    pub running: String,
    pub remote_access: String,
    pub tooltip: String,
    pub quit: String,
}

#[cfg(desktop)]
const APP_ICON_IDLE: &[u8] = include_bytes!("../icons/onesync.png");
#[cfg(desktop)]
const APP_ICON_RUNNING: &[u8] = include_bytes!("../icons/onesync-running.png");
#[cfg(desktop)]
const TRAY_ICON_IDLE: &[u8] = include_bytes!("../icons/tray-idle/16x16.png");
#[cfg(desktop)]
const TRAY_ICON_RUNNING: &[u8] = include_bytes!("../icons/tray-syncing/16x16.png");

#[cfg(all(desktop, windows))]
const SETUP_TRAY_GUID: u128 = 0xe4b2_b9e1_7f3a_4d60_9c81_6a2d_5f04_b732;

#[cfg(all(desktop, windows))]
fn windows_tray_guid(portable: bool) -> u128 {
    // Preserve the Setup pin; Portable has its own single-instance identity.
    if portable {
        0x7e61_e3a6_05ed_4113_a2cb_e0ad_72ac_7649
    } else {
        SETUP_TRAY_GUID
    }
}

#[cfg(all(desktop, windows))]
thread_local! {
    static WINDOWS_TRAY_ICON: std::cell::RefCell<Option<tray_icon::TrayIcon>> = const {
        std::cell::RefCell::new(None)
    };
    static WINDOWS_TRAY_REFRESH_STATE: std::cell::RefCell<Option<WindowsTrayRefreshState>> = const {
        std::cell::RefCell::new(None)
    };
}

#[cfg(all(desktop, windows))]
#[derive(Clone, Debug, PartialEq, Eq)]
struct WindowsTrayRefreshState {
    labels: TrayLabels,
    syncing: bool,
}

#[cfg(all(desktop, windows))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct WindowsTrayRefreshChanges {
    icon: bool,
    tooltip: bool,
    menu: bool,
}

#[cfg(all(desktop, windows))]
fn windows_tray_refresh_changes(
    previous: Option<&WindowsTrayRefreshState>,
    next: &WindowsTrayRefreshState,
) -> WindowsTrayRefreshChanges {
    let Some(previous) = previous else {
        return WindowsTrayRefreshChanges {
            icon: true,
            tooltip: true,
            menu: true,
        };
    };

    WindowsTrayRefreshChanges {
        icon: previous.syncing != next.syncing,
        tooltip: previous.labels.tooltip != next.labels.tooltip,
        menu: previous.labels != next.labels,
    }
}

#[cfg(desktop)]
fn app_icon_bytes(syncing: bool) -> &'static [u8] {
    if syncing {
        APP_ICON_RUNNING
    } else {
        APP_ICON_IDLE
    }
}

#[cfg(desktop)]
fn tray_icon_bytes(syncing: bool) -> &'static [u8] {
    if syncing {
        TRAY_ICON_RUNNING
    } else {
        TRAY_ICON_IDLE
    }
}

pub(crate) fn build_tray_labels(
    language: Option<&str>,
    window_visible: bool,
    running_profiles: usize,
) -> TrayLabels {
    build_tray_labels_with_remote(language, window_visible, running_profiles, false)
}

fn build_tray_labels_with_remote(
    language: Option<&str>,
    window_visible: bool,
    running_profiles: usize,
    remote_access_enabled: bool,
) -> TrayLabels {
    let sync_status = if language == Some("vi") {
        match running_profiles {
            0 => "Không có hồ sơ đang hoạt động".to_string(),
            1 => "1 hồ sơ đang hoạt động".to_string(),
            count => format!("{count} hồ sơ đang hoạt động"),
        }
    } else {
        match running_profiles {
            0 => "No sync profiles running".to_string(),
            1 => "1 sync profile running".to_string(),
            count => format!("{count} sync profiles running"),
        }
    };
    let remote_access = if language == Some("vi") {
        if remote_access_enabled {
            "Truy cập từ xa đang bật".to_string()
        } else {
            "Truy cập từ xa đang tắt".to_string()
        }
    } else {
        if remote_access_enabled {
            "Remote access on".to_string()
        } else {
            "Remote access off".to_string()
        }
    };
    let tooltip = if running_profiles == 0 && !remote_access_enabled {
        "OneSync".to_string()
    } else {
        let status = if remote_access_enabled {
            format!("{sync_status} · {remote_access}")
        } else {
            sync_status.clone()
        };
        format!("OneSync — {status}")
    };

    if language == Some("vi") {
        TrayLabels {
            window_toggle: if window_visible {
                "Ẩn cửa sổ".to_string()
            } else {
                "Hiện cửa sổ".to_string()
            },
            running: sync_status,
            remote_access,
            tooltip,
            quit: "Thoát OneSync".to_string(),
        }
    } else {
        TrayLabels {
            window_toggle: if window_visible {
                "Hide window".to_string()
            } else {
                "Show window".to_string()
            },
            running: sync_status,
            remote_access,
            tooltip,
            quit: "Quit OneSync".to_string(),
        }
    }
}

pub(crate) fn should_hide_on_close(start_in_tray: bool) -> bool {
    start_in_tray
}

#[cfg(desktop)]
pub(crate) const TRAY_ID: &str = "com.onesync.desktop";

#[cfg(all(desktop, not(windows)))]
#[derive(Clone)]
pub(crate) struct TrayState(pub tauri::tray::TrayIcon);

#[cfg(all(desktop, not(windows)))]
fn build_menu(
    manager: &impl tauri::Manager<tauri::Wry>,
    labels: &TrayLabels,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItem};

    let running = MenuItem::new(manager, &labels.running, false, None::<&str>)?;
    let remote_access = MenuItem::new(manager, &labels.remote_access, false, None::<&str>)?;
    MenuBuilder::new(manager)
        .text("toggle-window", &labels.window_toggle)
        .separator()
        .item(&running)
        .item(&remote_access)
        .separator()
        .text("quit", &labels.quit)
        .build()
}

#[cfg(desktop)]
fn show_main_window(app: &tauri::AppHandle<tauri::Wry>) {
    use tauri::Manager;

    if let Some(window) = app.get_webview_window("main") {
        if let Err(error) = window.show() {
            log::error!("Unable to show the OneSync main window from the tray: {error}");
        }
        if let Err(error) = window.unminimize() {
            log::warn!("Unable to unminimize the OneSync main window from the tray: {error}");
        }
        if let Err(error) = window.set_focus() {
            log::warn!("Unable to focus the OneSync main window from the tray: {error}");
        }
    } else {
        log::error!("Unable to restore OneSync from the tray because the main window is missing");
    }
}

#[cfg(desktop)]
fn refresh_menu(app: &tauri::AppHandle<tauri::Wry>) {
    use tauri::Manager;

    let sync_runs = app.state::<crate::SyncRunRegistry>().inner().clone();
    crate::refresh_tray(app, &sync_runs);
}

#[cfg(all(desktop, windows))]
fn windows_icon(bytes: &[u8]) -> std::io::Result<tray_icon::Icon> {
    let image = tauri::image::Image::from_bytes(bytes).map_err(std::io::Error::other)?;
    tray_icon::Icon::from_rgba(image.rgba().to_vec(), image.width(), image.height())
        .map_err(std::io::Error::other)
}

#[cfg(all(desktop, windows))]
fn build_windows_menu(labels: &TrayLabels) -> std::io::Result<tray_icon::menu::Menu> {
    use tray_icon::menu::{Menu, MenuItem, PredefinedMenuItem};

    let window_toggle = MenuItem::with_id("toggle-window", &labels.window_toggle, true, None);
    let running = MenuItem::with_id("running", &labels.running, false, None);
    let remote_access = MenuItem::with_id("remote-access", &labels.remote_access, false, None);
    let quit = MenuItem::with_id("quit", &labels.quit, true, None);
    let first_separator = PredefinedMenuItem::separator();
    let second_separator = PredefinedMenuItem::separator();
    Menu::with_items(&[
        &window_toggle,
        &first_separator,
        &running,
        &remote_access,
        &second_separator,
        &quit,
    ])
    .map_err(std::io::Error::other)
}

#[cfg(all(desktop, windows))]
fn build_windows_tray(
    labels: &TrayLabels,
    syncing: bool,
    portable: bool,
) -> std::io::Result<tray_icon::TrayIcon> {
    tray_icon::TrayIconBuilder::new()
        .with_id(TRAY_ID)
        .with_guid(windows_tray_guid(portable))
        .with_icon(windows_icon(tray_icon_bytes(syncing))?)
        .with_tooltip(labels.tooltip.as_str())
        .with_menu(Box::new(build_windows_menu(labels)?))
        .with_menu_on_left_click(false)
        .build()
        .map_err(std::io::Error::other)
}

#[cfg(all(desktop, windows))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WindowsTrayMenuAction {
    ToggleWindow,
    Quit,
}

#[cfg(all(desktop, windows))]
fn windows_tray_menu_action(item_id: &str) -> Option<WindowsTrayMenuAction> {
    match item_id {
        "toggle-window" => Some(WindowsTrayMenuAction::ToggleWindow),
        "quit" => Some(WindowsTrayMenuAction::Quit),
        _ => None,
    }
}

#[cfg(all(desktop, windows))]
fn should_restore_from_tray_click(
    tray_id: &str,
    is_left_button: bool,
    button_released: bool,
    is_double_click: bool,
) -> bool {
    tray_id == TRAY_ID && is_left_button && (button_released || is_double_click)
}

#[cfg(all(desktop, windows))]
// The custom Windows icon preserves OneSync's stable tray GUID. Tauri owns tray-icon's
// process-wide event handlers, so route its RunEvents instead of registering handlers here.
pub(crate) fn handle_run_event(app: &tauri::AppHandle<tauri::Wry>, event: &tauri::RunEvent) {
    use tauri::Manager;
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};

    match event {
        tauri::RunEvent::MenuEvent(event) => {
            match windows_tray_menu_action(event.id().as_ref()) {
                Some(WindowsTrayMenuAction::ToggleWindow) => {
                    if let Some(window) = app.get_webview_window("main") {
                        match window.is_visible() {
                            Ok(true) => {
                                if let Err(error) = window.hide() {
                                    log::error!("Unable to hide the OneSync main window: {error}");
                                }
                            }
                            Ok(false) | Err(_) => show_main_window(app),
                        }
                    } else {
                        log::error!(
                            "Unable to toggle the OneSync main window because it is missing"
                        );
                    }
                }
                Some(WindowsTrayMenuAction::Quit) => app.exit(0),
                None => return,
            }
            refresh_menu(app);
        }
        tauri::RunEvent::TrayIconEvent(event) => {
            let should_restore = match event {
                TrayIconEvent::Click {
                    id,
                    button,
                    button_state,
                    ..
                } => should_restore_from_tray_click(
                    id.as_ref(),
                    *button == MouseButton::Left,
                    *button_state == MouseButtonState::Up,
                    false,
                ),
                TrayIconEvent::DoubleClick { id, button, .. } => should_restore_from_tray_click(
                    id.as_ref(),
                    *button == MouseButton::Left,
                    true,
                    true,
                ),
                TrayIconEvent::Enter { .. }
                | TrayIconEvent::Move { .. }
                | TrayIconEvent::Leave { .. } => false,
                _ => false,
            };
            if should_restore {
                show_main_window(app);
                refresh_menu(app);
            }
        }
        _ => {}
    }
}

#[cfg(all(desktop, windows))]
pub(crate) fn install(
    app: &mut tauri::App<tauri::Wry>,
    language: Option<&str>,
    running_profiles: usize,
) -> tauri::Result<()> {
    use tauri::Manager;

    let visible = app
        .get_webview_window("main")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false);
    let labels = build_tray_labels(language, visible, running_profiles);
    let refresh_state = WindowsTrayRefreshState {
        labels: labels.clone(),
        syncing: running_profiles > 0,
    };
    let tray = build_windows_tray(
        &labels,
        refresh_state.syncing,
        app.state::<crate::PortableInstall>().0,
    )?;
    let tray_registered = tray.rect().is_some();
    WINDOWS_TRAY_ICON.with(|state| state.replace(Some(tray)));
    WINDOWS_TRAY_REFRESH_STATE.with(|state| {
        state.replace(tray_registered.then_some(refresh_state));
    });
    Ok(())
}

#[cfg(all(desktop, not(windows)))]
pub(crate) fn install(
    app: &mut tauri::App<tauri::Wry>,
    language: Option<&str>,
    running_profiles: usize,
) -> tauri::Result<()> {
    use tauri::Manager;
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let visible = app
        .get_webview_window("main")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false);
    let labels = build_tray_labels(language, visible, running_profiles);
    let menu = build_menu(app, &labels)?;
    let icon = tauri::image::Image::from_bytes(tray_icon_bytes(false))?;
    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip(labels.tooltip.clone())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "toggle-window" => {
                if let Some(window) = app.get_webview_window("main") {
                    if window.is_visible().unwrap_or(false) {
                        let _ = window.hide();
                    } else {
                        show_main_window(app);
                    }
                }
                refresh_menu(app);
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                show_main_window(app);
                refresh_menu(app);
            }
        })
        .build(app)?;
    app.manage(TrayState(tray));
    Ok(())
}

#[cfg(all(desktop, windows))]
pub(crate) fn refresh(
    app: &tauri::AppHandle<tauri::Wry>,
    language: Option<&str>,
    running_profiles: usize,
    remote_access_enabled: bool,
) -> tauri::Result<()> {
    use tauri::Manager;

    let visible = app
        .get_webview_window("main")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false);
    let next_state = WindowsTrayRefreshState {
        labels: build_tray_labels_with_remote(
            language,
            visible,
            running_profiles,
            remote_access_enabled,
        ),
        syncing: running_profiles > 0,
    };
    let app_handle = app.clone();
    app.run_on_main_thread(move || {
        let previous_state = WINDOWS_TRAY_REFRESH_STATE.with(|state| state.borrow().clone());
        let changes = windows_tray_refresh_changes(previous_state.as_ref(), &next_state);
        if changes == WindowsTrayRefreshChanges::default() {
            return;
        }

        let update_result = WINDOWS_TRAY_ICON.with(|state| {
            let tray = state.borrow();
            let Some(tray) = tray.as_ref() else {
                return Err(std::io::Error::other("OneSync tray icon is unavailable"));
            };
            if changes.icon {
                tray.set_icon(Some(windows_icon(tray_icon_bytes(next_state.syncing))?))
                    .map_err(|error| {
                        std::io::Error::other(format!("tray icon update failed: {error}"))
                    })?;
            }
            if changes.tooltip {
                tray.set_tooltip(Some(next_state.labels.tooltip.as_str()))
                    .map_err(|error| {
                        std::io::Error::other(format!("tray tooltip update failed: {error}"))
                    })?;
            }
            if changes.menu {
                tray.set_menu(Some(Box::new(build_windows_menu(&next_state.labels)?)));
            }
            if changes.icon
                && let Some(window) = app_handle.get_webview_window("main")
            {
                let icon = tauri::image::Image::from_bytes(app_icon_bytes(next_state.syncing))
                    .map_err(std::io::Error::other)?;
                if let Err(error) = window.set_icon(icon) {
                    log::warn!("Unable to update the OneSync window icon: {error}");
                }
            }
            Ok::<(), std::io::Error>(())
        });
        if let Err(error) = update_result {
            log::error!(
                "Unable to update the OneSync tray state ({error}); rebuilding the tray icon"
            );
            let old_tray = WINDOWS_TRAY_ICON.with(|state| state.borrow_mut().take());
            drop(old_tray);

            match build_windows_tray(
                &next_state.labels,
                next_state.syncing,
                app_handle.state::<crate::PortableInstall>().0,
            ) {
                Ok(tray) => {
                    let registered = tray.rect().is_some();
                    WINDOWS_TRAY_ICON.with(|state| state.replace(Some(tray)));
                    WINDOWS_TRAY_REFRESH_STATE.with(|state| state.replace(Some(next_state)));
                    if registered {
                        log::warn!("Recovered the OneSync tray icon after recreating it");
                    } else {
                        log::warn!(
                            "Recreated the OneSync tray icon; Windows has not registered it yet"
                        );
                    }
                }
                Err(rebuild_error) => {
                    WINDOWS_TRAY_REFRESH_STATE.with(|state| state.replace(None));
                    log::error!("Unable to recreate the OneSync tray icon: {rebuild_error}");
                }
            }
        } else {
            WINDOWS_TRAY_REFRESH_STATE.with(|state| state.replace(Some(next_state)));
        }
    })
}

#[cfg(all(desktop, not(windows)))]
pub(crate) fn refresh(
    app: &tauri::AppHandle<tauri::Wry>,
    language: Option<&str>,
    running_profiles: usize,
    remote_access_enabled: bool,
) -> tauri::Result<()> {
    use tauri::Manager;

    let visible = app
        .get_webview_window("main")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false);
    let labels =
        build_tray_labels_with_remote(language, visible, running_profiles, remote_access_enabled);
    let menu = build_menu(app, &labels)?;
    let tray = app.state::<TrayState>().0.clone();
    let syncing = running_profiles > 0;
    tray.set_icon(Some(tauri::image::Image::from_bytes(tray_icon_bytes(
        syncing,
    ))?))?;
    tray.set_tooltip(Some(&labels.tooltip))?;
    if let Some(window) = app.get_webview_window("main") {
        let icon = tauri::image::Image::from_bytes(app_icon_bytes(syncing))?;
        if let Err(error) = window.set_icon(icon) {
            log::warn!("Unable to update the OneSync window icon: {error}");
        }
    }
    tray.set_menu(Some(menu))
}

#[cfg(test)]
mod tests {
    #[cfg(all(desktop, windows))]
    use super::{
        TRAY_ID, WindowsTrayMenuAction, should_restore_from_tray_click, windows_icon,
        windows_tray_menu_action,
    };
    use super::{
        TrayLabels, app_icon_bytes, build_tray_labels, should_hide_on_close, tray_icon_bytes,
    };

    #[test]
    fn close_action_matches_start_in_tray_preference() {
        assert!(should_hide_on_close(true));
        assert!(!should_hide_on_close(false));
    }

    #[test]
    fn tray_labels_follow_saved_language() {
        assert_eq!(
            build_tray_labels(Some("en"), false, 0),
            TrayLabels {
                window_toggle: "Show window".to_string(),
                running: "No sync profiles running".to_string(),
                remote_access: "Remote access off".to_string(),
                tooltip: "OneSync".to_string(),
                quit: "Quit OneSync".to_string(),
            }
        );
        assert_eq!(
            build_tray_labels(Some("vi"), true, 0),
            TrayLabels {
                window_toggle: "Ẩn cửa sổ".to_string(),
                running: "Không có hồ sơ đang hoạt động".to_string(),
                remote_access: "Truy cập từ xa đang tắt".to_string(),
                tooltip: "OneSync".to_string(),
                quit: "Thoát OneSync".to_string(),
            }
        );
    }

    #[test]
    fn tray_running_label_uses_profile_count() {
        assert_eq!(
            build_tray_labels(Some("en"), false, 1).running,
            "1 sync profile running"
        );
        assert_eq!(
            build_tray_labels(Some("en"), false, 3).running,
            "3 sync profiles running"
        );
        assert_eq!(
            build_tray_labels(Some("vi"), false, 2).running,
            "2 hồ sơ đang hoạt động"
        );
        assert_eq!(
            build_tray_labels(Some("en"), false, 2).tooltip,
            "OneSync — 2 sync profiles running"
        );
        assert_eq!(
            build_tray_labels(Some("vi"), false, 2).tooltip,
            "OneSync — 2 hồ sơ đang hoạt động"
        );
    }

    #[test]
    fn tray_shows_when_remote_view_is_active() {
        let labels = super::build_tray_labels_with_remote(Some("en"), false, 0, true);
        assert_eq!(labels.running, "No sync profiles running");
        assert_eq!(labels.remote_access, "Remote access on");
        assert_eq!(
            labels.tooltip,
            "OneSync — No sync profiles running · Remote access on"
        );

        let labels = super::build_tray_labels_with_remote(Some("vi"), false, 2, true);
        assert_eq!(labels.running, "2 hồ sơ đang hoạt động");
        assert_eq!(labels.remote_access, "Truy cập từ xa đang bật");
        assert!(labels.tooltip.contains("Truy cập từ xa đang bật"));

        let disabled = super::build_tray_labels_with_remote(Some("en"), false, 0, false);
        assert_eq!(disabled.remote_access, "Remote access off");
        assert_eq!(disabled.tooltip, "OneSync");
    }

    #[cfg(all(desktop, windows))]
    #[test]
    fn windows_tray_click_and_menu_events_request_window_restore() {
        assert!(should_restore_from_tray_click(TRAY_ID, true, true, false));
        assert!(should_restore_from_tray_click(TRAY_ID, true, false, true));
        assert!(!should_restore_from_tray_click(TRAY_ID, true, false, false));
        assert!(!should_restore_from_tray_click(TRAY_ID, false, true, false));
        assert!(!should_restore_from_tray_click(
            "another-tray",
            true,
            true,
            false
        ));

        assert_eq!(windows_tray_menu_action("open"), None);
        assert_eq!(
            windows_tray_menu_action("toggle-window"),
            Some(WindowsTrayMenuAction::ToggleWindow)
        );
        assert_eq!(
            windows_tray_menu_action("quit"),
            Some(WindowsTrayMenuAction::Quit)
        );
        assert_eq!(windows_tray_menu_action("unknown"), None);
    }

    #[cfg(all(desktop, windows))]
    #[test]
    fn first_windows_tray_refresh_updates_icon_tooltip_and_menu() {
        let next = super::WindowsTrayRefreshState {
            labels: build_tray_labels(Some("en"), false, 0),
            syncing: false,
        };

        assert_eq!(
            super::windows_tray_refresh_changes(None, &next),
            super::WindowsTrayRefreshChanges {
                icon: true,
                tooltip: true,
                menu: true,
            }
        );
    }

    #[cfg(all(desktop, windows))]
    #[test]
    fn language_change_refreshes_idle_menu_without_replacing_icon_or_tooltip() {
        let previous = super::WindowsTrayRefreshState {
            labels: build_tray_labels(Some("en"), false, 0),
            syncing: false,
        };
        let next = super::WindowsTrayRefreshState {
            labels: build_tray_labels(Some("vi"), false, 0),
            syncing: false,
        };

        assert_eq!(
            super::windows_tray_refresh_changes(Some(&previous), &next),
            super::WindowsTrayRefreshChanges {
                icon: false,
                tooltip: false,
                menu: true,
            }
        );
    }

    #[cfg(all(desktop, windows))]
    #[test]
    fn windows_icon_decodes_png_and_rejects_invalid_image_data() {
        assert!(windows_icon(tray_icon_bytes(false)).is_ok());
        assert!(windows_icon(b"not a PNG image").is_err());
    }

    #[test]
    fn app_and_tray_icons_follow_sync_state() {
        assert_ne!(app_icon_bytes(false), app_icon_bytes(true));
        assert_ne!(tray_icon_bytes(false), tray_icon_bytes(true));
        assert!(tray_icon_bytes(false).starts_with(b"\x89PNG\r\n\x1a\n"));
        assert!(tray_icon_bytes(true).starts_with(b"\x89PNG\r\n\x1a\n"));
        assert_eq!(png_dimensions(tray_icon_bytes(false)), (16, 16));
        assert_eq!(png_dimensions(tray_icon_bytes(true)), (16, 16));
    }

    fn png_dimensions(bytes: &[u8]) -> (u32, u32) {
        (
            u32::from_be_bytes(bytes[16..20].try_into().unwrap()),
            u32::from_be_bytes(bytes[20..24].try_into().unwrap()),
        )
    }

    #[cfg(windows)]
    #[test]
    fn setup_tray_guid_preserves_the_electron_identity_but_portable_is_distinct() {
        assert_ne!(
            super::windows_tray_guid(true),
            super::windows_tray_guid(false)
        );
        assert_eq!(
            super::windows_tray_guid(false),
            0xe4b2_b9e1_7f3a_4d60_9c81_6a2d_5f04_b732
        );
    }

    #[cfg(all(desktop, windows))]
    mod windows_refresh_tests {
        use super::super::{
            WindowsTrayRefreshChanges, WindowsTrayRefreshState, build_tray_labels,
            windows_tray_refresh_changes,
        };

        #[test]
        fn unchanged_preferences_do_not_touch_the_shell_tray() {
            let state = WindowsTrayRefreshState {
                labels: build_tray_labels(Some("en"), true, 0),
                syncing: false,
            };

            assert_eq!(
                windows_tray_refresh_changes(Some(&state), &state),
                WindowsTrayRefreshChanges::default()
            );
        }

        #[test]
        fn window_visibility_change_updates_only_the_menu() {
            let previous = WindowsTrayRefreshState {
                labels: build_tray_labels(Some("en"), false, 0),
                syncing: false,
            };
            let next = WindowsTrayRefreshState {
                labels: build_tray_labels(Some("en"), true, 0),
                syncing: false,
            };

            assert_eq!(
                windows_tray_refresh_changes(Some(&previous), &next),
                WindowsTrayRefreshChanges {
                    icon: false,
                    tooltip: false,
                    menu: true,
                }
            );
        }

        #[test]
        fn sync_transition_updates_icon_tooltip_and_menu() {
            let previous = WindowsTrayRefreshState {
                labels: build_tray_labels(Some("en"), true, 0),
                syncing: false,
            };
            let next = WindowsTrayRefreshState {
                labels: build_tray_labels(Some("en"), true, 1),
                syncing: true,
            };

            assert_eq!(
                windows_tray_refresh_changes(Some(&previous), &next),
                WindowsTrayRefreshChanges {
                    icon: true,
                    tooltip: true,
                    menu: true,
                }
            );
        }

        #[test]
        fn remote_access_transition_updates_status_rows_and_tooltip_without_syncing_icon() {
            let previous = WindowsTrayRefreshState {
                labels: super::super::build_tray_labels_with_remote(Some("en"), true, 0, false),
                syncing: false,
            };
            let next = WindowsTrayRefreshState {
                labels: super::super::build_tray_labels_with_remote(Some("en"), true, 0, true),
                syncing: false,
            };

            assert_eq!(
                windows_tray_refresh_changes(Some(&previous), &next),
                WindowsTrayRefreshChanges {
                    icon: false,
                    tooltip: true,
                    menu: true,
                }
            );
        }
    }
}
