//! R-714: a pallet count brought into a received load's boxes and then into Inventory, and Warehouse > Stock. The
//! server's twin is clienthub-api `src/routes/count_import.rs`; the rules are `count_core.rs`, byte-identical in both.
//! Every write goes through `warehouse_loads::write`, which records it for sync.
use crate::case_core::{self as cc, Case, CaseLine, LoadLine, SizeQty};
use crate::count_core::{self as core, Allot, BoxPlan, LineRef, OnLoad, Plan, PlannedBox, Product, StockBox, StockLot, Target, TargetPallet};
use crate::db::pool;
use crate::pallet_manifest as pm;
use crate::warehouse_loads::{cases, floor_pallets, load, now, outs, pallet_cols, pallet_records, pallet_row_exists, pallet_spots, write, LoadRow};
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

//// R-716: every received load a sheet's pallets can go on (this one first), with its pallets and which stand on the
/// map. A load marked sold out holds nothing, so it is not offered.
fn targets(conn: &rusqlite::Connection, here: &str) -> Result<Vec<Target>, String> {
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT l.id FROM warehouse_loads l WHERE COALESCE(l.archived,0) = 0 AND COALESCE(l.buy_id,'') <> '' \
                 AND NOT EXISTS (SELECT 1 FROM warehouse_buys b WHERE COALESCE(b.archived,0) = 0 AND COALESCE(b.sold_out_at,'') <> '' \
                   AND (b.load_id = l.id OR b.id = l.buy_id)) \
                 ORDER BY l.id = ?1 DESC, l.created_at DESC, l.id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([here], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    };
    let mut out = Vec::new();
    for id in ids {
        let Ok(l) = load(conn, &id) else { continue };
        let records = pallet_records(conn, &id)?;
        let spots = pallet_spots(conn, &id)?;
        let have = cases(conn, &id)?;
        let mut numbers: Vec<i64> = records.iter().map(|r| r.number).chain(have.iter().map(|c| c.pallet)).filter(|n| *n > 0).collect();
        numbers.sort();
        numbers.dedup();
        let pallets = numbers
            .into_iter()
            .map(|n| TargetPallet {
                number: n,
                location: records.iter().find(|r| r.number == n).map(|r| r.location.clone()).unwrap_or_default(),
                on_map: spots.get(&n).is_some_and(|s| !s.0.is_empty()),
                boxes: have.iter().filter(|c| c.pallet == n && !c.is_loose() && !c.contents.is_empty()).count() as i64,
            })
            .collect();
        out.push(Target { id, name: l.head.name, pallets });
    }
    Ok(out)
}

/// R-751: every box and loose row on a load as the choice (adjust, replace, add) needs it, in the order of `have`.
fn on_load(conn: &rusqlite::Connection, load_id: &str, have: &[Case]) -> Result<Vec<OnLoad>, String> {
    let taken: Vec<String> = outs(conn, load_id)?.iter().flat_map(|o| o.takes.iter().map(|t| t.case_id.clone())).collect();
    Ok(have
        .iter()
        .map(|c| OnLoad {
            pallet: c.pallet,
            number: c.number,
            loose: c.is_loose(),
            held: taken.contains(&c.id),
            contents: c.contents.iter().map(|x| (x.line_id.clone(), x.pairs)).collect(),
        })
        .collect())
}

/// "Two pallets on the sheet go on Load 2, pallet 3. Choose another pallet for one."
fn clash_words(targets: &[Target], (load_id, to): (String, i64)) -> String {
    let name = targets.iter().find(|t| t.id == load_id).map(|t| t.name.clone()).unwrap_or_else(|| "one load".into());
    format!("Two pallets on the sheet go on {name}, pallet {to}. Choose another pallet for one.")
}

/// R-716: the pallets of a load the sheet's pallets were put on before, now that they go on other pallets: each with
/// the boxes on it, which come off it. Only a pallet off the map whose boxes are exactly the ones a sheet's pallet
/// brings, with nothing loose on it, that the sheet puts nothing on now, and none of whose boxes anything was taken from.
fn moved(conn: &rusqlite::Connection, load_id: &str, plan: &BoxPlan, have: &[Case]) -> Result<Vec<(i64, Vec<String>)>, String> {
    let spots = pallet_spots(conn, load_id)?;
    let records = pallet_records(conn, load_id)?;
    let taken: Vec<String> = outs(conn, load_id)?.iter().flat_map(|o| o.takes.iter().map(|t| t.case_id.clone())).collect();
    let on: Vec<(i64, i64, String, i64)> = have
        .iter()
        .filter(|c| !c.is_loose())
        .map(|c| match c.contents.as_slice() {
            [x] => (c.pallet, c.number, x.line_id.clone(), x.pairs),
            _ => (c.pallet, c.number, String::new(), -1),
        })
        .collect();
    let mut off_map: Vec<i64> = records.iter().map(|r| r.number).chain(have.iter().map(|c| c.pallet)).collect();
    off_map.sort();
    off_map.dedup();
    off_map.retain(|p| !spots.get(p).is_some_and(|s| !s.0.is_empty()));
    let mut tos: Vec<i64> = plan.boxes.iter().map(|b| b.pallet).collect();
    tos.sort();
    tos.dedup();
    let mut out: Vec<(i64, Vec<String>)> = Vec::new();
    for to in &tos {
        let bring: Vec<PlannedBox> = plan.boxes.iter().filter(|b| b.pallet == *to).cloned().collect();
        let Some(p) = core::put_before(&bring, &on, &off_map, *to) else { continue };
        if tos.contains(&p) || out.iter().any(|x| x.0 == p) || have.iter().any(|c| c.pallet == p && c.is_loose() && !c.contents.is_empty()) {
            continue;
        }
        let ids: Vec<String> = have.iter().filter(|c| c.pallet == p && !c.is_loose()).map(|c| c.id.clone()).collect();
        if ids.iter().any(|i| taken.contains(i)) {
            continue;
        }
        out.push((p, ids));
    }
    Ok(out)
}

/// The sheet's pallets, each with the load and pallet it goes on (filled in where none was chosen), and the boxes by
/// load; or why two of them cannot go where they were put.
fn allotted(conn: &rusqlite::Connection, here: &str, r: &core::CountRead, allot: Option<&[Allot]>) -> Result<(Vec<Target>, Vec<Allot>, Result<Vec<(String, Vec<core::CountBox>)>, String>), String> {
    let targets = targets(conn, here)?;
    let a = core::fill_allot(&r.pallets, allot, here, &targets);
    let by = core::allot(&r.boxes, Some(&a), here).map_err(|c| clash_words(&targets, c));
    Ok((targets, a, by))
}

/// What a sheet holds and what saving it would do. Nothing is saved. R-716: each pallet of the sheet with the load and
/// pallet it goes on (`allot`; a pallet given a load and no pallet is given one), every load it can go on, and the
/// pallets brought in before that would move. R-751: `mode` is what the sheet does to the count already there (adjust,
/// replace, add); `against` is each load's lines with what the order expected, counted before, on the sheet and after.
#[tauri::command]
pub async fn count_read(load_id: String, rows: Vec<Vec<String>>, allot: Option<Vec<Allot>>, mode: Option<String>) -> Result<Value, String> {
    let mode = core::clean_mode(mode.as_deref());
    let conn = pool().get().map_err(|e| e.to_string())?;
    received(&conn, &load_id)?;
    let r = core::read_count(&rows);
    let (targets, a, by) = allotted(&conn, &load_id, &r, allot.as_deref())?;
    let (mut new_lines, mut replaces, mut moves, mut removes, mut kept) = (0, 0, 0, 0, 0);
    let mut clash = String::new();
    let mut against: Vec<Value> = Vec::new();
    match by {
        Err(e) => clash = e,
        Ok(by) => {
            for (lid, boxes) in by {
                let l = received(&conn, &lid)?;
                let mut plan = core::plan_boxes(&boxes, &line_refs(&l.lines));
                let have = cases(&conn, &lid)?;
                let on = on_load(&conn, &lid, &have)?;
                if mode == core::ADD {
                    core::number_after(&mut plan.boxes, &on);
                }
                new_lines += plan.new_lines.len();
                replaces += plan
                    .boxes
                    .iter()
                    .filter(|b| have.iter().any(|c| c.pallet == b.pallet && c.number == b.number && !c.is_loose() && !c.contents.is_empty()))
                    .count();
                let mv = if mode == core::ADD { Vec::new() } else { moved(&conn, &lid, &plan, &have)? };
                moves += mv.len();
                let mut gone = core::left_out(mode, &plan.boxes, &on);
                removes += gone.len();
                if mode == core::REPLACE {
                    kept += on
                        .iter()
                        .filter(|o| o.held && !o.contents.is_empty() && (o.loose || !plan.boxes.iter().any(|b| b.pallet == o.pallet && b.number == o.number)))
                        .count();
                }
                gone.extend(have.iter().enumerate().filter(|(_, c)| mv.iter().any(|m| m.1.contains(&c.id))).map(|(i, _)| i));
                let counts = core::line_counts(&plan.boxes, &on, &gone);
                // The load's lines in their own order, then the ones the sheet adds.
                let rows: Vec<Value> = l
                    .lines
                    .iter()
                    .map(|x| (x.id.clone(), x.style.clone(), x.sizes.iter().map(|s| s.qty).sum::<i64>()))
                    .chain(plan.new_lines.iter().map(|n| (n.id.clone(), n.what.clone(), 0)))
                    .filter_map(|(id, what, expected)| {
                        let c = counts.iter().find(|c| c.line_id == id);
                        let (before, sheet, after) = c.map(|c| (c.before, c.sheet, c.after)).unwrap_or((0, 0, 0));
                        (expected != 0 || before != 0 || sheet != 0).then(|| json!({ "what": what, "expected": expected, "before": before, "sheet": sheet, "after": after }))
                    })
                    .collect();
                against.push(json!({ "id": lid, "name": l.head.name, "lines": rows }));
            }
        }
    }
    Ok(json!({ "read": r, "new_lines": new_lines, "replaces": replaces, "allot": a, "loads": targets, "clash": clash, "moves": moves, "mode": mode, "removes": removes, "kept": kept, "against": against }))
}

/// The sheet's boxes on the loads and pallets chosen for them (R-716; with no choices, all on this load by the sheet's
/// numbers). A box the sheet names takes the sheet's count; a box it does not name is left as it is. An item not on the
/// order gets a line of its own; a pallet the load lacks is added. A pallet brought in before onto another pallet off
/// the map has its boxes moved, so nothing is counted twice. R-751: with `mode` replace, what was counted before and the
/// sheet does not name comes off the load (archived, never deleted; a box an invoice took from stays); with add, the
/// sheet's boxes go on after the boxes already there.
#[tauri::command]
pub async fn count_boxes(load_id: String, rows: Vec<Vec<String>>, allot: Option<Vec<Allot>>, mode: Option<String>) -> Result<Value, String> {
    let mode = core::clean_mode(mode.as_deref());
    let r = core::read_count(&rows);
    if r.boxes.is_empty() {
        return Err("The sheet has no boxes with a count in them.".into());
    }
    let conn = pool().get().map_err(|e| e.to_string())?;
    received(&conn, &load_id)?;
    let by = match allot.as_deref() {
        Some(a) => allotted(&conn, &load_id, &r, Some(a))?.2?,
        None => core::allot(&r.boxes, None, &load_id).map_err(|c| clash_words(&targets(&conn, &load_id).unwrap_or_default(), c))?,
    };
    if by.is_empty() {
        return Err("Choose a load for at least one pallet.".into());
    }
    let t = now();
    let mut sum = [0usize; 7];
    let mut loads: Vec<Value> = Vec::new();
    for (lid, boxes) in &by {
        let l = received(&conn, lid)?;
        let n = put_boxes(&conn, &l, boxes, &t, mode)?;
        for (s, x) in sum.iter_mut().zip(n) {
            *s += x;
        }
        loads.push(json!({ "id": lid, "name": l.head.name }));
    }
    let [made, changed, same, pallets_made, lines_added, moved, removed] = sum;
    Ok(json!({ "made": made, "changed": changed, "same": same, "pallets_made": pallets_made, "lines_added": lines_added, "moved": moved, "removed": removed, "loads": loads }))
}

/// One load's share of the sheet on its boxes: (made, changed, same, pallets made, lines added, pallets moved, rows
/// taken off by replace).
fn put_boxes(conn: &rusqlite::Connection, l: &LoadRow, boxes: &[core::CountBox], t: &str, mode: &str) -> Result<[usize; 7], String> {
    let load_id = l.head.id.clone();
    let (mut made, mut changed, mut same, mut pallets_made) = (0, 0, 0, 0);
    let mut plan = core::plan_boxes(boxes, &line_refs(&l.lines));
    {
        // R-751: add numbers the sheet's boxes after the ones there, before anything is written.
        let have = cases(conn, &load_id)?;
        if mode == core::ADD {
            core::number_after(&mut plan.boxes, &on_load(conn, &load_id, &have)?);
            if plan.boxes.iter().any(|b| b.number > core::MAX_BOX) {
                return Err(format!("A pallet holds at most {} boxes.", core::MAX_BOX));
            }
        }
    }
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
        write(conn, LOADS, &load_id, cols, false)?;
    }
    let mut have: Vec<Case> = cases(conn, &load_id)?;
    // R-751: replace takes off what the sheet does not name.
    let dropped: Vec<String> = core::left_out(mode, &plan.boxes, &on_load(conn, &load_id, &have)?).into_iter().map(|i| have[i].id.clone()).collect();
    // R-716: what was brought in before onto a pallet off the map comes off it.
    let moves = if mode == core::ADD { Vec::new() } else { moved(conn, &load_id, &plan, &have)? };
    for (p, ids) in &moves {
        for id in ids {
            let mut cols = Map::new();
            cols.insert("archived".into(), json!(1));
            cols.insert("updated_at".into(), json!(t));
            write(conn, CASES, id, cols, false)?;
        }
        let pid = cc::pallet_id(&load_id, *p);
        if pallet_row_exists(conn, &pid) {
            let mut cols = Map::new();
            cols.insert("archived".into(), json!(1));
            cols.insert("updated_at".into(), json!(t));
            write(conn, PALLETS, &pid, cols, false)?;
        }
        have.retain(|c| !ids.contains(&c.id));
    }
    let mut removed = 0;
    for id in &dropped {
        if !have.iter().any(|c| &c.id == id) {
            continue;
        }
        let mut cols = Map::new();
        cols.insert("archived".into(), json!(1));
        cols.insert("updated_at".into(), json!(t));
        write(conn, CASES, id, cols, false)?;
        removed += 1;
    }
    have.retain(|c| !dropped.contains(&c.id));
    let records = pallet_records(conn, &load_id)?;
    let mut pallets: Vec<i64> = plan.boxes.iter().map(|b| b.pallet).collect();
    pallets.sort();
    pallets.dedup();
    for p in pallets {
        if records.iter().any(|x| x.number == p) {
            continue;
        }
        let pid = cc::pallet_id(&load_id, p);
        let exists = pallet_row_exists(conn, &pid);
        let mut cols = if exists { Map::new() } else { pallet_cols(&load_id, p, t) };
        cols.insert("archived".into(), json!(0));
        cols.insert("updated_at".into(), json!(t));
        write(conn, PALLETS, &pid, cols, !exists)?;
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
                write(conn, CASES, &c.id, cols, false)?;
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
                write(conn, CASES, &case_id, cols, true)?;
                have.push(Case { id: case_id, pallet: b.pallet, number: b.number, kind: "box".into(), code, contents, ..Default::default() });
                made += 1;
            }
        }
    }
    Ok([made, changed, same, pallets_made, plan.new_lines.len(), moves.len(), removed])
}

struct CountLot {
    id: String,
    name: String,
    quantity: i64,
    details: Option<String>,
    price_type: String,
}

/// Lots made from a count that are still for sale or held.
fn count_lots(conn: &rusqlite::Connection) -> Result<Vec<CountLot>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, COALESCE(name,''), COALESCE(quantity,0), details_json, COALESCE(price_type,'') FROM inventory \
             WHERE status IN ('available','reserved') AND details_json LIKE '%from_counts%'",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok(CountLot { id: r.get(0)?, name: r.get(1)?, quantity: r.get(2)?, details: r.get(3)?, price_type: r.get(4)? }))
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

/// R-717: what the load cost (goods less refunds plus shipping in) and its cost a unit over every unit counted on it;
/// None with no cost yet or nothing counted.
fn unit_cost(conn: &rusqlite::Connection, l: &LoadRow, units: i64) -> Result<(f64, Option<f64>), String> {
    let buy: Option<String> = conn
        .query_row(
            "SELECT id FROM warehouse_buys WHERE COALESCE(archived,0) = 0 AND (load_id = ?1 OR id = ?2) ORDER BY id = ?2 DESC, id LIMIT 1",
            [&l.head.id, &l.head.buy_id],
            |r| r.get(0),
        )
        .ok();
    let Some(buy) = buy else { return Ok((0.0, None)) };
    let cost = crate::warehouse_buys::load_cost(conn, &buy)?;
    Ok((cost, if cost > 0.0 && units > 0 { Some(cost / units as f64) } else { None }))
}

/// A lot's `total_cost` for a cost a unit: the cost a unit itself on a per-unit lot, the whole on a lot priced as one.
fn cost_col(price_type: &str, unit: f64, qty: i64) -> Option<f64> {
    match price_type {
        "" | "per_unit" => Some(unit),
        "total" => Some(r2(unit * qty as f64)),
        _ => None,
    }
}

fn r2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// The load's boxes, put together by product, each with the Inventory product it would go into, and (R-717) what the
/// load cost and its cost a unit. Nothing is saved.
#[tauri::command]
pub async fn count_products(load_id: String, plan: Option<Plan>) -> Result<Value, String> {
    let conn = pool().get().map_err(|e| e.to_string())?;
    let (l, ps) = grouped(&conn, &load_id, &plan.unwrap_or_default())?;
    let lots = count_lots(&conn)?;
    let out: Vec<Value> = ps
        .iter()
        .map(|p| json!({ "product": p, "into": matched(&lots, p, &load_id).map(|x| json!({ "id": x.id, "name": x.name })) }))
        .collect();
    let units: i64 = ps.iter().map(|p| p.qty).sum();
    let (load_cost, unit) = unit_cost(&conn, &l, units)?;
    Ok(json!({ "load": l.head.name, "products": out, "cost": { "load": load_cost, "units": units, "unit": unit } }))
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
    // R-717: every product carries the load's cost a unit; a product holding more than one load averages them by units.
    let (_, unit) = unit_cost(&conn, &l, ps.iter().map(|p| p.qty).sum())?;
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
        let (d, cost) = core::priced(&d, &load_id, unit);
        let d = p.as_ref().map(|p| core::with_sku(&d, &line_skus(&l.lines, p))).unwrap_or(d);
        let mut cols = Map::new();
        cols.insert("quantity".into(), json!(q));
        cols.insert("details_json".into(), json!(d));
        if let Some(c) = cost.and_then(|c| cost_col(&lot.price_type, c, q)) {
            cols.insert("total_cost".into(), json!(c));
        }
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
        let (d, cost) = core::priced(&d, &load_id, unit);
        let d = core::with_sku(&d, &line_skus(&l.lines, &p));
        let lot_id = uuid::Uuid::new_v4().to_string();
        let mut cols = Map::new();
        cols.insert("name".into(), json!(p.name));
        cols.insert("description".into(), Value::Null);
        cols.insert("category".into(), Value::Null);
        cols.insert("quantity".into(), json!(q));
        cols.insert("total_cost".into(), json!(cost.unwrap_or(0.0)));
        cols.insert("asking_price".into(), json!(0.0));
        cols.insert("status".into(), json!("available"));
        cols.insert("price_type".into(), json!("per_unit"));
        // R-740: the pictures put on its products on the load come with it, as the lot's own copies.
        let photos = lot_photos(&l.lines, &p, &lot_id);
        cols.insert("photos_json".into(), json!(serde_json::to_string(&photos).unwrap_or_else(|_| "[]".into())));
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

/// R-745: the SKUs on the load's lines a product is made of, for `core::with_sku`.
fn line_skus(lines: &[cc::LoadLine], p: &Product) -> Vec<String> {
    p.items.iter().filter_map(|it| lines.iter().find(|l| l.id == it.line_id).map(|l| l.sku.clone())).collect()
}

/// R-740: a new Inventory product's photos: every picture put on the load's lines it is made of, each once, eight
/// at most, copied into the lot's own folder (a lot's photos are its own files: taking one off a lot must never
/// take it off the load) and queued for the server like any lot photo. A picture not on this computer yet is left.
fn lot_photos(lines: &[cc::LoadLine], p: &Product, lot_id: &str) -> Vec<String> {
    let base = crate::db::app_data_dir().join("sync");
    let mut from: Vec<String> = Vec::new();
    for it in &p.items {
        for rel in lines.iter().find(|l| l.id == it.line_id).map(|l| l.pictures()).unwrap_or_default() {
            if !from.contains(&rel) && from.len() < cc::MAX_LINE_PICTURES {
                from.push(rel);
            }
        }
    }
    let mut out = Vec::new();
    for rel in from {
        let ext = rel.rsplit('.').next().unwrap_or("jpg").to_string();
        let to = format!("media/inventory/{lot_id}/photos/photo_{}.{ext}", uuid::Uuid::new_v4().simple());
        let dest = base.join(&to);
        if let Some(dir) = dest.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if std::fs::copy(base.join(&rel), &dest).is_ok() {
            crate::netsync::media_enqueue(lot_id, &to, "photo");
            out.push(to);
        }
    }
    out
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
    // R-784: each load's landed cost a unit (the screen shows it only to someone who may see payments), and the cash
    // sales of the last 30 days, newest first.
    let mut costs: Map<String, Value> = Map::new();
    let mut sales: Vec<crate::warehouse_loads::CashSale> = Vec::new();
    let since = (chrono::Local::now() - chrono::Duration::days(30)).format("%Y-%m-%d").to_string();
    for (lid, buy) in load_ids {
        let Ok(l) = load(&conn, &lid) else { continue };
        let cs = cases(&conn, &lid)?;
        if !buy.is_empty() {
            if let Some(c) = landed_cost(&conn, &l, &cs) {
                costs.insert(lid.clone(), json!(c));
            }
            sales.extend(crate::warehouse_loads::cash_sales(&conn, &lid)?.into_iter().filter(|s| s.sold_on >= since));
        }
        if buy.is_empty() {
            let left = cc::stock(&l.lines, &cs, &outs(&conn, &lid)?).left;
            older.push(core::OlderStock { name: l.head.name.clone(), kind: "Delivery".into(), units: left });
            continue;
        }
        let recs = pallet_records(&conn, &lid)?;
        // R-734: what is left in each box, once invoices took from them.
        let cs = cc::cases_left(&l.lines, &cs, &outs(&conn, &lid)?);
        for c in &cs {
            let place = recs.iter().find(|r| r.number == c.pallet).map(|r| r.location.clone()).unwrap_or_default();
            for x in &c.contents {
                let ln = l.lines.iter().find(|ln| ln.id == x.line_id);
                let what = ln.map(|ln| ln.style.clone()).unwrap_or_default();
                let (sku, photo) = ln.map(|ln| (ln.sku.clone(), ln.image.clone())).unwrap_or_default();
                boxes.push(StockBox { load_id: lid.clone(), load_name: l.head.name.clone(), line_id: x.line_id.clone(), what, pallet: c.pallet, place: place.clone(), qty: x.pairs, sku, photo });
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
    let lots = stock_lots(&conn)?;
    let load_names: BTreeMap<String, String> = boxes.iter().map(|b| (b.load_id.clone(), b.load_name.clone())).collect();
    let mut out = json!(core::stock(&boxes, &lots, older));
    sales.sort_by(|a, b| b.sold_on.cmp(&a.sold_on).then(b.created_at.cmp(&a.created_at)));
    // The category each Inventory product is filed under, by lot id.
    let mut cats: Map<String, Value> = Map::new();
    {
        let mut stmt = conn.prepare("SELECT id, COALESCE(category,'') FROM inventory WHERE details_json LIKE '%from_counts%' AND COALESCE(category,'') <> ''").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(|e| e.to_string())?;
        for (id, c) in rows.filter_map(|r| r.ok()) {
            cats.insert(id, json!(c));
        }
    }
    if let Some(m) = out.as_object_mut() {
        m.insert("costs".into(), Value::Object(costs));
        m.insert("categories".into(), Value::Object(cats));
        m.insert(
            "sales".into(),
            Value::Array(sales.iter().map(|s| {
                let mut v = json!(s);
                v["load"] = json!(load_names.get(&s.load_id).cloned().unwrap_or_default());
                v
            }).collect()),
        );
    }
    Ok(out)
}

/// The Inventory products made from a count, as Stock and the manifest read them.
fn stock_lots(conn: &rusqlite::Connection) -> Result<Vec<StockLot>, String> {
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
    Ok(rows.filter_map(|r| r.ok()).collect())
}

/// R-768: a load's landed cost a unit, the same figure Put in Inventory fills in (R-717): what the load and its
/// shipping in cost, over every unit counted on it. None with no cost yet or nothing counted.
fn landed_cost(conn: &rusqlite::Connection, l: &LoadRow, all: &[Case]) -> Option<f64> {
    let contents: Vec<(String, i64)> = all.iter().flat_map(|c| c.contents.iter().map(|x| (x.line_id.clone(), x.pairs))).collect();
    let units: i64 = core::counted_items(&line_refs(&l.lines), &contents).iter().map(|c| c.qty).sum();
    unit_cost(conn, l, units).ok().and_then(|x| x.1)
}

/// R-768: Export manifest on the map. What the pallets picked (by id) hold now, once invoices took from them, as one
/// list: a row per product and size, with its Inventory price and landed cost a unit for the price choice. The units
/// are the ones the selection bar counts. The server's twin is `POST /api/warehouse/pallets/manifest`.
#[tauri::command]
pub async fn pallet_manifest(pallets: Vec<String>) -> Result<pm::Manifest, String> {
    let conn = pool().get().map_err(|e| e.to_string())?;
    let chosen: Vec<_> = floor_pallets(&conn)?.into_iter().filter(|p| pallets.contains(&p.id)).collect();
    if chosen.is_empty() {
        return Err("Select the pallets for the manifest first.".into());
    }
    let mut by_load: BTreeMap<String, Vec<i64>> = BTreeMap::new();
    for p in &chosen {
        by_load.entry(p.load_id.clone()).or_default().push(p.number);
    }
    let (mut boxes, mut shoes, mut costs) = (Vec::new(), Vec::new(), BTreeMap::new());
    for (lid, numbers) in &by_load {
        let Ok(l) = load(&conn, lid) else { continue };
        let all = cases(&conn, lid)?;
        if let Some(c) = landed_cost(&conn, &l, &all) {
            costs.insert(lid.clone(), c);
        }
        if l.head.buy_id.is_empty() {
            for c in all.iter().filter(|c| numbers.contains(&c.pallet)) {
                for x in &c.contents {
                    let Some(ln) = l.lines.iter().find(|ln| ln.id == x.line_id) else { continue };
                    shoes.push(pm::LineBox {
                        load_id: lid.clone(),
                        name: delivery_line_name(ln),
                        size: x.size.clone(),
                        rank: ln.sizes.iter().position(|s| s.size == x.size).unwrap_or(usize::MAX),
                        sku: ln.sku.clone(),
                        qty: x.pairs,
                    });
                }
            }
            continue;
        }
        // R-734: what is left in each box, once invoices took from them.
        for c in cc::cases_left(&l.lines, &all, &outs(&conn, lid)?).iter().filter(|c| numbers.contains(&c.pallet)) {
            for x in &c.contents {
                let Some(ln) = l.lines.iter().find(|ln| ln.id == x.line_id) else { continue };
                boxes.push(StockBox { load_id: lid.clone(), load_name: l.head.name.clone(), line_id: x.line_id.clone(), what: ln.style.clone(), pallet: c.pallet, qty: x.pairs, sku: ln.sku.clone(), ..Default::default() });
            }
        }
    }
    Ok(pm::manifest(chosen.len(), &boxes, &stock_lots(&conn)?, &shoes, &costs))
}

/// A delivery's order line as the screens name it: brand, description (else style), colour name (else colour).
fn delivery_line_name(ln: &LoadLine) -> String {
    let what = if ln.description.trim().is_empty() { &ln.style } else { &ln.description };
    let color = if ln.color_name.trim().is_empty() { &ln.color } else { &ln.color_name };
    [ln.brand.as_str(), what.as_str(), color.as_str()].iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
}

/// R-768: the manifest saved as an .xlsx where he chose, from the lines as priced on the screen.
#[tauri::command]
pub async fn export_pallet_manifest(pallets: usize, lines: Vec<pm::Line>, output_path: String) -> Result<(), String> {
    let bytes = pm::xlsx(pallets, &lines)?;
    std::fs::write(&output_path, bytes).map_err(|e| format!("Could not save the manifest: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// R-768, on invented data: the manifest lists only the pallets picked, by product and size, with the units the
    /// selection bar counts and the load's landed cost a unit ($100 over 20 units counted is $5).
    #[tokio::test]
    async fn r768_a_manifest_lists_the_pallets_picked() {
        let _db = crate::db::init_test_store();
        {
            let conn = pool().get().unwrap();
            conn.execute(
                "INSERT INTO warehouse_loads (id, name, lines_json, buy_id, archived, unit, created_at, updated_at) VALUES ('ld_r768', 'Invented load', ?1, 'x', 0, 'units', 't', 't')",
                [r#"[{"id":"k","style":"King Mint MP","sku":"MP-K","sizes":[{"size":"Each","qty":12}]},{"id":"q","style":"Queen Mint MP","sizes":[{"size":"Each","qty":8}]}]"#],
            )
            .unwrap();
            for (id, pallet, contents) in [
                ("c1", 1, r#"[{"line_id":"k","size":"Each","pairs":6}]"#),
                ("c2", 1, r#"[{"line_id":"q","size":"Each","pairs":4}]"#),
                ("c3", 2, r#"[{"line_id":"k","size":"Each","pairs":6},{"line_id":"q","size":"Each","pairs":4}]"#),
            ] {
                conn.execute(
                    "INSERT INTO warehouse_cases (id, load_id, pallet, number, contents_json, kind, created_at, updated_at) VALUES (?1, 'ld_r768', ?2, 1, ?3, 'box', 't', 't')",
                    rusqlite::params![id, pallet, contents],
                )
                .unwrap();
            }
        }
        let buy = crate::warehouse_buys::create_warehouse_buy(crate::warehouse_buys::BuyInput {
            load_id: Some("ld_r768".into()), supplier_name: Some("Invented supplier".into()), units_bought: Some(20.0), goods_total: Some(90.0), ship_total: Some(10.0),
            ..Default::default()
        })
        .await
        .unwrap();
        let buy_id = buy["buy"]["id"].as_str().unwrap().to_string();
        pool().get().unwrap().execute("UPDATE warehouse_loads SET buy_id = ?1 WHERE id = 'ld_r768'", [&buy_id]).unwrap();

        let m = pallet_manifest(vec![cc::pallet_id("ld_r768", 1)]).await.unwrap();
        assert_eq!((m.pallets, m.units), (1, 10));
        let got: Vec<(&str, &str, &str, i64)> = m.rows.iter().map(|r| (r.product.as_str(), r.variant.as_str(), r.sku.as_str(), r.qty)).collect();
        assert_eq!(got, vec![("MP", "King / Mint", "MP-K", 6), ("MP", "Queen / Mint", "", 4)]);
        assert!(m.rows.iter().all(|r| (r.cost.unwrap() - 5.0).abs() < 1e-9 && r.listing.is_none()), "{m:?}");
        let floor = floor_pallets(&pool().get().unwrap()).unwrap();
        assert_eq!(floor.iter().find(|p| p.id == cc::pallet_id("ld_r768", 1)).unwrap().pairs, m.units, "the selection bar's units");
        assert!(pallet_manifest(vec!["pal-none-1".into()]).await.is_err());
    }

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
        // The test store is shared and Stock joins products by name: add up this load's own places.
        let mine = |s: &Value| {
            let places: Vec<&Value> = s["products"].as_array().unwrap().iter()
                .flat_map(|p| p["variants"].as_array().unwrap().iter())
                .flat_map(|v| v["places"].as_array().unwrap().iter())
                .filter(|pl| pl["load_id"] == "ld_r715")
                .collect();
            (places.iter().map(|pl| pl["qty"].as_i64().unwrap()).sum::<i64>(), places.iter().map(|pl| pl["boxes"].as_i64().unwrap()).sum::<i64>())
        };
        let s = warehouse_stock().await.unwrap();
        assert_eq!(mine(&s), (40, 1), "{s}");
        pool()
            .get()
            .unwrap()
            .execute(
                "INSERT INTO warehouse_buys (id, name, created_at, updated_at, sold_out_at) VALUES ('wb_r715', 'Invented load', 't', 't', '2026-12-03T10:00:00Z')",
                [],
            )
            .unwrap();
        let s = warehouse_stock().await.unwrap();
        assert_eq!(mine(&s), (0, 0), "{s}");
    }

    /// R-716 and R-717, on invented data: one sheet counting two loads goes on the pallets chosen, the map's first; a
    /// pallet brought in before off the map moves instead of counting twice; Inventory carries the load's cost a unit.
    #[tokio::test]
    async fn r716_one_sheet_two_loads_onto_the_map_with_the_cost_a_unit() {
        let _db = crate::db::init_test_store();
        {
            let conn = pool().get().unwrap();
            for (id, name) in [("ld_a", "Invented load A"), ("ld_b", "Invented load B")] {
                conn.execute(
                    "INSERT INTO warehouse_loads (id, name, lines_json, buy_id, archived, unit, created_at, updated_at) VALUES (?1, ?2, ?3, 'x', 0, 'units', 't', 't')",
                    rusqlite::params![id, name, r#"[{"id":"o1","style":"Invented mug","sizes":[{"size":"Each","qty":5}]}]"#],
                )
                .unwrap();
            }
            // Brought in before onto pallet 1, off the map; drawn on the map as pallet 7, empty.
            conn.execute("INSERT INTO warehouse_load_pallets (id, load_id, number, archived, created_at, updated_at) VALUES (?1, 'ld_a', 1, 0, 't', 't')", [cc::pallet_id("ld_a", 1)]).unwrap();
            conn.execute(
                "INSERT INTO warehouse_load_pallets (id, load_id, number, location, floor_id, x, y, archived, created_at, updated_at) VALUES (?1, 'ld_a', 7, '', 'fl1', 2, 2, 0, 't', 't')",
                [cc::pallet_id("ld_a", 7)],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO warehouse_cases (id, load_id, pallet, number, contents_json, kind, created_at, updated_at) VALUES ('c_old', 'ld_a', 1, 1, ?1, 'box', 't', 't')",
                [r#"[{"line_id":"o1","size":"Each","pairs":2}]"#],
            )
            .unwrap();
        }
        let buy = crate::warehouse_buys::create_warehouse_buy(crate::warehouse_buys::BuyInput {
            load_id: Some("ld_a".into()), supplier_name: Some("Invented supplier".into()), units_bought: Some(5.0), goods_total: Some(90.0), ship_total: Some(10.0),
            ..Default::default()
        })
        .await
        .unwrap();
        let buy_id = buy["buy"]["id"].as_str().unwrap().to_string();
        pool().get().unwrap().execute("UPDATE warehouse_loads SET buy_id = ?1 WHERE id = 'ld_a'", [&buy_id]).unwrap();

        let sheet: Vec<Vec<String>> = [["Pallet 1", "2 Invented mug"], ["Pallet 2", "3 Invented cup"], ["Pallet 1", "4 Invented bowl"]]
            .iter()
            .map(|l| l.iter().map(|c| c.to_string()).collect())
            .collect();
        let r = count_read("ld_a".into(), sheet.clone(), None, None).await.unwrap();
        let a: Vec<Allot> = serde_json::from_value(r["allot"].clone()).unwrap();
        assert_eq!(a.iter().map(|x| (x.part, x.pallet, x.load_id.as_str(), x.to)).collect::<Vec<_>>(), vec![(1, 1, "ld_a", 7), (1, 2, "ld_a", 2), (2, 1, "", 0)]);
        assert_eq!(r["moves"].as_i64(), Some(1), "{r}");
        assert_eq!(r["loads"][0]["id"], json!("ld_a"));
        // Two of the sheet's pallets on one pallet: said, not saved.
        let mut both = a.clone();
        both[1].to = 7;
        let r2 = count_read("ld_a".into(), sheet.clone(), Some(both), None).await.unwrap();
        assert_eq!(r2["clash"].as_str().unwrap(), "Two pallets on the sheet go on Invented load A, pallet 7. Choose another pallet for one.");

        let mut a = a;
        a[2].load_id = "ld_b".into();
        let s = count_boxes("ld_a".into(), sheet, Some(a), None).await.unwrap();
        assert_eq!((s["made"].as_i64(), s["moved"].as_i64(), s["loads"].as_array().unwrap().len()), (Some(3), Some(1), 2), "{s}");
        {
            let conn = pool().get().unwrap();
            let gone: i64 = conn.query_row("SELECT COALESCE(archived,0) FROM warehouse_cases WHERE id = 'c_old'", [], |r| r.get(0)).unwrap();
            assert_eq!(gone, 1, "the box brought in before came off pallet 1");
            let on7: i64 = conn.query_row("SELECT COUNT(*) FROM warehouse_cases WHERE load_id = 'ld_a' AND pallet = 7 AND COALESCE(archived,0) = 0", [], |r| r.get(0)).unwrap();
            assert_eq!(on7, 1);
            let on_b: i64 = conn.query_row("SELECT COUNT(*) FROM warehouse_cases WHERE load_id = 'ld_b' AND pallet = 1", [], |r| r.get(0)).unwrap();
            assert_eq!(on_b, 1);
        }

        // R-717: $90 goods and $10 shipping in over the 5 units counted on load A: $20 a unit.
        let p = count_products("ld_a".into(), None).await.unwrap();
        assert_eq!((p["cost"]["load"].as_f64(), p["cost"]["units"].as_i64(), p["cost"]["unit"].as_f64()), (Some(100.0), Some(5), Some(20.0)), "{p}");
        count_inventory("ld_a".into(), None, None, None).await.unwrap();
        let costs: Vec<f64> = {
            let conn = pool().get().unwrap();
            let mut st = conn.prepare("SELECT total_cost FROM inventory WHERE details_json LIKE '%ld_a%' ORDER BY name").unwrap();
            let v = st.query_map([], |r| r.get(0)).unwrap().filter_map(|r| r.ok()).collect();
            v
        };
        assert_eq!(costs, vec![20.0, 20.0]);
        // Load B has no cost yet: its product goes in at no cost.
        count_inventory("ld_b".into(), None, None, None).await.unwrap();
        let b: f64 = pool().get().unwrap().query_row("SELECT total_cost FROM inventory WHERE details_json LIKE '%ld_b%'", [], |r| r.get(0)).unwrap();
        assert_eq!(b, 0.0);
    }
}
