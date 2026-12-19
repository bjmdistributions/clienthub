import { Check, ExternalLink, Mail, Send, ShieldCheck, UserPlus, X } from "lucide-react";
import type { AgentProposal } from "../../lib/agentApi";

export interface EclipseProposalCardProps {
  proposal: AgentProposal;
  resolving: boolean;
  onApprove: (proposal: AgentProposal) => void;
  onDismiss: (proposal: AgentProposal) => void;
  onOpenNewsletter?: (proposal: AgentProposal) => void;
  onOpenColdCalls?: () => void;
}

export function EclipseProposalCard({
  proposal: p,
  resolving,
  onApprove,
  onDismiss,
  onOpenNewsletter,
  onOpenColdCalls,
}: EclipseProposalCardProps) {
  const pl = (p.payload || {}) as Record<string, unknown>;
  const isTeamMessage = p.action_kind === "send_team_message";
  const isNewsletter = p.action_kind === "open_newsletter_outreach";
  const isImportLeads = p.action_kind === "import_cold_call_leads";
  const isEnrichLeads = p.action_kind === "enrich_cold_call_leads";
  const isScheduleDate = p.action_kind === "schedule_calendar_date";
  const isPersonalSchedule = isScheduleDate && pl.scope === "personal";
  const teamRecipient = typeof pl.recipient_name === "string" ? pl.recipient_name : "";
  const teamMessage = typeof pl.message === "string" ? pl.message : "";
  const isRoom = Boolean(pl.is_room);
  const previewRows = Array.isArray(pl.preview) ? (pl.preview as Record<string, unknown>[]) : [];
  const leadCount = typeof pl.lead_count === "number" ? pl.lead_count : previewRows.length;
  const withEmailCount = typeof pl.with_email_count === "number" ? pl.with_email_count : 0;
  const dupesSkipped = typeof pl.duplicates_skipped === "number" ? pl.duplicates_skipped : 0;
  const updateCount = typeof pl.update_count === "number" ? pl.update_count : previewRows.length;

  const statusLabel =
    p.status === "pending"
      ? "Ready to run"
      : p.status === "approved"
      ? isTeamMessage
        ? "Sent"
        : isImportLeads
        ? "Imported"
        : isEnrichLeads
        ? "Updated"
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
      className={`w-[95%] rounded-xl border p-3 shadow-sm space-y-2.5 ${
        p.status === "pending"
          ? "border-accent bg-surface"
          : "border-line bg-surface"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {isImportLeads ? (
            <UserPlus size={14} className="text-accent flex-shrink-0" />
          ) : isEnrichLeads ? (
            <Mail size={14} className="text-accent flex-shrink-0" />
          ) : (
            <ShieldCheck
              size={14}
              className={p.status === "pending" ? "text-accent flex-shrink-0" : "text-muted flex-shrink-0"}
            />
          )}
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
      ) : isImportLeads || isEnrichLeads ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {isImportLeads ? (
              <>
                <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                  {leadCount} net-new
                </span>
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink">
                  {withEmailCount} with email
                </span>
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-muted">
                  {dupesSkipped} dupes skipped
                </span>
              </>
            ) : (
              <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                {updateCount} verified emails matched
              </span>
            )}
          </div>
          {previewRows.length > 0 && (
            <div className="max-h-[150px] overflow-y-auto divide-y divide-line rounded-lg border border-line bg-surface-2/40">
              {previewRows.slice(0, 6).map((row, idx) => {
                const co = String(row.company || "");
                const contact = String(row.contact_name || "");
                const email = String(row.email || "");
                const loc = [String(row.city || ""), String(row.state || "")].filter(Boolean).join(", ");
                return (
                  <div key={`${co}-${idx}`} className="px-2.5 py-1.5 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink truncate">{co}</span>
                      {loc && <span className="text-[10.5px] text-muted flex-shrink-0">{loc}</span>}
                    </div>
                    <div className="text-[11px] text-muted truncate">
                      {contact}
                      {email ? ` · ${email}` : ""}
                    </div>
                  </div>
                );
              })}
              {(isImportLeads ? leadCount : updateCount) > 6 && (
                <div className="px-2.5 py-1 text-[10.5px] text-muted">
                  +{(isImportLeads ? leadCount : updateCount) - 6} more ready
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-1.5">
          {isPersonalSchedule && (
            <div className="flex flex-wrap gap-1.5">
              <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-surface-2 border border-line text-ink font-medium">
                Private · Hidden from company
              </span>
            </div>
          )}
          <div className="text-[11.5px] text-muted whitespace-pre-wrap break-words">{p.summary}</div>
        </div>
      )}

      {isNewsletter && onOpenNewsletter ? (
        p.status !== "dismissed" && (
          <div className="flex items-center gap-2 pt-0.5">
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
      ) : p.status === "pending" ? (
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            disabled={resolving}
            onClick={() => onApprove(p)}
            className="flex items-center gap-1.5 px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50"
          >
            {isTeamMessage ? <Send size={11} /> : <Check size={12} />}
            {resolving
              ? "Working..."
              : isTeamMessage
              ? "Approve & Send"
              : isImportLeads
              ? `Import ${leadCount} to Cold Calls`
              : isEnrichLeads
              ? `Update ${updateCount} Leads`
              : "Approve"}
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
      ) : (isImportLeads || isEnrichLeads) && p.status === "approved" && onOpenColdCalls ? (
        <div className="pt-0.5">
          <button
            type="button"
            onClick={onOpenColdCalls}
            className="inline-flex items-center gap-1 text-[11.5px] font-medium text-accent hover:underline"
          >
            <span>Open Cold Calls</span>
            <ExternalLink size={11} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

