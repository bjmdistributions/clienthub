//! R-757: a deal resold to another client, and the chain of deals that makes.
//!
//! Byte-identical in BUSINESS APP/src-tauri/src and clienthub-api/src/routes. It has no `use crate::`; the shells
//! (desktop `commands.rs`, server `routes/deal_flows.rs`) read and write the rows and call these.
//!
//! Jack, 2026-12-09: "can we create a separate view for when i resell a deal to another client? This would link
//! them visually in deal flow to ensure it properly tracks all the correct numbers. even if i sell it for less than
//! the first guy have it, update all the numbers". His answers, recorded in the vault (requests/R-757-resale-chain):
//! the refund to the earlier buyer is typed per resale; units can be split (tick invoice rows or type units) and the
//! cost follows the units; a chain can be any length; a chain stays open while a refund is owed, and Mark complete
//! cancels what is still owed (the refund counts as what was paid; the earlier deal keeps the rest as revenue).
//!
//! The cost itself still moves through the R-435 resold move (`move_resold_cost`): this module only says how much
//! cost a number of units carries, and adds the deals of a chain up.

use serde_json::{json, Value};

pub fn r2(x: f64) -> f64 { (x * 100.0).round() / 100.0 }

/// An invoice row: its units.
#[derive(Debug, Clone)]
pub struct InvRow { pub qty: f64 }

/// A cost line on a deal, as far as the unit cost needs it.
#[derive(Debug, Clone)]
pub struct CostLine {
    pub amount: f64,
    pub quantity: Option<f64>,
    /// Supplier goods (category none or "supplier") and not kept.
    pub goods: bool,
    /// One half of a resold move, either direction.
    pub resold: bool,
    /// The negative half a resold move leaves on the deal the goods left ("Resold: cost moved to").
    pub resold_out: bool,
}

/// R-325: a quantity-1 row beside a row with a real unit count is a charge (freight, a fee), not a unit. When every
/// row is quantity 1 it is a genuine single-unit sale and all of them count. Same rule as `is_unit_line`.
fn unit_rows(qtys: &[f64]) -> Vec<usize> {
    let any_multi = qtys.iter().any(|q| *q > 1.0);
    qtys.iter().enumerate().filter(|(_, q)| **q > 0.0 && (**q > 1.0 || !any_multi)).map(|(i, _)| i).collect()
}

/// The units on an invoice (charges left out).
pub fn invoice_units(rows: &[InvRow]) -> f64 {
    let q: Vec<f64> = rows.iter().map(|r| r.qty).collect();
    unit_rows(&q).iter().map(|i| rows[*i].qty).sum()
}

/// The goods cost still on the deal: every goods line, the halves of resold moves included.
pub fn goods_cost(lines: &[CostLine]) -> f64 {
    r2(lines.iter().filter(|l| l.goods).map(|l| l.amount).sum())
}

/// What one unit cost the deal.
#[derive(Debug, Clone, PartialEq)]
pub struct UnitCost {
    pub rate: f64,
    /// True when no cost line carries a quantity, so the rate is the goods cost over the invoice's units.
    pub estimated: bool,
}

/// What one unit of the deal cost: the goods lines that carry a quantity (an Inventory or load line does, R-574),
/// charges left out; otherwise the goods cost before anything was resold away, over the units on the invoice. A deal
/// that bought its goods through an earlier resale has only the resold line, so it takes the second route: what moved
/// in over the units it sold.
pub fn unit_cost(lines: &[CostLine], units_on_invoice: f64) -> UnitCost {
    let priced: Vec<&CostLine> = lines.iter()
        .filter(|l| l.goods && !l.resold && l.quantity.map_or(false, |q| q > 0.0)).collect();
    let q: Vec<f64> = priced.iter().map(|l| l.quantity.unwrap_or(0.0)).collect();
    let keep = unit_rows(&q);
    let qty: f64 = keep.iter().map(|i| q[*i]).sum();
    let val: f64 = keep.iter().map(|i| priced[*i].amount).sum();
    if qty > 0.0 && val > 0.0 {
        return UnitCost { rate: val / qty, estimated: false };
    }
    let before: f64 = lines.iter().filter(|l| l.goods && !l.resold_out).map(|l| l.amount).sum();
    if units_on_invoice > 0.0 && before > 0.0 {
        return UnitCost { rate: before / units_on_invoice, estimated: true };
    }
    UnitCost { rate: 0.0, estimated: true }
}

/// The cost that `units` carry off a deal. Reselling every unit still on it takes all its goods cost, so no
/// cent of rounding is left behind; otherwise units x the unit cost, never more than what is there.
pub fn cost_of_units(units: f64, available: f64, rate: f64, goods: f64) -> Result<f64, String> {
    if !(units > 0.0) { return Err("Enter how many units are being resold.".into()); }
    if units > available + 1e-9 {
        return Err(format!("Only {} units are still on this deal to resell.", fmt_units(available)));
    }
    if goods <= 0.005 { return Err("This deal has no goods cost to move with the units.".into()); }
    if (units - available).abs() < 1e-9 { return Ok(r2(goods)); }
    Ok(r2((units * rate).min(goods)))
}

pub fn fmt_units(u: f64) -> String {
    if (u - u.round()).abs() < 1e-9 { format!("{}", u.round() as i64) } else { format!("{:.2}", u) }
}

/// A resold move as recorded on the deal the goods left (`metadata.resold_to`), live ones only.
#[derive(Debug, Clone)]
pub struct ChainMove {
    pub to: String,
    pub at: String,
    pub amount: f64,
    /// Units the move carried; none on a move made before R-757 (it moved an amount).
    pub units: Option<f64>,
    /// The refund this resale added to what is owed the earlier buyer (R-757); none before.
    pub refund: Option<f64>,
    /// The cost line ids the move wrote on this deal and on the other one.
    pub lines: Vec<String>,
    pub other_lines: Vec<String>,
}

/// One deal of a chain, as its shell read it.
#[derive(Debug, Clone)]
pub struct ChainDeal {
    pub id: String,
    pub invoice_number: String,
    pub client_name: String,
    pub stage: String,
    /// Units on the invoice.
    pub units: f64,
    /// Revenue: `gross_revenue` once complete, the invoice total before.
    pub sale: f64,
    /// Refunds that went out (the `refund_status_all` rule).
    pub refunded: f64,
    pub refund_owed: f64,
    /// Cost: `total_cost` once complete, the cost lines before.
    pub cost: f64,
    /// Every cost line on the deal: id and amount.
    pub lines: Vec<(String, f64)>,
    pub moves_to: Vec<ChainMove>,
    /// What Mark complete cancelled of the refund owed (R-757), when the chain is complete.
    pub owed_cancelled: f64,
    pub chain_complete: bool,
}

/// The deals of a chain in order: the one the goods started on first, then each resale after the deal it came
/// from, in the order they were made.
pub fn order_chain(deals: &[ChainDeal]) -> Vec<usize> {
    let incoming = |id: &str| deals.iter().any(|d| d.moves_to.iter().any(|m| m.to == id));
    let mut roots: Vec<usize> = (0..deals.len()).filter(|i| !incoming(&deals[*i].id)).collect();
    if roots.is_empty() && !deals.is_empty() { roots.push(0); }
    let mut out: Vec<usize> = Vec::new();
    fn walk(i: usize, deals: &[ChainDeal], out: &mut Vec<usize>) {
        if out.contains(&i) { return; }
        out.push(i);
        let mut next: Vec<&ChainMove> = deals[i].moves_to.iter().collect();
        next.sort_by(|a, b| a.at.cmp(&b.at));
        for m in next {
            if let Some(j) = deals.iter().position(|d| d.id == m.to) { walk(j, deals, out); }
        }
    }
    for r in roots { walk(r, deals, &mut out); }
    for i in 0..deals.len() { if !out.contains(&i) { out.push(i); } }
    out
}

/// The whole chain added up: each deal, each link, the totals, and the checks that the numbers hold together.
pub fn chain_value(deals: &[ChainDeal]) -> Value {
    let order = order_chain(deals);
    let by_id = |id: &str| deals.iter().find(|d| d.id == id);

    let mut rows: Vec<Value> = Vec::new();
    let mut links: Vec<Value> = Vec::new();
    let (mut t_sale, mut t_refunded, mut t_owed, mut t_cost, mut t_cancel) = (0.0, 0.0, 0.0, 0.0, 0.0);
    let mut units_known = true;
    let mut cost_issues: Vec<Value> = Vec::new();
    let mut kept_total = 0.0;

    for i in &order {
        let d = &deals[*i];
        let parent = deals.iter().find(|p| p.moves_to.iter().any(|m| m.to == d.id));
        let units_in: f64 = parent.map(|p| p.moves_to.iter().filter(|m| m.to == d.id).filter_map(|m| m.units).sum()).unwrap_or(0.0);
        let away: f64 = d.moves_to.iter().filter_map(|m| m.units).sum();
        if d.moves_to.iter().any(|m| m.units.is_none()) { units_known = false; }
        let owed_left = r2((d.refund_owed - d.refunded).max(0.0));
        let refund = r2(d.refunded + owed_left);
        let profit = r2(d.sale - refund - d.cost);
        let kept = d.units - away;
        kept_total += kept;
        t_sale += d.sale; t_refunded += d.refunded; t_owed += owed_left; t_cost += d.cost; t_cancel += d.owed_cancelled;
        rows.push(json!({
            "id": d.id, "invoice_number": d.invoice_number, "client_name": d.client_name, "stage": d.stage,
            "from_id": parent.map(|p| p.id.clone()), "from_invoice": parent.map(|p| p.invoice_number.clone()),
            "units": d.units, "units_in": units_in, "units_away": away, "units_kept": kept,
            "sale": r2(d.sale), "refunded": r2(d.refunded), "owed_left": owed_left, "owed_cancelled": r2(d.owed_cancelled),
            "refund": refund, "cost": r2(d.cost), "profit": profit, "chain_complete": d.chain_complete,
        }));
        let mut moves: Vec<&ChainMove> = d.moves_to.iter().collect();
        moves.sort_by(|a, b| a.at.cmp(&b.at));
        for m in moves {
            let other = by_id(&m.to);
            // The cost is counted once when the move's two halves are both still there: minus the amount on this
            // deal, plus the same amount on the other.
            let sum = |ids: &[String], lines: &[(String, f64)]| -> Option<f64> {
                if ids.is_empty() { return None; }
                let mut s = 0.0;
                for id in ids { s += lines.iter().find(|l| &l.0 == id)?.1; }
                Some(r2(s))
            };
            let here = sum(&m.lines, &d.lines);
            let there = other.and_then(|o| sum(&m.other_lines, &o.lines));
            let ok = matches!((here, there), (Some(a), Some(b)) if (a + m.amount).abs() < 0.01 && (b - m.amount).abs() < 0.01);
            if !ok {
                cost_issues.push(json!({ "from_invoice": d.invoice_number, "to_invoice": other.map(|o| o.invoice_number.clone()) }));
            }
            links.push(json!({
                "from_id": d.id, "to_id": m.to, "from_invoice": d.invoice_number,
                "to_invoice": other.map(|o| o.invoice_number.clone()), "to_client": other.map(|o| o.client_name.clone()),
                "units": m.units, "amount": r2(m.amount), "refund": m.refund, "at": m.at, "cost_ok": ok,
            }));
        }
    }

    let first = order.first().map(|i| &deals[*i]);
    let start_units = first.map(|d| d.units).unwrap_or(0.0);
    let first_moved: f64 = first.map(|d| d.moves_to.iter().map(|m| m.amount).sum()).unwrap_or(0.0);
    let goods_at_start = first.map(|d| r2(d.cost + first_moved)).unwrap_or(0.0);
    let first_alone = first.map(|d| r2(d.sale - goods_at_start)).unwrap_or(0.0);
    let profit = r2(t_sale - (t_refunded + t_owed) - t_cost);
    let profit_sum: f64 = rows.iter().map(|r| r["profit"].as_f64().unwrap_or(0.0)).sum();
    let complete = !deals.is_empty() && deals.iter().all(|d| d.chain_complete);
    let status = if complete { "complete" } else if t_owed > 0.005 { "owed" } else { "ready" };

    json!({
        "status": status,
        "deals": rows,
        "links": links,
        "totals": {
            "sale": r2(t_sale), "refunded": r2(t_refunded), "owed_left": r2(t_owed), "owed_cancelled": r2(t_cancel),
            "refund": r2(t_refunded + t_owed), "cost": r2(t_cost), "profit": profit,
            "goods_at_start": goods_at_start, "first_alone": first_alone, "vs_first_alone": r2(profit - first_alone),
        },
        "checks": {
            "adds_up": (r2(profit_sum) - profit).abs() < 0.01, "profit_sum": r2(profit_sum),
            "units_known": units_known, "units_start": start_units, "units_end": kept_total,
            "units_ok": units_known && (kept_total - start_units).abs() < 1e-6,
            "cost_once": cost_issues.is_empty(), "cost_issues": cost_issues,
        },
    })
}

/// Mark complete (R-757): what each deal's refund owed becomes. What is still owed is cancelled, so the refund
/// counts as what was paid. Returns (deal index, refund owed after, amount cancelled) for the deals that change.
pub fn complete_owed(deals: &[ChainDeal]) -> Vec<(usize, f64, f64)> {
    deals.iter().enumerate().filter_map(|(i, d)| {
        let left = r2(d.refund_owed - d.refunded);
        if left > 0.005 { Some((i, r2(d.refunded.max(0.0)), left)) } else { None }
    }).collect()
}

/// Undoing a resale takes off the refund it added, never below nothing.
pub fn owed_after_undo(owed: f64, refund_added: f64) -> f64 { r2((owed - refund_added).max(0.0)) }

#[cfg(test)]
mod tests {
    use super::*;

    fn goods(amount: f64, q: Option<f64>) -> CostLine { CostLine { amount, quantity: q, goods: true, resold: false, resold_out: false } }

    #[test]
    fn a_charge_row_is_not_a_unit() {
        let rows = vec![InvRow { qty: 1000.0 }, InvRow { qty: 1.0 }];
        assert_eq!(invoice_units(&rows), 1000.0);
        assert_eq!(invoice_units(&[InvRow { qty: 1.0 }]), 1.0);
    }

    #[test]
    fn unit_cost_from_a_priced_line_or_spread_over_the_invoice() {
        // An Inventory line: 1,000 pairs at $4, plus a freight charge of one.
        let l = vec![goods(4000.0, Some(1000.0)), goods(250.0, Some(1.0))];
        assert_eq!(unit_cost(&l, 1000.0), UnitCost { rate: 4.0, estimated: false });
        // No quantity anywhere: the goods over the invoice's units.
        assert_eq!(unit_cost(&[goods(3000.0, None)], 600.0), UnitCost { rate: 5.0, estimated: true });
        // After 600 of 1,000 left, the rate stays what one unit cost, not what is left over the invoice.
        let after = vec![goods(4000.0, None), CostLine { amount: -2400.0, quantity: None, goods: true, resold: true, resold_out: true }];
        assert_eq!(unit_cost(&after, 1000.0).rate, 4.0);
        // A deal whose goods came through a resale: what moved in over the units it sold.
        let resale = vec![CostLine { amount: 2400.0, quantity: None, goods: true, resold: true, resold_out: false }];
        assert_eq!(unit_cost(&resale, 600.0).rate, 4.0);
    }

    #[test]
    fn the_last_units_take_every_cent() {
        assert_eq!(cost_of_units(600.0, 1000.0, 4.0, 4000.0).unwrap(), 2400.0);
        assert_eq!(cost_of_units(3.0, 3.0, 3.333333, 10.0).unwrap(), 10.0);
        assert_eq!(cost_of_units(1.0, 3.0, 3.333333, 10.0).unwrap(), 3.33);
        assert!(cost_of_units(1001.0, 1000.0, 4.0, 4000.0).is_err());
        assert!(cost_of_units(0.0, 1000.0, 4.0, 4000.0).is_err());
    }

    fn deal(id: &str, inv: &str, units: f64, sale: f64, refunded: f64, owed: f64, cost: f64, lines: Vec<(&str, f64)>, moves: Vec<ChainMove>) -> ChainDeal {
        ChainDeal {
            id: id.into(), invoice_number: inv.into(), client_name: format!("Client {inv}"), stage: "invoiced".into(),
            units, sale, refunded, refund_owed: owed, cost,
            lines: lines.into_iter().map(|(a, b)| (a.to_string(), b)).collect(), moves_to: moves,
            owed_cancelled: 0.0, chain_complete: false,
        }
    }
    fn mv(to: &str, at: &str, amount: f64, units: f64, refund: f64, l: &str, ol: &str) -> ChainMove {
        ChainMove { to: to.into(), at: at.into(), amount, units: Some(units), refund: Some(refund), lines: vec![l.into()], other_lines: vec![ol.into()] }
    }

    /// The shoes in the preview Jack approved: 1,000 pairs at $4 sold for $10,000; 600 resold for $4,800 with $6,000
    /// owed back and $4,800 of it paid.
    fn shoes() -> Vec<ChainDeal> {
        vec![
            deal("b", "INV-2117", 600.0, 4800.0, 0.0, 0.0, 2400.0, vec![("p", 2400.0)], vec![]),
            deal("a", "INV-2101", 1000.0, 10000.0, 4800.0, 6000.0, 1600.0, vec![("g", 4000.0), ("m", -2400.0)],
                 vec![mv("b", "2026-12-09T10:00:00Z", 2400.0, 600.0, 6000.0, "m", "p")]),
        ]
    }

    #[test]
    fn the_shoe_chain_adds_up() {
        let v = chain_value(&shoes());
        assert_eq!(v["deals"][0]["invoice_number"], "INV-2101");
        assert_eq!(v["deals"][0]["profit"], 2400.0);
        assert_eq!(v["deals"][0]["owed_left"], 1200.0);
        assert_eq!(v["deals"][1]["profit"], 2400.0);
        assert_eq!(v["totals"]["sale"], 14800.0);
        assert_eq!(v["totals"]["refund"], 6000.0);
        assert_eq!(v["totals"]["cost"], 4000.0);
        assert_eq!(v["totals"]["profit"], 4800.0);
        assert_eq!(v["totals"]["goods_at_start"], 4000.0);
        assert_eq!(v["totals"]["vs_first_alone"], -1200.0);
        assert_eq!(v["status"], "owed");
        assert_eq!(v["checks"]["adds_up"], true);
        assert_eq!(v["checks"]["units_ok"], true);
        assert_eq!(v["checks"]["cost_once"], true);
    }

    #[test]
    fn a_missing_half_or_units_are_flagged() {
        let mut d = shoes();
        d[0].lines.clear();
        d[0].units = 650.0;
        let v = chain_value(&d);
        assert_eq!(v["checks"]["cost_once"], false);
        assert_eq!(v["checks"]["units_ok"], false);
        assert_eq!(v["checks"]["units_end"], 1050.0);
    }

    #[test]
    fn complete_cancels_what_is_still_owed() {
        let d = shoes();
        let plan = complete_owed(&d);
        assert_eq!(plan, vec![(1, 4800.0, 1200.0)]);
        let mut done = d.clone();
        done[1].refund_owed = 4800.0;
        done[1].owed_cancelled = 1200.0;
        for x in done.iter_mut() { x.chain_complete = true; }
        let v = chain_value(&done);
        assert_eq!(v["status"], "complete");
        assert_eq!(v["deals"][0]["profit"], 3600.0);
        assert_eq!(v["totals"]["profit"], 6000.0);
        assert_eq!(v["totals"]["owed_cancelled"], 1200.0);
    }

    #[test]
    fn a_longer_chain_keeps_its_order() {
        let mut d = shoes();
        d[0].moves_to.push(mv("c", "2026-12-10T10:00:00Z", 1400.0, 350.0, 2800.0, "m2", "p2"));
        d[0].lines.push(("m2".into(), -1400.0));
        d[0].cost = 1000.0;
        d.push(deal("c", "INV-2120", 350.0, 2450.0, 0.0, 0.0, 1400.0, vec![("p2", 1400.0)], vec![]));
        let v = chain_value(&d);
        let invs: Vec<&str> = v["deals"].as_array().unwrap().iter().map(|r| r["invoice_number"].as_str().unwrap()).collect();
        assert_eq!(invs, vec!["INV-2101", "INV-2117", "INV-2120"]);
        assert_eq!(v["checks"]["units_ok"], true);
        assert_eq!(v["checks"]["cost_once"], true);
        assert_eq!(v["totals"]["cost"], 4000.0);
    }

    #[test]
    fn undo_takes_the_refund_back_off() {
        assert_eq!(owed_after_undo(6000.0, 6000.0), 0.0);
        assert_eq!(owed_after_undo(1000.0, 6000.0), 0.0);
        assert_eq!(owed_after_undo(8000.0, 6000.0), 2000.0);
    }
}
