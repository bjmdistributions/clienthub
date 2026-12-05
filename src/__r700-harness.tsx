// DEV ONLY: the fixture behind harness/r700-harness.html. Nothing in the app imports this and index.html
// does not reference the page, so it never reaches a build. R-700: the Inventory page as a list, with a
// lot in every state a row can show (reduced, custom price, to fix, stale, timed, sold, unavailable).
// Every value is invented.
import ReactDOM from "react-dom/client";
import InventoryView from "./components/InventoryView";
import { ToastHost } from "./components/Toast";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
const lot = (id: string, name: string, o: A = {}, det: A = {}) => ({
  id, name, description: "", category: "Home goods", quantity: 1240, total_cost: 4.5, asking_price: 6.5,
  status: "available", linked_deal_id: null, photos_json: "[]", created_at: day(1), updated_at: day(1), notes: null,
  sent_whatsapp: false, sent_email: false, sent_facebook: false, supplier: "Invented Returns Co", location: "Dallas, TX",
  manifest_path: null, price_type: "per_unit", ...o, details_json: JSON.stringify(det),
});
const LOTS = [
  lot("a", "Mixed kitchen small appliances", { sent_whatsapp: true, sent_email: true, manifest_path: "m.xlsx" }, { pallets: 8, expire_days: 7, tags: ["Shelf pulls", "Brand mix", "Boxed"] }),
  lot("b", "Women's activewear, assorted sizes and a much longer name than the column has room for", { category: "Apparel", quantity: 3600, total_cost: 1.5, asking_price: 2.25, updated_at: day(9), created_at: day(9) }, { pallets: 12, moq: 500 }),
  lot("c", "Cordless tool kits, shelf pulls", { category: "Tools", status: "reserved", quantity: 420, total_cost: 28, asking_price: 38, sent_whatsapp: true }, { pallets: 4, prev_price: 44 }),
  lot("d", "Bluetooth speakers, customer returns", { category: "", supplier: "", location: null, quantity: 900, total_cost: 0, asking_price: 0 }, {}),
  lot("e", "Bedding and bath truckload", { price_type: "custom", quantity: 26, total_cost: 0, asking_price: 0, sent_email: true }, { price_text: "Call for price", pallets: 26 }),
  lot("f", "Children's toys, mixed case packs", { category: "Toys", status: "sold", quantity: 2100, total_cost: 2.2, asking_price: 3.1, sent_whatsapp: true, sent_email: true, sent_facebook: true }, {}),
  lot("g", "Patio furniture sets", { status: "archived", quantity: 64, total_cost: 105, asking_price: 145 }, { pallets: 16 }),
  lot("h", "Men's denim, first quality", { category: "Apparel", price_type: "total", quantity: 1800, total_cost: 9900, asking_price: 13950, sent_facebook: true }, { pallets: 9, qty_approx: true }),
];
(window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown }).__FIXTURE = (cmd) => {
  if (cmd === "employee_me") return { id: "u1", name: "Invented Admin", email: "admin@example.invalid", role: "admin", permissions: ["*"] };
  if (cmd === "list_warehouse_buys") return { stock: [], coming: [] };
  if (cmd === "media_base_dir") return "C:/fixture";
  if (cmd === "list_inventory") return LOTS;
  if (cmd === "get_newsletter_product_template") return { intro: "New lots this week.", outro: "Reply to this email to buy.", lot_format: "{title}: {units} units, {price_per_unit}" };
  if (cmd.startsWith("list_")) return [];
  if (cmd.startsWith("get_") || cmd.endsWith("_config")) return {};
  return [];
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="bg-canvas min-h-screen p-6">
    <InventoryView />
    <ToastHost />
  </div>
);
