//! Desktop NOCA Worker Pump (1-click local Eclipse worker).
//!
//! Stores `"noca_worker_on"` (`"1"` or `"0"`, default `"0"`) in local desktop SQLite `settings`
//! (never synced via oplog so turning it ON applies only to this computer).
//!
//! Polls `/api/agent/pump/claim` when enabled, reports live progress to `/api/agent/pump/progress`,
//! executes tasks via a 2-tier desktop runner (Tier A: local NOCA Browser/Computer controllers or
//! `noca` CLI; Tier B: residential-IP SSRF-safe HTTP fallback for public web skills), and posts
//! outcomes to `/api/agent/pump/report`.

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::Notify;

use crate::db::pool_opt;

const WORKER_KEY: &str = "noca_worker_on";
const DEFAULT_BROWSER_ADDR: &str = "127.0.0.1:8001";
const DEFAULT_COMPUTER_ADDR: &str = "127.0.0.1:8000";
const PROBE_CACHE_TTL: Duration = Duration::from_secs(30);
const TCP_PROBE_TIMEOUT: Duration = Duration::from_millis(800);
const STARTUP_DELAY: Duration = Duration::from_secs(15);
const LOOP_INTERVAL: Duration = Duration::from_secs(20);
const MAX_PUBLIC_BODY_BYTES: usize = 512 * 1024;
const MAX_REDIRECTS: usize = 3;

const INTERACTIVE_SESSION_FAILURE_MSG: &str =
    "Start local NOCA controllers (scripts/setup-noca-worker.sh) on this computer to automate logged-in browser/WhatsApp sessions.";

#[derive(Debug, Clone, Default, Serialize)]
pub struct NocaWorkerState {
    pub on: bool,
    pub worker_label: String,
    pub noca_cli_found: bool,
    pub browser_controller_live: bool,
    pub computer_controller_live: bool,
    pub last_heartbeat_at: String,
    pub last_task_title: String,
    pub last_task_status: String,
    pub last_error: String,
    pub completed_count: u64,
    pub busy: bool,
}

#[derive(Debug, Clone, Copy, Default)]
struct EnvProbe {
    noca_cli_found: bool,
    browser_controller_live: bool,
    computer_controller_live: bool,
}

static STATE: Mutex<Option<NocaWorkerState>> = Mutex::new(None);
static PROBE_CACHE: Mutex<Option<(Instant, EnvProbe)>> = Mutex::new(None);
static WAKE_NOTIFY: OnceLock<Notify> = OnceLock::new();
static TICK_RUNNING: AtomicBool = AtomicBool::new(false);

fn wake_notify() -> &'static Notify {
    WAKE_NOTIFY.get_or_init(Notify::new)
}

struct BusyGuard;

impl BusyGuard {
    fn acquire() -> Option<Self> {
        if TICK_RUNNING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            set_state(|s| s.busy = true);
            Some(Self)
        } else {
            None
        }
    }
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        set_state(|s| s.busy = false);
        TICK_RUNNING.store(false, Ordering::SeqCst);
    }
}

fn state_snapshot() -> NocaWorkerState {
    let mut s = STATE
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_default();
    s.on = worker_on();
    if s.worker_label.is_empty() {
        s.worker_label = detect_worker_label();
    }
    s
}

fn set_state(f: impl FnOnce(&mut NocaWorkerState)) {
    if let Ok(mut g) = STATE.lock() {
        let s = g.get_or_insert_with(|| NocaWorkerState {
            on: worker_on(),
            worker_label: detect_worker_label(),
            ..Default::default()
        });
        f(s);
    }
}

pub fn worker_on() -> bool {
    pool_opt()
        .and_then(|p| p.get().ok())
        .and_then(|c| {
            c.query_row(
                "SELECT value FROM settings WHERE key=?1",
                [WORKER_KEY],
                |r| r.get::<_, String>(0),
            )
            .ok()
        })
        .map(|v| v == "1")
        .unwrap_or(false)
}

pub(crate) fn format_worker_label(raw_host: Option<&str>) -> String {
    let trimmed = raw_host.unwrap_or("").trim();
    let host = if trimmed.is_empty() {
        "Office Desktop"
    } else {
        trimmed
    };
    format!("{host} (Desktop App)")
}

fn detect_worker_label() -> String {
    let raw = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .ok();
    format_worker_label(raw.as_deref())
}

fn find_noca_cli() -> bool {
    let bin_name = if cfg!(windows) { "noca.exe" } else { "noca" };
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            if dir.join(bin_name).is_file() {
                return true;
            }
        }
    }
    let home: Option<PathBuf> = dirs::home_dir()
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from));
    if let Some(h) = home {
        let candidate = h.join(".noca").join("bin").join(bin_name);
        if candidate.is_file() {
            return true;
        }
    }
    false
}

pub(crate) fn is_loopback_host(host: &str) -> bool {
    let h = host.trim().trim_matches(|c| c == '[' || c == ']');
    if h.is_empty() {
        return false;
    }
    if h.eq_ignore_ascii_case("localhost") {
        return true;
    }
    h.parse::<IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(false)
}

pub(crate) fn is_loopback_addr(addr: &str) -> bool {
    let trimmed = addr.trim();
    if trimmed.is_empty() {
        return false;
    }
    if let Ok(sa) = trimmed.parse::<SocketAddr>() {
        return sa.ip().is_loopback();
    }
    if let Some((host, port)) = trimmed.rsplit_once(':') {
        if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) {
            return is_loopback_host(host);
        }
    }
    false
}

pub(crate) fn is_loopback_url(url_str: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(url_str.trim()) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    url.host_str().map(is_loopback_host).unwrap_or(false)
}

fn controller_addr(env_key: &str, default_addr: &str) -> String {
    std::env::var(env_key)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_addr.to_string())
}

fn controller_base_url(env_url_key: &str, env_addr_key: &str, default_addr: &str) -> Option<String> {
    let candidate = std::env::var(env_url_key)
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let addr = controller_addr(env_addr_key, default_addr);
            format!("https://{addr}")
        });
    if is_loopback_url(&candidate) {
        Some(candidate)
    } else {
        tracing::warn!(
            "noca_pump: refusing non-loopback controller URL {candidate} ({env_url_key}/{env_addr_key})"
        );
        None
    }
}

async fn tcp_probe(addr: &str) -> bool {
    if !is_loopback_addr(addr) {
        tracing::warn!("noca_pump: refusing non-loopback probe address {addr}");
        return false;
    }
    matches!(
        tokio::time::timeout(TCP_PROBE_TIMEOUT, tokio::net::TcpStream::connect(addr)).await,
        Ok(Ok(_))
    )
}

async fn probe_env(force: bool) -> EnvProbe {
    if !force {
        if let Ok(g) = PROBE_CACHE.lock() {
            if let Some((at, cached)) = *g {
                if at.elapsed() < PROBE_CACHE_TTL {
                    return cached;
                }
            }
        }
    }
    let browser_addr = controller_addr("NOCA_BROWSER_ADDR", DEFAULT_BROWSER_ADDR);
    let computer_addr = controller_addr("NOCA_COMPUTER_ADDR", DEFAULT_COMPUTER_ADDR);
    let (noca_cli_found, browser_controller_live, computer_controller_live) = tokio::join!(
        tokio::task::spawn_blocking(find_noca_cli),
        tcp_probe(&browser_addr),
        tcp_probe(&computer_addr),
    );
    let probe = EnvProbe {
        noca_cli_found: noca_cli_found.unwrap_or(false),
        browser_controller_live,
        computer_controller_live,
    };
    if let Ok(mut g) = PROBE_CACHE.lock() {
        *g = Some((Instant::now(), probe));
    }
    let label = detect_worker_label();
    set_state(|s| {
        s.on = worker_on();
        s.worker_label = label;
        s.noca_cli_found = probe.noca_cli_found;
        s.browser_controller_live = probe.browser_controller_live;
        s.computer_controller_live = probe.computer_controller_live;
    });
    probe
}

#[tauri::command]
pub async fn noca_worker_get() -> Result<Value, String> {
    let _ = probe_env(false).await;
    serde_json::to_value(state_snapshot()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn noca_worker_set(on: bool) -> Result<Value, String> {
    let pool = pool_opt().ok_or_else(|| "Database is not initialized yet.".to_string())?;
    let conn = pool.get().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        rusqlite::params![WORKER_KEY, if on { "1" } else { "0" }],
    )
    .map_err(|e| e.to_string())?;
    drop(conn);

    set_state(|s| {
        s.on = on;
        if !on {
            s.last_error.clear();
        }
    });
    let _ = probe_env(true).await;
    if on {
        wake_notify().notify_one();
    }
    serde_json::to_value(state_snapshot()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn noca_worker_tick_now() -> Result<Value, String> {
    let _ = probe_env(true).await;
    if !TICK_RUNNING.load(Ordering::SeqCst) {
        tick().await;
    }
    serde_json::to_value(state_snapshot()).map_err(|e| e.to_string())
}

pub fn spawn_pump() {
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(STARTUP_DELAY).await;
        loop {
            if worker_on() {
                tick().await;
                tokio::select! {
                    _ = tokio::time::sleep(LOOP_INTERVAL) => {}
                    _ = wake_notify().notified() => {}
                }
            } else {
                tokio::select! {
                    _ = tokio::time::sleep(LOOP_INTERVAL) => {}
                    _ = wake_notify().notified() => {}
                }
            }
        }
    });
}

async fn tick() {
    let Some(_guard) = BusyGuard::acquire() else {
        return;
    };

    let probe = probe_env(false).await;
    let label = detect_worker_label();
    let caps = json!({
        "desktop": true,
        "residential_ip": true,
        "noca_cli": probe.noca_cli_found,
        "browser_controller": probe.browser_controller_live,
        "computer_controller": probe.computer_controller_live,
        "skills": [
            "fmcsa_carrier_verify",
            "deep_lead_qualifier",
            "manifest_msrp_check",
            "auction_deal_scout",
            "freight_portal_rates",
            "whatsapp_stage_lot",
            "whatsapp_commit_send",
            "whatsapp_catch_loads",
            "facebook_groups_stage_lot",
            "whatsapp_crm_sync",
            "carrier_pod_harvester"
        ]
    });

    let (status, val) = match crate::netsync::server_request(
        "POST",
        "/api/agent/pump/claim",
        Some(json!({
            "worker_label": label,
            "capabilities": caps,
        })),
    )
    .await
    {
        Ok(res) => res,
        Err(e) => {
            set_state(|s| s.last_error = format!("Could not reach the server: {e}"));
            return;
        }
    };

    if !(200..300).contains(&status) {
        let err = val
            .get("error")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("Worker claim returned HTTP {status}."));
        set_state(|s| s.last_error = err);
        return;
    }

    set_state(|s| {
        s.last_heartbeat_at = Utc::now().to_rfc3339();
        s.last_error.clear();
    });

    let Some(task) = val.get("task").filter(|t| t.is_object()) else {
        return;
    };

    let task_id = task
        .get("id")
        .or_else(|| task.get("task_id"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if task_id.is_empty() {
        return;
    }
    let skill_kind = task
        .get("skill_kind")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let title = task
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or(&skill_kind)
        .trim()
        .to_string();
    let input = task.get("input").cloned().unwrap_or_else(|| json!({}));
    let execution_plan = task
        .get("execution_plan")
        .cloned()
        .unwrap_or_else(|| json!({}));

    set_state(|s| {
        s.last_task_title = title.clone();
        s.last_task_status = "running".into();
    });

    let _ = crate::netsync::server_request(
        "POST",
        "/api/agent/pump/progress",
        Some(json!({
            "task_id": task_id,
            "progress_step": 1,
            "progress_label": format!("Eclipse desktop worker running {}...", title),
        })),
    )
    .await;

    let outcome = execute_task(&skill_kind, &title, &input, &execution_plan, probe).await;
    let report_body = match outcome {
        Ok((result, artifacts)) => {
            set_state(|s| {
                s.last_task_status = "succeeded".into();
                s.last_error.clear();
                s.completed_count = s.completed_count.saturating_add(1);
            });
            json!({
                "task_id": task_id,
                "status": "succeeded",
                "result": result,
                "artifacts": artifacts,
            })
        }
        Err(err_msg) => {
            set_state(|s| {
                s.last_task_status = "failed".into();
                s.last_error = err_msg.clone();
            });
            json!({
                "task_id": task_id,
                "status": "failed",
                "error_text": err_msg,
                "result": {},
            })
        }
    };

    if let Err(e) =
        crate::netsync::server_request("POST", "/api/agent/pump/report", Some(report_body)).await
    {
        tracing::warn!("noca_pump: report failed for task {task_id}: {e}");
    }
}

async fn execute_task(
    skill_kind: &str,
    title: &str,
    input: &Value,
    execution_plan: &Value,
    probe: EnvProbe,
) -> Result<(Value, Value), String> {
    match skill_kind {
        "fmcsa_carrier_verify" => run_fmcsa_carrier_verify(input).await,
        "deep_lead_qualifier" => run_deep_lead_qualifier(input).await,
        "manifest_msrp_check" => run_manifest_msrp_check(title, input).await,
        "auction_deal_scout" => run_auction_deal_scout(input, probe).await,
        "freight_portal_rates" => run_freight_portal_rates(input, execution_plan, probe).await,
        "whatsapp_stage_lot"
        | "whatsapp_commit_send"
        | "whatsapp_catch_loads"
        | "facebook_groups_stage_lot"
        | "whatsapp_crm_sync"
        | "carrier_pod_harvester" => {
            run_interactive_desktop_skill(skill_kind, input, execution_plan, probe).await
        }
        other => {
            if let Some(url) = input.get("url").and_then(|v| v.as_str()) {
                if probe.browser_controller_live {
                    let _ = validate_public_url(url).await?;
                    let state = run_browser_controller_visit(url).await?;
                    return Ok((
                        json!({
                            "skill_kind": other,
                            "url": url,
                            "state": state,
                        }),
                        json!([]),
                    ));
                }
            }
            Err(format!("Unsupported desktop worker skill: {other}"))
        }
    }
}

// ---------------------------------------------------------------------------
// Tier A: Local Loopback NOCA Browser/Computer Controllers + NOCA CLI
// ---------------------------------------------------------------------------

fn build_loopback_controller_client(base_url: &str) -> Result<reqwest::Client, String> {
    if !is_loopback_url(base_url) {
        return Err(format!(
            "Refusing to build TLS-relaxed controller client for non-loopback URL: {base_url}"
        ));
    }
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Ecliptr-Desktop-NOCA/1.0");
    if base_url.starts_with("https://") {
        // Only enabled for verified loopback 127.0.0.1/localhost NOCA containers.
        builder = builder.danger_accept_invalid_certs(true);
    }
    builder
        .build()
        .map_err(|e| format!("Failed to initialize NOCA controller HTTP client: {e}"))
}

fn attach_noca_auth(req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    match std::env::var("NOCA_BEARER_TOKEN") {
        Ok(tok) if !tok.trim().is_empty() => req.bearer_auth(tok.trim()),
        _ => req,
    }
}

async fn controller_post_json(
    client: &reqwest::Client,
    base_url: &str,
    path: &str,
    body: Value,
) -> Result<Value, String> {
    let url = format!("{}{}", base_url.trim_end_matches('/'), path);
    let resp = attach_noca_auth(client.post(&url).json(&body))
        .send()
        .await
        .map_err(|e| format!("NOCA controller {path} failed: {e}"))?;
    let status = resp.status();
    let val: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let msg = val
            .get("error")
            .or_else(|| val.get("detail"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        return Err(if msg.is_empty() {
            format!("NOCA controller {path} returned HTTP {}", status.as_u16())
        } else {
            format!("NOCA controller {path}: {msg}")
        });
    }
    Ok(val)
}

async fn controller_get_json(
    client: &reqwest::Client,
    base_url: &str,
    path: &str,
) -> Result<Value, String> {
    let url = format!("{}{}", base_url.trim_end_matches('/'), path);
    let resp = attach_noca_auth(client.get(&url))
        .send()
        .await
        .map_err(|e| format!("NOCA controller {path} failed: {e}"))?;
    let status = resp.status();
    let val: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        return Err(format!(
            "NOCA controller {path} returned HTTP {}",
            status.as_u16()
        ));
    }
    Ok(val)
}

async fn run_browser_controller_visit(target_url: &str) -> Result<Value, String> {
    let base_url = controller_base_url(
        "NOCA_BROWSER_URL",
        "NOCA_BROWSER_ADDR",
        DEFAULT_BROWSER_ADDR,
    )
    .ok_or_else(|| "NOCA Browser Controller URL is not a valid loopback address.".to_string())?;
    let client = build_loopback_controller_client(&base_url)?;

    let init = controller_post_json(&client, &base_url, "/session/initiate", json!({})).await?;
    let session_id = init
        .get("session_id")
        .or_else(|| init.get("id"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let nav_res = controller_post_json(
        &client,
        &base_url,
        "/navigation/go-to-url",
        json!({ "url": target_url, "session_id": session_id }),
    )
    .await;

    let state_res = match nav_res {
        Ok(_) => {
            controller_post_json(
                &client,
                &base_url,
                "/state/get-current-state",
                json!({ "session_id": session_id }),
            )
            .await
        }
        Err(e) => Err(e),
    };

    let _ = controller_post_json(
        &client,
        &base_url,
        "/session/cleanup",
        json!({ "session_id": session_id }),
    )
    .await;

    state_res
}

async fn run_noca_cli_task(
    skill_kind: &str,
    input: &Value,
    execution_plan: &Value,
) -> Result<(Value, Value), String> {
    let sandbox = execution_plan
        .pointer("/rung_2_native/command")
        .and_then(|v| v.as_str())
        .and_then(|cmd| {
            if cmd.contains("--sandbox desktop") {
                Some("desktop")
            } else if cmd.contains("--sandbox browser") {
                Some("browser")
            } else {
                None
            }
        })
        .unwrap_or("browser");

    let input_json = serde_json::to_string(input).unwrap_or_else(|_| "{}".into());
    let mut cmd = tokio::process::Command::new("noca");
    cmd.args(["task", "start", "--sandbox", sandbox, "--output", "json"])
        .env("ECLIPTR_SKILL_KIND", skill_kind)
        .env("ECLIPTR_TASK_INPUT", input_json);

    let out = tokio::time::timeout(Duration::from_secs(90), cmd.output())
        .await
        .map_err(|_| "Local noca CLI timed out after 90s.".to_string())?
        .map_err(|e| format!("Failed to launch local noca CLI: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "noca CLI exited with {}: {}",
            out.status,
            stderr.trim()
        ));
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    let parsed: Value = serde_json::from_str(stdout.trim()).map_err(|e| {
        format!("Local noca CLI did not return valid JSON output ({e}).")
    })?;
    let artifacts = parsed
        .get("artifacts")
        .cloned()
        .unwrap_or_else(|| json!([]));
    Ok((parsed, artifacts))
}

async fn run_freight_portal_rates(
    input: &Value,
    execution_plan: &Value,
    probe: EnvProbe,
) -> Result<(Value, Value), String> {
    if !probe.browser_controller_live && !probe.noca_cli_found {
        return Err(INTERACTIVE_SESSION_FAILURE_MSG.to_string());
    }
    if probe.noca_cli_found && std::env::var("NOCA_CLI_EXEC").as_deref() == Ok("1") {
        return run_noca_cli_task("freight_portal_rates", input, execution_plan).await;
    }
    if !probe.browser_controller_live {
        return Err(INTERACTIVE_SESSION_FAILURE_MSG.to_string());
    }

    let portals = input
        .get("portals")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if portals.is_empty() {
        return Err("No enabled freight portals configured in Eclipse Skills.".to_string());
    }

    let mut visited = Vec::new();
    for p in &portals {
        let url = p.get("url").and_then(|v| v.as_str()).unwrap_or("").trim();
        if url.is_empty() {
            continue;
        }
        let _ = validate_public_url(url).await?;
        let state = run_browser_controller_visit(url).await?;
        visited.push(json!({
            "portal": p.get("name").and_then(|v| v.as_str()).unwrap_or(url),
            "url": url,
            "page_title": state.get("title").cloned().unwrap_or(json!("")),
        }));
    }

    // Never fabricate freight quotes: require explicit portal extraction rules or noca CLI automation.
    Err(format!(
        "Visited {} freight portal(s) in local NOCA Browser Controller, but automated quote extraction requires an active logged-in NOCA workflow (set NOCA_CLI_EXEC=1 with authenticated portal sessions).",
        visited.len()
    ))
}

async fn run_interactive_desktop_skill(
    skill_kind: &str,
    input: &Value,
    execution_plan: &Value,
    probe: EnvProbe,
) -> Result<(Value, Value), String> {
    if !probe.computer_controller_live && !probe.browser_controller_live && !probe.noca_cli_found {
        return Err(INTERACTIVE_SESSION_FAILURE_MSG.to_string());
    }
    if probe.noca_cli_found && std::env::var("NOCA_CLI_EXEC").as_deref() == Ok("1") {
        return run_noca_cli_task(skill_kind, input, execution_plan).await;
    }
    if probe.computer_controller_live {
        let base_url = controller_base_url(
            "NOCA_COMPUTER_URL",
            "NOCA_COMPUTER_ADDR",
            DEFAULT_COMPUTER_ADDR,
        )
        .ok_or_else(|| "NOCA Computer Controller URL is not a valid loopback address.".to_string())?;
        let client = build_loopback_controller_client(&base_url)?;
        let _shot = controller_get_json(&client, &base_url, "/screenshot").await?;
        let _snap = controller_get_json(&client, &base_url, "/accessibility/snapshot").await?;
        return Err(format!(
            "Local NOCA Computer Controller is live, but '{skill_kind}' requires NOCA CLI execution (NOCA_CLI_EXEC=1) with an active logged-in session; refusing to fake send or stage."
        ));
    }
    Err(INTERACTIVE_SESSION_FAILURE_MSG.to_string())
}

// ---------------------------------------------------------------------------
// Tier B: Residential-IP SSRF-Safe Public Web Runner
// ---------------------------------------------------------------------------

pub(crate) fn ip_is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let oct = v4.octets();
            let cgnat = oct[0] == 100 && (oct[1] & 0xc0) == 64;
            let reserved_ietf = oct[0] == 192 && oct[1] == 0 && oct[2] == 0;
            let test_net_1 = oct[0] == 192 && oct[1] == 0 && oct[2] == 2;
            let benchmark = oct[0] == 198 && (oct[1] == 18 || oct[1] == 19);
            let test_net_2 = oct[0] == 198 && oct[1] == 51 && oct[2] == 100;
            let test_net_3 = oct[0] == 203 && oct[1] == 0 && oct[2] == 113;
            let future = oct[0] >= 240;
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || cgnat
                || reserved_ietf
                || test_net_1
                || benchmark
                || test_net_2
                || test_net_3
                || future)
        }
        IpAddr::V6(v6) => {
            let ula = (v6.segments()[0] & 0xfe00) == 0xfc00;
            let link_local = (v6.segments()[0] & 0xffc0) == 0xfe80;
            let v4_mapped_non_public = v6.to_ipv4_mapped().map(|v4| !ip_is_public(IpAddr::V4(v4))).unwrap_or(false);
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || ula
                || link_local
                || v6.to_ipv4_mapped().is_some() && v4_mapped_non_public
                || v6.to_ipv4_mapped().is_some())
        }
    }
}

pub(crate) fn url_host_is_public_syntax(url_str: &str) -> Result<reqwest::Url, String> {
    let trimmed = url_str.trim();
    let url = reqwest::Url::parse(trimmed).map_err(|e| format!("Invalid URL '{trimmed}': {e}"))?;
    if !matches!(url.scheme(), "https" | "http") {
        return Err(format!("Blocked non-HTTP(S) URL scheme: {}", url.scheme()));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Blocked URL with embedded credentials.".to_string());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "URL has no host.".to_string())?
        .trim_matches(|c| c == '[' || c == ']')
        .to_ascii_lowercase();
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".arpa")
    {
        return Err(format!("Blocked non-public host: {host}"));
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if !ip_is_public(ip) {
            return Err(format!("Blocked non-public IP address: {ip}"));
        }
    } else if !host.contains('.') {
        return Err(format!("Blocked single-label host: {host}"));
    }
    Ok(url)
}

async fn validate_public_url(url_str: &str) -> Result<reqwest::Url, String> {
    let url = url_host_is_public_syntax(url_str)?;
    let host = url
        .host_str()
        .ok_or_else(|| "URL has no host.".to_string())?
        .trim_matches(|c| c == '[' || c == ']');
    let port = url.port_or_known_default().unwrap_or(443);

    if let Ok(ip) = host.parse::<IpAddr>() {
        if !ip_is_public(ip) {
            return Err(format!("Blocked non-public IP: {ip}"));
        }
        return Ok(url);
    }

    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("DNS lookup failed for {host}: {e}"))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("DNS returned no addresses for {host}."));
    }
    if !addrs.iter().all(|a| ip_is_public(a.ip())) {
        return Err(format!("Blocked DNS resolution to non-public IP for {host}."));
    }
    Ok(url)
}

fn public_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Ecliptr-Desktop-Worker/1.0 (+https://ecliptr.app)")
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))
}

async fn fetch_public_text(client: &reqwest::Client, raw_url: &str) -> Result<(String, String), String> {
    let mut current = validate_public_url(raw_url).await?;
    for _ in 0..=MAX_REDIRECTS {
        let mut resp = client
            .get(current.clone())
            .send()
            .await
            .map_err(|e| format!("Fetch failed for {}: {e}", current))?;
        if resp.status().is_redirection() {
            if let Some(loc) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()) {
                let next = current
                    .join(loc)
                    .map_err(|e| format!("Invalid redirect URL: {e}"))?;
                current = validate_public_url(next.as_str()).await?;
                continue;
            }
        }
        if !resp.status().is_success() {
            return Err(format!("HTTP {} from {}", resp.status().as_u16(), current));
        }
        let mut buf = Vec::new();
        while let Ok(Some(chunk)) = resp.chunk().await {
            buf.extend_from_slice(&chunk);
            if buf.len() >= MAX_PUBLIC_BODY_BYTES {
                break;
            }
        }
        return Ok((
            current.to_string(),
            String::from_utf8_lossy(&buf).into_owned(),
        ));
    }
    Err(format!("Too many redirects fetching {raw_url}"))
}

async fn run_fmcsa_carrier_verify(input: &Value) -> Result<(Value, Value), String> {
    let mc = input
        .get("mc_number")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .trim_start_matches("MC-")
        .trim_start_matches("MC")
        .trim()
        .to_string();
    let dot = input
        .get("dot_number")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let cname = input
        .get("carrier_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let (query_param, query_string) = if !dot.is_empty() {
        ("USDOT", dot.clone())
    } else if !mc.is_empty() {
        ("MC_MX", mc.clone())
    } else if !cname.is_empty() {
        ("NAME", cname.clone())
    } else {
        return Err("Provide dot_number, mc_number, or carrier_name for FMCSA check.".to_string());
    };

    let target = validate_public_url("https://safer.fmcsa.dot.gov/query.asp").await?;
    let client = public_http_client()?;
    let form = [
        ("searchtype", "ANY"),
        ("query_type", "queryCarrierSnapshot"),
        ("query_param", query_param),
        ("query_string", query_string.as_str()),
    ];
    let resp = client
        .post(target)
        .form(&form)
        .send()
        .await
        .map_err(|e| format!("FMCSA SAFER request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("FMCSA SAFER returned HTTP {}.", resp.status().as_u16()));
    }
    let html = resp
        .text()
        .await
        .map_err(|e| format!("FMCSA SAFER response unreadable: {e}"))?;
    let parsed = parse_safer_html(&html, &mc, &dot, &cname);
    Ok((parsed, json!([])))
}

fn parse_safer_html(html: &str, mc_hint: &str, dot_hint: &str, name_hint: &str) -> Value {
    let tag_re = Regex::new(r"(?s)<[^>]+>").unwrap();
    let ws_re = Regex::new(r"\s+").unwrap();
    let strip = |s: &str| -> String {
        let no_tags = tag_re.replace_all(s, " ");
        let decoded = no_tags
            .replace("&nbsp;", " ")
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&#39;", "'")
            .replace("&quot;", "\"");
        ws_re.replace_all(decoded.trim(), " ").to_string()
    };

    let extract_field = |label_pat: &str| -> String {
        let pat = format!(r"(?is){label_pat}\s*:?\s*</t[hd]>\s*<t[hd][^>]*>(.*?)</t[hd]>");
        if let Ok(re) = Regex::new(&pat) {
            if let Some(caps) = re.captures(html) {
                if let Some(m) = caps.get(1) {
                    return strip(m.as_str());
                }
            }
        }
        String::new()
    };

    let lower = html.to_ascii_lowercase();
    let not_found = lower.contains("record not found")
        || lower.contains("no records matching")
        || lower.contains("carrier is not found");

    let legal_name = extract_field("Legal Name");
    let dba_name = extract_field("DBA Name");
    let entity_type = extract_field("Entity Type");
    let operating_status = extract_field("(?:Operating|USDOT) Status");
    let oos_date = extract_field("Out of Service Date");
    let dot_number = {
        let v = extract_field("USDOT Number");
        if v.is_empty() { dot_hint.to_string() } else { v }
    };
    let mc_number = {
        let v = extract_field("MC/MX/FF Number\\(s\\)");
        if v.is_empty() { mc_hint.to_string() } else { v }
    };
    let power_units = extract_field("Power Units");
    let drivers = extract_field("Drivers");
    let safety_rating = extract_field("Safety Rating");
    let phys_addr = extract_field("Physical Address");

    let found = !not_found && (!legal_name.is_empty() || !operating_status.is_empty());
    let display_name = if !legal_name.is_empty() {
        legal_name.clone()
    } else if !dba_name.is_empty() {
        dba_name.clone()
    } else {
        name_hint.to_string()
    };

    let summary_line = if !found {
        format!(
            "FMCSA SAFER check ({}{}{}): no matching active carrier snapshot found.",
            if !display_name.is_empty() { format!("{display_name} ") } else { String::new() },
            if !mc_number.is_empty() { format!("MC {mc_number} ") } else { String::new() },
            if !dot_number.is_empty() { format!("DOT {dot_number}") } else { String::new() }
        )
    } else {
        let status_txt = if operating_status.is_empty() { "Status unknown" } else { &operating_status };
        let rating_txt = if safety_rating.is_empty() { "Unrated" } else { &safety_rating };
        let oos_txt = if oos_date.is_empty() || oos_date.eq_ignore_ascii_case("none") {
            "No OOS".to_string()
        } else {
            format!("OOS: {oos_date}")
        };
        format!(
            "FMCSA SAFER ({display_name}, DOT {dot_number}, MC {mc_number}): {status_txt} · {oos_txt} · Rating: {rating_txt} · Units: {power_units} / Drivers: {drivers}"
        )
    };

    json!({
        "found": found,
        "reachable": true,
        "legal_name": legal_name,
        "dba_name": dba_name,
        "entity_type": entity_type,
        "operating_status": operating_status,
        "out_of_service_date": oos_date,
        "dot_number": dot_number,
        "mc_number": mc_number,
        "power_units": power_units,
        "drivers": drivers,
        "safety_rating": safety_rating,
        "physical_address": phys_addr,
        "summary_line": summary_line,
    })
}

fn extract_first_email(html: &str) -> Option<String> {
    static EMAIL_RE: OnceLock<Regex> = OnceLock::new();
    let re = EMAIL_RE.get_or_init(|| {
        Regex::new(r"(?i)\b([a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,12})\b").unwrap()
    });
    for cap in re.captures_iter(html) {
        let candidate = cap[1].to_ascii_lowercase();
        if candidate.ends_with(".png")
            || candidate.ends_with(".jpg")
            || candidate.ends_with(".webp")
            || candidate.ends_with(".svg")
            || candidate.contains("example.com")
            || candidate.contains("sentry.io")
            || candidate.contains("wixpress.com")
        {
            continue;
        }
        return Some(candidate);
    }
    None
}

fn extract_html_title(html: &str) -> String {
    static TITLE_RE: OnceLock<Regex> = OnceLock::new();
    let re = TITLE_RE.get_or_init(|| Regex::new(r"(?is)<title[^>]*>(.*?)</title>").unwrap());
    re.captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_default()
}

fn normalize_website_url(raw: &str) -> String {
    let t = raw.trim();
    if t.starts_with("https://") || t.starts_with("http://") {
        t.to_string()
    } else {
        format!("https://{t}")
    }
}

async fn run_deep_lead_qualifier(input: &Value) -> Result<(Value, Value), String> {
    let client = public_http_client()?;
    let mode = input
        .get("mode")
        .and_then(|v| v.as_str())
        .unwrap_or("noemail");

    let mut targets: Vec<(String, String, String)> = Vec::new();
    if let Some(arr) = input.get("leads").or_else(|| input.get("candidates")).and_then(|v| v.as_array()) {
        for item in arr.iter().take(25) {
            let id = item
                .get("lead_id")
                .or_else(|| item.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let company = item
                .get("company")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let site = item
                .get("website")
                .or_else(|| item.get("url"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if !site.is_empty() {
                targets.push((id, company, normalize_website_url(&site)));
            }
        }
    } else if let Some(arr) = input.get("urls").and_then(|v| v.as_array()) {
        for item in arr.iter().take(25) {
            if let Some(site) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                targets.push((String::new(), String::new(), normalize_website_url(site)));
            }
        }
    } else if let Some(site) = input.get("website").or_else(|| input.get("url")).and_then(|v| v.as_str()) {
        let s = site.trim();
        if !s.is_empty() {
            targets.push((String::new(), String::new(), normalize_website_url(s)));
        }
    }

    let mut updates = Vec::new();
    let mut qualified_sites_count = 0usize;

    for (lead_id, company, url) in &targets {
        let Ok((_, html)) = fetch_public_text(&client, url).await else {
            continue;
        };
        let title = extract_html_title(&html);
        if let Some(email) = extract_first_email(&html) {
            qualified_sites_count += 1;
            updates.push(json!({
                "lead_id": lead_id,
                "company": if company.is_empty() { title.clone() } else { company.clone() },
                "email": email,
                "personal_line": title,
                "website": url,
            }));
        }
    }

    let preview: Vec<Value> = updates.iter().take(12).cloned().collect();
    Ok((
        json!({
            "checked_count": targets.len(),
            "qualified_sites_count": qualified_sites_count,
            "update_count": updates.len(),
            "updates": updates,
            "preview": preview,
            "mode": mode,
        }),
        json!([]),
    ))
}

async fn run_manifest_msrp_check(title: &str, input: &Value) -> Result<(Value, Value), String> {
    let client = public_http_client()?;
    static PRICE_RE: OnceLock<Regex> = OnceLock::new();
    let price_re = PRICE_RE.get_or_init(|| {
        Regex::new(r#"(?i)(?:price|amount)["']?\s*[:=]\s*["']?\$?\s*(\d{1,5}(?:\.\d{2})?)"#).unwrap()
    });

    let items = input
        .get("items")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let target_label = input
        .get("target_label")
        .or_else(|| input.pointer("/lot/name"))
        .and_then(|v| v.as_str())
        .unwrap_or(title)
        .to_string();

    let mut comps = Vec::new();
    for item in items.iter().take(15) {
        let item_title = item
            .get("title")
            .or_else(|| item.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("Item")
            .to_string();
        let claimed = item
            .get("msrp")
            .or_else(|| item.get("claimed_msrp"))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let Some(url) = item.get("url").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Ok((final_url, html)) = fetch_public_text(&client, url).await else {
            continue;
        };
        if let Some(live) = price_re
            .captures(&html)
            .and_then(|c| c.get(1))
            .and_then(|m| m.as_str().parse::<f64>().ok())
        {
            if claimed <= 0.0 || claimed > live * 1.45 {
                comps.push(json!({
                    "title": item_title,
                    "claimed_msrp": claimed,
                    "live_price": live,
                    "source": final_url,
                }));
            }
        }
    }

    let summary_line = format!(
        "Desktop MSRP check on {target_label}: checked {} item(s), flagged {} comp(s).",
        items.len(),
        comps.len()
    );
    Ok((
        json!({
            "target_label": target_label,
            "checked_count": items.len(),
            "flagged_count": comps.len(),
            "comps": comps,
            "summary_line": summary_line,
        }),
        json!([]),
    ))
}

async fn run_auction_deal_scout(input: &Value, probe: EnvProbe) -> Result<(Value, Value), String> {
    let mut urls: Vec<String> = input
        .get("urls")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    if urls.is_empty() {
        if let Some(u) = input.get("url").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            urls.push(u.to_string());
        }
    }
    if urls.is_empty() {
        return Err("Provide at least one public auction URL to scout.".to_string());
    }

    let client = public_http_client()?;
    let mut listings = Vec::new();
    for url in urls.iter().take(10) {
        let _ = validate_public_url(url).await?;
        if probe.browser_controller_live {
            if let Ok(state) = run_browser_controller_visit(url).await {
                listings.push(json!({
                    "url": url,
                    "title": state.get("title").cloned().unwrap_or(json!("")),
                    "mode": "noca_browser",
                }));
                continue;
            }
        }
        if let Ok((final_url, html)) = fetch_public_text(&client, url).await {
            listings.push(json!({
                "url": final_url,
                "title": extract_html_title(&html),
                "mode": "residential_http",
            }));
        }
    }

    Ok((
        json!({
            "scouted_count": listings.len(),
            "listings": listings,
            "summary_line": format!("Scouted {} public auction page(s).", listings.len()),
        }),
        json!([]),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_label_formats_hostname_and_falls_back() {
        assert_eq!(
            format_worker_label(Some("jacks-imac.local")),
            "jacks-imac.local (Desktop App)"
        );
        assert_eq!(format_worker_label(Some("  ")), "Office Desktop (Desktop App)");
        assert_eq!(format_worker_label(None), "Office Desktop (Desktop App)");
    }

    #[test]
    fn loopback_only_checks_reject_remote_hosts_and_urls() {
        assert!(is_loopback_addr("127.0.0.1:8001"));
        assert!(is_loopback_addr("localhost:8000"));
        assert!(is_loopback_addr("[::1]:8001"));
        assert!(!is_loopback_addr("192.168.1.50:8001"));
        assert!(!is_loopback_addr("ecliptr.app:443"));
        assert!(!is_loopback_addr("0.0.0.0:8001"));

        assert!(is_loopback_url("https://127.0.0.1:8001"));
        assert!(is_loopback_url("http://localhost:8000/screenshot"));
        assert!(!is_loopback_url("https://10.0.0.5:8001"));
        assert!(!is_loopback_url("https://example.com:8001"));
        assert!(!is_loopback_url("file:///etc/passwd"));
    }

    #[test]
    fn ssrf_public_url_guard_blocks_private_loopback_metadata_and_schemes() {
        assert!(url_host_is_public_syntax("https://safer.fmcsa.dot.gov/query.asp").is_ok());
        assert!(url_host_is_public_syntax("http://8.8.8.8/test").is_ok());

        // Loopback, RFC1918, link-local / cloud metadata, CGNAT, single-label, non-http
        assert!(url_host_is_public_syntax("http://127.0.0.1:8001").is_err());
        assert!(url_host_is_public_syntax("http://localhost/admin").is_err());
        assert!(url_host_is_public_syntax("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(url_host_is_public_syntax("http://10.0.0.1/").is_err());
        assert!(url_host_is_public_syntax("http://172.16.0.1/").is_err());
        assert!(url_host_is_public_syntax("http://192.168.1.1/").is_err());
        assert!(url_host_is_public_syntax("http://100.64.0.1/").is_err());
        assert!(url_host_is_public_syntax("http://[::1]/").is_err());
        assert!(url_host_is_public_syntax("http://[fe80::1]/").is_err());
        assert!(url_host_is_public_syntax("http://[fc00::1]/").is_err());
        assert!(url_host_is_public_syntax("http://metadata.internal/").is_err());
        assert!(url_host_is_public_syntax("file:///etc/passwd").is_err());
        assert!(url_host_is_public_syntax("https://user:pass@example.com/").is_err());
    }
}
