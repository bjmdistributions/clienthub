import { useCallback, useEffect, useState } from "react";
import { Check } from "lucide-react";
import { agentApi, type AgentTask } from "../../lib/agentApi";
import StatusPill from "../StatusPill";
import { toast } from "../Toast";
import { CompanionAvatar } from "./CompanionAvatar";

export interface MsrpCandidateItem {
  title: string;
  brand?: string;
  upc?: string;
  qty?: number;
  msrp?: number;
}

export interface EclipseMsrpCheckBoxProps {
  targetId?: string;
  targetLabel: string;
  items: MsrpCandidateItem[];
}

interface MsrpCompResult {
  title?: string;
  claimed_msrp?: number;
  msrp?: number;
  benchmark_price?: number;
  live_price?: number;
  benchmark?: number;
  source?: string;
}

interface MatchedBuyer {
  client_id?: string;
  client_name?: string;
  name?: string;
}

function fmtMoney(n: number): string {
  return `$${n.toLocaleString("en-US", {
    minimumFractionDigits: n % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function EclipseMsrpCheckBox({
  targetId,
  targetLabel,
  items,
}: EclipseMsrpCheckBoxProps) {
  const [visible, setVisible] = useState(true);
  const [task, setTask] = useState<AgentTask | null>(null);
  const [starting, setStarting] = useState(false);
  const [savingProposal, setSavingProposal] = useState(false);
  const [savedProposalId, setSavedProposalId] = useState<string | null>(null);

  const checkEnabled = useCallback(async (force = false) => {
    try {
      const p = force ? await agentApi.pulse() : await agentApi.cachedPulse(30_000);
      setVisible(p.skills?.manifest_msrp_check !== false);
    } catch {
      setVisible(true);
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

  const fetchLatestTask = useCallback(
    async (taskId?: string) => {
      try {
        const res = await agentApi.tasks({
          skill_kind: "manifest_msrp_check",
          target_id: targetId || undefined,
        });
        const list = res.tasks || [];
        const match = taskId ? list.find((t) => t.id === taskId) ?? list[0] : list[0];
        if (match) setTask(match);
        return match ?? null;
      } catch {
        return null;
      }
    },
    [targetId],
  );

  useEffect(() => {
    if (!visible || !targetId) return;
    void fetchLatestTask();
  }, [visible, targetId, fetchLatestTask]);

  const isRunning = task?.status === "pending" || task?.status === "running";

  useEffect(() => {
    if (!visible || !isRunning || !task?.id) return;
    const id = window.setInterval(() => {
      void fetchLatestTask(task.id);
    }, 3000);
    return () => window.clearInterval(id);
  }, [visible, isRunning, task?.id, fetchLatestTask]);

  if (!visible || items.length === 0) return null;

  const busy = starting || isRunning;

  const handleCheck = async () => {
    if (busy) return;
    const topItems = items
      .filter((it) => (it.msrp || 0) > 0)
      .sort((a, b) => (b.qty || 1) * (b.msrp || 0) - (a.qty || 1) * (a.msrp || 0))
      .slice(0, 40);

    if (topItems.length === 0) {
      toast("No items with a claimed MSRP to check", "error");
      return;
    }

    setStarting(true);
    setSavedProposalId(null);
    try {
      const res = await agentApi.startTask({
        skill_kind: "manifest_msrp_check",
        target_id: targetId || "",
        title: `Check MSRPs for ${targetLabel}`,
        input: {
          target_label: targetLabel,
          items: topItems,
        },
      });
      if (res.task) setTask(res.task);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not start MSRP check", "error");
    } finally {
      setStarting(false);
    }
  };

  const handleSaveProposal = async () => {
    if (!task?.proposal_id || savingProposal) return;
    setSavingProposal(true);
    try {
      await agentApi.resolveProposal(task.proposal_id, true);
      setSavedProposalId(task.proposal_id);
      toast("Comp alert saved", "success");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not save comp alert", "error");
    } finally {
      setSavingProposal(false);
    }
  };

  const result = (task?.result || {}) as Record<string, unknown>;
  const rawComps = Array.isArray(result.comps)
    ? (result.comps as MsrpCompResult[])
    : Array.isArray(result.flagged_comps)
      ? (result.flagged_comps as MsrpCompResult[])
      : [];
  const hasResult =
    Boolean(task && !isRunning && task.status !== "failed" && task.status !== "cancelled") &&
    (typeof result.checked_count === "number" ||
      typeof result.flagged_count === "number" ||
      rawComps.length > 0 ||
      (Array.isArray(result.matched_buyers) && result.matched_buyers.length > 0));

  const checkedCount =
    typeof result.checked_count === "number" ? result.checked_count : rawComps.length;
  const flaggedCount =
    typeof result.flagged_count === "number" ? result.flagged_count : rawComps.length;

  const matchedBuyers = Array.isArray(result.matched_buyers)
    ? (result.matched_buyers as Array<MatchedBuyer | string>)
        .map((b) => (typeof b === "string" ? b : b?.client_name || b?.name || ""))
        .filter(Boolean)
    : [];

  const canSaveAlert =
    Boolean(task?.proposal_id) &&
    task?.status === "awaiting_approval" &&
    savedProposalId !== task?.proposal_id;

  const buttonLabel = busy
    ? task?.progress_label || "Eclipse checking MSRPs..."
    : "Eclipse: Check Real MSRPs";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleCheck()}
          className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 text-[12.5px] font-medium text-ink transition-colors disabled:opacity-60 whitespace-nowrap"
        >
          <CompanionAvatar mood={busy ? "working" : "idle"} size={18} interactive={false} />
          <span>{buttonLabel}</span>
        </button>
        {task?.status === "failed" && task.error_text && (
          <span className="text-[12px] text-danger-ink">{task.error_text}</span>
        )}
      </div>

      {hasResult && (
        <div className="rounded-xl border border-line bg-surface-2/50 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1 basis-40 min-w-0">
              <span className="text-[12px] font-medium text-ink tabular-nums">
                {checkedCount} SKUs checked
              </span>
              <StatusPill tone={flaggedCount > 0 ? "warning" : "success"}>
                {flaggedCount > 0
                  ? `${flaggedCount} padded MSRPs flagged`
                  : "MSRPs look realistic"}
              </StatusPill>
            </div>
            {canSaveAlert && (
              <button
                type="button"
                disabled={savingProposal}
                onClick={() => void handleSaveProposal()}
                className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50"
              >
                <Check size={12} />
                <span>{savingProposal ? "Saving..." : "Save Comp Alert"}</span>
              </button>
            )}
          </div>

          {rawComps.length > 0 && (
            <div className="max-h-[200px] overflow-y-auto divide-y divide-line rounded-lg border border-line bg-surface">
              {rawComps.map((c, idx) => {
                const claimed =
                  typeof c.claimed_msrp === "number"
                    ? c.claimed_msrp
                    : typeof c.msrp === "number"
                      ? c.msrp
                      : 0;
                const benchmark =
                  typeof c.benchmark_price === "number"
                    ? c.benchmark_price
                    : typeof c.live_price === "number"
                      ? c.live_price
                      : typeof c.benchmark === "number"
                        ? c.benchmark
                        : 0;
                return (
                  <div
                    key={`${c.title || "comp"}-${idx}`}
                    className="px-2.5 py-1.5 text-[11.5px] flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5"
                  >
                    <span className="font-medium text-ink truncate max-w-full">
                      {c.title || "Untitled item"}
                    </span>
                    <span className="text-muted tabular-nums">
                      Claimed {fmtMoney(claimed)} -&gt; Benchmark {fmtMoney(benchmark)}
                      {c.source ? ` · ${c.source}` : ""}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {matchedBuyers.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-[11px] font-medium text-muted">Matches past buyers:</span>
              {matchedBuyers.map((name) => (
                <StatusPill key={name} tone="accent">
                  {name}
                </StatusPill>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
