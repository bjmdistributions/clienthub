//! R-779: Ecliptr keeps running with its window closed on a computer that holds a bank link, so the bank keeps
//! coming in. The window goes to the Ecliptr icon by the clock (the menu bar on a Mac), which has Open and Quit.
//! Nothing here reads or writes data: whether this computer holds a bank link is asked of the caller.

use tauri::{Emitter, Manager};

/// R-779: bring the main window back (from the tray, or from behind) and give it the keyboard. When it had been
/// closed to the tray the screen is told, so an update that was waiting installs as it does when Ecliptr is opened.
pub fn show_main(app: &tauri::AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let was_hidden = !w.is_visible().unwrap_or(true);
    let _ = w.show();
    let _ = w.unminimize();
    let _ = w.set_focus();
    if was_hidden { let _ = app.emit("ecliptr-opened", ()); }
}

/// R-779: the Ecliptr icon by the clock (the menu bar on a Mac), with Open and Quit. Made once. False when it could
/// not be made, and then the window is never closed to it.
fn ensure_tray(app: &tauri::AppHandle) -> bool {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    if app.tray_by_id("main").is_some() { return true; }
    let made = (|| -> tauri::Result<()> {
        let open = MenuItem::with_id(app, "open", "Open Ecliptr", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "quit", "Quit Ecliptr", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&open, &quit])?;
        let mut tray = TrayIconBuilder::with_id("main")
            .tooltip("Ecliptr")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, e| match e.id().as_ref() {
                "open" => show_main(app),
                "quit" => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, e| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                    show_main(tray.app_handle());
                }
            });
        if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
        tray.build(app)?;
        Ok(())
    })();
    if let Err(e) = &made { tracing::warn!("the tray icon could not be made, so closing the window quits as before: {e}"); }
    made.is_ok()
}

/// A close of the main window is turned into a hide when this computer keeps pulling the bank and the icon is
/// there to bring the window back. True when it was; false leaves the close alone, and Ecliptr quits as before.
pub fn close_to_tray(window: &tauri::Window, api: &tauri::CloseRequestApi, keeps_pulling: impl FnOnce() -> bool) -> bool {
    if window.label() != "main" || !keeps_pulling() || !ensure_tray(window.app_handle()) { return false; }
    api.prevent_close();
    let _ = window.hide();
    true
}
