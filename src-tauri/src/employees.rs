//! Unified RBAC on the desktop — the same `staff_accounts` / `roles` / `invites`
//! / `deal_reps` model the server uses, synced via the HLC sync layer so identity
//! and team management are identical across desktop, web, and mobile.
//!
//! The desktop is local-first: login verifies a bcrypt hash against the synced
//! `staff_accounts` table (works offline) and persists `current_staff_id` in
//! settings. Owners manage the team here via Tauri commands that write the synced
//! tables, so changes appear on web/mobile (and vice-versa).

use crate::db::pool;
use crate::sync;
use serde::Serialize;
use serde_json::{json, Map, Value};

const ORG_ID: &str = "org_default";
// Generic default for a freshly-seeded local org_default row — never a personal /
// company name. The real workspace name comes from the signed-in account / server
// (materialized on login and via sync). Jack's existing org_default row already
// stores his real name and is NOT changed (the seed is INSERT OR IGNORE).
const ORG_NAME: &str = "";
pub const MODULES: [&str; 11] = [
    "clients", "inventory", "deal_flow", "quotes", "email", "manifests", "analytics", "financials", "settings", "admin",
    // R-400: the freight bookings a logistics person keeps for the business.
    "logistics",
];

fn now_rfc3339() -> String { chrono::Utc::now().to_rfc3339() }

fn seed_roles() -> Vec<(&'static str, &'static str, Vec<String>)> {
    let mut manager: Vec<String> = Vec::new();
    for m in MODULES {
        if m == "admin" || m == "settings" || m == "financials" { continue; }
        for a in ["view", "edit", "export"] { manager.push(format!("{m}:{a}")); }
    }
    let sales: Vec<String> = ["clients", "inventory", "quotes", "email"]
        .iter()
        .flat_map(|m| [format!("{m}:view"), format!("{m}:edit")])
        .collect();
    let viewer: Vec<String> = MODULES.iter().filter(|m| **m != "admin" && **m != "financials").map(|m| format!("{m}:view")).collect();
    vec![
        ("role_admin", "Admin", vec!["*".to_string()]),
        ("role_manager", "Manager", manager),
        ("role_sales", "Sales", sales),
        ("role_viewer", "Viewer", viewer),
        ("role_accountant", "Accountant", vec!["financials:view".to_string(), "financials:export".to_string(), "financials:edit".to_string()]),
        ("role_accountant_view", "Accountant (view only)", vec!["financials:view".to_string(), "financials:export".to_string()]),
        // R-400: whoever books the trucks sees the Logistics screen and nothing else. The two
        // view_ switches are the owner's: names and addresses can be turned off per role.
        ("role_logistics", "Logistics", ["logistics:view", "logistics:edit", "logistics:view_names", "logistics:view_addresses"].map(String::from).to_vec()),
    ]
}

/// Create the synced RBAC tables locally and seed the org + system roles.
/// Mirrors the server's `employees::ensure_tables` so both sides converge.
pub fn ensure_rbac() -> anyhow::Result<()> {
    let conn = pool().get()?;
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS roles (
            id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL,
            permissions_json TEXT NOT NULL, is_system INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS staff_accounts (
            id TEXT PRIMARY KEY, org_id TEXT NOT NULL, email TEXT NOT NULL,
            password_hash TEXT NOT NULL DEFAULT '', display_name TEXT NOT NULL DEFAULT '',
            role_id TEXT NOT NULL DEFAULT 'role_viewer', status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '',
            commission_pct REAL NOT NULL DEFAULT 0, hide_pay_cuts INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS invites (
            token TEXT PRIMARY KEY, org_id TEXT NOT NULL, role_id TEXT NOT NULL, email TEXT,
            created_by TEXT, expires_at TEXT NOT NULL, used_at TEXT, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS deal_reps (
            deal_flow_id TEXT PRIMARY KEY, lead_rep_id TEXT, assigned_by TEXT, assigned_at TEXT
        );
        "#,
    )?;
    // Backfill columns on a staff_accounts mirror created by an older build, AND —
    // critically — own the self-service profile columns here rather than relying on
    // db migration 48. On a FRESH store, run_migrations runs BEFORE this table
    // exists, so migration 48's `ALTER TABLE staff_accounts ADD COLUMN avatar/…`
    // hits "no such table", is skipped as benign, yet is still recorded as applied —
    // leaving the freshly-created table permanently missing avatar/title/phone. Then
    // load_me's `SELECT s.avatar, s.title, s.phone` fails and every sign-in returns
    // "Could not load account". Adding them here (idempotent — dup-column is ignored)
    // makes the RBAC schema self-contained and self-heals existing broken stores on
    // the next launch.
    for stmt in [
        "ALTER TABLE staff_accounts ADD COLUMN commission_pct REAL NOT NULL DEFAULT 0",
        "ALTER TABLE staff_accounts ADD COLUMN hide_pay_cuts INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE staff_accounts ADD COLUMN pay_type TEXT NOT NULL DEFAULT 'profit_pct'",
        "ALTER TABLE staff_accounts ADD COLUMN avatar TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE staff_accounts ADD COLUMN title TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE staff_accounts ADD COLUMN phone TEXT NOT NULL DEFAULT ''",
    ] { let _ = conn.execute(stmt, []); }

    let now = now_rfc3339();
    conn.execute("INSERT OR IGNORE INTO orgs (id,name,created_at) VALUES (?1,?2,?3)",
        rusqlite::params![ORG_ID, ORG_NAME, now]).ok();
    for (id, name, perms) in seed_roles() {
        conn.execute(
            "INSERT OR IGNORE INTO roles (id,org_id,name,permissions_json,is_system,created_at) VALUES (?1,?2,?3,?4,1,?5)",
            rusqlite::params![id, ORG_ID, name, serde_json::to_string(&perms).unwrap(), now],
        ).ok();
    }
    Ok(())
}

// ──────────────────────── Session model ────────────────────────

#[derive(Serialize, Clone)]
pub struct Me {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub role_id: String,
    pub role_name: String,
    pub permissions: Vec<String>,
    pub is_admin: bool,
    pub avatar: String,
    pub title: String,
    pub phone: String,
}

fn load_me(staff_id: &str) -> Option<Me> {
    let conn = pool().get().ok()?;
    let (id, email, name, role_id, status, role_name, perms_json, avatar, title, phone): (String, String, String, String, String, String, String, String, String, String) =
        conn.query_row(
            "SELECT s.id, s.email, s.display_name, s.role_id, s.status, r.name, r.permissions_json,
                    COALESCE(s.avatar,''), COALESCE(s.title,''), COALESCE(s.phone,'')
             FROM staff_accounts s JOIN roles r ON r.id = s.role_id WHERE s.id=?1",
            [staff_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?)),
        ).ok()?;
    if status != "active" { return None; }
    let permissions: Vec<String> = serde_json::from_str(&perms_json).unwrap_or_default();
    let is_admin = permissions.iter().any(|p| p == "*" || p == "admin:manage");
    Some(Me { id, email, display_name: name, role_id, role_name, permissions, is_admin, avatar, title, phone })
}

/// Self-service: the signed-in employee updates their own profile.
#[tauri::command(async)]
pub fn update_my_account(display_name: Option<String>, title: Option<String>, phone: Option<String>, avatar: Option<String>) -> Result<Me, String> {
    let id = current_staff_id().ok_or("Not signed in")?;
    let me = load_me(&id).ok_or("Not signed in")?;
    let dn = display_name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or(me.display_name);
    let title = title.unwrap_or(me.title);
    let phone = phone.unwrap_or(me.phone);
    let avatar = avatar.unwrap_or(me.avatar);
    let now = chrono::Utc::now().to_rfc3339();
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE staff_accounts SET display_name=?1, title=?2, phone=?3, avatar=?4, updated_at=?5 WHERE id=?6",
            rusqlite::params![dn, title, phone, avatar, now, id],
        ).map_err(|e| e.to_string())?;
    }
    let mut cols = Map::new();
    cols.insert("display_name".into(), Value::String(dn));
    cols.insert("title".into(), Value::String(title));
    cols.insert("phone".into(), Value::String(phone));
    cols.insert("avatar".into(), Value::String(avatar));
    cols.insert("updated_at".into(), Value::String(now));
    sync_upsert("staff_accounts", &id, cols);
    load_me(&id).ok_or_else(|| "reload failed".to_string())
}

/// The signed-in employee's display name (for note authorship etc.), or "".
pub fn current_display_name() -> String {
    current_staff_id()
        .and_then(|id| load_me(&id))
        .map(|m| m.display_name)
        .unwrap_or_default()
}

fn current_staff_id() -> Option<String> {
    let conn = pool().get().ok()?;
    conn.query_row("SELECT value FROM settings WHERE key='current_staff_id'", [], |r| r.get::<_, String>(0)).ok()
}

/// The org id for a staff account in the active store (for per-account store
/// isolation). Desktop is single-org, so this is normally `org_default`.
fn staff_org_id(staff_id: &str) -> Option<String> {
    let conn = pool().get().ok()?;
    conn.query_row("SELECT org_id FROM staff_accounts WHERE id=?1", [staff_id], |r| r.get::<_, String>(0)).ok()
}

fn set_current_staff(id: Option<&str>) -> Result<(), String> {
    let conn = pool().get().map_err(|e| e.to_string())?;
    match id {
        Some(v) => conn.execute(
            "INSERT INTO settings (key,value) VALUES ('current_staff_id',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            [v]).map(|_| ()).map_err(|e| e.to_string()),
        None => conn.execute("DELETE FROM settings WHERE key='current_staff_id'", []).map(|_| ()).map_err(|e| e.to_string()),
    }
}

fn require_admin() -> Result<Me, String> {
    let id = current_staff_id().ok_or("Not signed in")?;
    let me = load_me(&id).ok_or("Not signed in")?;
    if !me.is_admin { return Err("You don't have permission for that".into()); }
    Ok(me)
}

// ── Last-admin guardrails ───────────────────────────────────────────────────
// "Admin" is defined by permissions (`*` or `admin:manage`), matching the
// server, so a custom role granted full access still counts as an admin.
const ADMIN_PRED: &str =
    "(r.permissions_json LIKE '%\"*\"%' OR r.permissions_json LIKE '%admin:manage%')";

fn role_grants_admin(conn: &rusqlite::Connection, role_id: &str) -> bool {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM roles r WHERE r.id=?1 AND {ADMIN_PRED}"),
        [role_id], |r| r.get::<_, i64>(0),
    ).unwrap_or(0) > 0
}

fn user_grants_admin(conn: &rusqlite::Connection, user_id: &str) -> bool {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM staff_accounts s JOIN roles r ON r.id=s.role_id WHERE s.id=?1 AND {ADMIN_PRED}"),
        [user_id], |r| r.get::<_, i64>(0),
    ).unwrap_or(0) > 0
}

fn other_active_admins(conn: &rusqlite::Connection, exclude_id: &str) -> i64 {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM staff_accounts s JOIN roles r ON r.id=s.role_id WHERE s.id<>?1 AND s.status='active' AND {ADMIN_PRED}"),
        [exclude_id], |r| r.get::<_, i64>(0),
    ).unwrap_or(0)
}

/// True when the current desktop user may act without approval: the owner (no
/// staff session = PIN) or an admin. Non-admin reps return false.
pub fn session_is_privileged() -> bool {
    match current_staff_id() {
        None => true,
        Some(id) => load_me(&id).map(|m| m.is_admin).unwrap_or(true),
    }
}

/// R-526 (Jack, 2026-10-14: money "if allowed in settings"): whether the signed-in person may book bank money, that is
/// tie a bank payment to a deal: the owner PIN, an admin, or a role with the Financials edit switch. The server refuses
/// the same push from anyone else, so the desktop says so instead of booking a row that never reaches the server.
pub fn session_can_book_bank() -> bool {
    match current_staff_id() {
        None => true,
        Some(id) => load_me(&id)
            .map(|m| m.is_admin || m.permissions.iter().any(|p| p == "*" || p == "financials:edit"))
            .unwrap_or(true),
    }
}

/// (id, display_name) of the signed-in staff member, if any (owner PIN → None).
pub fn session_actor() -> Option<(String, String)> {
    let id = current_staff_id()?;
    load_me(&id).map(|m| (m.id, m.display_name))
}

/// The org that owns rows this device authors. Rows must carry their author's org
/// rather than relying on the schema's `DEFAULT 'org_default'`, which is only ever
/// right by luck for the first tenant. An owner PIN session has no staff row and so
/// no org of its own; it falls back to the default org, which is where its rows
/// already landed.
pub fn session_org_id() -> String {
    current_staff_id()
        .and_then(|id| staff_org_id(&id))
        .unwrap_or_else(|| ORG_ID.to_string())
}

/// Whether a per-org approval toggle is on (stored "1"/"true").
pub fn approval_required(key: &str) -> bool {
    let conn = match pool().get() { Ok(c) => c, Err(_) => return false };
    conn.query_row("SELECT value FROM settings WHERE key=?1", [key], |r| r.get::<_, String>(0))
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true")).unwrap_or(false)
}

/// Persist a row to staff tables AND emit a sync event so it reaches the server.
fn sync_upsert(table: &str, row_id: &str, cols: Map<String, Value>) {
    let _ = sync::record_upsert(table, row_id, cols);
}

// ──────────────────────── Auth commands ────────────────────────

#[derive(Serialize)]
pub struct AuthStatus { pub has_accounts: bool, pub signed_in: bool }

fn admin_exists() -> bool {
    let conn = match pool().get() { Ok(c) => c, Err(_) => return false };
    conn.query_row(
        "SELECT COUNT(*) FROM staff_accounts s JOIN roles r ON r.id=s.role_id
         WHERE s.status='active' AND (r.permissions_json LIKE '%\"*\"%' OR r.permissions_json LIKE '%admin:manage%')",
        [], |r| r.get::<_, i64>(0),
    ).unwrap_or(0) > 0
}

#[tauri::command(async)]
pub fn employee_status() -> Result<AuthStatus, String> {
    // `has_accounts` drives login vs bootstrap: we only require login once an
    // admin exists. Invited non-admin staff must not block owner setup.
    let signed_in = current_staff_id().and_then(|id| load_me(&id)).is_some();
    Ok(AuthStatus { has_accounts: admin_exists(), signed_in })
}

#[tauri::command(async)]
pub fn employee_me() -> Result<Option<Me>, String> {
    Ok(current_staff_id().and_then(|id| load_me(&id)))
}

/// The platform superadmin's email (the owner). Mirrors the server; env-overridable
/// via CLIENTHUB_SUPERADMIN_EMAIL.
fn superadmin_email() -> String {
    std::env::var("CLIENTHUB_SUPERADMIN_EMAIL")
        .unwrap_or_else(|_| "jackjohnm7@gmail.com".to_string())
        .trim()
        .to_lowercase()
}

/// Whether the LOCALLY signed-in account is the platform owner/superadmin — decided from
/// the account you're actually signed in as on this device, not the separate netsync
/// server session (which can be a stale or different identity per device). This keeps the
/// Platform tab appearing for the owner consistently across their machines.
#[tauri::command(async)]
pub fn local_is_superadmin() -> Result<bool, String> {
    let email = current_staff_id()
        .and_then(|id| load_me(&id))
        .map(|m| m.email.trim().to_lowercase());
    Ok(email.map(|e| e == superadmin_email()).unwrap_or(false))
}

#[tauri::command(async)]
pub fn employee_logout() -> Result<(), String> {
    // R-400: a Logistics-only account signing out takes the server session with it, so the Logistics
    // screen cannot keep reaching the server as that person.
    if session_is_logistics_only() {
        crate::netsync::disconnect();
    }
    set_current_staff(None)
}

#[tauri::command(async)]
pub fn employee_bootstrap(display_name: String, email: String, password: String) -> Result<Me, String> {
    if display_name.trim().is_empty() || password.len() < 8 {
        return Err("Enter your name and an 8+ character password.".into());
    }
    let email = email.trim().to_lowercase();
    if email.is_empty() { return Err("Enter an email.".into()); }
    if admin_exists() { return Err("An owner account already exists. Sign in instead.".into()); }
    // Block duplicate emails (case-insensitive).
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        let dup: i64 = conn.query_row("SELECT COUNT(*) FROM staff_accounts WHERE lower(email)=?1", [&email], |r| r.get(0)).unwrap_or(0);
        if dup > 0 { return Err("That email is already in use. Sign in instead.".into()); }
    }
    let hash = bcrypt::hash(&password, bcrypt::DEFAULT_COST).map_err(|_| "Could not secure password")?;
    let id = format!("usr_{}", uuid::Uuid::new_v4().simple());
    let now = now_rfc3339();
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO staff_accounts (id,org_id,email,password_hash,display_name,role_id,status,created_at,updated_at,commission_pct,hide_pay_cuts)
             VALUES (?1,?2,?3,?4,?5,'role_admin','active',?6,?6,0,0)",
            rusqlite::params![id, ORG_ID, email, hash, display_name.trim(), now],
        ).map_err(|e| e.to_string())?;
    }
    let mut cols = Map::new();
    cols.insert("org_id".into(), json!(ORG_ID));
    cols.insert("email".into(), json!(email));
    cols.insert("password_hash".into(), json!(hash));
    cols.insert("display_name".into(), json!(display_name.trim()));
    cols.insert("role_id".into(), json!("role_admin"));
    cols.insert("status".into(), json!("active"));
    cols.insert("created_at".into(), json!(now));
    cols.insert("updated_at".into(), json!(now));
    sync_upsert("staff_accounts", &id, cols);
    set_current_staff(Some(&id))?;
    load_me(&id).ok_or_else(|| "Could not load account".into())
}

#[tauri::command(async)]
pub fn employee_login(email: String, password: String) -> Result<Me, String> {
    let email = email.trim().to_lowercase();
    let row: Option<(String, String, String)> = {
        let conn = pool().get().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, password_hash, status FROM staff_accounts WHERE lower(email)=?1",
            [&email], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).ok()
    };
    let (id, hash, status) = row.ok_or("Invalid email or password.")?;
    if status != "active" { return Err("This account is suspended.".into()); }
    let ok = bcrypt::verify(&password, &hash).unwrap_or(false);
    if !ok { return Err("Invalid email or password.".into()); }
    set_current_staff(Some(&id))?;
    load_me(&id).ok_or_else(|| "Could not load account".into())
}

/// Production server base URL for hosted auth + sync.
const SERVER_URL: &str = "https://ecliptr.app";

/// Unified sign-in for the SaaS world. Local-first so the existing/offline owner
/// always gets in instantly with no internet, and so a bad network never locks
/// anyone out: on a successful local login we just activate server-hub sync in
/// the background. Only when no local account matches do we authenticate against
/// the server and pull the org down — that's a website-created account signing in
/// on a fresh device. The server (not Syncthing) becomes the sync hub either way.
#[tauri::command]
pub async fn login(email: String, password: String) -> Result<Me, String> {
    // 1. Local-first: instant + offline-safe for accounts already on this device.
    //    An account is only local to the ACTIVE store, so a successful local login
    //    means this account already belongs here — safe to proceed + claim.
    if let Ok(me) = employee_login(email.clone(), password.clone()) {
        // R-560: a device already bound to the server for this account must not let an old local
        // password in once the real one was changed elsewhere. Ask the server first: only its 401
        // stops the sign-in; an answer that cannot be had (offline, slow, a 5xx) carries on as before.
        if crate::netsync::is_bound_to(&email) {
            if let crate::netsync::ServerPasswordCheck::Rejected =
                crate::netsync::check_password_with_server(SERVER_URL, &email, &password).await
            {
                let _ = set_current_staff(None);
                return Err("Your password was changed. Sign in with the new one.".into());
            }
        }
        // This account is local to the active store → it owns/shares this store.
        if let Some(org) = staff_org_id(&me.id) {
            crate::db::claim_active_store_org(&org);
        }
        let (e, p) = (email.clone(), password.clone());
        tauri::async_runtime::spawn(async move {
            if let Err(err) = crate::netsync::connect(SERVER_URL, &e, &p).await {
                tracing::warn!("netsync connect after local login: {}", err);
            }
        });
        return Ok(me);
    }

    // 2. No local match. Before pulling ANY data into the active store, probe the
    //    server to learn this account's org id. If it belongs to a DIFFERENT org
    //    than the one that owns the active store, we must NOT mix its data in —
    //    route it to its own per-account store and ask the app to restart there.
    let (_, identity) = match crate::netsync::probe_login(SERVER_URL, &email, &password).await {
        Ok(v) => v,
        Err(e) => {
            let msg = e.to_string();
            return if msg.contains("HTTP") {
                Err("Invalid email or password.".into())
            } else {
                Err("Couldn't reach the server, and no local account matches. Check your connection and try again.".into())
            };
        }
    };
    let org_id = identity.org_id.clone();

    if let Some(store_org) = crate::db::active_store_org() {
        if !org_id.is_empty() && org_id != store_org {
            // Different workspace than the one occupying this store → ask first. The
            // store pointer is written only once the user says yes
            // (`confirm_workspace_switch`), so Cancel leaves this device as it was.
            *PENDING_SWITCH_ORG.lock().unwrap_or_else(|e| e.into_inner()) = Some(org_id.clone());
            return Err(format!("__SWITCH_WORKSPACE__:{}", org_id));
        }
    }

    // 3. Same org as this store (or store unclaimed) → connect, pull the org down,
    //    claim the store, then complete the login locally. Crucially, we MATERIALIZE
    //    the account (staff row + its role) from the authoritative server login body
    //    FIRST, so login never depends on the async pull restoring the RBAC rows
    //    (which is exactly the "Could not load account" failure on a fresh install).
    //    The pull still runs to restore all business data; this just guarantees the
    //    identity is present regardless of pull timing.
    match crate::netsync::connect(SERVER_URL, &email, &password).await {
        Ok(returned) => {
            let claim_org = if returned.org_id.is_empty() { &org_id } else { &returned.org_id };
            crate::db::claim_active_store_org(claim_org);
            // Additive materialization — never clears anything (data-safety).
            materialize_account(&returned, &password);
            employee_login(email, password)
        }
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("HTTP") {
                Err("Invalid email or password.".into())
            } else {
                Err("Couldn't reach the server, and no local account matches. Check your connection and try again.".into())
            }
        }
    }
}

/// Write a server-authenticated account into the local store so `employee_login`
/// / `load_me` resolve immediately on a fresh install — independent of when (or
/// whether) the netsync pull restores the RBAC rows. Purely ADDITIVE and data-safe:
///
///   - `orgs` and `roles` use INSERT OR IGNORE (never overwrite an existing local
///     role's permissions or an org's name),
///   - `staff_accounts` upserts ONLY this account's identity columns (id keyed),
///     storing a fresh bcrypt hash of the just-verified password so future OFFLINE
///     logins work. No other row is touched; nothing is ever deleted.
///
/// The server login body doesn't carry the password hash (correctly), so we hash
/// the password the user just authenticated with.
fn materialize_account(ident: &crate::netsync::ServerIdentity, password: &str) {
    if ident.id.is_empty() || ident.email.is_empty() {
        return; // nothing authoritative to write; leave the store untouched
    }
    let conn = match pool().get() { Ok(c) => c, Err(_) => return };
    let now = now_rfc3339();

    // Org row (name unknown from the login body — use org_id as a placeholder;
    // the real org/company name arrives via pull / is read from the server).
    if !ident.org_id.is_empty() {
        let _ = conn.execute(
            "INSERT OR IGNORE INTO orgs (id,name,created_at) VALUES (?1,?2,?3)",
            rusqlite::params![ident.org_id, ident.org_id, now],
        );
    }

    // Role row so load_me's staff⋈roles JOIN resolves. INSERT OR IGNORE keeps any
    // existing local role (e.g. a seeded default) exactly as-is.
    if !ident.role_id.is_empty() {
        let perms = serde_json::to_string(&ident.permissions).unwrap_or_else(|_| "[]".into());
        let role_name = if ident.role_name.is_empty() { "Member" } else { &ident.role_name };
        let _ = conn.execute(
            "INSERT OR IGNORE INTO roles (id,org_id,name,permissions_json,is_system,created_at) VALUES (?1,?2,?3,?4,1,?5)",
            rusqlite::params![ident.role_id, ident.org_id, role_name, perms, now],
        );
    }

    // The account itself. Hash the just-verified password for offline sign-in.
    let hash = match bcrypt::hash(password, bcrypt::DEFAULT_COST) {
        Ok(h) => h,
        Err(_) => return,
    };
    let _ = conn.execute(
        "INSERT INTO staff_accounts (id,org_id,email,password_hash,display_name,role_id,status,created_at,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,'active',?7,?7)
         ON CONFLICT(id) DO UPDATE SET org_id=excluded.org_id, email=excluded.email,
             password_hash=excluded.password_hash, display_name=excluded.display_name,
             role_id=excluded.role_id, status='active', updated_at=excluded.updated_at",
        rusqlite::params![ident.id, ident.org_id, ident.email.to_lowercase(), hash, ident.display_name, ident.role_id, now],
    );
    // Optional profile fields (best-effort; columns exist on the desktop schema).
    let _ = conn.execute(
        "UPDATE staff_accounts SET avatar=?1, title=?2, phone=?3 WHERE id=?4",
        rusqlite::params![ident.avatar, ident.title, ident.phone, ident.id],
    );
}

/// R-560: store a fresh bcrypt hash of `password` on this device's account for `email`, so signing in
/// offline matches the password the server just accepted. Touches only that row's hash; the hash
/// is never replicated (PS-02), so this writes no sync event.
pub fn set_local_password(email: &str, password: &str) {
    let Ok(hash) = bcrypt::hash(password, bcrypt::DEFAULT_COST) else { return };
    let Ok(conn) = pool().get() else { return };
    let _ = conn.execute(
        "UPDATE staff_accounts SET password_hash=?1 WHERE lower(email)=lower(?2)",
        rusqlite::params![hash, email.trim()],
    );
}

/// Restart the app so it re-opens against the store the pointer now targets. Used
/// after `login` signals `__SWITCH_WORKSPACE__` (the pointer is already written):
/// the front-end confirms the workspace switch, then calls this. On next launch
/// `db::init` opens the per-account (possibly empty) store and the account signs
/// in there. No data is moved or deleted.
#[tauri::command]
pub fn switch_workspace_restart(app: tauri::AppHandle) {
    app.restart();
}

/// R-433: the sign-in that switched workspaces is carried across the restart, so the
/// account is not typed in twice. App-local encrypted store (outside every workspace
/// store, so it survives the switch), read once, and void after two minutes.
const K_SWITCH_LOGIN: &str = "pending_workspace_switch_login";
const SWITCH_LOGIN_TTL_SECS: i64 = 120;

/// The workspace the last `login` found these credentials belong to, held in memory
/// until the user answers the switch prompt. The org comes from the server probe,
/// never from the front-end.
static PENDING_SWITCH_ORG: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// The user said yes to switching: point this device at that workspace's store and
/// remember the sign-in for after the restart.
#[tauri::command(async)]
pub fn confirm_workspace_switch(email: String, password: String) -> Result<(), String> {
    let org_id = PENDING_SWITCH_ORG.lock().unwrap_or_else(|e| e.into_inner()).take()
        .ok_or("Sign in again to switch workspace.")?;
    crate::db::set_active_store_for_org(&org_id).map_err(|e| e.to_string())?;
    let v = json!({ "email": email, "password": password, "at": chrono::Utc::now().timestamp() });
    let _ = crate::secret_store::put(K_SWITCH_LOGIN, &v.to_string());
    Ok(())
}

/// Finish the sign-in remembered before the restart. None when there is nothing to
/// finish (the normal launch), so the sign-in screen shows as usual.
#[tauri::command]
pub async fn resume_switch_login() -> Result<Option<Me>, String> {
    let Some(raw) = crate::secret_store::get(K_SWITCH_LOGIN) else { return Ok(None) };
    let _ = crate::secret_store::remove(K_SWITCH_LOGIN);
    let v: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    if chrono::Utc::now().timestamp() - v["at"].as_i64().unwrap_or(0) > SWITCH_LOGIN_TTL_SECS {
        return Ok(None);
    }
    let email = v["email"].as_str().unwrap_or_default().to_string();
    let password = v["password"].as_str().unwrap_or_default().to_string();
    if email.is_empty() || password.is_empty() { return Ok(None); }
    login(email, password).await.map(Some)
}

/// Whether the active local store already belongs to a workspace, and which one.
/// Lets the UI reason about workspace switches. `store_org` is empty on a brand-new
/// store no account has claimed yet.
#[tauri::command(async)]
pub fn active_workspace() -> Value {
    json!({
        "store_org": crate::db::active_store_org().unwrap_or_default(),
    })
}

// ──────────────────────── Members and messages (R-707, R-709) ────────────────────────

/// R-707/R-709: Settings, Members, and the milestone confetti. The one door to the server's `/api/team/` routes, as
/// the signed-in account. Every member uses it, so it asks for no permission here; the server scopes each route to
/// the caller and the caller's org (`routes/team.rs` in clienthub-api). Messages live on the server only.
#[tauri::command]
pub async fn team_request(method: String, path: String, body: Option<Value>) -> Result<Value, String> {
    let m = method.trim().to_ascii_uppercase();
    if !matches!(m.as_str(), "GET" | "POST") || !path.starts_with("/api/team/") || path.contains("..") {
        return Err("That request is not allowed here.".into());
    }
    let (status, value) = crate::netsync::server_request(&m, &path, body).await.map_err(|e| {
        let s = e.to_string();
        if s.starts_with("Sign in") { s } else { "Could not reach the server. Check your connection and try again.".to_string() }
    })?;
    if !(200..300).contains(&status) {
        let said = value.get("error").and_then(|e| e.as_str()).map(|s| s.to_string());
        return Err(said.unwrap_or_else(|| match status {
            401 => "Sign in again to see your team.".to_string(),
            403 => "Your account does not have permission for that.".to_string(),
            _ => "The server could not do that. Try again in a moment.".to_string(),
        }));
    }
    Ok(value)
}

/// Server-hosted Ecliptr Companion proxy (`/api/agent/*` on clienthub-api). Scoped on the server to
/// the active login and workspace; zero model weights run on the client machine.
#[tauri::command]
pub async fn agent_request(method: String, path: String, body: Option<Value>) -> Result<Value, String> {
    let m = method.trim().to_ascii_uppercase();
    if !matches!(m.as_str(), "GET" | "POST") || !path.starts_with("/api/agent/") || path.contains("..") {
        return Err("That request is not allowed here.".into());
    }
    let (status, value) = crate::netsync::server_request(&m, &path, body).await.map_err(|e| {
        let s = e.to_string();
        if s.starts_with("Sign in") { s } else { "Could not reach the server. Check your connection and try again.".to_string() }
    })?;
    if !(200..300).contains(&status) {
        let said = value.get("error").and_then(|e| e.as_str()).map(|s| s.to_string());
        return Err(said.unwrap_or_else(|| match status {
            401 => "Sign in again to use Eclipse.".to_string(),
            403 => "Your account does not have permission for that.".to_string(),
            _ => "The server could not complete that right now.".to_string(),
        }));
    }
    Ok(value)
}

/// What the server said when it refused, or the plain sentence for the status.
fn team_refusal(status: u16, bytes: &[u8]) -> String {
    let said = serde_json::from_slice::<Value>(bytes).ok().and_then(|v| v.get("error").and_then(|e| e.as_str()).map(|s| s.to_string()));
    said.unwrap_or_else(|| match status {
        401 => "Sign in again to see your team.".to_string(),
        403 => "Your account does not have permission for that.".to_string(),
        413 => "That file is too big to send.".to_string(),
        _ => "The server could not do that. Try again in a moment.".to_string(),
    })
}

fn team_unreachable(e: anyhow::Error) -> String {
    let s = e.to_string();
    if s.starts_with("Sign in") { s } else { "Could not reach the server. Check your connection and try again.".to_string() }
}

/// An id as the server's URLs carry it.
fn team_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// R-744, release 2: send a picture or a video in a team message. The bytes arrive as the raw body of the call (so a
/// video is not turned into text on the way), the person, the words and the message it answers in its headers; the
/// words are base64, as the server takes them. The server reads what the file is from its bytes.
#[tauri::command]
pub async fn team_send_file(request: tauri::ipc::Request<'_>) -> Result<Value, String> {
    let head = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let (to, caption, reply, name) = (head("x-team-to"), head("x-team-caption"), head("x-team-reply"), head("x-team-name"));
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("That file could not be read.".into()) };
    if !team_id(&to) {
        return Err("That person is not on your team.".into());
    }
    let mut headers: Vec<(&str, String)> = Vec::new();
    if !caption.is_empty() {
        headers.push(("x-team-caption", caption));
    }
    // R-772: a document's name, base64 like the words; the server reads its kind from the name and the bytes together.
    if !name.is_empty() {
        headers.push(("x-team-name", name));
    }
    if team_id(&reply) {
        headers.push(("x-team-reply", reply));
    }
    let (status, out) = crate::netsync::server_bytes("POST", &format!("/api/team/files/{to}"), &headers, Some(bytes.clone())).await.map_err(team_unreachable)?;
    if !(200..300).contains(&status) {
        return Err(team_refusal(status, &out));
    }
    serde_json::from_slice(&out).map_err(|_| "The server could not do that. Try again in a moment.".to_string())
}

/// R-744, release 2: the bytes of a picture or video on a team message, which the server gives only to the two
/// people of that message.
#[tauri::command]
pub async fn team_file(id: String) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(team_file_bytes(&id).await?))
}

async fn team_file_bytes(id: &str) -> Result<Vec<u8>, String> {
    if !team_id(id) {
        return Err("That file could not be found.".into());
    }
    let (status, out) = crate::netsync::server_bytes("GET", &format!("/api/team/file/{id}"), &[], None).await.map_err(team_unreachable)?;
    if !(200..300).contains(&status) {
        return Err(team_refusal(status, &out));
    }
    Ok(out)
}

/// R-772: the documents a message carries besides pictures and videos. The server reads each again from its bytes.
const TEAM_DOC_EXTS: &[&str] = &["pdf", "xlsx", "xls", "docx", "doc", "csv", "txt", "zip"];
const TEAM_MEDIA_EXTS: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "mp4", "mov", "webm"];
/// The largest file a message carries: a 50 MB video.
const TEAM_DROP_MAX: u64 = 50 * 1024 * 1024;

fn team_ext(path: &std::path::Path) -> String {
    path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).unwrap_or_default()
}

/// R-772: the bytes of a file dropped on a conversation. A drop hands the page the file's path, not its bytes; this
/// reads them, only for the kinds a message can carry and only up to the largest one.
#[tauri::command]
pub async fn team_read_drop(path: String) -> Result<tauri::ipc::Response, String> {
    let p = std::path::PathBuf::from(&path);
    let ext = team_ext(&p);
    if !TEAM_DOC_EXTS.contains(&ext.as_str()) && !TEAM_MEDIA_EXTS.contains(&ext.as_str()) {
        return Err("Send a picture, a video, or a PDF, Excel, Word, CSV, text or zip file.".into());
    }
    let meta = std::fs::metadata(&p).map_err(|_| "That file could not be read.".to_string())?;
    if !meta.is_file() {
        return Err("Drop a file, not a folder.".into());
    }
    if meta.len() > TEAM_DROP_MAX {
        return Err("That file is too big to send.".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(&p))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "That file could not be read.".to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// R-772: open a document from a message in the computer's own app for it (Excel for a sheet, the PDF reader for a
/// PDF). It is written under the name it was sent with to a folder of its own in the temp folder, then opened.
#[tauri::command]
pub async fn team_open_file(id: String, name: String) -> Result<(), String> {
    let safe: String = name.chars().filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')).collect();
    let safe = safe.trim().trim_start_matches('.').to_string();
    if !TEAM_DOC_EXTS.contains(&team_ext(std::path::Path::new(&safe)).as_str()) {
        return Err("That file cannot be opened here. Use Save to computer.".into());
    }
    let bytes = team_file_bytes(&id).await?;
    let dir = std::env::temp_dir().join("Ecliptr messages").join(&id);
    std::fs::create_dir_all(&dir).map_err(|_| "That file could not be opened.".to_string())?;
    let path = dir.join(&safe);
    std::fs::write(&path, bytes).map_err(|_| "That file could not be opened.".to_string())?;
    #[cfg(target_os = "windows")]
    let cmd = "explorer";
    #[cfg(target_os = "macos")]
    let cmd = "open";
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let cmd = "xdg-open";
    std::process::Command::new(cmd).arg(&path).spawn().map(|_| ()).map_err(|_| "That file could not be opened.".to_string())
}

/// R-773: Save to computer. The picture, video or document of a message, from the server, written where the person
/// chose in the Save dialog.
#[tauri::command]
pub async fn team_save_file(id: String, dest: String) -> Result<(), String> {
    let bytes = team_file_bytes(&id).await?;
    std::fs::write(&dest, bytes).map_err(|_| "That file could not be saved there.".to_string())
}

// ──────────────────────── Team management (admin) ────────────────────────

/// `pickers` is for the screens that choose a person to pay or assign (rep pickers, payout
/// recipients): R-400 leaves Logistics-only accounts out of those. The Team screen leaves it off
/// and still lists them, or the owner could not suspend or re-role the person who books trucks.
#[tauri::command(async)]
pub fn list_staff(pickers: Option<bool>) -> Result<Vec<Value>, String> {
    require_admin()?;
    let leave_out_logistics = pickers.unwrap_or(false);
    let conn = pool().get().map_err(|e| e.to_string())?;
    let mut stmt = conn.prepare(
        "SELECT s.id, s.email, s.display_name, s.role_id, r.name, s.status, s.commission_pct, s.hide_pay_cuts,
                COALESCE(s.avatar,''), COALESCE(s.title,''), COALESCE(s.phone,''), s.created_at, COALESCE(s.pay_type,'profit_pct'),
                COALESCE(r.permissions_json,'[]')
         FROM staff_accounts s LEFT JOIN roles r ON r.id=s.role_id WHERE s.org_id=?1 ORDER BY s.created_at",
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([ORG_ID], |r| {
        let perms: Vec<String> = serde_json::from_str(&r.get::<_,String>(13)?).unwrap_or_default();
        Ok((is_logistics_only(&perms), json!({
        "id": r.get::<_,String>(0)?, "email": r.get::<_,String>(1)?, "display_name": r.get::<_,String>(2)?,
        "role_id": r.get::<_,String>(3)?, "role_name": r.get::<_,Option<String>>(4)?, "status": r.get::<_,String>(5)?,
        "commission_pct": r.get::<_,f64>(6)?, "hide_pay_cuts": r.get::<_,i64>(7)? != 0,
        "avatar": r.get::<_,String>(8)?, "title": r.get::<_,String>(9)?,
        "phone": r.get::<_,String>(10)?, "created_at": r.get::<_,Option<String>>(11)?,
        "pay_type": r.get::<_,String>(12)?,
    })))}).map_err(|e| e.to_string())?;
    Ok(rows.filter_map(|r| r.ok()).filter(|(logistics, _)| !(leave_out_logistics && *logistics)).map(|(_, v)| v).collect())
}

#[tauri::command(async)]
pub fn update_staff(id: String, role_id: Option<String>, status: Option<String>, commission_pct: Option<f64>, hide_pay_cuts: Option<bool>, pay_type: Option<String>) -> Result<(), String> {
    require_admin()?;
    let now = now_rfc3339();
    let mut cols = Map::new();
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        if let Some(v) = &role_id {
            // Don't let the org demote its only admin into lockout.
            if user_grants_admin(&conn, &id) && !role_grants_admin(&conn, v) && other_active_admins(&conn, &id) == 0 {
                return Err("Can't demote the last admin. Make someone else an admin first.".into());
            }
            conn.execute("UPDATE staff_accounts SET role_id=?1, updated_at=?2 WHERE id=?3", rusqlite::params![v, now, id]).map_err(|e| e.to_string())?; cols.insert("role_id".into(), json!(v));
        }
        if let Some(v) = &status {
            // Suspending the last active admin would lock the org out.
            if v == "suspended" && user_grants_admin(&conn, &id) && other_active_admins(&conn, &id) == 0 {
                return Err("Can't suspend the last admin. Make someone else an admin first.".into());
            }
            conn.execute("UPDATE staff_accounts SET status=?1, updated_at=?2 WHERE id=?3", rusqlite::params![v, now, id]).map_err(|e| e.to_string())?; cols.insert("status".into(), json!(v));
        }
        if let Some(v) = commission_pct { conn.execute("UPDATE staff_accounts SET commission_pct=?1, updated_at=?2 WHERE id=?3", rusqlite::params![v, now, id]).map_err(|e| e.to_string())?; cols.insert("commission_pct".into(), json!(v)); }
        if let Some(v) = hide_pay_cuts { conn.execute("UPDATE staff_accounts SET hide_pay_cuts=?1, updated_at=?2 WHERE id=?3", rusqlite::params![v as i64, now, id]).map_err(|e| e.to_string())?; cols.insert("hide_pay_cuts".into(), json!(v as i64)); }
        if let Some(v) = &pay_type { let v = match v.as_str() { "gross_pct" | "fixed" => v.as_str(), _ => "profit_pct" }; conn.execute("UPDATE staff_accounts SET pay_type=?1, updated_at=?2 WHERE id=?3", rusqlite::params![v, now, id]).map_err(|e| e.to_string())?; cols.insert("pay_type".into(), json!(v)); }
    }
    if !cols.is_empty() { cols.insert("updated_at".into(), json!(now)); sync_upsert("staff_accounts", &id, cols); }
    Ok(())
}

/// Admin: permanently remove a team member. Can't delete yourself or the last
/// admin. Unassigns them from deals and syncs the deletion to web + other devices.
#[tauri::command(async)]
pub fn delete_staff(id: String) -> Result<(), String> {
    require_admin()?;
    if current_staff_id().as_deref() == Some(id.as_str()) {
        return Err("You can't delete your own account.".into());
    }
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        let exists: i64 = conn.query_row("SELECT COUNT(*) FROM staff_accounts WHERE id=?1", [&id], |r| r.get(0)).unwrap_or(0);
        if exists == 0 { return Err("User not found.".into()); }
        // Don't let the org delete its last admin and lock itself out.
        if user_grants_admin(&conn, &id) && other_active_admins(&conn, &id) == 0 {
            return Err("Can't remove the last admin.".into());
        }
        conn.execute("DELETE FROM deal_reps WHERE lead_rep_id=?1", [&id]).ok();
        conn.execute("DELETE FROM staff_accounts WHERE id=?1", [&id]).map_err(|e| e.to_string())?;
    }
    let _ = sync::record_delete("staff_accounts", &id);
    Ok(())
}

#[tauri::command(async)]
pub fn list_roles() -> Result<Value, String> {
    require_admin()?;
    let conn = pool().get().map_err(|e| e.to_string())?;
    let mut stmt = conn.prepare("SELECT id, name, permissions_json, is_system FROM roles WHERE org_id=?1 ORDER BY is_system DESC, name").map_err(|e| e.to_string())?;
    let roles: Vec<Value> = stmt.query_map([ORG_ID], |r| {
        let perms: Vec<String> = serde_json::from_str(&r.get::<_,String>(2)?).unwrap_or_default();
        Ok(json!({"id": r.get::<_,String>(0)?, "name": r.get::<_,String>(1)?, "permissions": perms, "is_system": r.get::<_,i64>(3)? != 0}))
    }).map_err(|e| e.to_string())?.filter_map(|r| r.ok()).collect();
    Ok(json!({"roles": roles, "modules": MODULES}))
}

/// Granular per-role visibility flags that don't fit the module×action grid:
/// see exact client spend, see suppliers, see deal-flow dollar figures.
pub const EXTRA_PERMS: [&str; 5] = [
    "clients:view_revenue", "suppliers:view", "deal_flow:view_numbers",
    // R-400: pickup and delivery names and addresses on the Logistics screen.
    "logistics:view_names", "logistics:view_addresses",
];

/// R-400: a session that reaches the Logistics screen and nothing else. It holds at least one
/// `logistics:` permission, no `*` and no `admin:manage`, and every entry either starts with
/// `logistics:` or is one of the three older switches (`clients:view_revenue`, `suppliers:view`,
/// `deal_flow:view_numbers`), which a role editor can add to any role and which open no screen.
/// The same rule as clienthub-api `employees::is_logistics_only`.
pub fn is_logistics_only(perms: &[String]) -> bool {
    const OLDER_SWITCHES: [&str; 3] = ["clients:view_revenue", "suppliers:view", "deal_flow:view_numbers"];
    perms.iter().any(|p| p.starts_with("logistics:"))
        && perms.iter().all(|p| p.starts_with("logistics:") || OLDER_SWITCHES.contains(&p.as_str()))
}

/// R-400: whether the account signed in on this device is a Logistics-only one. Such a device
/// never pulls or pushes the workspace: it shows the Logistics screen, read over the server.
pub fn session_is_logistics_only() -> bool {
    current_staff_id()
        .and_then(|id| load_me(&id))
        .map(|m| is_logistics_only(&m.permissions))
        .unwrap_or(false)
}

fn is_valid_perm(p: &str) -> bool {
    if p == "admin:manage" { return true; }
    if EXTRA_PERMS.contains(&p) { return true; }
    match p.split_once(':') { Some((m, a)) => MODULES.contains(&m) && ["view","edit","export"].contains(&a), None => false }
}

#[tauri::command(async)]
pub fn create_role(name: String) -> Result<Value, String> {
    require_admin()?;
    let name = name.trim();
    if name.is_empty() { return Err("Role name required".into()); }
    let id = format!("role_{}", uuid::Uuid::new_v4().simple());
    let now = now_rfc3339();
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        conn.execute("INSERT INTO roles (id,org_id,name,permissions_json,is_system,created_at) VALUES (?1,?2,?3,'[]',0,?4)",
            rusqlite::params![id, ORG_ID, name, now]).map_err(|e| e.to_string())?;
    }
    let mut cols = Map::new();
    cols.insert("org_id".into(), json!(ORG_ID));
    cols.insert("name".into(), json!(name));
    cols.insert("permissions_json".into(), json!("[]"));
    cols.insert("is_system".into(), json!(0));
    cols.insert("created_at".into(), json!(now));
    sync_upsert("roles", &id, cols);
    Ok(json!({"id": id, "name": name, "permissions": [], "is_system": false}))
}

#[tauri::command]
pub async fn update_role(id: String, permissions: Vec<String>) -> Result<(), String> {
    let clean = update_role_local(&id, permissions)?;
    // R-400: roles are not in the server's PUSHABLE list, so a role edit made only here can miss
    // the server that enforces what the phone and the website may see (the two Logistics name and
    // address switches, above all). Tell it directly, as the admin, best effort: the local write
    // above already stands, and the server catches up on the next edit if this device is offline.
    // This editor renders every extra permission, so the whole list is the truth (`extras_managed`).
    if crate::netsync::config().is_some() && !session_is_logistics_only() {
        let body = json!({ "permissions": clean, "extras_managed": true });
        match crate::netsync::server_request("PATCH", &format!("/api/admin/roles/{id}"), Some(body)).await {
            Ok((status, _)) if (200..300).contains(&status) => {}
            Ok((status, v)) => tracing::warn!("update_role: the server answered {} for role {}: {}", status, id, v),
            Err(e) => tracing::warn!("update_role: could not reach the server for role {}: {}", id, e),
        }
    }
    Ok(())
}

/// The local half of `update_role`: check the caller, drop anything that is not a permission,
/// write the role and queue its sync event. Returns the list that was stored.
fn update_role_local(id: &str, permissions: Vec<String>) -> Result<Vec<String>, String> {
    require_admin()?;
    if id == "role_admin" { return Err("The Admin role always has full access.".into()); }
    let clean: Vec<String> = permissions.into_iter().filter(|p| is_valid_perm(p)).collect();
    let json_str = serde_json::to_string(&clean).unwrap_or_else(|_| "[]".into());
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        conn.execute("UPDATE roles SET permissions_json=?1 WHERE id=?2", rusqlite::params![json_str, id]).map_err(|e| e.to_string())?;
    }
    let mut cols = Map::new();
    cols.insert("permissions_json".into(), json!(json_str));
    sync_upsert("roles", id, cols);
    Ok(clean)
}

#[tauri::command(async)]
pub fn list_invites() -> Result<Vec<Value>, String> {
    require_admin()?;
    let conn = pool().get().map_err(|e| e.to_string())?;
    let mut stmt = conn.prepare(
        "SELECT i.token, i.role_id, r.name, i.email, i.expires_at, i.used_at, i.created_at
         FROM invites i LEFT JOIN roles r ON r.id=i.role_id ORDER BY i.created_at DESC",
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |r| Ok(json!({
        "token": r.get::<_,String>(0)?, "role_id": r.get::<_,String>(1)?, "role_name": r.get::<_,Option<String>>(2)?,
        "email": r.get::<_,Option<String>>(3)?, "expires_at": r.get::<_,String>(4)?,
        "used_at": r.get::<_,Option<String>>(5)?, "created_at": r.get::<_,String>(6)?,
    }))).map_err(|e| e.to_string())?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

/// The invite link is checked on the SERVER (`/staff?invite=…`), but the row is written
/// here and only travels on the next sync pass — so a link opened straight away answered
/// "invalid invite" (R-282: 33 seconds on 2026-09-14). Push now, and say whether it
/// landed, so the screen can tell the owner the link is live rather than assume it.
async fn push_invite_now() -> bool {
    crate::netsync::config().is_some() && crate::netsync::push_pending().await.is_ok()
}

#[tauri::command]
pub async fn create_invite(role_id: String, email: Option<String>, expires_days: Option<i64>) -> Result<Value, String> {
    let mut out = create_invite_local(role_id, email, expires_days)?;
    out["live"] = json!(push_invite_now().await);
    Ok(out)
}

fn create_invite_local(role_id: String, email: Option<String>, expires_days: Option<i64>) -> Result<Value, String> {
    let admin = require_admin()?;
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        let exists: i64 = conn.query_row("SELECT COUNT(*) FROM roles WHERE id=?1", [&role_id], |r| r.get(0)).unwrap_or(0);
        if exists == 0 { return Err("Unknown role".into()); }
    }
    let token = uuid::Uuid::new_v4().simple().to_string();
    let days = expires_days.unwrap_or(7).clamp(1, 90);
    let expires = (chrono::Utc::now() + chrono::Duration::days(days)).to_rfc3339();
    let now = now_rfc3339();
    let email_l = email.map(|e| e.trim().to_lowercase()).filter(|e| !e.is_empty());
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO invites (token,org_id,role_id,email,created_by,expires_at,used_at,created_at) VALUES (?1,?2,?3,?4,?5,?6,NULL,?7)",
            rusqlite::params![token, ORG_ID, role_id, email_l, admin.id, expires, now],
        ).map_err(|e| e.to_string())?;
    }
    let mut cols = Map::new();
    cols.insert("org_id".into(), json!(ORG_ID));
    cols.insert("role_id".into(), json!(role_id));
    cols.insert("email".into(), json!(email_l));
    cols.insert("created_by".into(), json!(admin.id));
    cols.insert("expires_at".into(), json!(expires));
    cols.insert("created_at".into(), json!(now));
    sync_upsert("invites", &token, cols);
    Ok(json!({"token": token, "signup_path": format!("/staff?invite={token}"), "expires_at": expires}))
}

#[tauri::command(async)]
pub fn revoke_invite(token: String) -> Result<(), String> {
    require_admin()?;
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        // Allow deleting any invite (used/expired/active), not just unused.
        conn.execute("DELETE FROM invites WHERE token=?1", [&token]).map_err(|e| e.to_string())?;
    }
    let _ = sync::record_delete("invites", &token);
    Ok(())
}

#[tauri::command]
pub async fn reopen_invite(token: String) -> Result<Value, String> {
    let mut out = reopen_invite_local(token)?;
    out["live"] = json!(push_invite_now().await);
    Ok(out)
}

fn reopen_invite_local(token: String) -> Result<Value, String> {
    require_admin()?;
    let new_exp = (chrono::Utc::now() + chrono::Duration::days(14)).to_rfc3339();
    {
        let conn = pool().get().map_err(|e| e.to_string())?;
        let n = conn.execute(
            "UPDATE invites SET used_at=NULL, expires_at=?1 WHERE token=?2",
            rusqlite::params![new_exp, token],
        ).map_err(|e| e.to_string())?;
        if n == 0 { return Err("Invite not found".into()); }
    }
    // Sync the reopened state (cleared used_at + new expiry) to peers.
    let mut cols = Map::new();
    cols.insert("expires_at".into(), json!(new_exp));
    cols.insert("used_at".into(), Value::Null);
    sync_upsert("invites", &token, cols);
    Ok(json!({"token": token, "expires_at": new_exp}))
}

// R-400: the Logistics role. The rules here are the twins of clienthub-api employees.rs.
#[cfg(test)]
mod r400_role_tests {
    use super::*;

    fn s(list: &[&str]) -> Vec<String> { list.iter().map(|p| p.to_string()).collect() }

    #[test]
    fn a_logistics_only_session_holds_logistics_permissions_and_nothing_else() {
        assert!(is_logistics_only(&s(&["logistics:view", "logistics:edit", "logistics:view_names", "logistics:view_addresses"])));
        assert!(is_logistics_only(&s(&["logistics:view"])));
        assert!(!is_logistics_only(&[]), "no permissions at all is not a logistics session");
        assert!(!is_logistics_only(&s(&["*"])));
        assert!(!is_logistics_only(&s(&["admin:manage"])));
        assert!(!is_logistics_only(&s(&["logistics:view", "admin:manage"])));
        assert!(!is_logistics_only(&s(&["logistics:view", "deal_flow:view"])));
        assert!(!is_logistics_only(&s(&["logistics:view", "*"])));
        assert!(!is_logistics_only(&s(&["financials:view"])), "the accountant is not one");
        // The three older switches a role editor can add to any role do not end the lockdown.
        assert!(is_logistics_only(&s(&["logistics:view", "logistics:edit", "deal_flow:view_numbers"])));
        assert!(is_logistics_only(&s(&["logistics:view", "suppliers:view", "clients:view_revenue", "deal_flow:view_numbers"])));
        assert!(!is_logistics_only(&s(&["deal_flow:view_numbers"])), "a switch alone is not a logistics role");
        assert!(!is_logistics_only(&s(&["logistics:view", "deal_flow:view_numbers", "*"])));
        assert!(!is_logistics_only(&s(&["logistics:view", "deal_flow:view_numbers", "admin:manage"])));
        assert!(!is_logistics_only(&s(&["logistics:view", "deal_flow:view_numbers", "deal_flow:view"])));
    }

    #[test]
    fn the_new_permissions_are_valid_and_nothing_near_them_is() {
        for p in ["logistics:view", "logistics:edit", "logistics:export", "logistics:view_names", "logistics:view_addresses",
                  "clients:view_revenue", "suppliers:view", "deal_flow:view_numbers"] {
            assert!(is_valid_perm(p), "{p} must survive a role save");
        }
        for p in ["logistics:delete", "logistics:view_costs", "logistics", "logistic:view", "logistics:", ":view", ""] {
            assert!(!is_valid_perm(p), "{p} must be dropped");
        }
        assert_eq!(EXTRA_PERMS.len(), 5);
        assert_eq!(MODULES.len(), 11);
        assert!(MODULES.contains(&"logistics"));
    }

    #[test]
    fn the_built_in_logistics_role_is_seeded_with_exactly_its_four_permissions() {
        let roles = seed_roles();
        let (id, name, perms) = roles.iter().find(|(id, _, _)| *id == "role_logistics").expect("role_logistics is seeded");
        assert_eq!((*id, *name), ("role_logistics", "Logistics"));
        assert_eq!(perms, &s(&["logistics:view", "logistics:edit", "logistics:view_names", "logistics:view_addresses"]));
        assert!(is_logistics_only(perms));
        assert!(perms.iter().all(|p| is_valid_perm(p)));
        // The other system roles are as they were, and the module joins Manager and Viewer.
        assert_eq!(roles.len(), 7);
        let manager = &roles.iter().find(|(id, _, _)| *id == "role_manager").unwrap().2;
        assert!(manager.contains(&"logistics:view".to_string()) && manager.contains(&"logistics:edit".to_string()));
        assert!(!manager.iter().any(|p| p.starts_with("logistics:view_")), "the two switches are not module actions");
        let accountant = &roles.iter().find(|(id, _, _)| *id == "role_accountant").unwrap().2;
        assert!(!accountant.iter().any(|p| p.starts_with("logistics:")));
    }
}
