//! R-735 / R-736 (Jack, 2026-12-07): "allow me to add new sections" and "group all those payments and count them
//! towards inventory for stuff on whatnot ... put all whatnot payouts in a single category where i can see return".
//!
//! Two things the fixed chart of accounts (`commands::PNL_CATEGORY_GROUPS`) could not hold:
//!
//! 1. **His own categories.** Each lives under one of the seven groups, and the group is written into the category's
//!    value as a prefix (`u_opx_phone_plan` is an operating expense). So every surface files the money in the right
//!    group from the value alone, even one that has not received the name yet. The names and notes are the shared
//!    setting `custom_categories`. A category takes its group's tax treatment; nothing else is configurable.
//! 2. **The Whatnot year.** Stock bought for Whatnot cannot be traced item by item, so the year's cost of goods is
//!    start stock + bought - stock counted at year end. The count, and the fees Whatnot kept before paying out, are the
//!    shared setting `whatnot_years`. `whatnot_rows` turns them into the extra lines the year's profit and loss reads.
//!
//! Mirrored in the server's `routes/chart.rs`; both move together.

use crate::db::pool;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};

pub const CUSTOM_KEY: &str = "custom_categories";
pub const WHATNOT_KEY: &str = "whatnot_years";

/// The prefix of one of his own categories, and the group it files under.
pub(crate) const CUSTOM_PREFIX_GROUPS: &[(&str, &str)] = &[
    ("u_inc_", "Income"),
    ("u_sred_", "Sales reductions"),
    ("u_cog_", "Cost of goods"),
    ("u_cred_", "Cost reductions"),
    ("u_opx_", "Operating expenses"),
    ("u_tax_", "Taxes & licences"),
    ("u_trf_", "Transfers, owner & assets"),
];

/// The group one of his own categories files under, read from its value. None for anything else.
pub(crate) fn custom_group(value: &str) -> Option<&'static str> {
    CUSTOM_PREFIX_GROUPS.iter().find(|(p, _)| {
        value.strip_prefix(p).is_some_and(|slug| !slug.is_empty() && slug.len() <= 40
            && slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_'))
    }).map(|(_, g)| *g)
}

/// SQL that is true when `col` holds one of his own categories in `group` (every group when `group` is None).
/// The prefixes are constants, never user input.
pub(crate) fn custom_sql(col: &str, group: Option<&str>) -> String {
    let parts: Vec<String> = CUSTOM_PREFIX_GROUPS.iter()
        .filter(|(_, g)| group.is_none_or(|want| want == *g))
        .map(|(p, _)| format!("{col} GLOB '{p}*'"))
        .collect();
    format!("({})", parts.join(" OR "))
}

fn labels() -> &'static RwLock<HashMap<String, String>> {
    static L: OnceLock<RwLock<HashMap<String, String>>> = OnceLock::new();
    L.get_or_init(|| RwLock::new(HashMap::new()))
}

/// His own categories as saved: `[{value, label, hint}]`, in the order he added them.
pub(crate) fn load_custom(conn: &rusqlite::Connection) -> Vec<Value> {
    conn.query_row("SELECT value FROM settings WHERE key=?1", [CUSTOM_KEY], |r| r.get::<_, String>(0)).ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter(|c| c["value"].as_str().is_some_and(|v| custom_group(v).is_some()))
        .collect()
}

/// Read the names again. Called before anything that prints a category's name, so a name another computer changed
/// is the one printed.
pub(crate) fn refresh(conn: &rusqlite::Connection) {
    let map: HashMap<String, String> = load_custom(conn).iter()
        .filter_map(|c| Some((c["value"].as_str()?.to_string(), c["label"].as_str()?.to_string())))
        .collect();
    if let Ok(mut l) = labels().write() { *l = map; }
}

/// The name of one of his own categories. A value whose name has not arrived reads as its own words.
pub(crate) fn custom_label(value: &str) -> String {
    if let Some(l) = labels().read().ok().and_then(|l| l.get(value).cloned()) { return l; }
    let slug = CUSTOM_PREFIX_GROUPS.iter().find_map(|(p, _)| value.strip_prefix(p)).unwrap_or(value);
    let words = slug.replace('_', " ");
    let mut c = words.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

/// A category value from a name: the group's prefix and the name in lower case with underscores.
pub(crate) fn value_for(group: &str, label: &str) -> Option<String> {
    let prefix = CUSTOM_PREFIX_GROUPS.iter().find(|(_, g)| *g == group).map(|(p, _)| *p)?;
    let mut slug = String::new();
    for ch in label.trim().to_lowercase().chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() { slug.push(ch); }
        else if !slug.ends_with('_') && !slug.is_empty() { slug.push('_'); }
        if slug.len() >= 40 { break; }
    }
    let slug = slug.trim_end_matches('_');
    (!slug.is_empty()).then(|| format!("{prefix}{slug}"))
}

fn save_setting(key: &str, value: &Value) -> Result<(), String> {
    crate::commands::write_setting(key, &value.to_string())?;
    tokio::spawn(async { crate::netsync::push_shared_settings().await; });
    Ok(())
}

#[tauri::command]
pub async fn chart_custom() -> Result<Vec<Value>, String> {
    let conn = pool().get().map_err(|e| e.to_string())?;
    refresh(&conn);
    Ok(load_custom(&conn).into_iter().map(|mut c| {
        let group = c["value"].as_str().and_then(custom_group).unwrap_or("");
        c["group"] = json!(group);
        c
    }).collect())
}

/// Add one of his own categories (no `value`), or change the name and note of one he has (`value` given).
/// The group of an existing category never changes: it is part of the value every booked row carries.
#[tauri::command]
pub async fn chart_custom_save(value: Option<String>, group: String, label: String, hint: String) -> Result<String, String> {
    let label = label.trim().to_string();
    let hint = hint.trim().to_string();
    if label.is_empty() { return Err("Give the category a name.".into()); }
    if label.chars().count() > 60 { return Err("Keep the name under 60 characters.".into()); }
    if hint.chars().count() > 200 { return Err("Keep the note under 200 characters.".into()); }
    let conn = pool().get().map_err(|e| e.to_string())?;
    let mut list = load_custom(&conn);
    let taken = |list: &[Value], skip: Option<&str>| list.iter().any(|c|
        c["value"].as_str() != skip && c["label"].as_str().is_some_and(|l| l.eq_ignore_ascii_case(&label)));
    let fixed = crate::commands::PNL_CATEGORY_GROUPS.iter().any(|(_, l, _)| l.eq_ignore_ascii_case(&label));
    let id = match value {
        Some(v) => {
            if fixed || taken(&list, Some(&v)) { return Err(format!("There is already a category named {label}.")); }
            let Some(row) = list.iter_mut().find(|c| c["value"].as_str() == Some(v.as_str())) else {
                return Err("That category is no longer in the list.".into());
            };
            row["label"] = json!(label);
            row["hint"] = json!(hint);
            v
        }
        None => {
            if fixed || taken(&list, None) { return Err(format!("There is already a category named {label}.")); }
            if list.len() >= 100 { return Err("That is 100 categories of your own, the most the list holds.".into()); }
            let Some(v) = value_for(&group, &label) else {
                return Err("Use letters or numbers in the name, and choose a group.".into());
            };
            if list.iter().any(|c| c["value"].as_str() == Some(v.as_str())) {
                return Err(format!("There is already a category named {label}."));
            }
            list.push(json!({ "value": v, "label": label, "hint": hint }));
            v
        }
    };
    drop(conn);
    save_setting(CUSTOM_KEY, &Value::Array(list))?;
    if let Ok(conn) = pool().get() { refresh(&conn); }
    Ok(id)
}

/// Take one of his own categories off the list. Refused while any transaction or bill is filed under it, with the
/// count, so no booked money is left under a name that is gone.
#[tauri::command]
pub async fn chart_custom_remove(value: String) -> Result<(), String> {
    let conn = pool().get().map_err(|e| e.to_string())?;
    let used: i64 = conn.query_row("SELECT COUNT(*) FROM bank_txn WHERE category=?1", [&value], |r| r.get(0)).unwrap_or(0);
    if used > 0 {
        return Err(format!("{used} transaction{} filed under this category. Move {} to another category first.",
            if used == 1 { " is" } else { "s are" }, if used == 1 { "it" } else { "them" }));
    }
    let list: Vec<Value> = load_custom(&conn).into_iter().filter(|c| c["value"].as_str() != Some(value.as_str())).collect();
    drop(conn);
    save_setting(CUSTOM_KEY, &Value::Array(list))?;
    if let Ok(conn) = pool().get() { refresh(&conn); }
    Ok(())
}

/// The Whatnot years as saved: `{"2026": {"end": 1250.0, "fees": 310.5}}`. `end` is the cost of the stock counted
/// unsold on 31 December; `fees` is what Whatnot kept before paying out that year.
pub(crate) fn load_whatnot(conn: &rusqlite::Connection) -> Map<String, Value> {
    conn.query_row("SELECT value FROM settings WHERE key=?1", [WHATNOT_KEY], |r| r.get::<_, String>(0)).ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// The lines a year's profit and loss gains from the Whatnot count, as `(category, direction, amount)`:
/// the stock counted unsold at the end of the year comes off the cost of goods, the stock counted at the end of the
/// year before goes on, and the fees Whatnot kept count as both a sale and a fee so sales read gross.
pub(crate) fn whatnot_rows(years: &Map<String, Value>, year: i32) -> Vec<(String, String, f64)> {
    let num = |y: i32, k: &str| years.get(&y.to_string()).and_then(|v| v[k].as_f64()).filter(|n| *n > 0.004);
    let mut rows = Vec::new();
    if let Some(begin) = num(year - 1, "end") { rows.push(("whatnot_unsold".to_string(), "out".to_string(), begin)); }
    if let Some(end) = num(year, "end") { rows.push(("whatnot_unsold".to_string(), "in".to_string(), end)); }
    if let Some(fees) = num(year, "fees") {
        rows.push(("whatnot_payout".to_string(), "in".to_string(), fees));
        rows.push(("whatnot_fees".to_string(), "out".to_string(), fees));
    }
    rows
}

#[tauri::command]
pub async fn whatnot_years() -> Result<Value, String> {
    let conn = pool().get().map_err(|e| e.to_string())?;
    Ok(Value::Object(load_whatnot(&conn)))
}

/// Save one year's count and kept fees. A blank (None) clears that figure: a year not counted yet is not zero.
#[tauri::command]
pub async fn whatnot_set_year(year: i32, end: Option<f64>, fees: Option<f64>) -> Result<(), String> {
    if !(2000..=2100).contains(&year) { return Err("That year is not one the books cover.".into()); }
    for n in [end, fees].into_iter().flatten() {
        if !n.is_finite() || n < 0.0 { return Err("Enter an amount of 0 or more.".into()); }
    }
    let conn = pool().get().map_err(|e| e.to_string())?;
    let mut years = load_whatnot(&conn);
    drop(conn);
    let mut y = Map::new();
    if let Some(n) = end { y.insert("end".into(), json!((n * 100.0).round() / 100.0)); }
    if let Some(n) = fees { y.insert("fees".into(), json!((n * 100.0).round() / 100.0)); }
    if y.is_empty() { years.remove(&year.to_string()); } else { years.insert(year.to_string(), Value::Object(y)); }
    save_setting(WHATNOT_KEY, &Value::Object(years))?;
    // The tax set-aside reads the year's net income, which the count just moved.
    crate::netsync::push_now();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_custom_value_names_its_group() {
        assert_eq!(custom_group("u_opx_phone_plan"), Some("Operating expenses"));
        assert_eq!(custom_group("u_trf_money_to_family"), Some("Transfers, owner & assets"));
        assert_eq!(custom_group("u_opx_"), None, "a prefix alone is not a category");
        assert_eq!(custom_group("u_opx_Phone"), None, "upper case is not a value this app writes");
        assert_eq!(custom_group("utilities"), None);
        assert_eq!(custom_group("u_xyz_thing"), None);
    }

    #[test]
    fn a_name_becomes_a_value_in_its_group() {
        assert_eq!(value_for("Operating expenses", "Mom's phone plan").as_deref(), Some("u_opx_mom_s_phone_plan"));
        assert_eq!(value_for("Income", "  Consignment  ").as_deref(), Some("u_inc_consignment"));
        assert_eq!(value_for("Income", "!!!"), None);
        assert_eq!(value_for("No such group", "Thing"), None);
        let v = value_for("Cost of goods", &"long name ".repeat(12)).unwrap();
        assert!(custom_group(&v).is_some(), "a long name still makes a value the books accept: {v}");
    }

    #[test]
    fn a_name_that_has_not_arrived_reads_as_its_words() {
        assert_eq!(custom_label("u_opx_phone_plan_r735_test"), "Phone plan r735 test");
    }

    #[test]
    fn the_sql_names_only_the_group_asked_for() {
        assert_eq!(custom_sql("c", Some("Transfers, owner & assets")), "(c GLOB 'u_trf_*')");
        assert_eq!(custom_sql("c", None).matches("GLOB").count(), CUSTOM_PREFIX_GROUPS.len());
    }

    #[test]
    fn the_count_moves_cost_and_the_kept_fees_net_to_nothing() {
        let years: Map<String, Value> = serde_json::from_str(r#"{"2030":{"end":400.0},"2031":{"end":150.0,"fees":80.0}}"#).unwrap();
        let rows = whatnot_rows(&years, 2031);
        let net: f64 = rows.iter().map(|(_, d, a)| if d == "in" { *a } else { -*a }).sum();
        // 400 of last year's stock is sold this year (cost up 400), 150 is still on the shelf (cost down 150).
        assert_eq!(net, -250.0);
        assert!(rows.contains(&("whatnot_payout".into(), "in".into(), 80.0)));
        assert!(rows.contains(&("whatnot_fees".into(), "out".into(), 80.0)));
        // A year with no count adds nothing for its own end, only last year's stock.
        assert_eq!(whatnot_rows(&years, 2032), vec![("whatnot_unsold".to_string(), "out".to_string(), 150.0)]);
        assert!(whatnot_rows(&years, 2029).is_empty());
    }
}
