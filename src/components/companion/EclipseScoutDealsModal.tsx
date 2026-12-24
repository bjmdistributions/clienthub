import { useCallback, useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { agentApi, type AgentTask } from "../../lib/agentApi";
import { fmtAmount } from "../../lib/format";
import { toast } from "../Toast";
import { CompanionAvatar } from "./CompanionAvatar";

export interface ScoutedDealItem {
  title: string;
  asking_price?: number;
  quantity?: number;
  source_url?: string;
  matched_buyers?: string[];
}

export function EclipseScoutDealsButton({ onApplied }: { onApplied?: () => void }) {
  const [visible, setVisible] = useState(true);
  const [open, setOpen] = useState(false);
  const [task, setTask] = useState<AgentTask | null>(null);
  const [starting, setStarting] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [resolvedProposalId, setResolvedProposalId] = useState<string | null>(null);

  const checkEnabled = useCallback(async (force = false) => {
    try {
      const p = force ? await agentApi.pulse() : await agentApi.cachedPulse(30_000);
      setVisible(p.skills?.auction_deal_scout !== false);
    } catch {
      setVisible(true);
    }
  }, []);

  useEffect(() => {
    void checkEnabled(false);
    const onSkills = () => void checkEnabled(true);
    window.addEventListener("eclipse-skills-updated", onSkills);
    return () => window.removeEventListener("eclipse-skills-updated", onSkills);
  }, [checkEnabled]);

  const fetchLatest = useCallback(async (taskId?: string) => {
    try {
      const res = await agentApi.tasks({ skill_kind: "auction_deal_scout" });
      const list = res.tasks || [];
      const match = taskId ? list.find((t) => t.id === taskId) ?? list[0] : list[0];
      if (match) setTask(match);
      return match ?? null;
    } catch {
      return null;
    }
  }, []);

  const isRunning = task?.status === "pending" || task?.status === "running";
  const busy = starting || isRunning;

  useEffect(() => {
    if (!open || !isRunning || !task?.id) return;
    const id = window.setInterval(() => {
      void fetchLatest(task.id);
    }, 3000);
    return () => window.clearInterval(id);
  }, [open, isRunning, task?.id, fetchLatest]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!visible) return null;

  const resultObj = (task?.result || {}) as Record<string, unknown>;
  const deals: ScoutedDealItem[] = Array.isArray(resultObj.deals)
    ? (resultObj.deals as ScoutedDealItem[])
    : [];

  const canSendToInbox =
    Boolean(task?.proposal_id) &&
    task?.status === "awaiting_approval" &&
    resolvedProposalId !== task?.proposal_id;

  const handleStart = async () => {
    if (busy) return;
    setStarting(true);
    setResolvedProposalId(null);
    try {
      const res = await agentApi.startTask({
        skill_kind: "auction_deal_scout",
        title: "Scout buyer-matched liquidation deals",
      });
      if (res.task) setTask(res.task);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not scout matched deals", "error");
    } finally {
      setStarting(false);
    }
  };

  const handleSendToInbox = async () => {
    if (!task?.proposal_id || resolving) return;
    setResolving(true);
    try {
      await agentApi.resolveProposal(task.proposal_id, true);
      setResolvedProposalId(task.proposal_id);
      toast("Sent matched deals to Loads Inbox", "success");
      onApplied?.();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not send deals to Loads Inbox", "error");
    } finally {
      setResolving(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          void fetchLatest();
        }}
        className="ui-btn inline-flex items-center gap-1.5 whitespace-nowrap"
      >
        <CompanionAvatar mood={busy ? "working" : "idle"} size={18} interactive={false} />
        <span>Eclipse: Scout Matched Deals</span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setOpen(false)}
        >
          <div
            className="bg-surface rounded-2xl border border-line shadow-xl w-[640px] max-w-[94vw] max-h-[85vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-line flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <CompanionAvatar mood={busy ? "working" : "idle"} size={20} interactive={false} />
                <h2 className="text-[14px] font-semibold text-ink truncate">
                  Eclipse Liquidation &amp; Auction Deal Scout
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close Deal Scout"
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
                      Scout liquidation &amp; auction feeds for your active buyers
                    </div>
                    <div className="text-[11.5px] text-muted">
                      {busy
                        ? task?.progress_label || "Scanning feeds and matching past buyers..."
                        : task?.status === "failed" && task.error_text
                          ? task.error_text
                          : "Finds matching wholesale lots and ranks buyers who bought similar goods."}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleStart()}
                      className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg bg-accent text-on-accent text-[12px] font-medium hover:opacity-90 disabled:opacity-50"
                    >
                      <CompanionAvatar mood={busy ? "working" : "idle"} size={16} interactive={false} />
                      <span>{busy ? "Scouting deals..." : "Eclipse: Scout Matched Deals"}</span>
                    </button>
                    {canSendToInbox && (
                      <button
                        type="button"
                        disabled={resolving}
                        onClick={() => void handleSendToInbox()}
                        className="inline-flex items-center gap-1 px-2.5 h-8 rounded-lg border border-line bg-surface hover:bg-surface-3 text-[12px] font-medium text-ink disabled:opacity-50"
                      >
                        <Check size={13} />
                        <span>{resolving ? "Sending..." : "Send Deals to Loads Inbox"}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {deals.length === 0 ? (
                <div className="rounded-xl border border-line bg-surface-2/30 py-8 px-4 text-center text-[12.5px] text-muted">
                  {busy
                    ? "Scouting configured auction & supplier feed URLs..."
                    : "Click Eclipse: Scout Matched Deals above to find buyer-matched lots."}
                </div>
              ) : (
                <div className="space-y-2">
                  {deals.map((d, idx) => (
                    <div
                      key={`${d.title}-${idx}`}
                      className="rounded-xl border border-line bg-surface p-3 space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex-1 basis-40 min-w-0 text-[13px] font-semibold text-ink truncate">
                          {d.title}
                        </span>
                        {d.asking_price != null && (
                          <span className="text-[12px] font-semibold text-ink tabular-nums flex-shrink-0">
                            {fmtAmount(d.asking_price)}
                          </span>
                        )}
                      </div>
                      {(d.quantity != null || d.source_url) && (
                        <div className="text-[11.5px] text-muted truncate">
                          {[
                            d.quantity != null ? `${d.quantity.toLocaleString()} units` : "",
                            d.source_url || "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      )}
                      {Array.isArray(d.matched_buyers) && d.matched_buyers.length > 0 && (
                        <div className="text-[11.5px] text-success-ink font-medium">
                          Matches: {d.matched_buyers.join(", ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
