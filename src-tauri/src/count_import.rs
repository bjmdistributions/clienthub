//! R-714: a pallet count brought into a received load's boxes and then into Inventory, and Warehouse > Stock. The
//! server's twin is clienthub-api `src/routes/count_import.rs`; the rules are `count_core.rs`, byte-identical in both.
//! Every write goes through `warehouse_loads::write`, which records it for sync.
use crate::case_core::{self as cc, Case, CaseLine, LoadLine, SizeQty};
use crate::count_core::{self as core, LineRef, Plan, Product, StockBox, StockLot};
use crate::db::pool;
use crate::warehouse_loads::{cases, load, now, outs, pallet_cols, pallet_records, pallet_row_exists, write, LoadRow};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

const LOADS: &str = "warehouse_loads";
const CASES: &str = "warehouse_cases";
const PALLETS: &str = "warehouse_load_pallets";
const LOTS: &str = "inventory";

fn line_refs(lines: &[LoadLine]) -> Vec<LineRef> {
    lines.iter().map(|l| LineRef { id: l.id.clone(), what: l.style.clone() }).collect()
}

fn json_str<T: serde::Serialize>(v: &T) -> Value {
    Value::String(serde_json::to_string(v).unwrap_or_else(|_| "[]".into()))
}

fn received(conn: &rusqlite::Connection, id: &str) -> Result<LoadRow, String> {
    let l = load(conn, id)?;
    if l.head.buy_id.is_empty() {
        return Err("Only a load you received takes a count.".into());
    }
    if l.head.archived {
        return Err("This load's pallets were removed. Bring them back first.".into());
    }
    Ok(l)
}

/// What a sheet holds and what saving it would do. Nothing is saved.
#[tauri::command]
pub async fn count_read(load_id: String, rows: Vec<Vec<String>>) -> Result<Value, String> {
    let conn = pool().get().map_err(|e| e.to_string())?;
    let l = received(&conn, &load_id)?;
    let r = core::read_count(&rows);
    let plan = core::plan_boxes(&r.boxes, &line_refs(&l.lines));
    let have = cases(&conn, &load_id)?;
    let replaces = plan
        .boxes
        .iter()
        .filter(|b| have.iter().any(|c| c.pallet == b.pallet && c.number == b.number && !c.is_loose() && !c.contents.is_empty()))
        .count();
    Ok(json!({ "read": r, "new_lines": plan.new_lines.len(), "replaces": replaces }))
}

/// The sheet's boxes on the load. A box the sheet names takes the sheet's count; a box it does not name is left as it
/// is. An item not on the order gets a line of its own; a pallet the load lacks is added.
#[tauri::command]
pub async fn count_boxes(load_id: String, rows: Vec<Vec<String>>) -> Result<Value, String> {
    let r = core::read_count(&rows);
    if r.boxes.is_empty() {
        return Err("The sheet has no boxes with a count in them.".into());
    }
    let conn = pool().get().map_err(|e| e.to_string())?;
    let l = received(&conn, &load_id)?;
    let t = now();
    let (mut made, mut changed, mut same, mut pallets_made) = (0, 0, 0, 0);
    let plan = core::plan_boxes(&r.boxes, &line_refs(&l.lines));
    if !plan.new_lines.is_empty() {
        let mut lines = l.lines.clone();
        for nl in &plan.new_lines {
            lines.push(LoadLine {
                id: nl.id.clone(),
                style: nl.what.clone(),
                sizes: vec![SizeQty { size: cc::ORDER_SIZE.into(), qty: 0 }],
                source: core::COUNT_SOURCE.into(),
                ..Default::default()
            });
        }
        let lines = cc::clean_lines(lines)?;
        let mut cols = Map::new();
        cols.insert("lines_json".into(), json_str(&lines));
        cols.insert("updated_at".into(), json!(t));
        write(&conn, LOADS, &load_id, cols, false)?;
    }
    let records = pallet_records(&conn, &load_id)?;
    let mut have: Vec<Case> = cases(&conn, &load_id)?;
    let mut pallets: Vec<i64> = plan.boxes.iter().map(|b| b.pallet).collect();
    pallets.sort();
    pallets.dedup();
    for p in pallets {
        if records.iter().any(|x| x.number == p) {
            continue;
        }
        let pid = cc::pallet_id(&load_id, p);
        let exists = pallet_row_exists(&conn, &pid);
        let mut cols = if exists { Map::new() } else { pallet_cols(&load_id, p, &t) };
        cols.insert("archived".into(), json!(0));
        cols.insert("updated_at".into(), json!(t));
        write(&conn, PALLETS, &pid, cols, !exists)?;
        pallets_made += 1;
    }
    for b in &plan.boxes {
        let contents = vec![CaseLine { line_id: b.line_id.clone(), size: cc::ORDER_SIZE.into(), pairs: b.qty }];
        match have.iter().find(|c| c.pallet == b.pallet && c.number == b.number && !c.is_loose()) {
            Some(c) if c.contents == contents => same += 1,
            Some(c) => {
                let mut cols = Map::new();
                cols.insert("contents_json".into(), json_str(&contents));
                cols.insert("updated_at".into(), json!(t));
                write(&conn, CASES, &c.id, cols, false)?;
                changed += 1;
            }
            None => {
                let loc = records.iter().find(|x| x.number == b.pallet).map(|x| x.location.clone()).unwrap_or_default();
                let code = cc::box_code(&cc::pallet_label(&loc, b.pallet), b.number);
                let case_id = uuid::Uuid::new_v4().to_string();
                let mut cols = Map::new();
                cols.insert("load_id".into(), json!(load_id));
                cols.insert("pallet".into(), json!(b.pallet));
                cols.insert("number".into(), json!(b.number));
                cols.insert("contents_json".into(), json_str(&contents));
                cols.insert("notes".into(), json!(""));
                cols.insert("kind".into(), json!("box"));
                cols.insert("code".into(), json!(code));
                cols.insert("archived".into(), json!(0));
                cols.insert("created_at".into(), json!(t));
                cols.insert("updated_at".into(), json!(t));
                write(&conn, CASES, &case_id, cols, true)?;
                have.push(Case { id: case_id, pallet: b.pallet, number: b.number, kind: "box".into(), code, contents, ..Default::default() });
                made += 1;
            }
        }
    }
    Ok(json!({ "made": made, "changed": changed, "same": same, "pallets_made": pallets_made, "lines_added": plan.new_lines.len() }))
}

struct CountLot {
    id: String,
    name: String,
    quantity: i64,
    details: Option<String>,
}

/// Lots made from a count that are still for sale or held.
fn count_lots(conn: &rusqlite::Connection) -> Result<Vec<CountLot>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, COALESCE(name,''), COALESCE(quantity,0), details_json FROM inventory \
             WHERE status IN ('available','reserved') AND details_json LIKE '%from_counts%'",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok(CountLot { id: r.get(0)?, name: r.get(1)?, quantity: r.get(2)?, details: r.get(3)? }))
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(|r| r.ok()).filter(|l| core::made_from_count(l.details.as_deref())).collect())
}

/// The Inventory product a product goes into: the one this load's count of it went into before, else one by the
/// same name.
fn matched<'a>(lots: &'a [CountLot], p: &Product, load_id: &str) -> Option<&'a CountLot> {
    let mine: Vec<&str> = p.items.iter().map(|i| i.line_id.as_str()).collect();
    lots.iter()
        .find(|l| core::count_links(l.details.as_deref()).iter().any(|(ld, line, _)| ld == load_id && mine.contains(&line.as_str())))
        .or_else(|| lots.iter().find(|l| core::product_key(&l.name) == core::product_key(&p.name)))
}

fn grouped(conn: &rusqlite::Connection, id: &str, plan: &Plan) -> Result<(LoadRow, Vec<Product>), String> {
    let l = received(conn, id)?;
    let have = cases(conn, id)?;
    let contents: Vec<(String, i64)> = have.iter().flat_map(|c| c.contents.iter().map(|x| (x.line_id.clone(), x.pairs))).collect();
    let counted = core::counted_items(&line_refs(&l.lines), &contents);
    Ok((l, core::group(&counted, plan)))
}

/// The load's boxes, put together by product, each with the Inventory product it would go into. Nothing is saved.
#[tauri::command]
pub async fn count_products(load_id: String, plan: Option<Plan>) -> Result<Value, String> {
    let conn = pool().get().map_err(|e| e.to_string())?;
    let (l, ps) = grouped(&conn, &load_id, &plan.unwrap_or_default())?;
    let lots = count_lots(&conn)?;
    let out: Vec<Value> = ps
        .iter()
        .map(|p| json!({ "product": p, "into": matched(&lots, p, &load_id).map(|x| json!({ "id": x.id, "name": x.name })) }))
        .collect();
    Ok(json!({ "load": l.head.name, "products": out }))
}

/// Each product into Inventory. A product this load put in before is updated in place (its count from this load
/// taken back first), one by the same name takes it as more variants, the rest are new products, kept off the
/// storefront until they are sent. A product left out this time takes its count back out.
#[tauri::command]
pub async fn count_inventory(load_id: String, plan: Option<Plan>, leave_out: Option<Vec<String>>, new: Option<Vec<String>>) -> Result<Value, String> {
    let (leave_out, new) = (leave_out.unwrap_or_default(), new.unwrap_or_default());
    let conn = pool().get().map_err(|e| e.to_string())?;
    let t = now();
    let (l, ps) = grouped(&conn, &load_id, &plan.unwrap_or_default())?;
    let lots = count_lots(&conn)?;
    let mut into: BTreeMap<String, Vec<&Product>> = BTreeMap::new();
    let mut fresh: Vec<Vec<&Product>> = Vec::new();
    for p in ps.iter().filter(|p| !leave_out.contains(&p.key)) {
        let m = if new.contains(&p.key) { None } else { matched(&lots, p, &load_id) };
        match m {
            Some(lot) => into.entry(lot.id.clone()).or_default().push(p),
            None => fresh.push(vec![p]),
        }
    }
    if into.is_empty() && fresh.is_empty() && !lots.iter().any(|x| core::holds_load(x.details.as_deref(), &load_id)) {
        return Err("There is nothing counted on this load's boxes to put in Inventory.".into());
    }
    let (mut made, mut added, mut taken_back) = (0, 0, 0);
    let mut ids: Vec<String> = Vec::new();
    for lot in &lots {
        let p = into.get(&lot.id).map(|ps| core::combine(ps));
        if p.is_none() && !core::holds_load(lot.details.as_deref(), &load_id) {
            continue;
        }
        let (d, q) = core::lot_details_after(lot.details.as_deref(), lot.quantity, &load_id, &l.head.name, p.as_ref(), &t, false);
        let mut cols = Map::new();
        cols.insert("quantity".into(), json!(q));
        cols.insert("details_json".into(), json!(d));
        write(&conn, LOTS, &lot.id, cols, false)?;
        if p.is_some() {
            added += 1;
            ids.push(lot.id.clone());
        } else {
            taken_back += 1;
        }
    }
    for ps in fresh {
        let p = core::combine(&ps);
        let (d, q) = core::lot_details_after(None, 0, &load_id, &l.head.name, Some(&p), &t, true);
        let lot_id = uuid::Uuid::new_v4().to_string();
        let mut cols = Map::new();
        cols.insert("name".into(), json!(p.name));
        cols.insert("description".into(), Value::Null);
        cols.insert("category".into(), Value::Null);
        cols.insert("quantity".into(), json!(q));
        cols.insert("total_cost".into(), json!(0.0));
        cols.insert("asking_price".into(), json!(0.0));
        cols.insert("status".into(), json!("available"));
        cols.insert("price_type".into(), json!("per_unit"));
        cols.insert("photos_json".into(), json!("[]"));
        cols.insert("notes".into(), Value::Null);
        cols.insert("supplier".into(), Value::Null);
        cols.insert("location".into(), Value::Null);
        cols.insert("details_json".into(), json!(d));
        cols.insert("sent_whatsapp".into(), json!(0));
        cols.insert("sent_email".into(), json!(0));
        cols.insert("created_at".into(), json!(t));
        cols.insert("updated_at".into(), json!(t));
        write(&conn, LOTS, &lot_id, cols, true)?;
        ids.push(lot_id);
        made += 1;
    }
    Ok(json!({ "made": made, "added": added, "taken_back": taken_back, "lots": ids }))
}

/// Warehouse > Stock: everything held, by product and variant, with where it stands.
#[tauri::command]
pub async fn warehouse_stock() -> Result<Value, String> {
    let conn = pool().get().map_err(|e| e.to_string())?;
    let load_ids: Vec<(String, String)> = {
        let mut stmt = conn
            // R-715: a load marked sold out holds nothing, so its boxes (or an older delivery's count) are not stock.
            .prepare(
                "SELECT l.id, COALESCE(l.buy_id,'') FROM warehouse_loads l WHERE COALESCE(l.archived,0) = 0                  AND NOT EXISTS (SELECT 1 FROM warehouse_buys b WHERE COALESCE(b.archived,0) = 0                    AND COALESCE(b.sold_out_at,'') <> '' AND (b.load_id = l.id OR (COALESCE(l.buy_id,'') <> '' AND b.id = l.buy_id)))                  ORDER BY l.created_at",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    };
    let mut boxes: Vec<StockBox> = Vec::new();
    let mut older: Vec<core::OlderStock> = Vec::new();
    for (lid, buy) in load_ids {
        let Ok(l) = load(&conn, &lid) else { continue };
        let cs = cases(&conn, &lid)?;
        if buy.is_empty() {
            let left = cc::stock(&l.lines, &cs, &outs(&conn, &lid)?).left;
            older.push(core::OlderStock { name: l.head.name.clone(), kind: "Delivery".into(), units: left });
            continue;
        }
        let recs = pallet_records(&conn, &lid)?;
        for c in &cs {
            let place = recs.iter().find(|r| r.number == c.pallet).map(|r| r.location.clone()).unwrap_or_default();
            for x in &c.contents {
                let what = l.lines.iter().find(|ln| ln.id == x.line_id).map(|ln| ln.style.clone()).unwrap_or_default();
                boxes.push(StockBox { load_id: lid.clone(), load_name: l.head.name.clone(), line_id: x.line_id.clone(), what, pallet: c.pallet, place: place.clone(), qty: x.pairs });
            }
        }
    }
    {
        let mut stmt = conn
            .prepare("SELECT COALESCE(name,''), COALESCE(box_types_json,'[]'), COALESCE(sections_json,'[]') FROM warehouse_items WHERE COALESCE(archived,0) = 0")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))).map_err(|e| e.to_string())?;
        for (name, t, s) in rows.filter_map(|r| r.ok()) {
            let mut types: Vec<crate::warehouse_core::BoxType> = serde_json::from_str(&t).unwrap_or_default();
            let mut secs: Vec<crate::warehouse_core::Section> = serde_json::from_str(&s).unwrap_or_default();
            crate::warehouse_core::upgrade(&mut types, &mut secs);
            let units = secs.iter().map(|x| crate::warehouse_core::units_of(&types, x)).sum();
            older.push(core::OlderStock { name, kind: "Product".into(), units });
        }
    }
    let lots: Vec<StockLot> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, COALESCE(name,''), COALESCE(status,''), COALESCE(asking_price,0), COALESCE(price_type,'per_unit'), COALESCE(quantity,0), \
                 COALESCE(photos_json,'[]'), details_json FROM inventory WHERE details_json LIKE '%from_counts%'",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let ask: f64 = r.get(3)?;
                let pt: String = r.get(4)?;
                let q: i64 = r.get(5)?;
                let photos: String = r.get(6)?;
                Ok(StockLot {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    status: r.get(2)?,
                    unit_price: if pt == "total" { ask / (q.max(1) as f64) } else { ask },
                    photo: serde_json::from_str::<Vec<String>>(&photos).ok().and_then(|v| v.into_iter().next()).unwrap_or_default(),
                    details: r.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    };
    Ok(json!(core::stock(&boxes, &lots, older)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// R-715, on invented data: a received load's boxes are stock until its load is marked sold out.
    #[tokio::test]
    async fn r715_a_sold_out_load_leaves_stock() {
        let _db = crate::db::init_test_store();
        {
            let conn = pool().get().unwrap();
            conn.execute(
                "INSERT INTO warehouse_loads (id, name, lines_json, buy_id, archived, unit, created_at, updated_at)                  VALUES ('ld_r715', 'Invented load', ?1, 'wb_r715', 0, 'units', 't', 't')",
                [r#"[{"id":"o1","style":"Invented mug","sizes":[{"size":"Each","qty":40}]}]"#],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO warehouse_cases (id, load_id, pallet, number, contents_json, kind, created_at, updated_at)                  VALUES ('c_r715', 'ld_r715', 1, 1, ?1, 'box', 't', 't')",
                [r#"[{"line_id":"o1","size":"Each","pairs":40}]"#],
            )
            .unwrap();
        }
        let s = warehouse_stock().await.unwrap();
        assert_eq!((s["units"].as_i64(), s["boxes"].as_i64()), (Some(40), Some(1)), "{s}");
        pool()
            .get()
            .unwrap()
            .execute(
                "INSERT INTO warehouse_buys (id, name, created_at, updated_at, sold_out_at) VALUES ('wb_r715', 'Invented load', 't', 't', '2026-12-03T10:00:00Z')",
                [],
            )
            .unwrap();
        let s = warehouse_stock().await.unwrap();
        assert_eq!((s["units"].as_i64(), s["boxes"].as_i64()), (Some(0), Some(0)), "{s}");
    }
}
