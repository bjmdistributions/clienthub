import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  ExternalLink,
  FileEdit,
  FolderKanban,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  Package,
  Paperclip,
  Plus,
  RefreshCw,
  Reply,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Truck,
  UserCheck,
  Users,
  Warehouse,
  X,
} from "lucide-react";
import { api, type Me } from "../lib/api";
import { can } from "../lib/permissions";
import {
  effectiveInboxAttentionCount,
  entityLabel,
  formatInboxTimestamp,
  mergeThreadTimeline,
  overlapReplyLabel,
  overlapSharedLabel,
  parseRecipientList,
  senderInitials,
  smartInbox,
  splitEmailBodyQuote,
  type OutgoingAttachmentInput,
  type SmartInboxBootstrap,
  type SmartInboxDraft,
  type SmartInboxMessage,
  type SmartInboxSection,
  type SmartInboxThread,
  type SmartOrgSyncAdminState,
  type SmartThreadDetail,
} from "../lib/smartInbox";
import StatusPill from "./StatusPill";
import { toast } from "./Toast";

type NavSelection =
  | { kind: "needs_reply" }
  | { kind: "team_shared" }
  | { kind: "section"; sectionId: string }
  | { kind: "all" }
  | { kind: "starred" }
  | { kind: "sent" }
  | { kind: "drafts" }
  | { kind: "fyi" }
  | { kind: "answered" };

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const SAFE_HTML_TAGS = new Set([
  "p", "br", "div", "span", "b", "strong", "i", "em", "u", "a", "ul", "ol", "li",
  "table", "thead", "tbody", "tr", "th", "td", "blockquote", "pre", "code",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr",
]);

function sanitizeEmailHtml(rawHtml: string): string {
  if (!rawHtml || typeof DOMParser === "undefined") return "";
  const doc = new DOMParser().parseFromString(rawHtml, "text/html");
  for (const bad of Array.from(doc.querySelectorAll("script, style, iframe, object, embed, form, input, button, link, meta, img, svg"))) {
    bad.remove();
  }
  const cleanNode = (node: Element) => {
    const tag = node.tagName.toLowerCase();
    if (!SAFE_HTML_TAGS.has(tag)) {
      const parent = node.parentNode;
      if (parent) {
        while (node.firstChild) parent.insertBefore(node.firstChild, node);
        parent.removeChild(node);
      }
      return;
    }
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      if (tag === "a" && name === "href") {
        const href = attr.value.trim();
        if (/^(https?:|mailto:)/i.test(href)) {
          node.setAttribute("target", "_blank");
          node.setAttribute("rel", "noopener noreferrer");
          continue;
        }
      }
      if ((tag === "td" || tag === "th") && (name === "colspan" || name === "rowspan")) {
        continue;
      }
      node.removeAttribute(attr.name);
    }
    for (const child of Array.from(node.children)) {
      cleanNode(child);
    }
  };
  for (const child of Array.from(doc.body.children)) {
    cleanNode(child);
  }
  return doc.body.innerHTML;
}

function sectionIconFor(iconName: string) {
  switch (iconName) {
    case "package":
      return Package;
    case "warehouse":
      return Warehouse;
    case "users":
      return Users;
    case "truck":
      return Truck;
    case "tag":
      return Tag;
    default:
      return Mail;
  }
}

async function filesToBase64Attachments(files: FileList | null): Promise<OutgoingAttachmentInput[]> {
  if (!files || files.length === 0) return [];
  const out: OutgoingAttachmentInput[] = [];
  for (const file of Array.from(files).slice(0, 6)) {
    if (file.size > 10 * 1024 * 1024) {
      toast(`${file.name} is over 10 MB`, "error");
      continue;
    }
    const b64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || "");
        const comma = res.indexOf(",");
        resolve(comma >= 0 ? res.slice(comma + 1) : res);
      };
      reader.onerror = () => reject(new Error("Could not read attachment"));
      reader.readAsDataURL(file);
    });
    out.push({
      filename: file.name,
      content_type: file.type || "application/octet-stream",
      data_base64: b64,
    });
  }
  return out;
}

export default function SmartInboxView({
  me,
  onCountChange,
}: {
  me?: Me | null;
  onCountChange?: (needsReply: number) => void;
}) {
  const [boot, setBoot] = useState<SmartInboxBootstrap | null>(null);
  const [loadingBoot, setLoadingBoot] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [connectingGoogle, setConnectingGoogle] = useState(false);

  const [nav, setNav] = useState<NavSelection>({ kind: "needs_reply" });
  const [sectionFilter, setSectionFilter] = useState<"needs_reply" | "unread" | "all">("needs_reply");
  const [sharedFilter, setSharedFilter] = useState<"all" | "needs_reply" | "replied">("all");
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");

  const [threads, setThreads] = useState<SmartInboxThread[]>([]);
  const [drafts, setDrafts] = useState<SmartInboxDraft[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SmartThreadDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [composeModal, setComposeModal] = useState<{
    open: boolean;
    draftId?: string;
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    body: string;
  } | null>(null);

  const [sectionModal, setSectionModal] = useState<{
    id?: string;
    name: string;
    description: string;
    keywords: string;
    domains: string;
  } | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [teamSyncOpen, setTeamSyncOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const countCbRef = useRef(onCountChange);
  countCbRef.current = onCountChange;

  const isAdmin = Boolean(boot?.team_sync?.is_admin) || can(me, "admin:manage");

  const updateBoot = useCallback((next: SmartInboxBootstrap) => {
    setBoot(next);
    countCbRef.current?.(effectiveInboxAttentionCount(next));
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const b = await smartInbox.bootstrap();
      updateBoot(b);
      return b;
    } catch (e) {
      toast(errText(e), "error");
      return null;
    } finally {
      setLoadingBoot(false);
    }
  }, [updateBoot]);

  // Debounce search input slightly for responsive typing
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(searchInput.trim()), 180);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      if (nav.kind === "drafts") {
        const res = await smartInbox.listDrafts();
        setDrafts(res.drafts);
        setThreads([]);
      } else {
        const view = nav.kind;
        const section = nav.kind === "section" ? nav.sectionId : "";
        const filter =
          nav.kind === "section"
            ? sectionFilter
            : nav.kind === "team_shared"
              ? sharedFilter
              : "";
        const res = await smartInbox.listThreads({ view, section, filter, q: query, limit: 180 });
        setThreads(res.threads);
      }
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setLoadingList(false);
    }
  }, [nav, sectionFilter, sharedFilter, query]);

  const loadThreadDetail = useCallback(async (threadId: string) => {
    setLoadingDetail(true);
    try {
      const d = await smartInbox.getThread(threadId, false);
      setDetail(d);
      setThreads((prev) => prev.map((t) => (t.thread_id === threadId ? { ...t, unread: false } : t)));
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  // Initial load + automatic background sync on open
  useEffect(() => {
    let alive = true;
    loadBootstrap().then((b) => {
      if (!alive || !b) return;
      smartInbox
        .syncNow(false)
        .then((r) => {
          if (!alive) return;
          if (r?.sync?.bootstrap) updateBoot(r.sync.bootstrap);
          loadList();
        })
        .catch(() => {});
    });
    const timer = window.setInterval(() => {
      smartInbox
        .syncNow(false)
        .then((r) => {
          if (r?.sync?.bootstrap) updateBoot(r.sync.bootstrap);
          loadList();
        })
        .catch(() => {});
    }, 90_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [loadBootstrap, loadList, updateBoot]);

  useEffect(() => {
    setSelectedIds(new Set());
    loadList();
  }, [loadList]);

  useEffect(() => {
    if (!activeThreadId) {
      setDetail(null);
      return;
    }
    loadThreadDetail(activeThreadId);
  }, [activeThreadId, loadThreadDetail]);

  // Poll while waiting for Google OAuth callback in system browser
  useEffect(() => {
    if (!connectingGoogle) return;
    let attempts = 0;
    const t = window.setInterval(async () => {
      attempts += 1;
      const b = await smartInbox.bootstrap().catch(() => null);
      if (b?.account.connected && b.account.provider === "google") {
        setConnectingGoogle(false);
        updateBoot(b);
        toast(`Connected ${b.account.email}`);
        setSyncing(true);
        smartInbox
          .syncNow(false)
          .then((r) => {
            if (r?.sync?.bootstrap) updateBoot(r.sync.bootstrap);
            loadList();
          })
          .finally(() => setSyncing(false));
      } else if (attempts > 90) {
        setConnectingGoogle(false);
      }
    }, 2200);
    return () => window.clearInterval(t);
  }, [connectingGoogle, loadList, updateBoot]);

  const handleRefresh = async () => {
    setSyncing(true);
    try {
      const r = await smartInbox.syncNow(true);
      if (r?.sync?.bootstrap) updateBoot(r.sync.bootstrap);
      await loadList();
      if (activeThreadId) await loadThreadDetail(activeThreadId);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSyncing(false);
    }
  };

  const handleConnectGoogle = async () => {
    try {
      const res = await smartInbox.connectGoogle();
      if (res.url) {
        await api.openExternal(res.url);
        setConnectingGoogle(true);
      }
    } catch (e) {
      toast(errText(e), "error");
    }
  };

  const sectionMap = useMemo(() => {
    const map = new Map<string, SmartInboxSection>();
    for (const s of boot?.sections ?? []) map.set(s.id, s);
    return map;
  }, [boot]);

  const handleThreadAction = async (
    tid: string,
    action: Parameters<typeof smartInbox.threadAction>[1],
    opts?: { section_id?: string; always_for_sender?: boolean },
  ) => {
    try {
      const res = await smartInbox.threadAction(tid, action, opts);
      updateBoot(res.bootstrap);
      await loadList();
      if (activeThreadId === tid) {
        if (action === "archive" || (action === "mark_answered" && nav.kind === "needs_reply")) {
          const remaining = threads.filter((t) => t.thread_id !== tid);
          setActiveThreadId(remaining[0]?.thread_id ?? null);
        } else {
          await loadThreadDetail(tid);
        }
      }
    } catch (e) {
      toast(errText(e), "error");
    }
  };

  const handleBatchAction = async (
    action: Parameters<typeof smartInbox.batchAction>[1],
    opts?: { section_id?: string },
  ) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    try {
      const res = await smartInbox.batchAction(ids, action, opts);
      updateBoot(res.bootstrap);
      setSelectedIds(new Set());
      await loadList();
      if (activeThreadId && ids.includes(activeThreadId) && (action === "archive" || action === "mark_answered")) {
        setActiveThreadId(null);
      }
    } catch (e) {
      toast(errText(e), "error");
    }
  };

  // Webmail keyboard shortcuts (j/k navigate, c compose, e mark answered, s star, / search)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        !target ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable ||
        composeModal?.open ||
        sectionModal ||
        settingsOpen
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "c") {
        e.preventDefault();
        setComposeModal({ open: true, to: "", cc: "", bcc: "", subject: "", body: "" });
      } else if ((e.key === "j" || e.key === "k") && threads.length > 0) {
        e.preventDefault();
        const idx = threads.findIndex((t) => t.thread_id === activeThreadId);
        const nextIdx =
          e.key === "j"
            ? Math.min(threads.length - 1, idx < 0 ? 0 : idx + 1)
            : Math.max(0, idx <= 0 ? 0 : idx - 1);
        setActiveThreadId(threads[nextIdx].thread_id);
      } else if (e.key === "e" && activeThreadId) {
        e.preventDefault();
        handleThreadAction(activeThreadId, "mark_answered");
      } else if (e.key === "s" && activeThreadId && detail) {
        e.preventDefault();
        handleThreadAction(activeThreadId, detail.thread.starred ? "unstar" : "star");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (loadingBoot && !boot) {
    return (
      <div className="h-[calc(100vh-64px)] flex items-center justify-center text-[13.5px] text-muted">
        Loading your personal inbox...
      </div>
    );
  }

  const acct = boot?.account;
  const connected = !!acct?.connected;

  // Onboarding screen when this user has not connected their personal email yet
  if (!connected && (boot?.folders.all ?? 0) === 0) {
    return (
      <div className="max-w-2xl mx-auto py-12 px-4">
        <div className="bg-surface border border-line rounded-2xl p-8 shadow-sm">
          <div className="w-11 h-11 rounded-xl bg-surface-2 border border-line flex items-center justify-center mb-5 text-ink">
            <Inbox size={20} />
          </div>
          <h1 className="text-[22px] font-semibold text-ink tracking-tight mb-2">
            Connect your personal inbox
          </h1>
          <p className="text-[14px] text-ink-2 leading-relaxed mb-6">
            Your Ecliptr Inbox connects strictly to your own email account
            {me?.email ? ` (${me.email})` : ""}. Incoming emails that need a response are automatically
            organized by context, such as <strong>Products Available</strong>, <strong>3PL Cold Calls</strong>,{" "}
            <strong>Clients & Deals</strong>, and <strong>Freight & Logistics</strong>, so you can read and
            reply in one place.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-7">
            <div className="rounded-xl border border-line bg-surface-2/50 p-3.5">
              <div className="text-[12.5px] font-semibold text-ink mb-1">One-click sign in</div>
              <div className="text-[12px] text-muted">
                Sign in with Google directly. No app passwords, ports, or server setup needed.
              </div>
            </div>
            <div className="rounded-xl border border-line bg-surface-2/50 p-3.5">
              <div className="text-[12.5px] font-semibold text-ink mb-1">Smart context sorting</div>
              <div className="text-[12px] text-muted">
                Matches 3PL Cold Calls, Suppliers, Clients, and product offers automatically.
              </div>
            </div>
            <div className="rounded-xl border border-line bg-surface-2/50 p-3.5">
              <div className="text-[12.5px] font-semibold text-ink mb-1">Private to your login</div>
              <div className="text-[12px] text-muted">
                Only you can read or send from your connected mailbox inside Ecliptr.
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleConnectGoogle}
              disabled={connectingGoogle}
              className="ui-btn ui-btn-ink h-10 px-5 text-[13.5px] font-medium inline-flex items-center gap-2"
            >
              {connectingGoogle ? (
                <>
                  <RefreshCw size={15} className="animate-spin" />
                  Waiting for Google sign-in...
                </>
              ) : (
                <>
                  <Cloud size={15} />
                  Sign in with Google
                </>
              )}
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setTeamSyncOpen(true)}
                className="ui-btn h-10 px-4 text-[13px] inline-flex items-center gap-2"
              >
                <Users size={15} />
                Team Shared Email Sync
              </button>
            )}
            {connectingGoogle && (
              <button
                type="button"
                onClick={() => setConnectingGoogle(false)}
                className="ui-btn h-10 px-3.5 text-[13px]"
              >
                Cancel
              </button>
            )}
          </div>

          {connectingGoogle && (
            <p className="text-[12.5px] text-muted mt-3">
              Complete the Google sign-in tab in your browser. Your inbox will open here automatically as soon as you approve.
            </p>
          )}
          {!acct?.google_app_ready && (
            <p className="text-[12.5px] text-warning-ink mt-4 flex items-center gap-1.5">
              <AlertCircle size={14} />
              Google sign-in needs to be switched on once by the workspace owner in Calendar settings.
            </p>
          )}
        </div>
        {teamSyncOpen && isAdmin && (
          <OrgTeamSyncModal
            onClose={() => setTeamSyncOpen(false)}
            onUpdated={async (nextBoot) => {
              updateBoot(nextBoot);
              await loadList();
            }}
          />
        )}
      </div>
    );
  }

  const currentTitle = (() => {
    switch (nav.kind) {
      case "needs_reply":
        return "All To Answer";
      case "team_shared":
        return "Team Shared & Overlap";
      case "section":
        return sectionMap.get(nav.sectionId)?.name ?? "Section";
      case "all":
        return "All Mail";
      case "starred":
        return "Starred";
      case "sent":
        return "Sent";
      case "drafts":
        return "Drafts";
      case "fyi":
        return "Updates & FYI";
      case "answered":
        return "Answered & Archive";
    }
  })();

  const allChecked = threads.length > 0 && threads.every((t) => selectedIds.has(t.thread_id));
  const teamSync = boot?.team_sync;
  const teamSharedNeeds = boot?.folders.team_shared_needs_reply ?? 0;
  const teamSharedTotal = boot?.folders.team_shared ?? 0;

  return (
    <div className="-m-4 sm:-m-6 h-[calc(100vh-16px)] min-h-[600px] flex flex-col bg-surface overflow-hidden">
      {/* Top webmail bar */}
      <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 border-b border-line bg-surface shrink-0">
        <div className="flex items-center gap-2 min-w-[180px]">
          <Inbox size={17} className="text-ink" />
          <span className="text-[15px] font-semibold text-ink">Inbox</span>
          {acct?.email && (
            <span className="text-[12px] text-muted truncate max-w-[200px]" title={acct.email}>
              · {acct.email}
            </span>
          )}
        </div>

        <div className="flex-1 basis-56 max-w-xl relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
          <input
            ref={searchRef}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search mail, companies, 3PLs, subjects... (/)"
            className="w-full h-8 pl-8 pr-8 rounded-lg bg-surface-2 border border-line text-[13px] text-ink placeholder:text-muted focus:outline-none focus:border-ink transition-colors"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-muted hover:text-ink"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {isAdmin ? (
            <button
              type="button"
              onClick={() => setTeamSyncOpen(true)}
              className="ui-btn h-8 px-2.5 text-[12.5px] inline-flex items-center gap-1.5"
              title="Manage organization shared & overlapping email sync (Admin)"
            >
              <Users size={13.5} className={teamSync?.enabled ? "text-accent" : ""} />
              <span className="hidden sm:inline">Team Sync</span>
              {teamSync?.enabled && (
                <span className="px-1.5 py-0.2 rounded-full bg-surface-2 border border-line text-[11px] font-semibold text-ink tabular-nums">
                  {teamSync.synced_accounts_count}
                </span>
              )}
            </button>
          ) : teamSync?.enabled ? (
            <StatusPill tone="accent" size="sm">
              Team Sync ({teamSync.synced_accounts_count})
            </StatusPill>
          ) : null}

          {acct?.provider !== "google" && acct?.google_app_ready && (
            <button
              type="button"
              onClick={handleConnectGoogle}
              disabled={connectingGoogle}
              className="ui-btn h-8 px-3 text-[12.5px] inline-flex items-center gap-1.5"
              title="Connect Google for instant two-way Gmail sync without passwords"
            >
              <Cloud size={13.5} />
              {connectingGoogle ? "Connecting..." : "Connect Google"}
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={syncing}
            className="ui-btn h-8 px-2.5 text-[12.5px] inline-flex items-center gap-1.5"
            title="Sync latest mail"
          >
            <RefreshCw size={13.5} className={syncing ? "animate-spin" : ""} />
            <span className="hidden sm:inline">{syncing ? "Syncing" : "Sync"}</span>
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Inbox settings"
            title="Signature & account settings"
            className="ui-btn h-8 w-8 p-0 inline-flex items-center justify-center"
          >
            <Settings2 size={14} />
          </button>
        </div>
      </div>

      {acct?.last_error && (
        <div className="px-4 py-2 bg-surface-2 border-b border-line text-[12.5px] text-danger-ink flex flex-wrap items-center gap-2 shrink-0">
          <AlertCircle size={14} />
          <span className="flex-1 basis-48">{acct.last_error}</span>
          <button type="button" onClick={handleConnectGoogle} className="ui-btn h-7 px-2.5 text-[12px]">
            Reconnect Google
          </button>
        </div>
      )}

      {/* 3-pane webmail body */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[224px_minmax(310px,380px)_1fr]">
        {/* Left folder & smart sections rail */}
        <aside className="border-b lg:border-b-0 lg:border-r border-line bg-surface-2/30 p-2.5 overflow-y-auto flex flex-col gap-3">
          <button
            type="button"
            onClick={() => setComposeModal({ open: true, to: "", cc: "", bcc: "", subject: "", body: "" })}
            className="ui-btn ui-btn-ink w-full h-9 justify-center text-[13px] font-medium inline-flex items-center gap-2 shadow-sm"
          >
            <FileEdit size={14} />
            Compose
          </button>

          {/* Grouped Organization Shared / Overlapping Folder */}
          {(teamSync?.enabled || isAdmin) && (
            <div>
              <div className="flex items-center justify-between px-2 mb-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Team Overlap
                </span>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setTeamSyncOpen(true)}
                    title="Configure synced team mailboxes & group folders"
                    aria-label="Configure team email sync"
                    className="p-0.5 rounded text-muted hover:text-ink hover:bg-surface-2"
                  >
                    <Settings2 size={12.5} />
                  </button>
                )}
              </div>
              <div className="space-y-0.5">
                {teamSync?.enabled ? (
                  <RailButton
                    active={nav.kind === "team_shared"}
                    icon={FolderKanban}
                    label="Team Shared"
                    count={teamSharedNeeds > 0 ? teamSharedNeeds : teamSharedTotal}
                    emphasize={teamSharedNeeds > 0}
                    subtleCount={teamSharedNeeds === 0}
                    onClick={() => setNav({ kind: "team_shared" })}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setTeamSyncOpen(true)}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] text-muted hover:text-ink hover:bg-surface-2 transition-colors text-left"
                  >
                    <Users size={13.5} className="shrink-0" />
                    <span className="truncate">Sync team inboxes</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Smart Context Sections (Needs Reply) */}
          <div>
            <div className="flex items-center justify-between px-2 mb-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Smart Sections
              </span>
              <button
                type="button"
                onClick={() =>
                  setSectionModal({ name: "", description: "", keywords: "", domains: "" })
                }
                title="Add custom smart section"
                aria-label="Add custom smart section"
                className="p-0.5 rounded text-muted hover:text-ink hover:bg-surface-2"
              >
                <Plus size={13} />
              </button>
            </div>

            <div className="space-y-0.5">
              <RailButton
                active={nav.kind === "needs_reply"}
                icon={Sparkles}
                label="All To Answer"
                count={boot?.folders.needs_reply ?? 0}
                emphasize
                onClick={() => setNav({ kind: "needs_reply" })}
              />

              {(boot?.sections ?? []).map((sec) => {
                const Icon = sectionIconFor(sec.icon);
                const active = nav.kind === "section" && nav.sectionId === sec.id;
                return (
                  <div key={sec.id} className="group relative flex items-center">
                    <RailButton
                      active={active}
                      icon={Icon}
                      label={sec.name}
                      count={sec.needs_reply_count}
                      onClick={() => setNav({ kind: "section", sectionId: sec.id })}
                    />
                    {sec.kind === "custom" && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSectionModal({
                            id: sec.id,
                            name: sec.name,
                            description: sec.description,
                            keywords: sec.keywords.join(", "),
                            domains: sec.domains.join(", "),
                          });
                        }}
                        aria-label={`Edit ${sec.name}`}
                        title="Edit section"
                        className="opacity-0 group-hover:opacity-100 absolute right-7 p-1 rounded text-muted hover:text-ink"
                      >
                        <Settings2 size={11.5} />
                      </button>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={() =>
                  setSectionModal({ name: "", description: "", keywords: "", domains: "" })
                }
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] text-muted hover:text-ink hover:bg-surface-2 transition-colors"
              >
                <Plus size={13.5} />
                <span>New smart section</span>
              </button>
            </div>
          </div>

          {/* Standard Webmail Folders */}
          <div>
            <div className="px-2 mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">
              Mailbox
            </div>
            <div className="space-y-0.5">
              <RailButton
                active={nav.kind === "all"}
                icon={Inbox}
                label="All Mail"
                count={boot?.folders.unread ?? 0}
                subtleCount
                onClick={() => setNav({ kind: "all" })}
              />
              <RailButton
                active={nav.kind === "starred"}
                icon={Star}
                label="Starred"
                count={boot?.folders.starred ?? 0}
                subtleCount
                onClick={() => setNav({ kind: "starred" })}
              />
              <RailButton
                active={nav.kind === "sent"}
                icon={Send}
                label="Sent"
                onClick={() => setNav({ kind: "sent" })}
              />
              <RailButton
                active={nav.kind === "drafts"}
                icon={FileEdit}
                label="Drafts"
                count={boot?.folders.drafts ?? 0}
                subtleCount
                onClick={() => setNav({ kind: "drafts" })}
              />
              <RailButton
                active={nav.kind === "fyi"}
                icon={MailOpen}
                label="Updates & FYI"
                count={boot?.folders.fyi ?? 0}
                subtleCount
                onClick={() => setNav({ kind: "fyi" })}
              />
              <RailButton
                active={nav.kind === "answered"}
                icon={CheckCircle2}
                label="Answered & Archive"
                onClick={() => setNav({ kind: "answered" })}
              />
            </div>
          </div>
        </aside>

        {/* Middle Thread / Draft List */}
        <section
          className={`border-r border-line flex flex-col min-h-0 min-w-0 bg-surface ${
            activeThreadId ? "hidden lg:flex" : "flex"
          }`}
        >
          {/* List header & filter / bulk bar */}
          <div className="px-3 py-2 border-b border-line flex flex-wrap items-center gap-2 shrink-0">
            {nav.kind !== "drafts" && (
              <input
                type="checkbox"
                checked={allChecked}
                onChange={(e) => {
                  if (e.target.checked) {
                    setSelectedIds(new Set(threads.map((t) => t.thread_id)));
                  } else {
                    setSelectedIds(new Set());
                  }
                }}
                aria-label="Select all conversations"
                className="accent-accent rounded cursor-pointer"
              />
            )}

            {selectedIds.size > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 flex-1 basis-48">
                <span className="text-[12px] font-medium text-ink mr-1">{selectedIds.size} selected</span>
                <button
                  type="button"
                  onClick={() => handleBatchAction("mark_answered")}
                  className="ui-btn h-7 px-2 text-[12px]"
                  title="Mark selected as answered"
                >
                  <Check size={12.5} /> Answered
                </button>
                <button
                  type="button"
                  onClick={() => handleBatchAction("archive")}
                  className="ui-btn h-7 px-2 text-[12px]"
                  title="Archive selected"
                >
                  <Archive size={12.5} />
                </button>
                <button
                  type="button"
                  onClick={() => handleBatchAction("mark_read")}
                  className="ui-btn h-7 px-2 text-[12px]"
                  title="Mark read"
                >
                  <MailOpen size={12.5} />
                </button>
                <select
                  aria-label="Move selected to section"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) handleBatchAction("move_section", { section_id: e.target.value });
                  }}
                  className="h-7 px-2 rounded-md border border-line bg-surface text-[12px] text-ink-2"
                >
                  <option value="">Move to...</option>
                  {(boot?.sections ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                  <option value="fyi">Updates & FYI</option>
                </select>
              </div>
            ) : (
              <>
                <div className="text-[13.5px] font-semibold text-ink truncate flex-1 basis-28">
                  {currentTitle}
                </div>
                {nav.kind === "team_shared" && (
                  <div className="flex items-center gap-1">
                    {(
                      [
                        ["all", "All"],
                        ["needs_reply", "To answer"],
                        ["replied", "Responded"],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setSharedFilter(k)}
                        className={`px-2 py-0.5 rounded-md text-[11.5px] font-medium transition-colors ${
                          sharedFilter === k
                            ? "bg-surface-3 text-ink"
                            : "text-muted hover:text-ink hover:bg-surface-2"
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                )}
                {nav.kind === "section" && (
                  <div className="flex items-center gap-1">
                    {(
                      [
                        ["needs_reply", "To answer"],
                        ["unread", "Unread"],
                        ["all", "All"],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setSectionFilter(k)}
                        className={`px-2 py-0.5 rounded-md text-[11.5px] font-medium transition-colors ${
                          sectionFilter === k
                            ? "bg-surface-3 text-ink"
                            : "text-muted hover:text-ink hover:bg-surface-2"
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {nav.kind === "team_shared" && (
            <div className="px-3 py-1.5 bg-surface-2/40 border-b border-line text-[11.5px] text-muted flex flex-wrap items-center justify-between gap-2 shrink-0">
              <span className="truncate flex-1 basis-44">
                Emails received by multiple synced accounts
                {teamSync?.group_emails?.length ? ` or ${teamSync.group_emails.join(", ")}` : ""}
              </span>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setTeamSyncOpen(true)}
                  className="text-ink font-medium hover:underline shrink-0"
                >
                  Manage
                </button>
              )}
            </div>
          )}

          {nav.kind === "section" && sectionMap.get(nav.sectionId)?.description && (
            <div className="px-3 py-1.5 bg-surface-2/40 border-b border-line text-[11.5px] text-muted truncate shrink-0">
              {sectionMap.get(nav.sectionId)?.description}
            </div>
          )}

          {/* List rows */}
          <div className="flex-1 overflow-y-auto divide-y divide-line">
            {nav.kind === "drafts" ? (
              drafts.length === 0 ? (
                <EmptyListState
                  loading={loadingList}
                  title="No saved drafts"
                  subtitle="Messages you start writing and save appear here."
                />
              ) : (
                drafts.map((dr) => (
                  <div
                    key={dr.id}
                    className="px-3 py-3 hover:bg-surface-2/70 transition-colors flex items-start gap-2.5 cursor-pointer"
                    onClick={() => {
                      if (dr.thread_id) {
                        setActiveThreadId(dr.thread_id);
                      } else {
                        setComposeModal({
                          open: true,
                          draftId: dr.id,
                          to: dr.to.join(", "),
                          cc: dr.cc.join(", "),
                          bcc: dr.bcc.join(", "),
                          subject: dr.subject,
                          body: dr.body_text,
                        });
                      }
                    }}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline gap-2">
                        <span className="text-[12.5px] font-semibold text-danger-ink">Draft</span>
                        <span className="text-[13px] text-ink truncate">
                          {dr.to.join(", ") || "No recipient"}
                        </span>
                        <span className="ml-auto text-[11.5px] text-muted whitespace-nowrap">
                          {formatInboxTimestamp(dr.updated_at)}
                        </span>
                      </div>
                      <div className="text-[13px] font-medium text-ink truncate mt-0.5">
                        {dr.subject || "(No subject)"}
                      </div>
                      <div className="text-[12px] text-muted truncate mt-0.5">
                        {dr.body_text || "Empty draft"}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label="Delete draft"
                      onClick={async (e) => {
                        e.stopPropagation();
                        await smartInbox.deleteDraft(dr.id).catch(() => {});
                        await loadBootstrap();
                        await loadList();
                      }}
                      className="p-1.5 rounded text-muted hover:text-danger-ink hover:bg-surface-3"
                    >
                      <Trash2 size={13.5} />
                    </button>
                  </div>
                ))
              )
            ) : threads.length === 0 ? (
              <EmptyListState
                loading={loadingList}
                title={
                  query
                    ? "No conversations match your search"
                    : nav.kind === "team_shared"
                      ? sharedFilter === "needs_reply"
                        ? "All shared emails answered"
                        : "No overlapping team emails yet"
                      : nav.kind === "needs_reply" || (nav.kind === "section" && sectionFilter === "needs_reply")
                        ? "All caught up here"
                        : "No emails in this folder"
                }
                subtitle={
                  query
                    ? "Try searching a different name, company, or keyword."
                    : nav.kind === "team_shared"
                      ? "When multiple synced mailboxes receive the same email (like sales@), it highlights here and tracks who responded."
                      : nav.kind === "needs_reply"
                        ? "Every incoming email that needed a response has been answered."
                        : "New mail syncs automatically while you work."
                }
              />
            ) : (
              threads.map((t) => {
                const isSelected = activeThreadId === t.thread_id;
                const isChecked = selectedIds.has(t.thread_id);
                const sec = sectionMap.get(t.section_id);
                const who = t.counterparty_name || t.counterparty_email || "Unknown sender";
                const ov = t.overlap?.is_shared ? t.overlap : null;
                const sharedBadge = overlapSharedLabel(ov);
                const replyBadge = overlapReplyLabel(ov);
                return (
                  <div
                    key={t.thread_id}
                    onClick={() => setActiveThreadId(t.thread_id)}
                    className={`px-3 py-3 cursor-pointer transition-colors flex items-start gap-2.5 min-w-0 ${
                      ov ? "border-l-2 border-l-accent" : ""
                    } ${
                      isSelected
                        ? "bg-surface-2"
                        : t.unread
                          ? "bg-surface hover:bg-surface-2/60"
                          : "bg-surface/60 hover:bg-surface-2/50"
                    }`}
                  >
                    <div
                      className="pt-0.5 flex flex-col items-center gap-2 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={(e) => {
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(t.thread_id);
                            else next.delete(t.thread_id);
                            return next;
                          });
                        }}
                        aria-label={`Select ${who}`}
                        className="accent-accent rounded cursor-pointer"
                      />
                      <button
                        type="button"
                        aria-label={t.starred ? "Unstar" : "Star"}
                        onClick={() => handleThreadAction(t.thread_id, t.starred ? "unstar" : "star")}
                        className={`p-0.5 rounded transition-colors ${
                          t.starred ? "text-warning-ink" : "text-faint hover:text-muted"
                        }`}
                      >
                        <Star size={13.5} fill={t.starred ? "currentColor" : "none"} />
                      </button>
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {t.unread && (
                          <span className="w-2 h-2 rounded-full bg-accent shrink-0" aria-label="Unread" />
                        )}
                        <span
                          className={`text-[13.5px] truncate ${
                            t.unread ? "font-semibold text-ink" : "font-medium text-ink-2"
                          }`}
                        >
                          {who}
                        </span>
                        {t.message_count > 1 && (
                          <span className="text-[11.5px] text-muted tabular-nums shrink-0">
                            {t.message_count}
                          </span>
                        )}
                        <span className="ml-auto text-[11.5px] text-muted whitespace-nowrap tabular-nums shrink-0">
                          {formatInboxTimestamp(t.last_message_at)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                        <span
                          className={`text-[13px] truncate ${
                            t.unread ? "font-medium text-ink" : "text-ink-2"
                          }`}
                        >
                          {t.subject || "(No subject)"}
                        </span>
                        {t.has_attachments && (
                          <Paperclip size={12} className="text-muted shrink-0" aria-label="Has attachment" />
                        )}
                      </div>

                      <div className="text-[12px] text-muted line-clamp-1 mt-0.5">
                        {ov?.replied && !ov.replied_by_me && ov.reply_snippet
                          ? `${ov.replied_by_name || "Teammate"}: ${ov.reply_snippet}`
                          : t.preview || "No preview text"}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                        {ov && sharedBadge && (
                          <StatusPill tone="accent" size="sm">
                            {sharedBadge}
                          </StatusPill>
                        )}
                        {ov && replyBadge && (
                          <StatusPill
                            tone={ov.replied ? (ov.replied_by_me ? "neutral" : "success") : "step"}
                            size="sm"
                          >
                            {replyBadge}
                          </StatusPill>
                        )}
                        {nav.kind !== "section" && sec && (
                          <StatusPill tone="neutral" size="sm">
                            {sec.name}
                          </StatusPill>
                        )}
                        {t.entity && (
                          <StatusPill
                            tone={
                              t.entity.kind === "3pl_lead"
                                ? "step"
                                : t.entity.kind === "supplier"
                                  ? "accent"
                                  : "neutral"
                            }
                            size="sm"
                          >
                            {entityLabel(t.entity.kind)}: {t.entity.name}
                          </StatusPill>
                        )}
                        {t.needs_reply ? (
                          <StatusPill tone="warning" size="sm">
                            To answer
                          </StatusPill>
                        ) : !ov?.replied && t.answered_how === "replied" ? (
                          <span className="text-[11px] text-muted inline-flex items-center gap-0.5">
                            <Reply size={11} /> Replied
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Right Reading & Inline Reply Pane */}
        <main
          className={`min-h-0 min-w-0 flex flex-col bg-surface ${
            activeThreadId ? "flex" : "hidden lg:flex"
          }`}
        >
          {!activeThreadId ? (
            <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
              <div className="w-10 h-10 rounded-xl bg-surface-2 border border-line flex items-center justify-center text-muted mb-3">
                <Mail size={18} />
              </div>
              <div className="text-[14px] font-medium text-ink">Select an email conversation</div>
              <div className="text-[12.5px] text-muted mt-1 max-w-sm">
                Read full threads, reply inline, or sort senders into your smart context sections. Press{" "}
                <kbd className="px-1.5 py-0.5 rounded border border-line bg-surface-2 text-[11px]">c</kbd> to
                compose.
              </div>
            </div>
          ) : loadingDetail && !detail ? (
            <div className="flex-1 flex items-center justify-center text-[13px] text-muted">
              Opening conversation...
            </div>
          ) : detail ? (
            <ThreadReadingPane
              key={detail.thread.thread_id}
              detail={detail}
              sections={boot?.sections ?? []}
              provider={acct?.provider ?? ""}
              signature={acct?.signature ?? ""}
              onBack={() => setActiveThreadId(null)}
              onAction={(act, opts) => handleThreadAction(detail.thread.thread_id, act, opts)}
              onSent={async (nextBoot, nextTid) => {
                updateBoot(nextBoot);
                await loadList();
                if (nextTid) await loadThreadDetail(nextTid);
              }}
              onForward={(msg) => {
                const fwdSubj = /^fwd?:/i.test(msg.subject) ? msg.subject : `Fwd: ${msg.subject}`;
                const headerBlock = [
                  "---------- Forwarded message ----------",
                  `From: ${msg.from_name ? `${msg.from_name} <${msg.from_email}>` : msg.from_email}`,
                  `Date: ${msg.date}`,
                  `Subject: ${msg.subject}`,
                  `To: ${msg.to.join(", ")}`,
                  "",
                  msg.body_text,
                ].join("\n");
                setComposeModal({
                  open: true,
                  to: "",
                  cc: "",
                  bcc: "",
                  subject: fwdSubj,
                  body: `\n\n${headerBlock}`,
                });
              }}
            />
          ) : null}
        </main>
      </div>

      {/* Compose / New Message Modal */}
      {composeModal?.open && (
        <ComposeModal
          initial={composeModal}
          provider={acct?.provider ?? ""}
          fromEmail={acct?.email ?? ""}
          signature={acct?.signature ?? ""}
          onClose={() => setComposeModal(null)}
          onSavedDraft={async () => {
            await loadBootstrap();
            if (nav.kind === "drafts") await loadList();
          }}
          onSent={async (nextBoot) => {
            setComposeModal(null);
            updateBoot(nextBoot);
            await loadList();
          }}
        />
      )}

      {/* Custom Smart Section Modal */}
      {sectionModal && (
        <CustomSectionModal
          initial={sectionModal}
          onClose={() => setSectionModal(null)}
          onSaved={async (nextBoot, savedId) => {
            setSectionModal(null);
            updateBoot(nextBoot);
            setNav({ kind: "section", sectionId: savedId });
          }}
          onDeleted={async (nextBoot) => {
            setSectionModal(null);
            updateBoot(nextBoot);
            setNav({ kind: "needs_reply" });
          }}
        />
      )}

      {/* Personal Inbox Settings & Signature Modal */}
      {settingsOpen && acct && (
        <InboxSettingsModal
          account={acct}
          connectingGoogle={connectingGoogle}
          onConnectGoogle={handleConnectGoogle}
          onClose={() => setSettingsOpen(false)}
          onUpdated={(nextBoot) => updateBoot(nextBoot)}
        />
      )}

      {/* Admin Organization Shared & Overlapping Email Sync Modal */}
      {teamSyncOpen && isAdmin && (
        <OrgTeamSyncModal
          onClose={() => setTeamSyncOpen(false)}
          onUpdated={async (nextBoot) => {
            updateBoot(nextBoot);
            await loadList();
          }}
        />
      )}
    </div>
  );
}

function RailButton({
  active,
  icon: Icon,
  label,
  count,
  emphasize,
  subtleCount,
  onClick,
}: {
  active: boolean;
  icon: typeof Mail;
  label: string;
  count?: number;
  emphasize?: boolean;
  subtleCount?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[13px] transition-colors min-w-0 ${
        active
          ? "bg-surface-3 text-ink font-semibold"
          : "text-ink-2 hover:text-ink hover:bg-surface-2/80 font-medium"
      }`}
    >
      <Icon size={14.5} className="shrink-0 opacity-80" />
      <span className="truncate">{label}</span>
      {typeof count === "number" && count > 0 && (
        <span
          className={`ml-auto text-[11.5px] tabular-nums px-1.5 py-0.2 rounded-full shrink-0 ${
            emphasize && !subtleCount
              ? "bg-accent text-on-accent font-semibold"
              : subtleCount
                ? "text-muted"
                : "bg-surface-2 border border-line text-ink font-semibold"
          }`}
        >
          {count}
        </span>
      )}
    </button>
  );
}

function EmptyListState({
  loading,
  title,
  subtitle,
}: {
  loading: boolean;
  title: string;
  subtitle: string;
}) {
  if (loading) {
    return (
      <div className="py-16 text-center text-[13px] text-muted">
        Loading conversations...
      </div>
    );
  }
  return (
    <div className="py-16 px-6 text-center flex flex-col items-center">
      <CheckCircle2 size={20} className="text-faint mb-2.5" />
      <div className="text-[13.5px] font-medium text-ink">{title}</div>
      <div className="text-[12px] text-muted mt-1 max-w-xs">{subtitle}</div>
    </div>
  );
}

function ThreadReadingPane({
  detail,
  sections,
  provider,
  signature,
  onBack,
  onAction,
  onSent,
  onForward,
}: {
  detail: SmartThreadDetail;
  sections: SmartInboxSection[];
  provider: "google" | "desktop" | "";
  signature: string;
  onBack: () => void;
  onAction: (
    act: Parameters<typeof smartInbox.threadAction>[1],
    opts?: { section_id?: string; always_for_sender?: boolean },
  ) => void;
  onSent: (boot: SmartInboxBootstrap, threadId: string) => Promise<void>;
  onForward: (msg: SmartInboxMessage) => void;
}) {
  const { thread, messages, draft } = detail;
  const timeline = useMemo(
    () => mergeThreadTimeline(messages, detail.teammate_messages),
    [messages, detail.teammate_messages],
  );
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const last = timeline[timeline.length - 1];
    return new Set(last ? [last.msg_id] : []);
  });
  const [alwaysSender, setAlwaysSender] = useState(false);

  // Inline reply state
  const lastInbound = [...messages].reverse().find((m) => m.direction === "in") ?? messages[messages.length - 1];
  const defaultReplyTo = draft?.to?.length
    ? draft.to.join(", ")
    : thread.counterparty_email || lastInbound?.from_email || "";
  const defaultSubject =
    draft?.subject ||
    (/^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject || ""}`);

  const [replyOpen, setReplyOpen] = useState(
    Boolean(draft?.body_text) || (thread.needs_reply && !thread.overlap?.replied),
  );
  const [toInput, setToInput] = useState(defaultReplyTo);
  const [showCc, setShowCc] = useState(Boolean(draft?.cc?.length || draft?.bcc?.length));
  const [ccInput, setCcInput] = useState(draft?.cc?.join(", ") ?? "");
  const [bccInput, setBccInput] = useState(draft?.bcc?.join(", ") ?? "");
  const [replyBody, setReplyBody] = useState(draft?.body_text ?? "");
  const [draftId, setDraftId] = useState<string | undefined>(draft?.id);
  const [attachments, setAttachments] = useState<OutgoingAttachmentInput[]>([]);
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const replyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const last = timeline[timeline.length - 1];
    if (last) {
      setExpandedIds((prev) => {
        const next = new Set(prev);
        next.add(last.msg_id);
        return next;
      });
    }
  }, [timeline]);

  const jumpToEntity = () => {
    if (!thread.entity) return;
    const tab =
      thread.entity.kind === "3pl_lead"
        ? "coldcalls"
        : thread.entity.kind === "supplier"
          ? "suppliers"
          : thread.entity.kind === "carrier"
            ? "logistics"
            : "clients";
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: tab }));
  };

  const handleSaveReplyDraft = async () => {
    if (!replyBody.trim()) return;
    setSavingDraft(true);
    try {
      const res = await smartInbox.saveDraft({
        id: draftId,
        thread_id: thread.thread_id,
        in_reply_to: lastInbound?.message_id_header || "",
        to: parseRecipientList(toInput),
        cc: parseRecipientList(ccInput),
        bcc: parseRecipientList(bccInput),
        subject: defaultSubject,
        body_text: replyBody,
      });
      setDraftId(res.id);
      toast("Draft saved");
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSavingDraft(false);
    }
  };

  const handleSendReply = async () => {
    const toList = parseRecipientList(toInput);
    if (toList.length === 0) {
      toast("Enter at least one recipient email address.", "error");
      return;
    }
    if (!replyBody.trim()) {
      toast("Write your reply before sending.", "error");
      return;
    }
    setSending(true);
    try {
      const res = await smartInbox.send(provider, {
        thread_id: thread.thread_id,
        in_reply_to: lastInbound?.message_id_header || "",
        to: toList,
        cc: parseRecipientList(ccInput),
        bcc: parseRecipientList(bccInput),
        subject: defaultSubject,
        body_text: replyBody,
        draft_id: draftId,
        attachments,
      });
      setReplyBody("");
      setAttachments([]);
      setDraftId(undefined);
      toast(res.delivery === "queued_desktop" ? "Reply queued to send" : "Reply sent");
      await onSent(res.bootstrap, res.thread_id || thread.thread_id);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSending(false);
    }
  };

  const ov = thread.overlap;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Top action toolbar */}
      <div className="px-4 py-2.5 border-b border-line flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="lg:hidden ui-btn h-8 px-2.5 text-[12.5px] inline-flex items-center gap-1"
        >
          <ArrowLeft size={14} /> Back
        </button>

        {thread.needs_reply ? (
          <button
            type="button"
            onClick={() => onAction("mark_answered")}
            className="ui-btn h-8 px-3 text-[12.5px] inline-flex items-center gap-1.5"
            title="Mark as answered and remove from To Answer (e)"
          >
            <Check size={13.5} />
            Mark answered
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onAction("mark_needs_reply")}
            className="ui-btn h-8 px-3 text-[12.5px] inline-flex items-center gap-1.5"
          >
            <Inbox size={13.5} />
            Needs reply
          </button>
        )}

        <button
          type="button"
          onClick={() => onAction(thread.archived ? "unarchive" : "archive")}
          className="ui-btn h-8 px-2.5 text-[12.5px] inline-flex items-center gap-1.5"
          title={thread.archived ? "Move back to Inbox" : "Archive"}
        >
          <Archive size={13.5} />
          <span className="hidden sm:inline">{thread.archived ? "Unarchive" : "Archive"}</span>
        </button>

        <button
          type="button"
          onClick={() => onAction("mark_unread")}
          className="ui-btn h-8 px-2.5 text-[12.5px] inline-flex items-center gap-1.5"
          title="Mark unread"
        >
          <Mail size={13.5} />
          <span className="hidden xl:inline">Unread</span>
        </button>

        <button
          type="button"
          onClick={() => onAction(thread.starred ? "unstar" : "star")}
          aria-label={thread.starred ? "Unstar" : "Star"}
          className={`ui-btn h-8 w-8 p-0 inline-flex items-center justify-center ${
            thread.starred ? "text-warning-ink" : ""
          }`}
        >
          <Star size={14} fill={thread.starred ? "currentColor" : "none"} />
        </button>

        {/* Section switcher */}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11.5px] text-muted cursor-pointer select-none">
            <input
              type="checkbox"
              checked={alwaysSender}
              onChange={(e) => setAlwaysSender(e.target.checked)}
              className="accent-accent rounded"
            />
            Always for sender
          </label>
          <select
            aria-label="Smart section"
            value={thread.section_id}
            onChange={(e) =>
              onAction("move_section", {
                section_id: e.target.value,
                always_for_sender: alwaysSender,
              })
            }
            className="h-8 px-2.5 rounded-lg border border-line bg-surface-2 text-[12.5px] text-ink font-medium focus:outline-none focus:border-ink"
          >
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            <option value="fyi">Updates & FYI</option>
          </select>
        </div>
      </div>

      {/* Scrollable conversation thread + inline reply */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {/* Subject & smart context header */}
        <div>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2 className="text-[18px] font-semibold text-ink leading-snug flex-1 basis-60">
              {thread.subject || "(No subject)"}
            </h2>
            {timeline.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  if (expandedIds.size === timeline.length) {
                    const last = timeline[timeline.length - 1];
                    setExpandedIds(new Set(last ? [last.msg_id] : []));
                  } else {
                    setExpandedIds(new Set(timeline.map((m) => m.msg_id)));
                  }
                }}
                className="text-[12px] text-muted hover:text-ink"
              >
                {expandedIds.size === timeline.length ? "Collapse older" : `Expand all (${timeline.length})`}
              </button>
            )}
          </div>

          {ov?.is_shared && (
            <div className="mt-2.5 rounded-xl border border-line bg-surface-2/60 px-3.5 py-2.5 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Users size={14} className="text-accent shrink-0" />
                <div className="text-[12.5px] text-ink flex-1 basis-48">
                  <span className="font-semibold">Shared team email</span>
                  {ov.via_group_email && (
                    <span className="text-muted"> · via {ov.via_group_email}</span>
                  )}
                  {ov.recipients.length > 0 && (
                    <span className="text-ink-2">
                      {" "}
                      — received by{" "}
                      {ov.recipients
                        .map((r) => (r.is_me ? `You (${r.email})` : r.name ? `${r.name} (${r.email})` : r.email))
                        .join(", ")}
                    </span>
                  )}
                </div>

                {ov.replied ? (
                  <StatusPill tone="success" size="sm">
                    {ov.replied_by_me
                      ? "You responded"
                      : `${ov.replied_by_name || ov.replied_by_email || "Teammate"} responded`}
                    {ov.replied_at ? ` · ${formatInboxTimestamp(ov.replied_at)}` : ""}
                  </StatusPill>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ov.claimed && !ov.claimed_by_me && (
                      <StatusPill tone="warning" size="sm">
                        {ov.claimed_by_name || "Teammate"} is answering
                      </StatusPill>
                    )}
                    <button
                      type="button"
                      onClick={() => onAction(ov.claimed_by_me ? "unclaim_thread" : "claim_thread")}
                      className="ui-btn h-7 px-2.5 text-[12px] inline-flex items-center gap-1"
                    >
                      <UserCheck size={12} />
                      {ov.claimed_by_me ? "Release claim" : "I'll answer this"}
                    </button>
                  </div>
                )}
              </div>

              {ov.replied && ov.reply_snippet && !ov.replied_by_me && (
                <div className="text-[12px] text-ink-2 pl-5 truncate">
                  Latest reply from {ov.replied_by_name || ov.replied_by_email}: &ldquo;{ov.reply_snippet}&rdquo;
                </div>
              )}
            </div>
          )}

          {(thread.entity || thread.section_reason) && (
            <div className="mt-2.5 rounded-xl border border-line bg-surface-2/50 px-3.5 py-2.5 flex flex-wrap items-center gap-2">
              <Sparkles size={13.5} className="text-accent shrink-0" />
              {thread.entity ? (
                <div className="text-[12.5px] text-ink flex-1 basis-48">
                  <span className="font-semibold">{entityLabel(thread.entity.kind)}:</span>{" "}
                  <span>{thread.entity.name}</span>
                  {thread.entity.sub && <span className="text-muted"> · {thread.entity.sub}</span>}
                </div>
              ) : (
                <div className="text-[12.5px] text-ink-2 flex-1 basis-48">{thread.section_reason}</div>
              )}
              {thread.entity && (
                <button
                  type="button"
                  onClick={jumpToEntity}
                  className="ui-btn h-7 px-2.5 text-[12px] inline-flex items-center gap-1"
                >
                  Open in {entityLabel(thread.entity.kind)} <ExternalLink size={11.5} />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Message cards */}
        <div className="space-y-3">
          {timeline.map((m, idx) => {
            const isLast = idx === timeline.length - 1;
            const expanded = expandedIds.has(m.msg_id) || isLast;
            return (
              <MessageCard
                key={m.msg_id}
                msg={m}
                expanded={expanded}
                onToggle={() => {
                  setExpandedIds((prev) => {
                    const next = new Set(prev);
                    if (next.has(m.msg_id)) next.delete(m.msg_id);
                    else next.add(m.msg_id);
                    return next;
                  });
                }}
                onReply={() => {
                  setReplyOpen(true);
                  if (m.direction === "in" && m.from_email) setToInput(m.from_email);
                  setTimeout(() => replyRef.current?.focus(), 40);
                }}
                onForward={() => onForward(m)}
              />
            );
          })}
        </div>

        {/* Inline Reply Box */}
        {!replyOpen ? (
          <div className="pt-1 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setReplyOpen(true);
                setTimeout(() => replyRef.current?.focus(), 40);
              }}
              className="ui-btn ui-btn-ink h-9 px-4 text-[13px] inline-flex items-center gap-1.5"
            >
              <Reply size={14} /> {ov?.replied && !ov.replied_by_me ? "Send follow-up reply" : "Reply"}
            </button>
            {lastInbound && (
              <button
                type="button"
                onClick={() => onForward(lastInbound)}
                className="ui-btn h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5"
              >
                <Forward size={14} /> Forward
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-2xl border border-line bg-surface shadow-sm overflow-hidden">
            <div className="px-4 py-2.5 border-b border-line bg-surface-2/30 flex flex-wrap items-center gap-2">
              <Reply size={13.5} className="text-muted shrink-0" />
              <span className="text-[12px] text-muted shrink-0">To</span>
              <input
                value={toInput}
                onChange={(e) => setToInput(e.target.value)}
                placeholder="recipient@company.com"
                className="flex-1 basis-44 bg-transparent text-[13px] text-ink focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowCc((v) => !v)}
                className="text-[12px] text-muted hover:text-ink"
              >
                Cc / Bcc
              </button>
            </div>

            {showCc && (
              <div className="px-4 py-2 border-b border-line space-y-1.5 bg-surface-2/20">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] text-muted w-8">Cc</span>
                  <input
                    value={ccInput}
                    onChange={(e) => setCcInput(e.target.value)}
                    placeholder="cc@company.com"
                    className="flex-1 bg-transparent text-[12.5px] text-ink focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[12px] text-muted w-8">Bcc</span>
                  <input
                    value={bccInput}
                    onChange={(e) => setBccInput(e.target.value)}
                    placeholder="bcc@company.com"
                    className="flex-1 bg-transparent text-[12.5px] text-ink focus:outline-none"
                  />
                </div>
              </div>
            )}

            <textarea
              ref={replyRef}
              rows={5}
              value={replyBody}
              onChange={(e) => setReplyBody(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  handleSendReply();
                }
              }}
              placeholder="Write your reply... (Ctrl/Cmd + Enter to send)"
              className="w-full px-4 py-3 bg-transparent text-[13.5px] text-ink leading-relaxed focus:outline-none resize-y"
            />

            {signature && (
              <div className="px-4 pb-2 text-[11.5px] text-muted whitespace-pre-line border-t border-line/50 pt-2">
                --{"\n"}
                {signature}
              </div>
            )}

            {attachments.length > 0 && (
              <div className="px-4 pb-2.5 flex flex-wrap gap-1.5">
                {attachments.map((a, idx) => (
                  <span
                    key={`${a.filename}-${idx}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-2 border border-line text-[12px] text-ink-2"
                  >
                    <Paperclip size={11.5} />
                    {a.filename}
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label={`Remove ${a.filename}`}
                      className="text-muted hover:text-danger-ink"
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="px-4 py-2.5 border-t border-line bg-surface-2/30 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleSendReply}
                disabled={sending}
                className="ui-btn ui-btn-ink h-8 px-4 text-[13px] font-medium inline-flex items-center gap-1.5"
              >
                <Send size={13} />
                {sending ? "Sending..." : "Send"}
              </button>

              {provider === "google" && (
                <>
                  <input
                    ref={fileRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={async (e) => {
                      const added = await filesToBase64Attachments(e.target.files);
                      if (added.length) setAttachments((prev) => [...prev, ...added]);
                      e.target.value = "";
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="ui-btn h-8 px-2.5 text-[12.5px] inline-flex items-center gap-1"
                    title="Attach files"
                  >
                    <Paperclip size={13.5} /> Attach
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={handleSaveReplyDraft}
                disabled={savingDraft || !replyBody.trim()}
                className="ui-btn h-8 px-3 text-[12.5px]"
              >
                {savingDraft ? "Saving..." : "Save draft"}
              </button>

              <button
                type="button"
                onClick={() => setReplyOpen(false)}
                className="ml-auto text-[12px] text-muted hover:text-ink"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function MessageCard({
  msg,
  expanded,
  onToggle,
  onReply,
  onForward,
}: {
  msg: SmartInboxMessage;
  expanded: boolean;
  onToggle: () => void;
  onReply: () => void;
  onForward: () => void;
}) {
  const [showQuoted, setShowQuoted] = useState(false);
  const [viewHtml, setViewHtml] = useState(false);
  const who = msg.from_name || msg.from_email || (msg.direction === "out" ? "Me" : "Sender");
  const { main, quoted } = useMemo(() => splitEmailBodyQuote(msg.body_text), [msg.body_text]);
  const safeHtml = useMemo(
    () => (viewHtml && msg.body_html ? sanitizeEmailHtml(msg.body_html) : ""),
    [viewHtml, msg.body_html],
  );
  const fullDate = useMemo(() => {
    const t = Date.parse(msg.date);
    return Number.isFinite(t)
      ? new Date(t).toLocaleString("en-US", {
          weekday: "short",
          month: "short",
          day: "numeric",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
      : msg.date;
  }, [msg.date]);

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={onToggle}
        className="w-full text-left rounded-xl border border-line bg-surface-2/40 hover:bg-surface-2 px-4 py-2.5 flex items-center gap-3 transition-colors"
      >
        <div className="w-7 h-7 rounded-full bg-surface-3 text-ink text-[11.5px] font-semibold flex items-center justify-center shrink-0">
          {senderInitials(msg.from_name, msg.from_email)}
        </div>
        <span className="text-[13px] font-medium text-ink shrink-0">{who}</span>
        {msg.is_teammate_reply && (
          <StatusPill tone="success" size="sm">
            Teammate reply
          </StatusPill>
        )}
        <span className="text-[12.5px] text-muted truncate flex-1">
          {msg.snippet || main.slice(0, 120)}
        </span>
        <span className="text-[11.5px] text-muted whitespace-nowrap shrink-0">
          {formatInboxTimestamp(msg.date)}
        </span>
      </button>
    );
  }

  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-start gap-3">
        <div
          onClick={onToggle}
          className="w-8 h-8 rounded-full bg-surface-2 border border-line text-ink text-[12px] font-semibold flex items-center justify-center shrink-0 cursor-pointer"
        >
          {senderInitials(msg.from_name, msg.from_email)}
        </div>

        <div className="flex-1 basis-48 min-w-0 cursor-pointer" onClick={onToggle}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13.5px] font-semibold text-ink">{who}</span>
            {msg.from_name && msg.from_email && (
              <span className="text-[12px] text-muted">&lt;{msg.from_email}&gt;</span>
            )}
            {msg.is_teammate_reply ? (
              <StatusPill tone="success" size="sm">
                Teammate reply · {msg.from_email}
              </StatusPill>
            ) : (
              msg.direction === "out" && (
                <StatusPill tone="neutral" size="sm">
                  Sent
                </StatusPill>
              )
            )}
          </div>
          <div className="text-[12px] text-muted truncate mt-0.5">
            to {msg.to.join(", ") || "me"}
            {msg.cc.length > 0 ? ` · cc ${msg.cc.join(", ")}` : ""}
          </div>
        </div>

        <div className="flex items-center gap-1.5 ml-auto">
          <span className="text-[11.5px] text-muted whitespace-nowrap">{fullDate}</span>
          {msg.body_html && (
            <button
              type="button"
              onClick={() => setViewHtml((v) => !v)}
              className="ui-btn h-7 px-2 text-[11.5px]"
              title="Toggle formatted HTML view"
            >
              {viewHtml ? "Plain" : "Formatted"}
            </button>
          )}
          <button
            type="button"
            onClick={onReply}
            aria-label="Reply to message"
            title="Reply"
            className="ui-btn h-7 w-7 p-0 inline-flex items-center justify-center"
          >
            <Reply size={13} />
          </button>
          <button
            type="button"
            onClick={onForward}
            aria-label="Forward message"
            title="Forward"
            className="ui-btn h-7 w-7 p-0 inline-flex items-center justify-center"
          >
            <Forward size={13} />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="mt-3.5 text-[13.5px] text-ink leading-relaxed">
        {viewHtml && safeHtml ? (
          <div
            className="prose-sm max-w-none overflow-x-auto [&_a]:text-accent [&_a]:underline [&_table]:border-collapse [&_td]:border [&_td]:border-line [&_td]:p-1.5 [&_th]:border [&_th]:border-line [&_th]:p-1.5 [&_blockquote]:border-l-2 [&_blockquote]:border-line [&_blockquote]:pl-3 [&_blockquote]:text-muted"
            dangerouslySetInnerHTML={{ __html: safeHtml }}
          />
        ) : (
          <>
            <div className="whitespace-pre-wrap break-words">
              {main || msg.body_text || "(No message text)"}
            </div>
            {quoted && (
              <div className="mt-3">
                <button
                  type="button"
                  onClick={() => setShowQuoted((v) => !v)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface-2 border border-line text-[11.5px] text-muted hover:text-ink"
                >
                  {showQuoted ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  {showQuoted ? "Hide quoted history" : "Show quoted history"}
                </button>
                {showQuoted && (
                  <div className="mt-2 pl-3 border-l-2 border-line text-[12.5px] text-muted whitespace-pre-wrap break-words">
                    {quoted}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Attachments */}
      {msg.attachments && msg.attachments.length > 0 && (
        <div className="mt-3.5 pt-3 border-t border-line flex flex-wrap gap-2">
          {msg.attachments.map((att, i) => (
            <div
              key={`${att.id || att.filename}-${i}`}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-surface-2 border border-line text-[12px] text-ink"
            >
              <Paperclip size={12.5} className="text-muted" />
              <span className="font-medium truncate max-w-[220px]">{att.filename}</span>
              {att.size > 0 && (
                <span className="text-muted">
                  {att.size >= 1024 * 1024
                    ? `${(att.size / (1024 * 1024)).toFixed(1)} MB`
                    : `${Math.max(1, Math.round(att.size / 1024))} KB`}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ComposeModal({
  initial,
  provider,
  fromEmail,
  signature,
  onClose,
  onSavedDraft,
  onSent,
}: {
  initial: {
    draftId?: string;
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    body: string;
  };
  provider: "google" | "desktop" | "";
  fromEmail: string;
  signature: string;
  onClose: () => void;
  onSavedDraft: () => Promise<void>;
  onSent: (boot: SmartInboxBootstrap) => Promise<void>;
}) {
  const [to, setTo] = useState(initial.to);
  const [cc, setCc] = useState(initial.cc);
  const [bcc, setBcc] = useState(initial.bcc);
  const [showCc, setShowCc] = useState(Boolean(initial.cc || initial.bcc));
  const [subject, setSubject] = useState(initial.subject);
  const [body, setBody] = useState(initial.body);
  const [draftId, setDraftId] = useState<string | undefined>(initial.draftId);
  const [attachments, setAttachments] = useState<OutgoingAttachmentInput[]>([]);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const saveDraft = async () => {
    setSaving(true);
    try {
      const r = await smartInbox.saveDraft({
        id: draftId,
        to: parseRecipientList(to),
        cc: parseRecipientList(cc),
        bcc: parseRecipientList(bcc),
        subject,
        body_text: body,
      });
      setDraftId(r.id);
      toast("Draft saved");
      await onSavedDraft();
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSaving(false);
    }
  };

  const sendNow = async () => {
    const toList = parseRecipientList(to);
    if (toList.length === 0) {
      toast("Enter at least one recipient email address.", "error");
      return;
    }
    if (!body.trim()) {
      toast("Write a message before sending.", "error");
      return;
    }
    setSending(true);
    try {
      const res = await smartInbox.send(provider, {
        to: toList,
        cc: parseRecipientList(cc),
        bcc: parseRecipientList(bcc),
        subject,
        body_text: body,
        draft_id: draftId,
        attachments,
      });
      toast("Email sent");
      await onSent(res.bootstrap);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="bg-surface border border-line rounded-2xl shadow-2xl w-[660px] max-w-[95vw] max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-line flex items-center justify-between bg-surface-2/40">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">New Message</h3>
            {fromEmail && <div className="text-[11.5px] text-muted">From {fromEmail}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-muted hover:text-ink hover:bg-surface-2"
          >
            <X size={16} />
          </button>
        </div>

        <div className="divide-y divide-line">
          <div className="px-5 py-2.5 flex items-center gap-2">
            <span className="text-[12.5px] text-muted w-12">To</span>
            <input
              autoFocus
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="recipient@company.com"
              className="flex-1 bg-transparent text-[13.5px] text-ink focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowCc((v) => !v)}
              className="text-[12px] text-muted hover:text-ink"
            >
              Cc / Bcc
            </button>
          </div>

          {showCc && (
            <>
              <div className="px-5 py-2 flex items-center gap-2">
                <span className="text-[12.5px] text-muted w-12">Cc</span>
                <input
                  value={cc}
                  onChange={(e) => setCc(e.target.value)}
                  placeholder="cc@company.com"
                  className="flex-1 bg-transparent text-[13px] text-ink focus:outline-none"
                />
              </div>
              <div className="px-5 py-2 flex items-center gap-2">
                <span className="text-[12.5px] text-muted w-12">Bcc</span>
                <input
                  value={bcc}
                  onChange={(e) => setBcc(e.target.value)}
                  placeholder="bcc@company.com"
                  className="flex-1 bg-transparent text-[13px] text-ink focus:outline-none"
                />
              </div>
            </>
          )}

          <div className="px-5 py-2.5 flex items-center gap-2">
            <span className="text-[12.5px] text-muted w-12">Subject</span>
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Subject"
              className="flex-1 bg-transparent text-[13.5px] text-ink font-medium focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
          <textarea
            rows={10}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                sendNow();
              }
            }}
            placeholder="Write your email..."
            className="w-full flex-1 px-5 py-3.5 bg-transparent text-[13.5px] text-ink leading-relaxed focus:outline-none resize-none"
          />

          {signature && (
            <div className="px-5 pb-3 text-[12px] text-muted whitespace-pre-line">
              --{"\n"}
              {signature}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="px-5 pb-3 flex flex-wrap gap-1.5">
              {attachments.map((a, idx) => (
                <span
                  key={`${a.filename}-${idx}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-2 border border-line text-[12px] text-ink-2"
                >
                  <Paperclip size={11.5} />
                  {a.filename}
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label={`Remove ${a.filename}`}
                    className="text-muted hover:text-danger-ink"
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-line bg-surface-2/30 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={sendNow}
            disabled={sending}
            className="ui-btn ui-btn-ink h-9 px-5 text-[13px] font-medium inline-flex items-center gap-1.5"
          >
            <Send size={13.5} />
            {sending ? "Sending..." : "Send"}
          </button>

          {provider === "google" && (
            <>
              <input
                ref={fileRef}
                type="file"
                multiple
                className="hidden"
                onChange={async (e) => {
                  const added = await filesToBase64Attachments(e.target.files);
                  if (added.length) setAttachments((prev) => [...prev, ...added]);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="ui-btn h-9 px-3 text-[13px] inline-flex items-center gap-1.5"
              >
                <Paperclip size={13.5} /> Attach
              </button>
            </>
          )}

          <button
            type="button"
            onClick={saveDraft}
            disabled={saving}
            className="ui-btn h-9 px-3.5 text-[13px]"
          >
            {saving ? "Saving..." : "Save draft"}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="ml-auto text-[12.5px] text-muted hover:text-ink"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function CustomSectionModal({
  initial,
  onClose,
  onSaved,
  onDeleted,
}: {
  initial: {
    id?: string;
    name: string;
    description: string;
    keywords: string;
    domains: string;
  };
  onClose: () => void;
  onSaved: (boot: SmartInboxBootstrap, id: string) => Promise<void>;
  onDeleted: (boot: SmartInboxBootstrap) => Promise<void>;
}) {
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [keywords, setKeywords] = useState(initial.keywords);
  const [domains, setDomains] = useState(initial.domains);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!name.trim()) {
      toast("Give the section a name.", "error");
      return;
    }
    setSaving(true);
    try {
      const res = await smartInbox.saveSection({
        id: initial.id,
        name: name.trim(),
        description: description.trim(),
        keywords: keywords
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        domains: domains
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      });
      toast(initial.id ? "Section updated" : "Smart section created");
      await onSaved(res.bootstrap, res.id);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!initial.id) return;
    setSaving(true);
    try {
      const res = await smartInbox.deleteSection(initial.id);
      toast("Section removed");
      await onDeleted(res.bootstrap);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="bg-surface border border-line rounded-2xl shadow-2xl w-[500px] max-w-[94vw] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-line flex items-center justify-between">
          <h3 className="text-[15px] font-semibold text-ink">
            {initial.id ? "Edit Smart Section" : "New Smart Section"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-muted hover:text-ink hover:bg-surface-2"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          <div>
            <label className="block text-[12px] font-medium text-ink-2 mb-1">Section name</label>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Brand Direct Offers, Show Buyers, Legal"
              className="w-full h-9 px-3 rounded-lg border border-line-3 bg-transparent text-[13.5px] text-ink focus:outline-none focus:border-ink"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-ink-2 mb-1">
              What belongs here (used by Smart AI sorting)
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Direct brand representatives offering excess seasonal goods"
              className="w-full h-9 px-3 rounded-lg border border-line-3 bg-transparent text-[13px] text-ink focus:outline-none focus:border-ink"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-ink-2 mb-1">
              Keywords or phrases (comma-separated, optional)
            </label>
            <input
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              placeholder="e.g. brand direct, seasonal closeout, authorized distributor"
              className="w-full h-9 px-3 rounded-lg border border-line-3 bg-transparent text-[13px] text-ink focus:outline-none focus:border-ink"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-ink-2 mb-1">
              Sender emails or domains (comma-separated, optional)
            </label>
            <input
              value={domains}
              onChange={(e) => setDomains(e.target.value)}
              placeholder="e.g. target.com, deals@liquidator.com"
              className="w-full h-9 px-3 rounded-lg border border-line-3 bg-transparent text-[13px] text-ink focus:outline-none focus:border-ink"
            />
          </div>
        </div>

        <div className="px-5 py-3 border-t border-line flex flex-wrap items-center gap-2">
          {initial.id && (
            <button
              type="button"
              onClick={remove}
              disabled={saving}
              className="ui-btn h-9 px-3 text-[13px] text-danger-ink"
            >
              Delete section
            </button>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button type="button" onClick={onClose} className="ui-btn h-9 px-3.5 text-[13px]">
              Cancel
            </button>
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className="ui-btn ui-btn-ink h-9 px-4 text-[13px] font-medium"
            >
              {saving ? "Saving..." : "Save section"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function InboxSettingsModal({
  account,
  connectingGoogle,
  onConnectGoogle,
  onClose,
  onUpdated,
}: {
  account: SmartInboxBootstrap["account"];
  connectingGoogle: boolean;
  onConnectGoogle: () => void;
  onClose: () => void;
  onUpdated: (boot: SmartInboxBootstrap) => void;
}) {
  const [displayName, setDisplayName] = useState(account.display_name);
  const [signature, setSignature] = useState(account.signature);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const res = await smartInbox.saveSettings({
        display_name: displayName,
        signature,
      });
      onUpdated(res.bootstrap);
      toast("Inbox settings saved");
      onClose();
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSaving(false);
    }
  };

  const disconnect = async () => {
    setSaving(true);
    try {
      const res = await smartInbox.disconnectGoogle();
      onUpdated(res.bootstrap);
      toast("Disconnected Google account");
      onClose();
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="bg-surface border border-line rounded-2xl shadow-2xl w-[520px] max-w-[94vw] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-line flex items-center justify-between">
          <h3 className="text-[15px] font-semibold text-ink">Personal Inbox Settings</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-muted hover:text-ink hover:bg-surface-2"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-xl border border-line bg-surface-2/50 p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex-1 basis-48 min-w-0">
              <div className="text-[13px] font-semibold text-ink truncate">
                {account.email || "Not connected"}
              </div>
              <div className="text-[12px] text-muted">
                {account.provider === "google"
                  ? "Connected via Google (direct two-way sync)"
                  : account.provider === "desktop"
                    ? "Synced from your desktop mailbox"
                    : "Connect Google for password-free two-way sync"}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onConnectGoogle}
                disabled={connectingGoogle}
                className="ui-btn h-8 px-3 text-[12.5px] inline-flex items-center gap-1.5"
              >
                <Cloud size={13.5} />
                {connectingGoogle
                  ? "Connecting..."
                  : account.provider === "google"
                    ? "Reconnect"
                    : "Connect Google"}
              </button>
              {account.provider === "google" && (
                <button
                  type="button"
                  onClick={disconnect}
                  disabled={saving}
                  className="ui-btn h-8 px-3 text-[12.5px] text-danger-ink"
                >
                  Disconnect
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-ink-2 mb-1">
              Sender name shown on your replies
            </label>
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Your name"
              className="w-full h-9 px-3 rounded-lg border border-line-3 bg-transparent text-[13.5px] text-ink focus:outline-none focus:border-ink"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-ink-2 mb-1">
              Personal email signature
            </label>
            <textarea
              rows={4}
              value={signature}
              onChange={(e) => setSignature(e.target.value)}
              placeholder={"Jack\nBJM Distributions"}
              className="w-full p-3 rounded-lg border border-line-3 bg-transparent text-[13px] text-ink focus:outline-none focus:border-ink resize-y"
            />
          </div>
        </div>

        <div className="px-5 py-3 border-t border-line flex justify-end gap-2">
          <button type="button" onClick={onClose} className="ui-btn h-9 px-3.5 text-[13px]">
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="ui-btn ui-btn-ink h-9 px-4 text-[13px] font-medium"
          >
            {saving ? "Saving..." : "Save settings"}
          </button>
        </div>
      </div>
    </div>
  );
}

function OrgTeamSyncModal({
  onClose,
  onUpdated,
}: {
  onClose: () => void;
  onUpdated: (boot: SmartInboxBootstrap) => Promise<void> | void;
}) {
  const [loading, setLoading] = useState(true);
  const [state, setState] = useState<SmartOrgSyncAdminState | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [groupEmailsText, setGroupEmailsText] = useState("");
  const [autoGroupMode, setAutoGroupMode] = useState<"keep_and_group" | "move_to_shared_folder">(
    "keep_and_group",
  );
  const [gmailLabelSync, setGmailLabelSync] = useState(true);
  const [gmailMoveMode, setGmailMoveMode] = useState<
    "label_only" | "move_on_reply" | "move_always"
  >("label_only");
  const [sharedFolderName, setSharedFolderName] = useState("Ecliptr/Team Shared");
  const [repliedFolderName, setRepliedFolderName] = useState("Ecliptr/Teammate Replied");
  const [memberToggles, setMemberToggles] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [connectingTarget, setConnectingTarget] = useState<string | null>(null);
  const snapshotConnectedRef = useRef<string>("");

  const applyAdminState = useCallback((s: SmartOrgSyncAdminState) => {
    setState(s);
    setEnabled(s.enabled);
    setGroupEmailsText((s.group_emails ?? []).join(", "));
    setAutoGroupMode(s.auto_group_mode || "keep_and_group");
    setGmailLabelSync(s.gmail_label_sync);
    setGmailMoveMode(s.gmail_move_mode || "label_only");
    setSharedFolderName(s.shared_folder_name || "Ecliptr/Team Shared");
    setRepliedFolderName(s.replied_folder_name || "Ecliptr/Teammate Replied");
    const toggles: Record<string, boolean> = {};
    for (const m of s.mailboxes ?? []) {
      toggles[m.user_id] = m.sync_enabled;
    }
    setMemberToggles(toggles);
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    smartInbox
      .getOrgSync()
      .then((s) => {
        if (!alive) return;
        applyAdminState(s);
      })
      .catch((e) => toast(errText(e), "error"))
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [applyAdminState]);

  useEffect(() => {
    if (connectingTarget === null) return;
    let attempts = 0;
    const t = window.setInterval(async () => {
      attempts += 1;
      const latest = await smartInbox.getOrgSync().catch(() => null);
      if (!latest) return;
      const sig = (latest.mailboxes ?? [])
        .filter((m) => m.connected)
        .map((m) => `${m.user_id}:${m.connected_email}:${m.last_sync_at}`)
        .join("|");
      if (sig !== snapshotConnectedRef.current) {
        setConnectingTarget(null);
        applyAdminState(latest);
        const b = await smartInbox.bootstrap().catch(() => null);
        if (b) await onUpdated(b);
        toast("Organization mailbox connected and synced");
      } else if (attempts > 90) {
        setConnectingTarget(null);
      }
    }, 2200);
    return () => window.clearInterval(t);
  }, [connectingTarget, applyAdminState, onUpdated]);

  const handleConnectMailbox = async (targetUserId?: string) => {
    try {
      snapshotConnectedRef.current = (state?.mailboxes ?? [])
        .filter((m) => m.connected)
        .map((m) => `${m.user_id}:${m.connected_email}:${m.last_sync_at}`)
        .join("|");
      const res = await smartInbox.orgConnectGoogle(targetUserId);
      if (res.url) {
        await api.openExternal(res.url);
        setConnectingTarget(targetUserId || "__any__");
      }
    } catch (e) {
      toast(errText(e), "error");
    }
  };

  const handleDisconnectMailbox = async (userId: string, label: string) => {
    if (!window.confirm(`Disconnect ${label} from organization email sync?`)) return;
    try {
      const res = await smartInbox.orgDisconnectAccount(userId);
      applyAdminState(res.org_sync);
      await onUpdated(res.bootstrap);
      toast(`Disconnected ${label}`);
    } catch (e) {
      toast(errText(e), "error");
    }
  };

  const handleSyncAll = async () => {
    setSyncingAll(true);
    try {
      const res = await smartInbox.orgSyncAll();
      applyAdminState(res.org_sync);
      await onUpdated(res.bootstrap);
      toast(
        `Synced team mailboxes (${res.org_sync.stats.shared_clusters} shared threads, ${res.org_sync.stats.replied_clusters} answered)`,
      );
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSyncingAll(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const togglesPayload = Object.entries(memberToggles).map(([user_id, sync_enabled]) => ({
        user_id,
        sync_enabled,
      }));
      const res = await smartInbox.saveOrgSync({
        enabled,
        group_emails: parseRecipientList(groupEmailsText),
        auto_group_mode: autoGroupMode,
        gmail_label_sync: gmailLabelSync,
        gmail_move_mode: gmailMoveMode,
        shared_folder_name: sharedFolderName.trim() || "Ecliptr/Team Shared",
        replied_folder_name: repliedFolderName.trim() || "Ecliptr/Teammate Replied",
        member_toggles: togglesPayload,
      });
      applyAdminState(res.org_sync);
      await onUpdated(res.bootstrap);
      toast("Organization team email sync saved");
      onClose();
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-ink/40 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="w-full max-w-2xl max-h-[90vh] rounded-2xl bg-surface border border-line shadow-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-3.5 border-b border-line flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-1 basis-56">
            <ShieldCheck size={16} className="text-accent shrink-0" />
            <div>
              <h3 className="text-[15px] font-semibold text-ink">
                Organization Shared Email &amp; Reply Sync
              </h3>
              <p className="text-[11.5px] text-muted">
                Admin privilege · Detect overlapping emails across team mailboxes and prevent double-replies
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-muted hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto flex-1 min-h-0">
          {loading ? (
            <div className="py-10 text-center text-[13px] text-muted">
              Loading organization email sync settings...
            </div>
          ) : (
            <>
              {/* Master Enable Toggle */}
              <div className="rounded-xl border border-line bg-surface-2/50 p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex-1 basis-56">
                  <div className="text-[13.5px] font-semibold text-ink">
                    Enable overlapping email &amp; reply detection
                  </div>
                  <div className="text-[12px] text-muted mt-0.5">
                    Highlights emails received by multiple synced accounts (or via group addresses like{" "}
                    <span className="font-mono text-ink-2">sales@</span>) and flags everywhere as soon as one teammate responds.
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 text-[13px] font-medium text-ink cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="accent-accent w-4 h-4 rounded"
                  />
                  {enabled ? "Active" : "Paused"}
                </label>
              </div>

              {/* Synced Team Mailboxes */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex-1 basis-48">
                    <div className="text-[13px] font-semibold text-ink">
                      Synced Team Email Accounts
                    </div>
                    <div className="text-[11.5px] text-muted">
                      Private 1-on-1 emails stay private — only external emails overlapping across synced accounts or group addresses are coordinated.
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleConnectMailbox()}
                      disabled={!state?.google_app_ready || connectingTarget !== null}
                      className="ui-btn h-8 px-3 text-[12px] inline-flex items-center gap-1.5"
                    >
                      <Plus size={13} />
                      {connectingTarget === "__any__"
                        ? "Waiting for Google..."
                        : "Connect Org Mailbox"}
                    </button>
                    <button
                      type="button"
                      onClick={handleSyncAll}
                      disabled={syncingAll}
                      className="ui-btn h-8 px-3 text-[12px] inline-flex items-center gap-1.5"
                    >
                      <RefreshCw size={12.5} className={syncingAll ? "animate-spin" : ""} />
                      {syncingAll ? "Syncing..." : "Sync All Now"}
                    </button>
                  </div>
                </div>

                {connectingTarget !== null && (
                  <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12px] text-ink-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="flex-1 basis-48">
                      Complete the Google sign-in tab in your browser to link the mailbox (e.g. ben@ or jack@).
                    </span>
                    <button
                      type="button"
                      onClick={() => setConnectingTarget(null)}
                      className="text-muted hover:text-ink text-[12px]"
                    >
                      Cancel
                    </button>
                  </div>
                )}

                <div className="rounded-xl border border-line divide-y divide-line overflow-hidden">
                  {(state?.mailboxes ?? []).map((m) => {
                    const isSynced = memberToggles[m.user_id] ?? m.sync_enabled;
                    const emailLabel = m.connected_email || m.staff_email || m.display_name;
                    return (
                      <div
                        key={m.user_id}
                        className="px-3.5 py-2.5 bg-surface flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="flex-1 basis-48 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13px] font-medium text-ink truncate">
                              {m.display_name || emailLabel}
                            </span>
                            {m.connected ? (
                              <StatusPill tone="success" size="sm">
                                {m.provider === "google" ? "Gmail connected" : "Desktop synced"}
                              </StatusPill>
                            ) : (
                              <StatusPill tone="neutral" size="sm">
                                Not connected
                              </StatusPill>
                            )}
                            {m.is_orgbox && (
                              <StatusPill tone="step" size="sm">
                                Shared mailbox
                              </StatusPill>
                            )}
                          </div>
                          <div className="text-[11.5px] text-muted truncate">
                            {m.connected_email || m.staff_email || "No email on file"}
                            {m.last_sync_at
                              ? ` · Last synced ${formatInboxTimestamp(m.last_sync_at)}`
                              : ""}
                            {m.last_error ? ` · ${m.last_error}` : ""}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={isSynced}
                              onChange={(e) =>
                                setMemberToggles((prev) => ({
                                  ...prev,
                                  [m.user_id]: e.target.checked,
                                }))
                              }
                              className="accent-accent rounded"
                            />
                            Include in overlap sync
                          </label>

                          {!m.is_orgbox && (
                            <button
                              type="button"
                              onClick={() => handleConnectMailbox(m.user_id)}
                              disabled={!state?.google_app_ready || connectingTarget !== null}
                              className="ui-btn h-7 px-2.5 text-[11.5px]"
                            >
                              {m.connected && m.provider === "google" ? "Reconnect" : "Connect Google"}
                            </button>
                          )}

                          {m.connected && (
                            <button
                              type="button"
                              onClick={() => handleDisconnectMailbox(m.user_id, emailLabel)}
                              className="ui-btn h-7 px-2 text-[11.5px] text-danger-ink"
                            >
                              Disconnect
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {state && (
                  <div className="text-[11.5px] text-muted">
                    Detected so far: <span className="font-medium text-ink">{state.stats.shared_clusters}</span>{" "}
                    overlapping team threads ·{" "}
                    <span className="font-medium text-ink">{state.stats.replied_clusters}</span> answered by a teammate.
                  </div>
                )}
              </div>

              {/* Group / Distribution Addresses */}
              <div>
                <label className="block text-[12.5px] font-semibold text-ink mb-1">
                  Group / Forwarding Email Addresses
                </label>
                <input
                  value={groupEmailsText}
                  onChange={(e) => setGroupEmailsText(e.target.value)}
                  placeholder="sales@yourcompany.com, support@yourcompany.com"
                  className="w-full h-9 px-3 rounded-lg border border-line-3 bg-transparent text-[13px] text-ink focus:outline-none focus:border-ink"
                />
                <p className="text-[11.5px] text-muted mt-1">
                  Comma-separated distribution groups (e.g. <span className="font-mono">sales@</span>) that forward to multiple teammates. Emails sent to these addresses are automatically tagged and coordinated even before the second mailbox finishes syncing.
                </p>
              </div>

              {/* Ecliptr Inbox Grouping Behavior */}
              <div>
                <label className="block text-[12.5px] font-semibold text-ink mb-1">
                  Ecliptr Inbox Folder Routing
                </label>
                <select
                  value={autoGroupMode}
                  onChange={(e) =>
                    setAutoGroupMode(e.target.value as "keep_and_group" | "move_to_shared_folder")
                  }
                  className="w-full h-9 px-3 rounded-lg border border-line-3 bg-surface text-[13px] text-ink focus:outline-none focus:border-ink"
                >
                  <option value="keep_and_group">
                    Show in To Answer (with Shared badge) AND group in Team Shared folder
                  </option>
                  <option value="move_to_shared_folder">
                    Auto-move overlapping emails out of personal folders into Team Shared folder
                  </option>
                </select>
              </div>

              {/* Gmail Real Grouped Folder / Label Sync */}
              <div className="rounded-xl border border-line bg-surface-2/40 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex-1 basis-56">
                    <div className="text-[13px] font-semibold text-ink flex items-center gap-1.5">
                      <Tag size={13.5} className="text-accent" />
                      Gmail Grouped Folder &amp; Reply Flag Sync
                    </div>
                    <div className="text-[11.5px] text-muted">
                      Automatically creates nested folders/labels inside each connected Gmail inbox and updates them when a teammate responds.
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 text-[12.5px] font-medium text-ink cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={gmailLabelSync}
                      onChange={(e) => setGmailLabelSync(e.target.checked)}
                      className="accent-accent rounded"
                    />
                    Sync to Gmail
                  </label>
                </div>

                {gmailLabelSync && (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11.5px] font-medium text-ink-2 mb-1">
                          Shared folder / label name
                        </label>
                        <input
                          value={sharedFolderName}
                          onChange={(e) => setSharedFolderName(e.target.value)}
                          placeholder="Ecliptr/Team Shared"
                          className="w-full h-8 px-2.5 rounded-lg border border-line-3 bg-surface text-[12.5px] text-ink focus:outline-none focus:border-ink"
                        />
                      </div>
                      <div>
                        <label className="block text-[11.5px] font-medium text-ink-2 mb-1">
                          Teammate replied folder / label
                        </label>
                        <input
                          value={repliedFolderName}
                          onChange={(e) => setRepliedFolderName(e.target.value)}
                          placeholder="Ecliptr/Teammate Replied"
                          className="w-full h-8 px-2.5 rounded-lg border border-line-3 bg-surface text-[12.5px] text-ink focus:outline-none focus:border-ink"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11.5px] font-medium text-ink-2 mb-1">
                        Gmail Inbox move behavior
                      </label>
                      <select
                        value={gmailMoveMode}
                        onChange={(e) =>
                          setGmailMoveMode(
                            e.target.value as "label_only" | "move_on_reply" | "move_always",
                          )
                        }
                        className="w-full h-8 px-2.5 rounded-lg border border-line-3 bg-surface text-[12.5px] text-ink focus:outline-none focus:border-ink"
                      >
                        <option value="label_only">
                          Keep in Gmail Inbox &amp; apply Team Shared / Teammate Replied labels
                        </option>
                        <option value="move_on_reply">
                          Move out of other teammates&apos; Gmail Inbox once someone responds
                        </option>
                        <option value="move_always">
                          Always move overlapping emails out of Gmail Inbox into Team Shared folder
                        </option>
                      </select>
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </div>

        <div className="px-5 py-3 border-t border-line flex flex-wrap items-center justify-end gap-2">
          <button type="button" onClick={onClose} className="ui-btn h-9 px-3.5 text-[13px]">
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || loading}
            className="ui-btn ui-btn-ink h-9 px-4 text-[13px] font-medium"
          >
            {saving ? "Saving..." : "Save & Reconcile"}
          </button>
        </div>
      </div>
    </div>
  );
}

