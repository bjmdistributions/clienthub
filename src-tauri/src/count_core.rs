//! R-714: a pallet count typed on a sheet, read into a load's boxes, and the same product put together with its
//! sizes and colours for Inventory.
//!
//! Byte-identical in BUSINESS APP/src-tauri/src and clienthub-api/src/routes. It has no `use crate::`; the shells
//! (desktop `count_import.rs`, server `count_import.rs`) read and write the rows and call these.
//!
//! Jack, 2026-12-03: "make sure there is a way to put all the different variants of skus and easily into the
//! inventory ... some are the same. but i want to be able to send to store front and it will show the images i have
//! dropped in there. also to have a view of a break down of all warehouse inventory. i need it to be smart".
//!
//! - `read_count` reads three layouts: the R-713 template (a block per pallet: a row naming the pallet and its boxes,
//!   then How many and What it is), his own older sheet (a row per pallet, each box one cell like "2 King Mint MP"),
//!   and a plain list (a column for the pallet, how many, and what it is).
//! - `plan_boxes` matches each item to a line of the load by what it is (case and spaces ignored), so an item on the
//!   order lands on its order line; anything else gets a line of its own, id from its name, so a second import of the
//!   same sheet lands on the same lines and boxes.
//! - `split_item` takes the sizes and colours it knows out of a name ("QUEEN White MP" is MP, Queen, White). Nothing
//!   is guessed beyond the word lists here; the review screen joins and renames.
//! - `group` puts the same product together, `lot_details_after` adds one load's count to an Inventory product, and
//!   takes back what that load added last time, so bringing a load in again never counts it twice.
//! - `stock` is the Warehouse > Stock view: every counted product, by variant, with where it stands.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

/// The option names a product made from a count can have, in this order.
pub const SIZE: &str = "Size";
pub const COLOR: &str = "Color";
pub const KIND: &str = "Kind";
/// A variant's value for an option its item did not name.
pub const OTHER: &str = "Other";
/// The `source` of a line that a count added to a load (it was not on the order).
pub const COUNT_SOURCE: &str = "From the count";
pub const MAX_PALLET: i64 = 999;
pub const MAX_BOX: i64 = 999;
pub const MAX_QTY: i64 = 10_000;
/// More warnings than this are summed up in one line.
const MAX_WARNINGS: usize = 40;

/// One box as the sheet has it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct CountBox {
    pub pallet: i64,
    pub number: i64,
    pub qty: i64,
    pub what: String,
    /// R-716: the part of the sheet the pallet is in, from 1. A pallet number met again further down, after other
    /// pallets, starts the next part: two loads counted on one sheet, each from Pallet 1. A list is one part.
    #[serde(default)]
    pub part: i64,
}

/// What a sheet holds, before anything is saved.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct CountRead {
    pub layout: String,
    pub boxes: Vec<CountBox>,
    pub pallets: Vec<PalletSum>,
    pub units: i64,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct PalletSum {
    #[serde(default)]
    pub part: i64,
    pub pallet: i64,
    pub boxes: i64,
    pub units: i64,
    /// What is on it, most first: "King Mint MP 26".
    pub items: Vec<String>,
}

fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// What an item is, folded: case and spaces ignored.
pub fn fold(s: &str) -> String {
    one_line(s).to_lowercase()
}

fn fnv(key: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in key.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// The id of a line a count adds, from what it is, so every device and every import picks the same one.
pub fn count_line_id(what: &str) -> String {
    format!("n{:016x}", fnv(&fold(what)))
}

fn cell(rows: &[Vec<String>], r: usize, c: usize) -> String {
    rows.get(r).and_then(|row| row.get(c)).map(|s| one_line(s)).unwrap_or_default()
}

/// "Pallet 3", "pallet #3", "PALLET 3:" -> 3.
fn numbered(s: &str, word: &str) -> Option<i64> {
    let t = s.trim().to_lowercase();
    let rest = t.strip_prefix(word)?;
    let rest = rest.trim_start_matches([' ', '#', '.', ':']).trim_start_matches("no").trim_start_matches([' ', '#', '.', ':']);
    let rest = rest.trim_end_matches([':', '.', ' ']);
    if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_digit()) || rest.len() > 4 {
        return None;
    }
    rest.parse().ok()
}

fn pallet_no(s: &str) -> Option<i64> {
    numbered(s, "pallet").filter(|n| (1..=MAX_PALLET).contains(n))
}

fn box_no(s: &str) -> Option<i64> {
    numbered(s, "box").filter(|n| (1..=MAX_BOX).contains(n))
}

/// A whole number as a sheet writes it: "12", "1,200", "12.0".
fn whole(s: &str) -> Option<i64> {
    let t: String = s.trim().chars().filter(|c| *c != ',').collect();
    if t.is_empty() {
        return None;
    }
    if let Ok(n) = t.parse::<i64>() {
        return Some(n);
    }
    let f: f64 = t.parse().ok()?;
    if f.is_finite() && f.fract() == 0.0 && f.abs() < 1e12 {
        Some(f as i64)
    } else {
        None
    }
}

/// Words that only say "pieces" after the number: "100 pc pet brush" is 100 of "pet brush".
const COUNT_WORDS: &[&str] = &["pc", "pcs", "piece", "pieces", "ct", "count", "x", "units", "unit", "ea", "each", "qty"];

/// "2 King Mint MP" -> (2, "King Mint MP"). A cell with no number in front reads as None.
pub fn split_cell(s: &str) -> Option<(i64, String)> {
    let s = one_line(s);
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit() || *c == ',').collect();
    if digits.is_empty() {
        return None;
    }
    // The number stands on its own ("2 King"), or as "2x King"; "2XL Shirt" is a size, not a count.
    let after = &s[digits.len()..];
    let rest = if after.starts_with(' ') {
        after.trim_start()
    } else if let Some(r) = after.strip_prefix(['x', 'X']).filter(|r| r.starts_with(' ')) {
        r.trim_start()
    } else {
        return None;
    };
    let rest = rest.strip_prefix("x ").or_else(|| rest.strip_prefix("X ")).unwrap_or(rest).trim_start();
    if rest.is_empty() {
        return None;
    }
    let qty = whole(&digits)?;
    let mut words: Vec<&str> = rest.split(' ').collect();
    if words.len() > 1 && COUNT_WORDS.contains(&words[0].trim_end_matches('.').to_lowercase().as_str()) {
        words.remove(0);
    }
    Some((qty, words.join(" ")))
}

fn is_label(s: &str, words: &[&str]) -> bool {
    let t = fold(s).trim_end_matches(':').to_string();
    words.contains(&t.as_str())
}

/// "Pallet 3", or "Pallet 3 in part 2 of the sheet" past the first part (R-716).
pub fn pallet_name(part: i64, pallet: i64) -> String {
    if part > 1 {
        format!("Pallet {pallet} in part {part} of the sheet")
    } else {
        format!("Pallet {pallet}")
    }
}

/// Read a pallet count. Rows are the sheet's cells as text.
pub fn read_count(rows: &[Vec<String>]) -> CountRead {
    let mut out = CountRead::default();
    let mut warn: Vec<String> = Vec::new();
    let mut boxes: Vec<CountBox> = Vec::new();
    if let Some(list) = read_list(rows, &mut warn) {
        out.layout = "list".into();
        boxes = list;
    } else {
        let mut template = false;
        let mut r = 0;
        // R-716: the part of the sheet, the pallets met in it, and the last pallet met.
        let (mut part, mut seen, mut last) = (1, Vec::<i64>::new(), 0);
        while r < rows.len() {
            let Some((lc, pallet)) = (0..3).find_map(|c| pallet_no(&cell(rows, r, c)).map(|p| (c, p))) else {
                r += 1;
                continue;
            };
            if pallet != last && seen.contains(&pallet) {
                part += 1;
                seen.clear();
            }
            if !seen.contains(&pallet) {
                seen.push(pallet);
            }
            last = pallet;
            let name = pallet_name(part, pallet);
            let label_at = |row: usize, words: &[&str]| (0..3).any(|c| is_label(&cell(rows, row, c), words));
            if label_at(r + 1, &["how many", "qty", "quantity"]) && label_at(r + 2, &["what it is", "item", "what", "description"]) {
                template = true;
                let width = rows.get(r).map(|x| x.len()).unwrap_or(0);
                for c in 0..width {
                    let Some(n) = box_no(&cell(rows, r, c)) else { continue };
                    let q = cell(rows, r + 1, c);
                    let what = cell(rows, r + 2, c);
                    if q.is_empty() && what.is_empty() {
                        continue;
                    }
                    if what.is_empty() {
                        warn.push(format!("{name}, box {n} says how many but not what it is, so it was left out."));
                        continue;
                    }
                    match whole(&q) {
                        Some(qty) if qty > 0 => boxes.push(CountBox { pallet, number: n, qty, what, part }),
                        Some(_) => {}
                        None if q.is_empty() => warn.push(format!("{name}, box {n} says what it is but not how many, so it was left out.")),
                        None => warn.push(format!("{name}, box {n}: \"{q}\" is not a number of items, so the box was left out.")),
                    }
                }
                r += 3;
                continue;
            }
            let width = rows.get(r).map(|x| x.len()).unwrap_or(0);
            for c in (lc + 1)..width {
                let v = cell(rows, r, c);
                if v.is_empty() {
                    continue;
                }
                let n = (c - lc) as i64;
                if n > MAX_BOX {
                    break;
                }
                match split_cell(&v) {
                    Some((qty, what)) if qty > 0 => boxes.push(CountBox { pallet, number: n, qty, what, part }),
                    Some(_) => {}
                    None => warn.push(format!("{name}, box {n} reads \"{v}\" with no number in front, so it was left out.")),
                }
            }
            r += 1;
        }
        out.layout = if template { "template".into() } else { "one cell".into() };
    }
    // The same box twice: the later one counts.
    let mut seen: BTreeMap<(i64, i64, i64), usize> = BTreeMap::new();
    let mut kept: Vec<CountBox> = Vec::new();
    for b in boxes {
        let b = CountBox { qty: b.qty.min(MAX_QTY), what: one_line(&b.what), part: b.part.max(1), ..b };
        match seen.get(&(b.part, b.pallet, b.number)) {
            Some(&i) => {
                warn.push(format!("{}, box {} is in the sheet twice; the second one was used.", pallet_name(b.part, b.pallet), b.number));
                kept[i] = b;
            }
            None => {
                seen.insert((b.part, b.pallet, b.number), kept.len());
                kept.push(b);
            }
        }
    }
    kept.sort_by_key(|b| (b.part, b.pallet, b.number));
    out.units = kept.iter().map(|b| b.qty).sum();
    let mut sums: BTreeMap<(i64, i64), PalletSum> = BTreeMap::new();
    for b in &kept {
        let s = sums.entry((b.part, b.pallet)).or_insert_with(|| PalletSum { part: b.part, pallet: b.pallet, ..Default::default() });
        s.boxes += 1;
        s.units += b.qty;
    }
    for s in sums.values_mut() {
        let mut by: Vec<(String, i64)> = Vec::new();
        for b in kept.iter().filter(|b| b.part == s.part && b.pallet == s.pallet) {
            match by.iter_mut().find(|x| fold(&x.0) == fold(&b.what)) {
                Some(x) => x.1 += b.qty,
                None => by.push((b.what.clone(), b.qty)),
            }
        }
        by.sort_by(|a, b| b.1.cmp(&a.1));
        s.items = by.into_iter().map(|(w, q)| format!("{w} {q}")).collect();
    }
    out.pallets = sums.into_values().collect();
    out.boxes = kept;
    if warn.len() > MAX_WARNINGS {
        let more = warn.len() - MAX_WARNINGS;
        warn.truncate(MAX_WARNINGS);
        warn.push(format!("And {more} more like these."));
    }
    out.warnings = warn;
    out
}

/// A list with a heading row: Pallet, Box (optional), How many, What it is (Size and Color columns join the name).
fn read_list(rows: &[Vec<String>], warn: &mut Vec<String>) -> Option<Vec<CountBox>> {
    let find = |row: &[String], words: &[&str]| row.iter().position(|c| is_label(c, words));
    for (h, head) in rows.iter().enumerate().take(20) {
        let Some(pc) = find(head, &["pallet", "pallet #", "pallet number", "pallet no"]) else { continue };
        let Some(qc) = find(head, &["how many", "qty", "quantity", "count", "units", "pcs"]) else { continue };
        let Some(wc) = find(head, &["what it is", "item", "description", "name", "product", "what"]) else { continue };
        let bc = find(head, &["box", "box #", "box number", "box no", "carton"]);
        let extra: Vec<usize> = ["style", "size", "color", "colour"].iter().filter_map(|w| find(head, &[*w])).collect();
        let mut out = Vec::new();
        let mut next: BTreeMap<i64, i64> = BTreeMap::new();
        for (i, row) in rows.iter().enumerate().skip(h + 1) {
            let get = |c: usize| row.get(c).map(|s| one_line(s)).unwrap_or_default();
            let (p, q, w) = (get(pc), get(qc), get(wc));
            if p.is_empty() && q.is_empty() && w.is_empty() {
                continue;
            }
            let line = i + 1;
            let Some(pallet) = whole(&p).filter(|n| (1..=MAX_PALLET).contains(n)).or_else(|| pallet_no(&p)) else {
                warn.push(format!("Row {line}: \"{p}\" is not a pallet number, so the row was left out."));
                continue;
            };
            let Some(qty) = whole(&q) else {
                warn.push(format!("Row {line}: \"{q}\" is not a number of items, so the row was left out."));
                continue;
            };
            let mut what = w;
            for c in &extra {
                let v = get(*c);
                if !v.is_empty() && !fold(&what).split(' ').any(|x| x == fold(&v)) {
                    what = format!("{what} {v}");
                }
            }
            let what = one_line(&what);
            if what.is_empty() {
                warn.push(format!("Row {line} says how many but not what it is, so it was left out."));
                continue;
            }
            if qty <= 0 {
                continue;
            }
            let number = match bc.map(get).as_deref().and_then(|b| whole(b).or_else(|| box_no(b))) {
                Some(n) if (1..=MAX_BOX).contains(&n) => n,
                _ => {
                    let n = next.entry(pallet).or_insert(0);
                    *n += 1;
                    *n
                }
            };
            next.insert(pallet, (*next.get(&pallet).unwrap_or(&0)).max(number));
            out.push(CountBox { pallet, number, qty, what, part: 1 });
        }
        return Some(out);
    }
    None
}

/// R-716: where one pallet of the sheet goes: a load, and the pallet of that load it fills. No load leaves it out.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Allot {
    #[serde(default)]
    pub part: i64,
    pub pallet: i64,
    #[serde(default)]
    pub load_id: String,
    #[serde(default)]
    pub to: i64,
}

/// R-716: the sheet's boxes by the load each goes on, each on the pallet chosen for its pallet, the loads in the order
/// first chosen. With no choices every box goes on `here`, on the pallet the sheet numbers; with choices, a pallet with
/// none is left out. Err is the load and pallet two of the sheet's pallets were both put on.
pub fn allot(boxes: &[CountBox], allots: Option<&[Allot]>, here: &str) -> Result<Vec<(String, Vec<CountBox>)>, (String, i64)> {
    let mut out: Vec<(String, Vec<CountBox>)> = Vec::new();
    let mut from: BTreeMap<(String, i64), (i64, i64)> = BTreeMap::new();
    for b in boxes {
        let (load, to) = match allots {
            None => (here.to_string(), b.pallet),
            Some(a) => match a.iter().find(|a| a.part.max(1) == b.part.max(1) && a.pallet == b.pallet) {
                Some(a) if !a.load_id.is_empty() => (a.load_id.clone(), if (1..=MAX_PALLET).contains(&a.to) { a.to } else { b.pallet }),
                _ => continue,
            },
        };
        let sheet = (b.part.max(1), b.pallet);
        match from.get(&(load.clone(), to)) {
            Some(s) if *s != sheet => return Err((load, to)),
            Some(_) => {}
            None => {
                from.insert((load.clone(), to), sheet);
            }
        }
        let b = CountBox { pallet: to, ..b.clone() };
        match out.iter_mut().find(|x| x.0 == load) {
            Some(x) => x.1.push(b),
            None => out.push((load, vec![b])),
        }
    }
    Ok(out)
}

/// R-716: a pallet of a load, as choosing where a sheet's pallet goes needs it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct TargetPallet {
    pub number: i64,
    /// Its name on the map ("A3"), or "".
    #[serde(default)]
    pub location: String,
    /// It stands on the map.
    #[serde(default)]
    pub on_map: bool,
    /// Boxes on it now.
    #[serde(default)]
    pub boxes: i64,
}

/// R-716: a load a sheet's pallet can go on, with its pallets.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Target {
    pub id: String,
    pub name: String,
    pub pallets: Vec<TargetPallet>,
}

/// R-716: every pallet of the sheet with the load and the pallet it goes on. A pallet given a load but no pallet (`to`
/// 0) is given one, never one another of the sheet's pallets goes on there: the pallet with the sheet's number when it
/// stands on the map, else the load's first empty pallet on the map, else the sheet's number, else the next number
/// free. With no choices at all, the first part of the sheet goes on `here` and the other parts wait for a load.
pub fn fill_allot(pallets: &[PalletSum], allots: Option<&[Allot]>, here: &str, targets: &[Target]) -> Vec<Allot> {
    let mut out: Vec<Allot> = pallets
        .iter()
        .map(|s| {
            let part = s.part.max(1);
            let (load_id, to) = match allots {
                None => (if part == 1 { here.to_string() } else { String::new() }, 0),
                Some(a) => match a.iter().find(|a| a.part.max(1) == part && a.pallet == s.pallet) {
                    Some(a) if !a.load_id.is_empty() => (a.load_id.clone(), if (1..=MAX_PALLET).contains(&a.to) { a.to } else { 0 }),
                    _ => (String::new(), 0),
                },
            };
            Allot { part, pallet: s.pallet, load_id, to }
        })
        .collect();
    for i in 0..out.len() {
        if out[i].load_id.is_empty() || out[i].to > 0 {
            continue;
        }
        let load = out[i].load_id.clone();
        let taken: Vec<i64> = out.iter().filter(|a| a.load_id == load && a.to > 0).map(|a| a.to).collect();
        let free = |x: i64| !taken.contains(&x);
        let ps: &[TargetPallet] = targets.iter().find(|t| t.id == load).map(|t| t.pallets.as_slice()).unwrap_or(&[]);
        let n = out[i].pallet;
        let to = ps
            .iter()
            .find(|p| p.number == n && p.on_map && free(n))
            .map(|p| p.number)
            .or_else(|| ps.iter().filter(|p| p.on_map && p.boxes == 0 && free(p.number)).map(|p| p.number).min())
            .or_else(|| Some(n).filter(|x| free(*x)))
            .unwrap_or_else(|| ps.iter().map(|p| p.number).chain(taken.iter().copied()).max().unwrap_or(0) + 1);
        out[i].to = to.min(MAX_PALLET);
    }
    out
}

/// R-716: the pallet a sheet's pallet was put on before, now that it goes on pallet `to`: one off the map, not `to`,
/// whose boxes are exactly the ones it brings (box number, line, how many) and nothing else. `on` is every box on the
/// load as (pallet, box number, line, how many), a box holding more than one line as line "".
pub fn put_before(bring: &[PlannedBox], on: &[(i64, i64, String, i64)], off_map: &[i64], to: i64) -> Option<i64> {
    let mut want: Vec<(i64, String, i64)> = bring.iter().map(|b| (b.number, b.line_id.clone(), b.qty)).collect();
    want.sort();
    if want.is_empty() {
        return None;
    }
    off_map.iter().copied().filter(|p| *p != to).find(|p| {
        let mut have: Vec<(i64, String, i64)> = on.iter().filter(|x| x.0 == *p).map(|x| (x.1, x.2.clone(), x.3)).collect();
        have.sort();
        have == want
    })
}

// ---------------------------------------------------------------------------------------------------------------
// Boxes

/// A line of the load: its id and what it is.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct LineRef {
    pub id: String,
    pub what: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct PlannedBox {
    pub pallet: i64,
    pub number: i64,
    pub line_id: String,
    pub qty: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct BoxPlan {
    /// Lines to add to the load: (id, what it is).
    pub new_lines: Vec<LineRef>,
    pub boxes: Vec<PlannedBox>,
}

/// Which line each box's item is, and the lines to add. An item matches a line of the same name, whatever its case
/// and spacing; an item with none gets a line of its own.
pub fn plan_boxes(boxes: &[CountBox], lines: &[LineRef]) -> BoxPlan {
    let mut out = BoxPlan::default();
    for b in boxes {
        let key = fold(&b.what);
        let id = match lines.iter().chain(out.new_lines.iter()).find(|l| fold(&l.what) == key) {
            Some(l) => l.id.clone(),
            None => {
                let id = count_line_id(&b.what);
                out.new_lines.push(LineRef { id: id.clone(), what: one_line(&b.what) });
                id
            }
        };
        out.boxes.push(PlannedBox { pallet: b.pallet, number: b.number, line_id: id, qty: b.qty });
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------
// R-751: what a sheet does to the count already on the load

/// Only the boxes the sheet names take the sheet's count; the rest stay. What a sheet did before the choice existed.
pub const ADJUST: &str = "adjust";
/// The sheet becomes the count: what was counted before and the sheet does not name comes off the load.
pub const REPLACE: &str = "replace";
/// The sheet is more stock: its boxes go on after the boxes already there.
pub const ADD: &str = "add";

/// The choice as sent. Missing or unknown is ADJUST, so a client that sends none does what it always did.
pub fn clean_mode(s: Option<&str>) -> &'static str {
    match s.map(str::trim) {
        Some(REPLACE) => REPLACE,
        Some(ADD) => ADD,
        _ => ADJUST,
    }
}

/// A box or a loose row on the load, as the choice needs it. `held`: an invoice took units from it.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct OnLoad {
    pub pallet: i64,
    pub number: i64,
    pub loose: bool,
    pub held: bool,
    /// (line, how many).
    pub contents: Vec<(String, i64)>,
}

/// ADD: each box of the sheet takes the next number free on its pallet, in the sheet's order, so no box already there
/// is written over.
pub fn number_after(boxes: &mut [PlannedBox], on: &[OnLoad]) {
    let mut last: BTreeMap<i64, i64> = BTreeMap::new();
    for o in on.iter().filter(|o| !o.loose) {
        let e = last.entry(o.pallet).or_insert(0);
        *e = (*e).max(o.number);
    }
    for b in boxes.iter_mut() {
        let e = last.entry(b.pallet).or_insert(0);
        *e += 1;
        b.number = *e;
    }
}

/// REPLACE: the rows of `on` (by index) that come off the load: every one holding something that the sheet does not
/// name. A row an invoice took from stays, so what was sold stays sold. No other choice takes anything off.
pub fn left_out(mode: &str, boxes: &[PlannedBox], on: &[OnLoad]) -> Vec<usize> {
    if mode != REPLACE {
        return Vec::new();
    }
    on.iter()
        .enumerate()
        .filter(|(_, o)| !o.held && !o.contents.is_empty() && (o.loose || !boxes.iter().any(|b| b.pallet == o.pallet && b.number == o.number)))
        .map(|(i, _)| i)
        .collect()
}

/// One line's units: counted before, on the sheet, and after the sheet is saved.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct LineCount {
    pub line_id: String,
    pub before: i64,
    pub sheet: i64,
    pub after: i64,
}

/// Every line the load or the sheet counts, with its units before, on the sheet and after. `gone` are the rows of `on`
/// that come off (left out by REPLACE, or moved onto the pallet the sheet chose). A box the sheet names takes the
/// sheet's count; every other row that stays keeps its own.
pub fn line_counts(boxes: &[PlannedBox], on: &[OnLoad], gone: &[usize]) -> Vec<LineCount> {
    fn at<'a>(by: &'a mut BTreeMap<String, LineCount>, id: &str) -> &'a mut LineCount {
        by.entry(id.to_string()).or_insert_with(|| LineCount { line_id: id.to_string(), ..Default::default() })
    }
    let mut by: BTreeMap<String, LineCount> = BTreeMap::new();
    for (i, o) in on.iter().enumerate() {
        let named = !o.loose && boxes.iter().any(|b| b.pallet == o.pallet && b.number == o.number);
        for (line, qty) in &o.contents {
            let c = at(&mut by, line);
            c.before += qty;
            if !named && !gone.contains(&i) {
                c.after += qty;
            }
        }
    }
    for b in boxes {
        let c = at(&mut by, &b.line_id);
        c.sheet += b.qty;
        c.after += b.qty;
    }
    by.into_values().collect()
}

// ---------------------------------------------------------------------------------------------------------------
// Sizes and colours

/// Sizes known by name, lower case, with how they are shown. Longer names first.
const SIZES: &[(&str, &str)] = &[
    ("california king", "California King"), ("cal king", "Cal King"), ("split king", "Split King"),
    ("twin xl", "Twin XL"), ("full xl", "Full XL"), ("one size", "One Size"),
    ("king", "King"), ("queen", "Queen"), ("twin", "Twin"), ("full", "Full"), ("double", "Double"),
    ("standard", "Standard"), ("toddler", "Toddler"), ("youth", "Youth"), ("adult", "Adult"),
    ("x-small", "X-Small"), ("small", "Small"), ("medium", "Medium"), ("large", "Large"), ("x-large", "X-Large"),
    ("xx-large", "XX-Large"), ("xxx-large", "XXX-Large"), ("petite", "Petite"),
    ("xxs", "XXS"), ("xs", "XS"), ("s", "S"), ("m", "M"), ("l", "L"), ("xl", "XL"), ("xxl", "XXL"), ("xxxl", "XXXL"),
    ("2xl", "2XL"), ("3xl", "3XL"), ("4xl", "4XL"), ("5xl", "5XL"), ("1x", "1X"), ("2x", "2X"), ("3x", "3X"), ("4x", "4X"),
    ("2/xl", "2/XL"), ("3/xl", "3/XL"), ("s/m", "S/M"), ("m/l", "M/L"), ("l/xl", "L/XL"), ("xl/xxl", "XL/XXL"),
    ("os", "OS"), ("o/s", "O/S"),
];

/// Colours known by name, lower case.
const COLORS: &[&str] = &[
    "white", "black", "grey", "gray", "silver", "gold", "red", "pink", "rose", "blush", "coral", "orange", "yellow",
    "mustard", "green", "mint", "sage", "olive", "teal", "aqua", "turquoise", "blue", "navy", "purple",
    "lavender", "lilac", "violet", "plum", "brown", "tan", "beige", "khaki", "taupe", "cream", "ivory", "charcoal",
    "burgundy", "maroon", "clear", "multi", "multicolor", "peach", "seafoam", "emerald", "indigo", "magenta",
    "fuchsia", "nude", "oatmeal",
];
/// Words that only shade the colour after them ("royal blue", "sky blue").
const SHADES: &[&str] = &["light", "dark", "pale", "deep", "bright", "hot", "baby", "dusty", "royal", "sky"];

/// A size written as a measure: "16oz", "20x30", "2pk", "12in".
fn measure(t: &str) -> bool {
    let t = t.to_lowercase();
    let digits: String = t.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    if digits.is_empty() || digits.starts_with('.') {
        return false;
    }
    let rest = &t[digits.len()..];
    if ["oz", "ml", "l", "lb", "lbs", "in", "\"", "ft", "cm", "mm", "pk", "pack", "ct", "qt", "gal"].contains(&rest) {
        return true;
    }
    if let Some(r) = rest.strip_prefix('x') {
        let r = r.trim_end_matches(['"']).trim_end_matches("in");
        return !r.is_empty() && r.chars().all(|c| c.is_ascii_digit() || c == '.' || c == 'x');
    }
    false
}

/// An item's name with the sizes and colours it names taken out.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Item {
    pub name: String,
    pub size: String,
    pub color: String,
}

fn title(w: &str) -> String {
    let mut c = w.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + &c.as_str().to_lowercase(),
        None => String::new(),
    }
}

/// "QUEEN White MP" -> MP, Queen, White. The first size and the first colour named are taken; anything else stays in
/// the name. A name made only of sizes and colours stays whole.
pub fn split_item(what: &str) -> Item {
    let words: Vec<String> = one_line(what).split(' ').filter(|w| !w.is_empty()).map(String::from).collect();
    let low: Vec<String> = words.iter().map(|w| w.to_lowercase().trim_matches([',', ';']).to_string()).collect();
    let mut kind = vec![0u8; words.len()]; // 0 name, 1 size, 2 colour
    let (mut size, mut color) = (String::new(), String::new());
    let mut i = 0;
    while i < words.len() {
        if size.is_empty() {
            if let Some((n, show)) = SIZES.iter().find_map(|(k, show)| {
                let parts: Vec<&str> = k.split(' ').collect();
                (i + parts.len() <= low.len() && parts.iter().enumerate().all(|(j, p)| low[i + j] == *p)).then_some((parts.len(), *show))
            }) {
                size = show.to_string();
                for k in kind.iter_mut().skip(i).take(n) {
                    *k = 1;
                }
                i += n;
                continue;
            }
            if measure(&low[i]) {
                size = low[i].clone();
                kind[i] = 1;
                i += 1;
                continue;
            }
        }
        if color.is_empty() {
            let start = i;
            let mut j = i;
            while j < low.len() && SHADES.contains(&low[j].as_str()) {
                j += 1;
            }
            let mut k = j;
            while k < low.len() && COLORS.contains(&low[k].as_str()) {
                k += 1;
            }
            if k > j {
                color = words[start..k].iter().map(|w| title(w)).collect::<Vec<_>>().join(" ");
                for x in kind.iter_mut().take(k).skip(start) {
                    *x = 2;
                }
                i = k;
                continue;
            }
        }
        i += 1;
    }
    let name: Vec<&str> = words.iter().zip(&kind).filter(|(_, k)| **k == 0).map(|(w, _)| w.as_str()).collect();
    if name.is_empty() {
        return Item { name: one_line(what), ..Default::default() };
    }
    Item { name: name.join(" "), size, color }
}

/// The key products are put together by: the name's words in lower case, a plural s dropped.
pub fn product_key(name: &str) -> String {
    fold(name)
        .split(' ')
        .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric() && c != '/'))
        .filter(|w| !w.is_empty())
        .map(|w| if w.len() > 3 && w.ends_with('s') && !w.ends_with("ss") { &w[..w.len() - 1] } else { w })
        .collect::<Vec<_>>()
        .join(" ")
}

// ---------------------------------------------------------------------------------------------------------------
// Products

/// One item counted on a load: its line, what it is, how many in all and in how many boxes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Counted {
    pub line_id: String,
    pub what: String,
    pub qty: i64,
    pub boxes: i64,
}

/// What the review screen changed: products joined (the key joined -> the key it joined), names typed.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Plan {
    #[serde(default)]
    pub joins: BTreeMap<String, String>,
    #[serde(default)]
    pub names: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Variant {
    pub values: Vec<String>,
    pub qty: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct ProductItem {
    pub line_id: String,
    pub what: String,
    /// Its value for each option the product has.
    pub v: BTreeMap<String, String>,
    pub qty: i64,
    pub boxes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Product {
    /// The key of the product the others joined.
    pub key: String,
    pub name: String,
    /// The keys joined into this one, the product's own first.
    pub members: Vec<String>,
    pub options: Vec<String>,
    pub variants: Vec<Variant>,
    pub items: Vec<ProductItem>,
    pub qty: i64,
    pub boxes: i64,
}

fn resolve(joins: &BTreeMap<String, String>, key: &str) -> String {
    let mut k = key.to_string();
    for _ in 0..32 {
        match joins.get(&k) {
            Some(n) if *n != k => k = n.clone(),
            _ => break,
        }
    }
    k
}

/// The items counted, put together by product.
pub fn group(counted: &[Counted], plan: &Plan) -> Vec<Product> {
    struct Seen {
        key: String,
        name: String,
        item: Item,
        c: Counted,
    }
    let seen: Vec<Seen> = counted
        .iter()
        .filter(|c| c.qty > 0)
        .map(|c| {
            let item = split_item(&c.what);
            Seen { key: product_key(&item.name), name: item.name.clone(), item, c: c.clone() }
        })
        .collect();
    let mut order: Vec<String> = Vec::new();
    let mut members: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new(); // product -> (member key, its name)
    for s in &seen {
        let g = resolve(&plan.joins, &s.key);
        if !order.contains(&g) {
            order.push(g.clone());
        }
        let m = members.entry(g).or_default();
        if !m.iter().any(|x| x.0 == s.key) {
            m.push((s.key.clone(), s.name.clone()));
        }
    }
    let mut out = Vec::new();
    for g in order {
        let mut m = members.remove(&g).unwrap_or_default();
        // The product's own key first, so its name leads.
        if let Some(i) = m.iter().position(|x| x.0 == g) {
            let own = m.remove(i);
            m.insert(0, own);
        }
        // Words every member's name has, and what each has on top: its kind.
        let words = |n: &str| n.split(' ').map(String::from).collect::<Vec<_>>();
        let common: Vec<String> = words(&m[0].1)
            .into_iter()
            .filter(|w| m.iter().all(|x| x.1.split(' ').any(|y| product_key(y) == product_key(w))))
            .collect();
        let kind_of = |n: &str| {
            let rest: Vec<String> = words(n).into_iter().filter(|w| !common.iter().any(|c| product_key(c) == product_key(w))).collect();
            if rest.is_empty() { "Plain".to_string() } else { title_first(&rest.join(" ")) }
        };
        let joined = m.len() > 1;
        let base = if joined && !common.is_empty() { common.join(" ") } else { m[0].1.clone() };
        let name = plan.names.get(&g).map(|s| one_line(s)).filter(|s| !s.is_empty()).unwrap_or(base);
        let mine: Vec<&Seen> = seen.iter().filter(|s| resolve(&plan.joins, &s.key) == g).collect();
        let mut options = Vec::new();
        if mine.iter().any(|s| !s.item.size.is_empty()) {
            options.push(SIZE.to_string());
        }
        if mine.iter().any(|s| !s.item.color.is_empty()) {
            options.push(COLOR.to_string());
        }
        if joined {
            options.push(KIND.to_string());
        }
        let mut p = Product { key: g.clone(), name, members: m.iter().map(|x| x.0.clone()).collect(), options: options.clone(), ..Default::default() };
        for s in mine {
            let mut v = BTreeMap::new();
            for o in &options {
                let val = match o.as_str() {
                    SIZE => s.item.size.clone(),
                    COLOR => s.item.color.clone(),
                    _ => kind_of(&s.name),
                };
                v.insert(o.clone(), if val.is_empty() { OTHER.to_string() } else { val });
            }
            let values: Vec<String> = options.iter().map(|o| v[o].clone()).collect();
            match p.variants.iter_mut().find(|x| x.values == values) {
                Some(x) => x.qty += s.c.qty,
                None => p.variants.push(Variant { values, qty: s.c.qty }),
            }
            p.qty += s.c.qty;
            p.boxes += s.c.boxes;
            p.items.push(ProductItem { line_id: s.c.line_id.clone(), what: s.c.what.clone(), v, qty: s.c.qty, boxes: s.c.boxes });
        }
        if options.is_empty() {
            p.variants.clear();
        }
        out.push(p);
    }
    out
}

fn title_first(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

/// The items on a load, from its lines and what its boxes hold: (line id, how many) for each box line.
pub fn counted_items(lines: &[LineRef], contents: &[(String, i64)]) -> Vec<Counted> {
    let mut out: Vec<Counted> = Vec::new();
    for (line_id, qty) in contents {
        if *qty <= 0 {
            continue;
        }
        let Some(l) = lines.iter().find(|l| l.id == *line_id) else { continue };
        match out.iter_mut().find(|c| c.line_id == *line_id) {
            Some(c) => {
                c.qty += qty;
                c.boxes += 1;
            }
            None => out.push(Counted { line_id: line_id.clone(), what: l.what.clone(), qty: *qty, boxes: 1 }),
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------
// Inventory

fn obj(details: Option<&str>) -> Map<String, Value> {
    details.and_then(|t| serde_json::from_str::<Value>(t).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

/// A lot made from a count (it carries `from_counts`).
pub fn made_from_count(details: Option<&str>) -> bool {
    obj(details).get("from_counts").and_then(|v| v.as_array()).is_some_and(|a| !a.is_empty())
}

/// Kept off the storefront (`off_site`).
pub fn off_site(details: Option<&str>) -> bool {
    obj(details).get("off_site").and_then(|v| v.as_bool()).unwrap_or(false)
}

/// Every (load, line) a lot's count came from, with that item's option values.
pub fn count_links(details: Option<&str>) -> Vec<(String, String, BTreeMap<String, String>)> {
    let d = obj(details);
    let mut out = Vec::new();
    for e in d.get("from_counts").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
        let load = e.get("load_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        for it in e.get("items").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
            let line = it.get("line_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let v: BTreeMap<String, String> = it
                .get("v")
                .and_then(|v| v.as_object())
                .map(|m| m.iter().filter_map(|(k, x)| x.as_str().map(|s| (k.clone(), s.to_string()))).collect())
                .unwrap_or_default();
            out.push((load.clone(), line, v));
        }
    }
    out
}

/// A lot's details after one load's count of a product is put in: what that load added before is taken back, the
/// new count added, by variant. A lot without variants holds the count as its quantity. Returns the details and the
/// lot's quantity. `fresh` (a new lot) also keeps it off the storefront until it is sent. With no product, the load's
/// count only comes out (it went to another product this time, or was left out).
pub fn lot_details_after(details: Option<&str>, quantity: i64, load_id: &str, load_name: &str, p: Option<&Product>, t: &str, fresh: bool) -> (String, i64) {
    let none = Product::default();
    let given = p.is_some();
    let p = p.unwrap_or(&none);
    let mut d = obj(details);
    let names_of = |d: &Map<String, Value>| -> Vec<(String, Vec<String>)> {
        d.get("options")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|o| {
                        let n = o.get("name")?.as_str()?.to_string();
                        let vals = o.get("values").and_then(|v| v.as_array()).map(|x| x.iter().filter_map(|s| s.as_str().map(String::from)).collect()).unwrap_or_default();
                        Some((n, vals))
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    let mut options = names_of(&d);
    // Variants as option -> value maps, with what they carry besides.
    let mut variants: Vec<(BTreeMap<String, String>, i64, Value)> = d
        .get("variants")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .map(|x| {
                    let vals: Vec<String> = x.get("values").and_then(|v| v.as_array()).map(|v| v.iter().map(|s| s.as_str().unwrap_or("").to_string()).collect()).unwrap_or_default();
                    let m: BTreeMap<String, String> = options.iter().zip(vals).map(|(o, v)| (o.0.clone(), v)).collect();
                    (m, x.get("qty").and_then(|q| q.as_i64()).unwrap_or(0), x.clone())
                })
                .collect()
        })
        .unwrap_or_default();
    let had_options = !options.is_empty();
    // What this load put in before.
    let mut counts: Vec<Value> = d.get("from_counts").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut before_total = 0;
    if let Some(i) = counts.iter().position(|e| e.get("load_id").and_then(|v| v.as_str()) == Some(load_id)) {
        let old = counts.remove(i);
        for it in old.get("items").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
            let q = it.get("qty").and_then(|v| v.as_i64()).unwrap_or(0);
            before_total += q;
            let v: BTreeMap<String, String> = it
                .get("v")
                .and_then(|v| v.as_object())
                .map(|m| m.iter().filter_map(|(k, x)| x.as_str().map(|s| (k.clone(), s.to_string()))).collect())
                .unwrap_or_default();
            if let Some(x) = variants.iter_mut().find(|x| same_values(&x.0, &v)) {
                x.1 = (x.1 - q).max(0);
            }
        }
    }
    // Options: the lot's, then the product's it does not have yet.
    for o in &p.options {
        if !options.iter().any(|x| x.0.eq_ignore_ascii_case(o)) {
            options.push((o.clone(), Vec::new()));
        }
    }
    let rest = (quantity - if had_options { 0 } else { before_total }).max(0);
    if !had_options && !options.is_empty() && rest > 0 {
        // A lot that held a plain quantity keeps it, as the variant that names nothing.
        variants.push((options.iter().map(|o| (o.0.clone(), OTHER.to_string())).collect(), rest, json!({})));
    }
    for it in &p.items {
        match variants.iter_mut().find(|x| same_values(&x.0, &it.v)) {
            Some(x) => x.1 += it.qty,
            None => variants.push((it.v.clone(), it.qty, json!({}))),
        }
    }
    // Every variant names every option; values listed on their option.
    for x in variants.iter_mut() {
        for o in &options {
            let k = x.0.keys().find(|k| k.eq_ignore_ascii_case(&o.0)).cloned();
            match k {
                Some(k) if k != o.0 => {
                    let v = x.0.remove(&k).unwrap_or_default();
                    x.0.insert(o.0.clone(), v);
                }
                Some(_) => {}
                None => {
                    x.0.insert(o.0.clone(), OTHER.to_string());
                }
            }
        }
    }
    for o in options.iter_mut() {
        for x in &variants {
            let v = x.0.get(&o.0).cloned().unwrap_or_default();
            if !v.is_empty() && !o.1.contains(&v) {
                o.1.push(v);
            }
        }
    }
    let priced = |v: &Value| v.get("price").and_then(|p| p.as_f64()).is_some_and(|p| p > 0.0);
    variants.retain(|x| x.1 > 0 || priced(&x.2));
    let qty = if options.is_empty() {
        rest + p.qty
    } else {
        variants.iter().map(|x| x.1).sum()
    };
    if options.is_empty() {
        d.remove("options");
        d.remove("variants");
    } else {
        d.insert("options".into(), Value::Array(options.iter().map(|o| json!({ "name": o.0, "values": o.1 })).collect()));
        d.insert(
            "variants".into(),
            Value::Array(
                variants
                    .iter()
                    .map(|x| {
                        let mut v = x.2.as_object().cloned().unwrap_or_default();
                        v.insert("values".into(), json!(options.iter().map(|o| x.0.get(&o.0).cloned().unwrap_or_default()).collect::<Vec<_>>()));
                        v.insert("qty".into(), json!(x.1));
                        if !v.contains_key("price") {
                            v.insert("price".into(), Value::Null);
                        }
                        Value::Object(v)
                    })
                    .collect(),
            ),
        );
    }
    if given {
        counts.push(json!({
        "load_id": load_id,
        "load_name": load_name,
        "at": t,
        "items": p.items.iter().map(|it| json!({ "line_id": it.line_id, "what": it.what, "v": it.v, "qty": it.qty })).collect::<Vec<_>>(),
        }));
    }
    if counts.is_empty() {
        d.remove("from_counts");
    } else {
        d.insert("from_counts".into(), Value::Array(counts));
    }
    if fresh {
        d.insert("off_site".into(), json!(true));
    }
    (Value::Object(d).to_string(), qty)
}

/// R-717: a load's cost a unit put on the count it gave a lot (None takes it off), and the lot's cost a unit after:
/// every count it holds at its own load's cost a unit, averaged by units. None when no count it holds has a cost.
pub fn priced(details: &str, load_id: &str, unit_cost: Option<f64>) -> (String, Option<f64>) {
    let mut d = obj(Some(details));
    let mut counts: Vec<Value> = d.get("from_counts").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    for e in counts.iter_mut().filter(|e| e.get("load_id").and_then(|v| v.as_str()) == Some(load_id)) {
        if let Some(m) = e.as_object_mut() {
            match unit_cost {
                Some(c) if c.is_finite() && c > 0.0 => m.insert("unit_cost".into(), json!(c)),
                _ => m.remove("unit_cost"),
            };
        }
    }
    let (mut units, mut cost) = (0i64, 0.0);
    for e in &counts {
        let Some(c) = e.get("unit_cost").and_then(|v| v.as_f64()) else { continue };
        let q: i64 = e.get("items").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|i| i.get("qty").and_then(|q| q.as_i64())).sum()).unwrap_or(0);
        units += q;
        cost += q as f64 * c;
    }
    if !counts.is_empty() {
        d.insert("from_counts".into(), Value::Array(counts));
    }
    (Value::Object(d).to_string(), if units > 0 { Some(cost / units as f64) } else { None })
}

/// Whether a lot holds a count from this load.
/// R-745: the product's SKU in Inventory is `details.sku`. Put in Inventory fills it from the load's lines the
/// product is made of (each SKU once, in order) and never over one already there: a SKU typed on the product wins.
pub fn with_sku(details: &str, skus: &[String]) -> String {
    let mut d = obj(Some(details));
    if d.get("sku").and_then(|v| v.as_str()).is_some_and(|s| !s.trim().is_empty()) {
        return details.to_string();
    }
    let mut seen: Vec<&str> = Vec::new();
    for s in skus.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if !seen.iter().any(|x| x.eq_ignore_ascii_case(s)) {
            seen.push(s);
        }
    }
    if seen.is_empty() {
        return details.to_string();
    }
    d.insert("sku".into(), json!(seen.join(", ").chars().take(64).collect::<String>()));
    Value::Object(d).to_string()
}

pub fn holds_load(details: Option<&str>, load_id: &str) -> bool {
    obj(details).get("from_counts").and_then(|v| v.as_array()).is_some_and(|a| a.iter().any(|e| e.get("load_id").and_then(|v| v.as_str()) == Some(load_id)))
}

/// Products going into the same Inventory product, as one: every option either has, every item.
pub fn combine(ps: &[&Product]) -> Product {
    let mut out = ps.first().map(|p| (*p).clone()).unwrap_or_default();
    for p in ps.iter().skip(1) {
        for o in &p.options {
            if !out.options.contains(o) {
                out.options.push(o.clone());
            }
        }
        out.items.extend(p.items.iter().cloned());
        out.members.extend(p.members.iter().cloned());
        out.qty += p.qty;
        out.boxes += p.boxes;
    }
    let rank = |o: &String| [SIZE, COLOR, KIND].iter().position(|x| x == o).unwrap_or(9);
    out.options.sort_by_key(rank);
    out
}

fn same_values(a: &BTreeMap<String, String>, b: &BTreeMap<String, String>) -> bool {
    let norm = |m: &BTreeMap<String, String>| -> BTreeMap<String, String> {
        m.iter().filter(|(_, v)| !v.is_empty() && v.as_str() != OTHER).map(|(k, v)| (k.to_lowercase(), v.to_lowercase())).collect()
    };
    norm(a) == norm(b)
}

// ---------------------------------------------------------------------------------------------------------------
// Stock

/// One box line on a received load, as the Stock view reads it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct StockBox {
    pub load_id: String,
    pub load_name: String,
    pub line_id: String,
    pub what: String,
    pub pallet: i64,
    pub place: String,
    pub qty: i64,
    /// R-740: the SKU and the first picture put on its product on the load, "" when none.
    #[serde(default)]
    pub sku: String,
    #[serde(default)]
    pub photo: String,
}

/// A lot as the Stock view needs it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct StockLot {
    pub id: String,
    pub name: String,
    pub status: String,
    pub unit_price: f64,
    pub photo: String,
    pub details: Option<String>,
}

/// Stock held some other way (an Older stock product or delivery), as one line.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct OlderStock {
    pub name: String,
    pub kind: String,
    pub units: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct StockPlace {
    pub load_id: String,
    pub load: String,
    pub pallet: i64,
    pub place: String,
    pub boxes: i64,
    pub qty: i64,
    /// R-784: the load's lines its units here are counted under, so a sale can name them.
    #[serde(default)]
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct StockVariant {
    pub label: String,
    pub qty: i64,
    pub places: Vec<StockPlace>,
    /// R-740: its SKU as typed on the load; more than one, each once, when its boxes name more than one.
    #[serde(default)]
    pub sku: String,
    /// R-768: its price a unit in Inventory: the variant's own price, else its product's; 0 when not in Inventory.
    #[serde(default)]
    pub unit_price: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct StockProduct {
    pub name: String,
    /// The Inventory product it is, or empty.
    pub lot_id: String,
    /// "on the storefront", "off the storefront", "sold", "archived", "reserved", or "" when not in Inventory.
    pub listing: String,
    pub unit_price: f64,
    pub photo: String,
    pub qty: i64,
    pub boxes: i64,
    pub variants: Vec<StockVariant>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Stock {
    pub products: Vec<StockProduct>,
    pub older: Vec<OlderStock>,
    pub units: i64,
    pub boxes: i64,
}

fn add_place(places: &mut Vec<StockPlace>, b: &StockBox) {
    match places.iter_mut().find(|p| p.load_id == b.load_id && p.pallet == b.pallet) {
        Some(p) => {
            p.boxes += 1;
            p.qty += b.qty;
            if !p.lines.contains(&b.line_id) {
                p.lines.push(b.line_id.clone());
            }
        }
        None => places.push(StockPlace { load_id: b.load_id.clone(), load: b.load_name.clone(), pallet: b.pallet, place: b.place.clone(), boxes: 1, qty: b.qty, lines: vec![b.line_id.clone()] }),
    }
}

fn add_to(p: &mut StockProduct, label: String, b: &StockBox, price: Option<f64>) {
    p.qty += b.qty;
    p.boxes += 1;
    let v = match p.variants.iter().position(|v| v.label == label) {
        Some(i) => &mut p.variants[i],
        None => {
            let unit_price = price.filter(|x| *x > 0.0).unwrap_or(p.unit_price);
            p.variants.push(StockVariant { label, unit_price, ..Default::default() });
            p.variants.last_mut().unwrap()
        }
    };
    v.qty += b.qty;
    if !b.sku.is_empty() && !v.sku.split(", ").any(|s| s == b.sku) {
        if !v.sku.is_empty() {
            v.sku.push_str(", ");
        }
        v.sku.push_str(&b.sku);
    }
    add_place(&mut v.places, b);
    // R-740: a product with no Inventory photo shows the picture put on it on the load.
    if p.photo.is_empty() && !b.photo.is_empty() {
        p.photo = b.photo.clone();
    }
}

/// Everything held, by product and variant, with where it stands. A box line a lot was made from counts under that
/// lot; the rest is put together by name the way `group` does.
pub fn stock(boxes: &[StockBox], lots: &[StockLot], older: Vec<OlderStock>) -> Stock {
    let mut link: BTreeMap<(String, String), (usize, BTreeMap<String, String>)> = BTreeMap::new();
    let mut lot_options: Vec<Vec<String>> = Vec::new();
    // R-768: each lot's variants, as their option values and own price.
    let mut lot_prices: Vec<Vec<(Vec<String>, Option<f64>)>> = Vec::new();
    for (i, l) in lots.iter().enumerate() {
        let d = obj(l.details.as_deref());
        lot_options.push(
            d.get("options").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|o| o.get("name").and_then(|n| n.as_str()).map(String::from)).collect()).unwrap_or_default(),
        );
        lot_prices.push(
            d.get("variants")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .map(|x| {
                            let vals = x.get("values").and_then(|v| v.as_array()).map(|v| v.iter().map(|s| s.as_str().unwrap_or("").to_string()).collect()).unwrap_or_default();
                            (vals, x.get("price").and_then(|p| p.as_f64()))
                        })
                        .collect()
                })
                .unwrap_or_default(),
        );
        for (load, line, v) in count_links(l.details.as_deref()) {
            link.insert((load, line), (i, v));
        }
    }
    let mut products: Vec<StockProduct> = Vec::new();
    let mut by_lot: BTreeMap<usize, usize> = BTreeMap::new();
    let mut by_key: BTreeMap<String, usize> = BTreeMap::new();
    for b in boxes.iter().filter(|b| b.qty > 0) {
        if let Some((li, v)) = link.get(&(b.load_id.clone(), b.line_id.clone())) {
            let l = &lots[*li];
            let pi = *by_lot.entry(*li).or_insert_with(|| {
                products.push(StockProduct {
                    name: l.name.clone(),
                    lot_id: l.id.clone(),
                    listing: listing(l),
                    unit_price: l.unit_price,
                    photo: l.photo.clone(),
                    ..Default::default()
                });
                products.len() - 1
            });
            let values: Vec<String> = lot_options[*li].iter().map(|o| v.get(o).cloned().unwrap_or_else(|| OTHER.into())).collect();
            let price = lot_prices[*li].iter().find(|x| x.0 == values).and_then(|x| x.1);
            let label = values.into_iter().filter(|x| x != OTHER).collect::<Vec<_>>().join(" / ");
            add_to(&mut products[pi], label, b, price);
            continue;
        }
        let item = split_item(&b.what);
        let key = product_key(&item.name);
        let pi = *by_key.entry(key).or_insert_with(|| {
            products.push(StockProduct { name: item.name.clone(), ..Default::default() });
            products.len() - 1
        });
        let label = [item.size.as_str(), item.color.as_str()].iter().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(" / ");
        add_to(&mut products[pi], label, b, None);
    }
    for p in products.iter_mut() {
        p.variants.sort_by(|a, b| b.qty.cmp(&a.qty).then(a.label.cmp(&b.label)));
        for v in p.variants.iter_mut() {
            v.places.sort_by(|a, b| a.load.cmp(&b.load).then(a.pallet.cmp(&b.pallet)));
        }
    }
    products.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    let mut older = older;
    older.retain(|o| o.units > 0);
    older.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Stock {
        units: products.iter().map(|p| p.qty).sum::<i64>() + older.iter().map(|o| o.units).sum::<i64>(),
        boxes: products.iter().map(|p| p.boxes).sum(),
        products,
        older,
    }
}

fn listing(l: &StockLot) -> String {
    match l.status.as_str() {
        "available" if off_site(l.details.as_deref()) => "off the storefront".into(),
        "available" => "on the storefront".into(),
        s => s.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(text: &str) -> Vec<Vec<String>> {
        text.lines().map(|l| l.split('\t').map(String::from).collect()).collect()
    }

    #[test]
    fn reads_his_one_cell_sheet() {
        let r = read_count(&rows(
            "\tBox 1\tBox 2\tBox 3\nPallet 1\t2 King Mint MP\t2 King Mint MP\t2 2/XL White MP\n\tBox 1\tBox 2\nPallet 7\t9 Cooling Pillows\t100 pc pet massage brush\tCooling Pillows",
        ));
        assert_eq!(r.layout, "one cell");
        assert_eq!(r.boxes.len(), 5);
        assert_eq!(r.boxes[2], CountBox { pallet: 1, number: 3, qty: 2, what: "2/XL White MP".into(), part: 1 });
        assert_eq!(r.boxes[4], CountBox { pallet: 7, number: 2, qty: 100, what: "pet massage brush".into(), part: 1 });
        assert_eq!(r.units, 115);
        assert_eq!(r.warnings.len(), 1, "{:?}", r.warnings);
        assert!(r.warnings[0].contains("Pallet 7, box 3"));
        assert_eq!(r.pallets[0].items[0], "King Mint MP 4");
    }

    #[test]
    fn reads_the_template() {
        let r = read_count(&rows(
            "Pallet count\nExample\t(not counted)\tTotal boxes\tTotal units\tBox 1\nHow many\t\t1\t2\t2\n\t\t\t\t\nPallet 1\t\tTotal boxes\tTotal units\tBox 1\tBox 2\tBox 3\n\tHow many\t3\t13\t2\t\t9\n\tWhat it is\t\t\tKing Mint MP\tQueen White MP\tCooling Pillows\nPallet 2\t\tTotal boxes\tTotal units\tBox 1\n\tHow many\t0\t0\t\n\tWhat it is\t\t\t",
        ));
        assert_eq!(r.layout, "template");
        assert_eq!(r.boxes, vec![
            CountBox { pallet: 1, number: 1, qty: 2, what: "King Mint MP".into(), part: 1 },
            CountBox { pallet: 1, number: 3, qty: 9, what: "Cooling Pillows".into(), part: 1 },
        ]);
        assert_eq!(r.warnings.len(), 1);
        assert!(r.warnings[0].contains("box 2"));
    }

    #[test]
    fn reads_a_list() {
        let r = read_count(&rows("Pallet\tBox\tHow many\tWhat it is\tSize\n1\t1\t2\tMP Mint\tKing\n1\t\t3\tMP White\tQueen\n2\t4\tx\tSleep Mask\t"));
        assert_eq!(r.layout, "list");
        assert_eq!(r.boxes, vec![
            CountBox { pallet: 1, number: 1, qty: 2, what: "MP Mint King".into(), part: 1 },
            CountBox { pallet: 1, number: 2, qty: 3, what: "MP White Queen".into(), part: 1 },
        ]);
        assert_eq!(r.warnings.len(), 1);
    }

    #[test]
    fn splits_sizes_and_colours() {
        assert_eq!(split_item("QUEEN White MP"), Item { name: "MP".into(), size: "Queen".into(), color: "White".into() });
        assert_eq!(split_item("2/XL Mint MP"), Item { name: "MP".into(), size: "2/XL".into(), color: "Mint".into() });
        assert_eq!(split_item("Cooling Pillows"), Item { name: "Cooling Pillows".into(), ..Default::default() });
        assert_eq!(split_item("Pillow Covers 20x30 light grey"), Item { name: "Pillow Covers".into(), size: "20x30".into(), color: "Light Grey".into() });
        assert_eq!(split_item("Cal King navy blue sheet set"), Item { name: "sheet set".into(), size: "Cal King".into(), color: "Navy Blue".into() });
        assert_eq!(split_item("White"), Item { name: "White".into(), ..Default::default() });
        assert_eq!(product_key("Cooling Pillows"), product_key("cooling  pillow"));
    }

    fn counted(what: &str, qty: i64) -> Counted {
        Counted { line_id: count_line_id(what), what: what.into(), qty, boxes: 1 }
    }

    #[test]
    fn groups_the_same_product() {
        let c = vec![counted("King Mint MP", 26), counted("QUEEN White MP", 8), counted("King Mint MP ", 0), counted("2/XL Mint MP", 4), counted("Cooling Pillows", 9)];
        let g = group(&c, &Plan::default());
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].name, "MP");
        assert_eq!(g[0].options, vec!["Size", "Color"]);
        assert_eq!(g[0].qty, 38);
        assert_eq!(g[0].variants[1], Variant { values: vec!["Queen".into(), "White".into()], qty: 8 });
        assert!(g[1].options.is_empty() && g[1].variants.is_empty() && g[1].qty == 9);
    }

    #[test]
    fn joins_and_renames() {
        let c = vec![counted("24 herbal puppy shampoo", 0), counted("herbal puppy shampoo", 24), counted("regular puppy shampoo", 48)];
        let mut plan = Plan::default();
        plan.joins.insert(product_key("regular puppy shampoo"), product_key("herbal puppy shampoo"));
        let g = group(&c, &plan);
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].name, "puppy shampoo");
        assert_eq!(g[0].options, vec!["Kind"]);
        assert_eq!(g[0].variants, vec![Variant { values: vec!["Herbal".into()], qty: 24 }, Variant { values: vec!["Regular".into()], qty: 48 }]);
        plan.names.insert(g[0].key.clone(), "Puppy Shampoo".into());
        assert_eq!(group(&c, &plan)[0].name, "Puppy Shampoo");
    }

    #[test]
    fn plans_boxes_on_order_lines_and_new_ones() {
        let lines = vec![LineRef { id: "o1".into(), what: "King Mint MP".into() }];
        let boxes = vec![
            CountBox { pallet: 1, number: 1, qty: 2, what: "king  mint mp".into(), part: 1 },
            CountBox { pallet: 1, number: 2, qty: 9, what: "Cooling Pillows".into(), part: 1 },
            CountBox { pallet: 2, number: 1, qty: 9, what: "cooling pillows".into(), part: 1 },
        ];
        let p = plan_boxes(&boxes, &lines);
        assert_eq!(p.new_lines, vec![LineRef { id: count_line_id("Cooling Pillows"), what: "Cooling Pillows".into() }]);
        assert_eq!(p.boxes[0].line_id, "o1");
        assert_eq!(p.boxes[1].line_id, p.boxes[2].line_id);
    }

    #[test]
    fn a_load_brought_in_again_is_not_counted_twice() {
        let g = group(&[counted("King Mint MP", 26), counted("Queen White MP", 8)], &Plan::default());
        let (d1, q1) = lot_details_after(None, 0, "L1", "Load 1", Some(&g[0]), "t1", true);
        assert_eq!(q1, 34);
        assert!(off_site(Some(&d1)) && made_from_count(Some(&d1)));
        // A sale priced one variant; the same load brought in again with a recount.
        let mut v: Value = serde_json::from_str(&d1).unwrap();
        v["variants"][0]["price"] = json!(12.5);
        let d1 = v.to_string();
        let g2 = group(&[counted("King Mint MP", 20), counted("Queen White MP", 8)], &Plan::default());
        let (d2, q2) = lot_details_after(Some(&d1), q1, "L1", "Load 1", Some(&g2[0]), "t2", false);
        assert_eq!(q2, 28);
        let v2: Value = serde_json::from_str(&d2).unwrap();
        assert_eq!(v2["variants"][0]["price"], json!(12.5));
        assert_eq!(v2["from_counts"].as_array().unwrap().len(), 1);
        // A second load adds a colour.
        let g3 = group(&[counted("King White MP", 5)], &Plan::default());
        let (d3, q3) = lot_details_after(Some(&d2), q2, "L2", "Load 2", Some(&g3[0]), "t3", false);
        assert_eq!(q3, 33);
        let v3: Value = serde_json::from_str(&d3).unwrap();
        assert_eq!(v3["options"][1]["values"], json!(["Mint", "White"]));
        assert_eq!(count_links(Some(&d3)).len(), 3);
        // Load 1 left out the next time: only load 2's count stays.
        let (d4, q4) = lot_details_after(Some(&d3), q3, "L1", "Load 1", None, "t4", false);
        assert_eq!(q4, 5);
        assert!(!holds_load(Some(&d4), "L1") && holds_load(Some(&d4), "L2"));
        let v4: Value = serde_json::from_str(&d4).unwrap();
        assert_eq!(v4["variants"].as_array().unwrap().len(), 2, "the priced variant stays at 0: {v4}");
    }

    #[test]
    fn r716_two_loads_on_one_sheet_read_as_two_parts() {
        let r = read_count(&rows(
            "	Box 1	Box 2
Pallet 1	2 King Mint MP	3 Queen White MP
Pallet 2	4 Cooling Pillows
Second load
Pallet 1	5 Sleep Mask
Pallet 2	6 Pet Brush",
        ));
        assert!(r.warnings.is_empty(), "{:?}", r.warnings);
        assert_eq!(r.boxes.len(), 5);
        assert_eq!(r.boxes[3], CountBox { pallet: 1, number: 1, qty: 5, what: "Sleep Mask".into(), part: 2 });
        assert_eq!(r.pallets.iter().map(|p| (p.part, p.pallet, p.units)).collect::<Vec<_>>(), vec![(1, 1, 5), (1, 2, 4), (2, 1, 5), (2, 2, 6)]);
        // The same pallet on the next row is the same pallet, not a new part.
        let r = read_count(&rows("Pallet 1	2 A
Pallet 1	3 B"));
        assert_eq!(r.pallets.len(), 1);
        assert_eq!(r.warnings, vec!["Pallet 1, box 1 is in the sheet twice; the second one was used.".to_string()]);
        // A warning past the first part says which part.
        let r = read_count(&rows("Pallet 1	2 A
Pallet 2	3 B
Pallet 1	C"));
        assert_eq!(r.warnings.len(), 1);
        assert!(r.warnings[0].starts_with("Pallet 1 in part 2 of the sheet, box 1"), "{:?}", r.warnings);
    }

    #[test]
    fn r716_each_pallet_goes_on_the_load_and_pallet_chosen() {
        let r = read_count(&rows("Pallet 1	2 A	3 B
Pallet 2	4 C
Pallet 1	5 D
Pallet 2	6 E"));
        let a = |part: i64, pallet: i64, load: &str, to: i64| Allot { part, pallet, load_id: load.into(), to };
        let got = allot(&r.boxes, Some(&[a(1, 1, "L1", 3), a(1, 2, "L1", 4), a(2, 1, "L2", 1), a(2, 2, "", 0)]), "L1").unwrap();
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].0, "L1");
        assert_eq!(got[0].1.iter().map(|b| (b.pallet, b.number, b.qty)).collect::<Vec<_>>(), vec![(3, 1, 2), (3, 2, 3), (4, 1, 4)]);
        assert_eq!(got[1].0, "L2");
        assert_eq!(got[1].1.iter().map(|b| (b.pallet, b.qty)).collect::<Vec<_>>(), vec![(1, 5)]);
        // Two of the sheet's pallets on one pallet are refused, naming it.
        assert_eq!(allot(&r.boxes, Some(&[a(1, 1, "L1", 3), a(1, 2, "L1", 3)]), "L1").unwrap_err(), ("L1".to_string(), 3));
        // No choices: everything on this load by the sheet's numbers, so a sheet in two parts clashes.
        assert_eq!(allot(&r.boxes, None, "H").unwrap_err(), ("H".to_string(), 1));
        let one = read_count(&rows("Pallet 1	2 A
Pallet 2	4 C"));
        assert_eq!(allot(&one.boxes, None, "H").unwrap()[0].1.len(), 2);
    }

    #[test]
    fn r716_a_pallet_goes_on_the_map_by_itself() {
        let r = read_count(&rows("Pallet 1	2 A
Pallet 2	4 C
Pallet 1	5 D
Pallet 2	6 E"));
        let tp = |number: i64, on_map: bool, boxes: i64| TargetPallet { number, location: String::new(), on_map, boxes };
        let targets = vec![
            // Brought in before onto pallets 1 and 2, off the map; drawn on the map as 7 and 8, empty.
            Target { id: "H".into(), name: "Load 1".into(), pallets: vec![tp(1, false, 1), tp(2, false, 1), tp(7, true, 0), tp(8, true, 0)] },
            Target { id: "L2".into(), name: "Load 2".into(), pallets: vec![tp(1, true, 0)] },
        ];
        let f = fill_allot(&r.pallets, None, "H", &targets);
        assert_eq!(f.iter().map(|a| (a.part, a.pallet, a.load_id.as_str(), a.to)).collect::<Vec<_>>(), vec![(1, 1, "H", 7), (1, 2, "H", 8), (2, 1, "", 0), (2, 2, "", 0)]);
        let a = |part: i64, pallet: i64, load: &str, to: i64| Allot { part, pallet, load_id: load.into(), to };
        let f = fill_allot(&r.pallets, Some(&[a(1, 1, "H", 2), a(1, 2, "H", 0), a(2, 1, "L2", 0), a(2, 2, "L2", 5000)]), "H", &targets);
        // A chosen pallet stays; the sheet's number on the map; then the next free.
        assert_eq!(f.iter().map(|a| (a.load_id.as_str(), a.to)).collect::<Vec<_>>(), vec![("H", 2), ("H", 7), ("L2", 1), ("L2", 2)]);
        // A load with nothing on the map keeps the sheet's numbers.
        let bare = vec![Target { id: "H".into(), name: "Load 1".into(), pallets: vec![] }];
        assert_eq!(fill_allot(&r.pallets[..2], None, "H", &bare).iter().map(|a| a.to).collect::<Vec<_>>(), vec![1, 2]);
    }

    #[test]
    fn r716_a_pallet_brought_in_before_is_found() {
        let pb = |pallet: i64, number: i64, line: &str, qty: i64| PlannedBox { pallet, number, line_id: line.into(), qty };
        let bring = vec![pb(7, 1, "o1", 2), pb(7, 2, "n1", 3)];
        let on = vec![(1, 2, "n1".to_string(), 3), (1, 1, "o1".to_string(), 2), (2, 1, "o1".to_string(), 9)];
        assert_eq!(put_before(&bring, &on, &[1, 2], 7), Some(1));
        // On the map, or the pallet it goes on now: not moved.
        assert_eq!(put_before(&bring, &on, &[2], 7), None);
        assert_eq!(put_before(&bring, &on, &[1, 2], 1), None);
        // A box of its own on that pallet: not the same pallet.
        let mut more = on.clone();
        more.push((1, 3, "o1".to_string(), 1));
        assert_eq!(put_before(&bring, &more, &[1, 2], 7), None);
    }

    #[test]
    fn r717_a_lots_cost_is_each_loads_cost_a_unit_by_units() {
        let g = group(&[counted("King Mint MP", 10)], &Plan::default());
        let (d, q) = lot_details_after(None, 0, "L1", "Load 1", Some(&g[0]), "t1", true);
        let (d, c) = priced(&d, "L1", Some(2.0));
        assert_eq!(c, Some(2.0));
        let g2 = group(&[counted("King White MP", 30)], &Plan::default());
        let (d, q) = lot_details_after(Some(&d), q, "L2", "Load 2", Some(&g2[0]), "t2", false);
        assert_eq!(q, 40);
        let (d, c) = priced(&d, "L2", Some(4.0));
        assert_eq!(c, Some(3.5));
        // Load 2 taken back out: load 1's cost stands.
        let (d, _) = lot_details_after(Some(&d), q, "L2", "Load 2", None, "t3", false);
        assert_eq!(priced(&d, "L2", None).1, Some(2.0));
        // No cost on any count: none.
        let (d0, _) = lot_details_after(None, 0, "L3", "Load 3", Some(&g[0]), "t", true);
        assert_eq!(priced(&d0, "L3", None).1, None);
        assert_eq!(priced(&d0, "L3", Some(0.0)).1, None);
    }

    #[test]
    fn a_plain_product_keeps_its_quantity() {
        let g = group(&[counted("Cooling Pillows", 9)], &Plan::default());
        let (d, q) = lot_details_after(Some("{\"tags\":[\"x\"]}"), 4, "L1", "Load 1", Some(&g[0]), "t", false);
        assert_eq!(q, 13);
        let (_, q) = lot_details_after(Some(&d), q, "L1", "Load 1", Some(&g[0]), "t", false);
        assert_eq!(q, 13);
    }

    #[test]
    fn stock_puts_linked_and_loose_boxes_together() {
        let g = group(&[counted("King Mint MP", 4)], &Plan::default());
        let (d, _) = lot_details_after(None, 0, "L1", "Load 1", Some(&g[0]), "t", true);
        let lots = vec![StockLot { id: "lot1".into(), name: "MP".into(), status: "available".into(), unit_price: 0.0, photo: String::new(), details: Some(d) }];
        let b = |line: &str, what: &str, pallet: i64, qty: i64| StockBox { load_id: "L1".into(), load_name: "Load 1".into(), line_id: line.into(), what: what.into(), pallet, place: "A4".into(), qty, ..Default::default() };
        let mp = count_line_id("King Mint MP");
        let s = stock(&[b(&mp, "King Mint MP", 1, 2), b(&mp, "King Mint MP", 1, 2), b("x", "Sleep Mask", 2, 110)], &lots, vec![OlderStock { name: "Hats".into(), kind: "Older stock".into(), units: 10 }]);
        assert_eq!(s.products.len(), 2);
        assert_eq!(s.products[0].listing, "off the storefront");
        assert_eq!(s.products[0].variants[0].label, "King / Mint");
        assert_eq!(s.products[0].variants[0].places, vec![StockPlace { load_id: "L1".into(), load: "Load 1".into(), pallet: 1, place: "A4".into(), boxes: 2, qty: 4, lines: vec![mp.clone()] }]);
        assert_eq!(s.products[1].name, "Sleep Mask");
        assert_eq!(s.units, 124);
    }

    #[test]
    fn r745_put_in_inventory_fills_the_sku_and_keeps_a_typed_one() {
        let skus = vec!["AB-1".to_string(), " ".to_string(), "ab-1".to_string(), "CD-2".to_string()];
        let d: Value = serde_json::from_str(&with_sku(r#"{"off_site":true}"#, &skus)).unwrap();
        assert_eq!(d["sku"], "AB-1, CD-2");
        assert_eq!(d["off_site"], true);
        // One typed on the product is never replaced, and no SKU on the load changes nothing.
        assert_eq!(with_sku(r#"{"sku":"MINE"}"#, &skus), r#"{"sku":"MINE"}"#);
        assert_eq!(with_sku(r#"{"off_site":true}"#, &[]), r#"{"off_site":true}"#);
    }

    #[test]
    fn r740_stock_carries_the_loads_sku_and_picture() {
        let b = |sku: &str, photo: &str| StockBox { load_id: "L1".into(), load_name: "Load 1".into(), line_id: "x".into(), what: "Sleep Mask".into(), pallet: 1, qty: 5, sku: sku.into(), photo: photo.into(), ..Default::default() };
        let s = stock(&[b("SM-1", ""), b("SM-1", "media/deliveries/L1/x-aa.jpg"), b("SM-2", "media/deliveries/L1/x-bb.jpg")], &[], vec![]);
        assert_eq!(s.products[0].variants[0].sku, "SM-1, SM-2");
        assert_eq!(s.products[0].photo, "media/deliveries/L1/x-aa.jpg");
    }

    #[test]
    fn r768_a_variant_carries_its_own_inventory_price_else_its_products() {
        let g = group(&[counted("King Mint MP", 4), counted("Queen Mint MP", 4)], &Plan::default());
        let (d, _) = lot_details_after(None, 0, "L1", "Load 1", Some(&g[0]), "t", true);
        // He priced King at 30 on its own in Inventory; Queen keeps the product's 25.
        let mut v: Value = serde_json::from_str(&d).unwrap();
        let king = v["variants"].as_array().unwrap().iter().position(|x| x["values"][0] == "King").unwrap();
        v["variants"][king]["price"] = json!(30.0);
        let lots = vec![StockLot { id: "lot1".into(), name: "MP".into(), status: "available".into(), unit_price: 25.0, photo: String::new(), details: Some(v.to_string()) }];
        let b = |what: &str| StockBox { load_id: "L1".into(), load_name: "Load 1".into(), line_id: count_line_id(what), what: what.into(), pallet: 1, qty: 2, ..Default::default() };
        let s = stock(&[b("King Mint MP"), b("Queen Mint MP"), b("Sleep Mask")], &lots, vec![]);
        let mp = &s.products[0];
        assert_eq!(mp.variants.iter().map(|x| (x.label.as_str(), x.unit_price)).collect::<Vec<_>>(), vec![("King / Mint", 30.0), ("Queen / Mint", 25.0)]);
        assert_eq!(s.products[1].variants[0].unit_price, 0.0, "not in Inventory");
    }
}

#[cfg(test)]
mod r751 {
    use super::*;

    fn pb(pallet: i64, number: i64, line: &str, qty: i64) -> PlannedBox {
        PlannedBox { pallet, number, line_id: line.into(), qty }
    }
    fn on(pallet: i64, number: i64, line: &str, qty: i64) -> OnLoad {
        OnLoad { pallet, number, loose: false, held: false, contents: vec![(line.into(), qty)] }
    }
    fn of(v: &[LineCount], line: &str) -> (i64, i64, i64) {
        v.iter().find(|c| c.line_id == line).map(|c| (c.before, c.sheet, c.after)).unwrap()
    }

    #[test]
    fn a_missing_choice_is_adjust() {
        assert_eq!(clean_mode(None), ADJUST);
        assert_eq!(clean_mode(Some("nonsense")), ADJUST);
        assert_eq!(clean_mode(Some(" replace ")), REPLACE);
        assert_eq!(clean_mode(Some("add")), ADD);
    }

    #[test]
    fn adjust_changes_only_the_boxes_the_sheet_names() {
        let have = vec![on(1, 1, "king", 20), on(1, 2, "queen", 30), on(2, 1, "pillow", 6)];
        let sheet = vec![pb(1, 1, "king", 38)];
        assert!(left_out(ADJUST, &sheet, &have).is_empty());
        let c = line_counts(&sheet, &have, &[]);
        assert_eq!(of(&c, "king"), (20, 38, 38));
        assert_eq!(of(&c, "queen"), (30, 0, 30));
        assert_eq!(of(&c, "pillow"), (6, 0, 6));
    }

    #[test]
    fn replace_takes_off_what_the_sheet_does_not_name_but_never_a_box_sold_from() {
        let mut have = vec![on(1, 1, "king", 20), on(1, 2, "queen", 30), on(2, 1, "pillow", 6)];
        have[2].held = true;
        have.push(OnLoad { pallet: 1, number: 0, loose: true, held: false, contents: vec![("towel".into(), 4)] });
        have.push(OnLoad { pallet: 3, number: 1, ..Default::default() });
        let sheet = vec![pb(1, 1, "king", 38)];
        let gone = left_out(REPLACE, &sheet, &have);
        assert_eq!(gone, vec![1, 3], "the queen box and the loose towels go; the named box, the sold-from box and the empty box stay");
        let c = line_counts(&sheet, &have, &gone);
        assert_eq!(of(&c, "king"), (20, 38, 38));
        assert_eq!(of(&c, "queen"), (30, 0, 0));
        assert_eq!(of(&c, "pillow"), (6, 0, 6));
        assert_eq!(of(&c, "towel"), (4, 0, 0));
    }

    #[test]
    fn add_puts_the_sheets_boxes_after_the_ones_there() {
        let have = vec![on(1, 1, "king", 20), on(1, 4, "queen", 30)];
        let mut sheet = vec![pb(1, 1, "king", 38), pb(1, 2, "king", 2), pb(2, 1, "queen", 5)];
        number_after(&mut sheet, &have);
        assert_eq!(sheet.iter().map(|b| (b.pallet, b.number)).collect::<Vec<_>>(), vec![(1, 5), (1, 6), (2, 1)]);
        let c = line_counts(&sheet, &have, &left_out(ADD, &sheet, &have));
        assert_eq!(of(&c, "king"), (20, 40, 60));
        assert_eq!(of(&c, "queen"), (30, 5, 35));
    }
}
