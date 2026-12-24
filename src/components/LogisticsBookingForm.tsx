import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, Circle, Copy, X, Plus, Trash2, ExternalLink, Lock, FileText, Download, Upload, Send, Link2, Unlink } from "lucide-react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  api, type FreightBooking, type FreightBookingPatch, type FreightFile, type FreightFileKind, type FreightInvoiceLine,
  type FreightCarrier, type FreightStatus, type FreightStop,
} from "../lib/api";
import { fmtAmount, localDay } from "../lib/format";
import {
  FILE_KINDS, PAID_BANNER, STATUS_ORDER,
  dealPaid, equipmentOptions, fileKind, fileKindLabel, fmtDayLabel, isHot, isLogisticsSide,
  isQuoteStage, laneLabel, loadNumber, moneyHidden, needsAmount, paidStateOf, paperworkOf, pickStatus as pickStatusFields,
  pickupNumberUnconfirmed, confirmToSend, rateConLine, rateConMissing, statusAfterActual, statusAllowed, statusWord, timeWord, type LoadStep,
  milTime, milWindow, time24On,
  QUOTE_STAGE_DAYS, actualDayGap, atQuoteStage, daysToAsk, moveBackAsk, pastDay, skipAsk, statusRank, stepForRefusal,
} from "../lib/logisticsLoad";
import {
  BOOK_ANYWAY, BOOK_ANYWAY_CONFIRM, actualCost, bookGate, firstSection, loadProgress, markupEditable, markupPreview, quoteCostLocked, markupProblem, markupStart,
  markupValue, sectionsFor, withDealFacts, type LoadSection, type ProgressFacts, type StageKey, sectionOfStage,
} from "../lib/loadProgress";
import { canPutQuoteOnInvoice, isQuoteOnInvoice, quoteBreakdown } from "../lib/logisticsQuotes";
import { UNSAVED_LEAVE, setUnsavedWork } from "../lib/unsavedWork";
import { canChangePaidOn, canEditCarriers, canPayCarriers, canRecordOn, carrierByName, fillOffers, fillPatch, payMethodLabel } from "../lib/logisticsCarriers";
import { can } from "../lib/permissions";
import { useNetsyncApplied } from "../lib/useNetsyncApplied";
import { openLogisticsHit, startBolFromLoad } from "../lib/logisticsSearch";
import { rateConPath } from "../lib/logisticsBols";
import { buyLabelOf, openBuyInDealFlow } from "../lib/buyLoads";
import AddressInput from "./ui/AddressInput";
import { ADDRESS_HINT, addressNote, keptPickupRows, relabelAddressGap } from "../lib/fullAddress";
import { useSessionMe } from "../lib/useSessionMe";
import { bookingText } from "../lib/bookingText";
import { copyText, COPY_FAILED } from "../lib/clipboard";
import StatusPill from "./StatusPill";
import { CarrierFactsList, CarrierFillButton, CarrierHost, CarrierPicker, useCarriers } from "./LogisticsCarriers";
import { RateCard } from "./LogisticsRates";
import { PaidButtons, PaidSummary, usePaidControls, type PayTarget } from "./LogisticsPayCarriers";
import { LoadTracker } from "./LoadTracker";
import { Tabs } from "./ui";
import NumberInput from "./NumberInput";
import LinkDealSheet, { dealLinkLabel } from "./LinkDealSheet";
import PdfPages from "./PdfPages";
import { toast } from "./Toast";
import { EclipseFreightRatesBox } from "./companion/EclipseFreightRatesBox";
import { EclipsePodHarvesterBox } from "./companion/EclipsePodHarvesterBox";

// R-400: one booking, one truck. This drawer is the booking page for both people who open it:
// the Logistics account (who fills in everything about the shipment) and Jack (who reads it from
// a deal or from the Logistics screen). It writes only through the server's Logistics routes,
// which decide what each person may see and change, so nothing here trusts what it was handed:
// a redacted value comes back empty and is never written back.
//
// R-459: the page is a five step flow, like a deal: Quote, Book, Pickup, Delivery, Pay. Every step
// is one click away at any time and every field stays editable; one Save writes the whole load.
//
// R-464: it is a full page over the content area (the sidebar stays), with the tracker of Jack's eight
// stages above the sections (Quote, Invoice for the team, Book, Pickup, Delivery, Pay) and a Save that
// stays in view. A load goes to book only through the gate: quoted, shipping decided, invoice sent,
// customer paid, with "Book anyway" when only the last two are missing.
// R-465: the quote is the carrier cost plus a markup, and his pay is that markup.

// ─── shared words and shapes ──────────────────────────────────────────────

// R-507: teal while a load ships, green once delivered; a load waiting on its next step (quote asked, quoted,
// to book) is the step blue. Orange is not a load state (R-511 LD-12).
const STATUS_TONE: Record<FreightStatus, "step" | "shipping" | "success" | "neutral"> = {
  quote: "neutral", quoted: "step", requested: "step", booked: "shipping", picked_up: "shipping", delivered: "success", cancelled: "neutral",
};

export { STATUS_ORDER, isHot, needsAmount };

export function FreightStatusPill({ status, logistics, size = "md" }: { status: string; logistics?: boolean; size?: "sm" | "md" }) {
  return <StatusPill size={size} tone={STATUS_TONE[status as FreightStatus] ?? "neutral"}>{statusWord(status, logistics)}</StatusPill>;
}

export function AmountNeededPill() {
  return <StatusPill tone="warning">Carrier not paid yet</StatusPill>;
}

export function UrgentPill() {
  return <StatusPill tone="danger">Urgent</StatusPill>;
}

/** R-459: a booked load picks up today or tomorrow and nobody has confirmed the pickup number with the warehouse. */
export function PickupNumberPill() {
  return <StatusPill tone="danger">Pickup number not confirmed</StatusPill>;
}

/** R-459: open one invoice on the Invoices screen (the same stash-then-switch handoff the client screen uses). */
export function openInvoiceById(invoiceId: string) {
  try { localStorage.setItem("invoices_open_id", invoiceId); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "invoices" }));
}

// ─── files (R-458, kinds R-459) ───────────────────────────────────────────

const MAX_FILE_BYTES = 15 * 1024 * 1024;

export const fileSize = (n: number) =>
  n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

/** The file as base64, for the server's JSON upload. */
export function fileBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split("base64,")[1] ?? "");
    r.onerror = () => reject(new Error(`Could not read ${f.name}`));
    r.readAsDataURL(f);
  });
}

/** The files a person dropped or chose that are small enough, saying which were not. */
export function keepSmall(list: File[]): File[] {
  const big = list.filter((f) => f.size > MAX_FILE_BYTES);
  if (big.length) toast(`${big.map((f) => f.name).join(", ")} ${big.length === 1 ? "is" : "are"} over 15 MB`, "error");
  return list.filter((f) => f.size > 0 && f.size <= MAX_FILE_BYTES);
}

/** Drag files here or choose them. Hands the chosen files on; it uploads nothing itself. `prompt` finishes
 *  "Drop ... here" (a typed zone says what it is for). */
export function FileDrop({ onFiles, busy, hint, prompt = "a BOL, rate confirmation or photo" }: { onFiles: (files: File[]) => void; busy?: boolean; hint?: string; prompt?: string }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const l = keepSmall(Array.from(e.dataTransfer.files)); if (l.length) onFiles(l); }}
      style={{ boxShadow: `inset 0 0 0 1px rgb(var(${over ? "--c-ink" : "--c-line-3"}))` }}
      className={`rounded-xl px-4 py-4 text-center transition-[background-color,box-shadow] duration-[130ms] ${over ? "bg-surface-3" : "hover:bg-surface-2"}`}
    >
      <Upload size={16} className="mx-auto text-muted mb-1" />
      <div className="text-[14px] font-medium text-ink">
        {busy ? "Adding..." : <>Drop {prompt} here, or{" "}
          <button type="button" onClick={() => input.current?.click()} className="ui-link">choose files</button></>}
      </div>
      {hint && <div className="text-[12px] text-muted mt-0.5">{hint}</div>}
      <input ref={input} type="file" multiple className="hidden"
        onChange={(e) => { const l = keepSmall(Array.from(e.target.files ?? [])); e.target.value = ""; if (l.length) onFiles(l); }} />
    </div>
  );
}

/** Upload files to a booking one by one, each as `kind` (a missing kind is stored as other). Returns the
 *  booking after the last one that landed. */
export async function uploadFiles(bookingId: string, files: File[], kind?: FreightFileKind): Promise<FreightBooking | null> {
  let last: FreightBooking | null = null;
  for (const f of files) {
    try {
      last = await api.logistics.files.add(bookingId, f.name, await fileBase64(f), kind);
    } catch (e) { toast(`${f.name}: ${String(e)}`, "error"); }
  }
  return last;
}

/** The typed drop zones on a load. One zone per kind in `kinds`, each listing the files of its kind with
 *  a drop target under it. A file row shows its kind and can change it. Writes straight away, apart from
 *  the form's Save, and hands the booking the server answers with to `onBooking`. */
export function PaperworkZones({ booking, kinds, onBooking }: { booking: FreightBooking; kinds: FreightFileKind[]; onBooking: (b: FreightBooking) => void }) {
  const files = booking.files ?? [];
  const [busy, setBusy] = useState<FreightFileKind | null>(null);
  const [preview, setPreview] = useState<{ url: string; name: string; mime: string } | null>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);
  // Esc closes the preview and goes no further: the page behind it would otherwise treat it as "leave".
  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); setPreview(null); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [preview]);

  const add = async (kind: FreightFileKind, list: File[]) => {
    setBusy(kind);
    const b = await uploadFiles(booking.id, list, kind);
    setBusy(null);
    if (b) { toast(list.length === 1 ? "File added" : "Files added"); onBooking(b); }
  };
  const save = async (f: FreightFile) => {
    const dest = await saveDialog({ defaultPath: f.name });
    if (!dest) return;
    try { await api.logistics.files.saveAs(booking.id, f.id, dest); toast("Saved"); } catch (e) { toast(String(e), "error"); }
  };
  const open = async (f: FreightFile) => {
    if (!(f.mime.startsWith("image/") || f.mime === "application/pdf")) return save(f);
    try {
      const got = await api.logistics.files.get(booking.id, f.id);
      const bin = Uint8Array.from(atob(got.data), (c) => c.charCodeAt(0));
      setPreview({ url: URL.createObjectURL(new Blob([bin], { type: got.mime })), name: got.name, mime: got.mime });
    } catch (e) { toast(String(e), "error"); }
  };
  const remove = async (f: FreightFile) => {
    if (!confirm(`Remove ${f.name} from this booking?`)) return;
    try { onBooking(await api.logistics.files.remove(booking.id, f.id)); toast("File removed"); } catch (e) { toast(String(e), "error"); }
  };
  const setKind = async (f: FreightFile, kind: FreightFileKind) => {
    if (kind === fileKind(f)) return;
    try {
      const r = await api.logistics.files.setKind(booking.id, f.id, kind);
      onBooking(r && r.id ? r : await api.logistics.get(booking.id));
    } catch (e) { toast(String(e), "error"); }
  };

  return (
    <div className="space-y-5">
      {kinds.map((kind) => {
        const mine = files.filter((f) => fileKind(f) === kind);
        return (
          <section key={kind} className="space-y-2" aria-label={fileKindLabel(kind)}>
            <div className="flex items-center gap-2">
              <h5 className="m-0 text-[14px] font-medium text-ink">{fileKindLabel(kind)}</h5>
              {kind !== "other" && <StatusPill tone={mine.length ? "success" : "neutral"}>{mine.length ? "On file" : "Missing"}</StatusPill>}
            </div>
            {mine.length > 0 && (
              <div>
                {mine.map((f) => (
                  <div key={f.id} className="flex items-center gap-3 px-2 py-2.5 min-w-0 rounded-lg transition-colors duration-[130ms] hover:bg-surface-2" style={{ boxShadow: "inset 0 1px 0 rgb(var(--c-line))" }}>
                    <FileText size={16} className="text-muted flex-shrink-0" />
                    <button type="button" onClick={() => open(f)} className="min-w-0 flex-1 text-left">
                      <div className="text-[14px] text-ink truncate">{f.name}</div>
                      <div className="text-[12px] text-muted truncate mt-0.5">{[fileSize(f.size), f.by, fmtDay(f.at)].filter(Boolean).join(", ")}</div>
                    </button>
                    <select aria-label={`What ${f.name} is`} value={fileKind(f)} onChange={(e) => setKind(f, e.target.value as FreightFileKind)}
                      className="h-[30px] rounded-lg border border-line-3 bg-transparent text-[13px] text-ink px-1.5 flex-shrink-0 w-[140px]">
                      {FILE_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
                    </select>
                    <button type="button" onClick={() => save(f)} title="Save a copy" aria-label={`Save a copy of ${f.name}`}
                      className="ui-ib flex-shrink-0"><Download size={16} /></button>
                    <button type="button" onClick={() => remove(f)} title="Remove" aria-label={`Remove ${f.name}`}
                      className="ui-ib flex-shrink-0"><Trash2 size={16} /></button>
                  </div>
                ))}
              </div>
            )}
            <FileDrop onFiles={(l) => add(kind, l)} busy={busy === kind}
              prompt={kind === "bol" ? "the signed BOL" : kind === "pod" ? "the proof of delivery" : kind === "carrier_invoice" ? "the carrier's invoice" : "a rate confirmation or photo"}
              hint="Each file up to 15 MB. Both sides see it straight away." />
          </section>
        );
      })}
      {preview && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-6 animate-fade-in" onClick={() => setPreview(null)}>
          {preview.mime === "application/pdf"
            ? <PdfPages url={preview.url} title={preview.name} className="w-full max-w-[900px] h-full rounded-lg" />
            : <img src={preview.url} alt={preview.name} className="max-w-full max-h-full rounded-lg shadow-xl" />}
        </div>
      )}
    </div>
  );
}

/** Bare YYYY-MM-DD as "Oct 2" (the year only when it is not this one). Local, never UTC. */
export function fmtDay(s: string | null | undefined): string {
  return fmtDayLabel(s);
}

/** R-458: a day as people say it: "today", "tomorrow", else "Oct 2". */
export function dayWord(s: string | null | undefined): string {
  const v = (s || "").slice(0, 10);
  if (!v) return "";
  if (v === localDay()) return "today";
  const t = new Date(); t.setDate(t.getDate() + 1);
  if (v === localDay(t)) return "tomorrow";
  return fmtDay(v);
}

/** R-458: when the truck has to be where, in one line: "Pickup today 9:00 am before 4 pm, stop 2 after 1 pm, ETA Oct 9".
 *  R-459: the appointment time rides beside the day, and the actual days say what has happened. */
export function timingLine(b: FreightBooking): string {
  const parts: string[] = [];
  if (b.pickup_date || b.pickup_appt_time || b.pickup_window) {
    parts.push(["Pickup", dayWord(b.pickup_date), timeWord(b.pickup_appt_time), b.pickup_window].filter(Boolean).join(" "));
  }
  extraStops(b).forEach((x, i) => { if (x.window?.trim()) parts.push(`stop ${i + 2} ${x.window.trim()}`); });
  if (b.picked_up_at && !b.delivered_at) parts.push(`picked up ${fmtDay(b.picked_up_at)}`);
  if (b.delivered_at) parts.push(`delivered ${fmtDay(b.delivered_at)}`);
  else if (b.delivery_date || b.delivery_appt_time || b.delivery_window) {
    parts.push(["ETA", fmtDay(b.delivery_date), timeWord(b.delivery_appt_time), b.delivery_window].filter(Boolean).join(" "));
  }
  return parts.join(", ");
}

/** The city out of a one-line address ("Street, City, ST 12345" or "City, ST 12345"). */
export function cityOf(address: string): string {
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) return parts[parts.length - 2];
  if (parts.length === 2) return parts[0];
  return "";
}

/** How a place reads in a row: its name when the viewer may see names, else its city when
 *  they may see addresses, else nothing (the row then shows only the code). */
export function placeLabel(name: string, address: string, canNames: boolean, canAddr: boolean): string {
  if (canNames && name.trim()) return name.trim();
  if (canAddr && address.trim()) return cityOf(address);
  return "";
}

/** R-452: the pickups after the first on the same truck. */
export const extraStops = (b: Pick<FreightBooking, "extra_pickups">): FreightStop[] =>
  Array.isArray(b.extra_pickups) ? b.extra_pickups : [];

/** A blank extra pickup. */
export const blankStop = (): FreightStop => ({ name: "", address: "", window: "", contact: "", phone: "", notes: "", dock: "", pickup_number: "", confirmed: false });

/** "Birchwood to Lantern Bay", "Birchwood + Kestrel Mill to Lantern Bay", or "Birchwood + 2 more to
 *  Lantern Bay": the route as a row reads it. Empty when the viewer may see none of the places. */
export function routeLabel(b: FreightBooking): string {
  let from = placeLabel(b.pickup_name, b.pickup_address, b.can_see_names, b.can_see_addresses);
  const to = placeLabel(b.delivery_name, b.delivery_address, b.can_see_names, b.can_see_addresses);
  const extra = extraStops(b).map((x) => placeLabel(x.name, x.address, b.can_see_names, b.can_see_addresses));
  if (from && extra.length === 1 && extra[0]) from = `${from} + ${extra[0]}`;
  else if (from && extra.length) from = `${from} + ${extra.length} more`;
  return from && to ? `${from} to ${to}` : from || to;
}

export { useNetsyncApplied };

// ─── the form ─────────────────────────────────────────────────────────────

export const inp =
  "border border-line-3 px-3 h-9 rounded-lg text-[14px] w-full bg-transparent text-ink placeholder-faint " +
  "focus:outline-none focus:border-ink transition-colors disabled:opacity-60";
export const area =
  "border border-line-3 px-3 py-2  rounded-lg text-[14px] w-full bg-transparent text-ink placeholder-faint resize-y min-h-[64px] " +
  "focus:outline-none focus:border-ink transition-colors";

// R-522: the service choices. A load saved with an older one keeps it and still shows it (the select adds it back).
const SERVICES = ["", "LTL", "FTL", "Partial", "Expedite"];

/** R-524: a time box on a device set to 24-hour time: typed as 1430 (or 14:30, or 2:30 pm), shown back as 2:30 pm once
 *  the box is left. The draft keeps "HH:MM"; what does not read as a time leaves it as it was and says so. */
function TimeBox({ value, initial, onValue, onBad, className }: {
  value: string; initial?: string; onValue: (v: string) => void; onBad: (text: string | null) => void; className: string;
}) {
  // R-538: the form keeps what was typed and could not be read (`initial`), so a box shown again after a step change still
  // holds it and Save keeps refusing it, as the website does.
  const [text, setText] = useState(() => initial ?? timeWord(value));
  const [bad, setBad] = useState(() => initial != null);
  const prev = useRef(value);
  useEffect(() => {
    // Only a value that really changed (StrictMode runs this twice on mount): a new value from outside (the server's
    // copy, a cleared day) replaces what the box shows.
    if (prev.current === value) return;
    prev.current = value;
    if (milTime(text) !== value) { setText(timeWord(value)); setBad(false); onBad(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <>
      <input className={`${className}${bad ? " border-danger-ink" : ""}`} type="text" inputMode="numeric" placeholder="1430" value={text}
        onChange={(e) => { const t = e.target.value; setText(t); const v = milTime(t); setBad(v === null); onBad(v === null ? t : null); if (v !== null && v !== value) onValue(v); }}
        onBlur={() => { const v = milTime(text); if (v) setText(timeWord(v)); }} />
      {bad && <span className="block text-[12px] text-danger-ink mt-1">Type the time as 1430 or 2:30 pm.</span>}
    </>
  );
}
/** R-538: the step that holds each 24-hour time box, so a refused Save shows the box that cannot be read. */
const TIME_STEP: Record<string, LoadSection> = {
  pickup_appt_time: "pickup", picked_up_time: "pickup", delivery_appt_time: "delivery", delivered_time: "delivery",
};
const ACCESSORIALS = [
  "Liftgate at pickup", "Liftgate at delivery", "Residential", "Appointment",
  "Inside delivery", "Limited access", "Hazmat",
];

const splitList = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

/** R-459: the equipment as a drop-down of every option. A value stored before the list existed stays
 *  selected as an extra option. Shared with the Send sheet. */
export function EquipmentSelect({ value, onChange, className }: { value: string; onChange: (v: string) => void; className?: string }) {
  return (
    <select className={className ?? inp} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Equipment">
      <option value="">Not set</option>
      {equipmentOptions(value).map((e) => <option key={e} value={e}>{e}</option>)}
    </select>
  );
}

/** R-415: the accessorials as toggle chips for the usual ones and free text for the rest. One
 *  comma-separated string in and out, the way the booking stores it. Shared with the Send sheet. */
export function AccessorialsField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const chosen = splitList(value);
  const known = ACCESSORIALS.filter((x) => chosen.includes(x));
  const others = chosen.filter((c) => !ACCESSORIALS.includes(c));
  // The box keeps what is typed, so a comma is not eaten before the next word arrives.
  const [text, setText] = useState(others.join(", "));
  useEffect(() => {
    setText((t) => (splitList(t).join(", ") === others.join(", ") ? t : others.join(", ")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const emit = (k: string[], other: string) => onChange([...k, ...splitList(other)].join(", "));
  const toggle = (a: string) =>
    emit(known.includes(a) ? known.filter((x) => x !== a) : ACCESSORIALS.filter((x) => known.includes(x) || x === a), text);
  return (
    <div>
      <div className="ui-label mb-2">Accessorials</div>
      <div className="flex flex-wrap gap-2">
        {ACCESSORIALS.map((a) => {
          const on = chosen.includes(a);
          return (
            <button key={a} type="button" aria-pressed={on} onClick={() => toggle(a)}
              className={`h-8 px-3 rounded-lg text-[13px] font-medium whitespace-nowrap transition-colors duration-[130ms] ${
                on ? "bg-ink text-surface" : "border border-line-3 text-muted hover:text-ink hover:bg-surface-2"}`}>
              {a}
            </button>
          );
        })}
      </div>
      <input className={`${inp} mt-2`} placeholder="Anything else, separated by commas" value={text}
        onChange={(e) => { setText(e.target.value); emit(known, e.target.value); }} />
    </div>
  );
}

/** Every text column a person can write. The names and addresses of the first pickup and the delivery are
 *  here too, but `save` sends them only while the viewer may see them, so a redacted empty string can
 *  never be written back over the real one.
 *  R-459: the carrier payment (paid amount, day, method, note) is no longer typed here: the team
 *  records it. The carrier rate (`quoted_cost`) and the carrier cost the quote is built on (`quote_cost`)
 *  are money, so they sit in the draft beside these as `rate` and `cost`, with the markup percent `pct`. */
const TEXT_KEYS = [
  "pickup_name", "pickup_address", "delivery_name", "delivery_address",
  "pickup_date", "pickup_appt_time", "pickup_window", "pickup_contact", "pickup_phone", "pickup_dock", "pickup_notes", "pickup_number",
  "picked_up_at", "picked_up_time",
  "delivery_date", "delivery_appt_time", "delivery_window", "delivery_contact", "delivery_phone", "delivery_dock", "delivery_notes",
  "delivered_at", "delivered_time",
  "carrier", "carrier_id", "broker", "service", "equipment", "bol", "pro", "reference", "tracking_url",
  "driver_name", "driver_phone", "truck_number", "trailer_number",
  "pallets", "pieces", "weight_lbs", "freight_class", "dimensions", "commodity", "accessorials",
  "quote_note", "pay_due_date", "notes",
] as const;
type TextKey = typeof TEXT_KEYS[number];
type Draft = Record<TextKey, string> & {
  /** R-465: the carrier cost the quote is built on, and the markup percent on top of it. The quote is worked out from them. */
  status: FreightStatus; cost: string; pct: string; rate: string; stops: FreightStop[]; urgent: boolean;
  /** The pickup-number check on the first pickup. */
  confirmed: boolean;
};

/** A name is written only by someone who may see names, an address only by someone who may see addresses. */
const hiddenPlaceKey = (k: string, b: { can_see_names: boolean; can_see_addresses: boolean }): boolean =>
  (k.endsWith("_name") && (k.startsWith("pickup") || k.startsWith("delivery")) && !b.can_see_names) ||
  (k.endsWith("_address") && !b.can_see_addresses);

const moneyText = (n: number | null | undefined) => (n == null ? "" : String(n));
const STOP_KEYS: (keyof FreightStop)[] = ["name", "address", "window", "contact", "phone", "notes", "dock", "pickup_number"];
const stopsKey = (list: FreightStop[]) => JSON.stringify(list.map((x) => [...STOP_KEYS.map((k) => String(x[k] ?? "").trim()), !!x.confirmed]));

function toDraft(b: FreightBooking): Draft {
  const d: Record<string, string> = {};
  for (const k of TEXT_KEYS) d[k] = (b[k] ?? "") as string;
  return {
    ...(d as Record<TextKey, string>), status: b.status, cost: moneyText(b.quote_cost), pct: markupStart(b), rate: moneyText(b.quoted_cost),
    stops: extraStops(b).map((x) => ({ ...blankStop(), ...x, confirmed: !!x.confirmed })),
    urgent: !!b.urgent,
    confirmed: !!(b.pickup_number_confirmed_at ?? "").trim(),
  };
}

const draftChanged = (a: Draft, b: Draft, k: keyof Draft) => (k === "stops" ? stopsKey(a.stops) !== stopsKey(b.stops) : a[k] !== b[k]);

/** null = fine, a string = the sentence to show. Empty means "no figure", which is allowed. */
function moneyProblem(raw: string, what: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n)) return `${what} must be a number.`;
  if (n < 0) return `${what} cannot be less than zero.`;
  if (n > 10_000_000) return `${what} is too large.`;
  return null;
}
const moneyValue = (raw: string): number | null => {
  const t = raw.trim();
  return t ? Math.round(Number(t.replace(/[$,\s]/g, "")) * 100) / 100 : null;
};

export function Field({ label, hint, children, wide }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? "col-span-full" : ""}`}>
      <label className="block ui-label mb-1.5">{label}</label>
      {children}
      {hint && <div className="text-[12px] text-faint mt-1.5 leading-[1.4]">{hint}</div>}
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3.5">
      <h4 className="m-0 text-[16px] font-medium text-ink">{title}</h4>
      {children}
    </section>
  );
}

/** R-583: a block of the load page: the fading hairline, then a 16px heading and what belongs to it. */
function Block({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="hsep" />
      <section className="pt-5 space-y-3.5">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <h3 className="m-0 text-[16px] font-medium text-ink">{title}</h3>
          {actions}
        </div>
        {children}
      </section>
    </div>
  );
}

/** A place that is read-only here: what the viewer may see of it, and why the rest is missing. */
function Place({ name, address, canNames, canAddr }: { name: string; address: string; canNames: boolean; canAddr: boolean }) {
  const hidden = <span className="inline-flex items-center gap-1.5 text-muted"><Lock size={14} />Hidden by your permissions</span>;
  return (
    <div className="text-[14px] leading-5 min-w-0">
      <div className="text-ink font-medium break-words">{canNames ? (name || "-") : hidden}</div>
      <div className="text-muted break-words">{canAddr ? (address || "-") : hidden}</div>
    </div>
  );
}

/** The check and balance on a pickup: the driver has the pickup number and the warehouse confirmed it. */
function ConfirmCheck({ checked, onChange, hasNumber, stamp }: { checked: boolean; onChange: (v: boolean) => void; hasNumber: boolean; stamp: string }) {
  return (
    <div className="col-span-full min-w-0">
      <label className={`flex items-start gap-2 text-[14px] ${hasNumber ? "text-ink cursor-pointer" : "text-muted"}`}>
        <input type="checkbox" checked={checked} disabled={!hasNumber} onChange={(e) => onChange(e.target.checked)} className="w-4 h-4 mt-0.5 accent-ink" />
        <span>Driver has the pickup number, confirmed with the warehouse</span>
      </label>
      {checked && stamp && <div className="text-[12px] text-muted mt-1 ml-6">{stamp}</div>}
      {!hasNumber && <div className="text-[12px] text-muted mt-1 ml-6">Add the pickup number first.</div>}
    </div>
  );
}

/** R-459: "Put on the invoice". The amount comes from the quote and can be changed here; it becomes the
 *  deal's shipping line. Nothing is sent: the invoice is opened to review and send. */
export function InvoiceLineSheet({ booking, initial, onClose, onDone }: {
  booking: FreightBooking; initial?: string; onClose: () => void; onDone: (r: FreightInvoiceLine) => void;
}) {
  const [amount, setAmount] = useState(initial ?? moneyText(booking.quote_amount));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const problem = moneyProblem(amount, "The amount");
  const bd = quoteBreakdown(booking);
  const alreadyOn = isQuoteOnInvoice(booking);
  const typed = moneyValue(amount);
  const differsFromQuote = typed != null && bd.quoteAmount != null && Math.abs(typed - bd.quoteAmount) >= 0.005;
  // Esc closes this sheet and never reaches the page under it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const go = async () => {
    const n = moneyValue(amount);
    if (problem) { setErr(problem); return; }
    if (n == null) { setErr("Add the amount to put on the invoice."); return; }
    setBusy(true); setErr("");
    try { onDone(await api.logistics.invoiceLine(booking.id, n)); }
    catch (e) { setErr(String(e)); setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 animate-fade-in" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={alreadyOn ? "Update shipping on invoice" : "Put on the invoice"}
        className="bg-surface ring-1 ring-line-3 rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-scale-in" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between px-5 pt-5 pb-3">
          <div className="min-w-0">
            <h2 className="m-0 text-[16px] font-medium text-ink">{alreadyOn ? "Update shipping on invoice" : "Put on the invoice"}</h2>
            <p className="text-[13px] text-muted mt-0.5">
              {booking.deal?.invoice_number ? `Invoice ${booking.deal.invoice_number}. ` : ""}
              Adds or updates the shipping line for {loadNumber(booking)}. You review and send the invoice yourself.
            </p>
          </div>
          <button onClick={onClose} title="Close" aria-label="Close" className="ui-ib flex-shrink-0"><X size={16} /></button>
        </div>
        <div className="px-5 py-4 space-y-3.5">
          <dl className="grid grid-cols-3 gap-3 rounded-xl bg-surface-2 px-3.5 py-3 m-0" aria-label="Load cost and quoted price">
            <div className="min-w-0">
              <dt className="text-[11.5px] text-muted">Load cost</dt>
              <dd className="m-0 mt-0.5 text-[14px] font-medium text-ink tabular-nums">
                {bd.loadCost != null ? fmtAmount(bd.loadCost) : "-"}
              </dd>
              {bd.carrierRateDiffers && bd.carrierRate != null && (
                <div className="text-[11px] text-muted mt-0.5 tabular-nums">Rate {fmtAmount(bd.carrierRate)}</div>
              )}
            </div>
            <div className="min-w-0">
              <dt className="text-[11.5px] text-muted">Markup</dt>
              <dd className="m-0 mt-0.5 text-[14px] font-medium text-ink tabular-nums">
                {bd.markupAmount != null ? fmtAmount(bd.markupAmount) : "-"}
              </dd>
              {bd.markupPct != null && (
                <div className="text-[11px] text-muted mt-0.5 tabular-nums">{bd.markupPct}%</div>
              )}
            </div>
            <div className="min-w-0">
              <dt className="text-[11.5px] text-muted">Quoted price</dt>
              <dd className="m-0 mt-0.5 text-[14px] font-semibold text-ink tabular-nums">
                {bd.quoteAmount != null ? fmtAmount(bd.quoteAmount) : "-"}
              </dd>
            </div>
          </dl>
          {bd.missingMarkup && (
            <div className="rounded-xl bg-warning-bg px-3.5 py-2.5 text-[12.5px] text-warning-ink">
              No carrier cost or markup is recorded on this quote yet. Check the Quote step so logistics gets their proper markup.
            </div>
          )}
          {booking.shipping_charge === "own" && (
            <div className="text-[12.5px] text-muted">
              This load is currently set to &ldquo;we pay it ourselves&rdquo;. Putting it on the invoice switches it to customer-billed.
            </div>
          )}
          <Field
            label="Amount to bill on invoice"
            hint={
              problem
              ?? (differsFromQuote && bd.quoteAmount != null
                ? `Quoted price is ${fmtAmount(bd.quoteAmount)} (${typed! > bd.quoteAmount ? `+${fmtAmount(typed! - bd.quoteAmount)}` : `-${fmtAmount(bd.quoteAmount - typed!)}`}).`
                : bd.quoteAmount != null
                  ? `Matches the quoted price of ${fmtAmount(bd.quoteAmount)}.`
                  : undefined)
            }
          >
            <NumberInput className={inp} value={amount} placeholder="0.00" onValue={(_n, raw) => setAmount(raw)} />
          </Field>
          {err && <div className="text-[13px] text-danger-ink" role="alert">{err}</div>}
        </div>
        <div className="px-5 py-3.5 flex justify-end gap-2">
          <button onClick={onClose} className="ui-btn border-transparent">Cancel</button>
          <button onClick={go} disabled={busy}
            className="ui-btn ui-btn-ink whitespace-nowrap">
            {busy ? "Putting it on..." : alreadyOn ? "Update invoice line" : "Put on the invoice"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The facts the tracker and the gate read off a load. `over` lays the draft's status and actual days on top, so
 *  the page moves as a person types; `known` is what the screen knows about the deal that the load's copy may not. */
function factsOf(
  b: FreightBooking, over: Partial<Pick<ProgressFacts, "status" | "picked_up_at" | "delivered_at">>, known: { invoiceSent?: boolean; dealPaid?: boolean },
): ProgressFacts {
  return withDealFacts({
    status: b.status, quote_amount: b.quote_amount, quote_invoiced_at: b.quote_invoiced_at, shipping_charge: b.shipping_charge,
    invoice_sent: b.invoice_sent, deal_paid: b.deal_paid, book_override_at: b.book_override_at, book_override_by: b.book_override_by,
    picked_up_at: b.picked_up_at, delivered_at: b.delivered_at, paid_amount: b.paid_amount, paid_state: b.paid_state, bank_linked: b.bank_linked, ...over,
  }, known);
}

/** R-506: a status past the quote stage: To book, Booked, On the way or Delivered (Cancelled is nowhere, so it is not). */
const pastQuote = (status: string): boolean => statusRank(status) >= statusRank("requested");

/** Two columns from about 760 px of page (the sidebar is 216), one below. */
const g2 = "grid grid-cols-1 min-[976px]:grid-cols-2 gap-3";
const btnPrimary = "ui-btn ui-btn-ink whitespace-nowrap";
const btnGhost = "ui-btn whitespace-nowrap";

/** R-558: the first thing on a load: everything a carrier needs, as one message, and Copy. Read from what is saved. */
function BookingMessage({ booking }: { booking: FreightBooking }) {
  const text = bookingText(booking);
  if (!text) return null;
  const copy = async () => { if (await copyText(text)) toast("Copied"); else toast(COPY_FAILED, "error"); };
  return (
    <section aria-label="Booking details">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h3 className="m-0 text-[16px] font-medium text-ink">Booking details</h3>
          <div className="text-[13px] text-muted mt-0.5">Copy it and send it out to get the truck booked.</div>
        </div>
        <button type="button" onClick={copy} className={`flex-shrink-0 ${btnPrimary}`}>
          <Copy size={14} /> Copy
        </button>
      </div>
      <div className="mt-3.5 rounded-xl bg-surface-2 px-[18px] py-4 whitespace-pre-wrap break-words text-[14px] leading-[1.6] text-ink select-text">{text}</div>
    </section>
  );
}

/** R-502: "Mark as on the way" and "Mark as delivered". A status is never moved on with a day made up for it (it used
 *  to take today, which stamped a load that was logged afterwards with the day it was typed in), so this asks for the
 *  real day or days. Nothing is written here: OK puts the status and the days on the draft and Save sends them.
 *  R-506: a day may be left empty (nobody is stuck on a day they do not know): OK sets the status and only the days filled. */
function ActualDaysSheet({ to, askPickup, askDelivery, pickup0, delivery0, pickedUpAt, today, onClose, onDone }: {
  to: FreightStatus; askPickup: boolean; askDelivery: boolean; pickup0: string; delivery0: string;
  /** The pickup day the draft holds when it is not asked, so a delivery before it is still caught. */
  pickedUpAt: string; today: string;
  onClose: () => void; onDone: (days: { picked_up_at?: string; delivered_at?: string }) => void;
}) {
  const [pickup, setPickup] = useState(pickup0);
  const [delivery, setDelivery] = useState(delivery0);
  const title = to === "delivered" ? "Mark as delivered" : "Mark as on the way";
  const problem = actualDayGap({ picked_up_at: askPickup ? pickup : pickedUpAt, delivered_at: askDelivery ? delivery : "" }, today);
  const ready = !problem;
  // Esc closes this sheet and never reaches the page under it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const day = "border border-line-3 px-3 h-11 rounded-lg text-[15px] w-full bg-transparent text-ink focus:outline-none focus:border-ink transition-colors";
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 animate-fade-in" onClick={onClose}>
      <form role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => { e.preventDefault(); if (ready) onDone({ ...(askPickup && pickup ? { picked_up_at: pickup } : {}), ...(askDelivery && delivery ? { delivered_at: delivery } : {}) }); }}
        className="bg-surface ring-1 ring-line-3 rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden animate-scale-in">
        <div className="flex items-start justify-between px-5 pt-5 pb-3">
          <div className="min-w-0">
            <h2 className="m-0 text-[17px] font-medium text-ink">{title}</h2>
            <p className="text-[14px] text-muted mt-0.5">Pick the real day, even if it was a while ago.</p>
            <p className="text-[14px] text-muted mt-0.5">Leave a day empty if you do not know it.</p>
          </div>
          <button type="button" onClick={onClose} title="Close" aria-label="Close" className="ui-ib flex-shrink-0"><X size={16} /></button>
        </div>
        <div className="px-5 py-4 space-y-4">
          {askPickup && (
            <div>
              <label className="block text-[14px] font-medium text-ink mb-1.5" htmlFor="actual-day-pickup">Day it was picked up</label>
              <input id="actual-day-pickup" className={day} type="date" value={pickup} max={today} autoFocus onChange={(e) => setPickup(e.target.value)} />
            </div>
          )}
          {askDelivery && (
            <div>
              <label className="block text-[14px] font-medium text-ink mb-1.5" htmlFor="actual-day-delivery">Day it was delivered</label>
              <input id="actual-day-delivery" className={day} type="date" value={delivery} max={today} autoFocus={!askPickup} onChange={(e) => setDelivery(e.target.value)} />
            </div>
          )}
          {problem && <div className="text-[14px] text-danger-ink" role="alert">{problem}</div>}
        </div>
        <div className="px-5 py-3.5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="ui-btn border-transparent">Cancel</button>
          <button type="submit" disabled={!ready}
            className="ui-btn ui-btn-ink whitespace-nowrap">OK</button>
        </div>
      </form>
    </div>
  );
}

/** One fact of the flow on the Invoice section: a check or an open circle, the fact in words, and what can be done about it. */
function FlowRow({ done, title, children, actions }: { done: boolean; title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex items-start gap-3.5 py-3.5 min-w-0" style={{ boxShadow: "inset 0 1px 0 rgb(var(--c-line))" }}>
      <span className={`flex pt-0.5 flex-shrink-0 ${done ? "text-success-ink" : "text-faint"}`} aria-hidden>
        {done ? <Check size={18} /> : <Circle size={18} />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-medium text-ink">{title}</div>
        <div className="text-[13px] text-muted mt-0.5 break-words leading-[1.4]">{children}</div>
        {actions && <div className="flex items-center gap-2 flex-wrap mt-2.5">{actions}</div>}
      </div>
    </div>
  );
}

/** One figure on the team's cost line. */
function Figure({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <dt className="ui-label">{label}</dt>
      <dd className="m-0 mt-0.5 text-[16px] font-medium text-ink tabular-nums break-words">{value}</dd>
      {sub && <dd className="m-0 text-[12px] text-muted">{sub}</dd>}
    </div>
  );
}

const GATE_ITEMS: { key: "quote" | "charge" | "sent" | "paid"; text: string }[] = [
  { key: "quote", text: "Logistics has quoted it" },
  { key: "charge", text: "The quote is on the invoice, or we pay the shipping ourselves" },
  { key: "sent", text: "The invoice has been sent" },
  { key: "paid", text: "The customer has paid" },
];

export default function LogisticsBookingForm({
  booking, onClose, onSaved, onChanged, dealPaid: dealPaidKnown, invoiceSent: invoiceSentKnown, initialStep,
}: {
  booking: FreightBooking;
  onClose: () => void;
  /** The server's copy after a save, so the caller can swap it into its list. */
  onSaved: (b: FreightBooking) => void;
  /** Something other than a save changed the list (a truck added or a booking removed). */
  onChanged: () => void;
  /** R-459: the screen that knows the deal says whether the customer has paid. Without it the load's own flag is used. */
  dealPaid?: boolean;
  /** R-464: the screen that knows the deal's invoice says whether it has been sent. Without it the load's own flag is used. */
  invoiceSent?: boolean;
  /** R-459: open on this section instead of the one the current stage points at (Bills opens a load on Pay). */
  initialStep?: LoadStep;
}) {
  const known = { invoiceSent: invoiceSentKnown, dealPaid: dealPaidKnown };
  const [draft, setDraft] = useState<Draft>(() => toDraft(booking));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [rateBusy, setRateBusy] = useState(false);
  const startSection = (b: FreightBooking): LoadSection =>
    initialStep ?? firstSection(loadProgress(factsOf(b, {}, known), b.can_see_deal, !!b.buy || !!b.standalone), b.can_see_deal);
  const [step, setStep] = useState<LoadSection>(() => startSection(booking));
  const me = useSessionMe();
  const { list: carriers, error: carriersError, reload: reloadCarriers } = useCarriers();
  // The carrier card, or the add form seeded from a typed name. R-470: the bank link picker on the Pay step is `paidControls`.
  const [carrierHost, setCarrierHost] = useState<{ id?: string; edit?: boolean; seedName?: string } | null>(null);
  const [invoiceSheet, setInvoiceSheet] = useState(false);
  const [onInvoice, setOnInvoice] = useState<FreightInvoiceLine | null>(null);
  const [choosing, setChoosing] = useState(false);
  // R-756: the deal picker for a load made with New load, and the call that puts it on (or takes it off) a deal.
  const [linkingDeal, setLinkingDeal] = useState(false);
  const [dealBusy, setDealBusy] = useState(false);
  const [dealError, setDealError] = useState("");
  // R-502: the sheet that asks for the pickup and delivery days when a status needs them.
  const [dayAsk, setDayAsk] = useState<{ to: FreightStatus; pickup: boolean; delivery: boolean } | null>(null);
  // R-506: the person said yes to moving a quote-stage load past the quote stage with part of the booking gate skipped.
  // The next save that carries the new status sends `override`; it clears on a save, a move back to the quote stage, or another load.
  const [skipOk, setSkipOk] = useState(false);
  const base = useMemo(() => toDraft(booking), [booking]);
  const baseRef = useRef(base);
  baseRef.current = base;
  // A booking the form handed to the parent itself (a file added, a quote put on the invoice) is rebased
  // into the draft instead of replacing it, so what is typed and not saved yet survives.
  const handedOver = useRef<FreightBooking | null>(null);
  // The server's copy replaces the draft after a save, and a booking the parent swaps in
  // (another one opened) starts clean. The parent holds the open booking as a snapshot and
  // replaces it only on a save, so a background refresh never wipes what is being typed.
  useEffect(() => {
    if (handedOver.current === booking) return;
    setDraft(toDraft(booking)); setError(""); setSkipOk(false);
  }, [booking]);
  // Another load opened: start on the section its current stage points at.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setStep(startSection(booking)); setOnInvoice(null); }, [booking.id]);
  // R-470: a load is paid only by linking its bank payment. The controls read the load again after any change.
  const paidControls = usePaidControls(() => { void reloadLoad(); });
  const body = useRef<HTMLDivElement | null>(null);
  useEffect(() => { body.current?.scrollTo({ top: 0 }); }, [step]);

  const full = booking.can_see_deal;           // Jack: sees the deal, so his dates move it
  // R-551: a truck that brings a buy in has no deal, no invoice and no customer: its flow is quote, book, pickup, delivery, pay.
  const buying = !!booking.buy;
  // R-584: a load sent with no deal has the same flow (quote, book, pickup, delivery, pay) and nothing to open.
  const ownLoad = buying || !!booking.standalone;
  const lg = isLogisticsSide(booking);
  const noMoney = moneyHidden(booking);
  const dirty = (Object.keys(base) as (keyof Draft)[]).some((k) => draftChanged(base, draft, k));
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const sheetOpen = !!(carrierHost || paidControls.open || invoiceSheet || dayAsk);

  const tryClose = () => {
    if (dirty && !confirm("You have changes that are not saved. Leave without saving them?")) return;
    onClose();
  };
  /** Leaving this page for another screen (a BOL, the invoice): unsaved typing is asked about first. */
  /** R-475: the load as a rate confirmation for the carrier. The server prints what is saved, so changes are saved first. */
  const rateConGaps = rateConMissing(booking);
  const rateConReady = rateConGaps.length === 0;
  const exportRateCon = async () => {
    if (dirty) { toast("Save first so your changes are on the rate confirmation", "error"); return; }
    setRateBusy(true); setError("");
    try {
      const where = await api.logistics.saveDownload(rateConPath(booking.id));
      if (where) toast("Rate confirmation saved");
    } catch (e) { setError(String(e)); }
    setRateBusy(false);
  };
  const leaveFor = (go: () => void) => {
    if (dirty && !confirm(UNSAVED_LEAVE)) return;
    setUnsavedWork(false); // asked once: the shell must not ask again when `go` switches screens
    go();
    setUnsavedWork(dirty); // still here (a sheet opened): the typing is still unsaved
  };
  // The shell asks before it switches screens while this page holds unsaved typing.
  useEffect(() => { setUnsavedWork(dirty); }, [dirty]);
  useEffect(() => () => setUnsavedWork(false), []);
  // Esc leaves the page through the unsaved check, unless a sheet is open on top of it (Esc belongs to the sheet then).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !sheetOpen) tryClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, sheetOpen]);

  /** The server's copy of this load after something other than Save changed it. Fields nobody has touched
   *  take the new values, fields being edited keep what is typed. */
  const takeServerCopy = (b: FreightBooking) => {
    const old = baseRef.current, next = toDraft(b);
    handedOver.current = b;
    setDraft((d) => {
      const out = { ...next } as Record<string, unknown>;
      for (const k of Object.keys(next) as (keyof Draft)[]) if (draftChanged(old, d, k)) out[k] = d[k];
      return out as unknown as Draft;
    });
    onSaved(b);
  };

  const actualsOf = (d: Draft) => ({ delivered_at: d.delivered_at, delivered_time: d.delivered_time, picked_up_at: d.picked_up_at, picked_up_time: d.picked_up_time });
  const pickStatus = (s: FreightStatus) => {
    const from = draft.status;
    if (s === from) return;
    // R-506: no step is a hard stop. A missing carrier or day does not stop a move (the rate confirmation strip says what
    // is missing). A load saved at the quote stage that is moved past it asks once what that skips from the booking gate,
    // then lets it through; the save sends `override` with the status. Declining leaves the status. It is asked again only
    // when the draft has been back at the quote stage.
    const portalReady = !!booking.is_customer_portal && booking.quote_amount != null && (!booking.portal_require_payment || !!booking.customer_paid);
    if (pastQuote(s) && atQuoteStage(booking) && !portalReady && !(skipOk && pastQuote(from))) {
      const skipped = skipAsk(s, gate.missing, !dealEdit);
      if (skipped && !confirm(skipped)) return;
      setSkipOk(!!skipped);
    }
    // R-502: moving back takes the days with it, and cancelling a booked load is not a slip of the mouse: ask first.
    const ask = moveBackAsk(from, s, actualsOf(draft));
    if (ask && !confirm(ask)) return;
    // R-502: On the way and Delivered are not given a day made up for them: ask for the real one.
    const need = daysToAsk(from, s, draft);
    if (need.pickup || need.delivery) { setDayAsk({ to: s, ...need }); return; }
    if (!pastQuote(s)) setSkipOk(false);
    setDraft((d) => ({ ...d, ...pickStatusFields(actualsOf(d), s) }));
  };
  /** An actual day is filled in or cleared: the status follows it before Save, the way the server reads it. */
  const dealEdit = can(me, "deal_flow:edit");
  // R-502: a quote has not moved, so the server takes no pickup or delivery day on it. R-506: that holds for everyone, so
  // the two days stay shut while the saved load is at the quote stage; On the way and Delivered in Status ask for the days.
  const dayLocked = atQuoteStage(booking);
  const setActual = (field: "picked_up_at" | "delivered_at", v: string) =>
    setDraft((d) => ({
      ...d, [field]: v,
      // Without deal edit the server never moves a quote or quoted load (the team sends it to book).
      status: !dealEdit && isQuoteStage(d.status) ? d.status : statusAfterActual(d.status, field, v, field === "picked_up_at" ? v : d.picked_up_at),
    }));
  /** Typing a name that is exactly a saved carrier's name is picking that carrier, so the load carries its id. */
  const setCarrier = (v: string) =>
    setDraft((d) => {
      const hit = carriers && !carriersError ? carrierByName(v, carriers) : null;
      return { ...d, carrier: v, carrier_id: hit ? hit.id : v === base.carrier ? base.carrier_id : "" };
    });
  /** A saved carrier is picked: its name and id go on the load, and the save carries both. */
  const pickCarrier = (c: { id: string; name: string }) => setDraft((d) => ({ ...d, carrier: c.name, carrier_id: c.id }));
  // R-471: when the typed carrier is a saved one, a button offers to fill the load from it. Nothing changes until it is
  // pressed, and the fill is a draft edit like any other: Save keeps it.
  const carrierList = carriersError ? null : carriers;
  // R-532: no pay due date before the carrier invoice is attached.
  const invoiced = paperworkOf(booking).carrier_invoice;
  const fillOffer = fillOffers(draft.carrier, carrierList, { ...draft, invoiced });
  const savedCarrier: FreightCarrier | null = (draft.carrier_id && carrierList?.find((c) => c.id === draft.carrier_id)) || null;
  const fillCarrier = (c: FreightCarrier) => {
    setDraft((d) => ({ ...d, ...fillPatch(c, { ...d, invoiced }) }));
    toast(`Filled from ${c.name}. Press Save to keep it.`);
  };
  const setPickupNumber = (v: string) =>
    setDraft((d) => ({ ...d, pickup_number: v, confirmed: v.trim() === base.pickup_number.trim() ? base.confirmed : false }));

  const mayPay = canPayCarriers(me);
  const canLink = canRecordOn(booking, mayPay);
  const canChangePaid = canChangePaidOn(booking, mayPay);
  const canEditCarrier = canEditCarriers(me);
  const costErr = moneyProblem(draft.cost, "The carrier cost");
  const pctErr = markupProblem(draft.pct);
  const rateErr = moneyProblem(draft.rate, "The carrier rate");
  // R-415: our side fills in the freight, so the logistics person only reads it.
  const freightLocked = !full && booking.freight_by_team === true;
  const paid = dealPaid(booking, dealPaidKnown);
  // The quote can be revised and the load sent to book only while it is a quote (on the saved status, not a pick in the box).
  const atQuote = isQuoteStage(booking.status);
  // R-465: the markup percent is typed by the team, and by the logistics person only when the owner allows it.
  // P-2: past quoted, the logistics person can no longer move the cost or the percent (his pay is the markup).
  const costLocked = quoteCostLocked(booking.status, dealEdit);
  const pctEdit = markupEditable(full, booking) && !costLocked;
  const preview = markupPreview(draft.cost, draft.pct);

  const save = async (opts?: { status?: FreightStatus; withQuote?: boolean; override?: boolean }) => {
    if (!mil) badTimes.current.clear();   // the 24-hour boxes are gone (the switch went off): nothing of theirs can block
    const badKey = badTimes.current.keys().next().value as string | undefined;
    if (badKey) { setStep(TIME_STEP[badKey] ?? step); setError("Type the time as 1430 or 2:30 pm."); return; }
    const problem = costErr || pctErr || rateErr;
    if (problem) { setError(problem); return; }
    if (opts?.withQuote && moneyValue(draft.cost) == null) { setError("Add the carrier cost first."); return; }
    const patch: Record<string, unknown> = {};
    for (const k of TEXT_KEYS) if (draft[k] !== base[k] && !hiddenPlaceKey(k, booking)) patch[k] = draft[k];
    if (draft.status !== base.status) patch.status = draft.status;
    if (opts?.status) patch.status = opts.status;
    // R-506: a quote-stage load moved past the quote stage after the person said yes to what it skips.
    if (opts?.override || (skipOk && atQuoteStage(booking) && pastQuote(String(patch.status ?? "")))) patch.override = true;
    // The server works the markup and the quote out from the cost and the percent. A percent the person may not
    // type is never sent: the server uses the default for it.
    if (draft.cost !== base.cost || draft.pct !== base.pct || opts?.withQuote) {
      const cost = moneyValue(draft.cost);
      if (cost != null) {
        patch.quote_cost = cost;
        const pct = markupValue(draft.pct);
        if (pctEdit && pct != null) patch.markup_pct = pct;
      } else if (base.cost !== "") { setError("Add the carrier cost to change the quote."); return; }
    }
    if (draft.rate !== base.rate) patch.quoted_cost = moneyValue(draft.rate);
    if (draft.urgent !== base.urgent) patch.urgent = draft.urgent;
    const sendConfirm = confirmToSend(draft.pickup_number !== base.pickup_number, base.confirmed, draft.confirmed);
    if (sendConfirm !== undefined) patch.pickup_number_confirmed = sendConfirm;
    if (stopsKey(draft.stops) !== stopsKey(base.stops)) {
      // The server stamps who confirmed a stop and when; the client only says whether it is confirmed.
      patch.extra_pickups = draft.stops.map((s) => {
        const x = { ...s, name: s.name.trim(), address: s.address.trim(), confirmed: !!s.confirmed };
        delete x.confirmed_at; delete x.confirmed_by;
        return x;
      });
    }
    if (Object.keys(patch).length === 0) return;
    setSaving(true); setError("");
    // The server drops a pickup row with nothing in it and numbers the rest from 2; someone who cannot see both names
    // and addresses cannot add or remove rows, so the server keeps every row and the numbers already match.
    const kept = booking.can_see_names && booking.can_see_addresses ? keptPickupRows(draft.stops) : draft.stops.map((_, i) => i);
    try {
      const saved = await api.logistics.update(booking.id, { ...(patch as FreightBookingPatch), today: localDay() });
      toast(opts?.status === "requested" ? "Sent to logistics" : opts?.withQuote && !full ? "Quote sent to your team" : "Saved");
      handedOver.current = null;
      setSkipOk(false);
      onSaved(saved);
    } catch (e) {
      const msg = relabelAddressGap(String(e), kept);
      setError(msg);
      // R-502: land on the step whose box the sentence is about (an address on Quote, where this person may type it).
      const to = stepForRefusal(msg, booking.can_see_addresses);
      if (to) setStep(to);
    } finally {
      setSaving(false);
    }
  };

  /** Something recorded straight on the server (a payment, a bank link): read the load again so the page says so. */
  const reloadLoad = async () => {
    try { takeServerCopy(await api.logistics.get(booking.id)); } catch (e) { toast(String(e), "error"); }
  };
  const payFor: PayTarget = { standalone: !!booking.standalone, bookingId: booking.id, label: `${booking.carrier || "Carrier"}, ${loadNumber(booking)}`, rate: booking.quoted_cost, linked: paidStateOf(booking) === "part" ? booking.paid_amount : null, buy: !!booking.buy };

  // ── the gate (R-464) ────────────────────────────────────────────────────
  const gate = bookGate(factsOf(booking, {}, known));
  const sendToBook = () => save({ status: "requested" });
  /** The money is coming: the team sends it to book before the invoice is sent and paid, after one more look. */
  const bookAnyway = async () => {
    if (!confirm(BOOK_ANYWAY_CONFIRM)) return;
    await save({ status: "requested", override: true });
  };
  /** "We pay this shipping ourselves" or back to charging the customer. Written at once, apart from Save. */
  const setCharge = async (v: "own" | "") => {
    setChoosing(true);
    try {
      const r = await api.logistics.update(booking.id, { shipping_charge: v });
      takeServerCopy(r && r.id ? r : await api.logistics.get(booking.id));
      toast(v === "own" ? "You are paying this shipping yourselves" : "The customer will be charged for shipping");
    } catch (e) { toast(String(e), "error"); }
    setChoosing(false);
  };
  /** Open the deal's invoice on the Invoices screen, to review and send it. */
  const openInvoice = async () => {
    try {
      const id = onInvoice?.invoice_id ?? (booking.deal?.id ? (await api.getDealFlow(booking.deal.id)).invoice_id : "");
      if (!id) { toast("This deal has no invoice yet.", "error"); return; }
      leaveFor(() => { openInvoiceById(id); onClose(); });
    } catch (e) { toast(String(e), "error"); }
  };

  const addTruck = async () => {
    if (dirty && !confirm("You have changes that are not saved. Add another truck without them?")) return;
    try {
      await api.logistics.copy(booking.id);
      toast("Another truck is on the list");
      onChanged();
    } catch (e) { toast(String(e), "error"); }
  };

  const remove = async () => {
    const leaves = booking.buy ? "the buy's shipping in" : "the deal's shipping figures";
    if (!confirm(`Remove booking ${loadNumber(booking)}? It leaves the list and ${leaves}. The record is kept, but it cannot be brought back from the app.`)) return;
    try {
      await api.logistics.remove(booking.id);
      toast("Booking removed");
      onChanged();
      onClose();
    } catch (e) { toast(String(e), "error"); }
  };

  /** R-756: put the load on a deal, or take it off ("" ). What is typed and not saved stays in the form. */
  const setDeal = async (dealId: string, said: string) => {
    setDealBusy(true);
    setDealError("");
    try {
      takeServerCopy(await api.logistics.linkDeal(booking.id, dealId));
      setLinkingDeal(false);
      toast(said);
      onChanged();
    } catch (e) {
      if (dealId) setDealError(String(e)); else toast(String(e), "error");
    } finally { setDealBusy(false); }
  };
  const oldInvoiceNote = booking.quote_invoiced_at
    ? ` Its quote on ${booking.deal?.invoice_number ? `invoice ${booking.deal.invoice_number}` : "the old invoice"} stays on that invoice. Edit or remove that shipping line separately if needed.`
    : "";
  const unlinkDeal = () => {
    if (!confirm(`Take this load off its deal? It keeps its quote, carrier and days, and leaves the deal's Deal Flow. You can link it to a deal again.${oldInvoiceNote}`)) return;
    void setDeal("", "Taken off the deal");
  };
  const canLinkDeal = dealEdit && !!booking.standalone && booking.status !== "cancelled";
  const canUnlinkDeal = dealEdit && !!booking.deal && booking.status !== "cancelled";

  /** R-551: a truck that brings a buy in opens the buy (Deal Flow, Inventory) where a deal's load opens its deal. */
  const openBuy = () => { if (booking.buy) leaveFor(() => { openBuyInDealFlow(booking.buy!.id); onClose(); }); };
  const openDeal = () => {
    if (booking.deal?.invoice_number) {
      try { localStorage.setItem("dealflow_invoice_filter", booking.deal.invoice_number); } catch { /* ignore */ }
    }
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "dealflow" }));
    onClose();
  };

  const mil = time24On();
  // R-538: the 24-hour boxes that cannot read what is typed in them; Save refuses while any can't.
  const badTimes = useRef(new Map<string, string>());
  const markBad = (k: string) => (t: string | null) => { if (t === null) badTimes.current.delete(k); else badTimes.current.set(k, t); };
  // R-538: a time window typed in 24-hour time ("0800-1200") reads back as proper time when the box is left.
  // Only what was typed this time: a stored window that is only tabbed through stays as it is.
  const winStart = useRef("");
  const windowFocus = (e: { target: { value: string } }) => { winStart.current = e.target.value; };
  const windowBlur = (v: string, put: (x: string) => void) => () => { if (!mil || v === winStart.current) return; const t = milWindow(v); if (t && t !== v) put(t); };
  const t = (k: TextKey, label: string, opts?: { type?: string; hint?: string; wide?: boolean; placeholder?: string }) => (
    <Field label={label} hint={opts?.hint} wide={opts?.wide}>
      {k.endsWith("_address") ? (
        <AddressInput multiline className={`${inp} h-auto py-2`} value={draft[k]} placeholder={opts?.placeholder}
          suggest={booking.can_see_names && booking.can_see_addresses} remoteSuggest={booking.can_see_addresses}
          hintName={k === "pickup_address" ? draft.pickup_name : k === "delivery_address" ? draft.delivery_name : undefined}
          onChange={(v) => set(k, v)} />
      ) : opts?.type === "time" && mil ? (
        <TimeBox key={k} className={inp} value={draft[k]} initial={badTimes.current.get(k)} onValue={(v) => set(k, v)} onBad={markBad(k)} />
      ) : (
        <input className={inp} type={opts?.type ?? "text"} value={draft[k]} placeholder={opts?.placeholder}
          onChange={(e) => set(k, e.target.value)} onFocus={k.endsWith("_window") ? windowFocus : undefined}
          onBlur={k.endsWith("_window") ? windowBlur(draft[k], (x) => set(k, x)) : undefined} />
      )}
    </Field>
  );
  const dateHint = (kind: "pickup" | "delivery") =>
    full ? `This moves the deal's ${kind} date` : "Your team sees this date";

  const track = booking.tracking;
  // R-452: the team (who sees the deal, names and addresses) adds, changes and removes the extra
  // pickups; anyone else fills in each one's window, contact, phone and notes, and the server keeps
  // what they may not see.
  const stopEdit = full && booking.can_see_names && booking.can_see_addresses;
  const setStop = (i: number, k: keyof FreightStop, v: string) =>
    setDraft((d) => ({ ...d, stops: d.stops.map((x, j) => (j === i ? { ...x, [k]: v } : x)) }));
  const setStopNumber = (i: number, v: string) =>
    setDraft((d) => ({
      ...d,
      stops: d.stops.map((x, j) => (j === i ? { ...x, pickup_number: v, confirmed: v.trim() === (base.stops[i]?.pickup_number ?? "").trim() ? !!base.stops[i]?.confirmed : false } : x)),
    }));
  /** The first pickup's and the delivery's name and address: inputs for what the viewer may see, the read-only
   *  card when they may see neither (a hidden half stays a lock, never an empty box that could be written back). */
  const placeBlock = (p: "pickup" | "delivery") => {
    const names = booking.can_see_names, addrs = booking.can_see_addresses;
    if (!names && !addrs) return <Place name="" address="" canNames={false} canAddr={false} />;
    const hidden = <p className="text-[13px] text-muted inline-flex items-center gap-1.5 h-9 m-0"><Lock size={14} />Hidden by your permissions</p>;
    return (
      <div className={g2}>
        {names ? t(`${p}_name`, "Company name") : <Field label="Company name">{hidden}</Field>}
        {addrs ? t(`${p}_address`, "Address", { placeholder: ADDRESS_HINT, hint: addressNote(draft[`${p}_address`]) }) : <Field label="Address">{hidden}</Field>}
      </div>
    );
  };
  const stopInput = (i: number, k: keyof FreightStop, label: string, wide?: boolean) => (
    <Field label={label} wide={wide} hint={k === "address" ? addressNote(draft.stops[i].address) : undefined}>
      {k === "address" ? (
        <AddressInput multiline className={`${inp} h-auto py-2`} value={String(draft.stops[i][k] ?? "")} placeholder={ADDRESS_HINT}
          suggest={booking.can_see_names && booking.can_see_addresses} remoteSuggest={booking.can_see_addresses}
          hintName={draft.stops[i].name} onChange={(v) => setStop(i, k, v)} />
      ) : (
        <input className={inp} value={String(draft.stops[i][k] ?? "")} onChange={(e) => setStop(i, k, e.target.value)}
          onFocus={k === "window" ? windowFocus : undefined}
          onBlur={k === "window" ? windowBlur(String(draft.stops[i][k] ?? ""), (x) => setStop(i, k, x)) : undefined} />
      )}
    </Field>
  );

  const unconfirmed = pickupNumberUnconfirmed(
    { status: draft.status, pickup_date: draft.pickup_date, pickup_number_confirmed_at: draft.confirmed ? "x" : "", extra_pickups: draft.stops },
    localDay(),
  );
  // R-464: the tracker reads the draft's status and actual days, so it moves as they are typed.
  const stages = loadProgress(factsOf(booking, { status: draft.status, picked_up_at: draft.picked_up_at, delivered_at: draft.delivered_at }, known), full, ownLoad);
  const sections = sectionsFor(full, ownLoad);
  const here: LoadSection = sections.some((s) => s.key === step) ? step : "quote";
  const lane = booking.can_see_addresses ? laneLabel(booking.pickup_address, booking.delivery_address) : "";
  const route = routeLabel(booking);
  const confirmedStamp = (by: string | undefined, at: string | undefined) =>
    by || at ? `Confirmed${by ? ` by ${by}` : ""}${at ? ` on ${fmtDay(at)}` : ""}` : "";
  const invoiceNo = booking.deal?.invoice_number || booking.deal_invoice_number || "";
  const actual = actualCost(booking);
  const overridden = !!(booking.book_override_at ?? "").trim();

  // ── the sections ────────────────────────────────────────────────────────

  const freightFields = freightLocked ? (
    <>
      <p className="text-[12px] text-muted inline-flex items-center gap-1.5"><Lock size={14} />Filled in by your team</p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-xl bg-surface-2 px-4 py-3 text-[14px]">
        {([
          ["Pallets", draft.pallets], ["Pieces", draft.pieces], ["Pallet dimensions (L x W x H in)", draft.dimensions], ["Weight (lbs)", draft.weight_lbs],
          ["Freight class", draft.freight_class], ["Description of goods", draft.commodity],
        ] as const).map(([label, v]) => (
          <div key={label} className="min-w-0">
            <dt className="ui-label">{label}</dt>
            <dd className="m-0 text-ink break-words">{v.trim() || "-"}</dd>
          </div>
        ))}
        <div className="col-span-2 min-w-0">
          <dt className="ui-label">Accessorials</dt>
          <dd className="m-0 text-ink break-words">{draft.accessorials.trim() || "-"}</dd>
        </div>
      </dl>
    </>
  ) : (
    <>
      <div className={g2}>
        {t("pallets", "Pallets")}
        {t("pieces", "Pieces")}
        {t("dimensions", "Pallet dimensions (L x W x H in)", { placeholder: "48 x 40 x 60" })}
        {t("weight_lbs", "Weight (lbs)")}
        {t("freight_class", "Freight class")}
        {t("commodity", "Description of goods")}
      </div>
      <AccessorialsField value={draft.accessorials} onChange={(v) => set("accessorials", v)} />
    </>
  );

  // R-469: where the truck picks up and delivers is on the Quote step too. The team (deal editors) types the names and
  // addresses there, the logistics person reads the names (each half per his own name and address switches). It is the
  // same draft as the Book step, so the two places stay in step.
  // R-502: an address is fixable where a refusal about it appears. Anyone who can see addresses types the pickup, the
  // extra pickups' and the delivery address here (the server takes address writes from anyone with that switch); the
  // names, and adding or removing a pickup, stay with the rule above.
  const routeEdit = full && dealEdit;
  const routeStopEdit = routeEdit && stopEdit;
  const addrEdit = booking.can_see_addresses;
  const nameRead = (name: string) => (
    <Field label="Company name">
      {booking.can_see_names
        ? <p className="py-2 m-0 text-[14px] text-ink break-words">{name || "-"}</p>
        : <p className="text-[12px] text-muted inline-flex items-center gap-1 h-9"><Lock size={14} />Hidden by your permissions</p>}
    </Field>
  );
  const routePlace = (p: "pickup" | "delivery") => {
    if (routeEdit) return placeBlock(p);
    if (!addrEdit) return placeRead(draft[`${p}_name`], draft[`${p}_address`]);
    return (
      <div className={g2}>
        {nameRead(draft[`${p}_name`])}
        {t(`${p}_address`, "Address", { placeholder: ADDRESS_HINT, hint: addressNote(draft[`${p}_address`]) })}
      </div>
    );
  };
  const contactLine = (contact: string, phone: string) => {
    const c = [contact.trim(), phone.trim()].filter(Boolean).join(", ");
    return c ? <p className="text-[14px] text-muted break-words m-0 mt-1">{c}</p> : null;
  };
  const placeRead = (name: string, address: string) =>
    <Place name={name} address={address} canNames={booking.can_see_names} canAddr={booking.can_see_addresses} />;
  const routeLabelText = (text: string) => <div className="ui-label mb-1">{text}</div>;
  const routeSection = (
    <Block title="Pickup and delivery">
      <div className="space-y-4">
        <div className="min-w-0">
          {routeLabelText(draft.stops.length ? "Pickup 1" : "Pickup")}
          {routePlace("pickup")}
          {contactLine(draft.pickup_contact, draft.pickup_phone)}
        </div>
        {draft.stops.map((x, i) => (
          <div key={i} className="min-w-0">
            {routeLabelText(`Pickup ${i + 2}`)}
            {routeStopEdit
              ? <div className={g2}>{stopInput(i, "name", "Company name")}{stopInput(i, "address", "Address")}</div>
              : addrEdit
                ? <div className={g2}>{nameRead(x.name)}{stopInput(i, "address", "Address")}</div>
                : placeRead(x.name, x.address)}
            {contactLine(x.contact, x.phone)}
            {routeStopEdit && (
              <button type="button" onClick={() => setDraft((d) => ({ ...d, stops: d.stops.filter((_, j) => j !== i) }))}
                className="ui-btn ui-btn-sm mt-2">
                <Trash2 size={14} /> Remove pickup {i + 2}
              </button>
            )}
          </div>
        ))}
        {routeStopEdit && draft.stops.length < 9 && (
          <button type="button" onClick={() => setDraft((d) => ({ ...d, stops: [...d.stops, blankStop()] }))}
            className="ui-btn ui-btn-sm">
            <Plus size={14} /> Add a pickup
          </button>
        )}
        <div className="min-w-0">
          {routeLabelText("Delivery")}
          {routePlace("delivery")}
          {contactLine(draft.delivery_contact, draft.delivery_phone)}
        </div>
      </div>
    </Block>
  );

  /** R-521: the logistics person's way past a team that forgot to send a quoted load to book: Book anyway, while the owner
   *  allows it (Settings, on by default). The server stamps who did it, and With the team checks. */
  const canSkipTeam = !dealEdit && booking.status === "quoted" && booking.logistics_may_book !== false;
  const teamSkip = async () => {
    if (!confirm("Book anyway? Your team will see you logged it.")) return;
    await save({ status: "requested", override: true });
  };
  const teamBar = canSkipTeam && (
    <div className="rounded-xl bg-surface-2 px-4 py-3.5 space-y-2">
      <div className="text-[14px] font-medium text-ink">With the team</div>
      <p className="text-[13px] text-muted m-0">Waiting on your team to send this load to book.</p>
      <button type="button" onClick={teamSkip} disabled={saving} className={btnPrimary}>Book anyway</button>
    </div>
  );

  const quoteStep = (
    <div className="space-y-6">
      {teamBar}
      {lane && <div className="text-[13px] text-ink-2"><span className="text-muted">Lane</span> {lane}</div>}
      {routeSection}
      <RateCard by={{ bookingId: booking.id }} onOpenCarrier={(id) => setCarrierHost({ id })} />

      <Block title="Freight">
        {freightFields}
        <Field label="Equipment">
          <EquipmentSelect value={draft.equipment} onChange={(v) => set("equipment", v)} />
        </Field>
      </Block>

      <Block title="Quote">
        {noMoney ? (
          <p className="text-[12px] text-muted inline-flex items-center gap-1.5"><Lock size={14} />Quote amounts are hidden by your permissions.</p>
        ) : (
          <>
            {!costLocked && (
              <EclipseFreightRatesBox
                booking={booking}
                onPickRate={(rateDollars, _carrierName, noteLine) => {
                  setDraft((d) => ({
                    ...d,
                    cost: String(rateDollars),
                    quote_note: d.quote_note.trim() ? `${d.quote_note.trim()}\n${noteLine}` : noteLine,
                  }));
                  toast("Filled carrier cost and quote note from Eclipse");
                }}
              />
            )}
            <div className={g2}>
              <Field label="Carrier cost" hint={costErr ?? "What the carrier will charge. The quote is this plus the markup."}>
                {costLocked
                  ? <p className="h-9 flex items-center text-[13px] text-ink tabular-nums">{draft.cost.trim() ? fmtAmount(moneyValue(draft.cost) ?? 0) : "-"}</p>
                  : <NumberInput className={inp} value={draft.cost} placeholder="0.00" onValue={(_n, raw) => set("cost", raw)} />}
              </Field>
              <Field label="Markup %" hint={pctErr ?? (costLocked ? "Fixed once the load has gone to book." : pctEdit ? "Starts at the default. Change it for this load if you need to." : "Set by the owner. Your pay on this load is the markup.")}>
                {pctEdit
                  ? <NumberInput className={inp} value={draft.pct} placeholder="0" onValue={(_n, raw) => set("pct", raw)} />
                  : <p className="h-9 flex items-center text-[13px] text-ink tabular-nums">{draft.pct.trim() || "0"}%</p>}
              </Field>
            </div>
            {preview
              ? <div className="rounded-xl bg-surface-2 px-4 py-2.5 text-[14px] text-ink tabular-nums" role="status">Markup {fmtAmount(preview.markup)}, quote {fmtAmount(preview.quote)}</div>
              : <p className="text-[13px] text-muted m-0">Add the carrier cost to see the quote.</p>}
            <Field label="Quote note">
              <textarea className={area} value={draft.quote_note} onChange={(e) => set("quote_note", e.target.value)} placeholder="Anything the team should know about this quote" />
            </Field>
            {booking.quote_amount != null && booking.quote_cost == null && (
              <p className="text-[13px] text-muted m-0">
                Quoted at {fmtAmount(booking.quote_amount)}, from before the carrier cost and the markup were kept. Add the carrier cost to build it again.
              </p>
            )}
            {booking.quoted_at && (
              <p className="text-[13px] text-muted m-0">
                Quoted{booking.quoted_by_name ? ` by ${booking.quoted_by_name}` : ""} on {fmtDay(booking.quoted_at)}
                {booking.quote_amount != null ? ` at ${fmtAmount(booking.quote_amount)}` : ""}.
                {booking.markup_by_name && booking.markup_pct != null ? ` Markup of ${booking.markup_pct}% set by ${booking.markup_by_name}${booking.markup_at ? ` on ${fmtDay(booking.markup_at)}` : ""}.` : ""}
              </p>
            )}
            {booking.quote_invoiced_at && (
              <p className="text-[13px] text-success-ink m-0">
                On the invoice{booking.quote_invoiced_amount != null ? ` at ${fmtAmount(booking.quote_invoiced_amount)}` : ""} since {fmtDay(booking.quote_invoiced_at)}.
              </p>
            )}
            {/* R-465: the team always sees what the carrier cost, what was added, what the customer is quoted and what it really cost. */}
            {full && (() => {
              const bd = quoteBreakdown(booking);
              return (
                <dl className="grid grid-cols-2 min-[976px]:grid-cols-3 gap-x-4 gap-y-3 rounded-xl bg-surface-2 px-4 py-3.5" aria-label="Cost and markup">
                  <Figure
                    label="Load cost (in system)"
                    value={bd.loadCost != null ? fmtAmount(bd.loadCost) : "-"}
                    sub={bd.loadCostSource === "carrier_rate" ? "Carrier rate" : undefined}
                  />
                  <Figure label="Logistics markup" value={bd.markupAmount != null ? fmtAmount(bd.markupAmount) : "-"} sub={bd.markupPct != null ? `${bd.markupPct}%` : undefined} />
                  <Figure label="Quoted price" value={bd.quoteAmount != null ? fmtAmount(bd.quoteAmount) : "-"} />
                  {bd.carrierRateDiffers && bd.carrierRate != null && <Figure label="Carrier rate" value={fmtAmount(bd.carrierRate)} />}
                  {bd.invoicedAmount != null && <Figure label="On invoice" value={fmtAmount(bd.invoicedAmount)} />}
                  {booking.paid_amount != null && paidStateOf(booking) === "paid" && <Figure label="Amount paid" value={fmtAmount(booking.paid_amount)} />}
                  {actual && <Figure label="Actual cost" value={fmtAmount(actual.amount)} sub={actual.source === "paid" ? "The amount paid" : "The carrier rate"} />}
                </dl>
              );
            })()}
          </>
        )}
        {(atQuote || canPutQuoteOnInvoice(booking, { full, noMoney }) || (canLinkDeal && booking.quote_amount != null)) && (
          <div className="flex items-center gap-2 flex-wrap">
            {atQuote && !noMoney && <button type="button" onClick={() => save({ withQuote: true })} disabled={saving} className={btnPrimary}>Submit quote</button>}
            {canPutQuoteOnInvoice(booking, { full, noMoney }) && (
              <button type="button" onClick={() => setInvoiceSheet(true)} className={atQuote && !noMoney ? btnGhost : btnPrimary}>
                {isQuoteOnInvoice(booking) ? "Update on invoice" : "Put on the invoice"}
              </button>
            )}
            {canLinkDeal && booking.quote_amount != null && (
              <button type="button" onClick={() => { setDealError(""); setLinkingDeal(true); }} className={btnGhost}>
                <Link2 size={14} /> Link to a deal
              </button>
            )}
            {full && !ownLoad && booking.quote_amount != null && (
              <button type="button" onClick={() => setStep("invoice")} className="ui-link whitespace-nowrap">Open invoice step</button>
            )}
          </div>
        )}
        {atQuote && full && booking.status === "quote" && booking.quote_amount == null && (
          <p className="text-[13px] text-muted m-0">Waiting for logistics to quote it. You can fill in the booking details on the Book step meanwhile. They are stored here and not sent.</p>
        )}
      </Block>

      <Block title="Files">
        <PaperworkZones booking={booking} kinds={["other"]} onBooking={takeServerCopy} />
      </Block>
    </div>
  );

  /** The four things before a load goes to book, and the button. Only the team sends a load to book, and only while it is a quote. */
  const sendBar = full && atQuote && (
    <div>
      <div className="hsep" />
      <section className="pt-5 space-y-3.5">
      <h3 className="m-0 text-[16px] font-medium text-ink">Send to book</h3>
      <ul className="space-y-1 list-none m-0 p-0">
        {GATE_ITEMS.filter((g) => !ownLoad || g.key === "quote").map((g) => {
          const ok = !gate.missing.includes(g.key);
          return (
            <li key={g.key} className={`flex items-center gap-2.5 text-[14px] py-1 ${ok ? "text-ink" : "text-muted"}`}>
              <span className={`flex flex-shrink-0 ${ok ? "text-success-ink" : "text-faint"}`} aria-hidden>
                {ok ? <Check size={16} /> : <Circle size={16} />}
              </span>
              <span>{g.text}</span>
            </li>
          );
        })}
      </ul>
      {!gate.ok && <p className="text-[13px] text-muted m-0">{gate.reason}</p>}
      <div className="flex items-center gap-2.5 flex-wrap pt-1">
        <button type="button" onClick={sendToBook} disabled={!gate.ok || saving}
          className={btnPrimary}>
          <Send size={14} /> {gate.button}
        </button>
        {gate.canOverride && (
          <button type="button" onClick={bookAnyway} disabled={saving} className={btnGhost}>{BOOK_ANYWAY}</button>
        )}
        {!gate.ok && (
          <button type="button" onClick={reloadLoad} className="ui-link muted whitespace-nowrap">Check again</button>
        )}
      </div>
      </section>
    </div>
  );

  const invBd = quoteBreakdown(booking);
  const canInvoiceQuote = canPutQuoteOnInvoice(booking, { full, noMoney });
  const quoteOnInv = isQuoteOnInvoice(booking);

  const invoiceStep = (
    <div className="space-y-6">
      <Block title="Shipping on the invoice">
        {!noMoney && (invBd.loadCost != null || invBd.quoteAmount != null) && (
          <dl className="grid grid-cols-2 min-[976px]:grid-cols-3 gap-x-4 gap-y-3 rounded-xl bg-surface-2 px-4 py-3.5 m-0" aria-label="Load cost and quoted price">
            <Figure
              label="Load cost (in system)"
              value={invBd.loadCost != null ? fmtAmount(invBd.loadCost) : "-"}
              sub={invBd.carrierRateDiffers && invBd.carrierRate != null ? `Carrier rate ${fmtAmount(invBd.carrierRate)}` : undefined}
            />
            <Figure label="Logistics markup" value={invBd.markupAmount != null ? fmtAmount(invBd.markupAmount) : "-"} sub={invBd.markupPct != null ? `${invBd.markupPct}%` : undefined} />
            <Figure label="Quoted price" value={invBd.quoteAmount != null ? fmtAmount(invBd.quoteAmount) : "-"} />
          </dl>
        )}
        <div className="[&>*:first-child]:!shadow-none">
          <FlowRow done={booking.shipping_charge === "own" || quoteOnInv} title="Who pays for the shipping"
            actions={!noMoney && booking.status !== "cancelled" ? (
              <>
                {canInvoiceQuote && (
                  <button type="button" onClick={() => setInvoiceSheet(true)} className={btnPrimary}>
                    {quoteOnInv ? "Update on invoice" : "Put on the invoice"}
                  </button>
                )}
                {booking.shipping_charge === "own"
                  ? <button type="button" onClick={() => setCharge("")} disabled={choosing} className={btnGhost}>Charge the customer instead</button>
                  : !quoteOnInv && (
                    <button type="button" onClick={() => setCharge("own")} disabled={choosing} className={btnGhost}>We pay this shipping ourselves</button>
                  )}
              </>
            ) : undefined}>
            {booking.shipping_charge === "own"
              ? "We pay this shipping ourselves. The customer is not charged for it. Put the quote on the invoice to bill the customer instead."
              : quoteOnInv
                ? `On the invoice${invoiceNo ? ` ${invoiceNo}` : ""}${booking.quote_invoiced_amount != null ? ` at ${fmtAmount(booking.quote_invoiced_amount)}` : ""}${booking.quote_invoiced_at ? ` since ${fmtDay(booking.quote_invoiced_at)}` : ""}.`
                : booking.quote_amount == null
                  ? "Waiting for logistics to quote it. Then put the quote on the invoice, or pay the shipping ourselves."
                  : "Not decided yet. Put the quote on the invoice, or pay the shipping ourselves."}
          </FlowRow>

          {onInvoice && (
            <div className="rounded-xl bg-surface-2 px-4 py-3 text-[14px] text-ink flex items-center justify-between gap-3 flex-wrap animate-page-slide-in" role="status">
              <span>On invoice {onInvoice.invoice_number}. Review and send it.</span>
              <button type="button" onClick={openInvoice} className={`${btnGhost} flex items-center gap-1.5`}><ExternalLink size={12} /> Open the invoice</button>
            </div>
          )}

          <FlowRow done={!gate.missing.includes("sent")} title="Invoice sent"
            actions={invoiceNo || booking.deal ? (
              <button type="button" onClick={openInvoice} className={`${btnGhost} flex items-center gap-1.5`}><ExternalLink size={12} /> Open the invoice</button>
            ) : undefined}>
            {!gate.missing.includes("sent")
              ? `The invoice${invoiceNo ? ` ${invoiceNo}` : ""} has been sent.`
              : `The invoice${invoiceNo ? ` ${invoiceNo}` : ""} has not been sent yet.`}
          </FlowRow>

          <FlowRow done={!gate.missing.includes("paid") || overridden} title="Customer paid">
            {!gate.missing.includes("paid")
              ? "The customer has paid."
              : overridden
                ? `Sent to book before it was paid. Override by ${booking.book_override_by || "the team"}${booking.book_override_at ? ` on ${fmtDay(booking.book_override_at)}` : ""}.`
                : "The customer has not paid yet."}
          </FlowRow>
        </div>
      </Block>
      {sendBar}
    </div>
  );

  const bookStep = (
    <div className="space-y-6">
      {teamBar}
      {atQuote && (
        <p className="text-[13px] text-muted m-0">
          {full ? "Fill in the booking details any time. They are stored here and sent to logistics when you send the load to book." : "Your team sends the load to book. You can still fix an address or add details here."}
        </p>
      )}
      <Block title={draft.stops.length ? "Pickup 1" : "Pickup"}>
        {placeBlock("pickup")}
        <div className={g2}>
          {t("pickup_contact", "Contact")}
          {t("pickup_phone", "Phone")}
          {t("pickup_dock", "Dock door")}
          <Field label="Pickup number">
            <input className={inp} value={draft.pickup_number} onChange={(e) => setPickupNumber(e.target.value)} />
          </Field>
          <ConfirmCheck checked={draft.confirmed} hasNumber={draft.pickup_number.trim() !== ""} onChange={(v) => set("confirmed", v)}
            stamp={draft.confirmed === base.confirmed && draft.pickup_number.trim() === base.pickup_number.trim() ? confirmedStamp(booking.pickup_number_confirmed_by, booking.pickup_number_confirmed_at) : ""} />
          {t("pickup_date", "Appointment date", { type: "date", hint: dateHint("pickup") })}
          {t("pickup_appt_time", "Appointment time", { type: "time" })}
          {t("pickup_window", "Time window", { placeholder: "8 to 12" })}
          <Field label="Dock notes" wide>
            <textarea className={area} value={draft.pickup_notes} onChange={(e) => set("pickup_notes", e.target.value)} />
          </Field>
        </div>
      </Block>

      {draft.stops.map((x, i) => (
        <Block key={i} title={`Pickup ${i + 2}`}>
          {stopEdit ? (
            <div className={g2}>
              {stopInput(i, "name", "Company name")}
              {stopInput(i, "address", "Address")}
            </div>
          ) : (
            <Place name={x.name} address={x.address} canNames={booking.can_see_names} canAddr={booking.can_see_addresses} />
          )}
          <div className={g2}>
            {stopInput(i, "contact", "Contact")}
            {stopInput(i, "phone", "Phone")}
            {stopInput(i, "dock", "Dock door")}
            <Field label="Pickup number">
              <input className={inp} value={x.pickup_number ?? ""} onChange={(e) => setStopNumber(i, e.target.value)} />
            </Field>
            <ConfirmCheck checked={!!x.confirmed} hasNumber={(x.pickup_number ?? "").trim() !== ""}
              onChange={(v) => setDraft((d) => ({ ...d, stops: d.stops.map((s, j) => (j === i ? { ...s, confirmed: v } : s)) }))}
              stamp={base.stops[i] && !!base.stops[i].confirmed === !!x.confirmed ? confirmedStamp(base.stops[i].confirmed_by, base.stops[i].confirmed_at) : ""} />
            {stopInput(i, "window", "Time window")}
            <Field label="Dock notes" wide>
              <textarea className={area} value={x.notes} onChange={(e) => setStop(i, "notes", e.target.value)} />
            </Field>
          </div>
          {stopEdit && (
            <button type="button" onClick={() => setDraft((d) => ({ ...d, stops: d.stops.filter((_, j) => j !== i) }))}
              className="ui-btn ui-btn-sm">
              <Trash2 size={14} /> Remove pickup {i + 2}
            </button>
          )}
        </Block>
      ))}
      {stopEdit && draft.stops.length < 9 && (
        <button type="button" onClick={() => setDraft((d) => ({ ...d, stops: [...d.stops, blankStop()] }))}
          className="ui-btn ui-btn-sm">
          <Plus size={14} /> Add a pickup
        </button>
      )}

      <Block title="Delivery">
        {placeBlock("delivery")}
        <div className={g2}>
          {t("delivery_contact", "Contact")}
          {t("delivery_phone", "Phone")}
          {t("delivery_dock", "Dock door")}
          {t("delivery_window", "Time window", { placeholder: "Around 2 pm" })}
          {t("delivery_date", "Appointment date", { type: "date", hint: dateHint("delivery") })}
          {t("delivery_appt_time", "Appointment time", { type: "time" })}
          <Field label="Delivery notes" wide>
            <textarea className={area} value={draft.delivery_notes} onChange={(e) => set("delivery_notes", e.target.value)} />
          </Field>
        </div>
      </Block>

      <Block title="Carrier">
        <RateCard by={{ bookingId: booking.id }} onOpenCarrier={(id) => setCarrierHost({ id })} />
        {!noMoney && (atQuote || !draft.carrier.trim()) && (
          <EclipseFreightRatesBox
            booking={booking}
            onPickRate={(rateDollars, carrierName, noteLine) => {
              setDraft((d) => {
                const hit = carriers && !carriersError ? carrierByName(carrierName, carriers) : null;
                return {
                  ...d,
                  rate: String(rateDollars),
                  carrier: d.carrier.trim() ? d.carrier : carrierName,
                  carrier_id: d.carrier.trim() ? d.carrier_id : hit ? hit.id : "",
                  notes: d.notes.trim() ? `${d.notes.trim()}\n${noteLine}` : noteLine,
                };
              });
              toast("Filled carrier rate from Eclipse");
            }}
          />
        )}
        <div className={g2}>
          <Field label="Carrier">
            <CarrierPicker value={draft.carrier} carrierId={draft.carrier_id} carriers={carrierList} canEdit={canEditCarrier}
              onType={setCarrier} onPick={pickCarrier} onSave={(name) => setCarrierHost({ seedName: name })} onOpen={(id) => setCarrierHost({ id })} />
            {fillOffer.length > 0 && <div className="mt-1.5"><CarrierFillButton offers={fillOffer} onFill={fillCarrier} /></div>}
          </Field>
          {savedCarrier && <div className="col-span-full min-w-0"><CarrierFactsList carrier={savedCarrier} /></div>}
          {noMoney ? (
            <Field label="Carrier rate"><p className="text-[12px] text-muted inline-flex items-center gap-1 h-9"><Lock size={14} />Hidden by your permissions</p></Field>
          ) : (
            <Field label="Carrier rate" hint={rateErr ?? "What the carrier is expected to charge."}>
              <NumberInput className={inp} value={draft.rate} placeholder="0.00" onValue={(_n, raw) => set("rate", raw)} />
            </Field>
          )}
          {t("broker", "Broker")}
          <Field label="Equipment">
            <EquipmentSelect value={draft.equipment} onChange={(v) => set("equipment", v)} />
          </Field>
          <Field label="Service">
            <select className={inp} value={draft.service} onChange={(e) => set("service", e.target.value)}>
              {SERVICES.map((s) => <option key={s} value={s}>{s || "Not set"}</option>)}
              {draft.service && !SERVICES.includes(draft.service) && <option value={draft.service}>{draft.service}</option>}
            </select>
          </Field>
          {t("bol", "BOL number")}
          {t("pro", "PRO number")}
          {t("reference", "Carrier reference")}
          {t("tracking_url", "Tracking link", { wide: true, placeholder: "https://" })}
          {t("driver_name", "Driver name")}
          {t("driver_phone", "Driver phone")}
          {t("truck_number", "Truck number")}
          {t("trailer_number", "Trailer number")}
        </div>
      </Block>

      <Block title="Notes">
        <textarea className={area} value={draft.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Anything else worth writing down" />
      </Block>

      {sendBar}
    </div>
  );

  const pickupStep = (
    <div className="space-y-6">
      <Block title="Pickup">
        <Place name={draft.pickup_name} address={draft.pickup_address} canNames={booking.can_see_names} canAddr={booking.can_see_addresses} />
        <div className="grid grid-cols-2 gap-x-3 gap-y-4">
          <div className="min-w-0 space-y-3">
            <div className="text-[13px] font-medium text-ink">Appointment</div>
            {t("pickup_date", "Date", { type: "date", hint: dateHint("pickup") })}
            {t("pickup_appt_time", "Time", { type: "time" })}
          </div>
          <div className="min-w-0 space-y-3">
            <div className="text-[13px] font-medium text-ink">Actual</div>
            <Field label="Date" hint="Filling this in moves the load to On the way.">
              <input className={inp} type="date" value={draft.picked_up_at} max={localDay()} disabled={dayLocked} onChange={(e) => setActual("picked_up_at", e.target.value)} />
            </Field>
            {t("picked_up_time", "Time", { type: "time" })}
          </div>
        </div>
        {draft.stops.length > 0 && (
          <p className="text-[13px] text-muted m-0">Pickup times for the other {draft.stops.length === 1 ? "stop" : "stops"} are on the Book step.</p>
        )}
      </Block>
    </div>
  );

  const deliveryStep = (
    <div className="space-y-6">
      <Block title="Delivery">
        <Place name={draft.delivery_name} address={draft.delivery_address} canNames={booking.can_see_names} canAddr={booking.can_see_addresses} />
        <div className="grid grid-cols-2 gap-x-3 gap-y-4">
          <div className="min-w-0 space-y-3">
            <div className="text-[13px] font-medium text-ink">ETA or appointment</div>
            {t("delivery_date", "Date", { type: "date", hint: dateHint("delivery") })}
            {t("delivery_appt_time", "Time", { type: "time" })}
            {t("delivery_window", "Window", { placeholder: "Around 2 pm" })}
          </div>
          <div className="min-w-0 space-y-3">
            <div className="text-[13px] font-medium text-ink">Actual</div>
            <Field label="Date" hint="Filling this in moves the load to Delivered.">
              <input className={inp} type="date" value={draft.delivered_at} max={localDay()} disabled={dayLocked} onChange={(e) => setActual("delivered_at", e.target.value)} />
            </Field>
            {t("delivered_time", "Time", { type: "time" })}
          </div>
        </div>
        <Field label="Delivery notes">
          <textarea className={area} value={draft.delivery_notes} onChange={(e) => set("delivery_notes", e.target.value)} />
        </Field>
      </Block>
      <Block title="Paperwork">
        <EclipsePodHarvesterBox booking={booking} onApplied={() => void reloadLoad()} />
        <PaperworkZones booking={booking} kinds={["pod"]} onBooking={takeServerCopy} />
      </Block>
      {track && (
        <Block title="Tracking">
          <div className="rounded-xl bg-surface-2 px-4 py-2.5 text-[14px] text-ink-2">
            {[track.carrier, track.status || track.stage, track.last_location].filter(Boolean).join(", ") || "Waiting for the carrier's first update"}
            {track.last_update_at ? <span className="text-muted">{" "}(updated {fmtDay(track.last_update_at)})</span> : null}
          </div>
        </Block>
      )}
    </div>
  );

  /** R-470: the load's payment in words. Everyone who can open the load reads it; only the team gets the buttons. */
  const paymentRow = (
    <div className="min-w-0">
      <dt className="ui-label">Payment</dt>
      <dd><PaidSummary b={{ ...booking, pay_due_date: draft.pay_due_date }} today={localDay()} /></dd>
    </div>
  );

  const payStep = (
    <div className="space-y-6">
      <Block title="Paperwork">
        <EclipsePodHarvesterBox booking={booking} onApplied={() => void reloadLoad()} />
        <PaperworkZones booking={booking} kinds={["bol", "pod", "carrier_invoice", "other"]} onBooking={takeServerCopy} />
      </Block>

      <Block title="Carrier payment">
        {booking.shipping_billed != null && (
          <div className="rounded-xl bg-surface-2 px-4 py-2.5 text-[14px]">
            <span className="text-muted">Charged to the customer for shipping:</span>{" "}
            <span className="font-medium text-ink tabular-nums">{fmtAmount(booking.shipping_billed)}</span>
            {(booking.trucks_on_deal ?? 0) > 1 && (
              <div className="text-[12px] text-muted mt-0.5">for the {booking.trucks_on_deal} trucks on this shipment</div>
            )}
          </div>
        )}
        {noMoney ? (
          <>
            <p className="text-[12px] text-muted inline-flex items-center gap-1.5"><Lock size={14} />Shipping amounts are hidden by your permissions.</p>
          </>
        ) : (
          <>
            <div className={g2}>
              <Field label="Carrier rate" hint={rateErr ?? "What the carrier is expected to charge."}>
                <NumberInput className={inp} value={draft.rate} placeholder="0.00" onValue={(_n, raw) => set("rate", raw)} />
              </Field>
              {invoiced
                ? t("pay_due_date", "Pay due date", { type: "date", hint: "When the carrier has to be paid." })
                : <Field label="Pay due date" hint="It starts when the carrier invoice is attached."><div className="h-9 flex items-center text-[13px] text-muted">No due date yet</div></Field>}
            </div>
            <dl className="rounded-xl bg-surface-2 px-4 py-3 text-[14px] space-y-2">
              <div className="min-w-0">
                <dt className="ui-label">How the carrier gets paid</dt>
                <dd className="text-ink break-words flex items-center gap-2 flex-wrap">
                  <span>{payMethodLabel(booking.carrier_pay_method) || booking.carrier_pay_method || "-"}</span>
                  {booking.carrier_id
                    ? canEditCarrier && <button type="button" onClick={() => setCarrierHost({ id: booking.carrier_id, edit: true })} className="ui-link">Edit carrier</button>
                    : <span className="text-[13px] text-muted">Pick the carrier on the Book step.</span>}
                </dd>
              </div>
              {paymentRow}
            </dl>
            <PaidButtons state={paidStateOf(booking)} bankLinked={booking.bank_linked} amount={booking.paid_amount} canLink={canLink} canChange={canChangePaid} target={payFor} controls={paidControls} />
          </>
        )}
      </Block>

      {((booking.bols?.length ?? 0) > 0 || canEditCarrier) && (
        <Block title="BOLs for this load">
          <div className="flex items-center gap-1.5 flex-wrap">
            {(booking.bols ?? []).map((x) => (
              <button key={x.id} type="button" onClick={() => leaveFor(() => openLogisticsHit({ kind: "BOL", id: x.id }))} title="Open this BOL"
                className="ui-btn ui-btn-sm tabular-nums">{x.number}</button>
            ))}
            {canEditCarrier && (
              <button type="button" onClick={() => leaveFor(() => startBolFromLoad(booking.id))}
                className="ui-btn ui-btn-sm whitespace-nowrap">Make a BOL from this load</button>
            )}
          </div>
        </Block>
      )}
    </div>
  );

  const stepBody: Record<LoadSection, ReactNode> = { quote: quoteStep, invoice: full ? invoiceStep : null, book: bookStep, pickup: pickupStep, delivery: deliveryStep, pay: payStep };
  const goStage = (k: StageKey) => setStep(sectionOfStage(k, full));

  // The page covers the content area (the sidebar stays): it is put into <main>, which is the positioned box
  // that area lives in. Outside the app (a test page) there is no <main> and it covers the window.
  const host = typeof document !== "undefined" ? document.querySelector("main") : null;

  const page = (
    <>
      <div
        role="dialog" aria-modal="true" aria-label={`Booking ${loadNumber(booking)}`}
        className={`${host ? "absolute" : "fixed"} inset-0 z-40 bg-surface flex flex-col animate-fade-in`}
      >
        <div ref={body} className="flex-1 min-h-0 overflow-y-auto">
          <div className="max-w-[1120px] mx-auto w-full px-8 pt-8 pb-6">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 mb-[18px]">
              <button type="button" onClick={tryClose} className="ui-btn">
                <ArrowLeft size={14} /> Back to loads
              </button>
              <span className="text-[14px] text-muted">Logistics, Loads, {loadNumber(booking)}</span>
            </div>
            <header className="flex items-start justify-between gap-3.5 flex-wrap">
              <div className="min-w-0">
                <h1 className="m-0 text-[20px] font-medium leading-7 text-ink tabular-nums">{loadNumber(booking)}</h1>
                {route && <div className="text-[16px] text-ink mt-1">{route}</div>}
                {full && booking.deal && (
                  <div className="text-[14px] text-muted mt-1.5 min-w-0">
                    {booking.deal.invoice_number || "Deal"}{booking.deal.client_name ? ` for ${booking.deal.client_name}` : ""}
                    {!booking.standalone && !booking.buy && (
                      <button type="button" onClick={openDeal} className="ui-link muted ml-2.5">Open the deal</button>
                    )}
                  </div>
                )}
                {booking.buy && (
                  <div className="text-[14px] text-muted mt-1.5 min-w-0">
                    {full
                      ? <button type="button" onClick={openBuy} title="Open the buy in Deal Flow, Inventory"
                          className="ui-link text-left">{buyLabelOf(booking)}</button>
                      : <span className="text-ink">{buyLabelOf(booking)}</span>}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-3 flex-wrap">
                <FreightStatusPill status={draft.status} logistics={lg} />
                {isHot(booking) && <UrgentPill />}
                {unconfirmed && <PickupNumberPill />}
                <label className="flex items-center gap-2 text-[13px] text-ink cursor-pointer whitespace-nowrap">
                  <input type="checkbox" checked={draft.urgent} onChange={(e) => set("urgent", e.target.checked)} className="w-4 h-4 accent-ink" />
                  Urgent
                </label>
                <select aria-label="Status" value={draft.status} onChange={(e) => pickStatus(e.target.value as FreightStatus)}
                  className="h-[34px] w-[150px] rounded-[10px] border border-line-3 bg-transparent text-[13px] text-ink px-2 focus:outline-none focus:border-ink">
                  {STATUS_ORDER.map((s) => {
                    const portalBookOk = !!booking.is_customer_portal && (!booking.portal_require_payment || !!booking.customer_paid) && booking.quote_amount != null;
                    const allowed = statusAllowed(s, booking.status, dealEdit || portalBookOk, booking.logistics_may_book !== false);
                    return <option key={s} value={s} disabled={s !== draft.status && !allowed}>{statusWord(s, lg)}</option>;
                  })}
                </select>
              </div>
            </header>
            {dayLocked && <p className="text-[13px] text-muted text-right mt-2 mb-0" role="status">{QUOTE_STAGE_DAYS}</p>}

            {/* R-475: the rate confirmation, at the top; ready or not complete (from what is saved: the PDF prints that). */}
            <div role="status" className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 rounded-xl bg-surface-2 px-4 py-3 mt-[18px]">
              <FileText size={18} className="flex-shrink-0 text-muted" />
              <div className="min-w-[240px] flex-1">
                <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
                  Rate confirmation <StatusPill tone={rateConReady ? "success" : "warning"}>{rateConReady ? "Ready" : "Not complete"}</StatusPill>
                </div>
                <div className="text-[13px] mt-0.5 text-muted">{rateConLine(rateConGaps)}</div>
              </div>
              <button type="button" onClick={exportRateCon} disabled={rateBusy} title="A PDF for the carrier: this load, the rate and where to send freight bills"
                className={`flex-shrink-0 ${btnPrimary}`}>
                <FileText size={14} /> {rateBusy ? "Making the PDF..." : "Export PDF"}
              </button>
            </div>

            {booking.is_customer_portal && (
              <CustomerPortalBanner booking={booking} canPay={mayPay} noMoney={noMoney} onUpdated={takeServerCopy} />
            )}

            <div className="mt-3.5">
              <LoadTracker stages={stages} onGo={goStage} />
            </div>

            <div className="mt-4">
              <Tabs label="Sections" value={here} onChange={(k) => setStep(k as LoadSection)} tabs={sections.map((s) => ({ id: s.key, label: s.label }))} />
            </div>

            <div className="max-w-[1000px] pt-[22px] pb-6 space-y-6">
              <BookingMessage booking={booking} />
              {full && atQuote && paid && !ownLoad && (
                <div className="text-[14px] text-success-ink" role="status">{PAID_BANNER}</div>
              )}

              {isHot(booking) && (
                <div className="rounded-xl bg-surface-2 px-4 py-3 text-[14px] text-ink" role="status">
                  <span className="font-medium text-danger-ink">Urgent.</span> {booking.status === "quote" ? "Quote this one first." : "Book this truck first."}
                  {booking.pickup_date && <> Pickup {booking.pickup_date === localDay() ? "today" : fmtDay(booking.pickup_date)}{booking.pickup_window ? `, ${booking.pickup_window}` : ""}.</>}
                </div>
              )}

              {booking.request_note.trim() && (
                <div className="rounded-xl px-4 py-3.5" style={{ boxShadow: "inset 3px 0 0 rgb(var(--c-line-3)), 0 0 0 1px rgb(var(--c-line))" }}>
                  <div className="ui-label mb-1">
                    Note{booking.created_by_name ? ` from ${booking.created_by_name}` : " with the request"}
                  </div>
                  <div className="text-[14px] leading-[1.5] text-ink whitespace-pre-wrap break-words">{booking.request_note}</div>
                </div>
              )}

              <div key={here} className="animate-page-slide-in">{stepBody[here]}</div>

              <div className="text-[12px] text-muted">
                {booking.updated_by_name ? `Last changed by ${booking.updated_by_name}` : booking.created_by_name ? `Sent by ${booking.created_by_name}` : ""}
                {booking.updated_at ? ` ${fmtDay(booking.updated_at)}` : ""}
              </div>
            </div>
          </div>
        </div>

        {/* Pinned: save never scrolls away. */}
        <div className="bg-surface px-8 py-3.5 flex-shrink-0" style={{ boxShadow: "inset 0 1px 0 rgb(var(--c-line))" }}>
          <div className="max-w-[1120px] mx-auto w-full space-y-2">
            {error && <div className="text-[13px] text-danger-ink" role="alert">{error}</div>}
            <div className="flex items-center gap-2 flex-wrap">
              {/* While the team fills the freight in, the team adds the trucks (the logistics person could not fill a new one). */}
              {!freightLocked && (dealEdit || !isQuoteStage(booking.status)) && (
              <button type="button" onClick={addTruck} className="ui-btn ui-btn-sm border-transparent text-muted">
                <Plus size={14} /> Add another truck
              </button>
              )}
              {full && (
                <>
                  {!booking.standalone && <button type="button" onClick={buying ? openBuy : openDeal}
                    className="ui-btn ui-btn-sm border-transparent text-muted">
                    <ExternalLink size={14} /> {buying ? "Open the buy" : "Open the deal"}
                  </button>}
                  {canLinkDeal && <button type="button" onClick={() => { setDealError(""); setLinkingDeal(true); }}
                    className="ui-btn ui-btn-sm border-transparent text-muted">
                    <Link2 size={14} /> Link to a deal
                  </button>}
                  {canUnlinkDeal && <>
                    <button type="button" onClick={() => { setDealError(""); setLinkingDeal(true); }} disabled={dealBusy}
                      className="ui-btn ui-btn-sm border-transparent text-muted">
                      <Link2 size={14} /> Move to another deal
                    </button>
                    <button type="button" onClick={unlinkDeal} disabled={dealBusy}
                      className="ui-btn ui-btn-sm border-transparent text-muted">
                      <Unlink size={14} /> Take it off this deal
                    </button>
                  </>}
                  <button type="button" onClick={remove}
                    className="ui-btn ui-btn-sm border-transparent text-muted hover:!text-danger-ink">
                    <Trash2 size={14} /> Remove booking
                  </button>
                </>
              )}
              <button type="button" onClick={() => save()} disabled={!dirty || saving} className={`ml-auto ${btnPrimary}`}>
                {saving ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      </div>
      {carrierHost && (
        <CarrierHost id={carrierHost.id} edit={carrierHost.edit} seedName={carrierHost.seedName} onClose={() => setCarrierHost(null)} onChanged={reloadCarriers}
          onSaved={(c) => { if (!carrierHost.id) pickCarrier(c); }} />
      )}
      {paidControls.sheet}
      {dayAsk && (
        <ActualDaysSheet
          to={dayAsk.to} askPickup={dayAsk.pickup} askDelivery={dayAsk.delivery}
          pickup0={draft.picked_up_at || pastDay(draft.pickup_date, localDay())}
          delivery0={draft.delivered_at || pastDay(draft.delivery_date, localDay())}
          pickedUpAt={draft.picked_up_at} today={localDay()}
          onClose={() => setDayAsk(null)}
          onDone={(days) => { setDayAsk(null); setDraft((d) => ({ ...d, ...pickStatusFields(actualsOf(d), dayAsk.to), ...days })); }}
        />
      )}
      {linkingDeal && (
        <LinkDealSheet
          busy={dealBusy}
          error={dealError}
          excludeId={booking.deal?.id}
          title={booking.deal ? "Move to another deal" : "Link to a deal"}
          subtitle={booking.deal
            ? `The load moves to that deal's Deal Flow and keeps its quote, carrier and days.${oldInvoiceNote}`
            : undefined}
          onClose={() => setLinkingDeal(false)}
          onPick={(d) => void setDeal(d.id, `${booking.deal ? "Moved" : "Linked"} to ${dealLinkLabel(d)}`)}
        />
      )}
      {invoiceSheet && (
        <InvoiceLineSheet
          booking={booking}
          initial={moneyText(booking.quote_amount)}
          onClose={() => setInvoiceSheet(false)}
          onDone={async (r) => {
            setInvoiceSheet(false);
            setOnInvoice(r);
            toast(`On invoice ${r.invoice_number}`);
            // The load now says it is on the invoice. A failed refresh is not worth an error: the invoice is done.
            try { takeServerCopy(await api.logistics.get(booking.id)); } catch { /* the banner above already says it */ }
          }}
        />
      )}
    </>
  );
  return host ? createPortal(page, host) : page;
}

/** Freight Customer Portal banner on outside customer loads: contact info, payment status, and admin payment controls. */
function CustomerPortalBanner({ booking, canPay, noMoney, onUpdated }: {
  booking: FreightBooking; canPay: boolean; noMoney: boolean; onUpdated: (b: FreightBooking) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [amt, setAmt] = useState(() => (booking.quote_amount != null ? String(booking.quote_amount) : ""));
  const [method, setMethod] = useState("Wire");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const markPaid = async () => {
    setBusy(true);
    try {
      const parsed = amt.trim() ? Number(amt.replace(/[$,]/g, "")) : booking.quote_amount;
      const updated = await api.logistics.setCustomerPayment(booking.id, {
        paid: true,
        amount: parsed != null && !isNaN(parsed) ? parsed : booking.quote_amount,
        method: method.trim(),
        note: note.trim(),
      });
      toast("Customer payment recorded");
      setEditing(false);
      onUpdated(updated);
    } catch (e) {
      toast(String(e), "error");
    }
    setBusy(false);
  };

  const undoPaid = async () => {
    if (!confirm("Undo customer payment? This marks the load unpaid again.")) return;
    setBusy(true);
    try {
      const updated = await api.logistics.setCustomerPayment(booking.id, { paid: false });
      toast("Customer payment cleared");
      onUpdated(updated);
    } catch (e) {
      toast(String(e), "error");
    }
    setBusy(false);
  };

  const who = [booking.customer_company, booking.customer_name, booking.customer_email, booking.customer_phone].filter(Boolean).join(" · ");
  return (
    <div className="rounded-xl border border-line bg-surface-2 px-4 py-3 mt-3 space-y-2">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[14px] font-medium text-ink">Customer load</span>
            {!noMoney && (booking.customer_paid ? (
              <StatusPill tone="success">
                Paid{booking.customer_paid_amount != null ? ` ${fmtAmount(booking.customer_paid_amount)}` : ""}
                {booking.customer_paid_at ? ` · ${fmtDay(booking.customer_paid_at)}` : ""}
              </StatusPill>
            ) : (
              <StatusPill tone="warning">
                {booking.portal_require_payment ? "Payment required before booking" : "Awaiting customer payment"}
              </StatusPill>
            ))}
          </div>
          {who && <div className="text-[13px] text-muted mt-0.5 break-words">{who}</div>}
          {!noMoney && booking.customer_paid && (booking.customer_paid_method || booking.customer_paid_note) && (
            <div className="text-[12.5px] text-muted mt-0.5">
              {[booking.customer_paid_method && `Paid via ${booking.customer_paid_method}`, booking.customer_paid_note].filter(Boolean).join(" · ")}
            </div>
          )}
        </div>
        {canPay && !editing && (
          <div className="flex items-center gap-2 flex-shrink-0">
            {booking.customer_paid ? (
              <button type="button" onClick={undoPaid} disabled={busy} className={btnGhost}>Undo paid</button>
            ) : (
              <button type="button" onClick={() => { setAmt(booking.quote_amount != null ? String(booking.quote_amount) : ""); setEditing(true); }} disabled={busy} className={btnPrimary}>
                Mark customer paid
              </button>
            )}
          </div>
        )}
      </div>
      {canPay && editing && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-line">
          <input className={inp} placeholder="Amount ($)" value={amt} onChange={(e) => setAmt(e.target.value)} aria-label="Customer payment amount" />
          <input className={inp} placeholder="Method (Wire, Zelle, ACH)" value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Payment method" />
          <input className={inp} placeholder="Note / reference (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Payment note" />
          <div className="sm:col-span-3 flex items-center gap-2">
            <button type="button" onClick={markPaid} disabled={busy} className={btnPrimary}>{busy ? "Saving..." : "Confirm paid"}</button>
            <button type="button" onClick={() => setEditing(false)} disabled={busy} className={btnGhost}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

