import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { ChevronRight, FileText, Search } from "lucide-react";
import { api, type CarrierPayResponse, type CarrierPayRow, type PaidState } from "../lib/api";
import { fmtAmount, localDay } from "../lib/format";
import {
  OPEN_LOAD_KEY, PAY_METHODS, UNDO_PAID_PATCH, carrierPayCandidates, encodeOpenLoad, linkAmountCheck, linkAmountStart, linkRateStart, payActions, payDue, payMethodLabel,
  toPaySummary, type BankCandidate,
} from "../lib/logisticsCarriers";
import { fmtDayLabel, paidStateOf, paidView, type LoadStep, type PaidFacts, type PaidView } from "../lib/logisticsLoad";
import { useNetsyncApplied } from "../lib/useNetsyncApplied";
import { useSessionMe } from "../lib/useSessionMe";
import { openBuyInDealFlow } from "../lib/buyLoads";
import { canAttachPayments } from "../lib/logisticsCarriers";
import { LogisticsModal, modalGhost, modalPrimary } from "./LogisticsCarriers";
import NumberInput from "./NumberInput";
import PdfPages from "./PdfPages";
import StatusPill from "./StatusPill";
import { toast } from "./Toast";

// R-459: paying the carriers, from the admin side. Logistics books the truck and files the paperwork; the
// team sees who is owed and who has been paid here, and the only way a load becomes paid is by linking the bank
// transaction that moved the money (R-470: nobody types an amount paid), so every deal is tracked to the last
// dollar. The same rows feed the Bills screen's "Carriers to pay" section. Only someone who may pay opens any of
// this; the server checks it too.

const REFRESH_MS = 30_000;
const inp =
  "border border-line-3 px-3 h-9 rounded-lg text-[14px] w-full bg-transparent text-ink placeholder-faint " +
  "focus:outline-none focus:border-ink transition-colors disabled:opacity-60";

/** Open a load on a step from another screen: stash it, switch to Logistics, and tell a Logistics screen that
 *  is already open (the same stash-then-switch handoff `invoices_open_id` uses). */
export function openLoadInLogistics(bookingId: string, step?: LoadStep) {
  try { localStorage.setItem(OPEN_LOAD_KEY, encodeOpenLoad(bookingId, step)); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "logistics" }));
  window.dispatchEvent(new CustomEvent("logistics-open-load"));
}

/** The rows, read now and again on a timer, on focus and when a sync lands. Nothing is asked unless `enabled`. */
export function useCarrierPay(enabled: boolean) {
  const [data, setData] = useState<CarrierPayResponse | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    if (!enabled) return;
    try { setData(await api.logistics.carrierPay.list(60)); setError(""); }
    catch (e) { setError(String(e)); setData((d) => d ?? { to_pay: [], to_link: [], paid: [] }); }
  }, [enabled]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(reload, REFRESH_MS);
    window.addEventListener("focus", reload);
    return () => { window.clearInterval(id); window.removeEventListener("focus", reload); };
  }, [enabled, reload]);
  useNetsyncApplied(reload);
  return { data, error, reload };
}

// ─── Paid means linked to the bank (R-470) ────────────────────────────────

/** The load a payment control acts on. `rate` is the carrier rate and `linked` what a part-linked load already has linked
 *  to the bank, for the amount a link opens with (the rest of the rate). */
export interface PayTarget {
  bookingId: string; label: string; rate: number | null; linked?: number | null;
  /** R-551: a truck that brings a buy in: its payment is the buy's shipping in, not a line on a deal. */
  buy?: boolean;
  /** R-588: a load with no deal and no buy: there is no bank row to link, so the team marks it paid. */
  standalone?: boolean;
}

/** The bank rows that look like this payment (money out, with money left on it, around the pay day). Picking one
 *  asks for the amount to book on this load, then books it against the deal as shipping and marks the load paid.
 *  This is the only way a load becomes paid. */
export function LinkBankSheet({ target, onClose, onDone }: { target: PayTarget; onClose: () => void; onDone: () => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<BankCandidate[] | null>(null);
  const [err, setErr] = useState("");
  const [picked, setPicked] = useState<BankCandidate | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let dead = false;
    const id = window.setTimeout(() => {
      api.logistics.carrierPay.candidates(target.bookingId, q)
        .then((r) => { if (!dead) { setRows(carrierPayCandidates(r)); setErr(""); } })
        .catch((e) => { if (!dead) { setErr(String(e)); setRows((prev) => prev ?? []); } });
    }, q.trim() ? 250 : 0);
    return () => { dead = true; window.clearTimeout(id); };
  }, [target.bookingId, q]);

  const pick = (c: BankCandidate) => {
    const start = linkAmountStart(c, linkRateStart(target.rate, target.linked));
    setPicked(c); setAmount(start == null ? "" : String(start)); setErr("");
  };
  const go = async () => {
    if (!picked) return;
    const r = linkAmountCheck(amount, picked.free);
    if ("error" in r) { setErr(r.error); return; }
    setBusy(true); setErr("");
    try { await api.logistics.carrierPay.link(target.bookingId, picked.txnId, r.amount); toast("Linked to the bank payment"); onDone(); }
    catch (e) { setErr(String(e)); setBusy(false); }
  };

  return (
    <LogisticsModal title="Link bank payment" sub={target.label} wide onClose={onClose}
      footer={picked
        ? <>
            <button onClick={() => { setPicked(null); setErr(""); }} disabled={busy} className={modalGhost}>Back</button>
            <button onClick={go} disabled={busy} className={modalPrimary}>{busy ? "Linking..." : "Link payment"}</button>
          </>
        : <button onClick={onClose} className={modalPrimary}>Close</button>}>
      {picked ? (
        <>
          <div className="rounded-xl bg-surface-2 px-4 py-3 min-w-0">
            <div className="flex items-baseline gap-3 min-w-0">
              <div className="text-[14px] text-ink truncate min-w-0 flex-1">{picked.who || picked.memo || "Bank payment"}</div>
              {picked.amount != null && <span className="text-[14px] tabular-nums font-medium text-ink flex-shrink-0">{fmtAmount(picked.amount)}</span>}
            </div>
            <div className="text-[12px] text-muted truncate">{[fmtDayLabel(picked.day), picked.who && picked.memo ? picked.memo : ""].filter(Boolean).join(" · ")}</div>
          </div>
          <div className="min-w-0">
            <label className="block ui-label mb-1.5">Amount to link to this load</label>
            <NumberInput className={inp} value={amount} placeholder="0.00" autoFocus onValue={(_n, raw) => setAmount(raw)} />
            <div className="text-[12px] text-faint mt-1.5 leading-[1.4]">
              {[
                picked.free != null ? `${fmtAmount(picked.free)} free on this payment.` : "",
                target.rate != null ? `Carrier rate ${fmtAmount(target.rate)}.` : "",
                target.linked != null && target.linked > 0.005 ? `${fmtAmount(target.linked)} already linked.` : "",
              ].filter(Boolean).join(" ")}
              {target.buy
                ? " Linking marks this truck paid and counts the amount in the buy's shipping in."
                : " Linking books this amount on the deal as shipping and marks the load paid."}
            </div>
          </div>
        </>
      ) : (
        <>
          <p className="text-[13px] text-muted m-0">
            Money that left the account in the last few months and is not fully booked yet. Pick the payment that went to this carrier.
          </p>
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search an amount or words" aria-label="Search bank payments"
              className={`${inp} pl-8`} />
          </div>
          {rows === null ? <p className="text-[14px] text-muted m-0">Looking...</p> : rows.length === 0 ? (
            <p className="text-[14px] text-ink-2 m-0">{err ? "" : q.trim() ? "No bank payment matches that." : "No bank payment to link yet. It shows up here once the money leaves the account, pending or posted."}</p>
          ) : (
            <div>
              {rows.map((c) => (
                <div key={c.txnId} className="flex items-center gap-3 px-2 py-3 min-w-0 rounded-lg transition-colors duration-[130ms] hover:bg-surface-2" style={{ boxShadow: "inset 0 1px 0 rgb(var(--c-line))" }}>
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] text-ink truncate">{c.who || c.memo || "Bank payment"}</div>
                    <div className="text-[12px] text-muted truncate">
                      {[fmtDayLabel(c.day), c.who && c.memo ? c.memo : "", c.method, c.reason].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div className="text-right flex-shrink-0">
                    {c.amount != null && <div className="text-[14px] tabular-nums font-medium text-ink">{fmtAmount(c.amount)}</div>}
                    {c.free != null && <div className="text-[12px] tabular-nums text-muted">{fmtAmount(c.free)} {c.linked ? "on this deal" : "free on it"}</div>}
                  </div>
                  <button onClick={() => pick(c)}
                    className="ui-btn ui-btn-sm whitespace-nowrap">Choose</button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {err && <div className="text-[13px] text-danger-ink" role="alert">{err}</div>}
    </LogisticsModal>
  );
}

/** What the payment controls on one screen share: the link picker, and Unlink and Undo with their questions.
 *  `onChanged` runs after any of them changes the load, so the screen reads it again. */
export function usePaidControls(onChanged: () => void) {
  const [target, setTarget] = useState<PayTarget | null>(null);
  const [recording, setRecording] = useState<PayTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (what: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await what(); toast(done); onChanged(); }
    catch (e) { toast(String(e), "error"); }
    finally { setBusy(false); }
  };
  return {
    busy,
    open: target !== null || recording !== null,
    link: (t: PayTarget) => setTarget(t),
    /** R-588: Mark paid on a load with no deal. */
    record: (t: PayTarget) => setRecording(t),
    unlink: async (t: PayTarget) => {
      if (!confirm("Unlink this bank payment? The load goes back to To pay.")) return;
      await run(() => api.logistics.carrierPay.unlink(t.bookingId), "Bank payment unlinked");
    },
    /** Takes back a payment somebody typed that was never linked. A linked one is refused by the server in its own words. */
    undo: async (t: PayTarget) => {
      if (!confirm(`Undo the payment on ${t.label}? The load goes back to To pay.`)) return;
      await run(() => api.logistics.update(t.bookingId, UNDO_PAID_PATCH), "Payment undone");
    },
    sheet: target ? <LinkBankSheet target={target} onClose={() => setTarget(null)} onDone={() => { setTarget(null); onChanged(); }} />
      : recording ? <RecordPaidSheet target={recording} onClose={() => setRecording(null)} onDone={() => { setRecording(null); onChanged(); }} /> : null,
  };
}

/** R-588: what the carrier was paid on a load with no deal, the day, how and a reference, kept on the load by the server. */
function RecordPaidSheet({ target, onClose, onDone }: { target: PayTarget; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(target.rate != null ? String(target.rate) : "");
  const [day, setDay] = useState(localDay());
  const [method, setMethod] = useState("");
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const go = async () => {
    const n = Number(amount.replace(/[$,\s]/g, ""));
    if (!(n > 0)) { setErr("Enter what the carrier was paid."); return; }
    if (!day) { setErr("Add the day the carrier was paid."); return; }
    setBusy(true); setErr("");
    try { await api.logistics.update(target.bookingId, { paid_amount: n, paid_at: day, paid_method: method, paid_note: ref.trim() }); toast("Marked paid"); onDone(); }
    catch (e) { setErr(String(e)); setBusy(false); }
  };
  return (
    <LogisticsModal title="Mark paid" sub={target.label} onClose={onClose}
      footer={<>
        <button onClick={onClose} disabled={busy} className={modalGhost}>Cancel</button>
        <button onClick={go} disabled={busy} className={modalPrimary}>{busy ? "Saving..." : "Mark paid"}</button>
      </>}>
      <div className="space-y-3">
        <div className="min-w-0">
          <label className="block ui-label mb-1.5">Paid to the carrier</label>
          <NumberInput className={inp} value={amount} placeholder="0.00" autoFocus onValue={(_n, raw) => setAmount(raw)} />
        </div>
        <div className="min-w-0">
          <label className="block ui-label mb-1.5">Day paid</label>
          <input type="date" className={inp} value={day} onChange={(e) => setDay(e.target.value)} />
        </div>
        <div className="min-w-0">
          <label className="block ui-label mb-1.5">How</label>
          <select className={inp} value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="">Not set</option>
            {PAY_METHODS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        </div>
        <div className="min-w-0">
          <label className="block ui-label mb-1.5">Reference</label>
          <input className={inp} value={ref} placeholder="Like a check number" onChange={(e) => setRef(e.target.value)} />
        </div>
        {err && <div className="text-[13px] text-danger-ink" role="alert">{err}</div>}
      </div>
    </LogisticsModal>
  );
}

const ghostBtn = "ui-btn ui-btn-sm whitespace-nowrap";
const primaryBtn = "ui-btn ui-btn-sm ui-btn-ink whitespace-nowrap";

const TONE_TEXT: Record<PaidView["tone"], string> = {
  neutral: "text-ink-2", warning: "text-warning-ink", danger: "text-danger-ink", success: "text-success-ink",
};

/** A load's payment in words: not paid yet and when it is due, marked paid but not linked, or paid and linked. */
export function PaidSummary({ b, today, className = "" }: { b: PaidFacts; today: string; className?: string }) {
  const v = paidView(b, today);
  if (!v.text) return null;
  return (
    <div className={`min-w-0 ${className}`}>
      <div className={`text-[14px] break-words ${TONE_TEXT[v.tone]} ${v.state === "unpaid" ? "" : "font-medium"}`}>{v.text}</div>
      {v.note && <div className={`text-[13px] break-words ${v.noteTone === "neutral" ? "text-muted" : TONE_TEXT[v.noteTone]}`}>{v.note}</div>}
    </div>
  );
}

/** The buttons for a load's payment. Not paid: Link bank payment. Part paid: Link bank payment (the rest) and Unlink. Marked
 *  paid: Link bank payment and Undo, or Unlink instead of Undo once the bank carries some of it (a marked $0 is never
 *  linked, so it always has Undo). Paid: Unlink. Nothing at all for someone who may not change payments. */
export function PaidButtons({ state, bankLinked, amount, canLink, canChange, target, controls }: {
  state: PaidState; bankLinked?: string | null; amount?: number | null; canLink: boolean; canChange: boolean; target: PayTarget; controls: ReturnType<typeof usePaidControls>;
}) {
  // R-588: a load with no deal is marked paid by the team, and undone the same way. R-816: or its bank payment is linked
  // (booked as shipping on no deal), and unlinked.
  if (target.standalone) {
    if (state === "unpaid" && canLink) return <div className="flex items-center gap-2 flex-wrap"><button type="button" onClick={() => controls.link(target)} disabled={controls.busy} className={primaryBtn}>Link bank payment</button><button type="button" onClick={() => controls.record(target)} disabled={controls.busy} className={ghostBtn}>Mark paid</button></div>;
    if (state !== "unpaid" && state !== "hidden" && canChange) return <div className="flex items-center gap-2 flex-wrap">{bankLinked === "linked"
      ? <button type="button" onClick={() => controls.unlink(target)} disabled={controls.busy} className={ghostBtn}>Unlink</button>
      : <button type="button" onClick={() => controls.undo(target)} disabled={controls.busy} className={ghostBtn}>Undo</button>}</div>;
    return null;
  }
  const show = payActions(state, bankLinked, amount, canLink, canChange);
  const linkBtn = show.link && (
    <button type="button" onClick={() => controls.link(target)} disabled={controls.busy} className={primaryBtn}>Link bank payment</button>
  );
  const undoBtn = show.undo && (
    <button type="button" onClick={() => controls.undo(target)} disabled={controls.busy} className={ghostBtn}>Undo</button>
  );
  const unlinkBtn = show.unlink && (
    <button type="button" onClick={() => controls.unlink(target)} disabled={controls.busy} className={ghostBtn}>Unlink</button>
  );
  if (!linkBtn && !undoBtn && !unlinkBtn) return null;
  return <div className="flex items-center gap-2 flex-wrap">{linkBtn}{undoBtn}{unlinkBtn}</div>;
}

// ─── a file on a load, opened in place ────────────────────────────────────

function useOpenFile() {
  const [preview, setPreview] = useState<{ url: string; name: string; mime: string } | null>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);
  const open = async (bookingId: string, fileId: string) => {
    try {
      const got = await api.logistics.files.get(bookingId, fileId);
      if (!(got.mime.startsWith("image/") || got.mime === "application/pdf")) {
        const dest = await saveDialog({ defaultPath: got.name });
        if (dest) { await api.logistics.files.saveAs(bookingId, fileId, dest); toast(`Saved ${got.name}`); }
        return;
      }
      const bin = Uint8Array.from(atob(got.data), (c) => c.charCodeAt(0));
      setPreview({ url: URL.createObjectURL(new Blob([bin], { type: got.mime })), name: got.name, mime: got.mime });
    } catch (e) { toast(String(e), "error"); }
  };
  const node = preview && (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-6 animate-fade-in" onClick={() => setPreview(null)}>
      {preview.mime === "application/pdf"
        ? <PdfPages url={preview.url} title={preview.name} className="w-full max-w-[900px] h-full rounded-lg" />
        : <img src={preview.url} alt={preview.name} className="max-w-full max-h-full rounded-lg shadow-xl" />}
    </div>
  );
  return { open, node };
}

// ─── the Pay carriers view ────────────────────────────────────────────────

function Group({ title, count, note, children }: { title: string; count: number; note?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="flex items-baseline gap-2.5 flex-wrap pb-1.5">
        <h3 className="m-0 text-[16px] font-medium text-ink">{title}</h3>
        <span className="text-[12px] text-muted tabular-nums">{count}</span>
        {note && <span className="text-[13px] text-muted ml-auto">{note}</span>}
      </div>
      <div>{children}</div>
    </section>
  );
}

/** One row of a group: the fading hairline on top, a faint fill under the pointer. */
const rowCls = "flex items-center gap-x-[18px] gap-y-2 px-2 py-3.5 min-w-0 flex-wrap rounded-lg transition-colors duration-[130ms] hover:bg-surface-2";
const rowLine = { boxShadow: "inset 0 1px 0 rgb(var(--c-line))" } as const;

function Who({ r, onOpen }: { r: CarrierPayRow; onOpen: () => void }) {
  return (
    <div className="min-w-0 flex-1 basis-[260px]">
      <div className="flex items-baseline gap-2.5 min-w-0">
        <button type="button" onClick={onOpen} className="ui-link flex-shrink-0 tabular-nums" title="Open the load on its Pay step">{r.load_number}</button>
        <span className="text-[15px] font-medium text-ink truncate min-w-0">{r.carrier || "Carrier not named"}</span>
      </div>
      <div className="text-[13px] text-muted mt-0.5 truncate">
        {r.route}{r.route && r.deal_label ? " · " : ""}
        {/* R-551: a truck that brings a buy in reads "Coming in: <name>", and opens the buy where a deal's label would open its deal. */}
        {r.buy_id && r.deal_label
          ? <button type="button" onClick={() => openBuyInDealFlow(r.buy_id!)} title="Open the order in Purchases" className="hover:text-ink hover:underline">{r.deal_label}</button>
          : r.deal_label}
      </div>
    </div>
  );
}

export function PayCarriersView({ onOpenLoad, rev }: { onOpenLoad: (bookingId: string, step: LoadStep) => void; rev?: number }) {
  const { data, error, reload } = useCarrierPay(true);
  // R-527: Link and Unlink only for an admin or the Financials edit switch; the Logistics person reads the rows.
  const attach = canAttachPayments(useSessionMe());
  // A load was saved or closed from its page: read the rows again.
  useEffect(() => { if (rev) reload(); }, [rev, reload]);
  const file = useOpenFile();
  const controls = usePaidControls(reload);
  const today = localDay();
  const targetOf = (r: CarrierPayRow): PayTarget => ({
    bookingId: r.booking_id, label: `${r.carrier || "Carrier"}, ${r.load_number}`, rate: r.rate, linked: paidStateOf(r) === "part" ? r.paid_amount : null,
    buy: !!r.buy_id, standalone: !!r.standalone,
  });
  const sum = useMemo(() => toPaySummary(data?.to_pay ?? [], today), [data, today]);

  if (data === null) {
    return <div className="space-y-3" aria-busy="true"><div className="h-[120px] bg-surface-2 rounded-xl animate-pulse" /><div className="h-[120px] bg-surface-2 rounded-xl animate-pulse" /></div>;
  }
  const toLink = data.to_link ?? [];
  const buttons = (r: CarrierPayRow, state: PaidState) => (
    <PaidButtons state={state} bankLinked={r.bank_linked} amount={r.paid_amount} canLink={attach} canChange={attach} target={targetOf(r)} controls={controls} />
  );
  return (
    <div className="space-y-7 min-w-0">
      {error && (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-warning-bg px-4 py-3 text-[13px] text-warning-ink" role="alert">
          <span className="min-w-0 break-words">{error}</span>
          <button type="button" onClick={reload} className="ui-link flex-shrink-0">Try again</button>
        </div>
      )}

      <Group title="To pay" count={data.to_pay.length}
        note={data.to_pay.length > 0 ? <>{sum.late > 0 ? `${sum.late} due or late, ` : ""}{fmtAmount(sum.total)} owed{sum.noRate > 0 ? `, ${sum.noRate} with no rate` : ""}</> : undefined}>
        {data.to_pay.length === 0 && <div className="px-2 py-3.5 text-[14px] text-muted" style={rowLine}>No carrier is waiting to be paid.</div>}
        {data.to_pay.map((r) => {
          const due = payDue(r, today);
          const state = paidStateOf(r);
          return (
            <div key={r.booking_id} className={rowCls} style={rowLine}>
              <Who r={r} onOpen={() => onOpenLoad(r.booking_id, "pay")} />
              <div className="text-[13px] text-muted min-w-0 max-w-[260px]">
                <div className="truncate">{payMethodLabel(r.pay_method) ? `Pay by ${payMethodLabel(r.pay_method)}` : "No pay method saved"}</div>
                {r.pay_details && <div className="truncate" title={r.pay_details}>{r.pay_details}</div>}
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <StatusPill tone={due.tone}>{due.label}</StatusPill>
                {r.carrier_invoice_file_id
                  ? <button type="button" onClick={() => file.open(r.booking_id, r.carrier_invoice_file_id)}
                      className="ui-btn ui-btn-sm whitespace-nowrap"><FileText size={14} /> Carrier invoice</button>
                  : <StatusPill tone="warning">No carrier invoice</StatusPill>}
              </div>
              <span className="text-[15px] font-medium tabular-nums text-ink w-24 text-right flex-shrink-0">{r.rate != null ? fmtAmount(r.rate) : "No rate"}</span>
              {state === "part" && <PaidSummary b={{ ...r, quoted_cost: r.rate, pay_due_date: "" }} today={today} className="max-w-[320px]" />}
              {buttons(r, state)}
            </div>
          );
        })}
      </Group>

      <Group title="Link the bank payment" count={toLink.length}
        note={toLink.length > 0 ? "Marked paid before, but not tied to a bank payment" : undefined}>
        {toLink.length === 0 && <div className="px-2 py-3.5 text-[14px] text-muted" style={rowLine}>Every paid load is linked to the bank.</div>}
        {toLink.map((r) => (
          <div key={r.booking_id} className={rowCls} style={rowLine}>
            <Who r={r} onOpen={() => onOpenLoad(r.booking_id, "pay")} />
            <PaidSummary b={{ ...r, paid_state: "marked", quoted_cost: r.rate }} today={today} className="max-w-[320px]" />
            {buttons(r, "marked")}
          </div>
        ))}
      </Group>

      <Group title="Paid" count={data.paid.length} note="Last 60 days">
        {data.paid.length === 0 && <div className="px-2 py-3.5 text-[14px] text-muted" style={rowLine}>Nothing paid in the last 60 days.</div>}
        {data.paid.map((r) => (
          <div key={r.booking_id} className={rowCls} style={rowLine}>
            <Who r={r} onOpen={() => onOpenLoad(r.booking_id, "pay")} />
            <PaidSummary b={{ ...r, paid_state: "paid", quoted_cost: r.rate }} today={today} className="max-w-[320px]" />
            {buttons(r, "paid")}
          </div>
        ))}
      </Group>

      {controls.sheet}
      {file.node}
    </div>
  );
}

// ─── Bills: Carriers to pay ───────────────────────────────────────────────

/** The top of the Bills screen: every carrier still owed, with when it is due and how it gets paid. A row opens
 *  the load on its Pay step. Nothing renders unless someone is owed, and nothing is asked of the server unless
 *  `canPay` (the carrier-pay routes are for the people who may pay). Pass `data` to share rows already read. */
export function CarriersToPaySection({ canPay, data: given }: { canPay: boolean; data?: CarrierPayResponse | null }) {
  // R-464: the Bills screen reads the rows once and hands them to this section and to its month strip.
  const own = useCarrierPay(canPay && given === undefined);
  const data = given === undefined ? own.data : given;
  const today = localDay();
  const rows = useMemo(() => data?.to_pay ?? [], [data]);
  const sum = useMemo(() => toPaySummary(rows, today), [rows, today]);
  if (!canPay || rows.length === 0) return null;
  return (
    <section className="mb-6" aria-label="Carriers to pay">
      <div className="flex items-baseline gap-2.5 flex-wrap pb-1.5">
        <h3 className="m-0 text-[16px] font-medium text-ink">Carriers to pay</h3>
        <StatusPill tone={sum.late > 0 ? "danger" : "neutral"}>{rows.length}</StatusPill>
        <span className="text-[13px] text-muted ml-auto">{fmtAmount(sum.total)} owed{sum.noRate > 0 ? `, ${sum.noRate} with no rate` : ""}</span>
      </div>
      <div>
        {rows.map((r) => {
          const due = payDue(r, today);
          return (
            <button key={r.booking_id} type="button" onClick={() => openLoadInLogistics(r.booking_id, "pay")}
              style={rowLine}
              className="w-full text-left flex items-center gap-3 px-2 py-3 rounded-lg hover:bg-surface-2 transition-colors duration-[130ms] min-w-0">
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2.5 min-w-0">
                  <span className="text-[15px] font-medium text-ink truncate min-w-0">{r.carrier || "Carrier not named"}</span>
                  <span className="text-[13px] text-muted tabular-nums flex-shrink-0">{r.load_number}</span>
                </div>
                <div className="text-[13px] text-muted truncate">{payMethodLabel(r.pay_method) ? `Pay by ${payMethodLabel(r.pay_method)}` : "No pay method saved"}</div>
              </div>
              <StatusPill tone={due.tone}>{due.label}</StatusPill>
              <span className="text-[15px] font-medium tabular-nums text-ink w-24 text-right flex-shrink-0">{r.rate != null ? fmtAmount(r.rate) : "No rate"}</span>
              <ChevronRight size={16} className="text-faint flex-shrink-0" />
            </button>
          );
        })}
      </div>
    </section>
  );
}
