// DEV ONLY: the fixture behind r697-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. R-697: New invoice, Lines from a file, and the sheet
// opens as if an invented supplier's invoice had been dropped. Every value is invented.
import ReactDOM from "react-dom/client";
import InvoicesView from "./components/InvoicesView";
import { ToastHost } from "./components/Toast";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const SHEET = [
  ["Invented Supply Co.", "", "", "", ""],
  ["Invoice 1042", "", "", "", ""],
  ["", "", "", "", ""],
  ["Item", "SKU", "Qty", "Unit price", "Amount"],
  ["Stainless water bottles 24oz", "WB-24", "120", "$4.25", "$510.00"],
  ["Insulated lunch bags", "LB-10", "60", "$3.10", "$186.00"],
  ["Ceramic mugs, assorted", "CM-12", "240", "$1.15", "$276.00"],
  ["Kitchen towels 3 pack", "KT-3", "96", "$2.40", "$230.40"],
  ["Pallet wrap and handling", "", "", "", "$45.00"],
  ["", "", "", "", ""],
  ["Subtotal", "", "", "", "$1,247.40"],
];
(window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown }).__FIXTURE = (cmd) => {
  if (cmd === "employee_me") return { id: "u1", name: "Invented Admin", email: "admin@example.invalid", role: "admin", permissions: ["*"] };
  if (cmd === "list_clients") return [{ id: "c1", name: "Invented Buyer LLC", email: "buyer@example.invalid" }];
  if (cmd === "plugin:dialog|open") return "C:/fixture/Invented Supply invoice 1042.xlsx";
  if (cmd === "manifest_grid") return [{ name: "Invoice", rows: SHEET }];
  if (cmd === "list_warehouse_buys") return { purchases: [] };
  if (cmd === "get_policy_clause_settings") return { notice_24h_enabled: false, notice_24h_text: "", return_policy_enabled: false, return_policy_text: "" };
  if (cmd.startsWith("list_")) return [];
  if (cmd.startsWith("get_") || cmd.endsWith("_config")) return null;
  return [];
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="bg-canvas min-h-screen p-6">
    <InvoicesView />
    <ToastHost />
  </div>
);
