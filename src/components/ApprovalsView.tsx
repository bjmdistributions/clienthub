import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, isUnavailable, type ApprovalRequest, type CallRequest, type Client, type LeadNotification, type LotDetails, type LotFeedHeld, type LotFeedWaiting, type Me } from "../lib/api";
import { billsApi, pushApi, type BillOut, type PickTxn } from "../lib/billsApi";
import { countOf, doneRows, rowsOn, tabOf, taskRow, wordsOf, type DoneRow, type InboxKind, type InboxRow } from "../lib/inbox";
import { refreshTeamUnread, teamApi, useTeamTasks, type TeamTask } from "../lib/teamApi";
import { openConversationWith, startTask, taskHand } from "../lib/teamOpen";
import { taskDef } from "../lib/teamChat";
import { keepLiveAside, putAside, putBackAside, useAside } from "../lib/needsAside";
import NeedsYou, { useNeedsYou, type Need } from "./NeedsYou";
import { lotPriceBlock } from "../lib/price";
import { fmtAmount } from "../lib/format";
import PendingReviewModal from "./PendingReviewModal";
import { BellOff, Inbox, X, Reply } from "lucide-react";
import StatusPill from "./StatusPill";
import { openLoadInLogistics } from "./LogisticsPayCarriers";
import { LEAD_OPEN_KEY } from "./SupplierLeadsInbox";
import {
  BILL_OPEN_KEY, CALENDAR_OPEN_DAY_KEY, CALENDAR_OPEN_PLAN_KEY, CALL_OPEN_KEY, GROUP_LABEL, NOTICE_SWITCH_LABEL, callRow, canOpenTarget, canSeeGroup, customerRow, noticeRow, noticeTarget, requestRow, switchOf,
  type NoticeGroup, type NoticeSwitch, type NoticeTarget,
} from "../lib/notices";
import { noticePrefsChanged, type NoticeState } from "../lib/useNotices";
import { can, isAdmin } from "../lib/permissions";
import { localDay } from "../lib/format";
import { renewalLine } from "../lib/renewals";
import { Button, PageActions } from "./ui";
import { PendingCallRow } from "./BookedCallsModal";
import { toast } from "./Toast";

function sourceLabel(m: Record<string, any> | null | undefined): string {
  const s = String(m?.source || "");
  if (s === "shopify") return "Shopify";
  if (s === "intake") return "Web form";
  if (s === "form") return "Ecliptr form";
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

// R-642: Reply opens the lead in Suppliers > Website leads, where it reads like an email and the reply goes from
// Ecliptr with the signature and logo (R-366 opened a Gmail compose). The website's forms send `email`; a
// hand-mapped form may call it anything, so any value shaped like an address counts. No address, no Reply.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function replyToLead(n: LeadNotification) {
  try { localStorage.setItem(LEAD_OPEN_KEY, n.id); } catch { /* storage blocked: the inbox just opens */ }
  window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "suppliers" }));
  setTimeout(() => window.dispatchEvent(new CustomEvent("supplier-lead-open")), 100);
}

// R-460: where Open goes. A load opens on the step the notice names (the same stash-then-switch handoff
// the Bills screen uses to open a load), a bill opens on the Bills screen.
function openTarget(t: NoticeTarget) {
  if (t.to === "load") { openLoadInLogistics(t.id, t.step); return; }
  if (t.to === "logistics") { window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "logistics" })); return; }
  if (t.to === "bank") { window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "financials" })); return; }
  if (t.to === "calendar") {
    try {
      if (t.day) localStorage.setItem(CALENDAR_OPEN_DAY_KEY, t.day);
      if (t.planId) localStorage.setItem(CALENDAR_OPEN_PLAN_KEY, t.planId);
    } catch { /* storage blocked: Calendar just opens */ }
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "calendar" }));
    return;
  }
  if (t.to === "call") {
    try { localStorage.setItem(CALL_OPEN_KEY, t.id); } catch { /* storage blocked: Clients just opens */ }
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "clients" }));
    setTimeout(() => window.dispatchEvent(new CustomEvent("calls-open")), 100);
    return;
  }
  if (t.to === "deal") {
    try { localStorage.setItem("dealflow_invoice_filter", t.invoice); } catch { /* storage blocked: Deal Flow just opens */ }
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "dealflow" }));
    return;
  }
  try { if (t.id) localStorage.setItem(BILL_OPEN_KEY, t.id); } catch { /* storage blocked: Bills just opens */ }
  window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "bills" }));
  setTimeout(() => window.dispatchEvent(new CustomEvent("bills-open")), 100);
}

const BTN_SOLID = "ui-btn ui-btn-ink";
const BTN_LINE = "ui-btn";
/** A row plus whatever it was made from, so its buttons know what to act on. */
type Item = InboxRow & { n?: LeadNotification; c?: Client; a?: ApprovalRequest; call?: CallRequest; need?: Need; task?: TeamTask };

const fieldLabel = (k: string) => { const s = k.replace(/[_-]/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };

// The lead's own details, opened under its row: every field of the form in two columns, and the Reply.
function LeadDetails({ n }: { n: LeadNotification }) {
  let fields: Record<string, any> = {};
  try { fields = n.payload_json ? JSON.parse(n.payload_json) : {}; } catch { /* ignore */ }
  const entries = Object.entries(fields).filter(([, v]) => v != null && v !== "");
  const canReply = [fields.email, ...Object.values(fields)].some((v) => EMAIL_RE.test(String(v ?? "").trim()));
  return (
    <div className="px-2 pb-4 animate-fade-in">
      {entries.length > 0 ? (
        <div className="grid grid-cols-2 gap-x-6 gap-y-2">
          {entries.map(([k, v]) => (
            <div key={k} className="text-[14px] min-w-0">
              <span className="text-muted">{fieldLabel(k)}: </span>
              <span className="text-ink break-words">{String(v)}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-[13px] text-muted">{n.body || "No details came with this one."}</div>
      )}
      {canReply && (
        <button onClick={() => replyToLead(n)} title="Opens this lead in Suppliers, Website leads"
          className={`${BTN_SOLID} mt-3`}>
          <Reply size={14} /> Reply
        </button>
      )}
    </div>
  );
}

// R-679: the edit form of a waiting lot, as typed.
type DraftForm = {
  name: string; price: string; price_type: string; price_text: string; quantity: string; cost: string;
  supplier: string; location: string; category: string; description: string; notes: string;
};
const formOf = (d: NonNullable<LotFeedHeld["draft"]>): DraftForm => ({
  name: d.name || "",
  price: d.price_type === "custom" || !(d.asking_price > 0) ? "" : String(d.asking_price),
  price_type: ["per_unit", "total", "custom"].includes(d.price_type) ? d.price_type : "per_unit",
  price_text: String((d.details as Record<string, unknown> | null)?.price_text ?? ""),
  quantity: d.quantity > 0 ? String(d.quantity) : "",
  cost: d.total_cost > 0 ? String(d.total_cost) : "",
  supplier: d.supplier || "", location: d.location || "", category: d.category || "",
  description: d.description || "", notes: d.notes || "",
});
const typedNumber = (s: string): number => (s.trim() === "" ? 0 : Number(s.replace(/[$,\s]/g, "")));
// Your cost is per unit on a per-unit price and the whole load otherwise, so a change between them carries it over.
const costFor = (f: DraftForm, priceType: string): string => {
  const was = f.price_type === "per_unit", now = priceType === "per_unit";
  const c = typedNumber(f.cost), q = typedNumber(f.quantity);
  if (was === now || !(c > 0) || !(q > 0)) return f.cost;
  return String(Math.round((was ? c * q : c / q) * 10000) / 10000);
};

/** R-675: a lot the upload address is holding, opened before it is added: its photos, large,
 *  and everything the sheet said about it. Add and Discard answer it, as the row used to.
 *  R-679: Edit changes what it says before it is added. */
function FeedReview({ a, left, onClose, onDecide, onSkip, startEditing, onSaved }: {
  a: Pick<ApprovalRequest, "id" | "created_at">; left: number; onClose: () => void; onDecide: (approve: boolean) => Promise<void>; onSkip: () => void;
  startEditing?: boolean; onSaved?: () => void;
}) {
  const [held, setHeld] = useState<LotFeedHeld | null>(null);
  const [editing, setEditing] = useState(!!startEditing);
  const [form, setForm] = useState<DraftForm | null>(null);
  const [cats, setCats] = useState<string[]>([]);
  const [formError, setFormError] = useState("");
  useEffect(() => { if (editing && !form && held?.draft) setForm(formOf(held.draft)); }, [editing, form, held]);
  useEffect(() => {
    if (!editing) return;
    api.listCategories().then((c) => setCats(c.map((x) => x.label))).catch(() => {});
  }, [editing]);
  const cancelEdit = () => { setEditing(false); setForm(null); setFormError(""); };
  const setF = (p: Partial<DraftForm>) => setForm((f) => (f ? { ...f, ...p } : f));
  const saveEdit = async () => {
    if (!form) return;
    const price = typedNumber(form.price), quantity = typedNumber(form.quantity), cost = typedNumber(form.cost);
    if (![price, quantity, cost].every((n) => Number.isFinite(n) && n >= 0)) { setFormError("Price, quantity and cost must be numbers."); return; }
    if (!form.name.trim()) { setFormError("A lot needs a name."); return; }
    setBusy(true); setFormError("");
    try {
      const h = await api.lotFeedDraft(a.id, { ...form, price, quantity, cost });
      setHeld((was) => ({ ...h, photos: was?.photos ?? h.photos }));
      cancelEdit();
      onSaved?.();
    } catch (e: any) {
      setFormError(String(e?.message || e || "Couldn't save the changes."));
    }
    setBusy(false);
  };
  // R-676: the photo being dragged, and the save of a new order (Add waits for it).
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const saving = useRef<Promise<unknown> | null>(null);
  const [error, setError] = useState("");
  const [shown, setShown] = useState(0);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setError("");
    api.lotFeedHeld(a.id).then(setHeld).catch((e) => setError(String(e?.message || e || "Couldn't open this upload.")));
  }, [a.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { if (editing) cancelEdit(); else onClose(); }
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select")) return;
      const n = held?.photos.length || 0;
      if (e.key === "ArrowRight" && n) setShown((i) => Math.min(i + 1, n - 1));
      if (e.key === "ArrowLeft" && n) setShown((i) => Math.max(i - 1, 0));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [held, onClose, editing]);

  const d = held?.draft;
  const src = (rel: string) => `${held!.server.replace(/\/$/, "")}/${rel}`;
  const price = d ? lotPriceBlock(d, (d.details || {}) as LotDetails) : null;
  const facts: [string, string][] = d ? ([
    ["Price", price ? [price.headline, price.unit].filter(Boolean).join(" ") : ""],
    ["Quantity", d.quantity > 0 ? d.quantity.toLocaleString() : ""],
    ["Your cost", d.total_cost > 0 ? fmtAmount(d.total_cost) : ""],
    ["Supplier", d.supplier || ""],
    ["Location", d.location || ""],
    ["Category", d.category || ""],
  ] as [string, string][]).filter(([, v]) => v) : [];
  const decide = async (approve: boolean) => { setBusy(true); if (saving.current) await saving.current; await onDecide(approve); setBusy(false); };
  // R-676: a photo dropped on another takes its place; the first is the cover. Saved on the server at once.
  const move = (from: number, to: number) => {
    if (!held || from === to) return;
    const was = held.photos;
    const photos = was.slice();
    const [p] = photos.splice(from, 1);
    photos.splice(to, 0, p);
    const viewing = was[shown];
    setHeld({ ...held, photos });
    setShown(Math.max(0, photos.indexOf(viewing)));
    const save = api.lotFeedOrder(a.id, photos)
      .catch((e) => { setHeld((h) => (h ? { ...h, photos: was } : h)); setError(String(e?.message || e || "Couldn't save the order.")); })
      .finally(() => { if (saving.current === save) saving.current = null; });
    saving.current = save;
  };
  // Pointer events on the window, not HTML drag and drop, which the Windows app window keeps for files.
  const startDrag = (e: React.PointerEvent, from: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false, to = from;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      if (!moved) { moved = true; setDragging(from); }
      const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-fr-i]") as HTMLElement | null;
      if (el) { to = Number(el.dataset.frI); setOver(to); }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDragging(null); setOver(null);
      if (moved) move(from, to); else setShown(from);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  let photoNote = "";
  if (held) {
    if (held.photo_links === 0) photoNote = "This upload came without photos.";
    else if (!held.photos_ready && held.photos.length === 0) photoNote = "The photos are still being downloaded. Check again in a minute.";
    else if (held.photos.length === 0) photoNote = `None of the ${held.photo_links} photo links could be opened.`;
    else if (held.photos_failed > 0) photoNote = `${held.photos_failed} of ${held.photo_links} photo links could not be opened.`;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="bg-surface border border-line rounded-2xl w-full max-w-4xl p-5 max-h-[92vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h3 className="text-[18px] font-medium text-ink break-words">{d?.name || "New upload"}</h3>
            <div className="ui-note mt-0.5">
              Sent to your upload address {new Date(a.created_at).toLocaleString()}. Nothing is in your inventory until you add it.
              {left > 0 && ` ${left} more ${left === 1 ? "lot is" : "lots are"} waiting after this one.`}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {held?.draft && !editing && <Button onClick={() => setEditing(true)}>Edit</Button>}
            <button onClick={onClose} aria-label="Close" className="ui-ib"><X size={16} /></button>
          </div>
        </div>

        {error ? (
          <div className="text-[14px] text-ink bg-surface-2 rounded-lg p-3 mb-4">{error}</div>
        ) : !held ? (
          <div className="text-[14px] text-muted py-10 text-center">Opening the upload…</div>
        ) : (
          <div className="grid gap-5 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] mb-5">
            <div>
              {held.photos.length > 0 ? (<>
                <a href={src(held.photos[shown])} target="_blank" rel="noreferrer" title="Open full size"
                  className="block rounded-xl overflow-hidden bg-surface-2 ring-1 ring-line">
                  <img src={src(held.photos[shown])} alt={`Photo ${shown + 1} of ${held.photos.length}`} className="w-full h-[min(52vh,460px)] object-contain" />
                </a>
                {held.photos.length > 1 && (<>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {held.photos.map((p, i) => (
                      <button key={p} data-fr-i={i} aria-label={`Show photo ${i + 1}`}
                        onPointerDown={(e) => startDrag(e, i)}
                        onClick={(e) => { if (e.detail === 0) setShown(i); }}
                        className={`relative w-16 h-16 rounded-lg overflow-hidden bg-surface-2 cursor-grab touch-none select-none ${over === i && dragging !== i ? "ring-2 ring-accent" : i === shown ? "ring-1 ring-ink" : "ring-1 ring-line opacity-80 hover:opacity-100"} ${dragging === i ? "opacity-40" : ""}`}>
                        <img src={src(p)} alt="" draggable={false} className="w-full h-full object-cover pointer-events-none" />
                        {i === 0 && <span className="absolute left-1 bottom-1 text-[11px] leading-none px-1.5 py-1 rounded bg-surface text-ink ring-1 ring-line">Cover</span>}
                      </button>
                    ))}
                  </div>
                  <div className="ui-note mt-2">Drag a photo to change the order. The first one is the cover.</div>
                </>)}
              </>) : (
                <div className="rounded-xl bg-surface-2 ring-1 ring-line h-[220px] flex items-center justify-center text-center text-[14px] text-muted px-6">
                  {photoNote || "No photos."}
                </div>
              )}
              {held.photos.length > 0 && photoNote && <div className="ui-note mt-2">{photoNote}</div>}
              {!held.photos_ready && held.photo_links > 0 && (
                <button onClick={load} className="ui-btn mt-2">Check again</button>
              )}
            </div>
            {editing && form ? (
              <div className="min-w-0 space-y-3">
                <label className="block">
                  <span className="ui-label">Name</span>
                  <input className="field-input w-full" value={form.name} onChange={(e) => setF({ name: e.target.value })} autoFocus />
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="ui-label">Price</span>
                    <select className="field-input w-full" value={form.price_type} onChange={(e) => setF({ price_type: e.target.value, cost: costFor(form, e.target.value) })}>
                      <option value="per_unit">Each unit</option>
                      <option value="total">The whole load</option>
                      <option value="custom">Written price</option>
                    </select>
                  </label>
                  {form.price_type === "custom" ? (
                    <label className="block">
                      <span className="ui-label">Price as written</span>
                      <input className="field-input w-full" value={form.price_text} onChange={(e) => setF({ price_text: e.target.value })} placeholder="Make an offer" />
                    </label>
                  ) : (
                    <label className="block">
                      <span className="ui-label">{form.price_type === "per_unit" ? "Price of each unit" : "Price of the load"}</span>
                      <input className="field-input w-full" inputMode="decimal" value={form.price} onChange={(e) => setF({ price: e.target.value })} />
                    </label>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="ui-label">Quantity</span>
                    <input className="field-input w-full" inputMode="decimal" value={form.quantity} onChange={(e) => setF({ quantity: e.target.value })} />
                  </label>
                  <label className="block">
                    <span className="ui-label">{form.price_type === "per_unit" ? "Your cost of each unit" : "Your cost of the load"}</span>
                    <input className="field-input w-full" inputMode="decimal" value={form.cost} onChange={(e) => setF({ cost: e.target.value })} />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="ui-label">Supplier</span>
                    <input className="field-input w-full" value={form.supplier} onChange={(e) => setF({ supplier: e.target.value })} />
                  </label>
                  <label className="block">
                    <span className="ui-label">Location</span>
                    <input className="field-input w-full" value={form.location} onChange={(e) => setF({ location: e.target.value })} />
                  </label>
                </div>
                <label className="block">
                  <span className="ui-label">Category</span>
                  <select className="field-input w-full" value={form.category} onChange={(e) => setF({ category: e.target.value })}>
                    <option value="">No category</option>
                    {[...new Set([...(form.category ? [form.category] : []), ...cats])].map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="ui-label">Description</span>
                  <textarea className="field-input w-full" rows={4} value={form.description} onChange={(e) => setF({ description: e.target.value })} />
                </label>
                <label className="block">
                  <span className="ui-label">Notes</span>
                  <textarea className="field-input w-full" rows={2} value={form.notes} onChange={(e) => setF({ notes: e.target.value })} />
                </label>
                {formError && <div className="text-[14px] text-danger-ink">{formError}</div>}
              </div>
            ) : (
            <div className="min-w-0">
              <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[14px]">
                {facts.map(([k, v]) => (<Fragment key={k}>
                  <dt className="text-muted">{k}</dt>
                  <dd className="text-ink break-words">{v}</dd>
                </Fragment>))}
              </dl>
              {d?.description && <p className="text-[14px] text-ink mt-4 whitespace-pre-wrap break-words">{d.description}</p>}
              {d?.notes && <p className="ui-note mt-3 whitespace-pre-wrap break-words">{d.notes}</p>}
            </div>
            )}
          </div>
        )}

        {editing && form ? (
          <div className="flex gap-2 justify-end">
            <Button disabled={busy} onClick={cancelEdit}>Cancel</Button>
            <Button variant="ink" disabled={busy} onClick={saveEdit}>Save changes</Button>
          </div>
        ) : (
        <div className="flex flex-wrap gap-2 justify-end">
          {left > 0 && <Button disabled={busy} onClick={onSkip} className="mr-auto">Skip for now</Button>}
          <Button disabled={busy} onClick={() => decide(false)}>Discard</Button>
          <Button variant="ink" disabled={busy || !held} onClick={() => decide(true)}>Add to inventory</Button>
        </div>
        )}
      </div>
    </div>
  );
}

/** R-679: every lot the upload address is holding, at once. Open one to look at it, Edit to change it,
 *  Add or Discard it, or tick several and add or discard them together. */
function WaitingLots({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<{ lots: LotFeedWaiting[]; server: string } | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<{ lot: LotFeedWaiting; edit: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sureDiscard, setSureDiscard] = useState(false);
  const load = useCallback(() => api.lotFeedAll().then((r) => {
    setData(r); setError("");
    setPicked((p) => new Set([...p].filter((id) => r.lots.some((l) => l.approval_id === id))));
  }).catch((e) => setError(String(e?.message || e || "Couldn't read the waiting lots."))), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !open) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  const decide = async (ids: string[], approve: boolean) => {
    setBusy(true);
    for (const id of ids) await api.resolveApprovalRequest(id, approve).catch(() => {});
    setPicked(new Set()); setSureDiscard(false);
    onChanged();
    await load();
    setBusy(false);
  };
  const lots = data?.lots ?? [];
  const src = (rel: string) => `${(data?.server || "").replace(/\/$/, "")}/${rel}`;
  const all = lots.length > 0 && picked.size === lots.length;
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="bg-surface border border-line rounded-2xl w-full max-w-6xl p-5 max-h-[92vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h3 className="text-[18px] font-medium text-ink">
              {!data ? "New lots waiting" : lots.length ? `${lots.length} new ${lots.length === 1 ? "lot" : "lots"} waiting` : "No new lots waiting"}
            </h3>
            <div className="ui-note mt-0.5">Sent to your upload address. Nothing is in your inventory or on your website until you add it.</div>
          </div>
          <button onClick={onClose} aria-label="Close" className="ui-ib flex-shrink-0"><X size={16} /></button>
        </div>
        {picked.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <span className="text-[14px] text-ink mr-auto">{picked.size} ticked</span>
            <Button disabled={busy} onClick={() => setPicked(new Set())}>Untick</Button>
            {sureDiscard
              ? <Button variant="danger" disabled={busy} onClick={() => decide([...picked], false)}>Press again to discard {picked.size}</Button>
              : <Button disabled={busy} onClick={() => setSureDiscard(true)}>Discard {picked.size}</Button>}
            <Button variant="ink" disabled={busy} onClick={() => decide([...picked], true)}>Add {picked.size} to inventory</Button>
          </div>
        )}
        <div className="overflow-auto min-h-0 -mx-1 px-1">
          {error ? (
            <div className="text-[14px] text-ink bg-surface-2 rounded-lg p-3">{error}</div>
          ) : !data ? (
            <div className="text-[14px] text-muted py-10 text-center">Reading the waiting lots…</div>
          ) : lots.length === 0 ? (
            <div className="text-[14px] text-muted py-10 text-center">No lots are waiting. New ones from your upload address will show here.</div>
          ) : (
            <table className="w-full text-[14px]">
              <thead>
                <tr className="text-left text-muted border-b border-line">
                  <th className="py-2 pr-2 w-8 font-normal">
                    <input type="checkbox" aria-label="Tick every lot" checked={all}
                      onChange={() => { setSureDiscard(false); setPicked(all ? new Set() : new Set(lots.map((l) => l.approval_id))); }} />
                  </th>
                  <th className="py-2 pr-3 w-[68px] font-normal"><span className="sr-only">Cover</span></th>
                  <th className="py-2 pr-3 font-normal">Lot</th>
                  <th className="py-2 pr-3 font-normal">Price</th>
                  <th className="py-2 pr-3 font-normal text-right">Quantity</th>
                  <th className="py-2 pr-3 font-normal text-right">Your cost</th>
                  <th className="py-2 pr-3 font-normal">Sent</th>
                  <th className="py-2 font-normal"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {lots.map((l) => {
                  const d = l.draft;
                  const pb = d ? lotPriceBlock(d, (d.details || {}) as LotDetails) : null;
                  return (
                    <tr key={l.approval_id} className="border-b border-line align-middle hover:bg-surface-2 cursor-pointer"
                      onClick={() => setOpen({ lot: l, edit: false })}>
                      <td className="py-2 pr-2" onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" aria-label={`Tick ${d?.name || "this lot"}`} checked={picked.has(l.approval_id)}
                          onChange={() => { setSureDiscard(false); toggle(l.approval_id); }} />
                      </td>
                      <td className="py-2 pr-3">
                        <div className="w-14 h-14 rounded-lg overflow-hidden bg-surface-2 ring-1 ring-line flex items-center justify-center text-[11px] text-muted text-center">
                          {l.photos.length > 0
                            ? <img src={src(l.photos[0])} alt="" className="w-full h-full object-cover" />
                            : l.photo_links > 0 && !l.photos_ready ? "Downloading" : "No photo"}
                        </div>
                      </td>
                      <td className="py-2 pr-3 min-w-0">
                        <div className="text-ink font-medium break-words">{d?.name || "New upload"}</div>
                        <div className="text-muted text-[13px] break-words">
                          {[d?.supplier, d?.category, l.photos.length ? `${l.photos.length} ${l.photos.length === 1 ? "photo" : "photos"}` : ""].filter(Boolean).join(" · ")}
                        </div>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap text-ink">{pb ? [pb.headline, pb.unit].filter(Boolean).join(" ") : ""}</td>
                      <td className="py-2 pr-3 whitespace-nowrap text-right tabular-nums">{d && d.quantity > 0 ? d.quantity.toLocaleString() : ""}</td>
                      <td className="py-2 pr-3 whitespace-nowrap text-right tabular-nums">
                        {d && d.total_cost > 0 ? `${fmtAmount(d.total_cost)}${d.price_type === "per_unit" ? " each" : ""}` : ""}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap text-muted">{new Date(l.created_at).toLocaleDateString()}</td>
                      <td className="py-2" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-wrap gap-2 justify-end whitespace-nowrap">
                          <Button size="sm" disabled={busy} onClick={() => setOpen({ lot: l, edit: true })}>Edit</Button>
                          <Button size="sm" disabled={busy} onClick={() => decide([l.approval_id], false)}>Discard</Button>
                          <Button size="sm" variant="ink" disabled={busy} onClick={() => decide([l.approval_id], true)}>Add</Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
      {open && (
        <div onClick={(e) => e.stopPropagation()}>
          <FeedReview key={`${open.lot.approval_id}:${open.edit}`} a={{ id: open.lot.approval_id, created_at: open.lot.created_at }} left={0}
            startEditing={open.edit} onClose={() => { setOpen(null); load(); }} onSkip={() => setOpen(null)}
            onSaved={() => { load(); onChanged(); }}
            onDecide={async (approve) => { await decide([open.lot.approval_id], approve); setOpen(null); }} />
        </div>
      )}
    </div>
  );
}

/** The facts of an item, one under the other: a quiet name and its value. Empty ones are left out. */
function Facts({ rows }: { rows: [string, string | null | undefined][] }) {
  const shown = rows.filter(([, v]) => v != null && String(v).trim() !== "");
  if (shown.length === 0) return null;
  return (
    <dl className="grid grid-cols-[104px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[14px]">
      {shown.map(([k, v]) => (
        <Fragment key={k}>
          <dt className="text-muted">{k}</dt>
          <dd className="text-ink break-words whitespace-pre-wrap">{v}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

const shortDate = (d: string) =>
  /^\d{4}-\d\d-\d\d/.test(d) ? new Date(d.slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : d;

/** R-741: a bill, answered where it is shown. The bank payments that could be this bill are listed, and one press
 *  says which paid it. The bill then leaves the list by itself, as a paid bill always has. */
function BillPane({ billId, dueDay, onPaid, onOpen, children }: { billId: string; dueDay: string; onPaid: () => void; onOpen: () => void; children?: ReactNode }) {
  const [bill, setBill] = useState<BillOut | null>(null);
  const [txns, setTxns] = useState<PickTxn[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState("");
  useEffect(() => {
    let dead = false;
    setBill(null); setTxns(null); setFailed(false);
    billsApi.get(billId).then((r) => { if (!dead) setBill(r.bill); }).catch(() => { if (!dead) setFailed(true); });
    billsApi.candidates(billId).then((r) => { if (!dead) setTxns(r); }).catch(() => { if (!dead) setTxns([]); });
    return () => { dead = true; };
  }, [billId]);
  const paid = async (t: PickTxn) => {
    setBusy(t.id);
    try {
      await billsApi.link(billId, t.id);
      toast("Marked paid", "success");
      onPaid();
    } catch (e: unknown) {
      toast(typeof e === "string" ? e : (e as Error)?.message || "That did not save. Try again in a moment.", "error");
    } finally { setBusy(""); }
  };
  const open = (txns ?? []).filter((t) => !t.linked_to).slice(0, 5);
  return (
    <div>
      {failed ? (
        <div className="text-[14px] text-danger-ink">This bill could not be read. Open it on Bills.</div>
      ) : (
        <Facts rows={[
          ["Amount", bill ? (bill.amount > 0 ? fmtAmount(bill.amount) : "Varies") : ""],
          ["Due", dueDay ? shortDate(dueDay) : ""],
          ["Paid by", bill?.method ? String(bill.method).replace(/_/g, " ") : ""],
          ["Website", bill?.website || ""],
          ["Notes", bill?.notes || ""],
        ]} />
      )}
      <div className="mt-5">
        <div className="text-[14px] font-medium text-ink">Has it been paid?</div>
        {txns === null ? (
          <div className="text-[13px] text-muted mt-1">Looking in your bank…</div>
        ) : open.length === 0 ? (
          <div className="text-[13px] text-muted mt-1">No payment like it has reached your bank yet. When one does, this bill is marked paid by itself.</div>
        ) : (
          <div className="mt-1 divide-y divide-line-2">
            {open.map((t) => (
              <div key={t.id} className="py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="w-16 flex-shrink-0 text-[13px] text-ink-2 tabular-nums">{shortDate(t.posted_at)}</span>
                <span className="min-w-[160px] flex-1 basis-40 text-[14px] text-ink break-words">{t.payee || t.memo || "No description"}</span>
                <span className="flex-shrink-0 text-[14px] text-ink tabular-nums">{fmtAmount(Math.abs(t.amount))}</span>
                <Button size="sm" variant="ink" disabled={busy !== ""} onClick={() => paid(t)}>{busy === t.id ? "Saving" : "This paid it"}</Button>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-2"><button onClick={onOpen} className={BTN_LINE}>Open the bill</button>{children}</div>
    </div>
  );
}

const OPEN_WORDS: Record<NoticeTarget["to"], string> = { load: "Open the load", logistics: "Open Logistics", bill: "Open Bills", bank: "Open Financials", deal: "Open the deal", call: "Open the call", calendar: "Open Calendar" };
/** One plain sentence about a notice that is answered on another screen. */
const ABOUT: Partial<Record<InboxKind, string>> = {
  bill_found: "A payment in your bank repeats like a bill. Bills asks whether it is one.",
  bill_paid: "This bill was paid. Nothing to do.",
  carrier_due: "This carrier is waiting to be paid. The load's Pay step has the paperwork.",
  carrier_overdue: "This carrier is past due. The load's Pay step has the paperwork.",
  logistics_pay_due: "What is to pay today is listed on Bills: the pay, the carriers and the bills.",
  logistics_quote: "A quote came back on this load. Look at it and book it or pass.",
  logistics_bol: "A BOL was uploaded to this load. Nothing is owed for it.",
  bank_txn: "It is in Financials, waiting to be booked.",
  deal_complete: "This deal is complete.",
  unsubscribe: "They no longer get your emails. Nothing to do.",
  supplier_profile: "A supplier sent their details.",
  plan_due: "Scheduled on your Ecliptr Calendar. Clears automatically once marked done or moved.",
  plan_assigned: "Added to the shared Admin Calendar.",
};

type DoneTab = "todo" | "done";
/** Kinds whose request is a decision: clearing one only puts it aside here, it is never answered by clearing. */
const DECISION_KINDS = ["client_delete", "lot_feed_new", "lot_feed_repeat"];

export function ApprovalsView({ me, notices }: { me?: Me | null; notices?: NoticeState }) {
  // R-460: someone who only sees deals or the books has no customers or requests to review, only the
  // logistics and bill notices below. The admin calls are never made for them.
  const admin = isAdmin(me);
  const books = admin || can(me, "financials:view");
  const [items, setItems] = useState<ApprovalRequest[]>([]);
  const [pending, setPending] = useState<Client[]>([]);
  const [loading, setLoading] = useState(true);
  // R-477: a read that fails says so above the list; it never reads as "Nothing needs you".
  const [requestsFailed, setRequestsFailed] = useState(false);
  const [customersFailed, setCustomersFailed] = useState(false);
  const [reviewClient, setReviewClient] = useState<Client | null>(null);
  const [feedReview, setFeedReview] = useState<ApprovalRequest | null>(null);
  // R-679: the list of every waiting lot.
  const [allLots, setAllLots] = useState(false);
  // R-676: lots answered or skipped while looking through them, so the next one is a new one.
  const feedDone = useRef<Set<string>>(new Set());
  // R-727: the call requests still waiting for an answer, read from the calls themselves. null: not read, or the read
  // failed, and then their notices stand in for them.
  const [calls, setCalls] = useState<CallRequest[] | null>(null);
  // R-741: one inbox. The tab, the picked row, and the questions about the bank feed that Financials also lists.
  const [tab, setTab] = useState<DoneTab>("todo");
  const [sel, setSel] = useState<string | null>(null);
  const myId = me?.id ?? "";
  const aside = useAside(myId);
  const [bankTick, setBankTick] = useState(0);
  const bank = useNeedsYou(bankTick);
  const [billAmounts, setBillAmounts] = useState<Record<string, number>>({});

  // Done: what left the list, read when the tab is opened.
  const [done, setDone] = useState<DoneRow[] | null>(null);
  const [doneFailed, setDoneFailed] = useState(false);
  const [resolvedList, setResolvedList] = useState<Client[] | null>(null);

  // The server's notices (bills, logistics, supplier leads) arrive through `notices`, read once by the app's
  // hook; only the pending customers and the approval requests are read here.
  const load = useCallback(() => {
    setBankTick((t) => t + 1);
    if (books) billsApi.list().then((r) => setBillAmounts(Object.fromEntries(r.bills.map((b) => [b.id, b.amount])))).catch(() => {});
    return !admin ? Promise.resolve().then(() => setLoading(false)) :
      Promise.all([
        api.listApprovalRequests().then((r) => { setItems(r); setRequestsFailed(false); }).catch(() => setRequestsFailed(true)),
        api.getPendingApprovals().then((r) => { setPending(r); setCustomersFailed(false); }).catch(() => setCustomersFailed(true)),
        api.listCallRequests(false).then((r) => setCalls(isUnavailable(r) ? null : r.filter((c) => c.status === "pending"))).catch(() => setCalls(null)),
      ]).finally(() => setLoading(false));
  }, [admin, books]);
  // R-477: read again when something is settled anywhere (this screen, another, another device), and once
  // a minute like the notices do.
  useEffect(() => {
    load();
    const un: (() => void)[] = [];
    let dead = false;
    listen("netsync-applied", () => load()).then((u) => { if (dead) u(); else un.push(u); }).catch(() => {});
    window.addEventListener("approvals-changed", load);
    const t = window.setInterval(load, 60_000);
    return () => { dead = true; un.forEach((u) => u()); window.removeEventListener("approvals-changed", load); window.clearInterval(t); };
  }, [load]);

  const today = localDay();
  const teamTasks = useTeamTasks();
  const loadDone = useCallback(() => {
    api.listLeadNotifications(undefined, "acknowledged", 150).then((r) => {
      if (isUnavailable(r)) { setDoneFailed(true); setDone([]); return; }
      setDoneFailed(false); setDone(doneRows(r, today));
    }).catch(() => { setDoneFailed(true); setDone([]); });
    if (admin) api.listResolvedApprovalRequests().then((r) => setResolvedList(isUnavailable(r) ? [] : r)).catch(() => setResolvedList([]));
  }, [admin, today]);
  useEffect(() => { if (tab === "done") loadDone(); }, [tab, loadDone]);

  const changed = () => window.dispatchEvent(new CustomEvent("approvals-changed"));
  // R-676: every lot the upload address is holding, oldest first, and the next one not yet looked at.
  const lotsWaiting = useMemo(() => items.filter((x) => x.kind === "lot_feed_new")
    .sort((x, y) => String(x.created_at).localeCompare(String(y.created_at))), [items]);
  const lotsLeft = (after: string) => lotsWaiting.filter((x) => x.id !== after && !feedDone.current.has(x.id));
  const nextLot = (after: string) => { feedDone.current.add(after); setFeedReview(lotsLeft(after)[0] ?? null); };
  // R-727: an answer that did not reach the server says so; the row is still there to try again.
  const notSaved = () => toast("That did not save. Try again in a moment.", "error");
  const quick = async (id: string, approve: boolean) => {
    await api.resolveApprovalRequest(id, approve).catch(notSaved);
    changed();
  };
  // R-727: Not needed (and Clear, on a row that is only news) waits six seconds before it is sent, with Undo on the
  // row. Leaving the screen sends what is waiting at once. An unsubscribe is already applied; clearing it only closes
  // the request.
  const [leaving, setLeaving] = useState<Record<string, true>>({});
  const waitingClear = useRef<Map<string, { timer: number; send: () => void }>>(new Map());
  const stopLeaving = (key: string) => setLeaving((l) => { const rest = { ...l }; delete rest[key]; return rest; });
  const sendClear = (key: string) => {
    const w = waitingClear.current.get(key);
    if (!w) return;
    window.clearTimeout(w.timer);
    waitingClear.current.delete(key);
    w.send();
  };
  const startClear = (r: Item) => {
    const send = async () => {
      try {
        if (r.n) {
          if (isUnavailable(await api.ackLeadNotification(r.n.id))) throw new Error("unavailable");
          notices?.drop(r.n.id);
        } else if (r.a && !DECISION_KINDS.includes(r.a.kind)) {
          await api.resolveApprovalRequest(r.a.id, true);
          setItems((l) => l.filter((x) => x.id !== r.a!.id));
        } else {
          // R-749: a row that still asks for a decision is put aside on this computer. Nothing is answered.
          const w = wordsOf(r, today);
          putAside(myId, r.key, { n: r.count ?? 1, title: w.title, line: w.line, at: new Date().toISOString() });
        }
      } catch { notSaved(); }
      stopLeaving(r.key);
      changed();
    };
    waitingClear.current.set(r.key, { timer: window.setTimeout(() => sendClear(r.key), 6000), send });
    setLeaving((l) => ({ ...l, [r.key]: true }));
  };
  const undoClear = (key: string) => {
    const w = waitingClear.current.get(key);
    if (w) window.clearTimeout(w.timer);
    waitingClear.current.delete(key);
    stopLeaving(key);
  };
  useEffect(() => {
    const waiting = waitingClear.current;
    return () => { for (const key of [...waiting.keys()]) sendClear(key); };
  }, []);
  // R-727: Open goes to what the row is about and leaves the row where it is.
  const openNotice = (n: LeadNotification) => {
    const t = noticeTarget(n);
    if (t) openTarget(t);
  };
  // R-727: a call request is answered where it is shown.
  const acceptCall = async (id: string, scheduledAt: string, sendEmail: boolean) => {
    if (isUnavailable(await api.confirmCallRequest(id, scheduledAt, sendEmail))) toast("The call was not booked. Try again in a moment.", "error");
    else toast("Call booked");
    changed();
  };
  const declineCall = async (id: string) => {
    if (isUnavailable(await api.cancelCallRequest(id))) toast("The call was not declined. Try again in a moment.", "error");
    else toast("Call declined");
    changed();
  };
  const urgentCall = async (c: CallRequest) => {
    if (isUnavailable(await api.markCallUrgent(c.id, !c.urgent))) notSaved();
    changed();
  };
  const taskDone = async (t: TeamTask) => {
    try { await teamApi.moveTask(t.id, "done"); } catch { notSaved(); return; }
    toast("Marked done", "success");
    refreshTeamUnread();
  };
  const putBack = async (d: DoneRow) => {
    let ok = true;
    try { ok = !isUnavailable(await api.unackLeadNotification(d.id)); } catch { ok = false; }
    if (!ok) { toast("That was not put back. Try again in a moment.", "error"); return; }
    setDone((l) => (l ?? []).filter((x) => x.id !== d.id));
    toast("Back on your list");
    notices?.refresh();
    changed();
  };

  // Stale storefront listings (renew or mark sold) are one row that opens the Renewals screen (R-466).
  const staleListings = requestsFailed ? [] : items.filter((a) => a.kind === "listing_stale");

  const noticesFailed = !!notices?.failed;
  // R-741: every source becomes the same kind of row. To do holds what asks something of you, News what only tells
  // you something.
  const { todo, news, failedGroups } = useMemo(() => {
    const rows: Item[] = [];
    // A waiting call is listed from the call, so its notice is left out whenever the calls could be read.
    const callsKnown = admin && calls !== null;
    if (notices && !notices.failed) {
      for (const n of [...notices.team, ...notices.leads]) {
        if (callsKnown && (n.kind === "call_request" || n.kind === "call_urgent")) continue;
        const r = noticeRow(n);
        if (!r) continue;
        const t = noticeTarget(n);
        const amount = t?.to === "bill" && t.id ? billAmounts[t.id] : undefined;
        rows.push({ ...r, n, amount });
      }
    }
    if (callsKnown) for (const c of calls!) rows.push({ ...callRow(c), call: c });
    if (!customersFailed) for (const c of pending) rows.push({ ...customerRow(c), c });
    if (!requestsFailed) {
      for (const a of items) {
        if (a.kind === "lot_feed_new" && lotsWaiting.length > 1) continue;
        const r = requestRow(a);
        if (r) rows.push({ ...r, a });
      }
      // Several waiting lots are one row; each still counts.
      if (lotsWaiting.length > 1) {
        rows.push({
          key: "lots", group: "requests", kind: "lots", label: "New lots", urgency: "needs", dueDay: "",
          subject: `${lotsWaiting.length} new lots`, createdAt: lotsWaiting[lotsWaiting.length - 1].created_at || "", count: lotsWaiting.length,
        });
      }
      if (staleListings.length > 0) {
        rows.push({ key: "renewals", group: "requests", kind: "renewals", label: "Listings to renew", urgency: "needs", dueDay: "", subject: renewalLine(staleListings.length), createdAt: "" });
      }
    }
    // R-744: a task a teammate sent stays here until it is marked done.
    for (const t of teamTasks) rows.push({ ...taskRow(t, today), task: t });
    if (books) {
      for (const need of bank.items) {
        const first = need.lines[0];
        rows.push({
          key: `bank:${need.key}`, group: "bank", kind: "bank_question", label: need.question, urgency: "needs", dueDay: "",
          subject: first?.description || "", createdAt: first?.date || "", amount: first?.amount, need,
        });
      }
    }
    const failedGroups: NoticeGroup[] = [
      ...(noticesFailed ? (["bills", "logistics", "leads", ...(callsKnown ? [] : (["calls"] as const))] as const).filter((g) => canSeeGroup(g, me)) : []),
      ...(customersFailed ? (["customers"] as const) : []),
      ...(requestsFailed ? (["requests"] as const) : []),
    ];
    return { todo: rowsOn(rows, "todo", today), news: rowsOn(rows, "news", today), failedGroups };
  }, [notices, noticesFailed, pending, items, calls, admin, books, customersFailed, requestsFailed, me, today, bank.items, billAmounts, lotsWaiting, staleListings.length, teamTasks]);
  const retry = (g: NoticeGroup) => { if (g === "customers" || g === "requests") load(); else notices?.refresh(); };
  const ready = !loading && (!notices || notices.loaded);

  // R-749: one list in three groups. What was put aside here is left out, and forgotten once its thing is settled.
  const allKeys = useMemo(() => new Set([...todo, ...news].map((r) => r.key)), [todo, news]);
  useEffect(() => { if (ready && failedGroups.length === 0 && myId) keepLiveAside(myId, allKeys); }, [ready, failedGroups.length, myId, allKeys]);
  const todoShown = todo.filter((r) => !aside[r.key]);
  const newsShown = news.filter((r) => !aside[r.key]);
  const late = todoShown.filter((r) => r.urgency === "overdue");
  const waiting = todoShown.filter((r) => r.urgency !== "overdue");
  // R-749: Clear is on the row itself, so the opened part of a row no longer carries its own.
  const clearButton = (_r: Item): ReactNode => null;

  // The right-hand side: what the picked row is, and its own action, so it is finished here.
  const body = (r: Item) => {
    if (leaving[r.key]) {
      return (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[14px] text-muted">{tabOf(r, today) === "news" ? "Cleared." : "Marked not needed."} It leaves the list in a few seconds.</span>
          <button onClick={() => undoClear(r.key)} className={BTN_LINE}>Undo</button>
        </div>
      );
    }
    if (r.task) {
      const t = r.task;
      const words = (t.words || "").trim();
      return (<>
        {words && <p className="text-[14px] text-ink whitespace-pre-wrap break-words">{words}</p>}
        <p className={`text-[14px] text-ink-2 ${words ? "mt-2" : ""}`}>The task is in your conversation{t.from_name ? ` with ${t.from_name}` : ""}. Its button there starts the work, and it stays on this list until it is marked done.</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <button onClick={() => openConversationWith(t.from_id)} className={BTN_SOLID}>Open the conversation</button>
          <button onClick={() => taskDone(t)} className={BTN_LINE}>Mark done</button>
        </div>
      </>);
    }
    if (r.call) {
      const c = r.call;
      return (<>
        <Facts rows={[["Phone", c.phone], ["Email", c.email], ["Company", c.company], ["Best time", c.best_time], ["Asked", c.questions]]} />
        <div className="mt-5"><PendingCallRow bare actionsOnly call={c} highlight={false} onAccept={acceptCall} onDecline={declineCall} onUrgent={urgentCall} /></div>
      </>);
    }
    if (r.c) {
      const c = r.c;
      const address = [c.street_address, c.city, c.state, c.zip_code].filter(Boolean).join(", ");
      return (<>
        <Facts rows={[["Email", c.email], ["Phone", c.phone], ["Company", c.company], ["Address", address], ["Came from", sourceLabel(c.metadata)]]} />
        <div className="mt-5 flex flex-wrap gap-2">
          <button onClick={() => setReviewClient(c)} className={BTN_SOLID}>Review and approve</button>
        </div>
      </>);
    }
    if (r.need) {
      const one = {
        ...bank,
        pairs: bank.pairs.filter((p) => `p:${p.keep.id}:${p.extra.id}` === r.need!.key),
        retracted: bank.retracted.filter((x) => `r:${x.id}` === r.need!.key),
        declined: bank.declined.filter((x) => `d:${x.id}` === r.need!.key),
        items: [r.need],
      };
      return <NeedsYou bare inline data={one} onChanged={changed} />;
    }
    if (r.kind === "lots") {
      return (<>
        <p className="text-[14px] text-ink">Nothing is in your inventory or on your website until you add it.</p>
        <div className="mt-3 divide-y divide-line-2">
          {lotsWaiting.slice(0, 6).map((a) => (
            <div key={a.id} className="py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="min-w-[160px] flex-1 basis-40 text-[14px] text-ink break-words">{requestRow(a)?.subject || "New upload"}</span>
              <button onClick={() => { feedDone.current = new Set(); setFeedReview(a); }} className={BTN_LINE}>Review</button>
            </div>
          ))}
        </div>
        {lotsWaiting.length > 6 && <div className="text-[13px] text-muted mt-2">And {lotsWaiting.length - 6} more.</div>}
        <div className="mt-5 flex flex-wrap gap-2">
          <button onClick={() => setAllLots(true)} className={BTN_SOLID}>See all {lotsWaiting.length}</button>
          <button onClick={() => { feedDone.current = new Set(); setFeedReview(lotsWaiting[0]); }} className={BTN_LINE}>Look through them one by one</button>
        </div>
      </>);
    }
    if (r.kind === "renewals") {
      return (<>
        <p className="text-[14px] text-ink">These listings have been on your storefront past their time. Renew each one or mark it sold.</p>
        <div className="mt-5"><button onClick={() => window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "renewals" }))} className={BTN_SOLID}>Open Renewals</button></div>
      </>);
    }
    if (r.a?.kind === "client_delete") {
      return (<>
        <p className="text-[14px] text-ink">
          {r.a.requested_by_name ? `${r.a.requested_by_name} asked to delete this customer. ` : ""}Approving deletes {r.subject || "them"} for good.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <button onClick={() => quick(r.a!.id, true)} className={BTN_SOLID}>Approve deletion</button>
          <button onClick={() => quick(r.a!.id, false)} className={BTN_LINE}>Reject</button>
        </div>
      </>);
    }
    // R-675: a new lot from the upload address is looked at before it is added.
    if (r.a?.kind === "lot_feed_new") {
      return (<>
        <p className="text-[14px] text-ink">Nothing is in your inventory or on your website until you add it.</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <button onClick={() => setFeedReview(r.a!)} className={BTN_SOLID}>Review</button>
          <button onClick={() => quick(r.a!.id, false)} className={BTN_LINE}>Discard</button>
        </div>
      </>);
    }
    // R-559: the server renews the lot with its new price once the answer reaches it.
    if (r.a?.kind === "lot_feed_repeat") {
      return (<>
        <p className="text-[14px] text-ink">This lot is already listed. Reset its time and keep the new price, or remove the copy that just came in.</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <button onClick={() => quick(r.a!.id, true)} className={BTN_SOLID}>Reset time</button>
          <button onClick={() => quick(r.a!.id, false)} className={BTN_LINE}>Remove duplicate</button>
        </div>
      </>);
    }
    if (r.a) return (<><p className="text-[14px] text-ink">{ABOUT[r.kind] ?? r.a.summary}</p><div className="mt-5 flex">{clearButton(r)}</div></>);
    const n = r.n!;
    const target = noticeTarget(n);
    const canOpen = canOpenTarget(target, me);
    if ((r.kind === "bill_due" || r.kind === "bill_overdue") && target?.to === "bill" && target.id && canOpen) {
      return (<>
        <BillPane billId={target.id} dueDay={r.dueDay} onPaid={() => { notices?.refresh(); changed(); }} onOpen={() => openNotice(n)}>{clearButton(r)}</BillPane>
      </>);
    }
    if (r.group === "leads") {
      return (<>
        <LeadDetails n={n} />
        <div className="mt-2 flex">{clearButton(r)}</div>
      </>);
    }
    const about = ABOUT[r.kind] ?? "";
    const extra = n.body && n.body.trim() !== r.subject.trim() ? n.body.trim() : "";
    return (<>
      {extra && <p className="text-[14px] text-ink break-words">{extra}</p>}
      {about && <p className={`text-[14px] text-ink-2 ${extra ? "mt-2" : ""}`}>{about}</p>}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {r.kind !== "bill_paid" && target && canOpen && <button onClick={() => openNotice(n)} className={BTN_SOLID}>{OPEN_WORDS[target.to]}</button>}
        {clearButton(r)}
      </div>
    </>);
  };

  const runTask = async (t: TeamTask) => {
    const hand = taskHand(t, me);
    if (typeof hand === "string" && hand) { toast(hand, "error"); return; }
    if (t.status === "not_started") { try { await teamApi.moveTask(t.id, "started"); refreshTeamUnread(); } catch { /* the screen still opens */ } }
    startTask(t, me);
  };
  const [mutedBanner, setMutedBanner] = useState<NoticeSwitch | null>(null);
  const muteBannerTimer = useRef<number | null>(null);
  const muteCategory = async (sw: NoticeSwitch) => {
    try {
      await pushApi.set({ [sw]: false });
      noticePrefsChanged();
      if (notices) {
        for (const n of [...notices.team, ...notices.leads]) {
          if (switchOf(n.kind) === sw) notices.drop(n.id);
        }
        notices.refresh();
      }
      setMutedBanner(sw);
      if (muteBannerTimer.current) window.clearTimeout(muteBannerTimer.current);
      muteBannerTimer.current = window.setTimeout(() => setMutedBanner(null), 10_000);
      toast(`Turned off ${NOTICE_SWITCH_LABEL[sw]} notifications`);
    } catch {
      notSaved();
    }
  };
  const unmuteCategory = async (sw: NoticeSwitch) => {
    try {
      await pushApi.set({ [sw]: true });
      noticePrefsChanged();
      setMutedBanner(null);
      notices?.refresh();
      toast(`${NOTICE_SWITCH_LABEL[sw]} notifications turned back on`);
    } catch {
      notSaved();
    }
  };

  // The one thing a row's button does. With `run` it does it at once; without, the row opens in place with its controls.
  const actOf = (r: Item): { words: string; run?: () => void } | null => {
    if (r.task) {
      const t = r.task, d = taskDef(t.kind);
      if (t.kind === "other") return { words: "Open the conversation", run: () => openConversationWith(t.from_id) };
      return { words: t.status === "not_started" ? d.start : d.open, run: () => { runTask(t); } };
    }
    if (r.call) return { words: "Book the call" };
    if (r.c) return { words: "Review", run: () => setReviewClient(r.c!) };
    if (r.need) return { words: "Answer" };
    if (r.kind === "lots") return { words: "Review" };
    if (r.kind === "renewals") return { words: "Open Renewals", run: () => window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "renewals" })) };
    if (r.a?.kind === "lot_feed_new") return { words: "Review", run: () => setFeedReview(r.a!) };
    if (r.a?.kind === "client_delete" || r.a?.kind === "lot_feed_repeat") return { words: "Decide" };
    if (r.a || !r.n) return null;
    const n = r.n, target = noticeTarget(n), canOpen = canOpenTarget(target, me);
    if ((r.kind === "bill_due" || r.kind === "bill_overdue") && target?.to === "bill" && target.id && canOpen) return { words: "Mark paid" };
    if (r.group === "leads") return { words: "See details" };
    if (r.kind !== "bill_paid" && target && canOpen) {
      let words = OPEN_WORDS[target.to];
      if (r.kind === "bank_txn" && n.payload_json) {
        try { if (JSON.parse(n.payload_json).smart_match) words = "Open ledger"; } catch { /* ignore */ }
      }
      return { words, run: () => openNotice(n) };
    }
    return null;
  };

  const row = (r: Item) => {
    const w = wordsOf(r, today);
    const a = actOf(r);
    const open = sel === r.key;
    const gone = !!leaving[r.key];
    const sw = r.n ? switchOf(r.kind) : null;
    return (
      <div key={r.key} className="border-t border-line-2">
        <div className="py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="min-w-[200px] flex-1 basis-40">
            <div className={`text-[14px] font-medium break-words ${gone ? "text-muted" : "text-ink"}`}>{w.title}</div>
            <div className={`text-[13px] break-words ${w.hot && !gone ? "text-danger-ink" : "text-muted"}`}>{gone ? "Cleared. It leaves the list in a few seconds." : w.line}</div>
          </div>
          {w.meta && !gone && <span className={`flex-shrink-0 text-[14px] tabular-nums ${r.amount ? "text-ink font-medium" : "text-muted"}`}>{w.meta}</span>}
          {gone ? (
            <button onClick={() => undoClear(r.key)} className={`${BTN_LINE} flex-shrink-0`}>Undo</button>
          ) : (<>
            {a && (
              <button onClick={a.run ?? (() => setSel(open ? null : r.key))} aria-expanded={a.run ? undefined : open} className={`ui-btn ui-btn-dark flex-shrink-0`}>
                {!a.run && open ? "Close" : a.words}
              </button>
            )}
            {sw && (
              <button
                onClick={() => muteCategory(sw)}
                title={`Stop receiving ${NOTICE_SWITCH_LABEL[sw]} notifications. You can turn them back on in Settings.`}
                className={`${BTN_LINE} flex-shrink-0 inline-flex items-center gap-1.5`}
              >
                <BellOff size={13} />
                Don't receive
              </button>
            )}
            <button onClick={() => { if (open) setSel(null); startClear(r); }} title="Clear it off this list. You can undo it for a few seconds." className={`${BTN_LINE} flex-shrink-0`}>Clear</button>
          </>)}
        </div>
        {open && !gone && a && !a.run && <div className="pb-6 max-w-3xl">{body(r)}</div>}
      </div>
    );
  };
  const group = (name: string, rows: Item[], empty: string, clearAll = false) => (
    <section className="mt-7 first:mt-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-2">
        <h3 className="text-[15px] font-medium text-ink m-0 flex-1 basis-40">{name} <span className="text-muted font-normal">{countOf(rows)}</span></h3>
        {clearAll && rows.filter((r) => !leaving[r.key]).length > 1 && (
          <button onClick={() => rows.forEach((r) => { if (!leaving[r.key]) startClear(r); })} className="ui-link muted">Clear all {rows.length}</button>
        )}
      </div>
      {rows.length === 0 ? <div className="border-t border-line-2 py-3 text-[14px] text-muted">{empty}</div> : rows.map(row)}
    </section>
  );
  const asideKeys = Object.keys(aside).sort((x, y) => aside[y].at.localeCompare(aside[x].at));

  const opt = (t: DoneTab, words: string) => (
    <button onClick={() => { setTab(t); setSel(null); }} className={`ui-opt ${tab === t ? "on" : ""}`}>{words}</button>
  );
  const todoCount = countOf(todoShown);

  return (
    <div className="max-w-4xl">
      <PageActions>
        {opt("todo", todoCount > 0 ? `To do ${todoCount}` : "To do")}
        {opt("done", "Cleared")}
      </PageActions>

      {tab === "done" ? (
        <div className="max-w-3xl">
          <p className="text-[14px] text-muted mb-4">What left your list, newest first. Something you cleared can go back.</p>
          {asideKeys.length > 0 && (
            <div className="divide-y divide-line-2 mb-2">
              {asideKeys.map((k) => (
                <div key={k} className="px-1 py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="min-w-[200px] flex-1 basis-40">
                    <div className="text-[14px] font-medium text-ink break-words">{aside[k].title}</div>
                    <div className="text-[13px] text-muted break-words">{[aside[k].line, "Cleared by you, still waiting", aside[k].at ? shortDate(localDay(new Date(aside[k].at))) : ""].filter(Boolean).join(" · ")}</div>
                  </div>
                  <button onClick={() => { putBackAside(myId, k); toast("Back on your list"); }} className={`${BTN_LINE} flex-shrink-0`}>Put back</button>
                </div>
              ))}
            </div>
          )}
          {doneFailed && <div className="text-[14px] text-danger-ink mb-3">The history could not be read. <button onClick={loadDone} className="underline underline-offset-2">Try again</button></div>}
          {done === null ? (
            <div className="py-14 text-center text-[14px] text-muted">Loading…</div>
          ) : done.length === 0 && (resolvedList ?? []).length === 0 && asideKeys.length === 0 ? (
            <div className="py-14 flex flex-col items-center">
              <Inbox size={18} className="text-faint mb-3" />
              <div className="text-[14px] text-muted">Nothing cleared yet</div>
            </div>
          ) : (
            <div className="divide-y divide-line-2">
              {done.map((d) => (
                <div key={d.id} className="px-1 py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="min-w-[200px] flex-1 basis-40">
                    <div className="text-[14px] font-medium text-ink break-words">{d.title}</div>
                    <div className="text-[13px] text-muted break-words">{[d.line, d.how, d.at ? shortDate(localDay(new Date(d.at))) : ""].filter(Boolean).join(" · ")}</div>
                  </div>
                  {d.canPutBack && <button onClick={() => putBack(d)} className={`${BTN_LINE} flex-shrink-0`}>Put back</button>}
                </div>
              ))}
              {(resolvedList ?? []).map((c) => {
                const approved = c.approval_status === "approved";
                return (
                  <div key={`c:${c.id}`} className="px-1 py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-[200px] flex-1 basis-40">
                      <div className="text-[14px] font-medium text-ink break-words">{c.name}</div>
                      <div className="text-[13px] text-muted break-words">{["Customer", c.email, c.company].filter(Boolean).join(" · ")}</div>
                    </div>
                    <StatusPill tone={approved ? "success" : "danger"}>{approved ? "Approved" : "Rejected"}</StatusPill>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : !ready ? null : (
        <div>
          {mutedBanner && (
            <div className="mb-4 py-2.5 px-3 rounded-lg border border-line-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <span className="min-w-0 flex-1 basis-40 text-[13px] text-muted">
                You won't receive {NOTICE_SWITCH_LABEL[mutedBanner].toLowerCase()} notifications anymore. You can turn them back on in Settings.
              </span>
              <button onClick={() => unmuteCategory(mutedBanner)} className={`${BTN_LINE} flex-shrink-0`}>Undo</button>
            </div>
          )}
          {/* A read that failed says so above the list, so a short list is never taken for a clear one. */}
          {failedGroups.map((g) => (
            <div key={g} className="py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <span className="min-w-0 flex-1 basis-40 text-[14px] text-danger-ink">Could not load {GROUP_LABEL[g].toLowerCase()}, so this list may be missing some.</span>
              <button onClick={() => retry(g)} className={BTN_LINE}>Try again</button>
            </div>
          ))}
          {late.length > 0 && group(late.every((r) => !!r.dueDay) ? "Late" : "Urgent", late, "")}
          {group("To do", waiting, late.length > 0 ? "Nothing else is waiting on you." : "Nothing is waiting on you.")}
          {group("News", newsShown, "No news.", true)}
        </div>
      )}

      {reviewClient && (
        <PendingReviewModal client={reviewClient}
          onClose={() => setReviewClient(null)}
          onResolved={() => { setReviewClient(null); changed(); }} />
      )}
      {allLots && <WaitingLots onClose={() => setAllLots(false)} onChanged={changed} />}
      {feedReview && (
        <FeedReview key={feedReview.id} a={feedReview} left={lotsLeft(feedReview.id).length} onClose={() => setFeedReview(null)}
          onDecide={async (approve) => { await quick(feedReview.id, approve); nextLot(feedReview.id); }}
          onSkip={() => nextLot(feedReview.id)} />
      )}
    </div>
  );
}
