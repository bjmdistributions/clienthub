#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod bank_declined;
mod bank_proof;
mod account_statement;
mod account_looks;
mod chart;
mod bank_dedup;
mod bank_feed;
mod bank_waiting;
mod tray;
mod personal;
mod ein_lock;
mod bank_flags;
mod carrier_paid;
mod paid_by_link;
mod bank_near_dup;
mod bank_learn;
mod bank_import;
mod bills;
mod brief_mail;
mod inbox_push;
mod bills_core;
// R-566 mass edit of lots (byte-identical in clienthub-api).
mod lot_bulk;
mod checkups;
mod commands;
// R-441 company documents (admin only; stored on the server, copied locally).
mod company_docs;
mod csv_import;
mod db;
mod email;
mod employees;
mod facebook;
mod form_parser;
mod geocode;
mod google_contacts;
mod invoice;
mod lot_engine;
mod lot_export_pdf;
mod lot_import;
mod lot_store;
mod manifest;
mod manifest_images;
mod manifest_split;
mod manifest_store;
mod manifest_category;
mod deal_label;
mod deal_export;
mod oauth_flow;
mod plaid;
mod client_statement;
mod release_letter;
mod purchase_order;
mod sheet_clone;
mod sheet_writeback;
mod bank_backup;
mod signup_rules;
mod netsync;
mod sync;
mod sync_crypto;
mod secret_store;
mod show_packing;
mod shipments;
mod freight;
mod outreach;
mod noca_pump;
mod deal_files;
mod warehouse;
mod warehouse_core;
mod pallet_fit;
mod case_core;
mod count_core;
// R-757: a deal resold to another client and the chain it makes (resale_core.rs is byte-identical on the server).
mod resale_core;
mod count_import;
// R-768: Export manifest on the map (pallet_manifest.rs is byte-identical on the server).
mod pallet_manifest;
// R-550: the floor plan. floor_core.rs is byte-identical on the server (`snap` is the drag rule the
// screens copy, so it is not called from Rust).
#[allow(dead_code)]
mod floor_core;
mod warehouse_floors;
mod warehouse_loads;
// R-488: what a product or a delivery cost, and each order's share on its deal (buy_core.rs is
// byte-identical on the server).
mod buy_core;
mod warehouse_buys;
// R-577: who gets paid what from a deal, as lines that add up to the net. payout_core.rs is
// byte-identical on the server, where the ledger runs; the desktop keeps its copy tested beside it.
// payout_ledger.rs is the door to the server's ledger.
#[allow(dead_code)]
mod payout_core;
mod payout_ledger;
mod books;
mod customer_portal;
mod template;

use commands::*;
use tauri::Manager;
use tauri_plugin_notification::NotificationExt;

/// Append a startup/diagnostic message to a log file the user can send us when
/// the app fails to launch. Best-effort: tries the OS app-data dir, falls back
/// to the home dir, and never panics itself.
fn write_startup_log(msg: &str) {
    let base = dirs_next_data_dir().unwrap_or_else(std::env::temp_dir);
    let dir = base.join("com.bjmdistributions.clienthub");
    let _ = std::fs::create_dir_all(&dir);
    let line = format!("[{}] {}\n", chrono::Utc::now().to_rfc3339(), msg);
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("startup-error.log")) {
        let _ = f.write_all(line.as_bytes());
    }
}

const LOG_PREFIX: &str = "ecliptr-";
const LOG_KEEP_DAYS: i64 = 7;

/// Daily-rolling `tracing` log kept next to the DB. Release builds are
/// `windows_subsystem = "windows"`, so the subscriber's default stdout writer
/// goes nowhere and every tracing site in the app is invisible — including sync
/// failures. Old day-files are pruned so this can't grow without bound.
struct DailyLog {
    dir: std::path::PathBuf,
    /// (day, open file) — replaced as a pair when the date rolls over.
    current: std::sync::Mutex<Option<(String, std::fs::File)>>,
}

fn log_day_stamp() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn open_log_day(dir: &std::path::Path, day: &str) -> Option<std::fs::File> {
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(format!("{LOG_PREFIX}{day}.log")))
        .ok()
}

/// Delete day-files older than `LOG_KEEP_DAYS`. The `%Y-%m-%d` stamp sorts
/// lexically, so a string compare against the cutoff is enough.
fn prune_logs(dir: &std::path::Path) {
    let cutoff = (chrono::Local::now() - chrono::Duration::days(LOG_KEEP_DAYS))
        .format("%Y-%m-%d")
        .to_string();
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if let Some(day) = name.strip_prefix(LOG_PREFIX).and_then(|s| s.strip_suffix(".log")) {
            if day < cutoff.as_str() {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

impl DailyLog {
    /// `None` when the dir can't be written — the caller then keeps the previous
    /// stdout-only behaviour rather than failing startup.
    fn open(dir: &std::path::Path) -> Option<Self> {
        let day = log_day_stamp();
        let f = open_log_day(dir, &day)?;
        prune_logs(dir);
        Some(DailyLog {
            dir: dir.to_path_buf(),
            current: std::sync::Mutex::new(Some((day, f))),
        })
    }
}

impl std::io::Write for &DailyLog {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let day = log_day_stamp();
        // A poisoned lock or a failed write must never take the app down over a
        // log line, so both degrade to dropping the line.
        let mut cur = self.current.lock().unwrap_or_else(|e| e.into_inner());
        if cur.as_ref().map_or(true, |(d, _)| *d != day) {
            prune_logs(&self.dir);
            *cur = open_log_day(&self.dir, &day).map(|f| (day, f));
        }
        match cur.as_mut() {
            Some((_, f)) => f.write(buf).or(Ok(buf.len())),
            None => Ok(buf.len()),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        let mut cur = self.current.lock().unwrap_or_else(|e| e.into_inner());
        match cur.as_mut() {
            Some((_, f)) => f.flush().or(Ok(())),
            None => Ok(()),
        }
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for DailyLog {
    type Writer = &'a DailyLog;
    fn make_writer(&'a self) -> Self::Writer {
        self
    }
}

fn init_logging(dir: &std::path::Path) {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let Some(file) = DailyLog::open(dir) else {
        tracing_subscriber::fmt().with_env_filter(filter).init();
        return;
    };
    let builder = tracing_subscriber::fmt().with_env_filter(filter).with_ansi(false);
    #[cfg(debug_assertions)]
    {
        use tracing_subscriber::fmt::writer::MakeWriterExt;
        builder.with_writer(file.and(std::io::stdout)).init();
    }
    #[cfg(not(debug_assertions))]
    builder.with_writer(file).init();
}

/// Resolve the platform app-data dir without pulling in extra deps.
fn dirs_next_data_dir() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "macos")]
    { std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join("Library/Application Support")) }
    #[cfg(target_os = "windows")]
    { std::env::var_os("APPDATA").map(std::path::PathBuf::from) }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".local/share")) }
}

/// Show a native error dialog via a subprocess. Deliberately avoids the app's
/// event loop and the Objective-C runtime: the setup hook runs on the main
/// thread before the loop starts, and an in-process dialog would route through
/// objc2 (the same runtime implicated in the macOS 26 startup abort). A separate
/// process shows the message even when our own process can't. Best-effort — the
/// text is passed via an env var so neither AppleScript nor PowerShell needs
/// escaping. The message is always written to startup-error.log regardless.
fn show_startup_error_dialog(body: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("osascript")
            .env("ECLIPTR_STARTUP_ERR", body)
            .args([
                "-e",
                "display dialog (system attribute \"ECLIPTR_STARTUP_ERR\") with title \"Ecliptr - startup error\" buttons {\"OK\"} default button \"OK\" with icon stop",
            ])
            .status();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("powershell")
            .env("ECLIPTR_STARTUP_ERR", body)
            .args([
                "-NoProfile",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show($env:ECLIPTR_STARTUP_ERR, 'Ecliptr - startup error', 'OK', 'Error')",
            ])
            .status();
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { let _ = body; }
}

/// Run a critical startup step. On failure, record it to startup-error.log and
/// show a native error dialog, then exit — instead of returning `Err` from
/// `setup`, which unwinds into tao's `did_finish_launching` (an `extern "C"`
/// callback that cannot unwind) and aborts with a silent SIGABRT. On success,
/// returns the step's value unchanged.
fn expect_startup<T, E: std::fmt::Display>(step: &str, result: Result<T, E>) -> T {
    match result {
        Ok(v) => v,
        Err(e) => {
            let base = dirs_next_data_dir().unwrap_or_else(std::env::temp_dir);
            let log_path = base
                .join("com.bjmdistributions.clienthub")
                .join("startup-error.log");
            write_startup_log(&format!("SETUP FAILED [{step}]: {e}"));
            show_startup_error_dialog(&format!(
                "Ecliptr could not finish starting up.\n\n{step} failed: {e}\n\nDetails were saved to:\n{}",
                log_path.display()
            ));
            std::process::exit(1);
        }
    }
}

/// macOS only: when the app is launched from a read-only / translocated location
/// (Gatekeeper App Translocation, or straight from the DMG / Downloads), the
/// auto-updater can't replace the bundle in place — the user sees "Ecliptr is
/// running from a read-only location and can't update itself". Detect that at
/// startup and offer to move the app into /Applications and relaunch from there,
/// which stops translocation and lets updates work. Best-effort and fully guarded:
/// acts only when clearly needed, never touches user data (which lives in
/// Application Support, not the bundle), and falls back to manual instructions if
/// the move fails. Uses osascript via a subprocess (same approach as
/// show_startup_error_dialog) to stay off the objc2 runtime.
#[cfg(target_os = "macos")]
fn ensure_app_in_applications() {
    // exe = <App>.app/Contents/MacOS/<bin>; the bundle is three parents up.
    let exe = match std::env::current_exe() { Ok(p) => p, Err(_) => return };
    let bundle = match exe.ancestors().nth(3) {
        Some(p) if p.extension().and_then(|e| e.to_str()) == Some("app") => p.to_path_buf(),
        _ => return, // not a .app layout (e.g. `cargo run`) — nothing to do
    };
    let bundle_str = bundle.to_string_lossy().to_string();
    let translocated = bundle_str.contains("/AppTranslocation/");
    let in_applications = bundle_str.starts_with("/Applications/");
    if in_applications && !translocated { return; } // already in the right place

    let name = bundle.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if !name.ends_with(".app") { return; } // safety: never build a bare /Applications/ target
    let target = format!("/Applications/{name}");

    let prompt = "Ecliptr is running from a location where it can't update itself.\n\n\
                  Move it to your Applications folder now? Ecliptr will reopen from there, \
                  and updates will work from then on.";
    let choice = std::process::Command::new("osascript")
        .env("ECLIPTR_MOVE_MSG", prompt)
        .args(["-e",
            "button returned of (display dialog (system attribute \"ECLIPTR_MOVE_MSG\") \
             with title \"Move Ecliptr to Applications\" \
             buttons {\"Not now\", \"Move to Applications\"} default button \"Move to Applications\")"])
        .output();
    let approved = matches!(&choice, Ok(o) if String::from_utf8_lossy(&o.stdout).contains("Move to Applications"));
    if !approved { return; }

    // Replace any stale copy, then ditto in (preserves signature + xattrs).
    let _ = std::process::Command::new("rm").args(["-rf", target.as_str()]).status();
    let moved = matches!(
        std::process::Command::new("ditto").arg(&bundle_str).arg(&target).status(),
        Ok(s) if s.success()
    );

    if moved {
        let _ = std::process::Command::new("open").args(["-n", target.as_str()]).spawn();
        std::process::exit(0);
    }
    // Move failed (usually /Applications permissions) — guide the user to do it by hand.
    let _ = std::process::Command::new("osascript")
        .env("ECLIPTR_MOVE_ERR",
            "Couldn't move Ecliptr automatically.\n\nPlease quit Ecliptr, drag it into your \
             Applications folder, then reopen it from there so it can update itself.")
        .args(["-e",
            "display dialog (system attribute \"ECLIPTR_MOVE_ERR\") \
             with title \"Move Ecliptr to Applications\" buttons {\"OK\"} default button \"OK\""])
        .status();
}

#[cfg(not(target_os = "macos"))]
fn ensure_app_in_applications() {}

/// R-477: the "Follow-ups Due" alert shows at most once per calendar day (Central) on this device. The day
/// is kept in `device_state`, which never syncs, so each computer keeps its own.
const FOLLOWUPS_ALERT_DAY_KEY: &str = "followups_alert_day";

fn followups_shown_today(today: &str) -> bool {
    let Ok(conn) = crate::db::pool().get() else { return false };
    conn.query_row("SELECT value FROM device_state WHERE key=?1", [FOLLOWUPS_ALERT_DAY_KEY], |r| r.get::<_, String>(0))
        .map(|d| d == today)
        .unwrap_or(false)
}

fn remember_followups_shown(today: &str) {
    if let Ok(conn) = crate::db::pool().get() {
        let _ = conn.execute(
            "INSERT INTO device_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            [FOLLOWUPS_ALERT_DAY_KEY, today],
        );
    }
}

/// Past-due follow-ups count too, so the body never says "today".
fn followups_alert_body(n: usize) -> String {
    if n == 1 { "You have 1 follow-up due".to_string() } else { format!("You have {n} follow-ups due") }
}

fn main() {
    // Capture any panic to a log file so a launch crash is diagnosable instead of
    // a silent SIGABRT. Chains to the default hook so console output is preserved.
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        write_startup_log(&format!("PANIC: {}", info));
        default_hook(info);
    }));

    // Before anything else: if we're running from a read-only / translocated spot
    // (macOS), offer to move into /Applications so the updater can work. No-op on
    // Windows and when already correctly installed.
    ensure_app_in_applications();

    tauri::Builder::default()
        // R-779: one Ecliptr per computer. With its window closed to the tray, opening Ecliptr again brings that one
        // back instead of starting a second that would pull the banks beside it. Registered first, as it must be.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_drag::init())
        // R-518: open at startup, only when the person turns it on in Financials > Setup.
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        // R-518: a PC that slept or sat in the background pulls its banks the moment someone looks at it.
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Focused(true) => {
                tauri::async_runtime::spawn(commands::plaid_sync_if_stale());
            }
            // R-779 (Jack, 2026-12-10, "build both"): a computer that holds a bank link keeps Ecliptr running when its
            // window is closed, so the bank keeps coming in. The window goes to the icon by the clock; Quit is there.
            // A computer with no bank link, or one where the icon could not be made, quits on close as before.
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if tray::close_to_tray(window, api, commands::keeps_pulling) {
                    commands::say_still_running_once(window.app_handle());
                }
            }
            _ => {}
        })
        .setup(|app| {
            // Critical startup steps: on failure show a native dialog + log and
            // exit, rather than returning Err (which aborts inside tao's
            // did_finish_launching as a silent SIGABRT).
            expect_startup("Database", db::init(app));
            // Logging starts here, not in main(): the log sits in the ACTIVE store
            // dir, which only `db::init` can resolve (it depends on the signed-in
            // account). Everything that logs runs after this point.
            init_logging(db::app_data_dir());
            expect_startup("Signup rules table", signup_rules::ensure_table());
            // A newsletter left at 'sending' by a quit/crash mid-send otherwise
            // shows "still working…" forever with no way to dismiss it.
            match commands::reap_stale_sending_newsletters() {
                Ok(n) if n > 0 => tracing::info!("retired {} stranded 'sending' newsletter(s)", n),
                Err(e) => tracing::warn!("newsletter reap failed: {}", e),
                _ => {}
            }
            // Unified RBAC tables + system roles (synced with the server).
            if let Err(e) = employees::ensure_rbac() {
                tracing::warn!("rbac init failed: {}", e);
            }

            {
                if let Err(e) = geocode::init() {
                    tracing::warn!("geocode init failed: {}", e);
                }
            }

            // Sync folder lives next to the DB. Syncthing/Dropbox can target this.
            let sync_dir = db::app_data_dir().join("sync");
            expect_startup("Sync", sync::init(sync_dir));
            // Phase 2 network sync: outbound queue + background push/pull loop.
            // Inert until a server connection is configured (BJM folder-sync unaffected).
            if let Err(e) = netsync::ensure_tables() {
                tracing::warn!("netsync init failed: {}", e);
            }
            netsync::spawn_loop(app.handle().clone());

            // R-770: every minute, an invoice whose linked bank payments cover it is marked paid, and one they no longer
            // cover goes back. Links made on the phone arrive by sync, so a timer catches them; a link made here settles
            // at once (allocate_bank_txn, remove_bank_allocation).
            tauri::async_runtime::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(20)).await;
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
                interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {
                    interval.tick().await;
                    match paid_by_link::settle_all() {
                        Ok((p, b)) if p + b > 0 => tracing::info!("paid by link: {} marked paid, {} put back", p, b),
                        Err(e) => tracing::warn!("paid by link failed: {}", e),
                        _ => {}
                    }
                }
            });


            // AppHandle is Send + Clone — safe to move into async spawns.
            // tauri::App is NOT Send and must never be captured in a spawn.
            let app_handle = app.handle().clone();

            // Auto-backup: check on startup if last backup was > 23 hours ago.
            // Clone BEFORE the first spawn consumes app_handle.
            {
                let ah = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                    if let Ok(status) = commands::get_backup_status().await {
                        let last = status.get("last_backup").and_then(|v| v.as_str());
                        let should_backup = match last {
                            None => true,
                            Some(ts) => {
                                let parsed = chrono::DateTime::parse_from_rfc3339(ts).ok();
                                parsed.map_or(true, |t| (chrono::Utc::now() - t.to_utc()).num_hours() >= 23)
                            }
                        };
                        if should_backup {
                            match commands::backup_database(None).await {
                                Ok(p) => tracing::info!("auto-backup: {}", p),
                                Err(e) => tracing::warn!("auto-backup failed: {}", e),
                            }
                        }
                    }
                    let mut interval = tokio::time::interval(std::time::Duration::from_secs(86400));
                    loop {
                        interval.tick().await;
                        match commands::backup_database(None).await {
                            Ok(p) => tracing::info!("periodic backup: {}", p),
                            Err(e) => tracing::warn!("periodic backup failed: {}", e),
                        }
                    }
                });
            }

            // Replay sync events, mark overdue invoices, fire follow-up notification.
            // All three run sequentially in one spawn so they share the same task context.
            tauri::async_runtime::spawn(async move {
                // 1. Replay peer sync events that arrived while offline.
                match sync::replay_all().await {
                    Ok(n) => tracing::info!("sync replay: applied {} events", n),
                    Err(e) => tracing::warn!("sync replay failed: {}", e),
                }

                // 2. Mark any sent invoices past their due date as overdue.
                match mark_overdue_invoices().await {
                    Ok(n) if n > 0 => tracing::info!("marked {} invoices overdue", n),
                    Err(e) => tracing::warn!("mark_overdue failed: {}", e),
                    _ => {}
                }

                // 2b. Generate recurring invoices that are due.
                match generate_recurring_invoices().await {
                    Ok(n) if n > 0 => tracing::info!("generated {} recurring invoices", n),
                    Err(e) => tracing::warn!("recurring failed: {}", e),
                    _ => {}
                }

                // 2c. Reconcile inventory media with the server every launch: download any
                // photos/manifests this device is missing and upload any the server lacks.
                // Photo/manifest files don't ride the DB sync oplog (only the path text
                // does), so this is what actually converges images across devices and the
                // hosted storefront. Runs each launch (not once-per-install) and only moves
                // missing files, so it's cheap once converged.
                match commands::reconcile_inventory_media().await {
                    Ok(r) if r.downloaded > 0 || r.uploaded > 0 => {
                        tracing::info!("inventory media reconcile: {} down, {} up", r.downloaded, r.uploaded);
                    }
                    Err(e) => tracing::warn!("inventory media reconcile deferred: {}", e),
                    _ => {}
                }

                // 3. Fire a system notification if follow-ups are due, once per calendar day (R-477).
                match due_followups().await {
                    Ok(clients) if !clients.is_empty() => {
                        let today = commands::central_today().format("%Y-%m-%d").to_string();
                        if !followups_shown_today(&today) {
                            let shown = app_handle
                                .notification()
                                .builder()
                                .title("Follow-ups due")
                                .body(followups_alert_body(clients.len()))
                                .show()
                                .is_ok();
                            if shown { remember_followups_shown(&today); }
                        }
                    }
                    Err(e) => tracing::warn!("due_followups failed: {}", e),
                    _ => {}
                }
            });

            tauri::async_runtime::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                match commands::geocode_all_clients().await {
                    Ok(summary) => tracing::info!("{}", summary.message),
                    Err(e) => tracing::warn!("geocode_all failed: {}", e),
                }
            });

            // File watcher: react to incoming sync events from peers.
            if let Err(e) = sync::start_watcher() {
                tracing::warn!("sync watcher failed to start: {}", e);
            }

            // One-time background cleanup of email_in interactions that the pre-fix
            // scanner re-logged every scan (IMAP N:* bug). Guarded to run once.
            std::thread::spawn(|| email::dedup_email_interactions_once());
            // One-time migration: promote any existing device-local email config to
            // the org-shared default so every admin inherits it. Guarded to run once.
            std::thread::spawn(|| email::migrate_email_config_to_org_once());
            // R-434: completed deals re-dated to their last payment, buyer or supplier. Once.
            std::thread::spawn(|| { commands::redate_completed_deals_r434_once(); commands::redate_completed_deals_r616_once(); });
            // R-444: deals with supplier money back linked but no supplier bank link, re-derived once.
            std::thread::spawn(|| commands::resync_supplier_back_deals_r444_once());
            // Near-real-time inbox monitoring via IMAP IDLE (one watcher per inbox,
            // OS notification on each new lead) + a long safety-net sweep. Replaces
            // the old fixed 5-minute poll.
            email::spawn_realtime_watchers(app.handle().clone());
            // R-546: this computer sends the Cold calls queue, when switched on in Cold calls settings.
            outreach::spawn_pump();
            // 1-click desktop Eclipse NOCA worker pump (only polls when enabled on this computer).
            noca_pump::spawn_pump();
            // R-318: so a Priority1 "Delivered" email can raise its own notification.
            shipments::set_app(app.handle().clone());
            // R-449: so a bill change can tell the sidebar badge and the open Bills screen.
            bills::set_app(app.handle().clone());

            // Periodic Google Sheets sync every 10 minutes
            commands::spawn_periodic_sheet_sync(600);

            // Follow-up rules: check on startup (30s delay, skip if ran <6h ago) + every 6h
            {
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                    if let Ok(conn) = crate::db::pool().get() {
                        let last: Option<String> = conn.query_row("SELECT value FROM settings WHERE key='last_rules_run'", [], |r| r.get(0)).ok();
                        let should_skip = last.map_or(false, |ts| {
                            chrono::DateTime::parse_from_rfc3339(&ts).ok()
                                .map_or(false, |t| (chrono::Utc::now() - t.to_utc()).num_hours() < 6)
                        });
                        if should_skip {
                            tracing::info!("followup rules: skipped (last run <6h ago)");
                        } else {
                            match commands::process_followup_rules().await {
                                Ok(entries) => tracing::info!("followup rules: {} actions", entries.len()),
                                Err(e) => tracing::warn!("followup rules failed: {}", e),
                            }
                        }
                    }
                    let mut interval = tokio::time::interval(std::time::Duration::from_secs(21600));
                    loop {
                        interval.tick().await;
                        match commands::process_followup_rules().await {
                            Ok(entries) => tracing::info!("followup rules: {} actions", entries.len()),
                            Err(e) => tracing::warn!("followup rules failed: {}", e),
                        }
                    }
                });
            }

            // Plaid bank feed: pull once ~30s after startup, then every 10 minutes (R-493, was 20).
            // Best-effort — plaid_sync errors when no banks are connected or keys are
            // missing, so we just log and keep looping. This also backfills Plaid's
            // progressively-extracted history without the user clicking Sync.
            let autostart_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                // R-788: a computer that holds a bank link opens Ecliptr when it starts, unless he turned that off.
                commands::autostart_default_once(&autostart_app);
                match commands::plaid_sync().await {
                    Ok(v) => tracing::info!("plaid auto-sync: imported {}", v.get("imported").and_then(|n| n.as_i64()).unwrap_or(0)),
                    Err(e) => tracing::warn!("plaid auto-sync failed: {}", e),
                }
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(600));
                // R-518: a tokio interval's first tick is immediate, which ran a second full pull right after the
                // startup one. Take it here so the first timed pull is ten minutes out.
                interval.tick().await;
                loop {
                    interval.tick().await;
                    commands::autostart_default_once(&autostart_app);
                    match commands::plaid_sync().await {
                        Ok(v) => tracing::info!("plaid auto-sync: imported {}", v.get("imported").and_then(|n| n.as_i64()).unwrap_or(0)),
                        Err(e) => tracing::warn!("plaid auto-sync failed: {}", e),
                    }
                }
            });

            // R-693: the weekly brief's mail check. Every two hours (the first a few minutes after startup), each inbox
            // this desktop reads is checked against its Sent folder, and the buyers and suppliers still waiting on a
            // reply go to the server for the brief. Read only; a PC that slept wakes to one check, not a burst.
            tauri::async_runtime::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(180)).await;
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(2 * 3600));
                interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {
                    interval.tick().await;
                    match brief_mail::check_mail().await {
                        Ok(n) => tracing::info!("brief mail: {n} inbox(es) checked"),
                        Err(e) => tracing::warn!("brief mail: {e}"),
                    }
                }
            });

            // R-728: the phone's Inbox. Every two minutes (the first a minute after startup), mail this desktop has
            // read and not yet sent goes to the server, which never reads mail itself. Every half hour it reports
            // even with nothing new, so the phone can say when this computer last checked in.
            tauri::async_runtime::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(120));
                interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                let mut tick: u32 = 0;
                loop {
                    interval.tick().await;
                    match inbox_push::push(tick % 15 == 0).await {
                        Ok(0) => {}
                        Ok(n) => tracing::info!("inbox push: {n} message(s) sent for the phone"),
                        Err(e) => tracing::warn!("inbox push: {e}"),
                    }
                    tick = tick.wrapping_add(1);
                }
            });

            // R-571: every two minutes, ask Plaid to check each bank now (Jack, 2026-10-30: "why cant they refresh happen
            // every 2 mintues"). On its own Plaid checks a bank a few times a day; this is the same call as Financials,
            // Refresh. Nothing is pulled here: a check that finds something rings the doorbell below, which pulls (and
            // sends the phone its alert) within a minute. A bank Plaid refuses (a rate limit, refresh not on its plan) is
            // left alone for 30 minutes and said in the log, so a refusal is never retried every two minutes; a call that
            // never reached Plaid (no network, a timeout) is simply tried again at the next tick.
            tauri::async_runtime::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(90)).await;
                let mut resting: std::collections::HashMap<String, std::time::Instant> = std::collections::HashMap::new();
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(120));
                // A PC that slept wakes to one check, not a burst of the ones it missed.
                interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {
                    interval.tick().await;
                    for (id, token, env) in commands::plaid_doorbell_items() {
                        if resting.get(&id).is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(1800)) { continue; }
                        match plaid::transactions_refresh_answer(&token, &env).await {
                            Ok(None) => { resting.remove(&id); }
                            Ok(Some(why)) => {
                                tracing::warn!("plaid refresh: Plaid refused item {id} ({why}); trying it again in 30 minutes");
                                resting.insert(id, std::time::Instant::now());
                            }
                            Err(e) => tracing::warn!("plaid refresh: Plaid not reached for item {id} ({e}); trying again in two minutes"),
                        }
                    }
                }
            });

            // R-493: the Plaid doorbell. Plaid rings the server the moment it has new transactions for an item (the
            // webhook each item names); once a minute this asks the server whether an item this desktop holds rang
            // since the last look, and syncs at once if one did. The 10-minute pull above is the backup for a missed
            // ring. The first pass names this desktop's items to the server and points each item's webhook there.
            tauri::async_runtime::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(45)).await;
                // The items last named to the server; a bank linked later is named on the next pass.
                let mut registered: Vec<String> = Vec::new();
                // R-518: items whose webhook Plaid took, and when a refused re-point was last tried. A refusal used
                // to be thrown away and never retried until the app restarted, so a bank could stay on the
                // 10-minute timer for good with nothing saying so.
                let mut armed: std::collections::HashSet<String> = std::collections::HashSet::new();
                let mut tried: std::collections::HashMap<String, std::time::Instant> = std::collections::HashMap::new();
                let mut last_seen = chrono::Utc::now().to_rfc3339();
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
                // R-518: the wall clock between ticks. A gap of minutes means the PC slept (the monotonic timers this
                // loop and the 10-minute pull run on may not count sleep), so the banks are pulled on wake.
                let mut last_wall = chrono::Utc::now();
                loop {
                    interval.tick().await;
                    let now_wall = chrono::Utc::now();
                    if now_wall.signed_duration_since(last_wall) > chrono::Duration::minutes(3) {
                        tauri::async_runtime::spawn(commands::plaid_sync_if_stale());
                    }
                    last_wall = now_wall;
                    let Some(cfg) = netsync::config() else { continue };
                    let items = commands::plaid_doorbell_items();
                    if items.is_empty() { continue; }
                    let ids: Vec<String> = items.iter().map(|(id, _, _)| id.clone()).collect();
                    if registered != ids && netsync::register_doorbell(&ids).await {
                        registered = ids.clone();
                    }
                    let hook = format!("{}/api/bank/doorbell/ring", cfg.url.trim_end_matches('/'));
                    for (id, token, env) in &items {
                        if !registered.contains(id) || armed.contains(id) { continue; }
                        if tried.get(id).is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(1800)) { continue; }
                        tried.insert(id.clone(), std::time::Instant::now());
                        let ok = plaid::webhook_update(token, env, &hook).await;
                        if ok { armed.insert(id.clone()); } else { tracing::warn!("plaid doorbell: Plaid refused the webhook for item {id}; retrying in 30 minutes"); }
                        commands::plaid_health_note(id, Some(ok), None);
                    }
                    let Some(rings) = netsync::doorbell_rings().await else { continue };
                    let newest = rings.into_iter().filter(|(id, _)| ids.contains(id)).max_by(|a, b| a.1.cmp(&b.1));
                    if let Some((item, at)) = newest.filter(|(_, at)| *at > last_seen) {
                        commands::plaid_health_note(&item, None, Some(&at));
                        match commands::plaid_sync().await {
                            // R-518: the ring is spent only by a pull that ran; a failed one is retried next minute.
                            Ok(v) => {
                                last_seen = at;
                                tracing::info!("plaid doorbell sync: imported {}", v.get("imported").and_then(|n| n.as_i64()).unwrap_or(0));
                            }
                            Err(e) => tracing::warn!("plaid doorbell sync failed: {}", e),
                        }
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Network sync (Phase 2)
            netsync::netsync_connect,
            netsync::netsync_reconnect,
            netsync::netsync_status,
            // R-441 company documents
            company_docs::docs_list,
            company_docs::docs_upload,
            company_docs::docs_update,
            company_docs::docs_new_version,
            company_docs::docs_archive,
            company_docs::docs_file,
            company_docs::docs_save_as,
            company_docs::docs_signature_get,
            company_docs::docs_signature_put,
            company_docs::docs_initials_get,
            company_docs::docs_initials_put,
            company_docs::docs_envelopes_list,
            company_docs::docs_envelope_get,
            company_docs::docs_envelope_create,
            company_docs::docs_envelope_void,
            company_docs::docs_envelope_remind,
            company_docs::docs_mirror,
            company_docs::docs_open_folder,
            netsync::netsync_disconnect,
            netsync::netsync_sync_now,
            netsync::netsync_push_wait,
            netsync::netsync_repair,
            netsync::netsync_repair_hard,
            netsync::netsync_restore_snapshot,
            netsync::netsync_diagnostics,
            netsync::get_my_plan,
            netsync::get_platform_signups,
            netsync::admin_waitlist_all,
            netsync::admin_feedback_all,
            netsync::admin_set_org_plan,
            netsync::admin_delete_workspace,
            netsync::admin_onboarding,
            netsync::admin_platform_users,
            netsync::admin_broadcast_preview,
            netsync::admin_broadcast_send,
            netsync::admin_broadcast_test,
            netsync::netsync_whoami,
            netsync::upload_company_logo,
            company_logo_file,
            // Google Sheet clone (read-and-rebuild view-only supplier load sheets)
            sheet_clone::clone_google_sheet,
            // Sticky notes
            list_notes,
            create_note,
            update_note,
            keep_note,
            delete_note,
            // Clients
            list_clients,
            client_last_activity,
            list_client_reps,
            list_client_sources,
            get_client,
            create_client,
            update_client,
            update_client_status,
            toggle_client_blacklist,
            toggle_client_exclusive,
            resubscribe_client,
            toggle_client_high_value,
            set_client_credit_limit,
            get_client_credit_status,
            get_newsletter_include_ranked,
            set_newsletter_include_ranked,
            get_newsletter_unsubscribe_enabled,
            set_newsletter_unsubscribe_enabled,
            approve_client,
            reject_client,
            archive_client_source_email,
            get_pending_approvals,
            list_approval_requests,
            approval_requests_count,
            resolve_approval_request,
            get_approval_policy,
            set_approval_policy,
            set_checkup_visibility,
            submit_feedback,
            open_external,
            list_forms,
            save_form,
            delete_form,
            checkups::create_checkup,
            checkups::list_checkups,
            checkups::get_checkup,
            checkups::set_checkup_item_stage,
            checkups::delete_checkup,
            delete_client,
            bulk_delete_clients,
            bulk_update_category,
            bulk_update_lead_status,
            export_clients_csv,
            export_invoices_csv,
            export_deals_csv,
            export_deal_records_xlsx,
            export_inventory_csv,
            export_tax_year_pnl_csv,
            export_ledger_csv,
            export_analytics_xlsx,
            search_clients,
            global_search,
            find_lot_matches,
            list_stale_clients,
            due_followups,
            list_clients_filtered,
            clients_missing_info,
            // Interactions
            list_interactions,
            add_interaction,
            // Invoices
            list_invoices,
            get_invoice,
            list_invoices_for_client,
            create_invoice,
            update_invoice,
            delete_invoice,
            mark_overdue_invoices,
            generate_recurring_invoices,
            list_recurring_invoices,
            create_recurring_invoice,
            update_recurring_invoice,
            pause_recurring_invoice,
            resume_recurring_invoice,
            delete_recurring_invoice,
            generate_invoice_pdf,
            open_invoice_pdf,
            get_invoice_template,
            save_invoice_template,
            render_sample_invoice_pdf,
            get_quote_template,
            save_quote_template,
            render_sample_quote_pdf,
            preview_invoice_pdf,
            send_invoice,
            send_payment_confirmation,
            export_suppliers,
            mark_invoice_paid,
            list_quotes,
            list_quotes_for_client,
            get_quote,
            create_quote,
            update_quote,
            delete_quote,
            set_quote_status,
            generate_quote_pdf,
            send_quote,
            mark_quote_converted,
            get_quote_numbering_config,
            save_quote_numbering_config,
            release_letter::generate_release_letter,
            purchase_order::generate_purchase_order,
            // Client statement / receipt (R-190)
            client_statement::client_statement_data,
            client_statement::generate_client_statement,
            client_statement::save_statement_client_fills,
            save_invoice_costs,
            save_invoice_shipping,
            set_invoice_sent_date,
            set_invoice_void,
            // Invoice numbering
            get_invoice_numbering_config,
            save_invoice_numbering_config,
            // Payments
            list_payments,
            get_payment,
            create_payment_request,
            update_payment_status,
            mark_payment_failed,
            refund_payment,
            save_stripe_keys,
            get_stripe_config,
            delete_stripe_keys,
            detect_duplicate_clients,
            cleanup_clients,
            // Deals
            list_deals,
            list_deals_by_stage,
            get_deal,
            create_deal,
            update_deal,
            update_deal_stage,
            delete_deal,
            convert_deal_to_invoice,
            supplier_name_suggestions,
            // Deal Flows
            create_deal_flow,
            get_deal_flow_by_invoice,
            get_deal_flow,
            list_deal_flows,
            list_deal_flows_by_stage,
            mark_payment_received,
            unmark_payment_received,
            set_deposit,
            add_supplier_payment,
            update_supplier_payment,
            remove_supplier_payment,
            mark_supplier_payment_paid,
            unmark_supplier_payment_paid,
            set_supplier_payment_kept,
            complete_deal_flow,
            hold_deal_for_carrier,
            recalc_deal_from_bank,
            cleanup_orphan_allocations,
            scan_data_integrity,
            converge_integrity_item,
            list_stranded_writes,
            reconcile_accounts,
            bank_balances,
            accept_bank_figures,
            explain_bank_drift,
            account_statement,
            account_statement_mark,
            resync_all_completed_deals,
            set_deal_link_na,
            set_refund_done,
            uncomplete_deal_flow,
            set_deal_payout_included,
            update_deal_completed_at,
            update_deal_flow_notes,
            update_deal_flow_name,
            set_deal_flow_shipping,
            delete_deal_flow,
            set_deal_flow_fell_through,
            // Archive (soft-delete + fell-through) + restore
            list_archive,
            restore_archived,
            recover_deleted_from_backups,
            // Profit Split
            get_profit_split,
            save_profit_split,
            get_brief_frequency,
            set_brief_frequency,
            get_dashboard_prefs,
            set_dashboard_prefs,
            get_organization_name,
            set_organization_name,
            // Unified accounts + team management (RBAC)
            employees::employee_status,
            employees::employee_me,
            employees::local_is_superadmin,
            employees::update_my_account,
            employees::employee_logout,
            employees::employee_bootstrap,
            employees::employee_login,
            employees::login,
            employees::switch_workspace_restart,
            employees::confirm_workspace_switch,
            move_resold_cost,
            undo_resold_cost,
            force_undo_resold,
            resale_info,
            resell_units,
            resale_chain,
            complete_resale_chain,
            reopen_resale_chain,
            employees::resume_switch_login,
            employees::active_workspace,
            employees::list_staff,
            employees::team_request,
            employees::agent_request,
            employees::team_send_file,
            employees::team_file,
            employees::team_read_drop,
            employees::team_open_file,
            employees::team_save_file,
            employees::update_staff,
            employees::delete_staff,
            commands::create_refund,
            commands::list_refunds,
            commands::set_refund_owed,
            commands::delete_refund,
            commands::add_deal_receipt,
            commands::list_deal_receipts,
            commands::delete_deal_receipt,
            commands::deal_flow_payout,
            commands::list_deal_reps,
            commands::set_deal_lead_rep,
            commands::add_client_credit,
            commands::get_client_credit,
            commands::list_rep_payouts,
            commands::mark_rep_payout_paid,
            commands::get_rep_payout_settings,
            commands::set_rep_payout_settings,
            commands::get_payout_split,
            commands::save_payout_split,
            commands::get_shopify_config,
            commands::set_shopify_secret,
            commands::create_intake_source,
            commands::list_intake_sources,
            commands::save_intake_mapping,
            commands::delete_intake_source,
            commands::get_intake_fields,
            commands::automations_summary,
            employees::list_roles,
            employees::create_role,
            employees::update_role,
            employees::list_invites,
            employees::create_invite,
            employees::revoke_invite,
            employees::reopen_invite,
            // Suppliers
            list_suppliers,
            get_supplier,
            create_supplier,
            update_supplier,
            archive_supplier,
            delete_supplier,
            search_suppliers,
            get_supplier_price_history,
            record_supplier_price,
            check_price_changes,
            revert_supplier_price_change,
            get_deal_flow_node_map,
            // Customer Health
            buyer_tiers,
            get_buyer_tier,
            generate_weekly_brief,
            // Geocoding
            geocode_client,
            geocode_all_clients,
            // Lot locations (FOB)
            suggest_city,
            states_for_city,
            list_lot_locations,
            apply_location_normalization,
            // Email
            send_email,
            get_send_from_options,
            scan_inbox,
            list_inbox_messages,
            refresh_inbox,
            get_email_inboxes,
            save_email_inbox,
            delete_email_inbox,
            get_email_use_org_default,
            set_email_use_org_default,
            transfer_org_inbox,
            oauth_start_consent,
            oauth_start_consent_for_inbox,
            inbox_google_connected,
            google_contacts_oauth_start,
            google_contacts_list,
            google_contacts_import,
            // AI
            ai_draft_reply,
            ai_extract_data,
            ai_suggest_invoice,
            ai_summarize_history,
            ai_health_check,
            ai_list_models,
            ai_set_model,
            parse_load,
            parse_loads,
            load_ai_status,
            set_anthropic_key,
            get_storefront_config,
            save_storefront_config,
            // Settings & creds
            save_credential,
            delete_credential,
            save_email_settings,
            send_test_email,
            test_smtp_connection,
            test_inbox_connection,
            google_email_status,
            get_email_settings,
            save_company_info,
            get_company_info,
            get_onboarding_status,
            complete_onboarding,
            // Backup
            backup_database,
            restore_database,
            list_backups,
            get_backup_status,
            // Users
            list_users,
            create_owner_user,
            invite_user,
            claim_invite,
            remove_user,
            update_user_role,
            get_current_user,
            set_current_user,
            // Inventory
            list_inventory,
            create_lot,
            update_lot,
            bulk_edit_lots,
            archive_lot,
            link_lot_to_deal,
            set_lot_status,
            delete_lot,
            delete_lots,
            list_offers,
            set_offer_status,
            delete_offer,
            list_stale_server_lots,
            resync_inventory,
            import_lot_photos,
            stage_pasted_image,
            lot_import::save_lot_import_template,
            lot_import::read_lot_import_sheet,
            lot_import::fetch_lot_import_files,
            get_load_inbox,
            lot_feed,
            draft_deals,
            draft_upload,
            draft_media_files,
            google_calendar,
            list_inbound_loads,
            approve_inbound_load,
            reject_inbound_load,
            lead_dashboard_stats,
            list_call_requests,
            confirm_call_request,
            cancel_call_request,
            reschedule_call_request,
            archive_call_request,
            call_mark_urgent,
            list_lead_notifications,
            ack_lead_notification,
            unack_lead_notification,
            show_desktop_notification,
            play_money_chime,
            play_notification_sound,
            list_lead_clicks,
            list_resolved_approval_requests,
            backfill_inventory_photos,
            backfill_inventory_manifests,
            reconcile_inventory_media,
            list_media_sync_issues,
            cleanup_inventory_photos,
            remove_lot_photo,
            rotate_lot_photo,
            attach_lot_manifest,
            remove_lot_manifest,
            media_base_dir,
            generate_whatsapp_message,
            generate_whatsapp_message_for_drafts,
            get_lot_media_files,
            save_whatsapp_footer,
            get_whatsapp_footer,
            save_whatsapp_description,
            get_whatsapp_description,
            get_whatsapp_settings,
            save_whatsapp_settings,
            get_policy_clause_settings,
            save_policy_clause_settings,
            get_newsletter_product_template,
            save_newsletter_product_template,
            get_welcome_email,
            save_welcome_email,
            open_lot_folder,
            whatsapp_web_reachable,
            open_whatsapp_window,
            close_whatsapp_window,
            whatsapp_embed_show,
            whatsapp_embed_close,
            // Facebook Page auto-post
            facebook::fb_status,
            facebook::fb_set_app,
            facebook::fb_connect,
            facebook::fb_select_page,
            facebook::fb_disconnect,
            facebook::fb_post_lot,
            // Follow-up rules
            list_followup_rules,
            create_followup_rule,
            update_followup_rule,
            delete_followup_rule,
            toggle_followup_rule,
            process_followup_rules,
            get_followup_log,
            // Portal
            generate_portal_link,
            revoke_portal_link,
            list_portal_links,
            get_portal_base_url,
            save_portal_base_url,
            // Manifest
            analyze_manifest,
            manifest_fx_rate,
            manifest_split_plan,
            manifest_split_lines,
            manifest_split_export,
            // R-564: saved manifests, the rules set on them and the column maps.
            manifest_store::save_manifest,
            manifest_store::update_manifest,
            manifest_store::delete_manifest,
            manifest_store::restore_manifest,
            manifest_store::list_manifests,
            manifest_store::list_manifests_deleted,
            manifest_store::get_manifest,
            manifest_store::set_manifest_links,
            manifest_store::manifest_to_load,
            manifest_store::list_manifest_rules,
            manifest_store::save_manifest_rules,
            manifest_store::delete_manifest_rule,
            manifest_store::find_column_map,
            manifest_store::save_column_map,
            manifest_store::manifest_grid,
            // Lot engine (R-200): a warehouse sheet becomes priced, pickable lots.
            lot_store::import_lot_sheet,
            lot_store::list_lot_sheets,
            lot_store::lot_sheet_report,
            lot_store::rename_lot_sheet,
            lot_store::archive_lot_sheet,
            lot_store::lot_sheet_facets,
            lot_store::rank_lot_slots,
            lot_store::preview_lot_totals,
            lot_store::lot_slot_contents,
            lot_store::set_lot_slot_state,
            lot_store::list_lot_slot_states,
            lot_store::save_lot_build,
            lot_store::lot_build_detail,
            lot_store::list_lot_builds,
            lot_store::archive_lot_build,
            lot_store::remove_lot_from_master_list,
            lot_store::export_lot_build,
            lot_store::lot_build_location_codes,
            lot_store::lot_sheet_conflicts,
            lot_store::export_lot_conflicts,
            lot_store::plan_lot_builds,
            lot_store::resync_lot_sheet,
            lot_store::rename_lot_build,
            lot_store::set_lot_retail,
            lot_store::reprice_lot_build,
            lot_store::get_lot_manifest_opts,
            lot_store::set_lot_manifest_opts,
            lot_store::lot_sheet_products,
            lot_store::resync_lot_engine,
            // The lot tree (R-218): branch > combined > base lot.
            lot_store::create_lot_branch,
            lot_store::combine_lot_builds,
            lot_store::set_lot_parent,
            lot_store::mark_lot_sold,
            lot_store::lot_roster_lines,
            lot_store::export_lot_roster,
            // R-224: branch pricing and the multi-page workbooks.
            lot_store::set_branch_pricing,
            lot_store::export_branch_workbook,
            lot_store::export_lot_workbook,
            lot_store::lot_build_lines,
            // Forecast
            get_profit_forecast,
            // Sync
            sync_replay,
            sync_status,
            sync_set_passphrase,
            sync_is_encrypted,
            // Dashboard
            dashboard_stats,
            get_monthly_profit,
            get_receivables_aging,
            get_payables_aging,
            get_analytics_range,
            analytics_reconciliation,
            analytics_refunds,
            set_refund_loss_ack,
            analytics_labels,
            list_deal_labels,
            list_open_deal_labels,
            set_deal_labels,
            list_deals_for_supplier,
            // CSV import
            csv_preview,
            csv_import,
            // Bank statement import (financial engine)
            bank_preview,
            bank_import,
            bank_preview_ai,
            bank_import_ai,
            plaid_set_keys,
            plaid_has_keys,
            plaid_config,
            plaid_test_keys,
            plaid_link_token,
            plaid_connect_start,
            plaid_connect_poll,
            plaid_resync_all,
            plaid_refresh_sync,
            plaid_exchange,
            plaid_list_items,
            plaid_remove_item,
            plaid_sync,
            commands::plaid_health,
            commands::list_overbooked_txns,
            commands::autostart_get,
            commands::autostart_set,
            commands::trim_txn_bookings,
            commands::plaid_health_dismiss,
            commands::plaid_reconnect_start,
            commands::plaid_reconnect_poll,
            commands::bank_branding,
            account_looks::account_looks,
            account_looks::set_account_look,
            account_looks::site_logo,
            chart::chart_custom,
            chart::chart_custom_save,
            chart::chart_custom_remove,
            chart::whatnot_years,
            chart::whatnot_set_year,
            personal::personal_me,
            ein_lock::ein_lock_status,
            ein_lock::ein_lock_open,
            ein_lock::ein_lock_save,
            personal::personal_overview,
            personal::personal_mark,
            personal::personal_unmark,
            personal::remove_card,
            personal::personal_set_category,
            personal::personal_notify_get,
            personal::personal_notify_set,
            list_bank_txns,
            list_tie_out_backlog,
            set_tie_out_hidden,
            bank_txn_summary,
            set_bank_txn_review,
            allocate_bank_txn,
            remove_bank_allocation,
            list_bank_allocations_for_txn,
            deal_allocations,
            reattach_orphaned_deal_allocations,
            cleanup_ghost_deal_flows,
            heal_overallocated_txns,
            pull_now,
            set_note_editing,
            unallocated_bank_txns,
            add_cash_transaction,
            add_manual_deal_line,
            deal_reconciliation,
            reconciliation_status_all,
            refund_status_all,
            clear_bank_txns,
            dedupe_bank_txns,
            list_takeover_suggestions,
            list_bank_txns_by_ids,
            get_auto_book_enabled,
            set_auto_book_enabled,
            undo_auto_booking,
            take_over_booking,
            list_retracted,
            list_moved_bookings,
            remove_cancelled_txn,
            mark_takeover_not_same,
            check_books,
            list_bank_declined,
            resolve_bank_declined,
            check_against_bank,
            bank_feed_owners,
            set_bank_feed_here,
            list_near_duplicates,
            resolve_near_duplicate,
            delete_bank_txns,
            undo_bank_account_merge,
            get_money_config,
            set_money_config,
            financials_overview,
            list_loans,
            create_loan,
            update_loan,
            delete_loan,
            tag_bank_txn_to_loan,
            untag_bank_txn_loan,
            tag_bank_txn_counterparty,
            untag_bank_txn_counterparty,
            suggest_bank_txn_links,
            suggest_reconciliation_missing,
            counterparty_payments,
            link_party,
            unlink_party,
            linked_party_payments,
            suggest_party_links,
            loan_ledger,
            apply_loan_repayments_to_set_aside,
            create_txn_rule,
            list_txn_rules,
            delete_txn_rule,
            set_txn_rule_auto,
            apply_txn_rules,
            ai_categorize_bank_txns,
            // Signup rules
            list_signup_rules,
            create_signup_rule,
            update_signup_rule,
            delete_signup_rule,
            toggle_signup_rule,
            preview_form_capture,
            // Payment methods
            list_payment_methods,
            create_payment_method,
            update_payment_method,
            delete_payment_method,
            reorder_payment_methods,
            // Line item templates
            list_line_item_templates,
            create_line_item_template,
            delete_line_item_template,
            reorder_line_item_templates,
            // Email drafts
            list_drafts,
            update_draft,
            save_draft,
            send_draft,
            discard_draft,
            // Newsletters
            list_newsletters,
            save_newsletter,
            delete_newsletter,
            send_newsletter,
            ai_draft_newsletter,
            // Scheduled Sends
            schedule_newsletter_send,
            cancel_scheduled_send,
            list_scheduled_sends,
            get_scheduled_send_progress,
            list_newsletter_schedules,
            create_newsletter_schedule,
            update_newsletter_schedule,
            delete_newsletter_schedule,
            save_smtp_settings_for_pi,
            push_desktop_smtp_to_pi,
            push_email_login_to_server,
            share_connections_with_team,
            get_smtp_settings_for_pi,
            // Categories
            list_categories,
            create_category,
            update_category,
            delete_category,
            reorder_categories,
            sort_categories,
            dedupe_categories,
            import_categories,
            csv_distinct_column,
            // Sheet Sync
            get_sheet_sync_config,
            save_sheet_sync_config,
            sheet_writeback_status,
            sheet_writeback::sync_all_clients_to_sheet,
            bank_backup::backup_bank_txns_now,
            bank_backup::get_bank_backup_settings,
            bank_backup::set_bank_backup_settings,
            sync_from_sheet,
            get_sheet_sync_log,
            list_custom_fields,
            save_custom_field,
            delete_custom_field,
            get_sheet_headers,
            sheet_category_column_values,
            // Show packing (R-271/R-272)
            show_packing::show_packing_request,
            show_packing::show_packing_pdf,
            shipments::list_shipments,
            shipments::link_shipment,
            shipments::link_shipment_ref,
            shipments::dismiss_shipment,
            shipments::suggest_shipment_deals,
            shipments::scan_priority1_mail,
            // Logistics (R-400)
            freight::logistics_request,
            brief_mail::brief_request,
            inbox_push::smart_inbox_request,
            inbox_push::smart_inbox_desktop_sync,
            inbox_push::smart_inbox_desktop_send,
            outreach::outreach_request,
            outreach::outreach_export,
            payout_ledger::payouts_request,
            outreach::outreach_pump_get,
            outreach::outreach_pump_set,
            noca_pump::noca_worker_get,
            noca_pump::noca_worker_set,
            noca_pump::noca_worker_tick_now,
            freight::logistics_save_file,
            deal_files::deal_files_request,
            deal_files::deal_files_save_as,
            freight::logistics_save_download,
            freight::list_freight_bookings,
            freight::get_deal_logistics_pay,
            // Warehouse stock + truckload packer (R-326)
            warehouse::list_warehouse_items,
            warehouse::save_warehouse_item,
            warehouse::archive_warehouse_item,
            warehouse::warehouse_adjust,
            warehouse::warehouse_read_sheet,
            warehouse::warehouse_guess,
            warehouse::warehouse_import_preview,
            warehouse::warehouse_import,
            warehouse::list_warehouse_layouts,
            warehouse::save_warehouse_layout,
            warehouse::set_warehouse_place_stock,
            warehouse::archive_warehouse_layout,
            warehouse::warehouse_pallet_capacity,
            warehouse::warehouse_fit_pallets,
            warehouse::list_warehouse_pallets,
            warehouse::add_warehouse_pallets,
            warehouse::update_warehouse_pallet,
            warehouse::combine_warehouse_pallets,
            warehouse::remove_warehouse_pallet,
            warehouse::set_order_passcode,
            warehouse::warehouse_pallet_labels,
            warehouse_loads::list_warehouse_loads,
            warehouse_loads::read_load_manifest,
            warehouse_loads::add_load_pictures,
            warehouse_loads::create_load_with_pictures,
            warehouse_loads::ensure_delivery_pictures,
            warehouse_loads::get_warehouse_load,
            warehouse_loads::create_warehouse_load,
            warehouse_loads::create_load_pallets,
            warehouse_loads::sync_order_lines,
            count_import::count_read,
            count_import::count_boxes,
            count_import::count_products,
            count_import::count_inventory,
            count_import::warehouse_stock,
            count_import::pallet_manifest,
            count_import::export_pallet_manifest,
            warehouse_loads::update_warehouse_load,
            warehouse_loads::add_warehouse_load_line,
            warehouse_loads::update_warehouse_load_line,
            warehouse_loads::add_load_line_pictures,
            warehouse_loads::save_warehouse_case,
            warehouse_loads::remove_warehouse_case,
            warehouse_loads::take_load_pairs,
            warehouse_loads::undo_load_out,
            warehouse_loads::cash_sale,
            warehouse_loads::undo_cash_sale,
            warehouse_loads::plan_load_pick,
            warehouse_loads::load_out_pick,
            warehouse_buys::list_warehouse_buys,
            warehouse_buys::warehouse_buy_for,
            warehouse_buys::warehouse_buy_choices,
            warehouse_buys::get_warehouse_buy,
            warehouse_buys::create_warehouse_buy,
            warehouse_buys::update_warehouse_buy,
            warehouse_buys::archive_warehouse_buy,
            warehouse_buys::attach_warehouse_buy,
            warehouse_buys::pay_warehouse_buy,
            warehouse_buys::unpay_warehouse_buy,
            warehouse_buys::add_warehouse_buy_order,
            warehouse_buys::update_warehouse_buy_order,
            warehouse_buys::add_missing_warehouse_buy_orders,
            warehouse_buys::apply_warehouse_buy,
            warehouse_buys::preview_warehouse_buy_sold_out,
            warehouse_buys::mark_warehouse_buy_sold_out,
            warehouse_buys::put_back_buy_order,
            warehouse_buys::buy_from_deal,
            warehouse_buys::undo_buy_from_deal,
            warehouse_loads::start_load_pallet,
            warehouse_loads::save_load_pallet,
            warehouse_loads::set_pallet_boxes,
            warehouse_loads::get_load_codes,
            warehouse_loads::match_load_code,
            warehouse_floors::list_warehouse_floors,
            warehouse_floors::create_warehouse_floor,
            warehouse_floors::update_warehouse_floor,
            warehouse_floors::draw_pallet_row,
            warehouse_floors::move_onto_pallet,
            warehouse_floors::send_pallets_to_floor,
            warehouse_floors::remove_pallets,
            warehouse_floors::restore_pallets,
            warehouse_floors::change_pallet_row,
            warehouse_floors::clear_warehouse_floor,
            warehouse_floors::unclear_warehouse_floor,
            // Bills (R-449)
            bills::bills_list,
            bills::bills_alerts,
            bills::bills_get,
            bills::bills_save,
            bills::bills_archive,
            bills::bills_detect,
            bills::bills_ignore,
            bills::bills_candidates,
            bills::bills_link,
            bills::bills_reject,
            bills::bills_restore,
            bills::bills_preview,
            bills::bills_icon,
            bills::bills_spending,
            bills::push_prefs_get,
            bills::push_prefs_set,
            books::list_books_changes,
            books::mark_books_changes_seen,
            customer_portal::customer_portal_list,
            customer_portal::customer_portal_client,
            customer_portal::customer_portal_invite,
            customer_portal::customer_portal_revoke_invite,
            customer_portal::customer_portal_set_status,
            customer_portal::customer_portal_preview,
            customer_portal::customer_portal_eligible,
            customer_portal::customer_portal_invite_bulk,
            customer_portal::customer_portal_upload_qr,
            customer_portal::customer_portal_remove_qr,
            customer_portal::customer_portal_qr_image,
        ])
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| {
            // Don't blind-abort: record what actually failed so a launch crash is
            // diagnosable (startup-error.log), then surface a clear message.
            write_startup_log(&format!("FATAL: tauri run failed: {}", e));
            panic!("error while running tauri application: {}", e);
        })
        .run(|_app, _event| {
            // R-779: on a Mac, clicking Ecliptr in the Dock while its window is closed to the menu bar opens it.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows, .. } = _event {
                if !has_visible_windows { tray::show_main(_app); }
            }
        });
}
