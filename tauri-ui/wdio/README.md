# Tauri WebDriver tests

Run the isolated Windows desktop flows from `tauri-ui` with `npm run test:wdio`.

The runner builds the frontend and a debug, no-bundle Tauri executable, then starts it through the WebDriver service. It creates temporary source, destination, and portable-data folders and removes them after the run.

The tests cover the persistent application status bar, Overview metrics, page navigation, profile creation, a real Rust sync copy, and starting and pausing background sync.

The WDIO Rust plugin, `wdio-test` Cargo feature, `tauri.wdio.conf.json` override, and WDIO capability are test-build only. Normal builds do not enable the plugin, expose `window.__TAURI__`, or grant WDIO commands.

Responsive cases request exact WebView dimensions and move the native window to the center of a real Windows monitor work area. They prefer the current monitor when it fits and can move to another monitor if needed. Positions can be negative on monitors to the left of or above the primary display. Native monitor DPI is used to convert from CSS-pixel viewports, and Windows' visible DWM frame is checked, without its invisible resize margins.

If no monitor can physically fit a responsive matrix case, the runner logs an explicit `[wdio-viewport] SKIP` with the requested dimensions and detected work areas. The separately named 1440×780 Overview case still runs if the original 1440×1200 matrix case is physically unsupported. A separately measured 1880×780 pagination case runs when exact 1920×780 cannot fit the visible frame. A resize that should fit but cannot be verified fails with its native and WebView measurements rather than silently reducing the test size. Run pure placement tests with `npx vitest run wdio/viewport.test.mjs`.
