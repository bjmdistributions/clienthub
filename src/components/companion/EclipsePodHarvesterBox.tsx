import { useCallback, useEffect, useState } from "react";
import { Check, Image as ImageIcon, X } from "lucide-react";
import type { FreightBooking } from "../../lib/api";
import { agentApi, type AgentArtifact, type AgentTask } from "../../lib/agentApi";
import { fmtAmount } from "../../lib/format";
import { loadNumber } from "../../lib/logisticsLoad";
import { toast } from "../Toast";
import { CompanionAvatar } from "./CompanionAvatar";

export interface EclipsePodHarvesterBoxProps {
  booking: FreightBooking;
  onApplied?: () => void;
}

export function EclipsePodHarvesterBox({
  booking,
  onApplied,
}: EclipsePodHarvesterBoxProps) {
  const [enabled, setEnabled] = useState(false);
  const [task, setTask] = useState<AgentTask | null>(null);
  const [starting, setStarting] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [resolvedProposalId, setResolvedProposalId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<AgentArtifact | null>(null);

  const checkEnabled = useCallback(async (force = false) => {
    try {
      const p = force ? await agentApi.pulse() : await agentApi.cachedPulse(30_000);
      setEnabled(p.skills?.carrier_pod_harvester === true);
    } catch {
      setEnabled(false);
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

  const fetchLatestTask = useCallback(async (taskId?: string) => {
    try {
      const res = await agentApi.tasks({
        target_id: booking.id,
        skill_kind: "carrier_pod_harvester",
      });
      const list = res.tasks || [];
      const latest = taskId ? list.find((t) => t.id === taskId) ?? list[0] : list[0];
      setTask(latest ?? null);
      return latest ?? null;
    } catch {
      return null;
    }
  }, [booking.id]);

  useEffect(() => {
    if (!enabled) return;
    void fetchLatestTask();
  }, [enabled, fetchLatestTask]);

  const isRunning = task?.status === "pending" || task?.status === "running";

  useEffect(() => {
    if (!enabled || !isRunning || !task?.id) return;
    const id = window.setInterval(() => {
      void fetchLatestTask(task.id);
    }, 3000);
    return () => window.clearInterval(id);
  }, [enabled, isRunning, task?.id, fetchLatestTask]);

  if (!enabled) return null;

  const loadLabel = loadNumber(booking);
  const busy = starting || isRunning;

  const resultObj = (task?.result || {}) as Record<string, unknown>;
  const artifacts: AgentArtifact[] = Array.isArray(resultObj.artifacts)
    ? (resultObj.artifacts as AgentArtifact[])
    : [];
  const firstProof = artifacts.find(
    (a) => a.data_url && (a.kind?.startsWith("image") || a.data_url.startsWith("data:image/"))
  );

  const trackingStatus =
    typeof resultObj.tracking_status === "string" ? resultObj.tracking_status : "";
  const deliveredDate =
    typeof resultObj.delivered_date === "string" ? resultObj.delivered_date : "";
  const podFileName =
    typeof resultObj.pod_file_name === "string" ? resultObj.pod_file_name : "";
  const invoiceAmount =
    typeof resultObj.invoice_amount === "number" ? resultObj.invoice_amount : null;

  const canAttach =
    Boolean(task?.proposal_id) &&
    task?.status === "awaiting_approval" &&
    resolvedProposalId !== task?.proposal_id;

  const handlePullPod = async () => {
    if (busy) return;
    setStarting(true);
    setResolvedProposalId(null);
    try {
      const res = await agentApi.startTask({
        skill_kind: "carrier_pod_harvester",
        target_id: booking.id,
        title: `Pull POD for ${loadLabel}`,
        input: {
          booking_id: booking.id,
          load_number: loadLabel,
          carrier_name: booking.carrier,
          pro_number: booking.pro,
          bol_number: booking.bol,
          tracking_url: booking.tracking_url,
        },
      });
      if (res.task) setTask(res.task);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not start POD harvest", "error");
    } finally {
      setStarting(false);
    }
  };

  const handleAttachPod = async () => {
    if (!task?.proposal_id || resolving) return;
    setResolving(true);
    try {
      await agentApi.resolveProposal(task.proposal_id, true);
      setResolvedProposalId(task.proposal_id);
      toast(`Attached POD to ${loadLabel}`, "success");
      onApplied?.();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not attach POD to load", "error");
    } finally {
      setResolving(false);
    }
  };

  const buttonLabel = busy
    ? task?.progress_label || "Eclipse pulling POD & tracking..."
    : "Eclipse: Pull Signed POD & Tracking";

  const hasHarvestDetails =
    Boolean(trackingStatus || deliveredDate || podFileName || invoiceAmount != null || firstProof || canAttach);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handlePullPod()}
          className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 text-[12.5px] font-medium text-ink transition-colors disabled:opacity-60 whitespace-nowrap"
        >
          <CompanionAvatar mood={busy ? "working" : "idle"} size={18} interactive={false} />
          <span>{buttonLabel}</span>
        </button>
        {task?.status === "failed" && task.error_text && (
          <span className="text-[12px] text-danger-ink">{task.error_text}</span>
        )}
      </div>

      {hasHarvestDetails && (
        <div className="rounded-xl border border-line bg-surface-2/50 p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex-1 basis-40 min-w-0 text-[12px] font-medium text-ink truncate">
              Harvested POD &amp; carrier details for {loadLabel}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {firstProof && (
                <button
                  type="button"
                  onClick={() => setLightbox(firstProof)}
                  className="inline-flex items-center gap-1 px-2 h-7 rounded-lg border border-line bg-surface hover:bg-surface-3 text-[11.5px] text-ink"
                >
                  <ImageIcon size={12} />
                  <span>Proof</span>
                </button>
              )}
              {canAttach && (
                <button
                  type="button"
                  disabled={resolving}
                  onClick={() => void handleAttachPod()}
                  className="inline-flex items-center gap-1 px-2.5 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50"
                >
                  <Check size={11} />
                  <span>{resolving ? "Attaching..." : "Attach POD to Load"}</span>
                </button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {trackingStatus && (
              <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                {trackingStatus}
              </span>
            )}
            {deliveredDate && (
              <span className="px-2 py-0.5 rounded-full bg-surface border border-line text-ink">
                Delivered {deliveredDate}
              </span>
            )}
            {podFileName && (
              <span className="px-2 py-0.5 rounded-full bg-surface border border-line text-ink">
                {podFileName}
              </span>
            )}
            {invoiceAmount != null && (
              <span className="px-2 py-0.5 rounded-full bg-surface border border-line text-ink tabular-nums font-medium">
                Bill {fmtAmount(invoiceAmount)}
              </span>
            )}
          </div>
        </div>
      )}

      {lightbox && lightbox.data_url && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-ink/70 p-4"
          onClick={() => setLightbox(null)}
        >
          <div
            className="max-w-2xl w-full rounded-2xl border border-line bg-surface shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b border-line flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-ink truncate">
                {lightbox.label || "Carrier POD proof"}
              </span>
              <button
                type="button"
                onClick={() => setLightbox(null)}
                aria-label="Close proof preview"
                className="p-1 rounded-lg text-muted hover:text-ink hover:bg-surface-2"
              >
                <X size={15} />
              </button>
            </div>
            <div className="p-3 bg-surface-2 flex items-center justify-center max-h-[75vh] overflow-auto">
              <img
                src={lightbox.data_url}
                alt={lightbox.label || "Carrier POD proof"}
                className="max-w-full max-h-[70vh] rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
