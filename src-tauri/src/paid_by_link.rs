//! R-770: an invoice whose linked bank payments cover it is paid, on every screen.
//!
//! Jack, 2026-12-09: "if payments are tied to invoices, it needs to be marked green as paid. not sit as overdue even
//! tho finacials are linked". The customer portal and the PDF stamp already read paid from the bank links
//! (`invoice::stamp_paid`), but the calendar, the overdue sweep and every list read only `invoices.status`. So this
//! desktop, the one writer, sets the status itself:
//!
//! - **Paid.** A draft, sent or overdue invoice whose `buyer_payment` links on its deals reach its total (else its
//!   deal's gross) less 50 cents becomes `paid`, dated the latest linked payment, and `paid_by_link` keeps the status it
//!   had. Part paid stays as it is.
//! - **Back.** An invoice the links marked paid goes back when they stop covering it: to draft if it was a draft, else
//!   overdue past its due day, else sent. Never when it was since marked paid by hand (that clears `paid_by_link`), and
//!   never while its deal is completed or marked payment received.
//!
//! The server never writes this: two writers of one rule, each reading its own copy of the links, could flip an invoice
//! back and forth. It reads the same rule for the calendar instead.

use rusqlite::Connection;

/// What one invoice needs.
#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    Keep,
    /// Mark it paid on this day ('YYYY-MM-DD').
    Paid(String),
    /// Put it back to this status.
    Back(&'static str),
}

/// One invoice as the rule reads it.
#[derive(Debug, Clone)]
pub struct Row {
    pub id: String,
    pub status: String,
    /// The status it had before its links marked it paid; '' when they did not.
    pub paid_by_link: String,
    pub total: f64,
    pub due: String,
    pub complete: bool,
    /// The stage of its most advanced live deal ('' for none).
    pub stage: String,
    pub gross: f64,
    pub linked: f64,
    /// The latest linked payment's day, '' for none.
    pub last_paid: String,
}

pub fn decide(r: &Row, today: &str) -> Step {
    let target = if r.total > 0.01 { r.total } else { r.gross };
    let covered = target > 0.01 && r.linked >= target - 0.5;
    match r.status.as_str() {
        "draft" | "sent" | "overdue" if covered => {
            let day = if r.last_paid.is_empty() { today.to_string() } else { r.last_paid.clone() };
            Step::Paid(day)
        }
        "paid" if !r.paid_by_link.is_empty() && !covered => {
            let marked = r.complete
                || matches!(r.stage.as_str(), "payment_received" | "paid" | "supplier_paid" | "complete" | "completed");
            if marked {
                Step::Keep
            } else if r.paid_by_link == "draft" {
                Step::Back("draft")
            } else if !r.due.is_empty() && r.due.get(..10).unwrap_or(&r.due) < today {
                Step::Back("overdue")
            } else {
                Step::Back("sent")
            }
        }
        _ => Step::Keep,
    }
}

/// Every invoice the rule would change, read in one pass.
pub fn changes(conn: &Connection, today: &str) -> rusqlite::Result<Vec<(Row, Step)>> {
    let mut stmt = conn.prepare(
        "SELECT i.id, COALESCE(i.status,''), COALESCE(i.paid_by_link,''), COALESCE(i.total,0), COALESCE(i.due_date,''),
                COALESCE(i.is_complete,0), COALESCE(df.stage,''), COALESCE(df.gross_revenue,0),
                COALESCE((SELECT SUM(a.amount) FROM bank_allocation a JOIN bank_txn bt ON bt.id=a.bank_txn_id
                          JOIN deal_flows d ON d.id=a.deal_flow_id
                          WHERE a.role='buyer_payment' AND d.invoice_id=i.id), 0),
                COALESCE((SELECT MAX(substr(bt.posted_at,1,10)) FROM bank_allocation a JOIN bank_txn bt ON bt.id=a.bank_txn_id
                          JOIN deal_flows d ON d.id=a.deal_flow_id
                          WHERE a.role='buyer_payment' AND d.invoice_id=i.id), '')
         FROM invoices i
         LEFT JOIN deal_flows df ON df.id = (
             SELECT d.id FROM deal_flows d WHERE d.invoice_id=i.id AND COALESCE(d.archived,0)=0
             ORDER BY CASE d.stage WHEN 'complete' THEN 4 WHEN 'completed' THEN 4 WHEN 'supplier_paid' THEN 3
                                   WHEN 'payment_received' THEN 2 WHEN 'paid' THEN 2 ELSE 1 END DESC,
                      d.created_at DESC LIMIT 1)
         WHERE COALESCE(i.voided,0)=0 AND COALESCE(i.archived,0)=0
           AND (i.status IN ('draft','sent','overdue') OR (i.status='paid' AND COALESCE(i.paid_by_link,'')!=''))",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Row {
            id: r.get(0)?,
            status: r.get(1)?,
            paid_by_link: r.get(2)?,
            total: r.get(3)?,
            due: r.get(4)?,
            complete: r.get::<_, i64>(5)? != 0,
            stage: r.get(6)?,
            gross: r.get(7)?,
            linked: r.get(8)?,
            last_paid: r.get(9)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let row = row?;
        let step = decide(&row, today);
        if step != Step::Keep {
            out.push((row, step));
        }
    }
    Ok(out)
}

/// Apply the rule to every invoice and sync what changed. Returns (marked paid, put back). Cheap enough to run after
/// every link and every minute: one query, and a write only for an invoice that changes.
pub fn settle_all() -> Result<(u32, u32), String> {
    use serde_json::{Map, Value};
    let today = crate::commands::central_today().format("%Y-%m-%d").to_string();
    let todo = {
        let conn = crate::db::pool().get().map_err(|e| e.to_string())?;
        changes(&conn, &today).map_err(|e| e.to_string())?
    };
    let (mut paid, mut back) = (0u32, 0u32);
    for (row, step) in todo {
        let conn = crate::db::pool().get().map_err(|e| e.to_string())?;
        let mut cols = Map::new();
        match step {
            Step::Paid(day) => {
                // Guarded on the status it was read with, so a hand change in between wins.
                let n = conn
                    .execute(
                        "UPDATE invoices SET status='paid', paid_at=?1, paid_by_link=?2 WHERE id=?3 AND status=?2",
                        rusqlite::params![day, row.status, row.id],
                    )
                    .map_err(|e| e.to_string())?;
                if n == 0 {
                    continue;
                }
                cols.insert("status".into(), Value::String("paid".into()));
                cols.insert("paid_at".into(), Value::String(day));
                cols.insert("paid_by_link".into(), Value::String(row.status.clone()));
                paid += 1;
            }
            Step::Back(status) => {
                let n = conn
                    .execute(
                        "UPDATE invoices SET status=?1, paid_at=NULL, paid_by_link='' WHERE id=?2 AND status='paid' AND paid_by_link=?3",
                        rusqlite::params![status, row.id, row.paid_by_link],
                    )
                    .map_err(|e| e.to_string())?;
                if n == 0 {
                    continue;
                }
                cols.insert("status".into(), Value::String(status.into()));
                cols.insert("paid_at".into(), Value::Null);
                cols.insert("paid_by_link".into(), Value::String(String::new()));
                back += 1;
            }
            Step::Keep => continue,
        }
        drop(conn);
        if let Err(e) = crate::sync::record_upsert("invoices", &row.id, cols) {
            tracing::warn!("paid_by_link: sync failed for {}: {}", row.id, e);
        }
    }
    if paid + back > 0 {
        crate::netsync::push_now();
    }
    Ok((paid, back))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(status: &str, by: &str, total: f64, linked: f64) -> Row {
        Row {
            id: "i1".into(),
            status: status.into(),
            paid_by_link: by.into(),
            total,
            due: "2026-12-01".into(),
            complete: false,
            stage: "invoiced".into(),
            gross: 0.0,
            linked,
            last_paid: "2026-12-03".into(),
        }
    }

    #[test]
    fn links_that_cover_an_invoice_mark_it_paid_on_the_payment_day() {
        assert_eq!(decide(&row("overdue", "", 5000.0, 5000.0), "2026-12-09"), Step::Paid("2026-12-03".into()));
        assert_eq!(decide(&row("sent", "", 5000.0, 4999.6), "2026-12-09"), Step::Paid("2026-12-03".into()), "50 cents");
        assert_eq!(decide(&row("draft", "", 5000.0, 5000.0), "2026-12-09"), Step::Paid("2026-12-03".into()));
        let mut by_gross = row("sent", "", 0.0, 800.0);
        by_gross.gross = 800.0;
        assert_eq!(decide(&by_gross, "2026-12-09"), Step::Paid("2026-12-03".into()), "no total: the deal's gross");
    }

    #[test]
    fn part_paid_and_nothing_linked_stay_as_they_are() {
        assert_eq!(decide(&row("overdue", "", 5000.0, 3000.0), "2026-12-09"), Step::Keep);
        assert_eq!(decide(&row("sent", "", 5000.0, 0.0), "2026-12-09"), Step::Keep);
        assert_eq!(decide(&row("sent", "", 0.0, 0.0), "2026-12-09"), Step::Keep, "nothing to cover");
        assert_eq!(decide(&row("paid", "", 5000.0, 0.0), "2026-12-09"), Step::Keep, "marked paid by hand");
    }

    #[test]
    fn an_invoice_the_links_marked_paid_goes_back_when_they_stop_covering_it() {
        assert_eq!(decide(&row("paid", "overdue", 5000.0, 3000.0), "2026-12-09"), Step::Back("overdue"));
        assert_eq!(decide(&row("paid", "sent", 5000.0, 0.0), "2026-11-20"), Step::Back("sent"), "not due yet");
        assert_eq!(decide(&row("paid", "sent", 5000.0, 0.0), "2026-12-09"), Step::Back("overdue"), "past due");
        assert_eq!(decide(&row("paid", "draft", 5000.0, 0.0), "2026-12-09"), Step::Back("draft"));
        assert_eq!(decide(&row("paid", "sent", 5000.0, 5000.0), "2026-12-09"), Step::Keep, "still covered");
    }

    #[test]
    fn a_completed_deal_or_one_marked_received_keeps_its_invoice_paid() {
        let mut done = row("paid", "sent", 5000.0, 0.0);
        done.complete = true;
        assert_eq!(decide(&done, "2026-12-09"), Step::Keep);
        let mut received = row("paid", "sent", 5000.0, 0.0);
        received.stage = "payment_received".into();
        assert_eq!(decide(&received, "2026-12-09"), Step::Keep);
    }

    #[test]
    fn changes_reads_the_links_on_every_deal_of_the_invoice() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE invoices (id TEXT, status TEXT, paid_by_link TEXT DEFAULT '', total REAL, due_date TEXT,
                 is_complete INTEGER DEFAULT 0, voided INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, paid_at TEXT);
             CREATE TABLE deal_flows (id TEXT, invoice_id TEXT, stage TEXT, gross_revenue REAL, archived INTEGER DEFAULT 0,
                 created_at TEXT);
             CREATE TABLE bank_txn (id TEXT, posted_at TEXT);
             CREATE TABLE bank_allocation (id TEXT, bank_txn_id TEXT, deal_flow_id TEXT, amount REAL, role TEXT);
             INSERT INTO invoices (id,status,total,due_date) VALUES ('covered','overdue',5000,'2026-12-01'),
                 ('part','sent',5000,'2026-12-01'), ('gone','sent',100,'2026-12-01'), ('void','sent',100,'2026-12-01');
             UPDATE invoices SET voided=1 WHERE id='void';
             INSERT INTO deal_flows VALUES ('d1','covered','invoiced',5000,0,'a'), ('d2','covered','invoiced',0,0,'b'),
                 ('d3','part','invoiced',5000,0,'a'), ('d4','gone','invoiced',100,0,'a'), ('d5','void','invoiced',100,0,'a');
             INSERT INTO bank_txn VALUES ('t1','2026-11-28'), ('t2','2026-12-03T00:00:00'), ('t3','2026-12-02'),
                 ('t5','2026-12-02');
             INSERT INTO bank_allocation VALUES ('a1','t1','d1',2000,'buyer_payment'), ('a2','t2','d2',3000,'buyer_payment'),
                 ('a3','t3','d3',3000,'buyer_payment'), ('a4','t3','d3',2000,'supplier_payment'),
                 ('a5','gone_txn','d4',100,'buyer_payment'), ('a6','t5','d5',100,'buyer_payment');",
        )
        .unwrap();
        let got = changes(&conn, "2026-12-09").unwrap();
        let ids: Vec<(&str, &Step)> = got.iter().map(|(r, s)| (r.id.as_str(), s)).collect();
        // Two deals' links add up; a supplier payment is not the buyer's; a link to a bank row that is gone counts
        // nothing; a voided invoice is left alone.
        assert_eq!(ids, vec![("covered", &Step::Paid("2026-12-03".into()))]);
    }
}
