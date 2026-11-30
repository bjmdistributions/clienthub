// DEV ONLY: the fixture behind r696-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. R-696: one lot taller than the window, so its detail
// drawer has to scroll. Open the card, scroll the drawer, and the white panel must reach the last button.
// Every value is invented.
import ReactDOM from "react-dom/client";
import InventoryView from "./components/InventoryView";
import { ToastHost } from "./components/Toast";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const para = "Mixed women's apparel, first quality, assorted styles, sizes and prints. Packed by style in gaylords, counted at the dock.";
const LOT = {
  id: "lot1", name: "Invented Women's Apparel", description: Array(8).fill(para).join("\n\n"), category: "Apparel",
  quantity: 26479, total_cost: 50310.1, asking_price: 3.9, status: "available", linked_deal_id: null,
  photos_json: JSON.stringify(Array.from({ length: 8 }, (_, i) => `media/fixture/p${i}.jpg`)),
  created_at: "2026-11-30T10:00:00Z", updated_at: "2026-11-30T10:00:00Z", notes: null,
  sent_whatsapp: false, sent_email: false, sent_facebook: false, supplier: "Invented Wholesale",
  location: null, manifest_path: null, price_type: "per_unit", details_json: JSON.stringify({ min_order: 5000 }),
};
(window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown }).__FIXTURE = (cmd) => {
  if (cmd === "employee_me") return { id: "u1", name: "Invented Admin", email: "admin@example.invalid", role: "admin", permissions: ["*"] };
  if (cmd === "list_warehouse_buys") return { stock: [], coming: [] };
  if (cmd === "media_base_dir") return "C:/fixture";
  if (cmd === "list_inventory") return [LOT];
  if (cmd.startsWith("list_")) return [];
  if (cmd.startsWith("get_") || cmd.endsWith("_config")) return {};
  return [];
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="bg-canvas min-h-screen">
    <InventoryView />
    <ToastHost />
  </div>
);
