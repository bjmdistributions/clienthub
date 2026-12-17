//! R-590: one bank link per account feeds the books.
//!
//! Jack's Mac and PC each held their own Plaid link to the same bank accounts. Plaid gives one
//! payment a different transaction id on each link, so every payment could arrive twice, and each computer
//! judged copies, retractions and duplicates from its own view. That is how payments went missing, doubled,
//! and were deleted while another computer had booked them. Jack chose "One link per account", and: "the one
//! time link should link to anyone who has finacial access. so my acocuntant and brother admin account can
//! see live feed from the card exactlyt how we have it setup."
//!
//! So each bank account has one feeding computer. Only that computer imports it; every other computer's link
//! for it stands by, and everyone with Financials sees the one feed through sync. Both facts live in the synced
//! `bank_feed` table (settings do not travel between computers): an `own:<account>` row names the feeding
//! computer, and a `seen:<account>:<device>` row is that computer's heartbeat for the account, written after the
//! account's bank pulled cleanly (at most hourly). A standby computer takes over after a day without one.
//!
//! R-779: or as soon as a transaction it saw at the bank has been missing from the books for
//! `WAITING_TAKEOVER_HOURS`, or the feeding computer has been silent that long with one waiting
//! (`bank_waiting.rs`). A day was how long a payment the other computer had already seen could stay out of the
//! books while the feeding computer was closed.
//!
//! An account is the bank (Plaid's institution name) plus the account's last four digits, from Plaid's own
//! fields, so two banks' cards ending in the same digits stay two accounts.

use rusqlite::Connection;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

/// A feeding computer with no clean pull of an account for this long is taken over by a standby one.
pub const TAKEOVER_HOURS: i64 = 24;

/// R-779 (Jack picked two hours, 2026-12-10, and "this should never ever be a singular system based thing"): how
/// long a standby computer waits for the feeding computer once it has seen a transaction at the bank that the
/// books lack. It takes the account over when the feeding computer has been silent this long (its heartbeat is
/// hourly, so two missed heartbeats: off, asleep or cut off from its bank), and also when the transaction itself
/// has waited this long with the feeding computer running, so a payment never depends on one computer's bank
/// link. Never lower than two: one missed heartbeat is a feeding computer merely between pulls, and both would
/// import the account.
pub const WAITING_TAKEOVER_HOURS: i64 = 2;

/// The account key: the bank and the last four digits (the account name when Plaid gives no mask).
pub fn account_key(institution: &str, account: &Value) -> String {
    let mask = account.get("mask").and_then(|v| v.as_str()).unwrap_or("").trim();
    let tail = if mask.is_empty() { account.get("name").and_then(|v| v.as_str()).unwrap_or("").trim() } else { mask };
    format!("{}|{}", institution.trim().to_lowercase(), tail.to_lowercase())
}

/// This computer's id (the sync node id) and a plain name for it.
pub fn device_id() -> String { crate::sync::node_id_hex() }
pub fn device_name() -> String {
    match std::env::consts::OS {
        "macos" => "Mac".into(),
        "windows" => std::env::var("COMPUTERNAME").ok().filter(|s| !s.is_empty())
            .map(|n| format!("Windows PC ({n})")).unwrap_or_else(|| "Windows PC".into()),
        other => other.to_string(),
    }
}

/// One account a computer's bank links serve: its key, its label, and the Plaid account id on this computer.
#[derive(Clone, Debug)]
pub struct Account { pub key: String, pub label: String, pub plaid_id: String, pub item: String }

/// Every depository or credit account this computer's links serve.
pub fn my_accounts(conn: &Connection) -> Vec<Account> {
    let items: Vec<(String, String, String)> = conn
        .prepare("SELECT id, COALESCE(institution,''), COALESCE(accounts_json,'[]') FROM plaid_items")
        .and_then(|mut st| st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map(|it| it.filter_map(|x| x.ok()).collect()))
        .unwrap_or_default();
    let mut out = Vec::new();
    for (item, inst, aj) in items {
        for a in serde_json::from_str::<Vec<Value>>(&aj).unwrap_or_default() {
            if !matches!(a.get("type").and_then(|v| v.as_str()), Some("depository") | Some("credit")) { continue; }
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let mask = a.get("mask").and_then(|v| v.as_str()).unwrap_or("");
            out.push(Account {
                key: account_key(&inst, &a),
                label: if mask.is_empty() { name.to_string() } else { format!("{} \u{00b7}\u{00b7}{}", name, mask) },
                plaid_id: a.get("account_id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                item: item.clone(),
            });
        }
    }
    out
}

fn row(conn: &Connection, id: &str) -> Option<(String, String, String)> {
    conn.query_row("SELECT COALESCE(device,''), COALESCE(device_name,''), COALESCE(at,'') FROM bank_feed WHERE id=?1",
        [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).ok()
}

fn write(conn: &Connection, id: &str, kind: &str, key: &str, label: &str, at: &str) -> Result<(), String> {
    let (device, name) = (device_id(), device_name());
    let mut c = Map::new();
    for (k, v) in [("kind", kind), ("account_key", key), ("label", label), ("device", device.as_str()),
                   ("device_name", name.as_str()), ("at", at), ("updated_at", at)] {
        c.insert(k.into(), Value::String(v.to_string()));
    }
    crate::sync::record_upsert("bank_feed", id, c).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO bank_feed (id, kind, account_key, label, device, device_name, at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?7) \
         ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, account_key=excluded.account_key, label=excluded.label, \
           device=excluded.device, device_name=excluded.device_name, at=excluded.at, updated_at=excluded.updated_at",
        rusqlite::params![id, kind, key, label, device, name, at]).map_err(|e| e.to_string())?;
    Ok(())
}

fn owner_id(key: &str) -> String { format!("own:{key}") }
fn seen_id(key: &str, device: &str) -> String { format!("seen:{key}:{device}") }

fn parse(at: &str) -> Option<chrono::DateTime<chrono::FixedOffset>> { chrono::DateTime::parse_from_rfc3339(at).ok() }

/// Record that this computer pulled the account cleanly just now (at most hourly).
pub fn heartbeat(conn: &Connection, key: &str, label: &str) {
    let now = chrono::Utc::now();
    let id = seen_id(key, &device_id());
    let fresh = row(conn, &id).and_then(|r| parse(&r.2)).is_some_and(|t| now.signed_duration_since(t) < chrono::Duration::hours(1));
    if !fresh { let _ = write(conn, &id, "seen", key, label, &now.to_rfc3339()); }
}

/// Make this computer the one that feeds an account, with a heartbeat so the other computer sees it alive.
pub fn take_over(conn: &Connection, key: &str, label: &str) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    write(conn, &owner_id(key), "owner", key, label, &now)?;
    write(conn, &seen_id(key, &device_id()), "seen", key, label, &now)
}

/// R-827 (Jack, 2026-12-16: "why am i having personal account bleed into the bank transactions for business?"). A
/// card that is not business: marked personal, or removed. The personal mark reaches only the owner's computers, so a
/// computer without it took the card over (R-779) and Check against bank imported its charges back into the books.
/// A `skip:<account>` row is the bank and last four only, synced to every computer, and every computer leaves that
/// card out of the books, the waiting list and Check against bank. Turned off by kind, never deleted: a deleted id
/// cannot come back through sync.
fn skip_id(key: &str) -> String { format!("skip:{key}") }

/// The account keys no computer brings into the books.
pub fn skipped_keys(conn: &Connection) -> HashSet<String> {
    conn.prepare("SELECT account_key FROM bank_feed WHERE kind='skip' AND account_key<>''")
        .and_then(|mut st| st.query_map([], |r| r.get::<_, String>(0)).map(|it| it.filter_map(|x| x.ok()).collect()))
        .unwrap_or_default()
}

/// Every account on the skip list with the name it was put there under.
pub fn skipped(conn: &Connection) -> Vec<(String, String)> {
    conn.prepare("SELECT account_key, COALESCE(label,'') FROM bank_feed WHERE kind='skip' AND account_key<>''")
        .and_then(|mut st| st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map(|it| it.filter_map(|x| x.ok()).collect()))
        .unwrap_or_default()
}

/// Put a card on the skip list (nothing is written when it is already there).
pub fn skip(conn: &Connection, key: &str, label: &str) -> Result<(), String> {
    if key.trim().is_empty() || skipped_keys(conn).contains(key) { return Ok(()); }
    write(conn, &skip_id(key), "skip", key, label, &chrono::Utc::now().to_rfc3339())
}

/// Take a card off the skip list: its transactions reach the books again from the next pull.
pub fn unskip(conn: &Connection, key: &str) -> Result<(), String> {
    if !skipped_keys(conn).contains(key) { return Ok(()); }
    let label = conn.query_row("SELECT COALESCE(label,'') FROM bank_feed WHERE id=?1", [skip_id(key)], |r| r.get::<_, String>(0))
        .unwrap_or_default();
    write(conn, &skip_id(key), "skip_off", key, &label, &chrono::Utc::now().to_rfc3339())
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Decision { Feed, Claim, Standby }

/// Pure decision for one account.
/// - `owner_device`: the recorded feeding computer, if any;
/// - `owner_silent_hours`: hours since the later of its last clean pull of the account and its claim;
/// - `pulled_ok`: this computer's pull from the server worked, so it sees every claim made elsewhere;
/// - `waiting_hours`: this computer has seen a transaction of the account at the bank that the books lack, and
///   how many hours the longest-waiting one has waited (R-779); None when nothing is waiting.
/// With no owner and no successful pull, this computer imports as before but claims nothing.
pub fn decide(owner_device: Option<&str>, me: &str, owner_silent_hours: i64, pulled_ok: bool, waiting_hours: Option<i64>) -> Decision {
    let overdue = waiting_hours.is_some_and(|h| h >= WAITING_TAKEOVER_HOURS || owner_silent_hours >= WAITING_TAKEOVER_HOURS);
    match owner_device {
        Some(d) if d == me => Decision::Feed,
        Some(_) if pulled_ok && owner_silent_hours >= TAKEOVER_HOURS => Decision::Claim,
        Some(_) if pulled_ok && overdue => Decision::Claim,
        Some(_) => Decision::Standby,
        None if pulled_ok => Decision::Claim,
        None => Decision::Feed,
    }
}

/// What this pull may import: the accounts this computer feeds (by key), the takeovers it made (for a catch-up
/// check), a sentence for each takeover for the bank health strip, and the accounts this computer feeds but has
/// not pulled for `WAITING_TAKEOVER_HOURS` while it cannot reach the server (`paused`): the other computer may have
/// taken them over (R-779: after two hours, no longer a day), so their bank waits, cursor unmoved, until this
/// computer can see. `waiting` is the accounts this computer holds an unimported transaction for, with the hours
/// the longest-waiting one has waited (`bank_waiting::hours_by_account`).
pub struct Fed { pub keys: HashSet<String>, pub took_over: Vec<String>, pub notes: Vec<String>, pub paused: HashSet<String> }

pub fn decide_all(conn: &Connection, mine: &[Account], pulled_ok: bool, waiting: &HashMap<String, i64>) -> Fed {
    let me = device_id();
    let now = chrono::Utc::now();
    let mut fed = Fed { keys: HashSet::new(), took_over: Vec::new(), notes: Vec::new(), paused: HashSet::new() };
    let mut labels: HashMap<&str, &str> = HashMap::new();
    for a in mine { labels.entry(a.key.as_str()).or_insert(a.label.as_str()); }
    for (key, label) in labels {
        let owner = row(conn, &owner_id(key)).filter(|o| !o.0.is_empty());
        let silent = owner.as_ref().map(|o| {
            let beat = row(conn, &seen_id(key, &o.0)).and_then(|s| parse(&s.2));
            let claimed = parse(&o.2);
            let last = match (beat, claimed) { (Some(b), Some(c)) => Some(b.max(c)), (b, c) => b.or(c) };
            last.map_or(i64::MAX, |t| now.signed_duration_since(t).num_hours())
        }).unwrap_or(0);
        match decide(owner.as_ref().map(|o| o.0.as_str()), &me, silent, pulled_ok, waiting.get(key).copied()) {
            Decision::Feed if owner.is_some() && !pulled_ok && silent >= WAITING_TAKEOVER_HOURS => { fed.paused.insert(key.to_string()); }
            Decision::Feed => { fed.keys.insert(key.to_string()); }
            Decision::Claim => {
                if take_over(conn, key, label).is_ok() {
                    if let Some(o) = &owner {
                        fed.took_over.push(key.to_string());
                        let who = if o.1.is_empty() { "the other computer" } else { o.1.as_str() };
                        fed.notes.push(takeover_note(label, who, silent));
                    }
                    fed.keys.insert(key.to_string());
                }
            }
            Decision::Standby => {}
        }
    }
    fed
}

/// What the bank health strip says when this computer takes an account over.
fn takeover_note(label: &str, who: &str, silent_hours: i64) -> String {
    if silent_hours >= TAKEOVER_HOURS {
        format!("This computer now imports {label}: {who} has not pulled it from the bank for a day.")
    } else if silent_hours >= WAITING_TAKEOVER_HOURS {
        format!("This computer now imports {label}: a payment was waiting at the bank and {who} has not pulled it for {silent_hours} hours.")
    } else {
        format!("This computer now imports {label}: a payment was waiting at the bank for {WAITING_TAKEOVER_HOURS} hours and {who} had not brought it in.")
    }
}

/// The accounts this computer may judge and import without claiming anything: those it feeds, and those nobody
/// feeds yet. Check against bank reads this; only a bank pull that reached the server claims an account.
pub fn fed_keys_readonly(conn: &Connection, mine: &[Account]) -> HashSet<String> {
    let me = device_id();
    mine.iter()
        .filter(|a| row(conn, &owner_id(&a.key)).filter(|o| !o.0.is_empty()).map_or(true, |o| o.0 == me))
        .map(|a| a.key.clone()).collect()
}

/// Each account this computer's links serve, who feeds it, and when that computer last pulled it cleanly.
pub fn report(conn: &Connection, mine: &[Account]) -> Vec<Value> {
    let me = device_id();
    let mut seen_keys = HashSet::new();
    let mut out = Vec::new();
    for a in mine {
        if !seen_keys.insert(a.key.clone()) { continue; }
        let owner = row(conn, &owner_id(&a.key)).filter(|o| !o.0.is_empty());
        let last = owner.as_ref().and_then(|o| row(conn, &seen_id(&a.key, &o.0))).map(|s| s.2);
        out.push(json!({
            "key": a.key, "label": a.label,
            "here": owner.as_ref().is_some_and(|o| o.0 == me),
            "set": owner.is_some(),
            "owner_name": owner.as_ref().map(|o| o.1.clone()).unwrap_or_default(),
            "last_pull": last,
        }));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // R-827: the skip list is the bank and last four, on and off by kind, never deleted.
    #[test]
    fn a_card_goes_on_and_off_the_skip_list() {
        let _db = crate::db::init_test_store();
        let conn = crate::db::pool().get().unwrap();
        conn.execute("DELETE FROM bank_feed WHERE id='skip:sample card co|1000'", []).unwrap();
        skip(&conn, "sample card co|1000", "Gold Card ··1000").unwrap();
        assert!(skipped_keys(&conn).contains("sample card co|1000"));
        assert!(skipped(&conn).contains(&("sample card co|1000".to_string(), "Gold Card ··1000".to_string())));
        unskip(&conn, "sample card co|1000").unwrap();
        assert!(!skipped_keys(&conn).contains("sample card co|1000"));
        let rows: i64 = conn.query_row("SELECT COUNT(*) FROM bank_feed WHERE id='skip:sample card co|1000'", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 1, "turned off, not deleted");
        skip(&conn, "sample card co|1000", "Gold Card ··1000").unwrap();
        assert!(skipped_keys(&conn).contains("sample card co|1000"), "on again under the same id");
        conn.execute("DELETE FROM bank_feed WHERE id='skip:sample card co|1000'", []).unwrap();
    }

    #[test]
    fn an_account_is_its_bank_and_its_last_four() {
        let checking = json!({ "mask": "1234", "name": "Checking" });
        let card = json!({ "mask": "1234", "name": "Card" });
        assert_eq!(account_key("Sample Bank", &checking), "sample bank|1234");
        assert_ne!(account_key("Sample Bank", &checking), account_key("Other Card Co", &card), "same digits, two banks");
        assert_eq!(account_key("Sample Bank", &json!({ "name": "Savings" })), "sample bank|savings");
    }

    #[test]
    fn one_computer_feeds_and_the_other_stands_by() {
        assert_eq!(decide(Some("mac"), "mac", 0, true, None), Decision::Feed);
        assert_eq!(decide(Some("mac"), "pc", 2, true, None), Decision::Standby);
        assert_eq!(decide(Some("mac"), "pc", 23, true, None), Decision::Standby);
    }

    // R-779: the computer that imports an account is closed and the other one has seen a payment at the bank.
    #[test]
    fn a_payment_waiting_at_the_bank_is_taken_over_after_two_hours_not_a_day() {
        assert_eq!(decide(Some("pc"), "mac", 1, true, Some(0)), Decision::Standby, "one missed heartbeat is a computer between pulls");
        assert_eq!(decide(Some("pc"), "mac", 2, true, Some(0)), Decision::Claim, "the other computer is off: at once");
        assert_eq!(decide(Some("pc"), "mac", 2, true, None), Decision::Standby, "nothing waiting: a day, as before");
        assert_eq!(decide(Some("pc"), "mac", 9, false, Some(5)), Decision::Standby, "a failed pull may hide a newer claim");
        assert_eq!(decide(Some("mac"), "mac", 9, true, Some(5)), Decision::Feed);
    }

    // R-779: "this should never ever be a singular system based thing". The other computer is on and pulling, and
    // its bank link still has not given it a payment this computer saw two hours ago.
    #[test]
    fn a_payment_two_hours_old_is_taken_over_even_from_a_computer_that_is_running() {
        assert_eq!(decide(Some("pc"), "mac", 0, true, Some(1)), Decision::Standby, "the other computer is still due");
        assert_eq!(decide(Some("pc"), "mac", 0, true, Some(2)), Decision::Claim);
    }

    #[test]
    fn a_silent_feeding_computer_is_taken_over_after_a_day_but_only_with_a_fresh_view() {
        assert_eq!(decide(Some("mac"), "pc", 24, true, None), Decision::Claim);
        assert_eq!(decide(Some("mac"), "pc", i64::MAX, true, None), Decision::Claim);
        assert_eq!(decide(Some("mac"), "pc", 48, false, None), Decision::Standby, "a failed pull may hide a newer claim");
    }

    #[test]
    fn with_no_feed_set_a_computer_claims_after_a_good_pull_and_imports_meanwhile() {
        assert_eq!(decide(None, "mac", 0, true, None), Decision::Claim);
        assert_eq!(decide(None, "mac", 0, false, None), Decision::Feed, "never skip an account nobody feeds");
    }

    #[test]
    fn two_computers_converge_on_one_owner_through_the_synced_rows() {
        let _db = crate::db::init_test_store();
        let c = crate::db::pool().get().unwrap();
        c.execute("DELETE FROM bank_feed WHERE account_key='testbank|0001'", []).unwrap();
        let mine = vec![Account { key: "testbank|0001".into(), label: "Test ··0001".into(), plaid_id: "p1".into(), item: "i1".into() }];
        // Another computer claimed it an hour ago and pulled it cleanly.
        let hour_ago = (chrono::Utc::now() - chrono::Duration::hours(1)).to_rfc3339();
        for (id, kind) in [("own:testbank|0001", "owner"), ("seen:testbank|0001:other", "seen")] {
            c.execute("INSERT INTO bank_feed (id, kind, account_key, label, device, device_name, at, updated_at) VALUES (?1,?2,'testbank|0001','Test','other','Mac',?3,?3)",
                rusqlite::params![id, kind, hour_ago]).unwrap();
        }
        let none = HashMap::new();
        let fed = decide_all(&c, &mine, true, &none);
        assert!(fed.keys.is_empty(), "this computer stands by");
        // A day and more of silence: this computer takes over and says so.
        let old = (chrono::Utc::now() - chrono::Duration::hours(30)).to_rfc3339();
        c.execute("UPDATE bank_feed SET at=?1 WHERE account_key='testbank|0001'", [&old]).unwrap();
        let fed = decide_all(&c, &mine, true, &none);
        assert!(fed.keys.contains("testbank|0001"));
        assert_eq!(fed.took_over, vec!["testbank|0001".to_string()]);
        assert_eq!(fed.notes.len(), 1);
        let owner: String = c.query_row("SELECT device FROM bank_feed WHERE id='own:testbank|0001'", [], |r| r.get(0)).unwrap();
        assert_eq!(owner, device_id());
        c.execute("DELETE FROM bank_feed WHERE account_key='testbank|0001'", []).unwrap();
    }

    // R-779: the importing computer went quiet three hours ago. With nothing waiting this computer stands by as
    // before; once it has seen a payment at the bank that the books lack, it takes the account over and says why.
    #[test]
    fn a_standby_computer_holding_a_payment_takes_over_three_hours_into_the_silence() {
        let _db = crate::db::init_test_store();
        let c = crate::db::pool().get().unwrap();
        c.execute("DELETE FROM bank_feed WHERE account_key='testbank|0779'", []).unwrap();
        let mine = vec![Account { key: "testbank|0779".into(), label: "Test ··0779".into(), plaid_id: "p779".into(), item: "i779".into() }];
        let quiet = (chrono::Utc::now() - chrono::Duration::hours(3)).to_rfc3339();
        for (id, kind) in [("own:testbank|0779", "owner"), ("seen:testbank|0779:other", "seen")] {
            c.execute("INSERT INTO bank_feed (id, kind, account_key, label, device, device_name, at, updated_at) VALUES (?1,?2,'testbank|0779','Test','other','Windows PC',?3,?3)",
                rusqlite::params![id, kind, quiet]).unwrap();
        }
        let fed = decide_all(&c, &mine, true, &HashMap::new());
        assert!(fed.keys.is_empty() && fed.took_over.is_empty(), "nothing waiting: the other computer keeps the account");
        let waiting: HashMap<String, i64> = [("testbank|0779".to_string(), 0)].into_iter().collect();
        let blind = decide_all(&c, &mine, false, &waiting);
        assert!(blind.keys.is_empty() && blind.took_over.is_empty(), "never a takeover without a fresh view of the claims");
        let fed = decide_all(&c, &mine, true, &waiting);
        assert_eq!(fed.took_over, vec!["testbank|0779".to_string()]);
        assert!(fed.keys.contains("testbank|0779"));
        assert!(fed.notes[0].contains("a payment was waiting at the bank") && fed.notes[0].contains("Windows PC"), "{}", fed.notes[0]);
        let owner: String = c.query_row("SELECT device FROM bank_feed WHERE id='own:testbank|0779'", [], |r| r.get(0)).unwrap();
        assert_eq!(owner, device_id());
        c.execute("DELETE FROM bank_feed WHERE account_key='testbank|0779'", []).unwrap();
    }

    // R-779, the whole of what happened: the computer that imports checking was closed at midday. This computer's own
    // bank link then showed an outgoing wire. It left the wire to the closed computer, forgot it, and the wire was in
    // no list anywhere while the balance beside it was right. Now it is remembered, and on the next pull the account
    // is taken over (which reads the bank again and brings the wire in).
    #[test]
    fn a_wire_seen_while_the_importing_computer_is_closed_is_remembered_and_taken_over() {
        let _db = crate::db::init_test_store();
        let c = crate::db::pool().get().unwrap();
        c.execute("DELETE FROM bank_feed WHERE account_key='testbank|0780'", []).unwrap();
        c.execute("DELETE FROM settings WHERE key='bank_waiting'", []).unwrap();
        let mine = vec![Account { key: "testbank|0780".into(), label: "Test Checking ··0780".into(), plaid_id: "p780".into(), item: "i780".into() }];
        let closed = (chrono::Utc::now() - chrono::Duration::minutes(150)).to_rfc3339();
        for (id, kind) in [("own:testbank|0780", "owner"), ("seen:testbank|0780:other", "seen")] {
            c.execute("INSERT INTO bank_feed (id, kind, account_key, label, device, device_name, at, updated_at) VALUES (?1,?2,'testbank|0780','Test','other','Windows PC',?3,?3)",
                rusqlite::params![id, kind, closed]).unwrap();
        }
        // The pull that sees the wire: this computer stands by, as before, and now keeps the wire in mind.
        let before = crate::bank_waiting::hours_by_account(&crate::bank_waiting::refresh(&c, Vec::new(), &HashSet::new()), &chrono::Utc::now());
        assert!(decide_all(&c, &mine, true, &before).keys.is_empty(), "nothing seen yet: the other computer keeps the account");
        let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
        let wire = json!({ "transaction_id": "r780wire", "account_id": "p780", "amount": 16000.25, "date": today, "name": "ONLINE DOMESTIC WIRE TRANSFER SAMPLE", "pending": false });
        let seen = crate::bank_waiting::from_plaid(&wire, "btpl_r780wire", "testbank|0780", "Test Checking ··0780", &chrono::Utc::now().to_rfc3339());
        let waiting = crate::bank_waiting::refresh(&c, vec![seen], &HashSet::new());
        assert_eq!(waiting.len(), 1, "the books do not hold it");
        // The next pull, ten minutes later: the other computer has been silent two and a half hours.
        let hours = crate::bank_waiting::hours_by_account(&crate::bank_waiting::refresh(&c, Vec::new(), &HashSet::new()), &chrono::Utc::now());
        let fed = decide_all(&c, &mine, true, &hours);
        assert_eq!(fed.took_over, vec!["testbank|0780".to_string()], "this computer brings it in itself");
        // Once the books hold it, nothing is waiting.
        c.execute("INSERT INTO bank_txn (id, account_id, posted_at, amount, direction, description) VALUES ('btpl_r780wire','Test Checking ··0780',?1,16000.25,'out','ONLINE DOMESTIC WIRE TRANSFER SAMPLE')", [&today]).unwrap();
        assert!(crate::bank_waiting::refresh(&c, Vec::new(), &HashSet::new()).is_empty());
        c.execute("DELETE FROM bank_txn WHERE id='btpl_r780wire'", []).unwrap();
        c.execute("DELETE FROM bank_feed WHERE account_key='testbank|0780'", []).unwrap();
    }

    // R-590: a feeding computer back after days away, that cannot reach the server, waits; and a check never claims.
    #[test]
    fn an_away_feeder_without_the_server_waits_and_a_check_never_claims() {
        let _db = crate::db::init_test_store();
        let c = crate::db::pool().get().unwrap();
        c.execute("DELETE FROM bank_feed WHERE account_key IN ('testbank|0002','testbank|0003')", []).unwrap();
        let me = device_id();
        let old = (chrono::Utc::now() - chrono::Duration::hours(60)).to_rfc3339();
        c.execute("INSERT INTO bank_feed (id, kind, account_key, label, device, device_name, at, updated_at) VALUES ('own:testbank|0002','owner','testbank|0002','Test',?1,'Mac',?2,?2)",
            rusqlite::params![me, old]).unwrap();
        c.execute("INSERT INTO bank_feed (id, kind, account_key, label, device, device_name, at, updated_at) VALUES ('own:testbank|0003','owner','testbank|0003','Test','other','PC',?1,?1)",
            [&old]).unwrap();
        let mine = vec![
            Account { key: "testbank|0002".into(), label: "Test ··0002".into(), plaid_id: "p2".into(), item: "i2".into() },
            Account { key: "testbank|0003".into(), label: "Test ··0003".into(), plaid_id: "p3".into(), item: "i3".into() },
        ];
        let fed = decide_all(&c, &mine, false, &HashMap::new());
        assert!(fed.paused.contains("testbank|0002") && !fed.keys.contains("testbank|0002"), "away and blind: wait");
        assert!(!fed.keys.contains("testbank|0003") && fed.took_over.is_empty(), "no takeover without the server");
        let ro = fed_keys_readonly(&c, &mine);
        assert!(ro.contains("testbank|0002") && !ro.contains("testbank|0003"));
        let owner: String = c.query_row("SELECT device FROM bank_feed WHERE id='own:testbank|0003'", [], |r| r.get(0)).unwrap();
        assert_eq!(owner, "other", "the check and a blind pull wrote nothing");
        let fed = decide_all(&c, &mine, true, &HashMap::new());
        assert!(fed.keys.contains("testbank|0002"), "with the server, its own account feeds again");
        c.execute("DELETE FROM bank_feed WHERE account_key IN ('testbank|0002','testbank|0003')", []).unwrap();
    }
}
