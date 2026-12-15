// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(windows)]
    {
        let mut args = std::env::args_os().skip(1);
        if args.next().as_deref() == Some(std::ffi::OsStr::new("--uninstall-delete-onesync-data")) {
            let cleanup_succeeded =
                args.next().is_none() && app_lib::uninstall_setup_data().is_ok();
            std::process::exit(if cleanup_succeeded { 0 } else { 1 });
        }
    }
    app_lib::run();
}
