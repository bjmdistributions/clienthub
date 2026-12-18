//! Database initialization with versioned migrations.
//!
//! Uses WAL mode for better concurrent read performance.
//! Migrations are append-only; never edit existing ones.

use anyhow::{Context, Result};
use r2d2::Pool;
use r2d2_sqlite::SqliteConnectionManager;
use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::{App, Manager};

pub type DbPool = Pool<SqliteConnectionManager>;
static POOL: OnceLock<DbPool> = OnceLock::new();
static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// R-701: how many connections the pool may open. It was 8. A command holds one connection and helpers inside it
/// (`account_alias_map`, `read_setting`, the sync bookkeeping) take a second while it is held, so eight commands
/// running at once each held one and waited on each other for r2d2's whole 30 seconds; every other command,
/// those on the window's own thread included, waited behind them, and the app stood still. One sync makes the
/// Financials screen send about 28 commands at once. Commands run on the async workers (one per processor
/// core), so far fewer than 64 hold a connection at a time and the last one is never taken. Only 4 are kept open
/// while idle; the rest open when asked for. Do not lower this without removing the nested checkouts first.
pub const POOL_SIZE: u32 = 64;

pub fn pool() -> &'static DbPool {
    POOL.get().expect("DB pool not initialized")
}

/// The pool only if it has been initialized. For paths that must degrade rather than
/// abort: rendering an invoice PDF should not panic because an optional settings lookup
/// had no database (R-162 clause lookup). Also what lets the PDF renderer be exercised
/// in a unit test, where no pool exists.
pub fn pool_opt() -> Option<&'static DbPool> {
    POOL.get()
}

/// A throwaway store for tests that need the real schema and sync bookkeeping (R-279's
/// email-then-BOL test). A fresh directory per test process; initialised once.
///
/// Returns a guard that runs the tests using the store one at a time; hold it for the whole
/// test (`let _db = init_test_store();`). They share one pool of 8, and a write holds its
/// connection while the sync bookkeeping checks out more, so eight such tests in parallel
/// each held one and waited out r2d2's 30 s for another ("timed out waiting for connection").
#[cfg(test)]
#[must_use = "hold the guard for the whole test: `let _db = init_test_store();`"]
pub fn init_test_store() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    // A test that panicked while holding it poisons it; the next test still runs.
    let guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("ecliptr-test-{}-{}", std::process::id(), stamp));
        std::fs::create_dir_all(&dir).expect("test dir");
        let manager = SqliteConnectionManager::file(dir.join("clienthub.db"))
            .with_init(|c| c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;"));
        let pool = Pool::builder().max_size(POOL_SIZE).min_idle(Some(4)).build(manager).expect("test pool");
        {
            let conn = pool.get().expect("test conn");
            run_migrations(&conn).expect("migrations");
            seed_defaults(&conn).expect("seed");
        }
        POOL.set(pool).ok();
        APP_ROOT_DIR.set(dir.clone()).ok();
        APP_DATA_DIR.set(dir.clone()).ok();
        crate::sync::init(dir.join("sync")).expect("sync init");
        crate::netsync::ensure_tables().expect("netsync tables");
    });
    guard
}

pub fn app_data_dir() -> &'static PathBuf {
    APP_DATA_DIR.get().expect("app data dir not initialized")
}

/// Name of the pointer file (in the app-data ROOT) that records which per-account
/// store is active. Absent → the main account, whose store is the root itself
/// (the existing `clienthub.db` + `sync/`), byte-for-byte unchanged.
const ACTIVE_STORE_FILE: &str = "active_store";

/// Resolve the ACTIVE data-store directory under the app-data root.
///
/// Per-account isolation: each signed-in account gets its own store directory so
/// its local SQLite + sync folder never mix with another account's. The MAIN
/// account keeps the root directory itself (existing data untouched). A different
/// account is stored under `accounts/<key>/`.
///
/// The active store is chosen by the `active_store` pointer file in the root:
///   - missing / empty            → the root (main account) — the default for
///                                   every existing install, so nothing moves.
///   - a relative dir name (key)  → `<root>/accounts/<key>/` (a fresh account).
///
/// The pointer lives OUTSIDE any DB (a plain file) precisely because "which
/// account is active" cannot be read from a DB we haven't opened yet.
fn resolve_store_dir(root: &std::path::Path) -> PathBuf {
    let pointer = root.join(ACTIVE_STORE_FILE);
    let key = std::fs::read_to_string(&pointer)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    match key {
        // Main account (or any install predating per-account stores): the root.
        None => root.to_path_buf(),
        // A specific account: an isolated subdirectory. `sanitize_store_key`
        // guarantees the key can't escape `accounts/`.
        Some(k) => root.join("accounts").join(sanitize_store_key(&k)),
    }
}

/// Keep a store key filesystem-safe and confined to a single path component (no
/// separators / traversal). Used when routing an account to `accounts/<key>/`.
pub fn sanitize_store_key(key: &str) -> String {
    let cleaned: String = key
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() { "default".to_string() } else { trimmed.to_string() }
}

/// Marker file (inside a store dir) recording which org owns that store. Written
/// the first time an org occupies a store; used to decide whether a signing-in
/// account belongs here or needs its own store.
const STORE_ORG_FILE: &str = "store_org";

/// The app-data ROOT (parent of all per-account stores). Distinct from
/// `app_data_dir()`, which returns the ACTIVE store dir (root or a subdir).
static APP_ROOT_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn app_root_dir() -> &'static PathBuf {
    APP_ROOT_DIR.get().expect("app root dir not initialized")
}

/// The org id that owns the ACTIVE store, if recorded yet (None on a brand-new
/// empty store that no account has claimed).
pub fn active_store_org() -> Option<String> {
    std::fs::read_to_string(app_data_dir().join(STORE_ORG_FILE))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Record which org owns the ACTIVE store (idempotent; only writes if unset). Call
/// once an account is confirmed to belong to this store so future logins can tell
/// whether they match.
pub fn claim_active_store_org(org_id: &str) {
    if org_id.trim().is_empty() { return; }
    let marker = app_data_dir().join(STORE_ORG_FILE);
    if !marker.exists() {
        let _ = std::fs::write(&marker, org_id.trim());
    }
}

/// Point the app at the store for `org_id` (relative to the root) and return the
/// store key written to the pointer. Empty pointer (root) is used for the org that
/// already owns the root store; otherwise `accounts/<org_id>/`. Does NOT move data
/// and does NOT restart — the caller restarts so `init` re-runs cleanly.
pub fn set_active_store_for_org(org_id: &str) -> Result<()> {
    let root = app_root_dir();
    let pointer = root.join(ACTIVE_STORE_FILE);
    // If the root store is unclaimed or already owned by this org, use the root.
    let root_org = std::fs::read_to_string(root.join(STORE_ORG_FILE))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let use_root = match &root_org {
        None => true,                       // root not yet claimed → this org takes it
        Some(o) => o == org_id.trim(),      // root already this org → stay
    };
    if use_root {
        // Empty/absent pointer means "root store".
        let _ = std::fs::remove_file(&pointer);
    } else {
        let key = sanitize_store_key(org_id);
        std::fs::write(&pointer, &key).context("write active_store pointer")?;
    }
    Ok(())
}

pub fn init(app: &App) -> Result<()> {
    let root = app.path().app_data_dir().context("app_data_dir")?;
    std::fs::create_dir_all(&root)?;
    APP_ROOT_DIR.set(root.clone()).ok();
    // The active store may be the root (main account) or a per-account subdir.
    let dir = resolve_store_dir(&root);
    std::fs::create_dir_all(&dir)?;
    let db_path = dir.join("clienthub.db");

    // Pending restore: if a restore was staged, swap it in before opening the DB
    let pending = dir.join("clienthub.db.pending_restore");
    if pending.exists() {
        if std::fs::copy(&pending, &db_path).is_ok() {
            tracing::info!("restored database from pending restore file");
        } else {
            tracing::warn!("pending restore file corrupted, keeping existing database");
        }
        let _ = std::fs::remove_file(&pending);
    }

    APP_DATA_DIR.set(dir.clone()).ok();

    let manager = SqliteConnectionManager::file(&db_path).with_init(|c| {
        c.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA foreign_keys=ON;
             PRAGMA synchronous=NORMAL;
             PRAGMA temp_store=MEMORY;",
        )
    });
    let pool = Pool::builder()
        .max_size(POOL_SIZE)
        .min_idle(Some(4))
        .build(manager)
        .context("build pool")?;

    {
        let conn = pool.get()?;
        run_migrations(&conn)?;
        seed_defaults(&conn)?;

        // Claim the ROOT store for the main workspace on existing installs. If this
        // is the root store, has no owner marker yet, but already holds real data
        // (accounts or clients), it's the pre-existing main account's store — stamp
        // it `org_default` so a DIFFERENT account signing in later is routed to its
        // own store instead of mixing into this one. A genuinely fresh install has
        // no such rows, stays unclaimed, and is claimed by whoever first signs in.
        if dir == root && !dir.join(STORE_ORG_FILE).exists() {
            let has_data: bool = conn
                .query_row(
                    "SELECT (SELECT COUNT(*) FROM staff_accounts) + (SELECT COUNT(*) FROM clients)",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(0)
                > 0;
            if has_data {
                let _ = std::fs::write(dir.join(STORE_ORG_FILE), "org_default");
                tracing::info!("claimed root data store for org_default (existing install)");
            }
        }
    }

    POOL.set(pool).ok();
    Ok(())
}

fn run_migrations(conn: &rusqlite::Connection) -> Result<()> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
         )",
        [],
    )?;

    let current: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    for (version, sql) in MIGRATIONS.iter() {
        if (*version as i64) > current {
            tracing::info!("running migration {}", version);
            // Run each statement individually so a benign, already-applied change
            // (e.g. a column that exists from a different build lineage) doesn't
            // abort the whole migration — and, via the old code path, the app.
            //
            // The split is naive. A ';' anywhere in a migration body — including
            // inside a `--` comment or a quoted literal — starts a new fragment,
            // and the leftover text is not valid SQL, which is not a benign error.
            // Migration 21 carried one from v0.15.14 to v0.15.143 and no fresh
            // database could get past it. Never put a ';' in a migration comment.
            for stmt in sql.split(';') {
                let trimmed = stmt.trim();
                if trimmed.is_empty() { continue; }
                if let Err(e) = conn.execute_batch(trimmed) {
                    if is_benign_migration_error(&e) {
                        tracing::warn!("migration {}: skipping benign error: {}", version, e);
                        continue;
                    }
                    return Err(e).with_context(|| format!("migration {}", version));
                }
            }
            conn.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                rusqlite::params![*version as i64, chrono::Utc::now().to_rfc3339()],
            )?;
        }
    }
    Ok(())
}

/// True for migration errors that mean "this change is already present" — safe
/// to skip so a machine with a slightly different schema history still launches.
fn is_benign_migration_error(e: &rusqlite::Error) -> bool {
    let m = e.to_string().to_lowercase();
    m.contains("duplicate column name")
        || m.contains("already exists")
        || m.contains("duplicate column")
        || m.contains("no such table")
}

fn seed_defaults(conn: &rusqlite::Connection) -> Result<()> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM categories", [], |r| r.get(0),
    ).unwrap_or(0);
    if count == 0 {
        let defaults = [
            "Electronics", "Clothing", "General Merchandise", "Toys",
            "Shoes", "Candy/Food/Drinks", "Beauty/Cosmetics", "EVERYTHING",
        ];
        for (i, label) in defaults.iter().enumerate() {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO categories (id, label, sort_order) VALUES (?1, ?2, ?3)",
                rusqlite::params![id, label, i as i64],
            )?;
        }
        tracing::info!("seeded {} default categories", defaults.len());
    }
    Ok(())
}

const MIGRATIONS: &[(u32, &str)] = &[
    (
        1,
        r#"
        CREATE TABLE IF NOT EXISTS clients (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT,
            phone TEXT,
            company TEXT,
            notes TEXT,
            billing_status TEXT DEFAULT 'active',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS interactions (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            subject TEXT,
            body TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS invoices (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL,
            number TEXT UNIQUE NOT NULL,
            issue_date TEXT NOT NULL,
            due_date TEXT NOT NULL,
            line_items_json TEXT NOT NULL,
            subtotal REAL NOT NULL,
            tax REAL DEFAULT 0,
            total REAL NOT NULL,
            status TEXT DEFAULT 'draft',
            pdf_path TEXT,
            sent_at TEXT,
            paid_at TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (client_id) REFERENCES clients(id)
        );

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_interactions_client ON interactions(client_id);
        CREATE INDEX IF NOT EXISTS idx_invoices_client ON invoices(client_id);
        CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);
        CREATE INDEX IF NOT EXISTS idx_clients_email ON clients(LOWER(email));
        "#,
    ),
    (
        2,
        r#"
        -- Add email_drafts table for AI-generated replies awaiting human review.
        CREATE TABLE IF NOT EXISTS email_drafts (
            id TEXT PRIMARY KEY,
            client_id TEXT,
            in_reply_to_message_id TEXT,
            to_addr TEXT NOT NULL,
            subject TEXT NOT NULL,
            body TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending', -- pending|sent|discarded
            created_at TEXT NOT NULL,
            sent_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_drafts_status ON email_drafts(status);
        "#,
    ),
    (
        3,
        r#"
        -- Add metadata JSON column for extended client fields (lead form, buy categories, etc.)
        ALTER TABLE clients ADD COLUMN metadata TEXT DEFAULT '{}';
        "#,
    ),
    (
        4,
        r#"
        -- Payment methods shown on invoice footers. Synced across devices.
        CREATE TABLE IF NOT EXISTS payment_methods (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            label TEXT NOT NULL,
            details TEXT NOT NULL DEFAULT '',
            active INTEGER NOT NULL DEFAULT 1,
            sort_order INTEGER NOT NULL DEFAULT 0
        );
        "#,
    ),
    (
        5,
        r#"
        -- Add notes column to invoices for shipping notes, terms, etc.
        ALTER TABLE invoices ADD COLUMN notes TEXT DEFAULT '';
        "#,
    ),
    (
        6,
        r#"
        -- Device-local state that must never sync (IMAP cursor, node ID, etc.)
        CREATE TABLE IF NOT EXISTS device_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        "#,
    ),
    (
        7,
        r#"
        -- Client pipeline: prospect, hot_lead, warm, active_customer, inactive
        ALTER TABLE clients ADD COLUMN lead_status TEXT NOT NULL DEFAULT 'prospect';
        "#,
    ),
    (
        8,
        r#"
        -- Payment details when marking an invoice as paid
        ALTER TABLE invoices ADD COLUMN payment_method_label TEXT DEFAULT '';
        ALTER TABLE invoices ADD COLUMN payment_reference TEXT DEFAULT '';
        "#,
    ),
    (
        9,
        r#"
        -- Performance indexes for common query patterns
        CREATE INDEX IF NOT EXISTS idx_invoices_status_date ON invoices(status, issue_date);
        CREATE INDEX IF NOT EXISTS idx_interactions_client_date ON interactions(client_id, created_at);
        "#,
    ),
    (
        10,
        r#"
        -- Premade line item templates for quick invoice creation. Local-only.
        CREATE TABLE IF NOT EXISTS line_item_templates (
            id TEXT PRIMARY KEY,
            description TEXT NOT NULL,
            rate REAL NOT NULL DEFAULT 0,
            qty REAL NOT NULL DEFAULT 1,
            sort_order INTEGER NOT NULL DEFAULT 0
        );
        "#,
    ),
    (
        11,
        r#"
        -- Recurring invoice support
        ALTER TABLE invoices ADD COLUMN recurring TEXT DEFAULT '';
        ALTER TABLE invoices ADD COLUMN next_recurring_date TEXT DEFAULT '';
        "#,
    ),
    (
        12,
        r#"
        -- Newsletter support (local-only, not synced)
        CREATE TABLE IF NOT EXISTS newsletters (
            id TEXT PRIMARY KEY,
            subject TEXT NOT NULL,
            body TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'draft',
            recipient_count INTEGER DEFAULT 0,
            sent_count INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            sent_at TEXT
        );
        CREATE TABLE IF NOT EXISTS newsletter_sends (
            id TEXT PRIMARY KEY,
            newsletter_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            sent_at TEXT,
            error TEXT,
            FOREIGN KEY (newsletter_id) REFERENCES newsletters(id)
        );
        "#,
    ),
    (
        13,
        r#"
        -- Manageable category labels for clients (local-only, not synced)
        CREATE TABLE IF NOT EXISTS categories (
            id TEXT PRIMARY KEY,
            label TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0
        );
        "#,
    ),
    (
        14,
        r#"
        -- Google Sheets sync config & log (local-only, not synced)
        CREATE TABLE IF NOT EXISTS sheet_sync_config (
            id INTEGER PRIMARY KEY DEFAULT 1,
            sheet_url TEXT,
            name_col TEXT DEFAULT 'A',
            email_col TEXT DEFAULT 'B',
            phone_col TEXT DEFAULT 'C',
            company_col TEXT DEFAULT 'D',
            category_col TEXT DEFAULT 'E',
            skip_header_rows INTEGER DEFAULT 1,
            last_synced_at TEXT,
            last_synced_count INTEGER DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS sheet_sync_log (
            id TEXT PRIMARY KEY,
            synced_at TEXT NOT NULL,
            new_clients INTEGER DEFAULT 0,
            skipped_duplicates INTEGER DEFAULT 0,
            errors TEXT
        );
        "#,
    ),
    (
        15,
        r#"
        ALTER TABLE sheet_sync_config ADD COLUMN first_name_col TEXT DEFAULT '';
        ALTER TABLE sheet_sync_config ADD COLUMN last_name_col TEXT DEFAULT '';
        ALTER TABLE sheet_sync_config ADD COLUMN lead_status_col TEXT DEFAULT '';
        ALTER TABLE sheet_sync_config ADD COLUMN notes_col TEXT DEFAULT '';
        "#,
    ),
    (
        16,
        r#"
        -- Invoice cost & profit tracking (synced)
        ALTER TABLE invoices ADD COLUMN cost_items_json TEXT;
        ALTER TABLE invoices ADD COLUMN total_cost REAL DEFAULT 0;
        ALTER TABLE invoices ADD COLUMN profit REAL DEFAULT 0;
        ALTER TABLE invoices ADD COLUMN margin REAL DEFAULT 0;
        "#,
    ),
    (
        17,
        r#"
        -- Deal pipeline tracking (synced)
        CREATE TABLE IF NOT EXISTS deals (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL,
            title TEXT NOT NULL,
            stage TEXT NOT NULL DEFAULT 'lead',
            line_items_json TEXT NOT NULL DEFAULT '[]',
            supplier_costs_json TEXT NOT NULL DEFAULT '[]',
            shipping_cost REAL DEFAULT 0,
            other_costs REAL DEFAULT 0,
            asking_price REAL DEFAULT 0,
            payment_terms TEXT,
            notes TEXT,
            expected_close_date TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            won_at TEXT,
            lost_at TEXT,
            lost_reason TEXT,
            converted_invoice_id TEXT,
            metadata TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_deals_stage ON deals(stage);
        CREATE INDEX IF NOT EXISTS idx_deals_client ON deals(client_id);
        CREATE INDEX IF NOT EXISTS idx_deals_updated ON deals(updated_at);
        "#,
    ),
    (
        18,
        r#"
        -- Shipping info tracking on invoices (synced)
        ALTER TABLE invoices ADD COLUMN carrier TEXT;
        ALTER TABLE invoices ADD COLUMN tracking_number TEXT;
        ALTER TABLE invoices ADD COLUMN shipping_charged REAL DEFAULT 0;
        ALTER TABLE invoices ADD COLUMN pickup_date TEXT;
        ALTER TABLE invoices ADD COLUMN delivery_date TEXT;
        ALTER TABLE invoices ADD COLUMN is_complete INTEGER DEFAULT 0;
        "#,
    ),
    (
        19,
        r#"
        -- Deal stage history tracking (local-only, not synced)
        CREATE TABLE IF NOT EXISTS deal_stage_history (
            id TEXT PRIMARY KEY,
            deal_id TEXT NOT NULL,
            from_stage TEXT,
            to_stage TEXT NOT NULL,
            changed_at TEXT NOT NULL,
            FOREIGN KEY (deal_id) REFERENCES deals(id)
        );
        CREATE INDEX IF NOT EXISTS idx_stage_history_deal ON deal_stage_history(deal_id);
        "#,
    ),
    (
        20,
        r#"
        -- Deal flow lifecycle tracking (synced)
        CREATE TABLE IF NOT EXISTS deal_flows (
            id TEXT PRIMARY KEY,
            invoice_id TEXT NOT NULL,
            stage TEXT NOT NULL DEFAULT 'invoiced',
            payment_received_amount REAL DEFAULT 0,
            payment_received_method TEXT,
            payment_received_at TEXT,
            supplier_payments_json TEXT NOT NULL DEFAULT '[]',
            total_supplier_cost REAL DEFAULT 0,
            completed_at TEXT,
            gross_revenue REAL DEFAULT 0,
            total_cost REAL DEFAULT 0,
            net_profit REAL DEFAULT 0,
            profit_jack REAL DEFAULT 0,
            profit_ben REAL DEFAULT 0,
            profit_business REAL DEFAULT 0,
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_deal_flows_invoice ON deal_flows(invoice_id);
        CREATE INDEX IF NOT EXISTS idx_deal_flows_stage ON deal_flows(stage);
        CREATE INDEX IF NOT EXISTS idx_deal_flows_completed ON deal_flows(completed_at);

        ALTER TABLE invoices ADD COLUMN deal_flow_id TEXT;
        ALTER TABLE invoices ADD COLUMN deal_flow_stage TEXT DEFAULT 'none';
        "#,
    ),
    (
        21,
        r#"
        -- (Removed) Payout split is now fully user-configured. We never seed
        -- default percentages or partner names. Unconfigured orgs show no split.
        SELECT 1;
        "#,
    ),
    (
        22,
        r#"
        -- Supplier contacts (synced)
        CREATE TABLE IF NOT EXISTS suppliers (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            contact_name TEXT,
            email TEXT,
            phone TEXT,
            address TEXT,
            payment_method TEXT,
            payment_details TEXT,
            payment_terms TEXT,
            typical_lead_time TEXT,
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            archived INTEGER DEFAULT 0,
            metadata TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_suppliers_name ON suppliers(name);

        -- Supplier price history (local-only, not synced)
        CREATE TABLE IF NOT EXISTS supplier_price_history (
            id TEXT PRIMARY KEY,
            supplier_id TEXT NOT NULL,
            item_description TEXT NOT NULL,
            price REAL NOT NULL,
            quantity INTEGER,
            recorded_at TEXT NOT NULL,
            deal_flow_id TEXT,
            notes TEXT,
            FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
        );
        CREATE INDEX IF NOT EXISTS idx_price_history_supplier ON supplier_price_history(supplier_id);
        CREATE INDEX IF NOT EXISTS idx_price_history_date ON supplier_price_history(recorded_at);

        ALTER TABLE deal_flows ADD COLUMN metadata TEXT;
        "#,
    ),
    (
        23,
        r#"
        -- Optional display name for deal flows
        ALTER TABLE deal_flows ADD COLUMN name TEXT DEFAULT '';
        "#,
    ),
    (
        24,
        r#"
        -- Scheduled newsletter sends (processed by Pi scheduler)
        CREATE TABLE IF NOT EXISTS scheduled_sends (
            id TEXT PRIMARY KEY,
            newsletter_id TEXT NOT NULL,
            subject TEXT NOT NULL,
            body TEXT NOT NULL,
            attachment_path TEXT,
            scheduled_at TEXT NOT NULL,
            interval_seconds INTEGER NOT NULL,
            total_recipients INTEGER NOT NULL DEFAULT 0,
            recipients_json TEXT NOT NULL DEFAULT '[]',
            sent_count INTEGER NOT NULL DEFAULT 0,
            failed_count INTEGER NOT NULL DEFAULT 0,
            skipped_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'pending',
            error TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_scheduled_sends_status ON scheduled_sends(status);
        "#,
    ),
    (
        25,
        r#"
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'viewer' CHECK(role IN ('owner','sales_rep','viewer')),
            invite_code TEXT,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        ALTER TABLE interactions ADD COLUMN user_name TEXT;
        "#,
    ),
    (
        26,
        r#"
        CREATE TABLE IF NOT EXISTS inventory (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT,
            category TEXT,
            quantity INTEGER NOT NULL DEFAULT 1,
            total_cost REAL NOT NULL DEFAULT 0,
            asking_price REAL NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','reserved','sold','archived')),
            linked_deal_id TEXT,
            photos_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        "#,
    ),
    (
        27,
        r#"
        CREATE TABLE IF NOT EXISTS followup_rules (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            trigger_type TEXT NOT NULL CHECK(trigger_type IN ('no_order','no_contact','overdue_invoice','stale_deal')),
            trigger_value INTEGER NOT NULL DEFAULT 30,
            action_type TEXT NOT NULL CHECK(action_type IN ('email','reminder','both')),
            email_subject TEXT,
            email_body TEXT,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS followup_log (
            id TEXT PRIMARY KEY,
            rule_id TEXT NOT NULL,
            client_id TEXT,
            triggered_at TEXT NOT NULL,
            action_taken TEXT NOT NULL,
            details TEXT
        );
        "#,
    ),
    (
        28,
        r#"
        CREATE TABLE IF NOT EXISTS client_portal_tokens (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL,
            token TEXT UNIQUE NOT NULL,
            expires_at TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
        );
        "#,
    ),
    (
        29,
        r#"
        CREATE TABLE IF NOT EXISTS payments (
            id TEXT PRIMARY KEY,
            invoice_id TEXT NOT NULL,
            amount REAL NOT NULL,
            currency TEXT NOT NULL DEFAULT 'usd',
            status TEXT NOT NULL CHECK(status IN ('pending','paid','failed','refunded')) DEFAULT 'pending',
            payment_method TEXT,
            stripe_payment_intent_id TEXT,
            stripe_charge_id TEXT,
            stripe_customer_id TEXT,
            error_message TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (invoice_id) REFERENCES invoices(id)
        );
        CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
        CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
        CREATE INDEX IF NOT EXISTS idx_payments_pi ON payments(stripe_payment_intent_id);
        "#,
    ),
    (
        30,
        r#"
        CREATE TABLE IF NOT EXISTS recurring_invoices (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL,
            template_name TEXT NOT NULL,
            line_items_json TEXT NOT NULL,
            tax_rate REAL NOT NULL DEFAULT 0,
            notes TEXT,
            payment_method_label TEXT,
            frequency TEXT NOT NULL CHECK(frequency IN ('weekly','monthly','quarterly')),
            next_due_date TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (client_id) REFERENCES clients(id)
        );
        CREATE INDEX IF NOT EXISTS idx_recurring_next ON recurring_invoices(next_due_date, is_active);
        "#,
    ),
    (
        31,
        r#"
        CREATE TABLE IF NOT EXISTS tier_history (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL,
            from_tier TEXT,
            to_tier TEXT NOT NULL,
            changed_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tier_history_client ON tier_history(client_id);

        CREATE TABLE followup_rules_new (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            trigger_type TEXT NOT NULL CHECK(trigger_type IN (
                'no_order','no_contact','overdue_invoice','stale_deal','tier_drop','birthday'
            )),
            trigger_value INTEGER NOT NULL DEFAULT 30,
            action_type TEXT NOT NULL CHECK(action_type IN ('email','reminder','both')),
            email_subject TEXT,
            email_body TEXT,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        INSERT INTO followup_rules_new SELECT * FROM followup_rules;
        DROP TABLE followup_rules;
        ALTER TABLE followup_rules_new RENAME TO followup_rules;
        "#,
    ),
    (
        32,
        r#"
        CREATE TABLE IF NOT EXISTS custom_fields (
            id TEXT PRIMARY KEY,
            field_key TEXT UNIQUE NOT NULL,
            label TEXT NOT NULL,
            field_type TEXT NOT NULL DEFAULT 'text'
                CHECK(field_type IN ('text','number','date','boolean','dropdown')),
            options_json TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        ALTER TABLE sheet_sync_config ADD COLUMN field_mapping_json TEXT NOT NULL DEFAULT '{}';
        "#,
    ),
    (
        33,
        r#"
        ALTER TABLE inventory ADD COLUMN notes TEXT;
        ALTER TABLE inventory ADD COLUMN sent_whatsapp INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE inventory ADD COLUMN sent_email INTEGER NOT NULL DEFAULT 0;
        "#,
    ),
    (
        34,
        r#"
        ALTER TABLE inventory ADD COLUMN supplier TEXT;
        ALTER TABLE inventory ADD COLUMN location TEXT;
        "#,
    ),
    (
        35,
        r#"
        CREATE TABLE IF NOT EXISTS quotes (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL,
            number TEXT UNIQUE NOT NULL,
            issue_date TEXT NOT NULL,
            valid_until TEXT NOT NULL,
            line_items_json TEXT NOT NULL,
            subtotal REAL NOT NULL,
            tax REAL DEFAULT 0,
            total REAL NOT NULL,
            status TEXT DEFAULT 'draft',
            pdf_path TEXT,
            sent_at TEXT,
            notes TEXT,
            converted_invoice_id TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_quotes_client ON quotes(client_id);
        CREATE INDEX IF NOT EXISTS idx_quotes_status ON quotes(status);
        "#,
    ),
    (
        36,
        r#"
        ALTER TABLE inventory ADD COLUMN manifest_path TEXT;
        "#,
    ),
    (
        37,
        r#"
        ALTER TABLE inventory ADD COLUMN price_type TEXT NOT NULL DEFAULT 'per_unit' CHECK(price_type IN ('per_unit','total'));
        "#,
    ),
    (
        38,
        r#"
        ALTER TABLE clients ADD COLUMN is_blacklisted INTEGER NOT NULL DEFAULT 0;
        "#,
    ),
    (
        39,
        r#"
        ALTER TABLE clients ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'active' CHECK(approval_status IN ('active','pending','rejected'));
        CREATE INDEX IF NOT EXISTS idx_clients_approval ON clients(approval_status);
        "#,
    ),
    (
        40,
        r#"
        CREATE TABLE IF NOT EXISTS newsletter_schedules (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            subject TEXT NOT NULL,
            body TEXT NOT NULL,
            recipient_filter TEXT NOT NULL DEFAULT '{"mode":"all"}',
            interval_type TEXT NOT NULL DEFAULT 'weekly',
            interval_value INTEGER NOT NULL DEFAULT 1,
            send_hour INTEGER NOT NULL DEFAULT 9,
            next_run_at TEXT NOT NULL,
            last_run_at TEXT,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_newsletter_schedules_active ON newsletter_schedules(active, next_run_at);
        "#,
    ),
    (
        41,
        r#"
        CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            sender_id TEXT NOT NULL,
            recipient_id TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL,
            sent_at TEXT NOT NULL,
            read_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_msg_sender ON messages(sender_id);
        CREATE INDEX IF NOT EXISTS idx_msg_recipient ON messages(recipient_id);
        "#,
    ),
    (
        42,
        // Multi-tenancy: every business table gains org_id (existing data → the
        // default org). Statements run individually; benign "duplicate column"
        // / "no such table" are skipped by run_migrations.
        r#"
        ALTER TABLE clients ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE interactions ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE invoices ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE deals ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE deal_flows ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE suppliers ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE supplier_price_history ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE quotes ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE inventory ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE payment_methods ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE payments ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE scheduled_sends ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE newsletters ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE newsletter_sends ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE newsletter_schedules ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE messages ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE categories ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE recurring_invoices ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE settings ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE orgs ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';
        ALTER TABLE roles ADD COLUMN system_key TEXT;
        CREATE INDEX IF NOT EXISTS idx_clients_org ON clients(org_id);
        CREATE INDEX IF NOT EXISTS idx_invoices_org ON invoices(org_id);
        CREATE INDEX IF NOT EXISTS idx_deal_flows_org ON deal_flows(org_id);
        "#,
    ),
    (
        43,
        // Sticky notes — workspace-wide timestamped notes, synced like other data.
        r#"
        CREATE TABLE IF NOT EXISTS notes (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            body TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL DEFAULT 'yellow',
            pinned INTEGER NOT NULL DEFAULT 0,
            author TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notes_org ON notes(org_id);
        "#,
    ),
    (
        44,
        // Draggable note board positions.
        r#"
        ALTER TABLE notes ADD COLUMN x REAL NOT NULL DEFAULT 0;
        ALTER TABLE notes ADD COLUMN y REAL NOT NULL DEFAULT 0;
        "#,
    ),
    (
        45,
        // One-time cleanup: this desktop is single-tenant (org_default). Earlier the
        // server's shared sync folder leaked OTHER workspaces' rows here (test orgs),
        // which showed up as duplicate roles/staff/clients. Purge any non-default-org
        // rows. Each runs individually; missing tables/columns are skipped as benign.
        r#"
        DELETE FROM clients WHERE org_id != 'org_default';
        DELETE FROM invoices WHERE org_id != 'org_default';
        DELETE FROM deal_flows WHERE org_id != 'org_default';
        DELETE FROM suppliers WHERE org_id != 'org_default';
        DELETE FROM quotes WHERE org_id != 'org_default';
        DELETE FROM inventory WHERE org_id != 'org_default';
        DELETE FROM payment_methods WHERE org_id != 'org_default';
        DELETE FROM payments WHERE org_id != 'org_default';
        DELETE FROM interactions WHERE org_id != 'org_default';
        DELETE FROM messages WHERE org_id != 'org_default';
        DELETE FROM newsletter_schedules WHERE org_id != 'org_default';
        DELETE FROM categories WHERE org_id != 'org_default';
        DELETE FROM notes WHERE org_id != 'org_default';
        DELETE FROM roles WHERE org_id != 'org_default';
        DELETE FROM staff_accounts WHERE org_id != 'org_default';
        DELETE FROM invites WHERE org_id != 'org_default';
        DELETE FROM orgs WHERE id != 'org_default';
        "#,
    ),
    (
        46,
        // Admin approval queue (rep client add/delete requests). Mirrors the
        // server table so synced events apply; whitelisted for sync.
        r#"
        CREATE TABLE IF NOT EXISTS pending_approvals (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            kind TEXT NOT NULL,
            entity_id TEXT,
            summary TEXT NOT NULL DEFAULT '',
            requested_by TEXT,
            requested_by_name TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL,
            resolved_by TEXT,
            resolved_at TEXT
        );
        "#,
    ),
    (
        47,
        // Custom lead-capture forms, authored here + synced to the server which
        // renders the public page (/f/:id) and accepts submissions.
        r#"
        CREATE TABLE IF NOT EXISTS forms (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            name TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            intro TEXT NOT NULL DEFAULT '',
            fields_json TEXT NOT NULL DEFAULT '[]',
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        "#,
    ),
    (
        48,
        // Self-service profile fields on staff accounts (synced).
        r#"
        ALTER TABLE staff_accounts ADD COLUMN avatar TEXT NOT NULL DEFAULT '';
        ALTER TABLE staff_accounts ADD COLUMN title TEXT NOT NULL DEFAULT '';
        ALTER TABLE staff_accounts ADD COLUMN phone TEXT NOT NULL DEFAULT '';
        "#,
    ),
    (
        49,
        // Checkup sessions: guided one-by-one client review (synced).
        r#"
        CREATE TABLE IF NOT EXISTS checkup_sessions (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            name TEXT NOT NULL DEFAULT '',
            owner_id TEXT,
            owner_name TEXT,
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS checkup_items (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            session_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            reviewed INTEGER NOT NULL DEFAULT 0,
            note TEXT NOT NULL DEFAULT '',
            reviewed_at TEXT,
            created_at TEXT NOT NULL
        );
        "#,
    ),
    (
        50,
        // Checkup 3-stage workflow: 0=to reach out, 1=reached out, 2=done.
        // reached_out_at drives Last activity; interaction_id lets undo remove the log.
        r#"
        ALTER TABLE checkup_items ADD COLUMN stage INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE checkup_items ADD COLUMN reached_out_at TEXT;
        ALTER TABLE checkup_items ADD COLUMN interaction_id TEXT;
        "#,
    ),
    (
        51,
        // Refunds + customer credits + rep payout statements (all synced).
        //   deal_flows.refund_owed = amount still owed back on a deal; refunds pay it down.
        //   refunds.keep_rep_cut   = rep already paid, so the refund comes out of the owners'
        //                            share and the rep keeps their full original cut.
        //   client_credits         = per-customer ledger (+issued / -applied); balance = SUM(amount).
        //   rep_payouts            = a rep's owed/paid statement for one payout period.
        r#"
        ALTER TABLE deal_flows ADD COLUMN refund_owed REAL NOT NULL DEFAULT 0;
        CREATE TABLE IF NOT EXISTS refunds (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            deal_flow_id TEXT NOT NULL,
            client_id TEXT,
            amount REAL NOT NULL DEFAULT 0,
            method TEXT,
            source TEXT,
            source_supplier_ref TEXT,
            keep_rep_cut INTEGER NOT NULL DEFAULT 0,
            reason TEXT,
            refunded_at TEXT,
            created_by TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_refunds_deal ON refunds(deal_flow_id);
        CREATE INDEX IF NOT EXISTS idx_refunds_client ON refunds(client_id);
        CREATE TABLE IF NOT EXISTS client_credits (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            client_id TEXT NOT NULL,
            amount REAL NOT NULL DEFAULT 0,
            kind TEXT NOT NULL DEFAULT 'issued',
            source_deal_flow_id TEXT,
            applied_deal_flow_id TEXT,
            note TEXT,
            created_by TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_client_credits_client ON client_credits(client_id);
        CREATE TABLE IF NOT EXISTS rep_payouts (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            rep_id TEXT NOT NULL,
            period_start TEXT NOT NULL,
            period_end TEXT NOT NULL,
            amount REAL NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'pending',
            paid_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rep_payouts_rep ON rep_payouts(rep_id);
        "#,
    ),
    (
        52,
        // Intake sources: external forms/sites that create pending clients. mapping_json
        // maps an incoming field key -> an app field ("name"/"email"/"phone"/"company"/
        // "notes", "cf:<key>" for a custom/meta field, or "ignore").
        r#"
        CREATE TABLE IF NOT EXISTS intake_sources (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            name TEXT NOT NULL DEFAULT '',
            kind TEXT NOT NULL DEFAULT 'website',
            token TEXT NOT NULL DEFAULT '',
            mapping_json TEXT NOT NULL DEFAULT '{}',
            sample_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_intake_sources_token ON intake_sources(token);
        "#,
    ),
    (
        53,
        // Subcategories: a category with a non-null parent_id is a child of that
        // category. Top-level categories have parent_id = NULL.
        r#"
        ALTER TABLE categories ADD COLUMN parent_id TEXT;
        "#,
    ),
    (
        54,
        // Promote the High-Value + Exclusive flags out of the metadata blob into
        // real columns, so later metadata writes can't clobber them. Backfill from
        // any existing metadata.high_value / metadata.exclusive (true/1).
        r#"
        ALTER TABLE clients ADD COLUMN high_value INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE clients ADD COLUMN exclusive INTEGER NOT NULL DEFAULT 0;
        UPDATE clients SET high_value=1
          WHERE json_valid(metadata)
            AND json_extract(metadata,'$.high_value') IN (1, 'true');
        UPDATE clients SET exclusive=1
          WHERE json_valid(metadata)
            AND json_extract(metadata,'$.exclusive') IN (1, 'true');
        "#,
    ),
    (
        55,
        // Invoice VOID flag: a deal that fell through. Kept (never deleted) but
        // excluded from receivables/AR "owed", the dashboard cash position, and
        // revenue/profit rollups. Original `status` is preserved so unvoiding is
        // lossless. Synced like any other invoice column.
        r#"
        ALTER TABLE invoices ADD COLUMN voided INTEGER NOT NULL DEFAULT 0;
        "#,
    ),
    (
        56,
        // Soft-delete: deleting an invoice/deal/deal_flow now flips `archived=1`
        // instead of a hard DELETE. This avoids the FK crash (payments → invoices,
        // no cascade), syncs reliably (record_upsert), and feeds the Archive view.
        // Nothing is destroyed; restore clears the flag. Synced columns.
        r#"
        ALTER TABLE invoices ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE invoices ADD COLUMN archived_at TEXT;
        ALTER TABLE deals ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE deals ADD COLUMN archived_at TEXT;
        ALTER TABLE deal_flows ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE deal_flows ADD COLUMN archived_at TEXT;
        "#,
    ),
    (
        57,
        // Google Sheets WRITE-BACK toggle. When a lead is APPROVED the desktop
        // appends a row to the connected sheet (sheet_writeback.rs). This flag lets
        // the user turn that direction on/off from Settings → Google Sheets. Default
        // ON (1) preserves the prior always-on behaviour. Local-only (the whole
        // sheet_sync_config row is local, never synced).
        r#"
        ALTER TABLE sheet_sync_config ADD COLUMN writeback_enabled INTEGER NOT NULL DEFAULT 1;
        "#,
    ),
    (
        58,
        // Structured extras for a lot (pallets, MSRP, avg MSRP, MOQ, size run) as a
        // single JSON blob so the storefront/blast can show them and the parser can
        // fill them. Public fields; supplier + cost stay in their own columns (internal).
        r#"
        ALTER TABLE inventory ADD COLUMN details_json TEXT;
        "#,
    ),
    (
        59,
        // Up-front deposit taken on a deal, SEPARATE from the full payment_received_amount.
        // Balance owed = invoice total − deposit (computed, not stored). Synced; the
        // clienthub-api server backfills the same column in sync.rs so upserts round-trip.
        r#"
        ALTER TABLE deal_flows ADD COLUMN deposit_amount REAL NOT NULL DEFAULT 0;
        "#,
    ),
    (
        60,
        // ── Financial / treasury engine (BJM books) ────────────────────────────
        // Deal-level terms the money engine needs (all optional; expected_sale/cost
        // are DERIVED from invoice_total / total_supplier_cost, so not stored here).
        // Plus five new synced tables: raw immutable bank transactions, allocations
        // (bank money → deals, the core of the truth engine), cash purchases, business
        // expenses, and the append-only reserve ledger (tax + refund holds).
        // Every new table carries org_id + NOT NULL DEFAULTs so partial/out-of-order
        // upserts can stub-insert. Column sets are kept BYTE-IDENTICAL with
        // clienthub-api schema.sql + sync.rs ensure_meta_tables so upserts round-trip
        // (the server has no schema-drift tolerance — a missing column stalls sync).
        r#"
        ALTER TABLE deal_flows ADD COLUMN model TEXT;
        ALTER TABLE deal_flows ADD COLUMN payment_rail TEXT;
        ALTER TABLE deal_flows ADD COLUMN closed_by TEXT;
        ALTER TABLE deal_flows ADD COLUMN settlement_days INTEGER;
        ALTER TABLE deal_flows ADD COLUMN inspection_days INTEGER;

        CREATE TABLE IF NOT EXISTS bank_txn (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            account_id TEXT NOT NULL DEFAULT '',
            posted_at TEXT NOT NULL DEFAULT '',
            amount REAL NOT NULL DEFAULT 0,
            direction TEXT NOT NULL DEFAULT 'out',
            description TEXT NOT NULL DEFAULT '',
            memo_raw TEXT NOT NULL DEFAULT '',
            rail TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT '',
            counterparty_type TEXT NOT NULL DEFAULT '',
            counterparty_id TEXT NOT NULL DEFAULT '',
            counterparty_name TEXT NOT NULL DEFAULT '',
            fitid TEXT NOT NULL DEFAULT '',
            wire_ref TEXT NOT NULL DEFAULT '',
            check_num TEXT NOT NULL DEFAULT '',
            balance REAL NOT NULL DEFAULT 0,
            source_format TEXT NOT NULL DEFAULT '',
            reviewed INTEGER NOT NULL DEFAULT 0,
            raw_json TEXT NOT NULL DEFAULT '',
            imported_at TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_bank_txn_org_date ON bank_txn(org_id, posted_at);

        CREATE TABLE IF NOT EXISTS bank_allocation (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            bank_txn_id TEXT NOT NULL DEFAULT '',
            deal_flow_id TEXT NOT NULL DEFAULT '',
            amount REAL NOT NULL DEFAULT 0,
            role TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            created_by TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_bank_allocation_txn ON bank_allocation(bank_txn_id);
        CREATE INDEX IF NOT EXISTS idx_bank_allocation_deal ON bank_allocation(deal_flow_id);

        CREATE TABLE IF NOT EXISTS cash_purchase (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            deal_flow_id TEXT NOT NULL DEFAULT '',
            supplier_id TEXT NOT NULL DEFAULT '',
            withdrawal_txn_id TEXT NOT NULL DEFAULT '',
            paid_at TEXT NOT NULL DEFAULT '',
            amount REAL NOT NULL DEFAULT 0,
            discount_pct REAL NOT NULL DEFAULT 0,
            invoice_url TEXT NOT NULL DEFAULT '',
            supplier_ein TEXT NOT NULL DEFAULT '',
            returned_to_bank REAL NOT NULL DEFAULT 0,
            note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_cash_purchase_deal ON cash_purchase(deal_flow_id);

        CREATE TABLE IF NOT EXISTS business_expense (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            date TEXT NOT NULL DEFAULT '',
            vendor TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT '',
            amount REAL NOT NULL DEFAULT 0,
            recurring INTEGER NOT NULL DEFAULT 0,
            bank_txn_id TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS reserve_entry (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            date TEXT NOT NULL DEFAULT '',
            ledger TEXT NOT NULL DEFAULT '',
            direction TEXT NOT NULL DEFAULT 'in',
            amount REAL NOT NULL DEFAULT 0,
            deal_flow_id TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_reserve_entry_ledger ON reserve_entry(org_id, ledger);
        "#,
    ),
    (
        61,
        // Loans: money RECEIVED that must be paid back (a liability, not revenue — e.g.
        // the Jan $15k that funded the first deal). `set_aside` = amount put aside/repaid
        // toward it; outstanding = principal − set_aside; a loan drops off Free Cash when
        // status='paid'. Synced + org-scoped (mirrored on clienthub-api).
        r#"
        CREATE TABLE IF NOT EXISTS loan (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            name TEXT NOT NULL DEFAULT '',
            lender TEXT NOT NULL DEFAULT '',
            principal REAL NOT NULL DEFAULT 0,
            set_aside REAL NOT NULL DEFAULT 0,
            received_at TEXT NOT NULL DEFAULT '',
            bank_txn_id TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'open',
            paid_at TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        "#,
    ),
    (
        62,
        // Plaid linked banks — DEVICE-LOCAL ONLY (never synced): access tokens are
        // secrets. The transactions they pull land in the synced bank_txn ledger.
        // Deliberately NOT added to sync ALLOWED_TABLES.
        r#"
        CREATE TABLE IF NOT EXISTS plaid_items (
            id TEXT PRIMARY KEY,
            item_id TEXT NOT NULL DEFAULT '',
            access_token TEXT NOT NULL DEFAULT '',
            institution TEXT NOT NULL DEFAULT '',
            cursor TEXT NOT NULL DEFAULT '',
            accounts_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL DEFAULT ''
        );
        "#,
    ),
    (
        63,
        // Stamp the Plaid environment each item was linked under. An access_token is
        // only valid against the environment (and matching secret) it was created in,
        // so sync must use the item's own env — otherwise a later env switch silently
        // invalidates every previously-linked item. Device-local, like plaid_items.
        r#"
        ALTER TABLE plaid_items ADD COLUMN env TEXT NOT NULL DEFAULT 'production';
        "#,
    ),
    (
        64,
        // Memorized auto-tag rules for the bank feed — DEVICE-LOCAL ONLY (never
        // synced): a rule matches an incoming transaction by counterparty (exact) or
        // description (contains) and pre-fills its category / loan target. Only the
        // resulting bank_txn edits sync; the rules themselves are per-device, so this
        // is deliberately NOT added to sync ALLOWED_TABLES.
        r#"
        CREATE TABLE IF NOT EXISTS txn_rule (
            id TEXT PRIMARY KEY,
            match_counterparty TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT '',
            target_type TEXT NOT NULL DEFAULT '',
            target_id TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT ''
        );
        "#,
    ),
    (
        65,
        // Direction-scope a rule ('' = any, 'in' = money in only, 'out' = money out
        // only) so e.g. Whatnot payouts and Whatnot charges can carry different
        // categories. Device-local; the duplicate-column error is benign.
        r#"
        ALTER TABLE txn_rule ADD COLUMN direction TEXT NOT NULL DEFAULT '';
        "#,
    ),
    (
        66,
        // Refund workspace. (1) Link a refund payment to the bank transaction it was
        // paid from — nullable, so an unlinked refund is a custom/manual amount.
        // (2) deal_receipts: money RECEIVED on a deal that isn't in the bank feed
        // (custom lines). Bank-linked received money already lives in
        // bank_allocation(buyer_payment); this table is only the manual side. Both
        // sync (the apply path tolerates the added column on older peers).
        r#"
        ALTER TABLE refunds ADD COLUMN bank_txn_id TEXT;
        CREATE TABLE IF NOT EXISTS deal_receipts (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            deal_flow_id TEXT NOT NULL DEFAULT '',
            amount REAL NOT NULL DEFAULT 0,
            label TEXT NOT NULL DEFAULT '',
            received_at TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_deal_receipts_deal ON deal_receipts(deal_flow_id);
        "#,
    ),
    (
        67,
        // Resizable sticky notes — per-note width/height on the board so a note can
        // be stretched bigger/more important. Defaults match the old fixed size.
        r#"
        ALTER TABLE notes ADD COLUMN w REAL NOT NULL DEFAULT 226;
        ALTER TABLE notes ADD COLUMN h REAL NOT NULL DEFAULT 190;
        "#,
    ),
    (
        68,
        // When an invoice was voided (deal fell through) — lets the brief count
        // "deals lost this period". Historical voids stay NULL (untimestamped).
        r#"
        ALTER TABLE invoices ADD COLUMN voided_at TEXT;
        "#,
    ),
    (
        69,
        // Advisory edit-lock on a sticky note: who is currently editing and when
        // they last touched it (TTL-expired on the reader side). Synced columns so
        // the lock is visible on every device.
        r#"
        ALTER TABLE notes ADD COLUMN editing_by TEXT NOT NULL DEFAULT '';
        ALTER TABLE notes ADD COLUMN editing_at TEXT NOT NULL DEFAULT '';
        "#,
    ),
    (
        70,
        // Urgency + review tracking for notes. `urgency` ('normal'|'high'|'urgent')
        // drives how prominently a note surfaces and how quickly it's considered
        // "posted too long"; `reviewed_at` is the last time someone confirmed the note
        // is still needed (the "keep active" check) — staleness is measured from it
        // (falling back to created_at). Synced so attention travels between devices.
        r#"
        ALTER TABLE notes ADD COLUMN urgency TEXT NOT NULL DEFAULT 'normal';
        ALTER TABLE notes ADD COLUMN reviewed_at TEXT;
        "#,
    ),
    (
        71,
        // inventory.price_type was created with CHECK(price_type IN ('per_unit','total')),
        // but the app supports a third value 'custom' — a lot priced by descriptive text
        // ("Send offer" / "Best offer"). Saving a custom lot silently hit the CHECK and
        // failed ("won't let me put custom text"). Rebuild the column WITHOUT the CHECK,
        // preserving values. SQLite 3.46 (rusqlite 0.32 bundled) supports DROP/RENAME
        // COLUMN; a duplicate-column error on re-run is benign and skipped.
        r#"
        ALTER TABLE inventory ADD COLUMN price_type_tmp TEXT NOT NULL DEFAULT 'per_unit';
        UPDATE inventory SET price_type_tmp = COALESCE(price_type,'per_unit');
        ALTER TABLE inventory DROP COLUMN price_type;
        ALTER TABLE inventory RENAME COLUMN price_type_tmp TO price_type;
        "#,
    ),
    (
        72,
        // Buyer offers submitted from the public storefront ("Make an offer"). Written
        // server-side by the public endpoint and synced down; the desktop reads them on
        // the lot. status: new | accepted | declined | archived.
        r#"
        CREATE TABLE IF NOT EXISTS offers (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            lot_id TEXT NOT NULL,
            name TEXT NOT NULL DEFAULT '',
            email TEXT NOT NULL DEFAULT '',
            amount REAL,
            message TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'new',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_offers_lot ON offers(lot_id);
        "#,
    ),
    (
        73,
        // A buyer's offer can be priced PER UNIT or for the FULL LOT — store which.
        r#"
        ALTER TABLE offers ADD COLUMN offer_type TEXT NOT NULL DEFAULT 'lot';
        "#,
    ),
    (
        74,
        // Third share channel: mark a lot as posted to Facebook (like sent_whatsapp/email).
        r#"
        ALTER TABLE inventory ADD COLUMN sent_facebook INTEGER NOT NULL DEFAULT 0;
        "#,
    ),
    (
        75,
        // Local-only recovery buffer for the duplicate-transaction cleanup. A removed row's
        // full contents are copied here BEFORE the durable delete, so a wrongly-merged txn
        // can be recovered. NOT synced (absent from ALLOWED_TABLES), so it stays on this
        // device and never propagates.
        r#"
        CREATE TABLE IF NOT EXISTS bank_txn_deleted_backup (
            id TEXT PRIMARY KEY,
            row_json TEXT NOT NULL,
            survivor_id TEXT,
            reason TEXT,
            deleted_at TEXT NOT NULL
        );
        "#,
    ),
    (
        76,
        // txn_rule becomes a SYNCED table (R-018 second half) — booking memory must be
        // org knowledge, not device trivia: a rule taught on the desktop has to fire on
        // the Mac too, or the same payee re-asks on every machine. org_id at the author
        // (schema default files every tenant under org_default — same lesson as
        // add_cash_transaction), auto_book is the per-rule opt-in that books a matched
        // row outright instead of only pre-filling it, updated_at because synced rows
        // carry one. Writes go through sync::record_upsert/record_delete from v0.15.139;
        // rules created before that are emitted once by sync::emit_unsynced_txn_rules.
        r#"
        ALTER TABLE txn_rule ADD COLUMN org_id TEXT NOT NULL DEFAULT 'org_default';
        ALTER TABLE txn_rule ADD COLUMN auto_book INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE txn_rule ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
        "#,
    ),
    (
        77,
        // Shipping lifecycle on a deal (R-154, decided 2026-08-17). The four money
        // stages say nothing about "agreed, paid for, truck hasn't come yet" — which
        // is most of the life of a deal. `pickup_date` is when it LEAVES,
        // `expected_delivery_date` is when it LANDS ('YYYY-MM-DD', the same string
        // shape the rest of the app parses).
        //
        // REAL COLUMNS, deliberately not `metadata`: that is one JSON blob under
        // per-column LWW, so two devices editing different keys clobber each other,
        // and a date that gates completion is load-bearing.
        //
        // `ships_direct` makes "no pickup / ships direct" an EXPLICIT answer, so an
        // empty date stays a genuine unanswered question the card can flag instead of
        // quietly meaning "not applicable".
        //
        // `*_prev` keeps the value a reschedule replaced. Pickups slip constantly
        // here; without it the card silently claims it was always Thursday.
        //
        // All nullable with no NOT NULL: a partial upsert that violates a NOT NULL on
        // a row that does not exist yet is dropped by INSERT OR IGNORE (insert branch)
        // or errors and rewinds the pull cursor (update branch) — see
        // architecture/sync-engine §10. Mirrored byte-for-byte in clienthub-api
        // (schema.sql + sync.rs ensure_meta_tables); the server must be DEPLOYED FIRST
        // or the mirror logs SCHEMA DRIFT and drops these columns on the floor.
        r#"
        ALTER TABLE deal_flows ADD COLUMN pickup_date TEXT;
        ALTER TABLE deal_flows ADD COLUMN expected_delivery_date TEXT;
        ALTER TABLE deal_flows ADD COLUMN ships_direct INTEGER DEFAULT 0;
        ALTER TABLE deal_flows ADD COLUMN pickup_date_prev TEXT;
        ALTER TABLE deal_flows ADD COLUMN expected_delivery_date_prev TEXT;
        "#,
    ),
    (
        78,
        // The payment method a HUMAN confirmed (R-157/F1, decided 2026-08-17).
        //
        // `rail` cannot carry this and never could. `bank_import::classify` writes
        // `rail` from a string-match over the raw memo on every statement parse path
        // (OFX, CSV, PDF) and its own doc comment calls it "a SUGGESTION only".
        // Replaying that classifier over this ledger's 1,342 rows sets a non-empty
        // `rail` on 690 of them. Reading `rail` as a confirmation would therefore
        // render 690 machine guesses as facts and — worse — let the payee memory
        // teach from them, which is precisely the laundering R-018 forbids: only a
        // reviewed or confirmed row may teach.
        //
        // So `rail` stays the machine's column and this is the human's. Additive, so
        // the guesses already stored in `rail` are not lost, just correctly demoted to
        // "likely"; making bank_import stop writing `rail` instead would leave those
        // rows forever indistinguishable from confirmations.
        //
        // Nullable, no NOT NULL, no CHECK: a partial upsert that violates one on a row
        // that does not exist yet is swallowed with no clock by INSERT OR IGNORE
        // (insert branch) or errors and rewinds the pull cursor (update branch) — see
        // architecture/sync-engine §10 failure modes 1 and 2. The value set is
        // enforced in `valid_method` at the one command that writes it.
        //
        // Mirrored in clienthub-api (schema.sql + sync.rs ensure_meta_tables); the
        // server must be DEPLOYED FIRST or apply_upsert logs SCHEMA DRIFT at warn
        // level and drops the column out of every bank_txn event.
        r#"
        ALTER TABLE bank_txn ADD COLUMN confirmed_method TEXT;
        "#,
    ),
    (
        79,
        // The return-policy text as it was actually sent on THIS invoice (R-162).
        //
        // Frozen per row, not read live from `invoice_return_policy_text`, because the
        // settings default is editable at any time: reading it live would silently
        // restate every historical invoice under today's wording, so a buyer's PDF and
        // ours would disagree about what was agreed. Empty means no clause was sent and
        // must render as nothing — never as a fallback to the current default.
        //
        // Deliberately NOT folded into `notes`: notes carry shipping instructions, and
        // one field would render the two as a single undifferentiated block.
        //
        // Mirrored in clienthub-api (schema.sql + sync.rs ensure_meta_tables); the
        // server must be DEPLOYED FIRST or apply_upsert logs SCHEMA DRIFT and drops the
        // column out of every invoices event.
        r#"
        ALTER TABLE invoices ADD COLUMN return_policy TEXT DEFAULT '';
        "#,
    ),
    (
        80,
        // The dual-role party link (R-175, decided 2026-08-19). Plenty of the companies
        // here BUY from us and SELL to us, so the same business already exists twice:
        // once in `clients`, once in `suppliers`.
        //
        // This LINKS the two records, it does not merge them. A client row's
        // `linked_party_id` holds the id of the supplier record that is the same
        // company, and the supplier row's holds the client's id — a symmetric pair of
        // pointers. Deliberately NOT a `parties` table with a foreign key from both
        // sides: that would re-key two of the most heavily referenced tables in the
        // schema, and every SUM, invoice, deal and payout that joins on client_id or
        // supplier_id would have to be rewritten at once.
        //
        // Money is NEVER netted across the link. What we pay them is cost and what they
        // pay us is revenue; the two stay separate figures. If the UI wants one number
        // for the pair it is called `position` — never profit.
        //
        // Nullable, no NOT NULL, no CHECK, and NOT a foreign key: a partial upsert that
        // violates one on a row that does not exist yet is dropped by INSERT OR IGNORE
        // (insert branch) or errors and rewinds the pull cursor (update branch) — see
        // migration 77 and architecture/sync-engine §10. A FK would additionally break
        // sync ordering, because the two sides arrive as separate events and either can
        // land first. An id pointing at a row this device has not pulled yet must read
        // as "not linked here yet", not as an error.
        //
        // Mirrored in clienthub-api (schema.sql + sync.rs ensure_meta_tables); the
        // server must be DEPLOYED FIRST or apply_upsert logs SCHEMA DRIFT and drops the
        // link out of every clients and suppliers event.
        r#"
        ALTER TABLE clients ADD COLUMN linked_party_id TEXT;
        ALTER TABLE suppliers ADD COLUMN linked_party_id TEXT;
        "#,
    ),
    (
        81,
        // Short-shipped units and what the supplier owes back for them (R-163).
        //
        // `shortage_units` is how many units of the deal never arrived; it is a COUNT,
        // not money, and is kept apart from the money on purpose — the unit shortfall is
        // agreed with the supplier long before anyone settles on a figure, and a deal
        // can be short with nothing owed (credited on the next load instead).
        //
        // `supplier_refund_owed` is money the SUPPLIER owes US, which is the opposite
        // direction to `deal_flows.refund_owed` (what we owe the buyer). They are two
        // columns because they are two obligations to two parties: netting them into one
        // figure would make a deal that owes the buyer $5k and is owed $5k look settled
        // when two payments still have to happen.
        //
        // It is an obligation, not a receipt: it does not become revenue, and it does
        // not raise the deal's profit until the money actually lands as a bank txn.
        //
        // Nullable, no NOT NULL, no CHECK — same reason as migration 77 and 80. NULL
        // means "nobody has recorded a shortage", which is not the same statement as 0.
        //
        // Mirrored in clienthub-api (schema.sql + sync.rs ensure_meta_tables); the
        // server must be DEPLOYED FIRST or apply_upsert logs SCHEMA DRIFT and drops both
        // columns out of every deal_flows event.
        r#"
        ALTER TABLE deal_flows ADD COLUMN shortage_units INTEGER;
        ALTER TABLE deal_flows ADD COLUMN supplier_refund_owed REAL;
        "#,
    ),
    (
        82,
        // The lot engine (R-200): a warehouse manifest becomes priced, pickable lots by
        // ranking and taking WHOLE locations.
        //
        // Three tables, all small on purpose. The cleaned stacks -- 96,834 rows for the
        // reference export -- are deliberately NOT here. They live as a `stacks.jsonl`
        // artifact under lot-engine/<sheet_id>/ and travel by the durable media
        // queue, because one row per stack through the oplog would write ~97k event files
        // and ~1.16M row_clocks rows against a design assumption of about a thousand
        // events on a heavy day, with no pruning anywhere in either engine.
        //
        // SYNCED since 2026-08-24 (af09c47 / e5ddc13): all three are in sync.rs
        // ALLOWED_TABLES and netsync.rs SNAPSHOT_TABLES here, and in ALLOWED_TABLES,
        // PUSHABLE and SNAPSHOT_TABLES on the server. The SERVER MUST BE DEPLOYED FIRST or
        // apply_upsert logs SCHEMA DRIFT and silently drops the columns out of every event
        // -- and worse, a push for a table the server does not accept is REJECTED, which
        // push_pending treats as an acknowledgement and drops. `resync_lot_engine` re-emits
        // every row if that order goes wrong.
        //
        // lot_slot_state carries the rule that matters most: a location is `staged` when it
        // is in a lot being built, and `removed` only when a person presses the button that
        // says so. Absent row means available. Rows are UPDATED in place on a stable
        // (sheet_id, location_code) key and NEVER deleted -- a delete would write a
        // permanent tombstone, and a staged to available to staged cycle would then make
        // the slot unrecreatable under the same key. Removed codes are kept even when a
        // later export no longer lists them, because absent means shipped, not undone.
        r#"
        CREATE TABLE IF NOT EXISTS lot_sheet (
            id TEXT PRIMARY KEY,
            org_id TEXT,
            name TEXT NOT NULL,
            source_filename TEXT,
            imported_at TEXT NOT NULL,
            imported_by TEXT,
            rows_in INTEGER NOT NULL DEFAULT 0,
            stacks INTEGER NOT NULL DEFAULT 0,
            products INTEGER NOT NULL DEFAULT 0,
            units INTEGER NOT NULL DEFAULT 0,
            locations INTEGER NOT NULL DEFAULT 0,
            msrp_total REAL NOT NULL DEFAULT 0,
            artifact_path TEXT,
            report_path TEXT,
            audit_map_path TEXT,
            quality_json TEXT,
            detection_json TEXT,
            archived INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS lot_slot_state (
            id TEXT PRIMARY KEY,
            org_id TEXT,
            sheet_id TEXT NOT NULL,
            location_code TEXT NOT NULL,
            state TEXT NOT NULL,
            lot_id TEXT,
            note TEXT,
            changed_by TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_lot_slot_state_sheet ON lot_slot_state(sheet_id, state);
        CREATE TABLE IF NOT EXISTS lot_build (
            id TEXT PRIMARY KEY,
            org_id TEXT,
            sheet_id TEXT NOT NULL,
            name TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'draft',
            price_pct REAL NOT NULL DEFAULT 0,
            price_pct_json TEXT,
            locations INTEGER NOT NULL DEFAULT 0,
            units INTEGER NOT NULL DEFAULT 0,
            styles INTEGER NOT NULL DEFAULT 0,
            msrp_total REAL NOT NULL DEFAULT 0,
            ask_total REAL NOT NULL DEFAULT 0,
            brands_json TEXT,
            categories_json TEXT,
            title_risk_json TEXT,
            slots_json TEXT,
            notes TEXT,
            archived INTEGER NOT NULL DEFAULT 0,
            created_by TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_lot_build_sheet ON lot_build(sheet_id, archived);
        "#,
    ),
    (
        83,
        // What a lot COST (R-212). `price_pct` has always been what the customer pays; there
        // was no record of what the stock cost, so no margin existed anywhere in the product.
        //
        // Same shape as the ask side deliberately -- a share of MSRP applied per line, with
        // per-category overrides -- so one arithmetic serves both and `lot_totals` can carry
        // cost, cost per unit, profit and margin without a second convention.
        //
        // DEFAULT 0 means "not recorded", NOT "free". `LotTotals::cost_known` is what tells
        // the two apart, and every surface must read it before printing a margin: a lot with
        // no cost set showing 100% margin is a lie, not a sensible default.
        r#"
        ALTER TABLE lot_build ADD COLUMN cost_pct REAL NOT NULL DEFAULT 0;
        ALTER TABLE lot_build ADD COLUMN cost_pct_json TEXT;
        "#,
    ),
    (
        84,
        // Corrected retail prices (R-213). MSRP is read from the supplier's sheet and was
        // not editable anywhere -- a sheet with a wrong or missing price produced a lot
        // valued wrong, with no way to fix it short of editing the workbook and re-importing.
        //
        // A JSON object of {exact title -> retail}, on the sheet rather than in its own
        // table, for two reasons: it already replicates (lot_sheet is in ALLOWED_TABLES,
        // PUSHABLE and SNAPSHOT_TABLES), and per-column last-writer-wins is the same
        // granularity a separate table would give for a field only one person edits.
        //
        // Keyed by EXACT TITLE, which is how stage 5 already groups prices ("group by exact
        // title and take the modal price"). Keying by barcode would be wrong for the same
        // reason rule two exists: one barcode can carry several products, and correcting a
        // price by barcode would move a price onto a product nobody meant to touch.
        r#"
        ALTER TABLE lot_sheet ADD COLUMN price_overrides_json TEXT;
        "#,
    ),
    (
        86,
        // The lot TREE (R-218). A saved lot may now sit inside a combined lot, which sits
        // inside a named branch, and each level is its own spreadsheet. Jack: "three levels,
        // branch then combined then base."
        //
        // 86 and not 85: the pushed-but-unmerged `lot-engine-mapping` branch (R-216) already
        // defines 85. `run_migrations` runs only `version > current`, so an 85 arriving on a
        // device that already applied 86 would be SKIPPED FOREVER -- that branch must be
        // renumbered to 87 before it merges.
        //
        // `parent_id` is the only edge. `kind` is the level tag AND the cycle guard: a 'lot'
        // may sit under a 'combined', a 'combined' under a 'branch', a 'branch' under
        // nothing. A cycle would make the recursive CTE that walks the tree never terminate.
        //
        // Only a 'lot' owns slots. 'combined' and 'branch' rows carry slots_json '[]' and
        // never write lot_slot_state -- that table's `lot_id` is a single scalar, so a parent
        // staging its children's slots would STEAL them, and archiving a child would then
        // free nothing while archiving the parent freed every child at once.
        //
        // `sold_at` is stamped when status becomes 'sold'. Sold is NOT 'sent': a lot can be
        // sold before it ships, and 'sent' means the stock has physically left, which is
        // deliberately irreversible ("absent means shipped, not undone").
        r#"
        ALTER TABLE lot_build ADD COLUMN parent_id TEXT;
        ALTER TABLE lot_build ADD COLUMN kind TEXT NOT NULL DEFAULT 'lot';
        ALTER TABLE lot_build ADD COLUMN sold_at TEXT;
        CREATE INDEX IF NOT EXISTS idx_lot_build_parent ON lot_build(parent_id);
        "#,
    ),
    (
        87,
        // PROVENANCE (R-224). A merged lot records the lots it was built from.
        //
        // 87 and not 85 or 86: 86 is the tree, and 85 belongs to the unmerged
        // `lot-engine-mapping` branch, which must now renumber to 88 rather than 87.
        //
        // This is NOT parent_id and must never be confused with it. `parent_id` says which
        // BRANCH a lot is displayed in; `merged_from_json` says which lots a merged lot was
        // built out of, and those sources stay exactly where they were -- Jack: "when they are
        // combined, it shouldnt change anything from the original spreadsheet". A merge is a
        // sibling of its sources, not their parent.
        //
        // It is load-bearing twice over: the canvas draws a wire per entry, and selling a
        // merge strikes its sources through in red by walking this list. The sold cascade
        // therefore follows THIS, not parent_id.
        //
        // A JSON array of lot ids, on the row rather than in a join table, for the same reason
        // slots_json is: it is written once when the merge is made, read whole, and never
        // queried across rows.
        r#"
        ALTER TABLE lot_build ADD COLUMN merged_from_json TEXT;
        "#,
    ),
    (
        89,
        // Inbound email dedup (R-239). 89 and not 88: migration 87's note above reserves
        // 88 for the unmerged `lot-engine-mapping` branch.
        //
        // sales@ and invoices@ are Google GROUPS, so one customer email is delivered to
        // EVERY member mailbox, and more than one of those mailboxes is monitored here. The
        // same message therefore arrived twice and became two timeline rows -- forever, and
        // synced to every device. A Group preserves the original RFC Message-ID across its
        // member copies, so matching on it collapses them exactly.
        r#"
        ALTER TABLE interactions ADD COLUMN message_id TEXT;
        CREATE INDEX IF NOT EXISTS idx_interactions_msgid ON interactions(client_id, message_id);
        "#,
    ),
    (
        90,
        // Supplier contact history (R-239). Suppliers had NO contact tracking of any kind:
        // `interactions.client_id` is NOT NULL with an FK to `clients`, and the desktop runs
        // `PRAGMA foreign_keys=ON`, so a supplier row cannot live in that table -- it would
        // still need a valid client. Dropping that NOT NULL means rebuilding a table that
        // SYNCS across every device, which is not worth the risk for an additive feature.
        //
        // So: its own table, same shape. `org_id` carries the same NOT NULL DEFAULT as
        // `interactions` -- a row that writes it empty never enters the pull log and is
        // filtered out of every org-scoped read afterwards (the lot-engine failure).
        r#"
        CREATE TABLE IF NOT EXISTS supplier_interactions (
            id TEXT PRIMARY KEY,
            supplier_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            subject TEXT,
            body TEXT,
            created_at TEXT NOT NULL,
            message_id TEXT,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_supplier_interactions_sup ON supplier_interactions(supplier_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_supplier_interactions_msgid ON supplier_interactions(supplier_id, message_id);
        "#,
    ),
    (
        91,
        // A note on the transaction itself (R-256). Until now the only note box in the
        // booking sheet belonged to a deal ALLOCATION (`bank_allocation.note`): it was
        // written only by Allocate and did not exist for a loan or an expense, so a note
        // typed anywhere else was discarded when the sheet closed.
        //
        // Nullable with a default, never NOT NULL (sync-engine §10.1/§10.2). Mirrored in
        // clienthub-api (schema.sql + sync.rs ensure_meta_tables); the server must be
        // DEPLOYED FIRST or apply_upsert logs SCHEMA DRIFT and drops the note out of
        // every bank_txn event.
        r#"
        ALTER TABLE bank_txn ADD COLUMN note TEXT DEFAULT '';
        "#,
    ),
    (
        92,
        // R-264: a form can collect supplier details instead of customer leads.
        // 'clients' | 'suppliers'. Synced (forms is in ALLOWED_TABLES) -- the server
        // schema and its best-effort ALTER list need the same column.
        r#"
        ALTER TABLE forms ADD COLUMN collects TEXT NOT NULL DEFAULT 'clients';
        "#,
    ),
    (
        93,
        // R-274: a recurring newsletter pins a weekday (0 = Monday … 6 = Sunday, weekly only;
        // -1 = not pinned) and a minute, both Central time, and a send can release
        // batch_per_hour recipients an hour instead of the whole list at once (0).
        // Nullable with a default (sync-engine §10.1/§10.2). Mirrored in clienthub-api
        // (schema.sql + sync.rs ALTER list) — the server must be DEPLOYED FIRST.
        r#"
        ALTER TABLE newsletter_schedules ADD COLUMN send_weekday INTEGER DEFAULT -1;
        ALTER TABLE newsletter_schedules ADD COLUMN send_minute INTEGER DEFAULT 0;
        ALTER TABLE newsletter_schedules ADD COLUMN batch_per_hour INTEGER DEFAULT 0;
        ALTER TABLE scheduled_sends ADD COLUMN batch_per_hour INTEGER DEFAULT 0;
        "#,
    ),
    (
        94,
        // R-277: freight tracking from Priority1 update emails (shipments.rs). One row per
        // shipment, keyed by whichever of BOL / PRO / shipment number the mail carries;
        // `deal_flow_id` empty = not attached to a deal yet. `events_json` is the timeline.
        // Synced (sync.rs ALLOWED_TABLES, netsync SNAPSHOT_TABLES) and mirrored in
        // clienthub-api (schema.sql + ALLOWED_TABLES / PUSHABLE / SNAPSHOT_TABLES) — the
        // server must be DEPLOYED FIRST or every shipment push is rejected as an unknown table.
        r#"
        CREATE TABLE IF NOT EXISTS shipments (
            id TEXT PRIMARY KEY,
            deal_flow_id TEXT DEFAULT '',
            broker TEXT DEFAULT 'Priority1',
            shipment_number TEXT DEFAULT '',
            bol TEXT DEFAULT '',
            pro TEXT DEFAULT '',
            pickup_number TEXT DEFAULT '',
            refs_json TEXT DEFAULT '[]',
            carrier TEXT DEFAULT '',
            status TEXT DEFAULT '',
            stage TEXT DEFAULT '',
            origin TEXT DEFAULT '',
            destination TEXT DEFAULT '',
            last_location TEXT DEFAULT '',
            last_note TEXT DEFAULT '',
            last_update_at TEXT DEFAULT '',
            details_url TEXT DEFAULT '',
            events_json TEXT DEFAULT '[]',
            dismissed INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_shipments_deal ON shipments(deal_flow_id);
        CREATE INDEX IF NOT EXISTS idx_shipments_bol ON shipments(bol);
        "#,
    ),
    (
        95,
        // R-278: what the Inbox tab reads. The tab used to show only what its own Scan button
        // returned, and the background IDLE watcher had nearly always consumed the UID cursor
        // first, so it sat empty while mail arrived. Every scan (watcher included) now writes
        // here. DEVICE-LOCAL, never synced: each device reads its own mailboxes, and it is a
        // copy of mail that lives in the mailbox — never the only copy of anything.
        r#"
        CREATE TABLE IF NOT EXISTS inbox_messages (
            id TEXT PRIMARY KEY,
            inbox TEXT DEFAULT '',
            uid INTEGER DEFAULT 0,
            message_id TEXT,
            from_addr TEXT DEFAULT '',
            from_name TEXT,
            to_json TEXT DEFAULT '[]',
            subject TEXT DEFAULT '',
            body_text TEXT DEFAULT '',
            body_html TEXT,
            date TEXT,
            has_attachments INTEGER DEFAULT 0,
            cached_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_inbox_messages_date ON inbox_messages(date);
        "#,
    ),
    (
        96,
        // R-279: the dates a deal had before a Priority1 shipment started setting them, kept on
        // the shipment so taking it off the deal can hand them back. JSON {deal, pickup,
        // delivery, direct}; '' = none held. Synced — clienthub-api adds the same column.
        r#"
        ALTER TABLE shipments ADD COLUMN deal_dates_before TEXT DEFAULT '';
        "#,
    ),
    (
        97,
        // R-326: stock Jack physically holds (warehouse.rs). One row per product; its
        // sections (a team, a size, a colour) live in `sections_json` as
        // [{id, name, boxes, per_box}], so units = boxes x per_box and nothing stores a
        // total that could disagree with them. `log_json` is the movement history, newest
        // first, capped. NOT an inventory lot: nothing here reaches the storefront.
        // Synced (sync.rs ALLOWED_TABLES, netsync SNAPSHOT_TABLES) and mirrored in
        // clienthub-api (schema.sql + ALLOWED_TABLES / PUSHABLE / SNAPSHOT_TABLES) — the
        // server must be DEPLOYED FIRST or every push is rejected as an unknown table.
        r#"
        CREATE TABLE IF NOT EXISTS warehouse_items (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            section_label TEXT DEFAULT 'Section',
            sections_json TEXT DEFAULT '[]',
            boxes_per_pallet INTEGER DEFAULT 0,
            unit_price REAL DEFAULT 0,
            notes TEXT DEFAULT '',
            log_json TEXT DEFAULT '[]',
            archived INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        "#,
    ),
    (
        98,
        // R-327 / R-328: box sizes are declared once per product (`box_types_json`,
        // [{id, name, per_box}]) and each section counts boxes BY size plus loose units, because
        // a real sheet packs one team in five sizes. Pallets are measured in units, since a
        // box count means nothing when boxes differ. `boxes_per_pallet` stays, read only to
        // carry an R-326 product over (warehouse.rs map_row). clienthub-api adds the same two
        // columns (sync.rs ALTER list) and must be deployed first.
        r#"
        ALTER TABLE warehouse_items ADD COLUMN box_types_json TEXT DEFAULT '[]';
        ALTER TABLE warehouse_items ADD COLUMN units_per_pallet INTEGER DEFAULT 0;
        "#,
    ),
    (
        99,
        // R-330: the warehouse map. One row per map — a floor of pallet spots or a run of
        // shelving (bays by levels) — with only the spots that say something in
        // `cells_json` ([{r, c, item_id, section_id, label, fill 0..4, note, aisle}], cleaned by
        // warehouse_core::clean_layout). Synced (sync.rs ALLOWED_TABLES, netsync
        // SNAPSHOT_TABLES) and mirrored in clienthub-api — the server must be deployed first.
        r#"
        CREATE TABLE IF NOT EXISTS warehouse_layouts (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            kind TEXT DEFAULT 'pallets',
            rows INTEGER DEFAULT 1,
            cols INTEGER DEFAULT 1,
            cells_json TEXT DEFAULT '[]',
            notes TEXT DEFAULT '',
            archived INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        "#,
    ),
    (
        100,
        // R-332 / R-333: everything about a map beyond its spots — rows of their own lengths,
        // row titles, doors in the walls, short names, and shelves standing on a pallet floor —
        // as one JSON column (warehouse_core::LayoutShape). Its own column so a client that
        // predates it saves the spots without wiping any of it. clienthub-api adds the same
        // column (sync.rs ALTER list) and must be deployed first.
        r#"
        ALTER TABLE warehouse_layouts ADD COLUMN shape_json TEXT DEFAULT '{}';
        "#,
    ),
    (
        101,
        // R-340: the boxes recorded on each pallet spot and shelf level of a map
        // (warehouse_core::MapStock), live — a move that takes boxes off a team takes them off
        // its places, and a put-back returns them. Its own column, written place by place, so a
        // whole-map save never puts back boxes another device has taken off. clienthub-api
        // adds the same column (sync.rs ALTER list) and must be deployed first.
        r#"
        ALTER TABLE warehouse_layouts ADD COLUMN stock_json TEXT DEFAULT '{}';
        "#,
    ),
    (
        102,
        // R-346: a product's pallet (footprint, deck, the most it may stand) and each box size's
        // measurements (pallet_fit::PalletSetup), which the pallet fitter works from. Its own
        // column, so a device that does not know it can never wipe it with a whole-product save.
        // clienthub-api adds the same column (sync.rs ALTER list) and must be deployed first.
        r#"
        ALTER TABLE warehouse_items ADD COLUMN pallet_json TEXT DEFAULT '{}';
        "#,
    ),
    (
        103,
        // R-347/R-348: the pallets of an order (an invoice), one row each — what is on it
        // (`lines_json`, pallet_fit::PalletLine), its picture (`plan_json`, pallet_fit::PalletPlan,
        // '' when unmeasured), the link its QR code opens (`token`) and the order's passcode
        // (the same on every pallet of the order; '' for none). Removed pallets are archived.
        // Synced (sync.rs ALLOWED_TABLES, netsync SNAPSHOT_TABLES) and mirrored in clienthub-api,
        // which must be deployed first.
        r#"
        CREATE TABLE IF NOT EXISTS warehouse_pallets (
            id TEXT PRIMARY KEY,
            invoice_id TEXT DEFAULT '',
            item_id TEXT DEFAULT '',
            number INTEGER DEFAULT 0,
            lines_json TEXT DEFAULT '[]',
            plan_json TEXT DEFAULT '',
            token TEXT DEFAULT '',
            passcode TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            archived INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_warehouse_pallets_invoice ON warehouse_pallets(invoice_id);
        "#,
    ),
    (
        105,
        // R-402: the one category and the one brand Jack gives a closed deal, read by Analytics'
        // Revenue by category and Revenue by brand. Empty means not set, and the deal is guessed
        // (deal_label.rs). Ordinary synced deal_flows columns, mirrored in clienthub-api
        // schema.sql and its sync.rs ALTER list, which must be deployed first. 104 is R-400's,
        // which agreed to renumber to 106 because this ships first. Never put a semicolon
        // inside a comment here, the runner splits on it.
        r#"
        ALTER TABLE deal_flows ADD COLUMN category TEXT DEFAULT '';
        ALTER TABLE deal_flows ADD COLUMN brand TEXT DEFAULT '';
        "#,
    ),
    (
        106,
        // R-400: freight bookings, one per truck (a deal can have several), written by the
        // Logistics screen on the server and read here. A live booking is archived = 0 and not
        // cancelled. paid_amount NULL means not paid yet, a number (0 included) is the exact amount
        // the carrier was paid, and it is the deal's shipping leg. Also deal_flows.shipping_cost,
        // the shipping leg as recorded at the last completion or resync (NULL on every deal
        // recorded before R-400). Synced (sync.rs ALLOWED_TABLES, netsync SNAPSHOT_TABLES), and
        // mirrored in clienthub-api schema.sql plus its sync.rs ALTER list, which must be
        // deployed first. booked_at is the day the freight was first confirmed booked, set once
        // by the server and never cleared. logistics_payouts (R-401) is the logistics payee's pay
        // record, server-authored like freight_bookings. This is 106 because R-402 owns 105.
        // Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        CREATE TABLE IF NOT EXISTS freight_bookings (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            deal_flow_id TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'requested',
            booked_at TEXT DEFAULT '',
            request_note TEXT DEFAULT '',
            pickup_name TEXT DEFAULT '', pickup_address TEXT DEFAULT '',
            pickup_date TEXT DEFAULT '', pickup_window TEXT DEFAULT '',
            pickup_contact TEXT DEFAULT '', pickup_phone TEXT DEFAULT '', pickup_notes TEXT DEFAULT '',
            delivery_name TEXT DEFAULT '', delivery_address TEXT DEFAULT '',
            delivery_date TEXT DEFAULT '', delivery_window TEXT DEFAULT '',
            delivery_contact TEXT DEFAULT '', delivery_phone TEXT DEFAULT '', delivery_notes TEXT DEFAULT '',
            delivered_at TEXT DEFAULT '',
            carrier TEXT DEFAULT '', broker TEXT DEFAULT '', service TEXT DEFAULT '', equipment TEXT DEFAULT '',
            bol TEXT DEFAULT '', pro TEXT DEFAULT '', pickup_number TEXT DEFAULT '', reference TEXT DEFAULT '', tracking_url TEXT DEFAULT '',
            driver_name TEXT DEFAULT '', driver_phone TEXT DEFAULT '', truck_number TEXT DEFAULT '', trailer_number TEXT DEFAULT '',
            pallets TEXT DEFAULT '', pieces TEXT DEFAULT '', weight_lbs TEXT DEFAULT '', freight_class TEXT DEFAULT '',
            dimensions TEXT DEFAULT '', commodity TEXT DEFAULT '', accessorials TEXT DEFAULT '',
            quoted_cost REAL,
            paid_amount REAL,
            paid_at TEXT DEFAULT '', paid_method TEXT DEFAULT '', paid_note TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            created_by TEXT DEFAULT '', created_by_name TEXT DEFAULT '',
            updated_by TEXT DEFAULT '', updated_by_name TEXT DEFAULT '',
            archived INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_freight_bookings_deal ON freight_bookings(deal_flow_id);
        CREATE INDEX IF NOT EXISTS idx_freight_bookings_org ON freight_bookings(org_id);
        ALTER TABLE deal_flows ADD COLUMN shipping_cost REAL;
        CREATE TABLE IF NOT EXISTS logistics_payouts (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            payee_id TEXT NOT NULL DEFAULT '',
            payee_name TEXT DEFAULT '',
            pay_date TEXT NOT NULL DEFAULT '',
            period_start TEXT DEFAULT '', period_end TEXT DEFAULT '',
            amount REAL NOT NULL DEFAULT 0,
            lines_json TEXT DEFAULT '[]',
            method TEXT DEFAULT '', reference TEXT DEFAULT '', note TEXT DEFAULT '',
            paid_at TEXT DEFAULT '',
            created_by TEXT DEFAULT '', created_by_name TEXT DEFAULT '',
            archived INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_logistics_payouts_org ON logistics_payouts(org_id);
        "#,
    ),
    (
        107,
        // R-449: Bills, the money that leaves on a schedule (rent, insurance, a car note). A bill
        // is a schedule plus the words its payments carry in the bank (payee_match) and an amount
        // band, amount 0 meaning it varies. bill_payments links a bill to the bank_txn that paid
        // one of its due dates, its id is made from the bill and the bank row so two devices that
        // link the same payment write one row. A link is never deleted, an unlinked payment is
        // status rejected and a bill is archived, never deleted. bank_txn and bank_allocation are
        // never touched by a bill. logo is a small data URL, at most 40000 characters. Both
        // tables are authored by every device, so they are synced (sync.rs ALLOWED_TABLES,
        // netsync SNAPSHOT_TABLES and key_tables) and mirrored in clienthub-api (schema.sql, its
        // sync.rs lists), which must be deployed first. Every column has a default so a create
        // event can never be dropped for a missing one. Never put a semicolon inside a comment
        // here, the runner splits on it.
        r#"
        CREATE TABLE IF NOT EXISTS bills (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            name TEXT NOT NULL DEFAULT '',
            payee_match TEXT NOT NULL DEFAULT '',
            amount REAL NOT NULL DEFAULT 0,
            tolerance_pct REAL NOT NULL DEFAULT 10,
            cadence TEXT NOT NULL DEFAULT 'monthly',
            anchor_date TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT '',
            method TEXT NOT NULL DEFAULT '',
            website TEXT NOT NULL DEFAULT '',
            logo TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            created_by TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_bills_org ON bills(org_id);
        CREATE TABLE IF NOT EXISTS bill_payments (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL DEFAULT 'org_default',
            bill_id TEXT NOT NULL DEFAULT '',
            bank_txn_id TEXT NOT NULL DEFAULT '',
            period TEXT NOT NULL DEFAULT '',
            amount REAL NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'auto',
            created_by TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_bill_payments_bill ON bill_payments(bill_id);
        CREATE INDEX IF NOT EXISTS idx_bill_payments_txn ON bill_payments(bank_txn_id);
        "#,
    ),
    (
        108,
        // R-452: a truck that picks up at more than one place. The pickups after the first, as a
        // JSON array of {name, address, window, contact, phone, notes}; the first stays in the
        // pickup_* columns. Server-authored like the rest of the row (clienthub-api sync.rs adds
        // the same column to the mirror).
        r#"
        ALTER TABLE freight_bookings ADD COLUMN extra_pickups TEXT DEFAULT '[]';
        "#,
    ),
    (
        109,
        // R-458: a truck marked urgent, and the files on it (BOLs, rate confirmations) as a JSON
        // list of {id, name, mime, size, by, at}. The bytes stay sealed on the server and are
        // fetched over /api/logistics. Server-authored (clienthub-api sync.rs adds the same columns).
        r#"
        ALTER TABLE freight_bookings ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE freight_bookings ADD COLUMN files TEXT DEFAULT '[]';
        "#,
    ),
    (
        110,
        // R-459: logistics runs quote first. A truck now starts as a quote the team asks for and
        // logistics answers (quote_amount, quote_note, quoted_at, quoted_by_name), the amount goes
        // on the invoice (quote_invoiced_at, quote_invoiced_amount) and the team sends it to book
        // (sent_to_book_at). Every truck carries a load number the server mints like an invoice
        // number, the carrier it uses (carrier_id, the name stays in carrier), appointment and
        // actual pickup and delivery times as HH:MM beside the existing dates, a dock door at each
        // end, who confirmed the pickup number with the warehouse, and the day the carrier must
        // be paid. Server-authored like the rest of the row (clienthub-api schema.sql and its sync.rs
        // add the same columns). Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        ALTER TABLE freight_bookings ADD COLUMN load_number TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN quote_amount REAL;
        ALTER TABLE freight_bookings ADD COLUMN quote_note TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN quoted_at TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN quoted_by_name TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN quote_invoiced_at TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN quote_invoiced_amount REAL;
        ALTER TABLE freight_bookings ADD COLUMN sent_to_book_at TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN carrier_id TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN pickup_appt_time TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN picked_up_at TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN picked_up_time TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN delivery_appt_time TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN delivered_time TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN pickup_dock TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN delivery_dock TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN pickup_number_confirmed_at TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN pickup_number_confirmed_by TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN pay_due_date TEXT DEFAULT '';
        "#,
    ),
    (
        111,
        // R-464 and R-465: the flow before a truck is booked, and the logistics person's markup.
        // shipping_charge says how the customer pays for the freight ('' not decided, 'invoice' on
        // the invoice, 'own' we pay it ourselves). book_override_at and book_override_by stamp a
        // load sent to book before the invoice was sent and paid. quote_cost is the carrier cost a
        // quote was built on, markup_pct and markup_amount the markup on top of it (the quote is
        // cost plus markup), markup_by_name and markup_at who set the percentage and when.
        // Server-authored like the rest of the row (clienthub-api schema.sql and its sync.rs add
        // the same columns with the same names and types). Never put a semicolon inside a comment
        // here, the runner splits on it.
        r#"
        ALTER TABLE freight_bookings ADD COLUMN shipping_charge TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN book_override_at TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN book_override_by TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN quote_cost REAL;
        ALTER TABLE freight_bookings ADD COLUMN markup_pct REAL;
        ALTER TABLE freight_bookings ADD COLUMN markup_amount REAL;
        ALTER TABLE freight_bookings ADD COLUMN markup_by_name TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN markup_at TEXT DEFAULT '';
        "#,
    ),
    (
        112,
        // R-468: a Tie out row Jack hid because it does not matter. It only takes the row off the
        // Tie out list, it changes no figure, and Show again puts it back. Nullable with a default,
        // never NOT NULL (sync-engine 10.1 and 10.2). Mirrored in clienthub-api (schema.sql and the
        // sync.rs ensure_meta_tables backfill), which must be DEPLOYED FIRST or apply_upsert drops
        // the flag out of every bank_txn event as SCHEMA DRIFT. Must ship after migration 111, the
        // runner skips any number below the highest one applied. Never put a semicolon inside a
        // comment here, the runner splits on it.
        r#"
        ALTER TABLE bank_txn ADD COLUMN tie_out_hidden INTEGER DEFAULT 0;
        "#,
    ),
    (
        113,
        // R-513: the supplier invoice files on a deal. `files` is the LIST of files (the bytes
        // live in the server's deal_flow_files table and are fetched by route); it syncs like
        // every deal_flows column. Mirrored in clienthub-api (schema.sql and the sync.rs backfill),
        // which must be DEPLOYED FIRST or apply_upsert drops the list out of every deal-flow event
        // as SCHEMA DRIFT. Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        ALTER TABLE deal_flows ADD COLUMN files TEXT NOT NULL DEFAULT '[]';
        "#,
    ),
    (
        114,
        // R-519: a delivery coming in, its manifest as read (case_core::LoadLine in lines_json),
        // and every case received, one row each so two devices receiving at once never overwrite
        // each other. Removed rows are archived. Synced (sync.rs ALLOWED_TABLES, netsync
        // SNAPSHOT_TABLES) and mirrored in clienthub-api schema.sql, which must be deployed
        // first. Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        CREATE TABLE IF NOT EXISTS warehouse_loads (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            source TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            lines_json TEXT DEFAULT '[]',
            archived INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE TABLE IF NOT EXISTS warehouse_cases (
            id TEXT PRIMARY KEY,
            load_id TEXT NOT NULL,
            pallet INTEGER DEFAULT 1,
            number INTEGER DEFAULT 1,
            contents_json TEXT DEFAULT '[]',
            notes TEXT DEFAULT '',
            archived INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_warehouse_cases_load ON warehouse_cases(load_id);
        "#,
    ),
    (
        115,
        // R-519 phase 2: the pairs an order took from a delivery (case_core::Out), one row per
        // invoice and delivery, written once and only ever marked undone (Put back). What is left
        // is received less every live out, never stored. Synced (sync.rs ALLOWED_TABLES, netsync
        // SNAPSHOT_TABLES) and mirrored in clienthub-api schema.sql, which must be deployed
        // first. Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        CREATE TABLE IF NOT EXISTS warehouse_load_outs (
            id TEXT PRIMARY KEY,
            load_id TEXT NOT NULL,
            invoice_id TEXT DEFAULT '',
            reference TEXT DEFAULT '',
            note TEXT DEFAULT '',
            takes_json TEXT DEFAULT '[]',
            pairs INTEGER DEFAULT 0,
            cost_total REAL DEFAULT 0,
            undone INTEGER DEFAULT 0,
            undone_at TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_warehouse_load_outs_load ON warehouse_load_outs(load_id);
        "#,
    ),
    (
        116,
        // R-535: a delivery's pallets as records (where each stands, full or not), one row per pallet,
        // id pal-load_id-number so two devices starting one pallet write one row, and a delivery row
        // that is loose items on a pallet rather than a box (kind loose, number 0). Synced (sync.rs
        // ALLOWED_TABLES, netsync SNAPSHOT_TABLES) and mirrored in clienthub-api schema.sql and its
        // sync.rs ALTER list, which must be deployed first. Never put a semicolon inside a comment
        // here, the runner splits on it.
        r#"
        CREATE TABLE IF NOT EXISTS warehouse_load_pallets (
            id TEXT PRIMARY KEY,
            load_id TEXT NOT NULL,
            number INTEGER NOT NULL DEFAULT 1,
            location TEXT DEFAULT '',
            closed INTEGER DEFAULT 0,
            note TEXT DEFAULT '',
            archived INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_warehouse_load_pallets_load ON warehouse_load_pallets(load_id);
        ALTER TABLE warehouse_cases ADD COLUMN kind TEXT DEFAULT 'box';
        "#,
    ),
    (
        117,
        // R-488: a buy, what one warehouse product (item_id) or one delivery (load_id) cost, and the
        // orders taken from it. The shares are worked out by buy_core.rs (byte-identical on the
        // server), never stored: an order holds its count, a typed goods share (NULL is worked out)
        // and whether its deal kept its own typed cost. Synced (sync.rs ALLOWED_TABLES, netsync
        // SNAPSHOT_TABLES) and mirrored in clienthub-api schema.sql, which must be deployed first.
        // Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        CREATE TABLE IF NOT EXISTS warehouse_buys (
            id TEXT PRIMARY KEY,
            item_id TEXT DEFAULT '',
            load_id TEXT DEFAULT '',
            name TEXT DEFAULT '',
            supplier_id TEXT DEFAULT '',
            supplier_name TEXT DEFAULT '',
            units_bought REAL DEFAULT 0,
            goods_total REAL DEFAULT 0,
            ship_total REAL DEFAULT 0,
            notes TEXT DEFAULT '',
            archived INTEGER DEFAULT 0,
            archived_at TEXT DEFAULT '',
            created_by TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE TABLE IF NOT EXISTS warehouse_buy_orders (
            id TEXT PRIMARY KEY,
            buy_id TEXT NOT NULL,
            invoice_id TEXT NOT NULL,
            count REAL DEFAULT 0,
            goods_typed REAL,
            own_cost INTEGER DEFAULT 0,
            undone INTEGER DEFAULT 0,
            undone_at TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_warehouse_buy_orders_buy ON warehouse_buy_orders(buy_id);
        "#,
    ),
    (
        118,
        // R-550: the floor plan. A building drawn to scale (warehouse_floors, one row per building,
        // its doors and rooms in shape_json as floor_core::FloorShape) and where each delivery pallet
        // stands on one (four columns on warehouse_load_pallets, written together by a place and
        // never by a pallet's own create, so a device that has not seen a placement cannot blank
        // it). Synced (sync.rs ALLOWED_TABLES, netsync SNAPSHOT_TABLES) and mirrored in clienthub-api
        // schema.sql and its sync.rs ALTER list, which must be deployed first. Never put a semicolon
        // inside a comment here, the runner splits on it.
        r#"
        CREATE TABLE IF NOT EXISTS warehouse_floors (
            id TEXT PRIMARY KEY,
            name TEXT DEFAULT '',
            width REAL DEFAULT 0,
            depth REAL DEFAULT 0,
            shape_json TEXT DEFAULT '{}',
            archived INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        ALTER TABLE warehouse_load_pallets ADD COLUMN floor_id TEXT DEFAULT '';
        ALTER TABLE warehouse_load_pallets ADD COLUMN x REAL DEFAULT 0;
        ALTER TABLE warehouse_load_pallets ADD COLUMN y REAL DEFAULT 0;
        ALTER TABLE warehouse_load_pallets ADD COLUMN turned INTEGER DEFAULT 0;
        "#,
    ),
    (
        119,
        // R-551: a truck can bring a buy in. buy_id is the buy (warehouse_buys.id) a truck brings in,
        // with deal_flow_id empty on such a truck, and bank_txn_id is the bank row that paid its carrier
        // (always empty on a deal's truck, whose links are bank_allocation rows named by the load code).
        // Both are written only by the server, like every freight_bookings column, and reach this
        // device through sync (the heal generation 12 restores them on a device that already holds
        // the rows). Mirrored in clienthub-api schema.sql and its sync.rs ALTER list, which must be
        // deployed first. Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        ALTER TABLE freight_bookings ADD COLUMN buy_id TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN bank_txn_id TEXT DEFAULT '';
        "#,
    ),
    (
        120,
        // R-554: a box's code, written on the carton in sharpie (set when the box is made, never changed
        // by the app afterwards), and how a pallet's boxes stack: rows (layers) of per_layer boxes, 0 when
        // not said. Synced like the rest of both rows, and mirrored in clienthub-api schema.sql and its
        // sync.rs ALTER list, which must be deployed first. Heal generation 13 restores them on a device
        // that already holds the rows. Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        ALTER TABLE warehouse_cases ADD COLUMN code TEXT DEFAULT '';
        ALTER TABLE warehouse_load_pallets ADD COLUMN layers INTEGER DEFAULT 0;
        ALTER TABLE warehouse_load_pallets ADD COLUMN per_layer INTEGER DEFAULT 0;
        "#,
    ),
    (
        121,
        // R-564: a manifest read once, kept, and sent on. manifests holds one row per saved manifest, with
        // its lines and its rolled up products in lines_json and products_json: a manifest is written once
        // by one person, so one column each is one sync event, where a row per line would be thousands
        // (9,000 lines is 9,000 events). manifest_rules are the rules Jack set (a word, a brand or a UPC
        // prefix to a category) and manifest_column_maps remember how a supplier's header was read. The
        // stored file is a relative path in file_ref under the sync media folder. Every column is nullable
        // with a default so a partial create event cannot be swallowed. Synced (sync.rs ALLOWED_TABLES,
        // netsync SNAPSHOT_TABLES) and mirrored in clienthub-api schema.sql, PUSHABLE and ORG_TABLES, which
        // must be deployed first. Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        CREATE TABLE IF NOT EXISTS manifests (
            id TEXT PRIMARY KEY,
            name TEXT DEFAULT '',
            supplier TEXT DEFAULT '',
            source_name TEXT DEFAULT '',
            file_ref TEXT DEFAULT '',
            pages_json TEXT DEFAULT '[]',
            sections_json TEXT DEFAULT '[]',
            column_map_json TEXT DEFAULT '{}',
            options_json TEXT DEFAULT '{}',
            totals_json TEXT DEFAULT '{}',
            stated_json TEXT DEFAULT '{}',
            ask REAL DEFAULT 0,
            status TEXT DEFAULT 'saved',
            lot_id TEXT DEFAULT '',
            load_id TEXT DEFAULT '',
            lines_json TEXT DEFAULT '[]',
            products_json TEXT DEFAULT '[]',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            archived INTEGER DEFAULT 0,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE TABLE IF NOT EXISTS manifest_rules (
            id TEXT PRIMARY KEY,
            kind TEXT DEFAULT '',
            pattern TEXT DEFAULT '',
            category TEXT DEFAULT '',
            brand TEXT DEFAULT '',
            source TEXT DEFAULT '',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            archived INTEGER DEFAULT 0,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE TABLE IF NOT EXISTS manifest_column_maps (
            id TEXT PRIMARY KEY,
            signature TEXT DEFAULT '',
            name TEXT DEFAULT '',
            map_json TEXT DEFAULT '{}',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            archived INTEGER DEFAULT 0,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_manifests_updated ON manifests(updated_at);
        CREATE INDEX IF NOT EXISTS idx_manifest_column_maps_sig ON manifest_column_maps(signature);
        "#,
    ),
    (
        122,
        // R-568: receiving by scanning. item_codes is the company's barcodes, each matched once to a brand,
        // style, colour and size (how: sheet, list or matched), found by its code, so a barcode matched on one
        // truck is known on every truck after. warehouse_cases.unmatched_json holds the units scanned into a
        // box whose barcode is not matched yet, as {barcode: units}, and warehouse_loads.unit says whether a
        // delivery counts pairs or units. Every column is nullable with a default so a partial create event
        // cannot be swallowed. Synced (sync.rs ALLOWED_TABLES, netsync SNAPSHOT_TABLES, heal generation 15)
        // and mirrored in clienthub-api schema.sql, its sync.rs ALTER list, PUSHABLE and ORG_TABLES, which
        // must be deployed first. Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        CREATE TABLE IF NOT EXISTS item_codes (
            id TEXT PRIMARY KEY,
            code TEXT NOT NULL DEFAULT '',
            brand TEXT DEFAULT '',
            style TEXT DEFAULT '',
            color TEXT DEFAULT '',
            color_name TEXT DEFAULT '',
            description TEXT DEFAULT '',
            size TEXT DEFAULT '',
            how TEXT DEFAULT '',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            archived INTEGER DEFAULT 0,
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_item_codes_code ON item_codes(code);
        ALTER TABLE warehouse_cases ADD COLUMN unmatched_json TEXT DEFAULT '{}';
        ALTER TABLE warehouse_loads ADD COLUMN unit TEXT DEFAULT '';
        "#,
    ),
    (
        123,
        // R-579: one row per imported bank statement (its account, period, beginning and ending balance),
        // so Check books can say which months have a statement posted and hold the ledger's net for the
        // period to the statement's. Written by bank_import::persist_statement with a deterministic id
        // (account and period end), so re-importing updates the record. Every column nullable with a
        // default so a partial create event cannot be swallowed. Synced (sync.rs ALLOWED_TABLES, netsync
        // SNAPSHOT_TABLES, heal generation 16) and mirrored in clienthub-api schema.sql, its sync.rs ALTER
        // list, PUSHABLE and ORG_TABLES, which must be deployed first.
        r#"
        CREATE TABLE IF NOT EXISTS bank_statement (
            id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL DEFAULT '',
            period_start TEXT NOT NULL DEFAULT '',
            period_end TEXT NOT NULL DEFAULT '',
            beginning REAL NOT NULL DEFAULT 0,
            ending REAL NOT NULL DEFAULT 0,
            row_count INTEGER DEFAULT 0,
            file_name TEXT DEFAULT '',
            format TEXT DEFAULT '',
            imported_at TEXT DEFAULT '',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_bank_statement_account ON bank_statement(account_id, period_end);
        "#,
    ),
    (
        124,
        // R-586/R-587: every transaction the bank offered that did not become a ledger row as the bank
        // states it (declined by a pull, matched away by a statement import, or found by Check against
        // bank), kept until a person answers it. `txn_id` is the bank_txn id the row gets on Import;
        // `bank_json` is what the bank says (the columns Import writes). Never deleted. Synced (sync.rs
        // ALLOWED_TABLES, netsync SNAPSHOT_TABLES, heal generation 17) and mirrored in clienthub-api, which
        // must be deployed first.
        r#"
        CREATE TABLE IF NOT EXISTS bank_declined (
            id TEXT PRIMARY KEY,
            txn_id TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT '',
            reason TEXT NOT NULL DEFAULT '',
            account_id TEXT DEFAULT '',
            posted_at TEXT DEFAULT '',
            amount REAL DEFAULT 0,
            direction TEXT DEFAULT '',
            description TEXT DEFAULT '',
            matched_json TEXT DEFAULT '[]',
            bank_json TEXT DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'open',
            resolved_by TEXT DEFAULT '',
            resolved_at TEXT DEFAULT '',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_bank_declined_status ON bank_declined(status, posted_at);
        "#,
    ),
    (
        125,
        // R-590: which computer feeds each bank account (`own:<account>`) and each computer's last clean pull of it
        // (`seen:<account>:<device>`), so one link per account imports and the others stand by. Synced (sync.rs
        // ALLOWED_TABLES, netsync SNAPSHOT_TABLES, heal generation 18) and mirrored in clienthub-api, which must be
        // deployed first. Settings were tried and do not travel between computers.
        r#"
        CREATE TABLE IF NOT EXISTS bank_feed (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL DEFAULT '',
            account_key TEXT NOT NULL DEFAULT '',
            label TEXT DEFAULT '',
            device TEXT NOT NULL DEFAULT '',
            device_name TEXT DEFAULT '',
            at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        "#,
    ),
    (
        126,
        // R-596: a buy becomes a purchase order. The supplier's invoice (number, date, lines as JSON), the units
        // actually counted in and the day (NULL means not counted yet), a refund owed typed over the worked out
        // one (NULL means worked out from the short), the file name of an attached manifest (nothing is imported),
        // and, for a buy made from a deal flow, that deal and a copy of its money rows for Undo. Written by the
        // buy routes and the server conversion. Synced like the rest of the row (heal generation 19 restores them
        // on a device that already holds the rows) and mirrored in clienthub-api schema.sql and its sync.rs ALTER
        // list, which must be deployed first. Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        ALTER TABLE warehouse_buys ADD COLUMN invoice_no TEXT NOT NULL DEFAULT '';
        ALTER TABLE warehouse_buys ADD COLUMN invoice_date TEXT NOT NULL DEFAULT '';
        ALTER TABLE warehouse_buys ADD COLUMN lines_json TEXT NOT NULL DEFAULT '';
        ALTER TABLE warehouse_buys ADD COLUMN units_received INTEGER;
        ALTER TABLE warehouse_buys ADD COLUMN received_at TEXT NOT NULL DEFAULT '';
        ALTER TABLE warehouse_buys ADD COLUMN refund_owed REAL;
        ALTER TABLE warehouse_buys ADD COLUMN manifest_name TEXT NOT NULL DEFAULT '';
        ALTER TABLE warehouse_buys ADD COLUMN from_deal_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE warehouse_buys ADD COLUMN from_deal_json TEXT NOT NULL DEFAULT '';
        "#,
    ),
    (
        127,
        // R-633: when the buyer was emailed the payment confirmation (the invoice stamped PAID) and the
        // address it went to, both empty until it is sent. Written by invoice::send_payment_confirmation.
        // Synced like the rest of the row and mirrored in clienthub-api schema.sql and its sync.rs ALTER
        // list, which must be deployed first. Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        ALTER TABLE deal_flows ADD COLUMN confirmation_sent_at TEXT DEFAULT '';
        ALTER TABLE deal_flows ADD COLUMN confirmation_sent_to TEXT DEFAULT '';
        "#,
    ),
    (
        128,
        // R-648: the buy whose pallets a delivery holds (made by Receive a load, '' for a delivery of its own),
        // and what a building's last Clear inventory took off the map ('' when there is none), so Undo puts it
        // back. Synced like the rest of the row (heal generation 20 restores them on a device that already holds
        // the rows) and mirrored in clienthub-api schema.sql and its sync.rs ALTER list, which must be deployed
        // first. Never put a semicolon inside a comment here, the runner splits on it.
        r#"
        ALTER TABLE warehouse_loads ADD COLUMN buy_id TEXT DEFAULT '';
        ALTER TABLE warehouse_floors ADD COLUMN cleared_json TEXT DEFAULT '';
        "#,
    ),
    (
        129,
        // R-660: the workspace owner's personal spending, apart from every business table. personal_accounts holds
        // the accounts the owner marked personal (id = owner key, a dot, then the bank_feed account key), and
        // personal_txns their transactions (id = owner key, a dot, then pt_ and the Plaid id, or the bank row it
        // was moved from). Synced (sync.rs ALLOWED_TABLES) but in no SNAPSHOT_TABLES, and the server hands them to
        // the owner only (clienthub-api routes personal.rs, its schema.sql), which must be deployed first.
        r#"
        CREATE TABLE IF NOT EXISTS personal_accounts (
            id TEXT PRIMARY KEY,
            account_key TEXT NOT NULL DEFAULT '',
            label TEXT DEFAULT '',
            institution TEXT DEFAULT '',
            type TEXT DEFAULT '',
            balance REAL,
            available REAL,
            credit_limit REAL,
            balance_at TEXT DEFAULT '',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE TABLE IF NOT EXISTS personal_txns (
            id TEXT PRIMARY KEY,
            account_key TEXT NOT NULL DEFAULT '',
            account_label TEXT DEFAULT '',
            posted_at TEXT DEFAULT '',
            amount REAL NOT NULL DEFAULT 0,
            direction TEXT DEFAULT '',
            description TEXT DEFAULT '',
            merchant TEXT DEFAULT '',
            category TEXT DEFAULT '',
            pending INTEGER DEFAULT 0,
            raw_json TEXT DEFAULT '',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            org_id TEXT NOT NULL DEFAULT 'org_default'
        );
        CREATE INDEX IF NOT EXISTS idx_personal_txns_date ON personal_txns(posted_at);
        "#,
    ),
    (
        130,
        // R-701: the bank's own list, kept (bank_line: one row per posted transaction the bank lists, under the
        // bank's id, with the ledger row it is tied to; a line the bank drops is marked gone, never deleted), and
        // the proof per account per day (bank_proof). Written by Check against bank (bank_proof.rs). On this
        // computer only: in neither sync.rs ALLOWED_TABLES nor any snapshot, because the bank's list belongs to
        // the computer that holds the bank link.
        r#"
        CREATE TABLE IF NOT EXISTS bank_line (
            id TEXT PRIMARY KEY,
            account TEXT NOT NULL DEFAULT '',
            posted_at TEXT NOT NULL DEFAULT '',
            amount REAL NOT NULL DEFAULT 0,
            direction TEXT NOT NULL DEFAULT '',
            memo TEXT NOT NULL DEFAULT '',
            ledger_id TEXT NOT NULL DEFAULT '',
            exact INTEGER NOT NULL DEFAULT 0,
            first_seen TEXT NOT NULL DEFAULT '',
            last_seen TEXT NOT NULL DEFAULT '',
            gone_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_bank_line_account ON bank_line(account, posted_at);
        CREATE INDEX IF NOT EXISTS idx_bank_line_ledger ON bank_line(ledger_id);
        CREATE TABLE IF NOT EXISTS bank_proof (
            account TEXT NOT NULL,
            day TEXT NOT NULL,
            proven INTEGER NOT NULL DEFAULT 0,
            posted INTEGER NOT NULL DEFAULT 0,
            exact INTEGER NOT NULL DEFAULT 0,
            missing INTEGER NOT NULL DEFAULT 0,
            differs INTEGER NOT NULL DEFAULT 0,
            extra INTEGER NOT NULL DEFAULT 0,
            taken_back INTEGER NOT NULL DEFAULT 0,
            drift REAL,
            detail_json TEXT NOT NULL DEFAULT '[]',
            checked_at TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (account, day)
        );
        "#,
    ),
    (
        131,
        // R-715: when a load was marked sold out, '' while it is still selling. While set, the units its orders took
        // less what their buyers came up short by are all it had, and its whole cost is spread over those. Synced
        // (the server's sync.rs ALTER list adds the same column), so heal generation 21 refreshes warehouse_buys.
        r#"
        ALTER TABLE warehouse_buys ADD COLUMN sold_out_at TEXT NOT NULL DEFAULT '';
        "#,
    ),
    (
        132,
        // R-770: the status an invoice had before its linked bank payments marked it paid ('' when they did not), so
        // it can go back if they are taken off (`paid_by_link.rs`). Synced; the server's sync.rs ALTER list adds it.
        r#"
        ALTER TABLE invoices ADD COLUMN paid_by_link TEXT NOT NULL DEFAULT '';
        "#,
    ),
    (
        133,
        // R-784: a cash sale off a pallet, made in Warehouse > Stock. It is an out with no invoice whose `sold_on` is
        // the day of the sale ('' on every other out) and `cash_total` the cash taken. Kept in Warehouse only: it
        // counts on its load (units sold, what it made) and never makes a bank row. Synced (the server's sync.rs
        // ALTER list adds the same columns first), so heal generation 22 refreshes warehouse_load_outs.
        r#"
        ALTER TABLE warehouse_load_outs ADD COLUMN cash_total REAL DEFAULT 0;
        ALTER TABLE warehouse_load_outs ADD COLUMN sold_on TEXT DEFAULT '';
        "#,
    ),
    (
        134,
        // Freight Customer Portal: external customer load requests, customer contact details, and customer payment
        // tracking on freight_bookings. Mirrored in clienthub-api schema.sql and sync.rs (deployed first).
        r#"
        ALTER TABLE freight_bookings ADD COLUMN portal_customer_id TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN customer_name TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN customer_company TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN customer_email TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN customer_phone TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN customer_paid_at TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN customer_paid_amount REAL;
        ALTER TABLE freight_bookings ADD COLUMN customer_paid_method TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN customer_paid_note TEXT DEFAULT '';
        ALTER TABLE freight_bookings ADD COLUMN customer_paid_by TEXT DEFAULT '';
        "#,
    ),
];
