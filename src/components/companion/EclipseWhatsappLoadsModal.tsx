import { useCallback, useEffect, useState } from "react";
import { Check, RefreshCw, X } from "lucide-react";
import { api, type ApproveLotInput, type InboundLoad, type ParsedLoad } from "../../lib/api";
import { agentApi, type AgentTask } from "../../lib/agentApi";
import { fmtAmount } from "../../lib/format";
import StatusPill from "../StatusPill";
import { toast } from "../Toast";
import { CompanionAvatar } from "./CompanionAvatar";

export interface EclipseWhatsappLoadsButtonProps {
  onApplied: () => void;
}

function buildLotInputs(load: InboundLoad): ApproveLotInput[] {
  const photos = Array.isArray(load.photos) ? load.photos : [];
  const parsed: ParsedLoad[] = Array.isArray(load.parsed) ? load.parsed : [];
  if (parsed.length === 0) {
    return [
      {
        name: load.sender ? `Load from ${load.sender}` : "WhatsApp Supplier Load",
        quantity: 1,
        total_cost: 0,
        asking_price: 0,
        price_type: "per_unit",
        supplier: load.sender || null,
        notes: load.body || null,
        photos,
      },
    ];
  }
  return parsed.map((p) => {
    const pt = p.price_type === "per_unit" || p.price_type === "total" ? p.price_type : "per_unit";
    const notes = [p.notes, p.condition ? `Condition: ${p.condition}` : "", !p.notes ? load.body : ""]
      .filter(Boolean)
      .join(" · ");
    return {
      name: (p.title || "").trim() || (load.sender ? `Load from ${load.sender}` : "WhatsApp Supplier Load"),
      description: p.description ?? null,
      category: p.category ?? null,
      quantity: p.quantity ?? 1,
      total_cost: p.total_cost ?? p.unit_price ?? 0,
      asking_price: p.asking_price ?? 0,
      price_type: pt,
      supplier: p.supplier || load.sender || null,
      location: p.location ?? null,
      notes: notes || null,
      photos,
    };
  });
}

function fmtReceived(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function EclipseWhatsappLoadsButton({ onApplied }: EclipseWhatsappLoadsButtonProps) {
  const [visible, setVisible] = useState(true);
  const [scoutEnabled, setScoutEnabled] = useState(true);
  const [open, setOpen] = useState(false);
  const [loads, setLoads] = useState<InboundLoad[]>([]);
  const [loadingLoads, setLoadingLoads] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);

  const [catchTask, setCatchTask] = useState<AgentTask | null>(null);
  const [startingCatch, setStartingCatch] = useState(false);
  const [resolvingProposal, setResolvingProposal] = useState(false);
  const [resolvedProposalId, setResolvedProposalId] = useState<string | null>(null);

  const [scoutTask, setScoutTask] = useState<AgentTask | null>(null);
  const [startingScout, setStartingScout] = useState(false);
  const [resolvingScout, setResolvingScout] = useState(false);
  const [resolvedScoutProposalId, setResolvedScoutProposalId] = useState<string | null>(null);

  const checkEnabled = useCallback(async (force = false) => {
    try {
      const p = force ? await agentApi.pulse() : await agentApi.cachedPulse(30_000);
      setVisible(p.skills?.whatsapp_lot_sync !== false);
      setScoutEnabled(p.skills?.auction_deal_scout !== false);
    } catch {
      setVisible(true);
      setScoutEnabled(true);
    }
  }, []);

  const refreshLoads = useCallback(async () => {
    setLoadingLoads(true);
    try {
      const rows = await api.listInboundLoads().catch(() => []);
      setLoads(Array.isArray(rows) ? rows : []);
    } finally {
      setLoadingLoads(false);
    }
  }, []);

  useEffect(() => {
    void checkEnabled(false);
    const onSkillsUpdated = () => {
      void checkEnabled(true);
    };
    window.addEventListener("eclipse-skills-updated", onSkillsUpdated);
    return () => window.removeEventListener("eclipse-skills-updated", onSkillsUpdated);
  }, [checkEnabled]);

  useEffect(() => {
    if (!visible) return;
    void refreshLoads();
  }, [visible, refreshLoads]);

  const fetchLatestCatchTask = useCallback(async (taskId?: string) => {
    try {
      const res = await agentApi.tasks({ skill_kind: "whatsapp_catch_loads" });
      const list = res.tasks || [];
      const match = taskId ? list.find((t) => t.id === taskId) ?? list[0] : list[0];
      if (match) setCatchTask(match);
      return match ?? null;
    } catch {
      return null;
    }
  }, []);

  const fetchLatestScoutTask = useCallback(async (taskId?: string) => {
    try {
      const res = await agentApi.tasks({ skill_kind: "auction_deal_scout" });
      const list = res.tasks || [];
      const match = taskId ? list.find((t) => t.id === taskId) ?? list[0] : list[0];
      if (match) setScoutTask(match);
      return match ?? null;
    } catch {
      return null;
    }
  }, []);

  const isCatchRunning =
    catchTask?.status === "pending" || catchTask?.status === "running";
  const isScoutRunning =
    scoutTask?.status === "pending" || scoutTask?.status === "running";

  useEffect(() => {
    if (!open || !isCatchRunning || !catchTask?.id) return;
    const id = window.setInterval(() => {
      void fetchLatestCatchTask(catchTask.id);
    }, 3000);
    return () => window.clearInterval(id);
  }, [open, isCatchRunning, catchTask?.id, fetchLatestCatchTask]);

  useEffect(() => {
    if (!open || !isScoutRunning || !scoutTask?.id) return;
    const id = window.setInterval(() => {
      void fetchLatestScoutTask(scoutTask.id);
    }, 3000);
    return () => window.clearInterval(id);
  }, [open, isScoutRunning, scoutTask?.id, fetchLatestScoutTask]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!visible) return null;

  const busyCatch = startingCatch || isCatchRunning;
  const busyScout = startingScout || isScoutRunning;

  const handleOpen = () => {
    setOpen(true);
    void refreshLoads();
    void fetchLatestCatchTask();
    if (scoutEnabled) void fetchLatestScoutTask();
  };

  const handleCatch = async () => {
    if (busyCatch) return;
    setStartingCatch(true);
    setResolvedProposalId(null);
    try {
      const res = await agentApi.startTask({
        skill_kind: "whatsapp_catch_loads",
        title: "Catch supplier WhatsApp loads",
      });
      if (res.task) setCatchTask(res.task);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not catch WhatsApp loads", "error");
    } finally {
      setStartingCatch(false);
    }
  };

  const handleScout = async () => {
    if (busyScout) return;
    setStartingScout(true);
    setResolvedScoutProposalId(null);
    try {
      const res = await agentApi.startTask({
        skill_kind: "auction_deal_scout",
        title: "Scout buyer-matched liquidation deals",
      });
      if (res.task) setScoutTask(res.task);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not scout liquidation deals", "error");
    } finally {
      setStartingScout(false);
    }
  };

  const handleAddToInbox = async () => {
    if (!catchTask?.proposal_id || resolvingProposal) return;
    setResolvingProposal(true);
    try {
      await agentApi.resolveProposal(catchTask.proposal_id, true);
      setResolvedProposalId(catchTask.proposal_id);
      toast("Added caught loads to Inbox", "success");
      await refreshLoads();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not add caught loads", "error");
    } finally {
      setResolvingProposal(false);
    }
  };

  const handleSendScoutDeals = async () => {
    if (!scoutTask?.proposal_id || resolvingScout) return;
    setResolvingScout(true);
    try {
      await agentApi.resolveProposal(scoutTask.proposal_id, true);
      setResolvedScoutProposalId(scoutTask.proposal_id);
      toast("Sent scouted deals to Loads Inbox", "success");
      await refreshLoads();
      onApplied();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not send scouted deals", "error");
    } finally {
      setResolvingScout(false);
    }
  };

  const handleApprove = async (load: InboundLoad) => {
    if (actingId) return;
    setActingId(load.id);
    try {
      const lotInputs = buildLotInputs(load);
      await api.approveInboundLoad(load.id, lotInputs);
      toast(
        lotInputs.length === 1
          ? "Load approved to inventory"
          : `${lotInputs.length} lots approved to inventory`,
        "success",
      );
      await refreshLoads();
      onApplied();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not approve load", "error");
    } finally {
      setActingId(null);
    }
  };

  const handleDismiss = async (load: InboundLoad) => {
    if (actingId) return;
    setActingId(load.id);
    try {
      await api.rejectInboundLoad(load.id);
      toast("Load dismissed");
      await refreshLoads();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not dismiss load", "error");
    } finally {
      setActingId(null);
    }
  };

  const canAddToInbox =
    Boolean(catchTask?.proposal_id) &&
    catchTask?.status === "awaiting_approval" &&
    resolvedProposalId !== catchTask?.proposal_id;

  const canSendScoutDeals =
    Boolean(scoutTask?.proposal_id) &&
    scoutTask?.status === "awaiting_approval" &&
    resolvedScoutProposalId !== scoutTask?.proposal_id;

  const scoutResult = (scoutTask?.result || {}) as Record<string, unknown>;
  const scoutDeals = Array.isArray(scoutResult.deals)
    ? (scoutResult.deals as Array<{
        title: string;
        asking_price?: number;
        quantity?: number;
        source_url?: string;
        matched_buyers?: string[];
      }>)
    : [];

  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        className="ui-btn inline-flex items-center gap-1.5 whitespace-nowrap"
      >
        <CompanionAvatar mood="idle" size={18} interactive={false} />
        <span>Eclipse: WhatsApp Loads</span>
        {loads.length > 0 && (
          <StatusPill tone="accent">{loads.length}</StatusPill>
        )}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setOpen(false)}
        >
          <div
            className="bg-surface rounded-2xl border border-line shadow-xl w-[680px] max-w-[94vw] max-h-[86vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-line flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <CompanionAvatar
                  mood={busyCatch || busyScout ? "working" : "idle"}
                  size={20}
                  interactive={false}
                />
                <h2 className="text-[14px] font-semibold text-ink truncate">
                  WhatsApp Supplier Loads Inbox
                </h2>
                {loads.length > 0 && (
                  <StatusPill tone="accent">{loads.length} pending</StatusPill>
                )}
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close WhatsApp Loads Inbox"
                className="p-1 rounded-lg text-muted hover:text-ink hover:bg-surface-2"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-3 flex-1">
              <div className="rounded-xl border border-line bg-surface-2/60 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex-1 basis-40 min-w-0">
                    <div className="text-[12.5px] font-medium text-ink">
                      Scan allowlisted WhatsApp supplier groups &amp; deal feeds
                    </div>
                    <div className="text-[11.5px] text-muted">
                      {busyCatch
                        ? catchTask?.progress_label || "Checking WhatsApp supplier groups..."
                        : busyScout
                          ? scoutTask?.progress_label || "Scouting liquidation & auction feeds..."
                          : catchTask?.status === "failed" && catchTask.error_text
                            ? catchTask.error_text
                            : scoutTask?.status === "failed" && scoutTask.error_text
                              ? scoutTask.error_text
                              : "Pull unread supplier load posts or scout buyer-matched liquidation deals."}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyCatch}
                      onClick={() => void handleCatch()}
                      className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg bg-accent text-on-accent text-[12px] font-medium hover:opacity-90 disabled:opacity-50"
                    >
                      <CompanionAvatar
                        mood={busyCatch ? "working" : "idle"}
                        size={16}
                        interactive={false}
                      />
                      <span>
                        {busyCatch ? "Catching loads..." : "Eclipse: Catch Supplier WhatsApp Loads"}
                      </span>
                    </button>
                    {scoutEnabled && (
                      <button
                        type="button"
                        disabled={busyScout}
                        onClick={() => void handleScout()}
                        className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-line bg-surface hover:bg-surface-3 text-[12px] font-medium text-ink disabled:opacity-50"
                      >
                        <CompanionAvatar
                          mood={busyScout ? "working" : "idle"}
                          size={16}
                          interactive={false}
                        />
                        <span>
                          {busyScout ? "Scouting deals..." : "Eclipse: Scout Matched Deals"}
                        </span>
                      </button>
                    )}
                    {canAddToInbox && (
                      <button
                        type="button"
                        disabled={resolvingProposal}
                        onClick={() => void handleAddToInbox()}
                        className="inline-flex items-center gap-1 px-2.5 h-8 rounded-lg border border-line bg-surface hover:bg-surface-3 text-[12px] font-medium text-ink disabled:opacity-50"
                      >
                        <Check size={13} />
                        <span>
                          {resolvingProposal ? "Adding..." : "Add to Loads Inbox"}
                        </span>
                      </button>
                    )}
                    {canSendScoutDeals && (
                      <button
                        type="button"
                        disabled={resolvingScout}
                        onClick={() => void handleSendScoutDeals()}
                        className="inline-flex items-center gap-1 px-2.5 h-8 rounded-lg border border-line bg-surface hover:bg-surface-3 text-[12px] font-medium text-ink disabled:opacity-50"
                      >
                        <Check size={13} />
                        <span>
                          {resolvingScout ? "Sending..." : "Send Deals to Loads Inbox"}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
                {scoutEnabled && scoutDeals.length > 0 && (
                  <div className="pt-2 border-t border-line space-y-1.5">
                    <div className="text-[11.5px] font-medium text-ink">
                      Scouted Buyer-Matched Deals ({scoutDeals.length})
                    </div>
                    <div className="space-y-1.5 max-h-[160px] overflow-y-auto">
                      {scoutDeals.map((d, idx) => (
                        <div
                          key={`${d.title}-${idx}`}
                          className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11.5px] space-y-0.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="flex-1 basis-40 min-w-0 font-medium text-ink truncate">
                              {d.title}
                            </span>
                            {d.asking_price != null && (
                              <span className="font-semibold text-ink tabular-nums flex-shrink-0">
                                {fmtAmount(d.asking_price)}
                              </span>
                            )}
                          </div>
                          {Array.isArray(d.matched_buyers) && d.matched_buyers.length > 0 && (
                            <div className="text-[11px] text-success-ink font-medium">
                              Matches: {d.matched_buyers.join(", ")}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-muted">
                  Pending supplier loads ({loads.length})
                </span>
                <button
                  type="button"
                  disabled={loadingLoads}
                  onClick={() => void refreshLoads()}
                  className="inline-flex items-center gap-1 text-[11.5px] text-muted hover:text-ink disabled:opacity-50"
                >
                  <RefreshCw size={12} className={loadingLoads ? "animate-spin" : ""} />
                  <span>Refresh</span>
                </button>
              </div>

              {loads.length === 0 ? (
                <div className="rounded-xl border border-line bg-surface-2/30 py-10 px-4 text-center text-[12.5px] text-muted">
                  {loadingLoads
                    ? "Loading pending WhatsApp supplier loads..."
                    : "No pending supplier loads waiting right now."}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {loads.map((load) => {
                    const first = load.parsed?.[0];
                    const isBusy = actingId === load.id;
                    return (
                      <div
                        key={load.id}
                        className="rounded-xl border border-line bg-surface p-3 space-y-2"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex-1 basis-40 min-w-0">
                            <div className="text-[13px] font-semibold text-ink truncate">
                              {first?.title || load.sender || "WhatsApp Supplier Load"}
                            </div>
                            <div className="text-[11.5px] text-muted truncate">
                              {[
                                load.sender ? `From ${load.sender}` : "",
                                load.received_at ? fmtReceived(load.received_at) : "",
                                load.photos.length > 0
                                  ? `${load.photos.length} photo${load.photos.length === 1 ? "" : "s"}`
                                  : "",
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={actingId !== null}
                              onClick={() => void handleApprove(load)}
                              className="inline-flex items-center gap-1 px-2.5 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50"
                            >
                              <Check size={12} />
                              <span>{isBusy ? "Approving..." : "Approve to Inventory"}</span>
                            </button>
                            <button
                              type="button"
                              disabled={actingId !== null}
                              onClick={() => void handleDismiss(load)}
                              className="inline-flex items-center gap-1 px-2.5 h-7 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 text-[11.5px] text-muted hover:text-ink disabled:opacity-50"
                            >
                              <X size={12} />
                              <span>Dismiss</span>
                            </button>
                          </div>
                        </div>

                        {load.parsed && load.parsed.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 text-[11px]">
                            {first?.quantity != null && (
                              <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink tabular-nums">
                                {first.quantity.toLocaleString()} units
                              </span>
                            )}
                            {first?.asking_price != null && first.asking_price > 0 && (
                              <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink tabular-nums">
                                Ask {fmtAmount(first.asking_price)}
                              </span>
                            )}
                            {first?.location && (
                              <span className="px-2 py-0.5 rounded-full bg-surface-2 text-muted">
                                {first.location}
                              </span>
                            )}
                            {load.parsed.length > 1 && (
                              <span className="px-2 py-0.5 rounded-full bg-surface-3 text-muted">
                                +{load.parsed.length - 1} more parsed lot
                                {load.parsed.length - 1 === 1 ? "" : "s"}
                              </span>
                            )}
                          </div>
                        )}

                        {load.body && (
                          <div className="rounded-lg bg-surface-2 border border-line px-2.5 py-2 text-[11.5px] text-ink-2 whitespace-pre-wrap break-words max-h-[120px] overflow-y-auto">
                            {load.body}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
