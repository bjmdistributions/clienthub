//! R-287 — deciding which bank transactions are the same real transaction.
//!
//! The pure half of `dedupe_bank_txns` and of `plaid_sync`'s account matching: no pool, no
//! oplog, no clock. Every rule here decides whether money is DELETED, so every rule is a
//! plain function over rows that a test can hand a fixture — including a copy of the live
//! book (`live_book_plan`, ignored by default).
//!
//! What it was written for (2026-09-14): Chase upgraded the business account and renamed it,
//! one product name to another. Same last-4, the same Plaid account id delivering rows under
//! both names, over 99% of transactions identical — but the account NAME was part of every
//! duplicate check, so a re-pull put sixteen months of history on the books a second time and
//! not one row looked like a duplicate.
//!
//! The rule the whole module holds to: a duplicate is the same transaction seen twice —
//! identical account, date, amount, direction and memo, with no stored detail (merchant,
//! payment metadata, bank timestamp, check number, wire reference, statement id) that
//! disagrees. A field only one copy carries is not a disagreement; a field both carry and
//! that differs sends the group to a person instead of deleting anything.

use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use crate::commands::bank_txn_reference;

/// One `bank_txn` row — as much of it as the duplicate decision reads.
#[derive(Clone, Debug, Default)]
pub struct TxnRow {
    pub id: String,
    pub account: String,
    pub date: String,
    pub amount: f64,
    pub dir: String,
    pub desc: String,
    pub memo_raw: String,
    pub check_num: String,
    pub wire_ref: String,
    pub fitid: String,
    pub raw_json: String,
    pub imported_at: String,
    pub created_at: String,
    /// `reviewed = 1`: a person booked it.
    pub reviewed: bool,
    /// Tied to money somewhere else — an allocation, refund, loan, cash purchase, business
    /// expense, or the loan-repayment tag. A linked row is never removed by this module.
    pub linked: bool,
    pub category: String,
    pub counterparty_name: String,
    pub counterparty_type: String,
    pub counterparty_id: String,
    pub note: String,
    pub confirmed_method: String,
}

/// The provenance `plaid_sync` stamps into `raw_json`. Empty strings when absent.
#[derive(Default)]
struct Meta {
    pa: String,
    dt: String,
    merchant: String,
    pm: BTreeMap<String, String>,
    /// Plaid's `pending` flag (R-289), stamped since v0.16.63. False when absent.
    pending: bool,
    /// The bank retracted this row and it was kept because it holds booked work.
    retracted: bool,
}

fn meta(raw: &str) -> Meta {
    let Ok(Value::Object(o)) = serde_json::from_str::<Value>(raw) else { return Meta::default() };
    let s = |k: &str| o.get(k).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let mut pm = BTreeMap::new();
    if let Some(Value::Object(m)) = o.get("pm") {
        for (k, v) in m {
            if let Some(x) = v.as_str().map(str::trim).filter(|x| !x.is_empty()) {
                pm.insert(k.clone(), x.to_string());
            }
        }
    }
    Meta {
        pa: s("pa"), dt: s("dt"), merchant: s("merchant"), pm,
        pending: o.get("pnd").and_then(|v| v.as_bool()).unwrap_or(false),
        retracted: o.get("rtr").is_some_and(|v| !v.is_null()),
    }
}

/// (pending at the bank, retracted by the bank) as stamped in `raw_json`.
pub fn pending_and_retracted(raw: &str) -> (bool, bool) {
    let m = meta(raw);
    (m.pending, m.retracted)
}

/// One posted transaction that has taken over (or could take over) the booking of a copy the
/// bank retracted or has not posted yet (R-289).
#[derive(Clone, Debug, serde::Serialize)]
pub struct Takeover {
    /// The booked copy — retracted by the bank, or still pending.
    pub from_id: String,
    /// The posted copy the booking moves onto.
    pub to_id: String,
    /// Same amount to the cent, within 7 days, and the only candidate on both sides — safe to
    /// carry over without asking.
    pub automatic: bool,
}

/// R-289 — "I book something and the next day it undoes itself and I book it again."
///
/// A card charge is pending when Jack books it. When it posts, Plaid retracts the pending id and
/// sends the posted charge under a NEW id — and for card accounts usually without
/// `pending_transaction_id`, so `settle_pending_twin` has nothing to pair on. The posted copy
/// imports unbooked (correctly: a same-connection content match is churn, gotchas §11), the
/// booked pending copy is KEPT with `raw_json.rtr` (booked work is never deleted), and the same
/// money is on the books twice: once booked, once asking to be booked again.
///
/// The pairing here is the bank-less half of that settle. A candidate pair is a booked copy the
/// bank has RETRACTED (or, for a chip only, one still pending) and a posted, non-retracted copy
/// on the same account, same direction, dated from one day before to ten days after, with an
/// amount within 30% (card holds settle for a different amount: tips, hotel incidentals).
///
/// Automatic only when the retracted copy and the posted copy match to the cent within seven
/// days on the same account (its label, or its last four digits when the account was renamed
/// or a second device labels it differently: R-497) and each is the other's ONLY candidate. That is safe even when it is wrong about which
/// charge is which: the bank has already said the retracted row does not exist, so retiring it
/// removes no real money — the worst case is its category landing on the posted charge, which is
/// reported and visible. Everything else is a one-click chip for a person.
///
/// R-518: that worst case held only for a row with a category. A retracted row tied to money (a
/// deal allocation, a refund, a loan) moves those ties onto the posted copy, so an unrelated
/// round-amount wire or Zelle on the same account that week took a deal's payment silently. A
/// linked row is automatic only when the two memos also name the same merchant or person.
///
/// R-579: every row. Jack: "some transactions are legit completely different and they should not
/// be swapped. they have different names and dates." A same-amount pair whose memos share no
/// merchant word is a chip for a person, never automatic. A pair a person marked "not the same"
/// (`raw_json.nt` on either row, see `not_same_of`) is not offered at all.
pub fn takeover_pairs(rows: &[TxnRow], aliases: &HashMap<String, String>) -> Vec<Takeover> {
    let acct_of = |a: &str| aliases.get(a).cloned().unwrap_or_else(|| a.to_string());
    let metas: Vec<Meta> = rows.iter().map(|r| meta(&r.raw_json)).collect();
    // From: booked, and retracted or still pending.
    let froms: Vec<usize> = (0..rows.len())
        .filter(|&i| (rows[i].reviewed || rows[i].linked) && (metas[i].retracted || metas[i].pending))
        .collect();
    // To: posted and not retracted.
    let tos: Vec<usize> = (0..rows.len())
        .filter(|&i| !metas[i].retracted && !metas[i].pending && !rows[i].date.is_empty())
        .collect();
    let mut by_from: BTreeMap<usize, Vec<(usize, bool)>> = BTreeMap::new();
    let mut by_to: BTreeMap<usize, Vec<(usize, bool)>> = BTreeMap::new();
    for &f in &froms {
        let fr = &rows[f];
        let f_acct = acct_of(&fr.account);
        let f_words = merchant_words(&fr.desc);
        let f_not = not_same_of(&fr.raw_json);
        for &t in &tos {
            let tr = &rows[t];
            if t == f || tr.dir != fr.dir || fr.amount <= 0.0 { continue; }
            if f_not.iter().any(|x| x == &tr.id) || not_same_of(&tr.raw_json).iter().any(|x| x == &fr.id) { continue; }
            let same_label = acct_of(&tr.account) == f_acct;
            let same_mask = !label_mask(&tr.account).is_empty() && label_mask(&tr.account) == label_mask(&fr.account);
            if !same_label && !same_mask { continue; }
            let Some(gap) = signed_day_gap(&tr.date, &fr.date) else { continue };
            if !(-1..=10).contains(&gap) { continue; }
            // R-615: a copy is the same amount to the cent, nothing else. Jack: "it has to be the exact exact exact
            // dollar ammount". The 30% allowance for card holds and tips offered a $766.66 Zelle as the copy of a
            // $1,000 one, and a $2,750 one for $3,094.
            let same_amount = (tr.amount - fr.amount).abs() < 0.005;
            if !same_amount { continue; }
            // R-615: two Zelles with different confirmation numbers are two payments.
            if zelle_refs_differ(&fr.desc, &tr.desc) { continue; }
            // R-615: a posted row a person already booked under another category is a different payment
            // (a Zelle booked as a receipt was offered as the copy of a customer refund).
            if tr.reviewed && fr.reviewed && !tr.category.is_empty() && !fr.category.is_empty() && tr.category != fr.category { continue; }
            let words_agree = !f_words.is_disjoint(&merchant_words(&tr.desc));
            let exact = (same_label || same_mask) && metas[f].retracted && same_amount && gap <= 7 && words_agree;
            by_from.entry(f).or_default().push((t, exact));
            by_to.entry(t).or_default().push((f, exact));
        }
    }
    // Automatic: a closed cluster of identical copies. Every retracted copy in it matches every
    // posted copy in it exactly and nothing outside it, and every posted copy's only
    // candidates are those retracted copies. Identical amounts on one account in one week, so
    // which retracted copy lands on which posted copy changes nothing; pair them one for one in
    // date order. A cluster with more retracted than posted copies leaves the extras kept.
    let mut automatic: HashSet<(usize, usize)> = HashSet::new();
    let mut seen: HashSet<usize> = HashSet::new();
    for (&f, cands) in &by_from {
        if seen.contains(&f) || !cands.iter().all(|&(_, e)| e) { continue; }
        let tos_set: BTreeSet<usize> = cands.iter().map(|&(t, _)| t).collect();
        let froms_set: BTreeSet<usize> = tos_set.iter()
            .flat_map(|t| by_to[t].iter().map(|&(ff, _)| ff)).collect();
        let closed = froms_set.iter().all(|ff| {
            by_from[ff].iter().all(|&(_, e)| e)
                && by_from[ff].iter().map(|&(t, _)| t).collect::<BTreeSet<_>>() == tos_set
        }) && tos_set.iter().all(|t| by_to[t].iter().all(|&(_, e)| e));
        seen.extend(froms_set.iter().cloned());
        if !closed { continue; }
        let by_date = |s: &BTreeSet<usize>| {
            let mut v: Vec<usize> = s.iter().cloned().collect();
            v.sort_by(|a, b| rows[*a].date.cmp(&rows[*b].date).then(rows[*a].id.cmp(&rows[*b].id)));
            v
        };
        for (ff, t) in by_date(&froms_set).into_iter().zip(by_date(&tos_set)) {
            automatic.insert((ff, t));
        }
    }
    let mut out = Vec::new();
    for (f, cands) in &by_from {
        let paired = automatic.iter().any(|&(ff, _)| ff == *f);
        for &(t, _) in cands {
            let auto = automatic.contains(&(*f, t));
            // A retracted copy already paired automatically offers no chips elsewhere.
            if paired && !auto { continue; }
            out.push(Takeover { from_id: rows[*f].id.clone(), to_id: rows[t].id.clone(), automatic: auto });
        }
    }
    out
}

/// One copy of a payment that came in through a bank link that no longer feeds its account, and
/// the feeding link's copy of the same payment that takes its place (R-600).
#[derive(Clone, Debug, serde::Serialize)]
pub struct LinkTwin {
    /// The stray copy: brought in by another link (`raw_json.pa` is not one this computer feeds).
    pub from_id: String,
    /// The feeding link's copy of the same payment.
    pub to_id: String,
}

/// R-600: "two of the exact same payments". Before R-590 two computers each held their own link to
/// the same account, and the bank gives one payment a different id on each link, so a payment could
/// be on the books twice, booked on one copy and not the other. Since R-590 one link feeds each
/// account; this pairs every copy the OTHER links brought in with the feeding link's copy of the same
/// payment, so the stray copy hands over any booking and goes.
///
/// `fed_pas` are the Plaid account ids of the links this computer feeds. A stray is a row whose `pa` is
/// set and is not one of them, on an account a fed row is on (its label, or its last four digits).
/// Rows with no `pa` (statements, typed lines) are never strays. A pair is the same direction, the same
/// amount to the cent, the memos name the same merchant or person or read the same (R-579: different
/// names are never paired), and nothing the bank stamped disagrees (check number, wire or memo reference,
/// statement id, merchant, payment details). Two posted copies must be dated the same day: the bank dates
/// one transaction the same on every link, so a different day is a different payment (review: a feeding
/// link that has not delivered a payment yet must not take a same-amount payment from the next day). Only
/// when one side is still pending may the dates be up to 3 days apart. Pairs are made per connected group of candidates, one for
/// one, closest dates first, and only when every stray in the group gets its own feeding copy: a stray
/// with no copy of its own may be a payment the feeding link has not delivered, so it is kept for Check
/// against bank to name.
pub fn link_twins(rows: &[TxnRow], fed_pas: &HashSet<String>, aliases: &HashMap<String, String>) -> Vec<LinkTwin> {
    if fed_pas.is_empty() { return Vec::new(); }
    let acct_of = |a: &str| aliases.get(a).cloned().unwrap_or_else(|| a.to_string());
    let metas: Vec<Meta> = rows.iter().map(|r| meta(&r.raw_json)).collect();
    let usable = |i: usize| !rows[i].date.is_empty() && rows[i].amount > 0.0;
    let fed: Vec<usize> = (0..rows.len())
        .filter(|&i| usable(i) && fed_pas.contains(&metas[i].pa) && !metas[i].retracted).collect();
    let same_account = |a: &TxnRow, b: &TxnRow| {
        acct_of(&a.account) == acct_of(&b.account)
            || (!label_mask(&a.account).is_empty() && label_mask(&a.account) == label_mask(&b.account))
    };
    let strays: Vec<usize> = (0..rows.len())
        .filter(|&i| usable(i) && !metas[i].pa.is_empty() && !fed_pas.contains(&metas[i].pa)
            && fed.iter().any(|&t| same_account(&rows[i], &rows[t])))
        .collect();
    // Candidate edges (stray, fed, |days apart|).
    let mut edges: Vec<(usize, usize, i64)> = Vec::new();
    for &f in &strays {
        let fr = &rows[f];
        let f_words = merchant_words(&fr.desc);
        let f_not = not_same_of(&fr.raw_json);
        for &t in &fed {
            let tr = &rows[t];
            if tr.dir != fr.dir || (tr.amount - fr.amount).abs() >= 0.005 || !same_account(fr, tr) { continue; }
            if f_not.iter().any(|x| x == &tr.id) || not_same_of(&tr.raw_json).iter().any(|x| x == &fr.id) { continue; }
            let Some(gap) = signed_day_gap(&tr.date, &fr.date) else { continue };
            let either_pending = metas[f].pending || metas[t].pending;
            if gap.abs() > if either_pending { 3 } else { 0 } { continue; }
            if !same_payee_words(&fr.desc, &f_words, &tr.desc) { continue; }
            if metadata_conflict(fr, tr, false).is_some() { continue; }
            if let (Some(a), Some(b)) = (bank_txn_reference(&fr.desc), bank_txn_reference(&tr.desc)) {
                if a != b { continue; }
            }
            edges.push((f, t, gap.abs()));
        }
    }
    // Connected groups over the candidate edges (stray i as node i, fed t as node t; one index space).
    let mut parent: Vec<usize> = (0..rows.len()).collect();
    fn root(p: &mut Vec<usize>, mut x: usize) -> usize { while p[x] != x { p[x] = p[p[x]]; x = p[x]; } x }
    for &(f, t, _) in &edges { let (a, b) = (root(&mut parent, f), root(&mut parent, t)); if a != b { parent[a] = b; } }
    let mut groups: BTreeMap<usize, Vec<(usize, usize, i64)>> = BTreeMap::new();
    for &e in &edges { let g = root(&mut parent, e.0); groups.entry(g).or_default().push(e); }
    let mut out = Vec::new();
    for (_, mut es) in groups {
        let froms: BTreeSet<usize> = es.iter().map(|e| e.0).collect();
        let tos: BTreeSet<usize> = es.iter().map(|e| e.1).collect();
        if tos.len() < froms.len() { continue; }
        es.sort_by(|a, b| a.2.cmp(&b.2)
            .then(rows[a.0].date.cmp(&rows[b.0].date)).then(rows[a.1].date.cmp(&rows[b.1].date))
            .then(rows[a.0].id.cmp(&rows[b.0].id)).then(rows[a.1].id.cmp(&rows[b.1].id)));
        let (mut used_f, mut used_t) = (HashSet::new(), HashSet::new());
        let mut pairs = Vec::new();
        for (f, t, _) in es {
            if used_f.contains(&f) || used_t.contains(&t) { continue; }
            used_f.insert(f); used_t.insert(t);
            pairs.push(LinkTwin { from_id: rows[f].id.clone(), to_id: rows[t].id.clone() });
        }
        if used_f.len() == froms.len() { out.extend(pairs); }
    }
    out
}

/// R-600: two memos are the same payment's when they read the same or share a merchant or person word.
/// R-579: different names are never one payment.
pub fn same_payee(a: &str, b: &str) -> bool { same_payee_words(a, &merchant_words(a), b) }

fn same_payee_words(a: &str, a_words: &HashSet<String>, b: &str) -> bool {
    (!norm(a).is_empty() && norm(a) == norm(b)) || !a_words.is_disjoint(&merchant_words(b))
}

/// One row the bank retracted that is still on the books (R-497), with every posted copy that
/// could take over its booking.
#[derive(Clone, Debug, serde::Serialize)]
pub struct Retracted {
    pub id: String,
    /// From `takeover_pairs`: the posted copies, automatic or for a person to confirm.
    pub matches: Vec<Takeover>,
    /// No posted copy, and today is past the far edge of the pairing window (ten days after
    /// the row's date), so none can arrive: the bank cancelled the charge outright.
    pub cancelled: bool,
    /// R-701: with no posted copy of the same amount, the posted rows on the account around then that could be
    /// the charge under its final amount (`replacement_candidates`), closest amount first. Empty when `matches`
    /// is not.
    pub candidates: Vec<String>,
}

/// R-497 — "how do i ensure that that is actually the case". Every retracted row, each with
/// the posted copies that match it, or marked cancelled once no copy can still arrive. `today`
/// is `YYYY-MM-DD`.
pub fn retracted_rows(rows: &[TxnRow], aliases: &HashMap<String, String>, today: &str) -> Vec<Retracted> {
    let pairs = takeover_pairs(rows, aliases);
    rows.iter().filter(|r| meta(&r.raw_json).retracted).map(|r| {
        let matches: Vec<Takeover> = pairs.iter().filter(|t| t.from_id == r.id).cloned().collect();
        let cancelled = matches.is_empty() && signed_day_gap(today, &r.date).is_some_and(|g| g > 10);
        let candidates = if matches.is_empty() { replacement_candidates(rows, aliases, r) } else { Vec::new() };
        Retracted { id: r.id.clone(), matches, cancelled, candidates }
    }).collect()
}

/// R-701 (Jack, 2026-12-01: "its trying to say my bank cancelled a charge b ut it didnt"). A bank never says
/// "cancelled": it withdraws an id. A charge that posts for another amount (a tip, a fuel or hotel hold, a foreign
/// card), or later than the pairing window, has no copy under `takeover_pairs`' exact-cent rule (R-615, which stays:
/// nothing here is ever automatic), and the list then told him the money never moved. These are the posted rows a
/// person is shown beside the withdrawn one to pick from: same account (label or last four), same direction, dated
/// from three days before to three weeks after, any amount, never a pair he marked not the same. Closest amount
/// first, then closest day; six at most.
pub fn replacement_candidates(rows: &[TxnRow], aliases: &HashMap<String, String>, from: &TxnRow) -> Vec<String> {
    let acct_of = |a: &str| aliases.get(a).cloned().unwrap_or_else(|| a.to_string());
    let f_acct = acct_of(&from.account);
    let f_not = not_same_of(&from.raw_json);
    let mut out: Vec<(i64, i64, &str)> = rows.iter().filter_map(|t| {
        let m = meta(&t.raw_json);
        if t.id == from.id || m.retracted || m.pending || t.date.is_empty() || t.dir != from.dir { return None; }
        if f_not.iter().any(|x| x == &t.id) || not_same_of(&t.raw_json).iter().any(|x| x == &from.id) { return None; }
        let same_mask = !label_mask(&t.account).is_empty() && label_mask(&t.account) == label_mask(&from.account);
        if acct_of(&t.account) != f_acct && !same_mask { return None; }
        let gap = signed_day_gap(&t.date, &from.date)?;
        if !(-3..=21).contains(&gap) { return None; }
        Some((((t.amount - from.amount).abs() * 100.0).round() as i64, gap.abs(), t.id.as_str()))
    }).collect();
    out.sort();
    out.into_iter().take(6).map(|(_, _, id)| id.to_string()).collect()
}

/// R-579: the ids a person said are NOT this row's posted copy (`raw_json.nt`), so the pair is
/// never offered or carried again. Kept through sync like `nd` (`bank_flags::merge_sticky_flags`).
pub fn not_same_of(raw_json: &str) -> Vec<String> {
    serde_json::from_str::<Value>(raw_json).ok()
        .and_then(|v| v.get("nt").and_then(|n| n.as_array()).cloned())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default()
}

/// `raw_json` with `other` added to its `nt` list.
pub fn with_not_same(raw_json: &str, other: &str) -> String {
    let mut o = serde_json::from_str::<Value>(raw_json).ok()
        .and_then(|v| v.as_object().cloned()).unwrap_or_default();
    let mut list: Vec<Value> = o.get("nt").and_then(|n| n.as_array()).cloned().unwrap_or_default();
    if !list.iter().any(|x| x.as_str() == Some(other)) { list.push(Value::String(other.to_string())); }
    o.insert("nt".into(), Value::Array(list));
    Value::Object(o).to_string()
}

/// R-615: the confirmation numbers in a Zelle memo ("ZELLE PAYMENT TO SAMPLE PERSON 31234567890", "... JPM99ABCD1234"):
/// tokens of eight or more letters and digits with at least one digit, lowercased. The posted copy keeps its
/// pending copy's number (Jack's Retracted by bank list, 2026-11-05). Not `bank_txn_reference`: that one mints
/// canonical ids and must not change.
fn zelle_refs(desc: &str) -> HashSet<String> {
    desc.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| w.len() >= 8 && w.chars().any(|c| c.is_ascii_digit()))
        .map(|w| w.to_ascii_lowercase())
        .collect()
}

/// R-615: both memos are Zelles, both carry a confirmation number, and they share none.
pub fn zelle_refs_differ(a: &str, b: &str) -> bool {
    let z = |d: &str| d.to_ascii_lowercase().contains("zelle");
    if !z(a) || !z(b) { return false; }
    let (ra, rb) = (zelle_refs(a), zelle_refs(b));
    !ra.is_empty() && !rb.is_empty() && ra.is_disjoint(&rb)
}

/// The words in a memo that can name a merchant: letters only, four or more, minus the words
/// every card and bank memo shares.
fn merchant_words(desc: &str) -> HashSet<String> {
    const COMMON: [&str; 16] = ["aplpay", "online", "payment", "transfer", "debit", "credit", "card", "purchase",
        "wire", "domestic", "front", "desk", "recd", "from", "with", "zelle"];
    desc.split(|c: char| !c.is_ascii_alphabetic())
        .map(|w| w.to_lowercase())
        .filter(|w| w.len() >= 4 && !COMMON.contains(&w.as_str()))
        .collect()
}

/// `newer - older` in days, keeping the sign.
fn signed_day_gap(newer: &str, older: &str) -> Option<i64> {
    let d = |s: &str| chrono::NaiveDate::parse_from_str(&s[..s.len().min(10)], "%Y-%m-%d").ok();
    Some((d(newer)? - d(older)?).num_days())
}

fn norm(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

const MASK_SEP: &str = " \u{00b7}\u{00b7}";

/// The last-4 in a Plaid label ("BUS CHECKING ··1234" -> "1234"); "" when there is none.
pub fn label_mask(label: &str) -> &str {
    label.rsplit_once(MASK_SEP).map(|(_, m)| m.trim()).unwrap_or("")
}

/// The product name in a Plaid label, lowercased ("BUS CHECKING ··1234" -> "bus checking").
pub fn product_name(label: &str) -> String {
    label.split(MASK_SEP).next().unwrap_or(label).trim().to_lowercase()
}

/// The first stored detail on which two copies DISAGREE: both carry a value and the values
/// differ. `with_memo` is false for the same-reference pass, where the memo and the bank
/// timestamp legitimately differ because the date moved.
pub fn metadata_conflict(a: &TxnRow, b: &TxnRow, with_memo: bool) -> Option<&'static str> {
    let differ = |x: &str, y: &str| {
        let (x, y) = (norm(x), norm(y));
        !x.is_empty() && !y.is_empty() && x != y
    };
    if with_memo && differ(&a.memo_raw, &b.memo_raw) { return Some("memo"); }
    if differ(&a.check_num, &b.check_num) { return Some("check number"); }
    if differ(&a.wire_ref, &b.wire_ref) { return Some("wire reference"); }
    if differ(&a.fitid, &b.fitid) { return Some("statement id"); }
    let (ma, mb) = (meta(&a.raw_json), meta(&b.raw_json));
    if with_memo && differ(&ma.dt, &mb.dt) { return Some("bank timestamp"); }
    if differ(&ma.merchant, &mb.merchant) { return Some("merchant"); }
    for (k, v) in &ma.pm {
        if let Some(w) = mb.pm.get(k) {
            if differ(v, w) { return Some("payment details"); }
        }
    }
    None
}

fn field_ok(x: &str, y: &str) -> bool {
    let (x, y) = (norm(x), norm(y));
    x.is_empty() || y.is_empty() || x == y
}

/// The fields only a person writes — a note, a confirmed payment method, a counterparty tag —
/// agree (or one side is empty). Checked for EVERY removed copy: an unbooked copy can still
/// carry a supplier tag or a note that must not vanish.
pub fn hand_fields_compatible(loser: &TxnRow, survivor: &TxnRow) -> bool {
    field_ok(&loser.note, &survivor.note)
        && field_ok(&loser.confirmed_method, &survivor.confirmed_method)
        // counterparty_type + counterparty_id are one fact (a tag); compared as a pair.
        && (loser.counterparty_type.trim().is_empty() || survivor.counterparty_type.trim().is_empty()
            || (norm(&loser.counterparty_type) == norm(&survivor.counterparty_type)
                && loser.counterparty_id.trim() == survivor.counterparty_id.trim()))
}

/// Can a BOOKED `loser`'s booking be folded into `survivor` without losing or contradicting
/// anything? Every booking field must be equal, or empty on one side (the gap is carried).
/// Category and counterparty name are compared only here: on an unbooked row they are the
/// importer's guess, and a booked survivor's own choice rightly wins over it.
pub fn booking_compatible(loser: &TxnRow, survivor: &TxnRow) -> bool {
    field_ok(&loser.category, &survivor.category)
        && field_ok(&loser.counterparty_name, &survivor.counterparty_name)
        && hand_fields_compatible(loser, survivor)
}

/// Import-time account identity for `plaid_sync`: is `existing` (a label already on the books)
/// the same bank account as `incoming` (the label the bank sends today)?
///
/// Same label, or the same after a confirmed alias — as before. New: the same last-4 under a
/// different product name is a RENAME (the Chase upgrade), unless `live` holds `existing` —
/// the caller passes the labels reported by the item being synced and by items at OTHER
/// banks, never by another item at the same bank (a broken connection keeps its old names).
pub fn same_account(existing: &str, incoming: &str, live: &HashSet<String>, aliases: &HashMap<String, String>) -> bool {
    if existing == incoming { return true; }
    let via = |l: &str| aliases.get(l).cloned().unwrap_or_else(|| l.to_string());
    if via(existing) == via(incoming) { return true; }
    let mask = label_mask(incoming);
    !mask.is_empty() && label_mask(existing) == mask && !live.contains(existing)
}

fn content_key(r: &TxnRow) -> String {
    format!("{}|{:.2}|{}|{}", r.date, r.amount, r.dir, norm(&r.desc))
}

/// Strict content fingerprint. Two distinct memos never share one — deliberately not loosened.
pub fn fingerprint(account: &str, r: &TxnRow) -> String {
    format!("{}|{}", account.trim().to_lowercase(), content_key(r))
}

/// R-667: a row a connection brought in this long after its own date came from a history pull, not from the
/// day-to-day feed (which delivers a transaction within days of it posting).
const REPULL_DAYS: i64 = 30;

/// R-667 (Jack, 2026-11-17: "my book is wrong on all balances"). Proof by a history pull that the copies in a group
/// are one transaction seen twice, for groups where some rows predate the connection stamp. A reconnected bank
/// sends its whole history again under new ids; when those rows were also booked by the rules as they landed, every
/// pair read "a booked copy would be removed: resolve by hand" and stayed on the books (188 pairs on one card).
/// The proof: one stamped connection whose every row in the group came in at least `REPULL_DAYS` after the
/// transaction's date and after every unstamped row in the group was already on the books. That connection read
/// the account's history in one go, so it holds each real transaction once, and the older rows are what it re-read.
fn proven_by_history_pull(idxs: &[usize], rows: &[TxnRow]) -> bool {
    let mut unstamped_latest: Option<&str> = None;
    let mut by_pa: HashMap<String, Vec<usize>> = HashMap::new();
    for &i in idxs {
        let pa = meta(&rows[i].raw_json).pa;
        if pa.is_empty() {
            let at = rows[i].imported_at.as_str();
            if at.is_empty() { return false; }
            if unstamped_latest.map_or(true, |l| at > l) { unstamped_latest = Some(at); }
        } else {
            by_pa.entry(pa).or_default().push(i);
        }
    }
    let Some(latest) = unstamped_latest else { return false };
    by_pa.values().any(|v| v.iter().all(|&i| {
        let r = &rows[i];
        r.imported_at.as_str() > latest && signed_day_gap(&r.imported_at, &r.date).is_some_and(|g| g >= REPULL_DAYS)
    }))
}

fn day_gap(a: &str, b: &str) -> Option<i64> {
    let d = |s: &str| chrono::NaiveDate::parse_from_str(&s[..s.len().min(10)], "%Y-%m-%d").ok();
    Some((d(a)? - d(b)?).num_days().abs())
}

/// One label folded into another.
#[derive(Clone, Debug, serde::Serialize)]
pub struct Fold {
    pub from: String,
    pub to: String,
    /// Why the two labels are one account: "same connection" | "bank references" |
    /// "matching history" | "masks" (the older different-last-4 rule).
    pub proof: &'static str,
}

/// Labels that are ONE account renamed by the bank: the same last-4, a different product
/// name, and proof that cannot hold for two genuinely different accounts —
///
/// * **same connection**: one Plaid account id delivered rows under both names. Plaid's
///   account id names one account; it cannot be two.
/// * **bank references**: at least 95% of the smaller label's rows have an identical twin on
///   the other, and at least two of the shared transactions carry the payment rail's own
///   reference (TRN / IMAD / TRACE# / TRANSACTION# / Zelle token) in the same direction.
///   Those references are unique per payment; two accounts do not share them one-way.
/// * **matching history**: the same 95%, over at least 20 twins and 10 distinct memos.
///
/// Survivor: the name that appeared most recently (the bank's current name).
pub fn detect_renames(rows: &[TxnRow]) -> Vec<Fold> {
    #[derive(Default)]
    struct L { keys: HashMap<String, usize>, sample: HashMap<String, String>, n: usize, pas: HashSet<String>, first_import: String, last_posted: String }
    let mut per: BTreeMap<&str, L> = BTreeMap::new();
    for r in rows {
        if label_mask(&r.account).is_empty() { continue; }
        let e = per.entry(r.account.as_str()).or_default();
        let k = content_key(r);
        *e.keys.entry(k.clone()).or_default() += 1;
        e.sample.entry(k).or_insert_with(|| r.desc.clone());
        e.n += 1;
        let pa = meta(&r.raw_json).pa;
        if !pa.is_empty() { e.pas.insert(pa); }
        if !r.imported_at.is_empty() && (e.first_import.is_empty() || r.imported_at < e.first_import) {
            e.first_import = r.imported_at.clone();
        }
        if r.date > e.last_posted { e.last_posted = r.date.clone(); }
    }
    let labels: Vec<&str> = per.keys().cloned().collect();
    // Proven edges, then connected components so three names for one account fold into one.
    let mut parent: HashMap<&str, &str> = labels.iter().map(|l| (*l, *l)).collect();
    fn root<'a>(p: &HashMap<&'a str, &'a str>, mut x: &'a str) -> &'a str {
        while p[x] != x { x = p[x]; }
        x
    }
    let mut proof_of: HashMap<&str, &'static str> = HashMap::new();
    for i in 0..labels.len() {
        for j in (i + 1)..labels.len() {
            let (la, lb) = (labels[i], labels[j]);
            if label_mask(la) != label_mask(lb) || product_name(la) == product_name(lb) { continue; }
            let (a, b) = (&per[la], &per[lb]);
            let mut twins = 0usize;
            let mut ref_keys = 0usize;
            let mut memos: HashSet<String> = HashSet::new();
            for (k, ca) in &a.keys {
                if let Some(cb) = b.keys.get(k) {
                    twins += (*ca).min(*cb);
                    let desc = &a.sample[k];
                    memos.insert(norm(desc));
                    if bank_txn_reference(desc).is_some() { ref_keys += 1; }
                }
            }
            let smaller = a.n.min(b.n);
            let near_total = smaller >= 3 && twins * 100 >= smaller * 95;
            let proof = if !a.pas.is_disjoint(&b.pas) {
                "same connection"
            } else if near_total && ref_keys >= 2 {
                "bank references"
            } else if near_total && twins >= 20 && memos.len() >= 10 {
                "matching history"
            } else {
                continue;
            };
            proof_of.entry(la).or_insert(proof);
            proof_of.entry(lb).or_insert(proof);
            let (ra, rb) = (root(&parent, la), root(&parent, lb));
            if ra != rb { parent.insert(ra, rb); }
        }
    }
    let mut comps: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for l in &labels {
        if proof_of.contains_key(l) { comps.entry(root(&parent, l)).or_default().push(l); }
    }
    let mut out = Vec::new();
    for members in comps.values() {
        if members.len() < 2 { continue; }
        let survivor = *members.iter().max_by(|x, y| {
            let (a, b) = (&per[**x], &per[**y]);
            a.first_import.cmp(&b.first_import).then(a.last_posted.cmp(&b.last_posted)).then(x.cmp(y))
        }).unwrap();
        for m in members {
            if *m != survivor {
                out.push(Fold { from: m.to_string(), to: survivor.to_string(), proof: proof_of[m] });
            }
        }
    }
    out
}

/// The SAME account linked twice under a DIFFERENT last-4 (Plaid's mask can differ per link:
/// "Blue Business Cash(TM) ··1004" and "··2002"). Unchanged from v0.15.121 — FIVE conditions
/// must ALL hold, because merging two real accounts would delete real transactions:
///   1. SAME product name
///   2. >= 20 shared distinct (date, cent, direction, memo) keys
///   3. >= 95% of the smaller account's keys shared
///   4. >= 10 DISTINCT memos among the shared keys
///   5. the loser is DEMONSTRABLY DEAD: its newest posted_at is >= 7 days behind the survivor's.
pub fn detect_mask_changes(rows: &[TxnRow]) -> Vec<Fold> {
    struct Acct { keys: HashSet<String>, last_posted: String }
    let mut per: BTreeMap<&str, Acct> = BTreeMap::new();
    for r in rows {
        let e = per.entry(r.account.as_str()).or_insert_with(|| Acct { keys: HashSet::new(), last_posted: String::new() });
        e.keys.insert(content_key(r));
        if r.date > e.last_posted { e.last_posted = r.date.clone(); }
    }
    let accts: Vec<&str> = per.keys().cloned().collect();
    let mut out = Vec::new();
    for i in 0..accts.len() {
        for j in (i + 1)..accts.len() {
            let (a, b) = (accts[i], accts[j]);
            if product_name(a) != product_name(b) { continue; }                 // 1
            let (pa_, pb) = (&per[a], &per[b]);
            let shared: Vec<&String> = pa_.keys.intersection(&pb.keys).collect();
            let smaller = pa_.keys.len().min(pb.keys.len());
            if smaller == 0 || shared.len() < 20 { continue; }                  // 2
            if (shared.len() as f64 / smaller as f64) < 0.95 { continue; }      // 3
            let memos: HashSet<&str> = shared.iter().map(|k| k.splitn(4, '|').nth(3).unwrap_or("")).collect();
            if memos.len() < 10 { continue; }                                   // 4
            let (from, to) = if pa_.last_posted > pb.last_posted { (b, a) } else { (a, b) };
            match day_gap(&per[to].last_posted, &per[from].last_posted) {       // 5
                Some(d) if per[to].last_posted >= per[from].last_posted && d >= 7 => {}
                _ => continue,
            }
            out.push(Fold { from: from.to_string(), to: to.to_string(), proof: "masks" });
        }
    }
    out
}

/// Stored (already confirmed) aliases plus this run's folds, chains collapsed to one hop.
/// A stored alias wins over a fresh fold for the same label, and a fold that would close a
/// cycle is dropped.
pub fn resolve_aliases(stored: &HashMap<String, String>, fresh: &[Fold]) -> HashMap<String, String> {
    let mut map = stored.clone();
    let resolve = |m: &HashMap<String, String>, s: &str| -> String {
        let mut v = s.to_string();
        for _ in 0..9 {
            match m.get(&v) { Some(n) if *n != v => v = n.clone(), _ => break }
        }
        v
    };
    for f in fresh {
        if map.contains_key(&f.from) { continue; }
        if resolve(&map, &f.to) == f.from { continue; }
        map.insert(f.from.clone(), f.to.clone());
    }
    let snap = map.clone();
    for v in map.values_mut() { *v = resolve(&snap, v); }
    map.retain(|k, v| k != v);
    map
}

/// One copy scheduled for removal and the survivor its booking is carried onto.
#[derive(Clone, Debug, serde::Serialize)]
pub struct Removal {
    pub id: String,
    pub carry_to: String,
    /// The copy was booked; its booking is identical to (or a subset of) the survivor's.
    pub booked: bool,
    /// R-667: the copy is a history pull's re-read of a row booked before it, and the rules gave the copy another
    /// category or payee name as it landed. The row that was on the books first keeps its booking; the copy's goes
    /// with its backup. Notes, payment methods and tags still have to agree.
    pub first_booking_stands: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct AutoGroup {
    pub keep: String,
    pub keep_all: Vec<String>,
    pub remove: Vec<String>,
    pub removals: Vec<Removal>,
    pub account: String,
    pub date: String,
    pub amount: f64,
    pub direction: String,
    pub description: String,
    pub cross_account: bool,
    /// "identical" | "same reference" (the bank's reference matches, the memo or date differs).
    pub kind: &'static str,
    pub date_moved: bool,
}

pub struct Plan {
    /// The full alias map to persist (stored + this run's folds, collapsed).
    pub aliases: HashMap<String, String>,
    /// Folds found this run, with their proof.
    pub folds: Vec<Fold>,
    pub groups: Vec<AutoGroup>,
    pub review: Vec<Value>,
}

/// Decide every removal. Nothing is removed here; `dedupe_bank_txns` executes the plan with
/// a re-check, a backup and a tombstone per row.
pub fn plan(rows: &[TxnRow], stored: &HashMap<String, String>, aggressive: bool) -> Plan {
    let renames = detect_renames(rows);
    let mut folds = renames.clone();
    for m in detect_mask_changes(rows) {
        if !folds.iter().any(|f| f.from == m.from || f.to == m.from || f.from == m.to) { folds.push(m); }
    }
    let aliases = resolve_aliases(stored, &folds);
    let acct_of = |a: &str| aliases.get(a).cloned().unwrap_or_else(|| a.to_string());
    // A fresh different-last-4 fold is the weaker proof: in safe mode its removals are still
    // confirmed by hand, as before. A rename is proven, and a stored alias was confirmed by
    // the person who ran the cleanup that wrote it.
    let unconfirmed: HashSet<&str> = folds.iter()
        .filter(|f| f.proof == "masks" && !stored.contains_key(&f.from))
        .map(|f| f.from.as_str()).collect();

    let rank = |a: &usize, b: &usize| {
        let (x, y) = (&rows[*a], &rows[*b]);
        y.linked.cmp(&x.linked)
            .then(y.reviewed.cmp(&x.reviewed))
            .then(x.imported_at.cmp(&y.imported_at))
            .then(x.created_at.cmp(&y.created_at))
            .then(x.id.cmp(&y.id))
    };
    let base = |idxs: &[usize], s: &TxnRow| json!({
        "account": s.account, "date": s.date, "amount": s.amount, "direction": s.dir,
        "description": s.desc, "keep": s.id, "count": idxs.len(),
        "ids": idxs.iter().map(|&i| rows[i].id.clone()).collect::<Vec<_>>(),
    });
    let review_item = |idxs: &[usize], s: &TxnRow, reason: String, cross: bool| {
        let mut g = base(idxs, s);
        g["reason"] = json!(reason);
        if cross { g["cross_account"] = json!(true); }
        g
    };
    // Every loser needs a survivor to carry its booking to; a booked loser only onto a booked
    // survivor whose booking agrees with it.
    let removals_for = |keep: &[usize], losers: &[usize], pulled_again: bool| -> Option<Vec<Removal>> {
        losers.iter().map(|&l| {
            let lr = &rows[l];
            let mut first_booking_stands = false;
            let k = if lr.reviewed {
                match keep.iter().find(|&&k| rows[k].reviewed && booking_compatible(lr, &rows[k])) {
                    Some(&k) => k,
                    // Only for a copy a history pull brought in (long after its date) beside a row booked before it.
                    None if pulled_again && signed_day_gap(&lr.imported_at, &lr.date).is_some_and(|g| g >= REPULL_DAYS) => {
                        first_booking_stands = true;
                        *keep.iter().find(|&&k| rows[k].reviewed && rows[k].imported_at < lr.imported_at
                            && hand_fields_compatible(lr, &rows[k]))?
                    }
                    None => return None,
                }
            } else {
                *keep.iter().find(|&&k| hand_fields_compatible(lr, &rows[k]))?
            };
            Some(Removal { id: lr.id.clone(), carry_to: rows[k].id.clone(), booked: lr.reviewed, first_booking_stands })
        }).collect()
    };

    let generic_terms = ["atm", "cash", "withdrawal", "deposit", "transfer", "zelle", "venmo", "wire", "e-transfer", "check "];
    let mut groups: Vec<AutoGroup> = Vec::new();
    let mut review: Vec<Value> = Vec::new();
    let mut removed: HashSet<usize> = HashSet::new();

    // R-701 (Jack, 2026-12-01: "its trying to say my bank cancelled a charge b ut it didnt ... then i get duplicate
    // questions about bringing stuff back"). A row the bank took back is not a copy of the posted row that replaced
    // it, and neither is a pending row: the posted row is the payment, and the other one is on its way out. Ranked as
    // copies, the booked one won, so the bank's real posted transaction was removed, the taken-back row was left
    // with nothing to pair with (it read "cancelled"), and Check against bank then asked to bring the posted one
    // back, which the next clean-up removed again. A taken-back row is never in this plan, and a pending row is
    // never held against a posted one: `takeover_pairs` moves the booking onto the posted row instead.
    let flags: Vec<(bool, bool)> = rows.iter().map(|r| pending_and_retracted(&r.raw_json)).collect();
    let mut buckets: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, r) in rows.iter().enumerate() {
        if flags[i].1 { continue; }
        buckets.entry(fingerprint(&acct_of(&r.account), r)).or_default().push(i);
    }
    for idxs in buckets.values_mut() {
        if idxs.iter().any(|&i| !flags[i].0) { idxs.retain(|&i| !flags[i].0); }
    }

    for idxs in buckets.values() {
        if idxs.len() < 2 { continue; }
        let mut ordered = idxs.clone();
        ordered.sort_by(rank);
        let s = &rows[ordered[0]];

        // Every pair, every stored detail. One disagreement and nothing here is deleted.
        let mut conflict = None;
        'pairs: for (n, &i) in idxs.iter().enumerate() {
            for &j in &idxs[n + 1..] {
                if let Some(f) = metadata_conflict(&rows[i], &rows[j], true) { conflict = Some(f); break 'pairs; }
            }
        }
        if let Some(f) = conflict {
            review.push(review_item(idxs, s, format!("same date, amount and memo, but the {f} differs: could be two real transactions"), false));
            continue;
        }

        let mut per_label: BTreeMap<&str, usize> = BTreeMap::new();
        for &i in idxs { *per_label.entry(rows[i].account.as_str()).or_default() += 1; }
        let folded = per_label.len() > 1;
        let all_have_pa = !folded && idxs.iter().all(|&i| !meta(&rows[i].raw_json).pa.is_empty());
        // R-667: or a history pull proves the same thing for rows from before the stamp.
        let proven = all_have_pa || (!folded && proven_by_history_pull(idxs, rows));
        // How many copies are real. Each view of an account reports each real transaction
        // once, so within one label the answer is the most any single view reported. A view is
        // a Plaid connection (`pa`), or — for rows imported before `pa` was stamped — one
        // import run: two identical rows that arrived in the SAME run came from one pull and
        // are two real charges (several such fee pairs are on the live book). Across the
        // labels of one folded account, each label's own count is a view of the same account:
        // keep the largest — the 1-for-1 rule — so a copy is removed only when it has a twin.
        // One connection reports each real transaction once WHATEVER label it used, so a
        // connection that delivered copies under both names (a repeat charge straddling the
        // rename) floors the count too.
        let mut per_pa: HashMap<String, usize> = HashMap::new();
        for &i in idxs {
            let pa = meta(&rows[i].raw_json).pa;
            if !pa.is_empty() { *per_pa.entry(pa).or_default() += 1; }
        }
        let keep_n = if folded {
            per_label.values().cloned().max().unwrap_or(1).max(per_pa.values().cloned().max().unwrap_or(0))
        } else {
            let mut per: HashMap<String, usize> = HashMap::new();
            for &i in idxs {
                let pa = meta(&rows[i].raw_json).pa;
                *per.entry(if pa.is_empty() { format!("run:{}", rows[i].imported_at) } else { pa }).or_default() += 1;
            }
            per.values().cloned().max().unwrap_or(1)
        };

        // R-701 (Jack, 2026-12-05: "the pointless questoins that no matter what always pop up and ask me again").
        // Two rows that name each other in `nd` are two payments: he said so, or the bank's own list holds a posted
        // transaction for each (Check against bank). Counted as copies by connection, the second one was removed,
        // the check asked to bring it back, and bringing it back got it removed again.
        let real: Vec<usize> = idxs.iter().copied().filter(|&i| {
            let nd = crate::bank_near_dup::not_dup_of(&rows[i].raw_json);
            idxs.iter().any(|&j| j != i && nd.contains(&rows[j].id))
        }).collect();
        let keep_n = keep_n.max(real.len());

        let linked = idxs.iter().filter(|&&i| rows[i].linked).count();
        if linked > keep_n {
            review.push(review_item(idxs, s, "more copies are linked to deals, loans or refunds than the bank shows: resolve by hand".into(), folded));
            continue;
        }

        // The bank's current feed (the label everything folds into) holds FEWER copies than an
        // older name did — extras from an earlier duplicate episode. They are kept (they carry
        // booking work), and said out loud so they can be deleted by hand.
        if folded {
            let target = acct_of(&s.account);
            let target_n = per_label.get(target.as_str()).cloned().unwrap_or(0);
            if target_n > 0 && target_n < keep_n {
                let mut g = review_item(idxs, s, format!(
                    "all kept: the bank's current feed shows {target_n}, so delete the {} extra by hand if they are duplicates",
                    keep_n - target_n), true);
                g["account"] = json!(target);
                g["count"] = json!(keep_n);
                g["kept_extras"] = json!(true);
                review.push(g);
            }
        }

        if keep_n >= idxs.len() { continue; }
        let (keep, losers) = ordered.split_at(keep_n);
        if losers.iter().any(|i| real.contains(i)) { continue; }
        if losers.iter().any(|&i| rows[i].linked) {
            review.push(review_item(idxs, s, "a copy linked to a deal would be removed: resolve by hand".into(), folded));
            continue;
        }
        let cross = folded && per_label.keys().any(|l| unconfirmed.contains(l));
        // A booked copy is only ever removed on proof that it is a second view of one
        // transaction: every copy carries its connection, or the account's two names are a
        // proven rename. Older rows with no connection stamp keep the old rule.
        if (cross || (!folded && !proven)) && losers.iter().any(|&i| rows[i].reviewed) {
            review.push(review_item(idxs, s, "a booked copy would be removed: resolve by hand".into(), folded));
            continue;
        }
        let Some(removals) = removals_for(keep, losers, proven) else {
            review.push(review_item(idxs, s, "the copies are booked differently: resolve by hand".into(), folded));
            continue;
        };
        if cross && !aggressive {
            review.push(review_item(idxs, s, "same transaction on two account labels: confirm these accounts are one".into(), true));
            continue;
        }
        if !folded && !proven && !aggressive {
            let whole_dollar = ((s.amount * 100.0).round() as i64) % 100 == 0;
            let dl = s.desc.to_lowercase();
            let generic = s.desc.trim().is_empty() || generic_terms.iter().any(|t| dl.contains(t));
            if generic || whole_dollar || idxs.len() > 2 {
                review.push(review_item(idxs, s, (if generic { "generic memo: could be a real repeat (re-pull to confirm by connection)" }
                    else if whole_dollar { "round amount: could be a real repeat (re-pull to confirm by connection)" }
                    else { "more than two copies: re-pull to confirm by connection" }).into(), false));
                continue;
            }
        }
        removed.extend(losers.iter().cloned());
        groups.push(AutoGroup {
            keep: s.id.clone(),
            keep_all: keep.iter().map(|&i| rows[i].id.clone()).collect(),
            remove: removals.iter().map(|r| r.id.clone()).collect(),
            removals,
            account: acct_of(&s.account), date: s.date.clone(), amount: s.amount,
            direction: s.dir.clone(), description: s.desc.clone(),
            cross_account: folded, kind: "identical", date_moved: false,
        });
    }

    // The same payment whose DATE moved between two views of the account (a pending date on
    // one connection, the posted date on the other). Not identical, so the pass above leaves
    // it — but the payment rail's own reference names one payment. Only a pair, only two
    // views (two labels, or two different connections), same account, direction and amount
    // to the cent, dates within five days, no disagreeing detail.
    let mut by_ref: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, r) in rows.iter().enumerate() {
        if removed.contains(&i) || flags[i].1 { continue; } // R-701: never a taken-back row
        if let Some((kind, val)) = bank_txn_reference(&r.desc) {
            by_ref.entry(format!("{}|{}|{:.2}|{}|{}", acct_of(&r.account).to_lowercase(), r.dir, r.amount, kind, val))
                .or_default().push(i);
        }
    }
    for idxs in by_ref.values() {
        if idxs.len() < 2 { continue; }
        let distinct: HashSet<String> = idxs.iter().map(|&i| fingerprint(&acct_of(&rows[i].account), &rows[i])).collect();
        if distinct.len() < 2 { continue; } // all identical — decided in the pass above
        let mut ordered = idxs.clone();
        ordered.sort_by(rank);
        let s = &rows[ordered[0]];
        if idxs.len() > 2 {
            review.push(review_item(idxs, s, format!("the same bank reference is on {} transactions: resolve by hand", idxs.len()), false));
            continue;
        }
        let (a, b) = (&rows[idxs[0]], &rows[idxs[1]]);
        if flags[idxs[0]].0 != flags[idxs[1]].0 { continue; } // R-701: a pending row and a posted one are a settle, not copies
        if day_gap(&a.date, &b.date).map_or(true, |d| d > 5) { continue; }
        let (pa, pb) = (meta(&a.raw_json).pa, meta(&b.raw_json).pa);
        // Two views: two connections, or — when a connection is unknown — two labels. The same
        // connection under two names is one view (and a real repeat stays).
        let two_views = if !pa.is_empty() && !pb.is_empty() { pa != pb } else { a.account != b.account };
        if !two_views { continue; }
        if let Some(f) = metadata_conflict(a, b, false) {
            review.push(review_item(idxs, s, format!("same bank reference, but the {f} differs: resolve by hand"), a.account != b.account));
            continue;
        }
        let (keep, losers) = ordered.split_at(1);
        if rows[losers[0]].linked {
            review.push(review_item(idxs, s, "same bank reference on two dates, both linked to deals: resolve by hand".into(), a.account != b.account));
            continue;
        }
        let Some(removals) = removals_for(keep, losers, false) else {
            review.push(review_item(idxs, s, "same bank reference on two dates, booked differently: resolve by hand".into(), a.account != b.account));
            continue;
        };
        let cross = a.account != b.account && (unconfirmed.contains(a.account.as_str()) || unconfirmed.contains(b.account.as_str()));
        if cross && rows[losers[0]].reviewed {
            review.push(review_item(idxs, s, "a booked copy would be removed: resolve by hand".into(), true));
            continue;
        }
        if cross && !aggressive {
            review.push(review_item(idxs, s, "same bank reference on two account labels: confirm these accounts are one".into(), true));
            continue;
        }
        removed.insert(losers[0]);
        groups.push(AutoGroup {
            keep: s.id.clone(),
            keep_all: vec![s.id.clone()],
            remove: removals.iter().map(|r| r.id.clone()).collect(),
            removals,
            account: acct_of(&s.account), date: s.date.clone(), amount: s.amount,
            direction: s.dir.clone(), description: s.desc.clone(),
            cross_account: a.account != b.account, kind: "same reference", date_moved: a.date != b.date,
        });
    }

    Plan { aliases, folds, groups, review }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OLD: &str = "BUSINESS CHECKING \u{00b7}\u{00b7}1234";
    const NEW: &str = "PREMIER BUSINESS CHECKING \u{00b7}\u{00b7}1234";

    #[test]
    fn two_rows_marked_as_two_payments_are_never_copies_of_each_other() {
        // R-701: one came through an old connection, the other was brought back through the new one. By connection
        // they count as one payment seen twice, and the second was removed every time it came back.
        let acct = "Sample Card \u{00b7}\u{00b7}2222";
        let a = row("old1", acct, "2025-11-06", 12.5, "out", "SAMPLE SUPPLY CO", "pa_old", "2025-11-07T00:00:00Z");
        let b = row("new1", acct, "2025-11-06", 12.5, "out", "SAMPLE SUPPLY CO", "pa_new", "2026-12-01T00:00:00Z");
        let removed = |v: &[TxnRow]| plan(v, &HashMap::new(), false).groups.iter().map(|g| g.remove.len()).sum::<usize>();
        assert_eq!(removed(&[a.clone(), b.clone()]), 1, "unmarked, the rule sees one payment");
        let (mut a2, mut b2) = (a, b);
        a2.raw_json = crate::bank_near_dup::with_not_dup(&a2.raw_json, "new1");
        b2.raw_json = crate::bank_near_dup::with_not_dup(&b2.raw_json, "old1");
        assert_eq!(removed(&[a2, b2]), 0);
    }

    fn row(id: &str, account: &str, date: &str, amount: f64, dir: &str, desc: &str, pa: &str, imported: &str) -> TxnRow {
        TxnRow {
            id: id.into(), account: account.into(), date: date.into(), amount, dir: dir.into(),
            desc: desc.into(), memo_raw: desc.into(),
            raw_json: if pa.is_empty() { String::new() } else { json!({"pa": pa, "tid": id, "dt": ""}).to_string() },
            imported_at: imported.into(), created_at: imported.into(), category: "payment".into(),
            ..Default::default()
        }
    }
    fn booked(mut r: TxnRow, category: &str) -> TxnRow { r.reviewed = true; r.category = category.into(); r }
    fn linked(mut r: TxnRow) -> TxnRow { r.linked = true; r.reviewed = true; r }

    /// The live shape: history under the old name (booked), the same history re-pulled under
    /// the new name, and one row from the old connection already delivered under the new name.
    fn renamed_book() -> Vec<TxnRow> {
        let mut v = Vec::new();
        for d in 1..=9 {
            let date = format!("2026-06-0{d}");
            let desc = format!("Card purchase {d}");
            v.push(booked(row(&format!("old{d}"), OLD, &date, 10.0 + d as f64, "out", &desc, "", "2026-07-14T00:00:00Z"), "supplies"));
            v.push(row(&format!("new{d}"), NEW, &date, 10.0 + d as f64, "out", &desc, "pa_fresh", "2026-09-14T16:52:00Z"));
        }
        v.push(row("old_live", OLD, "2026-09-10", 5.0, "out", "Coffee", "pa_same", "2026-09-10T00:00:00Z"));
        v.push(row("new_live", NEW, "2026-09-12", 7.0, "out", "Lunch", "pa_same", "2026-09-13T00:00:00Z"));
        v
    }

    #[test]
    fn a_renamed_account_folds_on_a_shared_connection() {
        let folds = detect_renames(&renamed_book());
        assert_eq!(folds.len(), 1);
        assert_eq!((folds[0].from.as_str(), folds[0].to.as_str(), folds[0].proof), (OLD, NEW, "same connection"));
    }

    #[test]
    fn a_rename_removes_each_unbooked_twin_and_keeps_the_booked_copy() {
        let p = plan(&renamed_book(), &HashMap::new(), false);
        let removed: HashSet<String> = p.groups.iter().flat_map(|g| g.remove.clone()).collect();
        assert_eq!(removed.len(), 9);
        for d in 1..=9 {
            assert!(removed.contains(&format!("new{d}")));
            assert!(!removed.contains(&format!("old{d}")));
        }
        assert!(p.review.is_empty(), "{:?}", p.review);
        assert_eq!(p.aliases.get(OLD).map(String::as_str), Some(NEW));
    }

    #[test]
    fn two_accounts_sharing_a_last4_without_proof_never_fold() {
        // Same last-4, different products, two identical rows — but no shared connection, no
        // bank references and far too little history to call it one account.
        let v = vec![
            row("a1", "SAVINGS \u{00b7}\u{00b7}1111", "2026-06-01", 15.0, "out", "Monthly fee", "pa_a", "2026-07-01T00:00:00Z"),
            row("b1", "CHECKING \u{00b7}\u{00b7}1111", "2026-06-01", 15.0, "out", "Monthly fee", "pa_b", "2026-07-02T00:00:00Z"),
            row("a2", "SAVINGS \u{00b7}\u{00b7}1111", "2026-07-01", 15.0, "out", "Monthly fee", "pa_a", "2026-07-01T00:00:00Z"),
            row("b2", "CHECKING \u{00b7}\u{00b7}1111", "2026-07-01", 15.0, "out", "Monthly fee", "pa_b", "2026-07-02T00:00:00Z"),
        ];
        assert!(detect_renames(&v).is_empty());
        let p = plan(&v, &HashMap::new(), true);
        assert!(p.groups.is_empty(), "nothing may be removed across two unproven accounts");
    }

    #[test]
    fn bank_references_prove_a_rename_with_no_shared_connection() {
        let o = "BUSINESS SAVINGS \u{00b7}\u{00b7}5678";
        let n = "PREMIER BUSINESS SAVINGS \u{00b7}\u{00b7}5678";
        let v = vec![
            booked(row("o1", o, "2026-05-28", 100.0, "in", "Online Transfer from CHK ...1234 transaction#: 11112222333", "", "2026-07-14T00:00:00Z"), "transfer"),
            booked(row("o2", o, "2026-06-08", 1000.0, "in", "Online Transfer from CHK ...1234 transaction#: 44445555666", "", "2026-07-14T00:00:00Z"), "transfer"),
            booked(row("o3", o, "2026-06-30", 0.01, "in", "INTEREST PAYMENT", "pa_x", "2026-07-14T00:00:00Z"), "interest"),
            row("n1", n, "2026-05-28", 100.0, "in", "Online Transfer from CHK ...1234 transaction#: 11112222333", "pa_y", "2026-09-14T00:00:00Z"),
            row("n2", n, "2026-06-08", 1000.0, "in", "Online Transfer from CHK ...1234 transaction#: 44445555666", "pa_y", "2026-09-14T00:00:00Z"),
            row("n3", n, "2026-06-30", 0.01, "in", "INTEREST PAYMENT", "pa_y", "2026-09-14T00:00:00Z"),
        ];
        let folds = detect_renames(&v);
        assert_eq!(folds.len(), 1);
        assert_eq!((folds[0].from.as_str(), folds[0].to.as_str(), folds[0].proof), (o, n, "bank references"));
        let removed: HashSet<String> = plan(&v, &HashMap::new(), false).groups.iter().flat_map(|g| g.remove.clone()).collect();
        assert_eq!(removed, ["n1", "n2", "n3"].iter().map(|s| s.to_string()).collect());
    }

    #[test]
    fn a_booked_copy_on_the_new_name_survives_and_its_old_twin_goes() {
        let mut v = renamed_book();
        v.push(row("old_wire", OLD, "2026-09-11", 5800.0, "out", "ONLINE DOMESTIC WIRE TRANSFER", "pa_same", "2026-09-11T00:00:00Z"));
        v.push(linked(row("new_wire", NEW, "2026-09-11", 5800.0, "out", "ONLINE DOMESTIC WIRE TRANSFER", "pa_fresh", "2026-09-14T16:52:00Z")));
        let p = plan(&v, &HashMap::new(), false);
        let g = p.groups.iter().find(|g| g.remove.contains(&"old_wire".to_string())).expect("old unbooked twin removed");
        assert_eq!(g.keep, "new_wire");
    }

    #[test]
    fn identically_booked_twins_lose_one_copy_differently_booked_twins_go_to_review() {
        let mut v = renamed_book();
        v.push(booked(row("o_zelle", OLD, "2026-09-11", 30.0, "out", "Zelle payment to Pat 12121212121", "pa_same", "2026-09-11T00:00:00Z"), "owner_draw"));
        v.push(booked(row("n_zelle", NEW, "2026-09-11", 30.0, "out", "Zelle payment to Pat 12121212121", "pa_fresh", "2026-09-14T00:00:00Z"), "owner_draw"));
        v.push(booked(row("o_fee", OLD, "2026-09-12", 12.0, "out", "Service fee", "pa_same", "2026-09-12T00:00:00Z"), "fees"));
        v.push(booked(row("n_fee", NEW, "2026-09-12", 12.0, "out", "Service fee", "pa_fresh", "2026-09-14T00:00:00Z"), "software"));
        let p = plan(&v, &HashMap::new(), false);
        let removed: HashSet<String> = p.groups.iter().flat_map(|g| g.remove.clone()).collect();
        assert!(removed.contains("n_zelle"));
        assert!(!removed.contains("o_zelle"));
        assert!(!removed.contains("o_fee") && !removed.contains("n_fee"));
        assert!(p.review.iter().any(|r| r["reason"].as_str().unwrap().contains("booked differently")));
    }

    #[test]
    fn an_unbooked_copy_with_a_different_supplier_tag_goes_to_review() {
        let mut v = renamed_book();
        let mut a = row("o_tag", OLD, "2026-09-11", 480.0, "out", "Zelle payment to Acme Loads", "pa_same", "2026-09-11T00:00:00Z");
        a.counterparty_type = "supplier".into(); a.counterparty_id = "sup_1".into();
        let mut b = row("n_tag", NEW, "2026-09-11", 480.0, "out", "Zelle payment to Acme Loads", "pa_fresh", "2026-09-14T00:00:00Z");
        b.counterparty_type = "supplier".into(); b.counterparty_id = "sup_2".into();
        v.push(a);
        v.push(b);
        let p = plan(&v, &HashMap::new(), true);
        let removed: HashSet<String> = p.groups.iter().flat_map(|g| g.remove.clone()).collect();
        assert!(!removed.contains("o_tag") && !removed.contains("n_tag"));
    }

    #[test]
    fn a_repeat_charge_straddling_a_rename_on_one_connection_keeps_both() {
        // One connection, two real $25 fees on 09-11: one synced before the rename, one after.
        let mut v = renamed_book();
        v.push(booked(row("fee1", OLD, "2026-09-11", 25.0, "out", "ONLINE DOMESTIC WIRE FEE", "pa_same", "2026-09-11T00:00:00Z"), "fees"));
        v.push(booked(row("fee2", NEW, "2026-09-11", 25.0, "out", "ONLINE DOMESTIC WIRE FEE", "pa_same", "2026-09-13T00:00:00Z"), "fees"));
        v.push(row("p1", OLD, "2026-09-09", 900.0, "out", "WIRE TRN: 1234567890AB", "pa_same", "2026-09-09T00:00:00Z"));
        v.push(row("p2", NEW, "2026-09-10", 900.0, "out", "WIRE TRN: 1234567890AB", "pa_same", "2026-09-13T00:00:00Z"));
        for aggressive in [false, true] {
            let removed: HashSet<String> = plan(&v, &HashMap::new(), aggressive).groups.iter().flat_map(|g| g.remove.clone()).collect();
            assert!(!removed.contains("fee1") && !removed.contains("fee2"));
            assert!(!removed.contains("p1") && !removed.contains("p2"));
        }
    }

    #[test]
    fn a_linked_copy_is_never_removed() {
        let mut v = renamed_book();
        v.push(linked(row("o_rcpt", OLD, "2026-09-11", 3700.0, "in", "Zelle payment from Buyer Co", "pa_same", "2026-09-11T00:00:00Z")));
        v.push(linked(row("n_rcpt", NEW, "2026-09-11", 3700.0, "in", "Zelle payment from Buyer Co", "pa_fresh", "2026-09-14T00:00:00Z")));
        let p = plan(&v, &HashMap::new(), true);
        let removed: HashSet<String> = p.groups.iter().flat_map(|g| g.remove.clone()).collect();
        assert!(!removed.contains("o_rcpt") && !removed.contains("n_rcpt"));
        assert!(p.review.iter().any(|r| r["reason"].as_str().unwrap().contains("linked")));
    }

    #[test]
    fn any_disagreeing_detail_blocks_removal() {
        let mut v = renamed_book();
        let mut a = row("o_m", OLD, "2026-09-11", 42.79, "out", "Workspace", "pa_same", "2026-09-11T00:00:00Z");
        a.raw_json = json!({"pa": "pa_same", "merchant": "Google Workspace"}).to_string();
        let mut b = row("n_m", NEW, "2026-09-11", 42.79, "out", "Workspace", "pa_fresh", "2026-09-14T00:00:00Z");
        b.raw_json = json!({"pa": "pa_fresh", "merchant": "Slack"}).to_string();
        v.push(a);
        v.push(b);
        let p = plan(&v, &HashMap::new(), true);
        let removed: HashSet<String> = p.groups.iter().flat_map(|g| g.remove.clone()).collect();
        assert!(!removed.contains("o_m") && !removed.contains("n_m"));
        assert!(p.review.iter().any(|r| r["reason"].as_str().unwrap().contains("merchant differs")));
    }

    #[test]
    fn one_connection_reporting_two_identical_charges_keeps_both() {
        let acct = "CARDHOLDER \u{00b7}\u{00b7}9012";
        let v = vec![
            row("x1", acct, "2026-08-21", 284.47, "out", "American Airlines", "pa_1", "2026-08-22T00:00:00Z"),
            row("x2", acct, "2026-08-21", 284.47, "out", "American Airlines", "pa_1", "2026-08-22T00:00:00Z"),
        ];
        assert!(plan(&v, &HashMap::new(), true).groups.is_empty());
    }

    #[test]
    fn two_identical_rows_from_one_pull_are_two_real_charges() {
        // The live shape: pre-`pa` rows, one import run, the same marketplace fee twice on a day.
        let acct = "BUSINESS CARD \u{00b7}\u{00b7}3456";
        let v = vec![
            booked(row("w1", acct, "2026-02-02", 3.96, "out", "MARKETPLACE FEE", "", "2026-07-14T02:39:06Z"), "software"),
            booked(row("w2", acct, "2026-02-02", 3.96, "out", "MARKETPLACE FEE", "", "2026-07-14T02:39:06Z"), "software"),
            row("u1", acct, "2026-02-03", 7.13, "out", "MARKETPLACE FEE", "", "2026-07-14T02:39:06Z"),
            row("u2", acct, "2026-02-03", 7.13, "out", "MARKETPLACE FEE", "", "2026-07-14T02:39:06Z"),
        ];
        for aggressive in [false, true] {
            assert!(plan(&v, &HashMap::new(), aggressive).groups.is_empty());
        }
    }

    // R-667: a reconnected bank sends its history again; the rules book the copies as they land. The history pull
    // is the proof that each pair is one transaction, so the copy goes and its booking is kept on the survivor.
    #[test]
    fn r667_a_history_pull_proves_a_booked_copy() {
        let acct = "BUSINESS CARD \u{00b7}\u{00b7}3456";
        let v = vec![
            booked(row("old", acct, "2026-02-02", 25.0, "out", "EXAMPLE SHOP 12", "", "2026-07-14T02:39:06Z"), "software"),
            booked(row("again", acct, "2026-02-02", 25.0, "out", "EXAMPLE SHOP 12", "pa_new", "2026-11-16T21:31:43Z"), "software"),
        ];
        for aggressive in [false, true] {
            let p = plan(&v, &HashMap::new(), aggressive);
            assert_eq!(p.groups.len(), 1, "aggressive={aggressive}");
            assert_eq!((p.groups[0].keep.as_str(), p.groups[0].remove.clone()), ("old", vec!["again".to_string()]));
            assert!(p.groups[0].removals[0].booked);
        }
        // The rules booked the copy another way as it landed: the row that was there first keeps its booking.
        let mut w = v.clone();
        w[1].category = "meals".into();
        let p = plan(&w, &HashMap::new(), false);
        assert_eq!(p.groups.len(), 1);
        assert_eq!(p.groups[0].keep, "old");
        assert!(p.groups[0].removals[0].first_booking_stands);
        // The same between two stamped connections: the second link's history pull is the copy.
        let mut two = w.clone();
        two[0].raw_json = json!({"pa": "pa_first", "tid": "old", "dt": ""}).to_string();
        let p = plan(&two, &HashMap::new(), false);
        assert_eq!((p.groups.len(), p.groups[0].keep.as_str()), (1, "old"));
        // A note a person wrote on the copy that the first row does not have the same: still a person's call.
        w[0].note = "paid for the trade show".into();
        w[1].note = "refund expected".into();
        let p = plan(&w, &HashMap::new(), false);
        assert!(p.groups.is_empty());
        assert!(p.review.iter().any(|r| r["reason"].as_str().unwrap().contains("booked differently")));
        // The stamped row came in days after it posted: the day-to-day feed, which can hold a real second charge.
        let mut live = v.clone();
        live[1].imported_at = "2026-07-16T10:00:00Z".into();
        live[1].date = "2026-07-12".into();
        live[0].date = "2026-07-12".into();
        let p = plan(&live, &HashMap::new(), true);
        assert!(p.groups.is_empty());
        assert!(p.review.iter().any(|r| r["reason"].as_str().unwrap().contains("a booked copy would be removed")));
        // Two real charges in the old run and one history pull holding both: two stay.
        let two = vec![
            booked(row("a1", acct, "2026-02-02", 25.0, "out", "EXAMPLE SHOP 12", "", "2026-07-14T02:39:06Z"), "software"),
            booked(row("a2", acct, "2026-02-02", 25.0, "out", "EXAMPLE SHOP 12", "", "2026-07-14T02:39:06Z"), "software"),
            booked(row("b1", acct, "2026-02-02", 25.0, "out", "EXAMPLE SHOP 12", "pa_new", "2026-11-16T21:31:43Z"), "software"),
            booked(row("b2", acct, "2026-02-02", 25.0, "out", "EXAMPLE SHOP 12", "pa_new", "2026-11-16T21:31:43Z"), "software"),
        ];
        let p = plan(&two, &HashMap::new(), false);
        assert_eq!(p.groups.len(), 1);
        assert_eq!(p.groups[0].keep_all.len(), 2);
        assert_eq!(p.groups[0].remove.len(), 2);
    }

    #[test]
    fn a_booked_copy_without_connection_proof_goes_to_review() {
        let acct = "BUSINESS CARD \u{00b7}\u{00b7}3456";
        let v = vec![
            booked(row("w1", acct, "2026-02-02", 3.96, "out", "MARKETPLACE FEE", "", "2026-07-14T02:39:06Z"), "software"),
            booked(row("w2", acct, "2026-02-02", 3.96, "out", "MARKETPLACE FEE", "", "2026-07-22T17:58:13Z"), "software"),
        ];
        let p = plan(&v, &HashMap::new(), true);
        assert!(p.groups.is_empty());
        assert!(p.review.iter().any(|r| r["reason"].as_str().unwrap().contains("a booked copy would be removed")));
    }

    #[test]
    fn extras_from_an_older_episode_are_kept_and_reported() {
        // Four booked wire fees under the old name (two July re-links), the bank's fresh feed
        // shows two: the two fresh copies go, the four booked stay, and the gap is reported.
        let mut v = renamed_book();
        for (i, imp) in ["2026-07-14T00:00:00Z", "2026-07-14T00:00:00Z", "2026-07-22T00:00:00Z", "2026-07-22T00:00:00Z"].iter().enumerate() {
            v.push(booked(row(&format!("of{i}"), OLD, "2026-06-04", 25.0, "out", "ONLINE DOMESTIC WIRE FEE", "", imp), "fees"));
        }
        v.push(row("nf0", NEW, "2026-06-04", 25.0, "out", "ONLINE DOMESTIC WIRE FEE", "pa_fresh", "2026-09-14T16:53:00Z"));
        v.push(row("nf1", NEW, "2026-06-04", 25.0, "out", "ONLINE DOMESTIC WIRE FEE", "pa_fresh", "2026-09-14T16:53:00Z"));
        let p = plan(&v, &HashMap::new(), false);
        let removed: HashSet<String> = p.groups.iter().flat_map(|g| g.remove.clone()).collect();
        assert!(removed.contains("nf0") && removed.contains("nf1"));
        assert!((0..4).all(|i| !removed.contains(&format!("of{i}"))));
        assert!(p.review.iter().any(|r| r["reason"].as_str().unwrap().contains("current feed shows 2")));
    }

    #[test]
    fn a_date_moved_payment_pairs_on_its_bank_reference() {
        let mut v = renamed_book();
        v.push(linked(row("o_rtp", OLD, "2026-09-07", 2458.0, "in", "REAL TIME TRANSFER RECD FROM PAYPAL TRN: 0999888777GE", "pa_same", "2026-09-07T00:00:00Z")));
        v.push(row("n_rtp", NEW, "2026-09-08", 2458.0, "in", "REAL TIME TRANSFER RECD FROM PAYPAL TRN: 0999888777GE", "pa_fresh", "2026-09-14T00:00:00Z"));
        let p = plan(&v, &HashMap::new(), false);
        let g = p.groups.iter().find(|g| g.kind == "same reference").expect("reference pair");
        assert_eq!((g.keep.as_str(), g.remove.clone()), ("o_rtp", vec!["n_rtp".to_string()]));
    }

    #[test]
    fn a_date_moved_pair_on_one_connection_is_left_alone() {
        let acct = "CARDHOLDER \u{00b7}\u{00b7}9012";
        let v = vec![
            row("p1", acct, "2026-09-07", 900.0, "out", "WIRE TRN: 1234567890AB", "pa_1", "2026-09-07T00:00:00Z"),
            row("p2", acct, "2026-09-08", 900.0, "out", "WIRE TRN: 1234567890AB", "pa_1", "2026-09-08T00:00:00Z"),
        ];
        assert!(plan(&v, &HashMap::new(), true).groups.is_empty());
    }

    #[test]
    fn import_identity_matches_a_rename_but_not_a_live_separate_account() {
        let aliases = HashMap::new();
        assert!(same_account(OLD, NEW, &HashSet::new(), &aliases));
        let live: HashSet<String> = [OLD.to_string(), NEW.to_string()].into_iter().collect();
        assert!(!same_account(OLD, NEW, &live, &aliases), "the bank still reports both names as accounts");
        assert!(!same_account("Amex \u{00b7}\u{00b7}1004", NEW, &HashSet::new(), &aliases));
        assert!(!same_account("NO MASK", "NO MASK 2", &HashSet::new(), &aliases));
    }

    #[test]
    fn a_stored_alias_is_not_reversed_by_a_fresh_fold() {
        let stored: HashMap<String, String> = [(NEW.to_string(), OLD.to_string())].into_iter().collect();
        let fresh = vec![Fold { from: OLD.into(), to: NEW.into(), proof: "same connection" }];
        let m = resolve_aliases(&stored, &fresh);
        assert_eq!(m.len(), 1);
        assert_eq!(m.get(NEW).map(String::as_str), Some(OLD));
    }

    fn raw(r: TxnRow, pa: &str, pending: bool, retracted: bool) -> TxnRow {
        let mut o = json!({"pa": pa, "tid": r.id, "pnd": pending});
        if retracted { o["rtr"] = json!("2026-09-08T20:50:14Z"); }
        TxnRow { raw_json: o.to_string(), ..r }
    }

    #[test]
    fn a_retracted_booked_charge_hands_its_booking_to_the_one_posted_copy() {
        let card = "BUSINESS CARD \u{00b7}\u{00b7}3456";
        let v = vec![
            raw(booked(row("pend", card, "2026-08-23", 363.91, "out", "TURO", "", "2026-08-24T00:00:00Z"), "travel"), "pa_1", true, true),
            raw(row("post", card, "2026-08-25", 363.91, "out", "TURO* TRIP HX93", "", "2026-08-26T00:00:00Z"), "pa_1", false, false),
        ];
        let p = takeover_pairs(&v, &HashMap::new());
        assert_eq!(p.len(), 1);
        assert_eq!((p[0].from_id.as_str(), p[0].to_id.as_str(), p[0].automatic), ("pend", "post", true));
    }

    #[test]
    fn two_posted_candidates_or_a_changed_amount_ask_instead() {
        let card = "BUSINESS CARD \u{00b7}\u{00b7}3456";
        let two = vec![
            raw(booked(row("pend", card, "2026-09-01", 5.0, "in", "MARKETPLACE FEE", "", "2026-09-01T00:00:00Z"), "other_income"), "pa_1", true, true),
            raw(row("a", card, "2026-09-02", 5.0, "in", "MARKETPLACE FEE", "", "2026-09-02T00:00:00Z"), "pa_1", false, false),
            raw(row("b", card, "2026-09-02", 5.0, "in", "MARKETPLACE FEE", "", "2026-09-02T00:00:00Z"), "pa_1", false, false),
        ];
        let p = takeover_pairs(&two, &HashMap::new());
        assert_eq!(p.len(), 1, "identical copies pair one for one");
        assert!(p[0].automatic);

        // Two retracted and two posted, identical: both pair.
        let mut four = two.clone();
        four.push(raw(booked(row("pend2", card, "2026-09-01", 5.0, "in", "MARKETPLACE FEE", "", "2026-09-01T00:00:00Z"), "other_income"), "pa_2", true, true));
        let p = takeover_pairs(&four, &HashMap::new());
        assert_eq!(p.iter().filter(|t| t.automatic).count(), 2);
        assert_eq!(p.iter().map(|t| t.to_id.clone()).collect::<HashSet<_>>().len(), 2);

        // R-615: a $5.50 same-merchant posted copy is not a copy of a $5 row at all; only the $5 one is offered.
        let mut mixed = vec![two[0].clone(), two[1].clone()];
        mixed.push(raw(row("c", card, "2026-09-03", 5.50, "in", "MARKETPLACE FEE", "", "2026-09-03T00:00:00Z"), "pa_1", false, false));
        let p = takeover_pairs(&mixed, &HashMap::new());
        assert_eq!(p.len(), 1);
        assert_ne!(p[0].to_id, "c");

        let hold = vec![
            raw(booked(row("hold", card, "2026-08-23", 400.0, "out", "HOTEL FRONT DESK", "", "2026-08-23T00:00:00Z"), "travel"), "pa_1", true, true),
            raw(row("final", card, "2026-08-26", 432.18, "out", "HOTEL FRONT DESK", "", "2026-08-27T00:00:00Z"), "pa_1", false, false),
        ];
        // R-615 (Jack: "it has to be the exact exact exact dollar ammount"): a different settled amount is never offered.
        assert!(takeover_pairs(&hold, &HashMap::new()).is_empty());
    }

    #[test]
    fn a_booked_copy_that_is_still_pending_is_only_ever_a_chip() {
        let card = "BUSINESS CARD \u{00b7}\u{00b7}3456";
        let v = vec![
            raw(booked(row("pend", card, "2026-09-10", 42.0, "out", "PARKING", "", "2026-09-10T00:00:00Z"), "travel"), "pa_1", true, false),
            raw(row("post", card, "2026-09-11", 42.0, "out", "PARKING", "", "2026-09-12T00:00:00Z"), "pa_2", false, false),
        ];
        let p = takeover_pairs(&v, &HashMap::new());
        assert_eq!(p.len(), 1);
        assert!(!p[0].automatic);
    }

    #[test]
    fn unrelated_rows_never_pair() {
        let card = "BUSINESS CARD \u{00b7}\u{00b7}3456";
        let other = "OTHER CARD \u{00b7}\u{00b7}7777";
        let v = vec![
            raw(booked(row("pend", card, "2026-08-23", 100.0, "out", "SUPPLIER", "", "2026-08-23T00:00:00Z"), "payment"), "pa_1", true, true),
            // wrong direction, another account, too late, too different
            raw(row("in", card, "2026-08-24", 100.0, "in", "SUPPLIER", "", "2026-08-24T00:00:00Z"), "pa_1", false, false),
            raw(row("acct", other, "2026-08-24", 100.0, "out", "SUPPLIER", "", "2026-08-24T00:00:00Z"), "pa_9", false, false),
            raw(row("late", card, "2026-09-10", 100.0, "out", "SUPPLIER", "", "2026-09-10T00:00:00Z"), "pa_1", false, false),
            raw(row("far", card, "2026-08-24", 250.0, "out", "SUPPLIER", "", "2026-08-24T00:00:00Z"), "pa_1", false, false),
            // close amount, different merchant
            raw(row("rest", card, "2026-08-25", 109.05, "out", "AplPay RESTAURANT CHICAGO", "", "2026-08-25T00:00:00Z"), "pa_1", false, false),
            // an unbooked retracted row hands nothing over
            raw(row("unbooked_rtr", card, "2026-08-23", 60.0, "out", "X", "", "2026-08-23T00:00:00Z"), "pa_1", false, true),
            raw(row("post60", card, "2026-08-24", 60.0, "out", "X", "", "2026-08-24T00:00:00Z"), "pa_1", false, false),
        ];
        assert!(takeover_pairs(&v, &HashMap::new()).is_empty());
    }

    #[test]
    fn a_retracted_row_tied_to_a_deal_moves_only_onto_the_same_payer() {
        // R-518: a returned wire tied to a deal, and an unrelated wire for the same round amount that week.
        let chk = "BUSINESS CHECKING \u{00b7}\u{00b7}1111";
        let v = vec![
            raw(linked(row("ret", chk, "2026-10-01", 5000.0, "in", "WIRE FROM HARBOR GOODS LLC", "", "2026-10-01T00:00:00Z")), "pa_1", false, true),
            raw(row("other", chk, "2026-10-03", 5000.0, "in", "WIRE FROM CEDAR TRADING CO", "", "2026-10-03T00:00:00Z"), "pa_1", false, false),
        ];
        let p = takeover_pairs(&v, &HashMap::new());
        assert_eq!(p.len(), 1);
        assert!(!p[0].automatic, "a deal's payment never moves onto another payer's wire without a click");

        let same = vec![
            v[0].clone(),
            raw(row("again", chk, "2026-10-03", 5000.0, "in", "WIRE FROM HARBOR GOODS LLC REF 7781", "", "2026-10-03T00:00:00Z"), "pa_1", false, false),
        ];
        let p = takeover_pairs(&same, &HashMap::new());
        assert_eq!(p.len(), 1);
        assert!(p[0].automatic, "the same payer re-sent: the deal's payment follows it");

        // R-579: a row with only a category follows the same rule. "they have different names and
        // dates": a different payer's wire is offered, never carried.
        let cat_only = vec![
            raw(booked(row("ret2", chk, "2026-10-01", 5000.0, "in", "WIRE FROM HARBOR GOODS LLC", "", "2026-10-01T00:00:00Z"), "sales"), "pa_1", false, true),
            v[1].clone(),
        ];
        let p = takeover_pairs(&cat_only, &HashMap::new());
        assert_eq!(p.len(), 1);
        assert!(!p[0].automatic, "a category-only row never swaps onto a different name on amount alone");
    }

    #[test]
    fn a_pair_marked_not_the_same_is_never_offered_again() {
        let chk = "BUSINESS CHECKING \u{00b7}\u{00b7}1111";
        let ret = raw(booked(row("ret", chk, "2026-10-01", 5000.0, "in", "WIRE FROM HARBOR GOODS LLC", "", "2026-10-01T00:00:00Z"), "sales"), "pa_1", false, true);
        let other = raw(row("other", chk, "2026-10-03", 5000.0, "in", "WIRE FROM CEDAR TRADING CO", "", "2026-10-03T00:00:00Z"), "pa_1", false, false);
        assert_eq!(takeover_pairs(&[ret.clone(), other.clone()], &HashMap::new()).len(), 1, "offered as a chip before the answer");
        // Marked on the retracted row.
        let marked = TxnRow { raw_json: with_not_same(&ret.raw_json, "other"), ..ret.clone() };
        assert!(takeover_pairs(&[marked.clone(), other.clone()], &HashMap::new()).is_empty());
        assert_eq!(not_same_of(&marked.raw_json), vec!["other".to_string()]);
        // Marked on the posted row only (the other device answered): same answer.
        let marked_to = TxnRow { raw_json: with_not_same(&other.raw_json, "ret"), ..other.clone() };
        assert!(takeover_pairs(&[ret.clone(), marked_to], &HashMap::new()).is_empty());
        // Marking twice adds nothing; the rtr stamp survives.
        let twice = with_not_same(&marked.raw_json, "other");
        assert_eq!(not_same_of(&twice).len(), 1);
        assert!(meta(&twice).retracted);
        // With the pair gone the retracted row has no match, so Remove is its only exit (offered always, R-579).
        let r = retracted_rows(&[marked, other], &HashMap::new(), "2026-10-05");
        assert_eq!(r.len(), 1);
        assert!(r[0].matches.is_empty() && !r[0].cancelled);
    }

    #[test]
    fn a_renamed_account_still_carries_automatically() {
        // R-497: same last four, different label (renamed, or another device's link).
        let v = vec![
            raw(booked(row("pend", "BUSINESS CARD \u{00b7}\u{00b7}3456", "2026-10-01", 42.10, "out", "APPLE.COM/BILL", "", "2026-10-01T00:00:00Z"), "software"), "pa_1", true, true),
            raw(row("post", "INK BUSINESS \u{00b7}\u{00b7}3456", "2026-10-03", 42.10, "out", "APPLE.COM/US CA", "", "2026-10-03T00:00:00Z"), "pa_2", false, false),
        ];
        let p = takeover_pairs(&v, &HashMap::new());
        assert_eq!(p.len(), 1);
        assert!(p[0].automatic);
    }

    #[test]
    fn a_retracted_row_lists_its_matches_or_reads_cancelled_after_the_window() {
        let card = "BUSINESS CARD \u{00b7}\u{00b7}3456";
        let v = vec![
            // A posted copy at the same amount: a match for a person to confirm.
            raw(booked(row("hold", card, "2026-09-20", 400.0, "out", "HOTEL FRONT DESK", "", "2026-09-20T00:00:00Z"), "travel"), "pa_1", true, true),
            raw(row("final", card, "2026-09-23", 400.0, "out", "HOTEL FRONT DESK", "", "2026-09-23T00:00:00Z"), "pa_1", false, false),
            // No posted copy, eleven days on: cancelled.
            raw(booked(row("gone", card, "2026-09-30", 75.0, "out", "SUPPLIER", "", "2026-09-30T00:00:00Z"), "payment"), "pa_1", true, true),
            // No posted copy yet, five days on: still waiting.
            raw(booked(row("wait", card, "2026-10-06", 19.0, "out", "PARKING", "", "2026-10-06T00:00:00Z"), "travel"), "pa_1", true, true),
            // Pending, not retracted: not listed.
            raw(booked(row("pnd", card, "2026-10-10", 9.0, "out", "COFFEE", "", "2026-10-10T00:00:00Z"), "meals"), "pa_1", true, false),
        ];
        let r = retracted_rows(&v, &HashMap::new(), "2026-10-11");
        let by: HashMap<&str, &Retracted> = r.iter().map(|x| (x.id.as_str(), x)).collect();
        assert_eq!(r.len(), 3);
        assert_eq!(by["hold"].matches.len(), 1);
        assert_eq!(by["hold"].matches[0].to_id, "final");
        assert!(!by["hold"].cancelled);
        assert!(by["gone"].matches.is_empty() && by["gone"].cancelled);
        assert!(by["wait"].matches.is_empty() && !by["wait"].cancelled);
    }

    #[test]
    fn the_posted_row_is_never_removed_as_a_copy_of_a_taken_back_or_pending_row() {
        // R-701: his utility debit. Booked while pending on the old connection, taken back, then posted with the
        // same date, amount, text and trace number through the reconnected one.
        let chk = "BUSINESS CHECKING \u{00b7}\u{00b7}1111";
        let memo = "ORIG CO NAME:SAMPLE POWER CO TRACE#:091000019999999 EED:261110";
        let taken = raw(booked(row("old", chk, "2026-11-10", 265.92, "out", memo, "", "2026-11-09T00:00:00Z"), "utilities"), "pa_old", false, true);
        let posted = raw(row("new", chk, "2026-11-10", 265.92, "out", memo, "", "2026-11-12T00:00:00Z"), "pa_new", false, false);
        let p = plan(&[taken.clone(), posted.clone()], &HashMap::new(), false);
        assert!(p.groups.is_empty() && p.review.is_empty(), "the clean-up leaves both alone");
        // The booking moves onto the posted row instead, by itself.
        let t = takeover_pairs(&[taken.clone(), posted.clone()], &HashMap::new());
        assert_eq!(t.len(), 1);
        assert!(t[0].automatic && t[0].from_id == "old" && t[0].to_id == "new");
        // Still pending, booked, beside the posted row from another connection: not copies either.
        let pending = raw(booked(row("pnd", chk, "2026-11-10", 265.92, "out", memo, "", "2026-11-09T00:00:00Z"), "utilities"), "pa_old", true, false);
        assert!(plan(&[pending.clone(), posted.clone()], &HashMap::new(), false).groups.is_empty());
        // The same trace number on a moved date (the second pass) leaves them alone too.
        let moved = TxnRow { date: "2026-11-12".into(), ..posted.clone() };
        assert!(plan(&[taken.clone(), moved.clone()], &HashMap::new(), false).groups.is_empty());
        assert!(plan(&[pending, moved], &HashMap::new(), false).groups.is_empty());
        // Two posted rows through two connections are still one payment seen twice: one goes.
        let twin = raw(row("twin", chk, "2026-11-10", 265.92, "out", memo, "", "2026-11-13T00:00:00Z"), "pa_old", false, false);
        let p = plan(&[taken, posted, twin], &HashMap::new(), false);
        assert_eq!(p.groups.len(), 1);
        assert_eq!(p.groups[0].remove.len(), 1);
        assert!(!p.groups[0].remove.contains(&"old".to_string()), "never the taken-back row");
    }

    #[test]
    fn a_charge_that_posted_for_another_amount_is_offered_not_called_cancelled() {
        // R-701: a tip changes the final amount, so no exact copy exists; the posted row is still shown to pick.
        let card = "BUSINESS CARD \u{00b7}\u{00b7}3456";
        let chk = "BUSINESS CHECKING \u{00b7}\u{00b7}1111";
        let v = vec![
            raw(booked(row("hold", card, "2026-09-20", 80.0, "out", "SAMPLE DINER", "", "2026-09-20T00:00:00Z"), "meals"), "pa_1", true, true),
            raw(row("tip", card, "2026-09-22", 96.0, "out", "SAMPLE DINER TOWNSVILLE", "", "2026-09-22T00:00:00Z"), "pa_1", false, false),
            raw(row("far", card, "2026-09-21", 412.5, "out", "OTHER SHOP", "", "2026-09-21T00:00:00Z"), "pa_1", false, false),
            // Not offered: money in, another account, outside the window, still pending, marked not the same.
            raw(row("in", card, "2026-09-22", 80.0, "in", "REFUND", "", "2026-09-22T00:00:00Z"), "pa_1", false, false),
            raw(row("acct", chk, "2026-09-22", 81.0, "out", "SAMPLE DINER", "", "2026-09-22T00:00:00Z"), "pa_2", false, false),
            raw(row("late", card, "2026-10-20", 82.0, "out", "SAMPLE DINER", "", "2026-10-20T00:00:00Z"), "pa_1", false, false),
            raw(row("pnd", card, "2026-09-23", 83.0, "out", "SAMPLE DINER", "", "2026-09-23T00:00:00Z"), "pa_1", true, false),
        ];
        let mut marked = raw(row("no", card, "2026-09-22", 84.0, "out", "SAMPLE DINER", "", "2026-09-22T00:00:00Z"), "pa_1", false, false);
        marked.raw_json = with_not_same(&marked.raw_json, "hold");
        let mut all = v.clone();
        all.push(marked);
        let r = retracted_rows(&all, &HashMap::new(), "2026-10-05");
        assert_eq!(r.len(), 1);
        assert!(r[0].matches.is_empty() && r[0].cancelled);
        assert_eq!(r[0].candidates, vec!["tip".to_string(), "far".to_string()], "closest amount first");
        // Nothing here is automatic: the exact-cent rule still offers no copy.
        assert!(takeover_pairs(&all, &HashMap::new()).is_empty());
        // A row with an exact copy lists that copy and no other candidates.
        let mut exact = all.clone();
        exact.push(raw(row("same", card, "2026-09-21", 80.0, "out", "SAMPLE DINER", "", "2026-09-21T00:00:00Z"), "pa_1", false, false));
        let r = retracted_rows(&exact, &HashMap::new(), "2026-10-05");
        assert_eq!(r[0].matches.len(), 1);
        assert!(r[0].candidates.is_empty());
    }

    /// The live book, read-only: `ECLIPTR_DEDUP_DB=<path to a COPY> cargo test --bin clienthub
    /// live_book_plan -- --ignored --nocapture`. Prints the plan; writes nothing.
    #[test]
    #[ignore]
    fn live_book_plan() {
        let path = std::env::var("ECLIPTR_DEDUP_DB").expect("ECLIPTR_DEDUP_DB");
        let conn = rusqlite::Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let rows = crate::commands::load_dedup_rows(&conn).unwrap();
        let stored: HashMap<String, String> = conn
            .query_row("SELECT value FROM settings WHERE key='bank_account_aliases'", [], |r| r.get::<_, String>(0))
            .ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        let takeovers = takeover_pairs(&rows, &stored);
        std::fs::write(format!("{path}.takeovers.json"), serde_json::to_string_pretty(&takeovers).unwrap()).unwrap();
        println!("takeovers={} automatic={}", takeovers.len(), takeovers.iter().filter(|t| t.automatic).count());
        let learned = crate::bank_learn::auto_bookings(&rows);
        let mut by_cat: BTreeMap<String, usize> = BTreeMap::new();
        for b in &learned { *by_cat.entry(b.category.clone()).or_default() += 1; }
        println!("auto_bookings={} {:?}", learned.len(), by_cat);
        for aggressive in [false, true] {
            let p = plan(&rows, &stored, aggressive);
            let out = json!({
                "aggressive": aggressive,
                "rows": rows.len(),
                "folds": p.folds,
                "aliases": p.aliases,
                "groups": p.groups,
                "review": p.review,
            });
            let file = format!("{path}.plan-{}.json", if aggressive { "aggressive" } else { "safe" });
            std::fs::write(&file, serde_json::to_string_pretty(&out).unwrap()).unwrap();
            let removals: usize = p.groups.iter().map(|g| g.removals.len()).sum();
            let booked: usize = p.groups.iter().flat_map(|g| g.removals.iter()).filter(|r| r.booked).count();
            println!("aggressive={aggressive} rows={} folds={} groups={} removals={removals} booked_removals={booked} review={} -> {file}",
                rows.len(), p.folds.len(), p.groups.len(), p.review.len());
        }
    }

    // R-600: copies of one payment brought in through two bank links.
    fn on(pa: &str, id: &str, date: &str, amount: f64, desc: &str) -> TxnRow {
        row(id, OLD, date, amount, "in", desc, pa, "2026-10-01T00:00:00Z")
    }
    fn fed_here() -> HashSet<String> { ["pa_feed".to_string()].into_iter().collect() }

    #[test]
    fn r600_a_stray_copy_hands_over_to_the_feeding_copy() {
        let v = vec![
            linked(on("pa_other", "stray", "2026-10-03", 1250.0, "Zelle payment from Example Buyer")),
            on("pa_feed", "fed", "2026-10-04", 1250.0, "ZELLE PAYMENT FROM EXAMPLE BUYER REF 1"),
        ];
        assert!(link_twins(&v, &fed_here(), &HashMap::new()).is_empty(), "posted a day apart: a different payment");
        let mut same_day = v.clone();
        same_day[1].date = "2026-10-03".into();
        let p = link_twins(&same_day, &fed_here(), &HashMap::new());
        assert_eq!(p.len(), 1);
        assert_eq!((p[0].from_id.as_str(), p[0].to_id.as_str()), ("stray", "fed"));
    }

    #[test]
    fn r600_different_names_never_pair() {
        let v = vec![
            on("pa_other", "stray", "2026-10-03", 1250.0, "Zelle payment from Example Buyer"),
            on("pa_feed", "fed", "2026-10-03", 1250.0, "Wire from Sample Trading"),
        ];
        assert!(link_twins(&v, &fed_here(), &HashMap::new()).is_empty());
    }

    #[test]
    fn r600_two_real_payments_pair_one_for_one() {
        let v = vec![
            on("pa_other", "s1", "2026-10-03", 500.0, "Zelle from Example Buyer"),
            on("pa_other", "s2", "2026-10-05", 500.0, "Zelle from Example Buyer"),
            on("pa_feed", "f1", "2026-10-03", 500.0, "Zelle from Example Buyer"),
            on("pa_feed", "f2", "2026-10-05", 500.0, "Zelle from Example Buyer"),
        ];
        let mut p: Vec<(String, String)> = link_twins(&v, &fed_here(), &HashMap::new()).into_iter().map(|t| (t.from_id, t.to_id)).collect();
        p.sort();
        assert_eq!(p, vec![("s1".to_string(), "f1".to_string()), ("s2".to_string(), "f2".to_string())]);
    }

    #[test]
    fn r600_a_stray_without_its_own_copy_is_kept() {
        // Two payments came in through the other link, the feeding link holds the first: the first pairs, the second
        // may be a payment the feeding link never delivered and is kept.
        let v = vec![
            on("pa_other", "s1", "2026-10-03", 500.0, "Zelle from Example Buyer"),
            on("pa_other", "s2", "2026-10-04", 500.0, "Zelle from Example Buyer"),
            on("pa_feed", "f1", "2026-10-03", 500.0, "Zelle from Example Buyer"),
        ];
        let p: Vec<(String, String)> = link_twins(&v, &fed_here(), &HashMap::new()).into_iter().map(|t| (t.from_id, t.to_id)).collect();
        assert_eq!(p, vec![("s1".to_string(), "f1".to_string())]);
        // Two the same day and one feeding copy: which is which cannot be told, so neither is touched.
        let mut w = v.clone();
        w[1].date = "2026-10-03".into();
        assert!(link_twins(&w, &fed_here(), &HashMap::new()).is_empty());
    }

    #[test]
    fn r600_never_touches_statement_rows_other_accounts_or_far_dates() {
        let other_acct = "SAVINGS \u{00b7}\u{00b7}9876";
        let v = vec![
            on("", "statement", "2026-10-03", 75.0, "Zelle from Example Buyer"),
            row("elsewhere", other_acct, "2026-10-03", 75.0, "in", "Zelle from Example Buyer", "pa_other", "2026-10-01T00:00:00Z"),
            on("pa_other", "late", "2026-10-20", 75.0, "Zelle from Example Buyer"),
            on("pa_feed", "fed", "2026-10-03", 75.0, "Zelle from Example Buyer"),
        ];
        assert!(link_twins(&v, &fed_here(), &HashMap::new()).is_empty());
        assert!(link_twins(&v, &HashSet::new(), &HashMap::new()).is_empty());
    }

    // Review finding: the feeding link has not delivered this payment yet, only the next day's identical one.
    #[test]
    fn r600_a_next_day_payment_is_not_a_copy() {
        let v = vec![
            linked(on("pa_other", "s1", "2026-10-03", 500.0, "Zelle from Example Buyer")),
            on("pa_feed", "f2", "2026-10-04", 500.0, "Zelle from Example Buyer"),
        ];
        assert!(link_twins(&v, &fed_here(), &HashMap::new()).is_empty());
    }

    #[test]
    fn r600_different_references_never_pair() {
        let v = vec![
            on("pa_other", "s1", "2026-10-03", 500.0, "BOOK TRANSFER CREDIT B/O: EXAMPLE BUYER TRN: 1111111111ES"),
            on("pa_feed", "f1", "2026-10-03", 500.0, "BOOK TRANSFER CREDIT B/O: EXAMPLE BUYER TRN: 2222222222ES"),
        ];
        assert!(link_twins(&v, &fed_here(), &HashMap::new()).is_empty());
    }

    #[test]
    fn r600_a_pending_stray_pairs_with_the_posted_feeding_copy() {
        let mut stray = on("pa_other", "pending_stray", "2026-10-03", 320.0, "Zelle to Example Carrier");
        stray.raw_json = json!({"pa": "pa_other", "pnd": true}).to_string();
        let v = vec![stray, on("pa_feed", "posted", "2026-10-04", 320.0, "Zelle to Example Carrier")];
        assert_eq!(link_twins(&v, &fed_here(), &HashMap::new()).len(), 1);
    }

    // R-615, the four rows Jack pasted (names and numbers invented): a copy is the exact amount, the same Zelle
    // number, and not booked as something else. Each retracted Zelle is offered only its one true copy.
    #[test]
    fn a_copy_is_the_exact_amount_and_the_same_zelle_number() {
        let acct = "SAMPLE BUS CHECKING \u{00b7}\u{00b7}9999";
        let imp = "2026-09-25T00:00:00Z";
        let gone = |id: &str, d: &str, amt: f64, desc: &str| raw(booked(row(id, acct, d, amt, "out", desc, "", imp), "customer_refund"), "pa_1", false, true);
        let post = |id: &str, d: &str, amt: f64, desc: &str, cat: &str| raw(booked(row(id, acct, d, amt, "out", desc, "", imp), cat), "pa_1", false, false);
        let v = vec![
            gone("a_old", "2026-09-17", 458.35, "ZELLE PAYMENT TO SAMPLE ONE 31111111111"),
            post("a_new", "2026-09-17", 458.35, "Zelle payment to Sample One 31111111111", "customer_refund"),
            gone("b_old", "2026-09-21", 1000.0, "ZELLE PAYMENT TO SAMPLE TWO 32222222222"),
            post("b_new", "2026-09-21", 1000.0, "Zelle payment to sample two 32222222222", "customer_refund"),
            post("b_other_number", "2026-09-22", 766.66, "Zelle payment to sample two 32222299999", "customer_refund"),
            post("b_other_person", "2026-09-24", 1000.0, "Zelle payment to Sample Three 33333333333", "receipt"),
            gone("c_old", "2026-09-23", 3094.0, "ZELLE PAYMENT TO SAMPLE FOUR JPM99AAAA1111"),
            post("c_new", "2026-09-23", 3094.0, "Zelle payment to Sample Four JPM99aaaa1111", "customer_refund"),
            gone("d_old", "2026-10-01", 2750.0, "ZELLE PAYMENT TO SAMPLE FOUR JPM99BBBB2222"),
            post("d_new", "2026-10-01", 2750.0, "Zelle payment to Sample Four JPM99bbbb2222", "customer_refund"),
        ];
        let mut got: Vec<(String, String)> = takeover_pairs(&v, &HashMap::new()).into_iter().map(|t| (t.from_id, t.to_id)).collect();
        got.sort();
        let want: Vec<(String, String)> = [("a_old", "a_new"), ("b_old", "b_new"), ("c_old", "c_new"), ("d_old", "d_new")]
            .iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        assert_eq!(got, want);
        // A cent apart is not a copy, even with the same name and number.
        let cent = vec![gone("x_old", "2026-09-17", 100.0, "ZELLE PAYMENT TO SAMPLE ONE 31111111111"),
                        post("x_new", "2026-09-17", 100.01, "Zelle payment to Sample One 31111111111", "")];
        assert!(takeover_pairs(&cent, &HashMap::new()).is_empty());
    }
}
