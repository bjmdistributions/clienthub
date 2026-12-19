import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Bell,
  Calendar as CalendarIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Flag,
  Lightbulb,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Truck,
  X,
} from "lucide-react";
import { agentApi } from "../lib/agentApi";
import {
  api,
  type CalendarEventItem,
  type CalendarPlan,
  type CalendarPlanInput,
  type CalendarViewResponse,
  type Me,
} from "../lib/api";
import {
  WEEKDAY_SHORT,
  filterEvents,
  formatClock,
  friendlyDay,
  groupEventsByDay,
  mondayOf,
  monthGridDays,
  monthHeading,
  parseIsoDay,
  shiftDays,
  shiftMonths,
  weekDays,
  weekRangeHeading,
  type CalendarFilter,
  type CalendarMode,
} from "../lib/calendarGrid";
import { fmtAmount, localDay } from "../lib/format";
import { time24On } from "../lib/logisticsLoad";
import { BILL_OPEN_KEY, CALENDAR_OPEN_DAY_KEY, CALENDAR_OPEN_PLAN_KEY, CALL_OPEN_KEY } from "../lib/notices";
import { isAdmin } from "../lib/permissions";
import { openLoadInLogistics } from "./LogisticsPayCarriers";
import { toast } from "./Toast";
import { Button, PageActions } from "./ui";

const PLAN_COLORS: { key: string; label: string; dot: string }[] = [
  { key: "accent", label: "Ink", dot: "rgb(var(--c-accent))" },
  { key: "blue", label: "Blue", dot: "rgb(var(--c-chart-1))" },
  { key: "green", label: "Green", dot: "rgb(var(--c-success))" },
  { key: "orange", label: "Amber", dot: "rgb(var(--c-chart-6))" },
  { key: "pink", label: "Red", dot: "rgb(var(--c-chart-4))" },
  { key: "purple", label: "Purple", dot: "rgb(var(--c-chart-5))" },
  { key: "yellow", label: "Gold", dot: "rgb(var(--c-warning))" },
];

const colorDotOf = (key?: string): string =>
  PLAN_COLORS.find((c) => c.key === key)?.dot || PLAN_COLORS[0].dot;

const FILTERS: { id: CalendarFilter; label: string }[] = [
  { id: "all", label: "Everything" },
  { id: "plans", label: "Plans & tasks" },
  { id: "money", label: "Money" },
  { id: "trucks", label: "Trucks" },
  { id: "calls", label: "Calls" },
];

function openBusinessEvent(ev: CalendarEventItem) {
  const t = ev.target;
  if (!t) return;
  if (ev.kind === "pickup" || ev.kind === "delivery") {
    openLoadInLogistics(t.id, ev.kind === "pickup" ? "pickup" : "delivery");
    return;
  }
  if (ev.kind === "carrier") {
    openLoadInLogistics(t.id, "pay");
    return;
  }
  if (ev.kind === "bill" || ev.kind === "payday") {
    try {
      if (ev.kind === "bill" && t.id) localStorage.setItem(BILL_OPEN_KEY, t.id);
    } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "bills" }));
    setTimeout(() => window.dispatchEvent(new CustomEvent("bills-open")), 100);
    return;
  }
  if (ev.kind === "invoice" || ev.kind === "repeat") {
    try {
      if (t.id) localStorage.setItem("invoices_open_id", t.id);
    } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "invoices" }));
    return;
  }
  if (ev.kind === "call") {
    try {
      if (t.id) localStorage.setItem(CALL_OPEN_KEY, t.id);
    } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "clients" }));
    setTimeout(() => window.dispatchEvent(new CustomEvent("calls-open")), 100);
    return;
  }
  if (t.tab) {
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: t.tab }));
  }
}

function chipClasses(ev: CalendarEventItem): string {
  // R-770: a paid invoice is green and one still due is plain, so green on the calendar means the money is in.
  if (ev.kind === "invoice" && ev.done) {
    return "border-success-ink/30 bg-success-bg text-success-ink";
  }
  if (ev.kind === "invoice" && !ev.urgent) {
    return "border-line-3 bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.03)]";
  }
  if (ev.done) {
    return "border-line bg-surface-2/60 text-muted line-through opacity-75";
  }
  if (ev.kind === "call" || ev.urgent) {
    return "border-danger-ink/30 bg-danger-bg/60 text-danger-ink";
  }
  if (ev.category === "money") {
    return ev.tone === "in"
      ? "border-success-ink/30 bg-success-bg/50 text-ink"
      : "border-warning-ink/30 bg-warning-bg/50 text-ink";
  }
  if (ev.category === "trucks") {
    return "border-line-3 bg-surface-2 text-ink";
  }
  return "border-line-3 bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.03)]";
}

function openDestinationLabel(ev: CalendarEventItem): string {
  switch (ev.kind) {
    case "bill":
    case "payday":
      return "Open in Bills";
    case "invoice":
    case "repeat":
      return "Open in Invoices";
    case "pickup":
    case "delivery":
    case "carrier":
      return "Open in Logistics";
    case "call":
      return "Open in Booked calls";
    case "task":
      return "Open in Chat";
    default:
      return "Open";
  }
}

export default function CalendarView({ me }: { me: Me | null | undefined }) {
  const admin = isAdmin(me);
  const use24 = time24On();
  const [mode, setMode] = useState<CalendarMode>("week");
  const [viewScope, setViewScope] = useState<"all" | "company" | "personal">("all");
  const [anchor, setAnchor] = useState<string>(() => {
    try {
      const stashed = localStorage.getItem(CALENDAR_OPEN_DAY_KEY);
      if (stashed) {
        localStorage.removeItem(CALENDAR_OPEN_DAY_KEY);
        if (/^\d{4}-\d{2}-\d{2}$/.test(stashed)) return stashed;
      }
    } catch { /* ignore */ }
    return localDay();
  });
  const [selectedDay, setSelectedDay] = useState<string>(anchor);
  const [filter, setFilter] = useState<CalendarFilter>("all");
  const [data, setData] = useState<CalendarViewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Admin Jot Pad state
  const [jotOpen, setJotOpen] = useState(true);
  const [jotBucket, setJotBucket] = useState<"week" | "ideas">("week");
  const [quickTitle, setQuickTitle] = useState("");
  const [quickUrgent, setQuickUrgent] = useState(false);
  const [savingQuick, setSavingQuick] = useState(false);
  const [dragPlanId, setDragPlanId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  // Active modals / popovers
  const [editingPlan, setEditingPlan] = useState<CalendarPlan | null>(null);
  const [creatingDay, setCreatingDay] = useState<string | null>(null);
  const [personalModal, setPersonalModal] = useState<{
    event?: CalendarEventItem;
    day: string;
    scope: "personal" | "company";
  } | null>(null);
  const [inspectingEvent, setInspectingEvent] = useState<CalendarEventItem | null>(null);

  const range = useMemo(() => {
    if (mode === "week") {
      const days = weekDays(anchor);
      return { from: shiftDays(days[0], -7), to: shiftDays(days[6], 7), week: days[0], days };
    }
    const g = monthGridDays(anchor);
    return { from: g.from, to: g.to, week: mondayOf(anchor), days: g.days, monthPrefix: g.monthPrefix };
  }, [mode, anchor]);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    else setRefreshing(true);
    try {
      const res = await api.calendarView({ from: range.from, to: range.to, week: range.week });
      setData(res);
      setError(null);
      try {
        const wantPlan = localStorage.getItem(CALENDAR_OPEN_PLAN_KEY);
        if (wantPlan) {
          localStorage.removeItem(CALENDAR_OPEN_PLAN_KEY);
          const found =
            res.events.find((e) => e.kind === "plan" && e.id === wantPlan)?.plan ||
            res.overdue_plans.find((p) => p.id === wantPlan) ||
            res.week_ideas.find((p) => p.id === wantPlan) ||
            res.ideas.find((p) => p.id === wantPlan);
          if (found) setEditingPlan(found);
        }
      } catch { /* ignore */ }
    } catch (e: any) {
      setError(String(e?.message || e || "Could not load the calendar."));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [range.from, range.to, range.week]);

  useEffect(() => {
    load(data !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  useEffect(() => {
    const t = window.setInterval(() => load(true), 60_000);
    const onFocus = () => load(true);
    const onEclipseUpdate = () => load(true);
    window.addEventListener("focus", onFocus);
    window.addEventListener("eclipse-calendar-updated", onEclipseUpdate);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("eclipse-calendar-updated", onEclipseUpdate);
    };
  }, [load]);

  const today = data?.today || localDay();
  const scopedEvents = useMemo(() => {
    const all = data?.events || [];
    if (viewScope === "personal") return all.filter((ev) => ev.scope === "personal");
    if (viewScope === "company") return all.filter((ev) => ev.scope !== "personal");
    return all;
  }, [data?.events, viewScope]);
  const visibleEvents = useMemo(() => filterEvents(scopedEvents, filter), [scopedEvents, filter]);
  const byDay = useMemo(() => groupEventsByDay(visibleEvents), [visibleEvents]);
  const wDays = useMemo(() => weekDays(anchor), [anchor]);

  const goPrev = () => {
    const next = mode === "week" ? shiftDays(anchor, -7) : shiftMonths(anchor, -1);
    setAnchor(next);
    setSelectedDay(next);
  };
  const goNext = () => {
    const next = mode === "week" ? shiftDays(anchor, 7) : shiftMonths(anchor, 1);
    setAnchor(next);
    setSelectedDay(next);
  };
  const goToday = () => {
    setAnchor(today);
    setSelectedDay(today);
  };

  const addQuickJot = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = quickTitle.trim();
    if (!title || savingQuick) return;
    setSavingQuick(true);
    try {
      await api.calendarCreatePlan({
        title,
        week_of: jotBucket === "week" ? mondayOf(anchor) : "",
        urgent: quickUrgent,
      });
      setQuickTitle("");
      setQuickUrgent(false);
      await load(true);
    } catch (err: any) {
      toast(String(err?.message || err), "error");
    } finally {
      setSavingQuick(false);
    }
  };

  const togglePlanDone = async (planId: string, nextDone: boolean, e?: React.MouseEvent) => {
    e?.stopPropagation();
    try {
      await api.calendarUpdatePlan(planId, { done: nextDone });
      await load(true);
    } catch (err: any) {
      toast(String(err?.message || err), "error");
    }
  };

  const schedulePlanToDay = async (planId: string, day: string) => {
    try {
      await api.calendarUpdatePlan(planId, {
        due_day: day,
        week_of: day ? mondayOf(day) : "",
      });
      toast(day ? `Scheduled for ${friendlyDay(day, today)}` : "Moved back to Ideas");
      await load(true);
    } catch (err: any) {
      toast(String(err?.message || err), "error");
    }
  };

  const movePlanToBucket = async (planId: string, bucket: "week" | "ideas") => {
    try {
      await api.calendarUpdatePlan(planId, {
        due_day: "",
        week_of: bucket === "week" ? mondayOf(anchor) : "",
      });
      toast(bucket === "week" ? "Parked in This Week" : "Moved to Ideas");
      await load(true);
    } catch (err: any) {
      toast(String(err?.message || err), "error");
    }
  };

  const rolloverOverdue = async () => {
    try {
      const r = await api.calendarRollover(today);
      if (r.moved > 0) toast(`Moved ${r.moved} ${r.moved === 1 ? "plan" : "plans"} to today`);
      await load(true);
    } catch (err: any) {
      toast(String(err?.message || err), "error");
    }
  };

  const handleDropOnDay = (day: string) => {
    setDropTarget(null);
    if (!dragPlanId || !admin) return;
    const id = dragPlanId;
    setDragPlanId(null);
    schedulePlanToDay(id, day);
  };

  const handleDropOnBucket = (bucket: "week" | "ideas") => {
    setDropTarget(null);
    if (!dragPlanId || !admin) return;
    const id = dragPlanId;
    setDragPlanId(null);
    movePlanToBucket(id, bucket);
  };

  const overduePlans = viewScope === "personal" ? [] : data?.overdue_plans || [];
  const unbookedLoads = viewScope === "personal" ? [] : data?.attention?.unbooked_loads || [];
  const pendingCalls = viewScope === "personal" ? [] : data?.attention?.pending_calls || [];
  const weekIdeas = data?.week_ideas || [];
  const generalIdeas = data?.ideas || [];
  const showJotPad = admin && jotOpen && viewScope !== "personal";
  const openAddForDay = (day: string) => {
    if (viewScope === "personal" || !admin) {
      setPersonalModal({ day, scope: "personal" });
    } else {
      setCreatingDay(day);
    }
  };

  return (
    <div className="space-y-4">
      <PageActions>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-lg border border-line bg-surface-2 p-0.5">
            {(["week", "month"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`px-3 h-7 rounded-md text-[12.5px] font-medium transition-colors ${
                  mode === m ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
                }`}
              >
                {m === "week" ? "Week" : "Month"}
              </button>
            ))}
          </div>

          <div className="inline-flex flex-wrap rounded-lg border border-line bg-surface-2 p-0.5">
            {(["all", "company", "personal"] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => setViewScope(sc)}
                className={`px-3 h-7 rounded-md text-[12.5px] font-medium transition-colors ${
                  viewScope === sc ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
                }`}
              >
                {sc === "all" ? "All" : sc === "company" ? "Company" : "Personal"}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1">
            <button type="button" onClick={goPrev} aria-label="Previous" className="ui-btn !w-8 !h-8 !px-0 justify-center">
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              onClick={goToday}
              className="px-2.5 h-8 rounded-lg border border-line text-[12.5px] font-medium text-ink-2 hover:bg-surface-2 transition-colors"
            >
              Today
            </button>
            <button type="button" onClick={goNext} aria-label="Next" className="ui-btn !w-8 !h-8 !px-0 justify-center">
              <ChevronRight size={15} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => load(true)}
            title="Refresh calendar"
            className="ui-btn !w-8 !h-8 !px-0 justify-center"
          >
            <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
          </button>

          <Button
            size="sm"
            variant={viewScope === "personal" || !admin ? "ink" : "outline"}
            onClick={() => setPersonalModal({ day: selectedDay || today, scope: "personal" })}
          >
            <Plus size={14} /> Personal event
          </Button>

          {admin && viewScope !== "personal" && (
            <>
              <Button size="sm" variant="ink" onClick={() => setCreatingDay(selectedDay || today)}>
                <Plus size={14} /> Add plan
              </Button>
              <button
                type="button"
                onClick={() => setJotOpen((v) => !v)}
                title={jotOpen ? "Hide Jot Pad" : "Show Jot Pad"}
                className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg border border-line text-[12.5px] font-medium text-ink-2 hover:bg-surface-2 transition-colors"
              >
                {jotOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
                <span>Jot Pad</span>
                {weekIdeas.length + generalIdeas.length > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-surface-3 text-[11px] text-ink tabular-nums">
                    {weekIdeas.length + generalIdeas.length}
                  </span>
                )}
              </button>
            </>
          )}
        </div>
      </PageActions>

      {/* Sub-header: Range title, category filter pills, and Google Calendar / Personal status */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
          <h2 className="m-0 text-[18px] font-semibold text-ink">
            {mode === "week" ? weekRangeHeading(anchor) : monthHeading(anchor)}
          </h2>
          {viewScope !== "personal" && (
            <div className="flex items-center gap-1 flex-wrap">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  className={`px-2.5 h-7 rounded-full text-[12px] font-medium transition-colors ${
                    filter === f.id
                      ? "bg-ink text-surface"
                      : "bg-surface-2 text-muted hover:text-ink"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {viewScope === "personal" ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-surface-2 border border-line text-[12px] text-muted">
            <Lock size={12} />
            <span>Private to you · Hidden from company &amp; Google Calendar</span>
          </span>
        ) : admin && data ? (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "settings" }))}
            className="inline-flex items-center gap-1.5 text-[12px] text-muted hover:text-ink transition-colors"
            title="Manage Google Calendar sync in Settings"
          >
            <span className={`w-2 h-2 rounded-full ${data.google_connected ? "bg-success-ink" : "bg-line-3"}`} />
            <span>{data.google_connected ? "Google Calendar synced" : "Connect Google Calendar"}</span>
          </button>
        ) : null}
      </div>

      {/* Needs Planning & Rollover Strip */}
      {(overduePlans.length > 0 || unbookedLoads.length > 0 || pendingCalls.length > 0) && (
        <div className="flex flex-col gap-2">
          {admin && overduePlans.length > 0 && (
            <div className="flex items-center justify-between gap-3 flex-wrap rounded-xl border border-warning-ink/30 bg-warning-bg/40 px-3.5 py-2.5">
              <div className="flex items-center gap-2 min-w-0 text-[13px] text-ink">
                <RotateCcw size={14} className="text-warning-ink flex-shrink-0" />
                <span className="font-medium">
                  {overduePlans.length} unfinished {overduePlans.length === 1 ? "plan" : "plans"} from earlier:
                </span>
                <span className="text-muted truncate">
                  {overduePlans.map((p) => p.title).join(" · ")}
                </span>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={rolloverOverdue}
                  className="px-2.5 h-7 rounded-lg bg-ink text-surface text-[12px] font-medium hover:opacity-90 transition-opacity"
                >
                  Move {overduePlans.length === 1 ? "it" : "all"} to today
                </button>
              </div>
            </div>
          )}

          {(unbookedLoads.length > 0 || pendingCalls.length > 0) && (
            <div className="flex items-center gap-2 flex-wrap">
              {unbookedLoads.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => openLoadInLogistics(l.id, "book")}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-warning-ink/30 bg-surface-2 hover:bg-surface-3 text-[12px] text-ink transition-colors"
                >
                  <Truck size={12} className="text-warning-ink" />
                  <span className="font-medium">{l.code} not booked yet</span>
                  <span className="text-muted">({friendlyDay(l.day, today)}{l.place ? ` · ${l.place}` : ""})</span>
                </button>
              ))}
              {pendingCalls.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    try { localStorage.setItem(CALL_OPEN_KEY, c.id); } catch { /* ignore */ }
                    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "clients" }));
                    setTimeout(() => window.dispatchEvent(new CustomEvent("calls-open")), 100);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-danger-ink/30 bg-danger-bg/40 hover:bg-danger-bg/70 text-[12px] text-danger-ink transition-colors"
                >
                  <Phone size={12} />
                  <span className="font-medium">Call request waiting: {c.name}</span>
                  {c.best_time && <span className="opacity-80">({c.best_time})</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-danger-ink/30 bg-danger-bg/40 px-4 py-3 text-[13px] text-danger-ink flex items-center justify-between">
          <span className="flex items-center gap-2"><AlertCircle size={15} /> {error}</span>
          <button type="button" onClick={() => load(false)} className="underline font-medium">Try again</button>
        </div>
      )}

      {/* Main Split: Calendar Canvas + Admin Jot Pad */}
      <div className={`grid gap-4 items-start ${showJotPad ? "grid-cols-1 xl:grid-cols-[1fr_320px]" : "grid-cols-1"}`}>
        {/* Left: Week or Month Calendar */}
        <div className="min-w-0">
          {loading && !data ? (
            <div className="grid grid-cols-7 gap-2">
              {Array.from({ length: 7 }).map((_, i) => (
                <div key={i} className="h-[340px] rounded-xl bg-surface-2 animate-pulse" />
              ))}
            </div>
          ) : mode === "week" ? (
            <div className="grid grid-cols-1 md:grid-cols-7 gap-2">
              {wDays.map((day, idx) => {
                const isToday = day === today;
                const dayEvents = byDay[day] || [];
                const dt = parseIsoDay(day);
                const dropping = dropTarget === `day:${day}`;
                return (
                  <div
                    key={day}
                    onDragOver={(e) => {
                      if (!admin || !dragPlanId) return;
                      e.preventDefault();
                      setDropTarget(`day:${day}`);
                    }}
                    onDragLeave={() => {
                      if (dropTarget === `day:${day}`) setDropTarget(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropOnDay(day);
                    }}
                    onClick={() => setSelectedDay(day)}
                    className={`min-h-[360px] rounded-xl border p-2.5 flex flex-col transition-colors ${
                      dropping
                        ? "border-accent bg-accent/5 ring-2 ring-accent/30"
                        : isToday
                          ? "border-ink/40 bg-surface-2/40"
                          : "border-line bg-surface"
                    }`}
                  >
                    {/* Day header */}
                    <div className="flex items-center justify-between pb-2 mb-2 border-b border-line-2">
                      <div className="flex items-baseline gap-1.5">
                        <span className={`text-[11.5px] font-semibold uppercase tracking-wide ${isToday ? "text-ink" : "text-muted"}`}>
                          {WEEKDAY_SHORT[idx]}
                        </span>
                        <span
                          className={`inline-flex items-center justify-center text-[13px] font-semibold tabular-nums ${
                            isToday ? "w-6 h-6 rounded-full bg-ink text-surface" : "text-ink-2"
                          }`}
                        >
                          {dt.getDate()}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openAddForDay(day);
                        }}
                        title={
                          viewScope === "personal" || !admin
                            ? `Add personal event on ${friendlyDay(day, today)}`
                            : `Add plan on ${friendlyDay(day, today)}`
                        }
                        className="w-6 h-6 rounded-md flex items-center justify-center text-faint hover:text-ink hover:bg-surface-3 transition-colors"
                      >
                        <Plus size={13} />
                      </button>
                    </div>

                    {/* Events list */}
                    <div className="flex-1 space-y-1.5">
                      {dayEvents.length === 0 ? (
                        <div className="py-6 text-center text-[11.5px] text-faint select-none">
                          {dropping ? "Drop to schedule" : "Open"}
                        </div>
                      ) : (
                        dayEvents.map((ev) => (
                          <EventCard
                            key={ev.key}
                            ev={ev}
                            use24={use24}
                            admin={admin}
                            showPrivateBadge={viewScope === "all"}
                            onDragStart={ev.kind === "plan" && admin ? () => setDragPlanId(ev.id) : undefined}
                            onDragEnd={() => {
                              setDragPlanId(null);
                              setDropTarget(null);
                            }}
                            onToggleDone={
                              ev.kind === "plan" && admin
                                ? (e) => togglePlanDone(ev.id, !ev.done, e)
                                : undefined
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              if (ev.kind === "plan" && ev.plan && admin) setEditingPlan(ev.plan);
                              else setInspectingEvent(ev);
                            }}
                          />
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Month Grid + Selected Day Agenda */
            <div className="space-y-3">
              <div className="rounded-xl border border-line bg-surface overflow-hidden">
                <div className="grid grid-cols-7 border-b border-line bg-surface-2/60">
                  {WEEKDAY_SHORT.map((wd) => (
                    <div key={wd} className="px-2.5 py-2 text-[11.5px] font-semibold uppercase tracking-wide text-muted">
                      {wd}
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-7 divide-x divide-y divide-line-2">
                  {range.days.map((day) => {
                    const inMonth = range.monthPrefix ? day.startsWith(range.monthPrefix) : true;
                    const isToday = day === today;
                    const isSelected = day === selectedDay;
                    const dayEvents = byDay[day] || [];
                    const dropping = dropTarget === `day:${day}`;
                    return (
                      <div
                        key={day}
                        onClick={() => setSelectedDay(day)}
                        onDragOver={(e) => {
                          if (!admin || !dragPlanId) return;
                          e.preventDefault();
                          setDropTarget(`day:${day}`);
                        }}
                        onDragLeave={() => {
                          if (dropTarget === `day:${day}`) setDropTarget(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          handleDropOnDay(day);
                        }}
                        className={`min-h-[112px] p-1.5 flex flex-col cursor-pointer transition-colors ${
                          dropping
                            ? "bg-accent/10 ring-2 ring-inset ring-accent"
                            : isSelected
                              ? "bg-surface-2/80"
                              : inMonth
                                ? "bg-surface hover:bg-surface-2/40"
                                : "bg-surface-2/25 opacity-60 hover:opacity-90"
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span
                            className={`text-[12px] font-medium tabular-nums ${
                              isToday
                                ? "w-6 h-6 rounded-full bg-ink text-surface inline-flex items-center justify-center font-semibold"
                                : inMonth
                                  ? "text-ink-2 px-1"
                                  : "text-faint px-1"
                            }`}
                          >
                            {parseIsoDay(day).getDate()}
                          </span>
                          {isSelected && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openAddForDay(day);
                              }}
                              className="w-5 h-5 rounded flex items-center justify-center text-muted hover:text-ink hover:bg-surface-3"
                              title={viewScope === "personal" || !admin ? "Add personal event" : "Add plan"}
                            >
                              <Plus size={12} />
                            </button>
                          )}
                        </div>
                        <div className="space-y-1 overflow-hidden">
                          {dayEvents.slice(0, 3).map((ev) => (
                            <div
                              key={ev.key}
                              draggable={ev.kind === "plan" && admin}
                              onDragStart={() => ev.kind === "plan" && admin && setDragPlanId(ev.id)}
                              onDragEnd={() => {
                                setDragPlanId(null);
                                setDropTarget(null);
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (ev.kind === "plan" && ev.plan && admin) setEditingPlan(ev.plan);
                                else setInspectingEvent(ev);
                              }}
                              className={`px-1.5 py-0.5 rounded border text-[11px] truncate flex items-center gap-1 ${chipClasses(ev)}`}
                            >
                              {ev.kind === "plan" && (
                                <span
                                  className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                                  style={{ backgroundColor: colorDotOf(ev.color) }}
                                />
                              )}
                              {ev.time && (
                                <span className="font-medium opacity-80 flex-shrink-0">
                                  {formatClock(ev.time, use24)}
                                </span>
                              )}
                              <span className="truncate">{ev.title}</span>
                              {viewScope === "all" && ev.scope === "personal" && (
                                <span className="text-[9.5px] px-1 rounded bg-surface-2 border border-line text-muted flex-shrink-0">
                                  Private
                                </span>
                              )}
                            </div>
                          ))}
                          {dayEvents.length > 3 && (
                            <div className="text-[11px] text-muted px-1 font-medium">
                              +{dayEvents.length - 3} more
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Selected Day Detail Bar below Month Grid */}
              <div className="rounded-xl border border-line bg-surface p-4">
                <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
                  <div className="text-[14px] font-semibold text-ink">{friendlyDay(selectedDay, today)}</div>
                  <Button size="sm" onClick={() => openAddForDay(selectedDay)}>
                    <Plus size={13} /> {viewScope === "personal" || !admin ? "Add personal event" : "Add plan on this day"}
                  </Button>
                </div>
                {(byDay[selectedDay] || []).length === 0 ? (
                  <p className="text-[13px] text-muted m-0">Nothing scheduled on this day.</p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {(byDay[selectedDay] || []).map((ev) => (
                      <EventCard
                        key={ev.key}
                        ev={ev}
                        use24={use24}
                        admin={admin}
                        showPrivateBadge={viewScope === "all"}
                        onToggleDone={
                          ev.kind === "plan" && admin ? (e) => togglePlanDone(ev.id, !ev.done, e) : undefined
                        }
                        onClick={() => {
                          if (ev.kind === "plan" && ev.plan && admin) setEditingPlan(ev.plan);
                          else setInspectingEvent(ev);
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right: Admin Weekly Jot Pad & Ideas Parking Lot */}
        {showJotPad && (
          <aside className="rounded-xl border border-line bg-surface p-3.5 space-y-3 sticky top-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Lightbulb size={15} className="text-accent" />
                <span className="text-[13.5px] font-semibold text-ink">Admin Jot Pad</span>
              </div>
              <span className="text-[11.5px] text-faint">Admins only</span>
            </div>

            <p className="text-[12px] text-muted m-0 leading-relaxed">
              Jot down goals for the week or raw ideas. Drag onto any day (or tap a day pill) when you decide when to do them.
            </p>

            {/* Bucket tabs: This Week vs Ideas */}
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-surface-2 p-0.5 border border-line">
              <button
                type="button"
                onClick={() => setJotBucket("week")}
                onDragOver={(e) => {
                  if (!dragPlanId) return;
                  e.preventDefault();
                  setDropTarget("bucket:week");
                }}
                onDragLeave={() => dropTarget === "bucket:week" && setDropTarget(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropOnBucket("week");
                }}
                className={`h-7 rounded-md text-[12px] font-medium transition-colors flex items-center justify-center gap-1.5 ${
                  dropTarget === "bucket:week"
                    ? "ring-2 ring-accent bg-accent/10 text-ink"
                    : jotBucket === "week"
                      ? "bg-surface text-ink shadow-sm"
                      : "text-muted hover:text-ink"
                }`}
              >
                <span>This week</span>
                <span className="text-[11px] opacity-75 tabular-nums">({weekIdeas.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setJotBucket("ideas")}
                onDragOver={(e) => {
                  if (!dragPlanId) return;
                  e.preventDefault();
                  setDropTarget("bucket:ideas");
                }}
                onDragLeave={() => dropTarget === "bucket:ideas" && setDropTarget(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropOnBucket("ideas");
                }}
                className={`h-7 rounded-md text-[12px] font-medium transition-colors flex items-center justify-center gap-1.5 ${
                  dropTarget === "bucket:ideas"
                    ? "ring-2 ring-accent bg-accent/10 text-ink"
                    : jotBucket === "ideas"
                      ? "bg-surface text-ink shadow-sm"
                      : "text-muted hover:text-ink"
                }`}
              >
                <span>Ideas</span>
                <span className="text-[11px] opacity-75 tabular-nums">({generalIdeas.length})</span>
              </button>
            </div>

            {/* Quick Jot form */}
            <form onSubmit={addQuickJot} className="flex items-center gap-1.5">
              <input
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                placeholder={jotBucket === "week" ? "Add a goal for this week…" : "Jot an idea for later…"}
                className="flex-1 min-w-0 h-9 px-2.5 rounded-lg border border-line-3 bg-surface-2/60 text-[13px] text-ink placeholder:text-faint focus:outline-none focus:border-ink"
              />
              <button
                type="button"
                onClick={() => setQuickUrgent((v) => !v)}
                title={quickUrgent ? "Urgent (click to clear)" : "Mark urgent"}
                className={`w-9 h-9 rounded-lg border flex items-center justify-center transition-colors ${
                  quickUrgent ? "border-danger-ink/40 bg-danger-bg text-danger-ink" : "border-line text-faint hover:text-ink"
                }`}
              >
                <Flag size={13} />
              </button>
              <button
                type="submit"
                disabled={!quickTitle.trim() || savingQuick}
                className="h-9 px-3 rounded-lg bg-accent text-on-accent text-[12.5px] font-medium hover:opacity-90 disabled:opacity-40 transition-opacity"
              >
                Add
              </button>
            </form>

            {/* Unscheduled items list */}
            <div className="space-y-2 max-h-[520px] overflow-y-auto pr-0.5">
              {(jotBucket === "week" ? weekIdeas : generalIdeas).length === 0 ? (
                <div className="rounded-lg border border-dashed border-line-2 py-8 px-3 text-center text-[12px] text-faint">
                  {jotBucket === "week"
                    ? "No unscheduled goals for this week yet. Type one above or drag a plan here."
                    : "Your shared admin idea scratchpad is clear."}
                </div>
              ) : (
                (jotBucket === "week" ? weekIdeas : generalIdeas).map((p) => (
                  <div
                    key={p.id}
                    draggable
                    onDragStart={() => setDragPlanId(p.id)}
                    onDragEnd={() => {
                      setDragPlanId(null);
                      setDropTarget(null);
                    }}
                    onClick={() => setEditingPlan(p)}
                    className={`group rounded-lg border p-2.5 cursor-pointer transition-colors ${
                      p.done
                        ? "border-line bg-surface-2/40 opacity-65"
                        : p.urgent
                          ? "border-danger-ink/30 bg-danger-bg/30 hover:bg-danger-bg/50"
                          : "border-line bg-surface-2/40 hover:bg-surface-2"
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <button
                        type="button"
                        onClick={(e) => togglePlanDone(p.id, !p.done, e)}
                        className={`mt-0.5 w-4 h-4 rounded border flex-shrink-0 flex items-center justify-center transition-colors ${
                          p.done
                            ? "bg-ink border-ink text-surface"
                            : "border-line-3 hover:border-ink bg-surface"
                        }`}
                        title={p.done ? "Mark not done" : "Mark done"}
                      >
                        {p.done && <Check size={10} strokeWidth={3} />}
                      </button>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full flex-shrink-0"
                            style={{ backgroundColor: colorDotOf(p.color) }}
                          />
                          <span className={`text-[13px] font-medium text-ink break-words ${p.done ? "line-through text-muted" : ""}`}>
                            {p.title}
                          </span>
                        </div>
                        {p.notes && (
                          <div className="text-[11.5px] text-muted mt-0.5 line-clamp-2">{p.notes}</div>
                        )}
                        {p.assignee_name && (
                          <div className="text-[11px] text-faint mt-1">Owner: {p.assignee_name}</div>
                        )}
                      </div>
                    </div>

                    {/* 1-click day pills to slot directly into the viewed week */}
                    {!p.done && (
                      <div
                        className="mt-2 pt-1.5 border-t border-line-2 flex flex-wrap items-center justify-between gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center gap-0.5">
                          {wDays.map((wd, idx) => (
                            <button
                              key={wd}
                              type="button"
                              onClick={() => schedulePlanToDay(p.id, wd)}
                              title={`Put on ${friendlyDay(wd, today)}`}
                              className={`px-1.5 h-5 rounded text-[10.5px] font-medium transition-colors ${
                                wd === today
                                  ? "bg-ink/10 text-ink hover:bg-ink hover:text-surface"
                                  : "text-muted hover:bg-surface-3 hover:text-ink"
                              }`}
                            >
                              {WEEKDAY_SHORT[idx].slice(0, 2)}
                            </button>
                          ))}
                        </div>
                        {jotBucket === "ideas" ? (
                          <button
                            type="button"
                            onClick={() => movePlanToBucket(p.id, "week")}
                            className="text-[10.5px] text-accent hover:underline font-medium"
                          >
                            This week
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => movePlanToBucket(p.id, "ideas")}
                            className="text-[10.5px] text-faint hover:text-ink"
                          >
                            Park
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Create / Edit Admin Plan Modal */}
      {(creatingDay !== null || editingPlan !== null) && admin && (
        <PlanModal
          initialDay={creatingDay ?? undefined}
          focusWeek={mondayOf(anchor)}
          plan={editingPlan}
          admins={data?.admins || []}
          today={today}
          onClose={() => {
            setCreatingDay(null);
            setEditingPlan(null);
          }}
          onSaved={async () => {
            setCreatingDay(null);
            setEditingPlan(null);
            await load(true);
          }}
        />
      )}

      {/* Personal / Companion Event Modal */}
      {personalModal && (
        <PersonalEventModal
          initial={personalModal}
          today={today}
          canCompany={admin || personalModal.event?.scope === "company"}
          onClose={() => setPersonalModal(null)}
          onSaved={async () => {
            setPersonalModal(null);
            await load(true);
          }}
        />
      )}

      {/* Business & Companion Event Inspector Modal */}
      {inspectingEvent && (
        <EventInspectorModal
          ev={inspectingEvent}
          today={today}
          use24={use24}
          admin={admin}
          onClose={() => setInspectingEvent(null)}
          onEdit={(ev) => {
            setInspectingEvent(null);
            setPersonalModal({
              event: ev,
              day: ev.day,
              scope: ev.scope === "company" ? "company" : "personal",
            });
          }}
          onRemoved={async () => {
            setInspectingEvent(null);
            await load(true);
          }}
        />
      )}
    </div>
  );
}

function EventCard({
  ev,
  use24,
  admin,
  showPrivateBadge = false,
  onDragStart,
  onDragEnd,
  onToggleDone,
  onClick,
}: {
  ev: CalendarEventItem;
  use24: boolean;
  admin: boolean;
  showPrivateBadge?: boolean;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onToggleDone?: (e: React.MouseEvent) => void;
  onClick: (e: React.MouseEvent) => void;
}) {
  return (
    <div
      draggable={!!onDragStart}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onClick}
      className={`group rounded-lg border px-2 py-1.5 text-left cursor-pointer transition-all hover:brightness-95 ${chipClasses(ev)}`}
    >
      <div className="flex items-start gap-1.5">
        {ev.kind === "plan" && admin && onToggleDone ? (
          <button
            type="button"
            onClick={onToggleDone}
            title={ev.done ? "Mark not done" : "Mark done"}
            className={`mt-0.5 w-3.5 h-3.5 rounded border flex-shrink-0 flex items-center justify-center ${
              ev.done ? "bg-ink border-ink text-surface" : "border-line-3 bg-surface hover:border-ink"
            }`}
          >
            {ev.done && <Check size={9} strokeWidth={3} />}
          </button>
        ) : ev.kind === "plan" ? (
          <span
            className="mt-1.5 w-2 h-2 rounded-full flex-shrink-0"
            style={{ backgroundColor: colorDotOf(ev.color) }}
          />
        ) : null}

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1 flex-wrap">
            {ev.kind === "plan" && (
              <span
                className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                style={{ backgroundColor: colorDotOf(ev.color) }}
              />
            )}
            {ev.time && (
              <span className="text-[11px] font-semibold tabular-nums opacity-85">
                {formatClock(ev.time, use24)}
              </span>
            )}
            <span className="text-[12.5px] font-medium leading-snug break-words">{ev.title}</span>
            {showPrivateBadge && ev.scope === "personal" && (
              <span className="text-[9.5px] px-1.5 py-0.2 rounded-full bg-surface-2 border border-line text-muted font-medium flex-shrink-0">
                Private
              </span>
            )}
          </div>
          {ev.subtitle && (
            <div className="text-[11px] opacity-75 truncate mt-0.5">{ev.subtitle}</div>
          )}
        </div>
      </div>
    </div>
  );
}

function PlanModal({
  plan,
  initialDay,
  focusWeek,
  admins,
  today,
  onClose,
  onSaved,
}: {
  plan: CalendarPlan | null;
  initialDay?: string;
  focusWeek: string;
  admins: { id: string; name: string }[];
  today: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(plan?.title || "");
  const [notes, setNotes] = useState(plan?.notes || "");
  const [dueDay, setDueDay] = useState(plan ? plan.due_day : initialDay || "");
  const [parkInWeek, setParkInWeek] = useState(plan ? !plan.due_day && !!plan.week_of : !initialDay);
  const [dueTime, setDueTime] = useState(plan?.due_time || "");
  const [remind, setRemind] = useState(plan?.remind ?? false);
  const [urgent, setUrgent] = useState(plan?.urgent ?? false);
  const [color, setColor] = useState(plan?.color || "accent");
  const [assigneeId, setAssigneeId] = useState(plan?.assignee_id || "");
  const [busy, setBusy] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    const payload: CalendarPlanInput = {
      title: title.trim(),
      notes,
      due_day: dueDay,
      week_of: dueDay ? mondayOf(dueDay) : parkInWeek ? focusWeek : "",
      due_time: dueDay ? dueTime : "",
      remind: dueDay ? remind : false,
      urgent,
      color,
      assignee_id: assigneeId,
    };
    try {
      if (plan) await api.calendarUpdatePlan(plan.id, payload);
      else await api.calendarCreatePlan(payload);
      toast(plan ? "Plan saved" : "Plan added");
      onSaved();
    } catch (err: any) {
      toast(String(err?.message || err), "error");
    } finally {
      setBusy(false);
    }
  };

  const archive = async () => {
    if (!plan || busy) return;
    setBusy(true);
    try {
      await api.calendarUpdatePlan(plan.id, { archived: true });
      toast("Plan archived");
      onSaved();
    } catch (err: any) {
      toast(String(err?.message || err), "error");
    } finally {
      setBusy(false);
    }
  };

  const flipDone = async () => {
    if (!plan || busy) return;
    setBusy(true);
    try {
      await api.calendarUpdatePlan(plan.id, { done: !plan.done });
      toast(!plan.done ? "Marked done" : "Reopened");
      onSaved();
    } catch (err: any) {
      toast(String(err?.message || err), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" onClick={onClose}>
      <div
        className="w-full max-w-lg rounded-2xl border border-line bg-surface p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CalendarIcon size={16} className="text-accent" />
            <h3 className="m-0 text-[16px] font-semibold text-ink">
              {plan ? "Edit plan" : dueDay ? `New plan · ${friendlyDay(dueDay, today)}` : "New idea / plan"}
            </h3>
          </div>
          <button type="button" onClick={onClose} className="ui-ib">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={save} className="space-y-3.5">
          <div>
            <label className="block text-[12px] font-medium text-muted mb-1">What needs to happen?</label>
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Review supplier pricing with Jack"
              className="w-full h-9 px-3 rounded-lg border border-line-3 bg-surface-2/60 text-[13.5px] text-ink focus:outline-none focus:border-ink"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-muted mb-1">Notes / details</label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Jot down context, links, or bullet points…"
              className="w-full p-2.5 rounded-lg border border-line-3 bg-surface-2/60 text-[13px] text-ink focus:outline-none focus:border-ink resize-y"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-muted mb-1">Date (optional)</label>
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={dueDay}
                  onChange={(e) => setDueDay(e.target.value)}
                  className="flex-1 h-9 px-2.5 rounded-lg border border-line-3 bg-surface-2/60 text-[13px] text-ink"
                />
                {dueDay && (
                  <button
                    type="button"
                    onClick={() => {
                      setDueDay("");
                      setDueTime("");
                    }}
                    className="px-2 h-9 rounded-lg border border-line text-[12px] text-muted hover:text-ink"
                    title="Unschedule back to Jot Pad"
                  >
                    Clear
                  </button>
                )}
              </div>
              {!dueDay && (
                <label className="mt-1.5 inline-flex items-center gap-1.5 text-[12px] text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={parkInWeek}
                    onChange={(e) => setParkInWeek(e.target.checked)}
                    className="accent-accent"
                  />
                  Park in "This week" rather than general Ideas
                </label>
              )}
            </div>

            <div>
              <label className="block text-[12px] font-medium text-muted mb-1">Time (Central, optional)</label>
              <input
                type="time"
                disabled={!dueDay}
                value={dueTime}
                onChange={(e) => setDueTime(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg border border-line-3 bg-surface-2/60 text-[13px] text-ink disabled:opacity-40"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-muted mb-1">Admin owner</label>
              <select
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg border border-line-3 bg-surface-2/60 text-[13px] text-ink"
              >
                <option value="">All admins</option>
                {admins.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-muted mb-1">Color tag</label>
              <div className="flex items-center gap-1.5 h-9">
                {PLAN_COLORS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setColor(c.key)}
                    title={c.label}
                    className={`w-6 h-6 rounded-full flex items-center justify-center transition-transform ${
                      color === c.key ? "ring-2 ring-offset-2 ring-ink scale-110" : "opacity-75 hover:opacity-100"
                    }`}
                    style={{ backgroundColor: c.dot }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-4 pt-1 flex-wrap">
            <label className={`inline-flex items-center gap-1.5 text-[12.5px] cursor-pointer ${dueDay ? "text-ink-2" : "text-faint"}`}>
              <input
                type="checkbox"
                disabled={!dueDay}
                checked={dueDay ? remind || !!dueTime : false}
                onChange={(e) => setRemind(e.target.checked)}
                className="accent-accent"
              />
              <Bell size={13} />
              <span>{dueTime ? "15-min reminder on" : "Morning reminder (8:30 AM)"}</span>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-2 cursor-pointer">
              <input
                type="checkbox"
                checked={urgent}
                onChange={(e) => setUrgent(e.target.checked)}
                className="accent-accent"
              />
              <Flag size={13} className={urgent ? "text-danger-ink" : ""} />
              <span>Urgent (notifies other admins)</span>
            </label>
          </div>

          <div className="flex items-center justify-between gap-2 pt-3 border-t border-line">
            <div className="flex items-center gap-2">
              {plan && (
                <>
                  <button
                    type="button"
                    onClick={flipDone}
                    disabled={busy}
                    className="px-3 h-9 rounded-lg border border-line text-[12.5px] font-medium text-ink-2 hover:bg-surface-2"
                  >
                    {plan.done ? "Reopen" : "Mark done"}
                  </button>
                  {confirmArchive ? (
                    <button
                      type="button"
                      onClick={archive}
                      disabled={busy}
                      className="px-3 h-9 rounded-lg bg-danger-bg text-danger-ink border border-danger-ink/30 text-[12.5px] font-medium"
                    >
                      Confirm archive
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmArchive(true)}
                      disabled={busy}
                      className="w-9 h-9 rounded-lg border border-line flex items-center justify-center text-muted hover:text-danger-ink hover:bg-surface-2"
                      title="Archive plan"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 h-9 rounded-lg border border-line text-[13px] text-ink-2 hover:bg-surface-2"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!title.trim() || busy}
                className="px-4 h-9 rounded-lg bg-accent text-on-accent text-[13px] font-medium hover:opacity-90 disabled:opacity-40"
              >
                {busy ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

function PersonalEventModal({
  initial,
  today,
  canCompany,
  onClose,
  onSaved,
}: {
  initial: { event?: CalendarEventItem; day: string; scope: "personal" | "company" };
  today: string;
  canCompany: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const editing = initial.event;
  const [title, setTitle] = useState(editing?.title || "");
  const [day, setDay] = useState(editing?.day || initial.day || today);
  const [startTime, setStartTime] = useState(editing?.time || "");
  const [detail, setDetail] = useState(editing?.notes || "");
  const [scope, setScope] = useState<"personal" | "company">(initial.scope);
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !day.trim() || busy) return;
    setBusy(true);
    try {
      if (editing) {
        await agentApi.updateSchedule(editing.id, {
          title: title.trim(),
          day: day.trim(),
          start_time: startTime.trim(),
          detail: detail.trim(),
          scope,
        });
        toast("Event updated");
      } else {
        await agentApi.addSchedule({
          kind: "event",
          scope,
          title: title.trim(),
          day: day.trim(),
          start_time: startTime.trim(),
          detail: detail.trim(),
        });
        toast(scope === "personal" ? "Personal event added" : "Company event added");
      }
      onSaved();
    } catch (err: any) {
      toast(String(err?.message || err || "Could not save event"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarIcon size={16} className="text-accent flex-shrink-0" />
            <h3 className="m-0 text-[16px] font-semibold text-ink truncate">
              {editing ? "Edit event" : scope === "personal" ? "New personal event" : "New event"}
            </h3>
          </div>
          <button type="button" onClick={onClose} className="ui-ib">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={save} className="space-y-3.5">
          <div>
            <label className="block text-[12px] font-medium text-muted mb-1">Title</label>
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Dentist appointment"
              className="w-full h-9 px-3 rounded-lg border border-line-3 bg-surface-2/60 text-[13.5px] text-ink focus:outline-none focus:border-ink"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-muted mb-1">Date</label>
              <input
                type="date"
                value={day}
                onChange={(e) => setDay(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg border border-line-3 bg-surface-2/60 text-[13px] text-ink"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-muted mb-1">Time (Central, optional)</label>
              <input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg border border-line-3 bg-surface-2/60 text-[13px] text-ink"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-muted mb-1">Notes (optional)</label>
            <textarea
              rows={2}
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
              placeholder="Location, prep notes, or details..."
              className="w-full p-2.5 rounded-lg border border-line-3 bg-surface-2/60 text-[13px] text-ink focus:outline-none focus:border-ink resize-y"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-muted mb-1">Visibility</label>
            {canCompany ? (
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as "personal" | "company")}
                className="w-full h-9 px-2.5 rounded-lg border border-line-3 bg-surface-2/60 text-[13px] text-ink"
              >
                <option value="personal">Personal (only visible to you)</option>
                <option value="company">Company (shared + Google Calendar)</option>
              </select>
            ) : (
              <div className="flex items-center gap-1.5 rounded-lg border border-line bg-surface-2/60 px-3 py-2 text-[12.5px] text-muted">
                <Lock size={13} />
                <span>Personal (only visible to you)</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-line">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 h-9 rounded-lg border border-line text-[13px] text-ink-2 hover:bg-surface-2"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!title.trim() || !day.trim() || busy}
              className="px-4 h-9 rounded-lg bg-accent text-on-accent text-[13px] font-medium hover:opacity-90 disabled:opacity-40"
            >
              {busy ? "Saving..." : "Save"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function EventInspectorModal({
  ev,
  today,
  use24,
  admin,
  onClose,
  onEdit,
  onRemoved,
}: {
  ev: CalendarEventItem;
  today: string;
  use24: boolean;
  admin: boolean;
  onClose: () => void;
  onEdit: (ev: CalendarEventItem) => void;
  onRemoved: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  const isCompanion = ev.key.startsWith("companion:") || Boolean(ev.companion);
  const canEditCompanion = isCompanion && ev.editable !== false && (ev.scope === "personal" || admin);

  const handleRemove = async () => {
    if (removing) return;
    setRemoving(true);
    try {
      await agentApi.archiveSchedule(ev.id);
      toast("Event removed");
      onRemoved();
    } catch (err: any) {
      toast(String(err?.message || err || "Could not remove event"), "error");
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-2xl space-y-3.5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[11.5px] font-semibold uppercase tracking-wide text-muted">
              {friendlyDay(ev.day, today)}
              {ev.time ? ` · ${formatClock(ev.time, use24)} Central` : ""}
            </div>
            <h3 className="m-0 mt-1 text-[16px] font-semibold text-ink">{ev.title}</h3>
          </div>
          <button type="button" onClick={onClose} className="ui-ib">
            <X size={16} />
          </button>
        </div>

        {ev.subtitle && <p className="m-0 text-[13px] text-ink-2 leading-relaxed">{ev.subtitle}</p>}
        {isCompanion && ev.notes && ev.notes !== ev.subtitle && (
          <p className="m-0 text-[13px] text-muted whitespace-pre-wrap leading-relaxed">{ev.notes}</p>
        )}

        {typeof ev.amount === "number" && (
          <div className="rounded-lg bg-surface-2 px-3 py-2 flex items-center justify-between text-[13px]">
            <span className="text-muted">{ev.tone === "in" ? "Amount due in" : "Amount"}</span>
            <span className="font-semibold text-ink tabular-nums">{fmtAmount(ev.amount)}</span>
          </div>
        )}

        {ev.location && (
          <div className="text-[12.5px] text-muted">
            <strong className="text-ink-2">Address:</strong> {ev.location}
          </div>
        )}

        {isCompanion ? (
          <div className="text-[12px] text-muted flex items-center gap-1.5 pt-1">
            {ev.scope === "personal" ? <Lock size={12} /> : <Clock size={12} />}
            <span>
              {ev.scope === "personal"
                ? "Personal · Visible only to you (not on company or Google Calendar)"
                : "Company · Shared workspace event"}
            </span>
          </div>
        ) : (
          <div className="text-[12px] text-faint flex items-center gap-1.5 pt-1">
            <Clock size={12} />
            <span>Live date from Ecliptr. Change the record itself to move this date.</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-line">
          {canEditCompanion && (
            <>
              <button
                type="button"
                disabled={removing}
                onClick={handleRemove}
                className="inline-flex items-center gap-1.5 px-3 h-9 rounded-lg border border-danger-ink/30 bg-danger-bg/40 text-[13px] font-medium text-danger-ink hover:bg-danger-bg/70 disabled:opacity-50"
              >
                <Trash2 size={13} />
                <span>{removing ? "Removing..." : "Remove"}</span>
              </button>
              <button
                type="button"
                disabled={removing}
                onClick={() => onEdit(ev)}
                className="inline-flex items-center gap-1.5 px-3 h-9 rounded-lg border border-line text-[13px] font-medium text-ink hover:bg-surface-2 disabled:opacity-50"
              >
                <Pencil size={13} />
                <span>Edit</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-3 h-9 rounded-lg border border-line text-[13px] text-ink-2 hover:bg-surface-2"
          >
            Close
          </button>
          {ev.target && (
            <button
              type="button"
              onClick={() => {
                onClose();
                openBusinessEvent(ev);
              }}
              className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg bg-accent text-on-accent text-[13px] font-medium hover:opacity-90"
            >
              <span>{openDestinationLabel(ev)}</span>
              <ArrowRight size={13} />
              <ExternalLink size={12} className="hidden" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
