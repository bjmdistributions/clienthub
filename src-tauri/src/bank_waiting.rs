//! R-779 (Jack, 2026-12-10, a posted outgoing wire that never came in while the balance beside it was right: "it
//! properlyy showded my accurate bank balance witht his payment never coming into ecliptr. thats a massive problem",
//! then "this should never ever be a singular system based thing").
//!
//! One computer imports each bank account (R-590, `bank_feed.rs`); every other computer with a link to that
//! account stands by. A standby computer still pulls the account through its own link, so it reads the right
//! balance and is handed every new transaction, and until now it dropped those transactions on the floor and
//! trusted the importing computer to bring them in. With that computer closed, a payment the standby one had
//! SEEN stayed out of the books for up to a day and nothing said so.
//!
//! Now a standby computer remembers what it saw: each transaction it leaves to the importing computer is kept
//! here until the ledger holds it (or the Not imported list does, where a person answers it). What is still
//! waiting is shown on every screen as at the bank and not in Ecliptr yet, and after
//! `bank_feed::WAITING_TAKEOVER_HOURS` this computer takes the account over and brings it in itself: no payment
//! one of his computers has seen depends on another computer being switched on.
//!
//! The list is this computer's own (the `bank_waiting` setting, never synced). Nothing in it is ever imported
//! from it: a takeover reads the bank again through this computer's own link (`check_against_bank_run`), so what
//! another device or the server says can never put a row in the books.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const KEY: &str = "bank_waiting";

/// How far the ledger's date may sit from the date this computer's link gave. A pending row posts a day or two
/// later, and two links can date one payment a day apart.
pub const WINDOW_DAYS: i64 = 5;

/// A row left this long is not waiting on anyone any more: the importing computer answered it another way (held
/// on Not imported, booked under another amount). It leaves the list so the list cannot grow without end.
const KEEP_DAYS: i64 = 45;

/// A new transaction is not shown as waiting until it has waited this long: the importing computer pulls every
/// ten minutes, so a younger one is simply on its way.
pub const SHOW_AFTER_MINUTES: i64 = 15;

const MASK_SEP: &str = " \u{00b7}\u{00b7}";

/// One transaction this computer saw at the bank and left to the computer that imports its account.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Waiting {
    /// The id the row would have in `bank_txn` if this computer imported it.
    pub id: String,
    /// The account, as `bank_feed::account_key` names it.
    pub key: String,
    /// The label its ledger rows carry ("Checking ··1234").
    pub label: String,
    /// YYYY-MM-DD, as the bank dates it.
    pub date: String,
    pub amount: f64,
    /// "in" or "out".
    pub direction: String,
    pub description: String,
    pub pending: bool,
    /// When this computer first saw it (RFC 3339).
    pub seen: String,
}

/// One ledger row as the match reads it.
#[derive(Clone, Debug)]
pub struct Held {
    pub account: String,
    pub date: String,
    pub amount: f64,
    pub direction: String,
}

/// The transaction the bank handed this computer, as a waiting row. `id` is the `bank_txn` id it would take.
pub fn from_plaid(t: &Value, id: &str, key: &str, label: &str, now: &str) -> Waiting {
    let amt = t.get("amount").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let name = t.get("name").and_then(|v| v.as_str()).filter(|s| !s.is_empty())
        .or_else(|| t.get("merchant_name").and_then(|v| v.as_str())).unwrap_or("");
    Waiting {
        id: id.to_string(), key: key.to_string(), label: label.to_string(),
        date: t.get("date").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        amount: amt.abs(),
        direction: if amt > 0.0 { "out" } else { "in" }.to_string(),
        description: name.chars().take(80).collect(),
        pending: t.get("pending").and_then(|v| v.as_bool()).unwrap_or(false),
        seen: now.to_string(),
    }
}

/// The account a label is on: its last four when it has them (a renamed account still matches itself), else the
/// label. The same reading as `bank_near_dup`.
fn account_of(label: &str) -> String {
    match label.rsplit_once(MASK_SEP) {
        Some((_, m)) if !m.trim().is_empty() => format!("mask:{}", m.trim()),
        _ => format!("label:{}", label.trim().to_lowercase()),
    }
}

fn day(s: &str) -> Option<chrono::NaiveDate> {
    chrono::NaiveDate::parse_from_str(s.get(..10)?, "%Y-%m-%d").ok()
}

fn cents(x: f64) -> i64 { (x * 100.0).round() as i64 }

/// For each waiting row, whether the ledger still lacks it. A ledger row stands for one waiting row only, the
/// nearest in date first, so two payments of one amount in a week need two ledger rows.
pub fn unmatched(list: &[Waiting], ledger: &[Held]) -> Vec<bool> {
    let mut by: HashMap<(String, String, i64), Vec<usize>> = HashMap::new();
    for (i, h) in ledger.iter().enumerate() {
        by.entry((account_of(&h.account), h.direction.clone(), cents(h.amount))).or_default().push(i);
    }
    let mut used: HashSet<usize> = HashSet::new();
    let mut out = vec![true; list.len()];
    // Oldest first, so the earlier of two like payments takes the earlier ledger row.
    let mut order: Vec<usize> = (0..list.len()).collect();
    order.sort_by(|&a, &b| list[a].date.cmp(&list[b].date).then(list[a].id.cmp(&list[b].id)));
    for i in order {
        let w = &list[i];
        let Some(wd) = day(&w.date) else { continue };
        let Some(cands) = by.get(&(account_of(&w.label), w.direction.clone(), cents(w.amount))) else { continue };
        let best = cands.iter().copied()
            .filter(|c| !used.contains(c))
            .filter_map(|c| day(&ledger[c].date).map(|d| ((d - wd).num_days().abs(), c)))
            .filter(|(gap, _)| *gap <= WINDOW_DAYS)
            .min();
        if let Some((_, c)) = best {
            used.insert(c);
            out[i] = false;
        }
    }
    out
}

/// The list with this pull's news folded in: `seen` are the transactions left to the importing computer this
/// pull (one already listed keeps the time it was first seen and takes the bank's newer figures), `gone` the ids
/// the bank withdrew or replaced.
pub fn merge(mut list: Vec<Waiting>, seen: Vec<Waiting>, gone: &HashSet<String>) -> Vec<Waiting> {
    for w in seen {
        match list.iter_mut().find(|x| x.id == w.id) {
            Some(x) => { let first = x.seen.clone(); *x = w; x.seen = first; }
            None => list.push(w),
        }
    }
    list.retain(|w| !gone.contains(&w.id));
    list
}

/// Whether a waiting row has waited long enough to be shown.
pub fn shown(w: &Waiting, now: &chrono::DateTime<chrono::Utc>) -> bool {
    chrono::DateTime::parse_from_rfc3339(&w.seen)
        .map_or(true, |t| now.signed_duration_since(t) >= chrono::Duration::minutes(SHOW_AFTER_MINUTES))
}

pub fn load(conn: &Connection) -> Vec<Waiting> {
    let list: Vec<Waiting> = conn.query_row("SELECT value FROM settings WHERE key=?1", [KEY], |r| r.get::<_, String>(0)).ok()
        .and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    // R-827: a card that is not business never waits for the books, so it never makes this computer take it over.
    let skipped = crate::bank_feed::skipped_keys(conn);
    if skipped.is_empty() { return list; }
    list.into_iter().filter(|w| !skipped.contains(&w.key)).collect()
}

fn save(conn: &Connection, list: &[Waiting]) -> Result<(), String> {
    let text = serde_json::to_string(list).map_err(|e| e.to_string())?;
    conn.execute("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        rusqlite::params![KEY, text]).map(|_| ()).map_err(|e| e.to_string())
}

/// The rows a waiting row could be, dated from the window before the earliest waiting row: counted ledger rows
/// (not ones the bank took back), and the Not imported list. A transaction the importing computer held there is
/// in front of a person under Needs you; taking the account over would not bring it in, and each such row would
/// hand the account from one computer to the other and back.
fn ledger_near(conn: &Connection, list: &[Waiting]) -> Vec<Held> {
    let Some(first) = list.iter().filter_map(|w| day(&w.date)).min() else { return Vec::new() };
    let from = (first - chrono::Duration::days(WINDOW_DAYS)).format("%Y-%m-%d").to_string();
    let read = |sql: &str| -> Vec<Held> {
        conn.prepare(sql)
            .and_then(|mut st| st.query_map([&from], |r| Ok(Held { account: r.get(0)?, date: r.get(1)?, amount: r.get(2)?, direction: r.get(3)? }))
                .map(|it| it.filter_map(|x| x.ok()).collect()))
            .unwrap_or_default()
    };
    let mut held = read(&format!(
        "SELECT COALESCE(account_id,''), substr(posted_at,1,10), amount, direction FROM bank_txn \
          WHERE substr(posted_at,1,10) >= ?1 AND {}", crate::bank_flags::counted("bank_txn")));
    held.extend(read(
        "SELECT COALESCE(account_id,''), substr(COALESCE(posted_at,''),1,10), COALESCE(amount,0), COALESCE(direction,'') \
           FROM bank_declined WHERE substr(COALESCE(posted_at,''),1,10) >= ?1"));
    held
}

/// Fold this pull's news into the saved list, drop what the ledger now holds and what is too old to be waiting
/// on anyone, save, and return what is still waiting.
pub fn refresh(conn: &Connection, seen: Vec<Waiting>, gone: &HashSet<String>) -> Vec<Waiting> {
    let before = load(conn);
    if before.is_empty() && seen.is_empty() { return before; }
    let list = merge(before.clone(), seen, gone);
    let lacking = unmatched(&list, &ledger_near(conn, &list));
    let oldest = (chrono::Utc::now() - chrono::Duration::days(KEEP_DAYS)).to_rfc3339();
    let kept: Vec<Waiting> = list.into_iter().zip(lacking).filter(|(w, lacks)| *lacks && w.seen >= oldest).map(|(w, _)| w).collect();
    if kept != before {
        if let Err(e) = save(conn, &kept) { tracing::warn!("bank waiting list was not saved: {e}"); }
    }
    kept
}

/// What is waiting now, read only: the saved list less what the books have come to hold since the last pull.
pub fn current(conn: &Connection) -> Vec<Waiting> {
    let list = load(conn);
    if list.is_empty() { return list; }
    let lacking = unmatched(&list, &ledger_near(conn, &list));
    list.into_iter().zip(lacking).filter(|(_, lacks)| *lacks).map(|(w, _)| w).collect()
}

/// For each account with a posted transaction waiting, how many whole hours its longest-waiting one has waited:
/// what a takeover is decided on. A pending one is shown but never counted here. A takeover reads the bank's
/// POSTED list, so it cannot bring a pending transaction in, and two computers each holding the same pending
/// transaction would take the account from each other every pull until the bank posted it.
pub fn hours_by_account(list: &[Waiting], now: &chrono::DateTime<chrono::Utc>) -> HashMap<String, i64> {
    let mut out: HashMap<String, i64> = HashMap::new();
    for w in list.iter().filter(|w| !w.pending) {
        let hours = chrono::DateTime::parse_from_rfc3339(&w.seen).map_or(0, |t| now.signed_duration_since(t).num_hours().max(0));
        let e = out.entry(w.key.clone()).or_insert(0);
        *e = (*e).max(hours);
    }
    out
}

/// One account's waiting transactions for the screens: those that have waited long enough to show, newest first,
/// five at most, with how many there are in all.
pub fn for_account(list: &[Waiting], key: &str, now: &chrono::DateTime<chrono::Utc>) -> (Vec<Value>, usize) {
    let mut rows: Vec<&Waiting> = list.iter().filter(|w| w.key == key && shown(w, now)).collect();
    rows.sort_by(|a, b| b.date.cmp(&a.date).then(b.id.cmp(&a.id)));
    let count = rows.len();
    let five = rows.into_iter().take(5).map(|w| serde_json::json!({
        "date": w.date, "amount": w.amount, "direction": w.direction, "description": w.description, "pending": w.pending,
    })).collect();
    (five, count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ACCT: &str = "Sample Checking \u{00b7}\u{00b7}1111";

    fn w(id: &str, date: &str, amount: f64) -> Waiting {
        Waiting { id: id.into(), key: "sample bank|1111".into(), label: ACCT.into(), date: date.into(), amount,
                  direction: "out".into(), description: "SAMPLE WIRE".into(), pending: false, seen: "2026-12-09T18:40:00+00:00".into() }
    }
    fn h(account: &str, date: &str, amount: f64, direction: &str) -> Held {
        Held { account: account.into(), date: date.into(), amount, direction: direction.into() }
    }

    #[test]
    fn a_payment_the_ledger_lacks_is_still_waiting_and_one_it_holds_is_not() {
        let list = [w("a", "2026-12-09", 1250.5)];
        assert_eq!(unmatched(&list, &[]), vec![true]);
        // Another amount, the other way, another account, or too far off in date: still waiting.
        assert_eq!(unmatched(&list, &[h(ACCT, "2026-12-09", 1250.51, "out")]), vec![true]);
        assert_eq!(unmatched(&list, &[h(ACCT, "2026-12-09", 1250.5, "in")]), vec![true]);
        assert_eq!(unmatched(&list, &[h("Sample Savings \u{00b7}\u{00b7}2222", "2026-12-09", 1250.5, "out")]), vec![true]);
        assert_eq!(unmatched(&list, &[h(ACCT, "2026-12-15", 1250.5, "out")]), vec![true]);
        // The importing computer brought it in, a day later and under the account's older name.
        assert_eq!(unmatched(&list, &[h("Sample Premier Checking \u{00b7}\u{00b7}1111", "2026-12-10", 1250.5, "out")]), vec![false]);
    }

    #[test]
    fn one_ledger_row_stands_for_one_payment() {
        // Two wires of one amount in a week, and the books hold one of them.
        let list = [w("a", "2026-12-08", 500.0), w("b", "2026-12-09", 500.0)];
        assert_eq!(unmatched(&list, &[h(ACCT, "2026-12-08", 500.0, "out")]), vec![false, true]);
        assert_eq!(unmatched(&list, &[h(ACCT, "2026-12-08", 500.0, "out"), h(ACCT, "2026-12-09", 500.0, "out")]), vec![false, false]);
    }

    #[test]
    fn a_pull_adds_what_it_saw_and_takes_off_what_the_bank_replaced() {
        let first = merge(Vec::new(), vec![w("pending1", "2026-12-09", 40.0)], &HashSet::new());
        assert_eq!(first.len(), 1);
        // Seen again: it keeps the time it was first seen and takes the bank's newer amount.
        let mut again = w("pending1", "2026-12-09", 43.1);
        again.seen = "2026-12-09T20:00:00+00:00".into();
        let second = merge(first.clone(), vec![again], &HashSet::new());
        assert_eq!((second.len(), second[0].amount, second[0].seen.as_str()), (1, 43.1, "2026-12-09T18:40:00+00:00"));
        // It posted under a new id: the pending one goes, the posted one is listed.
        let gone: HashSet<String> = ["pending1".to_string()].into_iter().collect();
        let third = merge(second, vec![w("posted1", "2026-12-10", 43.1)], &gone);
        assert_eq!(third.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), vec!["posted1"]);
    }

    #[test]
    fn the_banks_row_is_read_as_the_importer_reads_it() {
        let t = json!({ "transaction_id": "t1", "amount": 1250.5, "date": "2026-12-09", "name": "SAMPLE WIRE OUT", "pending": false });
        let x = from_plaid(&t, "btpl_t1", "sample bank|1111", ACCT, "2026-12-09T18:40:00+00:00");
        assert_eq!((x.direction.as_str(), x.amount, x.date.as_str(), x.description.as_str()), ("out", 1250.5, "2026-12-09", "SAMPLE WIRE OUT"));
        // Money in is negative at the bank feed.
        let dep = from_plaid(&json!({ "amount": -75.0, "date": "2026-12-09", "merchant_name": "SAMPLE PAYER" }), "btpl_t2", "k", ACCT, "now");
        assert_eq!((dep.direction.as_str(), dep.amount, dep.description.as_str()), ("in", 75.0, "SAMPLE PAYER"));
    }

    #[test]
    fn a_new_row_is_shown_only_once_it_has_waited() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-09T18:50:00+00:00").unwrap().with_timezone(&chrono::Utc);
        assert!(!shown(&w("a", "2026-12-09", 1.0), &now), "ten minutes: the importing computer is still due");
        let later = now + chrono::Duration::minutes(6);
        assert!(shown(&w("a", "2026-12-09", 1.0), &later));
    }

    #[test]
    fn the_screens_get_an_accounts_rows_newest_first_and_the_takeover_gets_the_longest_wait() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-09T21:45:00+00:00").unwrap().with_timezone(&chrono::Utc);
        let mut fresh = w("c", "2026-12-09", 9.0);
        fresh.seen = "2026-12-09T21:40:00+00:00".into();
        let mut other = w("d", "2026-12-09", 3.0);
        other.key = "sample bank|2222".into();
        let list = [w("a", "2026-12-08", 500.0), w("b", "2026-12-09", 1250.5), fresh, other];
        let (rows, count) = for_account(&list, "sample bank|1111", &now);
        assert_eq!(count, 2, "the one seen five minutes ago is not shown yet");
        assert_eq!(rows.iter().map(|r| r["amount"].as_f64().unwrap()).collect::<Vec<_>>(), vec![1250.5, 500.0]);
        let hours = hours_by_account(&list, &now);
        assert_eq!(hours["sample bank|1111"], 3, "seen at 18:40, now 21:45");
        assert_eq!(hours["sample bank|2222"], 3);
        // A pending transaction is shown, and is no reason to take an account over.
        let mut pending = w("p", "2026-12-09", 12.0);
        pending.key = "sample bank|3333".into();
        pending.pending = true;
        assert_eq!(for_account(&[pending.clone()], "sample bank|3333", &now).1, 1);
        assert!(hours_by_account(&[pending], &now).is_empty());
    }

    #[test]
    fn a_row_held_on_the_not_imported_list_is_not_waiting_on_a_computer() {
        let _db = crate::db::init_test_store();
        let conn = crate::db::pool().get().unwrap();
        conn.execute("DELETE FROM settings WHERE key='bank_waiting'", []).unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
        let mut a = w("r779_wait_held", &today, 432.1);
        a.seen = now.clone();
        assert_eq!(refresh(&conn, vec![a.clone()], &HashSet::new()).len(), 1);
        conn.execute(
            "INSERT INTO bank_declined (id, txn_id, source, reason, account_id, posted_at, amount, direction, description, status, created_at, updated_at) \
             VALUES ('r779_declined_a', 'x', 'plaid', 'missing', ?1, ?2, 432.1, 'out', 'SAMPLE WIRE', 'open', ?3, ?3)",
            rusqlite::params![ACCT, today, now]).unwrap();
        assert!(current(&conn).is_empty(), "it is in front of a person under Needs you");
        assert!(refresh(&conn, Vec::new(), &HashSet::new()).is_empty());
        conn.execute("DELETE FROM bank_declined WHERE id='r779_declined_a'", []).unwrap();
    }

    #[test]
    fn the_saved_list_drops_a_row_once_the_books_hold_it() {
        let _db = crate::db::init_test_store();
        let conn = crate::db::pool().get().unwrap();
        conn.execute("DELETE FROM settings WHERE key='bank_waiting'", []).unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
        let mut a = w("r779_wait_a", &today, 987.65);
        a.seen = now.clone();
        let left = refresh(&conn, vec![a], &HashSet::new());
        assert_eq!(left.len(), 1, "nothing like it in the books");
        assert_eq!(load(&conn).len(), 1, "and it is saved for the next pull");
        conn.execute(
            "INSERT INTO bank_txn (id, account_id, posted_at, amount, direction, description, source_format, created_at, updated_at) \
             VALUES ('r779_ledger_a', ?1, ?2, 987.65, 'out', 'SAMPLE WIRE', 'plaid', ?3, ?3)",
            rusqlite::params![ACCT, today, now]).unwrap();
        assert!(refresh(&conn, Vec::new(), &HashSet::new()).is_empty(), "the importing computer brought it in");
        assert!(load(&conn).is_empty());
        conn.execute("DELETE FROM bank_txn WHERE id='r779_ledger_a'", []).unwrap();
    }
}
