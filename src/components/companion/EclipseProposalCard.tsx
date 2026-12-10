import { Check, Send, ShieldCheck, X } from "lucide-react";
import type { AgentProposal } from "../../lib/agentApi";

export interface EclipseProposalCardProps {
  proposal: AgentProposal;
  resolving: boolean;
  onApprove: (proposal: AgentProposal) => void;
  onDismiss: (proposal: AgentProposal) => void;
  onOpenNewsletter?: (proposal: AgentProposal) => void;
}

export function EclipseProposalCard({
  proposal: p,
  resolving,
  onApprove,
  onDismiss,
  onOpenNewsletter,
}: EclipseProposalCardProps) {
  const pl = (p.payload || {}) as Record<string, unknown>;
  const isTeamMessage = p.action_kind === "send_team_message";
  const isNewsletter = p.action_kind === "open_newsletter_outreach";
  const teamRecipient = typeof pl.recipient_name === "string" ? pl.recipient_name : "";
  const teamMessage = typeof pl.message === "string" ? pl.message : "";
  const isRoom = Boolean(pl.is_room);

  const statusLabel =
    p.status === "pending"
      ? "Approval needed"
      : p.status === "approved"
      ? isTeamMessage
        ? "Sent"
        : "Approved"
      : "Dismissed";

  const statusTone =
    p.status === "approved"
      ? "bg-success-bg text-success-ink"
      : p.status === "dismissed"
      ? "bg-surface-3 text-muted"
      : "bg-warning-bg text-warning-ink";

  return (
    <div
      className={`w-[92%] rounded-xl border p-3 shadow-sm space-y-2 ${
        p.status === "pending"
          ? "border-accent bg-surface"
          : "border-line bg-surface"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <ShieldCheck
            size={14}
            className={p.status === "pending" ? "text-accent flex-shrink-0" : "text-muted flex-shrink-0"}
          />
          <div className="text-[12.5px] font-semibold text-ink truncate">{p.title}</div>
        </div>
        <span className={`text-[10.5px] px-2 py-0.5 rounded-full font-medium whitespace-nowrap flex-shrink-0 ${statusTone}`}>
          {statusLabel}
        </span>
      </div>

      {isTeamMessage ? (
        <div className="space-y-1.5">
          {teamRecipient && (
            <div className="text-[11.5px] text-muted">
              To:{" "}
              <span className="font-medium text-ink">
                {teamRecipient}
                {isRoom ? " (Team chat)" : ""}
              </span>
            </div>
          )}
          {teamMessage && (
            <div className="rounded-lg bg-surface-2 border border-line px-2.5 py-2 text-[12px] text-ink whitespace-pre-wrap break-words">
              {teamMessage}
            </div>
          )}
        </div>
      ) : (
        <div className="text-[11.5px] text-muted whitespace-pre-wrap break-words">{p.summary}</div>
      )}

      {isNewsletter && onOpenNewsletter ? (
        p.status !== "dismissed" && (
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={resolving}
              onClick={() => onOpenNewsletter(p)}
              className="flex items-center gap-1.5 px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50"
            >
              <Send size={11} /> Open in Newsletter
            </button>
            {p.status === "pending" && (
              <button
                type="button"
                disabled={resolving}
                onClick={() => onDismiss(p)}
                className="flex items-center gap-1 px-2.5 h-7 rounded-lg bg-surface-2 hover:bg-surface-3 text-muted text-[11.5px] disabled:opacity-50"
              >
                <X size={11} /> Dismiss
              </button>
            )}
          </div>
        )
      ) : (
        p.status === "pending" && (
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={resolving}
              onClick={() => onApprove(p)}
              className="flex items-center gap-1.5 px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50"
            >
              {isTeamMessage ? <Send size={11} /> : <Check size={12} />}
              {resolving ? "Working..." : isTeamMessage ? "Approve & Send" : "Approve"}
            </button>
            <button
              type="button"
              disabled={resolving}
              onClick={() => onDismiss(p)}
              className="flex items-center gap-1 px-2.5 h-7 rounded-lg bg-surface-2 hover:bg-surface-3 text-muted text-[11.5px] disabled:opacity-50"
            >
              <X size={11} /> Dismiss
            </button>
          </div>
        )
      )}
    </div>
  );
}
