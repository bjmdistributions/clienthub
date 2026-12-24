import { useEffect, useMemo, useRef, useState } from "react";
import { startDrag } from "@crabnebula/tauri-plugin-drag";
import { COPY_FAILED, copyText } from "../lib/clipboard";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { api, type DraftDeal, type DraftFeedSettings, type Supplier } from "../lib/api";
import { ArrowLeft, Download, KeyRound, Plus, X, Package, Search, MessageCircle, Copy, Check, Upload, FileText, ChevronLeft, ChevronRight, RotateCcw, RotateCw, Trash2, DollarSign } from "lucide-react";
import { Button, PageActions, Tabs } from "./ui";
import StatusPill from "./StatusPill";
import { toast } from "./Toast";
import { EclipseScoutDealsButton } from "./companion/EclipseScoutDealsModal";
import {
  computeDraftPricing,
  formatEditableNumber,
  initialCostState,
  parseDecimal,
  roundCent,
  type CostMode,
} from "../lib/draftPricing";

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

type Draft = {
  id: string; state: "pending" | "open" | "dropped"; supplier_id: string;
  name: string; description: string; category: string; location: string; quantity: number;
  supplier_total: number; markup_kind: "per_unit" | "percent"; markup_value: number;
  can_blast: boolean; no_blast_reason: string;
  supplier_name: string; contact_name: string; contact_phone: string; contact_email: string; contact_role: string;
  photos: string[]; files: string[]; notes: string; created: string;
};

type Row = Draft & { record: DraftDeal };
const filename = (path: string) => path.split(/[\\/]/).pop() || path;
const gapLabel = { price: "a price", photos: "pictures", supplier_contact: "a supplier phone or email" };

function formDraft(d?: DraftDeal, server = ""): Draft {
  const base = (d?.server || server).replace(/\/$/, "");
  return {
    id: d?.id ?? "", state: d?.state === "dropped" ? "dropped" : d?.state === "pending" ? "pending" : "open",
    name: d?.name ?? "", category: d?.category ?? "", description: d?.description ?? "",
    location: d?.location ?? "", notes: d?.notes ?? "", quantity: d?.quantity ?? 0,
    supplier_total: d?.supplier_total ?? 0, markup_kind: d?.markup_kind ?? "per_unit", markup_value: d?.markup_value ?? 0,
    can_blast: d ? Boolean(d.can_blast) : true, no_blast_reason: d?.no_blast_reason ?? "",
    supplier_id: d?.supplier_id ?? "", supplier_name: d?.supplier_name ?? "", contact_name: d?.contact_name ?? "",
    contact_phone: d?.contact_phone ?? "", contact_email: d?.contact_email ?? "", contact_role: d?.contact_role ?? "",
    photos: (d?.photos ?? []).map(path => base + "/" + path.replace(/^\/+/, "")),
    files: (d?.files ?? []).map(filename), created: d ? new Date(d.created_at).toLocaleDateString() : "",
  };
}

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const unitCost = (d: Draft) => (d.quantity > 0 && d.supplier_total > 0 ? d.supplier_total / d.quantity : 0);
const ask = (d: Draft | Row) => {
  if ("record" in d) return d.record.asking_price ?? 0;
  const c = unitCost(d);
  if (!c) return 0;
  return Math.round((c + (d.markup_kind === "percent" ? (c * d.markup_value) / 100 : d.markup_value)) * 100) / 100;
};
const missing = (d: Draft | Row) => {
  if ("record" in d) return d.record.missing.map(key => gapLabel[key]);
  const m: string[] = [];
  if (!ask(d)) m.push(gapLabel.price);
  if (!d.photos.length) m.push(gapLabel.photos);
  if (!d.supplier_name || !(d.contact_phone || d.contact_email)) m.push(gapLabel.supplier_contact);
  return m;
};
const ready = (d: Row) => d.state === "open" && d.can_blast && d.record.stage === "ready" && !d.record.missing.length;
const COLS = "draft-line grid items-center gap-x-3 px-3.5";
function DraftStatus({ draft }: { draft: Draft }) {
  if (draft.state === "pending") return <StatusPill className="border-transparent bg-warning-bg text-warning-ink">Pending approval</StatusPill>;
  if (!draft.can_blast) return <StatusPill className="border-transparent bg-danger-bg text-danger-ink" title={draft.no_blast_reason}>Not for blast</StatusPill>;
  if (draft.state === "dropped") return <StatusPill>Dropped</StatusPill>;
  if (missing(draft).length) return <StatusPill>Missing information</StatusPill>;
  return <StatusPill className="border-transparent bg-success-bg text-success-ink">Ready to send</StatusPill>;
}
const inp = "border border-line px-3 h-9 rounded-lg text-[13px] w-full focus:outline-none focus:border-ink transition-colors";
const lbl = "block text-[12.5px] font-medium text-ink-2 mb-1";

export default function DraftDealsView({ canEdit, isAdmin }: { canEdit: boolean; isAdmin: boolean }) {
  const [uploadKey, setUploadKey] = useState(false);
  const [drafts, setDrafts] = useState<Row[]>([]);
  const [view, setView] = useState("all");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Row | "new" | null>(null);
  const [lastBatch, setLastBatch] = useState<Row[]>([]);
  const [sending, setSending] = useState<Row[] | null>(null);
  const [bulkMarkup, setBulkMarkup] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [report, setReport] = useState("");
  const request = useRef(0);
  const didAutoTab = useRef(false);

  const load = async (silent = false) => {
    const current = ++request.current;
    if (!silent) {
      setLoading(true);
      setError("");
    }
    try {
      const lists = await Promise.all([api.listDraftDeals("pending"), api.listDraftDeals("open"), api.listDraftDeals("dropped")]);
      if (request.current !== current) return;
      const next = lists.flatMap(list => list.drafts.map(record => ({ ...formDraft(record, list.server), record })));
      setDrafts(next);
      if (!silent) setPicked(new Set());
      if (!didAutoTab.current) {
        didAutoTab.current = true;
        if (lists[0].drafts.length > 0) setView("pending");
      }
    } catch (e) {
      if (request.current === current && !silent) setError(String(e));
    } finally {
      if (request.current === current && !silent) setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const hasLoadingPhotos = drafts.some((d) => d.state !== "dropped" && Boolean(d.record.photos_loading));
  useEffect(() => {
    if (!hasLoadingPhotos) return;
    const t = window.setInterval(() => { void load(true); }, 5000);
    return () => window.clearInterval(t);
  }, [hasLoadingPhotos]);

  const pending = drafts.filter((d) => d.state === "pending");
  const open = drafts.filter((d) => d.state === "open");
  const activeDrafts = useMemo(() => drafts.filter((d) => d.state === "pending" || d.state === "open"), [drafts]);
  const counts = {
    pending: pending.length,
    all: open.length,
    ready: open.filter(ready).length,
    missing: open.filter((d) => missing(d).length > 0).length,
    dropped: drafts.filter((d) => d.state === "dropped").length,
  };
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return drafts.filter((d) => {
      if (view === "pending") {
        if (d.state !== "pending") return false;
      } else if (view === "dropped") {
        if (d.state !== "dropped") return false;
      } else {
        if (d.state !== "open") return false;
        if (view === "ready" && !ready(d)) return false;
        if (view === "missing" && missing(d).length === 0) return false;
      }
      return !q || [d.name, d.category, d.supplier_name, d.contact_name, d.contact_phone, d.contact_email].some((f) => f.toLowerCase().includes(q));
    });
  }, [drafts, view, search]);
  const pickedRows = shown.filter((d) => picked.has(d.id));
  const pickedReady = pickedRows.filter(ready);
  const allPicked = shown.length > 0 && pickedRows.length === shown.length;
  const toggle = (id: string) => { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };
  const toggleAllShown = () => {
    if (allPicked) setPicked(new Set());
    else setPicked(new Set(shown.map((d) => d.id)));
  };

  const decide = async (row: Row, approve: boolean) => {
    if (decidingId || busy) return;
    setDecidingId(row.id);
    try {
      const res = approve ? await api.approveDraftDeal(row.id) : await api.disapproveDraftDeal(row.id);
      const updated = { ...formDraft(res.draft, row.record.server), record: { ...res.draft, server: row.record.server } };
      setDrafts(prev => prev.map(d => d.id === row.id ? updated : d));
      toast(approve ? "Approved into Draft deals" : "Moved to Dropped (auto-deletes in 3 days)");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setDecidingId(null);
    }
  };

  const bulkTransition = async (rows: Row[], kind: "drop" | "approve" | "reopen") => {
    if (busy || !rows.length) return;
    if (kind === "drop") {
      const label = rows.length === 1 ? "this draft" : `${rows.length} drafts`;
      if (!confirm(`Move ${label} to Dropped? Dropped drafts are permanently deleted after 3 days.`)) return;
    }
    setBusy(true);
    setReport("");
    try {
      const ids = rows.map(r => r.id);
      const { results } = kind === "drop"
        ? await api.batchDropDraftDeals(ids)
        : kind === "approve"
          ? await api.batchApproveDraftDeals(ids)
          : await api.batchReopenDraftDeals(ids);
      const okCount = results.filter(r => r.ok).length;
      const fails = results.filter(r => !r.ok);
      if (fails.length) {
        setReport(fails.map(r => (rows.find(row => row.id === r.id)?.name || r.id) + ": " + (r.error || "Could not update draft")).join("\n"));
      }
      if (okCount > 0) {
        const noun = okCount === 1 ? "1 draft" : `${okCount} drafts`;
        toast(kind === "drop" ? `${noun} moved to Dropped` : kind === "approve" ? `${noun} approved into Draft deals` : `${noun} reopened`);
      }
      await load();
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    const rows = activeDrafts;
    if (!rows.length) { toast("No drafts to export"); return; }
    const header = [
      "state", "name", "category", "location", "quantity", "supplier_total", "unit_cost",
      "markup_kind", "markup_value", "asking_price", "can_blast", "no_blast_reason",
      "supplier", "contact_name", "contact_phone", "contact_email", "contact_role",
      "photo_count", "file_count", "missing", "description", "notes", "created_at",
    ];
    const lines = [header.join(",")];
    for (const d of rows) {
      const uc = unitCost(d);
      lines.push([
        d.state, d.name, d.category, d.location, d.quantity || "",
        d.supplier_total || "", uc ? roundCent(uc) : "",
        d.markup_kind, d.markup_value || "", ask(d) || "",
        d.can_blast ? "yes" : "no", d.no_blast_reason,
        d.supplier_name, d.contact_name, d.contact_phone, d.contact_email, d.contact_role,
        d.photos.length, d.files.length, missing(d).join("; "),
        d.description, d.notes, d.record.created_at,
      ].map(csvCell).join(","));
    }
    try {
      const today = new Date().toISOString().slice(0, 10);
      const path = await saveDialog({ defaultPath: `draft-deals-${today}.csv`, filters: [{ name: "CSV", extensions: ["csv"] }] });
      if (!path) return;
      await writeFile(path, new TextEncoder().encode(lines.join("\n") + "\n"));
      toast(`Exported ${rows.length} ${rows.length === 1 ? "draft" : "drafts"}`);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const batch = async (rows: Row[], undo: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const ids = rows.map(row => row.id);
      const { results } = undo ? await api.undoDraftDealsSent(ids) : await api.markDraftDealsSent(ids);
      const succeeded = new Set(results.filter(r => r.ok).map(r => r.id));
      setLastBatch(undo ? rows.filter(row => !succeeded.has(row.id)) : rows.filter(row => succeeded.has(row.id)));
      setReport(results.filter(r => !r.ok).map(r =>
        (rows.find(row => row.id === r.id)?.name || r.id) + ": " + (r.error || "Could not update draft")
      ).join("\n"));
      setSending(null);
      if (undo) { setView("all"); setSearch(""); }
      await load();
    } catch (e) { toast(String(e), "error"); }
    finally { setBusy(false); }
  };

  return (
    <div>
      <PageActions className="flex-wrap">
        <EclipseScoutDealsButton onApplied={() => void load()} />
        <Button disabled={loading || busy} onClick={() => void load()}>Refresh</Button>
        <Button disabled={loading || !activeDrafts.length} icon={<Download size={14} />} onClick={() => void exportCsv()}>Export CSV</Button>
        {isAdmin && <Button icon={<KeyRound size={14} />} onClick={() => setUploadKey(true)}>Upload key</Button>}
        {canEdit && <Button variant="ink" icon={<Plus size={14} />} onClick={() => setEditing("new")}>New draft</Button>}
      </PageActions>
      {error && <p role="alert" className="text-danger-ink mb-3">Could not load drafts. {error}</p>}
      {report && <p role="alert" className="text-danger-ink whitespace-pre-wrap mb-3">{report}</p>}

      {view !== "pending" && counts.pending > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 mb-3 rounded-xl border border-line bg-warning-bg text-warning-ink text-[13px]">
          <span><strong>{counts.pending}</strong> {counts.pending === 1 ? "deal from the API is" : "deals from the API are"} waiting for approval.</span>
          <button type="button" className="ui-link font-medium" onClick={() => { setView("pending"); setPicked(new Set()); }}>Review now</button>
        </div>
      )}

      <p className="text-[13px] text-muted mb-4">
        {view === "pending"
          ? "Deals sent via the API land here for review. Approve good deals into Draft deals or disapprove junk (dropped items delete automatically after 3 days)."
          : view === "dropped"
            ? "Dropped drafts can be reopened for 3 days, after which they are permanently deleted."
            : "Drafts stay here until you mark them sent on WhatsApp or move them to Not for blast."}
      </p>
      <div className="flex flex-wrap gap-3 items-center justify-between mb-4">

      <Tabs label="Drafts" value={view} onChange={(id) => { setView(id); setPicked(new Set()); }} tabs={[
        { id: "pending", label: "Pending approval", count: counts.pending },
        { id: "all", label: "All drafts", count: counts.all },
        { id: "ready", label: "Ready to send", count: counts.ready },
        { id: "missing", label: "Missing information", count: counts.missing },
        { id: "dropped", label: "Dropped", count: counts.dropped },
      ]} />

        <label className="ui-search flex-1 min-w-0 basis-[265px] max-w-[360px]">
          <Search size={14} />
          <input value={search} onChange={(e) => { setSearch(e.target.value); setPicked(new Set()); }} placeholder="Search product, supplier or contact" aria-label="Search drafts" />
          {search && <button onClick={() => { setSearch(""); setPicked(new Set()); }} className="text-faint hover:text-ink-2 transition-colors" title="Clear search"><X size={14} /></button>}
        </label>
      </div>

      {lastBatch.length > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-3 text-[13px] text-ink mb-3">
          {lastBatch.length === 1 ? "1 deal" : lastBatch.length + " deals"} moved to Live inventory.
          <button className="ui-link" disabled={busy} onClick={() => batch(lastBatch, true)}><RotateCcw size={13} /> Undo</button>
        </div>
      )}
      {view === "pending" ? (
        <div>
          {loading && <p className="py-5 text-sm text-muted">Loading pending approvals…</p>}
          {!loading && !error && shown.length === 0 && (
            <div className="flex flex-col items-center text-center py-16 border-y border-line">
              <Check size={20} className="text-muted mb-3" />
              <p className="text-[15px] font-medium text-ink mb-1">{pending.length ? "No pending deals match" : "All caught up"}</p>
              <p className="text-[13px] text-muted max-w-xs">{pending.length ? "Try clearing your search." : "New deals sent through the Draft deals API will show up here as cards for approval."}</p>
            </div>
          )}
          {!loading && shown.length > 0 && canEdit && (
            <div className="flex flex-wrap items-center gap-2.5 mb-3 px-3.5 py-2 rounded-xl border border-line bg-surface-2">
              <label className="flex items-center gap-2 cursor-pointer text-[13px] font-medium text-ink">
                <input type="checkbox" className="accent-accent w-4 h-4 cursor-pointer" checked={allPicked} onChange={toggleAllShown} aria-label="Select all pending approvals" />
                {pickedRows.length > 0 ? `${pickedRows.length} selected` : `Select all (${shown.length})`}
              </label>
              {pickedRows.length > 0 && pickedRows.length < shown.length && (
                <button type="button" onClick={() => setPicked(new Set(shown.map((d) => d.id)))} className="ui-link text-[13px]">Select all {shown.length}</button>
              )}
              <div className="flex-1" />
              {pickedRows.length > 0 && (
                <>
                  <button type="button" disabled={busy} onClick={() => setBulkMarkup(pickedRows)} className="ui-btn ui-btn-sm">
                    <DollarSign size={12} /> Markup / Edit ({pickedRows.length})
                  </button>
                  <button type="button" disabled={busy} onClick={() => void bulkTransition(pickedRows, "drop")} className="ui-btn ui-btn-sm ui-btn-danger">
                    <Trash2 size={12} /> Remove ({pickedRows.length})
                  </button>
                  <button type="button" disabled={busy} onClick={() => void bulkTransition(pickedRows, "approve")} className="ui-btn ui-btn-sm ui-btn-ink">
                    <Check size={12} /> Approve ({pickedRows.length})
                  </button>
                </>
              )}
            </div>
          )}
          {!loading && shown.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {shown.map((d) => {
                const gaps = missing(d);
                const meta = [d.category, d.location].filter(Boolean).join(" · ");
                const contact = [d.contact_name, d.contact_phone || d.contact_email].filter(Boolean).join(" · ");
                const isBusy = decidingId === d.id;
                const isSelected = picked.has(d.id);
                const photoLoading = Boolean(d.record.photos_loading);
                const photoFailed = !d.photos.length && (d.record.photos_failed ?? 0) > 0;
                return (
                  <div key={d.id} className={`rounded-xl border bg-surface overflow-hidden flex flex-col transition-colors ${isSelected ? "border-ink" : "border-line hover:border-line-3"}`}>
                    <div onClick={() => setEditing(d)} className="h-40 bg-surface-2 relative overflow-hidden cursor-pointer flex items-center justify-center">
                      {d.photos[0] ? (
                        <img src={d.photos[0]} alt={d.name} className="w-full h-full object-cover" />
                      ) : (
                        <div className="flex flex-col items-center gap-1 text-faint px-3 text-center" title={d.record.photos_error || undefined}>
                          <Package size={24} />
                          <span className="text-[11.5px]">
                            {photoLoading ? "Loading photos…" : photoFailed ? "Photo link failed" : "No photo"}
                          </span>
                        </div>
                      )}
                      <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                        {canEdit && (
                          <label onClick={(e) => e.stopPropagation()} className="p-1 rounded-md bg-surface/90 border border-line grid place-items-center cursor-pointer">
                            <input type="checkbox" className="accent-accent w-3.5 h-3.5 cursor-pointer" checked={isSelected} onChange={() => toggle(d.id)} aria-label={`Select ${d.name}`} />
                          </label>
                        )}
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-surface/90 text-ink border border-line">API · {d.created}</span>
                      </div>
                      <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                        {d.photos.length > 1 && <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-surface/90 text-ink border border-line">{d.photos.length} photos</span>}
                        {d.files.length > 0 && <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-surface/90 text-ink border border-line flex items-center gap-1"><FileText size={11} /> Manifest</span>}
                      </div>
                    </div>
                    <div onClick={() => setEditing(d)} className="p-4 flex-1 flex flex-col gap-3 cursor-pointer">
                      <div className="min-w-0">
                        <h3 className="text-[15px] font-semibold text-ink line-clamp-2 leading-snug">{d.name}</h3>
                        {meta && <p className="text-[12px] text-muted truncate mt-0.5">{meta}</p>}
                        {d.description && <p className="text-[12.5px] text-ink-2 line-clamp-2 mt-1.5">{d.description}</p>}
                      </div>
                      <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-line-2 text-[12.5px]">
                        <div className="min-w-0">
                          <div className="text-[11px] text-muted">Units</div>
                          <div className="font-medium text-ink tabular-nums truncate">{d.quantity ? d.quantity.toLocaleString("en-US") : "—"}</div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-[11px] text-muted">Supplier cost</div>
                          <div className="font-medium text-ink tabular-nums truncate">
                            {d.supplier_total > 0 ? (unitCost(d) >= 0.01 ? `${money(unitCost(d))}/u` : money(d.supplier_total)) : "—"}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-[11px] text-muted">Listing price</div>
                          <div className="font-semibold text-ink tabular-nums truncate">{ask(d) ? `${money(ask(d))}/u` : "—"}</div>
                        </div>
                      </div>
                      <div className="text-[12px] text-muted space-y-0.5 min-w-0">
                        <div className="text-ink-2 font-medium truncate">{d.supplier_name || "No supplier"}</div>
                        {contact && <div className="truncate">{contact}</div>}
                      </div>
                      <div className="mt-auto pt-1 flex flex-wrap items-center gap-1.5">
                        {!d.can_blast && <StatusPill className="border-transparent bg-danger-bg text-danger-ink">Not for blast</StatusPill>}
                        {photoLoading && <span className="text-[11.5px] text-muted">Loading photos…</span>}
                        {photoFailed && <span className="text-[11.5px] text-danger-ink" title={d.record.photos_error || undefined}>Photos failed</span>}
                        {gaps.length > 0 && !photoLoading && <span className="text-[11.5px] text-muted">Needs {gaps.join(", ")}</span>}
                      </div>
                    </div>
                    {canEdit && (
                      <div className="px-4 py-3 border-t border-line bg-surface-2 flex items-center gap-2">
                        <button type="button" disabled={isBusy || busy} onClick={() => decide(d, false)} className="ui-btn ui-btn-danger flex-1 justify-center">
                          <X size={14} /> Disapprove
                        </button>
                        <button type="button" disabled={isBusy || busy} onClick={() => decide(d, true)} className="ui-btn ui-btn-ink flex-1 justify-center">
                          <Check size={14} /> Approve
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
      <div className="min-w-0 border-y border-line" style={{ containerType: "inline-size" }}>
        <style>{`
          .draft-line { grid-template-columns: 18px minmax(220px,1.8fr) 154px 64px 112px 118px minmax(145px,1fr) 14px; }
          .draft-line > * { min-width: 0; }
          .draft-line > :is(:nth-child(4),:nth-child(5),:nth-child(6)) { text-align: right; }
          .draft-line > :nth-child(7) { padding-left: 8px; }
          .draft-line .draft-units, .draft-line .draft-label { display:none; }
          .draft-line:not(.draft-head) > :nth-child(3):has(> :nth-child(2)) { margin-top:-4px; }
          @container (max-width: 995px) {
            .draft-line { grid-template-columns: 18px minmax(195px,1.6fr) 145px 105px 108px minmax(132px,1fr) 14px; }
            .draft-line > :nth-child(4) { display:none; }
            .draft-line .draft-units { display:inline; }
          }
          @container (max-width: 845px) {
            .draft-line { grid-template-columns: 18px 1fr 145px 100px 108px 14px; row-gap: 6px; }
            .draft-line > :nth-child(7) { grid-column: 2 / -1; grid-row: 2; padding-left:56px; }
            .draft-line > :nth-child(7) div { display:inline; white-space:normal; overflow-wrap:anywhere; }
            .draft-line > :nth-child(7) div + div::before { content:" · "; }
            .draft-head > :nth-child(7) { display:none; }
          }
          @container (max-width: 660px) {
            .draft-line { grid-template-columns: 17px 1fr 1fr; padding:14px 6px; gap:10px; }
            .draft-line > :nth-child(2), .draft-line > :nth-child(3), .draft-line > :nth-child(7) { grid-column:2 / -1; padding:0; }
            .draft-line > :nth-child(3) { margin-left:-9px; }
            .draft-line > :nth-child(7) { grid-row:4; }
            .draft-line > :nth-child(5) { grid-column:2; }
            .draft-line > :is(:nth-child(5),:nth-child(6)) { text-align:left; }
            .draft-line .draft-label { display:block; }
            .draft-line .truncate { white-space:normal; overflow-wrap:anywhere; }
            .draft-line > :last-child, .draft-head > :nth-child(n+3) { display:none; }
          }
          @container (max-width: 320px) {
            .draft-line:not(.draft-head) > :nth-child(2) { flex-wrap:wrap; gap:6px; }
            .draft-line > :nth-child(5), .draft-line > :nth-child(6) { grid-column:2 / -1; }
            .draft-line > :nth-child(7) { grid-row:5; }
          }
        `}</style>
        {pickedRows.length > 0 && (
          <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 min-h-[44px] px-3.5 py-2 rounded-t-xl bg-surface-2 border-b border-line">
            <input type="checkbox" className="accent-accent w-4 h-4 cursor-pointer" checked={allPicked} aria-label="Toggle select all drafts" onChange={toggleAllShown} />
            <span className="text-[14px] font-medium text-ink ml-1.5 tabular-nums">{pickedRows.length} selected</span>
            {!allPicked && <button type="button" onClick={() => setPicked(new Set(shown.map((d) => d.id)))} className="ui-link ml-1">Select all {shown.length}</button>}
            <button type="button" onClick={() => setPicked(new Set())} className="ui-link ml-1">Clear</button>
            <div className="flex-1" />
            {view === "dropped" ? (
              <button type="button" disabled={busy || loading} onClick={() => void bulkTransition(pickedRows, "reopen")} className="ui-btn ui-btn-sm ui-btn-ink"><RotateCcw size={12} /> Reopen ({pickedRows.length})</button>
            ) : (
              <>
                <button type="button" disabled={busy || loading} onClick={() => setBulkMarkup(pickedRows)} className="ui-btn ui-btn-sm"><DollarSign size={12} /> Markup / Edit ({pickedRows.length})</button>
                <button type="button" disabled={busy || loading} onClick={() => void bulkTransition(pickedRows, "drop")} className="ui-btn ui-btn-sm ui-btn-danger"><Trash2 size={12} /> Remove ({pickedRows.length})</button>
                {pickedReady.length > 0 && (
                  <button type="button" disabled={busy || loading || !!error} onClick={() => setSending(pickedReady)} className="ui-btn ui-btn-sm ui-btn-ink"><MessageCircle size={12} /> Send to WhatsApp{pickedReady.length < pickedRows.length ? ` (${pickedReady.length} ready)` : ""}</button>
                )}
              </>
            )}
          </div>
        )}
        {shown.length > 0 && (
          <div>
              {pickedRows.length === 0 && (
                <div className={`${COLS} draft-head h-11 rounded-t-xl bg-surface-2 border-b border-line text-[12.5px] font-medium text-muted`}>
                  <input type="checkbox" className="accent-accent w-4 h-4 cursor-pointer" checked={false} disabled={!canEdit || !shown.length} aria-label="Select all drafts" onChange={toggleAllShown} />
                  <span>Deal</span><span className="pl-[9px]">Status</span><span>Units</span><span>Supplier cost</span><span>Listing price</span><span>Supplier contact</span><span />
                </div>
              )}
              {shown.map((d) => {
                const gaps = missing(d);
                const meta = [d.category, d.location || d.created].filter(Boolean).join(" · ");
                const photoLoading = Boolean(d.record.photos_loading);
                const photoFailed = !d.photos.length && (d.record.photos_failed ?? 0) > 0;
                return (
                  <div key={d.id} onClick={() => setEditing(d)} title="Open draft"
                    className={`${COLS} min-h-[74px] py-3 border-b border-line last:border-b-0 last:rounded-b-xl cursor-pointer transition-colors duration-[130ms] ${picked.has(d.id) ? "bg-surface-2" : "hover:bg-surface-2"}`}>
                    <label onClick={(e) => e.stopPropagation()} className="-m-2.5 p-2.5 grid place-items-center cursor-pointer" title="Select">
                      <input type="checkbox" className="accent-accent w-4 h-4 cursor-pointer disabled:cursor-not-allowed" disabled={!canEdit} checked={picked.has(d.id)} onChange={() => toggle(d.id)} aria-label={`Select ${d.name}`} />
                    </label>
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-lg bg-surface-3 flex items-center justify-center overflow-hidden flex-shrink-0">
                        {d.photos[0] ? <img src={d.photos[0]} alt="" className="w-full h-full object-cover" /> : <Package size={18} className="text-faint" />}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-nowrap overflow-hidden">
                          <span className="text-[14px] font-semibold truncate text-ink">{d.name}</span>
                          {d.files.length > 0 && <span title="Manifest attached" className="flex-shrink-0 text-muted"><FileText size={12} /></span>}
                        </div>
                        <p className="text-[12px] text-muted truncate" title={meta}><span className="draft-units">{d.quantity ? d.quantity.toLocaleString("en-US") + " units · " : ""}</span>{meta}</p>
                      </div>
                    </div>
                    <div className="flex flex-col items-start gap-0.5 min-w-0">
                      <DraftStatus draft={d} />
                      {d.state === "open" && photoLoading && <span className="text-[12px] text-muted pl-[9px]">Loading photos…</span>}
                      {d.state === "open" && photoFailed && <span className="text-[12px] text-danger-ink pl-[9px]" title={d.record.photos_error || undefined}>Photos failed</span>}
                      {d.state === "open" && !photoLoading && !photoFailed && gaps.length > 0 && <span className="text-[12px] text-muted pl-[9px]">Needs {gaps.join(", ")}</span>}
                      {d.state === "open" && !gaps.length && !d.can_blast && <span className="text-[12px] text-muted pl-[9px]">Move to Not for blast</span>}
                    </div>
                    <div className="text-[13px] text-ink tabular-nums truncate">{d.quantity ? d.quantity.toLocaleString("en-US") : <span className="text-muted">Not given</span>}</div>
                    <div className="min-w-0">
                      <span className="draft-label text-xs text-muted">Supplier cost</span>{d.supplier_total > 0 ? (
                        unitCost(d) >= 0.01 ? <>
                          <div className="text-[13px] text-ink tabular-nums truncate">{money(unitCost(d))} <span className="text-[11px] text-muted">/unit</span></div>
                          <div className="text-[12px] text-muted tabular-nums truncate">{money(d.supplier_total)} total</div>
                        </> : <>
                          <div className="text-[13px] text-ink tabular-nums truncate">{money(d.supplier_total)} <span className="text-[11px] text-muted">total</span></div>
                          <div className="text-[12px] text-warning-ink tabular-nums truncate">{d.quantity > 0 ? "<$0.01 /unit" : "Add units"}</div>
                        </>
                      ) : <span className="text-[13px] text-muted">Not given</span>}
                    </div>
                    <div className="min-w-0">
                      <span className="draft-label text-xs text-muted">Listing price</span>{ask(d) ? <>
                        <div className="text-[14px] font-semibold text-ink tabular-nums truncate">{money(ask(d))} <span className="text-[11px] font-normal text-muted">/unit</span></div>
                        <div className="text-[12px] text-muted tabular-nums truncate">{d.markup_kind === "percent" ? `+${d.markup_value}% markup` : d.markup_value > 0 ? `+${money(d.markup_value)} /unit` : "No markup"}</div>
                      </> : <span className="text-[13px] text-muted">Not priced</span>}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] text-ink truncate">{d.supplier_name || <span className="text-muted">No supplier</span>}</div>
                      <div className="text-[12px] text-muted truncate" title={[d.contact_name, d.contact_role, d.contact_phone, d.contact_email].filter(Boolean).join(" · ")}>{d.contact_name || d.contact_phone || d.contact_email || "No contact yet"}</div>
                    </div>
                    <ChevronRight size={14} className="text-faint" />
                  </div>
                );
              })}
          </div>
        )}
        {loading && <p className="py-5 text-sm text-muted">Loading drafts…</p>}
        {!loading && !error && shown.length === 0 && (
          <div className="flex flex-col items-center text-center py-16">
            <Package size={20} className="text-muted mb-3" />
            <p className="text-[15px] font-medium text-ink mb-1">{open.length ? "No drafts match" : "No drafts waiting"}</p>
            <p className="text-[13px] text-muted max-w-xs">{open.length ? "Try a different tab or clear your search." : "A deal that comes in by upload lands here. You can also add one yourself."}</p>
            {canEdit && !open.length && <Button className="mt-4" variant="ink" icon={<Plus size={14} />} onClick={() => setEditing("new")}>New draft</Button>}
          </div>
        )}
      </div>
      )}

      {isAdmin && uploadKey && <UploadKey onClose={() => setUploadKey(false)} />}
      {editing && <DraftForm initial={editing === "new" ? null : editing} canEdit={canEdit}
        onClose={() => setEditing(null)}
        onDone={() => { setEditing(null); if (view !== "pending") setView("all"); setSearch(""); setReport(""); void load(); }} />}
      {sending && <SendView rows={sending} busy={busy} onClose={() => setSending(null)} onSent={() => batch(sending, false)} />}
      {bulkMarkup && <DraftBulkModal rows={bulkMarkup} onClose={() => setBulkMarkup(null)} onDone={() => { setBulkMarkup(null); setPicked(new Set()); void load(); }} />}
    </div>
  );
}

function DraftForm({ initial, canEdit, onClose, onDone }: {
  initial: Row | null; canEdit: boolean; onClose: () => void; onDone: () => void;
}) {
  const [d, setD] = useState<Draft>(() => {
    if (!initial) return formDraft();
    const { record, ...fields } = initial;
    return fields;
  });
  const initCost = useMemo(() => initialCostState(initial?.quantity ?? 0, initial?.supplier_total ?? 0), [initial]);
  const [costMode, setCostMode] = useState<CostMode>(initCost.costMode);
  const [costText, setCostText] = useState<string>(initCost.costText);
  const [markupText, setMarkupText] = useState<string>(() => formatEditableNumber(initial?.markup_value ?? 0, 2));
  const [targetPriceText, setTargetPriceText] = useState<string | null>(null);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [photoBusyIdx, setPhotoBusyIdx] = useState<number | null>(null);
  const [over, setOver] = useState(false);
  const close = () => { if (savedFields.current !== initial) onDone(); else onClose(); };
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [pending, setPending] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const savedFields = useRef<Draft | null>(initial);
  const editable = canEdit && (d.state === "open" || d.state === "pending") && !busy;
  useEffect(() => {
    if (canEdit) api.listSuppliers().then(rows => setSuppliers(rows.filter(s => !s.archived)))
      .catch(() => toast("Could not load suppliers. You can still enter a contact.", "error"));
  }, [canEdit]);
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const num = (v: string) => (v === "" ? 0 : Math.max(0, Number(v) || 0));
  const costValue = parseDecimal(costText);
  const markupValue = parseDecimal(markupText);
  const pricing = computeDraftPricing({
    quantity: d.quantity,
    costMode,
    costValue,
    markupKind: d.markup_kind,
    markupValue,
  });
  const updateQuantity = (raw: string) => {
    const nextQty = num(raw);
    const nextTotal = costMode === "per_unit"
      ? (nextQty > 0 && costValue > 0 ? roundCent(costValue * nextQty) : 0)
      : d.supplier_total;
    set({ quantity: nextQty, supplier_total: nextTotal });
  };
  const updateCostText = (raw: string) => {
    setCostText(raw);
    const val = parseDecimal(raw);
    const nextTotal = costMode === "per_unit"
      ? (d.quantity > 0 && val > 0 ? roundCent(val * d.quantity) : 0)
      : (val > 0 ? roundCent(val) : 0);
    set({ supplier_total: nextTotal });
  };
  const switchCostMode = (nextMode: CostMode) => {
    if (nextMode === costMode) return;
    setCostMode(nextMode);
    if (costValue > 0 && d.quantity > 0) {
      if (nextMode === "total") {
        const total = roundCent(costValue * d.quantity);
        setCostText(formatEditableNumber(total, 2));
        set({ supplier_total: total });
      } else {
        const perUnit = costValue / d.quantity;
        setCostText(formatEditableNumber(perUnit, 4));
      }
    }
  };
  const treatCostAsPerUnit = () => {
    if (costValue <= 0) return;
    setCostMode("per_unit");
    set({ supplier_total: d.quantity > 0 ? roundCent(costValue * d.quantity) : 0 });
  };
  const updateMarkupText = (raw: string) => {
    setTargetPriceText(null);
    setMarkupText(raw);
    set({ markup_value: parseDecimal(raw) });
  };
  const applyQuickMarkup = (kind: "per_unit" | "percent", val: number) => {
    setTargetPriceText(null);
    setMarkupText(String(val));
    set({ markup_kind: kind, markup_value: val });
  };
  const updateTargetPriceText = (raw: string) => {
    setTargetPriceText(raw);
    const target = parseDecimal(raw);
    if (pricing.unitCost > 0 && target > 0) {
      const diff = roundCent(Math.max(0, target - pricing.unitCost));
      setMarkupText(formatEditableNumber(diff, 2));
      set({ markup_kind: "per_unit", markup_value: diff });
    }
  };
  const baseServer = (initial?.record.server || "").replace(/\/$/, "");
  const photoNameFromUrl = (url: string) => url.split("?")[0].split("/").pop() || "";
  const rotateSavedPhoto = async (index: number, degrees = 90) => {
    if (!d.id || photoBusyIdx !== null) return;
    const url = d.photos[index];
    if (!url) return;
    const name = photoNameFromUrl(url);
    if (!name) return;
    setPhotoBusyIdx(index);
    try {
      const res = await api.rotateDraftPhoto(d.id, name, degrees);
      const srv = (res.server || baseServer).replace(/\/$/, "");
      if (Array.isArray(res.photos)) {
        const nextPhotos = res.photos.map(p => srv + "/" + p.replace(/^\/+/, ""));
        setD(prev => ({ ...prev, photos: nextPhotos }));
        savedFields.current = { ...(savedFields.current || d), photos: nextPhotos };
      }
      toast("Photo rotated");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setPhotoBusyIdx(null);
    }
  };
  const deleteSavedPhoto = async (index: number) => {
    if (!d.id || photoBusyIdx !== null) return;
    const url = d.photos[index];
    if (!url) return;
    const name = photoNameFromUrl(url);
    if (!name) return;
    setPhotoBusyIdx(index);
    try {
      const res = await api.deleteDraftPhoto(d.id, name);
      const srv = (res.server || baseServer).replace(/\/$/, "");
      if (Array.isArray(res.photos)) {
        const nextPhotos = res.photos.map(p => srv + "/" + p.replace(/^\/+/, ""));
        setD(prev => ({ ...prev, photos: nextPhotos }));
        savedFields.current = { ...(savedFields.current || d), photos: nextPhotos };
        if (lightboxIdx !== null && lightboxIdx >= nextPhotos.length) {
          setLightboxIdx(nextPhotos.length ? nextPhotos.length - 1 : null);
        }
      }
      toast("Photo removed");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setPhotoBusyIdx(null);
    }
  };
  const photo = (path: string) => /\.(jpe?g|png|webp)$/i.test(path);
  const queuedPhotos = pending.filter(photo);
  const queuedFiles = pending.filter(path => !photo(path));
  const display = { ...d, photos: [...d.photos, ...queuedPhotos.map(path => convertFileSrc(path))] };
  const gaps = missing(display);
  const attach = (paths: string[]) => setPending(prev => [...new Set([...prev, ...paths])]);
  useEffect(() => {
    if (!editable) return;
    let cancelled = false;
    const listener = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (cancelled) return;
      setOver(payload.type === "enter" || payload.type === "over");
      if (payload.type === "drop") attach(payload.paths);
    });
    return () => { cancelled = true; void listener.then(stop => stop()); };
  }, [editable]);

  const browse = async () => {
    try {
      const paths = await openDialog({ multiple: true, filters: [
        { name: "Pictures and documents", extensions: ["jpg", "jpeg", "png", "webp", "csv", "pdf", "xls", "xlsx", "xlsm", "tsv", "txt"] },
      ] });
      if (paths) attach(paths);
    } catch (e) { setError(String(e)); }
  };
  const removePending = (path: string) => setPending(prev => prev.filter(p => p !== path));
  const match = (name: string) => suppliers.find(s => s.name.toLowerCase() === name.trim().toLowerCase());
  const known = match(d.supplier_name);
  const pickSupplier = (name: string) => {
    const next = match(name);
    const fill = (value: string, before?: string | null, after?: string | null) =>
      value && value !== before ? value : after || "";
    set({ supplier_name: next?.name || name, supplier_id: next?.id || "",
      contact_name: fill(d.contact_name, known?.contact_name, next?.contact_name),
      contact_phone: fill(d.contact_phone, known?.phone, next?.phone),
      contact_email: fill(d.contact_email, known?.email, next?.email) });
  };

  const submit = async (action: "save" | "private" | "drop" | "reopen" | "approve" | "disapprove") => {
    if (busy || !canEdit) return;
    setBusy(true);
    setError("");
    let saved = false;
    let supplierNote = "";
    try {
      if (action === "drop") await api.dropDraftDeal(d.id);
      else if (action === "reopen") await api.reopenDraftDeal(d.id);
      else if (action === "disapprove") await api.disapproveDraftDeal(d.id);
      else {
        if (!Number.isSafeInteger(d.quantity)) throw new Error("Enter a whole number of units.");
        const { id, state: _state, photos: _photos, files: _files, created: _created, ...fields } = d;
        fields.name = fields.name.trim();
        const values = { ...fields, supplier_id: fields.supplier_id || known?.id || "" };
        // A colleague may have filled in another field while this draft was open.
        const previous = savedFields.current;
        const body = previous ? Object.fromEntries(Object.entries(values).filter(([key, value]) =>
          previous[key as keyof typeof values] !== value)) : values;
        let draftId = id;
        // R-829: the save ties the draft to a supplier, new or already on the list, and says which.
        let link: DraftDeal["supplier_link"] = null;
        if (!id) { const made = await api.createDraftDeal(body); draftId = made.id; link = made.supplier_link; }
        else if (Object.keys(body).length) link = (await api.updateDraftDeal(id, body)).supplier_link;
        saved = true;
        if (link?.how === "new") supplierNote = `. ${link.name} added to Suppliers`;
        else if (link?.how === "email" || link?.how === "phone") supplierNote = `. Same ${link.how} as ${link.name}, so it is that supplier`;
        // The supplier was written on the server; bring it to this computer's list.
        if (link && link.how !== "id") api.netsyncSyncNow().catch(() => {});
        // Keep the allocated ID and consume each successful upload before a retry.
        savedFields.current = { ...d, ...values, id: draftId };
        set({ id: draftId });
        for (const path of pending) {
          const image = photo(path);
          await api.draftUpload(draftId, image ? "photo" : "file", path);
          setD(prev => image ? { ...prev, photos: [...prev.photos, convertFileSrc(path)] }
            : { ...prev, files: [...prev.files, filename(path)] });
          removePending(path);
        }
        if (action === "private") await api.moveDraftDealPrivate(draftId);
        if (action === "approve") await api.approveDraftDeal(draftId);
      }
      toast({
        save: "Draft saved" + supplierNote,
        private: "Moved to Not for blast",
        drop: "Moved to Dropped",
        reopen: "Draft reopened",
        approve: "Approved into Draft deals",
        disapprove: "Moved to Dropped (auto-deletes in 3 days)",
      }[action]);
      onDone();
    } catch (e) {
      setError((saved ? "Draft saved. " : "") + String(e));
    } finally { setBusy(false); }
  };
  const head = "text-[12px] font-semibold text-ink";

  return (
    <div className="fixed inset-0 z-50 bg-surface flex flex-col inv-form-in">
      <div className="border-b border-line flex-shrink-0">
        <div className="max-w-[860px] mx-auto w-full flex justify-between items-center gap-3 px-6 py-3.5">
          <div className="min-w-0">
            <div className="flex items-baseline gap-2 flex-wrap">
              <h3 className="text-[15px] font-semibold text-ink">{initial ? "Draft deal" : "New draft"}</h3>
              <DraftStatus draft={display} />
            </div>
            <p className="text-[11.5px] text-muted mt-0.5">
              {gaps.length ? `Only a name is needed to save. Still needed: ${gaps.join(", ")}.` : d.can_blast ? "It has what it needs. Tick it in the list and send it to WhatsApp." : "It has what it needs. Move it to Not for blast when you are done."}
            </p>
          </div>
          <button disabled={busy} onClick={close} className="w-8 h-8 flex items-center justify-center rounded-lg text-muted hover:text-ink-2 hover:bg-surface-2 transition-colors flex-shrink-0"><X size={16} /></button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto">
        <fieldset disabled={!editable} className="max-w-[860px] min-w-0 mx-auto px-6 py-6 space-y-6">
          <div className="space-y-3">
            <div><label className={lbl}>Name</label><input className={inp} value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Insulated water bottles, 24 oz" autoFocus={!initial} /></div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div><label className={lbl}>Category</label><input className={inp} value={d.category} onChange={(e) => set({ category: e.target.value })} /></div>
              <div><label className={lbl}>Units</label><input className={inp} type="number" min={0} value={d.quantity || ""} onChange={(e) => updateQuantity(e.target.value)} /></div>
              <div><label className={lbl}>Location</label><input className={inp} value={d.location} onChange={(e) => set({ location: e.target.value })} placeholder="City, state" /></div>
            </div>
            <div><label className={lbl}>Description <span className="font-normal text-muted">(optional)</span></label><input className={inp} value={d.description} onChange={(e) => set({ description: e.target.value })} /></div>
          </div>

          <div className="pt-5 border-t border-line-2 space-y-3">
            <div className={head}>Pictures and manifest</div>
            {editable && <button type="button" onClick={browse}
              className={`w-full flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-line-3 py-6 transition-colors ${over ? "bg-surface-2" : "hover:bg-surface-2"}`}>
              <Upload size={16} className="text-muted" />
              <span className="text-[13px] text-ink-2">Drop pictures or files here, or browse</span>
            </button>}
            {(pending.length > 0 || d.photos.length > 0 || d.files.length > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                {display.photos.map((p, i) => {
                  const isSaved = i < d.photos.length;
                  const isBusyPhoto = photoBusyIdx === i;
                  return (
                    <div key={p + i} className="relative group w-20 h-20 rounded-lg overflow-hidden bg-surface-3 border border-line">
                      <img src={p} alt="" onClick={() => setLightboxIdx(i)} className={`w-full h-full object-cover cursor-pointer ${isBusyPhoto ? "opacity-40" : ""}`} />
                      {editable && isSaved && d.id && (
                        <>
                          <button type="button" disabled={isBusyPhoto} onClick={() => void rotateSavedPhoto(i, 90)} title="Rotate 90° clockwise"
                            className="absolute bottom-1 left-1 rounded bg-black/70 text-white p-1 hover:bg-black/90 transition-opacity opacity-90 group-hover:opacity-100">
                            <RotateCw size={12} />
                          </button>
                          <button type="button" disabled={isBusyPhoto} onClick={() => void deleteSavedPhoto(i)} title="Remove picture"
                            className="absolute top-1 right-1 rounded bg-black/70 text-white p-1 hover:bg-black/90 transition-opacity opacity-0 group-hover:opacity-100">
                            <X size={12} />
                          </button>
                        </>
                      )}
                      {!isSaved && <button type="button" onClick={() => removePending(queuedPhotos[i - d.photos.length])} title="Remove picture" className="absolute top-1 right-1 rounded bg-surface p-1"><X size={12} /></button>}
                    </div>
                  );
                })}
                {queuedFiles.map(path => <button type="button" key={path} className="ui-btn ui-btn-sm break-all" onClick={() => removePending(path)}>{filename(path)} <X size={12} /></button>)}
                {d.files.map((f, i) => <span key={i} className="inline-flex max-w-full break-all items-center gap-1.5 min-h-8 px-2.5 rounded-lg border border-line text-[12.5px] text-ink-2"><FileText size={12} /> {f}</span>)}
              </div>
            )}
          </div>

          <div className="pt-5 border-t border-line-2 space-y-4">
            <div className={head}>Price</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label className="text-[12.5px] font-medium text-ink-2">Supplier cost</label>
                  <div className="flex gap-1">
                    <button type="button" className={`ui-opt ${costMode === "per_unit" ? "on" : ""}`} onClick={() => switchCostMode("per_unit")}>Per unit</button>
                    <button type="button" className={`ui-opt ${costMode === "total" ? "on" : ""}`} onClick={() => switchCostMode("total")}>Total lot</button>
                  </div>
                </div>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-muted">$</span>
                  <input
                    className={`${inp} pl-7 tabular-nums`}
                    type="text"
                    inputMode="decimal"
                    value={costText}
                    onChange={(e) => { setTargetPriceText(null); updateCostText(e.target.value); }}
                    placeholder={costMode === "per_unit" ? "0.00 per unit" : "0.00 total"}
                  />
                </div>
              </div>
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label className="text-[12.5px] font-medium text-ink-2">Your markup</label>
                  <div className="flex gap-1">
                    <button type="button" className={`ui-opt ${d.markup_kind === "per_unit" ? "on" : ""}`} onClick={() => { setTargetPriceText(null); set({ markup_kind: "per_unit" }); }}>$ / unit</button>
                    <button type="button" className={`ui-opt ${d.markup_kind === "percent" ? "on" : ""}`} onClick={() => { setTargetPriceText(null); set({ markup_kind: "percent" }); }}>% on cost</button>
                  </div>
                </div>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-muted">{d.markup_kind === "percent" ? "%" : "$"}</span>
                  <input
                    className={`${inp} pl-7 tabular-nums`}
                    type="text"
                    inputMode="decimal"
                    value={markupText}
                    onChange={(e) => updateMarkupText(e.target.value)}
                    placeholder={d.markup_kind === "percent" ? "e.g. 25" : "e.g. 1.50"}
                  />
                </div>
                {editable && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {(d.markup_kind === "percent"
                      ? [[10, "+10%"], [15, "+15%"], [20, "+20%"], [25, "+25%"], [30, "+30%"]] as const
                      : [[0.5, "+$0.50"], [1, "+$1"], [2, "+$2"], [3, "+$3"], [5, "+$5"]] as const
                    ).map(([val, label]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => applyQuickMarkup(d.markup_kind, val)}
                        className={`text-[11.5px] px-2 h-6 rounded-full border transition-colors ${d.markup_value === val ? "border-ink bg-ink text-surface" : "border-line text-ink-2 hover:bg-surface-2"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {pricing.looksLikeUnitPriceInTotal && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-ink/25 bg-warning-bg px-3.5 py-2.5 text-[12.5px] text-warning-ink">
                <span>
                  {money(costValue)} total for {d.quantity.toLocaleString("en-US")} units is under $0.01/unit. Did you mean {money(costValue)} per unit?
                </span>
                <button type="button" onClick={treatCostAsPerUnit} className="ui-btn ui-btn-sm">
                  Use {money(costValue)}/unit ({money(roundCent(costValue * d.quantity))} total)
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-line bg-surface-2 px-4 py-3 tabular-nums">
              <div>
                <div className="text-[11.5px] font-medium text-muted">Supplier cost</div>
                <div className="text-[15px] font-semibold text-ink mt-0.5">
                  {pricing.unitCost >= 0.01 ? <>{money(pricing.unitCost)} <span className="text-[12px] font-normal text-muted">/ unit</span></>
                    : pricing.supplierTotal > 0 ? <>{money(pricing.supplierTotal)} <span className="text-[12px] font-normal text-muted">total</span></>
                    : <span className="text-muted font-normal">Not set</span>}
                </div>
                <div className="text-[12px] text-muted mt-0.5">
                  {pricing.supplierTotal > 0 && pricing.unitCost >= 0.01 ? `${money(pricing.supplierTotal)} total`
                    : pricing.unitCost > 0 && d.quantity <= 0 ? "Add units for total"
                    : pricing.looksLikeUnitPriceInTotal ? "<$0.01 / unit" : "\u00A0"}
                </div>
              </div>
              <div>
                <div className="text-[11.5px] font-medium text-muted">Listing price <span className="font-normal">(editable)</span></div>
                {editable && pricing.unitCost >= 0.01 ? (
                  <div className="relative mt-0.5">
                    <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[13px] text-muted">$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={targetPriceText !== null ? targetPriceText : (pricing.listingUnitPrice > 0 ? formatEditableNumber(pricing.listingUnitPrice, 2) : "")}
                      onFocus={() => setTargetPriceText(pricing.listingUnitPrice > 0 ? formatEditableNumber(pricing.listingUnitPrice, 2) : "")}
                      onBlur={() => setTargetPriceText(null)}
                      onChange={(e) => updateTargetPriceText(e.target.value)}
                      placeholder="Set price"
                      aria-label="Target listing price per unit"
                      className="border border-line bg-surface pl-6 pr-2 h-8 rounded-lg text-[15px] font-semibold text-ink w-full focus:outline-none focus:border-ink tabular-nums"
                    />
                  </div>
                ) : (
                  <div className="text-[18px] font-semibold text-ink mt-0.5">
                    {pricing.listingUnitPrice > 0 ? <>{money(pricing.listingUnitPrice)} <span className="text-[12px] font-normal text-muted">/ unit</span></>
                      : <span className="text-[15px] text-muted font-normal">Not priced</span>}
                  </div>
                )}
                <div className="text-[12px] text-muted mt-0.5">
                  {pricing.listingTotal > 0 ? `${money(pricing.listingTotal)} total`
                    : pricing.listingUnitPrice > 0 ? "Add units for total"
                    : "Enter supplier cost and markup"}
                </div>
              </div>
              <div>
                <div className="text-[11.5px] font-medium text-muted">Estimated profit</div>
                <div className="text-[15px] font-semibold text-ink mt-0.5">
                  {pricing.profitPerUnit > 0 ? <>+{money(pricing.profitPerUnit)} <span className="text-[12px] font-normal text-muted">/ unit</span></>
                    : <span className="text-muted font-normal">—</span>}
                </div>
                <div className="text-[12px] text-muted mt-0.5">
                  {pricing.profitTotal > 0 ? `${money(pricing.profitTotal)} if all ${d.quantity.toLocaleString("en-US")} sell` : "\u00A0"}
                </div>
              </div>
            </div>
          </div>

          <div className="pt-5 border-t border-line-2 space-y-3">
            <div className={head}>Supplier and who to call</div>
            <div>
              <label className={lbl}>Supplier</label>
              <input className={inp} list="r810-suppliers" value={d.supplier_name} onChange={(e) => pickSupplier(e.target.value)} placeholder="Select a supplier or enter a name" />
              <datalist id="r810-suppliers">{suppliers.map((s) => <option key={s.id} value={s.name} />)}</datalist>
              {d.supplier_name.trim() && !known && <p className="text-[11.5px] text-muted mt-1">Not in Suppliers yet. It is added when you save. If the phone or email is already on a supplier, the deal goes under that supplier.</p>}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label className={lbl}>Contact name</label><input className={inp} value={d.contact_name} onChange={(e) => set({ contact_name: e.target.value })} /></div>
              <div><label className={lbl}>Role <span className="font-normal text-muted">(3PL, broker, owner)</span></label><input className={inp} value={d.contact_role} onChange={(e) => set({ contact_role: e.target.value })} /></div>
              <div><label className={lbl}>Phone</label><input className={inp} value={d.contact_phone} onChange={(e) => set({ contact_phone: e.target.value })} /></div>
              <div><label className={lbl}>Email</label><input className={inp} value={d.contact_email} onChange={(e) => set({ contact_email: e.target.value })} /></div>
            </div>
            {d.supplier_name.trim() && !d.contact_phone.trim() && !d.contact_email.trim() && <p className="text-[11.5px] text-muted">Add a phone or an email and this deal can read Ready to send.</p>}
          </div>

          <div className="pt-5 border-t border-line-2 space-y-3">
            <div className={head}>Can it be blasted?</div>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className={`ui-opt ${d.can_blast ? "on" : ""}`} onClick={() => set({ can_blast: true })}>Yes, send it out</button>
              <button type="button" className={`ui-opt ${!d.can_blast ? "on" : ""}`} onClick={() => set({ can_blast: false })}>No, keep it private</button>
            </div>
            {!d.can_blast && (
              <div>
                <label className={lbl}>Why</label>
                <input className={inp} value={d.no_blast_reason} onChange={(e) => set({ no_blast_reason: e.target.value })} placeholder="e.g. Supplier asked us not to post it" />
                <p className="text-[11.5px] text-muted mt-1">It will not go on WhatsApp, the newsletter, Facebook or the storefront. It is kept under Not for blast in Live inventory.</p>
              </div>
            )}
          </div>

          <div className="pt-5 border-t border-line-2 space-y-3">
            <div className={head}>Notes <span className="font-normal text-muted">(only your team sees these)</span></div>
            <textarea className="w-full border border-line px-3 py-2.5 rounded-lg text-[13px] focus:outline-none focus:border-ink transition-colors resize-none" rows={3} value={d.notes} onChange={(e) => set({ notes: e.target.value })} />
          </div>
        </fieldset>
      </div>
      <div className="border-t border-line flex-shrink-0">
        <div className="max-w-[860px] mx-auto w-full flex flex-wrap justify-end items-center gap-2 px-6 py-3.5">
          {error && <p role="alert" className="w-full break-words text-sm text-danger-ink">{error}</p>}
          {canEdit && d.id && d.state === "open" && <button disabled={busy} onClick={() => submit("drop")} className="ui-link muted mr-auto">Drop this draft</button>}
          {canEdit && d.state === "dropped" && <button disabled={busy} onClick={() => submit("reopen")} className="ui-link mr-auto"><RotateCcw size={13} /> Reopen</button>}
          <button disabled={busy} onClick={close} className="ui-btn">Close</button>
          {canEdit && d.state === "pending" && <>
            <button disabled={busy} onClick={() => submit("disapprove")} className="ui-btn ui-btn-danger"><X size={14} /> Disapprove</button>
            <button disabled={busy || !d.name.trim()} onClick={() => submit("save")} className="ui-btn">Save</button>
            <button disabled={busy || !d.name.trim()} onClick={() => submit("approve")} className="ui-btn ui-btn-ink"><Check size={14} /> Save &amp; Approve</button>
          </>}
          {canEdit && d.state === "open" && <>
            {!d.can_blast && !gaps.length && <button disabled={busy || !d.name.trim()} onClick={() => submit("private")} className="ui-btn">Move to Not for blast</button>}
            <button onClick={() => submit("save")} disabled={busy || !d.name.trim()} className="ui-btn ui-btn-ink">Save draft</button>
          </>}
        </div>
      </div>

      {lightboxIdx !== null && display.photos[lightboxIdx] && (
        <div data-row-fits="fullscreen lightbox" className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center" onClick={() => setLightboxIdx(null)}>
          <button type="button" onClick={() => setLightboxIdx(null)} className="absolute top-4 right-4 text-white/70 hover:text-white p-2"><X size={24} /></button>
          {editable && lightboxIdx < d.photos.length && d.id && (
            <div className="absolute top-4 left-4 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
              <button type="button" disabled={photoBusyIdx !== null} onClick={() => void rotateSavedPhoto(lightboxIdx, 270)}
                className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium disabled:opacity-40">
                <RotateCcw size={14} /> Rotate left
              </button>
              <button type="button" disabled={photoBusyIdx !== null} onClick={() => void rotateSavedPhoto(lightboxIdx, 90)}
                className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium disabled:opacity-40">
                <RotateCw size={14} /> Rotate right
              </button>
            </div>
          )}
          <button type="button" onClick={(e) => { e.stopPropagation(); setLightboxIdx(i => (i !== null && i > 0 ? i - 1 : i)); }}
            className="absolute left-4 top-1/2 -translate-y-1/2 text-white/70 hover:text-white disabled:opacity-30 p-2" disabled={lightboxIdx === 0}>
            <ChevronLeft size={32} />
          </button>
          <button type="button" onClick={(e) => { e.stopPropagation(); setLightboxIdx(i => (i !== null && i < display.photos.length - 1 ? i + 1 : i)); }}
            className="absolute right-4 top-1/2 -translate-y-1/2 text-white/70 hover:text-white disabled:opacity-30 p-2" disabled={lightboxIdx === display.photos.length - 1}>
            <ChevronRight size={32} />
          </button>
          <img src={display.photos[lightboxIdx]} alt="" className="max-w-[90vw] max-h-[86vh] object-contain" onClick={(e) => e.stopPropagation()} />
          <div className="absolute bottom-4 text-white/60 text-[13px]">{lightboxIdx + 1} / {display.photos.length}</div>
        </div>
      )}
    </div>
  );
}

function DraftBulkModal({ rows, onClose, onDone }: { rows: Row[]; onClose: () => void; onDone: () => void }) {
  const [markupMode, setMarkupMode] = useState<"" | "per_unit" | "percent">("");
  const [markupVal, setMarkupVal] = useState("");
  const [category, setCategory] = useState("");
  const [location, setLocation] = useState("");
  const [canBlast, setCanBlast] = useState<"" | "yes" | "no">("");
  const [noBlastReason, setNoBlastReason] = useState("");
  const [saving, setSaving] = useState(false);

  const parsedMarkup = markupVal.trim() === "" ? NaN : Number(markupVal.replace(/[$,%\s]/g, ""));
  const validMarkup = !!markupMode && Number.isFinite(parsedMarkup) && parsedMarkup >= 0;
  const hasAny = validMarkup || !!category.trim() || !!location.trim() || !!canBlast;

  const pricedCount = useMemo(() => rows.filter(r => r.supplier_total > 0 && r.quantity > 0).length, [rows]);

  const apply = async () => {
    if (!hasAny || saving) return;
    setSaving(true);
    try {
      const body: Parameters<typeof api.bulkUpdateDraftDeals>[0] = { ids: rows.map(r => r.id) };
      if (validMarkup && markupMode) {
        body.markup_kind = markupMode;
        body.markup_value = parsedMarkup;
      }
      if (category.trim()) body.category = category.trim();
      if (location.trim()) body.location = location.trim();
      if (canBlast === "yes") body.can_blast = true;
      else if (canBlast === "no") {
        body.can_blast = false;
        if (noBlastReason.trim()) body.no_blast_reason = noBlastReason.trim();
      }
      const { results } = await api.bulkUpdateDraftDeals(body);
      const okCount = results.filter(r => r.ok).length;
      const failCount = results.length - okCount;
      if (okCount > 0) toast(`Updated ${okCount} ${okCount === 1 ? "draft" : "drafts"}${failCount ? ` (${failCount} skipped)` : ""}`);
      else toast("No drafts were updated", "error");
      onDone();
    } catch (e) {
      toast(String(e), "error");
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[8vh] px-4 bg-black/30 backdrop-blur-[3px] overflow-y-auto" onClick={() => !saving && onClose()}>
      <div className="bg-surface rounded-2xl border border-line shadow-[0_8px_24px_rgba(0,0,0,0.12)] w-[480px] max-w-[94vw] mb-10" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-line">
          <div className="flex items-center gap-2 min-w-0">
            <DollarSign size={14} className="text-muted flex-shrink-0" />
            <h3 className="text-[14px] font-semibold text-ink">Markup &amp; edit {rows.length} {rows.length === 1 ? "draft" : "drafts"}</h3>
          </div>
          <button type="button" onClick={onClose} disabled={saving} className="text-muted hover:text-ink-2"><X size={16} /></button>
        </div>
        <p className="px-5 pt-3 text-[12px] text-muted">Only what you fill in changes. Leave anything blank to keep each draft as is.</p>

        <div className="px-5 py-4 space-y-4">
          <div>
            <div className="text-[12.5px] font-medium text-ink">Markup</div>
            <div className="flex gap-2 mt-1.5">
              <select value={markupMode} onChange={(e) => setMarkupMode(e.target.value as any)} className={`${inp} flex-1`}>
                <option value="">Leave markup as is</option>
                <option value="per_unit">$ / unit markup</option>
                <option value="percent">% on cost markup</option>
              </select>
              {markupMode && (
                <div className="relative w-32">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-muted">{markupMode === "percent" ? "%" : "$"}</span>
                  <input
                    value={markupVal}
                    onChange={(e) => setMarkupVal(e.target.value)}
                    type="text"
                    inputMode="decimal"
                    placeholder={markupMode === "percent" ? "25" : "1.00"}
                    className={`${inp} pl-7 tabular-nums`}
                  />
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5 mt-2">
              {([
                ["per_unit", "0.50", "+$0.50"],
                ["per_unit", "1", "+$1"],
                ["per_unit", "2", "+$2"],
                ["per_unit", "3", "+$3"],
                ["per_unit", "5", "+$5"],
                ["percent", "15", "+15%"],
                ["percent", "20", "+20%"],
                ["percent", "25", "+25%"],
                ["percent", "30", "+30%"],
              ] as const).map(([m, v, label]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => { setMarkupMode(m); setMarkupVal(v); }}
                  className={`text-[11.5px] px-2 h-6 rounded-full border transition-colors ${markupMode === m && markupVal === v ? "border-ink bg-ink text-surface" : "border-line text-ink-2 hover:bg-surface-2"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {validMarkup && (
              <p className="text-[11px] text-muted mt-1.5">
                {pricedCount} of {rows.length} selected {rows.length === 1 ? "draft has" : "drafts have"} a supplier cost and will recalculate their listing price immediately.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="text-[12.5px] font-medium text-ink">Category</span>
              <input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Leave as is" className={`${inp} mt-1.5`} />
            </label>
            <label className="block">
              <span className="text-[12.5px] font-medium text-ink">Location</span>
              <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Leave as is" className={`${inp} mt-1.5`} />
            </label>
          </div>

          <div>
            <span className="text-[12.5px] font-medium text-ink">Can it be blasted?</span>
            <select value={canBlast} onChange={(e) => setCanBlast(e.target.value as any)} className={`${inp} mt-1.5`}>
              <option value="">Leave as is</option>
              <option value="yes">Yes, send it out</option>
              <option value="no">No, keep it private (Not for blast)</option>
            </select>
            {canBlast === "no" && (
              <input value={noBlastReason} onChange={(e) => setNoBlastReason(e.target.value)} placeholder="Reason (optional)" className={`${inp} mt-2`} />
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-line">
          <button type="button" onClick={onClose} disabled={saving} className="ui-btn">Cancel</button>
          <button type="button" onClick={() => void apply()} disabled={!hasAny || saving} className="ui-btn ui-btn-ink">
            {saving ? "Applying…" : `Apply to ${rows.length} ${rows.length === 1 ? "draft" : "drafts"}`}
          </button>
        </div>
      </div>
    </div>
  );
}

function UploadKey({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<Pick<DraftFeedSettings, "address" | "on"> | null>(null);
  const [fresh, setFresh] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (action: "load" | "key" | "off" | "template") => {
    if (busy) return;
    if (action === "key" && settings?.on && !confirm("Replace the upload key? The current key will stop working immediately.")) return;
    if (action === "off" && !confirm("Turn off draft uploads? Uploads will be refused until you make a new key.")) return;
    setBusy(true);
    setError("");
    try {
      if (action === "template") {
        const csv = await api.draftFeedTemplate();
        // The installed app has no browser download: ask where to save, as every other export does.
        const path = await saveDialog({ defaultPath: "draft-deals.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
        if (!path) return;
        await writeFile(path, new TextEncoder().encode(csv));
        toast("Template saved");
        return;
      }
      const result = action === "key" ? await api.draftFeedKey()
        : action === "off" ? await api.draftFeedOff() : await api.draftFeedSettings();
      setSettings({ address: result.address || settings?.address, on: result.on });
      setFresh(action === "key" ? result.key || "" : "");
      if (action === "key" && !result.key) setError("No key was returned. Make a new key to try again.");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  useEffect(() => { void run("load"); }, []);

  const copy = async (text: string, label: string) => {
    if (await copyText(text)) toast(label + " copied");
    else toast(COPY_FAILED, "error");
  };
  return (
    <div className="fixed inset-0 z-50 bg-surface overflow-y-auto">
      <div className="max-w-[680px] mx-auto px-5 py-6">
        <button className="flex items-center gap-2 text-[13px] text-muted hover:text-ink" disabled={busy} onClick={onClose}>
          <ArrowLeft size={15} /> Back to Draft deals
        </button>
        <div className="flex items-center gap-3 mt-6 mb-2">
          <h2 className="text-xl font-semibold">Upload key</h2>
          {settings && <StatusPill tone={settings.on ? "success" : "neutral"}>{settings.on ? "On" : "Off"}</StatusPill>}
        </div>
        <p className="text-[13px] text-muted mb-5">Use this address and key to upload a filled CSV to Draft deals. Uploaded deals stay off the storefront.</p>
        {error && <p role="alert" className="text-[13px] text-danger-ink py-3 break-words">{error}</p>}
        {!settings && (busy ? <p className="text-sm text-muted">Loading upload settings…</p>
          : <button className="ui-btn" onClick={() => run("load")}>Retry</button>)}
        {settings && <>
          <section className="border-t border-line py-5">
            <h3 className="text-sm font-semibold">Upload address</h3>
            <div className="flex flex-wrap items-center gap-3 mt-2">
              <code className="select-all text-[13px] break-all basis-60 flex-1">{settings.address}</code>
              <button className="ui-btn ui-btn-sm" disabled={!settings.address} onClick={() => copy(settings.address!, "Address")}><Copy size={13} /> Copy address</button>
            </div>
          </section>
          <section className="border-t border-line py-5">
            {fresh ? <>
              <h3 className="text-sm font-semibold">Save your new key now</h3>
              <p className="text-[13px] text-muted mt-1">You won’t see it again after you hide it or leave this screen.</p>
              <code className="block select-all break-all text-[13px] mt-3">{fresh}</code>
              <div className="flex flex-wrap gap-2 mt-4">
                <button className="ui-btn ui-btn-ink" onClick={() => copy(fresh, "Key")}><Copy size={13} /> Copy key</button>
                <button className="ui-btn" onClick={() => setFresh("")}>Hide key</button>
              </div>
            </> : <>
              <h3 className="text-sm font-semibold">{settings.on ? "Replace or disable the key" : "Enable draft uploads"}</h3>
              <p className="text-[13px] text-muted mt-1">{settings.on ? "Making a new key immediately invalidates the current one." : "Make a key to accept uploads at this address."}</p>
              <div className="flex flex-wrap gap-2 mt-4">
                <button className="ui-btn ui-btn-ink" disabled={busy} onClick={() => run("key")}><KeyRound size={14} /> Make a new key</button>
                {settings.on && <button className="ui-btn ui-btn-danger" disabled={busy} onClick={() => run("off")}>Turn off</button>}
              </div>
            </>}
          </section>
          <section className="border-t border-line py-5">
            <h3 className="text-sm font-semibold">Draft deals template</h3>
            <p className="text-[13px] text-muted mt-1 mb-3">Use one row per deal. Only the name is required.</p>
            <button disabled={busy} className="ui-btn" onClick={() => run("template")}><Download size={14} /> Download template</button>
          </section>
        </>}
      </div>
    </div>
  );
}

function WhatsAppPane() {
  const pane = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const el = pane.current!;
    let active = true;
    const show = () => {
      const { left, top, width, height } = el.getBoundingClientRect();
      if (!active || !width || !height) return;
      api.whatsappEmbedShow(left, top, width, height).catch(() => {
        if (active) setOffline(true);
      });
    };
    const observer = new ResizeObserver(show);
    api.whatsappWebReachable().then(ok => {
      if (!active) return;
      if (!ok) { setOffline(true); return; }
      observer.observe(el);
      window.addEventListener("resize", show);
    }).catch(() => { if (active) setOffline(true); });
    return () => {
      active = false;
      observer.disconnect();
      window.removeEventListener("resize", show);
      void api.whatsappEmbedClose().catch(() => {});
    };
  }, [attempt]);

  return (
    <div ref={pane} className="flex-1 min-h-0 min-w-0 bg-surface-2 grid place-items-center text-center text-[13px] text-muted">
      {offline ? <div className="p-4">
        <p className="mb-3">Could not open WhatsApp Web.</p>
        <button className="ui-btn" onClick={() => { setOffline(false); setAttempt(n => n + 1); }}>Retry</button>
      </div> : <span>Opening WhatsApp Web…</span>}
    </div>
  );
}

function DraftPictures({ draft }: { draft: Row }) {
  const [paths, setPaths] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    // The connector returns names and paths, and two drafts may have the same name.
    api.draftMediaFiles([draft.id]).then(({ photos }) => {
      if (!active) return;
      setPaths(photos.map(photo => photo.path));
      if (!photos.length || photos.length < draft.photos.length) setError("Some pictures could not be downloaded.");
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [draft.id, draft.photos.length, attempt]);

  const drag = async (event: React.DragEvent, path: string) => {
    event.preventDefault();
    try { await startDrag({ item: [path], icon: path }); }
    catch { toast("Could not start dragging this picture.", "error"); }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 mb-3">
      {!paths.length && !error && <span className="text-xs text-muted">Preparing pictures…</span>}
      {paths.map((path, i) => (
        <img key={path} src={convertFileSrc(path)} draggable onDragStart={event => drag(event, path)}
          alt={draft.name + ", picture " + (i + 1)} title="Drag into the WhatsApp chat"
          className="w-20 h-20 rounded-lg object-cover bg-surface-3 cursor-grab active:cursor-grabbing" />
      ))}
      {error && <div role="alert" className="basis-full text-xs text-danger-ink break-words">
        {error} <button className="ui-link" onClick={() => { setError(""); setAttempt(n => n + 1); }}>Retry</button>
      </div>}
    </div>
  );
}

function SendView({ rows, busy, onClose, onSent }: {
  rows: Row[]; busy: boolean; onClose: () => void; onSent: () => void;
}) {
  const [messages, setMessages] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    Promise.all(rows.map(row => api.generateWhatsappMessageForDrafts([row.record.lot])))
      .then(texts => {
        if (!active) return;
        if (texts.some(text => !text.trim())) setError("One or more drafts have no message. Refresh the list and check them again.");
        else setMessages(texts);
      })
      .catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [rows]);
  const [copied, setCopied] = useState<Set<string>>(new Set());
  const copy = async (d: Row, text: string) => {
    if (await copyText(text)) setCopied(prev => new Set(prev).add(d.id));
    else toast(COPY_FAILED, "error");
  };
  return (
    <div className="fixed inset-0 z-50 bg-surface flex flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-line">
        <button disabled={busy} onClick={onClose} className="flex items-center gap-2 text-[13px] text-muted hover:text-ink">
          <ArrowLeft size={15} /> Back to Draft deals
        </button>
        <h3 className="text-sm font-semibold">Send to WhatsApp</h3>
        <span className="text-[13px] text-muted">{rows.length} {rows.length === 1 ? "deal" : "deals"}</span>
      </header>
      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        <div className="min-h-0 min-w-0 basis-1/2 md:basis-[min(440px,42%)] overflow-y-auto border-b md:border-b-0 md:border-r border-line px-5">
          <p className="text-[13px] text-muted pt-4">Drag each picture into the chat, then copy and paste the message.</p>
          {error && <p className="text-danger-ink py-3" role="alert">{error}</p>}
          {!error && !messages.length && <p className="py-3 text-muted">Preparing messages…</p>}
          {rows.map((d, i) => (
            <section key={d.id} className="py-5 border-b border-line last:border-b-0">
              <div className="flex flex-wrap items-baseline gap-2 mb-3">
                <span className="text-[13px] text-muted tabular-nums">{i + 1} of {rows.length}</span>
                <h4 className="text-sm font-semibold text-ink break-words min-w-0 flex-1">{d.name}</h4>
              </div>
              <DraftPictures draft={d} />
              {messages[i] && <>
                <pre className="whitespace-pre-wrap break-words font-[inherit] text-[13px] leading-relaxed text-ink select-text">{messages[i]}</pre>
                <button onClick={() => copy(d, messages[i])} className="ui-btn ui-btn-sm mt-3">
                  {copied.has(d.id) ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy text</>}
                </button>
              </>}
            </section>
          ))}
        </div>
        <WhatsAppPane />
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-line px-4 py-3">
        <span className="text-[13px] text-muted mr-auto min-w-0 basis-40 flex-1">After sending every deal in WhatsApp, mark the batch sent to move it to Live inventory.</span>
        <button disabled={busy} onClick={onClose} className="ui-btn">Not yet</button>
        <button disabled={busy || !messages.length} onClick={onSent} className="ui-btn ui-btn-ink">{busy ? "Saving…" : "Mark sent"}</button>
      </footer>
    </div>
  );
}
