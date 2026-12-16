//! R-566: one rule for a mass edit of inventory lots, in both repos.
//!
//! This file is byte-identical in BUSINESS APP/src-tauri/src and clienthub-api/src. It has no `use crate::`.
//!
//! Jack, 2026-10-29: "build a way to do mass edits and select all on inventory listings. for example if i wanted to
//! select all to set a timer on them for expiration etc." The desktop's `bulk_edit_lots` and the server's
//! `POST /api/inventory/bulk-edit` (the phone) both read the stored lot, call `apply`, and write only what it returns.
//!
//! The clock. A lot's `updated_at` is its renewal clock and the listing timer counts from it
//! (vault: decisions/a-lots-renewal-clock-is-its-updated-at). So a mass edit moves `updated_at` ONLY when it sets the
//! timer, which Jack chose to count from today ("Off in 7 days" = 7 days from now): that is a renewal of each lot. Every
//! other field leaves the clock alone, or adding a tag to every lot would restart every timer and answer every waiting
//! "Renew or mark sold" request.
//!
//! What each field does. Blank means leave it as it is; nothing here clears a field except the timer (0 = stays up).
//! - `category`: the lot's categories become just this one (and the `category` column with it).
//! - `add_tags` / `remove_tags`: tags compared case-insensitively, the first spelling kept (the desktop's `dedupeTags`).
//! - `condition`, `supplier`, `location`: set as typed (the caller sends `location` already in `City, ST` form).
//! - `on_site` (R-714): `true` sends a lot kept off the storefront (`off_site` in its details) to it, which renews it:
//!   its listing clock starts the day it goes up. `false` keeps it off the storefront. A lot already where it is asked
//!   to be is not written.

use serde::Deserialize;
use serde_json::{json, Map, Value};

/// The longest timer, the same 365 as `lot_timer::MAX_DAYS` and the desktop's `MAX_EXPIRE_DAYS`.
pub const MAX_DAYS: i64 = 365;
/// A text field longer than this is cut; a lot's fields are short.
const MAX_TEXT: usize = 200;

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BulkEdit {
    /// `Some(0)` = stays up until taken down; `Some(n)` = comes off the site n days from now.
    #[serde(default)]
    pub expire_days: Option<i64>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub add_tags: Vec<String>,
    #[serde(default)]
    pub remove_tags: Vec<String>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub condition: Option<String>,
    #[serde(default)]
    pub supplier: Option<String>,
    #[serde(default)]
    pub on_site: Option<bool>,
    /// Bulk price adjustment mode:
    /// - `"add_dollars"`: add `price_value` (positive or negative) to asking_price
    /// - `"add_percent"`: adjust asking_price by `price_value`%
    /// - `"markup_cost_dollars"`: set asking_price = cost + `price_value`
    /// - `"markup_cost_percent"`: set asking_price = cost * (1 + `price_value` / 100)
    /// - `"set_price"`: set asking_price = `price_value`
    #[serde(default)]
    pub price_mode: Option<String>,
    #[serde(default)]
    pub price_value: Option<f64>,
}

/// The stored fields a mass edit can touch.
#[derive(Debug, Clone, Default)]
pub struct LotNow<'a> {
    pub category: Option<&'a str>,
    pub details_json: Option<&'a str>,
    pub location: Option<&'a str>,
    pub supplier: Option<&'a str>,
    pub asking_price: f64,
    pub total_cost: f64,
    pub quantity: i64,
    pub price_type: Option<&'a str>,
}

/// What to write. `None` = leave that column alone. `renews` = move `updated_at` to now.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Change {
    pub category: Option<String>,
    pub details_json: Option<String>,
    pub location: Option<String>,
    pub supplier: Option<String>,
    pub asking_price: Option<f64>,
    pub renews: bool,
}

impl Change {
    pub fn is_empty(&self) -> bool {
        self.category.is_none() && self.details_json.is_none() && self.location.is_none()
            && self.supplier.is_none() && self.asking_price.is_none() && !self.renews
    }
}

/// Collapse whitespace, drop control characters, cut to length. Empty = not sent.
fn clean(s: &str) -> String {
    let s: String = s.chars().filter(|c| !c.is_control()).collect();
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_TEXT).collect()
}

fn sent(v: &Option<String>) -> Option<String> {
    v.as_deref().map(clean).filter(|s| !s.is_empty())
}

/// Tags from a stored blob value: strings only, cleaned, deduped case-insensitively keeping the first spelling.
fn dedupe(raw: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for t in raw {
        let v = clean(t);
        if !v.is_empty() && !out.iter().any(|x| x.to_lowercase() == v.to_lowercase()) {
            out.push(v);
        }
    }
    out
}

fn valid_price_op(mode: &Option<String>, val: Option<f64>) -> Option<(&str, f64)> {
    let m = mode.as_deref()?.trim();
    let v = val?;
    if !v.is_finite() {
        return None;
    }
    match m {
        "add_dollars" | "add_percent" if v.abs() >= 0.0001 => Some((m, v)),
        "markup_cost_dollars" | "markup_cost_percent" if v >= 0.0 => Some((m, v)),
        "set_price" if v > 0.0 => Some((m, v)),
        _ => None,
    }
}

fn round_cent(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

impl BulkEdit {
    pub fn is_empty(&self) -> bool {
        self.expire_days.is_none() && sent(&self.category).is_none() && dedupe(&self.add_tags).is_empty()
            && dedupe(&self.remove_tags).is_empty() && sent(&self.location).is_none()
            && sent(&self.condition).is_none() && sent(&self.supplier).is_none() && self.on_site.is_none()
            && valid_price_op(&self.price_mode, self.price_value).is_none()
    }

    /// What this edit changes on one lot. A field already holding the value is not written again.
    pub fn apply(&self, lot: &LotNow) -> Change {
        let mut out = Change::default();
        // A blob that is not a JSON object is read as empty, as the desktop's form reads it.
        let mut d: Map<String, Value> = lot.details_json
            .and_then(|t| serde_json::from_str::<Value>(t).ok())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let before = d.clone();

        if let Some(n) = self.expire_days {
            out.renews = true;
            if n > 0 { d.insert("expire_days".into(), json!(n.min(MAX_DAYS))); } else { d.remove("expire_days"); }
        }
        if let Some(c) = sent(&self.category) {
            if lot.category.map(clean).as_deref() != Some(c.as_str()) { out.category = Some(c.clone()); }
            d.insert("categories".into(), json!([c]));
        }
        let add = dedupe(&self.add_tags);
        let remove = dedupe(&self.remove_tags);
        if !add.is_empty() || !remove.is_empty() {
            let stored: Vec<String> = d.get("tags").and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|t| t.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let mut tags: Vec<String> = dedupe(&stored).into_iter()
                .filter(|t| !remove.iter().any(|r| r.to_lowercase() == t.to_lowercase()))
                .collect();
            for t in add {
                if !tags.iter().any(|x| x.to_lowercase() == t.to_lowercase()) { tags.push(t); }
            }
            if tags.is_empty() { d.remove("tags"); } else { d.insert("tags".into(), json!(tags)); }
        }
        if let Some(c) = sent(&self.condition) {
            d.insert("condition".into(), json!(c));
        }
        let held = d.get("off_site").and_then(|v| v.as_bool()).unwrap_or(false)
            || d.get("off_site").and_then(|v| v.as_i64()) == Some(1);
        let no_blast = d.get("no_blast").and_then(|v| v.as_i64()) == Some(1)
            || d.get("no_blast").and_then(|v| v.as_bool()) == Some(true);
        match self.on_site {
            // R-810: a Not for blast lot stays off the storefront while no_blast is set.
            Some(true) if held && !no_blast => {
                d.remove("off_site");
                out.renews = true;
            }
            Some(false) if !held => {
                d.insert("off_site".into(), json!(true));
            }
            _ => {}
        }
        if let Some((mode, val)) = valid_price_op(&self.price_mode, self.price_value) {
            let ptype = lot.price_type.unwrap_or("per_unit");
            if ptype != "custom" {
                let is_total = ptype == "total";
                let base_cost = if lot.total_cost > 0.0 {
                    if is_total {
                        Some(lot.total_cost)
                    } else if lot.quantity > 0 {
                        Some(lot.total_cost / lot.quantity as f64)
                    } else {
                        None
                    }
                } else {
                    None
                };
                let computed = match mode {
                    "add_dollars" if lot.asking_price > 0.0 => Some(lot.asking_price + val),
                    "add_percent" if lot.asking_price > 0.0 => Some(lot.asking_price * (1.0 + val / 100.0)),
                    "markup_cost_dollars" => base_cost.map(|c| c + val),
                    "markup_cost_percent" => base_cost.map(|c| c * (1.0 + val / 100.0)),
                    "set_price" => Some(val),
                    _ => None,
                };
                if let Some(raw) = computed {
                    let next = round_cent(raw);
                    if next > 0.0 && (next - lot.asking_price).abs() >= 0.005 {
                        out.asking_price = Some(next);
                        let existing_prev = d.get("prev_price").and_then(|v| v.as_f64());
                        if lot.asking_price > 0.0 && next < lot.asking_price {
                            let prev = existing_prev.map_or(lot.asking_price, |p| p.max(lot.asking_price));
                            d.insert("prev_price".into(), json!(round_cent(prev)));
                        } else if let Some(prev) = existing_prev {
                            if next >= prev {
                                d.remove("prev_price");
                            }
                        }
                    }
                }
            }
        }
        if d != before {
            out.details_json = Some(Value::Object(d).to_string());
        }
        if let Some(l) = sent(&self.location) {
            if lot.location.map(clean).as_deref() != Some(l.as_str()) { out.location = Some(l); }
        }
        if let Some(s) = sent(&self.supplier) {
            if lot.supplier.map(clean).as_deref() != Some(s.as_str()) { out.supplier = Some(s); }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lot<'a>(details: &'a str) -> LotNow<'a> {
        LotNow {
            category: Some("Shoes"),
            details_json: Some(details),
            location: Some("Newark, NJ"),
            supplier: Some("Acme"),
            asking_price: 10.0,
            total_cost: 600.0,
            quantity: 100,
            price_type: Some("per_unit"),
        }
    }
    fn blob(c: &Change) -> Value {
        serde_json::from_str(c.details_json.as_deref().unwrap()).unwrap()
    }

    #[test]
    fn a_timer_is_a_renewal_and_keeps_the_rest_of_the_blob() {
        let e = BulkEdit { expire_days: Some(7), ..Default::default() };
        let c = e.apply(&lot(r#"{"pallets":4,"tags":["Nike"]}"#));
        assert!(c.renews);
        let d = blob(&c);
        assert_eq!(d["expire_days"], 7);
        assert_eq!(d["pallets"], 4);
        assert_eq!(d["tags"], json!(["Nike"]));
    }

    #[test]
    fn the_same_timer_still_restarts_from_today() {
        let e = BulkEdit { expire_days: Some(7), ..Default::default() };
        let c = e.apply(&lot(r#"{"expire_days":7}"#));
        assert!(c.renews);
        assert!(c.details_json.is_none());
    }

    #[test]
    fn zero_clears_the_timer_and_the_cap_is_365() {
        let off = BulkEdit { expire_days: Some(0), ..Default::default() }.apply(&lot(r#"{"expire_days":3,"moq":5}"#));
        assert_eq!(blob(&off), json!({"moq":5}));
        let big = BulkEdit { expire_days: Some(9999), ..Default::default() }.apply(&lot("{}"));
        assert_eq!(blob(&big)["expire_days"], 365);
    }

    #[test]
    fn anything_but_the_timer_leaves_the_clock_alone() {
        let e = BulkEdit { add_tags: vec!["Adidas".into()], condition: Some("New".into()), supplier: Some("Bolt".into()), location: Some("Camden, NJ".into()), category: Some("Apparel".into()), ..Default::default() };
        let c = e.apply(&lot(r#"{"expire_days":2}"#));
        assert!(!c.renews);
        assert_eq!(c.category.as_deref(), Some("Apparel"));
        assert_eq!(c.location.as_deref(), Some("Camden, NJ"));
        assert_eq!(c.supplier.as_deref(), Some("Bolt"));
        let d = blob(&c);
        assert_eq!(d["expire_days"], 2);
        assert_eq!(d["categories"], json!(["Apparel"]));
        assert_eq!(d["condition"], "New");
    }

    #[test]
    fn tags_add_and_remove_case_insensitively() {
        let e = BulkEdit { add_tags: vec!["nike".into(), " New  Balance ".into()], remove_tags: vec!["JORDAN".into()], ..Default::default() };
        let c = e.apply(&lot(r#"{"tags":["Nike","Jordan"]}"#));
        assert_eq!(blob(&c)["tags"], json!(["Nike", "New Balance"]));
        let gone = BulkEdit { remove_tags: vec!["nike".into()], ..Default::default() }.apply(&lot(r#"{"tags":["Nike"],"moq":1}"#));
        assert_eq!(blob(&gone), json!({"moq":1}));
    }

    #[test]
    fn a_value_already_held_writes_nothing() {
        let e = BulkEdit { category: Some("Shoes".into()), supplier: Some("Acme".into()), location: Some("Newark, NJ".into()), add_tags: vec!["NIKE".into()], ..Default::default() };
        let c = e.apply(&lot(r#"{"categories":["Shoes"],"tags":["Nike"]}"#));
        assert!(c.is_empty(), "{c:?}");
    }

    #[test]
    fn blank_fields_are_not_sent_and_a_bad_blob_reads_empty() {
        let blank = BulkEdit { category: Some("  ".into()), supplier: Some("".into()), add_tags: vec![" ".into()], ..Default::default() };
        assert!(blank.is_empty());
        assert!(blank.apply(&lot("{}")).is_empty());
        let c = BulkEdit { condition: Some("Used".into()), ..Default::default() }.apply(&lot("not json"));
        assert_eq!(blob(&c), json!({"condition":"Used"}));
    }

    #[test]
    fn hostile_text_is_cleaned() {
        let c = BulkEdit { supplier: Some(format!("A\u{0}B\n{}", "x".repeat(500))), ..Default::default() }.apply(&lot("{}"));
        let s = c.supplier.unwrap();
        assert!(s.starts_with("AB"));
        assert_eq!(s.chars().count(), 200);
    }

    #[test]
    fn sends_a_held_lot_to_the_storefront() {
        let send = BulkEdit { on_site: Some(true), ..Default::default() };
        let c = send.apply(&lot("{\"off_site\":true,\"tags\":[\"a\"]}"));
        assert!(c.renews);
        assert_eq!(blob(&c), json!({"tags": ["a"]}));
        assert!(send.apply(&lot("{}")).is_empty());
        let hold = BulkEdit { on_site: Some(false), ..Default::default() };
        let c = hold.apply(&lot("{}"));
        assert!(!c.renews);
        assert_eq!(blob(&c), json!({"off_site": true}));
        assert!(hold.apply(&lot("{\"off_site\":true}")).is_empty());
    }

    #[test]
    fn no_blast_lot_never_clears_off_site() {
        let send = BulkEdit { on_site: Some(true), ..Default::default() };
        assert!(send.apply(&lot("{\"off_site\":1,\"no_blast\":1,\"no_blast_reason\":\"private\"}")).is_empty());
        assert!(send.apply(&lot("{\"off_site\":true,\"no_blast\":true}")).is_empty());
    }

    #[test]
    fn bulk_price_adjustments_and_prev_price() {
        // Add $2.50/unit to $10.00 -> $12.50, no prev_price
        let up = BulkEdit { price_mode: Some("add_dollars".into()), price_value: Some(2.5), ..Default::default() };
        let c = up.apply(&lot("{}"));
        assert_eq!(c.asking_price, Some(12.5));
        assert!(c.details_json.is_none());

        // Drop $1.50/unit from $10.00 -> $8.50, records prev_price = 10.0
        let down = BulkEdit { price_mode: Some("add_dollars".into()), price_value: Some(-1.5), ..Default::default() };
        let c = down.apply(&lot("{}"));
        assert_eq!(c.asking_price, Some(8.5));
        assert_eq!(blob(&c)["prev_price"], json!(10.0));

        // Markup over cost: cost is $600/100 = $6.00/unit, +$2.00 -> $8.00 (drops from $10.00)
        let cost_up = BulkEdit { price_mode: Some("markup_cost_dollars".into()), price_value: Some(2.0), ..Default::default() };
        let c = cost_up.apply(&lot("{}"));
        assert_eq!(c.asking_price, Some(8.0));
        assert_eq!(blob(&c)["prev_price"], json!(10.0));

        // Markup over cost by 25%: $6.00 * 1.25 = $7.50
        let cost_pct = BulkEdit { price_mode: Some("markup_cost_percent".into()), price_value: Some(25.0), ..Default::default() };
        let c = cost_pct.apply(&lot("{}"));
        assert_eq!(c.asking_price, Some(7.5));

        // Raising price back to/above existing prev_price clears prev_price
        let raise = BulkEdit { price_mode: Some("add_percent".into()), price_value: Some(20.0), ..Default::default() };
        let c = raise.apply(&lot("{\"prev_price\":12.0}"));
        assert_eq!(c.asking_price, Some(12.0));
        assert_eq!(blob(&c), json!({}));

        // Custom-priced lots are skipped
        let mut custom = lot("{}");
        custom.price_type = Some("custom");
        assert!(up.apply(&custom).is_empty());
    }
}
