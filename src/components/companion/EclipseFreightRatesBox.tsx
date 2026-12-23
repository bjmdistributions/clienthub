import { useCallback, useEffect, useState } from "react";
import { Check, Image as ImageIcon, X } from "lucide-react";
import type { FreightBooking } from "../../lib/api";
import { agentApi, type AgentArtifact, type AgentTask } from "../../lib/agentApi";
import { loadNumber } from "../../lib/logisticsLoad";
import { toast } from "../Toast";
import { CompanionAvatar } from "./CompanionAvatar";

export interface EclipseFreightRatesBoxProps {
  booking: FreightBooking;
  compact?: boolean;
  onPickRate?: (rateDollars: number, carrierName: string, noteLine: string) => void;
  onApplied?: () => void;
}

interface PortalRateItem {
  portal_name: string;
  carrier_name: string;
  service?: string;
  rate_dollars: number;
  transit_days?: number;
  quote_ref?: string;
}

function fmtRate(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

export function EclipseFreightRatesBox({
  booking,
  compact = false,
  onPickRate,
  onApplied,
}: EclipseFreightRatesBoxProps) {
  const [enabled, setEnabled] = useState(false);
  const [task, setTask] = useState<AgentTask | null>(null);
  const [starting, setStarting] = useState(false);
  const [resolvingIdx, setResolvingIdx] = useState<number | null>(null);
  const [lightbox, setLightbox] = useState<AgentArtifact | null>(null);

  const checkEnabled = useCallback(async (force = false) => {
    try {
      const p = force ? await agentApi.pulse() : await agentApi.cachedPulse(30_000);
      setEnabled(Boolean(p.skills?.freight_portal_rates));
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

  const fetchLatestTask = useCallback(async () => {
    try {
      const res = await agentApi.tasks({
        target_id: booking.id,
        skill_kind: "freight_portal_rates",
      });
      const latest = (res.tasks || [])[0] ?? null;
      setTask(latest);
      return latest;
    } catch {
      return null;
    }
  }, [booking.id]);

  useEffect(() => {
    if (!enabled || compact) return;
    void fetchLatestTask();
  }, [enabled, compact, fetchLatestTask]);

  const isRunning = task?.status === "pending" || task?.status === "running";

  useEffect(() => {
    if (!enabled || !isRunning) return;
    const id = window.setInterval(() => {
      void fetchLatestTask();
    }, 3000);
    return () => window.clearInterval(id);
  }, [enabled, isRunning, fetchLatestTask]);

  if (!enabled) return null;

  const loadLabel = loadNumber(booking);
  const busy = starting || isRunning;

  const resultObj = (task?.result || {}) as Record<string, unknown>;
  const rates: PortalRateItem[] = Array.isArray(resultObj.rates)
    ? (resultObj.rates as PortalRateItem[])
    : [];
  const artifacts: AgentArtifact[] = Array.isArray(resultObj.artifacts)
    ? (resultObj.artifacts as AgentArtifact[])
    : [];
  const firstProof = artifacts.find(
    (a) => a.data_url && (a.kind?.startsWith("image") || a.data_url.startsWith("data:image/"))
  );

  const handlePull = async () => {
    if (busy) return;
    setStarting(true);
    try {
      const res = await agentApi.startTask({
        skill_kind: "freight_portal_rates",
        target_id: booking.id,
        title: `Pull portal rates for ${loadLabel}`,
        input: {
          booking_id: booking.id,
          load_number: loadLabel,
          pickup_address: booking.can_see_addresses ? booking.pickup_address : undefined,
          delivery_address: booking.can_see_addresses ? booking.delivery_address : undefined,
          pallets: booking.pallets,
          pieces: booking.pieces,
          weight_lbs: booking.weight_lbs,
          freight_class: booking.freight_class,
          dimensions: booking.dimensions,
          equipment: booking.equipment,
          accessorials: booking.accessorials,
        },
      });
      if (res.task) setTask(res.task);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not start portal rate pull", "error");
    } finally {
      setStarting(false);
    }
  };

  const handleUseRate = async (r: PortalRateItem, idx: number) => {
    const noteLine = `Portal quote: ${r.carrier_name} via ${r.portal_name} (${fmtRate(r.rate_dollars)}${
      r.transit_days != null ? `, ${r.transit_days}d` : ""
    }${r.quote_ref ? `, Ref ${r.quote_ref}` : ""})`;
    if (onPickRate) {
      onPickRate(r.rate_dollars, r.carrier_name, noteLine);
      return;
    }
    if (task?.proposal_id) {
      setResolvingIdx(idx);
      try {
        await agentApi.resolveProposal(task.proposal_id, true, idx);
        toast(`Applied ${fmtRate(r.rate_dollars)} quote to ${loadLabel}`);
        onApplied?.();
      } catch (e) {
        toast(e instanceof Error ? e.message : "Could not apply portal quote", "error");
      } finally {
        setResolvingIdx(null);
      }
    }
  };

  const buttonLabel = busy
    ? task?.progress_label ||
      (task?.progress_total
        ? `Eclipse checking portals (${task.progress_step}/${task.progress_total})...`
        : "Eclipse checking portals...")
    : "Eclipse: Pull Portal Rates";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handlePull()}
          className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 text-[12.5px] font-medium text-ink transition-colors disabled:opacity-60 whitespace-nowrap"
        >
          <CompanionAvatar mood={busy ? "working" : "idle"} size={18} interactive={false} />
          <span>{buttonLabel}</span>
        </button>
        {task?.status === "failed" && task.error_text && (
          <span className="text-[12px] text-danger-ink">{task.error_text}</span>
        )}
      </div>

      {rates.length > 0 && (
        <div className="rounded-xl border border-line bg-surface-2/50 p-2.5 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-muted">
              Portal quotes for {loadLabel}
            </span>
            {firstProof && (
              <button
                type="button"
                onClick={() => setLightbox(firstProof)}
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-accent hover:underline"
              >
                <ImageIcon size={12} />
                <span>Proof</span>
              </button>
            )}
          </div>
          <div className="space-y-1.5">
            {rates.map((r, idx) => (
              <div
                key={`${r.portal_name}-${r.carrier_name}-${idx}`}
                className="rounded-lg border border-line bg-surface px-2.5 py-2 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex-1 basis-40 min-w-0">
                  <div className="text-[12.5px] font-medium text-ink truncate">
                    {r.carrier_name} · {r.portal_name}
                  </div>
                  <div className="text-[11.5px] text-muted truncate">
                    {[
                      fmtRate(r.rate_dollars),
                      r.transit_days != null ? `${r.transit_days}d transit` : "",
                      r.service || "",
                      r.quote_ref ? `Ref ${r.quote_ref}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  {firstProof && (
                    <button
                      type="button"
                      onClick={() => setLightbox(firstProof)}
                      className="px-2 h-7 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 text-[11.5px] text-ink"
                    >
                      Proof
                    </button>
                  )}
                  {(onPickRate || task?.proposal_id) && (
                    <button
                      type="button"
                      disabled={resolvingIdx !== null}
                      onClick={() => void handleUseRate(r, idx)}
                      className="inline-flex items-center gap-1 px-2.5 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50"
                    >
                      <Check size={11} />
                      <span>{resolvingIdx === idx ? "Applying..." : "Use Rate"}</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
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
                {lightbox.label || "Portal quote proof"}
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
                alt={lightbox.label || "Portal quote proof"}
                className="max-w-full max-h-[70vh] rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
