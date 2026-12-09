// DEV ONLY: the fixture behind harness/r768-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. Renders the REAL Export manifest window (PalletManifest) on invented
// data. Every call is kept in window.__calls.
import ReactDOM from "react-dom/client";
import PalletManifest from "./components/PalletManifest";
import { ToastHost } from "./components/Toast";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const calls: A[] = [];
(window as unknown as { __calls: A[] }).__calls = calls;

const row = (product: string, variant: string, sku: string, qty: number, listing: number | null, cost: number | null) => ({ key: `s||${product}|${variant}`, product, variant, sku, qty, listing, cost });
const manifest = {
  pallets: 3,
  units: 0,
  rows: [
    row("Acme Runner Black", "9", "AR-9", 6, null, null),
    row("Acme Runner Black", "10", "AR-10", 4, null, null),
    row("Sample mattress pad", "King / Mint", "MP-K", 24, 39.99, 3.47),
    row("Sample mattress pad", "Queen / Mint", "MP-Q", 18, 34.99, 3.47),
    row("Sample mattress pad", "Twin / White", "", 12, null, 3.47),
    row("Sample sleep mask, a name long enough to wrap in a narrow window", "", "", 110, 4.5, 0.82),
  ],
};
manifest.units = manifest.rows.reduce((a, r) => a + r.qty, 0);

(window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown }).__FIXTURE = (cmd, args) => {
  calls.push({ cmd, args });
  if (cmd === "pallet_manifest") return manifest;
  if (cmd === "plugin:dialog|save") return "C:/Invented/Manifest 2026-12-09.xlsx";
  if (cmd === "export_pallet_manifest") return null;
  return null;
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="bg-canvas min-h-screen">
    <PalletManifest ids={["pal-L1-1", "pal-L1-2", "pal-L2-1"]} onClose={() => calls.push({ cmd: "__close" })} />
    <ToastHost />
  </div>,
);
