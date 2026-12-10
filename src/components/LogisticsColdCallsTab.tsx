import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, FileText, Phone, Search } from "lucide-react";
import {
  logisticsColdCalls,
  OUTCOMES,
  STATUS_LABEL,
  type Lead,
  type LeadStatus,
  type LogisticsColdCallsResponse,
} from "../lib/outreach";
import StatusPill from "./StatusPill";

const CALL_STATUSES: LeadStatus[] = ["new", "called", "talking", "has_goods", "not_now", "do_not_contact"];

export default function LogisticsColdCallsTab() {
  const [data, setData] = useState<LogisticsColdCallsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "todo" | "called" | "warm">("todo");
  const [scriptOpen, setScriptOpen] = useState(true);
  const [savingId, setSavingId] = useState<string>("");
  const [savedId, setSavedId] = useState<string>("");
  const [drafts, setDrafts] = useState<Record<string, { outcome: string; notes: string; status: LeadStatus }>>({});

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await logisticsColdCalls.list();
      setData(res);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const draftOf = (l: Lead) =>
    drafts[l.id] ?? {
      outcome: l.logistics_outcome || "",
      notes: l.logistics_notes || l.notes || "",
      status: l.status,
    };

  const setDraft = (id: string, patch: Partial<{ outcome: string; notes: string; status: LeadStatus }>, base: Lead) => {
    setDrafts((prev) => ({
      ...prev,
      [id]: {
        outcome: prev[id]?.outcome ?? (base.logistics_outcome || ""),
        notes: prev[id]?.notes ?? (base.logistics_notes || base.notes || ""),
        status: prev[id]?.status ?? base.status,
        ...patch,
      },
    }));
  };

  const saveLead = async (l: Lead, reachedOverride?: boolean) => {
    const d = draftOf(l);
    const reached = reachedOverride ?? (Boolean(l.logistics_called_at) || Boolean(d.outcome) || d.status !== "new");
    setSavingId(l.id);
    setError("");
    try {
      await logisticsColdCalls.update(l.id, {
        reached,
        outcome: d.outcome,
        notes: d.notes,
        status: d.status,
      });
      setSavedId(l.id);
      setTimeout(() => setSavedId((cur) => (cur === l.id ? "" : cur)), 2000);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setSavingId("");
    }
  };

  const leads = useMemo(() => data?.leads ?? [], [data]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return leads.filter((l) => {
      const called = Boolean(l.logistics_called_at);
      if (filter === "todo" && called) return false;
      if (filter === "called" && !called) return false;
      if (filter === "warm" && l.status !== "talking" && l.status !== "has_goods") return false;
      if (!q) return true;
      return `${l.company} ${l.contact_name} ${l.phone} ${l.city} ${l.state} ${l.notes} ${l.logistics_notes}`
        .toLowerCase()
        .includes(q);
    });
  }, [leads, query, filter]);

  if (loading) {
    return <div className="py-12 text-center text-[13px] text-muted">Loading shared cold-call list...</div>;
  }
  if (!data?.enabled) {
    return null;
  }

  const stats = data.stats;
  const total = stats.total ?? leads.length;
  const called = stats.called ?? 0;
  const pct = total > 0 ? Math.round((called / total) * 100) : 0;

  return (
    <div className="min-w-0 space-y-4">
      {error && (
        <div className="rounded-lg bg-danger-bg text-danger-ink px-3 py-2 text-[13px]" role="alert">
          {error}
        </div>
      )}

      {/* Progress summary */}
      <div className="cc-panel p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2 className="m-0 text-[16px] font-semibold text-ink">Shared no-email call list</h2>
            <p className="m-0 text-[12.5px] text-muted mt-0.5">
              Call these warehouses, check off ones you reached out to, and write notes so the team sees conversion in real time.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-[13px] tabular-nums">
            <span><strong className="text-ink">{called}</strong> of {total} called ({pct}%)</span>
            <span className="text-accent font-medium">{stats.talking ?? 0} talking</span>
            <span className="text-success-ink font-medium">{stats.has_goods ?? 0} has goods</span>
            {(stats.converted ?? 0) > 0 && (
              <span className="text-success-ink font-semibold">{stats.converted} converted</span>
            )}
          </div>
        </div>
        <div className="mt-3 h-2 rounded-full bg-surface-3 overflow-hidden">
          <div className="h-full bg-success transition-all" style={{ width: `${pct}%` }} />
        </div>
      </div>

      {/* General call script template (Jack's email script) */}
      {data.script && (
        <div className="cc-panel p-4">
          <button
            type="button"
            onClick={() => setScriptOpen((v) => !v)}
            className="w-full flex items-center justify-between gap-2 text-left"
          >
            <span className="inline-flex items-center gap-2 text-[13.5px] font-semibold text-ink">
              <FileText size={15} className="text-accent" />
              General call script template (from email outreach)
            </span>
            <span className="text-[12px] text-muted inline-flex items-center gap-1">
              {scriptOpen ? <>Hide <ChevronUp size={14} /></> : <>Show script <ChevronDown size={14} /></>}
            </span>
          </button>
          {scriptOpen && (
            <div className="mt-3 rounded-lg border border-line bg-surface-2 p-3.5 text-[13px] text-ink space-y-2">
              {data.script.subject && (
                <div className="text-[12px] text-muted">
                  Topic: <strong className="text-ink">{data.script.subject}</strong>
                </div>
              )}
              <pre className="m-0 whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-ink">
                {data.script.body}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Filter & search bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["todo", "To call", leads.filter((l) => !l.logistics_called_at).length],
              ["called", "Called", leads.filter((l) => Boolean(l.logistics_called_at)).length],
              ["warm", "Talking / Has goods", leads.filter((l) => l.status === "talking" || l.status === "has_goods").length],
              ["all", "All", leads.length],
            ] as const
          ).map(([k, label, n]) => (
            <button key={k} type="button" onClick={() => setFilter(k)} className={`ui-opt ${filter === k ? "on" : ""}`}>
              {label} <span className="tabular-nums opacity-60 ml-1">{n}</span>
            </button>
          ))}
        </div>
        <label className="ui-search w-72 max-w-full">
          <Search size={14} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search company, phone, city, notes"
            aria-label="Search shared no-email leads"
          />
        </label>
      </div>

      {/* Lead cards */}
      {shown.length === 0 ? (
        <div className="py-16 text-center text-[13px] text-muted">
          {leads.length === 0
            ? "No warehouses have been shared yet. Share no-email leads from Cold calls > No email."
            : "No warehouses match this filter."}
        </div>
      ) : (
        <div className="space-y-3">
          {shown.map((l) => {
            const d = draftOf(l);
            const isCalled = Boolean(l.logistics_called_at);
            const busy = savingId === l.id;
            return (
              <div key={l.id} className="cc-panel p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          className="cc-check"
                          checked={isCalled}
                          disabled={busy}
                          onChange={(e) => saveLead(l, e.target.checked)}
                          aria-label={`Mark ${l.company} reached out`}
                        />
                        <span className="text-[14.5px] font-semibold text-ink">{l.company}</span>
                      </label>
                      <StatusPill tone={l.status === "has_goods" ? "success" : l.status === "talking" ? "accent" : "neutral"}>
                        {STATUS_LABEL[l.status] ?? l.status}
                      </StatusPill>
                      {isCalled && (
                        <span className="text-[11.5px] text-success-ink inline-flex items-center gap-1">
                          <CheckCircle2 size={12} />
                          Called{l.logistics_called_by ? ` by ${l.logistics_called_by}` : ""}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-muted">
                      {l.contact_name && <span>Contact: <strong className="text-ink font-medium">{l.contact_name}</strong></span>}
                      {(l.city || l.state) && <span>{[l.city, l.state].filter(Boolean).join(", ")}</span>}
                      {l.phone ? (
                        <a href={`tel:${l.phone}`} className="inline-flex items-center gap-1 text-accent font-medium hover:underline">
                          <Phone size={12} />
                          {l.phone}
                        </a>
                      ) : (
                        <span className="text-faint">No phone number</span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Call outcome for ${l.company}`}
                      value={d.outcome}
                      onChange={(e) => setDraft(l.id, { outcome: e.target.value }, l)}
                      className="ui-btn !text-[12px]"
                    >
                      <option value="">Call outcome...</option>
                      {OUTCOMES.map(([k, label]) => (
                        <option key={k} value={k}>{label}</option>
                      ))}
                    </select>
                    <select
                      aria-label={`Status for ${l.company}`}
                      value={d.status}
                      onChange={(e) => setDraft(l.id, { status: e.target.value as LeadStatus }, l)}
                      className="ui-btn !text-[12px]"
                    >
                      {CALL_STATUSES.map((st) => (
                        <option key={st} value={st}>{STATUS_LABEL[st]}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="mt-3 flex flex-col sm:flex-row items-stretch sm:items-end gap-2">
                  <textarea
                    rows={2}
                    value={d.notes}
                    onChange={(e) => setDraft(l.id, { notes: e.target.value }, l)}
                    placeholder="Write call notes, who you spoke with, inventory details, or next steps..."
                    className="flex-1 min-w-0 rounded-lg border border-line bg-surface px-3 py-2 text-[12.5px] text-ink placeholder:text-faint focus:outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => saveLead(l, true)}
                    className="ui-btn primary shrink-0"
                  >
                    {busy ? "Saving..." : savedId === l.id ? "Saved" : "Save update"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
