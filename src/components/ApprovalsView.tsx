import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, isUnavailable, type ApprovalRequest, type CallRequest, type Client, type LeadNotification, type LotDetails, type LotFeedHeld, type LotFeedWaiting, type Me } from "../lib/api";
import { lotPriceBlock } from "../lib/price";
import { fmtAmount } from "../lib/format";
import PendingReviewModal from "./PendingReviewModal";
import { Inbox, X, Store, Reply } from "lucide-react";
import StatusPill from "./StatusPill";
import { openLoadInLogistics } from "./LogisticsPayCarriers";
import { LEAD_OPEN_KEY } from "./SupplierLeadsInbox";
import {
  BILL_OPEN_KEY, CALL_OPEN_KEY, GROUP_LABEL, SECTION_LABEL, SECTION_ORDER, callRow, canOpenTarget, canSeeGroup, compareRows, customerRow, moneyTone, noticeRow, noticeTarget, requestRow, sectionOf, whenWearsUrgency, whenWords,
  type NoticeGroup, type NoticeRow, type NoticeTarget, type Urgency,
} from "../lib/notices";
import type { NoticeState } from "../lib/useNotices";
import { isAdmin } from "../lib/permissions";
import { localDay } from "../lib/format";
import { renewalLine } from "../lib/renewals";
import { Button, PageActions } from "./ui";
import { PendingCallRow } from "./BookedCallsModal";
import { toast } from "./Toast";

const kindLabel = (k: string) => (k === "client_delete" ? "Delete client" : k);

function sourceLabel(m: Record<string, any> | null | undefined): string {
  const s = String(m?.source || "");
  if (s === "shopify") return "Shopify";
  if (s === "intake") return "Web form";
  if (s === "form") return "Ecliptr form";
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

function ApprovalDetail({ a, onClose, onResolved }: { a: ApprovalRequest; onClose: () => void; onResolved: () => void }) {
  const [client, setClient] = useState<Client | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!a.entity_id) return;
    api.getClient(a.entity_id).then((c) => setClient(c)).catch(() => {});
  }, [a.entity_id]);

  const decide = async (approve: boolean) => {
    setBusy(true);
    await api.resolveApprovalRequest(a.id, approve).catch(() => {});
    setBusy(false); onResolved();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="bg-surface border border-line rounded-2xl w-full max-w-md p-5 max-h-[88vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-[16px] font-medium text-ink">{kindLabel(a.kind)}</h3>
          <button onClick={onClose} aria-label="Close" className="ui-ib"><X size={16} /></button>
        </div>
        <div className="ui-note mb-4">
          {a.requested_by_name ? `Requested by ${a.requested_by_name}, ` : ""}{new Date(a.created_at).toLocaleString()}
        </div>
        <div className="text-[14px] text-ink mb-4 bg-surface-2 rounded-lg p-3">
          Approving will <b>permanently delete</b> {client?.name || a.summary}.
        </div>
        <div className="flex gap-2">
          <Button variant="ink" className="flex-1" disabled={busy} onClick={() => decide(true)}>Approve deletion</Button>
          <Button disabled={busy} onClick={() => decide(false)}>Reject</Button>
        </div>
      </div>
    </div>
  );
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

// R-477: one row shape for everything on this screen. Its urgency shows in the colour of the label
// (red overdue, amber needs you, grey for your information). A coloured dot ahead of a label is a
// standing veto in the design rules, so the colour rides the words instead.
const URGENCY_TEXT: Record<Urgency, string> = { overdue: "text-danger-ink", needs: "text-warning-ink", info: "text-muted" };
// R-571: a money row's label is green for money in and plain ink for a charge; an urgent row sits on its colour's ground.
const labelText = (r: NoticeRow): string => {
  const m = moneyTone(r);
  return m === "in" ? "text-success-ink" : m === "out" ? "text-ink" : URGENCY_TEXT[r.urgency];
};
const BTN_SOLID = "ui-btn ui-btn-ink";
const BTN_LINE = "ui-btn";
// The buttons keep one width inside a group, so the "when" column lines up whichever buttons a row has.
// One width for every group (the widest, Approve and Reject), so the when column is one straight line down the screen.
const BUTTONS_W: Record<NoticeGroup, string> = { bills: "w-[190px]", logistics: "w-[190px]", bank: "w-[190px]", leads: "w-[190px]", customers: "w-[190px]", requests: "w-[190px]", calls: "w-[190px]" };

/** A row plus whatever it was made from, so its buttons know what to act on. */
type Item = NoticeRow & { n?: LeadNotification; c?: Client; a?: ApprovalRequest; call?: CallRequest };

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

export function ApprovalsView({ me, notices }: { me?: Me | null; notices?: NoticeState }) {
  // R-460: someone who only sees deals or the books has no customers or requests to review, only the
  // logistics and bill notices below. The admin calls are never made for them.
  const admin = isAdmin(me);
  const [items, setItems] = useState<ApprovalRequest[]>([]);
  const [pending, setPending] = useState<Client[]>([]);
  const [loading, setLoading] = useState(true);
  // R-477: a read that fails says so in its own group; it never reads as "Nothing waiting on you".
  const [requestsFailed, setRequestsFailed] = useState(false);
  const [customersFailed, setCustomersFailed] = useState(false);
  const [selected, setSelected] = useState<ApprovalRequest | null>(null);
  const [reviewClient, setReviewClient] = useState<Client | null>(null);
  const [feedReview, setFeedReview] = useState<ApprovalRequest | null>(null);
  // R-679: the list of every waiting lot.
  const [allLots, setAllLots] = useState(false);
  // R-676: lots answered or skipped while looking through them, so the next one is a new one.
  const feedDone = useRef<Set<string>>(new Set());
  const [opened, setOpened] = useState<string | null>(null);
  // R-727: the call requests still waiting for an answer, read from the calls themselves. null: not read, or the read
  // failed, and then their notices stand in for them.
  const [calls, setCalls] = useState<CallRequest[] | null>(null);

  // Archive toggle — swaps the whole page to resolved (approved/rejected)
  // requests, read-only. Server-backed (Pass 2); loaded once, on first switch.
  const [archived, setArchived] = useState(false);
  const [resolvedList, setResolvedList] = useState<Client[] | null>(null);
  const [resolvedUnavailable, setResolvedUnavailable] = useState(false);
  const [loadingResolved, setLoadingResolved] = useState(false);

  // The server's notices (bills, logistics, supplier leads) arrive through `notices`, read once by the app's
  // hook; only the pending customers and the approval requests are read here.
  const load = useCallback(() =>
    !admin ? Promise.resolve().then(() => setLoading(false)) :
    Promise.all([
      api.listApprovalRequests().then((r) => { setItems(r); setRequestsFailed(false); }).catch(() => setRequestsFailed(true)),
      api.getPendingApprovals().then((r) => { setPending(r); setCustomersFailed(false); }).catch(() => setCustomersFailed(true)),
      api.listCallRequests(false).then((r) => setCalls(isUnavailable(r) ? null : r.filter((c) => c.status === "pending"))).catch(() => setCalls(null)),
    ]).finally(() => setLoading(false)), [admin]);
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

  useEffect(() => {
    if (!archived || resolvedList !== null) return;
    setLoadingResolved(true);
    api.listResolvedApprovalRequests().then((r) => {
      if (isUnavailable(r)) { setResolvedUnavailable(true); setResolvedList([]); }
      else setResolvedList(r);
    }).finally(() => setLoadingResolved(false));
  }, [archived, resolvedList]);

  const changed = () => window.dispatchEvent(new CustomEvent("approvals-changed"));
  // R-676: every lot the upload address is holding, oldest first, and the next one not yet looked at.
  const lotsWaiting = useMemo(() => items.filter((x) => x.kind === "lot_feed_new")
    .sort((x, y) => String(x.created_at).localeCompare(String(y.created_at))), [items]);
  const lotsLeft = (after: string) => lotsWaiting.filter((x) => x.id !== after && !feedDone.current.has(x.id));
  const nextLot = (after: string) => { feedDone.current.add(after); setFeedReview(lotsLeft(after)[0] ?? null); };
  const resolved = () => { setSelected(null); changed(); };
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
        } else if (r.a) {
          await api.resolveApprovalRequest(r.a.id, true);
          setItems((l) => l.filter((x) => x.id !== r.a!.id));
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
  // R-727: Open goes to what the row is about and leaves the row where it is. It used to clear the row first, so a
  // bill or a call request he only looked at was gone from the list and the bell.
  const openNotice = (n: LeadNotification) => {
    const t = noticeTarget(n);
    if (t) openTarget(t);
  };
  // R-727: a call request is answered on its row.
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

  // Stale storefront listings (renew or mark sold) are one line that opens the Renewals screen (R-466).
  const staleListings = requestsFailed ? [] : items.filter((a) => a.kind === "listing_stale");

  // R-477: every source becomes the same kind of row, then the rows are grouped and put most urgent first.
  const noticesFailed = !!notices?.failed;
  const today = localDay();
  // R-727: one list in three parts, always in this order. Now: waiting costs you (money in today, an overdue bill or
  // carrier, the pay day, an urgent call). Today: waiting on your answer. For the record: news that asks nothing.
  const { parts, failedGroups } = useMemo(() => {
    const rows: Item[] = [];
    // A waiting call is listed from the call, so its notice is left out whenever the calls could be read.
    const callsKnown = admin && calls !== null;
    if (notices && !notices.failed) {
      for (const n of [...notices.team, ...notices.leads]) {
        if (callsKnown && (n.kind === "call_request" || n.kind === "call_urgent")) continue;
        const r = noticeRow(n);
        if (r) rows.push({ ...r, n });
      }
    }
    if (callsKnown) for (const c of calls!) rows.push({ ...callRow(c), call: c });
    if (!customersFailed) for (const c of pending) rows.push({ ...customerRow(c), c });
    if (!requestsFailed) for (const a of items) { const r = requestRow(a); if (r) rows.push({ ...r, a }); }
    const failedGroups: NoticeGroup[] = [
      ...(noticesFailed ? (["bills", "logistics", "leads", ...(callsKnown ? [] : (["calls"] as const))] as const).filter((g) => canSeeGroup(g, me)) : []),
      ...(customersFailed ? (["customers"] as const) : []),
      ...(requestsFailed ? (["requests"] as const) : []),
    ];
    const parts = SECTION_ORDER
      .map((section) => ({ section, rows: rows.filter((r) => sectionOf(r, today) === section).sort(compareRows) }))
      .filter((p) => p.rows.length > 0);
    return { parts, failedGroups };
  }, [notices, noticesFailed, pending, items, calls, admin, customersFailed, requestsFailed, me, today]);
  const retry = (g: NoticeGroup) => { if (g === "customers" || g === "requests") load(); else notices?.refresh(); };
  const ready = !loading && (!notices || notices.loaded);

  const buttons = (r: Item) => {
    // A row that asks something of you is put aside with Not needed; one that is only news is cleared.
    const clear = () => {
      const words = sectionOf(r, today) === "record" ? "Clear" : "Not needed";
      return <button onClick={() => startClear(r)} title={`${words}. You can undo it for a few seconds.`} className="ui-btn">{words}</button>;
    };
    if (r.c) return <button onClick={() => setReviewClient(r.c!)} className={BTN_SOLID}>Review</button>;
    if (r.a?.kind === "client_delete") {
      return (<>
        <button onClick={() => quick(r.a!.id, true)} className={BTN_SOLID}>Approve</button>
        <button onClick={() => quick(r.a!.id, false)} className={BTN_LINE}>Reject</button>
      </>);
    }
    // R-675: a new lot from the upload address is looked at before it is added.
    if (r.a?.kind === "lot_feed_new") {
      return (<>
        <button onClick={() => setFeedReview(r.a!)} className={BTN_SOLID}>Review</button>
        <button onClick={() => quick(r.a!.id, false)} className={BTN_LINE}>Discard</button>
      </>);
    }
    // R-559: the server adds the lot, or renews it with its new price, once the answer reaches it.
    if (r.a?.kind === "lot_feed_repeat") {
      const repeat = r.a.kind === "lot_feed_repeat";
      return (<>
        <button onClick={() => quick(r.a!.id, true)} className={BTN_SOLID}>{repeat ? "Reset time" : "Add"}</button>
        <button onClick={() => quick(r.a!.id, false)} className={BTN_LINE}>{repeat ? "Remove duplicate" : "Discard"}</button>
      </>);
    }
    if (r.a) return clear();
    const n = r.n!;
    if (r.group === "leads") {
      return (<>
        <button onClick={() => setOpened((k) => (k === r.key ? null : r.key))} aria-expanded={opened === r.key} className={`${BTN_SOLID} min-w-[72px]`}>
          {opened === r.key ? "Close" : "Open"}
        </button>
        {clear()}
      </>);
    }
    return (<>
      {r.kind !== "bill_paid" && canOpenTarget(noticeTarget(n), me) && <button onClick={() => openNotice(n)} className={BTN_SOLID}>Open</button>}
      {clear()}
    </>);
  };

  const rowView = (r: Item) => leaving[r.key] ? (
    <div key={r.key} className="px-2 py-3.5 flex items-center gap-3.5">
      <span className="min-w-0 flex-1 text-[14px] text-muted truncate">{r.label}: {r.subject}</span>
      <span className="flex-shrink-0 text-[13px] text-muted">{sectionOf(r, today) === "record" ? "Cleared" : "Marked not needed"}</span>
      <button onClick={() => undoClear(r.key)} className={`${BTN_LINE} flex-shrink-0`}>Undo</button>
    </div>
  ) : r.call ? (
    // R-727: who is asking, how to reach them and what they asked, with Accept and Decline on the row.
    <div key={r.key} className="px-2 py-3.5 flex flex-wrap items-start gap-x-3.5 gap-y-2">
      <span className={`w-[116px] flex-shrink-0 text-[14px] font-medium ${labelText(r)}`}>{r.label}</span>
      <div className="min-w-[260px] flex-1">
        <PendingCallRow bare call={r.call} highlight={false} onAccept={acceptCall} onDecline={declineCall} onUrgent={urgentCall} />
      </div>
    </div>
  ) : (
    <div key={r.key}>
      <div className="px-2 py-3.5 flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <span className={`w-[116px] flex-shrink-0 text-[14px] font-medium ${labelText(r)}`}>{r.label}</span>
        {/* The subject wraps to a second line before it is cut, so a load number at its end stays in view. */}
        {r.a?.kind === "client_delete" ? (
          <button onClick={() => setSelected(r.a!)} title="Review this request"
            className="min-w-[120px] flex-1 text-left text-[14px] leading-snug text-ink hover:underline underline-offset-2">
            <span className="line-clamp-2 break-words">{r.subject}</span>
          </button>
        ) : (
          <span className="min-w-[120px] flex-1 text-[14px] leading-snug text-ink line-clamp-2 break-words" title={r.subject}>{r.subject}</span>
        )}
        {/* An overdue row's when wears the label's colour, so "3 days overdue" is as plain as "Bill overdue". */}
        <span className={`w-[108px] flex-shrink-0 text-[13px] ${whenWearsUrgency(r) ? URGENCY_TEXT[r.urgency] : "text-muted"}`}>{whenWords(r, today)}</span>
        <div className={`flex items-center justify-end gap-2 flex-shrink-0 ml-auto ${BUTTONS_W[r.group]}`}>{buttons(r)}</div>
      </div>
      {r.n && opened === r.key && <LeadDetails n={r.n} />}
    </div>
  );

  return (
    <div className="max-w-4xl">
      {admin && (
        <PageActions>
          <button onClick={() => setArchived(false)} className={`ui-opt ${!archived ? "on" : ""}`}>Pending</button>
          <button onClick={() => setArchived(true)} className={`ui-opt ${archived ? "on" : ""}`}>Archive</button>
        </PageActions>
      )}
      <p className="text-[14px] text-muted mb-5">Everything that needs you, in one list. A row stays until its job is done; opening it never clears it.</p>

      {archived && admin ? (
        resolvedUnavailable ? (
          <div className="py-14 flex flex-col items-center">
            <div className="text-[14px] text-muted">Unavailable</div>
          </div>
        ) : loadingResolved ? (
          <div className="py-14 flex flex-col items-center">
            <div className="text-[14px] text-muted">Loading...</div>
          </div>
        ) : (resolvedList ?? []).length === 0 ? (
          <div className="py-14 flex flex-col items-center">
            <Inbox size={18} className="text-faint mb-3" />
            <div className="text-[14px] text-muted">No resolved requests yet</div>
          </div>
        ) : (
          <div>
            {(resolvedList ?? []).map((c) => {
              const src = sourceLabel(c.metadata);
              const approved = c.approval_status === "approved";
              const initials = (c.name || "?").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";
              return (
                <div key={c.id} className="flex items-center gap-3 px-2 py-3 shadow-[inset_0_1px_0_rgb(var(--c-line))]">
                  <span className="w-9 h-9 rounded-full bg-surface-3 text-ink-2 flex items-center justify-center text-[12px] font-medium flex-shrink-0">{initials}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-medium text-ink truncate">{c.name}</span>
                      {src && <StatusPill tone="neutral">{src}</StatusPill>}
                    </div>
                    <div className="text-[13px] text-muted truncate">{[c.email, c.company].filter(Boolean).join(" · ") || "-"}</div>
                  </div>
                  <StatusPill tone={approved ? "success" : "danger"}>{approved ? "Approved" : "Rejected"}</StatusPill>
                </div>
              );
            })}
          </div>
        )
      ) : !ready ? null : parts.length === 0 && failedGroups.length === 0 && staleListings.length === 0 ? (
        <div className="py-14 flex flex-col items-center">
          <Inbox size={18} className="text-faint mb-3" />
          <div className="text-[14px] text-muted">Nothing waiting on you</div>
        </div>
      ) : (
        <div>
          {lotsWaiting.length > 0 && (
            <div className="pb-4">
              <div className="flex flex-wrap gap-2">
                <button onClick={() => setAllLots(true)} className={BTN_SOLID}>
                  See all {lotsWaiting.length} new {lotsWaiting.length === 1 ? "lot" : "lots"}
                </button>
                <button onClick={() => { feedDone.current = new Set(); setFeedReview(lotsWaiting[0]); }} className={BTN_LINE}>
                  Look through them one by one
                </button>
              </div>
            </div>
          )}
          {/* A read that failed says so above the list, so a short list is never taken for a clear one. */}
          {failedGroups.map((g) => (
            <div key={g} className="px-2 py-3.5 flex items-center justify-between gap-4">
              <span className="text-[14px] text-danger-ink">Could not load {GROUP_LABEL[g].toLowerCase()}, so this list may be missing some.</span>
              <button onClick={() => retry(g)} className={BTN_LINE}>Try again</button>
            </div>
          ))}
          {parts.map((p) => (
            <section key={p.section}>
              <div className="hsep" />
              <div className="flex items-center gap-2 pt-5 pb-2">
                <h3 className="text-[16px] font-medium text-ink">{SECTION_LABEL[p.section]}</h3>
                <StatusPill tone={p.section === "now" ? "danger" : "neutral"}>{p.rows.length}</StatusPill>
              </div>
              <div className="pb-5">
                {p.rows.map((r) => rowView(r))}
              </div>
            </section>
          ))}

          {/* R-466: the stale storefront listings are one line here; the Renewals screen lists them. */}
          {staleListings.length > 0 && (
            <section>
              <div className="hsep" />
              <div className="px-2 py-4 flex items-center gap-3">
                <Store size={16} className="text-muted flex-shrink-0" />
                <span className="text-[14px] font-medium text-ink min-w-0 flex-1 truncate">{renewalLine(staleListings.length)}</span>
                <button onClick={() => window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "renewals" }))}
                  className={`${BTN_LINE} flex-shrink-0`}>Open</button>
              </div>
            </section>
          )}
        </div>
      )}

      {reviewClient && (
        <PendingReviewModal client={reviewClient}
          onClose={() => setReviewClient(null)}
          onResolved={() => { setReviewClient(null); changed(); }} />
      )}
      {selected && <ApprovalDetail a={selected} onClose={() => setSelected(null)} onResolved={resolved} />}
      {allLots && <WaitingLots onClose={() => setAllLots(false)} onChanged={changed} />}
      {feedReview && (
        <FeedReview key={feedReview.id} a={feedReview} left={lotsLeft(feedReview.id).length} onClose={() => setFeedReview(null)}
          onDecide={async (approve) => { await quick(feedReview.id, approve); nextLot(feedReview.id); }}
          onSkip={() => nextLot(feedReview.id)} />
      )}
    </div>
  );
}
