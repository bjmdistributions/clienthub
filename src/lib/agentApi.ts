// Client wrapper for Ecliptr's server-hosted native AI companion (`/api/agent/*`).
// Proxies through Tauri's `agent_request` command (using the active signed-in workspace session)
// so zero model weights ever run on the client machine and accounts stay 100% isolated.

import { invoke } from "@tauri-apps/api/core";

export interface AgentPulse {
  today: string;
  user_name: string;
  badge_count: number;
  urgent: boolean;
  mood: "idle" | "nudge" | "working";
  status_label: string;
  is_admin?: boolean;
  /** R-774: the Ecliptr owner, the only one who sees the AI Keys tab. */
  is_owner?: boolean;
  monid_ready?: boolean;
  directory_ready?: boolean;
  can_cold_calls?: boolean;
  ai_pool?: {
    total_slots: number;
    healthy_slots: number;
  };
  skills?: {
    freight_portal_rates: boolean;
    whatsapp_lot_sync: boolean;
    deep_lead_qualifier: boolean;
    manifest_msrp_check: boolean;
    fmcsa_carrier_verify: boolean;
    carrier_pod_harvester?: boolean;
    facebook_groups_sync?: boolean;
    whatsapp_crm_sync?: boolean;
    auction_deal_scout?: boolean;
  };
  worker?: {
    online: boolean;
    label: string;
    last_seen: string;
  };
  active_tasks?: number;
  active_task_label?: string;
  counts: {
    pending_proposals: number;
    active_goals: number;
    open_todos: number;
    upcoming_events_7d: number;
    due_followups: number;
    overdue_invoices: number;
    overdue_invoices_total: number;
    active_deal_flows: number;
    waiting_email_replies: number;
  };
}

export interface FreightPortalConfig {
  id: string;
  name: string;
  url: string;
  adapter?: string;
  notes?: string;
  enabled: boolean;
}

export interface EclipseSkillsStatus {
  freight_portal_rates: boolean;
  freight_portals: FreightPortalConfig[];
  freight_portal_presets?: Array<{ id: string; name: string; url: string; adapter?: string }>;
  whatsapp_lot_sync: boolean;
  whatsapp_allowed_groups: string[];
  deep_lead_qualifier: boolean;
  manifest_msrp_check: boolean;
  fmcsa_carrier_verify: boolean;
  carrier_pod_harvester?: boolean;
  facebook_groups_sync?: boolean;
  facebook_allowed_groups?: string[];
  whatsapp_crm_sync?: boolean;
  auction_deal_scout?: boolean;
  auction_feed_urls?: string[];
  worker?: { online: boolean; label: string; last_seen: string };
}

export interface DesktopNocaWorkerState {
  on: boolean;
  worker_label: string;
  noca_cli_found: boolean;
  browser_controller_live: boolean;
  computer_controller_live: boolean;
  last_heartbeat_at: string;
  last_task_title: string;
  last_task_status: string;
  last_error: string;
  completed_count: number;
  busy: boolean;
}

export interface AgentArtifact {
  label: string;
  kind: string;
  data_url?: string;
  url?: string;
}

export interface AgentTask {
  id: string;
  skill_kind: string;
  target_id: string;
  title: string;
  status: "pending" | "running" | "awaiting_approval" | "succeeded" | "failed" | "cancelled" | string;
  progress_label: string;
  progress_step: number;
  progress_total: number;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
  proposal_id?: string | null;
  error_text?: string;
  created_at: string;
  updated_at: string;
}

export interface AgentThreadSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface AgentToolTrace {
  tool: string;
  summary: string;
}

export interface AgentProposal {
  id: string;
  message_id?: string;
  action_kind: string;
  title: string;
  summary: string;
  payload: Record<string, unknown>;
  status: "pending" | "approved" | "dismissed" | string;
  precondition_hash?: string;
  stale?: boolean;
  artifacts?: AgentArtifact[];
  created_at: string;
}

export interface AgentMessage {
  id: string;
  role: "user" | "assistant" | string;
  content: string;
  tool_traces?: AgentToolTrace[];
  provider_used?: string;
  created_at: string;
}

export interface AgentChatResult {
  thread_id: string;
  message_id: string;
  reply: string;
  provider_used: string;
  tool_traces: AgentToolTrace[];
  proposals: AgentProposal[];
  mood: string;
}

export interface JournalEntry {
  id: string;
  scope: "personal" | "company";
  category: string;
  title: string;
  body: string;
  tags: string;
  author: string;
  updated_at: string;
}

export interface StickyNoteSummary {
  id: string;
  body: string;
  color: string;
  pinned: boolean;
  author: string;
  updated_at: string;
}

export interface GoalItem {
  id: string;
  scope: "personal" | "company";
  title: string;
  notes: string;
  current_value: number;
  target_value: number;
  unit: string;
  due_day: string;
  status: "active" | "done" | string;
  owner: string;
  updated_at: string;
}

export interface ScheduleSnapshot {
  window: { from: string; to: string };
  calendar_events: {
    id: string;
    scope: "personal" | "company";
    title: string;
    detail: string;
    day: string;
    start_time: string;
    duration_min: number;
    editable?: boolean;
  }[];
  booked_calls: {
    id: string;
    name: string;
    company: string;
    scheduled_at: string;
    notes: string;
  }[];
  client_followups: {
    client_id: string;
    name: string;
    company: string;
    follow_up_date: string;
  }[];
}

export interface FollowUpsDue {
  today: string;
  can_edit: boolean;
  followups: { client_id: string; name: string; company: string; follow_up_date: string; days_late: number }[];
}

/** R-774: a saved AI key as the owner sees it. Never the key itself. */
export interface SavedAiKey {
  provider: "groq" | "cloudflare" | "monid" | "gemini" | "openrouter";
  id: string;
  ending: string;
  used: boolean;
}

export interface FoundLead {
  company: string;
  contact_name: string;
  title: string;
  email: string;
  email_verified: boolean;
  phone?: string;
  city: string;
  state: string;
  kind: string;
  website: string;
  linkedin_url: string;
  personal_line: string;
  notes: string;
}

export interface LeadSearchReport {
  leads: FoundLead[];
  raw_candidates: number;
  duplicates_skipped: number;
  duplicate_reasons: string[];
  emails_enriched: number;
  search_calls_used: number;
  enrich_calls_used: number;
  hit_rate_limit: boolean;
  note: string;
}

export interface EnrichUpdate {
  lead_id: string;
  company: string;
  contact_name: string;
  title: string;
  email: string;
  email_verified: boolean;
  linkedin_url: string;
  personal_line: string;
}

export interface EnrichBatchReport {
  updates: EnrichUpdate[];
  checked: number;
  not_found: number;
  hit_rate_limit: boolean;
  note: string;
}

export interface ProvidersStatus {
  secret_store_ready: boolean;
  is_superadmin: boolean;
  monid_ready?: boolean;
  keys?: SavedAiKey[];
  cloudflare_account_id?: string;
  org_counts: {
    groq_keys: number;
    gemini_keys: number;
    cloudflare_keys: number;
    cloudflare_account_id: string;
    openrouter_keys: number;
    monid_keys?: number;
    custom_base_url: string;
    custom_model: string;
    has_custom_key: boolean;
  };
  platform_counts?: {
    groq_keys: number;
    gemini_keys: number;
    cloudflare_keys: number;
    cloudflare_account_id: string;
    openrouter_keys: number;
    monid_keys?: number;
  } | null;
  pool: {
    total_slots: number;
    healthy_slots: number;
    slots: {
      id: string;
      provider: string;
      label: string;
      model: string;
      healthy: boolean;
      cooldown_secs: number;
      successes: number;
      rate_limits: number;
      errors: number;
      last_latency_ms: number;
      last_error: string;
      gone?: boolean;
    }[];
  };
}

/** R-822: what Eclipse's setup has saved for this account, and whether this account answers one at all. */
export interface EclipseProfile {
  /** company = the workspace owner; logistics = a Logistics-only account; none = everyone else. */
  kind: "company" | "logistics" | "none";
  can_edit: boolean;
  /** Open the slides by themselves: nobody at this company has met Eclipse yet. */
  first_time: boolean;
  done: boolean;
  answers: Record<string, string | string[]> | null;
}

async function agentRequest<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const hasTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  if (hasTauri) {
    return invoke<T>("agent_request", { method, path, body: body ?? null });
  }
  const resp = await fetch(path, {
    method,
    credentials: "include",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error((data && data.error) || `HTTP ${resp.status}`);
  }
  return data as T;
}

let pulseCache: { data: AgentPulse; ts: number } | null = null;
let pulseInflight: Promise<AgentPulse> | null = null;

export function invalidatePulseCache(): void {
  pulseCache = null;
}

export async function cachedPulse(maxAgeMs = 30_000): Promise<AgentPulse> {
  const now = Date.now();
  if (pulseCache && now - pulseCache.ts < maxAgeMs) {
    return pulseCache.data;
  }
  if (pulseInflight) return pulseInflight;
  pulseInflight = agentRequest<AgentPulse>("GET", "/api/agent/pulse")
    .then((p) => {
      pulseCache = { data: p, ts: Date.now() };
      return p;
    })
    .finally(() => {
      pulseInflight = null;
    });
  return pulseInflight;
}

export const agentApi = {
  pulse: async () => {
    const p = await agentRequest<AgentPulse>("GET", "/api/agent/pulse");
    pulseCache = { data: p, ts: Date.now() };
    return p;
  },
  cachedPulse,
  invalidatePulseCache,
  threads: () => agentRequest<{ threads: AgentThreadSummary[] }>("GET", "/api/agent/threads"),
  createThread: (title?: string) =>
    agentRequest<{ ok: boolean; thread_id: string; title: string }>("POST", "/api/agent/threads", {
      title: title || "New conversation",
    }),
  thread: (id: string) =>
    agentRequest<{
      thread_id: string;
      title: string;
      messages: AgentMessage[];
      proposals: AgentProposal[];
    }>("GET", `/api/agent/threads/${encodeURIComponent(id)}`),
  chat: (message: string, threadId?: string | null) =>
    agentRequest<AgentChatResult>("POST", "/api/agent/chat", {
      message,
      ...(threadId ? { thread_id: threadId } : {}),
    }),
  resolveProposal: (proposalId: string, approve: boolean, selectedIndex?: number) =>
    agentRequest<{ ok: boolean; status: string; id: string; result?: unknown }>(
      "POST",
      `/api/agent/proposals/${encodeURIComponent(proposalId)}/resolve`,
      selectedIndex !== undefined ? { approve, selected_index: selectedIndex } : { approve }
    ),
  skills: () => agentRequest<EclipseSkillsStatus>("GET", "/api/agent/skills"),
  saveSkills: async (cfg: Partial<EclipseSkillsStatus>) => {
    const res = await agentRequest<EclipseSkillsStatus & { ok?: boolean }>(
      "POST",
      "/api/agent/skills",
      cfg
    );
    pulseCache = null;
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("eclipse-skills-updated", { detail: res }));
    }
    return res;
  },
  tasks: (params?: { target_id?: string; skill_kind?: string }) => {
    const qs = new URLSearchParams();
    if (params?.target_id) qs.set("target_id", params.target_id);
    if (params?.skill_kind) qs.set("skill_kind", params.skill_kind);
    const q = qs.toString();
    return agentRequest<{ tasks: AgentTask[] }>("GET", `/api/agent/tasks${q ? `?${q}` : ""}`);
  },
  startTask: async (body: {
    skill_kind: string;
    target_id?: string;
    title?: string;
    thread_id?: string;
    input?: Record<string, unknown>;
  }) => {
    const res = await agentRequest<{ ok: boolean; task: AgentTask; proposal?: AgentProposal }>(
      "POST",
      "/api/agent/tasks",
      body
    );
    if (res?.ok && typeof window !== "undefined") {
      pulseCache = null;
      window.dispatchEvent(new CustomEvent("eclipse-task-started", { detail: res.task }));
    }
    return res;
  },
  cancelTask: async (id: string) => {
    const res = await agentRequest<{ ok: boolean; task?: AgentTask }>(
      "POST",
      `/api/agent/tasks/${encodeURIComponent(id)}/cancel`,
      {}
    );
    pulseCache = null;
    return res;
  },
  journal: (scope: "all" | "personal" | "company" = "all", q = "") =>
    agentRequest<{ journal_entries: JournalEntry[]; company_sticky_notes: StickyNoteSummary[] }>(
      "GET",
      `/api/agent/journal?scope=${encodeURIComponent(scope)}&q=${encodeURIComponent(q)}`
    ),
  saveJournal: (entry: {
    scope: "personal" | "company";
    category: string;
    title: string;
    body: string;
    tags?: string;
    pin_sticky_board?: boolean;
  }) => agentRequest<{ ok: boolean; id: string }>("POST", "/api/agent/journal", entry),
  goals: () => agentRequest<{ goals: GoalItem[] }>("GET", "/api/agent/goals"),
  manageGoal: (payload: Record<string, unknown>) =>
    agentRequest<{ ok: boolean; id?: string }>("POST", "/api/agent/goals", payload),
  schedule: () => agentRequest<ScheduleSnapshot>("GET", "/api/agent/schedule"),
  addSchedule: (payload: {
    kind?: "event" | "client_call";
    scope: "company" | "personal";
    title: string;
    day: string;
    start_time?: string;
    duration_min?: number;
    detail?: string;
    client_name?: string;
  }) => agentRequest<{ ok: boolean; id: string }>("POST", "/api/agent/schedule", payload),
  updateSchedule: (
    id: string,
    input: {
      title: string;
      day: string;
      start_time?: string;
      duration_min?: number;
      detail?: string;
      scope?: "company" | "personal";
    }
  ) => agentRequest<{ ok: boolean }>("POST", `/api/agent/schedule/${encodeURIComponent(id)}`, input),
  archiveSchedule: (id: string) =>
    agentRequest<{ ok: boolean }>("POST", `/api/agent/schedule/${encodeURIComponent(id)}/archive`),
  // R-776: the follow-ups due, and Done (day null) or Later (a new day) on one of them.
  followups: () => agentRequest<FollowUpsDue>("GET", "/api/agent/followups"),
  setFollowup: (clientId: string, day: string | null) =>
    agentRequest<{ ok: boolean }>("POST", `/api/agent/followups/${encodeURIComponent(clientId)}`, { date: day }),
  profile: () => agentRequest<{ ok: boolean; profile: EclipseProfile }>("GET", "/api/agent/profile"),
  saveProfile: (answers: Record<string, string | string[]>) =>
    agentRequest<{ ok: boolean; profile: EclipseProfile }>("POST", "/api/agent/profile", { answers }),
  providers: () => agentRequest<ProvidersStatus>("GET", "/api/agent/providers"),
  saveProviders: (payload: Record<string, unknown>) =>
    agentRequest<{ ok: boolean; keys?: SavedAiKey[]; pool: ProvidersStatus["pool"] }>(
      "POST",
      "/api/agent/providers",
      payload
    ),
  findLeads: (payload: {
    query: string;
    location?: string;
    target_count?: number;
    enrich_emails?: number;
  }) => agentRequest<{ ok: boolean; report: LeadSearchReport }>("POST", "/api/agent/leads/find", payload),
  importLeads: (payload: {
    leads: FoundLead[];
    list_name?: string;
    queue_emails?: boolean;
  }) =>
    agentRequest<{
      ok: boolean;
      added: number;
      skipped_count: number;
      list: string;
      queued: number;
      need_address: boolean;
    }>("POST", "/api/agent/leads/import", payload),
  enrichLeads: (payload: { mode: "noemail" | "bounced"; list?: string; limit?: number }) =>
    agentRequest<{ ok: boolean; report: EnrichBatchReport }>("POST", "/api/agent/leads/enrich", payload),
  applyLeadEnrichments: (payload: { updates: EnrichUpdate[]; queue_emails?: boolean }) =>
    agentRequest<{ ok: boolean; updated: number; skipped: number; queued: number; need_address: boolean }>(
      "POST",
      "/api/agent/leads/enrich/apply",
      payload
    ),
  desktopWorkerGet: async (): Promise<DesktopNocaWorkerState | null> => {
    const hasTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!hasTauri) return null;
    return invoke<DesktopNocaWorkerState>("noca_worker_get");
  },
  desktopWorkerSet: async (on: boolean): Promise<DesktopNocaWorkerState | null> => {
    const hasTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!hasTauri) return null;
    return invoke<DesktopNocaWorkerState>("noca_worker_set", { on });
  },
  desktopWorkerTickNow: async (): Promise<DesktopNocaWorkerState | null> => {
    const hasTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!hasTauri) return null;
    return invoke<DesktopNocaWorkerState>("noca_worker_tick_now");
  },
};
