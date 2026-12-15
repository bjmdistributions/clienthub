import { useState } from "react";
import {
  Check,
  ExternalLink,
  KeyRound,
  Mail,
  RefreshCw,
  Search,
  Sparkles,
  UserPlus,
} from "lucide-react";
import {
  agentApi,
  type EnrichBatchReport,
  type FoundLead,
  type LeadSearchReport,
} from "../../lib/agentApi";
import { toast } from "../Toast";

const PRESETS: { label: string; query: string; list: string }[] = [
  {
    label: "3PL Fulfillment Warehouses",
    query: "warehouse 3PLs that do fulfillment",
    list: "3PL Fulfillment Warehouses",
  },
  {
    label: "Apparel & Footwear Liquidators",
    query: "apparel and footwear wholesale liquidation distributors",
    list: "Apparel & Footwear Distributors",
  },
  {
    label: "Overstock / Closeout Warehouses",
    query: "overstock closeout surplus warehouse managers",
    list: "Overstock Warehouses",
  },
];

export interface EclipseLeadFinderProps {
  monidReady: boolean;
  isOwner: boolean;
  onOpenKeys: () => void;
  onOpenColdCalls: () => void;
}

export function EclipseLeadFinder({
  monidReady,
  isOwner,
  onOpenKeys,
  onOpenColdCalls,
}: EclipseLeadFinderProps) {
  const [mode, setMode] = useState<"find" | "enrich">("find");

  // Find New Leads state
  const [query, setQuery] = useState("");
  const [location, setLocation] = useState("");
  const [targetCount, setTargetCount] = useState<number>(50);
  const [enrichEmails, setEnrichEmails] = useState<number>(20);
  const [listName, setListName] = useState("");
  const [queueEmails, setQueueEmails] = useState(false);
  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState(false);
  const [report, setReport] = useState<LeadSearchReport | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [importedResult, setImportedResult] = useState<{
    added: number;
    skipped: number;
    queued: number;
    list: string;
  } | null>(null);

  // Enrich Existing state
  const [enrichMode, setEnrichMode] = useState<"noemail" | "bounced">("noemail");
  const [enrichLimit, setEnrichLimit] = useState<number>(15);
  const [enriching, setEnriching] = useState(false);
  const [applyingEnrich, setApplyingEnrich] = useState(false);
  const [enrichReport, setEnrichReport] = useState<EnrichBatchReport | null>(null);
  const [enrichApplied, setEnrichApplied] = useState<number | null>(null);

  const runSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = query.trim();
    if (!q || searching) return;
    setSearching(true);
    setImportedResult(null);
    try {
      const res = await agentApi.findLeads({
        query: q,
        location: location.trim(),
        target_count: targetCount,
        enrich_emails: enrichEmails,
      });
      setReport(res.report);
      setSelected(new Set(res.report.leads.map((_, i) => i)));
      if (!listName.trim()) {
        setListName(`Eclipse · ${q.slice(0, 42)}`);
      }
      if (res.report.leads.length === 0) {
        toast("No net-new leads matched (all found were already in Ecliptr)");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Lead search failed", "error");
    } finally {
      setSearching(false);
    }
  };

  const toggleIdx = (i: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  };

  const runImport = async () => {
    if (!report || importing) return;
    const picked: FoundLead[] = report.leads.filter((_, i) => selected.has(i));
    if (picked.length === 0) {
      toast("Select at least one lead to import", "error");
      return;
    }
    setImporting(true);
    try {
      const res = await agentApi.importLeads({
        leads: picked,
        list_name: listName.trim() || `Eclipse · ${query.trim().slice(0, 42)}`,
        queue_emails: queueEmails,
      });
      setImportedResult({
        added: res.added,
        skipped: res.skipped_count,
        queued: res.queued,
        list: res.list,
      });
      toast(`Imported ${res.added} net-new leads into Cold Calls`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Import failed", "error");
    } finally {
      setImporting(false);
    }
  };

  const runEnrich = async () => {
    if (enriching) return;
    setEnriching(true);
    setEnrichApplied(null);
    try {
      const res = await agentApi.enrichLeads({
        mode: enrichMode,
        limit: enrichLimit,
      });
      setEnrichReport(res.report);
      if (res.report.updates.length === 0) {
        toast("No new work emails resolved for those leads");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Enrichment failed", "error");
    } finally {
      setEnriching(false);
    }
  };

  const applyEnrich = async () => {
    if (!enrichReport || enrichReport.updates.length === 0 || applyingEnrich) return;
    setApplyingEnrich(true);
    try {
      const res = await agentApi.applyLeadEnrichments({
        updates: enrichReport.updates,
        queue_emails: queueEmails,
      });
      setEnrichApplied(res.updated);
      toast(`Updated ${res.updated} Cold Calls leads with verified emails`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save updates", "error");
    } finally {
      setApplyingEnrich(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {!monidReady && (
        <div className="rounded-xl border border-line bg-surface-2 p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
              <KeyRound size={14} className="text-accent" />
              <span>Connect Monid Free People API</span>
            </div>
            {isOwner && (
              <button
                type="button"
                onClick={onOpenKeys}
                className="px-2.5 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium"
              >
                Add free key
              </button>
            )}
          </div>
          <p className="text-[12px] text-muted leading-relaxed m-0">
            Grab a free key at app.monid.ai (no credit card required). Eclipse uses only the $0 free endpoints (30 calls/day per endpoint) and deduplicates against Cold Calls, Suppliers, and Clients automatically.
          </p>
        </div>
      )}

      {/* Mode Switch */}
      <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-surface-2 border border-line">
        <button
          type="button"
          onClick={() => setMode("find")}
          className={`flex items-center justify-center gap-1.5 h-8 rounded-lg text-[12.5px] font-medium transition-colors ${
            mode === "find" ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
          }`}
        >
          <UserPlus size={13} />
          <span>Find New Leads</span>
        </button>
        <button
          type="button"
          onClick={() => setMode("enrich")}
          className={`flex items-center justify-center gap-1.5 h-8 rounded-lg text-[12.5px] font-medium transition-colors ${
            mode === "enrich" ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
          }`}
        >
          <Mail size={13} />
          <span>Enrich Missing</span>
        </button>
      </div>

      {mode === "find" ? (
        <div className="space-y-3.5">
          {/* Quick Presets */}
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setQuery(p.query);
                  setListName(p.list);
                }}
                className="px-2.5 py-1 rounded-lg border border-line bg-surface hover:bg-surface-2 text-[11.5px] text-ink transition-colors"
              >
                {p.label}
              </button>
            ))}
          </div>

          <form onSubmit={runSearch} className="space-y-2.5">
            <div>
              <label className="block text-[11.5px] font-medium text-muted mb-1">
                Who do you want to pull into Cold Calls?
              </label>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="e.g. warehouse 3PLs that do fulfillment"
                className="w-full h-9 rounded-xl bg-surface border border-line px-3 text-[13px] text-ink placeholder:text-muted outline-none focus:border-accent"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-medium text-muted mb-1">
                  Region / State (optional)
                </label>
                <input
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="US, Texas, Midwest..."
                  className="w-full h-8 rounded-lg bg-surface border border-line px-2.5 text-[12.5px] text-ink placeholder:text-muted outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-muted mb-1">
                  Target leads
                </label>
                <div className="grid grid-cols-4 gap-1">
                  {[25, 50, 100, 200].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setTargetCount(n)}
                      className={`h-8 rounded-lg text-[11.5px] font-medium border transition-colors ${
                        targetCount === n
                          ? "bg-accent text-on-accent border-accent"
                          : "bg-surface text-muted border-line hover:text-ink"
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted">
              <label className="flex items-center gap-1.5">
                <span>Verify emails for top</span>
                <select
                  value={enrichEmails}
                  onChange={(e) => setEnrichEmails(Number(e.target.value))}
                  className="bg-surface border border-line rounded-md px-1.5 h-6 text-[11.5px] text-ink"
                >
                  <option value={0}>0 (fast)</option>
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                  <option value={28}>28 (daily cap)</option>
                </select>
              </label>
              <button
                type="submit"
                disabled={!query.trim() || searching}
                className="inline-flex items-center gap-1.5 px-3.5 h-8 rounded-xl bg-accent text-on-accent text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50"
              >
                {searching ? (
                  <>
                    <RefreshCw size={13} className="animate-spin" />
                    <span>Searching & deduping...</span>
                  </>
                ) : (
                  <>
                    <Search size={13} />
                    <span>Find Leads</span>
                  </>
                )}
              </button>
            </div>
          </form>

          {/* Search Results */}
          {report && (
            <div className="rounded-xl border border-line bg-surface p-3 space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                  {report.leads.length} net-new
                </span>
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-muted">
                  {report.duplicates_skipped} duplicates skipped
                </span>
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink">
                  {report.leads.filter((l) => l.email).length} with email
                </span>
              </div>

              {report.note && (
                <div className="text-[11.5px] text-muted bg-surface-2 rounded-lg px-2.5 py-1.5">
                  {report.note}
                </div>
              )}

              {report.leads.length > 0 && (
                <>
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-medium text-muted">
                      Cold Calls list name
                    </label>
                    <input
                      value={listName}
                      onChange={(e) => setListName(e.target.value)}
                      placeholder="3PL Fulfillment Warehouses"
                      className="w-full h-8 rounded-lg bg-surface-2 border border-line px-2.5 text-[12px] text-ink outline-none focus:border-accent"
                    />
                  </div>

                  <div className="max-h-[240px] overflow-y-auto divide-y divide-line border border-line rounded-lg">
                    {report.leads.map((l, i) => {
                      const on = selected.has(i);
                      return (
                        <label
                          key={`${l.company}-${l.contact_name}-${i}`}
                          className="flex items-start gap-2.5 px-2.5 py-2 hover:bg-surface-2/60 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => toggleIdx(i)}
                            className="mt-0.5"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <span className="text-[12.5px] font-medium text-ink truncate">
                                {l.company}
                              </span>
                              {(l.city || l.state) && (
                                <span className="text-[11px] text-muted">
                                  {[l.city, l.state].filter(Boolean).join(", ")}
                                </span>
                              )}
                            </div>
                            <div className="text-[11.5px] text-muted truncate">
                              {l.contact_name}
                              {l.title ? ` · ${l.title}` : ""}
                            </div>
                            {l.email && (
                              <div className="text-[11px] text-accent truncate">{l.email}</div>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <label className="flex items-center gap-1.5 text-[11.5px] text-muted cursor-pointer">
                      <input
                        type="checkbox"
                        checked={queueEmails}
                        onChange={(e) => setQueueEmails(e.target.checked)}
                      />
                      <span>Auto-queue first cold emails</span>
                    </label>
                    <button
                      type="button"
                      disabled={importing || selected.size === 0}
                      onClick={runImport}
                      className="inline-flex items-center gap-1.5 px-3.5 h-8 rounded-xl bg-accent text-on-accent text-[12px] font-medium hover:opacity-90 disabled:opacity-50"
                    >
                      <Check size={13} />
                      <span>
                        {importing
                          ? "Importing..."
                          : `Import ${selected.size} to Cold Calls`}
                      </span>
                    </button>
                  </div>
                </>
              )}

              {importedResult && (
                <div className="rounded-lg bg-success-bg text-success-ink p-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <span>
                    Added {importedResult.added} leads to "{importedResult.list}"
                    {importedResult.queued > 0 ? ` (${importedResult.queued} emails queued)` : ""}.
                  </span>
                  <button
                    type="button"
                    onClick={onOpenColdCalls}
                    className="inline-flex items-center gap-1 font-semibold underline"
                  >
                    <span>Open Cold Calls</span>
                    <ExternalLink size={12} />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3.5">
          <div className="rounded-xl border border-line bg-surface-2/50 p-3 space-y-2.5">
            <div className="text-[12px] text-muted leading-relaxed">
              Find decision-maker names and verified work emails for warehouses already in Cold Calls. Updates existing rows only — zero duplicates.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setEnrichMode("noemail")}
                className={`px-3 h-7 rounded-lg text-[12px] font-medium border ${
                  enrichMode === "noemail"
                    ? "bg-accent text-on-accent border-accent"
                    : "bg-surface text-muted border-line"
                }`}
              >
                No Email tab
              </button>
              <button
                type="button"
                onClick={() => setEnrichMode("bounced")}
                className={`px-3 h-7 rounded-lg text-[12px] font-medium border ${
                  enrichMode === "bounced"
                    ? "bg-accent text-on-accent border-accent"
                    : "bg-surface text-muted border-line"
                }`}
              >
                Bounced tab
              </button>
              <select
                value={enrichLimit}
                onChange={(e) => setEnrichLimit(Number(e.target.value))}
                className="bg-surface border border-line rounded-lg px-2 h-7 text-[12px] text-ink"
              >
                <option value={10}>Check 10</option>
                <option value={15}>Check 15</option>
                <option value={20}>Check 20</option>
              </select>
            </div>
            <button
              type="button"
              disabled={enriching}
              onClick={runEnrich}
              className="w-full inline-flex items-center justify-center gap-1.5 h-8 rounded-xl bg-accent text-on-accent text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50"
            >
              {enriching ? (
                <>
                  <RefreshCw size={13} className="animate-spin" />
                  <span>Finding verified work emails...</span>
                </>
              ) : (
                <>
                  <Sparkles size={13} />
                  <span>
                    Enrich {enrichMode === "bounced" ? "Bounced" : "No Email"} Leads
                  </span>
                </>
              )}
            </button>
          </div>

          {enrichReport && (
            <div className="rounded-xl border border-line bg-surface p-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                  {enrichReport.updates.length} emails found
                </span>
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-muted">
                  {enrichReport.checked} checked
                </span>
              </div>

              {enrichReport.updates.length > 0 && (
                <>
                  <div className="max-h-[220px] overflow-y-auto divide-y divide-line border border-line rounded-lg">
                    {enrichReport.updates.map((u) => (
                      <div key={u.lead_id} className="px-2.5 py-2 space-y-0.5">
                        <div className="text-[12.5px] font-medium text-ink truncate">
                          {u.company}
                        </div>
                        <div className="text-[11.5px] text-muted truncate">
                          {u.contact_name}
                          {u.title ? ` · ${u.title}` : ""}
                        </div>
                        <div className="text-[11px] text-accent truncate">{u.email}</div>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={applyingEnrich}
                    onClick={applyEnrich}
                    className="w-full inline-flex items-center justify-center gap-1.5 h-8 rounded-xl bg-accent text-on-accent text-[12px] font-medium hover:opacity-90 disabled:opacity-50"
                  >
                    <Check size={13} />
                    <span>
                      {applyingEnrich
                        ? "Saving updates..."
                        : `Update ${enrichReport.updates.length} Cold Calls Leads`}
                    </span>
                  </button>
                </>
              )}

              {enrichApplied !== null && (
                <div className="rounded-lg bg-success-bg text-success-ink p-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <span>Updated {enrichApplied} leads in Cold Calls.</span>
                  <button
                    type="button"
                    onClick={onOpenColdCalls}
                    className="inline-flex items-center gap-1 font-semibold underline"
                  >
                    <span>Open Cold Calls</span>
                    <ExternalLink size={12} />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
