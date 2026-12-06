// DEV ONLY: the fixture behind harness/r725-harness.html. Nothing in the app imports this and index.html does not reference the
// page, so it never reaches a build. Renders the REAL Warehouse map with the Tauri bridge stubbed: one delivery with a pallet
// brought in before the map was drawn (off the floor plan, two boxes and loose items) and two empty pallets drawn in row A.
// Every name and number here is invented.
//
// Query: ?dark=1   Every call is kept in window.__calls.
import ReactDOM from "react-dom/client";
import WarehouseFloor from "./components/WarehouseFloor";
import { ToastHost } from "./components/Toast";
import "./index.css";

type A = Record<string, any>;
const q = new URLSearchParams(location.search);
if (q.get("dark") === "1") document.documentElement.classList.add("dark");
const calls: A[] = [];
(window as unknown as { __calls: A[] }).__calls = calls;

const LOAD = "wl1", NAME = "Harbor Supply, invoice 4471";
const floor = { id: "f1", name: "Main building", width: 60, depth: 40, shape: { doors: [], areas: [] }, archived: false, updated_at: "", cleared: null };
let pallets: A[] = [
  { number: 1, location: "A1", floor_id: "f1", x: 6, y: 8 },
  { number: 2, location: "A2", floor_id: "f1", x: 10, y: 8 },
  { number: 5, location: "", floor_id: "", x: 0, y: 0 },
];
const line = { id: "o1", style: "Snapback hats, assorted", color: "", sizes: [{ size: "Each", qty: 60 }], cost: 5, msrp: 0, source: "" };
const cases: A[] = [
  { id: "c1", pallet: 5, number: 1, kind: "box", code: "P5-1", notes: "", contents: [{ line_id: "o1", size: "Each", pairs: 24 }], unmatched: {}, created_at: "", updated_at: "" },
  { id: "c2", pallet: 5, number: 2, kind: "box", code: "P5-2", notes: "", contents: [{ line_id: "o1", size: "Each", pairs: 18 }], unmatched: {}, created_at: "", updated_at: "" },
  { id: "c3", pallet: 5, number: 0, kind: "loose", code: "", notes: "", contents: [{ line_id: "o1", size: "Each", pairs: 3 }], unmatched: {}, created_at: "", updated_at: "" },
];
const list = () => ({
  floors: [floor],
  pallets: pallets.map((p) => {
    const on = cases.filter((c) => c.pallet === p.number);
    const n = (cs: A[]) => cs.reduce((a, c) => a + c.contents.reduce((b: number, x: A) => b + x.pairs, 0), 0);
    return { id: `pal-${LOAD}-${p.number}`, load_id: LOAD, load_name: NAME, closed: false, note: "", turned: false, layers: 0, per_layer: 0, ...p,
      boxes: on.filter((c) => c.kind !== "loose").length, filled: on.filter((c) => c.kind !== "loose" && c.contents.length).length,
      loose: n(on.filter((c) => c.kind === "loose")), pairs: n(on), styles: on.length ? 1 : 0 };
  }),
});

(window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown }).__FIXTURE = (cmd, args) => {
  calls.push({ cmd, args });
  if (cmd === "list_warehouse_floors") return list();
  if (cmd === "list_warehouse_loads") return [{ id: LOAD, name: NAME, source: "", notes: "", archived: false, created_at: "2026-11-01", updated_at: "", unit: "units", buy_id: "buy_1", totals: {} }];
  if (cmd === "get_warehouse_load") return { load: { id: LOAD, name: NAME, archived: false, unit: "units", lines: [line] }, cases, tally: {}, outs: [], stock: {}, recent_locations: [], pallets: [] };
  if (cmd === "move_onto_pallet") {
    cases.forEach((c) => { if (c.pallet === args.from) c.pallet = args.to; });
    pallets = pallets.filter((p) => p.number !== args.from);
    return list();
  }
  return null;
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="p-8 bg-canvas min-h-screen"><div className="max-w-[1100px] mx-auto">
    <WarehouseFloor request={null} onRequestUsed={() => {}} onOpenDelivery={(o) => calls.push({ open: o })} />
    <ToastHost />
  </div></div>,
);
