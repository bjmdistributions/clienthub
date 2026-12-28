import { invoke } from "@tauri-apps/api/core";

export interface SmartInboxAccount {
  connected: boolean;
  provider: "google" | "desktop" | "";
  email: string;
  staff_email: string;
  display_name: string;
  signature: string;
  google_app_ready: boolean;
  connected_at: string;
  last_sync_at: string;
  last_error: string;
}

export interface SmartInboxSection {
  id: string;
  name: string;
  kind: "builtin" | "custom";
  icon: string;
  color: string;
  description: string;
  keywords: string[];
  domains: string[];
  needs_reply_count: number;
  unread_count: number;
  total_count: number;
}

export interface SmartInboxFolders {
  needs_reply: number;
  unread: number;
  all: number;
  starred: number;
  sent: number;
  drafts: number;
  fyi: number;
  answered: number;
  team_shared?: number;
  team_shared_needs_reply?: number;
  team_shared_replied?: number;
}

export interface SmartInboxSyncedAccountSummary {
  user_id: string;
  display_name: string;
  email: string;
  provider: string;
  connected: boolean;
  last_sync_at: string;
}

export interface SmartInboxTeamSyncSummary {
  is_admin: boolean;
  enabled: boolean;
  group_emails: string[];
  auto_group_mode: "keep_and_group" | "move_to_shared_folder";
  gmail_label_sync: boolean;
  gmail_move_mode: "label_only" | "move_on_reply" | "move_always";
  shared_folder_name: string;
  replied_folder_name: string;
  synced_accounts_count: number;
  synced_accounts: SmartInboxSyncedAccountSummary[];
}

export interface SmartInboxBootstrap {
  account: SmartInboxAccount;
  sections: SmartInboxSection[];
  folders: SmartInboxFolders;
  team_sync?: SmartInboxTeamSyncSummary;
}

export interface SmartInboxEntity {
  kind: "3pl_lead" | "supplier" | "client" | "carrier" | string;
  id: string;
  name: string;
  sub: string;
}

export interface SmartInboxOverlapRecipient {
  user_id: string;
  email: string;
  name: string;
  is_me?: boolean;
}

export interface SmartInboxOverlap {
  cluster_id: string;
  is_shared: boolean;
  via_group_email: string;
  recipients: SmartInboxOverlapRecipient[];
  other_recipients: SmartInboxOverlapRecipient[];
  replied: boolean;
  replied_by_me: boolean;
  replied_by_user_id: string;
  replied_by_email: string;
  replied_by_name: string;
  replied_at: string;
  reply_snippet: string;
  claimed?: boolean;
  claimed_by_me?: boolean;
  claimed_by_user_id?: string;
  claimed_by_name?: string;
  claimed_at?: string;
}

export interface SmartInboxThread {
  thread_id: string;
  subject: string;
  counterparty_email: string;
  counterparty_name: string;
  preview: string;
  last_message_at: string;
  last_inbound_at: string;
  last_outbound_at: string;
  message_count: number;
  unread: boolean;
  starred: boolean;
  archived: boolean;
  needs_reply: boolean;
  answered_at: string;
  answered_how: string;
  has_attachments: boolean;
  section_id: string;
  section_locked: boolean;
  section_reason: string;
  entity: SmartInboxEntity | null;
  overlap?: SmartInboxOverlap | null;
}

export interface SmartInboxAttachment {
  id: string;
  filename: string;
  mime_type: string;
  size: number;
}

export interface SmartInboxMessage {
  msg_id: string;
  remote_id: string;
  message_id_header: string;
  in_reply_to: string;
  references_header: string;
  direction: "in" | "out";
  is_teammate_reply?: boolean;
  teammate_user_id?: string;
  from_email: string;
  from_name: string;
  to: string[];
  cc: string[];
  subject: string;
  snippet: string;
  body_text: string;
  body_html: string;
  date: string;
  has_attachments: boolean;
  attachments: SmartInboxAttachment[];
}

export interface SmartInboxDraft {
  id: string;
  thread_id?: string;
  in_reply_to?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body_text: string;
  updated_at: string;
}

export interface SmartThreadDetail {
  thread: SmartInboxThread;
  messages: SmartInboxMessage[];
  teammate_messages?: SmartInboxMessage[];
  draft: SmartInboxDraft | null;
}

export interface SmartOrgMailboxItem {
  user_id: string;
  display_name: string;
  staff_email: string;
  connected_email: string;
  provider: string;
  connected: boolean;
  sync_enabled: boolean;
  is_orgbox: boolean;
  last_sync_at: string;
  last_error: string;
}

export interface SmartOrgSyncAdminState {
  enabled: boolean;
  google_app_ready: boolean;
  group_emails: string[];
  auto_group_mode: "keep_and_group" | "move_to_shared_folder";
  gmail_label_sync: boolean;
  gmail_move_mode: "label_only" | "move_on_reply" | "move_always";
  shared_folder_name: string;
  replied_folder_name: string;
  mailboxes: SmartOrgMailboxItem[];
  stats: {
    shared_clusters: number;
    replied_clusters: number;
  };
}

export interface OutgoingAttachmentInput {
  filename: string;
  content_type: string;
  data_base64: string;
}

export type ThreadActionKind =
  | "mark_answered"
  | "mark_needs_reply"
  | "claim_thread"
  | "unclaim_thread"
  | "mark_read"
  | "mark_unread"
  | "star"
  | "unstar"
  | "archive"
  | "unarchive"
  | "move_section";

const req = <T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> =>
  invoke<T>("smart_inbox_request", { method, path, body: body ?? null });

export function splitEmailBodyQuote(text: string): { main: string; quoted: string } {
  if (!text) return { main: "", quoted: "" };
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (
      /^On .+ wrote:$/i.test(l) ||
      /^-{3,}\s*Original Message\s*-{3,}$/i.test(l) ||
      (/^From:\s+/i.test(l) && i + 1 < lines.length && /^(Sent|Date|To):\s+/i.test(lines[i + 1].trim()))
    ) {
      return {
        main: lines.slice(0, i).join("\n").trimEnd(),
        quoted: lines.slice(i).join("\n").trim(),
      };
    }
  }
  const firstQuoteIdx = lines.findIndex((l) => l.trim().startsWith(">"));
  if (firstQuoteIdx > 0 && lines.slice(firstQuoteIdx).every((l) => !l.trim() || l.trim().startsWith(">"))) {
    return {
      main: lines.slice(0, firstQuoteIdx).join("\n").trimEnd(),
      quoted: lines.slice(firstQuoteIdx).join("\n").trim(),
    };
  }
  return { main: text.trim(), quoted: "" };
}

export function formatInboxTimestamp(iso: string, nowMs: number = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const now = new Date(nowMs);
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  }
  const yest = new Date(nowMs - 86_400_000);
  const isYesterday =
    d.getFullYear() === yest.getFullYear() &&
    d.getMonth() === yest.getMonth() &&
    d.getDate() === yest.getDate();
  if (isYesterday) return "Yesterday";
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" });
}

export function parseRecipientList(input: string): string[] {
  return input
    .split(/[,;\n]+/)
    .map((s) => {
      const m = s.match(/<([^>]+)>/);
      return (m ? m[1] : s).trim().toLowerCase();
    })
    .filter((s) => s.includes("@"));
}

export function senderInitials(name: string, email: string): string {
  const src = (name || email || "?").trim();
  const clean = src.replace(/[<>"'()]/g, "").trim();
  const parts = clean.split(/[\s._@-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return (clean.slice(0, 2) || "?").toUpperCase();
}

export function entityLabel(kind: string): string {
  switch (kind) {
    case "3pl_lead":
      return "3PL Cold Call";
    case "supplier":
      return "Supplier";
    case "client":
      return "Client";
    case "carrier":
      return "Carrier";
    default:
      return "Contact";
  }
}

export function overlapSharedLabel(ov: SmartInboxOverlap | null | undefined): string {
  if (!ov || !ov.is_shared) return "";
  const peerNames = (ov.other_recipients ?? [])
    .map((r) => (r.name || r.email.split("@")[0] || "").trim().split(/\s+/)[0])
    .filter(Boolean);
  if (peerNames.length === 1) {
    return ov.via_group_email
      ? `Shared w/ ${peerNames[0]} · ${ov.via_group_email.split("@")[0]}@`
      : `Shared w/ ${peerNames[0]}`;
  }
  if (peerNames.length > 1) {
    return `Shared w/ ${peerNames[0]} +${peerNames.length - 1}`;
  }
  if (ov.via_group_email) {
    return `Group · ${ov.via_group_email}`;
  }
  return "Shared email";
}

export function overlapReplyLabel(ov: SmartInboxOverlap | null | undefined): string {
  if (!ov || !ov.is_shared) return "";
  if (ov.replied) {
    if (ov.replied_by_me) return "You replied";
    const who = (ov.replied_by_name || ov.replied_by_email.split("@")[0] || "Teammate")
      .trim()
      .split(/\s+/)[0];
    return `${who} replied`;
  }
  if (ov.claimed) {
    if (ov.claimed_by_me) return "Claimed by you";
    const who = (ov.claimed_by_name || "Teammate").trim().split(/\s+/)[0];
    return `${who} replying`;
  }
  return "";
}

export function effectiveInboxAttentionCount(boot: SmartInboxBootstrap | null | undefined): number {
  if (!boot) return 0;
  const base = boot.folders.needs_reply ?? 0;
  if (boot.team_sync?.enabled && boot.team_sync.auto_group_mode === "move_to_shared_folder") {
    return base + (boot.folders.team_shared_needs_reply ?? 0);
  }
  return base;
}

export function mergeThreadTimeline(
  messages: SmartInboxMessage[],
  teammateMessages?: SmartInboxMessage[],
): SmartInboxMessage[] {
  const peers = teammateMessages ?? [];
  if (peers.length === 0) return messages;
  return [...messages, ...peers].sort((a, b) => (a.date || "").localeCompare(b.date || ""));
}

export const smartInbox = {
  bootstrap: () => req<SmartInboxBootstrap>("GET", "/api/inbox/smart/bootstrap"),

  listThreads: (params: {
    view?: string;
    section?: string;
    filter?: string;
    q?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.view) qs.set("view", params.view);
    if (params.section) qs.set("section", params.section);
    if (params.filter) qs.set("filter", params.filter);
    if (params.q) qs.set("q", params.q);
    if (params.limit) qs.set("limit", String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return req<{ threads: SmartInboxThread[] }>("GET", `/api/inbox/smart/threads${suffix}`);
  },

  getThread: (threadId: string, peek = false) =>
    req<SmartThreadDetail>(
      "GET",
      `/api/inbox/smart/threads/${encodeURIComponent(threadId)}${peek ? "?peek=1" : ""}`,
    ),

  threadAction: (
    threadId: string,
    action: ThreadActionKind,
    opts?: { section_id?: string; always_for_sender?: boolean },
  ) =>
    req<{ ok: boolean; bootstrap: SmartInboxBootstrap }>(
      "POST",
      `/api/inbox/smart/threads/${encodeURIComponent(threadId)}/action`,
      { action, ...opts },
    ),

  batchAction: (
    threadIds: string[],
    action: ThreadActionKind,
    opts?: { section_id?: string; always_for_sender?: boolean },
  ) =>
    req<{ ok: boolean; count: number; bootstrap: SmartInboxBootstrap }>(
      "POST",
      "/api/inbox/smart/batch",
      { thread_ids: threadIds, action, ...opts },
    ),

  syncNow: (refreshImap = false) =>
    invoke<{ pushed: number; sync: { ok: boolean; synced: number; bootstrap: SmartInboxBootstrap } }>(
      "smart_inbox_desktop_sync",
      { refreshImap },
    ),

  send: async (
    provider: "google" | "desktop" | "",
    payload: {
      thread_id?: string;
      in_reply_to?: string;
      to: string[];
      cc?: string[];
      bcc?: string[];
      subject: string;
      body_text: string;
      draft_id?: string;
      attachments?: OutgoingAttachmentInput[];
      attachment_path?: string;
    },
  ) => {
    if (provider === "desktop") {
      return invoke<{ ok: boolean; delivery: string; thread_id: string; bootstrap: SmartInboxBootstrap }>(
        "smart_inbox_desktop_send",
        {
          threadId: payload.thread_id ?? null,
          inReplyTo: payload.in_reply_to ?? null,
          to: payload.to,
          cc: payload.cc ?? null,
          bcc: payload.bcc ?? null,
          subject: payload.subject,
          bodyText: payload.body_text,
          draftId: payload.draft_id ?? null,
          attachmentPath: payload.attachment_path ?? null,
        },
      );
    }
    return req<{ ok: boolean; delivery: string; thread_id: string; bootstrap: SmartInboxBootstrap }>(
      "POST",
      "/api/inbox/smart/send",
      payload,
    );
  },

  listDrafts: () => req<{ drafts: SmartInboxDraft[] }>("GET", "/api/inbox/smart/drafts"),

  saveDraft: (draft: {
    id?: string;
    thread_id?: string;
    in_reply_to?: string;
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    body_text: string;
  }) => req<{ ok: boolean; id: string; updated_at: string }>("POST", "/api/inbox/smart/drafts", draft),

  deleteDraft: (id: string) =>
    req<{ ok: boolean }>("POST", `/api/inbox/smart/drafts/${encodeURIComponent(id)}/delete`, {}),

  saveSection: (sec: {
    id?: string;
    name: string;
    description?: string;
    keywords?: string[];
    domains?: string[];
    color?: string;
  }) =>
    req<{ ok: boolean; id: string; bootstrap: SmartInboxBootstrap }>(
      "POST",
      "/api/inbox/smart/sections",
      sec,
    ),

  deleteSection: (id: string) =>
    req<{ ok: boolean; history?: boolean; bootstrap: SmartInboxBootstrap }>(
      "POST",
      `/api/inbox/smart/sections/${encodeURIComponent(id)}/delete`,
      {},
    ),

  saveSettings: (settings: { display_name: string; signature: string }) =>
    req<{ ok: boolean; bootstrap: SmartInboxBootstrap }>("POST", "/api/inbox/smart/settings", settings),

  connectGoogle: () => req<{ url: string }>("POST", "/api/inbox/smart/google/connect", {}),

  disconnectGoogle: () =>
    req<{ ok: boolean; bootstrap: SmartInboxBootstrap }>("POST", "/api/inbox/smart/google/disconnect", {}),

  getOrgSync: () => req<SmartOrgSyncAdminState>("GET", "/api/inbox/smart/org-sync"),

  saveOrgSync: (payload: {
    enabled?: boolean;
    group_emails?: string[] | string;
    auto_group_mode?: "keep_and_group" | "move_to_shared_folder";
    gmail_label_sync?: boolean;
    gmail_move_mode?: "label_only" | "move_on_reply" | "move_always";
    shared_folder_name?: string;
    replied_folder_name?: string;
    member_toggles?: Array<{ user_id: string; sync_enabled: boolean; label?: string }>;
  }) =>
    req<{ ok: boolean; org_sync: SmartOrgSyncAdminState; bootstrap: SmartInboxBootstrap }>(
      "POST",
      "/api/inbox/smart/org-sync",
      payload,
    ),

  orgConnectGoogle: (targetUserId?: string) =>
    req<{ url: string }>("POST", "/api/inbox/smart/org-sync/connect-google", {
      target_user_id: targetUserId ?? "",
    }),

  orgDisconnectAccount: (userId: string) =>
    req<{ ok: boolean; org_sync: SmartOrgSyncAdminState; bootstrap: SmartInboxBootstrap }>(
      "POST",
      "/api/inbox/smart/org-sync/disconnect",
      { user_id: userId },
    ),

  orgSyncAll: () =>
    req<{
      ok: boolean;
      synced: number;
      org_sync: SmartOrgSyncAdminState;
      bootstrap: SmartInboxBootstrap;
    }>("POST", "/api/inbox/smart/org-sync/sync-all", {}),
};
