//! R-701 (Jack, 2026-12-01: "ensure every single day the ledger reflects 100% of what the accounts show. as in,
//! every single posted and booked charge mnatches 100% with every single account").
//!
//! Two things are kept on this computer each time Check against bank reads the banks:
//!
//! 1. `bank_line`: the bank's own list. One row per posted transaction the bank lists, under the bank's own id,
//!    with the ledger row it is tied to. Before, the list was fetched, compared and thrown away, so which ledger
//!    row stood for which bank transaction was worked out again from text, date and amount on every run and kept
//!    nowhere. A line the bank stops listing is marked gone, never deleted.
//! 2. `bank_proof`: one row per account per day. Proven means every posted line has exactly one ledger row with
//!    the same day, amount and direction, no ledger row from the bank feed is left without a line, no row the
//!    bank took back is still held as posted, and the books' total equals the bank's balance to the cent. When it
//!    is not proven, the row names the transactions that do not match.
//!
//! Neither table is synced: the bank's list belongs to the computer that holds the bank link. What the screens and
//! the phone read is the latest proof per account, carried in the `bank_check` summary.

use crate::bank_declined::{BankTxn, Finding, LedgerTxn, Paired};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

/// What the bank's list says about one account.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct AccountProof {
    pub account: String,
    pub posted: usize,
    pub exact: usize,
    /// Posted at the bank, no ledger row is it.
    pub missing: Vec<Value>,
    /// Tied to a ledger row whose day, amount or direction is not the bank's.
    pub differs: Vec<Value>,
    /// A posted bank-feed row in the books that the bank does not list.
    pub extra: Vec<Value>,
}

impl AccountProof {
    pub fn transactions_match(&self) -> bool {
        self.posted > 0 && self.missing.is_empty() && self.differs.is_empty() && self.extra.is_empty()
    }
}

fn line(kind: &str, date: &str, amount: f64, direction: &str, description: &str) -> Value {
    json!({ "kind": kind, "date": date.get(..10).unwrap_or(date), "amount": amount, "direction": direction, "description": description })
}

/// Per account, from one comparison. A pair counts as exact unless the comparison found its day, amount or
/// direction different; a different memo alone is the same money.
pub fn judge(bank: &[BankTxn], ledger: &[LedgerTxn], p: &Paired) -> Vec<AccountProof> {
    let mut by: BTreeMap<String, AccountProof> = BTreeMap::new();
    let mut money_differs: HashMap<usize, usize> = HashMap::new();
    for f in &p.findings {
        if let Finding::Differs { bank: bi, ledger: li, fields } = f {
            if fields.iter().any(|x| matches!(*x, "date" | "amount" | "direction")) { money_differs.insert(*bi, *li); }
        }
    }
    for (bi, b) in bank.iter().enumerate() {
        let a = by.entry(b.account.clone()).or_insert_with(|| AccountProof { account: b.account.clone(), ..Default::default() });
        a.posted += 1;
        match p.pairs.get(bi).copied().flatten() {
            None => a.missing.push(line("missing", &b.date, b.amount, &b.direction, &b.memo)),
            Some(_) => match money_differs.get(&bi) {
                Some(li) => {
                    let l = &ledger[*li];
                    let mut v = line("differs", &b.date, b.amount, &b.direction, &b.memo);
                    v["books"] = json!({ "date": l.date.get(..10).unwrap_or(&l.date), "amount": l.amount, "direction": l.direction });
                    a.differs.push(v);
                }
                None => a.exact += 1,
            },
        }
    }
    for f in &p.findings {
        if let Finding::NotAtBank { ledger: li } = f {
            let l = &ledger[*li];
            let a = by.entry(l.account.clone()).or_insert_with(|| AccountProof { account: l.account.clone(), ..Default::default() });
            a.extra.push(line("extra", &l.date, l.amount, &l.direction, &l.memo));
        }
    }
    by.into_values().collect()
}

/// Keeps the bank's list and writes today's proof for every account the bank was read for. `drift` is how far each
/// account's books are from the bank's balance (absent when the balance is not held against the books), `held` how
/// many rows the bank took back are still in the books as posted. Returns, per account, what the summary carries.
pub fn save(conn: &Connection, bank: &[BankTxn], ledger: &[LedgerTxn], p: &Paired,
            drift: &HashMap<String, f64>, held: &HashMap<String, usize>, now: &str, day: &str) -> Result<Vec<Value>, String> {
    let e = |x: rusqlite::Error| x.to_string();
    let proofs = judge(bank, ledger, p);
    let tx = conn.unchecked_transaction().map_err(e)?;
    {
        let mut up = tx.prepare(
            "INSERT INTO bank_line (id, account, posted_at, amount, direction, memo, ledger_id, exact, first_seen, last_seen, gone_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?9,'') \
             ON CONFLICT(id) DO UPDATE SET account=excluded.account, posted_at=excluded.posted_at, amount=excluded.amount, \
               direction=excluded.direction, memo=excluded.memo, ledger_id=excluded.ledger_id, exact=excluded.exact, \
               last_seen=excluded.last_seen, gone_at=''").map_err(e)?;
        let differs: std::collections::HashSet<usize> = p.findings.iter().filter_map(|f| match f {
            Finding::Differs { bank: bi, fields, .. } if fields.iter().any(|x| matches!(*x, "date" | "amount" | "direction")) => Some(*bi),
            _ => None,
        }).collect();
        for (bi, b) in bank.iter().enumerate() {
            let tied = p.pairs.get(bi).copied().flatten().map(|li| ledger[li].id.clone()).unwrap_or_default();
            let exact = !tied.is_empty() && !differs.contains(&bi);
            up.execute(rusqlite::params![b.id, b.account, b.date, b.amount, b.direction, b.memo, tied, exact as i64, now]).map_err(e)?;
        }
        // A line the bank no longer lists, on an account read just now, is marked gone. Never deleted.
        let mut gone = tx.prepare("UPDATE bank_line SET gone_at=?1 WHERE account=?2 AND last_seen<>?1 AND gone_at=''").map_err(e)?;
        for a in &proofs { gone.execute(rusqlite::params![now, a.account]).map_err(e)?; }
    }
    let mut out = Vec::new();
    for a in &proofs {
        let d = drift.get(&a.account).copied();
        let taken_back = held.get(&a.account).copied().unwrap_or(0);
        let balance_ties = d.map(|x| x.abs() < 0.005);
        let proven = a.transactions_match() && taken_back == 0 && balance_ties != Some(false);
        let rows: Vec<Value> = a.missing.iter().chain(a.differs.iter()).chain(a.extra.iter()).take(50).cloned().collect();
        tx.execute(
            "INSERT OR REPLACE INTO bank_proof (account, day, proven, posted, exact, missing, differs, extra, taken_back, drift, detail_json, checked_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            rusqlite::params![a.account, day, proven as i64, a.posted as i64, a.exact as i64, a.missing.len() as i64,
                a.differs.len() as i64, a.extra.len() as i64, taken_back as i64, d, Value::Array(rows.clone()).to_string(), now],
        ).map_err(e)?;
        out.push((a, proven, d, taken_back, rows));
    }
    tx.commit().map_err(e)?;
    Ok(out.into_iter().map(|(a, proven, d, taken_back, rows)| json!({
        "account": a.account, "proven": proven, "day": day,
        "missing": a.missing.len(), "differs": a.differs.len(), "extra": a.extra.len(), "taken_back": taken_back,
        "drift": d,
        // The first few only: the summary also goes to the phone, which has a size limit.
        "rows": rows.into_iter().take(5).collect::<Vec<_>>(),
        "days_proven": streak(conn, &a.account),
    })).collect())
}

/// How many checked days in a row, ending with the latest, this account was proven. A day the computer was off has
/// no row and neither breaks nor adds to the run.
pub fn streak(conn: &Connection, account: &str) -> i64 {
    conn.prepare("SELECT proven FROM bank_proof WHERE account=?1 ORDER BY day DESC LIMIT 400")
        .and_then(|mut st| st.query_map([account], |r| r.get::<_, i64>(0)).map(|it| it.filter_map(|x| x.ok()).take_while(|p| *p != 0).count() as i64))
        .unwrap_or(0)
}

/// The latest proof per account, with the day it was made: what Accounts shows under each account.
pub fn latest(conn: &Connection) -> HashMap<String, Value> {
    let rows: Vec<(String, String, i64, i64, i64, i64, i64, i64, i64, Option<f64>, String, String)> = conn.prepare(
        "SELECT p.account, p.day, p.proven, p.posted, p.exact, p.missing, p.differs, p.extra, p.taken_back, p.drift, p.detail_json, p.checked_at \
           FROM bank_proof p WHERE p.day = (SELECT MAX(q.day) FROM bank_proof q WHERE q.account=p.account)")
        .and_then(|mut st| st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?,
            r.get(8)?, r.get(9)?, r.get(10)?, r.get(11)?))).map(|it| it.filter_map(|x| x.ok()).collect()))
        .unwrap_or_default();
    rows.into_iter().map(|(account, day, proven, posted, exact, missing, differs, extra, taken_back, drift, detail, at)| {
        let v = json!({
            "day": day, "proven": proven != 0, "posted": posted, "exact": exact, "missing": missing, "differs": differs, "extra": extra,
            "taken_back": taken_back, "drift": drift, "checked_at": at, "days_proven": streak(conn, &account),
            "rows": serde_json::from_str::<Value>(&detail).unwrap_or_else(|_| json!([])),
        });
        (account, v)
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bank_declined::compare_paired;

    const ACCT: &str = "Sample Checking \u{00b7}\u{00b7}1111";
    fn b(id: &str, date: &str, amount: f64, memo: &str) -> BankTxn {
        BankTxn { id: id.into(), account: ACCT.into(), date: date.into(), amount, direction: "out".into(), memo: memo.into(), cols: Default::default() }
    }
    fn l(id: &str, date: &str, amount: f64, memo: &str) -> LedgerTxn {
        LedgerTxn { id: id.into(), account: ACCT.into(), date: date.into(), amount, direction: "out".into(), memo: memo.into(),
            source: "plaid".into(), pending: false, retracted: false, pa: "link1".into() }
    }
    fn fed() -> std::collections::HashSet<String> { ["link1".to_string()].into_iter().collect() }

    #[test]
    fn every_posted_line_with_one_exact_ledger_row_is_proven_and_anything_else_is_named() {
        let bank = vec![b("t1", "2026-11-03", 40.0, "FUEL"), b("t2", "2026-11-04", 265.92, "SAMPLE POWER CO"), b("t3", "2026-11-05", 12.5, "COFFEE")];
        // All three in the books exactly; a memo the books reworded is still the same money.
        let ledger = vec![l("t1", "2026-11-03", 40.0, "FUEL"), l("t2", "2026-11-04", 265.92, "Power bill"), l("t3", "2026-11-05", 12.5, "COFFEE")];
        let p = compare_paired(&bank, &ledger, &Default::default(), &fed());
        let a = &judge(&bank, &ledger, &p)[0];
        assert_eq!((a.posted, a.exact), (3, 3));
        assert!(a.transactions_match());

        // One missing from the books, one a cent off, and one in the books the bank does not list.
        let ledger = vec![l("t1", "2026-11-03", 40.0, "FUEL"), l("t2", "2026-11-04", 265.93, "SAMPLE POWER CO"), l("x9", "2026-11-04", 77.0, "NOT AT BANK")];
        let p = compare_paired(&bank, &ledger, &Default::default(), &fed());
        let a = &judge(&bank, &ledger, &p)[0];
        assert!(!a.transactions_match());
        assert_eq!(a.exact, 1);
        assert_eq!(a.missing.len(), 1);
        assert_eq!(a.missing[0]["description"], "COFFEE");
        assert_eq!(a.differs.len(), 1);
        assert_eq!(a.differs[0]["books"]["amount"], 265.93);
        assert_eq!(a.extra.len(), 1);
        assert_eq!(a.extra[0]["description"], "NOT AT BANK");
    }

    #[test]
    fn the_banks_list_is_kept_with_its_tie_and_a_proof_is_saved_once_a_day() {
        let _db = crate::db::init_test_store();
        let c = crate::db::pool().get().unwrap();
        c.execute("DELETE FROM bank_line WHERE account=?1", [ACCT]).unwrap();
        c.execute("DELETE FROM bank_proof WHERE account=?1", [ACCT]).unwrap();
        let none: HashMap<String, usize> = HashMap::new();
        let tied: HashMap<String, f64> = [(ACCT.to_string(), 0.0)].into_iter().collect();

        // Day one: two lines, both in the books exactly, the balance ties.
        let bank = vec![b("r701p_1", "2026-11-03", 40.0, "FUEL"), b("r701p_2", "2026-11-04", 265.92, "SAMPLE POWER CO")];
        let ledger = vec![l("r701p_1", "2026-11-03", 40.0, "FUEL"), l("r701p_2", "2026-11-04", 265.92, "SAMPLE POWER CO")];
        let p = compare_paired(&bank, &ledger, &Default::default(), &fed());
        let out = save(&c, &bank, &ledger, &p, &tied, &none, "2026-11-05T09:00:00Z", "2026-11-05").unwrap();
        assert_eq!(out[0]["proven"], true);
        assert_eq!(out[0]["days_proven"], 1);
        let tie: String = c.query_row("SELECT ledger_id FROM bank_line WHERE id='r701p_2'", [], |r| r.get(0)).unwrap();
        assert_eq!(tie, "r701p_2", "the line names its ledger row");

        // Checked again the same day: still one proof row for the day, not two.
        save(&c, &bank, &ledger, &p, &tied, &none, "2026-11-05T15:00:00Z", "2026-11-05").unwrap();
        let n: i64 = c.query_row("SELECT COUNT(*) FROM bank_proof WHERE account=?1", [ACCT], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);

        // Day two: proven again, two days in a row.
        let out = save(&c, &bank, &ledger, &p, &tied, &none, "2026-11-06T09:00:00Z", "2026-11-06").unwrap();
        assert_eq!(out[0]["days_proven"], 2);

        // Day three: the bank lists a third the books lack, and stops listing the first. Not proven, the row is
        // named, the dropped line is marked gone and kept, and the run of proven days ends.
        let bank = vec![b("r701p_2", "2026-11-04", 265.92, "SAMPLE POWER CO"), b("r701p_3", "2026-11-06", 19.0, "COFFEE")];
        let p = compare_paired(&bank, &ledger, &Default::default(), &fed());
        let out = save(&c, &bank, &ledger, &p, &tied, &none, "2026-11-07T09:00:00Z", "2026-11-07").unwrap();
        assert_eq!(out[0]["proven"], false);
        assert_eq!(out[0]["missing"], 1);
        assert_eq!(out[0]["days_proven"], 0);
        assert!(out[0]["rows"].as_array().unwrap().iter().any(|r| r["description"] == "COFFEE" && r["kind"] == "missing"));
        let gone: String = c.query_row("SELECT gone_at FROM bank_line WHERE id='r701p_1'", [], |r| r.get(0)).unwrap();
        assert_eq!(gone, "2026-11-07T09:00:00Z");
        assert_eq!(latest(&c)[ACCT]["day"], "2026-11-07");

        // Every transaction matches but the balance is a cent off, or a taken-back row is still held: not proven.
        let bank = vec![b("r701p_2", "2026-11-04", 265.92, "SAMPLE POWER CO")];
        let ledger = vec![l("r701p_2", "2026-11-04", 265.92, "SAMPLE POWER CO")];
        let p = compare_paired(&bank, &ledger, &Default::default(), &fed());
        let off: HashMap<String, f64> = [(ACCT.to_string(), -0.01)].into_iter().collect();
        assert_eq!(save(&c, &bank, &ledger, &p, &off, &none, "2026-11-08T09:00:00Z", "2026-11-08").unwrap()[0]["proven"], false);
        let held: HashMap<String, usize> = [(ACCT.to_string(), 1)].into_iter().collect();
        assert_eq!(save(&c, &bank, &ledger, &p, &tied, &held, "2026-11-09T09:00:00Z", "2026-11-09").unwrap()[0]["proven"], false);
        assert_eq!(save(&c, &bank, &ledger, &p, &tied, &none, "2026-11-10T09:00:00Z", "2026-11-10").unwrap()[0]["proven"], true);

        c.execute("DELETE FROM bank_line WHERE account=?1", [ACCT]).unwrap();
        c.execute("DELETE FROM bank_proof WHERE account=?1", [ACCT]).unwrap();
    }
}
