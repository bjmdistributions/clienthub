// DEV ONLY: the fixture behind r784-harness.html. Nothing in the app imports this and index.html does not reference the
// page, so it never reaches a build. Renders the REAL Warehouse > Stock screen (R-785) and its Sell panel (R-784) on
// invented data. A sale and an undo change the fixture the way the commands change the store. Every call is kept in
// window.__calls. ?w=NNN narrows the page; ?role=floor signs in someone who may not see the numbers.
import ReactDOM from "react-dom/client";
import WarehouseStock from "./components/WarehouseStock";
import { ToastHost } from "./components/Toast";
import type { CashSale, StockProduct, WarehouseStock as Stock } from "./lib/api";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const calls: A[] = [];
(window as unknown as { __calls: A[] }).__calls = calls;
const qs = new URLSearchParams(location.search);

const pl = (load_id: string, load: string, pallet: number, place: string, qty: number, per: number, line: string) => ({ load_id, load, pallet, place, boxes: Math.ceil(qty / per), qty, lines: [line] });
const products: StockProduct[] = [
  { name: "Sample canvas high-top sneaker", lot_id: "lot1", listing: "off the storefront", unit_price: 22, photo: "", qty: 0, boxes: 0, variants: [
    { label: "Size 9", qty: 0, unit_price: 24, places: [pl("L1", "Northfield load", 3, "A2", 48, 12, "s9"), pl("L1", "Northfield load", 7, "C1", 24, 12, "s9")] },
    { label: "Size 10", qty: 0, places: [pl("L1", "Northfield load", 3, "A2", 36, 12, "s10")] },
    { label: "Size 11", qty: 0, places: [pl("L1", "Northfield load", 7, "C1", 60, 12, "s11")] },
  ] },
  { name: "Sample fleece hoodie", lot_id: "lot2", listing: "on the storefront", unit_price: 14, photo: "", qty: 0, boxes: 0, variants: [
    { label: "Medium / Grey", qty: 0, places: [pl("L1", "Northfield load", 4, "A3", 80, 20, "hm")] },
    { label: "Large / Grey", qty: 0, places: [pl("L1", "Northfield load", 4, "A3", 120, 20, "hl")] },
    { label: "XL / Grey", qty: 0, places: [pl("L1", "Northfield load", 5, "B1", 40, 20, "hx")] },
  ] },
  { name: "Sample stainless water bottle, a name long enough to wrap in a narrow window", lot_id: "", listing: "", unit_price: 0, photo: "", qty: 0, boxes: 0, variants: [
    { label: "", qty: 0, places: [pl("L2", "Harbor Street load", 1, "", 312, 24, "wb")] },
  ] },
  { name: "Sample bluetooth speaker", lot_id: "lot4", listing: "reserved", unit_price: 18, photo: "", qty: 0, boxes: 0, variants: [
    { label: "Black", qty: 0, places: [pl("L3", "Dockside load", 9, "D2", 54, 6, "bk")] },
    { label: "Blue", qty: 0, places: [pl("L3", "Dockside load", 9, "D2", 6, 6, "bl")] },
  ] },
];
let sales: CashSale[] = [
  { id: "old1", load_id: "L2", load: "Harbor Street load", units: 24, cash: 150, buyer: "Invented Corner Store", sold_on: "2026-12-08", created_at: "2026-12-08T15:00:00Z", what: "Sample stainless water bottle", pallet: 1 },
];
const empty = qs.get("empty") === "1";
const stock = (): Stock => {
  const ps = empty ? [] : products.map((p) => {
    const variants = p.variants.map((v) => ({ ...v, places: v.places.filter((x) => x.qty > 0), qty: v.places.reduce((a, x) => a + x.qty, 0) })).filter((v) => v.qty > 0);
    return { ...p, variants, qty: variants.reduce((a, v) => a + v.qty, 0), boxes: variants.reduce((a, v) => a + v.places.reduce((b, x) => b + x.boxes, 0), 0) };
  }).filter((p) => p.qty > 0);
  return {
    products: ps, older: empty ? [] : [{ name: "Sample caps", kind: "Product", units: 40 }],
    units: ps.reduce((a, p) => a + p.qty, 0) + (empty ? 0 : 40), boxes: ps.reduce((a, p) => a + p.boxes, 0),
    costs: { L1: 9.4, L3: 7.6 }, categories: { lot1: "Shoes", lot2: "Clothing", lot4: "Electronics" }, sales: empty ? [] : sales,
  };
};
const find = (load: string, pallet: number, line: string) => products.flatMap((p) => p.variants.flatMap((v) => v.places.map((x) => ({ p, x })))).find(({ x }) => x.load_id === load && x.pallet === pallet && (x.lines ?? []).includes(line));

(window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown }).__FIXTURE = (cmd, args) => {
  calls.push({ cmd, args });
  if (cmd === "employee_me") return qs.get("role") === "floor"
    ? { id: "u2", name: "Invented Floor", email: "floor@example.invalid", role: "warehouse", permissions: ["inventory:view", "inventory:edit"] }
    : { id: "u1", name: "Invented Admin", email: "admin@example.invalid", role: "admin", permissions: ["*"] };
  if (cmd === "media_base_dir") return "";
  if (cmd === "warehouse_stock") return stock();
  if (cmd === "cash_sale") {
    const hit = find(args.loadId, args.pallet, args.lines[0]);
    if (!hit || hit.x.qty < args.qty) throw `Pallet ${args.pallet} holds ${hit?.x.qty ?? 0} of that now, so ${args.qty} cannot come off it.`;
    if (qs.get("fail") === "1") throw "This load is marked sold out. Reopen it first.";
    const per = Math.max(1, Math.round(hit.x.qty / Math.max(1, hit.x.boxes)));
    hit.x.qty -= args.qty;
    hit.x.boxes = Math.ceil(hit.x.qty / per);
    sales = [{ id: `s${sales.length + 1}`, load_id: args.loadId, load: hit.x.load, units: args.qty, cash: args.cash, buyer: args.buyer ?? "", sold_on: args.day, created_at: new Date().toISOString(), what: hit.p.name, pallet: args.pallet }, ...sales];
    (sales[0] as A).__line = args.lines[0];
    return stock();
  }
  if (cmd === "undo_cash_sale") {
    const s = sales.find((x) => x.id === args.outId) as A | undefined;
    const hit = s && s.__line ? find(s.load_id, s.pallet, s.__line) : undefined;
    if (hit && s) { hit.x.qty += s.units; hit.x.boxes = Math.max(hit.x.boxes, 1); }
    sales = sales.filter((x) => x.id !== args.outId);
    return stock();
  }
  return [];
};

const narrow = qs.get("w");
ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="p-6 bg-canvas min-h-screen">
    <div style={{ maxWidth: narrow ? Number(narrow) : 980 }}>
      <WarehouseStock />
    </div>
    <ToastHost />
  </div>,
);
