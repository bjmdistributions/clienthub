import { useCallback, useEffect, useState } from "react";
import { Check } from "lucide-react";
import { agentApi, type AgentTask } from "../../lib/agentApi";
import { toast } from "../Toast";
import { CompanionAvatar } from "./CompanionAvatar";

export interface EclipseDeepVerifyButtonProps {
  mode: "noemail" | "bounced";
  limit?: number;
  onApplied?: () => void;
}

interface VerifiedUpdateItem {
  company?: string;
  email?: string;
  personal_line?: string;
}

export function EclipseDeepVerifyButton({
  mode,
  limit,
  onApplied,
}: EclipseDeepVerifyButtonProps) {
  const [visible, setVisible] = useState(true);
  const [task, setTask] = useState<AgentTask | null>(null);
  const [starting, setStarting] = useState(false);
  const [applying, setApplying] = useState(false);
  const [appliedProposalId, setAppliedProposalId] = useState<string | null>(null);

  const checkEnabled = useCallback(async (force = false) => {
    try {
      const p = force ? await agentApi.pulse() : await agentApi.cachedPulse(30_000);
      setVisible(p.skills?.deep_lead_qualifier !== false);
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

  const fetchTask = useCallback(async (taskId?: string) => {
    try {
      const res = await agentApi.tasks({ skill_kind: "deep_lead_qualifier" });
      const list = res.tasks || [];
      const match = taskId ? list.find((t) => t.id === taskId) ?? list[0] : list[0];
      if (match) setTask(match);
      return match ?? null;
    } catch {
      return null;
    }
  }, []);

  const isRunning = task?.status === "pending" || task?.status === "running";

  useEffect(() => {
    if (!visible || !isRunning || !task?.id) return;
    const id = window.setInterval(() => {
      void fetchTask(task.id);
    }, 3000);
    return () => window.clearInterval(id);
  }, [visible, isRunning, task?.id, fetchTask]);

  if (!visible) return null;

  const busy = starting || isRunning;

  const handleVerify = async () => {
    if (busy) return;
    setStarting(true);
    setAppliedProposalId(null);
    try {
      const res = await agentApi.startTask({
        skill_kind: "deep_lead_qualifier",
        title: "Deep-verify lead websites",
        input: { mode, limit: limit ?? 25 },
      });
      if (res.task) setTask(res.task);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not start website verification", "error");
    } finally {
      setStarting(false);
    }
  };

  const result = (task?.result || {}) as Record<string, unknown>;
  const updates: VerifiedUpdateItem[] = Array.isArray(result.updates)
    ? (result.updates as VerifiedUpdateItem[])
    : [];
  const checkedCount =
    typeof result.checked_count === "number"
      ? result.checked_count
      : typeof result.checked === "number"
        ? result.checked
        : 0;
  const updateCount =
    typeof result.update_count === "number" ? result.update_count : updates.length;
  const qualifiedSitesCount =
    typeof result.qualified_sites_count === "number" ? result.qualified_sites_count : 0;

  const hasResult =
    Boolean(task && !isRunning && task.status !== "failed" && task.status !== "cancelled") &&
    (typeof result.checked_count === "number" ||
      typeof result.checked === "number" ||
      typeof result.update_count === "number" ||
      updates.length > 0);

  const canApply =
    Boolean(task?.proposal_id) &&
    task?.status === "awaiting_approval" &&
    updateCount > 0 &&
    appliedProposalId !== task?.proposal_id;

  const handleApply = async () => {
    if (!task?.proposal_id || applying) return;
    setApplying(true);
    try {
      await agentApi.resolveProposal(task.proposal_id, true);
      setAppliedProposalId(task.proposal_id);
      toast(`Applied ${updateCount} verified emails`, "success");
      onApplied?.();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not apply verified emails", "error");
    } finally {
      setApplying(false);
    }
  };

  const buttonLabel = busy
    ? task?.progress_label || "Eclipse deep-verifying websites..."
    : "Eclipse: Deep-Verify Websites";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleVerify()}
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
        <div className="rounded-xl border border-line bg-surface-2/50 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-ink tabular-nums flex-1 basis-40 min-w-0">
              {checkedCount} websites scanned · {updateCount} verified emails ·{" "}
              {qualifiedSitesCount} 3PL/wholesale sites
            </span>
            {canApply && (
              <button
                type="button"
                disabled={applying}
                onClick={() => void handleApply()}
                className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50"
              >
                <Check size={12} />
                <span>
                  {applying ? "Applying..." : `Apply ${updateCount} Verified Emails`}
                </span>
              </button>
            )}
          </div>

          {updates.length > 0 && (
            <div className="divide-y divide-line rounded-lg border border-line bg-surface">
              {updates.slice(0, 4).map((u, idx) => (
                <div
                  key={`${u.company || "lead"}-${u.email || idx}`}
                  className="px-2.5 py-1.5 text-[11.5px] text-ink truncate"
                >
                  {[u.company, u.email, u.personal_line].filter(Boolean).join(" · ")}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
