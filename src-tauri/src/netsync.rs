//! Phase 2 — desktop network-sync client.
//!
//! When a server connection is configured (base URL + employee session token),
//! the desktop pushes its local sync events to the central server and pulls the
//! org's events back, so a hosted customer's desktop stays in sync WITHOUT a
//! shared sync folder. It is completely inert until a connection is configured —
//! BJM's existing folder-sync setup is unaffected.
//!
//! Reliability:
//!   - Outbound events persist in `netsync_outbound`, so nothing is lost across
//!     restarts or while offline; they're pushed (and removed) once back online.
//!   - Pull is idempotent: `sync::apply_remote` skips already-applied event ids,
//!     so pulling our own pushed events (which the server echoes into the org's
//!     pull log) is a harmless no-op — no echo loop.
//!   - Conflict resolution is the same per-column HLC LWW used by folder sync.

use anyhow::{Context, Result};
use serde::Deserialize;
use std::collections::HashMap;
use std::time::Duration;

use crate::db::pool;
use crate::sync::{self, SyncEvent};

const PUSH_BATCH: i64 = 200;
/// R-564: the most event text one push carries (the server accepts 32 MB; JSON escaping and the
/// envelope add to it). A single event bigger than this still goes on its own.
const PUSH_BATCH_BYTES: usize = 12 * 1024 * 1024;
const POLL_SECS: u64 = 20;

/// What `auto_heal_if_behind` currently covers. Bump ONLY when the heal check
/// widens (e.g. new tables in `key_tables`), so devices gated off under a narrower
/// check get one more pass — without re-healing the fleet on every release.
/// "3" = the generation that added the financial tables. "4" adds `freight_bookings` (R-400), so a
/// device that updates after bookings already exist restores them from the server's snapshot
/// (`logistics_payouts`, R-401, rides the same pass: neither shipped under generation 3).
/// "5" adds `bills` and `bill_payments` (R-449), so a device that updates after bills exist restores
/// them from the server's snapshot (a device older than the bills tables dead-letters their events).
/// "6" adds the R-459 `freight_bookings` columns (load number, quote, appointment and actual times,
/// docks, carrier, pay due date). Pull keeps only columns the device has, so a device that updates
/// after loads already exist restores them from the server's snapshot to fill the new columns in
/// (the row count is unchanged, so only a generation change triggers it).
/// "7" is the same kind of pass for the R-464 and R-465 columns on `freight_bookings` (the shipping
/// charge choice, the booking override stamps, the carrier cost the quote was built on and the
/// markup). A column-only change: the refresh list below stays `freight_bookings` alone.
/// "8" adds the R-519 tables `warehouse_loads`, `warehouse_cases` and `warehouse_load_outs` to the
/// count check, so a device that updates after deliveries, cases or sales already exist restores
/// them from the server's snapshot (an older device dead-letters their events). Without it a sale
/// made on the phone would read as stock still there on a desktop that updated later.
/// "9" adds `warehouse_load_pallets` (R-535: where each pallet stands, full or not) for the same reason.
/// "10" adds `warehouse_buys` and `warehouse_buy_orders` (R-488: what a product or a delivery cost,
/// and the orders taken from it), so a desktop that updates after a buy was recorded on the phone
/// shows the same cost.
/// "11" adds `warehouse_floors` (R-550: the buildings drawn on the floor plan) and the four placement
/// columns on `warehouse_load_pallets`, so a desktop that updates after a floor plan was drawn on the
/// phone restores the buildings and where each pallet stands from the server's snapshot.
/// "12" is the same kind of pass for the R-551 columns on `freight_bookings` (`buy_id`, the buy a truck
/// brings in, and `bank_txn_id`, the bank row that paid its carrier). A column-only change: the refresh
/// list below stays `freight_bookings` alone.
/// "13" is the same kind of pass for the R-554 columns: `warehouse_cases.code` (the code written on a
/// box) and `warehouse_load_pallets.layers`/`per_layer` (how its boxes stack), so a desktop that updates
/// after boxes were set up on the phone shows their codes. `freight_bookings` stays in the refresh list
/// for a device that skips generation 12.
/// "14" adds `manifests`, `manifest_rules` and `manifest_column_maps` (R-564: saved manifests, the
/// category rules Jack set and how each supplier's columns were read), so a desktop that updates after
/// a manifest was saved or a rule set on the phone restores them from the server's snapshot.
/// "15" adds `item_codes` (R-568: the company's barcodes, each matched once) to the count check, and
/// refreshes `warehouse_cases` and `warehouse_loads` for their new columns (`unmatched_json`, the units
/// scanned into a box and not matched yet, and `unit`), so a desktop that updates after boxes were
/// scanned on the phone shows what is waiting in them.
/// "19" is the same kind of pass for the R-596 columns on `warehouse_buys` (the invoice, the units counted in
/// and the day, the refund owed, the manifest name, the deal a buy came from), so a desktop that updates after
/// a purchase order was made on the phone shows it whole.
/// "20" is the same kind of pass for the R-648 columns, `warehouse_loads.buy_id` (the load whose pallets a
/// delivery holds) and `warehouse_floors.cleared_json` (the map's last Clear inventory), so a desktop that
/// updates after a load was received or the map cleared on the phone shows the same map.
/// "21" is the same kind of pass for `warehouse_buys.sold_out_at` (R-715, a load marked sold out), so a desktop that
/// updates after a load was marked sold out on the phone shows it sold out.
/// "22" is the same kind of pass for `warehouse_load_outs.cash_total` and `sold_on` (R-784, a cash sale off a pallet),
/// so a desktop that updates after a cash sale was made on the phone counts it on its load.
const HEAL_GENERATION: &str = "22";
/// Tables the current generation refreshes from the snapshot even when the counts agree, because
/// it changed what a row CARRIES rather than which tables exist, so the count check in
/// `auto_heal_if_behind` cannot see the gap. Only these tables are touched, never the whole
/// workspace. Generations "6" (R-459), "7" (R-464) and "12" (R-551): `freight_bookings`, which only flows server to device, so the
/// server's copy is always the one to keep. Generation "13" (R-554) adds `warehouse_cases` and
/// `warehouse_load_pallets`, whose new columns are written on the phone. Generation "15" (R-568) adds
/// `warehouse_loads` (its `unit`); `warehouse_cases` gained `unmatched_json`. Empty for a generation that
/// only widens the tables.
const HEAL_REFRESH_TABLES: &[&str] = &["freight_bookings", "warehouse_cases", "warehouse_load_pallets", "warehouse_loads", "warehouse_buys", "warehouse_floors", "warehouse_load_outs"];

/// The user-data tables a device clones via /api/sync/snapshot and compares via
/// /api/sync/counts. Must mirror the server's `SNAPSHOT_TABLES`. `staff_accounts`
/// arrives hash-stripped; `settings` is keyed by `key`; `deal_reps` by
/// `deal_flow_id` — both handled by `sync::primary_key`.
const SNAPSHOT_TABLES: &[&str] = &[
    "clients", "interactions", "invoices", "deals", "deal_flows", "suppliers",
    "supplier_price_history", "quotes", "inventory", "payment_methods", "payments",
    "scheduled_sends", "newsletter_schedules", "messages", "categories", "notes",
    "pending_approvals", "forms", "checkup_sessions", "checkup_items", "refunds",
    "client_credits", "rep_payouts", "intake_sources", "deal_reps", "staff_accounts", "offers",
    "settings",
    // Supplier contact history (R-239) -- suppliers themselves already snapshot, so without
    // this a fresh install would show a supplier with no contact history at all.
    "supplier_interactions",
    // Priority1 freight tracking (R-277) — a fresh install shows each deal's shipment status.
    "shipments",
    // Financial engine tables — the server already snapshots these; without them a
    // device that missed events (or a fresh install) could never heal its ledger via
    // Repair sync. Restore is UPSERT-only, so this only ADDS rows, never prunes.
    "bank_txn", "bank_allocation", "cash_purchase", "business_expense", "reserve_entry", "loan", "deal_receipts",
    // Booking memory (R-018): rules are org knowledge since v0.15.139.
    "txn_rule",
    // Lot engine (R-200). Small by construction: one row per sheet, one per saved lot,
    // and one per slot actually touched — never one per cleaned stack. The stacks are an
    // artifact fetched over an authenticated route, not oplog rows.
    "lot_sheet", "lot_slot_state", "lot_build",
    // Warehouse stock (R-326): a fresh install shows the same boxes on the shelf.
    "warehouse_items",
    // The warehouse map (R-330).
    "warehouse_layouts",
    // The pallets of each order (R-348).
    "warehouse_pallets",
    // A delivery coming in and its cases (R-519).
    "warehouse_loads",
    "warehouse_cases",
    // The pairs each order took from a delivery (R-519 phase 2).
    "warehouse_load_outs",
    // A delivery's pallets as records (R-535).
    "warehouse_load_pallets",
    // The floor plan's buildings (R-550).
    "warehouse_floors",
    // What a product or a delivery cost, and its orders (R-488).
    "warehouse_buys",
    "warehouse_buy_orders",
    // Freight bookings (R-400): the Logistics screen's rows, one per truck.
    "freight_bookings",
    // The logistics payee's pay record (R-401), server-authored like the bookings.
    "logistics_payouts",
    // Bills and the bank payments linked to them (R-449): authored by the desktop and the phone.
    "bills", "bill_payments",
    // Saved manifests, the rules set on them and the column maps (R-564).
    "manifests", "manifest_rules", "manifest_column_maps",
    // The company's barcodes (R-568).
    "item_codes",
    // Imported bank statements, their period and balances (R-579).
    "bank_statement",
    // Bank transactions not in the ledger as the bank states them, until answered (R-586).
    "bank_declined",
    // Which computer feeds each bank account, and each one's last clean pull of it (R-590).
    "bank_feed",
];

pub fn ensure_tables() -> Result<()> {
    let conn = pool().get()?;
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS netsync_outbound (
            event_id   TEXT PRIMARY KEY,
            event_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        "#,
    )?;
    // A push event the server accepts (HTTP 200) but never names in applied[]/rejected[]
    // is a transient server-side apply failure: it stays queued and retries. Count how many
    // passes it has survived so a permanently un-appliable ("poison") event is dead-lettered
    // instead of wedging the head of the queue. Idempotent — the duplicate-column error on
    // installs that already have the column is ignored.
    let _ = conn.execute(
        "ALTER TABLE netsync_outbound ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0",
        [],
    );
    // Durable queue for photo/manifest BYTES (which don't ride the oplog). A best-effort
    // inline upload can fail — offline, 5xx, or the app closing mid-flight — and without a
    // record the bytes strand on the origin device forever, blank on every other device
    // and the storefront. Keyed by the relative media path (one row per file), drained on
    // every poll tick with retry-until-acked + dead-letter, exactly like netsync_outbound.
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS netsync_media_outbound (
            rel        TEXT PRIMARY KEY,
            lot_id     TEXT NOT NULL,
            kind       TEXT NOT NULL,
            attempts   INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        "#,
    )?;
    Ok(())
}

// ---------- connection state (in device_state, which never syncs) ----------

fn state_get(key: &str) -> Option<String> {
    let conn = pool().get().ok()?;
    conn.query_row("SELECT value FROM device_state WHERE key=?1", [key], |r| r.get(0))
        .ok()
        .filter(|s: &String| !s.is_empty())
}

fn state_set(key: &str, val: &str) {
    if let Ok(conn) = pool().get() {
        let _ = conn.execute(
            "INSERT INTO device_state (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            [key, val],
        );
    }
}

fn state_del(key: &str) {
    if let Ok(conn) = pool().get() {
        let _ = conn.execute("DELETE FROM device_state WHERE key=?1", [key]);
    }
}

pub struct NetConfig {
    pub url: String,
    pub token: String,
}

/// The active server connection, if one is configured.
pub fn config() -> Option<NetConfig> {
    Some(NetConfig {
        url: state_get("netsync_url")?,
        token: state_get("netsync_token")?,
    })
}

/// NOTE: "a token string is stored", NOT "sync works" — an expired token is
/// indistinguishable from a live one here. Health is `auth_state()`.
pub fn is_enabled() -> bool {
    config().is_some()
}

/// The server accepted this device's credential. `key` is the stamp for the leg
/// that succeeded (`netsync_last_pull_at` / `netsync_last_push_at`), recorded only
/// on a real 2xx so status can never show green off an assumption.
fn note_sync_ok(key: &str) {
    state_set(key, &chrono::Utc::now().to_rfc3339());
    state_del("netsync_auth_lost");
    state_del(AUTH_REASON_KEY);
}

/// The server rejected this device and a refresh couldn't save it: the user must
/// sign in again. Sticky until a call actually succeeds.
fn note_auth_lost() {
    state_set("netsync_auth_lost", "1");
}

/// R-560: device_state key holding why the server refused this device's session (`expired`,
/// `password_changed`, `account_off`, `signed_out`), read from the refresh route's 401 body. Cleared
/// wherever `netsync_auth_lost` is.
const AUTH_REASON_KEY: &str = "netsync_auth_reason";

/// R-560: why a token refresh did not produce a token. Only `Refused` means the person must sign in
/// again; `Transient` (no network, a timeout, 429, a 5xx) means try again next tick and read offline.
pub(crate) enum RefreshFail {
    Refused,
    Transient(anyhow::Error),
}

impl std::fmt::Display for RefreshFail {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RefreshFail::Refused => write!(f, "refresh refused by the server"),
            RefreshFail::Transient(e) => write!(f, "{}", e),
        }
    }
}

/// R-560: only a 401 or 403 from the refresh route is the server saying no. Everything else is a
/// blip that must not sign the device out.
fn refresh_status_is_refusal(status: u16) -> bool {
    status == 401 || status == 403
}

/// R-560: the `reason` field of a refresh refusal body, or None when the body has none.
fn refusal_reason(body: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(body)
        .ok()?
        .get("reason")?
        .as_str()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
}

/// Trade the stored token for a fresh one. The server accepts a token that expired within the idle
/// window, so a device that was merely closed for a while heals itself. Stores and returns the new
/// token. On a refusal the server's reason is stored for the sign-in-again sheet.
pub(crate) async fn refresh_token(base: &str, token: &str) -> std::result::Result<String, RefreshFail> {
    let resp = http()
        .post(format!("{}/api/auth/employee/refresh", base))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| RefreshFail::Transient(anyhow::Error::new(e).context("refresh request")))?;
    let status = resp.status();
    if refresh_status_is_refusal(status.as_u16()) {
        let body = resp.text().await.unwrap_or_default();
        match refusal_reason(&body) {
            Some(r) => state_set(AUTH_REASON_KEY, &r),
            None => state_del(AUTH_REASON_KEY),
        }
        return Err(RefreshFail::Refused);
    }
    if !status.is_success() {
        return Err(RefreshFail::Transient(anyhow::anyhow!("refresh failed: HTTP {}", status)));
    }
    let body: LoginResp = resp.json().await.map_err(|e| RefreshFail::Transient(anyhow::Error::new(e).context("refresh decode")))?;
    let new_token = body
        .token
        .context("refresh returned no token")
        .map_err(RefreshFail::Transient)?;
    state_set("netsync_token", &new_token);
    tracing::info!("netsync: session token refreshed");
    Ok(new_token)
}

/// R-400: device_state key set when the account that last connected here only sees the Logistics
/// screen. It outlives the sign-in on purpose: with no one signed in a device counts as the
/// owner's (no staff session = privileged), and without this mark the sync loop would start pulling
/// the workspace the moment the Logistics person signed out.
const LOGISTICS_ONLY_KEY: &str = "netsync_logistics_only";

/// R-400: whether this device is in Logistics-only mode: the marked device, or one whose signed-in
/// account is a Logistics-only one. It never pulls or pushes the workspace, and the sync loop
/// skips it. Lifted by `connect` for any other account.
pub fn logistics_only_device() -> bool {
    state_get(LOGISTICS_ONLY_KEY).is_some() || crate::employees::session_is_logistics_only()
}

/// R-400: one call to the server as the signed-in account, with the stored token. Refreshes the
/// token once when it is refused. Returns the HTTP status and the JSON body (`Null` for an empty
/// or non-JSON one) so each caller decides what a status means; only a connection that could not
/// be made at all is an error. `path` starts with `/api/`; the base is the stored server URL.
pub async fn server_request(method: &str, path: &str, body: Option<serde_json::Value>) -> Result<(u16, serde_json::Value)> {
    let cfg = config().context("Sign in to your workspace first.")?;
    let base = cfg.url.trim_end_matches('/').to_string();
    let method = reqwest::Method::from_bytes(method.trim().to_ascii_uppercase().as_bytes()).context("unknown method")?;
    let mut token = cfg.token;
    let mut refreshed = false;
    loop {
        let mut req = http().request(method.clone(), format!("{}{}", base, path)).bearer_auth(&token);
        if let Some(b) = &body {
            req = req.json(b);
        }
        let resp = req.send().await.context("request failed")?;
        let status = resp.status().as_u16();
        if status == 401 && !refreshed {
            refreshed = true;
            match refresh_token(&base, &token).await {
                Ok(t) => {
                    token = t;
                    continue;
                }
                // R-560: a blip is not a sign-out. The caller reads it as no connection.
                Err(RefreshFail::Transient(e)) => {
                    tracing::warn!("netsync request: token refresh failed: {}", e);
                    return Err(e.context("Could not reach the server."));
                }
                Err(RefreshFail::Refused) => tracing::warn!("netsync request: the server refused to refresh the session"),
            }
        }
        if status == 401 {
            note_auth_lost();
        }
        let text = resp.text().await.unwrap_or_default();
        let value = serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
        return Ok((status, value));
    }
}

/// R-744: the same signed-in request with raw bytes each way, for the picture or video on a team message. A video
/// is tens of megabytes, so this one waits five minutes where the others wait thirty seconds.
pub async fn server_bytes(method: &str, path: &str, headers: &[(&str, String)], body: Option<Vec<u8>>) -> Result<(u16, Vec<u8>)> {
    let cfg = config().context("Sign in to your workspace first.")?;
    let base = cfg.url.trim_end_matches('/').to_string();
    let method = reqwest::Method::from_bytes(method.trim().to_ascii_uppercase().as_bytes()).context("unknown method")?;
    let mut token = cfg.token;
    let mut refreshed = false;
    loop {
        let mut req = http().request(method.clone(), format!("{}{}", base, path)).bearer_auth(&token).timeout(Duration::from_secs(300));
        for (k, v) in headers {
            req = req.header(*k, v);
        }
        if let Some(b) = &body {
            req = req.header("Content-Type", "application/octet-stream").body(b.clone());
        }
        let resp = req.send().await.context("request failed")?;
        let status = resp.status().as_u16();
        if status == 401 && !refreshed {
            refreshed = true;
            match refresh_token(&base, &token).await {
                Ok(t) => {
                    token = t;
                    continue;
                }
                Err(RefreshFail::Transient(e)) => return Err(e.context("Could not reach the server.")),
                Err(RefreshFail::Refused) => tracing::warn!("netsync request: the server refused to refresh the session"),
            }
        }
        if status == 401 {
            note_auth_lost();
        }
        let bytes = resp.bytes().await.context("request failed")?.to_vec();
        return Ok((status, bytes));
    }
}

/// How long after the last server-confirmed pull/push this device still counts as
/// live. Three poll ticks — long enough to ride out one missed tick or a blip,
/// short enough that a device that genuinely stopped talking stops reading green.
const STALE_AFTER_SECS: i64 = (POLL_SECS as i64) * 3;

/// Honest sync health: `auth_lost` (server rejected us — user action needed), `ok`
/// (server confirmed a pull/push within STALE_AFTER_SECS), else `offline`.
fn auth_state() -> &'static str {
    if !is_enabled() {
        return "offline";
    }
    if state_get("netsync_auth_lost").is_some() {
        return "auth_lost";
    }
    let newest = ["netsync_last_pull_at", "netsync_last_push_at"]
        .iter()
        .filter_map(|k| state_get(k))
        .filter_map(|s| chrono::DateTime::parse_from_rfc3339(&s).ok())
        .max();
    match newest {
        Some(t) if (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_seconds() <= STALE_AFTER_SECS => "ok",
        _ => "offline",
    }
}

pub(crate) fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_default()
}

/// Publish this device's last-fetched bank/card balance to the server so devices
/// WITHOUT the Plaid link (Mac, mobile) can display it. Best-effort — the Plaid
/// token stays local; only these two numbers travel. A failure just leaves the
/// other devices showing their previous value.
pub async fn publish_bank_balance(bank: f64, card: f64) {
    let cfg = match config() { Some(c) => c, None => return };
    let base = cfg.url.trim_end_matches('/').to_string();
    let url = format!("{}/api/bank-balance", base);
    let _ = http()
        .post(&url)
        .bearer_auth(&cfg.token)
        .json(&serde_json::json!({ "bank_balance": bank, "card_balance": card }))
        .send()
        .await;
}

/// R-518: the balance, plus when this device last pulled its banks and each bank's health, for the phone and the
/// website (which hold no Plaid link). Names, times and error text only. The balance numbers are always in the same
/// body, so a server that predates the health keys stores the balance as before and ignores the rest.
/// R-529: with the reserve account ({designated, linked, parked, label}) for the phone's Free cash; a server older than
/// deploy-249 ignores the key.
/// R-618: with every account's balance and books check (`accounts`); a server older than deploy-315 ignores the key.
/// R-678: with each account's logo by id (`logos`); a server older than deploy-340 ignores the key.
pub async fn publish_bank_balance_and_health(bank: f64, card: f64, last_sync: Option<String>, banks: Vec<serde_json::Value>, reserve: serde_json::Value, bank_check: serde_json::Value, accounts: serde_json::Value, logos: serde_json::Value) {
    let cfg = match config() { Some(c) => c, None => return };
    let url = format!("{}/api/bank-balance", cfg.url.trim_end_matches('/'));
    let _ = http()
        .post(&url)
        .bearer_auth(&cfg.token)
        .json(&serde_json::json!({ "bank_balance": bank, "card_balance": card, "pulled_at": last_sync, "banks": banks, "reserve": reserve, "bank_check": bank_check, "accounts": accounts, "logos": logos }))
        .send()
        .await;
}

/// R-493: the bank rows a Plaid sync just brought in (`{ id, amount, money_in }`), so the server raises a notice
/// per row and a phone push. Best-effort: a lost report costs an alert, never a row.
/// R-571: the server skips a row it does not hold yet, so a failed push used to lose the alert for good. The push and
/// each report are tried three times, 5 seconds apart; the server keys each notice on its row, so a repeat never
/// buzzes twice.
pub async fn report_bank_activity(txns: Vec<serde_json::Value>) {
    let cfg = match config() { Some(c) => c, None => return };
    // R-518 (PS-26): the server now builds each alert from the stored row, so the rows go up first.
    for attempt in 1..=3 {
        match push_pending().await {
            Ok(_) => break,
            Err(e) => {
                tracing::warn!("bank activity: push before report failed (try {}): {}", attempt, e);
                if attempt < 3 { tokio::time::sleep(std::time::Duration::from_secs(5)).await; }
            }
        }
    }
    let url = format!("{}/api/bank/activity", cfg.url.trim_end_matches('/'));
    for chunk in txns.chunks(50) {
        for attempt in 1..=3 {
            let sent = http().post(&url).bearer_auth(&cfg.token).json(&serde_json::json!({ "txns": chunk })).send().await;
            if matches!(&sent, Ok(r) if r.status().is_success()) { break; }
            tracing::warn!("bank activity: report failed (try {})", attempt);
            if attempt < 3 { tokio::time::sleep(std::time::Duration::from_secs(5)).await; }
        }
    }
}

/// R-493: name the Plaid items this desktop holds to the server's doorbell, so Plaid's webhook rings are kept for
/// them. True when the server took the list.
pub async fn register_doorbell(item_ids: &[String]) -> bool {
    let Some(cfg) = config() else { return false };
    let url = format!("{}/api/bank/doorbell", cfg.url.trim_end_matches('/'));
    matches!(
        http().post(&url).bearer_auth(&cfg.token).json(&serde_json::json!({ "item_ids": item_ids })).send().await,
        Ok(r) if r.status().is_success()
    )
}

/// R-493: when each of this org's Plaid items last rang, as (item id, rang at). None when the server could not say.
pub async fn doorbell_rings() -> Option<Vec<(String, String)>> {
    let cfg = config()?;
    let url = format!("{}/api/bank/doorbell", cfg.url.trim_end_matches('/'));
    let resp = http().get(&url).bearer_auth(&cfg.token).timeout(Duration::from_secs(10)).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let v: serde_json::Value = resp.json().await.ok()?;
    Some(
        v.get("rings")?
            .as_array()?
            .iter()
            .filter_map(|r| Some((r.get("item_id")?.as_str()?.to_string(), r.get("rang_at")?.as_str()?.to_string())))
            .collect(),
    )
}

/// The last-known bank/card balance a connected device published for this org, if
/// any: (bank, card, as_of_rfc3339). None when nothing's been published or the
/// server is unreachable — the caller then falls back to its own manual figure.
pub async fn fetch_published_bank_balance() -> Option<(f64, f64, String)> {
    let cfg = config()?;
    let base = cfg.url.trim_end_matches('/').to_string();
    let url = format!("{}/api/bank-balance", base);
    // Short timeout on purpose: this call sits in the Financials Overview load path,
    // so the shared 30s client made the whole screen hang for half a minute whenever
    // the server was unreachable. A missing balance falls back to the manual figure —
    // far better than a frozen page.
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
        .unwrap_or_default();
    let resp = client.get(&url).bearer_auth(&cfg.token).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let v: serde_json::Value = resp.json().await.ok()?;
    if !v.get("connected").and_then(|x| x.as_bool()).unwrap_or(false) {
        return None;
    }
    let bank = v.get("bank_balance").and_then(|x| x.as_f64())?;
    let card = v.get("card_balance").and_then(|x| x.as_f64()).unwrap_or(0.0);
    let at = v.get("as_of").and_then(|x| x.as_str()).unwrap_or("").to_string();
    Some((bank, card, at))
}

/// The server's current inventory (id, name, status) for this device's org. Used to
/// reconcile lots that were deleted here but never cleared the server (a sync gap left
/// a stale tombstone or the delete was dropped) — the desktop diffs this against local.
pub async fn fetch_server_inventory() -> Result<Vec<serde_json::Value>, String> {
    let cfg = config().ok_or("Not connected to the server")?;
    let url = format!("{}/api/inventory", cfg.url.trim_end_matches('/'));
    let resp = http().get(&url).bearer_auth(&cfg.token).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    resp.json().await.map_err(|e| e.to_string())
}

/// Ask the server to sign one-click unsubscribe URLs for a batch of recipient emails
/// (the desktop can't sign the server's tokens itself). Returns email→url, scoped to
/// this device's org. Empty when offline/unauthed — the caller then falls back to a
/// reply-to-unsubscribe line so every email still carries an opt-out.
pub async fn fetch_unsubscribe_urls(emails: Vec<String>) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    if emails.is_empty() { return out; }
    let cfg = match config() { Some(c) => c, None => return out };
    let base = cfg.url.trim_end_matches('/').to_string();
    let url = format!("{}/api/unsubscribe/mint", base);
    let resp = match http().post(&url).bearer_auth(&cfg.token).json(&serde_json::json!({ "emails": emails })).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return out,
    };
    let v: serde_json::Value = match resp.json().await { Ok(v) => v, Err(_) => return out };
    if let Some(map) = v.get("urls").and_then(|u| u.as_object()) {
        for (k, val) in map {
            if let Some(s) = val.as_str() { out.insert(k.clone(), s.to_string()); }
        }
    }
    out
}

// ---------- local → server (push) ----------

/// Queue a locally-recorded event for push. Called from `sync::record_*`.
///
/// Enqueue is UNCONDITIONAL — deliberately not gated on `is_enabled()`. A write made
/// while disconnected / signed-out / auth-lost is precisely the write that exists in
/// only one place, and gating here dropped it with no trace: the row lived on locally
/// while no event ever reached the server, and restore then read that absence as
/// "deleted upstream" and pruned the only copy. Only PUSHING is gated on being
/// configured + authed (`push_pending` / `push_now` / `spawn_loop`); the durable record
/// is not. This is also what `connect`'s "flush anything queued before connecting"
/// push has always assumed.
///
/// No age/count cap, on purpose: the queue is the only durable evidence that a local
/// write has not reached the server, so evicting the oldest entries would delete
/// exactly the events least likely to have been pushed — these are the books. Growth is
/// self-limiting: local events are ~700 bytes and a heavy day is ~1k events (well under
/// 1 MB/day, and SQLite does not care), and the queue drains to empty on the first poll
/// tick after a connection exists.
pub fn on_local_event(event: &SyncEvent) {
    // A swallowed failure here is the very bug this function exists to prevent, so it
    // is logged loudly rather than dropped on the floor (`ensure_tables` only warns on
    // failure, so a missing queue table is reachable).
    let queued = (|| -> Result<()> {
        let json = serde_json::to_string(event)?;
        pool().get()?.execute(
            "INSERT OR IGNORE INTO netsync_outbound (event_id, event_json, created_at) VALUES (?1,?2,?3)",
            rusqlite::params![event.id, json, chrono::Utc::now().to_rfc3339()],
        )?;
        Ok(())
    })();
    if let Err(e) = queued {
        tracing::error!(
            "netsync: FAILED to queue local event {} — this write may never reach the server: {}",
            event.id, e
        );
    }
}

/// What the server did with each event in a pushed batch. Both fields are absent on
/// a server that predates the per-event ack — see `push_pending`.
#[derive(Deserialize)]
struct PushResp {
    /// Applied AND appended to the org's pull log — durable, and every other device
    /// will pull it. The ONLY safe reason to drop an event from the queue.
    applied: Option<Vec<String>>,
    /// Permanently refused (non-pushable table, or a row owned by another org).
    /// Retrying can never change the answer, so these are dropped too — otherwise
    /// the first one would sit at the head of the queue and block it forever. The
    /// desktop queues every local event, including tables the server won't take
    /// (deal_reps, staff_accounts, roles), so this is a normal, common case.
    rejected: Option<Vec<String>>,
}

/// Push all queued events to the server in batches. An event leaves the queue ONLY
/// when the server NAMES it applied (or permanently rejected). HTTP 200 is not an
/// ack: the server warns-and-continues past an event whose apply fails and still
/// returns 200, so deleting the whole batch on 200 — which is what this used to do —
/// silently and permanently dropped those events from the only device that had them.
/// Anything unnamed stays queued and retries on the next pass.
pub async fn push_pending() -> Result<usize> {
    // R-400: a Logistics-only device never pushes the workspace (the server would refuse it too).
    if logistics_only_device() {
        return Ok(0);
    }
    let cfg = match config() {
        Some(c) => c,
        None => return Ok(0),
    };
    let base = cfg.url.trim_end_matches('/').to_string();
    let url = format!("{}/api/sync/push", base);
    let mut token = cfg.token;
    // One refresh attempt per pass — a token that's still rejected after a fresh
    // mint is a real sign-out, not an expiry, and retrying can't fix it.
    let mut refreshed = false;
    let mut total = 0;
    // Events the server saw (HTTP 200) but did NOT name applied or rejected — a transient
    // apply error server-side. Deduped across every batch this pass: a stuck event sits at
    // the head of the queue and reappears in each full batch, so this keeps it counted at
    // most ONCE per pass. Maps event_id -> its JSON, so a dead-letter can preserve the payload.
    let mut stuck_this_pass: HashMap<String, String> = HashMap::new();
    loop {
        let batch: Vec<(String, String)> = {
            let conn = pool().get()?;
            let mut stmt = conn.prepare(
                "SELECT event_id, event_json FROM netsync_outbound ORDER BY created_at LIMIT ?1",
            )?;
            let rows = stmt.query_map([PUSH_BATCH], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            rows.flatten().collect()
        };
        if batch.is_empty() {
            break;
        }
        // R-564: a saved manifest's event can run to several MB (its lines), and the server takes
        // 32 MB a push. Cut the batch by bytes so a few of those queued together never make a push
        // the server refuses whole (a 413 would retry every event in it, then dead-letter them).
        // One event always goes, however big: the per-event caps live in manifest_store.rs.
        let fetched = batch.len() as i64;
        let batch: Vec<(String, String)> = {
            let mut kept = Vec::with_capacity(batch.len());
            let mut bytes = 0usize;
            for e in batch {
                if !kept.is_empty() && bytes + e.1.len() > PUSH_BATCH_BYTES {
                    break;
                }
                bytes += e.1.len();
                kept.push(e);
            }
            kept
        };
        let cut_short = (batch.len() as i64) < fetched;
        let events: Vec<serde_json::Value> = batch
            .iter()
            .filter_map(|(_, j)| serde_json::from_str(j).ok())
            .collect();
        let resp = http()
            .post(&url)
            .bearer_auth(&token)
            .json(&serde_json::json!({ "events": events }))
            .send()
            .await
            .context("push request")?;
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            // Nothing was deleted from the queue, so re-entering the loop re-selects
            // and re-sends this exact batch with the new token.
            if !refreshed {
                refreshed = true;
                match refresh_token(&base, &token).await {
                    Ok(t) => {
                        token = t;
                        continue;
                    }
                    // R-560: only a refusal signs the device out; a blip retries next tick.
                    Err(RefreshFail::Transient(e)) => {
                        tracing::warn!("netsync push: token refresh failed: {}", e);
                        anyhow::bail!("token refresh failed, will retry");
                    }
                    Err(RefreshFail::Refused) => tracing::warn!("netsync push: the server refused to refresh the session"),
                }
            }
            note_auth_lost();
            anyhow::bail!("unauthorized: sign in again");
        }
        if !resp.status().is_success() {
            anyhow::bail!("push failed: HTTP {}", resp.status());
        }
        note_sync_ok("netsync_last_push_at");
        let acked: PushResp = resp.json().await.context("push response")?;
        // No `applied` field = a server older than the per-event ack. Fall back to the
        // historical behaviour (200 clears the batch) rather than keeping everything
        // queued: against an old server nothing would ever be named, so the queue could
        // never drain, this loop would re-send the same full batch forever, and every
        // later local write would pile up behind it. That trade only exists if the
        // droplet is rolled BACK after this ships, and the fallback is no worse than
        // what shipping today already does.
        let done: Vec<String> = match &acked.applied {
            Some(applied) => applied
                .iter()
                .chain(acked.rejected.iter().flatten())
                .cloned()
                .collect(),
            None => {
                tracing::warn!(
                    "netsync push: server did not ack events individually (old build) — \
                     falling back to clearing the batch on HTTP 200"
                );
                batch.iter().map(|(id, _)| id.clone()).collect()
            }
        };
        {
            let conn = pool().get()?;
            for id in &done {
                let _ = conn.execute("DELETE FROM netsync_outbound WHERE event_id=?1", [id]);
            }
        }
        // Whatever the server didn't account for stays queued. Remember it (with its payload)
        // so its retry count is bumped exactly once at the end of the pass, below.
        {
            let done_set: std::collections::HashSet<&str> = done.iter().map(|s| s.as_str()).collect();
            for (id, json) in &batch {
                if !done_set.contains(id.as_str()) {
                    stuck_this_pass.entry(id.clone()).or_insert_with(|| json.clone());
                }
            }
        }
        if done.len() < batch.len() {
            tracing::warn!(
                "netsync push: server did not apply {} of {} event(s) — still queued, will retry",
                batch.len() - done.len(),
                batch.len()
            );
        }
        total += done.len();
        // Nothing left the queue, so re-selecting would hand back the same batch —
        // stop and let the next poll tick retry. Otherwise keep draining: the events
        // that stayed behind sit at the head and ride along with the next batch, so
        // one un-appliable event can't stall everything queued behind it.
        if done.is_empty() || (!cut_short && (batch.len() as i64) < PUSH_BATCH) {
            break;
        }
    }
    // Once per pass: bump the retry count of every event the server saw but didn't account
    // for, and dead-letter any that have now exhausted their budget so a poison event can't
    // wedge the queue forever. A dead-letter is never a silent drop — the payload is saved
    // in sync_dead_letters and the underlying local row is untouched, so Repair/Restore can
    // recover it. This is the push-side mirror of the pull loop's MAX_STUCK_RETRIES guard.
    if !stuck_this_pass.is_empty() {
        // 10 attempts at a 20s poll gave up after barely THREE MINUTES — shorter than a
        // server deploy, a restart, or a brief outage. A money write (an allocation, a
        // cash entry) caught in that window stopped being retried forever: it stays
        // correct on this device but never reaches the server or any other device, and
        // the only trace is a log line plus a `sync_dead_letters` row that NO screen
        // reads. That is a silent divergence in the ledger, which is precisely what
        // must not happen. 90 attempts is ~30 minutes — long enough to ride out a
        // deploy or a restart, still bounded so a genuinely poison event cannot wedge
        // the queue head forever (which is the reason a cap exists at all).
        const MAX_PUSH_RETRIES: i64 = 90;
        if let Ok(conn) = pool().get() {
            for (id, json) in &stuck_this_pass {
                // The event may have been acked in a LATER batch this pass; UPDATE changes a
                // row only if it's still queued. 0 rows changed = already gone, so skip it —
                // this is what keeps a transiently-failed-then-succeeded event from counting.
                let changed = conn
                    .execute(
                        "UPDATE netsync_outbound SET attempts = attempts + 1 WHERE event_id=?1",
                        [id],
                    )
                    .unwrap_or(0);
                if changed == 0 {
                    continue;
                }
                let attempts: i64 = conn
                    .query_row(
                        "SELECT attempts FROM netsync_outbound WHERE event_id=?1",
                        [id],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                if attempts >= MAX_PUSH_RETRIES {
                    match sync::dead_letter_outbound(
                        id,
                        json,
                        "push: server accepted the request but never applied or rejected this event",
                    ) {
                        Ok(()) => {
                            let _ = conn
                                .execute("DELETE FROM netsync_outbound WHERE event_id=?1", [id]);
                            tracing::error!(
                                "netsync push: dead-lettered event {} after {} failed push attempts — \
                                 payload saved to sync_dead_letters and the local row is intact; \
                                 run Repair/Restore if the server is missing this write",
                                id,
                                attempts
                            );
                        }
                        // Couldn't record it durably → we haven't earned the right to drop it.
                        // Leave it queued (attempts stays bumped) and try again next pass.
                        Err(e) => {
                            tracing::error!("netsync push: could not dead-letter {}: {}", id, e)
                        }
                    }
                }
            }
        }
    }
    Ok(total)
}

// ---------- server → local (pull) ----------

#[derive(Deserialize)]
struct PullResp {
    events: Vec<SyncEvent>,
    cursor: i64,
}

/// Pull the org's events after our stored cursor and apply them locally, paging
/// until caught up. Idempotent — re-applying a seen event is a no-op.
pub async fn pull_apply() -> Result<usize> {
    // R-400: a Logistics-only device never pulls the workspace: it holds no deals and no money.
    if logistics_only_device() {
        return Ok(0);
    }
    let cfg = match config() {
        Some(c) => c,
        None => return Ok(0),
    };
    let base = cfg.url.trim_end_matches('/').to_string();
    let mut token = cfg.token;
    // One refresh attempt per pass — see push_pending.
    let mut refreshed = false;
    // If a previous pass recorded a failed event but then hit a network error before it
    // could rewind (an early `?` return), honor that pending rewind now so the failed
    // event is re-pulled instead of being stranded below the advanced cursor.
    if let Some(pending) = state_get("netsync_rewind_pending").and_then(|s| s.parse::<i64>().ok()) {
        let cur: i64 = state_get("netsync_pull_cursor").and_then(|s| s.parse().ok()).unwrap_or(0);
        if pending < cur {
            state_set("netsync_pull_cursor", &pending.to_string());
        }
        state_set("netsync_rewind_pending", "");
    }
    // R-400: booking events that landed this pass. When the pass ends, however it ends, completed
    // deals whose books a booking moved are checked, and a delivery is announced (see freight.rs).
    let mut freight = crate::freight::PullHook::default();
    // R-449: bills events that landed this pass. When the pass ends, the payments the other device's
    // bills and links make possible are linked here, and the open screens are told (see bills.rs).
    let mut bills = crate::bills::PullHook::default();
    let mut applied = 0;
    // Cursor of the first page in which an event FAILED to apply this pass. We keep
    // paging (so a later event — e.g. a not-yet-seen parent row — still gets applied),
    // then rewind the stored cursor to here so the failed events are RE-ATTEMPTED next
    // tick instead of being skipped forever. The old code advanced unconditionally,
    // permanently stranding any event that errored (the "stuck device" data-loss class).
    let mut earliest_failure: Option<i64> = None;
    // Every event that failed THIS pass, with why. These ids — not the range they happen
    // to sit in — are what a give-up may skip.
    let mut failed: Vec<(String, String)> = Vec::new();
    loop {
        let cursor: i64 = state_get("netsync_pull_cursor")
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let resp = http()
            .get(format!("{}/api/sync/pull?cursor={}", base, cursor))
            .bearer_auth(&token)
            .send()
            .await
            .context("pull request")?;
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            // Nothing was applied and the cursor is untouched, so re-entering the loop
            // re-issues this exact request with the new token.
            if !refreshed {
                refreshed = true;
                match refresh_token(&base, &token).await {
                    Ok(t) => {
                        token = t;
                        continue;
                    }
                    // R-560: only a refusal signs the device out; a blip retries next tick.
                    Err(RefreshFail::Transient(e)) => {
                        tracing::warn!("netsync pull: token refresh failed: {}", e);
                        anyhow::bail!("token refresh failed, will retry");
                    }
                    Err(RefreshFail::Refused) => tracing::warn!("netsync pull: the server refused to refresh the session"),
                }
            }
            note_auth_lost();
            anyhow::bail!("unauthorized: sign in again");
        }
        if !resp.status().is_success() {
            anyhow::bail!("pull failed: HTTP {}", resp.status());
        }
        note_sync_ok("netsync_last_pull_at");
        let body: PullResp = resp.json().await.context("pull decode")?;
        let n = body.events.len();
        let mut page_failed = false;
        for ev in &body.events {
            if let Err(e) = sync::apply_remote(ev) {
                tracing::warn!("netsync apply failed for {}: {}", ev.id, e);
                failed.push((ev.id.clone(), e.to_string()));
                page_failed = true;
            } else {
                applied += 1;
                freight.note(ev);
                bills.note(ev);
            }
        }
        if page_failed && earliest_failure.is_none() {
            earliest_failure = Some(cursor);
            // Persist immediately so a later-page network error (an early return below)
            // can't lose the fact that this page needs re-pulling next tick.
            state_set("netsync_rewind_pending", &cursor.to_string());
        }
        // Advance the cursor only after applying, so a crash mid-page re-pulls it.
        state_set("netsync_pull_cursor", &body.cursor.to_string());
        if n == 0 || body.cursor <= cursor {
            break;
        }
    }

    // If anything failed this pass, rewind the stored cursor to the earliest failed
    // page so those events are retried next tick — but bound the retries so a genuinely
    // un-appliable ("poison") event is dead-lettered after N tries rather than re-pulling
    // the same page forever.
    const MAX_STUCK_RETRIES: u32 = 5;
    match earliest_failure {
        Some(rewind) => {
            // We reached the end of the pass, so the crash-safety marker has done its job;
            // the bounded logic below owns the cursor from here.
            state_set("netsync_rewind_pending", "");
            let prev: i64 = state_get("netsync_stuck_cursor").and_then(|s| s.parse().ok()).unwrap_or(-1);
            let attempts: u32 = if prev == rewind {
                state_get("netsync_stuck_attempts").and_then(|s| s.parse().ok()).unwrap_or(0)
            } else {
                0
            };
            if attempts >= MAX_STUCK_RETRIES {
                // Give up on the events that actually failed — BY ID, one at a time. The old
                // code gave up on a RANGE: it left the cursor at the head of the pass, so
                // every event between the poison one and the head was skipped without ever
                // being applied or even looked at (this is what erased the Mac's financials
                // — the first bank_txn event failed, and everything after it went with it).
                // Dead-lettering marks these ids applied, so the next pass re-pulls this
                // same page and applies every OTHER event in it normally.
                for (id, reason) in &failed {
                    match sync::dead_letter(id, reason) {
                        Ok(()) => tracing::error!(
                            "netsync: dead-lettered event {} after {} failed attempts: {} — run Restore from server if data is missing",
                            id, attempts, reason
                        ),
                        // Couldn't record it, so we haven't earned the right to skip it.
                        // The rewind below re-pulls it and we try again.
                        Err(e) => tracing::error!("netsync: could not dead-letter {}: {}", id, e),
                    }
                }
                state_set("netsync_stuck_cursor", "");
                state_set("netsync_stuck_attempts", "0");
            } else {
                state_set("netsync_stuck_cursor", &rewind.to_string());
                state_set("netsync_stuck_attempts", &(attempts + 1).to_string());
            }
            // Rewind either way. This is the structural half of the invariant: a failed
            // page is the cursor's ceiling, and the ONLY way past it is every failing
            // event in it being applied or dead-lettered. There is no branch that leaves
            // the cursor above an event this device never accounted for.
            state_set("netsync_pull_cursor", &rewind.to_string());
        }
        None => {
            if state_get("netsync_stuck_cursor").map(|s| !s.is_empty()).unwrap_or(false) {
                state_set("netsync_stuck_cursor", "");
                state_set("netsync_stuck_attempts", "0");
            }
        }
    }
    // R-590: a bank row delete refused earlier because work still pointed at it goes through once that work has
    // gone, whether this pull applied that or it went on this device.
    crate::sync::retry_deferred_deletes();
    Ok(applied)
}

/// Background loop: push then pull every POLL_SECS. Safe to spawn unconditionally —
/// it no-ops while no connection is configured. When a pull APPLIES changes (e.g. a
/// pending client / approval was resolved on another device), emit `netsync-applied`
/// so the UI can refresh views like the approvals bell to post-sync state.
pub fn spawn_loop(app: tauri::AppHandle) {
    use tauri::Emitter;
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(POLL_SECS));
        let mut ticks: u32 = 0;
        // R-400: the snapshot heal otherwise runs only at sign-in, which a device that updates
        // while already signed in never does again. Once per launch, gated by HEAL_GENERATION, so it
        // costs nothing unless this build widened what heal covers (it did: freight_bookings).
        let mut heal_checked = false;
        // R-555: the once-per-computer re-work of completed deals waits for a pull that reached the server, so it never
        // runs on a stale copy of the links (an app opened offline) and pushes that over the server's figures.
        let mut linked_checked = false;
        loop {
            interval.tick().await;
            // Runs on the first tick (an immediate baseline at startup) and every
            // CHECK_EVERY_TICKS after. Sits ABOVE the is_enabled gate on purpose: the
            // orphan-link invariant is about this device's books and holds whether or
            // not a server is configured.
            if ticks % CHECK_EVERY_TICKS == 0 {
                run_invariant_checks();
            }
            ticks = ticks.wrapping_add(1);
            if !is_enabled() || logistics_only_device() {
                continue;
            }
            if let Err(e) = push_pending().await {
                tracing::warn!("netsync push: {}", e);
            }
            // Drain the durable media queue every tick so photo/manifest bytes that failed
            // their inline upload (offline, 5xx, app closed) keep retrying until the server
            // confirms them — the byte equivalent of push_pending.
            push_media_pending().await;
            let mut pulled = false;
            match pull_apply().await {
                Ok(n) if n > 0 => {
                    pulled = true;
                    // R-666: a personal account's rows another computer imported leave the books here, on the
                    // owner's computer, before the screens re-read. A device with no marks does nothing.
                    if let Ok(c) = crate::db::pool().get() { crate::personal::sweep(&c); }
                    // Remote changes landed locally — nudge the front-end to re-read
                    // (bell counts, approvals list, client list) from post-sync state.
                    let _ = app.emit("netsync-applied", n);
                    // Rows that just arrived may reference photos/manifests whose bytes
                    // don't ride the oplog. Pull the missing files so a device isn't left
                    // with blank images. Fire-and-forget so the poll loop isn't blocked.
                    let app2 = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Ok(r) = crate::commands::reconcile_inventory_media().await {
                            if r.downloaded > 0 {
                                let _ = app2.emit("inventory-media-updated", r.downloaded);
                            }
                        }
                    });
                }
                Ok(_) => pulled = true,
                Err(e) => tracing::warn!("netsync pull: {}", e),
            }
            if !heal_checked {
                heal_checked = true;
                auto_heal_if_behind().await;
                r553_carrier_pass();
            }
            if pulled && !linked_checked {
                linked_checked = true;
                r555_linked_pass();
            }
            // Push org-shared config AFTER pull, so the down-path has applied any sibling
            // admin's change to our local settings first and we never push a staler value.
            // Hash-gated, so it only hits the network when the config actually changed.
            push_shared_settings().await;
            // Periodic full media reconcile, independent of whether this tick applied new
            // oplog events. Covers late-arriving bytes (a row synced before its file was
            // uploaded) and files owed to a device that healed its rows via snapshot/Repair
            // — neither of which produces an n>0 pull that would otherwise trigger a pull.
            if ticks % CHECK_EVERY_TICKS == 0 {
                let app3 = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(r) = crate::commands::reconcile_inventory_media().await {
                        if r.downloaded > 0 {
                            let _ = app3.emit("inventory-media-updated", r.downloaded);
                        }
                    }
                });
            }
        }
    });
}

/// Fire-and-forget an immediate push of queued local events. Called right after a
/// user action that must reach the server promptly (e.g. resolving an approval) so
/// other devices see the resolution without waiting for the next poll tick. No-op
/// when no server connection is configured.
pub fn push_now() {
    if !is_enabled() || logistics_only_device() {
        return;
    }
    tauri::async_runtime::spawn(async {
        if let Err(e) = push_pending().await {
            tracing::warn!("netsync push_now: {}", e);
        }
    });
}

// ---------- connection management ----------

/// The signed-in account's identity from the server login body. Used to
/// materialize the account into an empty local store so login succeeds without
/// depending on the async pull restoring the RBAC rows.
#[derive(Deserialize, Clone, Default)]
pub struct ServerIdentity {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub org_id: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub role_id: String,
    #[serde(default)]
    pub role_name: String,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub avatar: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub phone: String,
}

#[derive(Deserialize)]
struct LoginResp {
    token: Option<String>,
    #[serde(default)]
    user: Option<ServerIdentity>,
}

/// Authenticate against the server WITHOUT touching local state — used to learn a
/// signing-in account's identity (esp. its org id) before deciding which local
/// store to use. Returns `(token, identity)`. Does not store the connection or
/// pull anything.
pub async fn probe_login(url: &str, email: &str, password: &str) -> Result<(String, ServerIdentity)> {
    let base = url.trim_end_matches('/').to_string();
    let resp = http()
        .post(format!("{}/api/auth/employee/login", base))
        .json(&serde_json::json!({ "email": email, "password": password }))
        .send()
        .await
        .context("login request")?;
    if !resp.status().is_success() {
        anyhow::bail!("login failed: HTTP {}", resp.status());
    }
    let body: LoginResp = resp.json().await.context("login decode")?;
    let token = body.token.context("server did not return a token")?;
    let identity = body.user.unwrap_or_default();
    Ok((token, identity))
}

/// R-560: how a sign-in attempt against the server ended, read from the error text `probe_login` and
/// `connect` produce. Only a 401 from the login route means the password was wrong.
#[derive(Debug, PartialEq)]
enum LoginOutcome {
    BadPassword,
    /// The password was right but the account is switched off (a 403 from the login route).
    AccountOff,
    /// The login call itself failed: no network, a timeout, a 429 or a 5xx.
    Unreachable,
    /// The login worked and a later step (the pull) did not.
    SignedInThenFailed,
}

fn classify_login_error(msg: &str) -> LoginOutcome {
    if msg.contains("login failed: HTTP 401") {
        LoginOutcome::BadPassword
    } else if msg.contains("login failed: HTTP 403") {
        LoginOutcome::AccountOff
    } else if msg.starts_with("login ") || msg.contains("did not return a token") {
        LoginOutcome::Unreachable
    } else {
        LoginOutcome::SignedInThenFailed
    }
}

/// R-560: whether this device is already bound to the server for this same account.
pub fn is_bound_to(email: &str) -> bool {
    state_get("netsync_email").map(|e| e.trim().eq_ignore_ascii_case(email.trim())).unwrap_or(false)
}

/// R-560: what the server says about a password a bound device just matched locally.
pub enum ServerPasswordCheck {
    Accepted,
    Rejected,
    /// No answer in time, or an answer that is not a verdict on the password. Carry on offline.
    Unreachable,
}

/// R-560: ask the server whether `password` is still this account's password, without touching
/// local state. Waits about 8 seconds; only a 401 is a rejection.
pub async fn check_password_with_server(url: &str, email: &str, password: &str) -> ServerPasswordCheck {
    match tokio::time::timeout(Duration::from_secs(8), probe_login(url, email, password)).await {
        Ok(Ok(_)) => ServerPasswordCheck::Accepted,
        Ok(Err(e)) if classify_login_error(&e.to_string()) == LoginOutcome::BadPassword => ServerPasswordCheck::Rejected,
        _ => ServerPasswordCheck::Unreachable,
    }
}

/// Log in to the server, store the connection, and bootstrap by pulling the full
/// org history (cursor 0). Returns the account's identity (from the login body) so
/// the caller can claim/verify the active store AND materialize the account
/// locally.
pub async fn connect(url: &str, email: &str, password: &str) -> Result<ServerIdentity> {
    let base = url.trim_end_matches('/').to_string();
    let (token, identity) = probe_login(&base, email, password).await?;
    state_set("netsync_url", &base);
    state_set("netsync_token", &token);
    // The login just succeeded, so any earlier auth-lost verdict is stale — clear it
    // now rather than leaving a red "signed out" up until the first pull confirms.
    state_del("netsync_auth_lost");
    state_del(AUTH_REASON_KEY);
    // Persist identity so diagnostics can show who/which org this device is bound to
    // without another round-trip.
    state_set("netsync_email", &identity.email);
    state_set("netsync_org", &identity.org_id);
    // R-400: an account that only sees the Logistics screen stores the connection (the screen
    // reads over it) and stops there: no bootstrap pull, no heal, no team secrets. Nothing of the
    // workspace ever reaches this device.
    if crate::employees::is_logistics_only(&identity.permissions) {
        state_set(LOGISTICS_ONLY_KEY, "1");
        return Ok(identity);
    }
    // Any other account lifts the mark, so a workspace owner signing in on a device a Logistics
    // person used gets the workspace back.
    state_del(LOGISTICS_ONLY_KEY);
    // Only reset the cursor on the very first connect (full bootstrap). On a
    // re-login (token refresh) keep the cursor so we pull incrementally rather
    // than re-downloading the whole org history every sign-in.
    if state_get("netsync_pull_cursor").is_none() {
        state_set("netsync_pull_cursor", "0");
    }
    pull_apply().await?;
    push_pending().await.ok(); // flush anything queued before connecting
    // If event replay left this device behind the server (poisoned clocks /
    // stranded rows), clone the current state directly. Runs at most once per
    // install; best-effort so a hiccup never blocks sign-in.
    auto_heal_if_behind().await;
    // Pull any org-shared connection secrets this device is missing (email, Stripe,
    // Google, Shopify, Plaid keys + linked banks) so a fresh admin inherits the
    // team's connections without re-typing. Best-effort — only writes what's absent.
    let _ = materialize_all_secrets_from_server().await;
    // Baseline the invariants for this store now that the bootstrap pull and any heal
    // have landed, rather than leaving the panel blank until the first periodic check.
    run_invariant_checks();
    Ok(identity)
}

/// Clear the token (disables sync). Keeps the URL + cursor for a cheap reconnect.
pub fn disconnect() {
    state_del("netsync_token");
}

pub fn status_json() -> serde_json::Value {
    let pending: i64 = pool()
        .get()
        .ok()
        .and_then(|c| c.query_row("SELECT COUNT(*) FROM netsync_outbound", [], |r| r.get(0)).ok())
        .unwrap_or(0);
    serde_json::json!({
        // "a server is configured" — NOT health. Read `auth` for that.
        "connected": is_enabled(),
        "url": state_get("netsync_url").unwrap_or_default(),
        "pending_push": pending,
        "pull_cursor": state_get("netsync_pull_cursor").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0),
        "auth": auth_state(),
        // R-560: why the server refused this device (expired, password_changed, account_off,
        // signed_out), "" when it has not or gave none. Additive.
        "account_email": state_get("netsync_email").unwrap_or_default(),
        "auth_reason": if auth_state() == "auth_lost" { state_get(AUTH_REASON_KEY).unwrap_or_default() } else { String::new() },
        "last_pull_at": state_get("netsync_last_pull_at").unwrap_or_default(),
        "last_push_at": state_get("netsync_last_push_at").unwrap_or_default(),
        // Last result of `run_invariant_checks` — stored rather than recomputed here,
        // because the UI re-reads status far more often than the checks are worth
        // running. `invariants_at` is how stale the verdict is.
        "invariants": state_get("netsync_invariants")
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .unwrap_or_else(|| serde_json::json!([])),
        "invariants_at": state_get("netsync_invariants_at").unwrap_or_default(),
    })
}

// ---------- standing invariant checks ----------

/// Poll ticks between self-checks (~30 min at POLL_SECS=20). The checks read two
/// small tables — too much to repeat on every 20s tick, nothing at this spacing.
const CHECK_EVERY_TICKS: u32 = 90;

/// A local change still queued this long WHILE the server is answering our calls
/// means the push leg is failing silently. Well clear of a normal backlog: a
/// reconnecting device drains its whole queue inside one `push_pending` pass.
const QUEUE_STALL_SECS: i64 = 15 * 60;

/// Assert the invariants this build actually holds, and LOG whatever breaks them.
///
/// A smoke alarm, not a repair crew: it never mutates data. The repairs already exist
/// (`cleanup_orphan_allocations`, Repair sync, Restore from server) and stay the
/// user's to run — a check that silently "fixed" the books would destroy the evidence
/// of the defect that caused the divergence. Findings go to the daily file log at
/// error level and into `status_json` for the Settings panel.
///
/// Deliberately NOT checked — neither is an invariant this build holds:
///   - "every local row reached the server or sits in netsync_outbound": undecidable
///     on this device. A drained queue cannot distinguish "pushed and accepted" from
///     "written while disconnected and never queued", and the server can drop a pushed
///     event and still answer 200 (`restore_snapshot`'s reconcile note works through
///     exactly this). Proving it needs per-event acks. The queue check below is the
///     half that IS observable: work that got queued is still moving.
///   - "the pull cursor never went backwards": it deliberately goes backwards, and
///     those are the healthy paths — rewind-on-apply-failure, Repair, Deep repair.
///     Nothing else writes it: the only other writer stores the server's cursor, and
///     `pull_events` seeds `max_seq` with the caller's cursor and only ever raises it,
///     so a smaller value can't come back. There is no unintentional regression left
///     to detect, so the check could only fire on a deliberate rewind.
fn run_invariant_checks() {
    let mut findings: Vec<String> = Vec::new();
    if let Ok(conn) = pool().get() {
        // INVARIANT: queued local work reaches the server. Only meaningful while the
        // server is confirming our calls — an offline device is SUPPOSED to hold a
        // backlog, and saying otherwise would cry wolf on every closed laptop.
        if auth_state() == "ok" {
            let queued: Option<(i64, Option<String>)> = conn
                .query_row("SELECT COUNT(*), MIN(created_at) FROM netsync_outbound", [], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .ok();
            if let Some((n, Some(oldest))) = queued {
                let age = chrono::DateTime::parse_from_rfc3339(&oldest)
                    .map(|t| (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_seconds())
                    .unwrap_or(0);
                if n > 0 && age > QUEUE_STALL_SECS {
                    findings.push(format!(
                        "{} local change(s) have been waiting to upload for {} min while the server is reachable. This device is holding the only copy",
                        n,
                        age / 60
                    ));
                }
            }
        }

        // INVARIANT: no allocation points at a bank transaction that no longer exists.
        // Re-importing a statement replaces txn ids and can strand the allocations that
        // referenced them. The money SUMs are guarded with EXISTS(bank_txn) so an orphan
        // no longer doubles a deal's profit, but it still means a link the user made is
        // silently doing nothing.
        let orphans: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM bank_allocation a
                 WHERE NOT EXISTS (SELECT 1 FROM bank_txn bt WHERE bt.id=a.bank_txn_id)",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if orphans > 0 {
            findings.push(format!(
                "{} bank link(s) point at a transaction that no longer exists. Open Deal flow to clear them",
                orphans
            ));
        }
    }

    for f in &findings {
        tracing::error!("invariant check: {}", f);
    }
    state_set(
        "netsync_invariants",
        &serde_json::to_string(&findings).unwrap_or_else(|_| "[]".into()),
    );
    state_set("netsync_invariants_at", &chrono::Utc::now().to_rfc3339());
}

// ---------- Tauri commands ----------

#[tauri::command]
pub async fn netsync_connect(url: String, email: String, password: String) -> Result<(), String> {
    connect(&url, &email, &password).await.map(|_| ()).map_err(|e| e.to_string())
}

/// R-560: sign this device back in to the server it is bound to, with the password typed in the
/// sign-in-again sheet. Lifts the signed-out state, and on success stores a fresh hash of the
/// password on this device's account so signing in offline matches the new password.
#[tauri::command]
pub async fn netsync_reconnect(password: String) -> Result<(), String> {
    if password.is_empty() {
        return Err("Enter your password.".into());
    }
    let (Some(url), Some(email)) = (state_get("netsync_url"), state_get("netsync_email")) else {
        return Err("This device is not set up to sync.".into());
    };
    match connect(&url, &email, &password).await {
        Ok(_) => {}
        Err(e) => match classify_login_error(&e.to_string()) {
            LoginOutcome::BadPassword => return Err("That password did not work.".into()),
            LoginOutcome::AccountOff => return Err("This account is switched off. Ask the owner to turn it back on.".into()),
            LoginOutcome::Unreachable => return Err("Could not reach the server. Check your connection and try again.".into()),
            // The server took the password and the connection is stored; only the first pull
            // failed, and the sync loop picks that up. The device is back in.
            LoginOutcome::SignedInThenFailed => tracing::warn!("netsync reconnect: signed in, first pull failed: {}", e),
        },
    }
    crate::employees::set_local_password(&email, &password);
    Ok(())
}

#[tauri::command(async)]
pub fn netsync_status() -> serde_json::Value {
    status_json()
}

#[tauri::command(async)]
pub fn netsync_disconnect() -> Result<(), String> {
    disconnect();
    Ok(())
}

/// Force an immediate sync cycle (used by the UI's "Sync now" affordance).
#[tauri::command]
pub async fn netsync_sync_now() -> Result<serde_json::Value, String> {
    let pushed = push_pending().await.map_err(|e| e.to_string())?;
    let pulled = pull_apply().await.map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "pushed": pushed, "pulled": pulled }))
}

/// R-551: push every queued local event and wait until the server has taken them. A buy's trucks are asked for on the server,
/// which must know the buy first, so Send to logistics waits on this instead of the fire-and-forget `push_now`.
#[tauri::command]
pub async fn netsync_push_wait() -> Result<usize, String> {
    push_pending().await.map_err(|e| e.to_string())
}

/// Repair a device that has fallen behind the server — e.g. earlier apply
/// failures that skipped rows before the pull cursor advanced past them, leaving
/// a device showing only a fraction of the workspace. Rewinds the pull cursor to
/// 0 and re-applies the entire org history. Idempotent: rows already present are
/// last-write-wins no-ops (nothing local is lost), while missing rows are
/// re-created. Finishes by flushing any queued local changes back up.
#[tauri::command]
pub async fn netsync_repair() -> Result<serde_json::Value, String> {
    if config().is_none() {
        return Err("Sign in to your workspace first, then run Repair.".into());
    }
    state_set("netsync_pull_cursor", "0");
    let reapplied = pull_apply().await.map_err(|e| e.to_string())?;
    let pushed = push_pending().await.map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "reapplied": reapplied, "pushed": pushed }))
}

/// Deep repair — for a device that plain Repair CAN'T heal. Older builds could
/// record a "phantom clock" for a partial upsert that silently no-op'd on a
/// not-yet-created row (a NOT-NULL violation swallowed by INSERT OR IGNORE), then
/// mark the event applied — permanently blocking the real create event from ever
/// materializing the row. Plain Repair re-pulls but SKIPS already-applied events,
/// so it can never fix that. This wipes the sync bookkeeping (applied-event log,
/// per-column clocks, tombstones, replayed-file log) so the ENTIRE server history
/// re-applies from scratch, then re-pulls from cursor 0.
///
/// Safe: it does NOT delete any real data rows (clients/deals/invoices/…). Re-apply
/// is idempotent last-write-wins and rebuilds the clocks as it goes; any local
/// changes still queued are re-pushed at the end. Combined with the apply_upsert
/// fix (0-row inserts no longer record clocks), the re-pull can't re-poison itself.
#[tauri::command]
pub async fn netsync_repair_hard() -> Result<serde_json::Value, String> {
    if config().is_none() {
        return Err("Sign in to your workspace first, then run Deep repair.".into());
    }
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        conn.execute_batch(
            "DELETE FROM sync_meta;
             DELETE FROM row_clocks;
             DELETE FROM tombstones;
             DELETE FROM replayed_files;",
        )
        .map_err(|e| e.to_string())?;
    }
    state_set("netsync_pull_cursor", "0");
    let reapplied = pull_apply().await.map_err(|e| e.to_string())?;
    let pushed = push_pending().await.map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "reapplied": reapplied, "pushed": pushed }))
}

// ---------- snapshot restore + auto-heal + diagnostics ----------

/// Fetch the server's current-state snapshot and UPSERT every row straight into the
/// local DB by primary key. This deliberately BYPASSES the oplog/LWW path
/// (`row_clocks`/`sync_meta` are never touched), so it always lands the server's
/// current row even on a device whose clocks are poisoned or whose event replay is
/// stranded — the surest heal when Repair / Deep repair still leave rows missing.
/// Only columns that exist locally are written (schema-drift safe), and both table
/// and column names are validated as plain identifiers before interpolation. Per-row
/// best-effort: a bad row is logged and skipped, never aborting the restore. Returns
/// `{ table: rows_applied, ... }`.
pub async fn restore_snapshot() -> Result<serde_json::Value> {
    restore_snapshot_tables(None).await
}

/// `restore_snapshot`, limited to `only` when given (R-459: the generation-6 heal refreshes one
/// table instead of the whole workspace).
/// R-590: restores running now, and how many have started since launch. Check against bank reads the ledger and
/// must not read it half-restored (two runs a minute apart once disagreed about the same payments): it notes the
/// count before reading and gives up if a restore ran or started meanwhile.
pub static RESTORES_ACTIVE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
pub static RESTORES_STARTED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// R-590: (no restore running, restores started so far).
pub fn restore_marker() -> (bool, u64) {
    (RESTORES_ACTIVE.load(std::sync::atomic::Ordering::SeqCst) == 0,
     RESTORES_STARTED.load(std::sync::atomic::Ordering::SeqCst))
}

async fn restore_snapshot_tables(only: Option<&[&str]>) -> Result<serde_json::Value> {
    struct Running;
    impl Drop for Running {
        fn drop(&mut self) { RESTORES_ACTIVE.fetch_sub(1, std::sync::atomic::Ordering::SeqCst); }
    }
    RESTORES_STARTED.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    RESTORES_ACTIVE.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let _running = Running;
    restore_snapshot_tables_inner(only).await
}

async fn restore_snapshot_tables_inner(only: Option<&[&str]>) -> Result<serde_json::Value> {
    if logistics_only_device() {
        anyhow::bail!("This account uses the Logistics screen and does not sync the workspace.");
    }
    let cfg = config().context("Sign in to your workspace first, then run Restore.")?;
    let base = cfg.url.trim_end_matches('/');
    // Flush locally-queued changes to the server BEFORE mirroring its snapshot, so the
    // rows applied below are as current as possible. Best-effort: the mirror below never
    // deletes, so a failed push no longer costs data — it only means the snapshot may lag
    // this device.
    if let Err(e) = push_pending().await {
        tracing::warn!("restore_snapshot: local push incomplete: {}", e);
    }
    let resp = http()
        .get(format!("{}/api/sync/snapshot", base))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .context("snapshot request")?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        anyhow::bail!("unauthorized: sign in again");
    }
    if !resp.status().is_success() {
        anyhow::bail!("snapshot failed: HTTP {}", resp.status());
    }
    #[derive(Deserialize)]
    struct SnapResp {
        #[serde(default)]
        tables: HashMap<String, Vec<serde_json::Map<String, serde_json::Value>>>,
    }
    let body: SnapResp = resp.json().await.context("snapshot decode")?;

    let mut applied = serde_json::Map::new();
    for (table, rows) in &body.tables {
        // Only clone into snapshot tables we recognize (defense-in-depth; the table
        // name is interpolated into SQL below).
        if !SNAPSHOT_TABLES.contains(&table.as_str()) {
            tracing::warn!("restore_snapshot: skipping unknown table {}", table);
            continue;
        }
        if only.is_some_and(|o| !o.contains(&table.as_str())) {
            continue;
        }
        let conn = match pool().get() {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!("restore_snapshot: no conn for {}: {}", table, e);
                continue;
            }
        };
        let pk = sync::primary_key(table);
        let present = sync::existing_columns(&conn, table);
        let mut count: i64 = 0;
        for row in rows {
            // Keep only columns that exist locally, and require the primary key.
            let cols: Vec<&String> = row.keys().filter(|k| present.contains(*k)).collect();
            if !cols.iter().any(|c| c.as_str() == pk) {
                continue; // can't upsert without the key
            }
            // Never resurrect a row the user deleted here. This raw-upsert path bypasses the
            // tombstone guard that `apply_event` enforces, so without this check a "Restore
            // from server" (or auto-heal) re-inserts every row the server still holds —
            // silently undoing a durable delete such as the duplicate-transaction cleanup.
            let pk_val = row.get(pk).and_then(|v| match v {
                serde_json::Value::String(s) => Some(s.clone()),
                serde_json::Value::Number(n) => Some(n.to_string()),
                _ => None,
            });
            if let Some(ref id) = pk_val {
                if sync::is_tombstoned(table, id) {
                    continue;
                }
            }
            // Validate every column name as a plain identifier before it reaches the
            // SQL text (same guard as `apply_upsert`).
            let mut safe = true;
            for c in &cols {
                if c.is_empty()
                    || c.as_bytes()[0].is_ascii_digit()
                    || !c.bytes().all(|b| b == b'_' || b.is_ascii_alphanumeric())
                {
                    tracing::warn!("restore_snapshot: unsafe column {:?} in {}", c, table);
                    safe = false;
                    break;
                }
            }
            if !safe {
                continue;
            }
            let col_names: Vec<String> = cols.iter().map(|c| (*c).clone()).collect();
            let placeholders: Vec<String> =
                (1..=col_names.len()).map(|i| format!("?{}", i)).collect();
            // UPSERT: set every non-PK column from the incoming row on conflict.
            let updates: Vec<String> = col_names
                .iter()
                .filter(|c| c.as_str() != pk)
                .map(|c| format!("{}=excluded.{}", c, c))
                .collect();
            // `settings` is FILL-THE-GAPS ONLY — never overwrite a value this device
            // already has. The device→server direction for settings does not exist (the
            // server rejects `settings` pushes; only the ~40 allowlisted keys travel, and
            // only via the hash-gated, admin-only shared-settings bridge), so the server's
            // copy is systematically allowed to be STALER than local. A blind upsert here
            // therefore silently reverted local configuration to an older value — including
            // `profit_split_json`, i.e. how profit is divided between partners, changed
            // without a word by an action whose whole purpose is "recover my data".
            // Restore exists to bring back what is MISSING; config that is present is not
            // missing. Rows absent locally are still inserted, so a genuinely lost setting
            // is still recovered.
            let sql = if updates.is_empty() || table == "settings" {
                format!(
                    "INSERT INTO {} ({}) VALUES ({}) ON CONFLICT({}) DO NOTHING",
                    table,
                    col_names.join(","),
                    placeholders.join(","),
                    pk
                )
            } else {
                format!(
                    "INSERT INTO {} ({}) VALUES ({}) ON CONFLICT({}) DO UPDATE SET {}",
                    table,
                    col_names.join(","),
                    placeholders.join(","),
                    pk,
                    updates.join(",")
                )
            };
            let params: Vec<Box<dyn rusqlite::ToSql>> =
                col_names.iter().map(|c| sync::json_to_sql(&row[c])).collect();
            let refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
            match conn.execute(&sql, refs.as_slice()) {
                Ok(_) => count += 1,
                Err(e) => {
                    tracing::warn!("restore_snapshot: row upsert failed for {}: {}", table, e);
                    continue;
                }
            }
        }

        // RECONCILE (mirror): REPORT local rows whose primary key isn't in the server's
        // set — never delete them. Deleting one requires positive proof the server holds
        // that row's data, and this device cannot produce that proof for any candidate:
        // a candidate is by definition absent from the snapshot; an empty
        // `netsync_outbound` cannot tell "pushed and accepted" apart from "written while
        // disconnected and never queued"; and the server can drop a pushed event that
        // fails to apply while still returning 200. Absence of evidence never authorises
        // a delete, so the row is kept and logged. The cost is stale rows skewing totals
        // (a leftover deal/invoice inflates revenue / open-deal counts) until per-event
        // acks make proof possible — recoverable, unlike deleting the only copy of
        // unsynced work.
        // Not reported: tables the mirror never considered anyway — the user's own
        // account rows, device-local settings, and deal_reps (keyed per-deal_flow, so its
        // keys aren't row-unique) — and tables the server returned [] for, which it also
        // does for a table it failed to read.
        const NO_PRUNE: &[&str] = &["staff_accounts", "settings", "deal_reps"];
        if !NO_PRUNE.contains(&table.as_str()) && !rows.is_empty() {
            let server_pks: std::collections::HashSet<String> = rows
                .iter()
                .filter_map(|r| {
                    r.get(pk).map(|v| match v {
                        serde_json::Value::String(s) => s.clone(),
                        serde_json::Value::Number(n) => n.to_string(),
                        other => other.to_string(),
                    })
                })
                .collect();
            let local_pks: Vec<String> = {
                let mut v = Vec::new();
                if let Ok(mut stmt) =
                    conn.prepare(&format!("SELECT CAST({} AS TEXT) FROM {}", pk, table))
                {
                    if let Ok(rws) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                        for r in rws.flatten() {
                            v.push(r);
                        }
                    }
                }
                v
            };
            let kept: Vec<&String> = local_pks
                .iter()
                .filter(|lp| !server_pks.contains(*lp))
                .collect();
            if !kept.is_empty() {
                // Bounded sample: this runs against every table and is written to the
                // daily log file.
                let sample: Vec<&str> = kept.iter().take(20).map(|s| s.as_str()).collect();
                tracing::warn!(
                    "restore_snapshot: KEPT {} local {} row(s) absent from the server snapshot \
                     — no proof they ever reached the server, so they were NOT deleted \
                     (may skew totals; ids: {}{})",
                    kept.len(),
                    table,
                    sample.join(","),
                    if kept.len() > sample.len() { ", …" } else { "" }
                );
            }
        }

        applied.insert(table.clone(), serde_json::Value::from(count));
    }
    // Restore heals ROWS via the snapshot, but photo/manifest FILES don't ride it. Pull any
    // files the freshly-restored inventory rows reference so images aren't blank until the
    // next incidental sync — the reconcile only fetches what's missing, so it's cheap.
    if let Ok(r) = crate::commands::reconcile_inventory_media().await {
        applied.insert("media_downloaded".into(), serde_json::Value::from(r.downloaded));
    }
    Ok(serde_json::Value::Object(applied))
}

/// Server-side per-table row counts for the caller's org (best-effort). Returns an
/// empty map on any failure so callers can treat "unknown" as "don't heal".
pub async fn server_counts() -> HashMap<String, i64> {
    let cfg = match config() {
        Some(c) => c,
        None => return HashMap::new(),
    };
    let base = cfg.url.trim_end_matches('/');
    let resp = match http()
        .get(format!("{}/api/sync/counts", base))
        .bearer_auth(&cfg.token)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return HashMap::new(),
    };
    #[derive(Deserialize)]
    struct CountsResp {
        #[serde(default)]
        counts: HashMap<String, i64>,
    }
    match resp.json::<CountsResp>().await {
        Ok(b) => b.counts,
        Err(_) => HashMap::new(),
    }
}

/// Local per-table row count for the snapshot tables.
fn local_counts() -> HashMap<String, i64> {
    let mut out = HashMap::new();
    if let Ok(conn) = pool().get() {
        for &tbl in SNAPSHOT_TABLES {
            let n: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {}", tbl), [], |r| r.get(0))
                .unwrap_or(0);
            out.insert(tbl.to_string(), n);
        }
    }
    out
}

/// R-553: once per device, after the first pull, re-derive the completed deals that ship through Logistics, so one
/// completed while its carrier was still owed shows the carrier's expected cost instead of $0. Retried on the next launch
/// if it could not run.
fn r553_carrier_pass() {
    if state_get("r553_carrier_pass").as_deref() == Some("1") {
        return;
    }
    match crate::commands::resync_completed_shipping_deals() {
        Ok(n) => {
            tracing::info!("R-553: {} completed deal(s) re-derived", n);
            state_set("r553_carrier_pass", "1");
        }
        Err(e) => tracing::warn!("R-553: completed deals not re-derived yet: {}", e),
    }
}

/// R-555: once per device, after the first pull (and after R-553's pass), re-derive every completed deal from what is
/// linked, so a deal booked on a typed cost that was never paid books the linked figure. What each was booked on before is
/// kept on the deal. Retried on the next launch if it could not run.
fn r555_linked_pass() {
    if state_get("r555_linked_pass").as_deref() == Some("1") {
        return;
    }
    match crate::commands::resync_completed_deals_linked() {
        Ok(n) => {
            tracing::info!("R-555: {} completed deal(s) re-derived from linked payments", n);
            state_set("r555_linked_pass", "1");
        }
        Err(e) => tracing::warn!("R-555: completed deals not re-derived yet: {}", e),
    }
}

/// After the initial bootstrap pull, compare the server's `clients` count to this
/// device's. If the device is materially behind (fewer clients than the server), the
/// event replay left rows stranded — clone the current state directly. Gated to run
/// at most once per heal GENERATION via `netsync_autoheal_gen`.
async fn auto_heal_if_behind() {
    // Keyed by what heal COVERS, not by app version: the old one-shot flag ('1',
    // already set on shipped devices) gated heal off forever, but keying on the
    // version instead would re-heal every device on every release — a heal storm
    // for releases that don't change heal at all. Bump HEAL_GENERATION only when
    // the coverage below widens; devices that healed under a narrower check then
    // get exactly one more pass. Costs nothing otherwise — returns before the
    // network.
    if state_get("netsync_autoheal_gen").as_deref() == Some(HEAL_GENERATION) {
        return;
    }
    let server = server_counts().await;
    if server.is_empty() {
        return; // couldn't reach server — don't heal blindly; a later connect retries
    }
    let local = local_counts();
    // Heal when this device DIVERGES from the server on any key table — in EITHER
    // direction: missing rows (behind) OR stale extra rows (which skew revenue /
    // open-deal totals). restore_snapshot upserts the server's rows but never deletes
    // local ones, so it fixes the missing-rows direction and only REPORTS extra rows.
    // Financial tables included: these are exactly the ones that went missing on the
    // Mac, and heal skipping them meant a device could never recover its ledger.
    let key_tables = [
        "clients", "invoices", "deals", "deal_flows", "payments",
        "bank_txn", "bank_allocation", "deal_receipts", "cash_purchase",
        "business_expense", "reserve_entry", "loan", "freight_bookings", "logistics_payouts",
        "bills", "bill_payments",
        // R-519: deliveries, their cases, and the pairs each order took (generation 8).
        "warehouse_loads", "warehouse_cases", "warehouse_load_outs",
        // R-535: a delivery's pallet records (generation 9).
        "warehouse_load_pallets",
        // R-550: the floor plan's buildings (generation 11).
        "warehouse_floors",
        // R-488: what a product or a delivery cost, and its orders (generation 10).
        "warehouse_buys", "warehouse_buy_orders",
        // R-564: saved manifests, their rules and column maps (generation 14).
        "manifests", "manifest_rules", "manifest_column_maps",
        // R-568: the company's barcodes (generation 15).
        "item_codes",
        // R-579: imported bank statements (generation 16).
        "bank_statement",
        // R-586: bank transactions not in the ledger as the bank states them (generation 17).
        "bank_declined",
        // R-590: which computer feeds each bank account (generation 18).
        "bank_feed",
    ];
    let diverged = key_tables.iter().any(|t| {
        match server.get(*t) {
            Some(&sv) => *local.get(*t).unwrap_or(&0) != sv,
            None => false,
        }
    });
    if diverged || !HEAL_REFRESH_TABLES.is_empty() {
        // Counts that diverge still restore everything, as before; otherwise only the tables this
        // generation changed.
        let only = if diverged { None } else { Some(HEAL_REFRESH_TABLES) };
        tracing::info!(
            "netsync auto-heal: counts diverge, or this generation refreshes {:?} (local={:?} server={:?}) — reconciling",
            only, local, server
        );
        match restore_snapshot_tables(only).await {
            Ok(applied) => tracing::info!("netsync auto-heal: reconciled {:?}", applied),
            Err(e) => {
                tracing::warn!("netsync auto-heal: restore failed: {}", e);
                return; // don't mark done so a later connect retries
            }
        }
    }
    state_set("netsync_autoheal_gen", HEAL_GENERATION);
}

/// #[tauri::command] wrapper for the Settings "Restore from server" button.
#[tauri::command]
pub async fn netsync_restore_snapshot() -> Result<serde_json::Value, String> {
    restore_snapshot().await.map_err(|e| e.to_string())
}

/// Diagnostics for the Settings → Cloud sync card: connection identity, pull
/// position, and a local-vs-server row-count comparison so a user (or support) can
/// see at a glance whether the device is behind.
#[tauri::command]
pub async fn netsync_diagnostics(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let version = app.package_info().version.to_string();
    let local = local_counts();
    let server = server_counts().await;
    let server_json = if server.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::to_value(&server).unwrap_or(serde_json::Value::Null)
    };
    Ok(serde_json::json!({
        "version": version,
        "connected": is_enabled(),
        "url": state_get("netsync_url").unwrap_or_default(),
        "email": state_get("netsync_email").unwrap_or_default(),
        "org": state_get("netsync_org").unwrap_or_default(),
        "pull_cursor": state_get("netsync_pull_cursor").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0),
        "local_counts": local,
        "server_counts": server_json,
    }))
}

/// Fetch the signed-in workspace's plan + usage from the server (for the My Plan view).
/// Requires a server connection; errors clearly when offline / not signed in.
#[tauri::command]
pub async fn get_my_plan() -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server to see your plan.")?;
    let resp = http()
        .get(format!("{}/api/org", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server. Check your connection.".to_string())?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    resp.json::<serde_json::Value>().await.map_err(|e| e.to_string())
}

/// Push the org's shared email secrets (SMTP send password + primary IMAP monitor
/// password) up to the server's per-org settings store so sibling admins on other
/// devices can materialize them without re-typing. Called after an admin saves the
/// ORG send config. Best-effort: silently no-ops when offline / not signed in, and
/// only sends the passwords that are actually present in this device's keyring.
///
/// This is the WRITE half of the "secrets never sync in the oplog, but travel via
/// an authed server round-trip" bridge (mirrors `push_desktop_smtp_to_pi`, but
/// also carries the IMAP monitor password).
pub async fn push_email_secrets_to_server() -> Result<(), String> {
    let cfg = match config() { Some(c) => c, None => return Ok(()) };
    let smtp_pass = crate::email::cred_opt("smtp_pass").filter(|p| !p.is_empty());
    let imap_pass = crate::email::cred_opt("imap_pass").filter(|p| !p.is_empty());
    if smtp_pass.is_none() && imap_pass.is_none() {
        return Ok(());
    }
    let mut body = serde_json::Map::new();
    if let Some(p) = smtp_pass { body.insert("smtp_password".into(), serde_json::Value::String(p)); }
    if let Some(p) = imap_pass { body.insert("imap_password".into(), serde_json::Value::String(p)); }
    let resp = http()
        .put(format!("{}/api/settings/smtp", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .json(&serde_json::Value::Object(body))
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    Ok(())
}

/// Push one org monitor-inbox's IMAP password to the server org store (keyed by
/// inbox id) so sibling admins can materialize it. Best-effort / no-op offline.
pub async fn push_inbox_secret_to_server(inbox_id: &str, password: &str) -> Result<(), String> {
    let cfg = match config() { Some(c) => c, None => return Ok(()) };
    let body = serde_json::json!({ "inbox_secrets": { inbox_id: password } });
    let resp = http()
        .put(format!("{}/api/settings/smtp", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .json(&body)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    Ok(())
}

/// Materialize the org's shared email secrets into THIS device's keyring by
/// fetching them once from the server (admin-gated, same-org only). Only writes a
/// keyring entry that isn't already present, so a device that already has the
/// password is untouched. Returns the number of secrets newly cached.
///
/// This is the READ half of the secret bridge: on a fresh admin's device the org
/// config syncs down via the oplog but the keyring is empty, so the first scan
/// calls this to pull `smtp_pass` / `imap_pass` from the server org store.
pub async fn materialize_email_secrets_from_server() -> Result<u32, String> {
    let cfg = match config() { Some(c) => c, None => return Ok(0) };
    // The shared send/monitor secrets (`smtp_pass`/`imap_pass`) only apply to the
    // org account — never clobber a personal-override device's own keyring.
    let on_org = crate::email::use_org_default();
    let need_smtp = on_org && crate::email::cred_opt("smtp_pass").filter(|p| !p.is_empty()).is_none();
    let need_imap = on_org && crate::email::cred_opt("imap_pass").filter(|p| !p.is_empty()).is_none();
    // Any org monitor inbox whose per-inbox keyring secret is missing on this
    // device also needs materializing.
    //
    // A Google-linked mailbox has no password BY DESIGN, so it must never appear
    // here: it would be treated as "missing" and the org copy written straight back
    // into the keyring, silently returning the mailbox to password auth. Filtering
    // only the caller's trigger is not enough - any unrelated materialize (say a
    // missing legacy password) runs this same loop.
    let missing_inbox_ids: Vec<String> = crate::email::load_org_inboxes()
        .into_iter()
        .filter(|ib| ib.auth_method == crate::email::AuthMethod::Password)
        .filter(|ib| crate::email::cred_opt(&format!("imap_pass_{}", ib.id)).filter(|p| !p.is_empty()).is_none())
        .map(|ib| ib.id)
        .collect();
    if !need_smtp && !need_imap && missing_inbox_ids.is_empty() {
        return Ok(0);
    }
    let resp = http()
        .get(format!("{}/api/settings/smtp?reveal=1", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Admin permission required.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let mut cached = 0u32;
    if need_smtp {
        if let Some(p) = body.get("smtp_password").and_then(|v| v.as_str()).filter(|p| !p.is_empty()) {
            if crate::email::save_cred("smtp_pass", p).is_ok() { cached += 1; }
        }
    }
    if need_imap {
        if let Some(p) = body.get("imap_password").and_then(|v| v.as_str()).filter(|p| !p.is_empty()) {
            if crate::email::save_cred("imap_pass", p).is_ok() { cached += 1; }
        }
    }
    // Per-inbox secrets come back under `inbox_secrets: { id: password }`.
    if let Some(map) = body.get("inbox_secrets").and_then(|v| v.as_object()) {
        for id in &missing_inbox_ids {
            if let Some(p) = map.get(id).and_then(|v| v.as_str()).filter(|p| !p.is_empty()) {
                if crate::email::save_cred(&format!("imap_pass_{}", id), p).is_ok() { cached += 1; }
            }
        }
    }
    Ok(cached)
}

// ---------- connection sharing: ALL sharable secrets ↔ server org store ----------

/// Org `settings` keys (NOT keyring-backed) that carry sharable secrets: the
/// Shopify webhook secret and the Plaid client_id/secret/environment. These are
/// materialized straight into the local `settings` table, never into the keyring.
///
/// `plaid_env` is not a secret but MUST travel with the keys: it defaults to
/// "production" when absent, so a teammate materializing a sandbox-linked item
/// would call the production API with a sandbox token and fail every request.
const SHARABLE_SETTINGS_KEYS: [&str; 4] = ["shopify_webhook_secret", "plaid_client_id", "plaid_secret", "plaid_env"];

/// Read a `settings` value (trimmed, non-empty) from the local DB.
fn settings_get(key: &str) -> Option<String> {
    let conn = pool().get().ok()?;
    conn.query_row("SELECT value FROM settings WHERE key=?1", [key], |r| r.get::<_, String>(0))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Write a `settings` value locally (device-local plain execute — never synced).
fn settings_put(key: &str, val: &str) {
    if let Ok(conn) = pool().get() {
        let _ = conn.execute(
            "INSERT INTO settings (key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            rusqlite::params![key, val],
        );
    }
}

/// Push EVERY sharable connection secret this device holds up to the org store so
/// teammates on other devices can materialize them without re-typing — the
/// "Share my connections with my team" action. Carries: SMTP/IMAP passwords
/// (shared + each org monitor inbox), Stripe keys, Google refresh tokens, the
/// Shopify webhook secret, the Plaid client_id/secret, and every linked Plaid item
/// (as JSON under `plaid_item_{item_id}`). Best-effort: no-ops (Ok(0)) when offline
/// / not signed in, and only sends the secrets actually present locally. Returns
/// the number of secrets sent.
///
/// WRITE half of the bridge (mirrors `push_email_secrets_to_server`, widened).
pub async fn push_all_secrets_to_server() -> Result<u32, String> {
    let cfg = match config() { Some(c) => c, None => return Ok(0) };
    let mut secrets = serde_json::Map::new();

    // Keyring-backed credentials (via the encrypted secret_store).
    for key in ["smtp_pass", "imap_pass", "stripe_publishable_key", "stripe_secret_key",
                "stripe_webhook_secret", "oauth_refresh_token", "gcontacts_refresh_token",
                // The client id/secret are useless without the refresh token and the
                // refresh token is useless without them - ship the set or none of it.
                "oauth_client_id", "oauth_client_secret"] {
        if let Some(v) = crate::email::cred_opt(key).filter(|p| !p.is_empty()) {
            secrets.insert(key.into(), serde_json::Value::String(v));
        }
    }
    // Per-org-inbox IMAP passwords (keyed `imap_pass_{id}`).
    //
    // Password-auth inboxes ONLY. A Google-linked mailbox has no password by design,
    // and a device whose keyring still holds a stale copy would otherwise re-upload
    // it here - resurrecting, in the second org store, the credential that signing in
    // with Google deleted. Revoking one copy is not revoking the secret.
    for ib in crate::email::load_org_inboxes().into_iter().filter(|ib| ib.auth_method == crate::email::AuthMethod::Password) {
        let k = format!("imap_pass_{}", ib.id);
        if let Some(v) = crate::email::cred_opt(&k).filter(|p| !p.is_empty()) {
            secrets.insert(k, serde_json::Value::String(v));
        }
    }
    // Settings-backed secrets (Shopify webhook + Plaid keys).
    for key in SHARABLE_SETTINGS_KEYS {
        if let Some(v) = settings_get(key) {
            secrets.insert(key.into(), serde_json::Value::String(v));
        }
    }
    // Each linked Plaid item, serialized as a JSON string under `plaid_item_{item_id}`.
    if let Ok(conn) = pool().get() {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT item_id, access_token, institution, accounts_json, env FROM plaid_items",
        ) {
            let rows: Vec<serde_json::Value> = stmt
                .query_map([], |r| Ok(serde_json::json!({
                    "item_id": r.get::<_, String>(0)?,
                    "access_token": r.get::<_, String>(1)?,
                    "institution": r.get::<_, String>(2)?,
                    "accounts_json": r.get::<_, String>(3)?,
                    "env": r.get::<_, String>(4)?,
                })))
                .map(|it| it.flatten().collect())
                .unwrap_or_default();
            for row in rows {
                if let Some(item_id) = row.get("item_id").and_then(|v| v.as_str()) {
                    secrets.insert(format!("plaid_item_{}", item_id), serde_json::Value::String(row.to_string()));
                }
            }
        }
    }

    if secrets.is_empty() {
        return Ok(0);
    }
    let count = secrets.len() as u32;
    let resp = http()
        .put(format!("{}/api/org-secrets", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .json(&serde_json::json!({ "secrets": secrets }))
        .send()
        .await
        .map_err(|_| "Couldn't reach the server. Check your connection.".to_string())?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Admin permission required.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    Ok(count)
}

/// Materialize the org's shared connection secrets into THIS device by fetching
/// them once from the server (admin-gated, same-org). Only writes a secret that is
/// MISSING locally, so a device that already holds it is untouched. Routes each
/// returned key to the right store: keyring creds (smtp/imap/stripe/oauth/gcontacts),
/// settings values (Shopify + Plaid keys), and `plaid_item_{id}` rows into
/// `plaid_items`. Best-effort: no-op offline / not signed in. Returns count cached.
///
/// READ half of the bridge (mirrors `materialize_email_secrets_from_server`).
pub async fn materialize_all_secrets_from_server() -> Result<u32, String> {
    let cfg = match config() { Some(c) => c, None => return Ok(0) };
    let resp = http()
        .get(format!("{}/api/org-secrets/materialize", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Admin permission required.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let obj = match body.as_object() { Some(o) => o, None => return Ok(0) };
    let mut cached = 0u32;
    for (skey, val) in obj {
        let value = match val.as_str().filter(|s| !s.is_empty()) { Some(v) => v, None => continue };
        if let Some(item_id) = skey.strip_prefix("plaid_item_") {
            if materialize_plaid_item(item_id, value) { cached += 1; }
        } else if SHARABLE_SETTINGS_KEYS.contains(&skey.as_str()) {
            if settings_get(skey).is_none() { settings_put(skey, value); cached += 1; }
        } else {
            // Everything else is a keyring-backed credential.
            //
            // EXCEPT an app password for a mailbox that has since moved to Google
            // sign-in. This is the last of three paths that could resurrect it: the
            // org-secrets store is a separate upsert-only table from the settings
            // bridge, so a teammate's device that still held the old password could
            // re-upload it and every device would re-cache it here - silently undoing
            // a revocation the owner believes is complete.
            let revoked_inbox_password = skey
                .strip_prefix("imap_pass_")
                .is_some_and(|id| {
                    crate::email::load_org_inboxes()
                        .iter()
                        .any(|ib| ib.id == id && ib.auth_method == crate::email::AuthMethod::Oauth2)
                });
            if !revoked_inbox_password
                && crate::email::cred_opt(skey).filter(|p| !p.is_empty()).is_none()
                && crate::email::save_cred(skey, value).is_ok() { cached += 1; }
        }
    }
    Ok(cached)
}

/// Insert a Plaid item shared by a teammate into this device's `plaid_items` if it
/// isn't already present. `payload` is the JSON string emitted by
/// `push_all_secrets_to_server`. Returns true when a new row was written.
fn materialize_plaid_item(item_id: &str, payload: &str) -> bool {
    let conn = match pool().get() { Ok(c) => c, Err(_) => return false };
    let exists: bool = conn.query_row("SELECT 1 FROM plaid_items WHERE item_id=?1", [item_id], |_| Ok(())).is_ok();
    if exists { return false; }
    let row: serde_json::Value = match serde_json::from_str(payload) { Ok(v) => v, Err(_) => return false };
    let access = match row.get("access_token").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        Some(a) => a, None => return false,
    };
    let inst = row.get("institution").and_then(|v| v.as_str()).unwrap_or("Bank");
    let accounts_json = row.get("accounts_json").and_then(|v| v.as_str()).unwrap_or("[]");
    let env = row.get("env").and_then(|v| v.as_str()).unwrap_or("production");
    let id = format!("pi_{}", uuid::Uuid::new_v4().simple());
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO plaid_items (id, item_id, access_token, institution, cursor, accounts_json, created_at, env)
         VALUES (?1,?2,?3,?4,'',?5,?6,?7)",
        rusqlite::params![id, item_id, access, inst, accounts_json, now, env],
    ).is_ok()
}

/// Upload the current company logo bytes to the server so the hosted invoice
/// PDF renderer can draw it (the server never has the desktop's local logo
/// path). Reads `<app_data>/company_logo.png` — the single PNG that
/// `save_company_info` always writes — and POSTs it to the per-org, admin-gated
/// upload endpoint. No-op-friendly: callers can fire-and-forget after a save.
#[tauri::command]
pub async fn upload_company_logo() -> Result<(), String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let path = crate::db::app_data_dir().join("company_logo.png");
    let bytes = std::fs::read(&path).map_err(|_| "No logo saved yet.".to_string())?;
    let resp = http()
        .post(format!("{}/api/settings/company/logo", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .header("content-type", "image/png")
        .body(bytes)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server. Check your connection.".to_string())?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Admin permission required to sync the logo.".into());
    }
    if resp.status() == reqwest::StatusCode::PAYLOAD_TOO_LARGE {
        return Err("Logo is too large. Use an image under 1 MB.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    Ok(())
}

/// R-591: bring the org's logo down to this device, so a logo picked on another computer shows here too. The server
/// keeps it at `media/logos/<org>.png` (what `upload_company_logo` posts to), served at `/media/logos/<org>.png`. Asks
/// with If-Modified-Since from the local copy, so an unchanged logo costs a 304, and only a real PNG or JPEG is written.
pub async fn download_company_logo(target: &std::path::Path) -> Result<(), String> {
    let cfg = config().ok_or("not signed in")?;
    let org = state_get("netsync_org").ok_or("no org yet")?;
    let org: String = org.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' }).collect();
    let mut req = http().get(format!("{}/media/logos/{}.png", cfg.url.trim_end_matches('/'), org));
    if let Some(m) = std::fs::metadata(target).ok().and_then(|m| m.modified().ok()) {
        let at: chrono::DateTime<chrono::Utc> = m.into();
        req = req.header("if-modified-since", at.format("%a, %d %b %Y %H:%M:%S GMT").to_string());
    }
    let resp = req.send().await.map_err(|_| "couldn't reach the server".to_string())?;
    if resp.status() == reqwest::StatusCode::NOT_MODIFIED { return Ok(()); }
    if !resp.status().is_success() { return Err(format!("server returned {}", resp.status())); }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    let is_png = bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n";
    let is_jpeg = bytes.len() >= 3 && &bytes[0..3] == b"\xFF\xD8\xFF";
    if !is_png && !is_jpeg { return Err("not an image".into()); }
    let tmp = target.with_extension("png.part");
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, target).map_err(|e| e.to_string())?;
    Ok(())
}

/// Upload ONE inventory photo's bytes to the server so the hosted storefront can display
/// it from any device. Photo files don't travel over the DB sync oplog (only the
/// photos_json path text does), so a photo added on a device without a media bridge to the
/// host would otherwise never reach the server. `rel` is the photos_json entry, e.g.
/// "media/inventory/<lot>/photos/photo_001.jpg". Best-effort — callers ignore failures
/// (the local copy still exists; a later save or backfill retries).
pub async fn upload_inventory_photo(lot_id: &str, rel: &str) -> Result<(), String> {
    let cfg = config().ok_or("not signed in")?;
    let name = rel.rsplit('/').next().unwrap_or("");
    if name.is_empty() || name.contains("..") {
        return Err("bad photo path".into());
    }
    let local = crate::db::app_data_dir().join("sync").join(rel);
    let bytes = std::fs::read(&local).map_err(|e| e.to_string())?;
    let ctype = if name.ends_with(".png") {
        "image/png"
    } else if name.ends_with(".webp") {
        "image/webp"
    } else {
        "image/jpeg"
    };
    let resp = http()
        .post(format!("{}/api/inventory/{}/photo/{}", cfg.url.trim_end_matches('/'), lot_id, name))
        .bearer_auth(&cfg.token)
        .header("content-type", ctype)
        .body(bytes)
        .send()
        .await
        .map_err(|_| "couldn't reach the server".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("server returned {}", resp.status()));
    }
    Ok(())
}

/// R-537: upload one delivery picture ("media/deliveries/<load>/<line>.<ext>") so the phone can
/// show it. The server checks the name, the delivery, and that the bytes are that kind of image.
pub async fn upload_delivery_picture(load_id: &str, rel: &str) -> Result<(), String> {
    let cfg = config().ok_or("not signed in")?;
    let name = rel.rsplit('/').next().unwrap_or("");
    if name.is_empty() || name.contains("..") || !rel.starts_with("media/deliveries/") {
        return Err("bad picture path".into());
    }
    let local = crate::db::app_data_dir().join("sync").join(rel);
    let bytes = std::fs::read(&local).map_err(|e| e.to_string())?;
    let resp = http()
        .post(format!("{}/api/warehouse/loads/{}/picture/{}", cfg.url.trim_end_matches('/'), load_id, name))
        .bearer_auth(&cfg.token)
        .header("content-type", "application/octet-stream")
        .body(bytes)
        .send()
        .await
        .map_err(|_| "couldn't reach the server".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("server returned {}", resp.status()));
    }
    Ok(())
}

/// R-564: upload the file a saved manifest keeps (`media/manifests/<id>/<name>`) so the phone and every
/// other device can read it again. The server takes it only for a manifest row it already has that names
/// this file, so until the row has replicated it answers 404 and the queue asks again.
pub async fn upload_manifest_file(manifest_id: &str, rel: &str) -> Result<(), String> {
    let cfg = config().ok_or("not signed in")?;
    let name = rel.rsplit('/').next().unwrap_or("");
    if name.is_empty() || name.contains("..") || !rel.starts_with("media/manifests/") {
        return Err("bad manifest path".into());
    }
    let local = crate::db::app_data_dir().join("sync").join(rel);
    let bytes = std::fs::read(&local).map_err(|e| e.to_string())?;
    // A file name can hold spaces, brackets and more: every byte outside the unreserved set is escaped.
    let mut enc = String::new();
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            enc.push(b as char);
        } else {
            enc.push_str(&format!("%{b:02X}"));
        }
    }
    let resp = http()
        .post(format!("{}/api/manifests/{}/file/{}", cfg.url.trim_end_matches('/'), manifest_id, enc))
        .bearer_auth(&cfg.token)
        .header("content-type", "application/octet-stream")
        .body(bytes)
        .send()
        .await
        .map_err(|_| "couldn't reach the server".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("server returned {}", resp.status()));
    }
    Ok(())
}

/// Upload a lot's manifest FILE to the server so the public storefront can serve it
/// (the sync oplog only carries the manifest_path text, not the bytes). `rel` is the
/// stored path "media/inventory/<lot>/manifest.<ext>".
pub async fn upload_inventory_manifest(lot_id: &str, rel: &str) -> Result<(), String> {
    let cfg = config().ok_or("not signed in")?;
    let name = rel.rsplit('/').next().unwrap_or("");
    if name.is_empty() || name.contains("..") {
        return Err("bad manifest path".into());
    }
    let local = crate::db::app_data_dir().join("sync").join(rel);
    let bytes = std::fs::read(&local).map_err(|e| e.to_string())?;
    let ctype = if name.ends_with(".pdf") {
        "application/pdf"
    } else if name.ends_with(".csv") || name.ends_with(".tsv") || name.ends_with(".txt") {
        "text/csv"
    } else {
        "application/octet-stream"
    };
    let resp = http()
        .post(format!("{}/api/inventory/{}/manifest/{}", cfg.url.trim_end_matches('/'), lot_id, name))
        .bearer_auth(&cfg.token)
        .header("content-type", ctype)
        .body(bytes)
        .send()
        .await
        .map_err(|_| "couldn't reach the server".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("server returned {}", resp.status()));
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------
// Lot engine artifacts (R-200)
//
// A `lot_sheet` row replicates over the oplog, but it is only a summary — every ranking
// reads the cleaned stacks, which are ~97k rows and never go near the oplog. They move as
// a `stacks.jsonl` file over these three calls.
//
// Deliberately NOT the `/media` route the photos and manifests take. That mount is served
// with no auth at all, which is right for a buyer's manifest and wrong for this: the file
// is every product, price and shelf in the warehouse. These endpoints sit inside the
// server's protected router and are scoped to the caller's org.
// ---------------------------------------------------------------------------------------

fn lot_artifact_url(sheet_id: &str) -> Option<String> {
    let cfg = config()?;
    Some(format!(
        "{}/api/lot-engine/sheets/{}/artifact",
        cfg.url.trim_end_matches('/'),
        sheet_id
    ))
}

/// Does the server already hold this sheet's stacks? Any error counts as "no", so we err
/// toward re-uploading rather than assuming.
pub async fn server_has_lot_artifact(sheet_id: &str) -> bool {
    let (Some(url), Some(cfg)) = (lot_artifact_url(sheet_id), config()) else {
        return false;
    };
    match http().head(url).bearer_auth(&cfg.token).send().await {
        Ok(r) => r.status().is_success(),
        Err(_) => false,
    }
}

/// Upload a scheduled newsletter's attachment (R-278). The server delivers scheduled sends
/// and cannot read a path on this computer, so the file goes up when the send is scheduled
/// and the returned `server:<dir>/<file>` reference is what the send row stores.
pub async fn upload_newsletter_attachment(local: &std::path::Path) -> Result<String, String> {
    let cfg = config().ok_or("Sign in to the Ecliptr server to schedule a send with an attachment.")?;
    let name = local.file_name().map(|n| n.to_string_lossy().to_string()).ok_or("The attachment has no file name.")?;
    let bytes = std::fs::read(local).map_err(|e| format!("Could not read the attachment: {e}"))?;
    if bytes.is_empty() {
        return Err("The attachment is empty.".into());
    }
    if bytes.len() > 20 * 1024 * 1024 {
        return Err("Attachments over 20 MB cannot be emailed.".into());
    }
    let mut url = reqwest::Url::parse(&format!("{}/api/newsletters/attachments/", cfg.url.trim_end_matches('/')))
        .map_err(|e| e.to_string())?;
    url.path_segments_mut().map_err(|_| "The server address is not valid.".to_string())?.pop_if_empty().push(&name);
    // The shared client's 30 s limit is too short for a large file on a slow line.
    let client = reqwest::Client::builder().timeout(Duration::from_secs(180)).build().unwrap_or_default();
    let resp = client.post(url).bearer_auth(&cfg.token)
        .header("content-type", "application/octet-stream")
        .body(bytes)
        .send().await
        .map_err(|_| "Couldn't reach the server to upload the attachment.".to_string())?;
    let status = resp.status();
    let v: serde_json::Value = resp.json().await.map_err(|_| format!("The server did not accept the attachment ({status})."))?;
    if let Some(e) = v.get("error").and_then(|e| e.as_str()) {
        return Err(e.to_string());
    }
    v.get("ref").and_then(|r| r.as_str()).map(|s| s.to_string())
        .ok_or_else(|| format!("The server did not accept the attachment ({status})."))
}

/// Send this device's cleaned stacks for a sheet to the server.
pub async fn upload_lot_artifact(sheet_id: &str, local: &std::path::Path) -> Result<(), String> {
    let cfg = config().ok_or("not signed in")?;
    let url = lot_artifact_url(sheet_id).ok_or("not signed in")?;
    let bytes = std::fs::read(local).map_err(|e| e.to_string())?;
    if bytes.is_empty() {
        return Err("the local stacks file is empty".into());
    }
    let resp = http()
        .post(url)
        .bearer_auth(&cfg.token)
        .header("content-type", "application/x-ndjson")
        .body(bytes)
        .send()
        .await
        .map_err(|_| "couldn't reach the server".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("server returned {}", resp.status()));
    }
    Ok(())
}

/// Fetch a sheet's cleaned stacks from the server into `local`.
///
/// Written to a temporary file and renamed, so a connection that drops halfway leaves no
/// half-written artifact behind — a truncated `stacks.jsonl` would be read as a short lot,
/// and a short lot reads as a legal answer.
pub async fn download_lot_artifact(sheet_id: &str, local: &std::path::Path) -> Result<(), String> {
    let cfg = config().ok_or("this sheet was imported on another device: sign in to fetch it")?;
    let url = lot_artifact_url(sheet_id).ok_or("not signed in")?;
    let resp = http()
        .get(url)
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "couldn't reach the server".to_string())?;
    if !resp.status().is_success() {
        return Err(format!(
            "the server does not have this sheet's data yet ({})",
            resp.status()
        ));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    if bytes.is_empty() {
        return Err("the server returned an empty file".into());
    }
    if let Some(parent) = local.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = local.with_extension("part");
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, local).map_err(|e| e.to_string())?;
    Ok(())
}

/// Does the server already hold this media file? HEADs the public `/media` mount
/// (the same path the storefront serves from). Lets the reconcile skip re-uploading
/// bytes the server already has. Any error / non-2xx counts as "not present" so we
/// err toward re-uploading rather than assuming.
pub async fn server_has_media(rel: &str) -> bool {
    let cfg = match config() { Some(c) => c, None => return false };
    let base = cfg.url.trim_end_matches('/');
    let rel = rel.replace('\\', "/");
    if !rel.starts_with("media/") || rel.contains("..") { return false; }
    match http().head(format!("{}/{}", base, rel)).bearer_auth(&cfg.token).send().await {
        Ok(r) => r.status().is_success(),
        Err(_) => false,
    }
}

/// Download one media file (photo or manifest) FROM the server into the local synced
/// folder. Photo/manifest bytes don't ride the DB oplog — only the path text does — so
/// a device that synced a lot's row but never had the files needs this to actually show
/// the images. `rel` is the stored relative path, e.g.
/// "media/inventory/<lot>/photos/photo_001.jpg". Reads from the public `/media` mount.
pub async fn download_media(rel: &str) -> Result<(), String> {
    let cfg = config().ok_or("not signed in")?;
    let base = cfg.url.trim_end_matches('/');
    let rel = rel.replace('\\', "/");
    let name = rel.rsplit('/').next().unwrap_or("");
    if name.is_empty() || rel.contains("..") || !rel.starts_with("media/") {
        return Err("bad media path".into());
    }
    let resp = http()
        .get(format!("{}/{}", base, rel))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "couldn't reach the server".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("server returned {}", resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    if bytes.is_empty() {
        return Err("empty file".into());
    }
    let local = crate::db::app_data_dir().join("sync").join(&rel);
    if let Some(parent) = local.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&local, &bytes).map_err(|e| e.to_string())?;
    Ok(())
}

/// Queue a photo/manifest file for durable upload. Called at import/attach time so a
/// failed inline upload (offline, 5xx, or the app closing mid-flight) is retried until the
/// server confirms it, instead of silently stranding the only copy on this device. `kind`
/// is "photo" or "manifest"; keyed by the relative path so re-enqueuing is idempotent.
pub fn media_enqueue(lot_id: &str, rel: &str, kind: &str) {
    if let Ok(conn) = pool().get() {
        let _ = conn.execute(
            "INSERT OR IGNORE INTO netsync_media_outbound (rel, lot_id, kind, created_at) VALUES (?1,?2,?3,?4)",
            rusqlite::params![rel.replace('\\', "/"), lot_id, kind, chrono::Utc::now().to_rfc3339()],
        );
    }
}

fn media_dequeue(rel: &str) {
    if let Ok(conn) = pool().get() {
        let _ = conn.execute("DELETE FROM netsync_media_outbound WHERE rel=?1", [rel]);
    }
}

/// Drain the durable media queue: upload each pending file, dequeue on success (or once the
/// server already has it), bump attempts on a transient failure, and drop rows whose local
/// file is gone or that have exhausted retries. Runs every poll tick. No-op when offline.
pub async fn push_media_pending() {
    if config().is_none() {
        return;
    }
    const MAX_MEDIA_RETRIES: i64 = 12;
    let rows: Vec<(String, String, String, i64)> = {
        let conn = match pool().get() {
            Ok(c) => c,
            Err(_) => return,
        };
        let mut stmt = match conn
            .prepare("SELECT rel, lot_id, kind, attempts FROM netsync_media_outbound ORDER BY created_at LIMIT 100")
        {
            Ok(s) => s,
            Err(_) => return,
        };
        let mapped = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?))
        });
        match mapped {
            Ok(it) => it.filter_map(|x| x.ok()).collect(),
            Err(_) => return,
        }
    };
    for (rel, lot_id, kind, attempts) in rows {
        // A lot sheet's stacks live outside `sync/media/` and travel an authenticated
        // route, so their local path and their presence check are both different.
        let is_lot_sheet = kind == "lotsheet";
        let local = if is_lot_sheet {
            crate::db::app_data_dir().join(&rel)
        } else {
            crate::db::app_data_dir().join("sync").join(&rel)
        };
        // Nothing to upload if the local file is gone — drop it.
        if !local.exists() {
            media_dequeue(&rel);
            continue;
        }
        // Already on the server (e.g. the inline attempt landed) — dequeue without re-sending.
        let present = if is_lot_sheet {
            server_has_lot_artifact(&lot_id).await
        } else {
            server_has_media(&rel).await
        };
        if present {
            media_dequeue(&rel);
            continue;
        }
        let result = if is_lot_sheet {
            upload_lot_artifact(&lot_id, &local).await
        } else if kind == "manifest" {
            upload_inventory_manifest(&lot_id, &rel).await
        } else if kind == "delivery" {
            upload_delivery_picture(&lot_id, &rel).await
        } else if kind == "manifestfile" {
            // R-564: a saved manifest's kept file (`lot_id` holds the manifest id).
            upload_manifest_file(&lot_id, &rel).await
        } else {
            upload_inventory_photo(&lot_id, &rel).await
        };
        match result {
            Ok(()) => media_dequeue(&rel),
            Err(e) => {
                // R-537: a delivery's pictures can be hundreds of files; a spell offline does not
                // use up their tries (a picture the server refuses still does).
                let next = if (kind == "delivery" || kind == "manifestfile") && e == "couldn't reach the server" { attempts } else { attempts + 1 };
                // A sheet artifact is refused until its row has replicated, so the first
                // attempts can legitimately fail. `push_pending` runs earlier in the same
                // tick, so that is usually one tick — but a slow or wedged push queue
                // makes it longer, and giving up after four minutes would strand the only
                // copy of a sheet on this device.
                let ceiling = if is_lot_sheet || kind == "delivery" || kind == "manifestfile" { 60 } else { MAX_MEDIA_RETRIES };
                if next >= ceiling {
                    tracing::error!("netsync: giving up on media upload {} after {} attempts: {}", rel, next, e);
                    media_dequeue(&rel);
                } else if let Ok(conn) = pool().get() {
                    let _ = conn.execute(
                        "UPDATE netsync_media_outbound SET attempts=?1 WHERE rel=?2",
                        rusqlite::params![next, &rel],
                    );
                }
            }
        }
    }
}

/// The org-shared, non-secret config keys this device pushes so sibling admins converge.
/// MUST stay in sync with the server's SHARED_SETTINGS_WHITELIST (the server enforces it
/// too). Deliberately excludes secrets/tokens, device-local state, server-assigned
/// counters, the storefront token, and email/SMTP config (which has its own bridge).
const SHARED_SETTINGS_KEYS: &[&str] = &[
    "company_info",
    "storefront_enabled", "storefront_show_prices", "storefront_show_logo",
    "storefront_title", "storefront_subtitle", "storefront_contact_wa",
    "storefront_contact_email", "storefront_accent", "storefront_bg",
    "whatsapp_message_template", "whatsapp_lot_format", "whatsapp_footer",
    "whatsapp_phone", "whatsapp_description",
    "invoice_template", "quote_template", "invoice_prefix", "invoice_padding",
    "quote_prefix", "quote_padding",
    "newsletter_include_ranked", "newsletter_unsubscribe_enabled",
    "newsletter_product_intro", "newsletter_product_outro", "newsletter_product_lot_format",
    "checkup_visibility", "require_client_add_approval", "require_client_delete_approval",
    "profit_split_json",
    "rep_payouts_enabled", "rep_payout_period", "rep_payout_anchor", "rep_payout_custom_days",
    "money_cash_floor", "money_tax_sweep_pct", "money_refund_reserve_pct", "money_war_chest",
    // money_bank_balance / money_credit_card_balance are deliberately absent — see the
    // note in the server's SHARED_SETTINGS_WHITELIST. They ride /api/bank-balance so a
    // Plaid device's unused zero can never overwrite someone's real manual figure.
    "portal_base_url", "brief_frequency_days", "dashboard_true_net",
    // R-162 policy clauses. Shared so a sibling admin's sends carry the same terms —
    // two admins mailing different return policies for the same business is the exact
    // divergence this allowlist exists to prevent. Non-secret config, so it qualifies.
    "email_notice_24h_enabled", "email_notice_24h_text",
    "invoice_return_policy_enabled", "invoice_return_policy_text",
    // What a manifest shows (R-215). Shared for the same reason the return-policy
    // clauses are: two admins sending the same buyer differently-shaped paperwork is
    // the divergence this allowlist exists to prevent. Non-secret layout config.
    "lot_manifest_opts",
    // R-668: the EIN sealed under the owner's password (AES-256-GCM, PBKDF2 600k). Only
    // the sealed blob travels; the password and the plain EIN never leave the device.
    "ein_locked",
    // R-678: how each bank account looks on Accounts (colour, logo, website), so every computer draws the same cards.
    "account_looks",
    // R-735/R-736: his own bookkeeping categories and the Whatnot year-end counts, so every computer and the
    // phone file the same money the same way.
    "custom_categories", "whatnot_years",
    // R-718: the welcome email. The server sends it, so these must reach it.
    "welcome_email_enabled", "welcome_email_since", "welcome_email_subject", "welcome_email_body",
];

/// Push this device's org-shared config to the server so sibling admins converge (the
/// device→server direction the oplog refuses to carry for `settings`). The server scopes
/// each key by the caller's org and re-enforces the allowlist + secret guard. The reverse
/// direction is automatic: the server's write records a settings upsert that every device
/// pulls. Only pushes when the config actually changed since the last successful push
/// (hash-gated) so it's cheap to call every tick; call it AFTER pull so we never push a
/// value staler than what the down-path just delivered. No-op when offline.
pub async fn push_shared_settings() {
    let cfg = match config() { Some(c) => c, None => return };
    // Snapshot the whitelisted keys' current local values (bare keys — single-org device).
    let map = {
        let conn = match pool().get() { Ok(c) => c, Err(_) => return };
        let mut m = serde_json::Map::new();
        for k in SHARED_SETTINGS_KEYS {
            if let Ok(v) = conn.query_row("SELECT value FROM settings WHERE key=?1", [k], |r| r.get::<_, String>(0)) {
                m.insert((*k).to_string(), serde_json::Value::String(v));
            }
        }
        m
    };
    if map.is_empty() { return; }
    let serialized = serde_json::Value::Object(map.clone()).to_string();
    let hash = {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        serialized.hash(&mut h);
        h.finish().to_string()
    };
    if state_get("shared_settings_hash").as_deref() == Some(hash.as_str()) {
        return;
    }
    let resp = http()
        .post(format!("{}/api/settings/shared", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .json(&serde_json::json!({ "settings": map }))
        .send()
        .await;
    if let Ok(r) = resp {
        if r.status().is_success() {
            state_set("shared_settings_hash", &hash);
        }
    }
}

/// Platform-owner (superadmin) signups overview: every workspace with owner email,
/// plan, signup date and usage. Server gates this to the org_default owner.
#[tauri::command]
pub async fn get_platform_signups() -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let resp = http()
        .get(format!("{}/api/admin/sync-health", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Superadmin only.".into());
    }
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    resp.json::<serde_json::Value>().await.map_err(|e| e.to_string())
}

/// Early-access waitlist signups (superadmin). Server returns a bare JSON array.
#[tauri::command]
pub async fn admin_waitlist_all() -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let resp = http()
        .get(format!("{}/api/waitlist/all", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Superadmin only.".into());
    }
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    resp.json::<serde_json::Value>().await.map_err(|e| e.to_string())
}

/// Feedback / bug reports (superadmin). Server returns a bare JSON array.
#[tauri::command]
pub async fn admin_feedback_all() -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let resp = http()
        .get(format!("{}/api/feedback/all", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Superadmin only.".into());
    }
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    resp.json::<serde_json::Value>().await.map_err(|e| e.to_string())
}

/// Superadmin: set any workspace's plan tier (free|pro|business|unlimited|founder).
#[tauri::command]
pub async fn admin_set_org_plan(org_id: String, plan: String) -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let resp = http()
        .post(format!("{}/api/admin/org/plan", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .json(&serde_json::json!({ "org_id": org_id, "plan": plan }))
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Superadmin only.".into());
    }
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("Workspace not found.".into());
    }
    if resp.status() == reqwest::StatusCode::BAD_REQUEST {
        return Err("Invalid plan.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    resp.json::<serde_json::Value>().await.map_err(|e| e.to_string())
}

/// Superadmin: permanently delete a whole workspace (org) and all its data.
/// The server guards against deleting `org_default` or the caller's own workspace.
#[tauri::command]
pub async fn admin_delete_workspace(org_id: String) -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let resp = http()
        .delete(format!("{}/api/admin/workspace/{}", cfg.url.trim_end_matches('/'), org_id))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Superadmin only.".into());
    }
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("Workspace not found.".into());
    }
    if !resp.status().is_success() {
        // Surface the server's explanation (e.g. "You can't delete your own
        // workspace here.") when it sends a JSON error body, else the status.
        let status = resp.status();
        if let Ok(body) = resp.json::<serde_json::Value>().await {
            if let Some(msg) = body.get("error").and_then(|v| v.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server returned {}", status));
    }
    resp.json::<serde_json::Value>().await.map_err(|e| e.to_string())
}

/// Superadmin: per-org onboarding signals (who's set up, who's stuck).
#[tauri::command]
pub async fn admin_onboarding() -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let resp = http()
        .get(format!("{}/api/admin/onboarding", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Superadmin only.".into());
    }
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    resp.json::<serde_json::Value>().await.map_err(|e| e.to_string())
}

/// Superadmin: every signed-up user across all workspaces (owner's god-view).
#[tauri::command]
pub async fn admin_platform_users() -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let resp = http()
        .get(format!("{}/api/admin/platform-users", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Superadmin only.".into());
    }
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    resp.json::<serde_json::Value>().await.map_err(|e| e.to_string())
}

/// Superadmin: preview how many recipients a broadcast would reach. The broadcast
/// endpoints answer 200 with an `error` field on failure (superadmin gate etc.),
/// so surface that as a command error rather than trusting the HTTP status alone.
#[tauri::command]
pub async fn admin_broadcast_preview(
    include_accounts: bool,
    include_waitlist: bool,
) -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let resp = http()
        .post(format!("{}/api/admin/broadcast/preview", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .json(&serde_json::json!({
            "include_accounts": include_accounts,
            "include_waitlist": include_waitlist,
        }))
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(e) = body.get("error").and_then(|v| v.as_str()) {
        return Err(e.to_string());
    }
    Ok(body)
}

/// Superadmin: send the broadcast. The UI gates this behind an explicit two-step
/// confirm; this command just proxies. Surfaces the server's `error` body (e.g.
/// "Platform email is not configured") as a command error.
#[tauri::command]
pub async fn admin_broadcast_send(
    subject: String,
    body: String,
    include_accounts: bool,
    include_waitlist: bool,
    emails: Option<Vec<String>>,
) -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let mut payload = serde_json::json!({
        "subject": subject,
        "body": body,
        "include_accounts": include_accounts,
        "include_waitlist": include_waitlist,
    });
    // Explicit recipient list from the composer's checklist — server uses it verbatim
    // (minus dedupe/unsubscribes) instead of re-resolving from the source flags.
    if let Some(list) = emails {
        payload["emails"] = serde_json::json!(list);
    }
    let resp = http()
        .post(format!("{}/api/admin/broadcast/send", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .json(&payload)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    let out: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(e) = out.get("error").and_then(|v| v.as_str()) {
        return Err(e.to_string());
    }
    Ok(out)
}

/// Superadmin: send the broadcast as a single test email to the caller's own
/// address. Subject/body are optional — when omitted the server sends its
/// canned test message. Same 200-with-`error` handling as the send endpoint.
#[tauri::command]
pub async fn admin_broadcast_test(
    subject: Option<String>,
    body: Option<String>,
) -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let mut payload = serde_json::Map::new();
    if let Some(s) = subject {
        payload.insert("subject".into(), serde_json::Value::String(s));
    }
    if let Some(b) = body {
        payload.insert("body".into(), serde_json::Value::String(b));
    }
    let resp = http()
        .post(format!("{}/api/admin/broadcast/test", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .json(&serde_json::Value::Object(payload))
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your session expired. Sign in again.".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    let out: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(e) = out.get("error").and_then(|v| v.as_str()) {
        return Err(e.to_string());
    }
    Ok(out)
}

/// Who the SERVER-SYNC session is signed in as. The desktop has two identities —
/// the local login and this sync token — and they can disagree (a stale sync
/// session makes superadmin data calls fail with no explanation). The Platform
/// tab uses this to say exactly which account the server sees.
#[tauri::command]
pub async fn netsync_whoami() -> Result<serde_json::Value, String> {
    let cfg = config().ok_or("Sign in to the server first.")?;
    let resp = http()
        .get(format!("{}/api/auth/whoami", cfg.url.trim_end_matches('/')))
        .bearer_auth(&cfg.token)
        .send()
        .await
        .map_err(|_| "Couldn't reach the server.".to_string())?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("session expired".into());
    }
    if !resp.status().is_success() {
        return Err(format!("Server returned {}", resp.status()));
    }
    let out: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(e) = out.get("error").and_then(|v| v.as_str()) {
        return Err(e.to_string());
    }
    Ok(out)
}

#[cfg(test)]
mod lot_sync_tests {
    use super::SNAPSHOT_TABLES;

    /// The desktop's snapshot list must mirror the server's, or a Repair sync silently
    /// leaves a table behind — the device looks healed and is not.
    #[test]
    fn the_lot_engine_tables_are_cloned_by_repair() {
        for t in ["lot_sheet", "lot_slot_state", "lot_build"] {
            assert!(
                SNAPSHOT_TABLES.contains(&t),
                "{t} missing from SNAPSHOT_TABLES — a repaired device would never see it"
            );
            assert!(
                crate::sync::is_synced_table(t),
                "{t} missing from sync::ALLOWED_TABLES — its events would be dead-lettered"
            );
        }
        // The cleaned stacks are an artifact, never rows. ~97k of them through the oplog is
        // two orders of magnitude past what this spine was built for.
        assert!(!SNAPSHOT_TABLES.contains(&"lot_stack"));
        assert!(!crate::sync::is_synced_table("lot_stack"));
    }
}

// R-449: bills and their payment links replicate, and a device that updates after they exist heals.
#[cfg(test)]
mod r449_sync_tests {
    use super::*;

    /// Both tables are in the snapshot list (a repaired device would never see them otherwise) and
    /// in the apply list (their events would be dead-lettered), and the heal generation moved past
    /// the one that did not know them.
    #[test]
    fn bills_replicate_and_an_updated_device_restores_them() {
        for t in ["bills", "bill_payments"] {
            assert!(SNAPSHOT_TABLES.contains(&t), "{t} missing from SNAPSHOT_TABLES, a repaired device would never see it");
            assert!(crate::sync::is_synced_table(t), "{t} missing from sync::ALLOWED_TABLES, its events would be dead-lettered");
        }
        assert_ne!(HEAL_GENERATION, "4", "devices healed under generation 4 must get one more pass");
    }
}

// R-400: freight bookings replicate, and a Logistics-only device never syncs the workspace.
#[cfg(test)]
mod r400_sync_tests {
    use super::*;

    /// The desktop's snapshot list mirrors the server's, the table is in the apply list (or its
    /// events would be dead-lettered), and a device that updates after bookings exist heals: the
    /// table is in the compared key tables and the heal generation was bumped past the one that
    /// did not know it.
    #[test]
    fn freight_bookings_replicate_and_an_updated_device_restores_them() {
        assert!(SNAPSHOT_TABLES.contains(&"freight_bookings"), "a repaired device would never see the bookings");
        assert!(crate::sync::is_synced_table("freight_bookings"), "its events would be dead-lettered");
        assert!(SNAPSHOT_TABLES.contains(&"logistics_payouts"), "a repaired device would never see the pay record");
        assert!(crate::sync::is_synced_table("logistics_payouts"), "its events would be dead-lettered");
        assert_ne!(HEAL_GENERATION, "3", "devices healed under generation 3 must get one more pass");
    }

    /// R-459: the new `freight_bookings` columns reach a device that already holds the rows only
    /// through a restore, and equal row counts would never trigger one, so generation 6 forces it.
    #[test]
    fn r459_new_booking_columns_force_one_restore_per_device() {
        assert_ne!(HEAL_GENERATION, "5", "devices healed under generation 5 do not have the R-459 columns");
        assert!(HEAL_REFRESH_TABLES.contains(&"freight_bookings"), "a column-only generation refreshes the table that gained columns");
    }

    /// R-464/R-465: the shipping charge, override and markup columns also reach a device that
    /// already holds the rows only through a restore, so generation 7 forces one more pass and
    /// still refreshes nothing but `freight_bookings`.
    #[test]
    fn r464_new_booking_columns_force_one_more_restore_per_device() {
        assert_ne!(HEAL_GENERATION, "6", "devices healed under generation 6 do not have the R-464 and R-465 columns");
        assert!(HEAL_REFRESH_TABLES.contains(&"freight_bookings"), "a column-only generation refreshes the table that gained columns");
    }

    /// R-519 phase 2: a desktop that updates after sales were made on the phone must restore them,
    /// or the pairs read as still on the delivery and can be sold twice.
    #[test]
    fn r519_deliveries_force_one_more_restore_per_device() {
        assert_ne!(HEAL_GENERATION, "7", "devices healed under generation 7 never compared the delivery tables");
        for t in ["warehouse_loads", "warehouse_cases", "warehouse_load_outs"] {
            assert!(SNAPSHOT_TABLES.contains(&t), "{t} must be restorable from the snapshot");
        }
    }

    /// R-535: pallet records reach a desktop that updates after pallets were set on the phone.
    #[test]
    fn r535_pallet_records_force_one_more_restore_per_device() {
        assert_ne!(HEAL_GENERATION, "8", "devices healed under generation 8 never compared the pallet records");
        assert!(SNAPSHOT_TABLES.contains(&"warehouse_load_pallets"));
    }

    /// R-488: a buy reaches a desktop that updates after it was recorded on the phone.
    #[test]
    fn r488_buys_force_one_more_restore_per_device() {
        assert_ne!(HEAL_GENERATION, "9", "devices healed under generation 9 never compared the buys");
        assert!(SNAPSHOT_TABLES.contains(&"warehouse_buys"));
        assert!(SNAPSHOT_TABLES.contains(&"warehouse_buy_orders"));
    }

    /// R-550: the floor plan's buildings and where each pallet stands reach a desktop that updates
    /// after they were drawn on the phone.
    #[test]
    fn r550_floor_plan_forces_one_more_restore_per_device() {
        assert_ne!(HEAL_GENERATION, "10", "devices healed under generation 10 never compared the floor plan");
        assert!(SNAPSHOT_TABLES.contains(&"warehouse_floors"));
        assert!(SNAPSHOT_TABLES.contains(&"warehouse_load_pallets"));
    }

    /// R-551: the `buy_id` and `bank_txn_id` columns reach a device that already holds the rows only
    /// through a restore, so generation 12 forces one more pass and still refreshes nothing but
    /// `freight_bookings`.
    #[test]
    fn r551_new_booking_columns_force_one_more_restore_per_device() {
        assert_ne!(HEAL_GENERATION, "11", "devices healed under generation 11 do not have the R-551 columns");
        assert!(HEAL_REFRESH_TABLES.contains(&"freight_bookings"), "a device skipping generation 12 still gets the R-551 columns");
    }

    /// R-554: a box's code and how a pallet's boxes stack reach a desktop that already holds the rows
    /// only through a restore, so generation 13 refreshes the two delivery tables that gained columns.
    #[test]
    fn r554_box_codes_force_one_more_restore_per_device() {
        assert!(HEAL_GENERATION.parse::<u32>().unwrap() >= 13, "devices healed under generation 12 do not have the R-554 columns");
        for t in ["warehouse_cases", "warehouse_load_pallets"] {
            assert!(HEAL_REFRESH_TABLES.contains(&t), "{t} gained columns in R-554");
            assert!(SNAPSHOT_TABLES.contains(&t));
        }
    }

    /// R-564: saved manifests, the rules and the column maps are org knowledge, so a desktop that
    /// updates after a phone saved one restores them from the snapshot (generation 14).
    #[test]
    fn r564_manifest_tables_are_snapshotted() {
        assert!(HEAL_GENERATION.parse::<u32>().unwrap() >= 14, "generation 14 adds the three R-564 tables to the count check");
        for t in ["manifests", "manifest_rules", "manifest_column_maps"] {
            assert!(SNAPSHOT_TABLES.contains(&t), "{t} is org knowledge and must restore");
            assert!(crate::sync::is_synced_table(t), "{t} must be applied");
        }
    }

    /// R-586: the Not imported list restores and applies like the bank rows it stands for (generation 17).
    #[test]
    fn r586_the_not_imported_list_syncs() {
        assert!(HEAL_GENERATION.parse::<u32>().unwrap() >= 17, "generation 17 adds bank_declined (R-586) after bank_statement (R-579)");
        assert!(SNAPSHOT_TABLES.contains(&"bank_declined"));
        assert!(crate::sync::is_synced_table("bank_declined"));
    }

    /// R-590: the bank feed owners restore and apply, so every computer agrees which one imports an account.
    #[test]
    fn r590_the_bank_feed_owners_sync() {
        assert!(HEAL_GENERATION.parse::<u32>().unwrap() >= 18, "generation 18 adds bank_feed (R-590)");
        assert!(SNAPSHOT_TABLES.contains(&"bank_feed"));
        assert!(crate::sync::is_synced_table("bank_feed"));
    }

    /// R-568: the company's barcodes restore like the manifests, and the two delivery tables that gained
    /// columns are refreshed so a box scanned on the phone shows what is waiting in it (generation 15).
    /// R-784: a cash sale made on the phone is counted on its load by a desktop that updates after it (generation 22).
    #[test]
    fn r784_a_cash_sale_restores_its_cash_and_day() {
        assert!(HEAL_GENERATION.parse::<u32>().unwrap() >= 22, "generation 22 refreshes warehouse_load_outs for cash_total and sold_on (R-784)");
        assert!(HEAL_REFRESH_TABLES.contains(&"warehouse_load_outs"));
        assert!(SNAPSHOT_TABLES.contains(&"warehouse_load_outs"));
        assert!(crate::sync::is_synced_table("warehouse_load_outs"));
    }

    /// R-715: a load marked sold out on the phone reads sold out on a desktop that updates after it (generation 21).
    #[test]
    fn r715_a_load_marked_sold_out_restores_its_mark() {
        assert!(HEAL_GENERATION.parse::<u32>().unwrap() >= 21, "generation 21 refreshes warehouse_buys for sold_out_at (R-715)");
        assert!(HEAL_REFRESH_TABLES.contains(&"warehouse_buys"));
        assert!(SNAPSHOT_TABLES.contains(&"warehouse_buys"));
        assert!(crate::sync::is_synced_table("warehouse_buys"));
    }

    #[test]
    fn r568_barcodes_and_scanned_boxes_force_one_more_restore_per_device() {
        // R-579: generation 16 adds bank_statement.
        assert!(HEAL_GENERATION.parse::<u32>().unwrap() >= 16, "generation 16 adds bank_statement (R-579) after item_codes (R-568)");
        assert!(SNAPSHOT_TABLES.contains(&"item_codes"));
        assert!(crate::sync::is_synced_table("item_codes"));
        assert!(SNAPSHOT_TABLES.contains(&"bank_statement"));
        assert!(crate::sync::is_synced_table("bank_statement"));
        for t in ["warehouse_cases", "warehouse_loads"] {
            assert!(HEAL_REFRESH_TABLES.contains(&t), "{t} gained a column in R-568");
            assert!(SNAPSHOT_TABLES.contains(&t));
        }
    }

    #[tokio::test]
    async fn a_logistics_only_device_never_pushes_or_pulls_the_workspace() {
        let _db = crate::db::init_test_store();
        state_set("netsync_url", "http://127.0.0.1:9");
        state_set("netsync_token", "not-a-real-token");
        // A device that has a connection and is not marked would try the network and fail.
        assert!(!logistics_only_device());
        assert!(pull_apply().await.is_err(), "an ordinary device reaches for the server");
        // Marked: nothing leaves and nothing comes in, and it says so without a request.
        state_set(LOGISTICS_ONLY_KEY, "1");
        assert!(logistics_only_device());
        assert_eq!(pull_apply().await.unwrap(), 0);
        assert_eq!(push_pending().await.unwrap(), 0);
        let restored = restore_snapshot().await.unwrap_err().to_string();
        assert!(restored.contains("Logistics screen"), "{restored}");
        state_del(LOGISTICS_ONLY_KEY);
        state_del("netsync_url");
        state_del("netsync_token");
        assert!(!logistics_only_device());
    }
}

// R-560: a refresh only signs the device out on a refusal, and the reason is read from the body.
#[cfg(test)]
mod r560_refresh_tests {
    use super::*;

    #[test]
    fn only_401_and_403_are_refusals() {
        assert!(refresh_status_is_refusal(401));
        assert!(refresh_status_is_refusal(403));
        for transient in [200u16, 408, 429, 500, 502, 503, 504] {
            assert!(!refresh_status_is_refusal(transient), "{transient} must not sign the device out");
        }
    }

    #[test]
    fn the_reason_is_read_from_the_refusal_body() {
        assert_eq!(refusal_reason(r#"{"error":"Session expired","reason":"expired"}"#).as_deref(), Some("expired"));
        assert_eq!(refusal_reason(r#"{"error":"x","reason":"password_changed"}"#).as_deref(), Some("password_changed"));
        assert_eq!(refusal_reason(r#"{"error":"x"}"#), None);
        assert_eq!(refusal_reason(r#"{"reason":""}"#), None);
        assert_eq!(refusal_reason("not json"), None);
        assert_eq!(refusal_reason(""), None);
    }

    #[test]
    fn a_login_error_is_read_for_what_it_says_about_the_password() {
        assert_eq!(classify_login_error("login failed: HTTP 401 Unauthorized"), LoginOutcome::BadPassword);
        assert_eq!(classify_login_error("login failed: HTTP 403 Forbidden"), LoginOutcome::AccountOff);
        assert_eq!(classify_login_error("login failed: HTTP 429 Too Many Requests"), LoginOutcome::Unreachable);
        assert_eq!(classify_login_error("login failed: HTTP 503 Service Unavailable"), LoginOutcome::Unreachable);
        assert_eq!(classify_login_error("login request"), LoginOutcome::Unreachable);
        assert_eq!(classify_login_error("server did not return a token"), LoginOutcome::Unreachable);
        assert_eq!(classify_login_error("pull request"), LoginOutcome::SignedInThenFailed);
        assert_eq!(classify_login_error("pull failed: HTTP 500"), LoginOutcome::SignedInThenFailed);
    }
}
