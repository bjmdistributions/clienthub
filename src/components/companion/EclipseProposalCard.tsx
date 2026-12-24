import { useState } from "react";
import {
  AlertTriangle,
  Check,
  ExternalLink,
  FileCheck,
  Image as ImageIcon,
  Mail,
  MessageCircle,
  PackagePlus,
  Send,
  Share2,
  ShieldCheck,
  Sparkles,
  Truck,
  UserPlus,
  X,
} from "lucide-react";
import type { AgentArtifact, AgentProposal } from "../../lib/agentApi";

export interface EclipseProposalCardProps {
  proposal: AgentProposal;
  resolving: boolean;
  onApprove: (proposal: AgentProposal, selectedIndex?: number) => void;
  onDismiss: (proposal: AgentProposal) => void;
  onOpenNewsletter?: (proposal: AgentProposal) => void;
  onOpenColdCalls?: () => void;
}

interface PortalRateRow {
  portal_name: string;
  carrier_name: string;
  service?: string;
  rate_dollars: number;
  transit_days?: number;
  quote_ref?: string;
}

interface WhatsAppLoadRow {
  title: string;
  quantity?: number;
  asking_price?: number;
  supplier?: string;
  location?: string;
}

interface MsrpCompRow {
  title: string;
  claimed_msrp: number;
  live_price: number;
  source?: string;
}

interface WhatsAppContactUpdateRow {
  client_id: string;
  client_name: string;
  phone?: string;
  last_message_at?: string;
  snippet?: string;
  signal?: string;
}

interface ScoutedDealRow {
  title: string;
  asking_price?: number;
  quantity?: number;
  source_url?: string;
  matched_buyers?: string[];
}

function fmtMoney(n: number | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

function isImageArtifact(a: AgentArtifact): boolean {
  if (!a.data_url) return false;
  return a.kind?.startsWith("image") || a.data_url.startsWith("data:image/");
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
  const isStale = p.status === "pending" && Boolean(p.stale);

  const isTeamMessage = p.action_kind === "send_team_message";
  const isNewsletter = p.action_kind === "open_newsletter_outreach";
  const isImportLeads = p.action_kind === "import_cold_call_leads";
  const isEnrichLeads = p.action_kind === "enrich_cold_call_leads";
  const isScheduleDate = p.action_kind === "schedule_calendar_date";
  const isPersonalSchedule = isScheduleDate && pl.scope === "personal";

  const isFreightRate = p.action_kind === "apply_freight_portal_rate";
  const isWhatsappSend = p.action_kind === "confirm_whatsapp_send";
  const isFmcsa = p.action_kind === "save_fmcsa_verification";
  const isWhatsappLoads = p.action_kind === "import_whatsapp_loads";
  const isMsrpComps = p.action_kind === "flag_manifest_msrp_comps";
  const isFbPost = p.action_kind === "confirm_facebook_lot_post";
  const isWaContacts = p.action_kind === "sync_whatsapp_contacts";
  const isScoutedDeals = p.action_kind === "import_scouted_deals";
  const isAttachPod = p.action_kind === "attach_carrier_pod";

  const teamRecipient = typeof pl.recipient_name === "string" ? pl.recipient_name : "";
  const teamMessage = typeof pl.message === "string" ? pl.message : "";
  const isRoom = Boolean(pl.is_room);
  const previewRows = Array.isArray(pl.preview) ? (pl.preview as Record<string, unknown>[]) : [];
  const leadCount = typeof pl.lead_count === "number" ? pl.lead_count : previewRows.length;
  const withEmailCount = typeof pl.with_email_count === "number" ? pl.with_email_count : 0;
  const dupesSkipped = typeof pl.duplicates_skipped === "number" ? pl.duplicates_skipped : 0;
  const updateCount = typeof pl.update_count === "number" ? pl.update_count : previewRows.length;

  const rates: PortalRateRow[] = isFreightRate && Array.isArray(pl.rates)
    ? (pl.rates as PortalRateRow[])
    : [];
  const defaultRateIdx =
    typeof pl.selected_index === "number" && pl.selected_index >= 0 && pl.selected_index < rates.length
      ? pl.selected_index
      : 0;
  const [selectedIdx, setSelectedIdx] = useState<number>(defaultRateIdx);
  const [lightbox, setLightbox] = useState<AgentArtifact | null>(null);

  const artifacts: AgentArtifact[] = Array.isArray(p.artifacts) ? p.artifacts : [];

  const waRecipients = isWhatsappSend && Array.isArray(pl.recipients) ? pl.recipients.map(String) : [];
  const waLotNames = isWhatsappSend && Array.isArray(pl.lot_names) ? pl.lot_names.map(String) : [];
  const waPhotoCount = typeof pl.photo_count === "number" ? pl.photo_count : 0;
  const waHasManifest = Boolean(pl.has_manifest);
  const waPreview = typeof pl.message_preview === "string" ? pl.message_preview : "";

  const waLoads: WhatsAppLoadRow[] = isWhatsappLoads && Array.isArray(pl.loads)
    ? (pl.loads as WhatsAppLoadRow[])
    : [];
  const msrpComps: MsrpCompRow[] = isMsrpComps && Array.isArray(pl.comps)
    ? (pl.comps as MsrpCompRow[])
    : [];

  const fbTargets = isFbPost && Array.isArray(pl.targets) ? pl.targets.map(String) : [];
  const fbLotNames = isFbPost && Array.isArray(pl.lot_names) ? pl.lot_names.map(String) : [];
  const fbIncludeMarketplace = isFbPost && Boolean(pl.include_marketplace);
  const fbPhotoCount = isFbPost && typeof pl.photo_count === "number" ? pl.photo_count : 0;
  const fbPreview = isFbPost && typeof pl.message_preview === "string" ? pl.message_preview : "";

  const waContactUpdates: WhatsAppContactUpdateRow[] =
    isWaContacts && Array.isArray(pl.updates) ? (pl.updates as WhatsAppContactUpdateRow[]) : [];
  const waMatchedCount =
    typeof pl.matched_clients_count === "number" ? pl.matched_clients_count : waContactUpdates.length;
  const waSignalsCount =
    typeof pl.buying_signals_count === "number"
      ? pl.buying_signals_count
      : waContactUpdates.filter((u) => Boolean(u.signal)).length;

  const scoutedDeals: ScoutedDealRow[] =
    isScoutedDeals && Array.isArray(pl.deals) ? (pl.deals as ScoutedDealRow[]) : [];
  const scoutSourceCount = typeof pl.source_count === "number" ? pl.source_count : 0;
  const scoutDealCount = typeof pl.deal_count === "number" ? pl.deal_count : scoutedDeals.length;

  const statusLabel = isStale
    ? "Outdated · State changed"
    : p.status === "pending"
    ? "Ready to run"
    : p.status === "approved"
    ? isTeamMessage || isWhatsappSend
      ? "Sent"
      : isFbPost
      ? "Posted"
      : isWaContacts
      ? "Synced"
      : isAttachPod
      ? "Attached"
      : isImportLeads || isWhatsappLoads || isScoutedDeals
      ? "Imported"
      : isEnrichLeads
      ? "Updated"
      : isFmcsa
      ? "Saved"
      : "Approved"
    : "Dismissed";

  const statusTone = isStale
    ? "bg-surface-3 text-muted"
    : p.status === "approved"
    ? "bg-success-bg text-success-ink"
    : p.status === "dismissed"
    ? "bg-surface-3 text-muted"
    : "bg-warning-bg text-warning-ink";

  const activeRate = rates[selectedIdx];
  const approveText = resolving
    ? "Working..."
    : isTeamMessage
    ? "Approve & Send"
    : isImportLeads
    ? `Import ${leadCount} to Cold Calls`
    : isEnrichLeads
    ? `Update ${updateCount} Leads`
    : isFreightRate
    ? activeRate
      ? `Use ${fmtMoney(activeRate.rate_dollars)} Quote`
      : "Use Quote"
    : isWhatsappSend
    ? "Approve & Send on WhatsApp"
    : isFmcsa
    ? "Save to Carrier"
    : isWhatsappLoads
    ? "Add to Loads Inbox"
    : isMsrpComps
    ? "Save Comp Alert"
    : isFbPost
    ? "Approve & Post to Facebook"
    : isWaContacts
    ? "Sync WhatsApp Contacts"
    : isScoutedDeals
    ? "Send Deals to Loads Inbox"
    : isAttachPod
    ? "Attach POD to Load"
    : "Approve";

  const HeaderIcon = isImportLeads
    ? UserPlus
    : isEnrichLeads
    ? Mail
    : isFreightRate
    ? Truck
    : isWhatsappSend || isWaContacts
    ? MessageCircle
    : isWhatsappLoads
    ? PackagePlus
    : isMsrpComps
    ? AlertTriangle
    : isFbPost
    ? Share2
    : isScoutedDeals
    ? Sparkles
    : isAttachPod
    ? FileCheck
    : ShieldCheck;

  const authStatus = typeof pl.authority_status === "string" ? pl.authority_status : "";
  const insStatus = typeof pl.insurance_status === "string" ? pl.insurance_status : "";
  const isPositiveAuth = /active|authorized|valid|ok/i.test(authStatus);
  const isPositiveIns = /active|valid|on file|ok|insured/i.test(insStatus);

  return (
    <>
      <div
        className={`w-[95%] rounded-xl border p-3 shadow-sm space-y-2.5 ${
          p.status === "pending" && !isStale
            ? "border-accent bg-surface"
            : "border-line bg-surface"
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-1 basis-40 min-w-0">
            <HeaderIcon
              size={14}
              className={p.status === "pending" && !isStale ? "text-accent flex-shrink-0" : "text-muted flex-shrink-0"}
            />
            <div className="text-[12.5px] font-semibold text-ink truncate">{p.title}</div>
          </div>
          <span className={`text-[10.5px] px-2 py-0.5 rounded-full font-medium whitespace-nowrap flex-shrink-0 ${statusTone}`}>
            {statusLabel}
          </span>
        </div>

        {isStale && (
          <div className="rounded-lg bg-surface-2 border border-line px-2.5 py-2 text-[11.5px] text-muted">
            The underlying record changed after Eclipse prepared this card.
          </div>
        )}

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
        ) : isFreightRate ? (
          <div className="space-y-2">
            {(typeof pl.load_number === "string" || typeof pl.lane === "string") && (
              <div className="text-[11.5px] text-muted">
                {[typeof pl.load_number === "string" ? pl.load_number : "", typeof pl.lane === "string" ? pl.lane : ""]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            {rates.length > 0 ? (
              <div className="space-y-1.5">
                {rates.map((r, idx) => {
                  const picked = idx === selectedIdx;
                  const canPick = p.status === "pending" && !isStale;
                  return (
                    <button
                      key={`${r.portal_name}-${r.carrier_name}-${idx}`}
                      type="button"
                      disabled={!canPick}
                      onClick={() => setSelectedIdx(idx)}
                      className={`w-full text-left rounded-lg border px-2.5 py-2 transition-colors flex flex-wrap items-center justify-between gap-2 ${
                        picked
                          ? "border-accent bg-surface-2"
                          : "border-line bg-surface hover:bg-surface-2/60"
                      } disabled:opacity-80`}
                    >
                      <div className="min-w-0 flex-1 basis-40">
                        <div className="text-[12px] font-medium text-ink truncate">
                          {r.carrier_name} · {r.portal_name}
                        </div>
                        <div className="text-[11px] text-muted truncate">
                          {[
                            r.service || "",
                            r.transit_days != null ? `${r.transit_days}d transit` : "",
                            r.quote_ref ? `Ref ${r.quote_ref}` : "",
                          ]
                            .filter(Boolean)
                            .join(" · ") || "Standard quote"}
                        </div>
                      </div>
                      <span className="text-[12.5px] font-semibold text-ink tabular-nums flex-shrink-0">
                        {fmtMoney(r.rate_dollars)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="text-[11.5px] text-muted whitespace-pre-wrap break-words">{p.summary}</div>
            )}
          </div>
        ) : isWhatsappSend ? (
          <div className="space-y-2">
            {waRecipients.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 text-[11px]">
                <span className="text-muted">To:</span>
                {waRecipients.map((r) => (
                  <span key={r} className="px-2 py-0.5 rounded-full bg-surface-2 border border-line text-ink font-medium">
                    {r}
                  </span>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {waLotNames.length > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink">
                  {waLotNames.join(", ")}
                </span>
              )}
              {waPhotoCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-muted">
                  {waPhotoCount} photo{waPhotoCount === 1 ? "" : "s"}
                </span>
              )}
              {waHasManifest && (
                <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                  Manifest attached
                </span>
              )}
            </div>
            {waPreview && (
              <div className="rounded-lg bg-surface-2 border border-line px-2.5 py-2 text-[11.5px] text-ink whitespace-pre-wrap break-words max-h-[120px] overflow-y-auto">
                {waPreview}
              </div>
            )}
          </div>
        ) : isFmcsa ? (
          <div className="space-y-2">
            <div className="text-[12px] font-medium text-ink">
              {typeof pl.carrier_name === "string" ? pl.carrier_name : p.title}
              {Boolean(pl.mc_number || pl.dot_number) && (
                <span className="text-[11px] font-normal text-muted ml-1.5">
                  {[
                    pl.mc_number ? `MC ${String(pl.mc_number)}` : "",
                    pl.dot_number ? `DOT ${String(pl.dot_number)}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {authStatus && (
                <span
                  className={`px-2 py-0.5 rounded-full font-medium ${
                    isPositiveAuth ? "bg-success-bg text-success-ink" : "bg-warning-bg text-warning-ink"
                  }`}
                >
                  Authority: {authStatus}
                </span>
              )}
              {insStatus && (
                <span
                  className={`px-2 py-0.5 rounded-full font-medium ${
                    isPositiveIns ? "bg-success-bg text-success-ink" : "bg-warning-bg text-warning-ink"
                  }`}
                >
                  Insurance: {insStatus}
                </span>
              )}
              {typeof pl.safety_rating === "string" && pl.safety_rating && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink">
                  Safety: {pl.safety_rating}
                </span>
              )}
            </div>
            {typeof pl.summary_line === "string" && pl.summary_line ? (
              <div className="text-[11.5px] text-muted">{pl.summary_line}</div>
            ) : (
              p.summary && <div className="text-[11.5px] text-muted">{p.summary}</div>
            )}
          </div>
        ) : isWhatsappLoads ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {typeof pl.source_group === "string" && pl.source_group && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink font-medium">
                  {pl.source_group}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                {typeof pl.load_count === "number" ? pl.load_count : waLoads.length} load{(typeof pl.load_count === "number" ? pl.load_count : waLoads.length) === 1 ? "" : "s"} caught
              </span>
            </div>
            {waLoads.length > 0 && (
              <div className="max-h-[140px] overflow-y-auto divide-y divide-line rounded-lg border border-line bg-surface-2/40">
                {waLoads.slice(0, 6).map((l, idx) => (
                  <div key={`${l.title}-${idx}`} className="px-2.5 py-1.5 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink truncate">{l.title}</span>
                      {l.asking_price != null && (
                        <span className="text-[11px] font-medium text-ink tabular-nums flex-shrink-0">
                          {fmtMoney(l.asking_price)}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-muted truncate">
                      {[
                        l.quantity != null ? `${l.quantity} units` : "",
                        l.supplier || "",
                        l.location || "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : isMsrpComps ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {typeof pl.target_label === "string" && pl.target_label && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink font-medium">
                  {pl.target_label}
                </span>
              )}
              {typeof pl.checked_count === "number" && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-muted">
                  {pl.checked_count} checked
                </span>
              )}
              <span className="px-2 py-0.5 rounded-full bg-warning-bg text-warning-ink font-medium">
                {typeof pl.flagged_count === "number" ? pl.flagged_count : msrpComps.length} flagged
              </span>
            </div>
            {msrpComps.length > 0 && (
              <div className="max-h-[140px] overflow-y-auto divide-y divide-line rounded-lg border border-line bg-surface-2/40">
                {msrpComps.slice(0, 6).map((c, idx) => (
                  <div key={`${c.title}-${idx}`} className="px-2.5 py-1.5 text-[11.5px]">
                    <div className="font-medium text-ink truncate">{c.title}</div>
                    <div className="text-[11px] text-warning-ink tabular-nums">
                      Claimed {fmtMoney(c.claimed_msrp)} → Live {fmtMoney(c.live_price)}
                      {c.source ? <span className="text-muted"> · {c.source}</span> : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : isFbPost ? (
          <div className="space-y-2">
            {(fbTargets.length > 0 || fbIncludeMarketplace) && (
              <div className="flex flex-wrap items-center gap-1 text-[11px]">
                <span className="text-muted">Targets:</span>
                {fbIncludeMarketplace && (
                  <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                    Marketplace
                  </span>
                )}
                {fbTargets.map((t) => (
                  <span key={t} className="px-2 py-0.5 rounded-full bg-surface-2 border border-line text-ink font-medium">
                    {t}
                  </span>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {fbLotNames.length > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink">
                  {fbLotNames.join(", ")}
                </span>
              )}
              {fbPhotoCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-muted">
                  {fbPhotoCount} photo{fbPhotoCount === 1 ? "" : "s"}
                </span>
              )}
            </div>
            {fbPreview && (
              <div className="rounded-lg bg-surface-2 border border-line px-2.5 py-2 text-[11.5px] text-ink whitespace-pre-wrap break-words max-h-[120px] overflow-y-auto">
                {fbPreview}
              </div>
            )}
          </div>
        ) : isWaContacts ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                {waMatchedCount} matched client{waMatchedCount === 1 ? "" : "s"}
              </span>
              {waSignalsCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-warning-bg text-warning-ink font-medium">
                  {waSignalsCount} buying signal{waSignalsCount === 1 ? "" : "s"}
                </span>
              )}
            </div>
            {waContactUpdates.length > 0 && (
              <div className="max-h-[145px] overflow-y-auto divide-y divide-line rounded-lg border border-line bg-surface-2/40">
                {waContactUpdates.slice(0, 6).map((u, idx) => (
                  <div key={`${u.client_id}-${idx}`} className="px-2.5 py-1.5 text-[11.5px] space-y-0.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-medium text-ink truncate">
                        {u.client_name}
                        {u.phone ? <span className="font-normal text-muted"> · {u.phone}</span> : null}
                      </span>
                      {u.signal && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-warning-bg text-warning-ink font-medium flex-shrink-0">
                          {u.signal}
                        </span>
                      )}
                    </div>
                    {(u.last_message_at || u.snippet) && (
                      <div className="text-[11px] text-muted truncate">
                        {[u.last_message_at ? u.last_message_at.slice(0, 10) : "", u.snippet || ""]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : isScoutedDeals ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {scoutSourceCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-muted">
                  {scoutSourceCount} source{scoutSourceCount === 1 ? "" : "s"}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                {scoutDealCount} deal{scoutDealCount === 1 ? "" : "s"} matched
              </span>
            </div>
            {scoutedDeals.length > 0 && (
              <div className="max-h-[160px] overflow-y-auto divide-y divide-line rounded-lg border border-line bg-surface-2/40">
                {scoutedDeals.slice(0, 6).map((d, idx) => (
                  <div key={`${d.title}-${idx}`} className="px-2.5 py-1.5 text-[11.5px] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink truncate">{d.title}</span>
                      {d.asking_price != null && (
                        <span className="text-[11px] font-semibold text-ink tabular-nums flex-shrink-0">
                          {fmtMoney(d.asking_price)}
                        </span>
                      )}
                    </div>
                    {(d.quantity != null || d.source_url) && (
                      <div className="text-[11px] text-muted truncate">
                        {[
                          d.quantity != null ? `${d.quantity} units` : "",
                          d.source_url || "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    )}
                    {Array.isArray(d.matched_buyers) && d.matched_buyers.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                        <span className="text-muted">Matches:</span>
                        {d.matched_buyers.map((buyer) => (
                          <span
                            key={buyer}
                            className="px-1.5 py-0.5 rounded-full bg-success-bg text-success-ink font-medium"
                          >
                            {buyer}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : isAttachPod ? (
          <div className="space-y-2">
            <div className="text-[12px] font-medium text-ink">
              {[
                typeof pl.load_number === "string" ? pl.load_number : "",
                typeof pl.carrier_name === "string" ? pl.carrier_name : "",
                typeof pl.pro_number === "string" && pl.pro_number ? `PRO ${pl.pro_number}` : "",
              ]
                .filter(Boolean)
                .join(" · ") || p.title}
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {typeof pl.tracking_status === "string" && pl.tracking_status && (
                <span className="px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                  {pl.tracking_status}
                </span>
              )}
              {typeof pl.delivered_date === "string" && pl.delivered_date && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink">
                  Delivered {pl.delivered_date}
                </span>
              )}
              {typeof pl.pod_file_name === "string" && pl.pod_file_name && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 border border-line text-ink">
                  {pl.pod_file_name}
                </span>
              )}
              {typeof pl.invoice_amount === "number" && (
                <span className="px-2 py-0.5 rounded-full bg-surface-2 text-ink tabular-nums font-medium">
                  Bill {fmtMoney(pl.invoice_amount)}
                </span>
              )}
            </div>
            {p.summary && <div className="text-[11.5px] text-muted whitespace-pre-wrap break-words">{p.summary}</div>}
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

        {artifacts.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {artifacts.map((art, idx) => {
              const isImg = isImageArtifact(art);
              if (isImg && art.data_url) {
                return (
                  <button
                    key={`${art.label}-${idx}`}
                    type="button"
                    onClick={() => setLightbox(art)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 p-1 pr-2 text-[11px] text-ink transition-colors"
                    title={`Inspect ${art.label}`}
                  >
                    <img
                      src={art.data_url}
                      alt={art.label}
                      className="w-7 h-7 rounded object-cover border border-line flex-shrink-0"
                    />
                    <span className="truncate max-w-[140px]">{art.label || "Screenshot"}</span>
                  </button>
                );
              }
              if (art.url) {
                return (
                  <a
                    key={`${art.label}-${idx}`}
                    href={art.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 px-2 py-1 text-[11px] text-ink"
                  >
                    <ImageIcon size={11} />
                    <span>{art.label || "Proof"}</span>
                    <ExternalLink size={10} />
                  </a>
                );
              }
              return null;
            })}
          </div>
        )}

        {isNewsletter && onOpenNewsletter ? (
          p.status !== "dismissed" && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {!isStale && (
                <button
                  type="button"
                  disabled={resolving}
                  onClick={() => onOpenNewsletter(p)}
                  className="flex items-center gap-1.5 px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50"
                >
                  <Send size={11} /> Open in Newsletter
                </button>
              )}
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
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {!isStale && (
              <button
                type="button"
                disabled={resolving}
                onClick={() => onApprove(p, isFreightRate ? selectedIdx : undefined)}
                className="flex items-center gap-1.5 px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50"
              >
                {isTeamMessage || isWhatsappSend ? <Send size={11} /> : <Check size={12} />}
                {approveText}
              </button>
            )}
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
                {lightbox.label || "Eclipse proof"}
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
                alt={lightbox.label || "Eclipse proof"}
                className="max-w-full max-h-[70vh] rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
