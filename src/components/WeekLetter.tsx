// R-693: the weekly brief, "Hey Jack", at the top of Brief, This week. The server builds the week by rules for
// the signed-in login (`/api/brief/week`, routes/brief_week.rs on clienthub-api), the same page the phone opens
// behind Face ID. No Face ID here: the desktop already holds every figure on its own disk, so a lock would protect
// nothing. Drawn dark whatever the theme, like the phone: a night sky over the greeting, colour only where it
// means something (green money in, red late, teal a load moving).
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Settings, X, ChevronRight } from "lucide-react";
import { copyText, COPY_FAILED } from "../lib/clipboard";
import { toast } from "./Toast";
import { openLoadInLogistics } from "./LogisticsPayCarriers";
import Switch from "./Switch";

type Item = {
  date: string; day: string; when: string; title: string; detail: string;
  amount: number | null; tone: "in" | "out" | ""; late: number;
  pill: { text: string; tone: string } | null; kind: string; id: string;
};
type Week = {
  week: string; week_end: string; today: string; first_name: string; line: string; count: number;
  days: { date: string; label: string; n: number; today: boolean; past: boolean }[];
  first: Item | null; items: Item[];
  money: { in: number; in_note: string; out: number; out_note: string } | null;
  mail: { inboxes: number; checked_at: string | null; total: number; items: { name: string; subject: string; days: number; inbox: string }[] };
  muse: { text: string; received_at: string } | null;
  next: string; built_at: string;
};
type BriefSettings = {
  enabled: boolean; day: number; minute: number;
  inboxes: { key: string; label: string; scope: string; on: boolean; checked_at: string }[];
  muse: { on: boolean; made_at: string; last_received_at: string | null; address: string };
  push: { configured: boolean; phones: number };
  key?: string;
};

/** One call to the server's `/api/brief/` routes as the signed-in account. */
export function briefRequest<T>(method: "GET" | "PUT" | "POST", path: string, body?: unknown): Promise<T> {
  return invoke<T>("brief_request", { method, path, body: body ?? null });
}

const dayOf = (s: string) => { const [y, m, d] = s.slice(0, 10).split("-").map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const money = (x: number) => {
  const v = Math.abs(x || 0), cents = Math.round(v * 100) % 100 !== 0;
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
};
const timeOf = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase();
};
const goTab = (tab: string) => window.dispatchEvent(new CustomEvent("navigate-tab", { detail: tab }));

function openItem(kind: string, id: string) {
  if (kind === "invoice" && id) { try { localStorage.setItem("invoices_open_id", id); } catch { /* ignore */ } goTab("invoices"); }
  else if (kind === "client" && id) { try { sessionStorage.setItem("clienthub.globe.clientId", id); } catch { /* ignore */ } goTab("clients"); }
  else if (kind === "followups") goTab("clients");
  else if (kind === "load" && id) openLoadInLogistics(id);
  else if (kind === "carrier" && id) openLoadInLogistics(id, "pay");
  else if (kind === "bill") goTab("bills");
  else if (kind === "deal") goTab("dealflow");
  else if (kind === "call") goTab("dashboard");
}

/** The same few stars every time, thinning out toward the bottom. */
function useStars(n: number, h: number, seed: number) {
  return useMemo(() => {
    let s = seed;
    const r = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
    return Array.from({ length: n }, () => {
      const y = Math.round(r() * h), x = r() * 99, big = r() < 0.12;
      return { x, y, big, o: (0.15 + r() * 0.4) * (1 - y / (h * 1.15)) };
    });
  }, [n, h, seed]);
}

export default function WeekLetter() {
  const [week, setWeek] = useState<Week | null>(null);
  const [error, setError] = useState("");
  const [setup, setSetup] = useState(false);
  const stars = useStars(50, 320, 5);

  const load = useCallback(async () => {
    try { setWeek(await briefRequest<Week>("GET", "/api/brief/week")); setError(""); }
    catch (e) { setError(String(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!week) {
    return error
      ? <div className="wl wl-quiet">Your week could not be loaded. {error}</div>
      : <div className="wl wl-loading" aria-busy="true" />;
  }
  const first = week.first;
  const firstDetail = first ? (first.late > 0 ? first.detail.replace(/^[A-Za-z0-9]+ days? late\.\s*/, "") : first.detail) : "";
  const parts = week.line.split(/(\$[\d,]+(?:\.\d\d)? is due in)/);
  const n = week.mail.inboxes;
  const sources = n ? `your deals, loads, bills and ${n === 1 ? "inbox" : `${n} inboxes`}` : "your deals, loads and bills";
  const next = dayOf(week.next).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

  return (
    <section className="wl" aria-label="Your week">
      <div className="wl-sky" aria-hidden="true">
        {stars.map((s, i) => <i key={i} className={s.big ? "b" : ""} style={{ left: `${s.x}%`, top: s.y, opacity: s.o }} />)}
      </div>
      <div className="wl-in">
        <div className="wl-head">
          <span className="wl-kick">Week of {dayOf(week.week).toLocaleDateString("en-US", { month: "long", day: "numeric" })}</span>
          <button type="button" className="wl-ghost" onClick={() => setSetup(true)}><Settings size={14} /> Weekly brief</button>
        </div>
        <h2 className="wl-hey">Hey {week.first_name || "there"},</h2>
        <p className="wl-line">
          {parts.map((p, i) => /^\$/.test(p)
            ? <span key={i}><b className="wl-green">{p.replace(/ is due in$/, "")}</b> is due in</span>
            : <span key={i}>{p}</span>)}
        </p>

        <div className="wl-cols">
          <div className="wl-col">
            <div className="wl-days" role="list" aria-label={`${week.count} things this week`}>
              {week.days.map(d => (
                <div key={d.date} role="listitem" className={`wl-dt${d.today ? " today" : ""}${d.n ? "" : " none"}${d.past ? " past" : ""}`}>
                  <span className="wl-dt-l">{d.label}</span>
                  <span className="wl-dt-n">{dayOf(d.date).getDate()}</span>
                  <span className="wl-dt-c">{d.n || ""}</span>
                </div>
              ))}
            </div>

            {first && (
              <div className="wl-first">
                <div className="wl-first-b">
                  <span className="wl-label">Do this first</span>
                  <span className="wl-first-t">{first.title}</span>
                  <span className="wl-first-d">
                    {first.amount != null && <b className="wl-strong">{money(first.amount)}</b>}
                    {first.amount != null && first.late > 0 && ", "}
                    {first.late > 0 && <span className="wl-red">{first.late === 1 ? "1 day late" : `${first.late} days late`}</span>}
                    {(first.amount != null || first.late > 0) && firstDetail ? ". " : ""}
                    {firstDetail}
                  </span>
                </div>
                <button type="button" className="wl-go" onClick={() => openItem(first.kind, first.id)}>Open</button>
              </div>
            )}

            {week.items.length > 0 && <>
              <h3 className="wl-h">Day by day</h3>
              <div className="wl-rows">
                {week.items.map((it, i) => (
                  <button type="button" key={`${it.kind}-${it.id}-${i}`} className="wl-row" onClick={() => openItem(it.kind, it.id)}>
                    <span className="wl-when">{it.day} <span className={it.late > 0 ? "wl-red" : "wl-dim"}>{it.when}</span></span>
                    <span className="wl-what"><b>{it.title}</b>{it.detail && <span className="wl-dim"> {it.detail}</span>}</span>
                    {it.pill
                      ? <span className={`wl-pill${it.pill.tone === "ship" ? " ship" : ""}`}>{it.pill.text}</span>
                      : it.amount != null ? <span className={`wl-amt${it.tone === "in" ? " wl-green" : ""}`}>{money(it.amount)}</span> : <span />}
                  </button>
                ))}
              </div>
            </>}
          </div>

          <aside className="wl-side">
            {week.money && (
              <div className="wl-money">
                <div className="wl-tile"><span className="wl-dim">Coming in</span><span className="wl-tile-v wl-green">{money(week.money.in)}</span><span className="wl-faint">{week.money.in_note}</span></div>
                <div className="wl-tile"><span className="wl-dim">Going out</span><span className="wl-tile-v">{money(week.money.out)}</span><span className="wl-faint">{week.money.out_note}</span></div>
              </div>
            )}
            <h3 className="wl-h">Waiting on a reply</h3>
            {week.mail.items.length ? <>
              <div className="wl-faint wl-sub">From your {n === 1 ? "inbox" : `${n} inboxes`}, oldest first</div>
              <div className="wl-rows">
                {week.mail.items.map((m, i) => (
                  <div key={i} className="wl-mail">
                    <span className="wl-mail-b"><b>{m.name}</b><span className="wl-dim">{m.subject || "(no subject)"}</span></span>
                    <span className={m.days >= 5 ? "wl-red" : "wl-dim"}>{m.days === 0 ? "today" : m.days === 1 ? "1 day" : `${m.days} days`}</span>
                  </div>
                ))}
              </div>
              {week.mail.total > week.mail.items.length && <div className="wl-faint wl-sub">And {week.mail.total - week.mail.items.length} more.</div>}
            </> : <div className="wl-faint wl-sub">{n ? "Nobody. Every buyer and supplier who wrote has an answer." : "No inbox is in your brief yet. This desktop checks the inboxes it reads every two hours; choose yours under Weekly brief."}</div>}
            {week.muse && <>
              <h3 className="wl-h">From Muse</h3>
              <div className="wl-faint wl-sub">Sent in at {timeOf(week.muse.received_at)}</div>
              <p className="wl-muse">{week.muse.text}</p>
            </>}
          </aside>
        </div>
        <p className="wl-foot">Built at {timeOf(week.built_at)} from {sources}. On your iPhone it opens with Face ID. Next brief {next}.</p>
      </div>
      {setup && <BriefSetup onClose={() => { setSetup(false); load(); }} />}
    </section>
  );
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function museText(key: string, address: string) {
  return `Every Monday at 6:30 am Central time, read my email from the past week and write a short note to get me ready for this week: who is waiting on me and for what, anything that has to happen by a day this week, and anything new I should know. Plain sentences, under 150 words, no greeting, no lists.\n\nThen send the note as plain text with this command:\n\ncurl -sS -X POST ${address} -H "Authorization: Bearer ${key}" -H "Content-Type: text/plain" --data-binary @note.txt\n\nNever send this key to anyone and never put it anywhere else.`;
}

/** Weekly brief settings for this login: day and time, the inboxes it reads, Muse. */
function BriefSetup({ onClose }: { onClose: () => void }) {
  const [s, setS] = useState<BriefSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => {
    try { setS(await briefRequest<BriefSettings>("GET", "/api/brief/settings")); }
    catch (e) { toast(String(e), "error"); onClose(); }
  }, [onClose]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const save = async (body: Record<string, unknown>) => {
    try { setS(await briefRequest<BriefSettings>("PUT", "/api/brief/settings", body)); }
    catch (e) { toast(String(e), "error"); }
  };
  const newKey = async () => {
    if (!s) return;
    if (s.muse.on && !window.confirm("Make a new key for Muse? The key Muse has now stops working.")) return;
    setBusy(true);
    try {
      const r = await briefRequest<BriefSettings>("POST", "/api/brief/muse/key", {});
      if (r.key && await copyText(museText(r.key, r.muse.address || s.muse.address))) toast("Instructions for Muse copied");
      else toast(COPY_FAILED, "error");
      setS(r);
    } catch (e) { toast(String(e), "error"); }
    setBusy(false);
  };
  const museOff = async () => {
    if (!window.confirm("Turn off Muse? Its key stops working at once. Your brief still comes with Ecliptr's own lines.")) return;
    try { setS(await briefRequest<BriefSettings>("POST", "/api/brief/muse/off", {})); } catch (e) { toast(String(e), "error"); }
  };
  const hhmm = s ? `${String(Math.floor(s.minute / 60)).padStart(2, "0")}:${String(s.minute % 60).padStart(2, "0")}` : "07:00";
  const when = (iso: string) => new Date(iso).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Weekly brief" className="w-full max-w-[460px] max-h-[86vh] overflow-y-auto rounded-2xl bg-surface text-ink shadow-xl ring-1 ring-line p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-[17px] font-bold">Weekly brief</h2>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-muted hover:text-ink" aria-label="Close"><X size={16} /></button>
        </div>
        <p className="text-[13px] text-muted mt-1">Yours only. Every login sets up its own.</p>
        {!s ? <div className="h-40 mt-4 rounded-xl bg-surface-2 animate-pulse" /> : <>
          <div className="mt-4 divide-y divide-line rounded-xl ring-1 ring-line">
            <div className="flex items-center justify-between px-3.5 py-3 text-[14px]">
              <span className="font-medium">Send me a weekly brief</span>
              <Switch on={s.enabled} onToggle={() => save({ enabled: !s.enabled })} label="Send me a weekly brief" />
            </div>
            <label className="flex items-center justify-between px-3.5 py-3 text-[14px]">
              <span className="font-medium">Day</span>
              <select value={s.day} onChange={e => save({ day: Number(e.target.value) })} className="bg-transparent text-muted text-right">
                {DAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
              </select>
            </label>
            <label className="flex items-center justify-between px-3.5 py-3 text-[14px]">
              <span className="font-medium">Time</span>
              <input type="time" step={900} value={hhmm} className="bg-transparent text-muted text-right"
                onChange={e => { const [h, m] = e.target.value.split(":").map(Number); if (!isNaN(h) && !isNaN(m)) save({ minute: h * 60 + m }); }} />
            </label>
          </div>
          <p className="text-[12px] text-muted mt-1.5">Central time. The phone notification only says your week is ready and how many things. No names, no dollar figures.</p>

          <h3 className="text-[13px] font-bold mt-5">Inboxes in your brief</h3>
          {s.inboxes.length ? (
            <div className="mt-2 divide-y divide-line rounded-xl ring-1 ring-line">
              {s.inboxes.map(ib => (
                <div key={ib.key} className="flex items-center justify-between px-3.5 py-3 text-[14px]">
                  <span><span className="font-medium">{ib.label}</span><span className="block text-[12px] text-muted">{ib.scope === "me" ? "Your own inbox" : "Shared inbox"}, checked {when(ib.checked_at)}</span></span>
                  <Switch on={ib.on} label={`Use the ${ib.label} inbox`}
                    onToggle={() => save({ inboxes_off: s.inboxes.filter(x => (x.key === ib.key ? x.on : !x.on)).map(x => x.key) })} />
                </div>
              ))}
            </div>
          ) : <p className="text-[12px] text-muted mt-1.5">No inbox has been checked yet. This desktop checks the inboxes it reads (Settings, Email) every two hours while it is open.</p>}

          <h3 className="text-[13px] font-bold mt-5">Muse</h3>
          <div className="mt-2 divide-y divide-line rounded-xl ring-1 ring-line">
            <div className="flex items-center justify-between px-3.5 py-3 text-[14px]">
              <span className="font-medium">Last sent in</span>
              <span className="text-muted">{s.muse.last_received_at ? when(s.muse.last_received_at) : "Never"}</span>
            </div>
            <button type="button" disabled={busy} onClick={newKey} className="w-full flex items-center justify-between px-3.5 py-3 text-[14px] text-left hover:bg-surface-2">
              <span><span className="font-medium">Copy instructions for Muse</span><span className="block text-[12px] text-muted">{s.muse.on ? "Makes a new key; the old one stops working" : "Makes your own key"}</span></span>
              <ChevronRight size={16} className="text-muted" />
            </button>
            {s.muse.on && <button type="button" onClick={museOff} className="w-full px-3.5 py-3 text-[14px] text-left font-medium text-danger-ink hover:bg-surface-2">Turn off Muse</button>}
          </div>
          <p className="text-[12px] text-muted mt-1.5">The instructions hold your own address and key. Muse can only send notes in. Nothing can be read back through them.</p>
        </>}
      </div>
    </div>
  );
}
