import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import StatusPill from "./StatusPill";
import { Button, PageActions, Tabs } from "./ui";
import BuysView from "./BuysView";
import { api, Lot, Deal, ParsedLoad, Client, LotDetails, LotOption, LotPriceTier, LotVariant, CompanyInfo, StorefrontConfig, Offer, FbStatus, LotMatch } from "../lib/api";
import { fmtAmount } from "../lib/format";
import { formatLocation, parseLocation, isCanonicalLocation } from "../lib/location";
import { categoryMenu, isPicked, toggleCategory, lotCategories } from "../lib/categories";
import { lotUnitPrice, priceTiers, palletPrice, lotPriceBlock } from "../lib/price";
import { lotTags, lotSku, dedupeTags, suggestTags, toggleTag, isTagged } from "../lib/tags";
import { MAX_EXPIRE_DAYS, timeLeft } from "../lib/lotTimer";
import LocationField from "./LocationField";
import LocationCleanup from "./LocationCleanup";
import LotImport from "./LotImport";
import LotBulkEdit from "./LotBulkEdit";
import type { LotDraft } from "../lib/lotImport";
import { buildNewsletterBody, LotBlockInput } from "../lib/newsletter";
import { Plus, X, Package, ChevronDown, Link2, Upload, Clipboard, FileDown, Image, ChevronLeft, ChevronRight, MessageCircle, Mail, DollarSign, Ban, Trash2, RefreshCw, Check, Send, FileText, MoreVertical, MoreHorizontal, Search, Users, Pencil, RotateCcw, RotateCw, Copy, Lock, ExternalLink, GitBranch, Facebook, MapPin, FileSpreadsheet, Clock, EyeOff } from "lucide-react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { toast } from "./Toast";
import { copyText, COPY_FAILED } from "../lib/clipboard";
import NumberInput from "./NumberInput";
import { FromPicker, useSendFromOptions } from "./FromPicker";
import { EclipseWhatsappLoadsButton } from "./companion/EclipseWhatsappLoadsModal";
import { agentApi } from "../lib/agentApi";
import { CompanionAvatar } from "./companion/CompanionAvatar";

type StatusFilter = "all" | "available" | "reserved" | "sold" | "archived";
type SortKey = "newest" | "profit" | "margin" | "value" | "stale";

// A lot goes "stale" and should be renewed once it's been STALE_DAYS since it last
// changed. There's no dedicated last_blasted_at, so updated_at is the proxy. R-371:
// the same 5 days, and the same clock, the server asks "Renew or mark sold" on
// (clienthub-api STALE_LISTING_DAYS), so this chip and the bell agree.
const STALE_DAYS = 5;
const daysSince = (iso: string) => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return 0;
  return Math.floor((Date.now() - t) / 86_400_000);
};
const isStale = (lot: Lot) => lot.status === "available" && daysSince(lot.updated_at) >= STALE_DAYS;

// Per-pallet pricing. Suppliers quote "$1,500 A PALLET, 20 PALLETS" — the lot stores the
// multiplied-out $30,000 in asking_price (price_type "total"), exactly as qty_basis does
// for quantity, so every existing value/profit sum stays right. These two helpers are the
// only place the quoted figure is turned back into something to display.
// "9,000–10,000 units" when a per-pallet range was quoted, "20,000+ units" when the count
// is only a floor (R-247), else the plain total. A quoted range is the more specific
// statement, so it wins over the "+".
const unitsLabel = (lot: Lot, det: LotDetails) => {
  const lo = det.qty_per_pallet ?? 0, hi = det.qty_per_pallet_max ?? 0, pallets = det.pallets ?? 0;
  const ranged = det.qty_basis === "per_pallet" && hi > lo && pallets > 0;
  return ranged
    ? `${lot.quantity.toLocaleString()} to ${(hi * pallets).toLocaleString()} units`
    : `${lot.quantity.toLocaleString()}${det.qty_approx ? "+" : ""} units`;
};

const lotTone = (s: string): "success" | "neutral" | "warning" => (s === "available" ? "success" : s === "archived" ? "warning" : "neutral");
// Pill tokens for a deal stage — negotiating leans on the accent, earlier stages
// read as informational. Shared by the link picker and the linked-deal row.
const dealStageColor = (s: string) => s === "negotiating" ? "bg-accent/10 text-accent" : "bg-info-bg text-info-ink";
const dealStageLabel = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const inp = "border border-line px-3 h-9 rounded-lg text-[13px] w-full focus:outline-none focus:border-ink transition-colors";
// Grid-cell input WITHOUT w-full — for side-by-side boxes whose width comes from an
// explicit class (the old form's w-full fought flex/fixed widths and collapsed boxes).
const cellInp = "border border-line rounded-lg h-9 px-2.5 text-[13px] focus:outline-none focus:border-ink transition-colors";

// ── Variant pricing (R-232) ──────────────────────────────────────────────────
// A variant's price is ALWAYS PER UNIT. It is not a second price_type and there is
// nothing to migrate: measured 2026-09-03, no lot in the field carried a variant price
// at all, so the meaning was free to state rather than inherit.
//
// Two consequences the display must honour, and both were wrong before:
//   * `qty` is OPTIONAL. "This size costs this much, ask for counts" is a legitimate row
//     and must never render as "0 units" — that is the thing custom price text existed
//     to explain.
//   * a blank price falls back to the LOT's unit price, so a size priced like the rest
//     needs no entry, and a `total`-priced lot divides by quantity to get there.
const variantUnitPrice = (v: LotVariant, lot: Lot) =>
  v.price != null && v.price > 0 ? v.price : lotUnitPrice(lot);


// A lot's "needs attention" list: missing info a buyer would expect, plus media that
// hasn't fully synced (a photo missing on this device, or still uploading to the server).
type MediaIssue = { missing_local: boolean; pending_upload: boolean };
function lotWarnings(lot: Lot, issue?: MediaIssue): string[] {
  const w: string[] = [];
  let photos: string[] = [];
  try { photos = JSON.parse(lot.photos_json || "[]") ?? []; } catch { photos = []; }
  let details: any = {};
  try { details = JSON.parse(lot.details_json || "{}") ?? {}; } catch { details = {}; }
  if (photos.length === 0) w.push("No photos");
  const hasPrice = lot.asking_price > 0 || (lot.price_type === "custom" && !!details.price_text)
    || (Array.isArray(details.variants) && details.variants.some((v: any) => v && v.price > 0))
    || (Array.isArray(details.price_tiers) && details.price_tiers.some((t: any) => t && t.price > 0));
  if (!hasPrice) w.push("No price set");
  if (!(lot.category || "").trim()) w.push("No category");
  if (issue?.missing_local) w.push("Photos haven’t synced to this device");
  if (issue?.pending_upload) w.push("Photos still uploading to your devices");
  return w;
}
// Common wholesale/liquidation conditions offered as quick-picks (free text still allowed).
const CONDITIONS = ["New", "Open box", "Refurbished", "Customer returns", "Shelf pulls", "Overstock", "Salvage / damaged", "Mixed"];

// ── Scoped motion (respects prefers-reduced-motion) ─────────────────────────
// Kept local so it doesn't touch global CSS. Standard easing/durations only.
const INV_MOTION_CSS = `
@keyframes invRise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes invFade { from { opacity: 0; } to { opacity: 1; } }
.inv-rise { animation: invRise 0.2s cubic-bezier(0.16,1,0.3,1) both; }
.inv-fade { animation: invFade 0.2s cubic-bezier(0.16,1,0.3,1) both; }
.inv-slideover { transition: transform 0.2s cubic-bezier(0.16,1,0.3,1); }
@keyframes invDrawer { from { opacity: 0; transform: translateX(16px); } to { opacity: 1; transform: none; } }
.inv-drawer { animation: invDrawer 0.24s cubic-bezier(0.16,1,0.3,1) both; }
@media (prefers-reduced-motion: reduce) {
  .inv-rise { animation: invFade 0.2s ease both; }
  .inv-drawer { animation: invFade 0.2s ease both; }
  .inv-slideover { transition: none; }
  .inv-photo-zoom { transform: none !important; }
}
`;

// Photos are stored as device-independent relative paths ("media/<uuid>.jpg")
// inside the synced folder. Legacy absolute paths are passed through as-is.
const isAbsPath = (p: string) => /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("/") || p.startsWith("\\\\");
// Normalize backslashes so a Windows base ("C:\…\sync") + a forward-slash relative
// photo path don't produce a mixed-separator path that convertFileSrc mishandles.
// Tolerates a falsy path (a stale index after photos shrink) instead of throwing.
const resolvePhoto = (p: string, base: string) => {
  if (!p) return "";
  return (isAbsPath(p) || !base) ? p.replace(/\\/g, "/") : `${base.replace(/\\/g, "/")}/${p}`;
};

// A background media download writes the byte to disk but a re-render with the SAME
// <img src> won't re-request a URL that already 404'd this session. Bumping this
// module-level counter (on an `inventory-media-updated` event) and appending it as a
// cache-buster forces every photo to re-fetch, so newly-arrived images appear live
// instead of staying blank until the tab is reopened. It's a plain module var read at
// render time, so no prop-threading through LotRow/LotDetail/LotForm is needed.
let mediaBust = 0;
const photoSrc = (p: string, base: string): string => {
  const u = convertFileSrc(resolvePhoto(p, base));
  return mediaBust ? `${u}${u.includes("?") ? "&" : "?"}mv=${mediaBust}` : u;
};

// Close a popover when clicking outside its container or pressing Escape.
function useDismiss(ref: React.RefObject<HTMLElement>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, close, ref]);
}

/** R-488: the Warehouse's products and deliveries, folded or open (remembered on this device). */
function InWarehouse() {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem("inventory_warehouse_open") !== "0"; } catch { return true; } });
  const flip = () => { const v = !open; setOpen(v); try { localStorage.setItem("inventory_warehouse_open", v ? "1" : "0"); } catch { /* ignore */ } };
  return (
    <div className="mb-4">
      <button onClick={flip} className="flex items-center gap-1.5 text-[14px] font-medium text-ink mb-2">
        <ChevronDown size={14} className={`text-muted transition-transform duration-[130ms] ${open ? "" : "-rotate-90"}`} /> In the warehouse
      </button>
      {open && <BuysView compact />}
    </div>
  );
}

type DraftDetails = LotDetails & {
  no_blast?: number;
  no_blast_reason?: string;
  source?: { draft_id?: string; contact_name?: string; contact_phone?: string; contact_email?: string; contact_role?: string };
};
function draftDetails(lot: Lot): DraftDetails {
  try { return JSON.parse(lot.details_json || "{}") ?? {}; } catch { return {}; }
}

export default function InventoryView() {
  const [lots, setLots] = useState<Lot[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [staleModal, setStaleModal] = useState<{ id: string; name: string; status: string }[] | null>(null);
  const [staleBusy, setStaleBusy] = useState(false);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Lot | null>(null);
  const [prefill, setPrefill] = useState<Partial<Lot> | null>(null);
  const [prefillQueue, setPrefillQueue] = useState<Partial<Lot>[]>([]); // remaining pasted loads to step through
  const [prefillSeq, setPrefillSeq] = useState(0);                       // bumps to remount LotForm per queued load
  const [prefillTotal, setPrefillTotal] = useState(0);                   // how many loads this paste produced, for "load 2 of 5"
  const [prefillFrom, setPrefillFrom] = useState<"paste" | "split">("paste"); // what produced the batch, for the form's label
  const [pasting, setPasting] = useState(false);
  const [importing, setImporting] = useState(false); // R-557: lots from a spreadsheet
  const [blastLot, setBlastLot] = useState<Lot | null>(null);
  const [showSold, setShowSold] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [linkModal, setLinkModal] = useState<string | null>(null);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [clients, setClients] = useState<Client[]>([]);

  // Toolbar state
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [sort, setSort] = useState<SortKey>("newest");
  const [renewOnly, setRenewOnly] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [sentFilter, setSentFilter] = useState<"any" | "email" | "whatsapp" | "facebook" | "none">("any");
  const [sortOpen, setSortOpen] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false); // header overflow menu
  const overflowRef = useRef<HTMLDivElement>(null);
  const sortRef = useRef<HTMLDivElement>(null);
  useDismiss(overflowRef, overflowOpen, () => setOverflowOpen(false));
  useDismiss(sortRef, sortOpen, () => setSortOpen(false));
  useEffect(() => { const t = setTimeout(() => setDebounced(search.trim().toLowerCase()), 120); return () => clearTimeout(t); }, [search]);

  const [suppliers, setSuppliers] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [mediaBase, setMediaBase] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [storefront, setStorefront] = useState<StorefrontConfig | null>(null);
  const [mediaIssues, setMediaIssues] = useState<Record<string, MediaIssue>>({});
  const [attentionOnly, setAttentionOnly] = useState(false);
  // R-810: lots that may not be blasted have their own tab and are left out of the others.
  const [noBlastOnly, setNoBlastOnly] = useState(false);
  const isNoBlast = (l: Lot) => !!draftDetails(l).no_blast;
  const [fbLot, setFbLot] = useState<Lot | null>(null); // lot whose "Post to Facebook" compose is open
  const [locFixOpen, setLocFixOpen] = useState(false);
  const [locFixCount, setLocFixCount] = useState(0);
  const loadOffers = () => api.listOffers().then(setOffers).catch(() => {});
  // The BANNER counts only malformed values. A bare state code ("LA") is well-formed,
  // so it must not nag forever — the cleanup screen still lists it for confirmation,
  // but a lot genuinely shipping from Louisiana shouldn't keep raising a flag.
  const loadLocIssues = () => api.listLotLocations()
    .then((gs) => setLocFixCount(gs.filter((g) => !isCanonicalLocation(g.value)).length))
    .catch(() => {});
  const loadIssues = () => api.listMediaSyncIssues()
    .then((rows) => setMediaIssues(Object.fromEntries(rows.map((r) => [r.lot_id, { missing_local: r.missing_local, pending_upload: r.pending_upload }]))))
    .catch(() => {});
  const load = async () => { const l = await api.listInventory(); setLots(l); loadOffers(); loadIssues(); loadLocIssues(); };
  const checkStaleLots = async () => {
    setStaleBusy(true);
    try {
      const stale = await api.listStaleServerLots();
      if (stale.length === 0) toast("Everything's in sync, no removed lots to clean up.");
      else setStaleModal(stale);
    } catch (e: any) { toast(String(e), "error"); }
    setStaleBusy(false);
  };
  const pruneStale = async () => {
    if (!staleModal) return;
    setStaleBusy(true);
    try {
      const n = await api.deleteLots(staleModal.map((s) => s.id));
      toast(`Cleaned up ${n} removed lot${n !== 1 ? "s" : ""}. They'll drop off mobile shortly.`);
      setStaleModal(null);
      load();
    } catch (e: any) { toast(String(e), "error"); }
    setStaleBusy(false);
  };
  useEffect(() => {
    load();
    api.listSuppliers().then((s) => setSuppliers(s.map((x) => x.name).filter(Boolean))).catch(() => {});
    api.listCategories().then((cs) => setCategories(cs.map((c) => c.label).filter(Boolean))).catch(() => {});
    api.mediaBaseDir().then(setMediaBase).catch(() => {});
    api.getStorefrontConfig().then(setStorefront).catch(() => {});
    api.listDeals().then(setDeals).catch(() => {});
    api.listClients().then(setClients).catch(() => {});
  }, []);
  // The standalone Manifest analyzer (its own tab) sends a lot here via this event: open
  // a new lot form prefilled with the manifest's numbers, carrying the manifest summary in
  // details_json so it persists to the lot and shows on the storefront.
  useEffect(() => {
    const toPrefill = (d: any) => ({
      name: d.name,
      category: d.category,
      quantity: d.quantity ?? 1,
      total_cost: d.total_cost ?? 0,
      asking_price: d.asking_price,
      price_type: d.price_type ?? "total",
      details_json: d.details ? JSON.stringify(d.details) : d.manifest ? JSON.stringify({ manifest: d.manifest }) : undefined,
      // R-379: a split's own manifest file and photos, attached when the lot saves.
      manifest_file: d.manifest_file,
      photo_paths: d.photo_paths,
      // R-564: the saved manifest this lot came from; linked back once the lot saves.
      manifest_id: d.manifest_id,
      // R-569: a delivery's listing.
      location: d.location,
      description: d.description,
    } as Partial<Lot>);
    const apply = (d: any) => {
      // R-569: Open listing on a delivery opens the lot already made from it.
      if (d.open_id) { setOpenId(String(d.open_id)); return; }
      setEditing(null);
      // A manifest split sends one lot per split, stepped through like a pasted batch.
      if (Array.isArray(d.lots) && d.lots.length > 0) {
        const pfs = d.lots.map(toPrefill);
        setPrefill(pfs[0]); setPrefillQueue(pfs.slice(1)); setPrefillTotal(pfs.length); setPrefillFrom("split");
      } else {
        setPrefill(toPrefill(d)); setPrefillQueue([]); setPrefillTotal(0);
      }
      setPrefillSeq((s) => s + 1);
      setShowForm(true);
    };
    const onPrefill = (e: Event) => { sessionStorage.removeItem("inventory_prefill_lot"); apply((e as CustomEvent).detail || {}); };
    // The analyzer sends and then switches to this tab, and this screen is only mounted
    // while its tab is open, so the event alone lands on nothing. The sender leaves the
    // same detail in sessionStorage (as the newsletter hand-off does) for this to pick up.
    try {
      const waiting = sessionStorage.getItem("inventory_prefill_lot");
      if (waiting) { sessionStorage.removeItem("inventory_prefill_lot"); apply(JSON.parse(waiting)); }
    } catch { /* a bad payload opens nothing rather than breaking the screen */ }
    window.addEventListener("inventory-prefill-lot", onPrefill as EventListener);
    return () => window.removeEventListener("inventory-prefill-lot", onPrefill as EventListener);
  }, []);
  // R-744: a lot shared in a team message opens here once the lots are read.
  const [openId, setOpenId] = useState<string | null>(() => {
    try { const id = sessionStorage.getItem("inventory_open_lot"); if (id) sessionStorage.removeItem("inventory_open_lot"); return id; } catch { return null; }
  });
  useEffect(() => {
    const lot = openId ? lots.find((l) => l.id === openId) : undefined;
    if (lot) { setOpenId(null); setEditing(lot); setShowForm(true); }
  }, [openId, lots]);
  // Re-read inventory when a background sync lands so remote row edits AND freshly
  // downloaded photos appear live in the open view (previously they only showed after
  // reopening the tab). `inventory-media-updated` fires when the reconcile pulls image
  // bytes — bump the cache-buster so already-blank <img> elements actually re-fetch.
  useEffect(() => {
    let active = true;
    const subs: Array<() => void> = [];
    (async () => {
      // Bump the media cache-buster on any applied sync too — covers legacy lots whose
      // photo was replaced under the same filename before uploads used unique names.
      const a = await listen("netsync-applied", () => { mediaBust++; load(); });
      const b = await listen("inventory-media-updated", () => { mediaBust++; load(); });
      if (!active) { a(); b(); return; }
      subs.push(a, b);
    })();
    return () => { active = false; subs.forEach((u) => u()); };
  }, []);
  // Live storefront link (null unless the storefront is on) — powers the header bar
  // and the per-lot "copy storefront link" actions.
  const storeUrl = storefront?.enabled ? (storefront.url ?? null) : null;
  const copyStoreLink = (lotId?: string) => {
    if (!storeUrl) return;
    const link = lotId ? `${storeUrl}?lot=${lotId}` : storeUrl;
    copyText(link).then((ok) => { if (ok) toast("Link copied"); else toast(COPY_FAILED, "error"); });
  };
  // Open the product's storefront listing in the browser (the buyer-facing page).
  const openStoreLink = (lotId?: string) => {
    if (!storeUrl) return;
    const link = lotId ? `${storeUrl}?lot=${lotId}` : storeUrl;
    api.openExternal(link).catch(() => {});
  };
  // Category suggestions = the org's managed categories (buyer segments) plus any
  // category already used on a lot, so picking one keeps blasts aligned to a segment.
  const categoryOptions = Array.from(new Set([
    ...categories,
    ...lots.flatMap((l) => lotCategories(l.details_json, l.category)),
  ])).sort((a, b) => a.localeCompare(b));
  // Every brand / style tag in use, for the filter and for detection on new lots.
  const tagOptions = dedupeTags(lots.flatMap((l) => lotTags(l.details_json))).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

  const setStatus = async (lot: Lot, status: string) => {
    try { await api.setLotStatus(lot.id, status); load(); }
    catch (e: any) { toast(String(e), "error"); }
  };

  // Renew = refresh the listing's freshness only. update_lot always bumps
  // updated_at server-side (which clears the stale flag) and sends no email —
  // that's deliberately separate from the Blast action, which emails buyers.
  const renewLot = async (lot: Lot) => {
    try { await api.updateLot(lot.id, {}); toast("Renewed, freshness reset."); load(); }
    catch (e: any) { toast(String(e), "error"); }
  };

  // Toggle the "sent on WhatsApp / email" flags right from the card.
  // Optimistic update for snappy UX, then persist (and sync).
  const toggleSent = async (lot: Lot, channel: "whatsapp" | "email" | "facebook") => {
    const prop = channel === "whatsapp" ? "sent_whatsapp" : channel === "email" ? "sent_email" : "sent_facebook"; // Lot property (snake)
    const arg  = channel === "whatsapp" ? "sentWhatsapp" : channel === "email" ? "sentEmail" : "sentFacebook";    // Tauri arg (camel)
    const next = !lot[prop];
    setLots((prev) => prev.map((l) => (l.id === lot.id ? { ...l, [prop]: next } : l)));
    try { await api.updateLot(lot.id, { [arg]: next }); }
    catch (e: any) { toast(String(e), "error"); load(); }
  };

  const openLink = async (lotId: string) => {
    setLinkModal(lotId);
    try { setDeals(await api.listDeals()); } catch {}
  };

  // ── Multi-select / bulk actions ──
  // R-700: there is no select mode. Every row carries its tick box, and the actions act on `picked`
  // (declared below, after the filters): the ticked lots that are in the list right now, so a lot
  // ticked under one tab is never changed or deleted from another tab where it cannot be seen.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkEditing, setBulkEditing] = useState(false);
  const toggleSelect = (id: string) => setSelected((prev) => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n;
  });
  const exitSelect = () => setSelected(new Set());

  const deleteOne = async (lot: Lot) => {
    if (!confirm(`Delete "${lot.name}"? This cannot be undone.`)) return;
    try { await api.deleteLot(lot.id); setDetailId(null); load(); } catch (e: any) { toast(String(e), "error"); }
  };
  const bulkDelete = async () => {
    if (picked.length === 0) return;
    if (!confirm(`Delete ${picked.length} selected lot${picked.length !== 1 ? "s" : ""}? This cannot be undone.`)) return;
    try { await api.deleteLots(picked.map((l) => l.id)); exitSelect(); load(); } catch (e: any) { toast(String(e), "error"); }
  };
  const bulkStatus = async (status: string) => {
    if (picked.length === 0) return;
    try { for (const { id } of picked) await api.setLotStatus(id, status); exitSelect(); load(); } catch (e: any) { toast(String(e), "error"); }
  };
  // R-714: lots made from a pallet count wait off the storefront; this puts the ticked ones on (and starts their
  // clock again) or takes them off. A lot with no price goes on too, but says so first.
  const heldOff = (l: Lot) => { try { return !!(JSON.parse(l.details_json || "{}") as LotDetails)?.off_site; } catch { return false; } };
  const bulkOnSite = async (on: boolean) => {
    const these = picked.filter((l) => heldOff(l) === on);
    if (these.length === 0) { toast(on ? "Those are already on the storefront" : "Those are already off the storefront"); return; }
    const unpriced = on ? these.filter((l) => l.price_type !== "custom" && !(l.asking_price > 0)).length : 0;
    if (unpriced > 0 && !confirm(`${unpriced} of these ${unpriced === 1 ? "has" : "have"} no price yet and will show on the storefront without one. Send anyway?`)) return;
    try {
      await api.bulkEditLots(these.map((l) => l.id), { on_site: on });
      toast(`${these.length} ${these.length === 1 ? "lot" : "lots"} ${on ? "on" : "off"} the storefront`);
      exitSelect(); load();
    } catch (e: any) { toast(String(e), "error"); }
  };
  const bulkSent = async (channel: "whatsapp" | "email" | "facebook", val: boolean) => {
    if (picked.length === 0) return;
    const arg = channel === "whatsapp" ? "sentWhatsapp" : channel === "email" ? "sentEmail" : "sentFacebook";
    try { for (const { id } of picked) await api.updateLot(id, { [arg]: val }); exitSelect(); load(); } catch (e: any) { toast(String(e), "error"); }
  };
  // Build a per-lot newsletter block input from a lot: per-unit price (per_unit lots, or
  // computed for total lots), a fixed/custom price line only when listed, and the exact
  // storefront product URL.
  const lotToBlockInput = (l: Lot): LotBlockInput => {
    const qty = l.quantity || 0;
    const isTotal = l.price_type === "total";
    const isCustom = l.price_type === "custom";
    const det: LotDetails = (() => { try { return (JSON.parse(l.details_json || "{}") as LotDetails) ?? {}; } catch { return {} as LotDetails; } })();
    const priceText = isCustom ? (det.price_text || "") : "";
    const perUnit = isCustom ? 0 : (isTotal && qty > 0 ? l.asking_price / qty : l.asking_price);
    const pallet = palletPrice(det);
    let price = "";
    if (isCustom) price = priceText;
    // A per-pallet lot leads with the pallet price — that is what the supplier quoted
    // and what a buyer buys in.
    else if (pallet) price = `${fmtAmount(pallet.perPallet)} per pallet · ${fmtAmount(l.asking_price)} for the lot`;
    else if (isTotal && l.asking_price > 0) price = `${fmtAmount(l.asking_price)} for the lot`;
    return {
      title: l.name,
      units: qty,
      pricePerUnit: perUnit > 0 ? `${fmtAmount(perUnit)}/unit` : "",
      price,
      link: storeUrl ? `${storeUrl}?lot=${l.id}` : "",
    };
  };
  // "Send to newsletter": build the body from the editable template + selected lots,
  // preselect buyers in those categories, and drop the user into the Newsletter screen
  // with everything preloaded (mirrors the Clients-view "Email" bulk action).
  const sendToNewsletter = async (chosen: Lot[]) => {
    if (!chosen.length) return;
    try {
      const tmpl = await api.getNewsletterProductTemplate();
      const body = buildNewsletterBody(tmpl, chosen.map(lotToBlockInput));
      const subject = `New inventory: ${chosen.length} lot${chosen.length !== 1 ? "s" : ""}`;
      // Audience: the selected lots' categories, handed over as the Newsletter's category
      // filter so it counts buyers the same way its own chips do (R-297 — matching the whole
      // category string here missed every buyer with more than one). Each lot's FULL list:
      // details_json.categories plus the legacy singular field.
      const cats = [...new Set(
        chosen.flatMap((l) => {
          const det: LotDetails = (() => { try { return (JSON.parse(l.details_json || "{}") as LotDetails) ?? {}; } catch { return {} as LotDetails; } })();
          return [...(det.categories ?? []), ...(l.category ? [l.category] : [])];
        }).map((c) => c.trim()).filter(Boolean)
      )];
      sessionStorage.setItem("newsletter_preselect_categories", JSON.stringify(cats));
      sessionStorage.setItem("newsletter_prefill_content", JSON.stringify({ subject, body }));
      // R-702: the Newsletter screen ticks these lots Emailed when the newsletter goes out.
      sessionStorage.setItem("newsletter_lot_ids", JSON.stringify(chosen.map((l) => l.id)));
      exitSelect();
      window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "newsletter" }));
    } catch (e: any) { toast(String(e), "error"); }
  };
  const resync = async () => {
    try { const n = await api.resyncInventory(); toast(`Re-synced ${n} lot${n !== 1 ? "s" : ""} to your devices`); }
    catch (e: any) { toast(String(e), "error"); }
  };
  const [photoSyncBusy, setPhotoSyncBusy] = useState(false);
  const syncPhotos = async () => {
    setPhotoSyncBusy(true);
    try {
      const r = await api.reconcileInventoryMedia();
      const parts = [];
      if (r.downloaded) parts.push(`pulled ${r.downloaded}`);
      if (r.uploaded) parts.push(`uploaded ${r.uploaded}`);
      toast(parts.length ? `Photos synced: ${parts.join(", ")}` : "Photos already in sync");
      if (r.downloaded) { mediaBust++; load(); }
    } catch (e: any) { toast(String(e), "error"); }
    setPhotoSyncBusy(false);
  };

  // Custom-priced lots have no numeric ask, so every ask/profit/margin helper
  // returns a neutral zero/dash for them — the display never renders those lines.
  const unitCost = (lot: Lot) => lot.price_type === "total" && lot.quantity > 0 ? lot.total_cost / lot.quantity : lot.total_cost;
  const unitAsk = (lot: Lot) => lot.price_type === "custom" ? 0 : lot.price_type === "total" && lot.quantity > 0 ? lot.asking_price / lot.quantity : lot.asking_price;
  const margin = (lot: Lot) => lot.price_type === "custom" ? "-" : unitCost(lot) > 0 ? `${(((unitAsk(lot) - unitCost(lot)) / unitCost(lot)) * 100).toFixed(0)}%` : "-";
  const marginPct = (lot: Lot) => lot.price_type === "custom" ? 0 : unitCost(lot) > 0 ? ((unitAsk(lot) - unitCost(lot)) / unitCost(lot)) * 100 : 0;
  const totalProfit = (lot: Lot) => lot.price_type === "custom" ? 0 : lot.price_type === "total" ? lot.asking_price - lot.total_cost : (lot.asking_price - lot.total_cost) * lot.quantity;
  const totalAsk = (lot: Lot) => lot.price_type === "custom" ? 0 : lot.price_type === "per_unit" ? lot.asking_price * lot.quantity : lot.asking_price;
  const totalCostAll = (lot: Lot) => lot.price_type === "per_unit" ? lot.total_cost * lot.quantity : lot.total_cost;

  // "All" hides sold/archived unless the include-toggle is on, so its count must
  // match what's actually visible — otherwise it shows e.g. "2" with an empty list.
  const includeDone = showSold && showArchived; // single "include sold & archived" toggle drives both
  const publicLots = lots.filter(l => !isNoBlast(l));
  const visibleStatus = (l: Lot) => includeDone || (l.status !== "sold" && l.status !== "archived");
  const visibleUnderAll = publicLots.filter(visibleStatus).length;
  const counts = { all: visibleUnderAll, available: publicLots.filter(l => l.status === "available").length, reserved: publicLots.filter(l => l.status === "reserved").length, sold: publicLots.filter(l => l.status === "sold").length, archived: publicLots.filter(l => l.status === "archived").length };
  const privateLots = lots.filter(l => isNoBlast(l) && visibleStatus(l));
  const summaryLots = noBlastOnly ? privateLots : publicLots.filter(visibleStatus);
  const totalUnits = summaryLots.reduce((sum, l) => sum + (l.quantity || 0), 0);
  const newOffers = offers.filter((o) => o.status === "new");
  const newOfferByLot = newOffers.reduce((m, o) => { m[o.lot_id] = (m[o.lot_id] || 0) + 1; return m; }, {} as Record<string, number>);
  const totalValue = summaryLots.reduce((sum, l) => sum + totalAsk(l), 0); // Σ total ask across all lots
  const staleCount = publicLots.filter(isStale).length;

  const matchesSearch = (l: Lot) => {
    if (!debounced) return true;
    return [l.name, lotSku(l.details_json), l.supplier, draftDetails(l).source?.contact_name, l.category, l.location, l.notes, ...lotTags(l.details_json)]
      .some((f) => (f || "").toLowerCase().includes(debounced));
  };
  // Lots with a "needs attention" flag (missing info or unsynced media) — powers the banner + filter.
  // R-567: sold lots are done too, and the count and "Show these" use this one test, so the banner
  // never counts a lot the list then hides (a sold lot was counted but hidden under All).
  const needsAttention = (l: Lot) => l.status !== "sold" && l.status !== "archived" && lotWarnings(l, mediaIssues[l.id]).length > 0;
  const attentionCount = publicLots.filter(needsAttention).length;
  const filtered = lots
    .filter(l => {
      if (noBlastOnly !== isNoBlast(l)) return false;
      if (filter !== "all" && l.status !== filter) return false;
      if (filter === "all" && (l.status === "sold" || l.status === "archived") && !includeDone) return false;
      if (renewOnly && !isStale(l)) return false;
      if (attentionOnly && !needsAttention(l)) return false;
      if (categoryFilter !== "all" && !lotCategories(l.details_json, l.category).includes(categoryFilter)) return false;
      if (tagFilter !== "all" && !isTagged(lotTags(l.details_json), tagFilter)) return false;
      if (sentFilter === "email" && !l.sent_email) return false;
      if (sentFilter === "whatsapp" && !l.sent_whatsapp) return false;
      if (sentFilter === "facebook" && !l.sent_facebook) return false;
      if (sentFilter === "none" && (l.sent_email || l.sent_whatsapp || l.sent_facebook)) return false;
      return matchesSearch(l);
    })
    .sort((a, b) => {
      switch (sort) {
        case "profit": return totalProfit(b) - totalProfit(a);
        case "margin": return marginPct(b) - marginPct(a);
        case "value": return totalAsk(b) - totalAsk(a);
        case "stale": return daysSince(b.updated_at) - daysSince(a.updated_at);
        default: return Date.parse(b.created_at) - Date.parse(a.created_at); // newest
      }
    });

  const handleExportInventory = async () => {
    const path = await saveDialog({ filters: [{ name: "CSV", extensions: ["csv"] }], defaultPath: "inventory.csv" });
    if (!path) return;
    const count = await api.exportInventoryCsv(filter === "all" ? null : filter, path as string);
    toast(`Exported ${count} inventory lot${count !== 1 ? "s" : ""} to CSV`);
  };

  const startAdd = () => { setEditing(null); setPrefill(null); setShowForm(true); };
  // R-702: per category, how many lots it has and which available ones have not been emailed yet ("to send").
  // Counted over every lot, not the filtered list, so a category's number is the same under any tab.
  const needsEmail = (l: Lot) => l.status === "available" && !l.sent_email;
  const catLots = (c: string) => publicLots.filter((l) => lotCategories(l.details_json, l.category).includes(c));
  const categoryChips = categoryOptions
    .map((c) => ({ name: c, total: catLots(c).length, toSend: catLots(c).filter(needsEmail).length }))
    .filter((c) => c.total > 0 || c.name === categoryFilter);
  const catToSend = categoryFilter === "all" ? [] : catLots(categoryFilter).filter(needsEmail);
  // The ticked lots that are in the list as it is filtered now. Every bulk action works on these.
  const picked = filtered.filter((l) => selected.has(l.id));
  // The tab bar is one choice over three older switches: a status, "need renewing", or "to fix".
  const view = noBlastOnly ? "noblast" : attentionOnly ? "fix" : renewOnly ? "renew" : filter;
  const pickView = (id: string) => {
    if (noBlastOnly !== (id === "noblast")) { setCategoryFilter("all"); setSentFilter("any"); exitSelect(); }
    setAttentionOnly(id === "fix"); setRenewOnly(id === "renew"); setNoBlastOnly(id === "noblast");
    setFilter(id === "fix" || id === "renew" || id === "noblast" ? "all" : (id as StatusFilter));
  };
  const clearFilters = () => { setSearch(""); setFilter("all"); setRenewOnly(false); setAttentionOnly(false); setCategoryFilter("all"); setTagFilter("all"); setSentFilter("any"); };

  return (
    <div>
      <style>{INV_MOTION_CSS}</style>

      {/* Band A: the shell draws the title, so the lot count rides as a quiet line and the buttons go in its actions slot */}
      <PageActions>
            <EclipseWhatsappLoadsButton onApplied={load} />
            <Button onClick={() => setPasting(true)} title="Paste a supplier load message: it fills the form for you" icon={<Clipboard size={14} />}>Paste a load</Button>
            <Button onClick={() => setImporting(true)} title="Add many lots at once from a spreadsheet" icon={<FileSpreadsheet size={14} />}>Import</Button>
            <Button variant="ink" onClick={startAdd} icon={<Plus size={14} />}>Add lot</Button>
            {/* Overflow: low-emphasis utilities */}
            <div className="relative" ref={overflowRef}>
              <button onClick={() => setOverflowOpen((o) => !o)} title="More" aria-label="More" className="ui-btn px-0 w-8 justify-center">
                <MoreHorizontal size={16} />
              </button>
              {overflowOpen && (
                <div className="ui-pop right-0 top-9 w-56 inv-fade">
                  <button onClick={() => { setOverflowOpen(false); resync(); }} className="ui-pop-item"><span>Sync to devices</span><RefreshCw size={14} className="text-muted" /></button>
                  <button onClick={() => { setOverflowOpen(false); syncPhotos(); }} disabled={photoSyncBusy} className="ui-pop-item disabled:opacity-50"><span>{photoSyncBusy ? "Syncing photos…" : "Sync photos now"}</span><Image size={14} className="text-muted" /></button>
                  <button onClick={() => { setOverflowOpen(false); checkStaleLots(); }} disabled={staleBusy} className="ui-pop-item disabled:opacity-50"><span>Clean up removed lots</span><Trash2 size={14} className="text-muted" /></button>
                  <button onClick={() => { setOverflowOpen(false); handleExportInventory(); }} className="ui-pop-item"><span>Export CSV</span><FileDown size={14} className="text-muted" /></button>
                </div>
              )}
            </div>
      </PageActions>
      <p className="text-[13px] text-muted mb-4 flex items-center gap-1.5 flex-wrap">
        <span className="text-ink-2 tabular-nums">{summaryLots.length}</span> lots
        <span className="text-faint">·</span>
        <span className="text-ink-2 tabular-nums">{totalUnits.toLocaleString()}</span> units
        <span className="text-faint">·</span>
        <span className="text-ink-2 tabular-nums">{fmtAmount(totalValue)}</span> total value
      </p>

      {/* Storefront link — one calm row; live link when on, quiet hint when off */}
      {storefront && (
        storeUrl ? (
          <>
            <div className="flex flex-wrap items-center gap-3 py-3">
              <Link2 size={14} className="text-muted flex-shrink-0" />
              <span className="ui-label flex-shrink-0">Storefront</span>
              <span className="text-[13px] text-ink-2 truncate min-w-0 flex-1 basis-40" title={storeUrl}>{storeUrl}</span>
              <Button size="sm" icon={<Clipboard size={13} />} onClick={() => copyStoreLink()}>Copy link</Button>
              <Button size="sm" icon={<ExternalLink size={13} />} onClick={() => api.openExternal(storeUrl)}>Open</Button>
            </div>
            <div className="hsep mb-4" />
          </>
        ) : (
          <p className="text-[13px] text-muted flex items-center gap-1.5 mb-4">
            <Link2 size={14} className="text-faint flex-shrink-0" /> Your public storefront is off. Turn it on in Settings → Storefront.
          </p>
        )
      )}

      {/* New buyer offers — surfaced so you don't miss them */}
      {newOffers.length > 0 && (() => {
        const names = Object.keys(newOfferByLot).map((id) => lots.find((l) => l.id === id)?.name).filter(Boolean) as string[];
        const first = names[0] || "a lot";
        return (
          <button
            onClick={() => { const id = Object.keys(newOfferByLot)[0]; if (id) setDetailId(id); }}
            className="w-full flex items-center gap-3 mb-1 rounded-lg px-3 py-2.5 text-left hover:bg-surface-2 transition-colors duration-150">
            <DollarSign size={16} className="text-ink-2 flex-shrink-0" />
            <span className="text-[13px] text-ink min-w-0">
              <span className="font-medium">{newOffers.length} new offer{newOffers.length !== 1 ? "s" : ""}</span>
              <span className="text-muted"> · {first}{names.length > 1 ? ` +${names.length - 1} more` : ""}, review {newOffers.length !== 1 ? "them" : "it"} on the lot</span>
            </span>
          </button>
        );
      })()}

      {/* Locations typed before the field had a state picker — a lot with no state
          can't be placed on the storefront's FOB map. */}
      {locFixCount > 0 && (
        <button
          onClick={() => setLocFixOpen(true)}
          className="w-full flex items-center gap-3 mb-1 rounded-lg px-3 py-2.5 text-left hover:bg-surface-2 transition-colors duration-150">
          <MapPin size={16} className="text-ink-2 flex-shrink-0" />
          <span className="text-[13px] text-ink min-w-0">
            <span className="font-medium">{locFixCount} location{locFixCount !== 1 ? "s" : ""} to tidy up</span>
            <span className="text-muted"> · set a state so these loads show on the storefront map</span>
          </span>
        </button>
      )}

      {/* R-488: the stock in hand, from the Warehouse's own rows, with what each buy cost and made. */}
      <InWarehouse />

      {/* R-700: the page is a list. Tabs choose which lots, then search and filters, then one row per lot.
          Every row has its tick box from the start: there is no select mode to enter first. */}
      <div className="hsep mt-3 mb-4" />
      <Tabs label="Lots" className="mb-3" value={view} onChange={pickView} tabs={[
        { id: "all", label: "All", count: counts.all },
        { id: "available", label: "Available", count: counts.available },
        { id: "reserved", label: "Reserved", count: counts.reserved },
        { id: "sold", label: "Sold", count: counts.sold },
        { id: "archived", label: "Unavailable", count: counts.archived },
        { id: "renew", label: "Need renewing", count: staleCount, countTone: "draft", title: `Available lots not re-shared in over ${STALE_DAYS} days` },
        { id: "fix", label: "To fix", count: attentionCount, countTone: "draft", title: "Missing photos, price, category, or media that hasn’t synced across devices" },
        { id: "noblast", label: "Not for blast", countTone: "urgent", count: privateLots.length, title: "Deals a supplier asked you to keep private. Never on the storefront, WhatsApp, the newsletter or Facebook." },
      ]} />

      {/* R-702: categories are buttons, not a dropdown. Each says how many of its available lots have not been
          emailed yet. Pressing one shows that category, and one more press sends those lots to the newsletter. */}
      {!noBlastOnly && categoryChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 mb-3">
          <button className={`ui-opt ${categoryFilter === "all" ? "on" : ""}`} onClick={() => setCategoryFilter("all")}>All categories</button>
          {categoryChips.map((c) => (
            <button key={c.name} className={`ui-opt ${categoryFilter === c.name ? "on" : ""}`}
              title={c.toSend ? `${c.toSend} available lot${c.toSend !== 1 ? "s" : ""} not emailed yet` : "No available lots here are waiting to be emailed"}
              onClick={() => setCategoryFilter(categoryFilter === c.name ? "all" : c.name)}>
              {c.name}{c.toSend > 0 && <span className="ml-1.5 font-normal tabular-nums opacity-70">{c.toSend} to send</span>}
            </button>
          ))}
        </div>
      )}
      {!noBlastOnly && categoryFilter !== "all" && (
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <Button variant="ink" icon={<Mail size={14} />} disabled={!catToSend.length} onClick={() => sendToNewsletter(catToSend)}>
            {catToSend.length ? `Send ${catToSend.length} to newsletter` : "Nothing to send"}
          </Button>
          <span className="text-[13px] text-muted">
            {catToSend.length
              ? `The available ${categoryFilter} lots not emailed yet. They are ticked Emailed when the newsletter goes out.`
              : `No available ${categoryFilter} lots are waiting to be emailed.`}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5 mb-4">
        {/* Search */}
        <label className="ui-search flex-1 min-w-[200px]">
          <Search size={14} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, SKU, supplier, contact, category, location" aria-label="Search lots" />
          {search && (
            <button onClick={() => setSearch("")} className="text-faint hover:text-ink-2 transition-colors" title="Clear search"><X size={14} /></button>
          )}
        </label>

        {/* Tag filter (R-310) — only once something is tagged; an empty filter is noise. */}
        {tagOptions.length > 0 && (
          <select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}
            className="ui-btn max-w-[170px]">
            <option value="all">All tags</option>
            {tagOptions.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        )}

        {/* Sent status filter */}
        <select value={sentFilter} onChange={(e) => setSentFilter(e.target.value as any)}
          className="ui-btn">
          <option value="any">Any send status</option>
          <option value="email">Emailed</option>
          <option value="whatsapp">Sent on WhatsApp</option>
          <option value="facebook">Posted to Facebook</option>
          <option value="none">Not sent yet</option>
        </select>

        {/* Sort */}
        <div className="relative" ref={sortRef}>
          <button onClick={() => setSortOpen((o) => !o)}
            className="ui-btn">
            {({ newest: "Newest", profit: "Profit", margin: "Margin", value: "Value", stale: "Stale first" } as Record<SortKey, string>)[sort]}
            <ChevronDown size={13} className={`text-muted transition-transform ${sortOpen ? "rotate-180" : ""}`} />
          </button>
          {sortOpen && (
            <div className="ui-pop right-0 top-9 w-44 inv-fade">
              {([["newest", "Newest"], ["profit", "Profit"], ["margin", "Margin"], ["value", "Value"], ["stale", "Stale first"]] as [SortKey, string][]).map(([k, label]) => (
                <button key={k} onClick={() => { setSort(k); setSortOpen(false); }}
                  className={`ui-pop-item ${sort === k ? "bg-surface-3" : ""}`}>
                  {label} {sort === k && <Check size={13} />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Include sold & unavailable — only meaningful under "all" */}
        {view === "all" && (
          <button onClick={() => { const next = !includeDone; setShowSold(next); setShowArchived(next); }}
            className={`ui-link muted ${includeDone ? "!text-ink" : ""}`}>
            {includeDone ? "Hide sold and unavailable" : "Include sold and unavailable"}
          </button>
        )}
      </div>

      <div className="min-w-0 rounded-xl border border-line">
        {/* Ticked lots: what can be done to them takes the place of the column headings, and stays in
            view while the list scrolls. Outside the sideways-scrolling box so it can stick. */}
        {!noBlastOnly && picked.length > 0 && (
          <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 min-h-[44px] px-3.5 py-2 rounded-t-xl bg-surface-2 border-b border-line">
            <input type="checkbox" className="accent-accent w-4 h-4 cursor-pointer" checked aria-label="Untick every lot"
              ref={(el) => { if (el) el.indeterminate = picked.length < filtered.length; }} onChange={exitSelect} />
            <span className="text-[14px] font-medium text-ink ml-1.5 tabular-nums">{picked.length} selected</span>
            {picked.length < filtered.length && (
              <button onClick={() => setSelected(new Set(filtered.map((l) => l.id)))} className="ui-link ml-1">Select all {filtered.length}</button>
            )}
            <div className="flex-1" />
            <button onClick={() => setBulkEditing(true)} className="ui-btn ui-btn-sm"><Pencil size={12} /> Edit</button>
            {picked.some(heldOff)
              ? <button onClick={() => bulkOnSite(true)} className="ui-btn ui-btn-sm"><ExternalLink size={12} /> Send to storefront</button>
              : <button onClick={() => bulkOnSite(false)} className="ui-btn ui-btn-sm"><EyeOff size={12} /> Take off the storefront</button>}
            <button onClick={() => bulkStatus("sold")} className="ui-btn ui-btn-sm"><DollarSign size={12} /> Sold</button>
            <button onClick={() => bulkStatus("archived")} className="ui-btn ui-btn-sm ui-btn-danger"><Ban size={12} /> Unavailable</button>
            <button onClick={() => bulkSent("whatsapp", true)} className="ui-btn ui-btn-sm"><MessageCircle size={12} /> WA sent</button>
            <button onClick={() => bulkSent("email", true)} className="ui-btn ui-btn-sm"><Mail size={12} /> Emailed</button>
            <button onClick={() => bulkSent("facebook", true)} className="ui-btn ui-btn-sm"><Facebook size={12} /> FB posted</button>
            <button onClick={bulkDelete} className="ui-btn ui-btn-sm ui-btn-danger"><Trash2 size={12} /> Delete</button>
            <button onClick={() => {
              window.dispatchEvent(new CustomEvent("share-whatsapp", { detail: picked.map((l) => l.id) }));
            }} className="ui-btn ui-btn-sm"><Send size={12} /> Share WA</button>
            <button onClick={() => sendToNewsletter(picked)} className="ui-btn ui-btn-sm ui-btn-ink"><Mail size={12} /> Send to newsletter</button>
          </div>
        )}

        {noBlastOnly && filtered.map(lot => {
          const { source, no_blast_reason } = draftDetails(lot);
          const first = (() => { try { return JSON.parse(lot.photos_json || "[]")?.[0]; } catch { return null; } })();
          return (
            <button key={lot.id} onClick={() => setDetailId(lot.id)}
              className="flex w-full flex-wrap items-center gap-3 px-3.5 py-3 text-left border-b border-line last:border-0 hover:bg-surface-2">
              {first && <img className="w-11 h-11 rounded-lg object-cover" src={photoSrc(first, mediaBase)} alt="" />}
              <span className="flex-1 basis-48 min-w-0 break-words">
                <strong className="text-sm font-semibold">{lot.name}</strong>
                <span className="block text-xs text-muted">{[lot.supplier, source?.contact_name, source?.contact_phone || source?.contact_email].filter(Boolean).join(" · ")}</span>
              </span>
              <span className="text-[13px] tabular-nums">{unitsLabel(lot, draftDetails(lot))} · {fmtAmount(totalAsk(lot))} total</span>
              <span className="basis-52 grow min-w-0 break-words">
                <StatusPill className="border-transparent text-danger-ink bg-danger-bg">Not for blast</StatusPill>
                <span className="block text-xs text-muted pl-[9px] mt-1">{no_blast_reason || "Off the storefront"}</span>
              </span>
            </button>
          );
        })}
        {!noBlastOnly && filtered.length > 0 && (
          <div className="overflow-x-auto">
            <div className="min-w-[1090px]">
              {picked.length === 0 && (
                <div className={`${LOT_COLS} h-11 rounded-t-xl bg-surface-2 border-b border-line text-[12.5px] font-medium text-muted`}>
                  <input type="checkbox" className="accent-accent w-4 h-4 cursor-pointer" checked={false} aria-label="Tick every lot"
                    onChange={() => setSelected(new Set(filtered.map((l) => l.id)))} />
                  <span>Lot</span><span>Status</span><span>Units</span><span>Price</span><span>Profit</span><span>Sent</span><span>On the site</span><span />
                </div>
              )}
              {filtered.map((lot) => (
                <LotRow
                  key={lot.id}
                  lot={lot}
                  mediaBase={mediaBase}
                  selected={selected.has(lot.id)}
                  warnings={lotWarnings(lot, mediaIssues[lot.id])}
                  onToggle={() => toggleSelect(lot.id)}
                  onOpen={() => setDetailId(lot.id)}
                  onToggleSent={(c) => toggleSent(lot, c)}
                  onEdit={() => { setEditing(lot); setShowForm(true); }}
                  onStatus={(s) => setStatus(lot, s)}
                  onDelete={() => deleteOne(lot)}
                  onBlast={() => setBlastLot(lot)}
                  onPostFacebook={() => setFbLot(lot)}
                  onRenew={() => renewLot(lot)}
                  storeUrl={storeUrl}
                  onCopyStoreLink={() => copyStoreLink(lot.id)}
                  unitCost={unitCost(lot)}
                  marginStr={margin(lot)}
                  profit={totalProfit(lot)}
                />
              ))}
            </div>
          </div>
        )}

        {filtered.length === 0 && lots.length === 0 && (
          <div className="flex flex-col items-center text-center py-16 inv-rise">
            <Package size={20} className="text-muted mb-3" />
            <p className="text-[15px] font-medium text-ink mb-1">No inventory yet</p>
            <p className="text-[13px] text-muted max-w-xs">Add your first lot, or paste a supplier message and let it fill the form.</p>
            <div className="flex flex-wrap items-center gap-2 mt-4">
              <Button icon={<Clipboard size={14} />} onClick={() => setPasting(true)}>Paste a load</Button>
              <Button icon={<FileSpreadsheet size={14} />} onClick={() => setImporting(true)}>Import a spreadsheet</Button>
              <Button variant="ink" icon={<Plus size={14} />} onClick={startAdd}>Add lot</Button>
            </div>
          </div>
        )}
        {filtered.length === 0 && lots.length > 0 && (
          <div className="flex flex-col items-center text-center py-16 inv-rise">
            <Package size={20} className="text-muted mb-3" />
            <p className="text-[15px] font-medium text-ink mb-1">No lots match</p>
            <p className="text-[13px] text-muted max-w-xs">Try a different tab or clear your search.</p>
            <Button className="mt-4" onClick={clearFilters}>Clear filters</Button>
          </div>
        )}
      </div>

      {showForm && <LotForm key={editing ? editing.id : `pf-${prefillSeq}`} initial={editing} prefill={prefill}
        onClose={() => {
          setShowForm(false); setEditing(null); load();
          // Step to the next pasted load, if any, in a freshly-prefilled form.
          if (prefillQueue.length > 0) {
            setPrefill(prefillQueue[0]); setPrefillQueue(prefillQueue.slice(1)); setPrefillSeq((s) => s + 1); setShowForm(true);
          } else { setPrefill(null); setPrefillTotal(0); }
        }}
        // Position in the pasted batch, so the form can say which load this is.
        pasteIndex={prefillTotal > 0 ? prefillTotal - prefillQueue.length : 0}
        pasteTotal={prefillTotal}
        batchFrom={prefillFrom}
        deals={deals} suppliers={suppliers} categories={categoryOptions} mediaBase={mediaBase} lots={lots} />}

      {pasting && <PasteLoadModal
        onClose={() => setPasting(false)}
        onParsed={(pfs) => { setPasting(false); setEditing(null); setPrefill(pfs[0] ?? null); setPrefillQueue(pfs.slice(1)); setPrefillTotal(pfs.length); setPrefillFrom("paste"); setPrefillSeq((s) => s + 1); setShowForm(true); }}
      />}

      {importing && <LotImport lots={lots} categories={categoryOptions} suppliers={suppliers}
        onClose={() => setImporting(false)} onAdded={load}
        renderEditor={(pf, label, onSave, onClose) => (
          <LotForm prefill={pf} draft={{ label, onSave }} onClose={onClose}
            deals={deals} suppliers={suppliers} categories={categoryOptions} mediaBase={mediaBase} lots={lots} />
        )} />}

      {blastLot && <BlastLoadModal lot={blastLot} onClose={() => setBlastLot(null)} onSent={() => { setBlastLot(null); load(); }} />}

      {staleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !staleBusy && setStaleModal(null)}>
          <div className="bg-surface border border-line rounded-2xl w-full max-w-md shadow-xl flex flex-col max-h-[82vh]" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-line">
              <h3 className="text-[15px] font-semibold text-ink">Clean up removed lots</h3>
              <p className="text-[12px] text-muted mt-0.5">These {staleModal.length} lot{staleModal.length !== 1 ? "s are" : " is"} on the server (so they still show on mobile &amp; your storefront) but no longer on this computer. Removing them clears them everywhere.</p>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-3 divide-y divide-line-2">
              {staleModal.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-2 py-2">
                  <span className="text-[13px] text-ink truncate">{s.name}</span>
                  <span className="text-[10px] font-medium text-muted flex-shrink-0">{s.status}</span>
                </div>
              ))}
            </div>
            <div className="px-5 py-4 border-t border-line flex justify-end gap-2">
              <button onClick={() => setStaleModal(null)} disabled={staleBusy} className="px-4 h-9 rounded-lg border border-line text-[13px] text-ink-2 hover:bg-surface-2 disabled:opacity-50">Cancel</button>
              <button onClick={pruneStale} disabled={staleBusy} className="px-5 h-9 rounded-lg bg-danger hover:opacity-90 text-white text-[13px] font-medium disabled:opacity-50">
                {staleBusy ? "Removing…" : `Remove ${staleModal.length}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {detailId && (() => {
        const detail = lots.find((l) => l.id === detailId);
        if (!detail) return null;
        return (
          <LotDetail
            lot={detail}
            deals={deals}
            mediaBase={mediaBase}
            warnings={lotWarnings(detail, mediaIssues[detail.id])}
            offers={offers.filter((o) => o.lot_id === detail.id)}
            onOffersChanged={loadOffers}
            onClose={() => setDetailId(null)}
            onEdit={() => { setEditing(detail); setShowForm(true); setDetailId(null); }}
            onDuplicate={() => {
              const { id: _id, photos_json: _pj, manifest_path: _mp, linked_deal_id: _ld, created_at: _ca, updated_at: _ua, ...rest } = detail;
              setEditing(null);
              setPrefill({ ...rest, name: `${detail.name} (copy)`, status: "available", sent_whatsapp: false, sent_email: false, sent_facebook: false });
              setPrefillQueue([]);
              setPrefillTotal(0);
              setPrefillSeq((s) => s + 1);
              setDetailId(null);
              setShowForm(true);
            }}
            onStatus={(s) => setStatus(detail, s)}
            onToggleSent={(c) => toggleSent(detail, c)}
            onLink={() => openLink(detail.id)}
            onDelete={() => deleteOne(detail)}
            onChanged={load}
            storeUrl={storeUrl}
            onCopyStoreLink={() => copyStoreLink(detail.id)}
            onOpenStoreLink={() => openStoreLink(detail.id)}
          />
        );
      })()}

      {/* Post-to-Facebook compose, openable straight from a card (not just the detail) */}
      {fbLot && <FbPostModal lot={fbLot} photos={(() => { try { return JSON.parse(fbLot.photos_json || "[]") ?? []; } catch { return []; } })()} onClose={() => setFbLot(null)} />}

      {locFixOpen && <LocationCleanup onClose={() => setLocFixOpen(false)} onDone={load} />}

      {bulkEditing && (
        <LotBulkEdit lots={picked} categories={categoryOptions} conditions={CONDITIONS}
          onClose={() => setBulkEditing(false)}
          onSaved={() => { setBulkEditing(false); exitSelect(); load(); }} />
      )}

      {linkModal && (() => {
        const lot = lots.find((l) => l.id === linkModal);
        if (!lot) return null;
        return (
          <LinkDealModal
            lot={lot}
            deals={deals}
            clients={clients}
            mediaBase={mediaBase}
            onClose={() => setLinkModal(null)}
            onLink={async (dealId) => {
              try { await api.linkLotToDeal(lot.id, dealId); setLinkModal(null); load(); }
              catch (e: any) { toast(String(e), "error"); }
            }}
          />
        );
      })()}
    </div>
  );
}

// R-700: one lot is one row of the list. The tick box is always there; the rest of the row opens
// the lot. The header row in InventoryView uses the same columns, so they stay lined up.
const LOT_COLS = "grid grid-cols-[20px_minmax(240px,1fr)_96px_116px_184px_112px_156px_112px_28px] gap-x-3.5 items-center px-3.5";

function LotRow({
  lot, mediaBase, selected, warnings,
  onToggle, onOpen, onToggleSent, onEdit, onStatus, onDelete, onBlast, onPostFacebook, onRenew, storeUrl, onCopyStoreLink,
  unitCost, marginStr, profit,
}: {
  lot: Lot; mediaBase: string; selected: boolean; warnings: string[];
  onToggle: () => void; onOpen: () => void; onToggleSent: (c: "whatsapp" | "email" | "facebook") => void;
  onEdit: () => void; onStatus: (s: string) => void; onDelete: () => void; onBlast: () => void; onPostFacebook: () => void; onRenew: () => void;
  storeUrl: string | null; onCopyStoreLink: () => void;
  unitCost: number; marginStr: string; profit: number;
}) {
  // The menu is drawn on the page body at the button's place: inside the list's sideways-scrolling
  // box it would be cut off on the last rows.
  const [menuAt, setMenuAt] = useState<{ top: number; right: number } | null>(null);
  const [imgErr, setImgErr] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeMenu = () => setMenuAt(null);
  useDismiss(menuRef, !!menuAt, closeMenu);
  useEffect(() => {
    if (!menuAt) return;
    window.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    return () => { window.removeEventListener("scroll", closeMenu, true); window.removeEventListener("resize", closeMenu); };
  }, [menuAt]);

  const photos: string[] = (() => { try { return JSON.parse(lot.photos_json || "[]") ?? []; } catch { return []; } })();
  // Custom-priced lots show a free-text price verbatim (no per-unit / profit math).
  const isCustom = lot.price_type === "custom";
  const stale = isStale(lot);
  const offIn = timeLeft(lot);
  const sold = lot.status === "sold";
  const archived = lot.status === "archived";
  const det: LotDetails = (() => { try { return (JSON.parse(lot.details_json || "{}") as LotDetails) ?? {}; } catch { return {} as LotDetails; } })();
  // Price-reduction: the prior (higher) asking, shown in the same "total" terms as the lot total.
  const prevAsk = det.prev_price ?? null;
  const prevTotal = prevAsk != null && prevAsk > lot.asking_price ? (lot.price_type === "per_unit" ? prevAsk * lot.quantity : prevAsk) : null;
  // R-311: one block — per-unit headline, minimum order, whole-lot total, pallet price.
  const price = lotPriceBlock(lot, det);
  // Brand / style tags (R-310) close the line under the name, as words: pills beside the name squeezed it out.
  const src = (det as { source?: { contact_name?: string; contact_phone?: string } }).source; // R-810: who sent the deal
  const meta = [det.sku ? `SKU ${det.sku}` : "", lot.category, lot.supplier, src ? [src.contact_name, src.contact_phone].filter(Boolean).join(" ") : "", lot.location, lotTags(lot.details_json).join(", ")].filter(Boolean).join(" · ");
  const units = unitsLabel(lot, det);
  const priceUnder = [price.moq, price.total, price.pallet].filter(Boolean).join(" · ");

  const stop = (e: React.MouseEvent) => e.stopPropagation();
  const openMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (menuAt) { closeMenu(); return; }
    const r = e.currentTarget.getBoundingClientRect();
    // 330px is the tallest the menu gets; open upward when the window has no room under the button.
    const top = r.bottom + 330 > window.innerHeight ? Math.max(8, r.top - 330) : r.bottom + 4;
    setMenuAt({ top, right: window.innerWidth - r.right });
  };
  const act = (fn: () => void) => () => { closeMenu(); fn(); };
  const item = "w-full text-left px-3 py-2 text-[13px] text-ink-2 hover:bg-surface-2 flex items-center gap-2 transition-colors";

  return (
    <div onClick={onOpen} title="Open lot" data-eclipse-kind="lot" data-eclipse-name={lot.name}
      className={`${LOT_COLS} min-h-[64px] py-2 border-b border-line last:border-b-0 last:rounded-b-xl cursor-pointer transition-colors duration-150 ${selected ? "bg-surface-2" : "hover:bg-surface-2"}`}>
      {/* Tick box: a wider target than the box itself, and it never opens the lot */}
      <label onClick={stop} title="Select" className="-m-2.5 p-2.5 grid place-items-center cursor-pointer">
        <input type="checkbox" className="accent-accent w-4 h-4 cursor-pointer" checked={selected} onChange={onToggle} aria-label={`Select ${lot.name}`} />
      </label>

      {/* Photo, name, where it came from */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-11 h-11 rounded-lg bg-surface-3 flex items-center justify-center overflow-hidden flex-shrink-0">
          {photos.length > 0 && !imgErr ? (
            <img src={photoSrc(photos[0], mediaBase)} alt=""
              className={`w-full h-full object-cover ${sold ? "opacity-70" : archived ? "opacity-60 grayscale-[0.3]" : ""}`}
              onError={() => setImgErr(true)} />
          ) : (
            <Package size={18} className={`text-faint ${archived ? "opacity-60" : ""}`} />
          )}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-nowrap overflow-hidden">
            <span className={`text-[14px] font-semibold truncate ${sold || archived ? "text-ink-2" : "text-ink"}`}>{lot.name}</span>
            {lot.manifest_path && <span title="Manifest attached" className="flex-shrink-0 text-muted"><FileText size={12} /></span>}
          </div>
          <p className="text-[12px] text-muted truncate" title={meta}>{meta || "No category or supplier yet"}</p>
        </div>
      </div>

      {/* Status, and what is missing */}
      <div className="flex flex-col items-start gap-1 min-w-0">
        <StatusPill tone={lotTone(lot.status)}>{archived ? "Unavailable" : lot.status.charAt(0).toUpperCase() + lot.status.slice(1)}</StatusPill>
        {!archived && !sold && warnings.length > 0 && <StatusPill tone="warning" title={warnings.join(", ")}>{warnings.length} to fix</StatusPill>}
      </div>

      {/* Units */}
      <div className="min-w-0">
        <div className="text-[13px] text-ink tabular-nums truncate" title={units}>{units}</div>
        {(det.pallets ?? 0) > 0 && <div className="text-[12px] text-muted tabular-nums truncate">{det.pallets} pallet{det.pallets === 1 ? "" : "s"}</div>}
      </div>

      {/* Price (R-311): the per-unit figure leads; minimum, lot total and pallet price sit under it */}
      <div className="min-w-0">
        <div className="flex items-baseline gap-1 min-w-0">
          <span className={`text-[14px] font-semibold truncate ${isCustom ? "" : "tabular-nums"} ${sold || !price.priced ? "text-muted" : "text-ink"}`} title={price.headline}>{price.headline}</span>
          {price.unit && <span className="text-[11px] text-muted whitespace-nowrap flex-shrink-0">{price.unit}</span>}
        </div>
        {(prevTotal != null || priceUnder) && (
          <div className="text-[12px] text-muted tabular-nums truncate" title={priceUnder}>
            {prevTotal != null && !sold && !archived && <><span className="text-success-ink">Reduced</span> <span className="line-through">{fmtAmount(prevTotal)}</span>{priceUnder ? " · " : ""}</>}
            {priceUnder}
          </div>
        )}
      </div>

      {/* Profit */}
      <div className="min-w-0">
        {unitCost > 0 && !isCustom && (
          <>
            <div className="text-[13px] text-ink tabular-nums truncate">{fmtAmount(profit)}</div>
            <div className="text-[12px] text-muted tabular-nums">{marginStr} margin</div>
          </>
        )}
      </div>

      {/* Sent toggles — always visible & clickable; tap to mark WhatsApp / Email / Facebook. */}
      <div className="flex flex-wrap items-center gap-1" onClick={stop}>
        <button onClick={() => onToggleSent("whatsapp")} title={lot.sent_whatsapp ? "Sent on WhatsApp, tap to unmark" : "Mark sent on WhatsApp"}
          className={`flex items-center gap-1 text-[11px] px-1.5 h-6 rounded-md border transition-colors ${lot.sent_whatsapp ? "text-success-ink bg-success-bg border-success" : "text-muted border-line hover:text-ink-2"}`}>
          WA {lot.sent_whatsapp && <Check size={10} />}
        </button>
        <button onClick={() => onToggleSent("email")} title={lot.sent_email ? "Emailed, tap to unmark" : "Mark emailed"}
          className={`flex items-center gap-1 text-[11px] px-1.5 h-6 rounded-md border transition-colors ${lot.sent_email ? "text-info-ink bg-info-bg border-info" : "text-muted border-line hover:text-ink-2"}`}>
          Email {lot.sent_email && <Check size={10} />}
        </button>
        <button onClick={() => onToggleSent("facebook")} title={lot.sent_facebook ? "Posted to Facebook, tap to unmark" : "Mark posted to Facebook"}
          className={`flex items-center gap-1 text-[11px] px-1.5 h-6 rounded-md border transition-colors ${lot.sent_facebook ? "text-accent bg-accent/10 border-accent/40" : "text-muted border-line hover:text-ink-2"}`}>
          FB {lot.sent_facebook && <Check size={10} />}
        </button>
      </div>

      {/* Time left on the site, or a renew when it has gone stale. R-714: a lot made from a count is held off
          the storefront until it is sent there, so the clock means nothing yet. */}
      <div className="min-w-0" onClick={stop}>
        {det.off_site && !sold && !archived && (
          <StatusPill tone="warning" title="Made from a pallet count. Tick it and Send to storefront to list it.">Off the storefront</StatusPill>
        )}
        {offIn && !det.off_site && (
          <button onClick={onRenew}
            title={offIn === "now" ? "Coming off the site now. Renew to keep it up." : `Comes off the site in ${offIn}. Renew to start its time again.`}
            className="flex items-center gap-1 text-[11px] text-ink-2 bg-surface-2 border border-line px-2 h-6 rounded-full hover:text-ink transition-colors tabular-nums whitespace-nowrap">
            <Clock size={11} /> {offIn === "now" ? "Coming off" : `Off in ${offIn}`}
          </button>
        )}
        {stale && !offIn && !det.off_site && (
          <button onClick={onRenew}
            title={`Last shared ${daysSince(lot.updated_at)} days ago, renew to reset freshness (no email sent).`}
            className="flex items-center gap-1 text-[11px] text-warning-ink bg-warning-bg border border-warning px-2 h-6 rounded-full hover:opacity-90 transition-opacity whitespace-nowrap">
            <RefreshCw size={11} /> Renew
          </button>
        )}
      </div>

      {/* Everything else for this one lot */}
      <div onClick={stop}>
        <button onClick={openMenu} onMouseDown={stop} title="Actions" aria-label={`Actions for ${lot.name}`} className="ui-ib">
          <MoreVertical size={15} />
        </button>
        {menuAt && createPortal(
          <div ref={menuRef} style={{ top: menuAt.top, right: menuAt.right }}
            className="fixed z-50 w-48 bg-surface border border-line rounded-lg shadow-[0_8px_24px_rgba(0,0,0,0.12)] py-1 inv-fade">
            {!sold && <button onClick={act(onEdit)} className={item}><Pencil size={13} className="text-muted" /> Edit</button>}
            {!sold && !archived && (
              <>
                <button onClick={act(() => window.dispatchEvent(new CustomEvent("share-whatsapp", { detail: [lot.id] })))} className={item}><Send size={13} className="text-muted" /> Share on WhatsApp</button>
                <button onClick={act(onPostFacebook)} className={item}><Facebook size={13} className="text-muted" /> Post to Facebook</button>
                <button onClick={act(onBlast)} className={item}><Mail size={13} className="text-muted" /> Email to buyers</button>
                <div className="my-1 border-t border-line" />
                <button onClick={act(() => onStatus("sold"))} className={item}><DollarSign size={13} className="text-muted" /> Mark sold</button>
                <button onClick={act(() => onStatus("archived"))} className={item}><Ban size={13} className="text-muted" /> Mark unavailable</button>
              </>
            )}
            {(sold || archived) && <button onClick={act(() => onStatus("available"))} className={item}><RotateCcw size={13} className="text-muted" /> Restore</button>}
            {storeUrl && !archived && <button onClick={act(onCopyStoreLink)} className={item}><Link2 size={13} className="text-muted" /> Copy product link</button>}
            <div className="my-1 border-t border-line" />
            <button onClick={act(onDelete)} className="w-full text-left px-3 py-2 text-[13px] text-danger-ink hover:bg-danger-bg flex items-center gap-2 transition-colors"><Trash2 size={13} /> Delete</button>
          </div>,
          document.body
        )}
      </div>
    </div>
  );
}

// Paste-to-load: paste one or more supplier messages; the free rule-based parser
// (server /api/tools/parse-loads, no AI) fills a New-lot form per load to review.
function PasteLoadModal({ onClose, onParsed }: { onClose: () => void; onParsed: (pfs: Partial<Lot>[]) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Guard against losing a half-typed paste — confirm only when there's content.
  const requestClose = () => {
    if (text.trim() && !confirm("Discard this load? Your text will be lost.")) return;
    onClose();
  };

  const parse = async () => {
    setBusy(true); setErr(null);
    try {
      const loads: ParsedLoad[] = await api.parseLoads(text);
      if (!loads.length) { setErr("Couldn't find a load in that text. Add a bit more detail and retry."); setBusy(false); return; }
      const prefills: Partial<Lot>[] = loads.map((p) => {
        const notes = [p.notes, p.condition ? `Condition: ${p.condition}` : ""].filter(Boolean).join(" · ");
        const pt = p.price_type === "per_unit" || p.price_type === "total" ? p.price_type : undefined;
        const sizeRun = p.size_run && p.size_run.length ? p.size_run : null;
        // A per-pallet quote carries its own basis through, so the form re-opens showing
        // "$1,500 a pallet across 20 pallets" rather than only the multiplied-out total.
        const perPalletPriced = (p.price_per_pallet ?? 0) > 0 && (p.pallets ?? 0) > 0;
        const perPalletQty = (p.qty_per_pallet ?? 0) > 0 && (p.pallets ?? 0) > 0;
        const hasDetails = p.pallets != null || p.msrp != null || p.avg_msrp != null || p.moq != null || sizeRun != null;
        const detailsJson = hasDetails
          ? JSON.stringify({
              pallets: p.pallets ?? null, msrp: p.msrp ?? null, avg_msrp: p.avg_msrp ?? null,
              moq: p.moq ?? null, size_run: sizeRun,
              ...(perPalletQty ? { qty_basis: "per_pallet", qty_per_pallet: p.qty_per_pallet, ...((p.qty_per_pallet_max ?? 0) > (p.qty_per_pallet ?? 0) ? { qty_per_pallet_max: p.qty_per_pallet_max } : {}) } : {}),
              ...(perPalletPriced ? { price_basis: "per_pallet", price_per_pallet: p.price_per_pallet } : {}),
            })
          : undefined;
        return {
          name: p.title ?? "",
          description: p.description ?? "",
          category: p.category ?? "",
          quantity: p.quantity ?? 1,
          total_cost: p.total_cost ?? p.unit_price ?? 0,
          asking_price: p.asking_price ?? 0,
          price_type: pt,
          supplier: p.supplier ?? "",
          location: p.location ?? "",
          notes: notes || undefined,
          details_json: detailsJson,
        };
      });
      onParsed(prefills);
    } catch (e: any) { setErr(String(e)); }
    setBusy(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-black/25 backdrop-blur-[3px] overflow-y-auto">
      <div className="bg-surface rounded-2xl shadow-xl w-[480px] max-w-[92vw] p-6 mb-10" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-1">
          <h3 className="text-[14px] font-semibold text-ink flex items-center gap-2"><Clipboard size={15} className="text-accent" /> Paste a load</h3>
          <button onClick={requestClose} className="text-muted hover:text-ink-2"><X size={16} /></button>
        </div>
        <p className="text-[12px] text-muted mb-3">Paste one or more loads. Whole WhatsApp messages are fine. It strips the junk, splits multiple loads, and fills a form for each. Review, add photos and category, then save. Free, no AI, no key.</p>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={8}
          autoFocus
          placeholder="Paste the supplier message(s) here…"
          className="w-full border border-line px-3 py-2.5 rounded-lg text-[13px] focus:outline-none focus:border-ink transition-colors resize-none"
        />
        {err && <div className="text-[11.5px] text-danger-ink mt-2">{err}</div>}
        <div className="flex justify-end gap-2 mt-4">
          <button onClick={requestClose} className="text-[13px] text-muted hover:text-ink-2 px-3 h-9">Cancel</button>
          <button onClick={parse} disabled={busy || !text.trim()}
            className="bg-accent hover:bg-accent-hover text-on-accent px-4 h-9 rounded-lg text-[13px] font-medium flex items-center gap-1.5 disabled:opacity-50">
            {busy ? <><RefreshCw size={14} className="animate-spin" /> Reading…</> : <>Format loads →</>}
          </button>
        </div>
      </div>
    </div>
  );
}

// Build 2 — Blast this load: auto-draft an email from the lot, auto-pick the
// buyer segment by the lot's category (or all eligible buyers), review, send.
function BlastLoadModal({ lot, onClose, onSent }: { lot: Lot; onClose: () => void; onSent: () => void }) {
  const [clients, setClients] = useState<Client[]>([]);
  const [mode, setMode] = useState<"category" | "all">("category");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [storeUrl, setStoreUrl] = useState<string | null>(null);
  const [sendFrom, setSendFrom] = useState<string | undefined>(undefined);
  const fromOptions = useSendFromOptions();

  useEffect(() => {
    Promise.all([
      api.listClients().catch(() => [] as Client[]),
      api.getStorefrontConfig().then((c) => (c.enabled ? c.url : null)).catch(() => null),
      api.getCompanyInfo().catch(() => null),
    ]).then(([cs, url, company]) => {
      setClients(cs); setStoreUrl(url);

      // Public structured extras from the lot (never supplier/cost).
      const details: LotDetails = (() => { try { return JSON.parse(lot.details_json || "{}") ?? {}; } catch { return {}; } })();
      const pallets = details.pallets ?? null;
      const msrp = details.msrp ?? null;
      const avgMsrp = details.avg_msrp ?? null;
      const sizeRun = (details.size_run || []).filter((r) => r.size.trim());

      // Company contact block — read from org company settings, never hardcoded.
      const co: CompanyInfo | null = company;
      const phone = co?.phone?.trim() || "";
      const website = url || "";

      setSubject(`New load: ${lot.name}`);

      const pallet = palletPrice(details);
      const price = lot.asking_price > 0
        ? `${lot.price_type === "per_unit" ? "Price per unit" : "Price for the lot"} - $${fmtAmount(lot.asking_price).replace(/^\$/, "")}`
        : "";
      // The pallet price and the per-unit price at that pallet size — the two figures a
      // buyer reads a per-pallet load on.
      const palletPriceLines = pallet
        ? [`PRICE PER PALLET - $${fmtAmount(pallet.perPallet).replace(/^\$/, "")}`,
           pallet.unitHigh > 0
             ? `PRICE PER UNIT - ${pallet.unitLow < pallet.unitHigh ? `${fmtAmount(pallet.unitLow)} to ${fmtAmount(pallet.unitHigh)}` : fmtAmount(pallet.unitHigh)}`
             : ""].filter(Boolean)
        : [];
      // Header summary line: "<pallets> pallets · <units> units · <brand mix>".
      const summary = [
        pallets ? `${pallets} pallets` : "",
        lot.quantity > 0 ? unitsLabel(lot, details) : "",
        lot.description || "",
      ].filter(Boolean).join(" · ");

      // Compose the outbound template; every line is dropped when its value is missing.
      const lines: string[] = [];
      lines.push("Hey {{first_name}},");
      lines.push("");
      lines.push(lot.name);
      if (summary) { lines.push(""); lines.push(summary); }
      lines.push("");
      if (lot.quantity > 0) lines.push(`UNITS - ${unitsLabel(lot, details).replace(" units", "")}`);
      if (pallets) lines.push(`PALLETS - ${pallets}`);
      if (msrp) lines.push(`TOTAL MSRP - $${fmtAmount(msrp).replace(/^\$/, "")}`);
      if (avgMsrp) lines.push(`AVG MSRP - $${fmtAmount(avgMsrp).replace(/^\$/, "")}`);
      for (const l of palletPriceLines) lines.push(l);
      if (price) lines.push(price);
      if (sizeRun.length) {
        lines.push("");
        lines.push("Sizes:");
        for (const r of sizeRun) lines.push(`${r.size} - ${r.qty}`);
      }
      lines.push("");
      lines.push(`If you want any specifics or the manifest, reply here${phone ? ` or text/call me at ${phone}` : ""}.`);
      lines.push("");
      lines.push("Thanks,");
      lines.push("");
      // Contact/signature block — omit any missing field.
      if (co?.name?.trim()) lines.push(co.name.trim());
      if (co?.email?.trim()) lines.push(co.email.trim());
      if (phone) lines.push(phone);
      if (website) lines.push(website);

      setBody(lines.join("\n"));
      setLoaded(true);
    });
  }, [lot]);

  // Eligible = has email, not blacklisted, not do-not-bulk. Matched = same category.
  const eligible = clients.filter((c) => c.email && !c.is_blacklisted && !c.exclusive);
  const cat = (lot.category || "").trim().toLowerCase();
  const matched = eligible.filter((c) => cat && (c.category || "").trim().toLowerCase() === cat);
  const recipients = mode === "category" ? matched : eligible;
  const topBuyers = [...eligible].sort((a, b) => (b.total_revenue || 0) - (a.total_revenue || 0)).slice(0, 3);

  const send = async () => {
    const details: Record<string, unknown> = (() => { try { return JSON.parse(lot.details_json || "{}") ?? {}; } catch { return {}; } })();
    if (details.no_blast === 1 || details.no_blast === true) {
      const reason = typeof details.no_blast_reason === "string" && details.no_blast_reason.trim()
        ? details.no_blast_reason.trim()
        : "marked Not for blast";
      toast(`Cannot blast this load: ${reason}`, "error");
      return;
    }
    if (!recipients.length) { toast("No matching buyers to send to.", "error"); return; }
    if (!subject.trim() || !body.trim()) { toast("Subject and message are required.", "error"); return; }
    if (!confirm(`Send this load to ${recipients.length} buyer${recipients.length === 1 ? "" : "s"}? Each gets an individual email.`)) return;
    setSending(true);
    try {
      const nl = await api.saveNewsletter(null, subject.trim(), body);
      await api.sendNewsletter(nl.id, recipients.map((c) => c.id), subject.trim(), body, null, sendFrom, lot.id);
      toast(`Blasting to ${recipients.length} buyers…`);
      onSent();
    } catch (e: any) { toast(String(e), "error"); setSending(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[9vh] px-4 bg-black/25 backdrop-blur-[3px] overflow-y-auto" onClick={onClose}>
      <div className="bg-surface rounded-2xl shadow-xl w-[520px] max-w-[94vw] p-6 mb-10" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-1">
          <h3 className="text-[14px] font-semibold text-ink flex items-center gap-2"><Mail size={15} className="text-accent" /> Blast this load</h3>
          <button onClick={onClose} className="text-muted hover:text-ink-2"><X size={16} /></button>
        </div>
        <p className="text-[12px] text-muted mb-3 truncate">{lot.name}</p>

        {!loaded ? (
          <div className="text-sm text-muted py-8 text-center">Loading buyers…</div>
        ) : (
          <>
            {/* Audience */}
            <div className="bg-surface-2 border border-line rounded-lg p-2.5 mb-3">
              <div className="flex items-center gap-1.5 mb-2">
                <button onClick={() => setMode("category")} disabled={!matched.length}
                  className={`flex-1 text-[12px] font-medium h-8 rounded-lg border transition-colors disabled:opacity-40 ${mode === "category" ? "bg-accent text-on-accent border-accent" : "border-line text-ink-2 hover:bg-surface-3"}`}>
                  {lot.category || "Category"} · {matched.length}
                </button>
                <button onClick={() => setMode("all")}
                  className={`flex-1 text-[12px] font-medium h-8 rounded-lg border transition-colors ${mode === "all" ? "bg-accent text-on-accent border-accent" : "border-line text-ink-2 hover:bg-surface-3"}`}>
                  All buyers · {eligible.length}
                </button>
              </div>
              <div className="text-[11.5px] text-muted">
                <span className="flex items-center gap-1.5">
                  <Users size={12} className="text-muted flex-shrink-0" />
                  <span><span className="tabular-nums">{recipients.length}</span> buyer{recipients.length === 1 ? "" : "s"} will receive this.
                  {topBuyers.length > 0 && <> Top: {topBuyers.map((b) => b.name).join(", ")}.</>}</span>
                </span>
                <span className="block mt-0.5">Blacklisted &amp; do-not-bulk buyers are always excluded.</span>
              </div>
            </div>

            <div className="space-y-2">
              <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject"
                className="w-full bg-surface-2 border border-line rounded-lg h-9 px-2.5 text-[13px] text-ink focus:outline-none focus:border-ink" />
              <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={9}
                className="w-full bg-surface-2 border border-line rounded-lg px-2.5 py-2 text-[13px] text-ink focus:outline-none focus:border-ink resize-none leading-relaxed" />
              <p className="text-[11px] text-muted"><code>{"{{first_name}}"}</code> is personalized per buyer.</p>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 mt-4">
              <FromPicker options={fromOptions} value={sendFrom} onChange={setSendFrom} />
              <button onClick={onClose} className="text-[13px] text-muted hover:text-ink-2 px-3 h-9">Cancel</button>
              <button onClick={send} disabled={sending || !recipients.length}
                className="bg-accent hover:bg-accent-hover text-on-accent px-4 h-9 rounded-lg text-[13px] font-medium flex items-center gap-1.5 disabled:opacity-50">
                {sending ? <><RefreshCw size={14} className="animate-spin" /> Sending…</> : <><Send size={14} /> Send to {recipients.length}</>}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Pick one or more of something: current picks show as removable chips, and the menu below
// lists EVERY option with a checkmark on the ones already picked. Used for a lot's
// categories and, since R-310, for its brand/style tags — two separate vocabularies, one
// control, so the two can never behave differently.
//
// R-309. Jack: clicking a category "clears the list", and "sometimes the auto correct
// blocks the answer". Three causes, all fixed here — the menu used to hide anything
// already picked and cap itself at 8 (so a click emptied the list under the cursor), and
// the input carried no autocomplete/autocorrect attributes, so the OS suggestion bubble
// sat on top of the menu. Clicking a row now toggles it and the menu stays put.
function ChipMultiSelect({ value, onChange, options, placeholder, createLabel = "Create", suggestions = [], toggle: toggleFn = toggleCategory }: {
  value: string[]; onChange: (v: string[]) => void; options: string[];
  placeholder?: string; createLabel?: string;
  /** Auto-detected picks offered as one-click chips under the field (R-310). */
  suggestions?: string[];
  /** How a click adds or removes one — tags collapse inner whitespace, categories don't. */
  toggle?: (list: string[], v: string) => string[];
}) {
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const { list, canCreate } = categoryMenu(options, value, draft);
  // Clearing the draft on a pick is what brings the whole list back, rather than leaving
  // it filtered to whatever was typed to find the last one.
  const toggle = (c: string) => { setDraft(""); onChange(toggleFn(value, c)); };
  const remove = (c: string) => onChange(toggleFn(value, c));
  return (
    <div className="relative">
      <div className="flex flex-wrap items-center gap-1.5 min-h-9 border border-line rounded-lg pl-2 pr-1 py-1.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/40 transition-colors">
        {value.map((c) => (
          <span key={c} className="inline-flex items-center gap-1 pl-2.5 pr-1 h-[26px] rounded-full bg-accent/10 text-accent text-[12px] font-medium">
            {c}<button type="button" onClick={() => remove(c)} className="w-[18px] h-[18px] flex items-center justify-center rounded-full hover:bg-accent/20"><X size={10} /></button>
          </span>
        ))}
        <input className="flex-1 min-w-[110px] h-[26px] bg-transparent text-[13px] focus:outline-none"
          value={draft} placeholder={value.length ? "Add another…" : placeholder}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
          onChange={(e) => { setDraft(e.target.value); setOpen(true); }}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); toggle(draft); }
            else if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
            else if (e.key === "Backspace" && !draft && value.length) remove(value[value.length - 1]);
          }} />
        <button type="button" aria-label="Show all" onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen((o) => !o)}
          className="w-6 h-6 flex items-center justify-center rounded text-muted hover:text-ink-2 shrink-0"><ChevronDown size={14} /></button>
      </div>
      {open && (canCreate || list.length > 0) && (
        <div className="absolute left-0 right-0 mt-1 bg-surface border border-line rounded-lg shadow-lg z-[70] max-h-[min(60vh,26rem)] overflow-y-auto overscroll-contain py-1">
          {canCreate && (
            <button type="button" onMouseDown={(e) => { e.preventDefault(); toggle(draft); }} className="w-full text-left px-3 py-2 text-[13px] text-accent hover:bg-surface-2">{createLabel} “{draft.trim()}”</button>
          )}
          {list.map((o) => {
            const on = isPicked(value, o);
            return (
              <button key={o} type="button" onMouseDown={(e) => { e.preventDefault(); toggle(o); }}
                className={`w-full flex items-center gap-2 text-left px-3 py-2 text-[13px] hover:bg-surface-2 ${on ? "text-accent font-medium" : "text-ink-2"}`}>
                <span className={`w-[15px] h-[15px] rounded-[4px] flex items-center justify-center shrink-0 ring-1 ${on ? "bg-accent text-on-accent ring-accent" : "ring-line"}`}>{on && <Check size={10} />}</span>
                <span className="truncate">{o}</span>
              </button>
            );
          })}
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
          <span className="text-[10.5px] text-muted">Detected</span>
          {suggestions.map((s) => (
            <button key={s} type="button" onClick={() => onChange(toggleFn(value, s))}
              className="inline-flex items-center gap-1 h-[24px] pl-1.5 pr-2 rounded-full border border-line text-[11.5px] text-ink-2 hover:border-accent hover:text-accent transition-colors">
              <Plus size={10} />{s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Condition quick-picks + free text. Clicking a pill sets the value; typing overrides it.
function ConditionField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <div className="flex flex-wrap gap-1.5 mb-2">
        {CONDITIONS.map((c) => (
          <button key={c} type="button" onClick={() => onChange(value === c ? "" : c)}
            className={`px-3 h-8 rounded-full text-[12px] font-medium border transition-colors ${value === c ? "bg-accent text-on-accent border-accent" : "border-line text-ink-2 hover:border-accent hover:text-accent"}`}>{c}</button>
        ))}
      </div>
      <input className={inp} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Or type a condition (e.g. A/B grade, tested working)" />
    </div>
  );
}

// Split a lot's quantity by one or more attributes (Brand, Size, Color…). Add values as
// chips; the grid of combinations gets a labeled Qty (+ optional Price) per row and the
// total auto-sums. Every box is full-width and labeled — the fix for the old collapsed UI.
function VariantSplitEditor({ options, variants, onOptions, onVariants }: {
  options: LotOption[]; variants: LotVariant[]; onOptions: (o: LotOption[]) => void; onVariants: (v: LotVariant[]) => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const kof = (o: any) => o._key as string;
  const combos: string[][] = (() => {
    const clean = options.map((o) => o.values.map((v) => v.trim()).filter(Boolean));
    if (!clean.length || clean.some((vs) => vs.length === 0)) return [];
    return clean.reduce<string[][]>((acc, vals) => acc.flatMap((c) => vals.map((v) => [...c, v])), [[]]);
  })();
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  const varFor = (c: string[]) => variants.find((v) => same(v.values, c));
  const upsert = (c: string[], patch: Partial<LotVariant>) => {
    const cur = variants.find((v) => same(v.values, c)) || { values: c, qty: 0, price: null };
    onVariants([...variants.filter((v) => !same(v.values, c)), { ...cur, ...patch }]);
  };
  const total = combos.reduce((s, c) => s + (varFor(c)?.qty || 0), 0);
  const addValue = (o: any, val: string) => {
    const v = val.trim();
    if (!v || o.values.some((x: string) => x.toLowerCase() === v.toLowerCase())) return;
    onOptions(options.map((x: any) => kof(x) === kof(o) ? { ...x, values: [...x.values, v] } : x));
  };
  const removeValue = (o: any, val: string) => onOptions(options.map((x: any) => kof(x) === kof(o) ? { ...x, values: x.values.filter((y: string) => y !== val) } : x));

  return (
    <div className="space-y-3">
      {options.map((o: any) => (
        <div key={kof(o)} className="rounded-xl border border-line bg-surface-2/40 p-3 space-y-2.5">
          <div className="flex items-center gap-2">
            <label className="text-[11.5px] font-medium text-muted w-[70px] flex-shrink-0">Attribute</label>
            <input list="variant-attr-names" className={cellInp + " flex-1"} value={o.name} placeholder="Brand, Size, Color…"
              onChange={(e) => onOptions(options.map((x: any) => kof(x) === kof(o) ? { ...x, name: e.target.value } : x))} />
            <button type="button" onClick={() => onOptions(options.filter((x: any) => kof(x) !== kof(o)))} title="Remove attribute"
              className="w-8 h-8 flex items-center justify-center rounded-lg text-muted hover:text-danger-ink hover:bg-danger-bg transition-colors flex-shrink-0"><X size={14} /></button>
          </div>
          <div className="flex items-start gap-2">
            <label className="text-[11.5px] font-medium text-muted w-[70px] flex-shrink-0 pt-1.5">Values</label>
            <div className="flex-1 flex flex-wrap items-center gap-1.5 min-h-9 border border-line rounded-lg px-2 py-1.5 bg-surface">
              {o.values.map((v: string) => (
                <span key={v} className="inline-flex items-center gap-1 pl-2.5 pr-1 h-[26px] rounded-full bg-accent/10 text-accent text-[12px] font-medium">
                  {v}<button type="button" onClick={() => removeValue(o, v)} className="w-[18px] h-[18px] flex items-center justify-center rounded-full hover:bg-accent/20"><X size={10} /></button>
                </span>
              ))}
              <input className="flex-1 min-w-[120px] h-[26px] bg-transparent text-[13px] focus:outline-none"
                value={draft[kof(o)] ?? ""} placeholder={o.values.length ? "Add another…" : "Type a value, press Enter"}
                onChange={(e) => setDraft((d) => ({ ...d, [kof(o)]: e.target.value }))}
                onBlur={() => { if ((draft[kof(o)] ?? "").trim()) { addValue(o, draft[kof(o)]); setDraft((d) => ({ ...d, [kof(o)]: "" })); } }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); addValue(o, draft[kof(o)] ?? ""); setDraft((d) => ({ ...d, [kof(o)]: "" })); }
                  if (e.key === "Backspace" && !(draft[kof(o)] ?? "") && o.values.length) removeValue(o, o.values[o.values.length - 1]);
                }} />
            </div>
          </div>
        </div>
      ))}
      {options.length < 3 && (
        <button type="button" onClick={() => onOptions([...options, { name: "", values: [], _key: crypto.randomUUID() } as any])}
          className="flex items-center gap-1.5 text-[12px] text-ink-2 border border-dashed border-line-3 hover:border-accent hover:text-accent px-3 h-9 rounded-lg transition-colors">
          <Plus size={13} /> {options.length ? "Add another attribute (nest, e.g. Brand × Size)" : "Split by an attribute"}
        </button>
      )}
      <datalist id="variant-attr-names"><option value="Brand" /><option value="Size" /><option value="Color" /><option value="Style" /><option value="Model" /><option value="Condition" /></datalist>

      {combos.length > 0 && (
        <div className="border border-line rounded-xl overflow-hidden">
          <div className="flex items-center gap-3 px-3 py-2 bg-surface-2 text-[11px] font-semibold text-muted">
            <span className="flex-1 min-w-0 truncate">{options.map((o: any) => o.name || "Attribute").join(" / ")}</span>
            <span className="w-24 text-right">Qty (optional)</span>
            <span className="w-32 text-right">Price / unit</span>
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-line-2">
            {combos.map((c, ci) => {
              const v = varFor(c);
              return (
                <div key={ci} className="flex items-center gap-3 px-3 py-2">
                  <span className="flex-1 min-w-0 text-[13px] text-ink truncate">{c.join(" / ")}</span>
                  <NumberInput className={cellInp + " w-24 text-right tabular-nums"} integer value={v?.qty || ""} placeholder="-"
                    onValue={(n) => upsert(c, { qty: n })} />
                  <div className="relative w-32">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted text-[12px]">$</span>
                    <NumberInput className={cellInp + " w-32 pl-6 text-right tabular-nums"} value={v?.price ?? ""} placeholder="-"
                      onValue={(n, raw) => upsert(c, { price: raw.trim() === "" ? null : n })} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between px-3 py-2 bg-surface-2/60 text-[12px]">
            <span className="text-muted">{combos.length} variant{combos.length !== 1 ? "s" : ""} · price is per unit; blank uses the lot's unit price · qty optional</span>
            <span className="font-semibold text-ink tabular-nums">Total: {total.toLocaleString()} units</span>
          </div>
        </div>
      )}
    </div>
  );
}

// R-557: `draft` opens the form on a spreadsheet row being imported. Saving hands the row
// back exactly as a create would have stored it, and nothing is written until the import adds it.
function LotForm({ initial, prefill, onClose, suppliers, categories, mediaBase, lots, pasteIndex = 0, pasteTotal = 0, batchFrom = "paste", draft }: { initial?: Lot | null; prefill?: Partial<Lot> | null; onClose: () => void; deals: Deal[]; suppliers: string[]; categories: string[]; mediaBase: string; lots: Lot[]; pasteIndex?: number; pasteTotal?: number; batchFrom?: "paste" | "split"; draft?: { label: string; onSave: (d: LotDraft & { photo_paths: string[] }) => void } }) {
  const [name, setName] = useState(initial?.name ?? prefill?.name ?? "");
  const [desc, setDesc] = useState(initial?.description ?? prefill?.description ?? "");
  const [category, setCategory] = useState(initial?.category ?? prefill?.category ?? "");
  const [qty, setQty] = useState(initial?.quantity ?? prefill?.quantity ?? 1);
  const [cost, setCost] = useState(initial?.total_cost ?? prefill?.total_cost ?? 0);
  const [supplier, setSupplier] = useState(initial?.supplier ?? prefill?.supplier ?? "");
  const [location, setLocation] = useState(initial?.location ?? prefill?.location ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? prefill?.notes ?? "");
  const [sentWa, setSentWa] = useState(initial?.sent_whatsapp ?? prefill?.sent_whatsapp ?? false);
  const [sentEmail, setSentEmail] = useState(initial?.sent_email ?? prefill?.sent_email ?? false);
  const [photos, setPhotos] = useState<string[]>(() => {
    // A manifest split (R-379) hands a new lot the paths of photos taken from its lines.
    if (!initial && Array.isArray((prefill as any)?.photo_paths)) return (prefill as any).photo_paths;
    try { return JSON.parse(initial?.photos_json ?? "[]") ?? []; } catch { return []; }
  });
  const [manifestPath, setManifestPath] = useState<string | null>(initial?.manifest_path ?? null);
  const [newManifestFile, setNewManifestFile] = useState<string | null>((!initial && (prefill as any)?.manifest_file) || null); // picked file for a not-yet-created lot (or a split's own file)
  const savedManifestId: string | null = (!initial && (prefill as any)?.manifest_id) || null; // R-564
  const [saving, setSaving] = useState(false);

  // Structured extras (details_json). Public: pallets/msrp/sizeRun/moq + the volume
  // ladder. Internal: your cost and the supplier.
  // Seed from the edited lot, or from a pasted-load prefill.
  const seedDetails = (): LotDetails => {
    try { return JSON.parse((initial?.details_json ?? (prefill as any)?.details_json) || "{}") ?? {}; }
    catch { return {}; }
  };
  const [details0] = useState<DraftDetails>(seedDetails);
  // R-569: a lot made from a delivery. Its quantity is the delivery's live count, kept by the server.
  const fromDelivery = details0.load_id || "";
  const [showBrands, setShowBrands] = useState(!!details0.show_brands);
  // The Selling price selector's four modes. "per_pallet" is an ENTRY mode, not a stored
  // price_type — it saves as "total" with the price multiplied out across the pallets,
  // the same trick qty_basis plays for quantity. So `ask` holds the quoted per-pallet
  // figure in that mode, and the whole-load / per-unit price in the others.
  const [priceMode, setPriceMode] = useState<"per_unit" | "total" | "per_pallet" | "custom">(
    details0.price_basis === "per_pallet"
      ? "per_pallet"
      : ((initial?.price_type ?? prefill?.price_type ?? "per_unit") as "per_unit" | "total" | "custom")
  );
  const [ask, setAsk] = useState(
    details0.price_basis === "per_pallet" && (details0.price_per_pallet ?? 0) > 0
      ? details0.price_per_pallet!
      : (initial?.asking_price ?? prefill?.asking_price ?? 0)
  );
  // Multi-category: seed from details.categories, else the single legacy category column.
  const [cats, setCats] = useState<string[]>(() => {
    const list = details0.categories && details0.categories.length ? details0.categories : (category ? [category] : []);
    return Array.from(new Set(list.map((c) => c.trim()).filter(Boolean)));
  });
  // Brand / style tags (R-310). A separate list from the categories above, on purpose —
  // categories are buyer segments and reach the homepage; tags only filter. See lib/tags.ts.
  const [tags, setTags] = useState<string[]>(() => dedupeTags(details0.tags));
  const [sku, setSku] = useState<string>(details0.sku ?? "");
  const [condition, setCondition] = useState<string>(details0.condition ?? (prefill as any)?.condition ?? "");
  const [pallets, setPallets] = useState<number>(details0.pallets ?? 0);
  // Whether the quantity box holds a per-pallet figure or the whole load. The lot's
  // `quantity` column stays the TOTAL either way; this only changes what you type.
  const [qtyBasis, setQtyBasis] = useState<"total" | "per_pallet">(details0.qty_basis === "per_pallet" ? "per_pallet" : "total");
  const [perPallet, setPerPallet] = useState<number>(details0.qty_per_pallet ?? 0);
  // Optional upper end of a quoted range ("450-500 per pallet"). 0 means a flat count.
  const [perPalletMax, setPerPalletMax] = useState<number>(details0.qty_per_pallet_max ?? 0);
  const [msrp, setMsrp] = useState<number>(details0.msrp ?? 0);
  // Volume pricing (R-247). ONE list, so nothing can disagree: row 0 is the MINIMUM ORDER
  // and `moq` is written from its quantity; every row after it is a break — "this many and
  // up, at this price per unit" — and the last row is the fixed rate by construction,
  // since each row runs until the next begins. A price is optional on any row, because
  // stating a minimum with no ladder is what `moq` alone has always meant.
  const [tiers, setTiers] = useState<LotPriceTier[]>(() => {
    const stored = (details0.price_tiers ?? []).filter((t) => t && t.min_qty > 0).sort((a, b) => a.min_qty - b.min_qty);
    const moq0 = details0.moq ?? 0;
    if (stored.length === 0) return moq0 > 0 ? [{ min_qty: moq0, price: 0 }] : [];
    // A stored MOQ below the cheapest break is still the minimum: keep it as row 0.
    return moq0 > 0 && moq0 < stored[0].min_qty ? [{ min_qty: moq0, price: 0 }, ...stored] : stored;
  });
  const setTier = (i: number, patch: Partial<LotPriceTier>) =>
    setTiers(tiers.map((t, n) => (n === i ? { ...t, ...patch } : t)));
  // "At least this many" — the count is a floor, so every surface reads it as "20,000+".
  const [qtyApprox, setQtyApprox] = useState<boolean>(!!details0.qty_approx);
  // Legacy size_run is preserved on old lots (read-only now — the variant splitter below
  // supersedes it), so editing a pre-existing lot never drops its sizes.
  const [sizeRun] = useState<any[]>(() => (details0.size_run ?? []).map((r: any) => ({ ...r, _key: r._key || crypto.randomUUID() })));
  // Shopify-style variants: attribute types (Brand/Size/Color) + a row per combination.
  const [options, setOptions] = useState<LotOption[]>(() => (details0.options ?? []).map((o: any) => ({ ...o, _key: o._key || crypto.randomUUID() })));
  const [variants, setVariants] = useState<LotVariant[]>(details0.variants ?? []);
  // Every combination of option values (the cartesian product) — the variant grid.
  // Variants are stored sparsely (only rows the seller filled in); the grid looks
  // each combo up by its values, so adding/removing options never orphans data.
  const variantCombos: string[][] = (() => {
    const clean = options.map((o) => o.values.map((v) => v.trim()).filter(Boolean));
    if (!clean.length || clean.some((vs) => vs.length === 0)) return [];
    return clean.reduce<string[][]>((acc, vals) => acc.flatMap((combo) => vals.map((v) => [...combo, v])), [[]]);
  })();
  // Every tag already on another lot — the vocabulary Jack builds by tagging, which is the
  // one that gets good. It is both the menu and the first thing detection matches against,
  // so his own spelling always wins over the seed brand list.
  const knownTags = useMemo(
    () => dedupeTags(lots.flatMap((l) => lotTags(l.details_json))).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })),
    [lots],
  );
  // Brands and styles found in what has been typed so far, offered as one-click chips.
  // Variant option VALUES are included because a "Brand" option is literally a brand list.
  const detectedTags = suggestTags([name, desc, ...options.flatMap((o) => o.values)].join(" · "), knownTags)
    .filter((t) => !isTagged(tags, t));
  const sameVals = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  const variantFor = (combo: string[]) => variants.find((v) => sameVals(v.values, combo));
  // When the lot is split into variants, its total quantity IS the sum of the splits.
  const variantTotal = variantCombos.reduce((s, c) => s + (variantFor(c)?.qty || 0), 0);
  // The number that actually gets stored on the lot. Per-pallet entry multiplies out;
  // with no pallet count there is nothing to multiply, so it falls back to what was typed.
  const perPalletTotal = pallets > 0 ? perPallet * pallets : perPallet;
  const totalUnits = qtyBasis === "per_pallet" ? perPalletTotal : qty;
  // "5,000+ at $6.00 / unit · 20,000+ at $5.00 / unit" — the ladder read back before it
  // is saved. A row with no price yet contributes nothing but its minimum.
  const tierPreview = tiers
    .filter((t) => t.min_qty > 0)
    .sort((a, b) => a.min_qty - b.min_qty)
    .map((t) => `${t.min_qty.toLocaleString()}+${t.price > 0 ? ` at ${fmtAmount(t.price)} / unit` : ""}`)
    .join(" · ");
  // A quoted range ("450-500 per pallet") stores its LOW end, so the lot never claims
  // stock the supplier did not promise; the upper end is shown, not stored as quantity.
  const perPalletTotalMax = perPalletMax > perPallet && pallets > 0 ? perPalletMax * pallets : 0;
  // Per-unit price at the quoted pallet size — the figure a buyer actually compares on.
  // Fewer units on a pallet makes each unit dearer, so a range inverts across the ends.
  const perPalletUnitPrice = (() => {
    if (priceMode !== "per_pallet" || ask <= 0) return "";
    const lo = qtyBasis === "per_pallet" ? perPallet : (pallets > 0 ? Math.round(totalUnits / pallets) : 0);
    const hi = qtyBasis === "per_pallet" ? perPalletMax : 0;
    if (lo <= 0) return "";
    const high = ask / lo;
    const low = hi > lo ? ask / hi : high;
    return low < high ? ` · ${fmtAmount(low)} to ${fmtAmount(high)} / unit` : ` · ${fmtAmount(high)} / unit`;
  })();
  // Third price mode: a free-text price shown verbatim (no per-unit math).
  const [priceText, setPriceText] = useState<string>(details0.price_text ?? "");
  const [openToOffers, setOpenToOffers] = useState<boolean>(details0.open_to_offers ?? false);
  // R-559: 0 = stays up until taken down; N = comes off the site N days after its last renewal.
  const [expireDays, setExpireDays] = useState<number>(Math.min(Math.max(0, Math.floor(details0.expire_days ?? 0)), MAX_EXPIRE_DAYS));
  const [dragActive, setDragActive] = useState(false); // dropzone highlight while dragging files

  const pickManifest = async () => {
    const f = await openDialog({ multiple: false, filters: [{ name: "Manifest", extensions: ["pdf", "csv", "xlsx", "xls"] }] });
    if (typeof f !== "string") return;
    if (initial) {
      try { const rel = await api.attachLotManifest(initial.id, f); setManifestPath(rel); } catch (e: any) { toast(String(e), "error"); }
    } else {
      setNewManifestFile(f);
    }
  };
  const clearManifest = async () => {
    if (initial && manifestPath) {
      try { await api.removeLotManifest(initial.id); setManifestPath(null); } catch (e: any) { toast(String(e), "error"); }
    } else {
      setNewManifestFile(null);
    }
  };
  const manifestLabel = (manifestPath || newManifestFile)?.split(/[/\\]/).pop() || "";
  const [lightbox, setLightbox] = useState<{ photos: string[]; index: number } | null>(null);
  const [rotatingIdx, setRotatingIdx] = useState<number | null>(null);
  const rotatePhoto = async (index: number, degrees = 90) => {
    if (!initial || rotatingIdx !== null) return;
    const p = photos[index];
    if (!p) return;
    setRotatingIdx(index);
    try {
      const updated = await api.rotateLotPhoto(initial.id, p, degrees);
      setPhotos(updated);
      setLightbox((prev) => prev ? { photos: updated, index: Math.min(prev.index, Math.max(0, updated.length - 1)) } : null);
      toast("Photo rotated");
    } catch (e: any) {
      toast(String(e), "error");
    } finally {
      setRotatingIdx(null);
    }
  };

  useEffect(() => {
    if (!lightbox) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
      if (e.key === "ArrowRight") setLightbox((prev) => prev ? { ...prev, index: Math.min(prev.index + 1, prev.photos.length - 1) } : null);
      if (e.key === "ArrowLeft") setLightbox((prev) => prev ? { ...prev, index: Math.max(prev.index - 1, 0) } : null);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [lightbox]);

  // Import photos (drag-dropped or dialog-picked). For an existing lot, copy into
  // the synced media folder now; for a new lot, stage raw paths until it's created.
  const importPhotos = async (picked: string[]) => {
    if (picked.length === 0) return;
    try {
      if (initial) {
        const rel = await api.importLotPhotos(initial.id, picked);
        setPhotos((prev) => [...prev, ...rel]);
      } else {
        setPhotos((prev) => [...prev, ...picked]);
      }
    } catch (e: any) { toast(String(e), "error"); }
  };
  const openPicker = async () => {
    const f = await openDialog({ multiple: true, filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }] });
    const picked = Array.isArray(f) ? f : (typeof f === "string" ? [f] : []);
    importPhotos(picked);
  };

  // Native file drag-drop onto the form (Tauri webview). Registered while the form
  // is open; the highlight tracks enter/over, drop imports the image files.
  useEffect(() => {
    let un: (() => void) | undefined;
    let cancelled = false;
    getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") setDragActive(true);
      else if (p.type === "leave") setDragActive(false);
      else if (p.type === "drop") {
        setDragActive(false);
        const imgs = p.paths.filter((path) => /\.(jpe?g|png|webp|gif)$/i.test(path));
        if (imgs.length) importPhotos(imgs);
      }
    }).then((fn) => { if (cancelled) fn(); else un = fn; }).catch(() => {});
    return () => { cancelled = true; if (un) un(); };
  }, []);

  // Confirm before discarding an edited form — a stray backdrop click can't close it.
  const initialSnapshot = useRef({
    name, desc, category, qty, cost, ask, priceMode, priceText, openToOffers, expireDays,
    supplier, location, notes, sentWa, sentEmail,
    photos: photos.length, pallets, msrp, qtyApprox, tiers: JSON.stringify(tiers), sizeRun: JSON.stringify(sizeRun),
    variants: JSON.stringify({ options, variants }),
    cats: JSON.stringify(cats), tags: JSON.stringify(tags), condition, qtyBasis, perPallet, sku,
  }).current;
  const isDirty = () =>
    name !== initialSnapshot.name || desc !== initialSnapshot.desc || category !== initialSnapshot.category ||
    qty !== initialSnapshot.qty || cost !== initialSnapshot.cost || ask !== initialSnapshot.ask ||
    priceMode !== initialSnapshot.priceMode || priceText !== initialSnapshot.priceText || openToOffers !== initialSnapshot.openToOffers || expireDays !== initialSnapshot.expireDays ||
    supplier !== initialSnapshot.supplier || location !== initialSnapshot.location || notes !== initialSnapshot.notes ||
    sentWa !== initialSnapshot.sentWa || sentEmail !== initialSnapshot.sentEmail ||
    qtyBasis !== initialSnapshot.qtyBasis || perPallet !== initialSnapshot.perPallet ||
    photos.length !== initialSnapshot.photos || pallets !== initialSnapshot.pallets || msrp !== initialSnapshot.msrp ||
    qtyApprox !== initialSnapshot.qtyApprox || JSON.stringify(tiers) !== initialSnapshot.tiers ||
    JSON.stringify(sizeRun) !== initialSnapshot.sizeRun || !!newManifestFile ||
    JSON.stringify({ options, variants }) !== initialSnapshot.variants ||
    JSON.stringify(cats) !== initialSnapshot.cats || JSON.stringify(tags) !== initialSnapshot.tags ||
    condition !== initialSnapshot.condition || sku !== initialSnapshot.sku;
  const requestClose = () => {
    if (isDirty() && !confirm(draft ? "Discard your changes to this row?" : "Discard this lot? Your changes will be lost.")) return;
    onClose();
  };

  const submit = async () => {
    if (!name.trim()) return;
    // A per-pallet price with no pallet count would store the PALLET price as the whole
    // load price - the exact 20x understatement this mode exists to stop. Refuse it.
    if (priceMode === "per_pallet" && ask > 0 && pallets <= 0) {
      toast("Add a pallet count - a per-pallet price needs one to work out the load price", "error");
      return;
    }
    setSaving(true);
    try {
      // Build the public/internal extras blob. Undefined when everything's empty
      // so we don't persist an empty object.
      const cleanRun = sizeRun.filter((r) => r.size.trim());
      // Carry avg_msrp through (it's parser-derived, not an editable field) so an
      // edit-save doesn't silently drop it from the blast.
      const avgMsrp = details0.avg_msrp ?? null;
      // Custom price: persist the free text in details_json; the numeric ask is 0/ignored.
      const isCustom = priceMode === "custom";
      const priceTextClean = isCustom ? priceText.trim() : "";
      // Per-pallet is an ENTRY mode: it stores the whole-load price under price_type
      // "total", so nothing downstream has to learn a fourth price_type. With no pallet
      // count there is nothing to multiply by, so the typed figure stands as the total.
      const perPalletPriced = priceMode === "per_pallet" && ask > 0 && pallets > 0;
      const storedPriceType = priceMode === "per_pallet" ? "total" : priceMode;
      const effAsk = isCustom ? 0 : perPalletPriced ? ask * pallets : ask;
      // Variants: keep only fully-named option types with values, and only variant
      // rows the seller actually stocks (a qty or a price).
      const cleanOptions = options
        .map((o) => ({ name: o.name.trim(), values: o.values.map((v) => v.trim()).filter(Boolean) }))
        .filter((o) => o.name && o.values.length > 0);
      const cleanVariants: LotVariant[] = cleanOptions.length > 0
        ? variants.filter((v) => v.qty > 0 || (v.price != null && v.price > 0))
                  .map((v) => ({ values: v.values, qty: v.qty || 0, price: v.price != null && v.price > 0 ? v.price : null }))
        : [];
      const hasVariants = cleanOptions.length > 0 && cleanVariants.length > 0;
      // When the lot is split into variants, the total quantity IS the sum of the splits
      // (Jack: "do variants then quantity"). Otherwise the plain Quantity box wins.
      const variantQtyTotal = cleanVariants.reduce((s, v) => s + (v.qty || 0), 0);
      // Variants win ONLY when they actually carry counts. Since R-232 a variant may be
      // price-only ("this size costs this much, ask for counts"), and a lot split that
      // way sums to zero — which would wipe the typed quantity and take the lot's whole
      // value with it, since load price is unit price times quantity.
      const variantsCarryQty = variantQtyTotal > 0;
      // Variants win, then the per-pallet multiplication, then the plain box. What
      // lands in `quantity` is always the total unit count.
      const effQty = hasVariants && variantsCarryQty ? variantQtyTotal : totalUnits;
      const cleanCats = Array.from(new Set(cats.map((c) => c.trim()).filter(Boolean)));
      const cleanTags = dedupeTags(tags);
      const primaryCat = cleanCats[0] || category.trim() || "";
      const conditionClean = condition.trim();
      // The ladder, cleaned: rows need a quantity, a price is optional, and the MOQ is
      // simply the lowest quantity on it. Only priced rows become breaks — a bare row 0
      // is the "minimum order, ask for a price" case and stores nothing but `moq`.
      const cleanTierRows = tiers.filter((t) => t && t.min_qty > 0).sort((a, b) => a.min_qty - b.min_qty);
      const moqOut = cleanTierRows.length ? cleanTierRows[0].min_qty : 0;
      const cleanTiers: LotPriceTier[] = cleanTierRows.filter((t) => t.price > 0).map((t) => ({ min_qty: t.min_qty, price: t.price }));
      const detailsObj: DraftDetails = { pallets: pallets || null, msrp: msrp || null, avg_msrp: avgMsrp, moq: moqOut || null, size_run: cleanRun };
      if (cleanTiers.length) detailsObj.price_tiers = cleanTiers;
      // A floor, not a count. `quantity` still holds the figure typed — this only says
      // how to read it, so nothing that sums stock moves.
      if (qtyApprox) detailsObj.qty_approx = true;
      // Remember how the quantity was entered so re-opening the form shows the same
      // figure back, instead of a total the supplier never quoted.
      if (!hasVariants && qtyBasis === "per_pallet" && perPallet > 0) {
        detailsObj.qty_basis = "per_pallet";
        detailsObj.qty_per_pallet = perPallet;
        // Only a real range is kept — a max at or below the low end is just the low end.
        if (perPalletMax > perPallet) detailsObj.qty_per_pallet_max = perPalletMax;
      }
      // Remember the quoted per-pallet price so the form shows it back and every surface
      // can print "$1,500 per pallet" rather than only the multiplied-out total.
      if (perPalletPriced) {
        detailsObj.price_basis = "per_pallet";
        detailsObj.price_per_pallet = ask;
      }
      if (priceTextClean) detailsObj.price_text = priceTextClean;
      if (openToOffers) detailsObj.open_to_offers = true;
      if (expireDays > 0) detailsObj.expire_days = Math.min(expireDays, MAX_EXPIRE_DAYS);
      if (hasVariants) { detailsObj.options = cleanOptions; detailsObj.variants = cleanVariants; }
      if (cleanCats.length) detailsObj.categories = cleanCats;
      if (cleanTags.length) detailsObj.tags = cleanTags;
      if (conditionClean) detailsObj.condition = conditionClean;
      // Price-reduction: when editing and the asking price DROPS, remember the prior (higher)
      // price so the card/detail/storefront can show "reduced from X". Keep the original
      // "was" across repeated drops; clear it once the price climbs back to/above it.
      let prevPrice: number | null = details0.prev_price ?? null;
      if (initial && !isCustom) {
        const oldAsk = initial.asking_price;
        if (effAsk > 0 && oldAsk > 0 && effAsk < oldAsk) {
          prevPrice = prevPrice != null ? Math.max(prevPrice, oldAsk) : oldAsk;
        } else if (prevPrice != null && effAsk >= prevPrice) {
          prevPrice = null;
        }
      }
      const showPrev = !!(prevPrice != null && prevPrice > effAsk && effAsk > 0);
      if (showPrev) detailsObj.prev_price = prevPrice;
      // Preserve a manifest summary seeded from the analyzer (or a prior save) — the save
      // rebuilds detailsObj from fields, so it would otherwise be dropped.
      if (details0.manifest) detailsObj.manifest = details0.manifest;
      if (fromDelivery) {
        detailsObj.load_id = fromDelivery;
        if (showBrands) detailsObj.show_brands = true;
        if (details0.sold_by_count) detailsObj.sold_by_count = true;
      }
      // R-714: kept through an edit. off_site holds a lot made from a count off the storefront; from_counts is what
      // each load's count put in, so bringing that load in again replaces it instead of adding it twice.
      if (details0.off_site) detailsObj.off_site = true;
      if (details0.source?.draft_id) detailsObj.source = details0.source;
      if (details0.no_blast) {
        detailsObj.no_blast = 1;
        detailsObj.no_blast_reason = details0.no_blast_reason;
        detailsObj.off_site = true;
      }
      if (details0.from_counts) detailsObj.from_counts = details0.from_counts;
      const skuClean = sku.trim().slice(0, 64);
      if (skuClean) detailsObj.sku = skuClean;
      const hasDetails = !!detailsObj.source || !!detailsObj.no_blast || !!skuClean || !!details0.off_site || !!details0.from_counts || !!fromDelivery || !!pallets || !!msrp || !!moqOut || cleanTiers.length > 0 || qtyApprox || avgMsrp != null || cleanRun.length > 0 || !!priceTextClean || hasVariants || openToOffers || !!details0.manifest || cleanCats.length > 0 || cleanTags.length > 0 || !!conditionClean || showPrev || perPalletPriced || expireDays > 0 || !!details0.expire_days;
      const detailsJson = hasDetails ? JSON.stringify(detailsObj) : undefined;
      // Canonicalise on the way out. LocationField already emits the right shape,
      // but a PREFILLED lot (paste-a-load) can reach save without the field ever
      // being touched, so the parse runs here too.
      const locParts = parseLocation(location);
      const locClean = formatLocation(locParts.city, locParts.state);
      if (draft) {
        draft.onSave({ name: name.trim(), description: desc || null, category: primaryCat || null, quantity: effQty, total_cost: cost, asking_price: effAsk, price_type: storedPriceType, notes: notes.trim() || null, supplier: supplier.trim() || null, location: locClean || null, details_json: detailsJson ?? null, manifest_file: newManifestFile, sent_whatsapp: sentWa, sent_email: sentEmail, photo_paths: photos });
      } else if (initial) {
        await api.updateLot(initial.id, { name: name.trim(), description: desc || null, category: primaryCat || null, quantity: effQty, totalCost: cost, askingPrice: effAsk, photos, notes: notes.trim() || null, sentWhatsapp: sentWa, sentEmail: sentEmail, supplier: supplier.trim() || null, location: locClean || null, priceType: storedPriceType, detailsJson });
      } else {
        // Duplicate guard: warn (don't block) if a still-listed lot already has this
        // name — a legitimate re-buy of the same product can recur.
        const dupe = lots.find((l) => (l.name || "").trim().toLowerCase() === name.trim().toLowerCase() && l.status !== "archived");
        if (dupe && !confirm(`A lot named "${dupe.name}" already exists (${dupe.status}). Add another anyway?`)) { setSaving(false); return; }
        const lot = await api.createLot({ name: name.trim(), quantity: effQty, totalCost: cost, askingPrice: effAsk, description: desc || undefined, category: primaryCat || undefined, notes: notes.trim() || undefined, supplier: supplier.trim() || undefined, location: locClean || undefined, priceType: storedPriceType, detailsJson });
        // Photos were picked as raw paths; copy them into the lot's synced media folder now that it has an id.
        if (photos.length > 0) {
          const rel = await api.importLotPhotos(lot.id, photos);
          await api.updateLot(lot.id, { photos: rel });
        }
        if (newManifestFile) await api.attachLotManifest(lot.id, newManifestFile);
        if (savedManifestId) await api.setManifestLinks(savedManifestId, lot.id, null).catch(() => {});
        if (sentWa || sentEmail) await api.updateLot(lot.id, { sentWhatsapp: sentWa, sentEmail: sentEmail });
      }
      // Persist every typed-in category so each is a reusable pick next time (idempotent —
      // create_category dedupes case-insensitively).
      if (!draft) cleanCats.forEach((c) => api.createCategory({ label: c }).catch(() => {}));
      onClose();
    } catch (e: any) { toast(String(e), "error"); }
    setSaving(false);
  };

  return (
    <>
    <div className="fixed inset-0 z-50 bg-surface flex flex-col inv-form-in">
      <div className="w-full h-full flex flex-col">
        <div className="border-b border-line flex-shrink-0">
          <div className="max-w-[860px] mx-auto w-full flex justify-between items-center gap-3 px-6 py-3.5">
            <div className="min-w-0">
              <div className="flex items-baseline gap-2 flex-wrap">
                <h3 className="text-[15px] font-semibold text-ink">{initial ? "Edit lot" : "New lot"}</h3>
                {/* Stepping through a pasted batch: say which load this is, so a long
                    paste never leaves you guessing how many are still to come. */}
                {draft && (
                  <StatusPill>{draft.label}</StatusPill>
                )}
                {!initial && !draft && pasteTotal > 0 && (
                  <StatusPill>
                    {batchFrom === "split"
                      ? (pasteTotal > 1 ? `Split ${pasteIndex} of ${pasteTotal}` : "From a manifest split")
                      : (pasteTotal > 1 ? `Pasted load ${pasteIndex} of ${pasteTotal}` : "From a pasted load")}
                  </StatusPill>
                )}
              </div>
              <p className="text-[11.5px] text-muted mt-0.5">
                {initial
                  ? "Update this inventory lot."
                  : draft
                    ? "From your spreadsheet. Changes stay in the import until you add the lots."
                  : pasteTotal > 0
                    ? `${batchFrom === "split" ? "Filled in from the manifest split, with its own manifest file and photos. Check it before saving." : "Filled in from the text you pasted. Check it before saving."}${pasteTotal > 1 ? " Saving opens the next one." : ""}`
                    : "Add a lot to your inventory. Only a name is required."}
              </p>
            </div>
            <button onClick={requestClose} className="w-8 h-8 flex items-center justify-center rounded-lg text-muted hover:text-ink-2 hover:bg-surface-2 transition-colors flex-shrink-0"><X size={16} /></button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-[860px] mx-auto px-6 py-6 space-y-6">

          <div className="space-y-3">
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Name</label>
              <input className={inp} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Nike overstock, mixed sneakers" autoFocus />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">SKU</label>
              <input className={inp} value={sku} onChange={(e) => setSku(e.target.value)} maxLength={64} placeholder="Your SKU for it, if it has one" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Categories</label>
              <ChipMultiSelect value={cats} onChange={setCats} options={categories} placeholder="Type or pick categories" />
              <p className="text-[10.5px] text-muted mt-1">Pick one or more, type to add a new category. The first is used for buyer segments.</p>
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Tags</label>
              <ChipMultiSelect value={tags} onChange={setTags} options={knownTags} toggle={toggleTag}
                placeholder="Brands and styles: Nike, Air Max, streetwear" createLabel="Add" suggestions={detectedTags} />
              <p className="text-[10.5px] text-muted mt-1">Brands and styles, so buyers can filter the storefront and the website by them. Not a buyer segment. That is what categories are for.</p>
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Description</label>
              <input className={inp} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="A short summary buyers will see" />
            </div>
          </div>

          <div className="pt-5 border-t border-line-2 space-y-3">
            <div className="text-[12px] font-semibold text-ink">Condition &amp; location</div>
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Condition <span className="font-normal text-muted">(optional)</span></label>
              <ConditionField value={condition} onChange={setCondition} />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Location <span className="font-normal text-muted">(where the load ships FOB)</span></label>
              <LocationField value={location} onChange={setLocation} />
            </div>
          </div>

          <div className="pt-5 border-t border-line-2 space-y-3">
            <div className="text-[12px] font-semibold text-ink">Quantity &amp; variants</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12.5px] font-medium text-ink-2 mb-1">
                  {variantTotal > 0 ? "Total quantity (units)" : qtyBasis === "per_pallet" ? "Units per pallet" : "Total quantity (units)"}
                </label>
                {fromDelivery ? (
                  <div className={inp + " tabular-nums bg-surface-2 text-ink flex items-center justify-between"}>
                    <span>{(qty || 0).toLocaleString()}</span>
                    <span className="text-[10.5px] text-muted font-normal">follows the delivery</span>
                  </div>
                ) : variantTotal > 0 ? (
                  <div className={inp + " tabular-nums bg-surface-2 text-ink flex items-center justify-between"}>
                    <span>{variantTotal.toLocaleString()}</span>
                    <span className="text-[10.5px] text-muted font-normal">auto from variants</span>
                  </div>
                ) : qtyBasis === "per_pallet" ? (
                  <div className="flex items-center gap-1.5">
                    <NumberInput className={inp + " tabular-nums"} integer value={perPallet || ""} onValue={(n) => setPerPallet(n)} placeholder="450" />
                    <span className="text-[12px] text-muted flex-shrink-0">to</span>
                    <NumberInput className={inp + " tabular-nums"} integer value={perPalletMax || ""} onValue={(n) => setPerPalletMax(n)} placeholder="optional" />
                  </div>
                ) : (
                  <NumberInput className={inp + " tabular-nums"} integer value={qty || ""} onValue={(n) => setQty(n)} placeholder="0" />
                )}
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Pallets</label>
                <NumberInput className={inp + " tabular-nums"} integer value={pallets || ""} onValue={(n) => setPallets(n)} placeholder="0" />
              </div>
            </div>

            {/* Suppliers quote either the whole load or a per-pallet count. Saying which
                removes the guesswork — the total that will actually be stored is shown below. */}
            {variantTotal === 0 && !fromDelivery && (
              <div>
                <label className="block text-[12.5px] font-medium text-ink-2 mb-1">That quantity is</label>
                <div className="flex gap-1 bg-surface-3 rounded-lg p-0.5">
                  {([["total", "The whole load"], ["per_pallet", "Per pallet"]] as const).map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setQtyBasis(v)}
                      className={`flex-1 h-8 rounded-md text-[12px] font-medium transition-all duration-[140ms] ${qtyBasis === v ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink-2"}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {qtyBasis === "per_pallet" && (
                  <p className="text-[11.5px] mt-1.5 tabular-nums">
                    {pallets > 0 && perPallet > 0 ? (
                      <span className="text-ink-2">
                        {perPallet.toLocaleString()}{perPalletMax > perPallet ? ` to ${perPalletMax.toLocaleString()}` : ""} × {pallets} pallet{pallets === 1 ? "" : "s"} ={" "}
                        <span className="font-semibold text-ink">
                          {perPalletTotal.toLocaleString()}{perPalletTotalMax ? ` to ${perPalletTotalMax.toLocaleString()}` : ""} units
                        </span>
                        {perPalletTotalMax ? ": the lower figure is what's stored, so the lot never over-promises" : " stored on this lot"}
                      </span>
                    ) : (
                      <span className="text-warning-ink">Add a pallet count and the total is worked out for you.</span>
                    )}
                  </p>
                )}
              </div>
            )}
            {variantTotal === 0 && (
              <label className="flex items-start gap-2.5 cursor-pointer rounded-lg border border-line bg-surface-2/50 px-3 py-2.5">
                <input type="checkbox" className="accent-accent mt-0.5 flex-shrink-0" checked={qtyApprox} onChange={(e) => setQtyApprox(e.target.checked)} />
                <span className="min-w-0">
                  <span className="text-[12.5px] font-medium text-ink">At least this many</span>
                  <span className="block text-[11px] text-muted mt-0.5">
                    For a load you can&rsquo;t count exactly. Shows as{" "}
                    <span className="tabular-nums font-medium text-ink-2">{(totalUnits || 20000).toLocaleString()}+ units</span> everywhere.
                  </span>
                </span>
              </label>
            )}
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Split into variants <span className="font-normal text-muted">(optional, e.g. 2 brands in one deal)</span></label>
              <VariantSplitEditor options={options} variants={variants} onOptions={setOptions} onVariants={setVariants} />
            </div>
          </div>

          <div className="pt-5 border-t border-line-2 space-y-3">
            <div className="text-[12px] font-semibold text-ink">Pricing</div>
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">MSRP (total retail)</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-[12px]">$</span>
                <NumberInput className={inp + " pl-6 tabular-nums"} value={msrp || ""} onValue={(n) => setMsrp(n)} placeholder="0.00" />
              </div>
            </div>
            <div>
            <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Selling price</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 bg-surface-3 rounded-lg p-0.5 mb-2">
              {(["per_unit", "total", "per_pallet", "custom"] as const).map(pt => (
                <button key={pt} onClick={() => setPriceMode(pt)}
                  className={`text-[12px] font-medium h-8 rounded-md transition-colors ${priceMode === pt ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink-2"}`}>
                  {pt === "per_unit" ? "Per unit" : pt === "total" ? "Fixed total" : pt === "per_pallet" ? "Per pallet" : "Custom text"}
                </button>
              ))}
            </div>
            {priceMode === "custom" ? (
              <input className={inp} value={priceText} maxLength={80} onChange={(e) => setPriceText(e.target.value)}
                placeholder="e.g. 10,000+ units at $10/unit, or Best offer" />
            ) : (
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-[12px]">$</span>
                <NumberInput className={inp + " pl-6"} value={ask || ""} onValue={(n) => setAsk(n)}
                  placeholder={priceMode === "per_pallet" ? "1500.00" : "0.00"} />
              </div>
            )}
            {/* A per-pallet quote is stored multiplied out, so show the arithmetic before
                it is saved — and the per-unit price at the quoted pallet size, which is
                the number a buyer actually compares on. */}
            {priceMode === "per_pallet" && (
              <p className="text-[11.5px] mt-1.5 tabular-nums">
                {ask > 0 && pallets > 0 ? (
                  <span className="text-ink-2">
                    {fmtAmount(ask)} × {pallets} pallet{pallets === 1 ? "" : "s"} ={" "}
                    <span className="font-semibold text-ink">{fmtAmount(ask * pallets)}</span>
                    {perPalletUnitPrice}
                  </span>
                ) : (
                  <span className="text-warning-ink">Add a pallet count above and the load price is worked out for you.</span>
                )}
              </p>
            )}
            </div>
            {/* Volume pricing (R-247). Row 0 is the minimum order — its quantity is what
                `moq` is saved from — and each row below it is a break that runs until the
                next one starts, so the bottom row is the fixed rate for anything above it.
                Jack's own example: 5,000 MOQ at $6, 20,000+ at $5. */}
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">
                Minimum order &amp; volume pricing <span className="font-normal text-muted">(optional)</span>
              </label>
              {tiers.length === 0 ? (
                <button type="button" onClick={() => setTiers([{ min_qty: 0, price: 0 }])}
                  className="w-full h-9 rounded-lg border border-dashed border-line text-[12.5px] text-muted hover:text-ink-2 hover:border-accent/50 transition-colors">
                  Set a minimum order
                </button>
              ) : (
                <div className="space-y-1.5">
                  {tiers.map((t, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <span className="text-[11.5px] text-muted w-[86px] flex-shrink-0">{i === 0 ? "Minimum order" : "Then from"}</span>
                      <NumberInput className={cellInp + " tabular-nums w-[92px] flex-shrink-0"} integer value={t.min_qty || ""}
                        onValue={(n) => setTier(i, { min_qty: n })} placeholder={i === 0 ? "5000" : "20000"} />
                      <span className="text-[11.5px] text-muted flex-shrink-0">units</span>
                      <div className="relative flex-1 min-w-0 max-w-[124px]">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted text-[12px]">$</span>
                        <NumberInput className={cellInp + " pl-5 tabular-nums w-full"} value={t.price || ""}
                          onValue={(n) => setTier(i, { price: n })} placeholder="0.00" />
                      </div>
                      <span className="text-[11.5px] text-muted flex-shrink-0">/ unit</span>
                      <button type="button" onClick={() => setTiers(tiers.filter((_, n) => n !== i))}
                        className="text-muted hover:text-danger-ink p-1 flex-shrink-0" title="Remove"><X size={14} /></button>
                    </div>
                  ))}
                  <button type="button"
                    onClick={() => setTiers([...tiers, { min_qty: 0, price: 0 }])}
                    className="text-[12px] text-accent hover:text-accent-hover font-medium inline-flex items-center gap-1">
                    <Plus size={13} /> Add a price break
                  </button>
                  <p className="text-[11.5px] text-muted tabular-nums">
                    {tierPreview
                      ? <>{tierPreview}. The last break is the fixed rate above it.</>
                      : <span className="text-warning-ink">Add a quantity, and a price per unit if you want to state one.</span>}
                  </p>
                </div>
              )}
            </div>
            <label className="flex items-start gap-2.5 cursor-pointer mt-1 rounded-lg border border-line bg-surface-2/50 px-3 py-2.5">
              <input type="checkbox" className="accent-accent mt-0.5 flex-shrink-0" checked={openToOffers} onChange={(e) => setOpenToOffers(e.target.checked)} />
              <span className="min-w-0">
                <span className="text-[12.5px] font-medium text-ink">Open to offers</span>
                <span className="block text-[11px] text-muted mt-0.5">Shows a “Make an offer” form on your storefront so buyers can send you a price.</span>
              </span>
            </label>
            {fromDelivery && (
              <label className="flex items-start gap-2.5 cursor-pointer mt-1 rounded-lg border border-line bg-surface-2/50 px-3 py-2.5">
                <input type="checkbox" className="accent-accent mt-0.5 flex-shrink-0" checked={showBrands} onChange={(e) => setShowBrands(e.target.checked)} />
                <span className="min-w-0">
                  <span className="text-[12.5px] font-medium text-ink">Show the brand breakdown</span>
                  <span className="block text-[11px] text-muted mt-0.5">Your storefront lists each brand with its pairs left. Off, it shows the total only. The count goes down after every sale.</span>
                </span>
              </label>
            )}
            <div className="rounded-lg border border-line bg-surface-2/50 px-3 py-2.5">
              <div className="text-[12.5px] font-medium text-ink">On the site</div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-1.5 text-[12.5px] text-ink-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" name="lot-expire" className="accent-accent" checked={expireDays === 0} onChange={() => setExpireDays(0)} />
                  Stays up until I take it down
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" name="lot-expire" className="accent-accent" checked={expireDays > 0} onChange={() => setExpireDays(expireDays > 0 ? expireDays : 2)} />
                  Comes off after
                  <input type="number" min={1} max={MAX_EXPIRE_DAYS} step={1} value={expireDays > 0 ? expireDays : ""} placeholder="2"
                    onFocus={() => { if (expireDays === 0) setExpireDays(2); }}
                    onChange={(e) => { const n = Math.floor(Number(e.target.value)); setExpireDays(Number.isFinite(n) && n > 0 ? Math.min(n, MAX_EXPIRE_DAYS) : 1); }}
                    className="w-16 h-8 px-2 rounded-lg border border-line bg-surface text-[13px] text-ink tabular-nums" />
                  {expireDays === 1 ? "day" : "days"}
                </label>
              </div>
              {expireDays > 0 && (
                <span className="block text-[11px] text-muted mt-1.5">Taken off the site and archived {expireDays === 1 ? "a day" : `${expireDays} days`} after it was last renewed or edited. Renew starts the time again. You can restore it from archived.</span>
              )}
            </div>
          </div>

          <div className="pt-5 border-t border-line-2 space-y-3">
            <div className="text-[12px] font-semibold text-ink">Photos &amp; files</div>
          <div>
            <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Photos</label>
            {photos.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-2">
                {photos.map((p, i) => (
                  <div key={p + i} className="relative group" draggable onDragStart={(e) => { e.dataTransfer.setData("text/plain", String(i)); }} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const from = parseInt(e.dataTransfer.getData("text/plain")); const to = i; if (from !== to) { const copy = [...photos]; const [moved] = copy.splice(from, 1); copy.splice(to, 0, moved); setPhotos(copy); } }}>
                    <img src={photoSrc(p, mediaBase)} alt="" className={`w-[72px] h-[72px] object-cover rounded-lg border border-line cursor-pointer hover:border-accent transition-colors ${rotatingIdx === i ? "opacity-40" : ""}`} onClick={() => setLightbox({ photos, index: i })} onError={(e) => { (e.target as HTMLImageElement).src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='72' height='72'%3E%3Crect fill='%23f3f4f6' width='72' height='72'/%3E%3Ctext x='36' y='36' text-anchor='middle' dy='.3em' fill='%239ca3af' font-size='10'%3E?%3C/text%3E%3C/svg%3E"; }} />
                    {initial && (
                      <button type="button" disabled={rotatingIdx !== null} onClick={() => void rotatePhoto(i, 90)} title="Rotate 90° clockwise"
                        className="absolute bottom-1 left-1 rounded bg-black/70 text-white p-1 hover:bg-black/90 transition-opacity opacity-90 group-hover:opacity-100 disabled:opacity-40">
                        <RotateCw size={12} />
                      </button>
                    )}
                     <button type="button" onClick={async () => {
                       if (initial) {
                         try { await api.removeLotPhoto(initial.id, p); } catch (e: any) { toast(String(e), "error"); }
                       }
                       setPhotos(photos.filter((_, idx) => idx !== i));
                     }} className="absolute top-1 right-1 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] opacity-0 group-hover:opacity-100 transition-opacity duration-150"><X size={14} /></button>
                  </div>
                ))}
              </div>
            )}
            {/* Dropzone — click to pick, or drag image files onto the form */}
            <button type="button" onClick={openPicker}
              className={`w-full border-2 border-dashed rounded-lg px-3 py-4 flex flex-col items-center justify-center gap-1.5 text-[12px] transition-colors ${dragActive ? "border-accent bg-accent/10 text-accent" : "border-line-3 text-muted hover:border-accent hover:text-accent hover:bg-accent/5"}`}>
              <Upload size={16} />
              <span>Drag photos here or choose files</span>
            </button>
            <p className="text-[9px] text-muted flex items-center gap-1 mt-1.5">
              <Image size={10} /> Photos are copied into your synced folder, so they show on all your devices.
            </p>
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-muted mb-1">Manifest</label>
            {(manifestPath || newManifestFile) ? (
              <div className="flex items-center gap-2 rounded-lg border border-line px-3 py-2">
                <FileText size={14} className="text-muted flex-shrink-0" />
                <span className="text-[12px] text-ink-2 truncate flex-1" title={manifestLabel}>{manifestLabel}</span>
                <button onClick={clearManifest} className="text-[11px] text-muted hover:text-danger-ink">Remove</button>
              </div>
            ) : (
              <button onClick={pickManifest}
                className="flex items-center gap-1.5 text-[12px] text-ink-2 border border-dashed border-line-3 hover:border-accent hover:text-accent px-3 h-9 rounded-lg transition-colors">
                <Plus size={13} /> Add manifest (PDF / CSV)
              </button>
            )}
          </div>

          </div>

          <div className="pt-5 border-t border-line-2 space-y-3">
            <div className="text-[12px] font-semibold text-ink">Notes &amp; status</div>
            <div>
              <label className="block text-[12.5px] font-medium text-ink-2 mb-1">Notes</label>
              <input className={inp} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Authentic, sealed, minor box damage" />
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-0.5">
              <label className="flex items-center gap-2 text-[12px] text-ink-2 cursor-pointer select-none">
                <input type="checkbox" className="accent-accent" checked={sentWa} onChange={(e) => setSentWa(e.target.checked)} />
                <MessageCircle size={13} className="text-success-ink" /> Sent on WhatsApp
              </label>
              <label className="flex items-center gap-2 text-[12px] text-ink-2 cursor-pointer select-none">
                <input type="checkbox" className="accent-accent" checked={sentEmail} onChange={(e) => setSentEmail(e.target.checked)} />
                <Mail size={13} className="text-info-ink" /> Emailed
              </label>
            </div>
          </div>

          {/* Internal — never shown to buyers. Supplier and your cost stay private. The
              MOQ used to live here and did not belong: it is published on the storefront
              and on the BJM site, and it is now part of Pricing where a buyer-facing
              figure belongs. */}
          <div className="bg-surface-2 border border-line rounded-lg p-3 space-y-3">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink-2">
              <Lock size={13} className="text-muted" /> Internal: never shown to buyers
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-muted mb-1">Supplier</label>
              <div className="relative" id="lot-supplier-dropdown">
                <input className={inp} value={supplier} onChange={(e) => setSupplier(e.target.value)} onFocus={(e) => { const dd = document.querySelector("#lot-supplier-opt") as HTMLElement; if (dd) dd.style.display = "block"; }} onBlur={() => setTimeout(() => { const dd = document.querySelector("#lot-supplier-opt") as HTMLElement; if (dd) dd.style.display = "none"; }, 150)}
                  placeholder="Type or pick a supplier" autoComplete="off" />
                <div id="lot-supplier-opt" className="absolute left-0 right-0 mt-1 bg-surface border border-line rounded-lg shadow-lg z-[60] max-h-[200px] overflow-y-auto hidden">
                  {suppliers.filter(s => s.toLowerCase().includes(supplier.toLowerCase())).slice(0, 20).map(s => (
                    <button key={s} type="button" className="w-full text-left px-3 py-2 text-[13px] hover:bg-surface-2 text-ink" onMouseDown={(e) => { e.preventDefault(); setSupplier(s); }}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-muted mb-1">Your cost</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-[12px]">$</span>
                <NumberInput className={inp + " pl-6"} value={cost || ""} onValue={(n) => setCost(n)} placeholder="0.00" />
              </div>
            </div>
          </div>

          </div>
        </div>
        <div className="border-t border-line flex-shrink-0">
          <div className="max-w-[860px] mx-auto w-full flex justify-end gap-2 px-6 py-3.5">
            <button onClick={requestClose} className="px-4 h-9 text-[13px] text-ink-2 border border-line rounded-lg hover:bg-surface-2 transition-colors">Cancel</button>
            <button onClick={submit} disabled={saving || !name.trim()} className="bg-accent hover:bg-accent-hover text-on-accent px-5 h-9 rounded-lg text-[13px] font-medium disabled:opacity-40 transition-colors">
              {saving ? "Saving…" : initial ? "Save changes" : draft ? "Save row" : "Create lot"}
            </button>
          </div>
        </div>
      </div>
    </div>
    {lightbox && (
      <div data-row-fits="fullscreen lightbox" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-sm" onClick={() => setLightbox(null)}>
        <button onClick={() => setLightbox(null)} className="absolute top-4 right-4 text-white/70 hover:text-white p-2"><X size={24} /></button>
        {initial && (
          <div className="absolute top-4 left-4 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <button type="button" disabled={rotatingIdx !== null} onClick={() => void rotatePhoto(lightbox.index, 270)}
              className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium disabled:opacity-40">
              <RotateCcw size={14} /> Rotate left
            </button>
            <button type="button" disabled={rotatingIdx !== null} onClick={() => void rotatePhoto(lightbox.index, 90)}
              className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium disabled:opacity-40">
              <RotateCw size={14} /> Rotate right
            </button>
          </div>
        )}
        <button onClick={(e) => { e.stopPropagation(); setLightbox((prev) => prev && prev.index > 0 ? { ...prev, index: prev.index - 1 } : prev); }} className="absolute left-4 top-1/2 -translate-y-1/2 text-white/70 hover:text-white disabled:opacity-30 p-2" disabled={lightbox.index === 0}><ChevronLeft size={32} /></button>
        <button onClick={(e) => { e.stopPropagation(); setLightbox((prev) => prev && prev.index < prev.photos.length - 1 ? { ...prev, index: prev.index + 1 } : prev); }} className="absolute right-4 top-1/2 -translate-y-1/2 text-white/70 hover:text-white disabled:opacity-30 p-2" disabled={lightbox.index === lightbox.photos.length - 1}><ChevronRight size={32} /></button>
        <img src={photoSrc(lightbox.photos[lightbox.index], mediaBase)} alt="" className="max-w-[90vw] max-h-[90vh] object-contain" onClick={(e) => e.stopPropagation()} />
        <div className="absolute bottom-4 text-white/60 text-[13px]">{lightbox.index + 1} / {lightbox.photos.length}</div>
      </div>
    )}
    </>
  );
}

// Compose + post a lot to the connected Facebook Page. Meta blocks app-posting to
// groups, so this targets a Page. The caption is prefilled from the lot's numbers.
function FbPostModal({ lot, photos, onClose }: { lot: Lot; photos: string[]; onClose: () => void }) {
  const [status, setStatus] = useState<FbStatus | null | undefined>(undefined);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    api.fbStatus().then(setStatus).catch(() => setStatus(null));
    const qty = lot.quantity || 0;
    const isTotal = lot.price_type === "total";
    const isCustom = lot.price_type === "custom";
    const det: LotDetails = (() => { try { return (JSON.parse(lot.details_json || "{}") as LotDetails) ?? {}; } catch { return {} as LotDetails; } })();
    const priceText = isCustom ? (det.price_text || "") : "";
    const perUnit = isTotal && qty > 0 ? lot.asking_price / qty : lot.asking_price;
    const total = lot.price_type === "per_unit" ? lot.asking_price * qty : lot.asking_price;
    const pallet = palletPrice(det);
    const bits: string[] = [];
    if (qty) bits.push(unitsLabel(lot, det));
    if (isCustom && priceText) bits.push(priceText);
    else if (pallet) { bits.push(`${fmtAmount(pallet.perPallet)}/pallet`); bits.push(`${fmtAmount(total)} total`); }
    else if (lot.asking_price > 0) { bits.push(`${fmtAmount(perUnit)}/unit`); bits.push(`${fmtAmount(total)} total`); }
    if (lot.category) bits.push(lot.category);
    const lines = [lot.name || "New lot"];
    if (bits.length) lines.push(bits.join(" · "));
    if (lot.description) { lines.push(""); lines.push(lot.description); }
    setMessage(lines.join("\n"));
  }, [lot]);

  const post = async () => {
    setBusy(true);
    try { setDone(await api.fbPostLot(message, photos)); toast("Posted to Facebook"); }
    catch (e: any) { toast(String(e), "error"); }
    setBusy(false);
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 backdrop-blur-[3px] p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="w-[440px] max-w-full max-h-[88vh] overflow-y-auto bg-surface border border-line rounded-xl shadow-[0_12px_40px_rgba(0,0,0,0.18)]">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line">
          <h3 className="text-[14px] font-semibold text-ink flex items-center gap-2"><Facebook size={15} className="text-accent" /> Post to Facebook</h3>
          <button onClick={onClose} className="text-muted hover:text-ink-2"><X size={16} /></button>
        </div>
        <div className="p-5">
          {status === undefined ? (
            <p className="text-[13px] text-muted">Checking your Facebook connection…</p>
          ) : !status || !status.connected ? (
            <div className="text-[13px] text-ink-2 space-y-2">
              <p>No Facebook Page is connected yet.</p>
              <p className="text-muted">Open <span className="font-medium text-ink-2">Settings → Facebook</span> to connect a Page you manage, then post from here. Facebook doesn’t allow apps to post into groups, so this posts to a Page.</p>
            </div>
          ) : done ? (
            <div className="text-[13px] text-ink-2 space-y-3">
              <p>Posted to <span className="font-medium text-ink">{status.page_name}</span>.</p>
              <div className="flex gap-2">
                <button onClick={() => api.openExternal(`https://www.facebook.com/${done}`).catch(() => {})} className="flex items-center gap-1.5 border border-line text-ink-2 px-3 h-9 rounded-lg text-[12px] hover:bg-surface-2"><ExternalLink size={13} /> View post</button>
                <button onClick={onClose} className="bg-accent hover:bg-accent-hover text-on-accent px-4 h-9 rounded-lg text-[12px] font-medium">Done</button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={7}
                className="w-full text-[13px] bg-surface-2 border border-line rounded-lg px-3 py-2.5 text-ink resize-y focus:outline-none focus:border-accent" placeholder="Write a caption…" />
              <p className="text-[11.5px] text-muted">
                {photos.length > 0 ? `${photos.length} photo${photos.length !== 1 ? "s" : ""} attached · ` : "No photos · "}
                posting to <span className="font-medium text-ink-2">{status.page_name}</span>
              </p>
              <div className="flex justify-end gap-2 pt-1">
                <button onClick={onClose} className="text-[12px] text-muted hover:text-ink-2 px-3 h-9 rounded-lg hover:bg-surface-2">Cancel</button>
                <button onClick={post} disabled={busy || !message.trim()} className="bg-accent hover:bg-accent-hover text-on-accent px-4 h-9 rounded-lg text-[13px] font-medium flex items-center gap-1.5 disabled:opacity-50">
                  {busy ? <RefreshCw size={13} className="animate-spin" /> : <Send size={13} />} {busy ? "Posting…" : "Post to Page"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function LotDetail({ lot, deals, mediaBase, warnings, offers, onOffersChanged, onClose, onEdit, onDuplicate, onStatus, onToggleSent, onLink, onDelete, onChanged, storeUrl, onCopyStoreLink, onOpenStoreLink }: {
  lot: Lot; deals: Deal[]; mediaBase: string; warnings: string[]; offers: Offer[]; onOffersChanged: () => void; onClose: () => void; onEdit: () => void; onDuplicate: () => void;
  onStatus: (s: string) => void; onToggleSent: (c: "whatsapp" | "email" | "facebook") => void; onLink: () => void; onDelete: () => void; onChanged: () => void;
  storeUrl: string | null; onCopyStoreLink: () => void; onOpenStoreLink: () => void;
}) {
  const photos: string[] = (() => { try { return JSON.parse(lot.photos_json || "[]") ?? []; } catch { return []; } })();
  const [big, setBig] = useState(0);
  const [zoom, setZoom] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [mBusy, setMBusy] = useState(false);
  const [fbOpen, setFbOpen] = useState(false);
  const [fbGroupsEnabled, setFbGroupsEnabled] = useState(true);
  const [fbStaging, setFbStaging] = useState(false);
  useEffect(() => {
    const sync = (force = false) => {
      (force ? agentApi.pulse() : agentApi.cachedPulse(30_000))
        .then((p) => setFbGroupsEnabled(p.skills?.facebook_groups_sync !== false))
        .catch(() => {});
    };
    sync(false);
    const onSkills = () => sync(true);
    window.addEventListener("eclipse-skills-updated", onSkills);
    return () => window.removeEventListener("eclipse-skills-updated", onSkills);
  }, []);
  const rotateCurrent = async (degrees = 90) => {
    const p = photos[big];
    if (!p || rotating) return;
    setRotating(true);
    try {
      await api.rotateLotPhoto(lot.id, p, degrees);
      onChanged();
      toast("Photo rotated");
    } catch (e: any) {
      toast(String(e), "error");
    } finally {
      setRotating(false);
    }
  };
  // R-236 — buyers whose history is close to this lot. `null` means not asked
  // yet; an empty array means asked and genuinely nothing is close, which is a
  // real answer and is rendered as one.
  const [matches, setMatches] = useState<LotMatch[] | null>(null);
  const [matching, setMatching] = useState(false);
  // If the photo set shrinks (sync/edit elsewhere) while the detail is open, keep
  // the selected index in range so photos[big] never becomes undefined.
  useEffect(() => { if (big > photos.length - 1) setBig(0); }, [photos.length, big]);

  const addManifest = async () => {
    const f = await openDialog({ multiple: false, filters: [{ name: "Manifest", extensions: ["pdf", "csv", "xlsx", "xls"] }] });
    if (typeof f !== "string") return;
    setMBusy(true);
    try { await api.attachLotManifest(lot.id, f); onChanged(); } catch (e: any) { toast(String(e), "error"); }
    setMBusy(false);
  };
  const removeManifest = async () => {
    setMBusy(true);
    try { await api.removeLotManifest(lot.id); onChanged(); } catch (e: any) { toast(String(e), "error"); }
    setMBusy(false);
  };
  const manifestName = lot.manifest_path ? (lot.manifest_path.split(/[/\\]/).pop() || "manifest") : "";
  const uCost = lot.price_type === "total" && lot.quantity > 0 ? lot.total_cost / lot.quantity : lot.total_cost;
  const uAsk = lot.price_type === "total" && lot.quantity > 0 ? lot.asking_price / lot.quantity : lot.asking_price;
  const profit = lot.price_type === "total" ? lot.asking_price - lot.total_cost : (lot.asking_price - lot.total_cost) * lot.quantity;
  const marginPct = uCost > 0 ? ((uAsk - uCost) / uCost) * 100 : 0;
  const marginStr = uCost > 0 ? `${marginPct.toFixed(0)}%` : "-";
  const totalCostAll = lot.price_type === "per_unit" ? lot.total_cost * lot.quantity : lot.total_cost;
  // Custom-priced lots show a free-text price verbatim (no per-unit / profit math).
  const isCustom = lot.price_type === "custom";
  const det = draftDetails(lot);
  // R-311: the per-unit headline, the minimum order, the whole-lot total, the pallet price.
  const price = lotPriceBlock(lot, det);
  // All categories (multi) + condition + variant breakdown for display.
  const allCats = Array.from(new Set([...(det.categories ?? []), ...(lot.category ? [lot.category] : [])].map((c) => c.trim()).filter(Boolean)));
  const tagList = lotTags(lot.details_json);
  const condition = (det.condition || "").trim();
  const variantRows = (det.variants ?? []).filter((v) => v && (v.qty > 0 || (v.price != null && v.price > 0)));
  const tierRows = priceTiers(det);
  const prevTotalAll = det.prev_price != null && det.prev_price > lot.asking_price
    ? (lot.price_type === "per_unit" ? det.prev_price * lot.quantity : det.prev_price) : null;
  // Resolve the linked deal (if any) so the link is visible, not just stored.
  const linkedDeal = lot.linked_deal_id ? deals.find((d) => d.id === lot.linked_deal_id) : null;

  const Row = ({ label, value }: { label: string; value: string }) => (
    <div>
      <p className="text-[12.5px] font-medium text-muted mb-0.5">{label}</p>
      <p className="text-[13px] text-ink break-words">{value}</p>
    </div>
  );

  return (
    <>
    {createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-end bg-black/50 overflow-y-auto inv-fade" onClick={onClose}>
      <div className="bg-surface shadow-xl w-[640px] max-w-full min-h-full inv-drawer" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-start justify-between p-5 border-b border-line">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 mb-1.5 flex-wrap">
              <StatusPill tone={lotTone(lot.status)}>{lot.status.charAt(0).toUpperCase() + lot.status.slice(1)}</StatusPill>
              {allCats.slice(0, 2).map((c) => <StatusPill key={c}>{c}</StatusPill>)}
              {allCats.length > 2 && <StatusPill title={allCats.slice(2).join(", ")}>+{allCats.length - 2}</StatusPill>}
              {condition && <StatusPill>{condition}</StatusPill>}
            </div>
            <h3 className="text-[17px] font-semibold text-ink leading-tight">{lot.name}</h3>
          </div>
          <button onClick={onClose} className="text-muted hover:text-ink-2 flex-shrink-0"><X size={18} /></button>
        </div>

        {/* Needs-attention checklist — what to fix before this lot is buyer-ready */}
        {warnings.length > 0 && lot.status !== "archived" && (
          <div className="px-5 py-3 bg-warning-bg/60 border-b border-warning/30">
            <p className="text-[12px] font-semibold text-warning-ink mb-1.5">Needs attention</p>
            <div className="flex flex-wrap gap-1.5">
              {warnings.map((w) => (
                <span key={w} className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-2 bg-surface border border-warning/30 rounded-full px-2.5 py-1">
                  {w}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Linked deal — surfaces the otherwise-invisible link, with the deal's stage. */}
        {linkedDeal && (
          <div className="flex items-center gap-2 px-5 py-2.5 bg-surface-2 border-b border-line">
            <Link2 size={13} className="text-muted flex-shrink-0" />
            <span className="text-[12px] text-muted flex-shrink-0">Linked to</span>
            <span className="text-[12.5px] font-medium text-ink truncate">{linkedDeal.title}</span>
            <StatusPill className={dealStageColor(linkedDeal.stage)}>{dealStageLabel(linkedDeal.stage)}</StatusPill>
          </div>
        )}

        <div className="p-5 space-y-5">
          {/* Photos */}
          {photos.length > 0 ? (
            <div>
              <div className="relative w-full h-64 bg-surface-2 rounded-xl overflow-hidden flex items-center justify-center cursor-zoom-in" onClick={() => setZoom(true)}>
                <img src={photoSrc(photos[big], mediaBase)} alt="" className={`w-full h-full object-contain ${rotating ? "opacity-40" : ""}`} onError={(e) => { (e.target as HTMLImageElement).style.opacity = "0.2"; }} />
                <button type="button" disabled={rotating} onClick={(e) => { e.stopPropagation(); void rotateCurrent(90); }} title="Rotate photo 90° clockwise"
                  className="absolute bottom-2.5 right-2.5 flex items-center gap-1 px-2.5 h-7 rounded-lg bg-black/65 hover:bg-black/85 text-white text-[11.5px] font-medium disabled:opacity-40">
                  <RotateCw size={12} /> Rotate
                </button>
              </div>
              {photos.length > 1 && (
                <div className="flex gap-2 mt-2 flex-wrap">
                  {photos.map((p, i) => (
                    <img key={i} src={photoSrc(p, mediaBase)} alt="" onClick={() => setBig(i)}
                      onError={(e) => { (e.target as HTMLImageElement).style.opacity = "0.2"; }}
                      className={`w-14 h-14 object-cover rounded-lg border cursor-pointer transition-colors ${i === big ? "border-accent ring-2 ring-accent/20" : "border-line hover:border-line-3"}`} />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="w-full h-40 bg-surface-2 rounded-xl flex items-center justify-center"><Package size={28} className="text-faint" /></div>
          )}

          {/* Sent indicators — quiet flags, click to toggle (same language as the card) */}
          {det.no_blast ? (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
              <StatusPill className="border-transparent text-danger-ink bg-danger-bg">Not for blast</StatusPill>
              {det.no_blast_reason || "Off the storefront"}
            </div>
          ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => onToggleSent("whatsapp")} title={lot.sent_whatsapp ? "Sent on WhatsApp, click to unmark" : "Not sent on WhatsApp, click to mark sent"}
              className={`flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1.5 rounded-full border transition-colors ${lot.sent_whatsapp ? "bg-success-bg text-success-ink border-success" : "bg-surface-2 text-muted border-line hover:bg-surface-3"}`}>
              <MessageCircle size={12} /> WhatsApp {lot.sent_whatsapp && <Check size={11} />}
            </button>
            <button onClick={() => onToggleSent("email")} title={lot.sent_email ? "Emailed, click to unmark" : "Not emailed, click to mark sent"}
              className={`flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1.5 rounded-full border transition-colors ${lot.sent_email ? "bg-info-bg text-info-ink border-info" : "bg-surface-2 text-muted border-line hover:bg-surface-3"}`}>
              <Mail size={12} /> Email {lot.sent_email && <Check size={11} />}
            </button>
            <button onClick={() => onToggleSent("facebook")} title={lot.sent_facebook ? "Posted to Facebook, click to unmark" : "Not posted to Facebook, click to mark posted"}
              className={`flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1.5 rounded-full border transition-colors ${lot.sent_facebook ? "bg-accent/10 text-accent border-accent/40" : "bg-surface-2 text-muted border-line hover:bg-surface-3"}`}>
              <Facebook size={12} /> Facebook {lot.sent_facebook && <Check size={11} />}
            </button>
          </div>
          )}

          {/* Financials (R-311) — one hierarchy, the same on the storefront and the BJM
              site: the per-unit price is the headline, the minimum order sits under it,
              then the whole-lot total. A flat-rate load headlines that figure instead and
              says what it buys; a custom-priced lot shows its free text verbatim. */}
          <div className="bg-surface-2 rounded-xl px-4 py-3.5">
            <p className="text-[12px] font-medium text-muted">Price</p>
            <div className="flex items-baseline gap-x-2.5 gap-y-1 mt-1 flex-wrap">
              <p className={`text-[26px] font-semibold ${isCustom ? "text-[20px] leading-snug break-words" : "tabular-nums leading-none"} ${price.priced ? "text-ink" : "text-muted"}`}>{price.headline}</p>
              {price.unit && <span className="text-[12.5px] text-muted">{price.unit}</span>}
              {prevTotalAll != null && (
                <span className="flex items-center gap-1.5 text-[11px]">
                  <span className="text-muted line-through tabular-nums">{fmtAmount(prevTotalAll)}</span>
                  <StatusPill tone="success">Reduced</StatusPill>
                </span>
              )}
            </div>
            {price.moq && <p className="text-[12.5px] text-muted tabular-nums mt-1.5">{price.moq}</p>}
            <p className="text-[12.5px] text-muted tabular-nums mt-1">{[price.total, price.pallet, unitsLabel(lot, det)].filter(Boolean).join(" · ")}</p>
            {/* Internal margin — discreet, our-eyes-only. Hidden if cost is unset, and
                without a numeric ask there is no profit or margin to state. */}
            {uCost > 0 && (
              <div className="mt-3 pt-3 border-t border-line flex items-center justify-between gap-3 text-[12px] text-muted tabular-nums">
                <span>Your cost {fmtAmount(totalCostAll)}{isCustom ? "" : ` · ${fmtAmount(uCost)} / unit`}</span>
                {!isCustom && <span>Profit {fmtAmount(profit)} · {marginStr}</span>}
              </div>
            )}
          </div>

          {/* Details grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Row label="Quantity" value={unitsLabel(lot, det)} />
            <Row label="Minimum order" value={(det.moq ?? 0) > 0 ? `${(det.moq as number).toLocaleString()} units` : "-"} />
            {det.sku && <Row label="SKU" value={det.sku} />}
            <Row label="Supplier" value={lot.supplier || "-"} />
            {(det.source?.draft_id || det.no_blast) && det.source && <>
              <Row label="Supplier contact" value={[det.source.contact_name, det.source.contact_role].filter(Boolean).join(" · ") || "-"} />
              {det.source.contact_phone && <Row label="Phone" value={det.source.contact_phone} />}
              {det.source.contact_email && <Row label="Email" value={det.source.contact_email} />}
            </>}
            <Row label="Location" value={lot.location || "-"} />
            <Row label="Notes" value={lot.notes || "-"} />
          </div>
          {/* Tags (R-310) — outlined, not accent-filled, so they never read as categories.
              Categories sit in the header strip above; these only drive filtering. */}
          {tagList.length > 0 && (
            <div>
              <p className="text-[12.5px] font-medium text-muted mb-1">Tags</p>
              <div className="flex flex-wrap gap-1.5">
                {tagList.map((t) => (
                  <StatusPill key={t}>{t}</StatusPill>
                ))}
              </div>
            </div>
          )}
          {lot.description && (
            <div>
              <p className="text-[12.5px] font-medium text-muted mb-0.5">Description</p>
              <p className="text-[13px] text-ink-2 whitespace-pre-wrap">{lot.description}</p>
            </div>
          )}

          {/* Variant breakdown (R-232). Every row states its own PER-UNIT price, whether
              that price is the variant's or inherited from the lot, so a size never needs
              prose to explain what its number means. A row with no qty simply omits the
              count instead of claiming "0 units". */}
          {/* Volume pricing (R-247). Each break runs until the next begins, so the last
              row is the fixed rate for anything above it and needs no upper bound. */}
          {tierRows.length > 0 && (
            <div>
              <p className="text-[12.5px] font-medium text-muted mb-1.5">Volume pricing</p>
              <div className="border border-line rounded-lg overflow-hidden divide-y divide-line-2">
                {tierRows.map((t, i) => (
                  <div key={i} className="flex items-center gap-3 px-3 py-2 min-w-0">
                    <span className="flex-1 min-w-0 text-[13px] text-ink tabular-nums">
                      {t.min_qty.toLocaleString()}+ units
                      {i === 0 && <span className="text-[11px] text-muted ml-1.5">minimum order</span>}
                    </span>
                    <span className="text-[13px] font-medium text-ink tabular-nums flex-shrink-0">
                      {fmtAmount(t.price)} <span className="text-[11px] font-normal text-muted">/ unit</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {variantRows.length > 0 && (
            <div>
              <p className="text-[12.5px] font-medium text-muted mb-1.5">Variants</p>
              <div className="border border-line rounded-lg overflow-hidden divide-y divide-line-2">
                {variantRows.map((v, i) => {
                  const unit = variantUnitPrice(v, lot);
                  const qty = v.qty || 0;
                  return (
                    <div key={i} className="flex items-center gap-3 px-3 py-2 min-w-0">
                      <span className="flex-1 min-w-0 text-[13px] text-ink truncate">{(v.values || []).join(" / ")}</span>
                      {qty > 0 && (
                        <span className="text-[12.5px] text-muted tabular-nums flex-shrink-0">{qty.toLocaleString()} units</span>
                      )}
                      {unit > 0 && (
                        <span className="text-[13px] font-medium text-ink tabular-nums flex-shrink-0">
                          {fmtAmount(unit)} <span className="text-[11px] font-normal text-muted">/ unit</span>
                        </span>
                      )}
                      {qty > 0 && unit > 0 && (
                        <span className="text-[12px] text-muted tabular-nums flex-shrink-0 w-20 text-right">({fmtAmount(qty * unit)})</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Manifest */}
          <div>
            <p className="text-[12.5px] font-medium text-muted mb-1.5">Manifest</p>
            {lot.manifest_path ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2">
                <FileText size={15} className="text-muted flex-shrink-0" />
                <span className="text-[13px] text-ink-2 truncate flex-1 basis-40" title={manifestName}>{manifestName}</span>
                <button onClick={addManifest} disabled={mBusy} className="text-[11px] text-muted hover:text-ink px-2 py-1 rounded hover:bg-surface-3">Replace</button>
                <button onClick={removeManifest} disabled={mBusy} className="text-[11px] text-muted hover:text-danger-ink px-2 py-1 rounded hover:bg-danger-bg">Remove</button>
              </div>
            ) : (
              <button onClick={addManifest} disabled={mBusy}
                className="flex items-center gap-1.5 text-[12px] text-ink-2 border border-dashed border-line-3 hover:border-accent hover:text-accent px-3 h-9 rounded-lg transition-colors disabled:opacity-50">
                {mBusy ? <RefreshCw size={13} className="animate-spin" /> : <Plus size={13} />} Add manifest (PDF / CSV)
              </button>
            )}
          </div>

          {/* Offers — buyer submissions from the public storefront listing */}
          <div>
            <p className="text-[12.5px] font-medium text-muted mb-1.5">Offers{offers.length > 0 ? ` · ${offers.length}` : ""}</p>
            {offers.length === 0 ? (
              <p className="text-[12px] text-muted">No offers yet. Buyers can send one from your storefront listing.</p>
            ) : (
              <div className="space-y-2">
                {offers.map((o) => (
                  <div key={o.id} className={`rounded-lg border px-3 py-2.5 ${o.status === "accepted" ? "border-success/40 bg-success-bg/40" : o.status === "declined" ? "border-line bg-surface-2/40 opacity-70" : "border-line bg-surface-2"}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap text-[13px]">
                          <span className="font-medium text-ink truncate">{o.name || "Anonymous"}</span>
                          {o.amount != null && <span className="font-semibold text-accent tabular-nums">{fmtAmount(o.amount)}<span className="text-[10px] font-normal text-muted ml-0.5">{o.offer_type === "per_unit" ? "/unit" : " for the lot"}</span></span>}
                          {o.status === "accepted" && <span className="text-[10px] font-bold text-success-ink">Accepted</span>}
                          {o.status === "declined" && <span className="text-[10px] font-bold text-muted">Declined</span>}
                        </div>
                        <a href={`mailto:${o.email}`} className="text-[11.5px] text-muted hover:text-accent break-all">{o.email}</a>
                        {o.message && <p className="text-[12px] text-ink-2 whitespace-pre-wrap mt-1">{o.message}</p>}
                        <div className="text-[10.5px] text-faint mt-1">{new Date(o.created_at).toLocaleString()}</div>
                      </div>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        {o.status !== "accepted" && <button onClick={() => api.setOfferStatus(o.id, "accepted").then(onOffersChanged).catch((e) => toast(String(e), "error"))} title="Mark accepted" className="w-7 h-7 flex items-center justify-center rounded-md text-success-ink hover:bg-success-bg transition-colors"><Check size={14} /></button>}
                        {o.status !== "declined" && <button onClick={() => api.setOfferStatus(o.id, "declined").then(onOffersChanged).catch((e) => toast(String(e), "error"))} title="Decline" className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-danger-ink hover:bg-danger-bg transition-colors"><Ban size={13} /></button>}
                        <button onClick={() => { if (confirm("Delete this offer?")) api.deleteOffer(o.id).then(onOffersChanged).catch((e) => toast(String(e), "error")); }} title="Delete" className="w-7 h-7 flex items-center justify-center rounded-md text-faint hover:text-danger-ink hover:bg-danger-bg transition-colors"><Trash2 size={13} /></button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-4 text-[11px] text-muted">
            <span>Added {lot.created_at.slice(0, 10)}</span>
            <span>Updated {lot.updated_at.slice(0, 10)}</span>
          </div>
        </div>

        {/* Actions — grouped by concern (each cluster wraps as a unit) so the row
            reads as edit · storefront · link · status · delete, not a flat wall. */}
        <div className="flex items-center gap-2 flex-wrap p-5 border-t border-line">
          <button onClick={onEdit} className="bg-accent hover:bg-accent-hover text-on-accent px-4 h-9 rounded-lg text-[13px] font-medium">Edit</button>
          <button onClick={onDuplicate} className="flex items-center gap-1 border border-line text-ink-2 px-3 h-9 rounded-lg text-[12px] hover:bg-surface-2"><Copy size={13} /> Duplicate</button>
          {!det.no_blast && storeUrl && lot.status !== "archived" && (
            <div className="flex items-center gap-2">
              <button onClick={onOpenStoreLink} className="flex items-center gap-1 border border-line text-ink-2 px-3 h-9 rounded-lg text-[12px] hover:bg-surface-2"><ExternalLink size={13} /> Open listing</button>
              <button onClick={onCopyStoreLink} className="flex items-center gap-1 border border-line text-ink-2 px-3 h-9 rounded-lg text-[12px] hover:bg-surface-2"><Link2 size={13} /> Copy product link</button>
            </div>
          )}
          {!det.no_blast && lot.status !== "archived" && (
            <button onClick={() => window.dispatchEvent(new CustomEvent("share-whatsapp", { detail: [lot.id] }))} className="flex items-center gap-1 border border-line text-ink-2 px-3 h-9 rounded-lg text-[12px] hover:bg-surface-2"><MessageCircle size={13} /> Send to WhatsApp</button>
          )}
          {!det.no_blast && lot.status !== "archived" && (
            <button onClick={() => setFbOpen(true)} className="flex items-center gap-1 border border-line text-ink-2 px-3 h-9 rounded-lg text-[12px] hover:bg-surface-2"><Facebook size={13} /> Post to Facebook</button>
          )}
          {!det.no_blast && lot.status !== "archived" && fbGroupsEnabled && (
            <button
              type="button"
              disabled={fbStaging}
              onClick={async () => {
                setFbStaging(true);
                try {
                  await agentApi.startTask({
                    skill_kind: "facebook_groups_stage_lot",
                    target_id: lot.id,
                    title: `Stage ${lot.name} to Facebook Groups`,
                    input: { lot_ids: [lot.id], targets: [], include_marketplace: true },
                  });
                  toast("Eclipse is staging photos and listing copy — review the card in Eclipse to post.", "success");
                } catch (e: any) {
                  toast(e instanceof Error ? e.message : String(e), "error");
                } finally {
                  setFbStaging(false);
                }
              }}
              className="inline-flex items-center gap-1.5 border border-line bg-surface-2 hover:bg-surface-3 text-ink px-3 h-9 rounded-lg text-[12px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <CompanionAvatar mood={fbStaging ? "working" : "idle"} size={18} interactive={false} />
              <span>{fbStaging ? "Staging FB..." : "Eclipse: Stage FB Groups"}</span>
            </button>
          )}
          {lot.status !== "sold" && lot.status !== "archived" && (
            <button onClick={onLink} className="flex items-center gap-1 border border-line text-ink-2 px-3 h-9 rounded-lg text-[12px] hover:bg-surface-2"><Link2 size={13} /> Link to deal</button>
          )}
          <button
            onClick={async () => {
              setMatching(true);
              try { setMatches(await api.findLotMatches(lot.id)); }
              catch (e: any) { toast(String(e), "error"); setMatches(null); }
              finally { setMatching(false); }
            }}
            disabled={matching}
            title="Buyers who have bought something close to this before"
            className="flex items-center gap-1 border border-line text-ink-2 px-3 h-9 rounded-lg text-[12px] hover:bg-surface-2 disabled:opacity-40"
          >
            <Users size={13} /> {matching ? "Looking…" : "Find matches"}
          </button>
          <div className="flex flex-wrap items-center gap-2">
            {lot.status !== "sold" && (
              <button onClick={() => onStatus("sold")} className="flex items-center gap-1 border border-success text-success-ink px-3 h-9 rounded-lg text-[12px] hover:bg-success-bg"><DollarSign size={13} /> Mark sold</button>
            )}
            {lot.status !== "archived" && (
              <button onClick={() => onStatus("archived")} className="flex items-center gap-1 border border-danger text-danger-ink px-3 h-9 rounded-lg text-[12px] hover:bg-danger-bg"><Ban size={13} /> Mark unavailable</button>
            )}
            {(lot.status === "sold" || lot.status === "archived") && (
              <button onClick={() => onStatus("available")} className="border border-line text-ink-2 px-3 h-9 rounded-lg text-[12px] hover:bg-surface-2">Restore</button>
            )}
          </div>
          <button onClick={onDelete} className="flex items-center gap-1 border border-danger text-danger-ink px-3 h-9 rounded-lg text-[12px] hover:bg-danger-bg ml-auto"><Trash2 size={13} /> Delete</button>
        </div>
        {matches !== null && (
          <div className="w-full basis-full border border-line rounded-xl bg-surface-2 p-4 my-1">
            <div className="flex items-center justify-between gap-3 mb-2">
              <span className="text-[13px] font-semibold text-ink">
                {matches.length === 0 ? "No close match" : `${matches.length} buyer${matches.length === 1 ? "" : "s"} worth calling`}
              </span>
              <button onClick={() => setMatches(null)} className="text-muted hover:text-ink transition-colors" aria-label="Close the matches"><X size={14} /></button>
            </div>
            {matches.length === 0 ? (
              /* The restraint Jack asked for by name: no history is close, so
                 nothing is offered. Never a padded top-three. */
              <p className="text-[12.5px] text-muted">
                Nothing in the purchase history is close to this lot. Only buyers who have bought
                something similar (same kind of goods, comparable price) appear here.
              </p>
            ) : (
              <div className="space-y-1.5">
                {matches.map((m) => (
                  <div key={m.client_id} className="flex items-start justify-between gap-3 bg-surface border border-line rounded-lg px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-ink truncate">{m.client_name}</div>
                      {/* The evidence. A recommendation with no reason is not
                          actionable on a phone call. */}
                      <div className="text-[11.5px] text-muted mt-0.5 truncate">
                        bought {m.bought}
                        {m.unit_price > 0 ? ` at ${fmtAmount(m.unit_price)}/unit` : ""}
                        {m.issue_date ? ` · ${m.issue_date.slice(0, 10)}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      {m.closed && (
                        <StatusPill tone="success">Closed</StatusPill>
                      )}
                      {m.price_close && (
                        <StatusPill>Similar price</StatusPill>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>, document.body)}
    {zoom && photos.length > 0 && (
      <div data-row-fits="fullscreen lightbox" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-sm" onClick={() => setZoom(false)}>
        <button onClick={() => setZoom(false)} className="absolute top-4 right-4 text-white/70 hover:text-white p-2"><X size={24} /></button>
        <div className="absolute top-4 left-4 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
          <button type="button" disabled={rotating} onClick={() => void rotateCurrent(270)}
            className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium disabled:opacity-40">
            <RotateCcw size={14} /> Rotate left
          </button>
          <button type="button" disabled={rotating} onClick={() => void rotateCurrent(90)}
            className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium disabled:opacity-40">
            <RotateCw size={14} /> Rotate right
          </button>
        </div>
        <img src={photoSrc(photos[big], mediaBase)} alt="" className="max-w-[92vw] max-h-[92vh] object-contain" onClick={(e) => e.stopPropagation()} />
      </div>
    )}
    {fbOpen && <FbPostModal lot={lot} photos={photos} onClose={() => setFbOpen(false)} />}
    </>
  );
}

// ── Link-to-deal picker ───────────────────────────────────────────────────────
// Picks the open deal to attach this lot to. Carries the product's identity (so
// you can't misfire onto the wrong lot), shows each deal's stage + client + ask,
// and highlights the current link. Re-linking is a click; unlink needs a backend
// command that doesn't exist yet, so it's intentionally omitted for now.
function LinkDealModal({ lot, deals, clients, mediaBase, onClose, onLink }: {
  lot: Lot; deals: Deal[]; clients: Client[]; mediaBase: string;
  onClose: () => void; onLink: (dealId: string) => void;
}) {
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, true, onClose);

  const clientName = (id: string) => clients.find((c) => c.id === id)?.name || "";
  // Only open deals are linkable — a won/lost deal is settled.
  const open = deals.filter((d) => d.stage !== "lost" && d.stage !== "won");
  const query = q.trim().toLowerCase();
  const matches = open.filter((d) =>
    !query || d.title.toLowerCase().includes(query) || clientName(d.client_id).toLowerCase().includes(query)
  );

  const photos: string[] = (() => { try { return JSON.parse(lot.photos_json || "[]") ?? []; } catch { return []; } })();
  const thumb = photos[0] ? photoSrc(photos[0], mediaBase) : "";
  // Headline price for the identity row — custom lots show their free text verbatim.
  const isCustom = lot.price_type === "custom";
  const priceText = isCustom ? (() => { try { return (JSON.parse(lot.details_json || "{}") as LotDetails)?.price_text || ""; } catch { return ""; } })() : "";
  const totalAsk = lot.price_type === "per_unit" ? lot.asking_price * lot.quantity : lot.asking_price;
  const priceLabel = isCustom ? (priceText || "-") : fmtAmount(totalAsk);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[3px] p-4" onClick={onClose}>
      <div ref={ref} className="bg-surface rounded-2xl border border-line shadow-[0_8px_24px_rgba(0,0,0,0.12)] w-[420px] max-w-[92vw] max-h-[88vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-line">
          <div className="flex items-center gap-2 min-w-0">
            <Link2 size={15} className="text-muted flex-shrink-0" />
            <h3 className="text-[14px] font-semibold text-ink">Link to deal</h3>
            <span className="text-[11px] text-muted flex-shrink-0">{open.length} open</span>
          </div>
          <button onClick={onClose} className="text-muted hover:text-ink-2 flex-shrink-0"><X size={16} /></button>
        </div>

        {/* Product identity — never leaves you guessing which lot you're linking. */}
        <div className="flex items-center gap-3 px-5 py-3 bg-surface-2 border-b border-line">
          <div className="w-10 h-10 rounded-lg bg-surface-3 overflow-hidden flex items-center justify-center flex-shrink-0">
            {thumb ? <img src={thumb} alt="" className="w-full h-full object-cover" /> : <Package size={16} className="text-faint" />}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-ink truncate">{lot.name}</p>
            <p className="text-[12px] text-muted tabular-nums truncate">{priceLabel}</p>
          </div>
        </div>

        {/* Search — only when the list is long enough to warrant it. */}
        {open.length > 6 && (
          <div className="px-5 pt-3">
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search deals or clients" autoFocus
                className="border border-line pl-9 pr-3 h-9 rounded-lg text-[13px] w-full focus:outline-none focus:border-ink transition-colors" />
            </div>
          </div>
        )}

        {open.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <GitBranch size={18} className="text-faint mx-auto mb-3" />
            <p className="text-[13px] font-medium text-ink">No open deals yet</p>
            <p className="text-[12px] text-muted mt-1">Create a deal in Deals to link this product.</p>
          </div>
        ) : matches.length === 0 ? (
          <div className="px-5 py-8 text-center text-[12px] text-muted">No deals match your search.</div>
        ) : (
          <div className="max-h-72 overflow-y-auto p-2">
            {matches.map((d) => {
              const linked = lot.linked_deal_id === d.id;
              const client = clientName(d.client_id);
              return (
                <button key={d.id} onClick={() => onLink(d.id)}
                  className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center gap-3 transition-colors ${linked ? "bg-accent/10 ring-1 ring-accent/30" : "hover:bg-surface-2"}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[13px] font-medium text-ink truncate">{d.title}</span>
                      <StatusPill className={dealStageColor(d.stage)}>{dealStageLabel(d.stage)}</StatusPill>
                    </div>
                    {client && <p className="text-[11px] text-muted truncate mt-0.5">{client}</p>}
                  </div>
                  {d.asking_price > 0 && <span className="text-[12px] text-ink-2 tabular-nums flex-shrink-0">{fmtAmount(d.asking_price)}</span>}
                  {linked && <Check size={15} className="text-accent flex-shrink-0" />}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
