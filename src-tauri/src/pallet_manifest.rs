//! R-768: a manifest of the pallets picked on the Warehouse map: how many pallets, how many units, and one row per
//! product and size with a price. No pallet numbers.
//!
//! Byte-identical in BUSINESS APP/src-tauri/src and clienthub-api/src/routes. Its one reach outside itself is its
//! sibling `count_core`, through `super::` (the crate root on the desktop, `routes` on the server). The shells (desktop
//! and server `count_import.rs`) read the rows and call these.
//!
//! Jack, 2026-12-09: "select a few pallets and export it as a manifest of the contents. the manfiestr doesnt need to
//! say the pallet # or anyhting. just state how many total pallets and total qty and line by line break down."
//!
//! - `manifest` puts a received load's boxes together the way Warehouse > Stock does (`count_core::stock`), so a row
//!   reads the same as there, and a delivery's (no buy) boxes by style and size. Each row carries its Inventory price a
//!   unit and its landed cost a unit (the load and its shipping in over the units counted on it, R-717), averaged by
//!   units over the loads that have one, for the price choice on the screen.
//! - `xlsx` writes the sheet from the rows as priced on the screen: totals at the top, Total a formula per line.

use super::count_core::{self as core, StockBox, StockLot};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// One box line of a delivery with no buy: named from its order line, by size. `rank` is the size's place in the
/// line's size scale, so sizes list in order.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct LineBox {
    pub load_id: String,
    pub name: String,
    pub size: String,
    pub rank: usize,
    pub sku: String,
    pub qty: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Row {
    /// Names the row within one read, so a price typed on the screen stays on its row.
    pub key: String,
    pub product: String,
    /// Size, or size and colour; "" when the product has none.
    pub variant: String,
    pub sku: String,
    pub qty: i64,
    /// Its price a unit in Inventory; None when it is not in Inventory or has no price.
    pub listing: Option<f64>,
    /// Its landed cost a unit; None when none of its loads has a cost yet.
    pub cost: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Manifest {
    pub pallets: usize,
    pub units: i64,
    pub rows: Vec<Row>,
}

/// A row as it goes on the sheet, priced on the screen.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Line {
    pub product: String,
    #[serde(default)]
    pub variant: String,
    #[serde(default)]
    pub sku: String,
    pub qty: i64,
    #[serde(default)]
    pub price: Option<f64>,
}

fn add_sku(to: &mut String, sku: &str) {
    if !sku.is_empty() && !to.split(", ").any(|s| s == sku) {
        if !to.is_empty() {
            to.push_str(", ");
        }
        to.push_str(sku);
    }
}

/// The picked pallets' rows. `costs` is each load's landed cost a unit, by load id.
pub fn manifest(pallets: usize, boxes: &[StockBox], lots: &[StockLot], deliveries: &[LineBox], costs: &BTreeMap<String, f64>) -> Manifest {
    let cost_of = |parts: &[(String, i64)]| -> Option<f64> {
        let (mut units, mut sum) = (0i64, 0.0);
        for (load, qty) in parts {
            if let Some(c) = costs.get(load).filter(|c| c.is_finite() && **c > 0.0) {
                units += qty;
                sum += *qty as f64 * c;
            }
        }
        (units > 0).then(|| sum / units as f64)
    };
    let mut rows = Vec::new();
    for p in core::stock(boxes, lots, vec![]).products {
        for v in p.variants {
            let parts: Vec<(String, i64)> = v.places.iter().map(|x| (x.load_id.clone(), x.qty)).collect();
            rows.push(Row {
                key: format!("s|{}|{}|{}", p.lot_id, p.name, v.label),
                product: p.name.clone(),
                variant: v.label,
                sku: v.sku,
                qty: v.qty,
                listing: (v.unit_price > 0.0).then_some(v.unit_price),
                cost: cost_of(&parts),
            });
        }
    }
    let mut shoe: Vec<(Row, usize, Vec<(String, i64)>)> = Vec::new();
    for b in deliveries.iter().filter(|b| b.qty > 0) {
        let key = format!("d|{}|{}", b.name, b.size);
        let i = match shoe.iter().position(|x| x.0.key == key) {
            Some(i) => i,
            None => {
                shoe.push((Row { key, product: b.name.clone(), variant: b.size.clone(), ..Default::default() }, b.rank, Vec::new()));
                shoe.len() - 1
            }
        };
        let (r, _, parts) = &mut shoe[i];
        r.qty += b.qty;
        add_sku(&mut r.sku, &b.sku);
        parts.push((b.load_id.clone(), b.qty));
    }
    shoe.sort_by(|a, b| a.0.product.to_lowercase().cmp(&b.0.product.to_lowercase()).then(a.1.cmp(&b.1)));
    for (mut r, _, parts) in shoe {
        r.cost = cost_of(&parts);
        rows.push(r);
    }
    // By product; a product's sizes keep their order (the sort is stable).
    rows.sort_by(|a, b| a.product.to_lowercase().cmp(&b.product.to_lowercase()));
    Manifest { pallets, units: rows.iter().map(|r| r.qty).sum(), rows }
}

fn letter(col: u16) -> char {
    (b'A' + col as u8) as char
}

/// The .xlsx: Pallets, Total qty and Total value at the top (sums of the lines, so a price changed in Excel carries),
/// then Product, Variant and SKU (each only when a line has one), Qty, Price and Total (Qty x Price). A line with no
/// price leaves Price and Total blank and adds nothing to Total value.
pub fn xlsx(pallets: usize, lines: &[Line]) -> Result<Vec<u8>, String> {
    use rust_xlsxwriter::{Format, Formula, Workbook, XlsxError};
    let e = |x: XlsxError| format!("Could not write the manifest: {x}");
    let mut wb = Workbook::new();
    let ws = wb.add_worksheet();
    ws.set_name("Manifest").map_err(e)?;
    let bold = Format::new().set_bold();
    let count = Format::new().set_num_format("#,##0");
    let money = Format::new().set_num_format("$#,##0.00");
    let has_variant = lines.iter().any(|l| !l.variant.trim().is_empty());
    let has_sku = lines.iter().any(|l| !l.sku.trim().is_empty());
    let mut heads: Vec<(&str, f64)> = vec![("Product", 12.0)];
    if has_variant {
        heads.push(("Variant", 10.0));
    }
    if has_sku {
        heads.push(("SKU", 10.0));
    }
    heads.extend([("Qty", 9.0), ("Price", 12.0), ("Total", 14.0)]);
    let (qc, pc, tc) = (heads.len() as u16 - 3, heads.len() as u16 - 2, heads.len() as u16 - 1);
    let widest = |f: &dyn Fn(&Line) -> &str, min: f64| lines.iter().map(|l| f(l).chars().count() as f64 + 2.0).fold(min, f64::max).min(60.0);
    heads[0].1 = widest(&|l| &l.product, 12.0);
    let mut c = 1;
    if has_variant {
        heads[c].1 = widest(&|l| &l.variant, 10.0);
        c += 1;
    }
    if has_sku {
        heads[c].1 = widest(&|l| &l.sku, 10.0);
    }

    let units: i64 = lines.iter().map(|l| l.qty).sum();
    let value: f64 = lines.iter().filter_map(|l| l.price.map(|p| l.qty as f64 * p)).sum();
    let head: u32 = 4;
    let (first, last) = (head + 2, head + 1 + lines.len() as u32); // 1-based rows of the first and last line
    ws.write_string_with_format(0, 0, "Pallets", &bold).map_err(e)?;
    ws.write_number_with_format(0, 1, pallets as f64, &count).map_err(e)?;
    ws.write_string_with_format(1, 0, "Total qty", &bold).map_err(e)?;
    ws.write_string_with_format(2, 0, "Total value", &bold).map_err(e)?;
    if lines.is_empty() {
        ws.write_number_with_format(1, 1, 0.0, &count).map_err(e)?;
        ws.write_number_with_format(2, 1, 0.0, &money).map_err(e)?;
    } else {
        let q = letter(qc);
        let t = letter(tc);
        ws.write_formula_with_format(1, 1, Formula::new(format!("=SUM({q}{first}:{q}{last})")).set_result(units.to_string()), &count).map_err(e)?;
        ws.write_formula_with_format(2, 1, Formula::new(format!("=SUM({t}{first}:{t}{last})")).set_result(format!("{value:.2}")), &money).map_err(e)?;
    }
    for (k, (name, width)) in heads.iter().enumerate() {
        ws.write_string_with_format(head, k as u16, *name, &bold).map_err(e)?;
        ws.set_column_width(k as u16, *width).map_err(e)?;
    }
    for (i, l) in lines.iter().enumerate() {
        let r = head + 1 + i as u32;
        let mut c = 0u16;
        ws.write_string(r, c, &l.product).map_err(e)?;
        if has_variant {
            c += 1;
            ws.write_string(r, c, &l.variant).map_err(e)?;
        }
        if has_sku {
            c += 1;
            ws.write_string(r, c, &l.sku).map_err(e)?;
        }
        ws.write_number_with_format(r, qc, l.qty as f64, &count).map_err(e)?;
        // A line with no price stays blank in both cells: a formula there would read $0.00 in a viewer that does not
        // recalculate.
        if let Some(price) = l.price {
            let (q, p, n) = (letter(qc), letter(pc), r + 1);
            ws.write_number_with_format(r, pc, price, &money).map_err(e)?;
            let total = format!("{:.2}", l.qty as f64 * price);
            ws.write_formula_with_format(r, tc, Formula::new(format!("={q}{n}*{p}{n}")).set_result(total), &money).map_err(e)?;
        }
    }
    ws.set_freeze_panes(head + 1, 0).map_err(e)?;
    wb.save_to_buffer().map_err(e)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stock_box(load: &str, line: &str, what: &str, pallet: i64, qty: i64, sku: &str) -> StockBox {
        StockBox { load_id: load.into(), load_name: load.into(), line_id: line.into(), what: what.into(), pallet, qty, sku: sku.into(), ..Default::default() }
    }

    #[test]
    fn one_row_per_product_and_size_with_no_pallet_in_it() {
        let boxes = vec![
            stock_box("L1", "a", "King Mint MP", 1, 2, "MP-K"),
            stock_box("L1", "a", "King Mint MP", 2, 4, "MP-K"),
            stock_box("L1", "b", "Queen Mint MP", 2, 3, ""),
            stock_box("L2", "a", "King Mint MP", 1, 4, ""),
            stock_box("L2", "c", "Sleep Mask", 1, 10, ""),
        ];
        let shoes = vec![
            LineBox { load_id: "L3".into(), name: "Acme Runner Black".into(), size: "10".into(), rank: 2, sku: "AR-10".into(), qty: 4 },
            LineBox { load_id: "L3".into(), name: "Acme Runner Black".into(), size: "9".into(), rank: 1, sku: String::new(), qty: 6 },
        ];
        // L1 cost $3.00 a unit, L2 $4.00, L3 none yet.
        let costs = BTreeMap::from([("L1".to_string(), 3.0), ("L2".to_string(), 4.0)]);
        let m = manifest(4, &boxes, &[], &shoes, &costs);
        assert_eq!((m.pallets, m.units), (4, 33));
        let got: Vec<(&str, &str, i64)> = m.rows.iter().map(|r| (r.product.as_str(), r.variant.as_str(), r.qty)).collect();
        assert_eq!(got, vec![("Acme Runner Black", "9", 6), ("Acme Runner Black", "10", 4), ("MP", "King / Mint", 10), ("MP", "Queen / Mint", 3), ("Sleep Mask", "", 10)]);
        // King: 6 units at $3 and 4 at $4 average $3.40 a unit.
        assert!((m.rows[2].cost.unwrap() - 3.4).abs() < 1e-9);
        assert_eq!(m.rows[2].sku, "MP-K");
        assert_eq!(m.rows[0].cost, None, "a load with no cost leaves it blank");
        assert_eq!(m.rows[1].sku, "AR-10");
        assert!(m.rows.iter().all(|r| r.listing.is_none()), "nothing is in Inventory");
        let keys: std::collections::BTreeSet<&str> = m.rows.iter().map(|r| r.key.as_str()).collect();
        assert_eq!(keys.len(), m.rows.len());
    }

    #[test]
    fn the_sheet_opens_with_its_totals_and_lines() {
        let lines = vec![
            Line { product: "MP".into(), variant: "King / Mint".into(), sku: String::new(), qty: 10, price: Some(6.0) },
            Line { product: "Sleep Mask".into(), variant: String::new(), sku: String::new(), qty: 3, price: None },
        ];
        let bytes = xlsx(2, &lines).unwrap();
        use calamine::{Data, Reader};
        let mut wb: calamine::Xlsx<_> = calamine::open_workbook_from_rs(std::io::Cursor::new(bytes)).unwrap();
        let cells = wb.worksheet_range("Manifest").unwrap();
        let at = |r: u32, c: u32| cells.get_value((r, c)).cloned().unwrap_or(Data::Empty).to_string();
        assert_eq!((at(0, 0), at(0, 1)), ("Pallets".to_string(), "2".to_string()));
        assert_eq!((at(1, 0), at(1, 1)), ("Total qty".to_string(), "13".to_string()));
        assert_eq!((at(2, 0), at(2, 1)), ("Total value".to_string(), "60".to_string()));
        // No SKU on any line: that column is left out, so Qty is C, Price D, Total E.
        assert_eq!((0..5).map(|c| at(4, c)).collect::<Vec<_>>(), vec!["Product", "Variant", "Qty", "Price", "Total"]);
        assert_eq!((0..5).map(|c| at(5, c)).collect::<Vec<_>>(), vec!["MP", "King / Mint", "10", "6", "60"]);
        assert_eq!((0..5).map(|c| at(6, c)).collect::<Vec<_>>(), vec!["Sleep Mask", "", "3", "", ""]);
        let f = wb.worksheet_formula("Manifest").unwrap();
        assert_eq!(f.get_value((1, 1)).cloned().unwrap_or_default(), "SUM(C6:C7)");
        assert_eq!(f.get_value((2, 1)).cloned().unwrap_or_default(), "SUM(E6:E7)");
        assert_eq!(f.get_value((5, 4)).cloned().unwrap_or_default(), "C6*D6");
        assert!(xlsx(0, &[]).is_ok());
    }
}
